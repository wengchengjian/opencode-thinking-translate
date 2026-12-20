import test from "node:test"
import assert from "node:assert/strict"
import { ollamaMessages } from "../src/engines/prompts.js"

const realFetch = globalThis.fetch

test("ollamaMessages uses the model-specific prompt formats", () => {
  const hy = ollamaMessages("hy-mt3:7b", "zh-Hans", "Hello world")
  assert.equal(hy.length, 1)
  assert.equal(
    hy[0].content,
    "Translate the following segment into Simplified Chinese, without additional explanation.\n\nHello world",
  )

  const tg = ollamaMessages("translategemma:4b", "zh-Hans", "Hello world")
  assert.equal(tg.length, 1)
  assert.match(tg[0].content, /professional English \(en\) to Chinese \(zh\) translator/)
  assert.match(tg[0].content, /:\n\n\nHello world$/)

  const tgZh = ollamaMessages("translategemma:4b", "ja", "这里是一段中文思考")
  assert.match(tgZh[0].content, /professional Chinese \(zh\) to Japanese \(ja\) translator/)

  const generic = ollamaMessages("qwen2.5:7b", "zh-Hans", "Hello")
  assert.equal(generic.length, 2)
  assert.equal(generic[0].role, "system")
  assert.equal(generic[1].content, "Hello")
})

test("ollama engine calls /api/chat with the selected model's prompt and parses content", async () => {
  const bodies = []
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [] }), { status: 200 })
    if (href.endsWith("/api/chat")) {
      bodies.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ message: { role: "assistant", content: "  你好  " } }), { status: 200 })
    }
    throw new Error("unexpected url " + url)
  }
  try {
    const { translateOllama } = await import("../src/engines/ollama.js")
    const out = await translateOllama("Hello world", {
      target: "zh-Hans",
      config: { baseURL: "http://127.0.0.1:11434", model: "qwen2.5:7b", autoStart: false },
    })
    assert.equal(out, "你好")
    assert.equal(bodies.length, 1)
    assert.equal(bodies[0].model, "qwen2.5:7b")
    assert.equal(bodies[0].stream, false)
    assert.equal(bodies[0].messages.length, 2)

    bodies.length = 0
    await translateOllama("Hello world", {
      target: "zh-Hans",
      config: { baseURL: "http://127.0.0.1:11434", model: "hy-mt3:7b", autoStart: false },
    })
    assert.equal(bodies[0].messages.length, 1)
    assert.match(bodies[0].messages[0].content, /^Translate the following segment into Simplified Chinese/)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("ollama engine reports a missing model clearly", async () => {
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/api/tags")) return new Response(JSON.stringify({ models: [] }), { status: 200 })
    return new Response("model not found", { status: 404 })
  }
  try {
    const { translateOllama } = await import("../src/engines/ollama.js")
    await assert.rejects(
      () =>
        translateOllama("Hello", {
          target: "zh-Hans",
          config: { baseURL: "http://127.0.0.1:11434", model: "nope:1b", autoStart: false },
        }),
      /ollama pull nope:1b/,
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test("a failing engine is cooled down and skipped on the next call", async () => {
  const { translateText, _internal } = await import("../src/translate.js")
  _internal.downUntil.clear()
  _internal.failureCounts.clear()
  _internal.latency.clear()
  _internal.latency.set("google", 100)
  const calls = []
  globalThis.fetch = async (url) => {
    if (String(url).includes("googleapis")) {
      calls.push("google")
      return new Response("no", { status: 429 })
    }
    calls.push("openai")
    return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 })
  }
  try {
    const engines = [{ provider: "google" }, { provider: "openai", baseURL: "http://local/v1", model: "m" }]
    const first = await translateText({ text: "first sentence " + "a".repeat(30), target: "zh-Hans", engines })
    assert.equal(first.text, "OK")
    assert.equal(_internal.healthy({ provider: "google" }), false)
    calls.length = 0
    const second = await translateText({ text: "second sentence " + "b".repeat(30), target: "zh-Hans", engines })
    assert.equal(second.text, "OK")
    assert.deepEqual(calls, ["openai"])
  } finally {
    _internal.downUntil.clear()
    _internal.failureCounts.clear()
    _internal.latency.clear()
    globalThis.fetch = realFetch
  }
})
