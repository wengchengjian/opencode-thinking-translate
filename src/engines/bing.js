// Bing 网页翻译接口 (ttranslatev3)。不是官方 API：页面 token 需要抓取和续期。
// 适配自 XH-Jie666/opencode-reasoning-translate（MIT），精简了 Azure 与缓存部分。

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const HOSTS = ["cn.bing.com", "www.bing.com"]
// Bing 网页接口会吞掉 "+"，先换成占位符再还原，避免 1+1、diff 之类被改坏
const PLUS = "⟦P⟧"
// 并发上限实测：4→929、8→1764、12→2414、16→2594 字符/秒，12 是甜点
const MAX_CONCURRENCY = 12

let session = null
let opening = null
let active = 0
const waiting = []

function acquire() {
  if (active < MAX_CONCURRENCY) {
    active += 1
    return Promise.resolve()
  }
  return new Promise((resolve) => waiting.push(() => {
    active += 1
    resolve()
  }))
}

function release() {
  active -= 1
  const next = waiting.shift()
  if (next) next()
}

async function openSession(proxy) {
  let failure
  for (const host of HOSTS) {
    try {
      const response = await fetch(`https://${host}/translator`, {
        headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
        ...(proxy ? { proxy } : {}),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const html = await response.text()
      const ig = /IG:"([^"]+)"/.exec(html)?.[1]
      const iid = /data-iid="([^"]+)"/.exec(html)?.[1]
      const abuse = /params_AbusePreventionHelper\s*=\s*\[([^\]]+)\]/.exec(html)?.[1]
      if (!ig || !iid || !abuse) throw new Error("could not read the translator page")

      const [key, token] = abuse.split(",").map((value) => value.trim().replace(/^"|"$/g, ""))
      if (!key || !token) throw new Error("could not read the translator token")

      const cookie = (response.headers.getSetCookie?.() ?? []).map((value) => value.split(";")[0]).join("; ")
      return { host, cookie, ig, iid, key, token, counter: 0, expires: Date.now() + 40 * 60_000 }
    } catch (error) {
      failure = error
    }
  }
  throw failure instanceof Error ? failure : new Error("Bing 翻译不可达")
}

async function ensure(force, proxy) {
  if (!force && session && session.expires > Date.now()) return session
  if (opening) return opening
  opening = openSession(proxy)
    .then((next) => {
      session = next
      return next
    })
    .finally(() => {
      opening = null
    })
  return opening
}

async function bingRequest(current, text, target, signal, proxy) {
  current.counter += 1
  const url =
    `https://${current.host}/ttranslatev3?isVertical=1&&IG=${encodeURIComponent(current.ig)}` +
    `&IID=${encodeURIComponent(`${current.iid}.${current.counter}`)}`

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "user-agent": UA,
      "accept-language": "en-US,en;q=0.9",
      "content-type": "application/x-www-form-urlencoded",
      cookie: current.cookie,
      referer: `https://${current.host}/translator`,
      origin: `https://${current.host}`,
    },
    body: new URLSearchParams({
      fromLang: "auto-detect",
      to: target,
      text,
      token: current.token,
      key: current.key,
    }),
    signal,
    ...(proxy ? { proxy } : {}),
  })

  const body = await response.text()
  let payload
  try {
    payload = JSON.parse(body)
  } catch {
    throw new Error(`Bing 没有返回翻译结果 (HTTP ${response.status})`)
  }
  const translated = payload?.[0]?.translations?.[0]?.text
  if (typeof translated !== "string" || !translated) {
    throw new Error(`Bing 没有返回翻译结果 (HTTP ${response.status})`)
  }
  return translated
}

export async function translateBing(text, { target, signal, proxy } = {}) {
  const source = String(text ?? "").trim()
  if (!source) return ""
  await acquire()
  try {
    const guarded = source.replace(/\+/g, PLUS)
    let current = await ensure(false, proxy)
    let translated
    try {
      translated = await bingRequest(current, guarded, target, signal, proxy)
    } catch (error) {
      if (signal?.aborted) throw error
      const refreshed = await ensure(true, proxy)
      translated = await bingRequest(refreshed, guarded, target, signal, proxy)
    }
    return guarded === source ? translated : translated.split(PLUS).join("+")
  } finally {
    release()
  }
}

/** 预热：后台打开 Bing 会话（抓页面 token 约 1s），让第一次翻译不用等。 */
export async function warmupBing(proxy) {
  try {
    await ensure(false, proxy)
  } catch {}
}
