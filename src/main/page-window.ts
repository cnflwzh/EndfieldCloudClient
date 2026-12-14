import { app, BrowserWindow, WebContentsView, type BrowserWindowConstructorOptions, type WebContents } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const barHeight = 38
export type WindowControl = 'panel' | 'mute' | 'mini' | 'fullscreen' | 'shot' | 'pin'

/** A local address bar and a separate remote page in the same native window. */
export type PageWindow = ReturnType<typeof createPageWindow>

/** Adopt Electron's original popup WebContents when supplied, preserving opener, POST and cookies. */
export function createPageWindow(options: BrowserWindowConstructorOptions & { webContents?: WebContents }, initialBar: boolean) {
  const { webContents, webPreferences, ...frame } = options
  const localPreferences = {
    partition: 'endfield-window-chrome', sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
  }
  const win = new BrowserWindow({ ...frame, webPreferences: localPreferences })
  const toolbar = win.webContents
  const view = new WebContentsView(webContents ? { webContents, webPreferences } : { webPreferences })
  const page = view.webContents
  win.contentView.addChildView(view)
  const barFile = join(app.getAppPath(), 'assets', 'address-bar.html')
  const barUrl = pathToFileURL(barFile).href
  const actionPrefix = barUrl + '?action='
  const custom = frame.frame === false && !frame.parent
  const ready = new WeakSet<WebContents>()
  let floating: WebContentsView | undefined
  let action: ((name: WindowControl) => void) | undefined
  let visible = initialBar
  let overlay = false
  let mini = false
  let pinned = false
  let muted = false
  let live = false
  let closing = false
  let closeTimer: NodeJS.Timeout | undefined
  const reservedHeight = () => overlay ? 0 : custom || visible ? barHeight : 0
  function layout() {
    const { width, height } = win.contentView.getBounds()
    const y = Math.min(reservedHeight(), height)
    view.setBounds({ x: 0, y, width, height: height - y })
    floating?.setBounds({ x: 0, y: 0, width, height: Math.min(barHeight, height) })
  }
  function refresh(contents: WebContents) {
    if (!ready.has(contents) || contents.isDestroyed() || page.isDestroyed()) return
    const classes = [
      custom && 'host', (!visible || mini) && 'hidden', mini && 'mini', pinned && 'pinned',
      muted && 'muted', live && 'live', win.isMaximized() && 'maximized', win.isFullScreen() && 'fullscreen'
    ].filter(Boolean).join(' ')
    const address = visible && !mini ? page.getURL() || 'about:blank' : ''
    void contents.executeJavaScript('document.body.className = ' + JSON.stringify(classes) +
      '; { const input = document.querySelector("input"); const url = ' + JSON.stringify(address) +
      '; if (input.value !== url) input.value = url } void 0').catch(() => {})
  }
  function updateAddress() {
    refresh(toolbar)
    if (floating) refresh(floating.webContents)
  }
  function setAddressBarVisible(next: boolean) {
    if (next === visible) return
    visible = next
    layout()
    updateAddress()
    if (!visible && (toolbar.isFocused() || floating?.webContents.isFocused())) page.focus()
  }
  function bindBar(contents: WebContents) {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // Only the bundled toolbar may issue commands. Never navigate this surface.
    contents.on('will-navigate', event => {
      event.preventDefault()
      if (!custom || !event.isMainFrame || contents.getURL() !== barUrl ||
          !event.url.startsWith(actionPrefix) || win.isDestroyed() || page.isDestroyed()) return
      const name = event.url.slice(actionPrefix.length)
      page.focus()
      if (name === 'close') win.close()
      else if (name === 'min') win.minimize()
      else if (name === 'zoom' && !win.isFullScreen()) {
        if (win.isMaximized()) win.unmaximize()
        else win.maximize()
      } else if (name === 'full') action?.('fullscreen')
      else if (name === 'panel' || name === 'mute' || name === 'mini' || name === 'shot' || name === 'pin') action?.(name)
    })
    contents.on('dom-ready', () => {
      if (contents.getURL() !== barUrl) return
      // Alt-click on a link starts Chromium's download path before will-navigate.
      // Dispatch a plain navigation from a button, independent of modifier keys.
      if (custom) void contents.executeJavaScript(`
        document.addEventListener('click', event => {
          const button = event.target.closest('button[data-action]')
          if (event.isTrusted && button) location.assign('?action=' + button.dataset.action)
        })
      `).catch(() => {})
      ready.add(contents)
      refresh(contents)
    })
    contents.on('before-input-event', (event, input) => {
      if (contents !== toolbar) {
        // Use the same host shortcut handler when the floating address has focus.
        toolbar.emit('before-input-event', event, input)
        return
      }
      focusAddress(event, input)
      if (input.type === 'keyDown' && (input.key === 'Escape' || input.key === 'Enter')) {
        event.preventDefault()
        page.focus()
      }
    })
    void contents.loadFile(barFile).catch(() => {
      if (!win.isDestroyed()) console.error('无法加载客户端地址栏')
    })
  }
  // Do not resize the WebRTC viewport when hovering over the immersive toolbar.
  function revealToolbar(show: boolean) {
    if (!custom || !overlay) show = false
    if (show && !floating) {
      floating = new WebContentsView({ webPreferences: localPreferences })
      win.contentView.addChildView(floating)
      layout()
      bindBar(floating.webContents)
    }
    if (!floating || floating.getVisible() === show) return
    const focused = floating.webContents.isFocused()
    floating.setVisible(show)
    if (!show && focused) page.focus()
  }
  function focusAddress(event: Electron.Event, input: Electron.Input) {
    if (!visible || mini || input.type !== 'keyDown' || input.code !== 'KeyL' || input.alt || input.shift ||
        !(process.platform === 'darwin' ? input.meta : input.control)) return
    event.preventDefault()
    if (overlay) revealToolbar(true)
    const bar = overlay ? floating?.webContents : toolbar
    bar?.focus()
    void bar?.executeJavaScript('document.querySelector("input").select()').catch(() => {})
  }
  page.on('before-input-event', focusAddress)
  page.on('did-navigate', updateAddress)
  page.on('did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) updateAddress() })
  win.contentView.on('bounds-changed', layout)
  win.on('maximize', updateAddress)
  win.on('unmaximize', updateAddress)
  win.on('enter-full-screen', updateAddress)
  win.on('leave-full-screen', updateAddress)
  layout()
  win.setMenu(null)
  bindBar(toolbar)
  // The remote page owns unload/close, including OAuth windows that close themselves.
  win.on('close', event => {
    if (page.isDestroyed()) return
    event.preventDefault()
    if (closing) return
    closing = true
    closeTimer = setTimeout(() => { if (!win.isDestroyed()) win.destroy() }, 3000).unref()
    page.close({ waitForBeforeUnload: true })
  })
  page.on('will-prevent-unload', event => { if (closing) event.preventDefault() })
  page.once('destroyed', () => { if (!win.isDestroyed()) win.destroy() })
  win.once('closed', () => {
    clearTimeout(closeTimer)
    if (floating && !floating.webContents.isDestroyed()) floating.webContents.close()
    if (!page.isDestroyed()) page.close()
  })
  return Object.assign(win, {
    pageContents: page, setAddressBarVisible, revealToolbar,
    onWindowControl(handler: (name: WindowControl) => void) { action = handler },
    floatingFocused() { return !!floating?.webContents.isFocused() },
    setWindowChrome(hidden: boolean, small: boolean, top: boolean, silent: boolean, streaming: boolean) {
      if (overlay === hidden && mini === small && pinned === top && muted === silent && live === streaming) return
      muted = silent
      live = streaming
      overlay = hidden
      mini = small
      pinned = top
      if (!hidden) revealToolbar(false)
      layout()
      updateAddress()
    },
    getPageBounds() {
      const bounds = win.getContentBounds(), inside = view.getBounds()
      return { x: bounds.x + inside.x, y: bounds.y + inside.y, width: inside.width, height: inside.height }
    },
  })
}
