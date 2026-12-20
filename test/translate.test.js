import test from "node:test"
import assert from "node:assert/strict"

const realFetch = globalThis.fetch

function googleResp(text) {
  return new Response(JSON.stringify([[[text, "x"]]]), { status: 200 })
}

function openaiResp(text) {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 })
}

test("translateText splits, dispatches chunks in parallel, and stitches results in order", async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    if (href.includes("googleapis")) {
      const q = new URLSearchParams(init.body).get("q")
      calls.push({ engine: "google", q })
      return googleResp("G:" + q)
    }
    const body = JSON.parse(init.body)
    calls.push({ engine: "openai", q: body.messages[1].content })
    return openaiResp("O:" + body.messages[1].content)
  }
  try {
    const { translateText } = await import("../src/translate.js")
    const para1 = "First sentence one. " + "x".repeat(50)
    const para2 = "Second paragraph here. " + "y".repeat(50)
    const para3 = "Third paragraph here. " + "z".repeat(50)
    const text = [para1, para2, para3].join("\n\n")
    const result = await translateText({
      text,
      target: "zh-Hans",
      engines: [{ provider: "google" }, { provider: "openai", baseURL: "http://local/v1", model: "m" }],
    })
    assert.equal(calls.length, 3)
    // 共享队列：google 有 2 个 worker 抢到前两片，openai 的 worker 抢到第三片
    assert.equal(calls.filter((c) => c.engine === "google").length, 2)
    assert.equal(calls.filter((c) => c.engine === "openai").length, 1)
    const lines = result.text.split("\n")
    assert.equal(lines.length, 3)
    assert.ok(lines[0].startsWith("G:"))
    assert.ok(lines[1].startsWith("G:"))
    assert.ok(lines[2].startsWith("O:"))
    // 命中缓存：第二次不再发请求
    const before = calls.length
    const again = await translateText({
      text,
      target: "zh-Hans",
      engines: [{ provider: "google" }, { provider: "openai", baseURL: "http://local/v1", model: "m" }],
    })
    assert.equal(calls.length, before)
    assert.equal(again.text, result.text)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("translateText fails over to the next engine when one fails", async () => {
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("googleapis")) return new Response("nope", { status: 429 })
    return openaiResp("fallback")
  }
  try {
    const { translateText } = await import("../src/translate.js")
    const result = await translateText({
      text: "only one chunk " + "w".repeat(40),
      target: "ja",
      engines: [{ provider: "google" }, { provider: "openai", baseURL: "http://local/v1", model: "m" }],
    })
    assert.equal(result.text, "fallback")
  } finally {
    globalThis.fetch = realFetch
  }
})

test("translateText throws when no engine is enabled", async () => {
  const { translateText } = await import("../src/translate.js")
  await assert.rejects(() => translateText({ text: "hello", target: "zh-Hans", engines: [] }), /没有可用的翻译引擎/)
})

test("code fences are kept as-is in the result", async () => {
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("googleapis")) {
      const q = new URLSearchParams(init.body).get("q")
      return googleResp("译:" + q.slice(0, 10))
    }
    return openaiResp("O")
  }
  try {
    const { translateText } = await import("../src/translate.js")
    const text = "Prose before\n\n\`\`\`js\nconst x = 1 + 2\n\`\`\`\n\nProse after"
    const result = await translateText({ text, target: "zh-Hans", engines: [{ provider: "google" }] })
    assert.match(result.text, /\`\`\`js\nconst x = 1 \+ 2\n\`\`\`/)
    assert.match(result.text, /^译:Prose/)
  } finally {
    globalThis.fetch = realFetch
  }
})
