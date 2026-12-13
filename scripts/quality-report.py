"""After quality-chart.py --measure, emit the local, standalone comparison report."""
import base64
import json
import statistics
import sys
from pathlib import Path

root=Path('.build/gpu-check')
dest=Path(sys.argv[1])
dest.mkdir(exist_ok=True,parents=True)
perf=json.loads((root/'perf.json').read_text(encoding='utf8'))
metrics=json.loads((root/'scores.json').read_text(encoding='utf8'))
modes=dict(native='原生',edge='边缘自适应放大',repair='压缩修复',combined='修复 + 放大',local='局部对比度',
    aa='边缘抗锯齿',line='动漫线条',temporal='双帧超分',ai='AI 超分',cas='自适应锐化',detail='多尺度清晰',bicubic='双三次',lanczos='Lanczos')
sources=['clean','qp26','qp38']
def image(name):
    return "data:image/png;base64,"+base64.b64encode((root/(name+'.png')).read_bytes()).decode('ascii')
images={'reference':image('reference'),'source':image('clean')}
for src in sources:
    for scale in [1,2]:
        for mode in modes:
            key=f'{src}-{scale}-{mode}'
            images[key]=image(key)
assert len(metrics)==84
assert len(perf)==len(modes)-1 and all(r['times'] for r in perf)
for row in perf:
    row.update(median=round(statistics.median(row['times']),2),peak=round(max(row['times']),2))
for name,items in [('GPU-timings',perf),('GPU-quality',metrics)]:
    (dest/(name+'.json')).write_text(json.dumps(items,ensure_ascii=False,indent=2),encoding='utf8')
