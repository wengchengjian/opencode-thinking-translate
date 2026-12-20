import { sliceText } from "./slice.js"
import { translateBing } from "./engines/bing.js"
import { translateGoogle } from "./engines/google.js"
import { translateOpenAI } from "./engines/openai.js"
import { translateOllama } from "./engines/ollama.js"
import { isLocalUrl, resolveProxy } from "./proxy.js"
import { alreadyInTarget } from "./engines/lang.js"

const CACHE_MAX = 400
const CACHE_TTL = 30 * 60_000
const TIMEOUTS = { bing: 6_000, google: 2_500, openai: 45_000, ollama: 120_000 }
// 每个引擎同时处理的分片数：快的网页接口并发多片，本地模型串行
const WORKERS_PER_ENGINE = { bing: 12, google: 4, openai: 2, ollama: 1 }
// 失败的引擎进入冷却，冷却时间按连续失败次数指数增长（上限 10 分钟）
const DOWN_BASE_MS = 60_000
const DOWN_MAX_MS = 10 * 60_000

// 引擎速度画像：成功耗时的滑动平均（ms）。决定谁优先接分片、谁只留作失败转移。
const UNKNOWN_LATENCY = 5_000
// 默认可信度：Google 默认最低、本地 Ollama 默认偏慢（有实测速度后才参与分片），都只作失败转移/备用
const DEFAULT_LATENCY = { google: 120_000, ollama: 8_000 }
const DOWN_LATENCY = 1e9
const latency = new Map()

const cache = new Map()
const downUntil = new Map()
const failCount = new Map()

function engineKey(engine) {
  if (engine.provider === "openai" || engine.provider === "ollama") {
    return `${engine.provider}|${engine.baseURL}|${engine.model}`
  }
  return engine.provider
}

function healthy(engine) {
  const until = downUntil.get(engineKey(engine))
  return until === undefined || until <= Date.now()
}

function score(engine) {
  const measured = latency.get(engineKey(engine))
  if (measured !== undefined) return measured
  return DEFAULT_LATENCY[engine.provider] ?? UNKNOWN_LATENCY
}

function recordLatency(engine, ms) {
  const key = engineKey(engine)
  const prev = latency.get(key)
  latency.set(key, prev === undefined || prev >= DOWN_LATENCY ? ms : prev * 0.7 + ms * 0.3)
}

function markDown(engine) {
  const key = engineKey(engine)
  const count = (failCount.get(key) ?? 0) + 1
  failCount.set(key, count)
  downUntil.set(key, Date.now() + Math.min(DOWN_MAX_MS, DOWN_BASE_MS * 2 ** (count - 1)))
  latency.set(key, DOWN_LATENCY)
}

function markUp(engine) {
  const key = engineKey(engine)
  failCount.delete(key)
  downUntil.delete(key)
}

function cacheGet(key) {
  const hit = cache.get(key)
  if (!hit) return undefined
  if (Date.now() - hit.at > CACHE_TTL) {
    cache.delete(key)
    return undefined
  }
  cache.delete(key)
  cache.set(key, hit)
  return hit.text
}

function cacheSet(key, text) {
  cache.delete(key)
  cache.set(key, { text, at: Date.now() })
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
}

function timeoutSignal(parent, ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error("翻译超时")), ms)
  const onAbort = () => controller.abort(parent.reason)
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason)
    else parent.addEventListener("abort", onAbort, { once: true })
  }
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer)
      parent?.removeEventListener("abort", onAbort)
    },
  }
}

function normalizeEngines(engines) {
  if (!Array.isArray(engines)) return []
  const out = []
  for (const engine of engines) {
    if (!engine || typeof engine !== "object") continue
    const provider = engine.provider
    if (provider !== "bing" && provider !== "google" && provider !== "openai" && provider !== "ollama") continue
    if (provider === "openai") {
      const baseURL = typeof engine.baseURL === "string" ? engine.baseURL.trim() : ""
      const model = typeof engine.model === "string" ? engine.model.trim() : ""
      if (!baseURL || !model) continue
      out.push({
        provider,
        baseURL,
        model,
        apiKey: typeof engine.apiKey === "string" ? engine.apiKey : "",
      })
    } else if (provider === "ollama") {
      const baseURL = typeof engine.baseURL === "string" ? engine.baseURL.trim() : ""
      const model = typeof engine.model === "string" ? engine.model.trim() : ""
      if (!model) continue
      out.push({ provider, baseURL, model, autoStart: engine.autoStart !== false })
    } else {
      out.push({ provider })
    }
  }
  return out
}

