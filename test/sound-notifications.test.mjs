import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

// Values returned from the vm context have a different Object prototype.
const plain = (value) => JSON.parse(JSON.stringify(value))

function assertClose(actual, expected, epsilon = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  )
}

function state(overrides = {}) {
  return {
    running: false,
    completionUnread: false,
    completionFailed: false,
    pendingInteraction: null,
    ...overrides,
  }
}

function captureFlag(options) {
  return typeof options === 'boolean' ? options : Boolean(options?.capture)
}

function createAudioRecorder() {
  const contexts = []

  class FakeParam {
    constructor() {
      this.value = 0
      this.events = []
    }

    setValueAtTime(value, time) {
      this.value = value
      this.events.push({ op: 'set', value, time })
      return this
    }

    exponentialRampToValueAtTime(value, time) {
      this.value = value
      this.events.push({ op: 'ramp', value, time })
      return this
    }
  }

  class FakeOscillator {
    constructor() {
      this.type = 'sine'
      this.frequency = new FakeParam()
      this.startAt = null
      this.stopAt = null
      this.connectedTo = null
    }

    connect(node) {
      this.connectedTo = node
    }

    start(time) {
      this.startAt = time
    }

    stop(time) {
      this.stopAt = time
    }
  }

  class FakeGain {
    constructor() {
      this.gain = new FakeParam()
      this.connectedTo = null
    }

    connect(node) {
      this.connectedTo = node
    }
  }

  class FakeAudioContext {
    constructor() {
      this.state = 'suspended'
      this.currentTime = 7
      this.destination = { kind: 'destination' }
      this.oscillators = []
      this.bufferSources = []
      this.gains = []
      this.resumeCalls = 0
      this.closeCalls = 0
      contexts.push(this)
    }

    resume() {
      this.resumeCalls += 1
      this.state = 'running'
      return Promise.resolve()
    }

    close() {
      this.closeCalls += 1
      this.state = 'closed'
      return Promise.resolve()
    }

    createOscillator() {
      const oscillator = new FakeOscillator()
      this.oscillators.push(oscillator)
      return oscillator
    }

    createBufferSource() {
      const source = {
        buffer: null,
        startedAt: null,
        stoppedAt: null,
        connect() {},
        start(time) {
          this.startedAt = time
        },
        stop(time) {
          this.stoppedAt = time
        },
      }
      this.bufferSources.push(source)
      return source
    }

    createGain() {
      const gain = new FakeGain()
      this.gains.push(gain)
      return gain
    }

    decodeAudioData(bytes, success, failure) {
      this.decodedBytes = Array.from(new Uint8Array(bytes))
      if (this.decodedBytes[0] === 255) {
        const error = new Error('bad audio')
        failure?.(error)
        return Promise.reject(error).catch(() => {})
      }
      const buffer = { duration: 0.5, decodedBytes: this.decodedBytes }
      success?.(buffer)
      return Promise.resolve(buffer)
    }
  }

  return { contexts, FakeAudioContext }
}

function createFakeDom({ sessionIds = [], workspaceIds = [] } = {}) {
  const makeRow = (key) => {
    const attrs = new Map([['data-row-key', key]])
    return {
      key,
      getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
      setAttribute: (name, value) => attrs.set(name, String(value)),
      hasAttribute: (name) => attrs.has(name),
      removeAttribute: (name) => attrs.delete(name),
    }
  }
  const sessionRows = sessionIds.map((id) => makeRow(`session:${id}`))
  const workspaceRows = workspaceIds.map((id) => makeRow(`workspace:${id}`))
  const allRows = [...sessionRows, ...workspaceRows]
  const styles = []
  const doc = {
    head: {
      appendChild(element) {
        styles.push(element)
      },
    },
    body: {},
    documentElement: {
      appendChild(element) {
        styles.push(element)
      },
    },
    getElementById(id) {
      return styles.find((element) => element.id === id) || null
    },
    createElement(tagName) {
      return {
        tagName: String(tagName).toUpperCase(),
        id: '',
        textContent: '',
        remove() {
          const index = styles.indexOf(this)
          if (index >= 0) styles.splice(index, 1)
        },
      }
    },
    querySelectorAll(selector) {
      if (selector === '[data-row-key^="session:"]') return sessionRows
      if (selector === '[data-row-key^="workspace:"]') return workspaceRows
      if (selector === '[data-dsh-ntf-attention]') {
        return allRows.filter((row) => row.hasAttribute('data-dsh-ntf-attention'))
      }
      return []
    },
  }
  return { doc, sessionRows, workspaceRows, allRows, styles }
}

