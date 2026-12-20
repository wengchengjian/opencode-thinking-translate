import test from "node:test"
import assert from "node:assert/strict"

const realFetch = globalThis.fetch

function streamOf(lines) {
  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const line of lines) controller.enqueue(encoder.encode(line + "\n"))
      controller.close()
    },
  })
}

async function waitForStatus(model, expected) {
  const { pulls } = await import("../src/models.js")
  for (let i = 0; i < 100; i++) {
    const entry = pulls.get(model)
    if (entry && entry.status === expected) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test("listOllamaModels merges installed models with recommended candidates", async () => {
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "qwen2.5:7b" }, { name: "custom:1b" }] }), { status: 200 })
    }
    throw new Error("unexpected " + url)
  }
  try {
    const { listOllamaModels } = await import("../src/models.js")
    const out = await listOllamaModels({ baseURL: "http://127.0.0.1:11434", autoStart: false })
    assert.equal(out.ready, true)
    const installed = out.models.find((m) => m.name === "qwen2.5:7b")
    assert.equal(installed.installed, true)
    const candidate = out.models.find((m) => m.name.includes("Hy-MT3-1.8B"))
    assert.equal(candidate.installed, false)
    assert.ok(candidate.sizeHint)
    assert.ok(out.models.some((m) => m.name === "custom:1b" && m.installed))
  } finally {
    globalThis.fetch = realFetch
  }
})

test("pullOllamaModel tracks streamed progress and finishes as done", async () => {
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [] }), { status: 200 })
    if (href.endsWith("/api/pull")) {
      return new Response(
        streamOf([
          '{"status":"pulling manifest"}',
          '{"status":"pulling 797b70c4edf8","digest":"sha256:x","total":2000,"completed":1000}',
          '{"status":"downloading","digest":"sha256:x","total":2000,"completed":2000}',
          '{"status":"success"}',
        ]),
        { status: 200 },
      )
    }
    throw new Error("unexpected " + url)
  }
  try {
    const { pullOllamaModel, pullStatus } = await import("../src/models.js")
    const started = await pullOllamaModel({ baseURL: "http://127.0.0.1:11434", model: "qwen2.5:7b", autoStart: false })
    assert.equal(started.started, true)
    await waitForStatus("qwen2.5:7b", "done")
    const status = await pullStatus({ model: "qwen2.5:7b" })
    assert.equal(status.status, "done")
    assert.equal(status.progress, 2000)
    assert.equal(status.total, 2000)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("pullOllamaModel reports pull errors from the stream", async () => {
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [] }), { status: 200 })
    if (href.endsWith("/api/pull")) {
      return new Response(streamOf(['{"error":"pull model manifest: file does not exist"}']), { status: 200 })
    }
    throw new Error("unexpected " + url)
  }
  try {
    const { pullOllamaModel, pullStatus } = await import("../src/models.js")
    await pullOllamaModel({ baseURL: "http://127.0.0.1:11434", model: "nope:1b", autoStart: false })
    await waitForStatus("nope:1b", "error")
    const status = await pullStatus({ model: "nope:1b" })
    assert.equal(status.status, "error")
    assert.match(status.message, /does not exist/)
  } finally {
    globalThis.fetch = realFetch
  }
})
