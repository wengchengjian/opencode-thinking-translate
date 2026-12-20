import { sliceText } from "./slice.js"
import { translateBing } from "./engines/bing.js"
import { translateGoogle } from "./engines/google.js"
import { translateOpenAI } from "./engines/openai.js"
import { translateOllama } from "./engines/ollama.js"

const CACHE_MAX = 400
const CACHE_TTL = 30 * 60_000
const TIMEOUTS = { bing: 12_000, google: 8_000, openai: 60_000, ollama: 180_000 }
// 每个引擎同时处理的分片数：本地模型串行，网页/云端接口可并发多片
const WORKERS_PER_ENGINE = { bing: 2, google: 2, openai: 2, ollama: 1 }
// 失败的引擎进入冷却，冷却时间按连续失败次数指数增长（上限 10 分钟）
const DOWN_BASE_MS = 60_000
const DOWN_MAX_MS = 10 * 60_000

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

function markDown(engine) {
  const key = engineKey(engine)
  const count = (failCount.get(key) ?? 0) + 1
  failCount.set(key, count)
  downUntil.set(key, Date.now() + Math.min(DOWN_MAX_MS, DOWN_BASE_MS * 2 ** (count - 1)))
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

function translateWith(engine, text, target, proxy, signal) {
  if (engine.provider === "bing") return translateBing(text, { target, signal, proxy })
  if (engine.provider === "google") return translateGoogle(text, { target, signal, proxy })
  // 本地 Ollama 不走代理
  if (engine.provider === "ollama") return translateOllama(text, { target, signal, config: engine })
  return translateOpenAI(text, { target, signal, proxy, config: engine })
}

/**
 * 切片并行翻译：把文本按段落/句子切片，各片分给启用的引擎同时翻，最后按顺序拼回。
 * 每个引擎有固定数量的 worker 从共享队列抢分片；某片在某引擎失败时换下一个引擎重试，
 * 失败的引擎会进入冷却（指数退避），避免每次都卡在连不上的引擎上。
 */
export async function translateText(input, signal) {
  const source = typeof input?.text === "string" ? input.text.trim() : ""
  if (!source) return { text: "" }
  const target = typeof input?.target === "string" && input.target ? input.target : "zh-Hans"
  const proxy = typeof input?.proxy === "string" ? input.proxy.trim() : ""

  const wholeKey = `${target}\u0000${source}`
  const cached = cacheGet(wholeKey)
  if (cached !== undefined) return { text: cached }

  const engines = normalizeEngines(input?.engines)
  if (!engines.length) throw new Error("没有可用的翻译引擎，请先在设置里启用至少一个")

  const pieces = sliceText(source)
  const results = new Array(pieces.length).fill("")
  const jobs = []

  pieces.forEach((piece, index) => {
    if (!piece.translate) {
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
    return { text: output }
  }

  const healthyEngines = engines.filter(healthy)
  const pool = healthyEngines.length ? healthyEngines : engines

  const workers = []
  pool.forEach((engine, index) => {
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
      try {
        const translated = await translateWith(engine, job.text, target, proxy, timed)
        if (typeof translated === "string" && translated.trim()) {
          results[job.index] = translated.trim()
          cacheSet(job.key, translated.trim())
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
  return { text: output }
}

export const _internal = { cache, downUntil, failureCounts: failCount, timeoutSignal, normalizeEngines, healthy, markDown, markUp }
