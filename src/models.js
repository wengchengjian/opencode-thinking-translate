// Ollama 模型清单与拉取管理：给设置页的下拉框提供候选模型，并支持后台下载。

import { ensureOllama, normalizeBase } from "./engines/ollama.js"

// 推荐候选（按榜单整理，name 可直接用于 ollama pull / /api/chat）
export const CANDIDATE_MODELS = [
  { name: "qwen2.5:7b", sizeHint: "4.7GB", note: "通用模型" },
  { name: "translategemma:4b", sizeHint: "3.3GB", note: "Google 翻译专用，55 语种" },
  { name: "translategemma:12b", sizeHint: "8.1GB", note: "Google 翻译专用，55 语种" },
  { name: "translategemma:27b", sizeHint: "17GB", note: "Google 翻译专用，55 语种，8GB 显存跑不动" },
  { name: "hf.co/tencent/Hy-MT3-1.8B-GGUF:Q8_0", sizeHint: "1.9GB", note: "腾讯翻译专用，102 语种，轻量最快（推荐）" },
  { name: "hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M", sizeHint: "1.3GB", note: "腾讯翻译专用，102 语种" },
  { name: "hf.co/tencent/Hy-MT3-7B-GGUF:Q4_K_M", sizeHint: "5.1GB", note: "腾讯翻译专用，质量更高（推荐）" },
  { name: "hf.co/tencent/Hy-MT3-7B-GGUF:Q8_0", sizeHint: "8.7GB", note: "腾讯翻译专用，8GB 显存偏紧" },
  { name: "hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q8_0", sizeHint: "1.9GB", note: "腾讯轻量翻译模型" },
  { name: "hf.co/tencent/Hunyuan-MT-7B-GGUF:Q4_K_M", sizeHint: "5.4GB", note: "WMT25 冠军（31 项拿 30 项第一）" },
]

const PULL_KEEP_MS = 120_000

/** 后台拉取任务状态：model -> { status, message, progress, total, at } */
export const pulls = new Map()

async function installedModels(base, signal) {
  const response = await fetch(`${base}/api/tags`, { signal })
  if (!response.ok) throw new Error(`Ollama 查询失败 (HTTP ${response.status})`)
  const data = await response.json()
  return Array.isArray(data?.models) ? data.models.map((m) => (typeof m.name === "string" ? m.name : "")) : []
}

/** 列出模型：候选清单 + 已安装模型（并标注是否已安装）。Ollama 未运行且不允许自动启动时返回 empty。 */
export async function listOllamaModels(input, signal) {
  const base = normalizeBase(input?.baseURL)
  const ready = await ensureOllama(base, input?.autoStart !== false, input?.proxy)
  const installed = new Set()
  if (ready) {
    try {
      for (const name of await installedModels(base, signal)) if (name) installed.add(name)
    } catch {}
  }
  const models = CANDIDATE_MODELS.map((c) => ({
    name: c.name,
    installed: installed.has(c.name),
    sizeHint: c.sizeHint,
    note: c.note,
  }))
  for (const name of installed) {
    if (!CANDIDATE_MODELS.some((c) => c.name === name)) models.push({ name, installed: true, sizeHint: "", note: "" })
  }
  return { ready, models }
}

/** 后台执行 ollama pull；立即返回，进度通过 pullStatus 查询。 */
export async function pullOllamaModel(input, signal) {
  const base = normalizeBase(input?.baseURL)
  const model = String(input?.model ?? "").trim()
  if (!model) throw new Error("没有指定模型")
  const ready = await ensureOllama(base, input?.autoStart !== false, input?.proxy)
  if (!ready) throw new Error(`Ollama 未运行（${base}），自动启动失败`)
  const existing = pulls.get(model)
  if (existing && existing.status === "running") return { started: true }

  const entry = { status: "running", message: "starting", progress: 0, total: 0, at: Date.now() }
  pulls.set(model, entry)

  const controller = new AbortController()
  signal?.addEventListener("abort", () => controller.abort(), { once: true })

  void (async () => {
    try {
      const response = await fetch(`${base}/api/pull`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, stream: true }),
        signal: controller.signal,
      })
      if (!response.ok) {
        entry.status = "error"
        entry.message = `HTTP ${response.status}`
        entry.at = Date.now()
        return
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let nl
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim()
          buffer = buffer.slice(nl + 1)
          if (!line) continue
          let obj
          try {
            obj = JSON.parse(line)
          } catch {
            continue
          }
          if (obj.error) {
            entry.status = "error"
            entry.message = String(obj.error)
          } else if (obj.status === "success") {
            entry.status = "done"
            entry.message = "done"
            entry.progress = entry.total
          } else {
            if (typeof obj.status === "string" && obj.status) entry.message = obj.status
            if (typeof obj.total === "number") {
              entry.total = obj.total
              if (typeof obj.completed === "number") entry.progress = obj.completed
            }
          }
        }
      }
      if (entry.status === "running") {
        entry.status = "error"
        entry.message = entry.message || "下载提前结束"
      }
      entry.at = Date.now()
    } catch (error) {
      if (!controller.signal.aborted) {
        entry.status = "error"
        entry.message = error instanceof Error ? error.message : String(error)
      }
      entry.at = Date.now()
    }
  })()

  return { started: true }
}

export async function pullStatus(input) {
  const model = String(input?.model ?? "").trim()
  const entry = pulls.get(model)
  if (!entry) return { status: "unknown" }
  if ((entry.status === "done" || entry.status === "error") && Date.now() - entry.at > PULL_KEEP_MS) {
    pulls.delete(model)
    return { status: "unknown" }
  }
  return { status: entry.status, message: entry.message, progress: entry.progress, total: entry.total }
}
