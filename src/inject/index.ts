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
    command(command) {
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
