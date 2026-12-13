import { contextBridge, ipcRenderer } from 'electron'
import type { ClientConfig, Command, HostActions, PageController } from '../shared'

// Build embeds the dependency-free page bundle inside this function. Electron serializes it
// into world 0; imports or captures from the isolated preload would be lost.
declare function installGame(config: ClientConfig, actions: HostActions): PageController

if (process.isMainFrame && location.href !== 'about:blank') {
  const config: ClientConfig | null = ipcRenderer.sendSync('game:bootstrap')
  if (config) {
    const actions: HostActions = {
      diagnostic: target => ipcRenderer.invoke('game:diagnostic', target),
      probeDecoder: stream => ipcRenderer.invoke('game:decoder', stream),
      nativePointer: process.platform === 'win32',
      pointerLock: (x, y) => ipcRenderer.invoke('game:pointer-lock', x, y),
      pointerRelease: () => ipcRenderer.invoke('game:pointer-release'),
      save: patch => ipcRenderer.invoke('game:save', patch),
      reload: currentPage => ipcRenderer.invoke('game:reload', currentPage === true),
      fullscreen: enabled => ipcRenderer.invoke('game:fullscreen', enabled)
    }
    const page: PageController = contextBridge.executeInMainWorld({ func: installGame, args: [config, actions] })
    // The host owns the clock. Only the current document can acknowledge a tick.
    ipcRenderer.on('game:keep-alive-tick', (_event, tick: number) => {
      void page.canSendKeepAlive().then(ready => {
        if (ready) ipcRenderer.send('game:keep-alive-ready', tick)
      }).catch(() => {})
    })
    ipcRenderer.on('game:pointer-released', () => page.pointerReleased())
    ipcRenderer.on('game:command', (_event, command: Command) => page.command(command))
    ipcRenderer.on('game:config', (_event, next: ClientConfig) => page.configure(next))
    ipcRenderer.on('game:host-fullscreen', (_event, enabled: boolean) => page.hostFullscreen(enabled))
  }
}
