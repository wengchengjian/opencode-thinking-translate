import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..")
const source = readFileSync(path.resolve(root, "init.js"), "utf8")

function loadPlugin() {
  const nodes = []
  const ui = new Proxy(
    {},
    {
      get(target, prop) {
        if (!(prop in target)) {
          target[prop] = (...args) => {
            const node = { kind: String(prop), args }
            nodes.push(node)
            return node
          }
        }
        return target[prop]
      },
    },
  )
  const plugin = { defineWindow: (fn) => ({ __setup: fn }) }
  const require = (name) => {
    if (name === "@opencode/plugin") return plugin
    if (name === "@opencode/ui") return ui
    throw new Error("unexpected require: " + name)
  }
  const module = { exports: {} }
  new Function("module", "exports", "require", source)(module, module.exports, require)
  return { loaded: module.exports, nodes }
}

function makeContext(options = {}) {
  const listeners = {}
  const contributed = { panel: null, command: null, settings: null }
  const signals = []
  const store = () => {
    let value = null
    let version = 0
    return {
      Get: () => value,
      Set: (next) => {
        value = next
        version++
      },
      Version: () => version,
      Changed: { Connect: () => ({ disconnect() {} }) },
    }
  }
  const services = {
    Layout: { TogglePanel: () => {}, PanelState: () => "visible" },
    Server: {
      OnEvent: (prefix) => ({
        Connect: (cb) => {
          ;(listeners[prefix] ??= []).push(cb)
          return { disconnect() {} }
        },
      }),
      RpcAsync: async () => ({ ok: true, json: { output: { text: "你好" } } }),
      RequestAsync: async () => ({ ok: true, json: { data: {} } }),
      Resource: () => (options.resource ? options.resource() : { status: "loading" }),
      Invalidate: () => {},
      EncodeUri: (value) => encodeURIComponent(value),
    },
    Sessions: {
      Get: () => ({ id: "s1", messagesVersion: 1, busy: false }),
      Routed: () => ({ id: "s1" }),
      Changed: {
        Connect: (cb) => {
          ;(listeners["sessions"] ??= []).push(cb)
          return { disconnect() {} }
        },
      },
    },
    Store: { Value: () => store() },
    I18n: { T: (key) => key, Locale: () => ({ id: "zh" }) },
  }
  const editors = []
  const ctx = {
    GetService: (name) => services[name],
    CreateSignal: () => {
      let version = 0
      const signal = { Fire: () => { version++ }, Version: () => version, Connect: () => ({ disconnect() {} }) }
      signals.push(signal)
      return signal
    },
    CreateEditor: (initial) => {
      const state = { value: initial ?? "" }
      const handlers = []
      const editor = {
        Text: () => state.value,
        SetText: (next) => {
          state.value = next
        },
        Version: () => 0,
        Changed: { Connect: (cb) => { handlers.push(cb); return { disconnect() {} } } },
        set: (next) => {
          state.value = next
          for (const cb of handlers) cb(next)
        },
      }
      editors.push(editor)
      return editor
    },
    AddPanel: (spec) => {
      contributed.panel = spec
      return { dispose() {} }
    },
    AddCommand: (spec) => {
      contributed.command = spec
      return { dispose() {} }
    },
    AddSettingsPage: (spec) => {
      contributed.settings = spec
      return { dispose() {} }
    },
  }
  return { ctx, contributed, listeners, editors }
}

function makeView() {
  return {
    dark: true,
    reducedMotion: false,
    Memo: (_key, _version, build) => build(),
    Handler: (callback) => callback,
  }
}

function installTask() {
  globalThis.task = {
    defer: (_fn) => ({ cancel() {} }),
    spawn: (fn) => {
      try {
        const out = fn()
        if (out && typeof out.catch === "function") out.catch(() => {})
      } catch {}
      return { cancel() {} }
    },
    delay: (_seconds, _cb) => ({ cancel() {} }),
  }
}

