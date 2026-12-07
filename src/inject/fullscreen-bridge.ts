import type { ClientConfig, HostActions } from '../shared'

/** Virtualizes document fullscreen for the top-level game while the host owns the display. */
export function createFullscreen(config: ClientConfig, actions: HostActions) {
  let takeover = config.fullscreenTakeover
  let physical = config.fullscreen
  let element: Element | null = null
  let requested: Element | null = null
  const nativeExit = Document.prototype.exitFullscreen
  const nativeRequest = Element.prototype.requestFullscreen
  const nativeElement = Object.getOwnPropertyDescriptor(Document.prototype, 'fullscreenElement')?.get
  const blinkElement = () => nativeElement?.call(document) as Element | null

  function change(next: Element | null) {
    if (element === next) return
    const target = next ?? element
    element = next
    for (const name of ['fullscreenchange', 'webkitfullscreenchange']) {
      ;(target?.isConnected ? target : document).dispatchEvent(new Event(name, { bubbles: true, composed: true }))
    }
  }
  function sync(enabled: boolean) {
    physical = enabled
    if (takeover) change(enabled ? (requested ?? element ?? document.documentElement) : null)
  }
  async function request(this: Element, options?: FullscreenOptions) {
    if (!takeover) return nativeRequest.call(this, options)
    if (this.ownerDocument !== document || !this.isConnected) throw new TypeError('Fullscreen element is detached')
    requested = this
    try { sync(await actions.fullscreen(true)) } finally { requested = null }
  }
  async function exit(this: Document) {
    if (!takeover || blinkElement()) return nativeExit.call(this)
    sync(await actions.fullscreen(false))
  }
  for (const key of ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen']) {
    if (key in Element.prototype) Object.defineProperty(Element.prototype, key, { configurable: true, writable: true, value: request })
  }
  for (const key of ['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen']) {
    if (key in Document.prototype) Object.defineProperty(Document.prototype, key, { configurable: true, writable: true, value: exit })
  }
  for (const key of ['fullscreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement', 'webkitIsFullScreen']) {
    Object.defineProperty(document, key, { configurable: true, get() {
      const current = takeover ? element ?? (physical ? document.documentElement : null) : blinkElement()
      return key === 'webkitIsFullScreen' ? Boolean(current) : current
    } })
  }
  return {
    sync,
    configure(next: ClientConfig) {
      if (takeover === next.fullscreenTakeover) return
      takeover = next.fullscreenTakeover
      if (takeover && blinkElement()) void nativeExit.call(document).catch(console.warn)
      if (takeover) sync(physical)
      else change(null)
    },
    release() {
      if (document.pointerLockElement) document.exitPointerLock()
      if (blinkElement()) void nativeExit.call(document).catch(console.warn)
    }
  }
}
