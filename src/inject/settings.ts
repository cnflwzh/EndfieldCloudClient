import type { ClientConfig as Config, HostActions, Command } from '../shared'
import { enhancementNames, bindings, choices, options, ranges, validBindings, type Binding } from '../preferences'
import type { createTelemetry } from './telemetry'
import type { createMedia } from './media'

type Patch = Partial<Config>
interface Components {
  panel: HTMLDialogElement
  game: HTMLElement
  picture: HTMLElement
  stream: HTMLElement
  dimensions: HTMLElement
  endpoint: HTMLElement
  diagnostics: HTMLElement
  layout: HTMLElement
  idleOptions: HTMLElement
  actions:HostActions
  telemetry:ReturnType<typeof createTelemetry>
  media:ReturnType<typeof createMedia>
  command(cmd:Command):void
  notify(message:string):void
  effective():Config
  persist(patch:Patch):Promise<boolean>
  flush():Promise<boolean>
  preview(patch:Patch):void
}
const shortcutNames:Record<Binding,string> = {
  panel:'设置中心', cursor:'释放 / 恢复鼠标', fullscreen:'全屏',restore:'恢复入口','hard-reload':'强制刷新',gpu:'GPU 诊断',
  'webrtc-internals':'WebRTC 诊断', hud:'性能 HUD',shot:'截图',record:'录像',replay:'保存回放',
  mute:'静音',mini:'置顶小窗',pin:'窗口置顶',compare:'按住查看原画',idle:'防断线'
}
function node<K extends keyof HTMLElementTagNameMap>(tag:K, text='') {
  const item=document.createElement(tag)
  if(text)item.textContent=text
  return item
}

