import { app, BrowserWindow, Menu } from 'electron'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openConfig } from './config'
import { createWindow } from './window'
declare const __LOCAL_TESTS__: boolean

const testMode = __LOCAL_TESTS__ && !app.isPackaged && process.argv.includes('--test')
const smoke = __LOCAL_TESTS__ && testMode && process.argv.includes('--smoke')
// Keep the profile and single-instance lock shared with releases using the English product name.
const profile = app.commandLine.hasSwitch('user-data-dir') ? app.getPath('userData') : join(app.getPath('appData'), 'Endfield Cloud Client')
const directory = !__LOCAL_TESTS__ ? profile : smoke ? (process.env.ENDFIELD_SMOKE_PROFILE || mkdtempSync(join(tmpdir(), 'endfield-smoke-')))
  : testMode ? join(profile, 'local-test') : profile
mkdirSync(directory, { recursive: true })
app.setPath('userData', directory)
app.setPath('sessionData', directory)
if (process.platform === 'win32') app.setAppUserModelId('io.github.cnflwzh.endfieldcloudclient')

for (const flag of ['ignore-gpu-blocklist', 'enable-gpu-rasterization', 'enable-zero-copy',
  'enable-accelerated-video-decode', 'disable-renderer-backgrounding']) app.commandLine.appendSwitch(flag)
const features = app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean)
features.push('WebRtcAllowH265Receive', 'CanvasOopRasterization')
if (process.platform === 'win32') features.push('D3D11VideoDecoder')
if (process.platform === 'linux') features.push('VaapiVideoDecoder', 'Vulkan')
app.commandLine.appendSwitch('enable-features', [...new Set(features)].join(','))
const trials = app.commandLine.getSwitchValue('force-fieldtrials')
app.commandLine.appendSwitch('force-fieldtrials', trials + 'WebRTC-Video-H26xPacketBuffer/Enabled/')

let main: BrowserWindow | null = null
async function start() {
  const store = openConfig(app.getPath('userData'), smoke)
  if (__LOCAL_TESTS__ && smoke && process.argv.includes('--hud-only')) store.save({showHud:true})
  const fixture = __LOCAL_TESTS__ && testMode ? pathToFileURL(join(app.getAppPath(), 'test', 'mock-webrtc.html')).href : null
  const { win, load, reportLoadFailure } = createWindow(store, fixture)
  main = win
  win.once('closed', () => { main = null })
  if (__LOCAL_TESTS__ && smoke) {
    const { runSmoke } = require('../test/smoke') as typeof import('../test/smoke')
    console.log('[smoke] Electron ' + process.versions.electron + ' / Chromium ' + process.versions.chrome)
    win.pageContents.on('preload-error', (_e, _path, error) => console.error('[preload]', error))
    win.pageContents.on('console-message', details => {
      if (details.level === 'error') console.error('[renderer]', details.message)
    })
    await load()
    await runSmoke(win)
    await win.pageContents.loadURL('about:blank')
    console.log('[smoke] 回环与宿主行为断言通过。')
    // Let window-all-closed quit after the page and GPU resources are released.
    win.close()
  } else await load().catch(reportLoadFailure)
}
function fatal(error: unknown) {
  console.error(error)
  app.exit(1)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (main?.isMinimized()) main.restore()
    main?.show()
    main?.focus()
  })
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    app.on('activate', () => { if (!main) void start().catch(fatal) })
    return start()
  }).catch(fatal)
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' || testMode) app.quit() })
}
