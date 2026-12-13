import type { PageWindow } from './page-window'
import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'

import type { ClientConfig } from '../shared'

/** Start or stop an idle clock for this game window. Closing the window disposes the clock and IPC. */
export function attachKeepAlive(win: PageWindow, permitted: (event: IpcMainEvent) => boolean, hasPopup: () => boolean, held:()=>boolean, live:()=>boolean) {
  const contents = win.pageContents
  let timer: NodeJS.Timeout | undefined
  let sequence = 0
  let pending = 0
  let expires = 0
  let last = '', due = 0, warned = false
  let settings: ClientConfig
  const keys = new Set<string>(), buttons = new Set<string>()
  const invalidate = () => { pending = 0 }
  function restart() {
    invalidate()
    warned = false
    due = Date.now() + settings.idleMinutes*60000
  }
  function activity() {
    if (!timer) return
    invalidate()
    if (settings.idleOnly) restart()
  }
  const reset = () => { invalidate(); keys.clear(); buttons.clear() }
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) reset()
  })
  contents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown') keys.add(input.code)
    if (input.type === 'keyUp') keys.delete(input.code)
    activity()
  })
  contents.on('before-mouse-event', (_e, input) => {
    if (input.type === 'mouseDown' && input.button) buttons.add(input.button)
    if (input.type === 'mouseUp' && input.button) buttons.delete(input.button)
    activity()
  })
  win.on('blur', reset)
  function eligible() {
    const focused = BrowserWindow.getFocusedWindow()
    return live() && !hasPopup() && !contents.isDestroyed() && win.isEnabled() &&
      !contents.isLoadingMainFrame() && !keys.size && !buttons.size && !held() &&
      (!focused || (focused === win && !settings.backgroundOnly && contents.isFocused()))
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
      last = new Date().toLocaleTimeString()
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
  function configure(next: ClientConfig) {
    const prev = settings
    settings = next
    if (prev && prev.keepAlive === next.keepAlive && prev.idleMinutes === next.idleMinutes &&
      prev.idleOnly === next.idleOnly && prev.backgroundOnly === next.backgroundOnly) return
    clearInterval(timer)
    timer = undefined
    restart()
    if (!next.keepAlive) return
    timer = setInterval(() => {
      const remaining = due - Date.now()
      if (remaining > 5000) return
      if (remaining > 0) {
        if (settings.idleWarning && !warned && eligible()) {
          warned = true
          contents.send('game:notice', '防断线将在约 5 秒后尝试发送空格')
        }
        return
      }
      restart()
      if (!eligible()) return
      pending = ++sequence
      expires = performance.now() + 2000
      contents.send('game:keep-alive-tick', pending)
    }, 1000)
  }
  win.once('closed', () => {
    clearInterval(timer)
    invalidate()
    ipcMain.removeListener('game:keep-alive-ready', ready)
  })
  return { configure, activity, restart, status:()=> timer ?
    '上次发送 '+(last||'无')+' · 下次检查 '+new Date(due).toLocaleTimeString() : '防断线已关闭' }
}
