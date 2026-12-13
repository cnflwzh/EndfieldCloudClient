import { createPageWindow, type PageWindow } from './page-window'
import { defaultTarget } from './config'
import { app, dialog, session, shell, type Session, type WebContents } from 'electron'
import type { ClientConfig } from '../shared'

export const PARTITION = 'persist:endfield-cloud'

const clientWindows = new WeakSet<WebContents>()
const gamePermissions = new Set([
  'fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write',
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

  const officialOrigin = new URL(defaultTarget).origin
  const microphone = new WeakSet<WebContents>()
  const prompting = new WeakSet<WebContents>()
  function permitted(contents: WebContents | null, permission: string, requestingUrl?: string): boolean {
    return !!contents && clientWindows.has(contents) && (gamePermissions.has(permission) ||
      ((permission === 'media' || permission === 'speaker-selection') && !fixtureUrl && parseUrl(contents.getURL())?.origin === officialOrigin)) &&
      isClientPage(contents.getURL(), getConfig(), fixtureUrl) &&
      !!requestingUrl && isClientPage(requestingUrl, getConfig(), fixtureUrl)
  }

  // A popup shares cookies with the game. Sharing a Session must not grant it
  // the main game's permissions, even after an OAuth callback.
  ses.setPermissionCheckHandler((contents, permission, origin, details) =>
    details.isMainFrame && permitted(contents, permission, details.requestingUrl || origin) &&
    (permission !== 'media' || (details.mediaType === 'audio' && !!contents && microphone.has(contents))))
  ses.setPermissionRequestHandler((contents, permission, respond, details) => {
    const allowed = () => !contents.isDestroyed() && details.isMainFrame &&
      permitted(contents, permission, details.requestingUrl)
    if (!allowed()) return respond(false)
    if (permission !== 'media') return respond(true)
    if (!('mediaTypes' in details) || details.mediaTypes?.length !== 1 || details.mediaTypes[0] !== 'audio') return respond(false)
    if (microphone.has(contents)) return respond(true)
    if (prompting.has(contents)) return respond(false)
    prompting.add(contents)
    let navigated = false
    const revoke = (event: Electron.Event<{ isMainFrame: boolean; isSameDocument: boolean }>) => {
      if (event.isMainFrame && !event.isSameDocument) {
        navigated = true
        microphone.delete(contents)
        contents.removeListener('did-start-navigation', revoke)
      }
    }
    contents.on('did-start-navigation', revoke)
    void dialog.showMessageBox({
      type: 'question', message: officialOrigin + ' 请求使用麦克风',
      detail: '允许后仅对本次打开的游戏页面生效。', buttons: ['拒绝', '允许'], defaultId: 0, cancelId: 0
    }).then(result => result.response === 1, () => false).then(granted => {
      prompting.delete(contents)
      const ok = granted && !navigated && allowed()
      if (ok) microphone.add(contents)
      else contents.removeListener('did-start-navigation', revoke)
      respond(ok)
    })
  })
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
export function guardNavigation(win: PageWindow, getConfig: () => ClientConfig, fixtureUrl: string | null) {
  clientWindows.add(win.pageContents)
  const windows = new Set<PageWindow>()

  function attach(current: PageWindow): void {
    windows.add(current)
    current.once('closed', () => windows.delete(current))
    const contents = current.pageContents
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
          parent: current, width: 920, height: 740, autoHideMenuBar: false,
          frame: true, titleBarStyle: 'default', fullscreen: false, fullscreenable: false, alwaysOnTop: false,
          webPreferences: {
            partition: PARTITION, nodeIntegration: false, contextIsolation: true,
            sandbox: true, webSecurity: true, webviewTag: false,
          },
        },
        createWindow(options) {
          const child = createPageWindow(options, getConfig().showAddressBar)
          child.setTitle('网页')
          child.on('page-title-updated', event => event.preventDefault())
          child.pageContents.on('page-title-updated', (_event, title) => child.setTitle(title || '网页'))
          attach(child)
          return child.pageContents
        },
      }
    })
  }

  attach(win)
  return {
    showAddressBars(visible: boolean) { for (const page of windows) if (page !== win) page.setAddressBarVisible(visible) },
    hasPopup: () => windows.size > 1
  }
}
