/**
 * Host half of dsh-sound-notifications.
 *
 * It owns the user's audio file folder and the persisted per-event choice.
 * The browser half renders the settings page and plays the selected sound.
 * Routes use Connection's authenticated exact-Fetch registry, so the same
 * relative `/api/...` URLs work behind both the web carrier and Desktop.
 */
import {
  createSoundStore,
  defaultRootDir,
} from './store.js'

export const inject = ['connection']

const BASE = '/api/sound-notifications'
const MAX_CONFIG_BODY = 64 * 1024
const MAX_UPLOAD_BODY = 12 * 1024 * 1024
const MAX_DELETE_BODY = 8 * 1024

function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function failure(error) {
  const status =
    Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
      ? error.status
      : 500
  const message =
    status === 500 ? '音效通知服务内部错误' : String(error?.message || '请求失败')
  if (status === 500) console.warn('[dsh-sound-notifications]', error)
  return json(status, { ok: false, error: message })
}

async function readJson(request, maxChars, tooLarge) {
  const text = await request.text()
  if (text.length > maxChars) {
    const error = new Error(tooLarge)
    error.status = 413
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    const error = new Error('请求体不是有效的 JSON')
    error.status = 400
    throw error
  }
}

export function apply(ctx, config = {}) {
  const rootDir =
    typeof config?.rootDir === 'string' && config.rootDir.length > 0
      ? config.rootDir
      : defaultRootDir()
  const store = createSoundStore({ rootDir })

  async function withErrors(task) {
    try {
      return await task()
    } catch (error) {
      return failure(error)
    }
  }

  const routes = [
    {
      name: 'state',
      route: {
        path: `${BASE}/state`,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => withErrors(() => handleState(store, request)),
      },
    },
    {
      name: 'file',
      route: {
        path: `${BASE}/file`,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => withErrors(() => handleFile(store, request)),
      },
    },
    {
      name: 'config',
      route: {
        path: `${BASE}/config`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => withErrors(() => handleConfig(store, request)),
      },
    },
    {
      name: 'upload',
      route: {
        path: `${BASE}/upload`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => withErrors(() => handleUpload(store, request)),
      },
    },
    {
      name: 'delete',
      route: {
        path: `${BASE}/delete`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => withErrors(() => handleDelete(store, request)),
      },
    },
  ]

  ctx.effect(() => {
    const disposers = routes.map(({ name, route }) =>
      ctx.connection.fetch.register(route),
    )
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose?.()
        } catch {
          // The owning Connection may already be tearing down.
        }
      }
    }
  }, 'dsh-sound-notifications: sound library routes')
}

async function handleState(store, request) {
  if (request.method !== 'GET') return json(405, { ok: false, error: 'Method Not Allowed' })
  return json(200, { ok: true, ...(await store.state()) })
}

async function handleFile(store, request) {
  if (request.method !== 'GET') return json(405, { ok: false, error: 'Method Not Allowed' })
  const name = new URL(request.url).searchParams.get('name')
  const file = await store.readFile(name)
  return new Response(file.bytes, {
    status: 200,
    headers: {
      'Content-Type': file.mime,
      'Content-Length': String(file.size),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    },
  })
}

async function handleConfig(store, request) {
  if (request.method !== 'POST') return json(405, { ok: false, error: 'Method Not Allowed' })
  const body = await readJson(request, MAX_CONFIG_BODY, '配置请求过大')
  const state = await store.saveConfig(body)
  return json(200, { ok: true, ...state })
}

async function handleUpload(store, request) {
  if (request.method !== 'POST') return json(405, { ok: false, error: 'Method Not Allowed' })
  const body = await readJson(request, MAX_UPLOAD_BODY, '上传请求过大')
  const file = await store.upload(body?.name, body?.data)
  const state = await store.state()
  return json(201, { ok: true, file, ...state })
}

async function handleDelete(store, request) {
  if (request.method !== 'POST') return json(405, { ok: false, error: 'Method Not Allowed' })
  const body = await readJson(request, MAX_DELETE_BODY, '删除请求过大')
  const state = await store.delete(body?.name)
  return json(200, { ok: true, ...state })
}
