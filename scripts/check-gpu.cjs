/* Run with node scripts/check-gpu.cjs. Uses a hidden, isolated Electron window
 * and captures compositor output, including any CSS-only fallback. */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const focus = process.argv.includes('--edges')
const transitions = process.argv.includes('--transitions')
const reference = process.argv.includes('--reference')
const out = path.resolve(focus?'.build/gpu-tune':transitions?'.build/gpu-transition':'.build/gpu-check')
if (!process.versions.electron) {
  fs.mkdirSync(out, {recursive:true})
  if(focus)for(const file of ['reference','clean','qp26','qp38'])
    fs.copyFileSync('.build/gpu-check/'+file+'.png',path.join(out,file+'.png'))
  require('esbuild').buildSync({
    stdin: { contents: "export {createGpuFilter} from './src/inject/gpu-filter'; export { createVideoFilter,qualityDefaults } from './src/inject/video-filter'; export {preferences,options} from './src/preferences'",resolveDir:process.cwd() },
    platform:'browser',bundle:true,format:'iife',globalName:'effects',outfile:path.join(out,'filter.js')
  })
  const env = {...process.env}
  delete env.ELECTRON_RUN_AS_NODE
  const res = spawnSync(require('electron'), [__filename,...process.argv.slice(2)], {env,stdio:'inherit',timeout:420000})
  process.exit(res.status ?? 1)
}
const {app,BrowserWindow} = require('electron')
app.setPath('userData',path.join(out,'profile'))
app.commandLine.appendSwitch('force-device-scale-factor','1')
app.commandLine.appendSwitch('ignore-gpu-blocklist')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

async function setup(kind,w,h) {
  const surface = document.createElement(kind)
  surface.id='WelinkGameVideo'
  surface.width=w
  surface.height=h
  document.body.append(surface)
  const source=kind==='video'?document.createElement('canvas'):surface.transferControlToOffscreen()
  source.width=w
  source.height=h
  const ctx=source.getContext('2d')
  window.chart=ctx
  const gradient=ctx.createLinearGradient(0,0,w,h)
  gradient.addColorStop(0,'#1b303a')
  gradient.addColorStop(1,'#c8d4dd')
  ctx.fillStyle=gradient
  ctx.fillRect(0,0,w,h)
  ctx.fillStyle='#17202b'
  ctx.fillRect(0,0,230,49)
  ctx.font='bold 20px sans-serif'
  ctx.fillStyle='#f7d662'
  ctx.fillText('END  /  08    终末地',13,31)
  ctx.fillStyle='#e9ecf1'
  ctx.font='13px sans-serif'
  ctx.fillText('云端串流  1920 × 1080     +  43 ms',12,72)
  ctx.strokeStyle='#23303d'
  for(let i=0;i<40;i++) {
    ctx.beginPath()
    ctx.moveTo(10+i*7,100)
    ctx.lineTo(22+i*7,155)
    ctx.stroke()
  }
  for(let i=0;i<10;i++){
    ctx.lineWidth=1.4
    ctx.beginPath()
    ctx.arc(274,53,i*4+2,0,Math.PI*2)
    ctx.stroke()
  }
  ctx.filter='blur(1.1px)'
  ctx.fillStyle='#afbccc'
  ctx.fillRect(106,85,110,80)
  ctx.fillStyle='#303a44'
  ctx.font='bold 28px sans-serif'
  ctx.fillText('A8  27',114,135)
  ctx.filter='none'
  if(kind==='video'){
    surface.muted=true
    surface.srcObject=source.captureStream(30)
    await surface.play()
  }
  window.statusText=''
  window.filter=effects.createVideoFilter(s=>window.statusText=s)
  const gl=document.createElement('canvas').getContext('webgl2')
  const info=gl?.getExtension('WEBGL_debug_renderer_info')
  return [document.visibilityState,info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL),effects.options.upscale]
}

