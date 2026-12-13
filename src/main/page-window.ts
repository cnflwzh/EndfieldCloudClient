import { app, BrowserWindow, WebContentsView, type BrowserWindowConstructorOptions, type WebContents } from 'electron'
import { join } from 'node:path'

const barHeight = 38

/** A local address bar and a separate remote page in the same native window. */
export type PageWindow = ReturnType<typeof createPageWindow>

/** Adopt Electron's original popup WebContents when supplied, preserving opener, POST and cookies. */
export function createPageWindow(options: BrowserWindowConstructorOptions & { webContents?: WebContents }, initialBar: boolean) {
  const { webContents, webPreferences, ...frame } = options
  const win = new BrowserWindow({ ...frame, webPreferences: {
    partition: 'endfield-window-chrome', sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
  } })
  const toolbar = win.webContents
  const view = new WebContentsView(webContents ? { webContents, webPreferences } : { webPreferences })
  const page = view.webContents
  win.contentView.addChildView(view)
  let visible = initialBar
  let ready = false
  let closing = false
  let closeTimer: NodeJS.Timeout | undefined
  function layout() {
    const { width, height } = win.contentView.getBounds()
    const y = visible ? Math.min(barHeight, height) : 0
    view.setBounds({ x: 0, y, width, height: height - y })
  }
  function updateAddress() {
    if (!ready || !visible || toolbar.isDestroyed() || page.isDestroyed()) return
    const address = page.getURL() || 'about:blank'
    void toolbar.executeJavaScript('document.querySelector("input").value = ' + JSON.stringify(address) + '; void 0').catch(() => {})
  }
  function setAddressBarVisible(next: boolean) {
    if (next === visible) return
    visible = next
    layout()
    if (visible) updateAddress()
    else if (toolbar.isFocused()) page.focus()
  }
  function focusAddress(event: Electron.Event, input: Electron.Input) {
    if (!visible || input.type !== 'keyDown' || input.code !== 'KeyL' || input.alt || input.shift ||
        !(process.platform === 'darwin' ? input.meta : input.control)) return
    event.preventDefault()
    toolbar.focus()
    void toolbar.executeJavaScript('document.querySelector("input").select()').catch(() => {})
  }
  page.on('before-input-event', focusAddress)
  toolbar.on('before-input-event', (event, input) => {
    focusAddress(event, input)
    if (input.type === 'keyDown' && (input.key === 'Escape' || input.key === 'Enter')) {
      event.preventDefault()
      page.focus()
    }
  })
  toolbar.setWindowOpenHandler(() => ({ action: 'deny' }))
  toolbar.on('will-navigate', event => event.preventDefault())
  toolbar.on('dom-ready', () => { ready = true; updateAddress() })
  page.on('did-navigate', updateAddress)
  page.on('did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) updateAddress() })
  win.contentView.on('bounds-changed', layout)
  layout()
  win.setMenu(null)
  void toolbar.loadFile(join(app.getAppPath(), 'assets', 'address-bar.html')).catch(() => {
    if (!win.isDestroyed()) console.error('无法加载客户端地址栏')
  })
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
    if (!page.isDestroyed()) page.close()
  })
  return Object.assign(win, {
    pageContents: page, setAddressBarVisible,
    getPageBounds() {
      const bounds = win.getContentBounds(), inside = view.getBounds()
      return { x: bounds.x + inside.x, y: bounds.y + inside.y, width: inside.width, height: inside.height }
    },
  })
}