function createHarness({
  initialStatus = new Map(),
  rows = {},
  withAudio = true,
  defaults = 'builtin',
  dom = null,
  workspaces = { items: [], archivedSessionIds: [] },
  legacyPreferences = null,
  legacySounds = null,
} = {}) {
  const audio = createAudioRecorder()
  const storage = new Map()
  if (legacyPreferences !== null) {
    storage.set('dsh-sound-notifications:prefs:v1', JSON.stringify(legacyPreferences))
  }
  if (legacySounds !== null) {
    storage.set('dsh-sound-notifications:sounds:v1', JSON.stringify(legacySounds))
  }
  if (defaults === 'builtin') {
    storage.set(
      'dsh-notifications:sounds:v1',
      JSON.stringify({
        completion: { source: 'builtin', name: 'completion' },
        question: { source: 'builtin', name: 'question' },
        approval: { source: 'builtin', name: 'approval' },
      }),
    )
  }
  const windowListeners = []
  const statusListeners = new Set()
  const sessionListeners = new Set()
  const workspaceListeners = new Set()
  const slotRegistrations = []
  let currentStatus = new Map(Object.entries(initialStatus))
  let currentWorkspaces = workspaces
  let definition = null
  const rafQueue = new Map()
  let rafSeq = 1
  const observers = []
  const fakeDom = dom ? createFakeDom(dom) : null

  const win = {
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null
      },
      setItem(key, value) {
        storage.set(key, String(value))
      },
      removeItem(key) {
        storage.delete(key)
      },
    },
    addEventListener(type, listener, options) {
      windowListeners.push({ type, listener, capture: captureFlag(options) })
    },
    removeEventListener(type, listener, options) {
      const capture = captureFlag(options)
      const index = windowListeners.findIndex(
        (entry) =>
          entry.type === type && entry.listener === listener && entry.capture === capture,
      )
      if (index >= 0) windowListeners.splice(index, 1)
    },
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }
  if (withAudio) win.AudioContext = audio.FakeAudioContext
  if (fakeDom) {
    win.document = fakeDom.doc
    win.requestAnimationFrame = (callback) => {
      const id = rafSeq++
      rafQueue.set(id, callback)
      return id
    }
    win.cancelAnimationFrame = (id) => {
      rafQueue.delete(id)
    }
    win.MutationObserver = class {
      constructor(callback) {
        this.callback = callback
        this.disconnected = false
        observers.push(this)
      }
      observe() {}
      disconnect() {
        this.disconnected = true
      }
    }
  }

  const sandbox = { window: win, console }
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' })
  assert.equal(definition.id, 'dsh-notifications')

  const fakeReact = {
    createElement() {
      return null
    },
    useState() {
      throw new Error('Settings component should not run outside React')
    },
    useEffect() {
      throw new Error('Settings component should not run outside React')
    },
    useRef() {
      throw new Error('Settings component should not run outside React')
    },
  }
  const plugin = definition.factory((name) => {
    assert.equal(name, 'react')
    return fakeReact
  })
  const cleanups = []
  const ctx = {
    uiSession: {
      sessionStatus: {
        getSnapshot: () => currentStatus,
        subscribe(listener) {
          statusListeners.add(listener)
          return () => statusListeners.delete(listener)
        },
      },
    },
    sessions: {
      list: {
        getSnapshot: () => ({ byId: rows }),
        subscribe(listener) {
          sessionListeners.add(listener)
          return () => sessionListeners.delete(listener)
        },
      },
    },
    workspaces: {
      list: {
        getSnapshot: () => currentWorkspaces,
        subscribe(listener) {
          workspaceListeners.add(listener)
          return () => workspaceListeners.delete(listener)
        },
      },
    },
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    slots: {
      inject(name, callback) {
        return callback()
      },
      register(options, component) {
        slotRegistrations.push({ options, component })
        return () => {
          const index = slotRegistrations.findIndex((entry) => entry.options === options)
          if (index >= 0) slotRegistrations.splice(index, 1)
        }
      },
    },
  }
  plugin.apply(ctx)

  function publish(entries) {
    currentStatus =
      entries instanceof Map ? entries : new Map(Object.entries(entries).map(([id, value]) => [id, value]))
    // UiSessionStatus is a HostObservable: subscribers are notified without
    // arguments and must read the new table through getSnapshot().
    for (const listener of [...statusListeners]) listener()
  }

  function oscillators() {
    return audio.contexts.flatMap((context) => context.oscillators)
  }

  function frequencies() {
    return oscillators().map((oscillator) => oscillator.frequency.events[0]?.value)
  }

  function gesture(type = 'pointerdown') {
    for (const entry of [...windowListeners]) {
      if (entry.type === type) entry.listener({ type })
    }
  }

  function dispose() {
    while (cleanups.length) cleanups.pop()()
  }

  function flushRaf() {
    const entries = [...rafQueue.values()]
    rafQueue.clear()
    for (const callback of entries) callback()
  }

  function mutate() {
    for (const observer of observers) {
      if (!observer.disconnected) observer.callback()
    }
  }

  function publishSessions() {
    for (const listener of [...sessionListeners]) listener()
  }

  function publishWorkspaces(next = currentWorkspaces) {
    currentWorkspaces = next
    for (const listener of [...workspaceListeners]) listener()
  }

  return {
    audio,
    ctx,
    storage,
    plugin,
    rows,
    win,
    api: win.__dshNotifications,
    listeners: windowListeners,
    statusListeners,
    sessionListeners,
    workspaceListeners,
    fakeDom,
    rafQueue,
    observers,
    slotRegistrations,
    current: () => currentStatus,
    publish,
    oscillators,
    frequencies,
    gesture,
    flushRaf,
    mutate,
    publishSessions,
    publishWorkspaces,
    dispose,
  }
}

