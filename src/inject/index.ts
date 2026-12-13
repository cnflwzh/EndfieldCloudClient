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
      if (command !== 'panel') overlay.command(command)
      if (command === 'panel') overlay.togglePanel()
      if (command === 'release') { pointer.release(); fullscreen.release() }
    },
    configure(next) {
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
