import type { PageWindow } from './page-window'
import { ipcMain, screen, type IpcMainInvokeEvent, type Input, type MouseInputEvent } from 'electron'
import { createWindowsPointer } from './windows-pointer'
import { type ClientConfig, RAW_COORD_BASE, RAW_COORD_PERIOD } from '../shared'

// Blink recalculates movementX/Y from screen coordinates for embedder mouse events.
// Carry cumulative raw travel in those fields so frame coalescing preserves motion.
function advance(previous: number, delta: number) {
  return ((previous + delta) % RAW_COORD_PERIOD + RAW_COORD_PERIOD) % RAW_COORD_PERIOD
}

/** Connect Win32 raw mouse deltas to Chromium at the game's locked target.
 * Buttons, wheel and every keyboard event continue through the normal window input path.
 */
export function attachPointerInput(win: PageWindow, authorize: (event: IpcMainInvokeEvent) => void, config: () => ClientConfig, locked: (active:boolean)=>void, activity:()=>void) {
  const wc = win.pageContents
  let anchor: Electron.Point | null = null
  let virtual = { x: 0, y: 0 }
  let feeding = false
  let pageRequestedRelease = false
  let dx = 0, dy = 0
  let end = 0
  let tail: NodeJS.Timeout | undefined
  let queued: NodeJS.Immediate | undefined
  type Modifier = NonNullable<MouseInputEvent['modifiers']>[number]
  const buttonBits = { left: 1, right: 2, middle: 4 } as const
  let buttons = 0
  let modifiers: Modifier[] = []
  let carryX = 0, carryY = 0, packets = 0, moves = 0, locks = 0
  let start = performance.now(), leftSince = 0
  const events:string[] = []
  function trace(name:string) {
    if (!config().inputDiagnostics) return
    events.push(new Date().toTimeString().slice(0,8) + '  ' + name)
    if (events.length > 12) events.shift()
  }
  function setButtons(next:number) {
    if ((next ^ buttons) & 1) {
      leftSince = next & 1 ? performance.now() : 0
      trace(leftSince ? '左键按下' : '左键释放')
    }
    buttons = next
  }
  function report() {
    if (!config().inputDiagnostics) { events.length = 0; return '' }
    const duration = Math.max(1,(anchor ? performance.now() : end)-start)
    const label = [buttons&1?'左':'',buttons&2?'右':'',buttons&4?'中':''].filter(Boolean).join('、')
    return [anchor?'Win32 已锁定':'当前未锁定', '锁定 ' + locks + ' 次 · 最近锁定期间均值 ' +
      Math.round(packets*1000/duration)+' Hz 原始 / '+Math.round(moves*1000/duration)+' Hz 投递',
      '按下 '+(label||'无')+(leftSince?' · 左键 '+((performance.now()-leftSince)/1000).toFixed(1)+' 秒':''),...events].join('\n')
  }
  const pointer = createWindowsPointer(win, enqueue, release)
  function enqueue(x:number, y:number, finish=false) {
    clearTimeout(tail)
    if (!finish) packets++
    dx += x
    dy += y
    if (queued) return
    // Coalesce bursts from high-polling-rate mice within a single turn, preserving total travel.
    queued = setImmediate(() => {
      queued = undefined
      if (!anchor || !win.isFocused() || wc.isDestroyed()) return
      activity()
      const c = config()
      // Use hundredths of a count to retain fractional travel at low sensitivity.
      carryX += dx * c.sensitivityX * (c.invertX ? -1 : 1)
      carryY += dy * (c.linkAxes ? c.sensitivityX : c.sensitivityY) * (c.invertY ? -1 : 1)
      const gain = finish ? 1 : (100-c.smooth)/100
      dx = Math.trunc(carryX * gain / 100)
      dy = Math.trunc(carryY * gain / 100)
      carryX -= dx * 100
      carryY -= dy * 100
      // Flush remaining whole counts after movement stops, retaining the fraction.
      if (Math.abs(carryX)>=100 || Math.abs(carryY)>=100)
        tail = setTimeout(()=>enqueue(0,0,true), 12)
      if (!dx && !dy) return
      moves++
      virtual.x = advance(virtual.x, dx)
      virtual.y = advance(virtual.y, dy)
      // The player treats a single move missing a held button as a release.
      // A press can predate capture or span a pointer-lock transition.
      setButtons(pointer.buttonMask() ?? buttons)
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
  }
  function release() {
    clearTimeout(tail)
    end = performance.now()
    anchor = null
    if (queued) clearImmediate(queued)
    queued = undefined
    dx = dy = 0
    trace('解除锁定')
    locked(false)
    carryX = carryY = buttons = leftSince = 0
    modifiers = []
    if (!pageRequestedRelease && !wc.isDestroyed()) wc.send('game:pointer-released')
  }
  wc.on('before-mouse-event', (event, mouse) => {
    if (!anchor) return
    if (mouse.type === 'mouseMove' && !feeding) { event.preventDefault(); return }
    const button = mouse.button && buttonBits[mouse.button]
    if (button && mouse.type === 'mouseDown') setButtons(buttons | button)
    if (button && mouse.type === 'mouseUp') setButtons(buttons & ~button)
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
    if (!config().fullscreenTakeover || !Number.isFinite(x) || !Number.isFinite(y) || !win.isFocused()) return false
    const zoom = wc.getZoomFactor()
    const content = win.getPageBounds()
    const point = { x: Math.round(x * zoom), y: Math.round(y * zoom) }
    if (point.x < 0 || point.y < 0 || point.x >= content.width || point.y >= content.height) return false
    if (!pointer.lock(x, y)) return false
    anchor = point
    locked(true)
    locks++
    start = performance.now()
    packets = moves = 0
    trace('开始锁定')
    setButtons(pointer.buttonMask() ?? buttons)
    virtual = { x: 0, y: 0 }
    return screen.getCursorScreenPoint()
  })
  ipcMain.handle('game:pointer-release', event => {
    authorize(event)
    pageRequestedRelease = true
    try { pointer.release() } finally { pageRequestedRelease = false }
  })
  win.pageContents.once('destroyed', () => {
    ipcMain.removeHandler('game:pointer-lock')
    ipcMain.removeHandler('game:pointer-release')
  })
  return {release:pointer.release, report, held:()=>!!(anchor && (pointer.buttonMask() ?? buttons))}
}
