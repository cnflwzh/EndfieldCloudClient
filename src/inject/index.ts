import type { ClientConfig, HostActions, PageController } from '../shared'
import { createFullscreen } from './fullscreen-bridge'
import { createRtc } from './webrtc-hook'
import { createOverlay } from './hud-overlay'
import { createPointer } from './pointer-bridge'
import { createResolution } from './resolution'

/** Installs hooks before the first page script. The controller stays private to the isolated preload. */
export function install(config: ClientConfig, actions: HostActions): PageController {
  const rtc = createRtc(config, actions.probeDecoder)
  const fullscreen = createFullscreen(config, actions)
  const pointer = createPointer(config, actions)
  const resolution = createResolution(config.resolution)
  const overlay = createOverlay(config, rtc, actions, pointer.panelVisibility, resolution)
  let cursorKey = config.shortcuts.cursor
  function toggleCursor() {
    if (overlay.panelOpen()) return
    if (pointer.paused()) {
      // Remove the hit-test shield before looking for the old lock target.
      overlay.freeCursor(null)
      void pointer.resume().then(ok => overlay.notify(ok ? '已恢复视角控制' : '请点击游戏画面重新锁定鼠标'))
    } else if (pointer.pause()) {
      overlay.freeCursor(toggleCursor)
      overlay.notify('鼠标已释放 · 按 ' + cursorKey + ' 或单击画面恢复视角')
    } else overlay.notify('当前鼠标未锁定')
  }
  return {
    async canSendKeepAlive() {
      if (overlay.panelOpen() || !rtc.receivingVideo() || !await rtc.videoProgressing()) return false
      if (overlay.panelOpen() || !rtc.receivingVideo()) return false
      const dialogs = document.querySelectorAll('dialog:modal, [aria-modal="true"]:not([hidden])')
      if (Array.from(dialogs).some(dialog => dialog.checkVisibility())) return false
      let active = document.activeElement
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
      return !active?.closest('input, textarea, select, button, a[href], summary, iframe, [role="textbox"], [role="button"]') &&
        !(active instanceof HTMLElement && active.isContentEditable)
    },
    background: overlay.background,
    notify: overlay.notify,
    command(command) {
      if (command === 'cursor') return toggleCursor()
      if (command !== 'panel') overlay.command(command)
      if (command === 'panel') overlay.togglePanel()
      if (command === 'release') { overlay.freeCursor(null); pointer.release(); fullscreen.release() }
    },
    configure(next) {
      cursorKey = next.shortcuts.cursor
      rtc.update(next)
      fullscreen.configure(next)
      pointer.configure(next)
      resolution.configure(next.resolution)
      overlay.update(next)
    },
    hostFullscreen: fullscreen.sync,
    pointerReleased: pointer.released
  }
}
