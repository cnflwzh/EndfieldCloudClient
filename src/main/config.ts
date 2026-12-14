import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { CODECS, resolutionSize, type ClientConfig } from '../shared'

import { preferences, validPreference } from '../preferences'

export const defaultTarget = 'https://endfield.hypergryph.com/cloud'
const defaults: ClientConfig = {
  ...preferences,
  targetUrl: defaultTarget,
  codec: 'auto',
  resolution: 'auto',
  lowLatency: true,
  showHud: false,
  showAddressBar: true,
  keepAlive: false,
  fullscreenTakeover: true,
  fullscreen: false,
  sharpen: 0, contrast: 100, saturation: 100, brightness: 100
}

function checkedPatch(data: unknown, fromFile: boolean): Partial<ClientConfig> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('配置必须是 JSON 对象')
  const patch: Partial<ClientConfig> = {}
  for (const [key, value] of Object.entries(data)) {
    if (Object.hasOwn(preferences,key)) {
      if (!validPreference(key,value)) throw Error('无效设置项 ' + key)
      Object.assign(patch, { [key]: value })
    } else if (key === 'targetUrl' && typeof value === 'string' && value.length <= 4096) {
      const url = new URL(value)
      if (url.protocol !== 'https:' || url.username || url.password) throw Error('请输入不含账号或密码的 HTTPS 游戏地址')
      if (url.href.length > 4096) throw Error('规范化后的游戏地址过长')
      patch.targetUrl = url.href
    } else if (key === 'resolution' && typeof value === 'string' && (value === 'auto' || resolutionSize(value))) {
      patch.resolution = value
    } else if (key === 'codec' && CODECS.some(codec => codec === value)) {
      patch.codec = value as ClientConfig['codec']
    } else if ((key === 'fullscreenTakeover' || key === 'lowLatency' || key === 'showHud' || key === 'showAddressBar' || key === 'keepAlive' || (fromFile && key === 'fullscreen')) && typeof value === 'boolean') {
      patch[key] = value
    } else if ((key === 'sharpen' || key === 'contrast' || key === 'saturation' || key === 'brightness') &&
      typeof value === 'number' && Number.isFinite(value) &&
      value >= (key === 'sharpen' ? 0 : 50) && value <= (key === 'sharpen' ? 100 : 150)) {
      patch[key] = Math.round(value)
    } else if (!fromFile || Object.hasOwn(defaults, key)) {
      throw Error('无效设置项 ' + key)
    }
  }
  return patch
}

/** Loads the profile once. Updates are validated and committed by atomic rename before acknowledgement. */
export function openConfig(directory: string, smoke: boolean) {
  mkdirSync(directory, { recursive: true })
  const file = join(directory, 'config.json')
  let value = { ...defaults, ...(smoke ? { codec: 'VP9' as const } : {}) }
  let shortcutsSeen = false
  function write(next: ClientConfig, seen = shortcutsSeen) {
    const temporary = file + '.tmp'
    writeFileSync(temporary, JSON.stringify({ ...next, shortcutsSeen: seen }, null, 2) + '\n', { mode: 0o600 })
    // Windows can briefly deny replacement while another reader has the file
    // open. Keep the old config intact and bound the synchronous retry to 70 ms.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temporary, file)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (process.platform !== 'win32' || attempt >= 3 ||
            (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 << attempt)
      }
    }
    value = next
    shortcutsSeen = seen
    return value
  }
  if (existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw Error('配置必须是 JSON 对象')
      const invalid: string[] = []
      for (const [key, field] of Object.entries(stored)) {
        // v1.1.0 had no cursor binding. Preserve all existing custom shortcuts.
        const migrated = key === 'shortcuts' && field && typeof field === 'object' && !Array.isArray(field)
          ? { cursor: preferences.shortcuts.cursor, ...field } : field
        try { Object.assign(value, checkedPatch({ [key]: migrated }, true)) }
        catch { invalid.push(key) }
      }
      if (!Object.hasOwn(stored, 'latencyMode')) value.latencyMode = value.lowLatency ? 'fast' : 'auto'
      shortcutsSeen = stored.shortcutsSeen === true
      // Keep the valid fields even when a legacy URL exceeds the normalized limit.
      if (invalid.length) throw Error('已恢复无效设置项 ' + invalid.join('、'))
    } catch (error) {
      const backup = file + '.invalid-' + Date.now()
      copyFileSync(file, backup)
      console.warn('配置含有无效内容，已备份到', backup, error)
      write(value)
    }
  } else write(value)
  return {
    get: () => value,
    hasSeenShortcuts: () => shortcutsSeen,
    markShortcutsSeen: () => write(value, true),
    save: (patch: unknown) => write({ ...value, ...checkedPatch(patch, false) }),
    setFullscreen: (fullscreen: boolean) => value.fullscreen === fullscreen ? value : write({ ...value, fullscreen })
  }
}

export type ConfigStore = ReturnType<typeof openConfig>
