import { app, dialog, ipcMain, screen, type IpcMainEvent } from 'electron'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { release } from 'node:os'
import type { PageWindow } from './page-window'
import type { ClientConfig } from '../shared'

interface Session {
  start:number; seconds:number; bytes:number; freezes:number
  fpsTotal:number; fpsTime:number; rttTotal:number; rttTime:number
}
function blank():Session {
  return {start:Date.now(),seconds:0,bytes:0,freezes:0,fpsTotal:0,fpsTime:0,rttTotal:0,rttTime:0}
}
function duration(s:number) {
  return [Math.floor(s/3600),Math.floor(s%3600/60),s%60].map(n=>String(n).padStart(2,'0')).join(':')
}
function summary(rows:Session[]) {
  const sum = (key:keyof Session)=>rows.reduce((n,r)=>n+r[key],0)
  return duration(sum('seconds'))+' · '+(sum('bytes')/1073741824).toFixed(2)+' GiB'
}
function numericReport(value:unknown,depth=0):unknown {
  if (depth>6) return undefined
  if (typeof value==='number' && Number.isFinite(value) || typeof value==='boolean') return value
  if (Array.isArray(value)) return value.slice(-60).map(row=>numericReport(row,depth+1))
  if (!value || typeof value!=='object') return undefined
  return Object.fromEntries(Object.entries(value).slice(0,64)
    .filter(([key])=>/^[a-z][a-z0-9]{0,32}$/i.test(key) && !/token|address|url|cookie|account|ssrc|track|ipAddress/i.test(key))
    .map(([key,item])=>[key,numericReport(item,depth+1)]))
}

/** Retain bounded session aggregates locally. Reports exclude URLs, device IDs and keyboard events. */
export function attachInsights(win:PageWindow, config:()=>ClientConfig, permitted:(e:IpcMainEvent)=>boolean, input:()=>string) {
  const file = join(app.getPath('userData'),'sessions.json')
  let rows:Session[] = [], current:Session|undefined, last = 0
  try {
    const saved:unknown=JSON.parse(readFileSync(file,'utf8'))
    if(Array.isArray(saved)) rows=saved.filter(r=>r && Object.keys(blank()).every(k=>Number.isFinite(r[k])&&r[k]>=0)).slice(-500)
  } catch { /* First launch or unavailable local history. */ }
  function commit() {
    writeFileSync(file+'.tmp',JSON.stringify(rows),{mode:0o600})
    renameSync(file+'.tmp',file)
  }
  function history(e:IpcMainEvent,seconds:number,bytes:number,fps:number,rtt:number,freezes:number) {
    if (!permitted(e) || !config().historyEnabled || ![seconds,bytes,fps,rtt,freezes].every(Number.isFinite) ||
      seconds<0 || seconds>3600 || bytes<0 || bytes>1e12 || freezes<0 || freezes>100000 || fps>1000 || rtt>60000) return
    if (!current || Date.now()-last>120000) {
      current=blank()
      current.start-=seconds*1000
      rows.push(current)
      if(rows.length>500) rows.shift()
    }
    last=Date.now()
    current.seconds+=Math.round(seconds)
    current.bytes+=bytes
    current.freezes+=freezes
    if(fps>=0){current.fpsTime+=seconds; current.fpsTotal+=fps*seconds}
    if(rtt>=0){current.rttTime+=seconds; current.rttTotal+=rtt*seconds}
    try { commit() } catch { console.warn('无法保存本地游玩历史') }
  }
  ipcMain.on('game:history',history)
  win.pageContents.once('destroyed',()=>ipcMain.removeListener('game:history',history))
  function totals() {
    const d=new Date()
    d.setHours(0,0,0,0)
    const today=+d,week=+new Date(d.getFullYear(),d.getMonth(),d.getDate()-(d.getDay()+6)%7)
    const month=+new Date(d.getFullYear(),d.getMonth(),1)
    const since=(date:number)=>summary(rows.filter(r=>r.start>=date))
    return ['今日  '+since(today),'本周  '+since(week),'本月  '+since(month),'本地合计  '+summary(rows),
      ...rows.slice(-8).reverse().map(r=>new Date(r.start).toLocaleString()+'  '+summary([r])+
        '\n'+(r.fpsTime?Math.round(r.fpsTotal/r.fpsTime)+' FPS · ':'')+(r.rttTime?Math.round(r.rttTotal/r.rttTime)+' ms · ':'')+r.freezes+' 次冻结')].join('\n')
  }
  async function exportReport(sample:unknown) {
    const result=await dialog.showSaveDialog(win,{title:'保存脱敏诊断报告',defaultPath:'Endfield-diagnostics.json',filters:[{name:'JSON',extensions:['json']}]})
    if(result.canceled || !result.filePath) return '已取消'
    const c=config()
    const gpu=await app.getGPUInfo('basic') as {gpuDevice?:Array<{vendorId:number;deviceId:number;driverVersion:string;deviceString:string}>}
    const report={version:app.getVersion(),time:new Date(),platform:process.platform,os:release(),
      electron:process.versions.electron,chromium:process.versions.chrome,
      graphics:gpu.gpuDevice?.map(({vendorId,deviceId,driverVersion,deviceString})=>({vendorId,deviceId,driverVersion,deviceString})),
      displays:screen.getAllDisplays().map(({size,scaleFactor})=>({size,scaleFactor})),
      preferences:{codec:c.codec,resolution:c.resolution,latency:c.latencyMode,upscale:c.upscale,sharpen:c.sharpen,fullscreenTakeover:c.fullscreenTakeover},
      mouse:input(),stream:numericReport(sample)}
    await writeFile(result.filePath,JSON.stringify(report,null,2),'utf8')
    return '诊断报告已保存到本地'
  }
  return {totals,exportReport, end(){current=undefined}, async clear(){
    const answer=await dialog.showMessageBox(win,{message:'清除本机保存的所有游玩历史？',buttons:['取消','清除'],cancelId:0,defaultId:0})
    if(answer.response!==1)return '已取消'
    current=undefined; rows=[]; commit()
    return '已清除'
  }}
}
