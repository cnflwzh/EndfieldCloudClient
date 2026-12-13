import type { PageWindow } from './page-window'
import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'

const intervalMs = 5 * 60_000

/** Start or stop a five-minute clock for this game window. Closing the window disposes the clock and IPC. */
export function attachKeepAlive(win: PageWindow, permitted: (event: IpcMainEvent) => boolean, hasPopup: () => boolean) {
  const contents = win.pageContents
  let timer: NodeJS.Timeout | undefined
  let sequence = 0
  let pending = 0
  let expires = 0
  let spaceHeld = false
  const invalidate = () => { pending = 0 }
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) { invalidate(); spaceHeld = false }
  })
  contents.on('before-input-event', (_event, input) => {
    if (input.code === 'Space') spaceHeld = input.type === 'keyDown'
  })
  win.on('blur', () => { spaceHeld = false })
  function eligible() {
    const focused = BrowserWindow.getFocusedWindow()
    return !hasPopup() && !contents.isDestroyed() && win.isEnabled() && !contents.isLoadingMainFrame() && !spaceHeld && (!focused || focused === win)
  }
  const ready = async (event: IpcMainEvent, tick: unknown) => {
    if (!pending || tick !== pending || !permitted(event)) return
    invalidate()
    if (performance.now() > expires || !eligible()) return
    // Target only this renderer, including when minimized. OS-level input would send Space
    // to whichever application the user is currently using.
    const debuggerApi = contents.debugger
    const key = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }
    let attachedHere = false
    let pressed = false
    try {
      if (!debuggerApi.isAttached()) { debuggerApi.attach(); attachedHere = true }
      await debuggerApi.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
      pressed = true
      await debuggerApi.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
      pressed = false
    } catch {
      if (!contents.isDestroyed()) console.warn('本次防断线按键未能送达')
    } finally {
      if (pressed && !contents.isDestroyed() && debuggerApi.isAttached()) {
        await debuggerApi.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key }).catch(() => {})
      }
      if (attachedHere && !contents.isDestroyed() && debuggerApi.isAttached()) debuggerApi.detach()
    }
  }
  ipcMain.on('game:keep-alive-ready', ready)
  function configure(enabled: boolean) {
    if (enabled === Boolean(timer)) return
    if (enabled) {
      timer = setInterval(() => {
        invalidate()
        if (!eligible()) return
        pending = ++sequence
        expires = performance.now() + 2000
        contents.send('game:keep-alive-tick', pending)
      }, intervalMs)
    } else {
      clearInterval(timer)
      timer = undefined
      invalidate()
    }
  }
  win.once('closed', () => {
    configure(false)
    ipcMain.removeListener('game:keep-alive-ready', ready)
  })
  return configure
}
