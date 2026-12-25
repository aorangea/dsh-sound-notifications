/**
 * Host-side storage for notification preferences and user audio files.
 *
 * Files are plain files in <root>/sounds so the user can manage them with
 * Explorer. The browser chooses a sound per event; this module validates and
 * persists that choice in <root>/config.json.
 */
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const SOUND_EVENTS = ['completion', 'question', 'approval']
export const CONFIG_VERSION = 1

export const AUDIO_MIME = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/ogg',
  webm: 'audio/webm',
}

export const DEFAULT_VOLUME = 0.55
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
export const MAX_FILE_BYTES = 24 * 1024 * 1024
export const MAX_FILES = 200

const README_NAME = 'README.txt'
const README_TEXT = [
  'DSH 通知音效目录',
  '',
  '把自定义提示音直接放进这个文件夹，或在 DSH「设置 → 通知」里上传。',
  '然后在设置页把「任务完成 / 助手提问 / 授权阻塞」分别改成你喜欢的音效。',
  '',
  `支持格式：${Object.keys(AUDIO_MIME).map((ext) => `.${ext}`).join(' ')}`,
  `单个上传文件不超过 ${MAX_UPLOAD_BYTES / 1024 / 1024} MB；单文件读取上限 ${MAX_FILE_BYTES / 1024 / 1024} MB。`,
  '建议使用时长不超过 5 秒的短音效。真正可播放的编码由 DSH 使用的浏览器内核决定，',
  '若某个文件试听失败，请换成 WAV 或 OGG 再试。',
  '',
  '删除这里的手动文件后，在设置页点一次「刷新列表」即可。',
  '',
].join('\r\n')

export class SoundStoreError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'SoundStoreError'
    this.status = status
  }
}

export function defaultRootDir() {
  const explicit =
    process.env.DSH_NOTIFICATIONS_DIR || process.env.DSH_SOUND_NOTIFICATIONS_DIR
  if (explicit) return explicit
  const current = path.join(os.homedir(), '.dsh', 'notifications')
  const legacy = path.join(os.homedir(), '.dsh', 'sound-notifications')
  try {
    // One-time copy from the folder used before the plugin was renamed. The
    // legacy folder is kept as a backup and is never modified.
    if (!fsSync.existsSync(current) && fsSync.existsSync(legacy)) {
      const staging = `${current}.migrating-${process.pid}`
      fsSync.rmSync(staging, { recursive: true, force: true })
      fsSync.cpSync(legacy, staging, { recursive: true })
      fsSync.renameSync(staging, current)
    }
  } catch {
    // Fall through to the new path; the old folder stays untouched.
  }
  return current
}

function builtinChoice(kind) {
  return { source: 'builtin', name: kind }
}

export function defaultChoice(kind) {
  return builtinChoice(kind)
}

export function defaultConfig() {
  return {
    enabled: true,
    volume: DEFAULT_VOLUME,
    taskbarFlash: true,
    titleBlink: true,
    sounds: Object.fromEntries(SOUND_EVENTS.map((kind) => [kind, defaultChoice(kind)])),
  }
}

function clampVolume(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return DEFAULT_VOLUME
  return Math.min(1, Math.max(0, numeric))
}

export function isSafeFileName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 200 &&
    !name.includes('\0') &&
    !name.includes('/') &&
    !name.includes('\\') &&
    path.basename(name) === name
  )
}

export function formatOf(name) {
  if (!isSafeFileName(name)) return null
  const ext = path.extname(name).slice(1).toLowerCase()
  return AUDIO_MIME[ext] ? ext : null
}

/**
 * Normalize an untrusted config object. When libraryNames is supplied, a file
 * binding whose file disappeared falls back to that event's builtin tone.
 * Orca files are ordinary library uploads; legacy orca bindings are ignored.
 */
