// OpenAI 兼容通道：本地模型（Ollama / LM Studio）和云端 API（DeepSeek 等）都走这里。

const LANG_NAMES = {
  "zh-Hans": "Simplified Chinese",
  "zh-Hant": "Traditional Chinese",
  en: "English",
  ja: "Japanese",
  ko: "Korean",
  fr: "French",
  de: "German",
  es: "Spanish",
  ru: "Russian",
}

function languageName(target) {
  return LANG_NAMES[target] ?? target
}

export async function translateOpenAI(text, { target, signal, proxy, config } = {}) {
  const source = String(text ?? "").trim()
  if (!source) return ""
  const base = String(config?.baseURL ?? "").trim().replace(/\/+$/, "")
  const model = String(config?.model ?? "").trim()
  if (!base) throw new Error("OpenAI 兼容引擎没有配置 Base URL")
  if (!model) throw new Error("OpenAI 兼容引擎没有配置模型")
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`
  const apiKey = typeof config?.apiKey === "string" ? config.apiKey.trim() : ""

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      stream: false,
      messages: [
        {
          role: "system",
          content: `You are a translation engine. Translate the user's text into ${languageName(target)}. Keep the original line breaks and markdown. Output only the translation, no explanations.`,
        },
        { role: "user", content: source },
      ],
    }),
    signal,
    ...(proxy ? { proxy } : {}),
  })

  if (!response.ok) {
    let detail = ""
    try {
      detail = (await response.text()).slice(0, 200)
    } catch {}
    throw new Error(`OpenAI 兼容引擎失败 (HTTP ${response.status}${detail ? ": " + detail : ""})`)
  }

  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  let out = ""
  if (typeof content === "string") out = content
  else if (Array.isArray(content)) out = content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("")
  out = out.trim()
  if (!out) throw new Error("OpenAI 兼容引擎没有返回译文")
  return out
}
