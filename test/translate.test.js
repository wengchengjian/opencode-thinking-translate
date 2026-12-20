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
    const { translateText, _internal } = await import("../src/translate.js")
    _internal.latency.clear()
    _internal.latency.set("google", 100)
    _internal.latency.set("openai|http://local/v1|m", 100)
    const paras = ["one", "two", "three", "four", "five"].map(
      (word, i) => `${["First", "Second", "Third", "Fourth", "Fifth"][i]} paragraph ${word}. ` + String.fromCharCode(120 + i).repeat(50),
    )
    const text = paras.join("\n\n")
    const result = await translateText({
      text,
      target: "zh-Hans",
      engines: [{ provider: "google" }, { provider: "openai", baseURL: "http://local/v1", model: "m" }],
    })
    assert.equal(calls.length, 5)
    // 共享队列：google 的 4 个 worker 抢到前四片，openai 的 worker 抢到第五片
    assert.equal(calls.filter((c) => c.engine === "google").length, 4)
    assert.equal(calls.filter((c) => c.engine === "openai").length, 1)
    const lines = result.text.split("\n")
    assert.equal(lines.length, 5)
    assert.ok(lines.slice(0, 4).every((line) => line.startsWith("G:")))
    assert.ok(lines[4].startsWith("O:"))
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
    const { translateText, _internal } = await import("../src/translate.js")
    _internal.latency.clear()
    _internal.downUntil.clear()
    _internal.failureCounts.clear()
    _internal.latency.set("google", 100)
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

test("google is the lowest default priority and only joins when others fail", async () => {
  const { translateText, _internal } = await import("../src/translate.js")
  _internal.latency.clear()
  _internal.downUntil.clear()
  _internal.failureCounts.clear()
  const calls = []
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("googleapis")) {
      const q = new URLSearchParams(init.body).get("q")
      calls.push("google")
      return googleResp("G:" + q)
    }
    calls.push("openai")
    return openaiResp("OK")
  }
  try {
    const engines = [{ provider: "google" }, { provider: "openai", baseURL: "http://local/v1", model: "m" }]
    const first = await translateText({ text: "google priority " + "g".repeat(30), target: "zh-Hans", engines })
    assert.equal(first.text, "OK")
    assert.deepEqual(calls, ["openai"])
  } finally {
    _internal.latency.clear()
    _internal.downUntil.clear()
    _internal.failureCounts.clear()
    globalThis.fetch = realFetch
  }
})

test("already-translated Chinese text is returned untouched without calling any engine", async () => {
  const { translateText, _internal } = await import("../src/translate.js")
  _internal.latency.clear()
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return openaiResp("SHOULD NOT HAPPEN")
  }
  try {
    const text = "让我仔细分析一下这个问题。首先检查侧边栏的排序，然后看翻译面板如何渲染每个块。"
    const result = await translateText({
      text,
      target: "zh-Hans",
      engines: [{ provider: "openai", baseURL: "http://local/v1", model: "m" }],
    })
    assert.equal(result.text, text)
    assert.equal(typeof result.elapsedMs, "number")
    assert.equal(calls.length, 0)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("Chinese paragraphs inside English text are kept as-is while English paragraphs are translated", async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body.messages[1].content)
    return openaiResp("译:" + body.messages[1].content.slice(0, 10))
  }
  try {
    const { translateText, _internal } = await import("../src/translate.js")
    _internal.latency.clear()
    const english = "Let me check the sorting order of the sidebar list before changing anything."
    const chinese = "这一段本来就是中文，不应该再被送去翻译成英文。"
    const result = await translateText({
      text: english + "\n\n" + chinese,
      target: "zh-Hans",
      engines: [{ provider: "openai", baseURL: "http://local/v1", model: "m" }],
    })
    assert.equal(calls.length, 1)
    assert.match(calls[0], /Let me check/)
    assert.ok(result.text.includes(chinese))
    assert.ok(result.text.startsWith("译:"))
    assert.ok(result.elapsedMs >= 0)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("isMostlyChinese separates Chinese prose from English or mixed code text", async () => {
  const { isMostlyChinese, alreadyInTarget } = await import("../src/engines/lang.js")
  assert.equal(isMostlyChinese("让我检查一下 useEffect 的依赖数组，看看 sortedRows 和 filteredItems 是否被重新计算。"), true)
  assert.equal(isMostlyChinese("让我仔细分析这个问题。"), true)
  assert.equal(isMostlyChinese("Let me check the sidebar sorting order."), false)
  assert.equal(isMostlyChinese("Let me check 这个"), false)
  assert.equal(isMostlyChinese("これは日本語のテキストです。漢字もあります。"), false)
  assert.equal(isMostlyChinese(""), false)
  assert.equal(alreadyInTarget("中文原文", "zh-Hant"), false)
  assert.equal(alreadyInTarget("中文原文", "en"), false)
  assert.equal(alreadyInTarget("中文原文", "zh-Hans"), true)
})

test("translateText forwards an explicit proxy to remote engines but not to local ones", async () => {
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), proxy: init.proxy })
    return openaiResp("OK")
  }
  const { translateText, _internal } = await import("../src/translate.js")
  try {
    _internal.latency.clear()
    await translateText({
      text: "remote proxy test " + "r".repeat(20),
      target: "zh-Hans",
      proxy: "http://127.0.0.1:7897",
      engines: [{ provider: "openai", baseURL: "https://api.example.com/v1", model: "m" }],
    })
    assert.equal(seen[0].proxy, "http://127.0.0.1:7897")
    await translateText({
      text: "local proxy test " + "l".repeat(20),
      target: "zh-Hans",
      proxy: "http://127.0.0.1:7897",
      engines: [{ provider: "openai", baseURL: "http://127.0.0.1:1234/v1", model: "m" }],
    })
    assert.equal(seen[1].proxy, undefined)
  } finally {
    _internal.latency.clear()
    globalThis.fetch = realFetch
  }
})