template="""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>画质实验 · 云终末地</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;padding:32px 20px;max-width:1130px;background:#10151a;color:#edf2f6;font:15px/1.55 system-ui,"Microsoft YaHei UI",sans-serif}
h1{margin:7px 0;font-size:clamp(25px,4vw,36px)}h2{font-size:19px;margin-top:26px}p{margin:7px 0 15px;color:#b4c0cb}
small,b,output{color:#ffdf70}small{letter-spacing:2px}header,footer{display:flex;flex-wrap:wrap;gap:10px 17px;align-items:center;justify-content:space-between;margin:12px 0}
select,button{background:#202830;color:inherit;border:1px solid #465261;font:inherit;border-radius:6px;padding:6px 9px;cursor:pointer}
label{font-size:14px}figure{margin:0;aspect-ratio:16/9;position:relative;cursor:ew-resize;touch-action:none;overflow:hidden;--x:50%}
figure img{position:absolute;width:100%;height:100%;inset:0;pointer-events:none;user-select:none}
#after{clip-path:inset(0 0 0 var(--x))}figure:after{content:"";position:absolute;left:var(--x);top:0;bottom:0;border-left:2px solid #ffe277}
input[type=range]{width:100%;accent-color:#ffda65}article{margin:auto;max-width:100%}
table{font-variant-numeric:tabular-nums;width:100%;border-collapse:collapse;white-space:nowrap}th,td{padding:9px;text-align:right;border-bottom:1px solid #313b42}
th:first-child,td:first-child{text-align:left}th{color:#aab9c9}tr.current{background:#383425;color:#ffe48c}
td button{color:inherit;padding:0;border:none;background:none}td button:hover{text-decoration:underline}
</style>
<small>ENDFIELD CLOUD　/　GTX 1660 Ti</small><h1>画质与 GPU 耗时对比</h1>
<p>同一张合成风景图，包含小字、平滑渐变、斜线和细纹。切换压缩程度与倍率，拖动黄线。图像来自实际渲染截图。</p>
<header><label>素材 <select id="src"><option value="qp38">H.264 强压缩 · QP 38</option><option value="qp26">H.264 中压缩 · QP 26</option><option value="clean">未压缩</option></select></label>
<label>倍率 <select id="scale"><option value="2">2× 放大</option><option value="1">1:1</option></select></label>
<label>右侧 <select id="mode"></select></label><label><input type="checkbox" id="truth">左侧显示无损参考</label></header>
<article><footer><span id="left"></span><b id="right"></b></footer>
<figure><img id="before" alt="基准图"><img id="after" alt="实际输出图"></figure><input type="range" id="split" aria-label="比较分界" value="50">
</article><footer><output></output><button id="center">分界居中</button></footer>
<h2>各模式测量值</h2><p>点击模式名切换图片。前三列指标随素材和倍率更新。耗时取另一组 1080p → 1440p 动态画布测试。</p>
<div style="overflow:auto"><table><thead><tr><th>模式</th><th>亮度 PSNR ↑</th><th>文字误差 ↓</th><th>平滑区边界差</th><th>GPU 中位数</th><th>样本最大值</th><th>采样数</th></tr></thead><tbody></tbody></table></div>
<h2>如何读这些数值</h2>
<p>将 1280×720 参考图缩至 640×360，再编码、解码。1:1 与未压缩小图比，2× 与原始大图比。PSNR 单位为 dB。文字误差是标题区域平均绝对亮度差。平滑区边界差是渐变区每 8 个源像素处相邻两列的亮度差均值，过度模糊也能降低它。两个误差的亮度范围均为 0 至 255。</p>
<p>动态测试使用 Worker 和 OffscreenCanvas，输入每 16 毫秒尝试更新。WebGL2 计时包含纹理上传和处理，WebGPU 只计渲染通道，未含桥接和上传。未测云端、解码、屏幕显示和操作延迟。双帧模式的静态截图无法反映运动拖影。原生不运行增强通道，未计时。</p>
<script>
const names=NAMES, scores=SCORES, perf=PERF, frames=IMAGES
const q=id=>document.getElementById(id)
for(const [id,name] of Object.entries(names))q('mode').add(new Option(name,id))
q('mode').value='combined'
function show(){
 const src=q('src').value,scale=+q('scale').value,mode=q('mode').value
 const prefix=src+'-'+scale+'-'
 q('before').src=frames[q('truth').checked?(scale===1?'source':'reference'):prefix+'native']
 q('after').src=frames[prefix+mode]
 q('left').textContent=q('truth').checked?'无损参考':'原生显示'
 q('right').textContent=names[mode]
 document.querySelector('article').style.width=640*scale+'px'
 const body=document.querySelector('tbody')
 body.replaceChildren()
 for(const [id,label] of Object.entries(names)){
  const row=scores.find(r=>r.src===src&&r.scale===scale&&r.mode===id)
  const t=perf.find(r=>r.mode===id)
  const tr=body.insertRow()
  const b=document.createElement('button')
  b.textContent=label;b.onclick=()=>{q('mode').value=id;show()}
  tr.insertCell().append(b)
  for(const v of [row.psnr===null?'完全一致':row.psnr.toFixed(2),row.text.toFixed(2),row.seam.toFixed(3),t?t.median+' ms':'—',t?t.peak+' ms':'—',t?t.times.length:'—'])tr.insertCell().textContent=v
  if(id===mode){
    tr.className='current'
    const qTxt=scale===1&&['ai','edge','bicubic','lanczos'].includes(mode)?'原尺寸无需放大':(id==='ai'?'WebGPU · 不含上传':id==='native'?'原生':'WebGL2')
    document.querySelector('output').textContent=640*scale+' × '+360*scale+'　/　'+qTxt
  }
 }
}
const f=document.querySelector('figure'),slider=q('split')
slider.oninput=()=>f.style.setProperty('--x',slider.value+'%')
q('center').onclick=()=>{slider.value=50;slider.oninput()}
function move(e){const rect=f.getBoundingClientRect();slider.value=100*(e.clientX-rect.left)/rect.width;slider.oninput()}
f.onpointerdown=e=>{f.setPointerCapture(e.pointerId);move(e)}
f.onpointermove=e=>{if(f.hasPointerCapture(e.pointerId))move(e)}
document.querySelectorAll('select,#truth').forEach(el=>el.onchange=show)
show()
</script></html>"""
for k,v in [('NAMES',modes),('SCORES',metrics),('PERF',perf),('IMAGES',images)]:
    template=template.replace(k,json.dumps(v,ensure_ascii=False),1)
(dest/'GPU-lab.html').write_text(template,encoding='utf8')
