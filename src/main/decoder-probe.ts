import type { PageWindow } from './page-window'
import { ipcMain, WebContentsView, type IpcMainInvokeEvent } from 'electron'
import type { DecoderInfo, DecoderStream } from '../shared'
import { PARTITION } from './session'

/** Executes only inside the bundled Chromium WebUI. Return two fields from the matching inbound track. */
async function readDecoder(rid: number, stream: DecoderStream): Promise<DecoderInfo | null> {
  const moduleUrl = 'chrome://resources/js/cr.js'
  const { addWebUiListener } = await import(moduleUrl)
  type Row = { type: string; kind: string; ssrc: number; trackIdentifier?: string; decoderImplementation?: string; powerEfficientDecoder?: boolean }
  return new Promise(resolve => {
    addWebUiListener('add-standard-stats', (data: { rid: number; reports: [string, Row][] }) => {
      if (data.rid !== rid) return
      for (const [id, row] of data.reports) {
        if (id !== stream.id || row.type !== 'inbound-rtp' || row.kind !== 'video' || row.ssrc !== stream.ssrc) continue
        if (stream.track && row.trackIdentifier !== stream.track) continue
        if (row.decoderImplementation || typeof row.powerEfficientDecoder === 'boolean') {
          resolve({ implementation: row.decoderImplementation ?? '', efficient: row.powerEfficientDecoder ?? null })
        }
      }
    })
  })
}

/** Sample Chromium's unredacted diagnostics on demand. The view has no window, preload or remote content. */
export function attachDecoderProbe(win: PageWindow, authorize: (event: IpcMainInvokeEvent) => void) {
  let cancel: (() => void) | undefined
  let lastRequest = 0
  ipcMain.handle('game:decoder', async (event, stream: DecoderStream | null): Promise<DecoderInfo | null> => {
    authorize(event)
    if (stream === null) { cancel?.(); return null }
    if (cancel || Date.now() - lastRequest < 1000 || !stream ||
        typeof stream.id !== 'string' || stream.id.length > 256 || typeof stream.track !== 'string' ||
        stream.track.length > 256 || !Number.isInteger(stream.ssrc) || stream.ssrc < 0 || stream.ssrc > 0xffffffff) return null
    lastRequest = Date.now()
    const view = new WebContentsView({ webPreferences: {
      partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    } })
    const contents = view.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    const rid = event.sender.mainFrame.processId
    const stopped = new Promise<null>(resolve => { cancel = () => resolve(null) })
    const timeout = setTimeout(() => cancel?.(), 5500)
    try {
      const query = contents.loadURL('chrome://webrtc-internals/').then(() => {
        if (contents.isDestroyed()) return null
        return contents.executeJavaScript('(' + readDecoder.toString() + ')(' + rid + ',' +
          JSON.stringify({ id: stream.id, ssrc: stream.ssrc, track: stream.track }) + ')')
      })
      return await Promise.race([stopped, query])
    } catch { return null } finally {
      clearTimeout(timeout)
      cancel = undefined
      if (!contents.isDestroyed()) contents.close()
    }
  })
  win.pageContents.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) cancel?.() })
  win.pageContents.on('render-process-gone', () => cancel?.())
  win.once('closed', () => { cancel?.(); ipcMain.removeHandler('game:decoder') })
}
