const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const TARGETS = [
  { value: "zh-Hans", label: "简体中文" },
  { value: "zh-Hant", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
  { value: "fr", label: "Français" },
  { value: "de", label: "Deutsch" },
  { value: "es", label: "Español" },
  { value: "ru", label: "Русский" },
]

const DEFAULT_PREFS = {
  target: "zh-Hans",
  bing: true,
  google: true,
  openai: [],
  ollama: { enabled: true, model: "qwen2.5:7b", baseURL: "http://127.0.0.1:11434", autoStart: true },
  auto: false,
  proxy: "",
}

const PAGE_LIMIT = 20
const MAX_PAGES = 300
const MAX_PARALLEL = 8
const AUTO_LIMIT = 10

module.exports = plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Store = ctx.GetService("Store")
  const I18n = ctx.GetService("I18n")

  const prefsStore = Store.Value("prefs", DEFAULT_PREFS)
  const changed = ctx.CreateSignal()
  let redrawDeferred = false

  function requestRedraw() {
    if (redrawDeferred) return
    redrawDeferred = true
    const run = () => {
      redrawDeferred = false
      changed.Fire()
    }
    try {
      task.defer(run)
    } catch {
      run()
    }
  }

  function reason(error) {
    if (error instanceof Error && error.message) return error.message
    if (error && typeof error === "object" && typeof error.message === "string") return error.message
    return String(error ?? "未知错误")
  }

  // ---- 偏好设置 ---------------------------------------------------------

  function cleanOpenAI(entries) {
    if (!Array.isArray(entries)) return []
    return entries
      .filter((entry) => entry && typeof entry === "object" && typeof entry.id === "string")
      .map((entry) => ({
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : "",
        baseURL: typeof entry.baseURL === "string" ? entry.baseURL : "",
        apiKey: typeof entry.apiKey === "string" ? entry.apiKey : "",
        model: typeof entry.model === "string" ? entry.model : "",
        enabled: entry.enabled !== false,
      }))
  }

  function cleanOllama(raw) {
    const source = raw && typeof raw === "object" ? raw : {}
    return {
      enabled: source.enabled !== false,
      model: typeof source.model === "string" && source.model.trim() ? source.model.trim() : DEFAULT_PREFS.ollama.model,
      baseURL:
        typeof source.baseURL === "string" && source.baseURL.trim() ? source.baseURL.trim() : DEFAULT_PREFS.ollama.baseURL,
      autoStart: source.autoStart !== false,
    }
  }

  function getPrefs() {
    const raw = prefsStore.Get() || {}
    return {
      target: typeof raw.target === "string" && raw.target ? raw.target : DEFAULT_PREFS.target,
      bing: raw.bing !== false,
      google: raw.google !== false,
      openai: cleanOpenAI(raw.openai),
      ollama: cleanOllama(raw.ollama),
      auto: raw.auto === true,
      proxy: typeof raw.proxy === "string" ? raw.proxy : "",
    }
  }

  function updatePrefs(patch) {
    prefsStore.Set(Object.assign({}, getPrefs(), patch))
    changed.Fire()
  }

  prefsStore.Changed.Connect(() => changed.Fire())

  function activeEngines(prefs) {
    const engines = []
    if (prefs.bing) engines.push({ provider: "bing" })
    if (prefs.google) engines.push({ provider: "google" })
    if (prefs.ollama.enabled && prefs.ollama.model) {
      engines.push({
        provider: "ollama",
        baseURL: prefs.ollama.baseURL,
        model: prefs.ollama.model,
        autoStart: prefs.ollama.autoStart,
      })
    }
    for (const entry of prefs.openai) {
      if (!entry.enabled) continue
      const baseURL = entry.baseURL.trim()
      const model = entry.model.trim()
      if (!baseURL || !model) continue
      engines.push({ provider: "openai", baseURL, apiKey: entry.apiKey, model })
    }
    return engines
  }

  // ---- 翻译缓存与队列 ---------------------------------------------------

  const translations = new Map()
  const queue = []
  let running = 0

  function contentKey(source, target) {
    return `${target}\u0000${source}`
  }

  // 大段文本的 key 缓存在 segment 上，避免每次重绘为每条思维链重新拼一个超大字符串
  function segmentContentKey(segment, target) {
    if (segment.keyTarget !== target || typeof segment.key !== "string") {
      segment.key = contentKey(segment.trimmed, target)
      segment.keyTarget = target
    }
    return segment.key
  }

  function responseError(res) {
    const json = res && res.json
    if (json && typeof json === "object") {
      if (typeof json.message === "string" && json.message) return json.message
      if (json.error && typeof json.error === "object" && typeof json.error.message === "string" && json.error.message) {
        return json.error.message
      }
      if (json.data && typeof json.data.message === "string" && json.data.message) return json.data.message
    }
    if (res && typeof res.error === "string" && res.error) return res.error
    if (res && typeof res.status === "number" && res.status) return `HTTP ${res.status}`
    return I18n.T("block.failed")
  }

  function enqueueTranslation(segment, retry) {
    const prefs = getPrefs()
    const key = segmentContentKey(segment, prefs.target)
    const existing = translations.get(key)
    if (existing && (existing.status === "done" || existing.status === "translating")) return
    if (existing && existing.status === "error" && !retry) return
    const engines = activeEngines(prefs)
    if (!engines.length) {
      translations.set(key, { status: "error", error: I18n.T("error.noEngine") })
      requestRedraw()
      return
    }
    for (const job of queue) if (job.key === key) return
    queue.push({ key, text: segment.trimmed, target: prefs.target, engines, proxy: prefs.proxy })
    pumpQueue()
  }

  function pumpQueue() {
    while (running < MAX_PARALLEL && queue.length) {
      const job = queue.shift()
      const existing = translations.get(job.key)
      if (existing && (existing.status === "done" || existing.status === "translating")) continue
      running++
      translations.set(job.key, { status: "translating" })
      requestRedraw()
      task.spawn(async () => {
        try {
          const res = await Server.RpcAsync("thinking-translate", "translate", {
            text: job.text,
            target: job.target,
            proxy: job.proxy,
            engines: job.engines,
          })
          const json = res && res.json
          const unwrapped =
            json && typeof json === "object" && json.output && typeof json.output === "object" ? json.output : json
          if (res && res.ok && unwrapped && typeof unwrapped.text === "string") {
            const elapsedMs = typeof unwrapped.elapsedMs === "number" ? unwrapped.elapsedMs : undefined
            translations.set(job.key, { status: "done", text: unwrapped.text, elapsedMs })
          } else {
            translations.set(job.key, { status: "error", error: responseError(res) })
          }
        } catch (error) {
          translations.set(job.key, { status: "error", error: reason(error) })
        } finally {
          running--
          requestRedraw()
          pumpQueue()
        }
      })
    }
  }

  // ---- 会话消息加载 -----------------------------------------------------

  const states = new Map()

  function newState() {
    return {
      started: false,
      loading: false,
      loaded: false,
      error: "",
      messages: [],
      messageIndex: new Map(),
      nextCursor: null,
      revertMessageID: undefined,
      live: new Map(),
      attempt: 0,
      pendingPath: null,
      pagesLoaded: 0,
      load: null,
      reloadQueued: false,
      reloadFullQueued: false,
      refreshTimer: null,
      refreshFull: false,
      refreshWhenIdle: false,
      lastMessagesVersion: undefined,
      revision: 0,
      segmentsCache: null,
      segmentsRevision: -1,
    }
  }

  function getState(sessionId) {
    let state = states.get(sessionId)
    if (!state) {
      state = newState()
      states.set(sessionId, state)
    }
    return state
  }

  function reasoningParts(content) {
    const parts = []
    if (!Array.isArray(content)) return parts
    for (const part of content) {
      if (!part || part.type !== "reasoning") continue
      const text = typeof part.text === "string" ? part.text : ""
      if (!text.trim()) continue
      const kept = { type: "reasoning", text }
      if (part.time && typeof part.time.created === "number") kept.time = { created: part.time.created }
      parts.push(kept)
    }
    return parts
  }

  function compactMessage(raw) {
    if (!raw || typeof raw !== "object" || raw.type !== "assistant" || typeof raw.id !== "string") return null
    const message = { id: raw.id, type: "assistant", content: reasoningParts(raw.content) }
    if (raw.time && typeof raw.time.created === "number") message.time = { created: raw.time.created }
    return message
  }

  function sameReasoning(left, right) {
    if (left === right) return true
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    for (let i = 0; i < left.length; i++) {
      if (left[i].text !== right[i].text) return false
    }
    return true
  }

  function messageBase(sessionId) {
    return `/api/session/${Server.EncodeUri(sessionId)}/message`
  }

  function messagePath(sessionId, cursor) {
    const base = messageBase(sessionId)
    if (cursor) return `${base}?type=assistant&limit=${PAGE_LIMIT}&cursor=${Server.EncodeUri(cursor)}`
    return `${base}?type=assistant&order=asc&limit=${PAGE_LIMIT}`
  }

  function invalidateSessionMessages(sessionId) {
    try {
      Server.Invalidate(messageBase(sessionId))
    } catch {}
  }

  function releasePage(path) {
    if (!path) return
    const run = () => {
      try {
        Server.Invalidate(path)
      } catch {}
    }
    try {
      task.defer(run)
    } catch {
      run()
    }
  }

  function applyMessage(state, raw) {
    const message = compactMessage(raw)
    if (!message) return false
    const load = state.load
    if (load && load.reset && !load.seen.has(message.id)) {
      load.seen.add(message.id)
      load.order.push(message.id)
    }
    const existing = state.messageIndex.get(message.id)
    if (!existing) {
      state.messages.push(message)
      state.messageIndex.set(message.id, message)
      return true
    }
    const oldCreated = existing.time && typeof existing.time.created === "number" ? existing.time.created : undefined
    const newCreated = message.time ? message.time.created : undefined
    if (oldCreated === newCreated && sameReasoning(existing.content, message.content)) return false
    existing.time = message.time
    existing.content = message.content
    return true
  }

  function applyPage(state, res) {
    let count = 0
    let changedAny = false
    if (Array.isArray(res.items)) {
      count = res.items.length
      for (const item of res.items) {
        if (!item || typeof item.text !== "string") continue
        let raw
        try {
          raw = JSON.parse(item.text)
        } catch {
          continue
        }
        if (applyMessage(state, raw)) changedAny = true
        raw = null
      }
    } else {
      const json = res.json
      const data = Array.isArray(json && json.data) ? json.data : Array.isArray(json) ? json : []
      count = data.length
      for (const raw of data) {
        if (applyMessage(state, raw)) changedAny = true
      }
    }
    const json = res.json && typeof res.json === "object" ? res.json : null
    const cursor = json && json.cursor && typeof json.cursor === "object" ? json.cursor : null
    const next = cursor && typeof cursor.next === "string" && cursor.next ? cursor.next : null
    if (changedAny) {
      state.revision++
      state.segmentsCache = null
    }
    return { count, next }
  }

  function finalizeLoad(state) {
    const load = state.load
    state.load = null
    if (!load || !load.reset) return
    for (const message of state.messages) {
      if (!load.seen.has(message.id)) state.messageIndex.delete(message.id)
    }
    const ordered = []
    for (const id of load.order) {
      const message = state.messageIndex.get(id)
      if (message) ordered.push(message)
    }
    const previous = state.messages
    let orderChanged = ordered.length !== previous.length
    if (!orderChanged) {
      for (let index = 0; index < ordered.length; index++) {
        if (ordered[index] !== previous[index]) {
          orderChanged = true
          break
        }
      }
    }
    if (orderChanged) {
      state.messages = ordered
      state.revision++
      state.segmentsCache = null
    }
  }

  function dropSettledLive(state) {
    for (const [key, live] of state.live) {
      if (!live.ended) continue
      const message = state.messageIndex.get(live.messageID)
      if (!message) continue
      const liveText = live.text.trim()
      const found = (Array.isArray(message.content) ? message.content : []).some((part) => {
        if (!part || part.type !== "reasoning" || typeof part.text !== "string") return false
        const text = part.text.trim()
        return text === liveText || text.startsWith(liveText)
      })
      if (found) state.live.delete(key)
    }
  }

  function beginLoad(sessionId, full) {
    const state = getState(sessionId)
    if (state.loading || state.pendingPath) {
      state.reloadQueued = true
      if (full) state.reloadFullQueued = true
      requestRedraw()
      return
    }
    const reset = !!full || state.loaded || state.messages.length === 0
    state.attempt++
    const attempt = state.attempt
    state.loading = true
    state.error = ""
    state.pagesLoaded = 0
    state.load = reset ? { reset: true, seen: new Set(), order: [] } : { reset: false, seen: null, order: null }
    if (reset) {
      state.nextCursor = null
      invalidateSessionMessages(sessionId)
    }
    state.pendingPath = messagePath(sessionId, reset ? null : state.nextCursor)

    task.spawn(async () => {
      try {
        const sessionResult = await Server.RequestAsync("GET", `/api/session/${Server.EncodeUri(sessionId)}`)
        if (attempt !== state.attempt) return
        if (sessionResult && sessionResult.ok && sessionResult.json && sessionResult.json.data) {
          const revert = sessionResult.json.data.revert
          const next = revert && typeof revert.messageID === "string" ? revert.messageID : undefined
          if (next !== state.revertMessageID) {
            state.revertMessageID = next
            state.revision++
            requestRedraw()
          }
        }
      } catch {}
    })

    requestRedraw()
  }

  function pumpLoad(sessionId) {
    const state = states.get(sessionId)
    if (!state || !state.pendingPath) return
    for (let guard = 0; guard < 8 && state.pendingPath; guard++) {
      const path = state.pendingPath
      const res = Server.Resource(path, state.attempt, true)
      if (!res || res.status === "loading") return
      if (res.status === "error") {
        state.pendingPath = null
        state.loading = false
        state.load = null
        if (!state.loaded) state.error = res.error || "Request failed"
        else state.nextCursor = null
        releasePage(path)
        return
      }
      const page = applyPage(state, res)
      state.pagesLoaded++
      state.nextCursor = page.count > 0 ? page.next : null
      releasePage(path)

      const done = page.count === 0 || !page.next || state.pagesLoaded >= MAX_PAGES
      if (done) {
        finalizeLoad(state)
        state.pendingPath = null
        state.loading = false
        state.loaded = true
        state.error = ""
        dropSettledLive(state)
        if (state.reloadQueued) {
          const nextFull = state.reloadFullQueued
          state.reloadQueued = false
          state.reloadFullQueued = false
          scheduleRefresh(sessionId, 80, nextFull)
        }
        return
      }
      state.pendingPath = messagePath(sessionId, page.next)
    }
    if (state.pendingPath) requestRedraw()
  }

  function loadSession(sessionId, full) {
    beginLoad(sessionId, full)
  }

  function scheduleRefresh(sessionId, delayMs, full) {
    const state = getState(sessionId)
    if (full) state.refreshFull = true
    if (state.refreshTimer) return
    state.refreshTimer = task.delay(Math.max(0.01, delayMs / 1000), () => {
      const pendingFull = !!state.refreshFull
      state.refreshFull = false
      state.refreshTimer = null
      task.spawn(() => {
        loadSession(sessionId, pendingFull)
      })
    })
  }

  function ensureLoaded(sessionId, messagesVersion, busy) {
    const state = getState(sessionId)
    if (!state.started) {
      state.started = true
      state.lastMessagesVersion = messagesVersion
      loadSession(sessionId, true)
      return
    }
    if (messagesVersion !== undefined && messagesVersion !== state.lastMessagesVersion) {
      state.lastMessagesVersion = messagesVersion
      if (!busy) {
        state.refreshWhenIdle = false
        scheduleRefresh(sessionId, 350)
      } else {
        state.refreshWhenIdle = true
      }
    } else if (!busy && state.refreshWhenIdle) {
      state.refreshWhenIdle = false
      scheduleRefresh(sessionId, 350)
    }
  }

  function liveKey(messageID, ordinal) {
    return `${messageID}:${ordinal}`
  }

  // 流式推理增量：直接更新缓存里的段，避免每个 delta 重建整个思维链列表。
  // 不重置 segment.key：流式期间展开的段不会被每帧重翻，结束后 refresh 会翻译最终全文。
  function touchLiveSegment(state, live) {
    const segments = state.segmentsCache
    if (!segments) return
    const text = live.text
    const trimmed = text.trim()
    if (!trimmed) return
    const id = `live:${liveKey(live.messageID, live.ordinal)}`
    let segment = segments.find((item) => item.id === id)
    if (!segment) {
      const prefix = `${live.messageID}:`
      segment = segments.find((item) => {
        if (!item.id.startsWith(prefix)) return false
        const current = item.text.trim()
        return current && (current.startsWith(trimmed) || trimmed.startsWith(current))
      })
    }
    if (segment) {
      if (text.length <= segment.text.length) return
      segment.text = text
      segment.trimmed = trimmed
      return
    }
    segments.push({ id, text, trimmed, created: live.created })
  }

  function buildSegments(sessionId) {
    const state = states.get(sessionId)
    if (!state) return []
    const revert = state.revertMessageID
    const segments = []
    const byMessage = new Map()

    for (const message of state.messages) {
      if (!message || typeof message.id !== "string") continue
      if (revert && !(message.id < revert)) continue
      if (message.type !== "assistant") continue
      const content = Array.isArray(message.content) ? message.content : []
      const messageSegments = []
      for (let index = 0; index < content.length; index++) {
        const part = content[index]
        if (!part || part.type !== "reasoning") continue
        const text = typeof part.text === "string" ? part.text : ""
        const trimmed = text.trim()
        if (!trimmed) continue
        const created =
          (part.time && typeof part.time.created === "number" && part.time.created) ||
          (message.time && typeof message.time.created === "number" && message.time.created) ||
          0
        const segment = { id: `${message.id}:${index}`, text, trimmed, created }
        segments.push(segment)
        messageSegments.push(segment)
      }
      if (messageSegments.length) byMessage.set(message.id, messageSegments)
    }

    const extras = []
    for (const live of state.live.values()) {
      if (!live.text || !live.text.trim()) continue
      if (revert && !(live.messageID < revert)) continue
      const liveText = live.text
      const liveTrim = liveText.trim()
      const candidates = byMessage.get(live.messageID) || []
      let best = null
      let bestScore = -1
      for (const segment of candidates) {
        const text = segment.text.trim()
        if (text === liveTrim) {
          best = segment
          bestScore = Infinity
          break
        }
        if (text.startsWith(liveTrim) || liveTrim.startsWith(text)) {
          const score = Math.min(text.length, liveTrim.length)
          if (score > bestScore) {
            best = segment
            bestScore = score
          }
        }
      }
      if (best) {
        if (liveText.length > best.text.length) {
          best.text = liveText
          best.trimmed = liveTrim
        }
        // 流式段合并进正式消息段后，保留它的展开状态（结束后自动翻译最终全文）
        if (expanded.has(segmentKey(sessionId, { id: `live:${liveKey(live.messageID, live.ordinal)}` }))) {
          expanded.add(segmentKey(sessionId, best))
        }
        continue
      }
      extras.push({
        id: `live:${liveKey(live.messageID, live.ordinal)}`,
        text: liveText,
        trimmed: liveTrim,
        created: live.created,
      })
    }
    extras.sort((left, right) => left.created - right.created)
    for (const extra of extras) segments.push(extra)
    return segments
  }

  // ---- 流式事件 ---------------------------------------------------------

  Server.OnEvent("session.reasoning").Connect((event) => {
    if (!event || !event.data) return
    const data = event.data
    const sessionId = data.sessionID
    if (typeof sessionId !== "string") return
    const state = states.get(sessionId)
    if (!state) return
    const messageID = data.assistantMessageID
    if (typeof messageID !== "string") return
    const ordinal = typeof data.ordinal === "number" ? data.ordinal : 0
    const key = liveKey(messageID, ordinal)
    let live = state.live.get(key)

    if (event.type === "session.reasoning.started") {
      if (!live) {
        state.live.set(key, {
          messageID,
          ordinal,
          text: "",
          created: typeof event.created === "number" ? event.created : Date.now(),
          ended: false,
        })
      }
      return
    }

    if (event.type === "session.reasoning.delta") {
      if (!live) {
        live = { messageID, ordinal, text: "", created: typeof event.created === "number" ? event.created : Date.now(), ended: false }
        state.live.set(key, live)
      }
      if (typeof data.delta === "string" && data.delta) {
        live.text += data.delta
        touchLiveSegment(state, live)
        requestRedraw()
      }
      return
    }

    if (event.type === "session.reasoning.ended") {
      if (!live) {
        live = { messageID, ordinal, text: "", created: typeof event.created === "number" ? event.created : Date.now(), ended: false }
        state.live.set(key, live)
      }
      if (typeof data.text === "string") live.text = data.text
      live.ended = true
      touchLiveSegment(state, live)
      requestRedraw()
      const session = Sessions.Get(sessionId)
      if (session && session.busy) state.refreshWhenIdle = true
      else scheduleRefresh(sessionId, 250)
    }
  })

  Server.OnEvent("session.message.content.updated").Connect((event) => {
    if (!event || !event.data) return
    const data = event.data
    const sessionId = data.sessionID
    if (typeof sessionId !== "string") return
    const state = states.get(sessionId)
    if (!state) return
    const messageID = data.messageID
    if (typeof messageID !== "string" || !Array.isArray(data.content)) return
    const content = reasoningParts(data.content)
    const existing = state.messageIndex.get(messageID)
    if (existing) {
      if (content.length && !sameReasoning(existing.content, content)) {
        existing.content = content
        state.revision++
        state.segmentsCache = null
        requestRedraw()
      }
      return
    }
    if (!content.length) return
    const message = {
      id: messageID,
      type: "assistant",
      content,
      time: { created: typeof event.created === "number" ? event.created : Date.now() },
    }
    state.messages.push(message)
    state.messageIndex.set(messageID, message)
    state.revision++
    state.segmentsCache = null
    requestRedraw()
  })

  Server.OnEvent("session.revert").Connect((event) => {
    if (!event || !event.data) return
    const data = event.data
    const sessionId = data.sessionID
    if (typeof sessionId !== "string") return
    const state = states.get(sessionId)
    if (!state) return
    if (event.type === "session.revert.staged") {
      const revert = data.revert
      state.revertMessageID = revert && typeof revert.messageID === "string" ? revert.messageID : undefined
      state.revision++
      changed.Fire()
    } else if (event.type === "session.revert.cleared") {
      state.revertMessageID = undefined
      state.revision++
      changed.Fire()
    } else if (event.type === "session.revert.committed") {
      state.revertMessageID = undefined
      state.revision++
      changed.Fire()
      scheduleRefresh(sessionId, 100, true)
    }
  })

  Server.OnEvent("session.deleted").Connect((event) => {
    if (!event || !event.data) return
    const data = event.data
    const sessionId = data.sessionID || data.id
    if (typeof sessionId !== "string") return
    const state = states.get(sessionId)
    if (!state) return
    if (state.refreshTimer) {
      try {
        state.refreshTimer.cancel()
      } catch {}
      state.refreshTimer = null
    }
    states.delete(sessionId)
    invalidateSessionMessages(sessionId)
    changed.Fire()
  })

  Sessions.Changed.Connect((session) => {
    if (!session || typeof session.id !== "string") return
    const state = states.get(session.id)
    if (!state) return
    if (session.messagesVersion !== undefined && session.messagesVersion !== state.lastMessagesVersion) {
      state.lastMessagesVersion = session.messagesVersion
      if (session.busy) {
        state.refreshWhenIdle = true
      } else {
        state.refreshWhenIdle = false
        scheduleRefresh(session.id, 350)
      }
    } else if (!session.busy && state.refreshWhenIdle) {
      state.refreshWhenIdle = false
      scheduleRefresh(session.id, 350)
    }
  })

  // ---- 面板交互 ---------------------------------------------------------

  const expanded = new Set()

  function segmentKey(sessionId, segment) {
    return `${sessionId}:${segment.id}`
  }

  function toggleSegment(sessionId, segment) {
    const id = segmentKey(sessionId, segment)
    if (expanded.has(id)) {
      expanded.delete(id)
      changed.Fire()
      return
    }
    expanded.add(id)
    enqueueTranslation(segment, true)
    changed.Fire()
  }

  function toggleExpandAll(sessionId) {
    const state = getState(sessionId)
    const segments = state.segmentsCache || []
    const ids = segments.map((segment) => segmentKey(sessionId, segment))
    const allExpanded = ids.length > 0 && ids.every((id) => expanded.has(id))
    if (allExpanded) for (const id of ids) expanded.delete(id)
    else for (const id of ids) expanded.add(id)
    changed.Fire()
  }

  function translateAll(sessionId) {
    const state = getState(sessionId)
    const segments = state.segmentsCache || []
    for (const segment of segments) enqueueTranslation(segment, true)
  }

  function formatTiming(entry, chars) {
    if (!entry || typeof entry.elapsedMs !== "number" || !isFinite(entry.elapsedMs) || entry.elapsedMs <= 0) return ""
    const seconds = entry.elapsedMs / 1000
    const rate = chars / seconds
    const rateText = rate >= 1000 ? `${(rate / 1000).toFixed(1)}k` : String(Math.round(rate))
    return I18n.T("block.timing", { seconds: seconds.toFixed(seconds < 10 ? 2 : 1), rate: rateText })
  }

  function renderBlock(view, sessionId, segment, index, target) {
    const id = segmentKey(sessionId, segment)
    const isExpanded = expanded.has(id)
    const key = segmentContentKey(segment, target)
    const entry = translations.get(key)
    const status = entry ? entry.status : undefined
    const firstLine = segment.trimmed.split("\n")[0].slice(0, 60)

    const meta = [
      ui.iconButton({
        icon: isExpanded ? "chevron-down" : "chevron-right",
        label: I18n.T(isExpanded ? "block.collapse" : "block.expand"),
        variant: "ghost-muted",
        size: "small",
        expanded: isExpanded,
        disabled: true,
      }),
      ui.text(index + 1, { size: 11, color: "text-weak", weight: "semibold" }),
      ui.text(firstLine, { size: 12, color: "text-weak", grow: 1 }),
    ]

    if (status === "translating") {
      meta.push(ui.loader({ size: 12 }))
    } else if (status === "error") {
      meta.push(
        ui.button({
          text: I18n.T("block.retry"),
          variant: "ghost-muted",
          size: "small",
          onPress: view.Handler(() => enqueueTranslation(segment, true)),
        }),
      )
    } else if (status === "done") {
      meta.push(
        ui.text(formatTiming(entry, segment.trimmed.length) || I18n.T("block.expanded"), { size: 11, color: "text-weak" }),
      )
    } else if (!isExpanded) {
      meta.push(ui.text(I18n.T("block.hint"), { size: 11, color: "text-weak" }))
    }

    const content = []
    if (isExpanded) {
      if (status === "error") {
        content.push(ui.text(entry.error || I18n.T("block.failed"), { size: 12, color: "status-danger" }))
      } else if (status === "translating" || status === undefined) {
        content.push(
          ui.row({ gap: 6, align: "center" }, [
            ui.loader({ size: 14 }),
            ui.text(I18n.T("block.translating"), { size: 12, color: "text-weak" }),
          ]),
        )
      } else if (status === "done" && typeof entry.text === "string") {
        content.push(ui.markdown({ source: entry.text, size: "small", selectable: true }))
      }
    }

    return ui.col({ key: `htt-seg:${segment.id}`, w: "full", gap: 6 }, [
      ui.box({ w: "full", cursor: "pointer", onPress: view.Handler(() => toggleSegment(sessionId, segment)) }, [
        ui.row({ w: "full", gap: 6, align: "center" }, meta),
      ]),
      content.length ? ui.col({ w: "full", gap: 4, pl: 24 }, content) : null,
    ].filter(Boolean))
  }

  function renderPanel(view, props) {
    const sessionId = props.sessionId
    const session = Sessions.Get(sessionId)
    const messagesVersion = session ? session.messagesVersion : undefined
    const busy = !!(session && session.busy)

    ensureLoaded(sessionId, messagesVersion, busy)

    const contentVersion = changed.Version()
    const prefs = getPrefs()
    const target = prefs.target
    const state = getState(sessionId)
    pumpLoad(sessionId)

    let segments = []
    if (state.loaded) {
      if (!state.segmentsCache || state.segmentsRevision !== state.revision) {
        state.segmentsCache = buildSegments(sessionId)
        state.segmentsRevision = state.revision
      }
      segments = state.segmentsCache
    }

    // 展开但还没译文的段自动排队（含切换目标语言后）
    for (const segment of segments) {
      if (!expanded.has(segmentKey(sessionId, segment))) continue
      const entry = translations.get(segmentContentKey(segment, target))
      if (!entry) enqueueTranslation(segment, false)
    }
    // 自动翻译（默认关）：面板可见时翻最新几段
    if (props.active && prefs.auto && segments.length) {
      for (const segment of segments.slice(Math.max(0, segments.length - AUTO_LIMIT))) enqueueTranslation(segment, false)
    }

    let done = 0
    for (const segment of segments) {
      const entry = translations.get(segmentContentKey(segment, target))
      if (entry && entry.status === "done") done++
    }
    const ids = segments.map((segment) => segmentKey(sessionId, segment))
    const allExpanded = ids.length > 0 && ids.every((id) => expanded.has(id))

    const header = ui.row({ key: "htt-header", w: "full", h: 40, px: 12, gap: 8, align: "center" }, [
      ui.text(I18n.T("panel.title"), { weight: "semibold" }),
      ui.text(I18n.T("panel.count", { done, total: segments.length }), { size: 12, color: "text-weak" }),
      ui.spacer({}),
      ui.button({
        text: I18n.T(allExpanded ? "panel.collapseAll" : "panel.expandAll"),
        variant: "ghost-muted",
        size: "small",
        disabled: segments.length === 0,
        onPress: view.Handler(() => toggleExpandAll(sessionId)),
      }),
      ui.button({
        text: I18n.T("panel.all"),
        variant: "ghost-muted",
        size: "small",
        disabled: segments.length === 0,
        onPress: view.Handler(() => translateAll(sessionId)),
      }),
    ])

    let body
    if (!state.loaded && state.loading) {
      body = ui.col({ key: "htt-loading", w: "full", py: 24, align: "center", gap: 8 }, [
        ui.loader({ size: 16 }),
        ui.text(I18n.T("panel.loading"), { size: 12, color: "text-weak" }),
      ])
    } else if (!state.loaded && state.error) {
      body = ui.col({ key: "htt-error", w: "full", py: 24, px: 12, align: "center", gap: 8 }, [
        ui.text(I18n.T("panel.loadError", { error: state.error }), { size: 12, color: "status-danger", textAlign: "center" }),
        ui.button({
          text: I18n.T("panel.retry"),
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => loadSession(sessionId, true)),
        }),
      ])
    } else if (segments.length === 0) {
      body = ui.col({ key: "htt-empty", w: "full", py: 24, align: "center" }, [
        ui.text(I18n.T("panel.empty"), { color: "text-weak", textAlign: "center" }),
      ])
    } else {
      // 降序：最新的思维链排在最上面
      const ordered = segments.slice().reverse()
      const listVersion = `${contentVersion}|${state.revision}|${target}|${I18n.Locale().id}`
      // 虚拟滚动：只构建可见行，几千条思维链也不会卡
      body = ui.col({ key: `htt-list:${sessionId}`, w: "full", grow: 1, minH: 0, scrollY: true, px: 12, py: 10 }, [
        ui.virtualList({
          key: `htt-rows:${sessionId}`,
          w: "full",
          scrollY: false,
          count: ordered.length,
          estimatedRowHeight: 48,
          gap: 14,
          version: listVersion,
          rowKey: (index) => ordered[index].id,
          renderRow: (index) => {
            const segment = ordered[index]
            return segment ? renderBlock(view, sessionId, segment, index, target) : ui.box({})
          },
        }),
      ])
    }

    return ui.col({ key: `htt-panel:${sessionId}`, w: "full", h: "full", minH: 0 }, [header, body])
  }

  // ---- 设置页 -----------------------------------------------------------

  const editors = new Map()

  function editorFor(key, initial, onText) {
    let editor = editors.get(key)
    if (!editor) {
      editor = ctx.CreateEditor(initial && initial.length ? initial : "")
      editor.Changed.Connect((text) => onText(text))
      editors.set(key, editor)
    }
    return editor
  }

  function newOpenAIEntry() {
    const id = `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    return { id, name: "", baseURL: "http://localhost:11434/v1", apiKey: "", model: "", enabled: true }
  }

  function patchOpenAI(id, patch) {
    const prefs = getPrefs()
    updatePrefs({ openai: prefs.openai.map((entry) => (entry.id === id ? Object.assign({}, entry, patch) : entry)) })
  }

  function addOpenAI() {
    const prefs = getPrefs()
    updatePrefs({ openai: prefs.openai.concat([newOpenAIEntry()]) })
  }

  function removeOpenAI(id) {
    const prefs = getPrefs()
    updatePrefs({ openai: prefs.openai.filter((entry) => entry.id !== id) })
  }

  function patchOllama(patch) {
    updatePrefs({ ollama: Object.assign({}, getPrefs().ollama, patch) })
  }

  // Ollama 模型清单（下拉框）+ 后台下载状态
  const ollamaModels = { list: [], at: 0, pull: null, pullSettledAt: 0 }

  function unwrapRpc(res) {
    const json = res && res.json
    return json && typeof json === "object" && json.output && typeof json.output === "object" ? json.output : json
  }

  function refreshOllamaModels(force) {
    if (!force && Date.now() - ollamaModels.at < 10_000) return
    const prefs = getPrefs()
    if (!prefs.ollama.enabled) return
    ollamaModels.at = Date.now()
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync("thinking-translate", "listModels", {
          baseURL: prefs.ollama.baseURL,
          autoStart: prefs.ollama.autoStart,
          proxy: prefs.proxy,
        })
        const unwrapped = unwrapRpc(res)
        if (res && res.ok && unwrapped && Array.isArray(unwrapped.models)) {
          ollamaModels.list = unwrapped.models
          requestRedraw()
        }
      } catch {}
    })
  }

  function pollPull(model) {
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync("thinking-translate", "pullStatus", { model })
        const unwrapped = unwrapRpc(res)
        if (!res || !res.ok || !unwrapped || typeof unwrapped.status !== "string") return
        ollamaModels.pull = {
          model,
          status: unwrapped.status,
          message: typeof unwrapped.message === "string" ? unwrapped.message : "",
          progress: typeof unwrapped.progress === "number" ? unwrapped.progress : 0,
          total: typeof unwrapped.total === "number" ? unwrapped.total : 0,
        }
        if (unwrapped.status === "running") {
          requestRedraw()
          task.delay(0.8, () => pollPull(model))
          return
        }
        ollamaModels.pullSettledAt = Date.now()
        requestRedraw()
        if (unwrapped.status === "done") refreshOllamaModels(true)
      } catch {}
    })
  }

  function startPull(model) {
    const prefs = getPrefs()
    ollamaModels.pull = { model, status: "running", message: "", progress: 0, total: 0 }
    ollamaModels.pullSettledAt = 0
    requestRedraw()
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync("thinking-translate", "pullModel", {
          baseURL: prefs.ollama.baseURL,
          model,
          autoStart: prefs.ollama.autoStart,
          proxy: prefs.proxy,
        })
        const unwrapped = unwrapRpc(res)
        if (!res || !res.ok) {
          const message =
            (unwrapped && typeof unwrapped.message === "string" && unwrapped.message) ||
            (res && typeof res.error === "string" && res.error) ||
            "pull failed"
          ollamaModels.pull = { model, status: "error", message, progress: 0, total: 0 }
          ollamaModels.pullSettledAt = Date.now()
          requestRedraw()
          return
        }
        pollPull(model)
      } catch (error) {
        ollamaModels.pull = { model, status: "error", message: reason(error), progress: 0, total: 0 }
        ollamaModels.pullSettledAt = Date.now()
        requestRedraw()
      }
    })
  }

  function renderSettings(view) {
    const version = `${changed.Version()}|${prefsStore.Version()}|${I18n.Locale().id}`
    return view.Memo("settings", version, () => {
      const prefs = getPrefs()
      refreshOllamaModels(false)

      const rows = [
        ui.settingsRow(
          {
            id: "thinking-translate.target",
            title: I18n.T("settings.target"),
            description: I18n.T("settings.target.description"),
          },
          ui.select({
            value: prefs.target,
            options: TARGETS,
            onChange: view.Handler((event) => {
              if (typeof event.value === "string" && event.value) updatePrefs({ target: event.value })
            }),
          }),
        ),
        ui.settingsRow(
          { id: "thinking-translate.bing", title: I18n.T("settings.bing"), description: I18n.T("settings.bing.description") },
          ui.switch({
            checked: prefs.bing,
            onChange: view.Handler((event) => updatePrefs({ bing: !!event.checked })),
          }),
        ),
        ui.settingsRow(
          { id: "thinking-translate.google", title: I18n.T("settings.google"), description: I18n.T("settings.google.description") },
          ui.switch({
            checked: prefs.google,
            onChange: view.Handler((event) => updatePrefs({ google: !!event.checked })),
          }),
        ),
        ui.settingsRow(
          { id: "thinking-translate.auto", title: I18n.T("settings.auto"), description: I18n.T("settings.auto.description") },
          ui.switch({
            checked: prefs.auto,
            onChange: view.Handler((event) => updatePrefs({ auto: !!event.checked })),
          }),
        ),
        ui.settingsRow(
          { id: "thinking-translate.proxy", title: I18n.T("settings.proxy"), description: I18n.T("settings.proxy.description") },
          ui.field({
            editor: editorFor("proxy", prefs.proxy, (text) => updatePrefs({ proxy: text })),
            placeholder: "http://127.0.0.1:7897",
            size: "small",
          }),
        ),
      ]

      const ollamaOptions = ollamaModels.list.map((entry) => ({
        value: entry.name,
        label: `${entry.name}（${I18n.T(entry.installed ? "settings.ollama.installed" : "settings.ollama.notInstalled")}${
          entry.sizeHint ? " " + entry.sizeHint : ""
        }）`,
      }))

      const ollamaRows = [
        ui.settingsRow(
          {
            id: "thinking-translate.ollama.enabled",
            title: I18n.T("settings.ollama.enabled"),
            description: I18n.T("settings.ollama.description"),
          },
          ui.switch({
            checked: prefs.ollama.enabled,
            onChange: view.Handler((event) => patchOllama({ enabled: !!event.checked })),
          }),
        ),
        ui.settingsRow(
          {
            id: "thinking-translate.ollama.model",
            title: I18n.T("settings.ollama.model"),
            description: I18n.T("settings.ollama.model.description"),
          },
          ui.select({
            value: prefs.ollama.model,
            options: ollamaOptions,
            placeholder: prefs.ollama.model,
            onChange: view.Handler((event) => {
              if (typeof event.value !== "string" || !event.value) return
              const value = event.value
              patchOllama({ model: value })
              const entry = ollamaModels.list.find((item) => item.name === value)
              if (entry && !entry.installed) startPull(value)
            }),
          }),
        ),
        ui.settingsRow(
          {
            id: "thinking-translate.ollama.baseURL",
            title: I18n.T("settings.ollama.baseURL"),
            description: I18n.T("settings.ollama.baseURL.description"),
          },
          ui.field({
            editor: editorFor("ollama:baseURL", prefs.ollama.baseURL, (text) => patchOllama({ baseURL: text })),
            placeholder: "http://127.0.0.1:11434",
            size: "small",
          }),
        ),
        ui.settingsRow(
          {
            id: "thinking-translate.ollama.autoStart",
            title: I18n.T("settings.ollama.autoStart"),
            description: I18n.T("settings.ollama.autoStart.description"),
          },
          ui.switch({
            checked: prefs.ollama.autoStart,
            onChange: view.Handler((event) => patchOllama({ autoStart: !!event.checked })),
          }),
        ),
      ]

      const pull = ollamaModels.pull
      if (pull) {
        if (pull.status === "running") {
          const percent = pull.total > 0 ? Math.min(100, Math.round((pull.progress / pull.total) * 100)) : 0
          const size =
            pull.total > 0 ? `${(pull.progress / 1e6).toFixed(1)} / ${(pull.total / 1e6).toFixed(1)} MB` : pull.message || ""
          ollamaRows.push(
            ui.settingsRow(
              { id: "thinking-translate.ollama.pull", title: I18n.T("settings.ollama.pulling"), description: pull.model },
              ui.row({ gap: 6, align: "center" }, [
                ui.loader({ size: 12 }),
                ui.text(`${percent}% ${size}`.trim(), { size: 12, color: "text-weak" }),
              ]),
            ),
          )
        } else if (pull.status === "done") {
          ollamaRows.push(
            ui.settingsRow({
              id: "thinking-translate.ollama.pull",
              title: I18n.T("settings.ollama.pullDone", { model: pull.model }),
            }),
          )
          if (ollamaModels.pullSettledAt && Date.now() - ollamaModels.pullSettledAt > 6000) ollamaModels.pull = null
        } else if (pull.status === "error") {
          ollamaRows.push(
            ui.settingsRow({
              id: "thinking-translate.ollama.pull",
              title: I18n.T("settings.ollama.pullError", { error: pull.message || "unknown" }),
            }),
          )
          if (ollamaModels.pullSettledAt && Date.now() - ollamaModels.pullSettledAt > 15000) ollamaModels.pull = null
        } else if (pull.status === "unknown") {
          ollamaModels.pull = null
        }
      }

      const openaiBlocks = prefs.openai.map((entry) => {
        const id = entry.id
        const nameEditor = editorFor(`o:${id}:name`, entry.name, (text) => patchOpenAI(id, { name: text }))
        const baseEditor = editorFor(`o:${id}:baseURL`, entry.baseURL, (text) => patchOpenAI(id, { baseURL: text }))
        const keyEditor = editorFor(`o:${id}:apiKey`, entry.apiKey, (text) => patchOpenAI(id, { apiKey: text }))
        const modelEditor = editorFor(`o:${id}:model`, entry.model, (text) => patchOpenAI(id, { model: text }))

        return ui.col({ key: `o:${id}`, w: "full", gap: 8, p: 12, border: "border-weak", radius: 6 }, [
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.field({
              editor: nameEditor,
              placeholder: I18n.T("settings.openai.name"),
              size: "small",
              grow: 1,
            }),
            ui.switch({
              checked: entry.enabled,
              onChange: view.Handler((event) => patchOpenAI(id, { enabled: !!event.checked })),
            }),
            ui.button({
              text: I18n.T("settings.openai.remove"),
              variant: "ghost-muted",
              size: "small",
              onPress: view.Handler(() => removeOpenAI(id)),
            }),
          ]),
          ui.field({ editor: baseEditor, placeholder: I18n.T("settings.openai.baseURL"), size: "small", w: "full" }),
          ui.row({ w: "full", gap: 8 }, [
            ui.field({
              editor: keyEditor,
              placeholder: I18n.T("settings.openai.apiKey"),
              size: "small",
              secure: true,
              grow: 1,
            }),
            ui.field({
              editor: modelEditor,
              placeholder: I18n.T("settings.openai.model"),
              size: "small",
              grow: 1,
            }),
          ]),
        ])
      })

      return ui.col({ w: "full", gap: 16, pb: 24 }, [
        ui.settingsList({ title: I18n.T("settings.section") }, rows),
        ui.settingsList({ title: I18n.T("settings.section.ollama") }, ollamaRows),
        ui.settingsList({ title: I18n.T("settings.section.openai") }, [
          ui.settingsRow({
            id: "thinking-translate.openai",
            title: I18n.T("settings.section.openai"),
            description: I18n.T("settings.openai.description"),
          }),
          ...openaiBlocks,
          ui.row({ w: "full", px: 12, pb: 12 }, [
            ui.button({
              text: I18n.T("settings.openai.add"),
              variant: "outline",
              size: "small",
              onPress: view.Handler(() => addOpenAI()),
            }),
          ]),
        ]),
      ])
    })
  }

  // ---- 注册贡献 ---------------------------------------------------------

  ctx.AddPanel({
    id: "thinking-translate",
    title: I18n.T("panel.title"),
    description: I18n.T("panel.description"),
    order: 60,
    width: 440,
    launcher: true,
    fallback: true,
    mobile: { title: I18n.T("panel.title"), order: 60, kind: "menu" },
    onClose: () => {
      changed.Fire()
    },
    render: renderPanel,
  })

  ctx.AddCommand({
    id: "toggle",
    title: I18n.T("command.toggle"),
    bind: "mod+alt+t",
    requiresSession: true,
    enabled: () => !!Sessions.Routed(),
    run: () => {
      const session = Sessions.Routed()
      if (!session) return false
      Layout.TogglePanel("thinking-translate", { sessionId: session.id })
      return true
    },
  })

  ctx.AddSettingsPage({
    id: "thinking-translate",
    title: I18n.T("settings.title"),
    description: I18n.T("settings.description"),
    entries: [
      { id: "thinking-translate.target", title: I18n.T("settings.target"), description: I18n.T("settings.target.description") },
      { id: "thinking-translate.bing", title: I18n.T("settings.bing"), description: I18n.T("settings.bing.description") },
      { id: "thinking-translate.google", title: I18n.T("settings.google"), description: I18n.T("settings.google.description") },
      { id: "thinking-translate.auto", title: I18n.T("settings.auto"), description: I18n.T("settings.auto.description") },
      { id: "thinking-translate.proxy", title: I18n.T("settings.proxy"), description: I18n.T("settings.proxy.description") },
      {
        id: "thinking-translate.ollama.enabled",
        title: I18n.T("settings.ollama.enabled"),
        description: I18n.T("settings.ollama.description"),
      },
      {
        id: "thinking-translate.ollama.model",
        title: I18n.T("settings.ollama.model"),
        description: I18n.T("settings.ollama.model.description"),
      },
      {
        id: "thinking-translate.ollama.baseURL",
        title: I18n.T("settings.ollama.baseURL"),
        description: I18n.T("settings.ollama.baseURL.description"),
      },
      {
        id: "thinking-translate.ollama.autoStart",
        title: I18n.T("settings.ollama.autoStart"),
        description: I18n.T("settings.ollama.autoStart.description"),
      },
      { id: "thinking-translate.openai", title: I18n.T("settings.section.openai"), description: I18n.T("settings.openai.description") },
    ],
    render: renderSettings,
  })
})
