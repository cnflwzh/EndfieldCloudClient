import type { ClientConfig, HostActions } from '../shared'

/** Virtualizes document fullscreen for the top-level game while the host owns the display. */
export function createFullscreen(config: ClientConfig, actions: HostActions) {
  let takeover = config.fullscreenTakeover
  let physical = config.fullscreen
  let element: Element | null = null
  let requested: Element | null = null
  let revision = 0
  const connected = (node: Element | null) => node?.isConnected && node.ownerDocument === document ? node : null
  const observer = new MutationObserver(() => {
    if (element && !connected(element)) change(physical && takeover ? document.documentElement : null)
  })
  const nativeExit = Document.prototype.exitFullscreen
  const nativeRequest = Element.prototype.requestFullscreen
  const nativeElement = Object.getOwnPropertyDescriptor(Document.prototype, 'fullscreenElement')?.get
  const blinkElement = () => nativeElement?.call(document) as Element | null

  function change(next: Element | null) {
    if (element === next) return
    const target = next ?? element
    element = next
    observer.disconnect()
    if (next) {
      observer.observe(document, { childList: true, subtree: true })
      let root = next.getRootNode()
      while (root instanceof ShadowRoot) {
        observer.observe(root, { childList: true, subtree: true })
        root = root.host.getRootNode()
      }
    }
    for (const name of ['fullscreenchange', 'webkitfullscreenchange']) {
      ;(target?.isConnected ? target : document).dispatchEvent(new Event(name, { bubbles: true, composed: true }))
    }
  }
  function sync(enabled: boolean) {
    physical = enabled
    if (takeover) change(enabled ? (connected(requested) ?? connected(element) ?? document.documentElement) : null)
  }
  async function request(this: Element, options?: FullscreenOptions) {
    if (!takeover) return nativeRequest.call(this, options)
    if (this.ownerDocument !== document || !this.isConnected) throw new TypeError('Fullscreen element is detached')
    const token = ++revision
    requested = this
    try {
      const state = await actions.fullscreen(true)
      if (token !== revision || !connected(this)) throw new DOMException('Fullscreen request interrupted', 'AbortError')
      sync(state)
    } finally { if (token === revision) requested = null }
  }
  async function exit(this: Document) {
    if (!takeover || blinkElement()) return nativeExit.call(this)
    const token = ++revision
    requested = null
    const state = await actions.fullscreen(false)
    if (token === revision) sync(state)
  }
  for (const key of ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen']) {
    if (key in Element.prototype) Object.defineProperty(Element.prototype, key, { configurable: true, writable: true, value: request })
  }
  for (const key of ['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen']) {
    if (key in Document.prototype) Object.defineProperty(Document.prototype, key, { configurable: true, writable: true, value: exit })
  }
  for (const key of ['fullscreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement', 'webkitIsFullScreen']) {
    Object.defineProperty(document, key, { configurable: true, get() {
      const current = takeover ? connected(element) ?? (physical ? document.documentElement : null) : blinkElement()
      return key === 'webkitIsFullScreen' ? Boolean(current) : current
    } })
  }
  return {
    sync,
    configure(next: ClientConfig) {
      if (takeover === next.fullscreenTakeover) return
      revision++
      requested = null
      takeover = next.fullscreenTakeover
      if (takeover && blinkElement()) void nativeExit.call(document).catch(console.warn)
      if (takeover) sync(physical)
      else change(null)
    },
    release() {
      revision++
      requested = null
      if (document.pointerLockElement) document.exitPointerLock()
      if (blinkElement()) void nativeExit.call(document).catch(console.warn)
    }
  }
}