function translateWith(engine, text, target, proxy, manualProxy, signal) {
  // Bing 国内可直连，自动系统代理反而多一跳；只有用户手动填了代理才走代理
  if (engine.provider === "bing") return translateBing(text, { target, signal, proxy: manualProxy })
  if (engine.provider === "google") return translateGoogle(text, { target, signal, proxy })
  // 本地 Ollama 请求不走代理（proxy 只用于自动启动 ollama serve 时的子进程 env）
  if (engine.provider === "ollama") return translateOllama(text, { target, signal, config: engine, proxy })
  // 本机地址（如 LM Studio / vLLM）即使开了系统代理也直连
  const remoteProxy = isLocalUrl(engine.baseURL) ? "" : proxy
  return translateOpenAI(text, { target, signal, proxy: remoteProxy, config: engine })
}

/**
 * 切片并行翻译：把文本按段落/句子切片，各片分给启用的引擎同时翻，最后按顺序拼回。
 * 每个引擎有固定数量的 worker 从共享队列抢分片；某片在某引擎失败时换下一个引擎重试，
 * 失败的引擎会进入冷却（指数退避），避免每次都卡在连不上的引擎上。
 */
export async function translateText(input, signal) {
  const startedAt = Date.now()
  const source = typeof input?.text === "string" ? input.text.trim() : ""
  if (!source) return { text: "", elapsedMs: 0 }
  const target = typeof input?.target === "string" && input.target ? input.target : "zh-Hans"

  // 原文本来就是目标语言（例如中文思维链翻成中文）时原样返回，不调用任何引擎
  if (alreadyInTarget(source, target)) return { text: source, elapsedMs: Date.now() - startedAt }

  const wholeKey = `${target}\u0000${source}`
  const cached = cacheGet(wholeKey)
  if (cached !== undefined) return { text: cached, elapsedMs: Date.now() - startedAt }

  const engines = normalizeEngines(input?.engines)
  if (!engines.length) throw new Error("没有可用的翻译引擎，请先在设置里启用至少一个")

  const pieces = sliceText(source)
  const results = new Array(pieces.length).fill("")
  const jobs = []

  pieces.forEach((piece, index) => {
    if (!piece.translate || alreadyInTarget(piece.text, target)) {
      results[index] = piece.text
      return
    }
    const key = `${target}\u0000${piece.text}`
    const hit = cacheGet(key)
    if (hit !== undefined) {
      results[index] = hit
      return
    }
    jobs.push({ index, text: piece.text, key })
  })

  if (!jobs.length) {
    const output = results.join("\n").trim()
    cacheSet(wholeKey, output)
    return { text: output, elapsedMs: Date.now() - startedAt }
  }

  // 手动填写的代理优先；留空时 Google / OpenAI 用系统代理（Windows 注册表 / 环境变量）
  const manualProxy = typeof input?.proxy === "string" ? input.proxy.trim() : ""
  const proxy = manualProxy || (await resolveProxy(""))

  const healthyEngines = engines.filter(healthy)
  const pool = (healthyEngines.length ? healthyEngines : engines).slice().sort((a, b) => score(a) - score(b))
  // 速度优先：只有耗时接近最快引擎的引擎才参与分片；慢引擎留着做失败转移
  const fastest = score(pool[0])
  const active = pool.filter((engine) => score(engine) <= Math.max(fastest * 1.5, 1_500))

  const workers = []
  active.forEach((engine, index) => {
    const count = WORKERS_PER_ENGINE[engine.provider] ?? 1
    for (let k = 0; k < count; k++) workers.push({ engine, index })
  })

  let cursor = 0
  const errors = []

  async function processJob(job, startIndex) {
    let lastError = null
    for (let offset = 0; offset < pool.length; offset++) {
      const engine = pool[(startIndex + offset) % pool.length]
      // 已经被判定为不健康的引擎（本次运行中刚失败过）直接跳过
      if (offset > 0 && !healthy(engine)) continue
      const { signal: timed, clear } = timeoutSignal(signal, TIMEOUTS[engine.provider] ?? 15_000)
      const startedAt = Date.now()
      try {
        const translated = await translateWith(engine, job.text, target, proxy, manualProxy, timed)
        if (typeof translated === "string" && translated.trim()) {
          results[job.index] = translated.trim()
          cacheSet(job.key, translated.trim())
          recordLatency(engine, Date.now() - startedAt)
          markUp(engine)
          return
        }
        lastError = new Error("翻译引擎返回了空结果")
      } catch (error) {
        lastError = error
      } finally {
        clear()
      }
      markDown(engine)
    }
    errors.push(lastError ?? new Error("没有可用的翻译引擎"))
  }

  await Promise.all(
    workers.map(async ({ index }) => {
      while (true) {
        const jobIndex = cursor++
        if (jobIndex >= jobs.length) return
        await processJob(jobs[jobIndex], index)
      }
    }),
  )

  if (errors.length) {
    const message = errors[0] instanceof Error ? errors[0].message : String(errors[0])
    throw new Error(`翻译失败：${message}`)
  }

  const output = results.join("\n").trim()
  cacheSet(wholeKey, output)
  return { text: output, elapsedMs: Date.now() - startedAt }
}

export const _internal = { cache, downUntil, failureCounts: failCount, timeoutSignal, normalizeEngines, healthy, markDown, markUp, latency, score, recordLatency }
