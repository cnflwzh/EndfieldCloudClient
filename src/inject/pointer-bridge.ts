import { RAW_COORD_BASE, RAW_COORD_PERIOD, type ClientConfig, type HostActions } from '../shared'

type Anchor = { x: number; y: number }

// Blink recalculates movement using previous screen coordinates, including for the first
// packet after a button or DPI change. The host instead carries the accumulated raw counts
// in an exactly representable screen-coordinate interval outside the physical desktop.
const nativeScreenX = Object.getOwnPropertyDescriptor(MouseEvent.prototype, 'screenX')!.get!
const nativeScreenY = Object.getOwnPropertyDescriptor(MouseEvent.prototype, 'screenY')!.get!
const nativeCoalesced: ((this: PointerEvent) => PointerEvent[]) | undefined =
  Object.getOwnPropertyDescriptor(PointerEvent.prototype, 'getCoalescedEvents')?.value
const zero = { x: 0, y: 0 }

function rawPosition(event: MouseEvent): Anchor | null {
  const x = nativeScreenX.call(event) - RAW_COORD_BASE
  const y = nativeScreenY.call(event) - RAW_COORD_BASE
  return Number.isInteger(x) && x >= 0 && x < RAW_COORD_PERIOD &&
    Number.isInteger(y) && y >= 0 && y < RAW_COORD_PERIOD ? { x, y } : null
}

function delta(next: number, previous: number) {
  const distance = next - previous
  if (distance >= RAW_COORD_PERIOD / 2) return distance - RAW_COORD_PERIOD
  if (distance < -RAW_COORD_PERIOD / 2) return distance + RAW_COORD_PERIOD
  return distance
}

function setCoordinates(event: MouseEvent, previous: Anchor, next: Anchor, screen: Anchor) {
  Object.defineProperties(event, {
    movementX: { configurable: true, value: delta(next.x, previous.x) },
    movementY: { configurable: true, value: delta(next.y, previous.y) },
    screenX: { configurable: true, value: screen.x },
    screenY: { configurable: true, value: screen.y }
  })
}

function hitAt(element: Element, root: Document | ShadowRoot, x: number, y: number, allowChild = false) {
  const hit = root.elementFromPoint(x, y)
  if (hit !== element && !(allowChild && hit && element.contains(hit))) return false
  // A shadow tree's own hit test may not reveal an overlay in an outer tree.
  let scope = root
  while (scope instanceof ShadowRoot) {
    const host: Element = scope.host
    scope = host.getRootNode() as Document | ShadowRoot
    if (scope.elementFromPoint(x, y) !== host) return false
  }
  return true
}

