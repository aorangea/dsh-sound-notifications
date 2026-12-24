import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_HELPER_PATH,
  TASKBAR_FLASH_EVENTS,
  createTaskbarFlash,
  isTaskbarFlashSupported,
} from '../flash.js'

function withHelperFixture(callback) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sound-flash-'))
  const helperPath = path.join(directory, 'helper.exe')
  fs.writeFileSync(helperPath, 'fixture')
  try {
    return callback(helperPath)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

test('taskbar flash is enabled only on Windows Desktop with a helper and parent pid', () => {
  withHelperFixture((helperPath) => {
    const base = {
      platform: 'win32',
      env: { ELECTRON_RUN_AS_NODE: '1' },
      versions: { electron: '44.11.5' },
      parentPid: 4242,
      helperPath,
    }
    assert.equal(isTaskbarFlashSupported(base), true)
    assert.equal(isTaskbarFlashSupported({ ...base, platform: 'linux' }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, platform: 'darwin' }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, env: { DSH_PROFILE: 'desktop' } }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, versions: { node: '24.22.3' } }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, env: { ELECTRON_RUN_AS_NODE: '0' } }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, env: {} }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, parentPid: 0 }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, parentPid: '4242' }), false)
    assert.equal(isTaskbarFlashSupported({ ...base, helperPath: `${helperPath}.missing` }), false)
  })
})

test('flashes for approval and completion through the native helper and stops once', () => {
  withHelperFixture((helperPath) => {
    const spawns = []
    const spawnImpl = (command, args, options) => {
      const child = {
        errorListeners: [],
        unrefCalls: 0,
        on(event, listener) {
          if (event === 'error') this.errorListeners.push(listener)
          return this
        },
        unref() {
          this.unrefCalls += 1
        },
      }
      spawns.push({ command, args, options, child })
      return child
    }
    const helper = createTaskbarFlash({
      platform: 'win32',
      env: { ELECTRON_RUN_AS_NODE: '1' },
      versions: { electron: '44.11.5' },
      parentPid: 4242,
      helperPath,
      spawnImpl,
    })

    assert.deepEqual(TASKBAR_FLASH_EVENTS, ['completion', 'approval'])
    assert.equal(helper.supported, true)
    assert.equal(helper.active, false)

    assert.deepEqual(helper.flash('question'), {
      supported: true,
      action: 'flash',
      spawned: false,
      skipped: true,
    })
    assert.equal(spawns.length, 0)

    assert.deepEqual(helper.flash('completion'), { supported: true, action: 'flash', spawned: true })
    assert.equal(helper.active, true)
    assert.deepEqual(spawns[0].command, helperPath)
    assert.deepEqual(spawns[0].args, ['flash', '--pid', '4242'])
    assert.deepEqual(spawns[0].options, { windowsHide: true, stdio: 'ignore', detached: false })
    assert.equal(spawns[0].child.unrefCalls, 1)
    assert.equal(spawns[0].child.errorListeners.length, 1)

    assert.deepEqual(helper.flash('approval'), { supported: true, action: 'flash', spawned: true })
    assert.equal(spawns.length, 2)

    assert.deepEqual(helper.stop(), { supported: true, action: 'stop', spawned: true })
    assert.equal(helper.active, false)
    assert.deepEqual(spawns[2].args, ['stop', '--pid', '4242'])

    assert.deepEqual(helper.stop(), { supported: true, action: 'stop', spawned: false })
    assert.equal(spawns.length, 3)

    // Spawn errors are swallowed so the notification feature never crashes.
    assert.doesNotThrow(() => spawns[0].child.errorListeners[0](new Error('spawn failed')))
  })
})

test('unsupported environments and spawn failures degrade without throwing', () => {
  const unsupported = createTaskbarFlash({
    platform: 'linux',
    env: { ELECTRON_RUN_AS_NODE: '1' },
    versions: { electron: '44.11.5' },
    parentPid: 4242,
    helperPath: DEFAULT_HELPER_PATH,
    spawnImpl() {
      throw new Error('must not spawn')
    },
  })
  assert.equal(unsupported.supported, false)
  assert.deepEqual(unsupported.flash('completion'), {
    supported: false,
    action: 'flash',
    spawned: false,
  })
  assert.deepEqual(unsupported.stop(), { supported: false, action: 'stop', spawned: false })

  withHelperFixture((helperPath) => {
    const failing = createTaskbarFlash({
      platform: 'win32',
      env: { ELECTRON_RUN_AS_NODE: '1' },
      versions: { electron: '44.11.5' },
      parentPid: 4242,
      helperPath,
      spawnImpl() {
        throw new Error('helper missing')
      },
    })
    assert.deepEqual(failing.flash('approval'), {
      supported: true,
      action: 'flash',
      spawned: false,
    })
    assert.equal(failing.active, true)
    assert.doesNotThrow(() => failing.stop())
  })
})
