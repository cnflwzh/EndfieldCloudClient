import { app, screen, type BrowserWindowConstructorOptions, type Display, type Rectangle } from 'electron'
import { join } from 'node:path'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolutionSize, type ClientConfig } from '../shared'
import { barHeight, type PageWindow, type WindowControl } from './page-window'

type Placement = Rectangle & { displayId: string; maximized: boolean }
const placementPath = () => join(app.getPath('userData'), 'window-state.json')

function savedPlacement(): Placement | undefined {
  try {
    const state = JSON.parse(readFileSync(placementPath(), 'utf8')) as Placement
    if ([state.x, state.y, state.width, state.height].every(Number.isSafeInteger) &&
        state.width > 0 && state.height > 0 && typeof state.displayId === 'string' && typeof state.maximized === 'boolean') return state
  } catch { /* First run or invalid saved placement. */ }
}

function displayFor(id: string, previous?: Rectangle): Display {
  return screen.getAllDisplays().find(item => String(item.id) === id) ??
    (id === 'auto' && previous ? screen.getDisplayMatching(previous) : screen.getPrimaryDisplay())
}

function fit(area: Rectangle, size: Electron.Size, pos?: Electron.Point): Rectangle {
  const width = Math.min(area.width, size.width)
  const height = Math.min(area.height, size.height)
  const x = pos?.x ?? area.x + Math.round((area.width - width) / 2)
  const y = pos?.y ?? area.y + Math.round((area.height - height) / 2)
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)), width, height
  }
}

function placement(config: ClientConfig, prior?: Rectangle, hidden = false, id = config.displayId): Rectangle {
  const display = displayFor(id, prior)
  const area = display.workArea
  const title = hidden || config.windowMode !== 'normal' ? 0 : barHeight
  const pixels = resolutionSize(config.windowSize)
  let width = Math.max(320, prior?.width ?? 1280)
  let height = Math.max(180, prior?.height ?? (720 + title))
  if (pixels) {
    // Presets count physical game pixels. Electron positions windows in DIP.
    const factor = Math.min(area.width / pixels.width, (area.height - title) / pixels.height, 1 / display.scaleFactor)
    width = Math.max(320, Math.round(pixels.width * factor))
    height = Math.max(180, Math.round(pixels.height * factor)) + title
  }
  return fit(area, { width, height }, prior && screen.getDisplayMatching(prior).id === display.id ? prior : undefined)
}

/** Startup bounds for the main window. Login and payment windows keep their system frame. */
export function desktopOptions(config: ClientConfig): BrowserWindowConstructorOptions {
  const previous = config.rememberWindow ? savedPlacement() : undefined
  const id = config.displayId === 'auto' && previous ? previous.displayId : config.displayId
  return {
    ...placement(config, previous, false, id), frame: false, minWidth: 320, minHeight: 180,
    alwaysOnTop: config.alwaysOnTop, backgroundColor: '#13181c'
  }
}

/** Own main-window placement, immersive chrome and reversible mini mode.
 * dispatch forwards toolbar commands through the same path as shortcuts.
 * release drops game capture before resizing or allowing clicks to pass through.
 */
