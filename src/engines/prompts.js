import { languageName } from "./lang.js"

// 各翻译模型专用的指令格式（来自官方模型卡）
const LANG_CODES = {
  "zh-Hans": { name: "Chinese", code: "zh" },
  "zh-Hant": { name: "Traditional Chinese", code: "zh-TW" },
  en: { name: "English", code: "en" },
  ja: { name: "Japanese", code: "ja" },
  ko: { name: "Korean", code: "ko" },
  fr: { name: "French", code: "fr" },
  de: { name: "German", code: "de" },
  es: { name: "Spanish", code: "es" },
  ru: { name: "Russian", code: "ru" },
}

function detectSource(text) {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
  const latin = (text.match(/[A-Za-z]/g) || []).length
  if (cjk > latin) return LANG_CODES["zh-Hans"]
  return LANG_CODES.en
}

/**
 * 按模型名选择发给 Ollama 的 messages：
 * - TranslateGemma：官方要求的单条 user 消息格式（正文前两个空行）
 * - HY-MT / Hunyuan-MT：官方 "Translate the following segment into ..." 格式
 * - 其它通用模型：系统提示 + 用户文本
 */
export function ollamaMessages(model, target, source) {
  const name = String(model ?? "").toLowerCase()

  if (name.includes("translategemma")) {
    const from = detectSource(source)
    const to = LANG_CODES[target] ?? { name: languageName(target), code: target }
    const prompt =
      `You are a professional ${from.name} (${from.code}) to ${to.name} (${to.code}) translator. ` +
      `Your goal is to accurately convey the meaning and nuances of the original ${from.name} text while adhering to ${to.name} grammar, vocabulary, and cultural sensitivities. ` +
      `Produce only the ${to.name} translation, without any additional explanations or commentary. ` +
      `Please translate the following ${from.name} text into ${to.name}:\n\n\n${source}`
    return [{ role: "user", content: prompt }]
  }

  if (name.includes("hy-mt") || name.includes("hunyuan-mt")) {
    return [
      {
        role: "user",
        content: `Translate the following segment into ${languageName(target)}, without additional explanation.\n\n${source}`,
      },
    ]
  }

  return [
    {
      role: "system",
      content: `You are a translation engine. Translate the user's text into ${languageName(target)}. Keep the original line breaks and markdown. Output only the translation, no explanations.`,
    },
    { role: "user", content: source },
  ]
}