test("gui init.js registers panel, command and settings page without throwing", () => {
  installTask()
  const { loaded } = loadPlugin()
  assert.equal(typeof loaded.__setup, "function")
  const { ctx, contributed } = makeContext()
  loaded.__setup(ctx)
  assert.equal(contributed.panel.id, "thinking-translate")
  assert.equal(contributed.panel.width, 440)
  assert.equal(contributed.command.bind, "mod+alt+t")
  assert.equal(contributed.settings.id, "thinking-translate")
  assert.equal(typeof contributed.panel.render, "function")
})

test("panel render and settings render survive initial states", () => {
  installTask()
  const { loaded } = loadPlugin()
  const { ctx, contributed } = makeContext()
  loaded.__setup(ctx)
  const view = makeView()
  const panel = contributed.panel.render(view, {
    sessionId: "s1",
    directory: "C:/x",
    active: true,
    placement: "side",
    width: 440,
    height: 600,
  })
  assert.ok(panel && panel.kind === "col")
  const settings = contributed.settings.render(view, {})
  assert.ok(settings && settings.kind === "col")
})

test("panel renders segments through ui.virtualList", () => {
  installTask()
  const { loaded, nodes } = loadPlugin()
  const { ctx, contributed } = makeContext({
    resource: () => ({
      status: "success",
      items: [
        {
          text: JSON.stringify({
            type: "assistant",
            id: "m1",
            content: [{ type: "reasoning", text: "thinking one" }],
          }),
        },
      ],
      json: { cursor: { next: null } },
    }),
  })
  loaded.__setup(ctx)
  const view = makeView()
  const panel = contributed.panel.render(view, {
    sessionId: "s1",
    directory: "C:/x",
    active: true,
    placement: "side",
    width: 440,
    height: 600,
  })
  assert.ok(panel && panel.kind === "col")
  const list = nodes.find((node) => node.kind === "virtualList")
  assert.ok(list, "expected ui.virtualList to be used")
  const props = list.args[0]
  assert.equal(props.count, 1)
  assert.equal(props.scrollY, false)
  assert.equal(typeof props.renderRow, "function")
  const row = props.renderRow(0)
  assert.ok(row && row.kind === "col")
})

test("streaming reasoning deltas update the cached list without a reload", () => {
  installTask()
  const { loaded, nodes } = loadPlugin()
  const { ctx, contributed, listeners } = makeContext({
    resource: () => ({ status: "success", items: [], json: { cursor: { next: null } } }),
  })
  loaded.__setup(ctx)
  const view = makeView()
  const props = { sessionId: "s1", directory: "C:/x", active: true, placement: "side", width: 440, height: 600 }
  contributed.panel.render(view, props)
  const emit = (event) => {
    for (const callback of listeners["session.reasoning"] || []) callback(event)
  }
  const base = { sessionID: "s1", assistantMessageID: "m1", ordinal: 0 }
  emit({ type: "session.reasoning.started", created: Date.now(), data: base })
  emit({ type: "session.reasoning.delta", created: Date.now(), data: { ...base, delta: "thinking live" } })
  contributed.panel.render(view, props)
  const lists = nodes.filter((node) => node.kind === "virtualList")
  assert.ok(lists.length >= 1, "expected a rendered list after the delta")
  const listProps = lists[lists.length - 1].args[0]
  assert.equal(listProps.count, 1)
  assert.equal(listProps.renderRow(0).kind, "col")
})

test("all literal I18n keys exist in zh and en locale files", () => {
  const keys = new Set()
  for (const match of source.matchAll(/I18n\.T\("([^"]+)"/g)) keys.add(match[1])
  assert.ok(keys.size > 10)
  for (const locale of ["zh", "en"]) {
    const json = JSON.parse(readFileSync(path.resolve(root, "locales", locale + ".json"), "utf8"))
    for (const key of keys) {
      assert.ok(key in json, locale + " locale misses key: " + key)
    }
  }
})
