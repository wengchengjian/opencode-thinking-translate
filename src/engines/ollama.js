// 本地 Ollama 翻译模型：可自动在后台启动 `ollama serve`。
// 走 Ollama 原生 /api/chat 接口（不经过代理）。

import { spawn } from "node:child_process"
import { ollamaMessages } from "./prompts.js"

const DEFAULT_BASE = "http://127.0.0.1:11434"
const PING_TIMEOUT_MS = 1500
const START_TIMEOUT_MS = 30_000
const POLL_INTERVAL_MS = 400

let starting = null

function normalizeBase(baseURL) {
  const value = String(baseURL ?? "").trim()
  return (value || DEFAULT_BASE).replace(/\/+$/, "")
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function ping(base) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS)
  try {
    const response = await fetch(`${base}/api/tags`, { signal: controller.signal })
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** 启动 `ollama serve`（后台、detached）。返回是否成功把进程拉起来。 */
function launch(base, proxy) {
  const env = { ...process.env }
  try {
    const url = new URL(base)
    env.OLLAMA_HOST = `${url.hostname}:${url.port || 11434}`
  } catch {}
  // 设置里的代理也给 ollama serve（下载模型走代理），本地地址不走代理
  if (typeof proxy === "string" && proxy.trim()) {
    env.HTTP_PROXY = proxy.trim()
    env.HTTPS_PROXY = proxy.trim()
    env.NO_PROXY = [env.NO_PROXY, "127.0.0.1", "localhost", "::1"].filter(Boolean).join(",")
  }

  const bins = ["ollama"]
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    bins.push(`${process.env.LOCALAPPDATA}\\Programs\\Ollama\\ollama.exe`)
  }

  return new Promise((resolve) => {
    let index = 0
    const attempt = () => {
      const bin = bins[index++]
      let child
      try {
        child = spawn(bin, ["serve"], { detached: true, stdio: "ignore", env, windowsHide: true })
      } catch {
        return index < bins.length ? attempt() : resolve(false)
      }
      child.once("error", () => {
        if (index < bins.length) attempt()
        else resolve(false)
      })
      child.once("spawn", () => {
        child.unref()
        resolve(true)
      })
    }
    attempt()
  })
}

async function ensureOllama(base, autoStart, proxy) {
  if (await ping(base)) return true
  if (!autoStart) return false
  if (!starting) {
    starting = (async () => {
      const launched = await launch(base, proxy)
      if (!launched) return false
      const deadline = Date.now() + START_TIMEOUT_MS
      while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS)
        if (await ping(base)) return true
      }
      return false
    })().finally(() => {
      starting = null
    })
  }
  return starting
}

export async function translateOllama(text, { target, signal, config, proxy } = {}) {
  const source = String(text ?? "").trim()
  if (!source) return ""
  const base = normalizeBase(config?.baseURL)
  const model = String(config?.model ?? "").trim()
  if (!model) throw new Error("Ollama 引擎没有配置模型")

  const ready = await ensureOllama(base, config?.autoStart !== false, proxy)
  if (!ready) throw new Error(`Ollama 未运行（${base}），自动启动失败`)

  const response = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      // 模型常驻 60 分钟，避免间隔几分钟再来翻译时的冷启动加载（约 8s）
      keep_alive: "60m",
      options: { temperature: 0 },
      messages: ollamaMessages(model, target, source),
    }),
    signal,
  })

  if (!response.ok) {
    let detail = ""
    try {
      detail = (await response.text()).slice(0, 200)
    } catch {}
    if (response.status === 404) {
      throw new Error(`Ollama 模型 ${model} 不存在，请先运行 ollama pull ${model}`)
    }
    throw new Error(`Ollama 失败 (HTTP ${response.status}${detail ? ": " + detail : ""})`)
  }

  const data = await response.json()
  const out = typeof data?.message?.content === "string" ? data.message.content.trim() : ""
  if (!out) throw new Error("Ollama 没有返回译文")
  return out
}

export { normalizeBase, ping, ensureOllama, launch }

export const _ollamaInternal = { normalizeBase, ping, ensureOllama, launch }
