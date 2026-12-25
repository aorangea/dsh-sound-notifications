import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SoundStoreError,
  createSoundStore,
  defaultConfig,
  normalizeConfig,
} from '../store.js'
import { apply, inject } from '../index.js'

const WAV_BYTES = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'binary')
const WAV_BASE64 = WAV_BYTES.toString('base64')

async function makeRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-sound-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}

test('creates the sound folder and starts with builtin defaults', async (t) => {
  const root = await makeRoot(t)
  const store = createSoundStore({ rootDir: root })
  const state = await store.state()

  assert.equal(state.saved, false)
  assert.deepEqual(state.config, defaultConfig())
  assert.equal(state.config.taskbarFlash, true)
  assert.equal(state.config.titleBlink, true)
  assert.deepEqual(state.library, [])
  assert.equal(state.directory, path.join(root, 'sounds'))
  assert.equal('bundledSounds' in state, false)
  assert.deepEqual(state.config.sounds, {
    completion: { source: 'builtin', name: 'completion' },
    question: { source: 'builtin', name: 'question' },
    approval: { source: 'builtin', name: 'approval' },
  })
  assert.equal(
    await fs.readFile(path.join(root, 'sounds', 'README.txt'), 'utf8').then((text) => text.length > 0),
    true,
  )
})

test('uploads, deduplicates, reads, binds, and deletes audio files', async (t) => {
  const root = await makeRoot(t)
  const store = createSoundStore({ rootDir: root })

  const first = await store.upload('../提示.WAV', WAV_BASE64)
  assert.deepEqual(first, {
    name: '提示.wav',
    size: WAV_BYTES.length,
    format: 'wav',
  })

  const second = await store.upload('提示.wav', WAV_BASE64)
  assert.equal(second.name, '提示 (2).wav')

  const mp3 = await store.upload('two-tone.mp3', Buffer.from('ID3').toString('base64'))
  assert.equal(mp3.name, 'two-tone.mp3')
  assert.ok((await store.state()).library.some((file) => file.name === 'two-tone.mp3'))

  // Sanitize characters which cannot appear in a Windows file name.
  const weird = await store.upload('a:b?.mp3', Buffer.from('ID3').toString('base64'))
  assert.equal(weird.name, 'a_b_.mp3')

  let state = await store.saveConfig({
    volume: 3,
    taskbarFlash: false,
    titleBlink: false,
    sounds: {
      question: { source: 'file', name: '提示 (2).wav' },
      approval: { source: 'file', name: 'missing.wav' },
    },
  })
  assert.equal(state.saved, true)
  assert.equal(state.config.volume, 1)
  assert.equal(state.config.taskbarFlash, false)
  assert.equal(state.config.titleBlink, false)
  assert.deepEqual(state.config.sounds.question, {
    source: 'file',
    name: '提示 (2).wav',
  })
  assert.deepEqual(state.config.sounds.approval, {
    source: 'builtin',
    name: 'approval',
  })

  // A new store instance restores the persisted binding.
  const restarted = createSoundStore({ rootDir: root })
  state = await restarted.state()
  assert.equal(state.config.sounds.question.name, '提示 (2).wav')
  assert.equal(state.config.taskbarFlash, false)
  assert.equal(state.config.titleBlink, false)

  state = await restarted.saveConfig({ volume: 0.4 })
  assert.equal(state.config.volume, 0.4)
  assert.equal(state.config.taskbarFlash, false)
  assert.equal(state.config.titleBlink, false)

  const file = await restarted.readFile('提示 (2).wav')
  assert.equal(file.mime, 'audio/wav')
  assert.equal(file.size, WAV_BYTES.length)
  assert.deepEqual(file.bytes, WAV_BYTES)

  state = await restarted.delete('提示 (2).wav')
  assert.deepEqual(
    new Set(state.library.map((item) => item.name)),
    new Set(['提示.wav', 'a_b_.mp3', 'two-tone.mp3']),
  )
  assert.deepEqual(state.config.sounds.question, {
    source: 'builtin',
    name: 'question',
  })

  const third = await restarted.upload('提示.wav', WAV_BASE64)
  assert.equal(third.name, '提示 (2).wav')
})

