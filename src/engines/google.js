// Google 翻译免费网页接口 (translate_a/single, client=gtx)。不是官方 API，
// 部分网络的出口 IP 会被 Google 拦（429/Sorry 页面），失败时交由上层换其他引擎。

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const ENDPOINT = "https://translate.googleapis.com/translate_a/single"
const TARGETS = { "zh-Hans": "zh-CN", "zh-Hant": "zh-TW" }

export async function translateGoogle(text, { target, signal, proxy } = {}) {
  const source = String(text ?? "").trim()
  if (!source) return ""
  const tl = TARGETS[target] ?? target
  const url = `${ENDPOINT}?client=gtx&sl=auto&dt=t&tl=${encodeURIComponent(tl)}`

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "user-agent": UA,
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
    },
    body: `q=${encodeURIComponent(source)}`,
    signal,
    ...(proxy ? { proxy } : {}),
  })
  if (!response.ok) throw new Error(`Google 翻译失败 (HTTP ${response.status})`)

  const data = await response.json()
  const translated = Array.isArray(data?.[0])
    ? data[0].map((segment) => (Array.isArray(segment) ? segment[0] ?? "" : "")).join("")
    : ""
  if (!translated.trim()) throw new Error("Google 翻译没有返回结果")
  return translated
}