export function normalizeConfig(raw, libraryNames) {
  const fallback = defaultConfig()
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const allowedFiles =
    libraryNames === undefined ? null : new Set(Array.from(libraryNames, (name) => String(name)))
  const sounds = {}

  for (const kind of SOUND_EVENTS) {
    const choice = source.sounds?.[kind]
    let normalized = defaultChoice(kind)
    if (choice && typeof choice === 'object' && choice.source === 'file') {
      const name = typeof choice.name === 'string' ? choice.name : ''
      if (
        formatOf(name) !== null &&
        (allowedFiles === null || allowedFiles.has(name))
      ) {
        normalized = { source: 'file', name }
      }
    } else if (
      choice &&
      typeof choice === 'object' &&
      choice.source === 'builtin' &&
      choice.name === kind
    ) {
      normalized = builtinChoice(kind)
    }
    sounds[kind] = normalized
  }

  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : fallback.enabled,
    volume: source.volume === undefined ? fallback.volume : clampVolume(source.volume),
    taskbarFlash:
      typeof source.taskbarFlash === 'boolean'
        ? source.taskbarFlash
        : fallback.taskbarFlash,
    titleBlink:
      typeof source.titleBlink === 'boolean' ? source.titleBlink : fallback.titleBlink,
    sounds,
  }
}

function sanitizeUploadStem(raw, ext) {
  const leaf = String(raw).replace(/^.*[\\/]/, '')
  const withoutExt = leaf.slice(0, leaf.length - (ext.length + 1)) || 'sound'
  const cleaned = withoutExt
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  const source = cleaned || 'sound'
  return Array.from(source).slice(0, 80).join('') || 'sound'
}

function decodeBase64Upload(data) {
  if (typeof data !== 'string') throw new SoundStoreError(400, '缺少音频数据')
  const payload = data
    .replace(/^data:[^,]*;base64,/i, '')
    .replace(/\s+/g, '')
  if (!payload || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
    throw new SoundStoreError(400, '音频数据不是有效的 Base64')
  }
  const bytes = Buffer.from(payload, 'base64')
  if (bytes.length === 0) throw new SoundStoreError(400, '音频文件为空')
  if (bytes.length > MAX_UPLOAD_BYTES) {
    throw new SoundStoreError(413, `音频文件超过 ${MAX_UPLOAD_BYTES / 1024 / 1024} MB 上限`)
  }
  return bytes
}