/** Bind the settings groups to the overlay's single optimistic save queue. */
export function mountSettings(ui:Components) {
  const {panel,game,picture,stream,diagnostics,layout,idleOptions,actions,media,telemetry,notify,effective,persist}=ui
  const refresh:Array<(c:Config)=>void>=[]
  const input=node('div')
  const audio=node('div')
  const capture=node('div')
  const hud=node('div')
  const time=node('div')
  const keys=node('div')
  const about=node('div')
  function note(parent:HTMLElement,text='') {
    const el=node('p',text)
    el.className='hint'
    parent.append(el)
    return el
  }
  function row(parent:HTMLElement,text:string,item:HTMLElement) {
    const line=node('label')
    line.className='row'
    line.append(node('span',text),item)
    parent.append(line)
    return line
  }
  function button(parent:HTMLElement,text:string,run:()=>unknown) {
    const el=node('button',text)
    el.type='button'
    el.addEventListener('click',event=>{
      if(event.isTrusted) void Promise.resolve().then(run).catch(e=>notify(e instanceof Error ? e.message:'操作失败'))
    })
    parent.append(el)
    return el
  }
  function check(parent:HTMLElement,key:keyof Config,name:string) {
    const el=node('input')
    el.type='checkbox'
    el.onchange=e=>{if(e.isTrusted) void persist({[key]:el.checked})}
    row(parent,name,el)
    refresh.push(c=>{el.checked=!!c[key]})
  }
  function select(parent:HTMLElement,key:keyof Config,name:string,values:readonly (number|string)[],labels?:string[]) {
    const el=node('select')
    function replace(items:readonly (number|string)[],names?:string[]) {
      el.replaceChildren(...items.map((item,i)=>new Option(names?.[i]??String(item),String(item))))
      el.value=String(effective()[key])
    }
    replace(values,labels)
    el.onchange=e=>{
      if(!e.isTrusted)return
      const value=typeof effective()[key]==='number'?Number(el.value):el.value
      void persist(key==='latencyMode'?{latencyMode:el.value as Config['latencyMode'],lowLatency:value==='fast'}:{[key]:value})
    }
    row(parent,name,el)
    refresh.push(c=>{el.value=String(c[key])})
    return replace
  }
  function segments<K extends 'hudMode'|'hudCorner'|'hudSeconds'|'windowMode'|'recordFps'>(
    parent:HTMLElement,key:K,name:string,values:readonly Config[K][],labels:string[]
  ) {
    const line=node('div')
    line.className='row'
    const group=node('div')
    group.className='segments'
    group.setAttribute('role','group')
    group.setAttribute('aria-label',name)
    values.forEach((value,i)=>{
      const choice=button(group,labels[i],()=>persist({[key]:value}))
      refresh.push(c=>choice.setAttribute('aria-pressed',String(c[key]===value)))
    })
    line.append(node('span',name),group)
    parent.append(line)
  }
  function range(parent:HTMLElement,key:keyof typeof ranges,name:string,unit='%') {
    const [,min,max]=ranges[key]
    const el=node('input'),output=node('output')
    el.type='range'
    el.min=String(min); el.max=String(max)
    el.oninput=e=>{if(e.isTrusted) ui.preview({[key]:el.valueAsNumber})}
    el.onchange=e=>{if(e.isTrusted) void ui.flush()}
    const line=row(parent,name,el)
    line.className='slider'
    line.append(output)
    refresh.push(c=>{
      el.value=String(c[key])
      output.value=key.startsWith('sensitivity')?(c[key]/100).toFixed(2)+'×':c[key]+unit
      el.disabled=key==='sensitivityY' && c.linkAxes
    })
  }
  function minutes(parent:HTMLElement,key:'idleMinutes'|'quotaMinutes'|'breakMinutes',name:string) {
    const el=node('input'),[,min,max]=ranges[key]
    el.type='number'; el.min=String(min); el.max=String(max); el.required=true
    el.onchange=e=>{if(e.isTrusted && el.reportValidity()) void persist({[key]:el.valueAsNumber})}
    row(parent,name,el)
    refresh.push(c=>{if(!el.matches(':focus'))el.value=String(c[key])})
  }
  async function control(op:string,payload?:unknown) {
    if(!await ui.flush())return
    const result=await actions.control(op,payload)
    if(typeof result==='string' && result)notify(result)
  }
  const windowControls=node('div')
  segments(windowControls,'windowMode','显示方式',options.windowMode,['普通窗口','无边框','无边框最大化'])
  const screens=select(layout,'displayId','显示器',['auto'],['自动'])
  const sizes=['auto','1280x720','1600x900','1920x1080','2560x1440','3840x2160']
  const size=select(layout,'windowSize','内容区像素',sizes,['自动',...sizes.slice(1)])
  const custom=node('input')
  custom.type='text'; custom.placeholder='1600x900'; custom.maxLength=9
  custom.pattern='[1-9][0-9]{2,3}x[1-9][0-9]{2,3}'
  const customLine=row(layout,'自定义尺寸',custom)
  button(customLine,'应用',()=>{
    const value=custom.value.trim().replace('×','x')
    if(!/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(value)||value.split('x').some(n=>Number(n)>8192))return notify('请输入宽x高，每边 100–8192')
    void persist({windowSize:value})
  })
  refresh.push(c=>{if(!sizes.includes(c.windowSize))size([...sizes,c.windowSize],['自动',...sizes.slice(1),c.windowSize])})
  check(layout,'rememberWindow','记忆位置、尺寸与显示器')
  check(layout,'autoImmersive','串流时自动隐藏标题栏')
  check(game,'alwaysOnTop','窗口置顶')
  check(layout,'miniPassthrough','小窗点击穿透')
  button(game,'切换置顶小窗',()=>{ui.command('panel');return control('mini')})
  note(layout,'移到顶部显示工具栏，双击小窗还原。小窗穿透时请从顶部恢复。')
  select(layout,'energy','后台节能',options.energy,['最小化时节能','保持性能','失焦时节能'])
  game.prepend(windowControls)
  minutes(idleOptions,'idleMinutes','检查间隔（分钟）')
  check(idleOptions,'idleOnly','操作后重新计时')
  check(idleOptions,'backgroundOnly','只在后台发送')
  check(idleOptions,'idleWarning','发送前提醒')
  const idle=note(idleOptions)
  select(stream,'latencyMode','接收缓冲',options.latencyMode,['极速 · 0 ms','网页默认','均衡 · 25 ms','自适应 · 0–80 ms'])
  note(stream,'目标缓冲仅作为浏览器偏好。自适应会根据抖动、冻结与丢包调整。')

  range(input,'sensitivityX','水平灵敏度')
  range(input,'sensitivityY','垂直灵敏度')
  check(input,'linkAxes','垂直跟随水平倍率')
  check(input,'invertX','反转 X 轴');check(input,'invertY','反转 Y 轴')
  range(input,'smooth','平滑强度')
  note(input,'只影响接管锁鼠后的相对位移。较高的平滑度会增加跟手延迟。')
  button(input,'恢复默认手感',()=>persist({sensitivityX:100,sensitivityY:100,linkAxes:true,invertX:false,invertY:false,smooth:0}))
  const mouseDetails=node('div')
  check(mouseDetails,'inputDiagnostics','记录最近锁鼠与左键状态')
  const mouse=note(mouseDetails)
  range(audio,'volume','游戏音量')
  range(audio,'backgroundVolume','后台上限')
  check(audio,'muted','静音'); check(audio,'muteMinimized','最小化时静音')
  const devices=select(audio,'audioDevice','输出设备',[''],['系统默认'])
  note(audio,'设备列表受网页权限限制。不可用时尝试恢复系统默认设备。')
  select(capture,'screenshotMode','截图内容',options.screenshotMode,['原始视频帧','当前画面（含 HUD）'])
  select(capture,'screenshotFormat','文件格式',options.screenshotFormat,['PNG','JPEG','WebP'])
  check(capture,'screenshotCopy','同时复制到剪贴板')
  button(capture,'立即截图',()=>ui.command('shot'))
  const recording=node('div')
  segments(recording,'recordFps','录像帧率',choices.recordFps,['30 FPS','60 FPS'])
  range(recording,'recordMbps','目标码率',' M')
  check(recording,'recordAudio','包含游戏音轨')
  select(recording,'replaySeconds','回放缓存',choices.replaySeconds,['关闭','15 秒','30 秒','60 秒','120 秒'])
  note(recording,'WebM 录制。回放按关键帧截取，开启会持续编码。刷新或退出前请先停止录制。')
  const mediaInfo=note(audio)
  button(recording,'开始 / 停止录像',()=>media.command('record'))
  button(recording,'保存回放',()=>media.command('replay'))
  const storage=node('div')
  button(storage,'选择目录',()=>media.command('folder'))
  button(storage,'打开目录',()=>media.command('open-folder'))
  const schemes=node('div')
  const advanced=node('div')
  const presets:Record<string,number[]>={'清晰':[20,104,105,100],'鲜艳':[12,106,115,102],'柔和':[5,96,97,100],'暗部':[10,96,103,110]}
  for(const [label,[sharpen,contrast,saturation,brightness]] of Object.entries(presets))
    button(schemes,label,()=>persist({sharpen,contrast,saturation,brightness,gamma:100,temperature:0,highlights:0,shadows:0}))
  schemes.className='options'
  picture.prepend(schemes)
  select(picture,'upscale','GPU 增强',options.upscale,options.upscale.map(mode=>enhancementNames[mode]))
  select(picture,'fit','画面比例',options.fit,['官网默认','等比适应','等比填充','拉伸','像素 1:1','整数倍'])
  range(advanced,'gamma','Gamma')
  range(advanced,'temperature','色温',''); range(advanced,'shadows','暗部','');range(advanced,'highlights','高光','')
  note(picture,'原尺寸可选多尺度清晰，低码率可选压缩修复。双帧模式在运动时可能拖影。AI 适合放大，WebGPU 不可用时回退边缘放大。')
  const scheme=node('textarea')
  scheme.placeholder='在此粘贴画质方案或导出后复制'
  scheme.rows=3; scheme.maxLength=2048; scheme.setAttribute('aria-label','画质方案 JSON')
  advanced.append(scheme)
  const fields=['sharpen','contrast','brightness','saturation','gamma','temperature','highlights','shadows','fit','upscale'] as const
  button(advanced,'导出方案',()=>{
    const c=effective()
    scheme.value=JSON.stringify(Object.fromEntries(fields.map(k=>[k,c[k]])))
    scheme.select()
  })
  button(advanced,'导入方案',()=>{
    try {
      const obj=JSON.parse(scheme.value)
      const patch:Patch={}
      for(const key of fields){
        const value=obj[key]
        if(key==='upscale'||key==='fit'){
          if(!(options[key] as readonly string[]).includes(value))throw Error()
        } else {
          const [,min,max]=key in ranges?ranges[key as keyof typeof ranges]:[0,key==='sharpen'?0:50,key==='sharpen'?100:150]
          if(!Number.isInteger(value)||value<min||value>max)throw Error()
        }
        Object.assign(patch,{[key]:value})
      }
      void persist(patch)
    }catch{notify('方案不完整或参数超出范围')}
  })
  const health=note(hud)
  segments(hud,'hudMode','显示内容',options.hudMode,['标准','精简','专业曲线'])
  segments(hud,'hudCorner','位置',options.hudCorner,['左上','右上','左下','右下'])
  segments(hud,'hudSeconds','统计窗口',choices.hudSeconds,['60 秒','30 秒','5 分钟'])
  range(hud,'hudOpacity','不透明度'); range(hud,'hudFont','字号',' px')
  check(hud,'hudAlerts','卡顿时提示可能原因')
  button(hud,'重新连接',()=>control('reconnect'))
  const session=note(time)
  minutes(time,'breakMinutes','休息间隔（分钟）')
  minutes(time,'quotaMinutes','本页可用时长（分钟）')
  note(time,'0 表示关闭。仅按本页串流时间倒计时，刷新会重置，余额以官网为准。')
  check(time,'historyEnabled','在本机累计时间和采样流量')
  const history=note(time)
  button(time,'清空本地历史',()=>control('clear'))
  note(keys,'选择组合键后自动保存，按键冲突时可先换用空闲组合。Alt+Enter 与 Ctrl+Shift+Q 保留。')
  note(keys,'转视角时按一次释放鼠标，保留全屏。再按一次或单击画面恢复，切回窗口不会自动锁鼠。')
  const chords=['Home','F11','F12',...['Ctrl+Shift+','Ctrl+Alt+','Ctrl+'].flatMap(prefix=>
    [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',...Array.from({length:12},(_,i)=>'F'+(i+1))].map(k=>prefix+k))]
  for(const key of Object.keys(bindings) as Binding[]) {
    const el=node('select')
    // Materialize the full list only for the binding being edited.
    el.add(new Option())
    el.onfocus=()=>{
      if(el.options.length>1)return
      const current=effective().shortcuts[key]
      el.replaceChildren(...chords.map(chord=>new Option(chord,chord,false,chord===current)))
    }
    row(keys,shortcutNames[key],el)
    el.onchange=e=>{
      if(!e.isTrusted)return
      const shortcuts={...effective().shortcuts,[key]:el.value}
      if(!validBindings(shortcuts)){el.value=effective().shortcuts[key];notify('快捷键冲突或被保留');return}
      void persist({shortcuts})
    }
    refresh.push(c=>{
      const value=c.shortcuts[key]
      if(el.options.length===1)el.options[0].text=el.options[0].value=value
      el.value=value
    })
  }
  button(keys,'恢复默认快捷键',()=>persist({shortcuts:bindings}))
  button(diagnostics,'导出脱敏报告',()=>control('report',telemetry.report()))
  note(diagnostics,'仅保存在本机，含硬件信息、配置摘要与近期采样。不会导出网页地址、账号、Cookie 或键盘文本。')
  const version=note(about,'云终末地第三方客户端')
  check(about,'autoUpdate','启动时检查更新')
  select(about,'updateChannel','版本渠道',options.updateChannel,['稳定版','包含预览版'])
  for(const [cmd,label] of [['check','检查更新'],['releases','所有版本'],['rollback','上一稳定版']])
    button(about,label,()=>control('update',cmd))
  note(about,'通过 GitHub Releases 检查更新。下载完整安装包后校验 SHA-256，安装前再次确认。串流时只下载。')
  // Keep the original controls mounted so edits, focus and disclosure state survive navigation.
  function fold(label:string,content:HTMLElement) {
    const details=node('details')
    content.classList.add('options')
    details.append(node('summary',label),content)
    return details
  }
  const pages = [
    {id:'group-game',label:'常规',main:game,more:[
      fold('窗口布局与后台节能',layout),fold('性能 HUD 与网络诊断',hud),
      fold('防断线策略',idleOptions),fold('时长提醒与历史',time)]},
    {id:'group-picture',label:'画面与串流',main:picture,more:[
      fold('请求串流分辨率',ui.dimensions),fold('编码与延迟',stream),
      fold('色彩微调与方案导入导出',advanced)]},
    {id:'group-input',label:'操作与快捷键',main:input,more:[
      fold('自定义快捷键',keys),fold('鼠标输入诊断',mouseDetails)]},
    {id:'group-audio',label:'声音与录制',main:audio,more:[
      fold('截图',capture),fold('录像与即时回放',recording),fold('保存位置',storage)]},
    {id:'group-about',label:'系统与更新',main:about,more:[
      fold('游戏入口',ui.endpoint),fold('开发与诊断',diagnostics)]}
  ]
  const nav=node('nav')
  nav.setAttribute('aria-label','设置分类')
  const body=node('div')
  body.className='settings-body'
  function selectTab(id:string) {
    for(const tab of nav.children)tab.setAttribute('aria-pressed',String(tab.id===id))
    for(const page of body.children)(page as HTMLElement).hidden=page.id!==id+'-page'
    body.scrollTop=0
  }
  const icons:Record<string,string>={
    'group-game':'M3 4h18v13H3zM8 21h8m-4-4v4',
    'group-picture':'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M16 8h1',
    'group-input':'M2 5h20v14H2zM6 9h.5M10 9h.5M14 9h.5M18 9h.5M7 15h10',
    'group-audio':'M3 9h4l5-5v16l-5-5H3zM16 8q3 4 0 8M19 5q6 7 0 14',
    'group-about':'M4 10a8 8 0 0 1 14-3l2 3m0-6v6h-6M20 14a8 8 0 0 1-14 3l-2-3m0 6v-6h6'
  }
  for(const {id,label,main,more} of pages) {
    const tab=button(nav,label,()=>selectTab(id))
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    const path=document.createElementNS('http://www.w3.org/2000/svg','path')
    path.setAttribute('d',icons[id])
    svg.append(path)
    tab.prepend(svg)
    tab.id=id
    const page=node('section')
    page.id=id+'-page'
    tab.setAttribute('aria-controls',page.id)
    page.setAttribute('aria-labelledby',id)
    main.classList.add('options')
    page.append(node('h3',label),main,...more)
    body.append(page)
  }
  panel.append(nav,body)
  selectTab('group-game')
  let interval:number|undefined
  let refreshing=false
  async function status(){
    if(refreshing || panel.hidden)return
    refreshing=true
    try {
      mediaInfo.textContent=media.status()||''
      health.textContent=session.textContent=telemetry.summary()
      const result=await actions.control('status')
      idle.textContent=result.idle
      mouse.textContent=result.input
      history.textContent=result.history
    }catch{idle.textContent='状态暂不可用'} finally{refreshing=false}
  }
  return {
    sync(c:Config){for(const update of refresh)update(c)},
    open(open:boolean) {
      window.clearInterval(interval)
      if(!open)return
      void status()
      interval=window.setInterval(status,1000)
      void actions.control('info').then(({version:v,screens:list}:{version:string;screens:{id:string;label:string}[]})=>{
        version.textContent='云终末地第三方客户端  ·  v'+v
        screens(['auto',...list.map(s=>s.id)],['自动',...list.map(s=>s.label)])
      }).catch(()=>{})
      void media.devices().then(list=>devices(['',...list.map(d=>d.id)],['系统默认',...list.map(d=>d.label)]))
    }
  }
}
