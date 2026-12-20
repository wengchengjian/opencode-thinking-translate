import test from "node:test"
import assert from "node:assert/strict"
import { sliceText } from "../src/slice.js"

test("short text stays a single translatable piece", () => {
  assert.deepEqual(sliceText("Hello world."), [{ text: "Hello world.", translate: true }])
})

test("fenced code blocks are kept untranslated and in order", () => {
  const text = "Before\n\n\`\`\`js\nconsole.log(1)\n\`\`\`\n\nAfter"
  const pieces = sliceText(text)
  assert.equal(pieces.length, 3)
  assert.deepEqual(pieces[0], { text: "Before", translate: true })
  assert.equal(pieces[1].translate, false)
  assert.match(pieces[1].text, /console\.log\(1\)/)
  assert.deepEqual(pieces[2], { text: "After", translate: true })
})

test("unclosed code fence is kept as code", () => {
  const text = "Intro\n\`\`\`\nconst x = 1"
  const pieces = sliceText(text)
  assert.equal(pieces.length, 2)
  assert.equal(pieces[0].translate, true)
  assert.equal(pieces[1].translate, false)
})

test("long prose is split into pieces no longer than maxLen", () => {
  const sentence = "This is a sentence that should be translated. "
  const text = sentence.repeat(60)
  const pieces = sliceText(text, 200)
  assert.ok(pieces.length > 1)
  for (const piece of pieces) {
    assert.equal(piece.translate, true)
    assert.ok(piece.text.length <= 200, "piece length " + piece.text.length)
  }
  const rejoined = pieces.map((p) => p.text).join(" ")
  assert.equal(rejoined.replace(/\s+/g, " ").trim(), text.trim())
})

test("a single overlong sentence is hard split", () => {
  const word = "abcdefghij"
  const text = Array.from({ length: 100 }, (_, i) => word + i).join(" ")
  const pieces = sliceText(text, 200)
  assert.ok(pieces.length > 1)
  for (const piece of pieces) assert.ok(piece.text.length <= 200)
})

test("chinese sentences split on full-width punctuation", () => {
  const text = "第一句话。第二句话！第三句话？第四句话"
  const pieces = sliceText(text.repeat(50), 100)
  assert.ok(pieces.length > 1)
  for (const piece of pieces) assert.ok(piece.text.length <= 100)
})
