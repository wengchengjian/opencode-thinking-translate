const MAX_CHUNK = 800

/**
 * 把一段文本切成有序的翻译分片。围栏代码块保持原样、不送翻译。
 * 返回 [{ text, translate }]：
 * - translate=false 的分片原样保留
 * - translate=true 的分片交给翻译引擎，翻译后按原顺序用换行拼回
 */
export function sliceText(text, maxLen = MAX_CHUNK) {
  const pieces = []
  const source = typeof text === "string" ? text : ""
  const lines = source.split("\n")
  let buffer = []
  let fence = null

  const flushProse = () => {
    if (!buffer.length) return
    const prose = buffer.join("\n")
    buffer = []
    for (const piece of sliceProse(prose, maxLen)) pieces.push(piece)
  }

  for (const line of lines) {
    const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (!fence) {
      if (match) {
        flushProse()
        fence = match[1]
        buffer.push(line)
      } else {
        buffer.push(line)
      }
      continue
    }
    buffer.push(line)
    const trimmed = line.trim()
    if (match && match[1][0] === fence[0] && match[1].length >= fence.length && trimmed === match[1]) {
      pieces.push({ text: buffer.join("\n"), translate: false })
      buffer = []
      fence = null
    }
  }

  if (buffer.length) {
    // 未闭合的代码围栏也按代码保留，避免把半截代码送去翻译
    if (fence) pieces.push({ text: buffer.join("\n"), translate: false })
    else for (const piece of sliceProse(buffer.join("\n"), maxLen)) pieces.push(piece)
  }

  return pieces
}

function sliceProse(text, maxLen) {
  const pieces = []
  for (const paragraph of text.split(/\n\s*\n/)) {
    const trimmed = paragraph.trim()
    if (!trimmed) continue
    if (trimmed.length <= maxLen) {
      pieces.push({ text: trimmed, translate: true })
      continue
    }
    for (const chunk of chunkParagraph(trimmed, maxLen)) pieces.push({ text: chunk, translate: true })
  }
  return pieces
}

const SENTENCE_END = new Set(["。", "！", "？", "!", "?"])

function splitSentences(text) {
  const out = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (SENTENCE_END.has(ch)) {
      out.push(text.slice(start, i + 1))
      start = i + 1
    } else if (ch === "." && (i + 1 >= text.length || /\s/.test(text[i + 1]))) {
      out.push(text.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < text.length) out.push(text.slice(start))
  return out
}

function chunkParagraph(text, maxLen) {
  const chunks = []
  let current = ""
  const push = () => {
    const value = current.trim()
    if (value) chunks.push(value)
    current = ""
  }
  for (const sentence of splitSentences(text)) {
    if (sentence.length > maxLen) {
      push()
      for (const piece of hardSplit(sentence, maxLen)) {
        if (piece) chunks.push(piece)
      }
      continue
    }
    if (current.length + sentence.length > maxLen) push()
    current += sentence
  }
  push()
  return chunks
}

function hardSplit(sentence, maxLen) {
  const out = []
  let rest = sentence
  while (rest.length > maxLen) {
    let cut = maxLen
    for (let i = maxLen; i > maxLen * 0.5; i--) {
      if (/[\s,，、;；]/.test(rest[i])) {
        cut = i + 1
        break
      }
    }
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut)
  }
  if (rest.trim()) out.push(rest.trim())
  return out
}

export const _internal = { splitSentences, chunkParagraph, hardSplit, MAX_CHUNK }
