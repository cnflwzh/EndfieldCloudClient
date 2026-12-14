import { app, BrowserWindow, dialog, ipcMain, screen, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { productName, homepage } from '../../package.json'
import { join } from 'node:path'
import type { Command, ClientConfig } from '../shared'
import { defaultTarget, type ConfigStore } from './config'
import { configureSession, guardNavigation, isClientPage, PARTITION } from './session'
import { attachPointerInput } from './pointer-input'
import { attachDecoderProbe } from './decoder-probe'
import { attachKeepAlive } from './keep-alive'
import { createPageWindow } from './page-window'

import { attachDesktop, desktopOptions } from './desktop'
import { attachMedia } from './media'
import { createUpdates } from './updates'
import { attachInsights } from './insights'
import type { Binding } from '../preferences'

type ShortcutAction = Binding | 'release'
function shortcuts(c:ClientConfig) {
  const map = new Map<string,ShortcutAction>([['Alt+Enter','fullscreen'],['Ctrl+Shift+Q','release']])
  for (const [name,key] of Object.entries(c.shortcuts)) map.set(key,name as Binding)
  return map
}
function shortcut(input: Electron.Input, map:Map<string,ShortcutAction>) {
  if (input.meta || input.key === 'Escape') return
  const key = input.key.toUpperCase()
  const chord = (input.control ? 'Ctrl+' : '') + (input.shift ? 'Shift+' : '') +
    (input.alt ? 'Alt+' : '') + (key === 'ENTER' ? 'Enter' : key === 'HOME' ? 'Home' : key)
  return map.get(chord)
}

/** Creates the game host and installs IPC before loading its initial URL. */
export function createWindow(store: ConfigStore, fixtureUrl: string | null) {
  let activeTarget = store.get().targetUrl
  const activeConfig = () => ({ ...store.get(), targetUrl: activeTarget })
  configureSession(activeConfig, fixtureUrl)
  const win = createPageWindow({
    width: 1280, height: 760, minWidth: 640, minHeight: 400, title: productName,
    icon: join(app.getAppPath(), 'assets', 'cloud-icon.png'),
    autoHideMenuBar: true, backgroundColor: '#000000', show: false, fullscreen: store.get().fullscreen,
    ...desktopOptions(store.get()),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), partition: PARTITION,
      backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false
    }
  }, store.get().showAddressBar)
  const wc = win.pageContents
  win.on('page-title-updated', event => event.preventDefault())
  win.setMenu(null)
  const { showAddressBars, hasPopup } = guardNavigation(win, activeConfig, fixtureUrl)
  win.once('ready-to-show', () => {
    if (fixtureUrl && process.argv.includes('--hud-only')) return
    win.show()
    wc.focus()
    if (fixtureUrl || store.hasSeenShortcuts()) return
    const keys=store.get().shortcuts
    const lines = [keys.panel+'　客户端设置和快捷键管理', keys.fullscreen+' 或 Alt+Enter　切换全屏',
      keys.hud+'　性能 HUD',keys.mini+'　小窗',keys.shot+'　截图',keys.record+'　录像',
      keys.cursor+'　释放或恢复鼠标（保留全屏）', keys.restore+'　恢复官方入口', 'Ctrl+Shift+Q　释放鼠标并退出全屏']
    if (process.platform === 'win32') lines.push('Alt+F4　关闭客户端')
    void dialog.showMessageBox(win, {
      type: 'info', title: productName, message: '客户端快捷键',
      detail: lines.join('\n') + '\n\n快捷键在游戏窗口内生效。单按 F1 至 F10 可照常操作游戏。',
      buttons: ['知道了', '在浏览器查看源码'], defaultId: 0, cancelId: 0
    }).then(async ({ response }) => {
      if (response === 1) await shell.openExternal(homepage)
      store.markShortcutsSeen()
    }).catch(error => console.warn('快捷键提示未完成', error))
  })
  const permitted = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !win.isDestroyed() && event.sender === wc && event.senderFrame === wc.mainFrame &&
    isClientPage(event.senderFrame.url, activeConfig(), fixtureUrl)
  const authorize = (event: IpcMainInvokeEvent) => {
    if (!permitted(event)) throw Error('此页面没有游戏客户端权限')
  }
  const bootstrap = (event: IpcMainEvent) => {
    event.returnValue = permitted(event) ? { ...store.get(), fullscreen: win.isFullScreen() } : null
  }
  let streaming = false
  let keymap = shortcuts(store.get())
  const send = (command: Command) => { if (!wc.isDestroyed()) wc.send('game:command', command) }
  const notify = (text:string) => { if (!wc.isDestroyed()) wc.send('game:notice',text) }
  const pointer: ReturnType<typeof attachPointerInput> = attachPointerInput(win, authorize, ()=>desktop.isMini()?{...store.get(),fullscreenTakeover:false}:store.get(), locked=>desktop.locked(locked), ()=>idle.activity())
  const releasePointer = pointer.release
  const desktop = attachDesktop(win, store.get(), dispatch, ()=>{releasePointer();send('release')})
  const idle = attachKeepAlive(win, permitted, hasPopup,pointer.held,()=>streaming)
  idle.configure(store.get())
  const insights = attachInsights(win,store.get,permitted,pointer.report)
  const update = fixtureUrl ? async (_cmd:string)=>'测试环境已关闭更新' :
    createUpdates(win,store.get,()=>streaming,notify)
  attachMedia(win,authorize,store.get)
  attachDecoderProbe(win, authorize)
  function background() {
    if (!wc.isDestroyed()) wc.send('game:background',win.isMinimized()?'minimized':win.isFocused()?'active':'blur')
  }
  win.on('blur',background)
  win.on('focus',background)
  win.on('minimize',background)
  win.on('restore',background)
  wc.on('dom-ready',background)
  function live(value:boolean) {
    if (value===streaming) return
    streaming=value
    if (value) idle.restart()
    else insights.end()
    desktop.stream(value)
  }
  const stream = (event:IpcMainEvent,value:unknown)=>{
    if (permitted(event) && typeof value==='boolean') live(value)
  }
  ipcMain.on('game:stream',stream)
  wc.on('did-navigate',()=>live(false))
  wc.on('render-process-gone',()=>live(false))
  ipcMain.handle('game:control',async(event,op,payload)=>{
    authorize(event)
    switch(op) {
      case 'info': return {version:app.getVersion(),screens:screen.getAllDisplays().map((d,i)=>({id:String(d.id),label:(d.label||'显示器 '+(i+1))+' · '+d.size.width+'×'+d.size.height}))}
      case 'mini': dispatch('mini'); return ''
      case 'input': return pointer.report()
      case 'status': return {input:pointer.report(),idle:idle.status(),history:insights.totals()}
      case 'clear': return insights.clear()
      case 'report': return insights.exportReport(payload)
      case 'update': if (['check','download','skip','releases','rollback'].includes(payload)) return update(payload); break
      case 'reconnect': {
        const result=await dialog.showMessageBox(win,{message:'重新加载游戏页面？',detail:'可能中断当前串流或需要重新排队。',buttons:['取消','重新连接'],cancelId:0,defaultId:0})
        if(result.response===1 && permitted(event)){hardReloading=true;wc.reloadIgnoringCache()}
        return ''
      }
    }
    throw Error('不支持的客户端操作')
  })
  // A shortcut can arrive between documents, before the new preload can receive IPC.
  // Remember toggle parity so two presses during one navigation cancel each other.
  let pendingPanel = false
  let controlsReady = false
  wc.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) controlsReady = false
  })
  function enableControls() {
    controlsReady = isClientPage(wc.getURL(), activeConfig(), fixtureUrl)
    if (controlsReady && pendingPanel) send('panel')
    pendingPanel = false
  }
  wc.on('dom-ready', enableControls)
  // Includes aborted navigation where the old, already mounted page remains.
  wc.on('did-stop-loading', enableControls)

  let hardReloading = false
  wc.on('will-prevent-unload', event => {
    // Electron uses preventDefault here to accept the user's unload request.
    if (hardReloading) event.preventDefault()
  })
  wc.on('did-navigate', () => { hardReloading = false })
  wc.on('did-stop-loading', () => { hardReloading = false })
  const load = () => {
    activeTarget = store.get().targetUrl
    return wc.loadURL(fixtureUrl ?? activeTarget)
  }
  // macOS completes fullscreen asynchronously. Resolve the page's promise on the native event.
  let transitions = Promise.resolve(false)
  let onTransition: ((state: boolean) => void) | undefined
  function setFullscreen(enabled: boolean) {
    transitions = transitions.catch(() => false).then(() => {
      if (win.isDestroyed()) throw Error('窗口已关闭')
      if (win.isFullScreen() === enabled) return enabled
      return new Promise<boolean>((resolve, reject) => {
        const finish = (state: boolean) => {
          clearTimeout(timeout)
          onTransition = undefined
          if (win.isDestroyed() || state !== enabled) reject(Error('宿主全屏切换未完成'))
          else resolve(enabled)
        }
        const timeout = setTimeout(() => finish(!win.isDestroyed() && win.isFullScreen()), 3000)
        onTransition = state => { if (state === enabled) finish(state) }
        win.setFullScreen(enabled)
      })
    })
    return transitions
  }
  function changedFullscreen(enabled: boolean) {
    if (win.isDestroyed()) return
    wc.send('game:host-fullscreen', enabled)
    onTransition?.(enabled)
    try { store.setFullscreen(enabled) } catch (error) { console.error('无法保存窗口状态', error) }
  }
  win.on('enter-full-screen', () => changedFullscreen(true))
  win.on('leave-full-screen', () => changedFullscreen(false))
  ipcMain.on('game:bootstrap', bootstrap)
  ipcMain.handle('game:fullscreen', (event, enabled) => {
    authorize(event)
    if (!store.get().fullscreenTakeover || typeof enabled !== 'boolean') throw Error('全屏请求无效')
    return setFullscreen(enabled)
  })
  function save(patch:Partial<ClientConfig>) {
    const next = store.save(patch)
    keymap = shortcuts(next)
    desktop.update(next)
    showAddressBars(next.showAddressBar)
    idle.configure(next)
    if (!next.fullscreenTakeover) releasePointer()
    wc.send('game:config', next)
    return next
  }
  ipcMain.handle('game:save', (event, patch) => {
    authorize(event)
    return save(patch)
  })
  ipcMain.handle('game:reload', (event, currentPage) => {
    authorize(event)
    // Acknowledge the IPC before replacing its originating document.
    setImmediate(() => {
      if (win.isDestroyed()) return
      hardReloading = true
      if (currentPage === true) wc.reloadIgnoringCache()
      else void load().catch(reportLoadFailure)
    })
  })
  function restoreTarget() {
    if (win.isDestroyed()) return
    try { store.save({ targetUrl: defaultTarget }) }
    catch { dialog.showErrorBox('恢复失败', '无法保存游戏地址，请检查配置目录写入权限。'); return }
    hardReloading = true
    void load().catch(reportLoadFailure)
  }
  function reportLoadFailure(error: Error & { code?: string }) {
    if (win.isDestroyed() || error.code === 'ERR_ABORTED') return
    console.error('加载游戏失败', error.message)
    void dialog.showMessageBox(win, {
      type: 'error', message: '游戏网页加载失败', detail: error.message,
      buttons: ['重试', '恢复官方入口', '关闭提示'], defaultId: 0, cancelId: 2
    }).then(({ response }) => {
      if (win.isDestroyed() || response === 2) return
      if (response === 1) return restoreTarget()
      void load().catch(reportLoadFailure)
    })
  }
  const diagnostics = new Map<string, BrowserWindow>()
  ipcMain.handle('game:diagnostic', (event, target) => {
    authorize(event)
    if (target === 'devtools') {
      wc.openDevTools({ mode: 'detach', activate: true })
    } else if (target === 'gpu' || target === 'webrtc-internals') openDiagnostic(target)
    else throw Error('未知的诊断工具')
  })
  function openDiagnostic(name: 'gpu' | 'webrtc-internals') {
    const existing = diagnostics.get(name)
    if (existing && !existing.isDestroyed()) { existing.show(); existing.focus(); return }
    const diagnostic = new BrowserWindow({
      width: 1050, height: 740, title: name, autoHideMenuBar: true,
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    diagnostic.setMenu(null)
    diagnostic.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    diagnostic.webContents.on('will-navigate', event => event.preventDefault())
    diagnostics.set(name, diagnostic)
    diagnostic.once('closed', () => diagnostics.delete(name))
    void diagnostic.loadURL('chrome://' + name + '/').catch(error => console.error('诊断页加载失败', error))
  }
  // Pair each consumed keydown with its keyup, even if Ctrl is released first.
  const heldShortcuts = new Set<string>()
  let comparing = ''
  win.on('blur', () => {
    if (comparing) send('original-end')
    comparing=''
    heldShortcuts.clear()
  })
  const onShortcut = (event: Electron.Event, input: Electron.Input) => {
    if (!win.isFocused() || input.key === 'Escape') return
    if (input.type === 'keyUp') {
      if (comparing && comparing===input.code) {comparing='';send('original-end')}
      if (heldShortcuts.delete(input.code)) event.preventDefault()
      return
    }
    if (input.type !== 'keyDown') return
    if (input.isAutoRepeat) {
      if (heldShortcuts.has(input.code)) event.preventDefault()
      return
    }
    // A lost keyup must not suppress the next physical press, including bare game F-keys.
    heldShortcuts.delete(input.code)
    const action = shortcut(input,keymap)
    if (!action || (action === 'cursor' && (!controlsReady || !wc.isFocused()))) return
    heldShortcuts.add(input.code)
    event.preventDefault()
    if (action==='compare') comparing=input.code
    dispatch(action)
  }
  function dispatch(action: ShortcutAction) {
    if (win.isDestroyed()) return
    const c=store.get()
    if (desktop.isMini() && ['panel','fullscreen','release'].includes(action)) desktop.mini()
    if (action==='mini') desktop.mini()
    else if (action==='mute' || action==='pin' || action==='hud' || action==='idle') {
      const key=({mute:'muted',pin:'alwaysOnTop',hud:'showHud',idle:'keepAlive'} as const)[action]
      try {
        save({[key]:!c[key]})
        notify(({mute:'静音',pin:'置顶',hud:'性能 HUD',idle:'防断线'})[action]+(c[key]?'已关闭':'已开启'))
      } catch { notify('保存失败') }
    }
    else if (action === 'fullscreen') void setFullscreen(!win.isFullScreen()).catch(console.error)
    else if (action === 'restore') {
      void dialog.showMessageBox(win, {
        type: 'question', message: '恢复官方游戏入口并重新加载？',
        detail: defaultTarget + '\n当前串流会断开，其他设置保持不变。',
        buttons: ['取消', '恢复官方入口'], defaultId: 0, cancelId: 0
      }).then(({ response }) => { if (response === 1) restoreTarget() })
    }
    else if (action === 'hard-reload') {
      hardReloading = true
      wc.reloadIgnoringCache()
    }
    else if (action === 'gpu' || action === 'webrtc-internals') openDiagnostic(action)
    else if (action === 'release') {
      releasePointer()
      send('release')
      void setFullscreen(false).catch(console.error)
    } else if (controlsReady) { wc.focus(); send(action) }
    else if (action==='panel') pendingPanel = !pendingPanel
  }
  wc.on('before-input-event', onShortcut)
  win.webContents.on('before-input-event', onShortcut)
  win.on('closed', () => {
    ipcMain.removeListener('game:stream',stream)
    ipcMain.removeHandler('game:control')
    ipcMain.removeListener('game:bootstrap', bootstrap)
    for (const channel of ['game:save', 'game:reload', 'game:fullscreen', 'game:diagnostic']) ipcMain.removeHandler(channel)
    for (const diagnostic of diagnostics.values()) if (!diagnostic.isDestroyed()) diagnostic.close()
  })
  return { win, load, reportLoadFailure }
}