export function attachDesktop(win: PageWindow, config: ClientConfig, dispatch: (action: WindowControl) => void, release: () => void) {
  const page = win.pageContents
  let live = false
  let locked = false
  let hover: NodeJS.Timeout | undefined
  let passthrough = false
  let barUntil = 0
  let miniState: { bounds: Rectangle; maximized: boolean; fullscreen: boolean } | undefined
  let entering = false
  let enterTimer: NodeJS.Timeout | undefined
  let saveTimer: NodeJS.Timeout | undefined
  let lastNormal = win.getNormalBounds()
  let maximized = config.windowMode === 'maximized' || (config.rememberWindow && savedPlacement()?.maximized === true)
  const hide = () => !!miniState || win.isFullScreen() || config.windowMode !== 'normal' || (live && config.autoImmersive)

  function remember() {
    clearTimeout(saveTimer)
    if (!config.rememberWindow || win.isDestroyed()) return
    if (!miniState && !entering && !win.isMinimized() && !win.isFullScreen()) {
      lastNormal = win.getNormalBounds()
      maximized = win.isMaximized()
    }
    const displayId = String(screen.getDisplayMatching(lastNormal).id)
    try {
      const path = placementPath()
      writeFileSync(path + '.tmp', JSON.stringify({ ...lastNormal, maximized, displayId }))
      renameSync(path + '.tmp', path)
    } catch (error) { console.warn('无法保存窗口位置', error) }
  }
  function scheduleSave() {
    if (miniState || entering || !config.rememberWindow) return
    clearTimeout(saveTimer)
    saveTimer = setTimeout(remember, 350)
  }
  function ignoreMouse(enabled: boolean) {
    if (passthrough === enabled) return
    passthrough = enabled
    win.setIgnoreMouseEvents(enabled)
  }
  function poll() {
    if (win.isDestroyed() || page.isDestroyed() || win.isMinimized() || (locked && !miniState)) return
    // A click-through window receives no mouse events. Keep a recovery strip
    // across the top so the user can always drag or restore the mini window.
    const pos = screen.getCursorScreenPoint()
    const bounds = win.getContentBounds()
    const y = pos.y - bounds.y
    const inside = y >= 0 && y < bounds.height && pos.x >= bounds.x && pos.x < bounds.x + bounds.width
    const small = !!miniState
    const now = Date.now()
    if (!locked && inside && y < (small ? barHeight + 4 : barUntil > now ? barHeight : 5)) barUntil = now + 700
    const reveal = !locked && (now < barUntil || win.floatingFocused())
    win.revealToolbar(reveal)
    ignoreMouse(small && config.miniPassthrough && !reveal)
  }
  function apply() {
    if (win.isDestroyed()) return
    const top = !!miniState || config.alwaysOnTop
    if (win.isAlwaysOnTop() !== top) win.setAlwaysOnTop(top)
    win.setAddressBarVisible(config.showAddressBar)
    win.setWindowChrome(hide(), !!miniState, top, config.muted, live)
    if (hide()) {
      hover ??= setInterval(poll, 120)
      poll()
    } else {
      clearInterval(hover)
      hover = undefined
      ignoreMouse(false)
    }
  }
  function mini() {
    if (entering || win.isDestroyed()) return
    release()
    locked = false
    if (miniState) {
      const previous = miniState
      miniState = undefined
      ignoreMouse(false)
      win.setAspectRatio(0)
      win.setMaximizable(true)
      win.setBounds(fit(screen.getDisplayMatching(previous.bounds).workArea, previous.bounds, previous.bounds))
      if (previous.maximized) win.maximize()
      if (previous.fullscreen) win.setFullScreen(true)
      apply()
      page.focus()
      return
    }
    remember()
    miniState = { bounds: win.getNormalBounds(), maximized: win.isMaximized(), fullscreen: win.isFullScreen() }
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    const showMini = () => {
      clearTimeout(enterTimer)
      entering = false
      if (win.isDestroyed() || !miniState) return
      if (win.isFullScreen()) {
        miniState = undefined
        apply()
        return
      }
      if (win.isMaximized()) win.unmaximize()
      win.setMaximizable(false)
      const width = Math.min(480, area.width)
      win.setBounds(fit(area, { width, height: Math.round(width * 9 / 16) }, { x: area.x + area.width - width - 20, y: area.y + 20 }))
      win.setAspectRatio(16 / 9)
      barUntil = Date.now() + 1800
      apply()
    }
    if (miniState.fullscreen) {
      entering = true
      win.once('leave-full-screen', showMini)
      enterTimer = setTimeout(() => {
        if (!win.isDestroyed()) {
          win.removeListener('leave-full-screen', showMini)
          showMini()
        }
      }, 3500)
      win.setFullScreen(false)
    } else showMini()
  }
  win.onWindowControl(name => {
    if (miniState && (name === 'panel' || name === 'fullscreen')) {
      const previousFull = miniState.fullscreen
      mini()
      if (name === 'fullscreen' && previousFull) return
    }
    dispatch(name)
  })
  page.on('before-mouse-event', (event, input) => {
    if (miniState && input.type === 'mouseDown' && input.button === 'left' && input.clickCount === 2) {
      event.preventDefault()
      mini()
    }
  })
  win.once('ready-to-show', () => { if (maximized && !win.isFullScreen()) win.maximize() })
  win.on('focus', () => {
    if (miniState) {
      barUntil = Date.now() + 1800
      poll()
    }
  })
  win.on('enter-full-screen', apply)
  win.on('leave-full-screen', apply)
  win.on('move', scheduleSave)
  win.on('resize', scheduleSave)
  win.on('maximize', scheduleSave)
  win.on('unmaximize', scheduleSave)
  win.on('close', remember)
  page.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) {
      live = locked = false
      if (miniState) mini()
      apply()
    }
  })
  const recover = () => {
    if (win.isDestroyed() || win.isFullScreen() || win.isMaximized() || win.isMinimized()) return
    const b = win.getBounds()
    win.setBounds(fit(screen.getDisplayMatching(b).workArea, b, b))
  }
  screen.on('display-removed', recover)
  screen.on('display-metrics-changed', recover)
  win.once('closed', () => {
    clearTimeout(saveTimer)
    clearTimeout(enterTimer)
    clearInterval(hover)
    screen.removeListener('display-removed', recover)
    screen.removeListener('display-metrics-changed', recover)
  })
  apply()
  return {
    update(next: ClientConfig) {
      const prior = config
      config = next
      const resize = prior.windowSize !== next.windowSize || prior.displayId !== next.displayId
      const mode = prior.windowMode !== next.windowMode
      if (miniState && (mode || resize)) mini()
      apply()
      if (mode || resize) {
        const resizeWindow = () => {
          if (win.isDestroyed()) return
          if (win.isMaximized()) win.unmaximize()
          win.setBounds(placement(config, win.getNormalBounds(), hide()))
          if (config.windowMode === 'maximized') win.maximize()
        }
        if (win.isFullScreen()) {
          win.once('leave-full-screen', resizeWindow)
          win.setFullScreen(false)
        } else resizeWindow()
      }
    },
    stream(active: boolean) {
      if (active === live) return
      live = active
      apply()
    },
    mini,
    locked(value: boolean) {
      locked = value
      if (locked) { barUntil = 0; win.revealToolbar(false) }
    },
    isMini: () => !!miniState
  }
}