test('registers as a client plugin and stays silent for pre-existing status', () => {
  const harness = createHarness({
    initialStatus: {
      s1: state({
        completionUnread: true,
        pendingInteraction: { key: 'old-question', kind: 'question' },
      }),
    },
  })

  assert.deepEqual(Array.from(harness.plugin.inject), [
    'uiSession',
    'uiSession.sessionStatus',
    'sessions',
    'workspaces',
    'slots',
  ])
  assert.equal(harness.slotRegistrations.length, 1)
  assert.equal(harness.slotRegistrations[0].options.name, 'settings.section')
  assert.equal(harness.slotRegistrations[0].options.id, 'notifications')
  assert.equal(harness.slotRegistrations[0].options.label, '通知')
  assert.ok(harness.api)
  assert.equal(harness.api.getAudioState(), 'locked')
  assert.equal(harness.statusListeners.size, 1)

  // A fresh snapshot object with the same logical state is not a new event.
  harness.publish({
    s1: state({
      completionUnread: true,
      pendingInteraction: { key: 'old-question', kind: 'question' },
    }),
  })

  assert.equal(harness.audio.contexts.length, 0)
  assert.equal(harness.oscillators().length, 0)
})

test('unlocks on a user gesture and plays one rising completion triad per run', () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })

  assert.equal(harness.api.getAudioState(), 'locked')
  harness.gesture('keydown')
  assert.equal(harness.api.getAudioState(), 'running')
  assert.equal(harness.audio.contexts.length, 1)
  harness.gesture('pointerdown')
  assert.equal(harness.audio.contexts.length, 1)

  harness.publish({ s1: state({ running: false }) })
  assert.deepEqual(harness.frequencies(), [523.25, 659.25, 783.99])
  assert.ok(harness.oscillators().every((oscillator) => oscillator.type === 'triangle'))

  // completionUnread usually becomes true in the following snapshot. It must
  // not repeat the same turn's sound.
  harness.publish({ s1: state({ running: false, completionUnread: true }) })
  assert.equal(harness.oscillators().length, 3)

  // The next run re-arms the completion sound.
  harness.publish({ s1: state({ running: true }) })
  assert.equal(harness.oscillators().length, 3)
  harness.publish({ s1: state({ running: false, completionUnread: false }) })
  assert.equal(harness.oscillators().length, 6)
  assert.deepEqual(harness.frequencies().slice(3), [523.25, 659.25, 783.99])
})

test('chimes for questions and approvals but not for repeated or resolved interactions', () => {
  const harness = createHarness({ initialStatus: { s1: state() } })
  harness.gesture()

  harness.publish({
    s1: state({
      pendingInteraction: { key: 'q1', kind: 'question', title: '请选择' },
    }),
  })
  // A soft descending two-note chime.
  assert.deepEqual(harness.frequencies(), [880, 587.33])

  harness.publish({
    s1: state({
      pendingInteraction: { key: 'q1', kind: 'question', title: '请选择' },
    }),
  })
  assert.equal(harness.oscillators().length, 2)

  harness.publish({
    s1: state({
      pendingInteraction: { key: 'a1', kind: 'approval', title: '允许执行？' },
    }),
  })
  assert.deepEqual(harness.frequencies().slice(2), [440, 440, 554.37])
  assert.equal(harness.oscillators().length, 5)

  harness.publish({
    s1: state({
      pendingInteraction: { key: 'a1', kind: 'approval', title: '允许执行？' },
    }),
  })
  assert.equal(harness.oscillators().length, 5)

  // Plan review uses the urgent approval preset too.
  harness.publish({
    s1: state({
      pendingInteraction: { key: 'p1', kind: 'plan-review', title: '确认计划' },
    }),
  })
  assert.deepEqual(harness.frequencies().slice(5), [440, 440, 554.37])
  assert.equal(harness.oscillators().length, 8)

  harness.publish({ s1: state({ pendingInteraction: null }) })
  assert.equal(harness.oscillators().length, 8)
})

