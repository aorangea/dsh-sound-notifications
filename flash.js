/**
 * Windows taskbar attention helper for the DSH Desktop host.
 *
 * The Host plugin runs in a Node-mode child process, so it cannot call
 * Electron's BrowserWindow API directly. Its parent process is the Desktop
 * main process, which owns the visible DSH windows. The small native helper
 * calls user32!FlashWindowEx on those windows until the user returns to DSH.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_HELPER_PATH = path.join(HERE, 'native', 'dsh-taskbar-flash.exe')
export const TASKBAR_FLASH_EVENTS = ['completion', 'approval']

export function isTaskbarFlashSupported(options = {}) {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const versions = options.versions ?? process.versions
  const parentPid = options.parentPid ?? process.ppid
  const helperPath = options.helperPath ?? DEFAULT_HELPER_PATH
  const existsSync = options.existsSync ?? fs.existsSync
  // DSH Desktop launches its Host as an Electron Node-mode child. This marker
  // distinguishes it from a dsh web/CLI server started in a terminal, whose
  // parent process may also own a visible (terminal) window.
  const electronHost = env?.ELECTRON_RUN_AS_NODE === '1' && Boolean(versions?.electron)

  return Boolean(
    platform === 'win32' &&
      electronHost &&
      Number.isInteger(parentPid) &&
      parentPid > 0 &&
      existsSync(helperPath),
  )
}

export function createTaskbarFlash(options = {}) {
  const helperPath = options.helperPath ?? DEFAULT_HELPER_PATH
  const parentPid = options.parentPid ?? process.ppid
  const spawnImpl = options.spawnImpl ?? spawn
  const supported = isTaskbarFlashSupported({ ...options, helperPath, parentPid })
  let active = false

  function runHelper(action) {
    if (!supported) return false
    try {
      const child = spawnImpl(
        helperPath,
        [action, '--pid', String(parentPid)],
        {
          windowsHide: true,
          stdio: 'ignore',
          detached: false,
        },
      )
      if (child && typeof child.on === 'function') {
        child.on('error', () => {
          // Flashing is an optional attention cue; never break notifications.
        })
      }
      if (child && typeof child.unref === 'function') child.unref()
      return true
    } catch {
      return false
    }
  }

  return {
    get supported() {
      return supported
    },

    get active() {
      return active
    },

    flash(kind) {
      if (!supported) {
        return { supported: false, action: 'flash', spawned: false }
      }
      if (kind !== undefined && !TASKBAR_FLASH_EVENTS.includes(kind)) {
        return { supported: true, action: 'flash', spawned: false, skipped: true }
      }
      active = true
      return { supported: true, action: 'flash', spawned: runHelper('flash') }
    },

    stop() {
      if (!active) {
        return { supported, action: 'stop', spawned: false }
      }
      active = false
      return { supported, action: 'stop', spawned: runHelper('stop') }
    },
  }
}
