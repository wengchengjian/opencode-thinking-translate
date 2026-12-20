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

export function languageName(target) {
  return LANG_NAMES[target] ?? target
}

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/g
const KANA = /[\u3040-\u30ff]/g
const LATIN = /[A-Za-z]/g

/** 文本是否以中文为主：汉字至少占「汉字+拉丁字母」的三分之一，且不是日语假名文本。 */
export function isMostlyChinese(text) {
  const value = String(text ?? "")
  const cjk = (value.match(CJK) || []).length
  if (!cjk) return false
  const kana = (value.match(KANA) || []).length
  if (kana > cjk) return false
  const latin = (value.match(LATIN) || []).length
  return cjk * 2 >= latin
}

/** 原文已经是目标语言时无需翻译（目前覆盖简体中文目标）。 */
export function alreadyInTarget(text, target) {
  return (target === "zh-Hans" || target === "zh-CN") && isMostlyChinese(text)
}
