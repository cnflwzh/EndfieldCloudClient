import type { Background, ClientConfig, HostActions } from '../shared'

const MB = 1024 * 1024
type Surface = HTMLVideoElement | HTMLCanvasElement
type Bytes = Uint8Array<ArrayBuffer>

function player(): Surface | undefined {
  const official = document.getElementById('WelinkGameVideo')
  if (official instanceof HTMLCanvasElement && official.width && official.height) return official
  if (official instanceof HTMLVideoElement && official.videoWidth && !official.ended) return official
  return [...document.querySelectorAll('video')].find(v =>
    v.srcObject instanceof MediaStream && !!v.videoWidth && !v.paused && !v.ended)
}

function sourceSize(source: Surface) {
  return source instanceof HTMLVideoElement ? [source.videoWidth, source.videoHeight] : [source.width, source.height]
}

// Only strings cross the isolated-world bridge. Split video into small writes so a
// multi-minute recording never has to be transferred in a single IPC message.
function encoded(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

function integer(data: Bytes, start: number, end: number) {
  let value = 0
  for (let i = start; i < end; ++i) value = value * 256 + data[i]
  return value
}
function vintSize(first: number) {
  if (!first) throw Error('不支持的回放数据')
  return Math.clz32(first) - 23
}
function vint(data: Bytes, offset: number, end: number) {
  // Clear the marker before accumulating, so padded 8-byte sizes retain their low bits.
  let value = data[offset] & (0xff >> (end - offset))
  for (let i = offset + 1; i < end; i++) value = value * 256 + data[i]
  return value
}
function element(data: Bytes, offset: number) {
  const marker = offset + vintSize(data[offset])
  if (marker >= data.length) return
  const headerEnd = marker + vintSize(data[marker])
  if (headerEnd > data.length) return
  const id = integer(data, offset, marker)
  const length = vint(data, marker, headerEnd)
  return { id, headerEnd, end: headerEnd + length }
}
type Frame = { time: number; key: boolean; block: Bytes }

/** Chromium's live WebM emits an unknown-length Segment, then Clusters with
 * millisecond timestamps and SimpleBlocks. A timeslice may cut through any
 * element. Keep whole blocks from a video keyframe and rebase on export. */
function replayBuffer(seconds: number) {
  let pending: Bytes = new Uint8Array()
  let init: Bytes | undefined
  let videoTrack = 0
  let clusterTime = 0
  let total = 0
  const frames: Frame[] = []
  const prefix: Bytes[] = []

  function remember(frame: Frame) {
    if (!frames.length && !frame.key) return
    frames.push(frame)
    total += frame.block.byteLength
    if (!frame.key && total <= 384 * MB) return
    // Keep the preceding keyframe even if it slightly predates the requested interval.
    let cut = 0
    for (let i = 1; i < frames.length; i++) {
      if (frames[i].key && frames[i].time <= frame.time - seconds * 1000) cut = i
    }
    let removed = 0
    while (removed < frames.length && (removed < cut || total > 384 * MB || !frames[removed].key))
      total -= frames[removed++].block.length
    if (removed) frames.splice(0, removed)
  }
  function tracks(data: Bytes, start: number, end: number) {
    for (let cursor = start; cursor < end;) {
      const entry = element(data, cursor)!
      if (entry.id === 0xae) {
        let number = 0, type = 0
        for (let field = entry.headerEnd; field < entry.end;) {
          const item = element(data, field)!
          if (item.id === 0xd7) number = integer(data, item.headerEnd, item.end)
          if (item.id === 0x83) type = integer(data, item.headerEnd, item.end)
          field = item.end
        }
        if (type === 1) videoTrack = number
      }
      cursor = entry.end
    }
  }
  return {
    async push(chunk: Blob) {
      const data = new Uint8Array(await new Blob([pending, chunk]).arrayBuffer())
      let cursor = 0
      while (cursor < data.length) {
        const tag = element(data, cursor)
        if (!tag) break
        const { id, headerEnd, end } = tag
        if (id === 0x1f43b675) {
          if (!init) {
            if (!videoTrack) throw Error('回放无法识别视频轨道')
            init = new Uint8Array(await new Blob(prefix).arrayBuffer())
            prefix.length = 0
          }
          cursor = headerEnd
          continue
        }
        if (id === 0x18538067) {
          // Segment size is unknown for a live capture.
          prefix.push(data.slice(cursor, headerEnd))
          cursor = headerEnd
          continue
        }
        if (end > data.length) break
        if (!init) {
          prefix.push(data.slice(cursor, end))
          if (id === 0x1654ae6b) tracks(data, headerEnd, end)
        } else if (id === 0xe7) clusterTime = integer(data, headerEnd, end)
        else if (id === 0xa3) {
          const trackEnd = headerEnd + vintSize(data[headerEnd])
          const track = vint(data, headerEnd, trackEnd)
          const time = clusterTime + new DataView(data.buffer).getInt16(trackEnd)
          const key = track === videoTrack && !!(data[trackEnd + 2] & 128)
          // Put each block in a timestamped cluster when saved.
          data[trackEnd] = data[trackEnd + 1] = 0
          remember({ time, key, block: data.slice(cursor, end) })
        } else if (id === 0xa0) throw Error('当前录像器不支持按关键帧回放')
        cursor = end
      }
      pending = data.slice(cursor)
      if (pending.length > 32 * MB) throw Error('无法解析回放片段')
    },
    clip() {
      if (!init || !frames.length) throw Error('正在等待回放关键帧')
      const parts: BlobPart[] = [init]
      for (const frame of frames) {
        const header = new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0xff, 0xe7, 0x84, 0, 0, 0, 0])
        new DataView(header.buffer).setUint32(7, Math.max(0, frame.time - frames[0].time))
        parts.push(header, frame.block)
      }
      return new Blob(parts, { type: 'video/webm' })
    },
    duration: () => frames.length ? Math.round((frames[frames.length - 1].time - frames[0].time) / 1000) : 0
  }
}