test('ignores subagent completions while still alerting for blocking subagent interactions', () => {
  const rows = { sub: { origin: 'subagent' } }
  const harness = createHarness({
    initialStatus: { sub: state({ running: true }) },
    rows,
  })
  harness.gesture()

  harness.publish({ sub: state({ running: false, completionUnread: true }) })
  assert.equal(harness.oscillators().length, 0)

  harness.publish({
    sub: state({
      pendingInteraction: { key: 'need-permission', kind: 'approval' },
    }),
  })
  assert.deepEqual(harness.frequencies(), [440, 440, 554.37])
})

test('gives approval priority when one snapshot carries several new signals', () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  harness.gesture()

  harness.publish({
    s1: state({
      running: false,
      completionUnread: true,
      pendingInteraction: { key: 'a1', kind: 'approval' },
    }),
  })

  // Only the urgent approval preset is emitted, without a completion chime
  // following it when another status update arrives.
  assert.deepEqual(harness.frequencies(), [440, 440, 554.37])
  harness.publish({
    s1: state({
      running: false,
      completionUnread: true,
      pendingInteraction: { key: 'a1', kind: 'approval' },
    }),
  })
  assert.equal(harness.oscillators().length, 3)
})

test('queues back-to-back chimes so their notes do not overlap', () => {
  const harness = createHarness({ initialStatus: { s1: state() } })
  harness.gesture()

  harness.publish({
    s1: state({ pendingInteraction: { key: 'q1', kind: 'question' } }),
  })
  const questionContext = harness.audio.contexts[0]
  const questionOrigin = 7 + 0.02
  assertClose(questionContext.oscillators[0].startAt, questionOrigin)
  assertClose(questionContext.oscillators[1].startAt, questionOrigin + 0.18)

  harness.publish({
    s1: state({ pendingInteraction: { key: 'a1', kind: 'approval' } }),
  })
  const approvalStarts = questionContext.oscillators.slice(2).map((oscillator) => oscillator.startAt)
  const duration = Math.max(0 + 0.16, 0.18 + 0.30)
  const approvalOrigin = questionOrigin + duration + 0.06
  assertClose(approvalStarts[0], approvalOrigin)
  assertClose(approvalStarts[1], approvalOrigin + 0.17)
  assertClose(approvalStarts[2], approvalOrigin + 0.34)
})

test('persists volume and mute preferences without dropping or replaying events', () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  harness.gesture()

  assert.deepEqual(plain(harness.api.setVolume(0.25)), { enabled: true, volume: 0.25 })
  assert.deepEqual(plain(harness.api.setEnabled(false)), { enabled: false, volume: 0.25 })
  assert.deepEqual(
    JSON.parse(harness.storage.get('dsh-notifications:prefs:v1')),
    { enabled: false, volume: 0.25, taskbarFlash: true, titleBlink: true },
  )

  harness.publish({ s1: state({ running: false }) })
  assert.equal(harness.oscillators().length, 0)

  // An explicit test sound works while muted; automatic events stay muted.
  assert.equal(harness.api.test('question'), true)
  assert.deepEqual(harness.frequencies(), [880, 587.33])

  assert.equal(harness.api.setEnabled(true).enabled, true)
  assert.equal(harness.oscillators().length, 2)

  // The previous disabled completion was consumed. The next run chimes.
  harness.publish({ s1: state({ running: true }) })
  harness.publish({ s1: state({ running: false }) })
  assert.deepEqual(harness.frequencies().slice(2), [523.25, 659.25, 783.99])

  assert.equal(harness.api.play('unknown-kind'), false)
  assert.deepEqual(plain(harness.api.setVolume(5)), { enabled: true, volume: 1 })
  assert.deepEqual(plain(harness.api.setVolume('bad')), { enabled: true, volume: 0.55 })
})

test('cleans up listeners, status monitoring, the debug API, and AudioContext', () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  harness.gesture()
  assert.equal(harness.listeners.length, 4)
  assert.equal(harness.audio.contexts.length, 1)

  harness.dispose()

  assert.equal(harness.statusListeners.size, 0)
  assert.equal(harness.listeners.length, 0)
  assert.equal(harness.win.__dshNotifications, undefined)
  assert.equal(harness.audio.contexts[0].state, 'closed')
  assert.equal(harness.audio.contexts[0].closeCalls, 1)

  // Publishing after teardown has no listener left to create new audio.
  harness.publish({ s1: state({ pendingInteraction: { key: 'late', kind: 'approval' } }) })
  assert.equal(harness.oscillators().length, 0)
})

