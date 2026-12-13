import type { ClientConfig } from '../shared'
import { createPasses } from './gpu-passes'
import { createSR } from './webgpu-sr'
import { enhancementNames, options, sharpening } from '../preferences'
import { vertex, fragment } from './gpu-shader'

type Box = { x: number; y: number; w: number; h: number }

function fitBox(fit: string, width: number, height: number, w: number, h: number, position = '50% 50%'): Box {
  const limit = Math.min(width / w, height / h)
  const factor = fit === 'cover' ? Math.max(width / w, height / h) :
    fit === 'contain' ? limit : fit === 'scale-down' ? Math.min(1, limit) :
    fit === 'pixel' ? 1 / devicePixelRatio :
    fit === 'integer' ? Math.max(1, Math.floor(limit * devicePixelRatio)) / devicePixelRatio :
    fit === 'none' ? 1 : 0
  if (!factor) return { x: 0, y: 0, w: width, h: height }
  const [left, top] = position.split(' ')
  const offset = (v: string, space: number) => v?.endsWith('%') ? parseFloat(v) * space / 100 :
    v?.endsWith('px') ? parseFloat(v) : space / 2
  w *= factor
  h *= factor
  return { x: offset(left, width - w), y: offset(top, height - h), w, h }
}

/** One optional WebGL pass on the visible player. The game keeps ownership of
 * video playback, hit testing and relative motion. dispose() restores passthrough. */
