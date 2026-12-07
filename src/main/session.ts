import { app, BrowserWindow, session, shell, type Session, type WebContents } from 'electron'
import type { ClientConfig } from '../shared'

export const PARTITION = 'persist:endfield-cloud'

const clientWindows = new WeakSet<WebContents>()
const gamePermissions = new Set([
  'fullscreen', 'pointerLock', 'keyboardLock', 'media', 'clipboard-sanitized-write', 'hid',
])
const firstPartyDomains = ['hypergryph.com', 'gryphline.com']
const gatewayHosts = new Set([
  'accounts.google.com', 'appleid.apple.com', 'account.apple.com', 'login.live.com',
  'open.weixin.qq.com', 'open.wechat.com', 'graph.qq.com', 'xui.ptlogin2.qq.com',
  'ssl.ptlogin2.qq.com', 'pay.weixin.qq.com', 'wx.tenpay.com', 'payapp.weixin.qq.com',
  'openapi.alipay.com', 'openauth.alipay.com', 'auth.alipay.com', 'excashier.alipay.com',
  'mapi.alipay.com', 'render.alipay.com', 'cashier.alipay.com', 'www.paypal.com',
  'checkout.stripe.com',
])

function parseUrl(raw: string): URL | null {
  try {
    const url = new URL(raw)
    return url.username || url.password ? null : url
  } catch {
    return null
  }
}

/**
 * Returns whether the top-level URL belongs to the active game origin or the
 * exact local test file. Query strings and fragments may change on reload.
 */
export function isClientPage(raw: string, config: ClientConfig, fixtureUrl: string | null): boolean {
  const url = parseUrl(raw)
  if (!url) return false
  if (fixtureUrl) {
    url.search = ''
    url.hash = ''
    return url.protocol === 'file:' && url.href === fixtureUrl
  }
  return url.protocol === 'https:' && url.origin === parseUrl(config.targetUrl)?.origin
}

function isGateway(url: URL): boolean {
  if (url.protocol !== 'https:' || url.port) return false
  return gatewayHosts.has(url.hostname) || firstPartyDomains.some(
    domain => url.hostname === domain || url.hostname.endsWith('.' + domain),
  )
}

/** Configure the game partition before creating any of its windows. */
export function configureSession(getConfig: () => ClientConfig, fixtureUrl: string | null): Session {
  const ses = session.fromPartition(PARTITION)
  // Electron removes whitespace from the application name in its UA product token.
  const productNames = [app.getName().replace(/\s/g, ''), 'endfield-cloud-client', 'Electron']
  const productPattern = productNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  ses.setUserAgent(ses.getUserAgent().replace(new RegExp('(?:^|\\s)(?:' + productPattern + ')/[^\\s]+', 'gi'), '').trim())

  function permitted(contents: WebContents | null, permission: string, requestingUrl?: string): boolean {
    return !!contents && clientWindows.has(contents) && gamePermissions.has(permission) &&
      isClientPage(contents.getURL(), getConfig(), fixtureUrl) &&
      !!requestingUrl && isClientPage(requestingUrl, getConfig(), fixtureUrl)
  }

  // A popup shares cookies with the game. Sharing a Session must not grant it
  // the main game's microphone/HID permissions, even after an OAuth callback.
  ses.setPermissionCheckHandler((contents, permission, origin, details) =>
    details.isMainFrame && permitted(contents, permission, details.requestingUrl || origin))
  ses.setPermissionRequestHandler((contents, permission, respond, details) =>
    respond(details.isMainFrame && permitted(contents, permission, details.requestingUrl)))
  return ses
}

function openInBrowser(url: URL | null): void {
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') return
  // Only delegate web URLs. Never hand a custom protocol or local path to the OS.
  void shell.openExternal(url.href).catch(() => console.warn('无法打开系统浏览器'))
}

/**
 * Attach to the main window before its first load. Login/payment children retain
 * their browser opener, GET/POST payload and shared cookies. Navigation rules
 * also apply to redirects and subsequent children for their entire lifetime.
 */
export function guardNavigation(win: BrowserWindow, getConfig: () => ClientConfig, fixtureUrl: string | null): void {
  clientWindows.add(win.webContents)

  function attach(current: BrowserWindow): void {
    const contents = current.webContents
    const allow = (raw: string, url: URL | null) =>
      isClientPage(raw, getConfig(), fixtureUrl) || (!fixtureUrl && !!url && isGateway(url))

    const onNavigation = (event: Electron.Event<{ url: string; isMainFrame: boolean }>) => {
      if (!event.isMainFrame) return
      const url = parseUrl(event.url)
      if (allow(event.url, url) || (current !== win && event.url === 'about:blank')) return
      event.preventDefault()
      openInBrowser(url)
    }
    contents.on('will-navigate', onNavigation)
    contents.on('will-redirect', onNavigation)

    contents.setWindowOpenHandler(({ url: raw }) => {
      const url = parseUrl(raw)
      // OAuth SDKs often open an empty window before an async redirect. Blink
      // inherits preferences on about:blank, hence privilege checks use the
      // WebContents identity in both the session handlers and the IPC bootstrap.
      if (raw !== 'about:blank' && !allow(raw, url)) {
        openInBrowser(url)
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
          parent: current, width: 920, height: 740, autoHideMenuBar: true,
          frame: true, fullscreen: false, alwaysOnTop: false,
          webPreferences: {
            partition: PARTITION, nodeIntegration: false, contextIsolation: true,
            sandbox: true, webSecurity: true, webviewTag: false,
          },
        },
        createWindow(options) {
          const child = new BrowserWindow(options)
          child.setMenu(null)
          attach(child)
          return child.webContents
        },
      }
    })
  }

  attach(win)
}
