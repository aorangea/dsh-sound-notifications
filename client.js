window.__ModuleLoader__.load({
  id: 'dsh-notifications',
  factory(require) {
    const module = { exports: {} }
    const React = require('react')
    const h = React.createElement

    const STORAGE_KEY = 'dsh-notifications:prefs:v1'
    const SOUNDS_KEY = 'dsh-notifications:sounds:v1'
    // Keys written by the plugin before it was renamed to dsh-notifications.
    const LEGACY_STORAGE_KEY = 'dsh-sound-notifications:prefs:v1'
    const LEGACY_SOUNDS_KEY = 'dsh-sound-notifications:sounds:v1'
    const DEFAULT_PREFS = {
      enabled: true,
      volume: 0.55,
      taskbarFlash: true,
      titleBlink: true,
    }
    const API_BASE = '/api/notifications'
    const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
    const SOUND_EVENTS = ['completion', 'question', 'approval']
    const TASKBAR_FLASH_EVENTS = ['completion', 'approval']
    const AUDIO_EXTENSIONS = ['wav', 'mp3', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'webm']

    const EVENT_META = {
      completion: {
        title: '任务完成',
        description: '任务运行结束（完成或失败）时播放',
        builtin: '备用合成音 · 上行三音',
      },
      question: {
        title: '助手提问',
        description: '助手停下来等你回答时播放',
        builtin: '备用合成音 · 下行两音',
      },
      approval: {
        title: '授权 / 计划确认',
        description: '工具授权、计划确认等阻塞操作时播放',
        builtin: '备用合成音 · 急促三音',
      },
    }

    const PRESETS = {
      completion: {
        wave: 'triangle',
        gain: 1,
        notes: [
          [523.25, 0, 0.14],
          [659.25, 0.14, 0.16],
          [783.99, 0.30, 0.30],
        ],
      },
      question: {
        wave: 'sine',
        gain: 0.95,
        notes: [
          [880, 0, 0.16],
          [587.33, 0.18, 0.30],
        ],
      },
      approval: {
        wave: 'triangle',
        gain: 1,
        notes: [
          [440, 0, 0.12],
          [440, 0.17, 0.12],
          [554.37, 0.34, 0.24],
        ],
      },
    }

    const PRIORITY = { completion: 1, question: 2, approval: 3 }

    function clampVolume(value) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return DEFAULT_PREFS.volume
      return Math.min(1, Math.max(0, numeric))
    }

    function builtinChoice(kind) {
      return { source: 'builtin', name: kind }
    }

    function defaultChoice(kind) {
      return builtinChoice(kind)
    }

    function isSafeFileName(name) {
      return (
        typeof name === 'string' &&
        name.length > 0 &&
        name.length <= 200 &&
        !name.includes('/') &&
        !name.includes('\\') &&
        !name.includes('\0')
      )
    }

    function normalizeChoice(kind, value) {
      if (
        value &&
        typeof value === 'object' &&
        value.source === 'file' &&
        isSafeFileName(value.name)
      ) {
        return { source: 'file', name: value.name }
      }
      if (
        value &&
        typeof value === 'object' &&
        value.source === 'builtin' &&
        value.name === kind
      ) {
        return builtinChoice(kind)
      }
      return defaultChoice(kind)
    }

    function normalizeSounds(raw) {
      const sounds = {}
      for (const kind of SOUND_EVENTS) {
        sounds[kind] = normalizeChoice(kind, raw?.[kind])
      }
      return sounds
    }

    function cloneSounds(sounds) {
      return Object.fromEntries(
        SOUND_EVENTS.map((kind) => {
          const choice = sounds?.[kind] ?? defaultChoice(kind)
          return [kind, { source: choice.source, name: choice.name }]
        }),
      )
    }

    function loadPreferences(win) {
      let saved = null
      let savedSounds = null
      try {
        const raw =
          win.localStorage?.getItem(STORAGE_KEY) ??
          win.localStorage?.getItem(LEGACY_STORAGE_KEY) ??
          'null'
        saved = JSON.parse(raw)
      } catch {
        saved = null
      }
      try {
        const raw =
          win.localStorage?.getItem(SOUNDS_KEY) ??
          win.localStorage?.getItem(LEGACY_SOUNDS_KEY) ??
          'null'
        savedSounds = JSON.parse(raw)
      } catch {
        savedSounds = null
      }
      return {
        enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : DEFAULT_PREFS.enabled,
        volume: saved?.volume === undefined ? DEFAULT_PREFS.volume : clampVolume(saved.volume),
        taskbarFlash:
          typeof saved?.taskbarFlash === 'boolean'
            ? saved.taskbarFlash
            : DEFAULT_PREFS.taskbarFlash,
        titleBlink:
          typeof saved?.titleBlink === 'boolean' ? saved.titleBlink : DEFAULT_PREFS.titleBlink,
        sounds: normalizeSounds(savedSounds),
      }
    }

    function savePreferences(win, prefs) {
      try {
        win.localStorage?.setItem(
          STORAGE_KEY,
          JSON.stringify({
            enabled: prefs.enabled,
            volume: prefs.volume,
            taskbarFlash: prefs.taskbarFlash,
            titleBlink: prefs.titleBlink,
          }),
        )
        win.localStorage?.setItem(SOUNDS_KEY, JSON.stringify(cloneSounds(prefs.sounds)))
      } catch {
        // Preferences are best-effort; private/storage-denied windows still get sound.
      }
    }

    function choiceValue(choice) {
      return `${choice.source}:${choice.name}`
    }

    function choiceFromValue(value, kind) {
      const raw = String(value ?? '')
      if (raw.startsWith('file:')) {
        return normalizeChoice(kind, { source: 'file', name: raw.slice(5) })
      }
      return normalizeChoice(kind, { source: 'builtin', name: kind })
    }

    function sameChoice(left, right) {
      return left?.source === right?.source && left?.name === right?.name
    }

    function describeChoice(choice) {
      if (choice.source === 'file') return `自定义 · ${choice.name}`
      return '备用合成音'
    }

    function hasFetch(win) {
      return typeof win.fetch === 'function'
    }

    async function requestJson(win, suffix, options = {}) {
      if (!hasFetch(win)) throw new Error('当前页面无法连接 DSH Host')
      const response = await win.fetch(`${API_BASE}${suffix}`, {
        credentials: 'same-origin',
        ...options,
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || `请求失败（${response.status}）`)
      }
      return payload
    }

    function jsonPost(body) {
      return {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    }

    function base64FromArrayBuffer(win, buffer) {
      const bytes = new Uint8Array(buffer)
      const chunkSize = 0x8000
      let binary = ''
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
      }
      return win.btoa(binary)
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes)) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }

    function createAudioEngine(win) {
      let audio = null
      let unavailable = false
      let nextStartAt = 0
      const bufferCache = new Map()

      function getAudioContext() {
        return win.AudioContext || win.webkitAudioContext || null
      }

      function ensureContext() {
        if (audio) return audio
        const AudioContextClass = getAudioContext()
        if (!AudioContextClass) {
          unavailable = true
          return null
        }
        try {
          audio = new AudioContextClass()
          return audio
        } catch {
          unavailable = true
          return null
        }
      }

      function unlock() {
        const context = ensureContext()
        if (!context) return
        try {
          if (context.state !== 'running' && context.state !== 'closed') {
            const resumed = context.resume?.()
            if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
          }
        } catch {
          // A later pointer/key gesture can retry.
        }
      }

      async function resumeForPreview() {
        const context = ensureContext()
        if (!context || typeof context.resume !== 'function') return null
        try {
          if (context.state !== 'running') await context.resume()
          return context.state === 'running' ? context : null
        } catch {
          return null
        }
      }

      function play(kind, prefs) {
        if (!prefs.enabled || prefs.volume <= 0) return false
        const preset = PRESETS[kind]
        if (!preset) return false
        const context = ensureContext()
        if (!context) return false
        if (context.state !== 'running') {
          unlock()
          return false
        }

        try {
          const origin = Math.max(context.currentTime + 0.02, nextStartAt)
          const peak = Math.max(0.001, prefs.volume * 0.32 * preset.gain)
          for (const [frequency, offset, duration] of preset.notes) {
            const oscillator = context.createOscillator()
            const envelope = context.createGain()
            const startAt = origin + offset

            oscillator.type = preset.wave
            oscillator.frequency.setValueAtTime(frequency, startAt)
            envelope.gain.setValueAtTime(0.0001, startAt)
            envelope.gain.exponentialRampToValueAtTime(peak, startAt + 0.025)
            envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)

            oscillator.connect(envelope)
            envelope.connect(context.destination)
            oscillator.start(startAt)
            oscillator.stop(startAt + duration + 0.03)
          }
          const presetDuration = Math.max(
            ...preset.notes.map(([, offset, duration]) => offset + duration),
          )
          nextStartAt = origin + presetDuration + 0.06
          return true
        } catch {
          return false
        }
      }

      function decodeBytes(context, bytes) {
        return new Promise((resolve, reject) => {
          let settled = false
          const ok = (value) => {
            if (settled) return
            settled = true
            resolve(value)
          }
          const fail = (error) => {
            if (settled) return
            settled = true
            reject(error)
          }
          try {
            const task = context.decodeAudioData(bytes.slice(0), ok, fail)
            if (task && typeof task.then === 'function') task.then(ok, fail)
          } catch (error) {
            fail(error)
          }
        })
      }

      function loadBuffer(choice) {
        const asset =
          typeof choice === 'string' ? { source: 'file', name: choice } : choice
        if (!asset || asset.source !== 'file' || !isSafeFileName(asset.name)) {
          return Promise.reject(new Error('无效的音效'))
        }
        const key = `file:${asset.name}`
        if (bufferCache.has(key)) return bufferCache.get(key)
        const pending = (async () => {
          if (!hasFetch(win)) throw new Error('无法读取音效')
          const suffix = `/file?name=${encodeURIComponent(asset.name)}`
          const response = await win.fetch(
            `${API_BASE}${suffix}`,
            { credentials: 'same-origin' },
          )
          if (!response.ok) throw new Error(`读取音效失败（${response.status}）`)
          const bytes = await response.arrayBuffer()
          const context = ensureContext()
          if (!context || typeof context.decodeAudioData !== 'function') {
            throw new Error('当前环境无法解码音频')
          }
          return decodeBytes(context, bytes)
        })()
        bufferCache.set(key, pending)
        pending.catch(() => {
          if (bufferCache.get(key) === pending) bufferCache.delete(key)
        })
        return pending
      }

      function playBuffer(buffer, prefs) {
        if (!prefs.enabled || prefs.volume <= 0 || !buffer) return false
        const context = ensureContext()
        if (!context) return false
        if (context.state !== 'running') {
          unlock()
          return false
        }
        try {
          const source = context.createBufferSource()
          const envelope = context.createGain()
          source.buffer = buffer
          source.connect(envelope)
          envelope.connect(context.destination)
          const origin = Math.max(context.currentTime + 0.02, nextStartAt)
          envelope.gain.setValueAtTime(Math.max(0.001, prefs.volume * 0.85), origin)
          source.start(origin)
          const duration = Number.isFinite(buffer.duration) ? buffer.duration : 0.1
          nextStartAt = origin + Math.max(duration, 0.05) + 0.04
          return true
        } catch {
          return false
        }
      }

      function state() {
        if (unavailable || (!audio && !getAudioContext())) return 'unavailable'
        if (!audio) return 'locked'
        return audio.state
      }

      function dispose() {
        bufferCache.clear()
        if (!audio) return
        try {
          const closed = audio.close?.()
          if (closed && typeof closed.catch === 'function') closed.catch(() => {})
        } catch {
          // Nothing else to release.
        }
        audio = null
      }

      return { play, playBuffer, loadBuffer, resumeForPreview, unlock, state, dispose }
    }

    function pendingKind(interaction) {
      return interaction?.kind === 'approval' || interaction?.kind === 'plan-review'
        ? 'approval'
        : 'question'
    }

    function pendingSignature(interaction) {
      if (!interaction) return null
      const kind = pendingKind(interaction)
      const id = interaction.key ?? interaction.id ?? interaction.requestId ?? interaction.toolCallId
      const rawKind = String(interaction.kind ?? 'unknown')
      if (id !== undefined && id !== null && id !== '') return `${kind}:${rawKind}:${String(id)}`
      return `${kind}:${rawKind}:${String(interaction.title ?? interaction.question ?? '')}`
    }

    function readSessionState(session) {
      const interaction = session?.pendingInteraction
      return {
        running: session?.running === true,
        unread: session?.completionUnread === true,
        pending: interaction ?? null,
        pendingKind: interaction ? pendingKind(interaction) : null,
        pendingSignature: pendingSignature(interaction),
      }
    }

    function isSubagent(ctx, sessionId) {
      try {
        const row = ctx.sessions?.list?.getSnapshot?.().byId?.[sessionId]
        return row?.origin === 'subagent'
      } catch {
        return false
      }
    }

    function snapshotToStateMap(snapshot) {
      const result = new Map()
      if (!snapshot) return result
      if (typeof snapshot.forEach === 'function') {
        snapshot.forEach((value, key) => result.set(String(key), readSessionState(value)))
        return result
      }
      if (typeof snapshot === 'object') {
        for (const [key, value] of Object.entries(snapshot)) {
          result.set(key, readSessionState(value))
        }
      }
      return result
    }

    function highestPriorityChange(previous, current, ctx, completionSignaled) {
      let signal = null
      const consider = (kind) => {
        if (!signal || PRIORITY[kind] > PRIORITY[signal]) signal = kind
      }

      for (const [sessionId, after] of current) {
        const before = previous.get(sessionId)
        if (!before) continue

        if (!isSubagent(ctx, sessionId)) {
          if (before.running === false && after.running === true) {
            completionSignaled.delete(sessionId)
          }
          const stopped = before.running === true && after.running === false
          const becameUnread = before.unread === false && after.unread === true
          // Running/status and turn/end can arrive in separate snapshots. Chime
          // once per completion and re-arm only when this session runs again.
          if (stopped || becameUnread) {
            if (!completionSignaled.has(sessionId)) {
              completionSignaled.add(sessionId)
              consider('completion')
            }
          }
        }

        if (
          after.pending &&
          (!before.pending ||
            before.pendingSignature !== after.pendingSignature ||
            before.pendingKind !== after.pendingKind)
        ) {
          consider(after.pendingKind)
        }
      }
      for (const sessionId of completionSignaled) {
        if (!current.has(sessionId)) completionSignaled.delete(sessionId)
      }
      return signal
    }

    const ATTENTION_ATTR = 'data-dsh-ntf-attention'
    const ATTENTION_STYLE_ID = 'dsh-notifications-attention-style'
    const ATTENTION_STYLE_TEXT = `
@keyframes dshNtfBlinkPending {
  0%, 100% { opacity: 1; }
  50% { opacity: .22; }
}
@keyframes dshNtfBlinkCompletion {
  0%, 100% { opacity: 1; }
  50% { opacity: .32; }
}
[data-row-key^="session:"][data-dsh-ntf-attention="pending"] > [class*="title"],
[data-row-key^="session:"][data-dsh-ntf-attention="pending"] [class*="title"] {
  animation: dshNtfBlinkPending 1.05s ease-in-out infinite !important;
  color: #e5484d !important;
  font-weight: 650 !important;
}
[data-row-key^="session:"][data-dsh-ntf-attention="completion"] > [class*="title"],
[data-row-key^="session:"][data-dsh-ntf-attention="completion"] [class*="title"] {
  animation: dshNtfBlinkCompletion 1.75s ease-in-out infinite !important;
  color: #d97706 !important;
  font-weight: 650 !important;
}
[data-row-key^="workspace:"][data-dsh-ntf-attention="pending"] [class*="projectText"] [class*="title"],
[data-row-key^="workspace:"][data-dsh-ntf-attention="pending"] > [class*="title"] {
  animation: dshNtfBlinkPending 1.05s ease-in-out infinite !important;
  color: #e5484d !important;
  font-weight: 650 !important;
}
[data-row-key^="workspace:"][data-dsh-ntf-attention="completion"] [class*="projectText"] [class*="title"],
[data-row-key^="workspace:"][data-dsh-ntf-attention="completion"] > [class*="title"] {
  animation: dshNtfBlinkCompletion 1.75s ease-in-out infinite !important;
  color: #d97706 !important;
  font-weight: 650 !important;
}
`

    function readSnapshot(source) {
      if (!source) return undefined
      if (typeof source.getSnapshot === 'function') return source.getSnapshot()
      if (typeof source === 'function') return source()
      return source
    }

    function toEntries(value) {
      if (!value) return []
      if (value instanceof Map) return [...value.entries()]
      if (Array.isArray(value)) {
        return value
          .filter((entry) => Array.isArray(entry) && entry.length >= 2)
          .map((entry) => [entry[0], entry[1]])
      }
      if (typeof value[Symbol.iterator] === 'function') {
        try {
          return [...value].map((entry) => [entry?.[0], entry?.[1]])
        } catch {
          return []
        }
      }
      if (typeof value === 'object') return Object.entries(value)
      return []
    }

    function normPath(value) {
      return String(value || '')
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .replace(/^([A-Z]):/, (_, drive) => `${drive.toLowerCase()}:`)
    }

    // Titles that need the user's attention: pending approval/question beats a
    // finished run. Subagent sessions and archived sessions never blink.
    function computeAttentionState(ctx) {
      const sessionsSnap = readSnapshot(ctx.sessions && ctx.sessions.list)
      const byId =
        sessionsSnap && sessionsSnap.byId && typeof sessionsSnap.byId === 'object'
          ? sessionsSnap.byId
          : {}
      const wsSnap = readSnapshot(ctx.workspaces && ctx.workspaces.list)
      const items = Array.isArray(wsSnap && wsSnap.items) ? wsSnap.items : []
      const archived = new Set(
        Array.isArray(wsSnap && wsSnap.archivedSessionIds) ? wsSnap.archivedSessionIds : [],
      )
      const attention = new Map()
      for (const pair of toEntries(
        readSnapshot(ctx.uiSession && ctx.uiSession.sessionStatus),
      )) {
        const id = pair[0]
        const st = pair[1]
        if (typeof id !== 'string' || !id || !st || typeof st !== 'object') continue
        const summary = byId[id]
        if (summary && summary.origin === 'subagent') continue
        if (archived.has(id)) continue
        if (st.pendingInteraction !== undefined && st.pendingInteraction !== null) {
          attention.set(id, 'pending')
        } else if (st.completionUnread === true || st.completionFailed === true) {
          attention.set(id, 'completion')
        }
      }
      return { byId, attention, items }
    }

    function createAttentionTracker(win, ctx, prefs) {
      const doc = win.document
      const subscriptions = []
      let styleEl = null
      let rafId = 0
      let cancelScheduled = null
      let observer = null
      let disposed = false

      function setFlag(el, name, value) {
        try {
          if (value === null || value === undefined) {
            if (el.hasAttribute(name)) el.removeAttribute(name)
          } else if (el.getAttribute(name) !== value) {
            el.setAttribute(name, value)
          }
        } catch {}
      }

      function removeAllFlags() {
        if (!doc) return
        try {
          doc.querySelectorAll(`[${ATTENTION_ATTR}]`).forEach((el) => {
            try {
              el.removeAttribute(ATTENTION_ATTR)
            } catch {}
          })
        } catch {}
      }

      function applyDom() {
        if (disposed || !doc) return
        if (!prefs.titleBlink) {
          removeAllFlags()
          return
        }
        const state = computeAttentionState(ctx)
        try {
          for (const row of doc.querySelectorAll('[data-row-key^="session:"]')) {
            const key = row.getAttribute('data-row-key') || ''
            const id = key.slice('session:'.length)
            if (!id) continue
            setFlag(row, ATTENTION_ATTR, state.attention.get(id) || null)
          }
        } catch {}
        try {
          for (const row of doc.querySelectorAll('[data-row-key^="workspace:"]')) {
            const key = row.getAttribute('data-row-key') || ''
            const wsId = key.slice('workspace:'.length)
            if (!wsId) continue
            const item = state.items.find((w) => w && w.workspaceId === wsId)
            if (!item) continue
            const ids = Array.isArray(item.sessionIds) ? item.sessionIds : []
            let level = null
            for (const id of ids) {
              const a = state.attention.get(id)
              if (a === 'pending') {
                level = 'pending'
                break
              }
              if (a === 'completion') level = 'completion'
            }
            if (!level && item.path) {
              const targetPath = normPath(item.path)
              for (const [id, a] of state.attention) {
                const summary = state.byId[id]
                if (summary && summary.cwd && normPath(summary.cwd) === targetPath) {
                  level = a
                  break
                }
              }
            }
            setFlag(row, ATTENTION_ATTR, level)
          }
        } catch {}
      }

      function scheduleApply() {
        if (disposed || !doc || rafId) return
        const run = () => {
          rafId = 0
          cancelScheduled = null
          if (disposed) return
          applyDom()
        }
        try {
          if (typeof win.requestAnimationFrame === 'function') {
            rafId = win.requestAnimationFrame(run)
            cancelScheduled = () => {
              try {
                win.cancelAnimationFrame?.(rafId)
              } catch {}
            }
          } else {
            rafId = win.setTimeout(run, 16)
            cancelScheduled = () => {
              try {
                win.clearTimeout?.(rafId)
              } catch {}
            }
          }
        } catch {
          rafId = 0
        }
      }

      function subscribe(source) {
        try {
          if (!source || typeof source.subscribe !== 'function') return
          const unsub = source.subscribe(() => scheduleApply())
          if (typeof unsub === 'function') subscriptions.push(unsub)
        } catch {}
      }

      if (doc) {
        try {
          styleEl = doc.getElementById(ATTENTION_STYLE_ID)
          if (!styleEl) {
            styleEl = doc.createElement('style')
            styleEl.id = ATTENTION_STYLE_ID
            styleEl.textContent = ATTENTION_STYLE_TEXT
            ;(doc.head || doc.documentElement).appendChild(styleEl)
          }
        } catch {
          styleEl = null
        }
        subscribe(ctx.sessions && ctx.sessions.list)
        subscribe(ctx.workspaces && ctx.workspaces.list)
        try {
          const target = doc.body || doc.documentElement
          const Observer = win.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null)
          if (target && typeof Observer === 'function') {
            observer = new Observer(() => scheduleApply())
            observer.observe(target, { childList: true, subtree: true })
          }
        } catch {}
        applyDom()
        scheduleApply()
      }

      return {
        refresh() {
          applyDom()
        },
        destroy() {
          if (disposed) return
          disposed = true
          if (rafId) {
            cancelScheduled?.()
            rafId = 0
          }
          try {
            observer?.disconnect()
          } catch {}
          for (const unsub of subscriptions) {
            try {
              unsub()
            } catch {}
          }
          subscriptions.length = 0
          removeAllFlags()
          try {
            styleEl?.remove()
          } catch {}
          styleEl = null
        },
      }
    }

    function apply(ctx) {
      const win = window
      const prefs = loadPreferences(win)
      const engine = createAudioEngine(win)
      const hostState = {
        library: [],
        directory: '',
        supportedExtensions: [],
        maxUploadBytes: MAX_UPLOAD_BYTES,
        maxFileBytes: 24 * 1024 * 1024,
        saved: false,
        taskbarFlashSupported: false,
      }
      let saveChain = Promise.resolve()
      let taskbarFlashPending = false
      let attentionTracker = null

      function applyHostConfig(config) {
        if (!config || typeof config !== 'object') return
        if (typeof config.enabled === 'boolean') prefs.enabled = config.enabled
        if (config.volume !== undefined) prefs.volume = clampVolume(config.volume)
        if (typeof config.taskbarFlash === 'boolean') {
          prefs.taskbarFlash = config.taskbarFlash
          if (!prefs.taskbarFlash) stopTaskbarFlash()
        }
        if (typeof config.titleBlink === 'boolean') {
          prefs.titleBlink = config.titleBlink
          attentionTracker?.refresh()
        }
        prefs.sounds = normalizeSounds(config.sounds)
        savePreferences(win, prefs)
      }

      function applyHostPayload(payload, applyConfig) {
        if (!payload || typeof payload !== 'object') return
        if (applyConfig && payload.config) applyHostConfig(payload.config)
        if (typeof payload.saved === 'boolean') hostState.saved = payload.saved
        if (typeof payload.taskbarFlashSupported === 'boolean') {
          hostState.taskbarFlashSupported = payload.taskbarFlashSupported
        }
        if (Array.isArray(payload.library)) {
          hostState.library = payload.library
            .filter(
              (file) =>
                file &&
                typeof file.name === 'string' &&
                file.name.length > 0 &&
                typeof file.format === 'string',
            )
            .map((file) => ({ ...file }))
        }
        if (typeof payload.directory === 'string') hostState.directory = payload.directory
        if (Array.isArray(payload.supportedExtensions)) {
          hostState.supportedExtensions = payload.supportedExtensions.map(String)
        }
        if (Number.isFinite(payload.maxUploadBytes) && payload.maxUploadBytes > 0) {
          hostState.maxUploadBytes = payload.maxUploadBytes
        }
        if (Number.isFinite(payload.maxFileBytes) && payload.maxFileBytes > 0) {
          hostState.maxFileBytes = payload.maxFileBytes
        }
      }

      function serializePrefs() {
        return {
          enabled: prefs.enabled,
          volume: prefs.volume,
          taskbarFlash: prefs.taskbarFlash,
          titleBlink: prefs.titleBlink,
          sounds: cloneSounds(prefs.sounds),
        }
      }

      function getCachedState() {
        return {
          config: serializePrefs(),
          library: hostState.library.map((file) => ({ ...file })),
          directory: hostState.directory,
          supportedExtensions: [...hostState.supportedExtensions],
          maxUploadBytes: hostState.maxUploadBytes,
          maxFileBytes: hostState.maxFileBytes,
          saved: hostState.saved,
          taskbarFlashSupported: hostState.taskbarFlashSupported,
        }
      }

      function persistConfig() {
        if (!hasFetch(win)) return Promise.resolve(null)
        const snapshot = serializePrefs()
        const run = saveChain
          .catch(() => {})
          .then(() => requestJson(win, '/config', jsonPost(snapshot)))
        saveChain = run.then(
          () => undefined,
          () => undefined,
        )
        return run
      }

      async function refreshHostState() {
        if (!hasFetch(win)) return getCachedState()
        let payload = await requestJson(win, '/state')
        if (payload.saved === false) {
          // Upgrade path: keep existing local prefs on the first run with the
          // Host route available, then let the Host own them.
          payload = await requestJson(win, '/config', jsonPost(serializePrefs()))
        }
        applyHostPayload(payload, true)
        return getCachedState()
      }

      async function playChoice(kind, prefsArg, forceEnabled = false) {
        const choice = prefsArg.sounds?.[kind] ?? defaultChoice(kind)
        if (!forceEnabled && (!prefsArg.enabled || prefsArg.volume <= 0)) return false
        if (choice.source === 'file') {
          const buffer = await engine.loadBuffer(choice)
          return engine.playBuffer(buffer, { ...prefsArg, enabled: true })
        }
        return engine.play(kind, { ...prefsArg, enabled: true })
      }

      function startTaskbarFlash(kind) {
        if (
          !prefs.taskbarFlash ||
          !TASKBAR_FLASH_EVENTS.includes(kind) ||
          !hasFetch(win)
        ) {
          return false
        }
        taskbarFlashPending = true
        requestJson(win, '/flash', jsonPost({ action: 'start', kind })).catch(() => {
          // Taskbar flashing is optional and must never interfere with audio.
        })
        return true
      }

      function stopTaskbarFlash() {
        if (!taskbarFlashPending) return false
        taskbarFlashPending = false
        if (!hasFetch(win)) return false
        requestJson(win, '/flash', jsonPost({ action: 'stop' })).catch(() => {})
        return true
      }

      function notify(kind) {
        if (TASKBAR_FLASH_EVENTS.includes(kind)) startTaskbarFlash(kind)
        if (!prefs.enabled || prefs.volume <= 0) return
        const choice = prefs.sounds[kind] ?? defaultChoice(kind)
        if (choice.source === 'builtin') {
          engine.play(kind, prefs)
          return
        }
        playChoice(kind, prefs).catch(() => {
          // A deleted/undecodable file must not turn an alert into silence.
          engine.play(kind, prefs)
        })
      }

      async function preview(kind) {
        if (!SOUND_EVENTS.includes(kind)) return false
        const context = await engine.resumeForPreview()
        if (!context) throw new Error('当前浏览器无法播放音频，请先在页面上点一下')
        const played = await playChoice(
          kind,
          { enabled: true, volume: prefs.volume, sounds: prefs.sounds },
          true,
        )
        if (!played) throw new Error('音频未能开始播放')
        return true
      }

      async function previewAsset(choice) {
        if (!choice) return false
        const context = await engine.resumeForPreview()
        if (!context) throw new Error('当前浏览器无法播放音频，请先在页面上点一下')
        const buffer = await engine.loadBuffer(choice)
        const played = engine.playBuffer(
          buffer,
          { enabled: true, volume: prefs.volume },
        )
        if (!played) throw new Error('音频未能开始播放')
        return true
      }

      async function previewFile(name) {
        return previewAsset({ source: 'file', name })
      }

      async function uploadFile(name, buffer) {
        const bytes = new Uint8Array(buffer)
        if (bytes.byteLength === 0) throw new Error('音效文件为空')
        if (bytes.byteLength > hostState.maxUploadBytes) {
          throw new Error(`单个音效不能超过 ${formatBytes(hostState.maxUploadBytes)}`)
        }
        const payload = await requestJson(win, '/upload', {
          ...jsonPost({
            name,
            data: base64FromArrayBuffer(win, buffer),
          }),
        })
        applyHostPayload(payload, false)
        return payload.file
      }

      async function deleteFile(name) {
        const payload = await requestJson(win, '/delete', jsonPost({ name }))
        applyHostPayload(payload, true)
        return name
      }

      const api = {
        play(kind) {
          if (!PRESETS[kind]) return false
          const choice = prefs.sounds[kind] ?? defaultChoice(kind)
          if (choice.source !== 'builtin') {
            playChoice(kind, prefs).catch(() => engine.play(kind, prefs))
            return true
          }
          return engine.play(kind, prefs)
        },
        test(kind = 'completion') {
          return engine.play(kind, { enabled: true, volume: prefs.volume })
        },
        async preview(kind) {
          return preview(kind)
        },
        async previewFile(name) {
          return previewFile(name)
        },
        unlock() {
          engine.unlock()
        },
        getPreferences() {
          return serializePrefs()
        },
        getState() {
          return getCachedState()
        },
        refreshHostState,
        async uploadFile(name, buffer) {
          return uploadFile(name, buffer)
        },
        async deleteFile(name) {
          return deleteFile(name)
        },
        setEnabled(enabled) {
          prefs.enabled = Boolean(enabled)
          savePreferences(win, prefs)
          persistConfig().catch(() => {})
          return { enabled: prefs.enabled, volume: prefs.volume }
        },
        setVolume(volume) {
          prefs.volume = clampVolume(volume)
          savePreferences(win, prefs)
          persistConfig().catch(() => {})
          return { enabled: prefs.enabled, volume: prefs.volume }
        },
        setTaskbarFlash(enabled) {
          prefs.taskbarFlash = Boolean(enabled)
          if (!prefs.taskbarFlash) stopTaskbarFlash()
          savePreferences(win, prefs)
          persistConfig().catch(() => {})
          return { taskbarFlash: prefs.taskbarFlash }
        },
        setTitleBlink(enabled) {
          prefs.titleBlink = Boolean(enabled)
          attentionTracker?.refresh()
          savePreferences(win, prefs)
          persistConfig().catch(() => {})
          return { titleBlink: prefs.titleBlink }
        },
        flash(kind = 'completion') {
          return startTaskbarFlash(kind)
        },
        stopFlash() {
          return stopTaskbarFlash()
        },
        setSound(kind, choice) {
          if (!SOUND_EVENTS.includes(kind)) return null
          prefs.sounds[kind] = normalizeChoice(kind, choice)
          savePreferences(win, prefs)
          persistConfig().catch(() => {})
          return { ...prefs.sounds[kind] }
        },
        getAudioState() {
          return engine.state()
        },
      }

      function choiceLabel(kind, choice) {
        return describeChoice(choice)
      }

      function buttonStyle(primary) {
        return {
          border: primary ? '1px solid transparent' : '1px solid rgba(128,128,128,0.4)',
          borderRadius: 8,
          padding: '7px 12px',
          background: primary ? 'var(--dsh-accent-color, #4f7cff)' : 'transparent',
          color: primary ? '#fff' : 'inherit',
          cursor: 'pointer',
          fontSize: 13,
          lineHeight: 1.2,
          whiteSpace: 'nowrap',
        }
      }

      function NotificationSettingsSection() {
        const [state, setState] = React.useState(() => api.getState())
        const [notice, setNotice] = React.useState(null)
        const [busy, setBusy] = React.useState(false)
        const uploadInput = React.useRef(null)

        React.useEffect(() => {
          let active = true
          api.refreshHostState()
            .then((next) => {
              if (active) setState(next)
            })
            .catch((error) => {
              if (active) {
                setNotice({ kind: 'error', text: `读取音效设置失败：${error.message}` })
              }
            })
          return () => {
            active = false
          }
        }, [])

        const setConfigLocal = (updater) => {
          setState((previous) => ({
            ...previous,
            config: updater(previous.config),
          }))
        }

        const onToggle = (event) => {
          const enabled = event.target.checked
          setConfigLocal((config) => ({ ...config, enabled }))
          api.setEnabled(enabled)
          setNotice({ kind: 'ok', text: enabled ? '自动音效提示已开启' : '自动音效提示已静音' })
        }

        const onToggleTaskbarFlash = (event) => {
          const taskbarFlash = event.target.checked
          setConfigLocal((config) => ({ ...config, taskbarFlash }))
          api.setTaskbarFlash(taskbarFlash)
          setNotice({
            kind: 'ok',
            text: taskbarFlash
              ? '任务栏闪烁提醒已开启（授权 / 任务完成）'
              : '任务栏闪烁提醒已关闭',
          })
        }

        const onToggleTitleBlink = (event) => {
          const titleBlink = event.target.checked
          setConfigLocal((config) => ({ ...config, titleBlink }))
          api.setTitleBlink(titleBlink)
          setNotice({
            kind: 'ok',
            text: titleBlink ? '会话标题闪烁提醒已开启' : '会话标题闪烁提醒已关闭',
          })
        }

        const onVolumeInput = (event) => {
          const volume = clampVolume(event.target.value)
          setConfigLocal((config) => ({ ...config, volume }))
        }

        const onVolumeCommit = (event) => {
          const volume = clampVolume(event.target.value)
          api.setVolume(volume)
        }

        const onSelectSound = (kind, event) => {
          const value = event.target.value
          let choice = choiceFromValue(value, kind)
          if (choice.source === 'file' && !state.library.some((file) => file.name === choice.name)) {
            choice = defaultChoice(kind)
          }
          api.setSound(kind, choice)
          setConfigLocal((config) => ({
            ...config,
            sounds: { ...config.sounds, [kind]: choice },
          }))
          setNotice({
            kind: 'ok',
            text: `${EVENT_META[kind].title}音效已改为：${describeChoice(choice)}`,
          })
        }

        const resetSound = (kind) => {
          const choice = defaultChoice(kind)
          api.setSound(kind, choice)
          setConfigLocal((config) => ({
            ...config,
            sounds: { ...config.sounds, [kind]: choice },
          }))
          setNotice({ kind: 'ok', text: `${EVENT_META[kind].title}已恢复默认音：${describeChoice(choice)}` })
        }

        const runPreview = async (label, task) => {
          try {
            const played = await task()
            if (!played) throw new Error('音频未能开始播放')
            setNotice({ kind: 'ok', text: `正在试听：${label}` })
          } catch (error) {
            setNotice({ kind: 'error', text: `试听失败：${error.message}` })
          }
        }

        const refreshLibrary = async () => {
          setBusy(true)
          try {
            const next = await api.refreshHostState()
            setState(next)
            setNotice({ kind: 'ok', text: '音效列表已刷新' })
          } catch (error) {
            setNotice({ kind: 'error', text: `刷新失败：${error.message}` })
          } finally {
            setBusy(false)
          }
        }

        const onUpload = async (event) => {
          const files = Array.from(event.target.files || [])
          event.target.value = ''
          if (files.length === 0) return
          setBusy(true)
          const uploaded = []
          const failed = []
          for (const file of files) {
            try {
              const extension = (file.name.split('.').pop() || '').toLowerCase()
              if (!AUDIO_EXTENSIONS.includes(extension)) {
                throw new Error('不支持的格式')
              }
              if (file.size > state.maxUploadBytes) {
                throw new Error(`超过 ${formatBytes(state.maxUploadBytes)}`)
              }
              const buffer = await file.arrayBuffer()
              const saved = await api.uploadFile(file.name, buffer)
              uploaded.push(saved.name)
            } catch (error) {
              failed.push(`${file.name}：${error.message}`)
            }
          }
          setState(api.getState())
          setBusy(false)
          if (failed.length > 0) {
            setNotice({
              kind: 'error',
              text: `${uploaded.length > 0 ? `已上传 ${uploaded.join('、')}；` : ''}失败：${failed.join('；')}`,
            })
          } else {
            setNotice({
              kind: 'ok',
              text: `已上传：${uploaded.join('、')}。可在事件下拉框里选用。`,
            })
          }
        }

        const removeFile = async (name) => {
          setBusy(true)
          try {
            await api.deleteFile(name)
            setState(api.getState())
            setNotice({ kind: 'ok', text: `已删除：${name}` })
          } catch (error) {
            setNotice({ kind: 'error', text: `删除失败：${error.message}` })
          } finally {
            setBusy(false)
          }
        }

        const copyPath = async () => {
          try {
            await win.navigator.clipboard.writeText(state.directory)
            setNotice({ kind: 'ok', text: '音效目录路径已复制' })
          } catch {
            setNotice({ kind: 'error', text: '复制失败，请手动选中并复制路径' })
          }
        }

        const pageStyle = {
          maxWidth: 760,
          padding: '4px 0 28px',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
          color: 'inherit',
          fontSize: 14,
        }
        const cardStyle = {
          border: '1px solid rgba(128,128,128,0.28)',
          borderRadius: 12,
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          background: 'rgba(128,128,128,0.06)',
        }
        const mutedStyle = { fontSize: 12.5, lineHeight: 1.65, opacity: 0.72, margin: 0 }
        const selectStyle = {
          minWidth: 190,
          maxWidth: '100%',
          flex: '1 1 220px',
          borderRadius: 8,
          padding: '7px 9px',
          border: '1px solid rgba(128,128,128,0.4)',
          background: 'rgba(128,128,128,0.08)',
          color: 'inherit',
          fontSize: 13,
        }

        const noticeNode = notice
          ? h(
              'div',
              {
                role: notice.kind === 'error' ? 'alert' : 'status',
                style: {
                  padding: '9px 12px',
                  borderRadius: 8,
                  background:
                    notice.kind === 'error'
                      ? 'rgba(200,50,50,0.12)'
                      : 'rgba(70,150,110,0.12)',
                  border:
                    notice.kind === 'error'
                      ? '1px solid rgba(200,50,50,0.3)'
                      : '1px solid rgba(70,150,110,0.3)',
                  fontSize: 13,
                },
              },
              notice.text,
            )
          : null

        const eventRows = SOUND_EVENTS.map((kind) => {
          const meta = EVENT_META[kind]
          const selected = state.config.sounds[kind] ?? defaultChoice(kind)
          const isDefault = sameChoice(selected, defaultChoice(kind))
          const options = [
            h(
              'optgroup',
              { key: 'builtin', label: '备用合成音' },
              [h('option', { key: `builtin:${kind}`, value: `builtin:${kind}` }, meta.builtin)],
            ),
            state.library.length > 0
              ? h(
                  'optgroup',
                  { key: 'files', label: '自定义上传' },
                  state.library.map((file) =>
                    h(
                      'option',
                      { key: `file:${file.name}`, value: `file:${file.name}` },
                      `自定义 · ${file.name}`,
                    ),
                  ),
                )
              : null,
          ].filter(Boolean)
          return h(
            'div',
            {
              key: kind,
              style: {
                borderTop: '1px solid rgba(128,128,128,0.18)',
                paddingTop: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              },
            },
            h(
              'div',
              { style: { display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: 14 } }, meta.title),
              h('span', { style: { ...mutedStyle, fontSize: 12 } }, meta.description),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h(
                'select',
                {
                  'aria-label': `${meta.title}音效`,
                  value: choiceValue(selected),
                  onChange: (event) => onSelectSound(kind, event),
                  style: selectStyle,
                  disabled: busy,
                },
                options,
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: buttonStyle(true),
                  onClick: () => runPreview(meta.title, () => api.preview(kind)),
                },
                '试听',
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: { ...buttonStyle(false), opacity: isDefault ? 0.5 : 1 },
                  disabled: isDefault,
                  onClick: () => resetSound(kind),
                },
                '恢复默认',
              ),
            ),
          )
        })

        const libraryRows =
          state.library.length === 0
            ? [
                h(
                  'div',
                  { key: 'empty', style: { ...mutedStyle, padding: '8px 0' } },
                  '音效库还是空的。点「上传音频」，或把文件复制到上面的目录后点「刷新列表」。',
                ),
              ]
            : state.library.map((file) =>
                h(
                  'div',
                  {
                    key: file.name,
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                      borderTop: '1px solid rgba(128,128,128,0.18)',
                      paddingTop: 10,
                    },
                  },
                  h(
                    'div',
                    { style: { flex: '1 1 240px', minWidth: 0 } },
                    h(
                      'div',
                      { style: { overflowWrap: 'anywhere', fontSize: 13.5 } },
                      file.name,
                    ),
                    h(
                      'div',
                      { style: { ...mutedStyle, fontSize: 11.5 } },
                      `${String(file.format).toUpperCase()} · ${formatBytes(file.size)}`,
                    ),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: buttonStyle(false),
                      onClick: () => runPreview(file.name, () => api.previewFile(file.name)),
                    },
                    '试听',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { ...buttonStyle(false), opacity: busy ? 0.5 : 1 },
                      disabled: busy,
                      onClick: () => removeFile(file.name),
                      title: '删除音效目录中的这个文件',
                    },
                    '删除',
                  ),
                ),
              )

        return h(
          'section',
          { style: pageStyle, 'data-dsh-notifications-settings': 'true' },
          h(
            'header',
            null,
            h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 600 } }, '通知'),
            h(
              'p',
              { style: { ...mutedStyle, marginTop: 6 } },
              '任务完成、助手提问或等待授权时播放提示音；等待授权和任务完成时还可让 Windows 任务栏图标闪烁，需要处理的会话与工作区标题也会闪烁提醒。切到别的窗口后也能收到提醒。',
            ),
          ),
          noticeNode,
          h(
            'div',
            { style: cardStyle },
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: state.config.enabled,
                onChange: onToggle,
              }),
              h('strong', { style: { fontSize: 14 } }, '开启自动音效提示'),
            ),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 7 } },
              h(
                'label',
                { htmlFor: 'dsh-notifications-volume', style: { fontSize: 13 } },
                `音量：${Math.round(state.config.volume * 100)}%`,
              ),
              h('input', {
                id: 'dsh-notifications-volume',
                type: 'range',
                min: 0,
                max: 1,
                step: 0.05,
                value: state.config.volume,
                onChange: onVolumeInput,
                onPointerUp: onVolumeCommit,
                onKeyUp: onVolumeCommit,
                onBlur: onVolumeCommit,
                style: { width: '100%' },
              }),
              h(
                'p',
                { style: mutedStyle },
                '音量同时作用于备用合成音和音效库文件。自动提示静音后，下面的「试听」仍会播放。',
              ),
            ),
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: state.config.taskbarFlash,
                onChange: onToggleTaskbarFlash,
              }),
              h('strong', { style: { fontSize: 14 } }, '任务栏图标闪烁提醒（授权 / 任务完成）'),
            ),
            h(
              'p',
              { style: mutedStyle },
              '当助手等待授权、确认计划或任务完成时，让 Windows 任务栏的 DSH 图标持续闪烁；切回 DSH 窗口后自动停止。此提醒独立于提示音和音量，且仅在 Windows 桌面版生效。',
            ),
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: state.config.titleBlink,
                onChange: onToggleTitleBlink,
              }),
              h('strong', { style: { fontSize: 14 } }, '会话标题闪烁提醒（等待处理 / 任务完成）'),
            ),
            h(
              'p',
              { style: mutedStyle },
              '当助手等待授权、确认计划或任务完成时，让侧边栏中对应的会话和工作区标题闪烁：等待处理为红色快闪，完成或失败为琥珀色慢闪。此提醒独立于提示音、音量与任务栏闪烁开关。',
            ),
          ),
          h(
            'div',
            { style: cardStyle },
            h('strong', { style: { fontSize: 15 } }, '三种事件的音效'),
            h(
              'p',
              { style: mutedStyle },
              '可以分别选择备用合成音或音效库里的音频文件。修改后立即生效，不需要重启 DSH。',
            ),
            ...eventRows,
          ),
          h(
            'div',
            { style: cardStyle },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                },
              },
              h('strong', { style: { fontSize: 15 } }, '音效库'),
              h(
                'div',
                { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('input', {
                  ref: uploadInput,
                  type: 'file',
                  multiple: true,
                  accept: '.wav,.mp3,.ogg,.oga,.m4a,.aac,.flac,.opus,.webm,audio/*',
                  onChange: onUpload,
                  style: { display: 'none' },
                  'aria-hidden': 'true',
                  tabIndex: -1,
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    style: buttonStyle(true),
                    disabled: busy,
                    onClick: () => uploadInput.current?.click(),
                  },
                  '上传音频',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: buttonStyle(false),
                    disabled: busy,
                    onClick: refreshLibrary,
                  },
                  '刷新列表',
                ),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
              h('span', { style: { ...mutedStyle, fontSize: 12 } }, '手动放置目录：'),
              h(
                'div',
                { style: { display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' } },
                h(
                  'code',
                  {
                    style: {
                      flex: '1 1 280px',
                      padding: '6px 8px',
                      borderRadius: 7,
                      background: 'rgba(128,128,128,0.12)',
                      fontSize: 12,
                      overflowWrap: 'anywhere',
                      userSelect: 'all',
                    },
                  },
                  state.directory || '正在读取目录…',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: buttonStyle(false),
                    disabled: !state.directory,
                    onClick: copyPath,
                  },
                  '复制路径',
                ),
              ),
            ),
            h(
              'p',
              { style: mutedStyle },
              `支持：${(state.supportedExtensions.length > 0
                ? state.supportedExtensions
                : AUDIO_EXTENSIONS
              )
                .map((extension) => `.${extension}`)
                .join(' ')}；单个上传不超过 ${formatBytes(state.maxUploadBytes)}。建议使用 5 秒内的短音效；若浏览器解不出某个编码，请换成 WAV、OGG 或 MP3。`,
            ),
            ...libraryRows,
          ),
        )
      }

      ctx.effect(() => {
        const status = ctx.uiSession.sessionStatus
        let previous = snapshotToStateMap(status.getSnapshot())
        const completionSignaled = new Set()
        let disposed = false
        attentionTracker = createAttentionTracker(win, ctx, prefs)

        const onActivity = () => {
          if (disposed) return
          engine.unlock()
          stopTaskbarFlash()
        }

        win.addEventListener('pointerdown', onActivity, true)
        win.addEventListener('keydown', onActivity, true)
        win.addEventListener('touchstart', onActivity, { capture: true, passive: true })
        win.addEventListener('focus', onActivity)
        win.__dshNotifications = api

        const unsubscribe = status.subscribe(() => {
          if (disposed) return
          // HostObservable notifies without a payload; read the published face
          // from getSnapshot(). The previous payload assumption dropped every event.
          const current = snapshotToStateMap(status.getSnapshot())
          const signal = highestPriorityChange(previous, current, ctx, completionSignaled)
          previous = current
          if (signal) notify(signal)
          attentionTracker?.refresh()
        })

        return () => {
          disposed = true
          stopTaskbarFlash()
          try {
            unsubscribe?.()
          } catch {
            // Teardown is best-effort.
          }
          win.removeEventListener('pointerdown', onActivity, true)
          win.removeEventListener('keydown', onActivity, true)
          win.removeEventListener('touchstart', onActivity, true)
          win.removeEventListener('focus', onActivity)
          try {
            attentionTracker?.destroy()
          } catch {}
          attentionTracker = null
          if (win.__dshNotifications === api) delete win.__dshNotifications
          engine.dispose()
        }
      })

      if (hasFetch(win)) {
        refreshHostState().catch(() => {
          // Host route may not be loaded yet; the builtin tones keep working.
        })
      }

      if (ctx.slots?.inject) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'notifications',
              order: 120,
              label: '通知',
            },
            NotificationSettingsSection,
          ),
        )
      }
    }

    module.exports.apply = apply
    module.exports.inject = [
      'uiSession',
      'uiSession.sessionStatus',
      'sessions',
      'workspaces',
      'slots',
    ]
    return module.exports
  },
})