export function createGpuFilter(video: HTMLVideoElement | HTMLCanvasElement, initial: ClientConfig, failed: (reason: string) => void, report: () => void) {
  const media = video instanceof HTMLVideoElement ? video : null
  const sourceWidth = () => video instanceof HTMLVideoElement ? video.videoWidth : video.width
  const sourceHeight = () => video instanceof HTMLVideoElement ? video.videoHeight : video.height
  const ready = () => !media || media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
  const originalCanvas = document.createElement('canvas')
  let canvas = originalCanvas
  canvas.dataset.endfieldEnhanced = ''
  canvas.setAttribute('aria-hidden', 'true')
  canvas.style.cssText = 'all:initial!important;position:absolute!important;pointer-events:none!important;display:none!important'
  const context = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false,
    failIfMajorPerformanceCaveat: true
  })
  if (!context) throw Error('设备未提供可用的 WebGL2 加速')
  const gl = context
  const program = gl.createProgram()
  const texture = gl.createTexture()
  if (!program || !texture) throw Error('无法分配视频纹理')
  let passes: ReturnType<typeof createPasses>
  let sr: Awaited<ReturnType<typeof createSR>> | undefined
  let srState = initial.upscale === 'ai' ? '加载模型中' : ''
  let crop = [1,1,0,0]
  const lose = gl.getExtension('WEBGL_lose_context')
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number
  } | null
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
  let query: WebGLQuery | null = null
  let token: number | undefined
  let disposed = false
  let visible = false
  let config = initial
  let frame = 0
  let submit = 0
  let elapsed: number | undefined
  let slow = 0
  let lastStatus = 0
  let nativeBox: Box
  let output: Box
  let width = 0, height = 0
  let srcW = 0, srcH = 0
  const events = ['pointerdown','pointerup','pointermove','pointerrawupdate','mousedown','mouseup','mousemove','wheel','click','dblclick','contextmenu']
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  function compile(type: number, source: string) {
    const shader = gl.createShader(type)
    if (!shader) throw Error('无法创建画质着色器')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) {
      console.warn('GPU shader', gl.getShaderInfoLog(shader))
      gl.deleteShader(shader)
      throw Error('画质着色器编译失败')
    }
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  function dispose() {
    if (disposed) return
    disposed = true
    if (token != null) {
      if (media) media.cancelVideoFrameCallback(token)
      else cancelAnimationFrame(token)
    }
    for (const name of events) window.removeEventListener(name, mapInput, true)
    canvas.removeEventListener('webglcontextlost', onLost)
    canvas.remove()
    sr?.dispose()
    passes?.clear()
    gl.deleteQuery(query)
    gl.deleteTexture(texture)
    gl.deleteProgram(program)
    lose?.loseContext()
  }
  function onLost() {
    if (!disposed) failed('GPU 上下文已丢失')
  }
  // Convert the displayed point back to the SDK's original content box. Never
  // scale movementX/Y: pointer-lock deltas stay in the native input domain.
  function mapInput(event: Event) {
    if (!visible || !canvas.isConnected || event.target !== video || !(event instanceof MouseEvent) ||
        !event.isTrusted || document.pointerLockElement || config.fit === 'original') return
    const rect = video.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const u = ((event.clientX - rect.left) * width / rect.width - output.x) / output.w
    const v = ((event.clientY - rect.top) * height / rect.height - output.y) / output.h
    if ((u < 0 || v < 0 || u > 1 || v > 1) && /down$|click$|wheel$|contextmenu$/.test(event.type)) {
      if (event.cancelable) event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    const x = nativeBox.x + Math.min(1, Math.max(0, u)) * nativeBox.w
    const y = nativeBox.y + Math.min(1, Math.max(0, v)) * nativeBox.h
    const cx = rect.left + x * rect.width / width, cy = rect.top + y * rect.height / height
    const values = { x: cx, y: cy, offsetX: x, offsetY: y, clientX: cx, clientY: cy, pageX: cx + scrollX, pageY: cy + scrollY }
    for (const [name, value] of Object.entries(values)) Object.defineProperty(event, name, { configurable: true, value })
  }
  function layout() {
    const css = getComputedStyle(video)
    const rect = video.getBoundingClientRect()
    width = video.offsetWidth
    height = video.offsetHeight
    srcW = sourceWidth()
    srcH = sourceHeight()
    if (!width || !height || !srcW || !srcH || !ready()) {
      canvas.style.setProperty('display', 'none', 'important')
      visible = false
      return
    }
    if (srcW > maxSize || srcH > maxSize) throw Error('视频超过设备纹理上限')
    const scale = Math.min(devicePixelRatio, maxSize / rect.width, maxSize / rect.height,
      Math.sqrt(9_000_000 / Math.max(1, rect.width * rect.height)))
    const w = Math.max(1, Math.round(rect.width * scale)), h = Math.max(1, Math.round(rect.height * scale))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const set = (name: string, value: string) => canvas.style.setProperty(name, value, 'important')
    set('left', video.offsetLeft + 'px')
    set('top', video.offsetTop + 'px')
    set('width', width + 'px')
    set('height', height + 'px')
    for (const key of ['transform','transform-origin','translate','rotate','scale','border-radius','clip-path','z-index','opacity','filter']) {
      set(key, css.getPropertyValue(key))
    }
    if (css.position === 'fixed') set('position', 'fixed')
    else set('position', 'absolute')
    if (canvas.previousSibling !== video) video.after(canvas)
    visible = false
    nativeBox = fitBox(css.objectFit, width, height, srcW, srcH, css.objectPosition)
    output = config.fit === 'original' ? nativeBox : fitBox(config.fit, width, height, srcW, srcH)
    gl.viewport(0, 0, w, h)
    crop = [width / output.w, height / output.h, -output.x / output.w, -output.y / output.h]
    gl.uniform2f(uniform('magnification'), w / crop[0] / srcW, h / crop[1] / srcH)
    gl.uniform2f(uniform('pixel'), 1 / srcW, 1 / srcH)
    const nearest = config.fit === 'integer' && config.upscale === 'native'
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR)
    gl.uniform4f(uniform('basic'), sharpening(config.upscale, config.sharpen) / 100,
      config.contrast / 100, config.saturation / 100, config.brightness / 100)
    gl.uniform4f(uniform('tone'), 100 / config.gamma, config.temperature / 250, config.shadows / 50, config.highlights / 50)
  }
  function draw() {
    if (disposed || !video.isConnected || !ready() ||
        !sourceWidth() || !sourceHeight() || document.hidden) return
    if (srcW !== sourceWidth() || srcH !== sourceHeight() || !canvas.isConnected) layout()
    if (!width || !height) return
    const started = performance.now()
    // Never wait for the GPU. Only sample an occasional frame, and discard
    // measurements interrupted by GPU clock changes or context switches.
    if (timer && query && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) elapsed = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6
      gl.deleteQuery(query)
      query = null
    }
    const measuring = !sr && timer && !query && frame % 15 === 0 && (query = gl.createQuery())
    if (timer && measuring) gl.beginQuery(timer.TIME_ELAPSED_EXT, measuring)
    if (sr) {
      try { elapsed = sr.draw(video, srcW, srcH, crop, config) }
      catch { revert(); return }
    } else passes.draw(video, srcW, srcH, crop, config.upscale)
    if (timer && measuring) gl.endQuery(timer.TIME_ELAPSED_EXT)
    const ms = performance.now() - started
    submit = frame ? submit * .9 + ms * .1 : ms
    if (frame > 30 && (submit > 12 || (elapsed ?? 0) > 16)) slow++
    else slow = 0
    if (slow > 90) throw Error('持续处理耗时过高')
    if ((!visible || frame % 120 === 0) && gl.getError() !== gl.NO_ERROR) throw Error('画面纹理不可用')
    if (!visible) {
      canvas.style.setProperty('display', 'block', 'important')
      const a = canvas.getBoundingClientRect(), b = video.getBoundingClientRect()
      if (Math.abs(a.x-b.x) > 2 || Math.abs(a.y-b.y) > 2 || Math.abs(a.width-b.width) > 2 || Math.abs(a.height-b.height) > 2)
        throw Error('播放器布局不兼容')
      visible = true
    }
    frame++
  }
  // Worker-rendered canvases have no requestVideoFrameCallback. Limit their
  // extra texture uploads to 60 Hz even on high-refresh displays.
  let nextDraw = 0
  function scheduleFrame() {
    token = media ? media.requestVideoFrameCallback(render) : requestAnimationFrame(render)
  }
  function render(now: number) {
    if (disposed) return
    try {
      if (media || now + 0.5 >= nextDraw) {
        draw()
        if (now - lastStatus >= 1000) { lastStatus = now; report() }
        nextDraw = (now - nextDraw >= 1000 / 60 ? now : nextDraw) + 1000 / 60
      }
      scheduleFrame()
    } catch (error) { failed(error instanceof Error && error.name === 'Error' ? error.message : '无法读取视频纹理') }
  }
  try {
    compile(gl.VERTEX_SHADER, vertex)
    // Compile only the selected kernel. A dynamic switch makes even the
    // baseline pass reserve registers for the much larger motion search.
    const index = options.upscale.indexOf(config.upscale)
    compile(gl.FRAGMENT_SHADER, fragment.replace('uniform int kernel;', 'const int kernel = '+index+';'))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('画质着色器不受支持')
    gl.useProgram(program)
    passes = createPasses(gl,program,texture)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    canvas.addEventListener('webglcontextlost', onLost)
    for (const name of events) window.addEventListener(name, mapInput, { capture: true, passive: false })
    layout()
    draw()
    scheduleFrame()
  } catch (error) {
    dispose()
    throw error
  }
  function switchCanvas(next: HTMLCanvasElement) {
    canvas.remove()
    canvas = next
    canvas.style.setProperty('display','none','important')
    visible = false
    elapsed = undefined
    gl.deleteQuery(query)
    query = null
    layout()
    draw()
    report()
  }
  function revert() {
    if (disposed) return
    srState = 'AI 不可用，已回退边缘放大'
    sr?.dispose()
    sr = undefined
    if (canvas !== originalCanvas) switchCanvas(originalCanvas)
  }
  if (initial.upscale === 'ai') {
    const target = originalCanvas.cloneNode(false) as HTMLCanvasElement
    void createSR(target, revert).then(model => {
      if (disposed) { model.dispose(); return }
      sr = model
      srState = ''
      switchCanvas(target)
    }).catch(err=>{ console.warn("WebGPU",String(err)); revert() })
  }
  return {
    dispose,
    update(next: ClientConfig) {
      if (next.upscale !== config.upscale) {
        gl.deleteQuery(query)
        query = null
        elapsed = undefined
        slow = 0
      }
      config = next
      layout()
      draw()
    },
    metrics() {
      if (!visible) return '等待 GPU 视频帧'
      const cost = elapsed == null ? '提交 ' + submit.toFixed(1) : 'GPU ' + elapsed.toFixed(1)
      const same = Math.abs(output.w * canvas.width / width - srcW) < 0.5 &&
        Math.abs(output.h * canvas.height / height - srcH) < 0.5
      const hint = same && ['edge','bicubic','lanczos','ai'].includes(config.upscale) ?
        ' · 1:1 无需缩放' : ''
      return (sr ? 'WebGPU · ' : 'WebGL2 · ') + (media ? '视频' : '画布') + ' · ' + (srState || enhancementNames[config.upscale]) + ' · ' +
        srcW + '×' + srcH + ' → ' + canvas.width + '×' + canvas.height + hint + ' · ' + cost + ' ms'
    }
  }
}
