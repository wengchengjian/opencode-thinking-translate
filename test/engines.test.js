import test from "node:test"
import assert from "node:assert/strict"

const realFetch = globalThis.fetch

test("google engine parses keep-alive response", async () => {
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /translate\.googleapis\.com\/translate_a\/single/)
    assert.match(String(url), /tl=zh-CN/)
    assert.match(init.body, /q=Hello/)
    return new Response(JSON.stringify([[["你好", "Hello", null, null, 10], ["世界", " world", null, null, 10]], null, "en"]), { status: 200 })
  }
  try {
    const { translateGoogle } = await import("../src/engines/google.js")
    assert.equal(await translateGoogle("Hello world", { target: "zh-Hans" }), "你好世界")
    await assert.rejects(() => translateGoogle("Hello", { target: "zh-Hans", signal: AbortSignal.abort() }).then(() => { throw new Error("should abort") }).catch((e) => { throw e }), () => true)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("openai engine sends chat completions request and reads content", async () => {
  let seen
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init }
    return new Response(JSON.stringify({ choices: [{ message: { content: "  译文  " } }] }), { status: 200 })
  }
  try {
    const { translateOpenAI } = await import("../src/engines/openai.js")
    const out = await translateOpenAI("Hello", {
      target: "zh-Hans",
      config: { baseURL: "http://localhost:11434/v1/", apiKey: "k", model: "qwen" },
    })
    assert.equal(out, "译文")
    assert.equal(seen.url, "http://localhost:11434/v1/chat/completions")
    assert.equal(seen.init.headers.authorization, "Bearer k")
    const body = JSON.parse(seen.init.body)
    assert.equal(body.model, "qwen")
    assert.match(body.messages[0].content, /Simplified Chinese/)
    assert.equal(body.messages[1].content, "Hello")

    await assert.rejects(() => translateOpenAI("Hello", { target: "zh-Hans", config: { model: "m" } }), /Base URL/)
    await assert.rejects(() => translateOpenAI("Hello", { target: "zh-Hans", config: { baseURL: "http://x" } }), /模型/)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("bing engine scrapes the page token, translates and restores plus signs", async () => {
  let translateBody
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/translator")) {
      const html = '<html>IG:"abc" data-iid="x.y" params_AbusePreventionHelper = ["123", "tok", 3600000]</html>'
      return new Response(html, { status: 200, headers: { "set-cookie": "a=b; path=/" } })
    }
    if (String(url).includes("/ttranslatev3")) {
      translateBody = new URLSearchParams(init.body)
      return new Response(JSON.stringify([{ translations: [{ text: "1⟦P⟧1 等于二" }] }]), { status: 200 })
    }
    throw new Error("unexpected url " + url)
  }
  try {
    const { translateBing } = await import("../src/engines/bing.js")
    const out = await translateBing("1+1 等于二", { target: "zh-Hans" })
    assert.equal(out, "1+1 等于二")
    assert.equal(translateBody.get("to"), "zh-Hans")
    assert.equal(translateBody.get("text"), "1⟦P⟧1 等于二")
    assert.equal(translateBody.get("key"), "123")
    assert.equal(translateBody.get("token"), "tok")
  } finally {
    globalThis.fetch = realFetch
  }
})
