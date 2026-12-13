import type { PageWindow } from './page-window'
import { screen } from 'electron'

const WM_INPUT = 0x00ff
const RID_INPUT = 0x10000003
const UINT_ERROR = 0xffffffff

function loadUser32() {
  // Use the process architecture's DLL and native binding only on the first lock.
  const koffi: typeof import('koffi') = require('koffi')
  const dll = koffi.load('user32.dll')
  return {
    registration: dll.func('uint32_t __stdcall GetRegisteredRawInputDevices(void *, void *, uint32_t)'),
    register: dll.func('int __stdcall RegisterRawInputDevices(const void *, uint32_t, uint32_t)'),
    input: dll.func('uint32_t __stdcall GetRawInputData(uintptr_t, uint32_t, void *, void *, uint32_t)'),
    keyboardState: dll.func('int __stdcall GetKeyboardState(void *)'),
    foreground: dll.func('uintptr_t __stdcall GetForegroundWindow()'),
    position: dll.func('int __stdcall GetCursorPos(void *)'),
    move: dll.func('int __stdcall SetCursorPos(int, int)'),
    getClip: dll.func('int __stdcall GetClipCursor(void *)'),
    clip: dll.func('int __stdcall ClipCursor(const void *)'),
    metric: dll.func('int __stdcall GetSystemMetrics(int)'),
  }
}
type User32 = ReturnType<typeof loadUser32>

function pointer(buf: Buffer): bigint {
  return buf.length === 8 ? buf.readBigUInt64LE() : BigInt(buf.readUInt32LE())
}

function rect(x: number, y: number, width: number, height: number): Buffer {
  const result = Buffer.alloc(16)
  result.writeInt32LE(x, 0)
  result.writeInt32LE(y, 4)
  result.writeInt32LE(x + width, 8)
  result.writeInt32LE(y + height, 12)
  return result
}

function anchorPoint(win: PageWindow, x: number, y: number) {
  const bounds = win.getPageBounds()
  const zoom = win.pageContents.getZoomFactor()
  const left = Math.floor(x * zoom), top = Math.floor(y * zoom)
  if (left < 0 || top < 0 || left >= bounds.width || top >= bounds.height) return null
  return screen.dipToScreenPoint({ x: bounds.x + left, y: bounds.y + top })
}

// Windows has one process-wide raw-input target per top-level collection. Only
// replace the mouse registration, and preserve Chromium's exact flags and HWND.
function previousMouse(api: User32, deviceSize: number): Buffer {
  const count = Buffer.alloc(4)
  let capacity = 16
  for (;;) {
    count.writeUInt32LE(capacity)
    const devices = Buffer.alloc(capacity * deviceSize)
    const n: number = api.registration(devices, count, deviceSize)
    if (n === UINT_ERROR) {
      const needed = count.readUInt32LE()
      if (needed <= capacity || needed > 65536) throw Error('无法读取 Raw Input 注册表')
      capacity = needed
      continue
    }
    for (let i = 0; i < n; i++) {
      const device = devices.subarray(i * deviceSize, (i + 1) * deviceSize)
      if (device.readUInt16LE(0) === 1 && device.readUInt16LE(2) === 2) return Buffer.from(device)
    }
    const remove = Buffer.alloc(deviceSize)
    remove.writeUInt16LE(1, 0) // HID Generic Desktop
    remove.writeUInt16LE(2, 2) // Mouse
    remove.writeUInt32LE(1, 4) // RIDEV_REMOVE requires a null target
    return remove
  }
}

/**
 * Capture relative mouse movement for a focused game. lock() takes CSS viewport
 * coordinates and returns false if capture could not start. release() restores
 * cursor state and registrations; onRelease runs once per successful lock.
 * Mouse buttons, wheels and keyboard input keep their normal Chromium delivery.
 */