/** Capture only the player's surface and remote audio. Do not open a microphone
 * or stop any of the game's tracks when a recording finishes. */
function capture(source: Surface, config: ClientConfig) {
  const canvas = document.createElement('canvas')
  ;[canvas.width, canvas.height] = sourceSize(source)
  const ctx = canvas.getContext('2d', { alpha: false })!
  const draw = () => ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  draw()
  const stream = canvas.captureStream(config.recordFps)
  if (config.recordAudio) {
    for (const el of document.querySelectorAll<HTMLMediaElement>('#WelinkGameAudio, #WelinkGameVideo, video')) {
      const audio = el.srcObject instanceof MediaStream && el.srcObject.getAudioTracks().find(t => t.readyState === 'live')
      if (audio) { stream.addTrack(audio.clone()); break }
    }
  }
  const options = {
    mimeType: stream.getAudioTracks().length ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8',
    videoBitsPerSecond: config.recordMbps * 1_000_000, videoKeyFrameIntervalDuration: 2000
  }
  let recorder: MediaRecorder
  try { recorder = new MediaRecorder(stream, options) }
  catch (error) { for (const track of stream.getTracks()) track.stop(); throw error }
  let timer: number | undefined
  function close() {
    clearInterval(timer)
    for (const track of stream.getTracks()) track.stop()
  }
  recorder.addEventListener('stop', close, { once: true })
  return {
    recorder, source, audio: stream.getAudioTracks().length > 0,
    start() {
      try { recorder.start(1000) } catch (error) { close(); throw error }
      timer = window.setInterval(() => {
        if (!source.isConnected || (source instanceof HTMLVideoElement && source.ended)) {
          if (recorder.state !== 'inactive') recorder.stop()
          return
        }
        if (!(source instanceof HTMLVideoElement) || source.readyState >= 2) draw()
      }, 1000 / config.recordFps)
    },
    stop() { if (recorder.state !== 'inactive') recorder.stop() }
  }
}

/** Manage per-document sound, screenshots, recording and the optional replay
 * cache. Commands originate in the client shortcuts or settings panel. */
