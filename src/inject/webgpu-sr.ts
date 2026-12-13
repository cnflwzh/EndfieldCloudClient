/// <reference types="@webgpu/types" />
import { kernel, bias, output } from './sr-weights'
import type { ClientConfig } from '../shared'

// Fold the learned 3x3 -> 12 ReLU -> four pixel-shuffle channels into one pass.
// The residual is relative to bilinear and uses only local luma differences.
function shader() {
  const vec = (v:number[]) => 'vec4f('+v.map(x=>x.toFixed(7)).join(',')+')'
  const channels = Array.from({length:12},(_,i)=>i)
  const weights = channels.map((i)=> {
    const dot = [0,4].map((n,j)=>'dot(v'+j+','+vec([0,1,2,3].map(k=>kernel[i][n+k+(j?1:0)]))+')').join('+')
    const offset=bias[i]
    return 'res += '+vec(output.map(row=>row[i]))+' * (max(0.,'+dot+'+('+offset.toFixed(7)+'))-'+Math.max(0,offset).toFixed(7)+');'
  }).join('\n')
  return `
struct Params { crop:vec4f, basic:vec4f, tone:vec4f, size:vec4f }
@group(0) @binding(0) var src:texture_2d<f32>;
@group(0) @binding(1) var samp:sampler;
@group(0) @binding(2) var<uniform> u:Params;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
  return vec4f(f32((i<<1u)&2u)*2.-1., f32(i&2u)*2.-1.,0.,1.);
}
fn luma(c:vec3f)->f32{return dot(c,vec3f(.2126,.7152,.0722));}
fn y(p:vec2f)->f32{return luma(textureSampleLevel(src,samp,p,0.).rgb);}
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f{
  let uv=pos.xy*u.size.xy*u.crop.xy+u.crop.zw;
  if(any(uv<vec2f(0.))||any(uv>vec2f(1.))){return vec4f(0.,0.,0.,1.);}
  var c=textureSampleLevel(src,samp,uv,0.).rgb;
  let step=u.size.zw;
  let f=fract(uv/step);
  let p=uv+(.5-f)*step;
  let x=vec2f(step.x,0.);let d=vec2f(0.,step.y);
  let mid=y(p);
  let v0=vec4f(y(p-x-d),y(p-d),y(p+x-d),y(p-x))-mid;
  let v1=vec4f(y(p+x),y(p-x+d),y(p+d),y(p+x+d))-mid;
  var res=vec4f(0.);
  ${weights}
  let a=clamp(2.*f-.5,vec2f(0.),vec2f(1.));
  let delta=mix(mix(res.x,res.y,a.x),mix(res.z,res.w,a.x),a.y);
  let scale=max(step.x/(u.size.x*u.crop.x),step.y/(u.size.y*u.crop.y));
  let gain=clamp((scale-1.)*2.,0.,1.);
  let boost=(mid-luma(c))*.35-(v0.y+v0.w+v1.x+v1.z)*.125;
  c+=vec3f(clamp(delta*gain+u.basic.x*boost,-.12,.12));
  c=mix(vec3f(luma(c)),c,u.basic.z);
  c=((c-.5)*u.basic.y+.5)*u.basic.w;
  let l=clamp(luma(c),0.,1.);
  c+=vec3f(l*(1.-l)*mix(u.tone.z,u.tone.w,smoothstep(.2,.8,l)));
  c*=vec3f(1.+u.tone.y,1.,1.-u.tone.y);
  return vec4f(pow(clamp(c,vec3f(0.),vec3f(1.)),vec3f(u.tone.x)),1.);
}`
}

/** Allocate only for the AI option. The caller keeps the original surface live
 * until initialization finishes, and owns disposal even after a mode change. */
export async function createSR(canvas:HTMLCanvasElement, fail:()=>void) {
  const adapter=await navigator.gpu?.requestAdapter()
  if(!adapter) throw Error('WebGPU 不可用')
  const timed=adapter.features.has('timestamp-query')
  const device=await adapter.requestDevice({requiredFeatures:timed?['timestamp-query']:[]})
  try {
    const context=canvas.getContext('webgpu')
    if(!context) throw Error('WebGPU 上下文不可用')
    const format=navigator.gpu.getPreferredCanvasFormat()
    const module=device.createShaderModule({code:shader()})
    const pipeline=await device.createRenderPipelineAsync({
      layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format}]}
    })
    context.configure({device,format,alphaMode:'opaque'})
    const uniforms=device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
    // Chromium cannot import a transferred placeholder canvas directly into
    // WebGPU. A GPU-backed 2D surface snapshots its committed worker frame.
    let bridge:CanvasRenderingContext2D|null=null
    const sampler=device.createSampler({magFilter:'linear',minFilter:'linear'})
    const queries=timed?device.createQuerySet({type:'timestamp',count:2}):null
    const resolve=timed?device.createBuffer({size:16,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC}):null
    const staging=timed?device.createBuffer({size:16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}):null
    let source:GPUTexture|undefined, group:GPUBindGroup
    let dead=false, pending=false, ms:number|undefined, frames=0
    device.lost.then(()=>{if(!dead)fail()})
    device.addEventListener('uncapturederror',()=>{if(!dead)fail()})
    return {
      draw(video:HTMLVideoElement|HTMLCanvasElement,w:number,h:number,crop:number[],c:ClientConfig){
        if(!source || source.width!==w || source.height!==h){
          source?.destroy()
          source=device.createTexture({size:[w,h],format:'rgba8unorm',
            usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT})
          group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
            {binding:0,resource:source.createView()},{binding:1,resource:sampler},{binding:2,resource:{buffer:uniforms}}
          ]})
        }
        let input=video
        if(video instanceof HTMLCanvasElement){
          bridge ??= document.createElement('canvas').getContext('2d',{alpha:false})
          if(!bridge)throw Error('无法创建画布桥接')
          if(bridge.canvas.width!==w || bridge.canvas.height!==h){
            bridge.canvas.width=w
            bridge.canvas.height=h
          }
          bridge.drawImage(video,0,0)
          input=bridge.canvas
        }
        device.queue.copyExternalImageToTexture({source:input},{texture:source},[w,h])
        device.queue.writeBuffer(uniforms,0,new Float32Array([...crop,c.sharpen/100,c.contrast/100,c.saturation/100,
          c.brightness/100,100/c.gamma,c.temperature/250,c.shadows/50,c.highlights/50,
          1/canvas.width,1/canvas.height,1/w,1/h]))
        const encoder=device.createCommandEncoder()
        const measure=queries && !pending && frames++%15===0
        const pass=encoder.beginRenderPass({
          colorAttachments:[{view:context.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'}],
          timestampWrites:measure?{querySet:queries,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}:undefined
        })
        pass.setPipeline(pipeline)
        pass.setBindGroup(0,group)
        pass.draw(3)
        pass.end()
        if(measure && resolve && staging){
          encoder.resolveQuerySet(queries,0,2,resolve,0)
          encoder.copyBufferToBuffer(resolve,0,staging,0,16)
        }
        device.queue.submit([encoder.finish()])
        if(measure && staging){
          pending=true
          void staging.mapAsync(GPUMapMode.READ).then(()=>{
            if(dead)return
            const t=new BigUint64Array(staging.getMappedRange())
            if(t[1]>=t[0])ms=Number(t[1]-t[0])/1e6
            staging.unmap()
          }).catch(()=>{}).finally(()=>{pending=false})
        }
        return ms
      },
      dispose(){dead=true;context.unconfigure();device.destroy()}
    }
  } catch(err){ device.destroy(); throw err }
}
