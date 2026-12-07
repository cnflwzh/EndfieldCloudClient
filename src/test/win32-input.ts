import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';

/** Native input for the focused smoke-test window. Load only after Win32 capture is confirmed. */
export function win32Input(win: BrowserWindow) {
  const koffi: typeof import('koffi') = require('koffi');
  const library = koffi.load('user32.dll');
  const mouseEvent = library.func('void __stdcall mouse_event(uint32_t flags, uint32_t dx, uint32_t dy, uint32_t data, uintptr_t extra)');
  const keyEvent = library.func('void __stdcall keybd_event(uint8_t key, uint8_t scan, uint32_t flags, uintptr_t extra)');
  const readClip = library.func('int __stdcall GetClipCursor(void *rect)');
  const readPos = library.func('int __stdcall GetCursorPos(void *point)');

  function clip() {
    const rect = Buffer.alloc(16);
    assert(readClip(rect), 'GetClipCursor 失败');
    return {left: rect.readInt32LE(0), top: rect.readInt32LE(4), right: rect.readInt32LE(8), bottom: rect.readInt32LE(12)};
  }
  function cursor() {
    const point = Buffer.alloc(8);
    assert(readPos(point), 'GetCursorPos 失败');
    return {x: point.readInt32LE(0), y: point.readInt32LE(4)};
  }
  function focused() {
    assert(win.isFocused(), '测试窗已失焦，停止发送桌面输入');
  }
  return {
    clip, cursor,
    confined() {
      const r = clip();
      return r.right - r.left === 1 && r.bottom - r.top === 1;
    },
    move(dx: number, dy: number) { focused(); mouseEvent(0x0001, dx >>> 0, dy >>> 0, 0, 0); },
    click() {
      focused();
      mouseEvent(0x0002, 0, 0, 0, 0);
      mouseEvent(0x0004, 0, 0, 0, 0);
    },
    leftDown() { focused(); mouseEvent(0x0002, 0, 0, 0, 0); },
    leftUp() { mouseEvent(0x0004, 0, 0, 0, 0); },
    wheel() { focused(); mouseEvent(0x0800, 0, 0, 120, 0); },
    escapeDown() { focused(); keyEvent(0x1b, 0x01, 0, 0); },
    escapeUp() { keyEvent(0x1b, 0x01, 2, 0); }
  };
}