export function createMedia(config: ClientConfig, actions: HostActions, notify: (text: string) => void) {
  let state: Background = 'active'
  let recording: ReturnType<typeof capture> | undefined
  let replay: ReturnType<typeof capture> | undefined
  let buffer: ReturnType<typeof replayBuffer> | undefined
  let replayTimer: number | undefined
  let recordingSince = 0
  let exporting = false
  let stopped = false
  const routing = new WeakMap<HTMLMediaElement, string>()
  const volumeTimers = new WeakMap<HTMLMediaElement, number>()
  const levels = new WeakMap<HTMLMediaElement, { base: number; applied: number }>()
  const report = (error: unknown) => notify(error instanceof Error ? error.message : '媒体操作失败')

  function output(el: HTMLMediaElement) {
    const id = config.audioDevice
    if (typeof el.setSinkId === 'function' && (routing.get(el) ?? '') !== id) {
      routing.set(el, id)
      void el.setSinkId(id).catch(() => {
        if (routing.get(el) !== id) return
        void el.setSinkId('').catch(() => {})
        notify('指定输出设备不可用，已尝试使用系统默认设备')
      })
    }
    const level = levels.get(el) ?? { base: el.volume, applied: el.volume }
    if (level.applied !== el.volume) level.base = el.volume
    levels.set(el, level)
    const target = config.muted || (state === 'minimized' && config.muteMinimized) ? 0 :
      level.base * (state === 'active' ? config.volume : Math.min(config.volume, config.backgroundVolume)) / 100
    clearInterval(volumeTimers.get(el))
    if (el.volume === target) return
    if (!target) { el.volume = level.applied = 0; return }
    const start = el.volume
    let step = 0
    const timer = window.setInterval(() => {
      ++step
      el.volume = level.applied = step >= 8 ? target : start + (target - start) * step / 8
      if (step >= 8 || !el.isConnected) clearInterval(timer)
    }, 20)
    volumeTimers.set(el, timer)
  }
  function route() {
    document.querySelectorAll<HTMLMediaElement>('video,audio').forEach(output)
  }
  document.addEventListener('play', event => {
    if (event.target instanceof HTMLMediaElement) output(event.target)
  }, true)
  document.addEventListener('volumechange', event => {
    const el = event.target
    if (el instanceof HTMLMediaElement && levels.get(el)?.applied !== el.volume) output(el)
  }, true)
  navigator.mediaDevices?.addEventListener('devicechange', () => {
    document.querySelectorAll<HTMLMediaElement>('video,audio').forEach(el => routing.delete(el))
    route()
  })
  route()

  async function screenshot() {
    const canvas = document.createElement('canvas')
    let source: Surface | ImageBitmap
    if (config.screenshotMode === 'window') {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const uri: string = await actions.media('capture')
      const raw = atob(uri.slice(uri.indexOf(',') + 1))
      const data = new Uint8Array(raw.length)
      for (let i = 0; i < data.length; i++) data[i] = raw.charCodeAt(i)
      const image = await createImageBitmap(new Blob([data], { type: 'image/png' }))
      source = image
      canvas.width = image.width
      canvas.height = image.height
    } else {
      const raw = player()
      if (!raw) throw Error('请在游戏画面出现后截图')
      source = raw
      ;[canvas.width, canvas.height] = sourceSize(raw)
    }
    const ctx = canvas.getContext('2d', { alpha: false })!
    ctx.drawImage(source, 0, 0)
    if (source instanceof ImageBitmap) source.close()
    const image = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(Error('画面无法保存')), 'image/' + config.screenshotFormat, 0.95)
    })
    notify(await actions.media('shot', await encoded(image)))
  }
  async function append(channel: 'record' | 'replay', blob: Blob) {
    for (let i = 0; i < blob.size; i += MB * 2) {
      const data = await encoded(blob.slice(i, i + MB * 2))
      await actions.media(channel + ':append', data)
    }
  }
  function toggleRecording() {
    if (recording) { recording.stop(); return }
    const source = player()
    if (!source) throw Error('等待游戏视频后再开始录像')
    const handle = capture(source, config)
    let pending = Promise.resolve()
    let backlog = 0
    let failed = false
    function fail(error: unknown) {
      if (failed) return
      failed = true
      handle.stop()
      report(error)
    }
    handle.recorder.onerror = () => fail(Error('编码器无法继续录制'))
    handle.recorder.ondataavailable = ({ data }) => {
      if (!data.size || failed) return
      backlog += data.size
      if (backlog > 96 * MB) { fail(Error('磁盘写入速度不足，录像已停止')); return }
      pending = pending.then(async () => {
        if (!failed) await append('record', data)
        backlog -= data.size
      }).catch(fail)
    }
    handle.recorder.onstop = async () => {
      await pending
      try {
        const message = await actions.media('record:end')
        if (!failed) notify(message)
      } catch { if (!failed) notify('未能完成录像，请检查游戏画面和保存目录') }
      finally { recording = undefined }
    }
    handle.start()
    recording = handle
    recordingSince = performance.now()
    notify(handle.audio ? '正在录制游戏画面和声音' : '正在录制画面 · 无音轨')
  }
  function prepareReplay() {
    const source = player()
    if (replay && replay.source === source) return
    replay?.stop()
    replay = undefined
    buffer = undefined
    if (!source || !config.replaySeconds || stopped) return
    try {
      const handle = capture(source, config)
      const cache = replayBuffer(config.replaySeconds)
      let pending = Promise.resolve()
      function fail(error: unknown) {
        if (handle !== replay) return
        resetReplay(false)
        report(error)
      }
      handle.recorder.onerror = () => fail(Error('回放编码器已停止，请重新启用回放'))
      handle.recorder.ondataavailable = ({ data }) => {
        if (data.size && handle === replay) pending = pending.then(() => cache.push(data)).catch(fail)
      }
      handle.recorder.onstop = () => {
        if (handle === replay) { replay = undefined; buffer = undefined }
      }
      handle.start()
      replay = handle
      buffer = cache
    } catch (error) { resetReplay(false); report(error) }
  }
  function resetReplay(enable: boolean) {
    clearInterval(replayTimer)
    replay?.stop()
    replay = undefined
    buffer = undefined
    if (enable && !stopped && config.replaySeconds) {
      replayTimer = window.setInterval(prepareReplay, 1500)
      prepareReplay()
    }
  }
  async function saveReplay() {
    if (exporting) throw Error('正在保存上一段回放')
    if (!buffer) throw Error(config.replaySeconds ? '回放尚未就绪' : '请先在设置中开启即时回放')
    const clip = buffer.clip()
    exporting = true
    notify('正在保存回放…')
    try {
      await append('replay', clip)
      notify(await actions.media('replay:end'))
    } catch (error) {
      await actions.media('replay:end').catch(() => {})
      throw error
    } finally { exporting = false }
  }
  resetReplay(true)
  window.addEventListener('pagehide', () => {
    stopped = true
    resetReplay(false)
    recording?.stop()
  })
  window.addEventListener('pageshow', () => {
    if (stopped) { stopped = false; resetReplay(true); route() }
  })

  return {
    update(next: ClientConfig) {
      const previous = config
      config = next
      if (previous.volume !== next.volume || previous.backgroundVolume !== next.backgroundVolume ||
        previous.muteMinimized !== next.muteMinimized || previous.muted !== next.muted ||
        previous.audioDevice !== next.audioDevice) {
        route()
        void actions.media('sync-mute').catch(() => {})
      }
      if (previous.replaySeconds !== next.replaySeconds || previous.recordAudio !== next.recordAudio ||
        previous.recordFps !== next.recordFps || previous.recordMbps !== next.recordMbps) resetReplay(true)
    },
    background(next: Background) { state = next; route() },
    async devices() {
      try {
        const outputs = (await navigator.mediaDevices.enumerateDevices()).filter(d =>
          d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default')
        return outputs.map((d, index) => ({ id: d.deviceId, label: d.label || '音频输出 ' + (index + 1) }))
      } catch { return [] }
    },
    status() {
      const parts: string[] = []
      if (recording) parts.push('录制中 ' + Math.floor((performance.now() - recordingSince) / 1000) + ' 秒')
      if (config.replaySeconds) parts.push(buffer ? '回放缓存 ' + buffer.duration() + ' 秒' : '回放未就绪')
      if (exporting) parts.push('正在导出')
      return parts.join(' · ')
    },
    async command(cmd: 'shot' | 'record' | 'replay' | 'folder' | 'open-folder') {
      try {
        if (cmd === 'shot') await screenshot()
        else if (cmd === 'record') toggleRecording()
        else if (cmd === 'replay') await saveReplay()
        else {
          const result = await actions.media(cmd)
          if (result) notify(result)
        }
      } catch (error) { report(error) }
    }
  }
}
