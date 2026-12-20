import test from "node:test"
import assert from "node:assert/strict"
import { parseProxyServer, parseWindowsProxyOutput, resolveProxy, isLocalUrl } from "../src/proxy.js"

test("parseProxyServer handles bare host:port and per-scheme lists", () => {
  assert.equal(parseProxyServer("127.0.0.1:7897"), "http://127.0.0.1:7897")
  assert.equal(parseProxyServer("http://127.0.0.1:7897"), "http://127.0.0.1:7897")
  assert.equal(
    parseProxyServer("http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080"),
    "http://127.0.0.1:8443",
  )
  assert.equal(parseProxyServer(""), "")
})

test("parseWindowsProxyOutput reads ProxyEnable and ProxyServer", () => {
  const enabled = `    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7897\n`
  assert.equal(parseWindowsProxyOutput(enabled), "http://127.0.0.1:7897")
  const disabled = `    ProxyEnable    REG_DWORD    0x0\n    ProxyServer    REG_SZ    127.0.0.1:7897\n`
  assert.equal(parseWindowsProxyOutput(disabled), "")
  assert.equal(parseWindowsProxyOutput(""), "")
})

test("resolveProxy prefers an explicit proxy and isLocalUrl spots loopback", async () => {
  assert.equal(await resolveProxy("  http://10.0.0.1:3128 "), "http://10.0.0.1:3128")
  assert.equal(isLocalUrl("http://localhost:1234/v1"), true)
  assert.equal(isLocalUrl("http://127.0.0.1:11434"), true)
  assert.equal(isLocalUrl("https://api.openai.com/v1"), false)
  assert.equal(isLocalUrl("not a url"), false)
})