/** Find a visible point on the requested element. Never move the cursor onto an obscuring sibling. */
function findAnchor(element: Element, root: Document | ShadowRoot): Anchor | null {
  const rect = element.getBoundingClientRect()
  const x0 = Math.ceil(Math.max(0, rect.left))
  const y0 = Math.ceil(Math.max(0, rect.top))
  const x1 = Math.min(innerWidth, Math.ceil(rect.right)) - 1
  const y1 = Math.min(innerHeight, Math.ceil(rect.bottom)) - 1
  if (x0 > x1 || y0 > y1 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null
  for (const fy of [0.5, 0.2, 0.8, 0, 1]) {
    for (const fx of [0.5, 0.2, 0.8, 0, 1]) {
      const x = Math.round(x0 + (x1 - x0) * fx)
      const y = Math.round(y0 + (y1 - y0) * fy)
      if (hitAt(element, root, x, y, true)) return { x, y }
    }
  }
  return null
}

/**
 * Bridge foreground Windows capture to Pointer Lock. Mouse input remains trusted CDP-free
 * Chromium input at the host's fixed hit-test point. configure() follows persisted settings,
 * released() handles native capture loss and release() is the explicit emergency release.
 */
export function createPointer(config: ClientConfig, actions: HostActions) {
  const nativeRequest = Element.prototype.requestPointerLock
  const nativeExit = Document.prototype.exitPointerLock
  const nativeGetter = Object.getOwnPropertyDescriptor(Document.prototype, 'pointerLockElement')?.get
  const nativeElement = () => nativeGetter?.call(document) as Element | null
  let enabled = config.fullscreenTakeover
  let pending: Element | null = null
  let current: Element | null = null
  let relockTarget: Element | null = null
  let panelOpen = false
  // Explicit release survives focus changes. Only a deliberate resume can
  // grant the previous target permission to recapture without a game click.
  let pausedTarget: Element | null = null
  let anchor: Anchor | null = null
  let screenAnchor: Anchor | null = null
  const positions = new Map<string, Anchor>()
  let scope: Document | ShadowRoot | null = null
  let revision = 0
  let scheduled = 0
  const marker = 'data-endfield-capture-' + crypto.randomUUID()
  const style = new CSSStyleSheet()
  // A request from <body> or a container must receive the trusted events on that very
  // element, even if its children ordinarily participate in hit testing.
  style.replaceSync('[' + marker + ']{cursor:none!important;pointer-events:auto!important}' +
    '[' + marker + '] *{pointer-events:none!important}')
  const observed = new MutationObserver(scheduleCheck)
  const resized = new ResizeObserver(scheduleCheck)
  const moveEvents = ['pointerrawupdate', 'pointermove', 'mousemove'] as const
  const buttonEvents = ['pointerdown', 'pointerup', 'wheel'] as const

  function reset(notifyHost: boolean, allowRelock = false) {
    // A game's own menu may release and reacquire its target without a new click.
    // Focus loss, F12 and the emergency shortcut revoke that document-local permission.
    relockTarget = allowRelock ? current : null
    if (!current && !pending) return
    const wasLocked = !!current
    const target = current ?? pending
    revision++
    current = null
    pending = null
    anchor = null
    screenAnchor = null
    positions.clear()
    observed.disconnect()
    resized.disconnect()
    cancelAnimationFrame(scheduled)
    scheduled = 0
    target?.removeAttribute(marker)
    if (scope) scope.adoptedStyleSheets = scope.adoptedStyleSheets.filter(sheet => sheet !== style)
    scope = null
    window.removeEventListener('scroll', scheduleCheck, true)
    window.removeEventListener('resize', scheduleCheck)
    for (const type of buttonEvents) window.removeEventListener(type, verifyTarget, true)
    if (notifyHost) void actions.pointerRelease().catch(console.warn)
    if (wasLocked) document.dispatchEvent(new Event('pointerlockchange'))
  }
  function stillTargeted() {
    const target = current ?? pending
    return !!target?.isConnected && !!scope && !!anchor && hitAt(target, scope, anchor.x, anchor.y)
  }
  function scheduleCheck() {
    if (scheduled || (!current && !pending)) return
    scheduled = requestAnimationFrame(() => {
      scheduled = 0
      if (!stillTargeted()) reset(true)
    })
  }
  function correctMove(event: MouseEvent, screen: Anchor) {
    // Blink can emit a physical-coordinate move around a click or warp. It carries no
    // raw movement and must not reset the cumulative counter for the next real packet.
    const previous = positions.get(event.type) ?? zero
    let next = rawPosition(event)
    let children: PointerEvent[] | undefined
    if (!next && event instanceof PointerEvent && nativeCoalesced) {
      children = nativeCoalesced.call(event)
      for (const child of children) next = rawPosition(child) ?? next
    }
    if (next) positions.set(event.type, next)
    setCoordinates(event, previous, next ?? previous, screen)
    if (event instanceof PointerEvent && nativeCoalesced) {
      // Most games only read the parent. Decode the finer samples on demand and return
      // their original trusted PointerEvent objects with the same timestamp and buttons.
      let decoded: PointerEvent[] | undefined
      Object.defineProperty(event, 'getCoalescedEvents', { configurable: true, value() {
        if (!decoded) {
          decoded = children ?? nativeCoalesced.call(event)
          let last = previous
          for (const child of decoded) {
            const sample = rawPosition(child) ?? last
            setCoordinates(child, last, sample, screen)
            last = sample
          }
        }
        return decoded.slice()
      } })
    }
  }
  function verifyTarget(event: Event) {
    if (!event.isTrusted || !(event instanceof MouseEvent)) return
    const move = event.type === 'pointerrawupdate' || event.type === 'pointermove' || event.type === 'mousemove'
    if (event instanceof PointerEvent && event.pointerType !== 'mouse') return
    if (!current) {
      // A native packet can overtake the acquire reply or arrive just after release.
      // Discard that packet before its transport coordinates reach the page.
      if (move) {
        const sample = rawPosition(event)
        if (sample) {
          if (pending) positions.set(event.type, sample)
          event.stopImmediatePropagation()
        }
      }
      return
    }
    // A late paint can move a menu over the capture point before the mutation check runs.
    // Release rather than forwarding the game's captured input to the newly exposed control.
    if (event.target === current || (scope instanceof ShadowRoot && stillTargeted())) {
      if (move && screenAnchor) correctMove(event, screenAnchor)
      return
    }
    event.stopImmediatePropagation()
    if (event.cancelable) event.preventDefault()
    reset(true)
  }
  function fail(message: string, name: string): never {
    document.dispatchEvent(new Event('pointerlockerror'))
    throw new DOMException(message, name)
  }
  async function request(this: Element, options?: PointerLockOptions): Promise<void> {
    if (pausedTarget) throw new DOMException('Mouse capture paused by user', 'NotAllowedError')
    if (panelOpen) return fail('Client settings are open', 'NotAllowedError')
    if (!enabled || !actions.nativePointer || nativeElement()) return nativeRequest.call(this, options)
    if (current === this) return
    if (pending) return fail('Another pointer lock request is pending', 'InvalidStateError')
    if (!document.hasFocus() || document.hidden || this.ownerDocument !== document || !this.isConnected)
      return fail('Pointer lock requires a focused, visible document', 'WrongDocumentError')
    if (!current && !navigator.userActivation.isActive && relockTarget !== this) return nativeRequest.call(this, options)
    const root = this.getRootNode()
    if (!(root instanceof Document || root instanceof ShadowRoot)) return nativeRequest.call(this, options)
    if (current) reset(true)
    const point = findAnchor(this, root)
    if (!point) return nativeRequest.call(this, options)
    const token = ++revision
    relockTarget = null
    pending = this
    anchor = point
    scope = root
    this.setAttribute(marker, '')
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, style]
    if (!stillTargeted()) { reset(false); return nativeRequest.call(this, options) }
    observed.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
    if (root instanceof ShadowRoot) observed.observe(root, { childList: true, subtree: true, attributes: true })
    resized.observe(this)
    window.addEventListener('scroll', scheduleCheck, { capture: true, passive: true })
    window.addEventListener('resize', scheduleCheck)
    for (const type of buttonEvents) window.addEventListener(type, verifyTarget, { capture: true, passive: false })
    let acquired: false | Anchor = false
    try { acquired = await actions.pointerLock(point.x, point.y) } catch (error) { console.warn('宿主锁鼠失败', error) }
    if (revision !== token) return fail('Pointer lock was interrupted', 'AbortError')
    if (!acquired) { reset(false); return nativeRequest.call(this, options) }
    if (!document.hasFocus() || !stillTargeted()) {
      reset(true)
      return fail('The pointer lock target is no longer active', 'AbortError')
    }
    current = this
    pending = null
    screenAnchor = acquired
    document.dispatchEvent(new Event('pointerlockchange'))
  }
  function exit(this: Document) {
    if (this === document && (pending || current)) reset(true, !panelOpen)
    else nativeExit.call(this)
  }
  function pause() {
    const target = current ?? pending ?? nativeElement()
    if (!target || panelOpen) return false
    pausedTarget = target
    reset(true)
    if (nativeElement()) nativeExit.call(document)
    return true
  }
  async function resume() {
    const target = pausedTarget
    pausedTarget = null
    if (!target?.isConnected || panelOpen || !document.hasFocus()) return false
    relockTarget = target
    try {
      await request.call(target)
      return true
    } catch {
      return false
    } finally {
      relockTarget = null
    }
  }
  Object.defineProperty(Element.prototype, 'requestPointerLock', { configurable: true, writable: true, value: request })
  if (actions.nativePointer) {
    // Register at document start, before the game's own window capture listeners.
    for (const type of moveEvents) window.addEventListener(type, verifyTarget, { capture: true, passive: false })
    Object.defineProperty(Document.prototype, 'exitPointerLock', { configurable: true, writable: true, value: exit })
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => current ?? nativeElement() })
    window.addEventListener('blur', () => reset(true))
    window.addEventListener('pagehide', () => reset(true))
    document.addEventListener('visibilitychange', () => { if (document.hidden) reset(true) })
  }
  return {
    pause, resume,
    paused: () => !!pausedTarget,
    panelVisibility(open: boolean) {
      panelOpen = open
      if (open) {
        reset(true)
        if (nativeElement()) nativeExit.call(document)
      }
    },
    configure(next: ClientConfig) {
      enabled = next.fullscreenTakeover
      if (!enabled) reset(true)
    },
    released() { reset(false) },
    release() {
      pausedTarget = null
      relockTarget = null
      if (current || pending) reset(true)
      else if (nativeElement()) nativeExit.call(document)
    }
  }
}