export function createWindowsPointer(
  win: PageWindow, onMove: (dx: number, dy: number) => void, onRelease: () => void,
) {
  const keyState = Buffer.alloc(256)
  let api: User32 | undefined
  let restore: (() => void) | undefined
  let reposition: (() => void) | undefined

  function release() {
    if (!restore) return
    const cleanup = restore
    restore = undefined
    reposition = undefined
    try { cleanup() } finally { onRelease() }
  }

  function lock(x: number, y: number): boolean {
    if (process.platform !== 'win32' || win.isDestroyed() || !win.isFocused() ||
        !Number.isFinite(x) || !Number.isFinite(y)) return false
    if (restore) return true
    if (win.isWindowMessageHooked(WM_INPUT)) return false
    try {
      const native = api ??= loadUser32()
      const handle = win.getNativeWindowHandle()
      if (handle.length !== 4 && handle.length !== 8) return false
      const hwnd = pointer(handle)
      if (BigInt(native.foreground()) !== hwnd) return false
      const anchor = anchorPoint(win, x, y)
      if (!anchor) return false
      let clip = rect(anchor.x, anchor.y, 1, 1)
      const oldClip = Buffer.alloc(16), oldPos = Buffer.alloc(8)
      if (!native.getClip(oldClip) || !native.position(oldPos)) return false
      // GetClipCursor returns the virtual desktop rectangle for an unclipped cursor.
      const desktop = rect(native.metric(76), native.metric(77), native.metric(78), native.metric(79))
      const prior = previousMouse(native, 8 + handle.length)
      const target = Buffer.alloc(prior.length)
      target.writeUInt16LE(1, 0)
      target.writeUInt16LE(2, 2)
      handle.copy(target, 8) // flags=0: foreground delivery, normal legacy button and wheel messages.

      const header = 8 + 2 * handle.length
      const data = Buffer.alloc(header + 24), size = Buffer.alloc(4)
      win.hookWindowMessage(WM_INPUT, (wParam, lParam) => {
        // Fetch header and payload together. Oversized HID packets fail the length
        // check, and only mouse payloads with a complete RAWMOUSE are decoded.
        if (!restore || wParam.readUInt32LE() !== 0 || BigInt(native.foreground()) !== hwnd) return
        const raw = pointer(lParam)
        size.writeUInt32LE(data.length)
        if (native.input(raw, RID_INPUT, data, size, header) !== data.length ||
            data.readUInt32LE() !== 0 || (data.readUInt16LE(header) & 1)) return
        const dx = data.readInt32LE(header + 12), dy = data.readInt32LE(header + 16)
        if (dx || dy) onMove(dx, dy)
      })

      let registered = false, clipped = false
      const cleanup = () => {
        if (clipped) {
          const current = Buffer.alloc(16)
          // Do not overwrite a new foreground app's clip during a focus change.
          if (native.getClip(current) && current.equals(clip)) {
            if (!native.clip(oldClip.equals(desktop) ? null : oldClip)) native.clip(null)
            native.move(oldPos.readInt32LE(0), oldPos.readInt32LE(4))
          }
        }
        if (registered && !native.register(prior, 1, prior.length)) {
          // A previously registered window may already have been destroyed.
          const remove = Buffer.from(target)
          remove.writeUInt32LE(1, 4)
          remove.fill(0, 8)
          native.register(remove, 1, remove.length)
        }
        if (!win.isDestroyed()) win.unhookWindowMessage(WM_INPUT)
      }
      try {
        registered = !!native.register(target, 1, target.length)
        if (!registered || BigInt(native.foreground()) !== hwnd) return false
        clipped = !!native.clip(clip)
        if (!clipped || !native.move(anchor.x, anchor.y)) return false
        restore = cleanup
        reposition = () => {
          const point = anchorPoint(win, x, y)
          if (!point || BigInt(native.foreground()) !== hwnd) { release(); return }
          const next = rect(point.x, point.y, 1, 1)
          if (clip.equals(next)) return
          if (!native.clip(next)) { release(); return }
          clip = next
        }
        return true
      } finally {
        if (!restore) cleanup()
      }
    } catch (error) {
      console.warn('无法启动 Windows 鼠标捕获', error)
      return false
    }
  }

  if (process.platform === 'win32') {
    win.on('blur', release)
    win.on('move', () => reposition?.())
    win.on('resize', () => reposition?.())
    win.on('close', release)
    win.on('closed', release)
    win.pageContents.on('render-process-gone', release)
    win.pageContents.on('did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) release()
    })
  }
  // Read the GUI thread's processed button state once per coalesced move.
  // Sampling asynchronous hardware state could race ahead of a queued mouseUp.
  function buttonMask(): number | undefined {
    if (!restore || !api?.keyboardState(keyState)) return undefined
    return (keyState[1] >> 7) | ((keyState[2] >> 7) << 1) | ((keyState[4] >> 7) << 2)
  }
  return { lock, release, buttonMask }
}
