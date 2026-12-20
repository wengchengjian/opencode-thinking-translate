// 读取系统代理：Windows 注册表（ProxyEnable / ProxyServer）+ 环境变量兜底。
// 手动设置的 proxy 优先；留空时由 resolveProxy 自动取系统代理。

import { execFile } from "node:child_process"

const CACHE_TTL = 30_000
let cached = { at: 0, value: "" }

function withScheme(value) {
  const v = String(value || "").trim()
  if (!v) return ""
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return v
  return "http://" + v
}

/** 解析 ProxyServer 字段：可能是 "host:port"，也可能是 "http=host:port;https=host:port"。 */
export function parseProxyServer(raw) {
  const value = String(raw || "").trim()
  if (!value) return ""
  if (!value.includes("=")) return withScheme(value)
  const map = {}
  for (const part of value.split(";")) {
    const item = part.trim()
    if (!item) continue
    const eq = item.indexOf("=")
    if (eq <= 0) continue
    map[item.slice(0, eq).trim().toLowerCase()] = item.slice(eq + 1).trim()
  }
  return withScheme(map.https || map.http || map.socks || "")
}

/** 解析 `reg query ...` 的输出：启用时返回代理 URL，否则返回空串。 */
export function parseWindowsProxyOutput(text) {
  const out = String(text || "")
  const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out)
  if (!enabled) return ""
  const match = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(out)
  return match ? parseProxyServer(match[1]) : ""
}

function readWindowsProxy() {
  return new Promise((resolve) => {
    try {
      execFile(
        "reg",
        ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
        { windowsHide: true, timeout: 1500 },
        (error, stdout) => {
          if (error || !stdout) return resolve("")
          resolve(parseWindowsProxyOutput(stdout))
        },
      )
    } catch {
      resolve("")
    }
  })
}

function envProxy() {
  return (
    process.env.HTTPS_PROXY ||
    process.env.HTTP_PROXY ||
    process.env.https_proxy ||
    process.env.http_proxy ||
    ""
  ).trim()
}

/** 自动读取系统代理（带 30s 缓存）。没有则返回空串。 */
export async function systemProxy() {
  if (Date.now() - cached.at < CACHE_TTL) return cached.value
  let value = ""
  try {
    if (process.platform === "win32") value = await readWindowsProxy()
  } catch {}
  if (!value) value = envProxy()
  cached = { at: Date.now(), value: value || "" }
  return cached.value
}

/** 手动填写的代理优先；留空则自动取系统代理。 */
export async function resolveProxy(explicit) {
  const manual = typeof explicit === "string" ? explicit.trim() : ""
  if (manual) return manual
  return systemProxy()
}

/** 本地地址不走代理。 */
export function isLocalUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0"
  } catch {
    return false
  }
}

export const _proxyInternal = { parseProxyServer, parseWindowsProxyOutput, envProxy, cached }
