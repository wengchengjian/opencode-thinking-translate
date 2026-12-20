// 量化翻译速度基准：默认只测 Bing（直连），加 --ollama <model> 同时启用本地模型。
// 用法：node scripts/bench.mjs [--sizes 1000,3000,8000] [--ollama qwen2.5:7b]

import { performance } from "node:perf_hooks"

const args = process.argv.slice(2)
const opt = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] ?? "" : ""
}

const base = new URL("../src/", import.meta.url).href
const { translateText } = await import(base + "translate.js")

const words =
  "Let me analyze the problem carefully and check how the panel renders each block. The list should be sorted descending so the newest thinking block appears at the top. After that I will verify the translation pipeline and worker pool configuration. "

function makeText(length, salt) {
  let out = ""
  let index = 0
  while (out.length < length) {
    out += `Paragraph ${++index}: ${words}`
    if (out.length < length) out += "\n\n"
  }
  return out.slice(0, length).trim() + " " + salt
}

const sizes = (opt("--sizes") || "1000,3000,8000")
  .split(",")
  .map(Number)
  .filter((value) => value > 0)
const ollamaModel = opt("--ollama")

// 预热：建立 Bing 会话并打开并发连接池（真实插件里 server 进程是长驻的）
await translateText({
  text: makeText(4200, "warm" + Date.now()),
  target: "zh-Hans",
  engines: [{ provider: "bing" }],
}).catch(() => {})

console.log("engine       chars  took(ms)  speed(chars/s)  paragraphs  out(chars)")
for (const size of sizes) {
  const text = makeText(size, "s" + Date.now())
  const engines = [{ provider: "bing" }]
  if (ollamaModel) {
    engines.push({ provider: "ollama", model: ollamaModel, baseURL: "http://127.0.0.1:11434", autoStart: true })
  }
  const startedAt = performance.now()
  try {
    const result = await translateText({ text, target: "zh-Hans", engines })
    const ms = performance.now() - startedAt
    const label = ollamaModel ? "bing+ollama" : "bing"
    console.log(
      label.padEnd(12),
      String(text.length).padStart(5),
      String(ms.toFixed(0)).padStart(9),
      (text.length / (ms / 1000)).toFixed(0).padStart(15),
      String(text.split(/\n\s*\n/).length).padStart(11),
      String(result.text.length).padStart(11),
    )
  } catch (error) {
    console.log("ERR", size, error instanceof Error ? error.message : String(error))
  }
}