test('flashes for approval and completion even while muted, and stops when the window regains focus', () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  harness.gesture()
  harness.api.setEnabled(false)
  harness.api.setVolume(0)
  const calls = []
  harness.win.fetch = async (url, options = {}) => {
    calls.push({
      url: String(url),
      body: options.body ? JSON.parse(options.body) : null,
    })
    return {
      ok: true,
      status: 200,
      async json() {
        return { ok: true, supported: true }
      },
    }
  }
  const flashCalls = () => calls.filter((call) => call.url.endsWith('/flash')).map((call) => call.body)

  harness.publish({ s1: state({ running: false }) })
  assert.deepEqual(flashCalls(), [{ action: 'start', kind: 'completion' }])

  harness.publish({ s1: state({ pendingInteraction: { key: 'q1', kind: 'question' } }) })
  harness.publish({ s1: state({ pendingInteraction: { key: 'a1', kind: 'approval' } }) })
  assert.deepEqual(flashCalls(), [
    { action: 'start', kind: 'completion' },
    { action: 'start', kind: 'approval' },
  ])
  assert.equal(harness.oscillators().length, 0)

  harness.gesture('focus')
  assert.deepEqual(flashCalls().at(-1), { action: 'stop' })

  // A duplicate stop is not sent again outside an active flash.
  harness.gesture('pointerdown')
  assert.equal(flashCalls().filter((body) => body.action === 'stop').length, 1)
})