test('rejects unsafe reads and invalid uploads with useful status codes', async (t) => {
  const root = await makeRoot(t)
  const store = createSoundStore({ rootDir: root, maxUploadBytes: 4, maxFileBytes: 3 })

  await assert.rejects(store.readFile('../config.json'), (error) => {
    assert.ok(error instanceof SoundStoreError)
    assert.equal(error.status, 400)
    return true
  })
  await assert.rejects(store.readFile('missing.wav'), { status: 404 })
  await assert.rejects(
    store.upload('note.txt', WAV_BASE64),
    (error) => error.status === 415,
  )
  await assert.rejects(
    store.upload('empty.wav', ''),
    (error) => error.status === 400,
  )
  await assert.rejects(
    store.upload('bad.wav', 'not base64!'),
    (error) => error.status === 400,
  )
  await assert.rejects(
    store.upload('big.wav', WAV_BASE64),
    (error) => error.status === 413,
  )

  const saved = await store.upload('ok.wav', Buffer.from([1, 2, 3, 4]).toString('base64'))
  assert.equal(saved.name, 'ok.wav')
  await assert.rejects(store.readFile('ok.wav'), (error) => error.status === 413)
})

test('serializes concurrent uploads and keeps all files', async (t) => {
  const root = await makeRoot(t)
  const store = createSoundStore({ rootDir: root })
  const results = await Promise.all([
    store.upload('same.wav', WAV_BASE64),
    store.upload('same.wav', WAV_BASE64),
    store.upload('same.wav', WAV_BASE64),
  ])
  assert.deepEqual(
    results.map((result) => result.name).sort(),
    ['same (2).wav', 'same (3).wav', 'same.wav'],
  )
})

