import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { CODECS, resolutionSize, type ClientConfig } from '../shared'

const defaults: ClientConfig = {
  targetUrl: 'https://endfield.hypergryph.com/cloud',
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
    if (key === 'targetUrl' && typeof value === 'string' && value.length <= 4096) {
      const url = new URL(value)
      if (url.protocol !== 'https:' || url.username || url.password) throw Error('请输入不含账号或密码的 HTTPS 游戏地址')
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
    renameSync(temporary, file)
    value = next
    shortcutsSeen = seen
    return value
  }
  if (existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
      value = { ...value, ...checkedPatch(stored, true) }
      shortcutsSeen = stored.shortcutsSeen === true
    } catch (error) {
      const backup = file + '.invalid-' + Date.now()
      copyFileSync(file, backup)
      console.warn('配置无法读取，已备份到', backup, error)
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