export function createSoundStore(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? defaultRootDir())
  const soundsDir = path.join(rootDir, 'sounds')
  const configPath = path.join(rootDir, 'config.json')
  const maxUploadBytes = options.maxUploadBytes ?? MAX_UPLOAD_BYTES
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES
  const maxFiles = options.maxFiles ?? MAX_FILES
  let queue = Promise.resolve()

  function serial(task) {
    const run = queue.then(task, task)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function ensureLayout() {
    await fs.mkdir(soundsDir, { recursive: true })
    try {
      await fs.writeFile(path.join(soundsDir, README_NAME), README_TEXT, {
        encoding: 'utf8',
        flag: 'wx',
      })
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }

  async function listUnlocked() {
    await ensureLayout()
    const entries = await fs.readdir(soundsDir, { withFileTypes: true })
    const files = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const format = formatOf(entry.name)
      if (format === null) continue
      const stat = await fs.stat(path.join(soundsDir, entry.name)).catch(() => null)
      if (!stat?.isFile()) continue
      files.push({
        name: entry.name,
        size: stat.size,
        format,
        modifiedAt: Math.round(stat.mtimeMs),
      })
    }
    files.sort((left, right) =>
      left.name.localeCompare(right.name, 'zh-Hans-CN', {
        numeric: true,
        sensitivity: 'base',
      }),
    )
    return files.slice(0, maxFiles)
  }

  async function readConfigUnlocked(library) {
    let raw
    try {
      raw = JSON.parse(await fs.readFile(configPath, 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { config: defaultConfig(), saved: false }
      }
      return { config: defaultConfig(), saved: false }
    }
    return {
      config: normalizeConfig(raw, library.map((file) => file.name)),
      saved: true,
    }
  }

  async function writeConfigUnlocked(config) {
    await fs.mkdir(rootDir, { recursive: true })
    const payload = `${JSON.stringify({ version: CONFIG_VERSION, ...config }, null, 2)}\n`
    const temporary = `${configPath}.${process.pid}.${Date.now()}.tmp`
    await fs.writeFile(temporary, payload, 'utf8')
    try {
      await fs.rename(temporary, configPath)
    } catch {
      await fs.rm(temporary, { force: true })
      await fs.writeFile(configPath, payload, 'utf8')
    }
  }

  async function stateUnlocked() {
    const library = await listUnlocked()
    const { config, saved } = await readConfigUnlocked(library)
    return {
      config,
      library,
      directory: soundsDir,
      supportedExtensions: Object.keys(AUDIO_MIME),
      maxUploadBytes,
      maxFileBytes,
      saved,
    }
  }

  return {
    rootDir,
    soundsDir,
    configPath,

    state() {
      return serial(() => stateUnlocked())
    },

    list() {
      return serial(() => listUnlocked())
    },

    saveConfig(patch) {
      return serial(async () => {
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
          throw new SoundStoreError(400, '配置必须是对象')
        }
        const library = await listUnlocked()
        const { config: current } = await readConfigUnlocked(library)
        const merged = {
          enabled: patch.enabled === undefined ? current.enabled : patch.enabled,
          volume: patch.volume === undefined ? current.volume : patch.volume,
          taskbarFlash:
            patch.taskbarFlash === undefined ? current.taskbarFlash : patch.taskbarFlash,
          titleBlink:
            patch.titleBlink === undefined ? current.titleBlink : patch.titleBlink,
          sounds:
            patch.sounds && typeof patch.sounds === 'object' && !Array.isArray(patch.sounds)
              ? { ...current.sounds, ...patch.sounds }
              : current.sounds,
        }
        const config = normalizeConfig(merged, library.map((file) => file.name))
        await writeConfigUnlocked(config)
        return stateUnlocked()
      })
    },

    readFile(name) {
      return serial(async () => {
        await ensureLayout()
        const format = formatOf(name)
        if (format === null) throw new SoundStoreError(400, '无效的音效文件名')
        const target = path.join(soundsDir, name)
        const stat = await fs.lstat(target).catch((error) => {
          if (error?.code === 'ENOENT') throw new SoundStoreError(404, '音效文件不存在')
          throw error
        })
        if (!stat.isFile()) throw new SoundStoreError(403, '不是普通文件')
        if (stat.size > maxFileBytes) {
          throw new SoundStoreError(413, '音效文件过大')
        }
        return {
          bytes: await fs.readFile(target),
          mime: AUDIO_MIME[format],
          format,
          name,
          size: stat.size,
        }
      })
    },

    upload(name, data) {
      return serial(async () => {
        await ensureLayout()
        if (typeof name !== 'string' || name.length === 0) {
          throw new SoundStoreError(400, '缺少文件名')
        }
        const rawLeaf = name.replace(/^.*[\\/]/, '')
        const ext = path.extname(rawLeaf).slice(1).toLowerCase()
        if (!AUDIO_MIME[ext]) {
          throw new SoundStoreError(415, '不支持的音频格式，请使用 WAV / MP3 / OGG / FLAC / M4A / AAC / OPUS / WebM')
        }
        const bytes = decodeBase64Upload(data)
        if (bytes.length > maxUploadBytes) {
          throw new SoundStoreError(413, '音效文件过大')
        }
        const stem = sanitizeUploadStem(rawLeaf, ext)
        for (let index = 0; index < 1000; index += 1) {
          const suffix = index === 0 ? '' : ` (${index + 1})`
          const candidate = `${stem}${suffix}.${ext}`
          try {
            await fs.writeFile(path.join(soundsDir, candidate), bytes, { flag: 'wx' })
            return { name: candidate, size: bytes.length, format: ext }
          } catch (error) {
            if (error?.code === 'EEXIST') continue
            throw error
          }
        }
        throw new SoundStoreError(409, '同名音效文件过多，请先清理音效目录')
      })
    },

    delete(name) {
      return serial(async () => {
        await ensureLayout()
        if (formatOf(name) === null) throw new SoundStoreError(400, '无效的音效文件名')
        const target = path.join(soundsDir, name)
        const stat = await fs.lstat(target).catch((error) => {
          if (error?.code === 'ENOENT') throw new SoundStoreError(404, '音效文件不存在')
          throw error
        })
        if (!stat.isFile()) throw new SoundStoreError(403, '不是普通文件')
        await fs.unlink(target)
        const library = await listUnlocked()
        const { config } = await readConfigUnlocked(library)
        // Persist the fallback if the deleted file was selected. If there was
        // never a config file, stateUnlocked will keep reporting saved:false.
        if (await fs.access(configPath).then(() => true, () => false)) {
          await writeConfigUnlocked(config)
        }
        return stateUnlocked()
      })
    },
  }
}
