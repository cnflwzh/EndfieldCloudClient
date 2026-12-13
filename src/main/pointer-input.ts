import type { PageWindow } from './page-window'
import { ipcMain, screen, type IpcMainInvokeEvent, type Input, type MouseInputEvent } from 'electron'
import { createWindowsPointer } from './windows-pointer'
import { RAW_COORD_BASE, RAW_COORD_PERIOD } from '../shared'

// Blink recalculates movementX/Y from screen coordinates for embedder mouse events.
// Carry cumulative raw travel in those fields so frame coalescing preserves motion.
function advance(previous: number, delta: number) {
  return ((previous + delta) % RAW_COORD_PERIOD + RAW_COORD_PERIOD) % RAW_COORD_PERIOD
}

/** Connect Win32 raw mouse deltas to Chromium at the game's locked target.
 * Buttons, wheel and every keyboard event continue through the normal window input path.
 */
export function attachPointerInput(win: PageWindow, authorize: (event: IpcMainInvokeEvent) => void, enabled: () => boolean) {
  const wc = win.pageContents
  let anchor: Electron.Point | null = null
  let virtual = { x: 0, y: 0 }
  let feeding = false
  let pageRequestedRelease = false
  let dx = 0, dy = 0
  let queued: NodeJS.Immediate | undefined
  type Modifier = NonNullable<MouseInputEvent['modifiers']>[number]
  const buttonBits = { left: 1, right: 2, middle: 4 } as const
  let buttons = 0
  let modifiers: Modifier[] = []
  const pointer = createWindowsPointer(win, (x, y) => {
    dx += x
    dy += y
    if (queued) return
    // Coalesce bursts from high-polling-rate mice within a single turn, preserving total travel.
    queued = setImmediate(() => {
      queued = undefined
      if (!anchor || !win.isFocused() || wc.isDestroyed()) return
      virtual.x = advance(virtual.x, dx)
      virtual.y = advance(virtual.y, dy)
      // The player treats a single move missing a held button as a release.
      // A press can predate capture or span a pointer-lock transition.
      buttons = pointer.buttonMask() ?? buttons
      const flags = modifiers.slice()
      if (buttons & 1) flags.push('leftbuttondown')
      if (buttons & 2) flags.push('rightbuttondown')
      if (buttons & 4) flags.push('middlebuttondown')
      const move: MouseInputEvent = {
        type: 'mouseMove', ...anchor, globalX: RAW_COORD_BASE + virtual.x, globalY: RAW_COORD_BASE + virtual.y,
        movementX: dx, movementY: dy, modifiers: flags
      }
      dx = dy = 0
      feeding = true
      try { wc.sendInputEvent(move) } finally { feeding = false }
    })
  }, () => {
    anchor = null
    if (queued) clearImmediate(queued)
    queued = undefined
    dx = dy = 0
    buttons = 0
    modifiers = []
    if (!pageRequestedRelease && !wc.isDestroyed()) wc.send('game:pointer-released')
  })
  wc.on('before-mouse-event', (event, mouse) => {
    if (!anchor) return
    if (mouse.type === 'mouseMove' && !feeding) { event.preventDefault(); return }
    const button = mouse.button && buttonBits[mouse.button]
    if (button && mouse.type === 'mouseDown') buttons |= button
    if (button && mouse.type === 'mouseUp') buttons &= ~button
  })
  wc.on('before-input-event', (_event, input: Input) => {
    if (anchor) {
      modifiers = []
      if (input.control) modifiers.push('control')
      if (input.alt) modifiers.push('alt')
      if (input.shift) modifiers.push('shift')
      if (input.meta) modifiers.push('meta')
    }
  })
  ipcMain.handle('game:pointer-lock', (event, x: number, y: number) => {
    authorize(event)
    if (!enabled() || !Number.isFinite(x) || !Number.isFinite(y) || !win.isFocused()) return false
    const zoom = wc.getZoomFactor()
    const content = win.getPageBounds()
    const point = { x: Math.round(x * zoom), y: Math.round(y * zoom) }
    if (point.x < 0 || point.y < 0 || point.x >= content.width || point.y >= content.height) return false
    if (!pointer.lock(x, y)) return false
    anchor = point
    virtual = { x: 0, y: 0 }
    return screen.getCursorScreenPoint()
  })
  ipcMain.handle('game:pointer-release', event => {
    authorize(event)
    pageRequestedRelease = true
    try { pointer.release() } finally { pageRequestedRelease = false }
  })
  win.once('closed', () => {
    ipcMain.removeHandler('game:pointer-lock')
    ipcMain.removeHandler('game:pointer-release')
  })
  return pointer.release
}