test('persists taskbar flash opt-out, stops an active flash, and suppresses later flashes', async () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  harness.gesture()
  const calls = []
  harness.win.fetch = async (url, options = {}) => {
    calls.push({
      url: String(url),
      body: options.body ? JSON.parse(options.body) : null,
    })
    return {
      ok: true,
      status: 200,
      async json() {
        return { ok: true, supported: true }
      },
    }
  }

  harness.publish({ s1: state({ running: false }) })
  assert.deepEqual(plain(harness.api.setTaskbarFlash(false)), { taskbarFlash: false })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))

  const flashCalls = calls.filter((call) => call.url.endsWith('/flash'))
  assert.deepEqual(flashCalls.map((call) => call.body), [
    { action: 'start', kind: 'completion' },
    { action: 'stop' },
  ])
  const configCall = calls.find((call) => call.url.endsWith('/config'))
  assert.equal(configCall.body.taskbarFlash, false)
  assert.equal(JSON.parse(harness.storage.get('dsh-notifications:prefs:v1')).taskbarFlash, false)

  harness.publish({ s1: state({ running: true }) })
  harness.publish({ s1: state({ running: false }) })
  harness.publish({ s1: state({ pendingInteraction: { key: 'a2', kind: 'approval' } }) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.filter((call) => call.url.endsWith('/flash')).length, 2)

  assert.deepEqual(plain(harness.api.setTaskbarFlash(true)), { taskbarFlash: true })
  harness.publish({ s1: state({ pendingInteraction: { key: 'a3', kind: 'approval' } }) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(
    calls.filter((call) => call.url.endsWith('/flash')).at(-1).body,
    { action: 'start', kind: 'approval' },
  )
})

test('degrades silently when WebAudio is unavailable', () => {
  const harness = createHarness({
    initialStatus: { s1: state({ running: true }) },
    withAudio: false,
  })

  assert.equal(harness.api.getAudioState(), 'unavailable')
  assert.doesNotThrow(() => harness.gesture('pointerdown'))
  assert.equal(harness.api.test('completion'), false)
  assert.doesNotThrow(() => harness.publish({ s1: state({ running: false, completionUnread: true }) }))
  assert.equal(harness.api.getAudioState(), 'unavailable')
})

test('persists a per-event sound choice and exposes it to the settings UI', () => {
  const harness = createHarness()

  assert.deepEqual(plain(harness.api.getPreferences()), {
    enabled: true,
    volume: 0.55,
    taskbarFlash: true,
    titleBlink: true,
    sounds: {
      completion: { source: 'builtin', name: 'completion' },
      question: { source: 'builtin', name: 'question' },
      approval: { source: 'builtin', name: 'approval' },
    },
  })

  const chosen = harness.api.setSound('question', { source: 'file', name: '有人吗.mp3' })
  assert.deepEqual(plain(chosen), { source: 'file', name: '有人吗.mp3' })
  assert.deepEqual(
    JSON.parse(harness.storage.get('dsh-notifications:sounds:v1')),
    {
      completion: { source: 'builtin', name: 'completion' },
      question: { source: 'file', name: '有人吗.mp3' },
      approval: { source: 'builtin', name: 'approval' },
    },
  )
  assert.deepEqual(plain(harness.api.getState().config.sounds.question), {
    source: 'file',
    name: '有人吗.mp3',
  })

  // Unsafe names cannot become file bindings; unknown event ids are ignored.
  assert.deepEqual(
    plain(harness.api.setSound('approval', { source: 'file', name: '../escape.wav' })),
    { source: 'builtin', name: 'approval' },
  )
  assert.equal(harness.api.setSound('unknown', { source: 'file', name: 'a.wav' }), null)
  assert.deepEqual(
    JSON.parse(harness.storage.get('dsh-notifications:prefs:v1')),
    { enabled: true, volume: 0.55, taskbarFlash: true, titleBlink: true },
  )
})

test('uploads a file through the Host API, plays the selected file, and falls back if decoding fails', async () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  harness.gesture()
  harness.win.btoa = (binary) => Buffer.from(binary, 'binary').toString('base64')
  const requests = []
  let uploadedName = null
  let fileBytes = [1, 2, 3]

  const respond = (status, payload, bytes = null) => ({
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload
    },
    async arrayBuffer() {
      return new Uint8Array(bytes).buffer
    },
  })

  harness.win.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options })
    if (url.endsWith('/flash')) {
      return respond(200, { ok: true, supported: true, action: 'start' })
    }
    if (url.endsWith('/upload')) {
      const body = JSON.parse(options.body)
      uploadedName = body.name
      return respond(201, {
        ok: true,
        file: { name: body.name, size: 3, format: 'wav' },
        library: [{ name: body.name, size: 3, format: 'wav', modifiedAt: 1 }],
        directory: 'C:\\Users\\demo\\.dsh\\notifications\\sounds',
        supportedExtensions: ['wav', 'mp3'],
        maxUploadBytes: 8 * 1024 * 1024,
        maxFileBytes: 24 * 1024 * 1024,
        saved: true,
        config: {
          enabled: true,
          volume: 0.55,
          sounds: {
            completion: { source: 'builtin', name: 'completion' },
            question: { source: 'builtin', name: 'question' },
            approval: { source: 'builtin', name: 'approval' },
          },
        },
      })
    }
    if (url.endsWith('/config')) {
      const body = JSON.parse(options.body)
      return respond(200, {
        ok: true,
        saved: true,
        ...body,
        library: uploadedName
          ? [{ name: uploadedName, size: 3, format: 'wav', modifiedAt: 1 }]
          : [],
      })
    }
    if (String(url).includes('/file?name=')) {
      return respond(200, { ok: true }, fileBytes)
    }
    throw new Error(`unexpected request ${url}`)
  }

  const saved = await harness.api.uploadFile('提醒.wav', new Uint8Array([1, 2, 3]).buffer)
  assert.equal(saved.name, '提醒.wav')
  assert.equal(harness.api.getState().library[0].name, '提醒.wav')
  assert.equal(
    JSON.parse(requests.find((request) => request.url.endsWith('/upload')).options.body).data,
    'AQID',
  )

  harness.api.setSound('question', { source: 'file', name: '提醒.wav' })
  harness.publish({
    s1: state({ pendingInteraction: { key: 'q-file', kind: 'question' } }),
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.audio.contexts[0].bufferSources.length, 1)
  assert.deepEqual(harness.audio.contexts[0].decodedBytes, [1, 2, 3])

  // Broken or missing files must still produce the built-in tone.
  const badHarness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  badHarness.gesture()
  badHarness.win.btoa = harness.win.btoa
  badHarness.win.fetch = harness.win.fetch
  badHarness.api.setSound('question', { source: 'file', name: '坏文件.wav' })
  fileBytes = [255, 1, 2]
  badHarness.publish({
    s1: state({ pendingInteraction: { key: 'q-bad', kind: 'question' } }),
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(badHarness.frequencies(), [880, 587.33])
})

test('previews an uploaded library file through the ordinary file route', async () => {
  const harness = createHarness()
  harness.gesture()

  const requested = []
  harness.win.fetch = async (url) => {
    if (String(url).endsWith('/flash')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, supported: true }
        },
      }
    }
    requested.push(String(url))
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return Uint8Array.from([7, 8, 9]).buffer
      },
    }
  }
  assert.equal(await harness.api.previewFile('ding.mp3'), true)
  assert.equal(requested[0], '/api/notifications/file?name=ding.mp3')
  assert.deepEqual(harness.audio.contexts[0].decodedBytes, [7, 8, 9])
  assert.equal(harness.audio.contexts[0].bufferSources.length, 1)
  await assert.rejects(() => harness.api.previewFile('../config.json'), /无效的音效/)
  harness.api.setSound('approval', { source: 'orca', name: 'sonar' })
  assert.deepEqual(plain(harness.api.getPreferences().sounds.approval), {
    source: 'builtin',
    name: 'approval',
  })
})

