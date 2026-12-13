import type { ClientConfig } from '../shared'
import { options } from '../preferences'

/** GL texture state is private to the overlay. Use one extra source-sized
 * texture for either the repair pass or the previous frame, never both. */
export function createPasses(gl:WebGL2RenderingContext,program:WebGLProgram,source:WebGLTexture){
  const loc=(name:string)=>gl.getUniformLocation(program,name)
  const kernel=loc('stage'), crop=loc('crop'), history=loc('history'), valid=loc('hasHistory')
  let extra:WebGLTexture|null=null
  let fbo:WebGLFramebuffer|null=null
  let previous='',last=0,flip=false
  function clear(){
    gl.deleteTexture(extra)
    gl.deleteFramebuffer(fbo)
    extra=fbo=null
    previous=''
    last=0
    flip=false
  }
  return {
    clear,
    draw(video:HTMLVideoElement|HTMLCanvasElement,w:number,h:number,box:number[],mode:ClientConfig['upscale']){
      const repair=mode==='repair'||mode==='combined'
      const temporal=mode==='temporal'
      const key=mode+'-'+w+'-'+h
      if(previous!==key)clear()
      const now=performance.now()
      if((repair||temporal)&&!extra){
        extra=gl.createTexture()
        if(!extra)throw Error('无法分配中间纹理')
        gl.bindTexture(gl.TEXTURE_2D,extra)
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null)
        if(repair){
          fbo=gl.createFramebuffer()
          if(!fbo)throw Error('无法创建修复缓冲')
          gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
          gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,extra,0)
          if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('修复缓冲不可用')
        }
      }
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D,flip?extra:source)
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video)
      gl.uniform1i(history,temporal?1:0)
      gl.uniform1i(valid,temporal && previous===key && now-last<140 ? 1 : 0)
      if(temporal){
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D,flip?source:extra)
        gl.activeTexture(gl.TEXTURE0)
      }
      if(repair){
        gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
        gl.viewport(0,0,w,h)
        gl.uniform1i(kernel,-1)
        // Render target row zero is the bottom row, unlike DOM uploads.
        gl.uniform4f(crop,1,-1,0,1)
        gl.drawArrays(gl.TRIANGLES,0,3)
        gl.bindFramebuffer(gl.FRAMEBUFFER,null)
        gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight)
        gl.bindTexture(gl.TEXTURE_2D,extra)
      }
      gl.uniform4fv(crop,box)
      gl.uniform1i(kernel,options.upscale.indexOf(mode))
      gl.drawArrays(gl.TRIANGLES,0,3)
      // Alternate uploads between unfiltered sources. Never feed back enhanced pixels.
      if(temporal)flip=!flip
      gl.bindTexture(gl.TEXTURE_2D,source)
      previous=key
      last=now
    }
  }
}
