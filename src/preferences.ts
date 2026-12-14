/** Config shared by the native host and the settings panel. First choice is the default. */
export const options = {
  windowMode: ['normal','borderless','maximized'], latencyMode: ['fast','auto','balanced','adaptive'],
  upscale: ['native','cas','bicubic','lanczos','detail','edge','repair','combined','local','aa','line','temporal','ai'], fit: ['original','contain','cover','stretch','pixel','integer'],
  screenshotFormat: ['png','jpeg','webp'], screenshotMode: ['raw','window'],
  hudMode: ['standard','compact','pro'], hudCorner: ['tl','tr','bl','br'],
  updateChannel: ['stable','preview'], energy: ['balanced','performance','eco'],
} as const
export const enhancementNames = { native:'原生', cas:'自适应锐化', bicubic:'双三次', lanczos:'Lanczos', detail:'多尺度清晰',
  edge:'边缘自适应放大', repair:'压缩修复', combined:'压缩修复 + 边缘放大', local:'局部对比度',
  aa:'边缘抗锯齿', line:'动漫线条增强', temporal:'双帧超分 · 实验', ai:'轻量 AI 超分' }
export function sharpening(mode: typeof options.upscale[number], strength: number) {
  return strength || (mode === 'cas' ? 30 : mode === 'detail' ? 55 : 0)
}
export const ranges = {
  volume: [100,0,100], backgroundVolume:[100,0,100], recordMbps:[16,1,80],
  gamma:[100,50,150], temperature:[0,-50,50], shadows:[0,-50,50], highlights:[0,-50,50],
  hudOpacity:[100,20,100], hudFont:[11,10,20], breakMinutes:[0,0,360],
  sensitivityX:[100,10,500], sensitivityY:[100,10,500], idleMinutes:[5,1,60],
  quotaMinutes:[0,0,10080], smooth:[0,0,80]
} as const
export const choices = { replaySeconds:[0,15,30,60,120], recordFps:[30,60], hudSeconds:[60,30,300] } as const
const flags = {
  autoImmersive:false, rememberWindow:true, alwaysOnTop:false, miniPassthrough:false,
  muteMinimized:false, muted:false, recordAudio:true, screenshotCopy:false,
  historyEnabled:false, hudAlerts:false, autoUpdate:true, invertX:false, invertY:false,
  linkAxes:true, idleOnly:true, backgroundOnly:false, idleWarning:true, inputDiagnostics:false
}
export const bindings = {
  panel:'F12', cursor:'Home', fullscreen:'F11', restore:'Ctrl+Shift+R', 'hard-reload':'Ctrl+F5',
  gpu:'Ctrl+Shift+G', 'webrtc-internals':'Ctrl+Shift+W', hud:'Ctrl+Shift+H',
  shot:'Ctrl+Shift+S', record:'Ctrl+Shift+V', replay:'Ctrl+Shift+F', mute:'Ctrl+Shift+M',
  mini:'Ctrl+Shift+P', pin:'Ctrl+Shift+T', compare:'Ctrl+Shift+B', idle:'Ctrl+Shift+I'
}
export type Binding = keyof typeof bindings
export const reserved = ['Ctrl+Shift+Q','Ctrl+L','Alt+Enter','Alt+F4']
export function validBindings(raw: unknown): raw is typeof bindings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const used = new Set(reserved)
  for (const key of Object.keys(bindings) as Binding[]) {
    const value = (raw as typeof bindings)[key]
    if (typeof value !== 'string' || !/^(Home|F11|F12|(?:Ctrl\+(?:Shift\+)?(?:Alt\+)?|Alt\+)(?:[A-Z0-9]|F[1-9]|F1[0-2]))$/.test(value) || used.has(value)) return false
    used.add(value)
  }
  return Object.keys(raw).length === Object.keys(bindings).length
}
const strings = { audioDevice:'', displayId:'auto', windowSize:'auto' }
type Prefs = typeof flags & typeof strings & { shortcuts: typeof bindings } &
  { [K in keyof typeof options]: typeof options[K][number] } &
  Record<keyof typeof ranges | keyof typeof choices,number>
export const preferences = {
  ...flags,...strings,shortcuts:bindings,
  ...Object.fromEntries(Object.entries({...options,...ranges,...choices}).map(([k,v])=>[k,v[0]]))
} as Prefs

/** File and IPC use the same limits. Device IDs are opaque and never treated as paths. */
export function validPreference(key:string, value:unknown) {
  if (key === 'shortcuts') return validBindings(value)
  if (Object.hasOwn(flags,key)) return typeof value === 'boolean'
  if (Object.hasOwn(ranges,key)) {
    const [,min,max] = ranges[key as keyof typeof ranges]
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
  }
  if (Object.hasOwn(options,key)) return (options[key as keyof typeof options] as readonly unknown[]).includes(value)
  if (Object.hasOwn(choices,key)) return (choices[key as keyof typeof choices] as readonly unknown[]).includes(value)
  if (typeof value !== 'string') return false
  if (key === 'windowSize') return /^(auto|[1-9]\d{2,3}x[1-9]\d{2,3})$/.test(value)
  if (key === 'displayId') return /^(auto|-?\d{1,20})$/.test(value)
  return key === 'audioDevice' && value.length <= 512
}
export type Preferences = Prefs