test('plays the selected user file for events and falls back to the builtin tone on failure', async () => {
  const harness = createHarness({ initialStatus: { s1: state({ running: true }) } })
  harness.gesture()
  harness.api.setSound('completion', { source: 'file', name: 'two-tone.mp3' })
  const requested = []
  harness.win.fetch = async (url) => {
    if (String(url).endsWith('/flash')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, supported: true }
        },
      }
    }
    requested.push(String(url))
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return Uint8Array.from([3, 4, 5]).buffer
      },
    }
  }

  harness.publish({ s1: state({ running: false }) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(requested[0], '/api/notifications/file?name=two-tone.mp3')
  assert.equal(harness.audio.contexts[0].bufferSources.length, 1)
  assert.deepEqual(harness.audio.contexts[0].decodedBytes, [3, 4, 5])
  assert.equal(harness.oscillators().length, 0)

  // Legacy or bogus source names fall back to the event's builtin tone.
  const chosen = harness.api.setSound('approval', { source: 'orca', name: 'bogus' })
  assert.deepEqual(plain(chosen), { source: 'builtin', name: 'approval' })

  const failing = createHarness({ initialStatus: { s1: state({ running: true }) } })
  failing.gesture()
  failing.api.setSound('completion', { source: 'file', name: 'two-tone.mp3' })
  failing.win.fetch = async () => ({ ok: false, status: 404, async json() { return { ok: false } } })
  failing.publish({ s1: state({ running: false }) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(failing.frequencies(), [523.25, 659.25, 783.99])
})

test('falls back to legacy preferences and sounds, then migrates them on next save', () => {
  const harness = createHarness({
    defaults: null,
    withAudio: false,
    legacyPreferences: { enabled: false, volume: 0.2, taskbarFlash: false },
    legacySounds: {
      completion: { source: 'builtin', name: 'completion' },
      question: { source: 'file', name: 'legacy.mp3' },
      approval: { source: 'builtin', name: 'approval' },
    },
  })

  assert.deepEqual(plain(harness.api.getPreferences()), {
    enabled: false,
    volume: 0.2,
    taskbarFlash: false,
    titleBlink: true,
    sounds: {
      completion: { source: 'builtin', name: 'completion' },
      question: { source: 'file', name: 'legacy.mp3' },
      approval: { source: 'builtin', name: 'approval' },
    },
  })

  harness.api.setTitleBlink(false)
  assert.deepEqual(JSON.parse(harness.storage.get('dsh-notifications:prefs:v1')), {
    enabled: false,
    volume: 0.2,
    taskbarFlash: false,
    titleBlink: false,
  })
  assert.deepEqual(JSON.parse(harness.storage.get('dsh-notifications:sounds:v1')), {
    completion: { source: 'builtin', name: 'completion' },
    question: { source: 'file', name: 'legacy.mp3' },
    approval: { source: 'builtin', name: 'approval' },
  })
})

test('blinks pending and completed session and workspace titles from status', () => {
  const harness = createHarness({
    withAudio: false,
    dom: {
      sessionIds: ['s-pending', 's-done', 's-fail', 's-archived', 's-sub', 's-idle'],
      workspaceIds: ['w-pending', 'w-done', 'w-path', 'w-idle'],
    },
    rows: {
      's-pending': { cwd: 'C:\\proj\\pending' },
      's-done': { cwd: 'C:\\proj\\done' },
      's-fail': { cwd: 'C:\\proj\\fail' },
      's-archived': { cwd: 'C:\\proj\\arch' },
      's-sub': { cwd: 'C:\\proj\\idle', origin: 'subagent' },
      's-idle': { cwd: 'C:\\proj\\idle' },
    },
    workspaces: {
      items: [
        { workspaceId: 'w-pending', sessionIds: ['s-done', 's-pending'] },
        { workspaceId: 'w-done', sessionIds: ['s-done'] },
        { workspaceId: 'w-path', path: 'c:/proj/fail', sessionIds: [] },
        { workspaceId: 'w-idle', path: 'C:\\proj\\idle', sessionIds: ['s-idle'] },
      ],
      archivedSessionIds: ['s-archived'],
    },
    initialStatus: {
      's-pending': state({ pendingInteraction: { key: 'q1', kind: 'question' } }),
      's-done': state({ completionUnread: true }),
      's-fail': state({ completionFailed: true }),
      's-archived': state({ completionUnread: true }),
      's-sub': state({ completionUnread: true }),
      's-idle': state({ running: true }),
    },
  })

  const attr = (row) => row.getAttribute('data-dsh-ntf-attention')
  const row = (key) => harness.fakeDom.allRows.find((candidate) => candidate.key === key)
  assert.equal(harness.fakeDom.styles.length, 1)
  assert.equal(harness.fakeDom.styles[0].id, 'dsh-notifications-attention-style')
  assert.match(harness.fakeDom.styles[0].textContent, /dshNtfBlinkPending/)
  assert.match(harness.fakeDom.styles[0].textContent, /dshNtfBlinkCompletion/)

  assert.equal(attr(row('session:s-pending')), 'pending')
  assert.equal(attr(row('session:s-done')), 'completion')
  assert.equal(attr(row('session:s-fail')), 'completion')
  assert.equal(attr(row('session:s-archived')), null)
  assert.equal(attr(row('session:s-sub')), null)
  assert.equal(attr(row('session:s-idle')), null)
  assert.equal(attr(row('workspace:w-pending')), 'pending')
  assert.equal(attr(row('workspace:w-done')), 'completion')
  assert.equal(attr(row('workspace:w-path')), 'completion')
  assert.equal(attr(row('workspace:w-idle')), null)

  // Pending clears on s-pending; the workspace falls back to s-done's completion level.
  harness.publish({
    's-pending': state(),
    's-done': state({ completionUnread: true }),
    's-fail': state({ completionFailed: true }),
    's-archived': state({ completionUnread: true }),
    's-sub': state({ completionUnread: true }),
    's-idle': state({ running: true }),
  })
  assert.equal(attr(row('session:s-pending')), null)
  assert.equal(attr(row('session:s-done')), 'completion')
  assert.equal(attr(row('workspace:w-pending')), 'completion')

  // Clearing all attention removes the attributes again.
  harness.publish({
    's-pending': state(),
    's-done': state(),
    's-fail': state(),
    's-archived': state(),
    's-sub': state(),
    's-idle': state(),
  })
  assert.deepEqual(harness.fakeDom.allRows.filter((item) => item.hasAttribute('data-dsh-ntf-attention')), [])

  // A workspace snapshot update triggers a deferred re-render on the next frame.
  harness.publish({
    's-pending': state(),
    's-done': state(),
    's-fail': state({ completionUnread: true }),
    's-archived': state(),
    's-sub': state(),
    's-idle': state(),
  })
  harness.flushRaf()
  assert.equal(attr(row('session:s-fail')), 'completion')
  assert.equal(attr(row('workspace:w-path')), 'completion')
  harness.publishWorkspaces({
    items: [
      { workspaceId: 'w-pending', sessionIds: ['s-fail'] },
      { workspaceId: 'w-done', sessionIds: ['s-done'] },
      { workspaceId: 'w-path', path: 'C:\\proj\\fail', sessionIds: [] },
      { workspaceId: 'w-idle', path: 'C:\\proj\\idle', sessionIds: ['s-idle'] },
    ],
    archivedSessionIds: ['s-archived'],
  })
  harness.flushRaf()
  assert.equal(attr(row('workspace:w-pending')), 'completion')

  // A DOM re-render schedules another frame; mutated rows get reconciled.
  row('session:s-pending').setAttribute('data-dsh-ntf-attention', 'pending')
  harness.mutate()
  assert.equal(harness.rafQueue.size, 1)
  harness.flushRaf()
  assert.equal(attr(row('session:s-pending')), null)
})

test('title blink can be toggled off and is cleaned up on dispose', () => {
  const harness = createHarness({
    withAudio: false,
    dom: { sessionIds: ['s1'], workspaceIds: ['w1'] },
    rows: { s1: { cwd: 'C:\\proj\\a' } },
    workspaces: { items: [{ workspaceId: 'w1', sessionIds: ['s1'] }], archivedSessionIds: [] },
    initialStatus: { s1: state({ completionUnread: true }) },
  })
  const sessionRow = harness.fakeDom.sessionRows[0]
  const workspaceRow = harness.fakeDom.workspaceRows[0]
  assert.equal(sessionRow.getAttribute('data-dsh-ntf-attention'), 'completion')
  assert.equal(workspaceRow.getAttribute('data-dsh-ntf-attention'), 'completion')
  assert.equal(harness.statusListeners.size, 1)
  assert.equal(harness.sessionListeners.size, 1)
  assert.equal(harness.workspaceListeners.size, 1)
  assert.equal(harness.observers.length, 1)

  assert.deepEqual(plain(harness.api.setTitleBlink(false)), { titleBlink: false })
  assert.equal(sessionRow.hasAttribute('data-dsh-ntf-attention'), false)
  assert.equal(workspaceRow.hasAttribute('data-dsh-ntf-attention'), false)

  // Status changes no longer mark rows while title blink is off.
  harness.publish({
    s1: state({ pendingInteraction: { key: 'q1', kind: 'question' } }),
  })
  assert.equal(sessionRow.hasAttribute('data-dsh-ntf-attention'), false)

  // Still silent initially, but publishing restores attributes while the toggle is on.
  harness.publish({ s1: state() })
  harness.api.setTitleBlink(true)
  harness.publish({ s1: state({ pendingInteraction: { key: 'q2', kind: 'approval' } }) })
  assert.equal(sessionRow.getAttribute('data-dsh-ntf-attention'), 'pending')
  assert.equal(workspaceRow.getAttribute('data-dsh-ntf-attention'), 'pending')

  harness.dispose()
  assert.equal(harness.statusListeners.size, 0)
  assert.equal(harness.sessionListeners.size, 0)
  assert.equal(harness.workspaceListeners.size, 0)
  assert.equal(harness.observers[0].disconnected, true)
  assert.equal(harness.fakeDom.styles.length, 0)
  assert.equal(sessionRow.hasAttribute('data-dsh-ntf-attention'), false)
  assert.equal(workspaceRow.hasAttribute('data-dsh-ntf-attention'), false)
})