test('Host routes expose state, upload, config, audio, and delete without a bundled route', async (t) => {
  const root = await makeRoot(t)
  const registered = new Map()
  let cleanups = []
  const ctx = {
    effect(callback) {
      cleanups.push(callback())
    },
    connection: {
      fetch: {
        register(route) {
          registered.set(`${route.methods.join(',')} ${route.path}`, route)
          return () => registered.delete(`${route.methods.join(',')} ${route.path}`)
        },
      },
    },
  }

  assert.deepEqual(inject, ['connection'])
  apply(ctx, { rootDir: root })
  assert.equal(registered.size, 6)
  assert.equal(registered.has('GET /api/notifications/bundled'), false)
  for (const route of registered.values()) {
    assert.equal(route.requestBody, 'buffered')
  }

  const route = (method, leaf) => {
    const value = registered.get(`${method} /api/notifications${leaf}`)
    assert.ok(value, `${method} ${leaf} not registered`)
    return value.fetch
  }

  const stateResponse = await route('GET', '/state')(new Request('http://dsh.local/api/notifications/state'))
  assert.equal(stateResponse.status, 200)
  const stateBody = await stateResponse.json()
  assert.equal(stateBody.ok, true)
  assert.equal('bundledSounds' in stateBody, false)
  assert.equal(typeof stateBody.taskbarFlashSupported, 'boolean')

  const uploadResponse = await route('POST', '/upload')(
    new Request('http://dsh.local/api/notifications/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '提醒.wav', data: WAV_BASE64 }),
    }),
  )
  assert.equal(uploadResponse.status, 201)
  const uploadBody = await uploadResponse.json()
  assert.equal(uploadBody.ok, true)
  assert.equal(uploadBody.file.name, '提醒.wav')
  assert.equal(uploadBody.library[0].name, '提醒.wav')

  const configResponse = await route('POST', '/config')(
    new Request('http://dsh.local/api/notifications/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: false,
        volume: 0.2,
        taskbarFlash: false,
        sounds: { completion: { source: 'file', name: '提醒.wav' } },
      }),
    }),
  )
  assert.equal(configResponse.status, 200)
  const configBody = await configResponse.json()
  assert.equal(configBody.config.enabled, false)
  assert.equal(configBody.config.taskbarFlash, false)
  assert.equal(configBody.config.sounds.completion.name, '提醒.wav')

  const fileResponse = await route('GET', '/file')(
    new Request('http://dsh.local/api/notifications/file?name=' + encodeURIComponent('提醒.wav')),
  )
  assert.equal(fileResponse.status, 200)
  assert.equal(fileResponse.headers.get('content-type'), 'audio/wav')
  assert.deepEqual(Buffer.from(await fileResponse.arrayBuffer()), WAV_BYTES)

  const badResponse = await route('GET', '/file')(
    new Request('http://dsh.local/api/notifications/file?name=../config.json'),
  )
  assert.equal(badResponse.status, 400)
  assert.equal((await badResponse.json()).ok, false)

  const deleteResponse = await route('POST', '/delete')(
    new Request('http://dsh.local/api/notifications/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '提醒.wav' }),
    }),
  )
  assert.equal(deleteResponse.status, 200)
  const deleteBody = await deleteResponse.json()
  assert.equal(deleteBody.library.length, 0)
  assert.deepEqual(deleteBody.config.sounds.completion, {
    source: 'builtin',
    name: 'completion',
  })

  const flashResponse = await route('POST', '/flash')(
    new Request('http://dsh.local/api/notifications/flash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', kind: 'approval' }),
    }),
  )
  assert.equal(flashResponse.status, 200)
  assert.equal((await flashResponse.json()).supported, stateBody.taskbarFlashSupported)

  const badFlashResponse = await route('POST', '/flash')(
    new Request('http://dsh.local/api/notifications/flash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'explode' }),
    }),
  )
  assert.equal(badFlashResponse.status, 400)

  for (const cleanup of cleanups) cleanup()
  assert.equal(registered.size, 0)
})

test('legacy orca bindings fall back to builtin while explicit file and builtin choices survive', async (t) => {
  const root = await makeRoot(t)
  await fs.mkdir(path.join(root, 'sounds'), { recursive: true })
  await fs.writeFile(path.join(root, 'sounds', 'ding.mp3'), Buffer.from('ID3'))
  await fs.writeFile(
    path.join(root, 'config.json'),
    JSON.stringify({
      version: 2,
      enabled: true,
      volume: 0.4,
      sounds: {
        completion: { source: 'orca', name: 'two-tone' },
        question: { source: 'file', name: 'ding.mp3' },
        approval: { source: 'orca', name: 'sonar' },
      },
    }),
  )
  const store = createSoundStore({ rootDir: root })
  let state = await store.state()
  assert.deepEqual(state.config.sounds, {
    completion: { source: 'builtin', name: 'completion' },
    question: { source: 'file', name: 'ding.mp3' },
    approval: { source: 'builtin', name: 'approval' },
  })

  await store.saveConfig({
    sounds: {
      completion: { source: 'builtin', name: 'completion' },
      approval: { source: 'file', name: 'ding.mp3' },
    },
  })
  state = await createSoundStore({ rootDir: root }).state()
  assert.deepEqual(state.config.sounds, {
    completion: { source: 'builtin', name: 'completion' },
    question: { source: 'file', name: 'ding.mp3' },
    approval: { source: 'file', name: 'ding.mp3' },
  })
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'config.json'), 'utf8')).version, 1)
  assert.deepEqual(normalizeConfig({}), defaultConfig())
  assert.equal(normalizeConfig({ titleBlink: 'yes' }).titleBlink, true)
  assert.equal(normalizeConfig({ titleBlink: false }).titleBlink, false)
})
