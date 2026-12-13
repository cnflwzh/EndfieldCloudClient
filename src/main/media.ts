import { app, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, shell, type IpcMainInvokeEvent } from 'electron'
import { mkdir, open, readFile, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import type { ClientConfig } from '../shared'
import type { PageWindow } from './page-window'

const MB = 1024 * 1024

function bytes(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(limit / 3) * 4)
    throw Error('媒体数据超出限制')
  const data = Buffer.from(value, 'base64')
  if (!data.length || data.length > limit) throw Error('媒体数据不完整')
  return data
}

/** Save captures only under a native-selected directory. Do not accept a renderer path or expose one to the site. */
export function attachMedia(win: PageWindow, authorize: (event: IpcMainInvokeEvent) => void, config: () => ClientConfig) {
  const wc = win.pageContents
  const preference = join(app.getPath('userData'), 'media-directory.json')
  const standard = join(app.getPath('videos'), 'Endfield')
  let directory = readFile(preference, 'utf8').then(async raw => {
    const path: unknown = JSON.parse(raw)
    return typeof path === 'string' && isAbsolute(path) && (await stat(path)).isDirectory() ? path : standard
  }).catch(() => standard)
  let choosing = false
  let lastShot = -Infinity
  let lastFolder = -Infinity
  let generation = 0
  type Writer = { file: FileHandle; name: string; size: number; busy: boolean }
  const writers = new Map<string, Writer>()
  // Native mute also covers Web Audio, which has no HTMLMediaElement.volume.
  function syncMute() {
    if (win.isDestroyed() || wc.isDestroyed()) return
    const options = config()
    wc.setAudioMuted(options.muted || !options.volume || (win.isMinimized() && options.muteMinimized) ||
      (!win.isFocused() && !options.backgroundVolume))
  }
  win.on('focus', syncMute)
  win.on('blur', syncMute)
  win.on('minimize', syncMute)
  win.on('restore', syncMute)
  wc.on('dom-ready', syncMute)
  const dispose = () => {
    generation++
    for (const writer of writers.values()) void writer.file.close().catch(() => {})
    writers.clear()
  }
  wc.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) dispose() })
  wc.on('render-process-gone', dispose)
  win.pageContents.once('destroyed', () => { dispose(); ipcMain.removeHandler('game:media') })

  async function location(kind: string, extension: string) {
    const root = await directory
    const date = new Date()
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString()
    const day = local.slice(0, 10)
    const folder = join(root, day)
    await mkdir(folder, { recursive: true })
    const stamp = local.slice(0, 19).replace(/[-:]/g, '').replace('T', '_')
    return join(folder, `Endfield_${kind}_${stamp}_${randomUUID().slice(0, 8)}.${extension}`)
  }

  ipcMain.handle('game:media', async (event, operation: string, payload?: unknown) => {
    authorize(event)
    if (operation === 'sync-mute') { syncMute(); return }
    const current = generation
    const check = () => {
      if (generation !== current || wc.isDestroyed()) throw Error('游戏页面已切换')
      authorize(event)
    }
    if (operation === 'folder' || operation === 'open-folder') {
      if (choosing || performance.now() - lastFolder < 750) return ''
      lastFolder = performance.now()
      choosing = true
      try {
        const root = await directory
        check()
        if (operation === 'open-folder') {
          await mkdir(root, { recursive: true })
          check()
          if (await shell.openPath(root)) throw Error('无法打开保存目录')
          return ''
        }
        const result = await dialog.showOpenDialog(win, {
          title: '选择截图和录像目录', defaultPath: root, properties: ['openDirectory', 'createDirectory']
        })
        if (result.canceled || !result.filePaths.length) return ''
        check()
        await writeFile(preference, JSON.stringify(result.filePaths[0]), { mode: 0o600 })
        directory = Promise.resolve(result.filePaths[0])
        return '已更新截图与录像目录'
      } finally { choosing = false }
    }
    if (operation === 'capture') {
      if (config().screenshotMode !== 'window' || !win.isFocused()) throw Error('请在游戏窗口内截图')
      const image = await wc.capturePage()
      check()
      if (image.isEmpty()) throw Error('无法截取画面')
      return image.toDataURL()
    }
    if (operation === 'shot') {
      if (performance.now() - lastShot < 350) throw Error('截图过于频繁')
      lastShot = performance.now()
      const data = bytes(payload, 48 * MB)
      const { screenshotFormat: format, screenshotCopy } = config()
      const valid = format === 'png' ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        : format === 'jpeg' ? data.subarray(0, 3).toString('hex') === 'ffd8ff'
        : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
      if (!valid) throw Error('截图格式不匹配')
      const path = await location('Shot', format === 'jpeg' ? 'jpg' : format)
      check()
      await writeFile(path, data, { flag: 'wx', mode: 0o600 })
      if (screenshotCopy && current === generation) {
        try {
          const image = nativeImage.createFromBuffer(data)
          if (image.isEmpty()) throw Error()
          const png = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
          await clipboard.write([new ClipboardItem({ 'image/png': png })])
        } catch { return '已保存 ' + basename(path) + '，剪贴板复制失败' }
      }
      return '已保存 ' + basename(path)
    }
    const replay = operation.startsWith('replay:')
    const channel = replay ? 'replay' : 'record'
    const writer = writers.get(channel)
    if (operation === channel + ':end') {
      if (!writer || writer.busy) throw Error('录像已结束或仍在写入')
      writers.delete(channel)
      await writer.file.close()
      return '已保存 ' + writer.name
    }
    if (operation !== channel + ':append' || writer?.busy) throw Error('无效录像请求')
    const data = bytes(payload, 2 * MB)
    let target = writer
    if (!target) {
      if (data.subarray(0, 4).toString('hex') !== '1a45dfa3') throw Error('无效 WebM 文件头')
      const path = await location(replay ? 'Replay' : 'Record', 'webm')
      check()
      const file = await open(path, 'wx', 0o600)
      if (current !== generation || writers.has(channel)) {
        await file.close()
        throw Error('录像请求已取消')
      }
      target = { file, name: basename(path), size: 0, busy: false }
      writers.set(channel, target)
    }
    target.busy = true
    try {
      target.size += data.length
      if (target.size > (replay ? 512 : 32768) * MB) throw Error('录像已达单文件上限')
      await target.file.writeFile(data)
    } catch (error) {
      if (writers.get(channel) === target) writers.delete(channel)
      await target.file.close().catch(() => {})
      throw error
    } finally { target.busy = false }
  })
}