function diff(a,b){
  if(a.length!==b.length) throw Error('Different output dimensions')
  let sum=0,changed=0
  for(let i=0;i<a.length;i+=4){
    const d=(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]))/3
    sum+=d
    if(d>=5)changed++
  }
  return [+(sum*4/a.length).toFixed(3),+(changed*400/a.length).toFixed(2)]
}
function workerScene(){
  onmessage = e => {
    const ctx = e.data.getContext('2d')
    let count = 0
    setInterval(()=>{
      ctx.fillStyle = '#1f3446'
      ctx.fillRect(0,0,1920,1080)
      ctx.fillStyle = 'rgb('+(30+count++%180)+',150,220)'
      ctx.fillRect(0,0,150,150)
      ctx.font='38px sans-serif'
      ctx.fillText('Frame '+count,200,250)
    },16)
  }
}
function startWorker(workerCode){
  const surface=document.createElement('canvas')
  surface.id='WelinkGameVideo'
  surface.width=1920
  surface.height=1080
  surface.style.cssText='display:block;width:100vw;height:100vh'
  document.body.append(surface)
  const worker=new Worker(URL.createObjectURL(new Blob([workerCode],{type:'text/javascript'})))
  const offscreen=surface.transferControlToOffscreen()
  worker.postMessage(offscreen,[offscreen])
  window.filter=effects.createVideoFilter(s=>window.statusText=s)
}
async function checkTransitions() {
  const source=document.createElement('canvas')
  source.id='WelinkGameVideo'
  source.width=source.height=64
  source.style.width=source.style.height='128px'
  document.body.append(source)
  const ctx=source.getContext('2d')
  const config={...effects.preferences,...effects.qualityDefaults,upscale:'temporal'}
  const gpu=effects.createGpuFilter(source,config,reason=>{throw Error(reason)},()=>{})
  const gl=source.nextSibling.getContext('webgl2')
  const colors=[100,100,106,220,220]
  const values=[]
  for (const color of colors) {
    ctx.fillStyle='rgb('+[color,color,color].join(',')+')'
    ctx.fillRect(0,0,64,64)
    gpu.update(config)
    const pixel=new Uint8Array(4)
    gl.readPixels(64,64,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
    values.push(pixel[0])
  }
  gpu.dispose()
  Object.defineProperty(navigator,'gpu',{value:undefined,configurable:true})
  const ai=effects.createGpuFilter(source,{...config,upscale:'ai'},reason=>{throw Error(reason)},()=>{})
  await new Promise(r=>setTimeout(r,100))
  const fallback=ai.metrics()
  ai.dispose()
  return {colors,values,fallback,removed:!document.querySelector('[data-endfield-enhanced]')}
}
async function run(){
  const win=new BrowserWindow({width:656,height:376,show:false,frame:false,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true,nodeIntegration:false}})
  const wc=win.webContents
  wc.on('console-message', e=>{if(e.level==='warning'||e.level==='error')console.warn(e.message.slice(0,650))})
  const js=s=>wc.executeJavaScript(s)
  const delay=ms=>new Promise(r=>setTimeout(r,ms))
  fs.writeFileSync(path.join(out,'fixture.html'),'<body style="margin:0;background:black">')
  const load = async () => {
    await wc.loadFile(path.join(out,'fixture.html'))
    await js(fs.readFileSync(path.join(out,'filter.js'),'utf8').replaceAll(/% 15 === 0/g,'% 3 === 0').replaceAll(/% 15 == 0/g,'% 3 == 0'))
  }
  if(transitions){
    await load()
    const result=await js('('+checkTransitions+')()')
    console.log(result)
    const v=result.values
    if(v[1]!==100 || v[2]>=106 || v[2]<=100 || v[3]!==220 || v[4]!==220 ||
       !result.fallback.includes('已回退') || !result.removed)throw Error('History or fallback failed')
    win.destroy()
    return
  }
  const results=[]
  let sequence=0
  for(const kind of focus && !reference ? ['video','canvas'] : reference ? ['clean','qp26','qp38'] : ['video','canvas']) {
    await load()
    if(reference)win.setContentSize(1296,736)
    const width=reference?640:320, height=reference?360:180
    const [state,renderer,modes]=await js('('+setup+')("'+(reference?'canvas':kind)+'",'+width+','+height+')')
    if(reference)await js('(async()=>{const img=new Image();img.src="'+kind+'.png";await img.decode();window.chart.drawImage(img,0,0)})()')
    console.log(kind,state,renderer)
    for(const scale of focus ? [2] : [1,2]){
      await js('Object.assign(document.getElementById("WelinkGameVideo").style,{width:"'+width*scale+'px",height:"'+height*scale+'px"});void 0')
      let base
      for(const mode of focus ? ['native','edge','combined','temporal','compare'] : [...modes,'compare']){
        if(mode==='compare') await js('filter.compare(true)')
        else await js('filter.compare(false);filter({...effects.preferences,...effects.qualityDefaults,upscale:"'+mode+'"})')
        if(mode==='ai') {
          for(let i=0;i<40 && !await js('filter.metrics().includes("WebGPU ·")');i++)await delay(100)
        }
        // A hidden compositor may return its preceding frame. Stamp outside
        // the image only after the renderer has submitted the new mode.
        const marker=10+(++sequence*17)%230
        await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{'+
          'const m=document.getElementById("stamp")||document.createElement("div");m.id="stamp";'+
          'm.style.cssText="position:fixed;right:0;bottom:0;width:12px;height:12px;z-index:99;background:rgb('+marker+',0,0)";'+
          'document.body.append(m);resolve(true)}))))')
        let shot
        for(let attempt=0;attempt<30;attempt++){
          await delay(110)
          const full=await wc.capturePage(undefined,{stayHidden:true})
          const stamp=full.crop({x:width*2+10,y:height*2+10,width:1,height:1}).toBitmap()[2]
          if(Math.abs(stamp-marker)<4){
            shot=full.crop({x:0,y:0,width:width*scale,height:height*scale})
            break
          }
        }
        if(!shot || shot.isEmpty())throw Error('Missing compositor frame: '+mode)
        const buf=shot.toBitmap()
        if(mode==='native') {
          base=buf
          if(reference && scale===1){
            const src=require('electron').nativeImage.createFromPath(path.join(out,kind+'.png')).toBitmap()
            const [error]=diff(buf,src)
            if(error>0.1) throw Error('Reference mismatch: '+error)
          }
        }
        const status=await js('[statusText,filter.metrics(),document.querySelector("[data-endfield-enhanced]")?.width]')
        if(mode==='ai' && !status[1].startsWith('WebGPU ·')) throw Error('AI fallback: '+status[1])
        if(mode!=='native' && mode!=='compare' && !status[2])throw Error('Fallback '+mode+' '+status[0])
        const [mae,pct]=diff(buf,base)
        console.log(kind,scale,mode,mae,pct,status.join(' '))
        const name=kind+'-'+scale+'-'+mode+'.png'
        fs.writeFileSync(path.join(out,name),shot.toPNG())
        results.push({kind,scale,mode,mae,pct,status,name})
      }
    }
  }
  if(reference){win.destroy();return}
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2))
  win.setContentSize(2560,1440)
  await load()
  await js('('+startWorker+')('+JSON.stringify('('+workerScene+')()')+')')
  await delay(600)
  const perf=[]
  await js(`window.timings=[];
    const proto=WebGL2RenderingContext.prototype, old=proto.getQueryParameter;
    proto.getQueryParameter=function(q,k){
      const v=old.call(this,q,k)
      if(k===this.QUERY_RESULT && v>0) timings.push(v/1e6)
      return v
    };
    if(window.GPUBuffer){
      const original=GPUBuffer.prototype.getMappedRange
      GPUBuffer.prototype.getMappedRange=function(...args){
        const buf=original.apply(this,args)
        if(buf.byteLength===16) {
          const t=new BigUint64Array(buf)
          if(t[1]>t[0])timings.push(Number(t[1]-t[0])/1e6)
        }
        return buf
      }
    }
    void 0`)
  for(const mode of focus ? ['edge','combined','temporal'] : await js('effects.options.upscale.slice(1)')){
    await js('filter({...effects.preferences,...effects.qualityDefaults,upscale:"'+mode+'"})')
    await delay(1300)
    await js('timings.length=0')
    const samples=[],colors=new Set()
    for(let i=0;i<10;i++){
      await delay(300)
      const pixel=await wc.capturePage({x:16,y:16,width:2,height:2},{stayHidden:true})
      colors.add(pixel.toBitmap()[2])
      const status=await js('filter.metrics() || statusText')
      const match=/GPU ([0-9.]+) ms/.exec(status)
      if(match)samples.push(Number(match[1]))
      if(i===9){
        const times=await js('timings.slice()')
        console.log('worker',mode,status,'colors',colors.size,'time',JSON.stringify(times))
        perf.push({mode,times,status,colors:colors.size})
        fs.writeFileSync(path.join(out,'perf.json'),JSON.stringify(perf))
      }
    }
    if(mode==='ai' && !perf.at(-1).status.startsWith('WebGPU ·')) throw Error('Worker AI fallback')
    if(colors.size<3 || !await js('!!document.querySelector("[data-endfield-enhanced]")'))
      throw Error('Worker frames not advancing: '+mode)
  }
  for(const r of results) {
    if(r.mode==='compare' && r.mae>0.2)throw Error('Original not restored: '+r.name)
    if(((r.scale===2 && !['repair'].includes(r.mode)) || ['cas','detail'].includes(r.mode)) && !['native','compare'].includes(r.mode) &&
        (!r.status[2] || r.pct<0.05))throw Error('No measurable effect: '+r.name)
  }
  win.destroy()
}
app.whenReady().then(run).then(()=>app.exit(0),err=>{console.error(err);app.exit(1)})
