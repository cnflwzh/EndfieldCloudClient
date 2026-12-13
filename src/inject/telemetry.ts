import { observePlayerStats } from './player-stats'
import type { ClientConfig, HostActions } from '../shared'
import type { createRtc, StreamSample } from './webrtc-hook'

type Metric = number | null
type Point = {
  at: number
  rtt: Metric
  fps: Metric
  jitter: Metric
  loss: Metric
  mbps: Metric
  decode: Metric
  buffer: Metric
  stalled: boolean
}

function metric(value: Metric, digits = 0) {
  return value != null && Number.isFinite(value) ? value.toFixed(digits) : '—'
}

function uptime(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
}

function distribution(points: Point[]) {
  const times = points.map(p => p.rtt).filter((n): n is number => n !== null).sort((a, b) => a - b)
  const rank = (p: number) => times[Math.ceil(times.length * p) - 1] ?? null
  return { median: rank(.5), p95: rank(.95), p99: rank(.99) }
}

// Compare several successive intervals. These are hints, not a measurement of input latency.
function diagnosis(sample: StreamSample, recent: Point[], foreground: boolean) {
  if (sample.stalled) return '视频停滞，等待新帧'
  const last = recent.slice(-4)
  if (last.filter(p => (p.loss ?? 0) >= 1).length >= 2) return '持续丢包，建议检查网络'
  const baseline = distribution(recent).median
  if (last.filter(p => (p.jitter ?? 0) > 20 || (p.rtt ?? 0) > Math.max(90, (baseline ?? 0) + 40)).length >= 2)
    return '网络延迟波动'
  const { receiveFps, decodeFps, renderFps } = sample
  if (receiveFps != null && decodeFps != null && receiveFps - decodeFps > 8 && (sample.decodeMs ?? 0) > 1000 / receiveFps)
    return '解码可能受限，建议更换编码'
  if (foreground && decodeFps != null && renderFps != null && decodeFps - renderFps > 10)
    return '显示帧率偏低，建议降低画质增强'
  if (last.length === 4 && last.every(p => (p.buffer ?? 0) > 60)) return '接收缓冲偏高'
  if (sample.newFreezes) return '检测到画面冻结'
  return ''
}

function graph(points: Point[], seconds: number, now: number) {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 96
  canvas.style.cssText = 'display:block;width:100%;height:48px'
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.scale(2, 2)
  ctx.font = '10px monospace'
  for (const key of ['rtt', 'fps'] as const) {
    const rtt = key === 'rtt'
    const top = rtt ? 1 : 25
    const max = Math.max(rtt ? 50 : 60, ...points.map(p => p[key] ?? 0))
    ctx.fillStyle = '#ffffff10'
    ctx.fillRect(62, top, 258, 21)
    ctx.strokeStyle = ctx.fillStyle = rtt ? '#ffdb73' : '#7de6ca'
    ctx.fillText((rtt ? 'RTT ' : 'FPS ') + Math.ceil(max), 0, top + 14)
    ctx.beginPath()
    let prior = 0
    for (const p of points) {
      const value = p[key]
      if (value === null) { prior = 0; continue }
      const x = 320 - 258 * (now - p.at) / (seconds * 1000)
      const y = top + 20 - 19 * value / max
      if (prior && p.at - prior < 4500) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
      prior = p.at
    }
    ctx.stroke()
  }
  return canvas
}

function formatBytes(bytes: number) {
  return bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : (bytes / 1e6).toFixed(1) + ' MB'
}

function counters() {
  return { bytes: 0, freezes: 0, fps: 0, fpsCount: 0, rtt: 0, rttCount: 0 }
}

function accumulate(totals: ReturnType<typeof counters>, sample: StreamSample) {
  totals.bytes += sample.bytesDelta
  totals.freezes += sample.newFreezes ?? 0
  if (sample.fps !== null) { totals.fps += sample.fps; totals.fpsCount++ }
  if (sample.rttMs !== null) { totals.rtt += sample.rttMs; totals.rttCount++ }
}

/**
 * Share one WebRTC sampler between the HUD, diagnostics, history and receiver control.
 * Without consumers, track and connection events still drive immersive mode and reminders.
 * Only aggregate interval counters leave this document, and only when history is enabled.
 */
export function createTelemetry(config: ClientConfig, rtc: ReturnType<typeof createRtc>, hud: HTMLElement,
  notify: (text: string) => void, onStream: (live: boolean) => void, graphics: () => string, actions: HostActions) {
  const sdk = observePlayerStats()
  let settings = config
  let panelOpen = false, eco = false, live = false, suspended = false
  let sampling = ''
  let lastProgress = -Infinity
  let playerFrames: { video: HTMLVideoElement; frames: number; at: number; fps: number | null } | undefined

  // The official video can play before the SDK exposes a usable peer. Count
  // presented frames, not the presence of a video/canvas or a cached size.
  function observePlayer(now: number) {
    const official = document.getElementById('WelinkGameVideo')
    const playing = (v: HTMLVideoElement) => !v.paused && !v.ended && v.videoWidth > 0 &&
      v.videoHeight > 0 && v.readyState >= 2
    const video = official instanceof HTMLVideoElement && playing(official) ? official :
      [...document.querySelectorAll('video')].find(v => playing(v) && v.srcObject instanceof MediaStream &&
        v.srcObject.getVideoTracks().some(t => t.readyState === 'live' && t.getSettings().deviceId === undefined))
    if (!video) {
      playerFrames = undefined
      return
    }
    const previous = playerFrames
    if (previous?.video === video && now - previous.at < 400) return
    const quality = video.getVideoPlaybackQuality()
    const frames = quality.totalVideoFrames - quality.droppedVideoFrames
    const fps = previous?.video === video && frames >= previous.frames
      ? (frames - previous.frames) * 1000 / (now - previous.at) : null
    playerFrames = { video, frames, at: now, fps }
    if (fps !== null && fps > 0) lastProgress = now
  }
  function playerSummary() {
    if (!playerFrames || playerFrames.fps === null) return ''
    const { video, fps } = playerFrames
    return '播放 ' + video.videoWidth + '×' + video.videoHeight + ' · ' + metric(fps) + ' FPS'
  }
  let sample: StreamSample | null = null
  let points: Point[] = []
  let issue = '', alertAt = -Infinity
  let elapsed = 0, breakAt = 0, historyMs = 0
  let quotaStart = 0
  const reminders = new Set<number>()
  let updated = performance.now()
  let pending = counters()
  const totals = counters()
  let outages = 0, offlineAt = 0, warned = false, disturbedAt = 0
  let playback: { video: HTMLVideoElement; frames: number; at: number } | undefined

  function account(now: number) {
    if (live && !suspended) {
      const span = Math.min(10000, now - updated)
      elapsed += span
      if (settings.historyEnabled) historyMs += span
    }
    updated = now
  }
  function remainingMinutes() {
    return Math.max(0, Math.ceil(settings.quotaMinutes - (elapsed - quotaStart) / 60000))
  }
  function flush() {
    const seconds = Math.floor(historyMs / 1000)
    if (!seconds || !settings.historyEnabled) return
    actions.history(seconds, pending.bytes, pending.fpsCount ? pending.fps / pending.fpsCount : -1,
      pending.rttCount ? pending.rtt / pending.rttCount : -1, pending.freezes)
    historyMs -= seconds * 1000
    pending = counters()
  }
  function currentPoints(now: number) {
    return points.filter(p => now - p.at <= settings.hudSeconds * 1000)
  }
  function link(s: StreamSample) {
    const path = s.route === 'direct' ? '直连' : s.route === 'relay' ? '中继' : '路径未知'
    return (s.protocol ?? '—') + ' · ' + path
  }
  function frameRate(s: StreamSample) {
    return '接收 ' + metric(s.receiveFps) + '  解码 ' + metric(s.decodeFps) + '  显示 ' + metric(s.renderFps) + ' FPS'
  }
  function latency(s: StreamSample, recent: Point[]) {
    const { p95, p99 } = distribution(recent)
    return 'RTT ' + metric(s.rttMs) + ' ms  P95 ' + metric(p95) + '  P99 ' + metric(p99) + '  抖动 ' + metric(s.jitterMs, 1) + ' ms'
  }
  function health(s: StreamSample) {
    return '丢帧 ' + metric(s.dropped) + '  冻结 ' + metric(s.freezes) + ' 次 / ' + metric(s.freezeSeconds, 1) + ' s'
  }
  function render() {
    if (!settings.showHud) return
    const pro = settings.hudMode === 'pro'
    const corner = settings.hudCorner
    hud.dataset.mode = settings.hudMode
    hud.style.cssText = [
      'inset:auto', (corner.startsWith('t') ? 'top' : 'bottom') + ':6px',
      (corner.endsWith('l') ? 'left' : 'right') + ':6px',
      'opacity:' + settings.hudOpacity / 100, 'font-size:' + settings.hudFont + 'px',
      'line-height:1.55', 'max-width:calc(100vw - 12px)', 'max-height:calc(100vh - 12px)',
    ].join(';')
    hud.replaceChildren()
    function field(text: string, tone = '') {
      const span = document.createElement('span')
      span.className = tone
      span.textContent = text
      hud.append(span)
    }
    const s = sample
    if (!live) { field(offlineAt ? '串流已中断 · 等待恢复' : '等待视频流…'); return }
    if (!s) {
      const local = playerSummary()
      field(local || '正在采样…')
      if (local && settings.hudMode !== 'compact') field('暂无 WebRTC 统计')
      return
    }
    if (issue) field(issue, 'warn')
    if (s.stalled && !pro) return
    const rate = metric(s.mbps, 1) + ' Mbps'
    if (settings.hudMode === 'compact') {
      field(metric(s.fps) + ' FPS')
      field(metric(s.rttMs) + ' ms')
      field(rate)
      return
    }
    const hardware = s.hardware === null ? '硬解未知' : s.hardware ? 'HW 硬解' : 'SW 软解'
    const decode = '解码 ' + metric(s.decodeMs, 1) + ' ms'
    const buffer = '缓冲 ' + metric(s.bufferMs, 1) + ' ms'
    const loss = '丢包 ' + metric(s.lossPct, 1) + '%'
    const dimensions = '实收 ' + metric(s.width) + '×' + metric(s.height)
    if (s.stream.id === 'welink') field('播放器统计')
    else field(s.codec + '  ' + hardware + (s.decoder ? ' · ' + s.decoder : ''), s.hardware === false ? 'warn' : '')
    field(dimensions + ' @ ' + metric(s.fps) + 'fps')
    if (!pro) {
      field(rate)
      field('RTT ' + metric(s.rttMs) + ' ms')
      field(decode, (s.decodeMs ?? 0) > 16.7 ? 'bad' : '')
      if (s.bufferMs !== null || s.stream.id !== 'welink') field(buffer)
      field(loss)
      return
    }
    const now = performance.now(), recent = currentPoints(now)
    const effect = graphics()
    if (effect) field(effect)
    field(frameRate(s))
    field(link(s) + '  ' + rate + '  ' + loss)
    field(latency(s, recent))
    field(decode + '  ' + buffer + '  目标 ' + (rtc.targetMs() === null ? '网页' : rtc.targetMs() + ' ms'))
    field(health(s))
    field('NACK ' + metric(s.nack) + '  PLI ' + metric(s.pli) + '  FIR ' + metric(s.fir))
    field(uptime(elapsed) + '  采样流量 ' + formatBytes(totals.bytes) + '  近 ' + settings.hudSeconds + ' s')
    hud.append(graph(recent, settings.hudSeconds, now))
  }
  function displayed(s: StreamSample, now: number) {
    if (s.renderFps !== null || s.stream.id === 'welink') return
    const video = Array.from(document.querySelectorAll('video')).find(v => v.srcObject instanceof MediaStream &&
      v.srcObject.getVideoTracks().some(track => track.id === s.stream.track))
    if (!video || video.paused) { playback = undefined; return }
    const quality = video.getVideoPlaybackQuality()
    const frames = quality.totalVideoFrames - quality.droppedVideoFrames
    if (playback?.video === video && frames >= playback.frames && now > playback.at)
      s.renderFps = 1000 * (frames - playback.frames) / (now - playback.at)
    playback = { video, frames, at: now }
  }
  function receive(next: StreamSample | null) {
    const now = performance.now()
    if (next?.advancing) lastProgress = now
    checkStream()
    rtc.adapt(live ? next : null)
    const report = sdk.current(now)
    if (!next || (next.stalled && report?.advancing)) next = report
    sample = live ? next : null
    if (next && live) {
      displayed(next, now)
      accumulate(totals, next)
      if (settings.historyEnabled) accumulate(pending, next)
      points.push({ at: now, rtt: next.rttMs, fps: next.fps, jitter: next.jitterMs, loss: next.lossPct,
        mbps: next.mbps, decode: next.decodeMs, buffer: next.bufferMs, stalled: next.stalled })
      while (points.length > 302 || (points[0] && now - points[0].at > 300000)) points.shift()
      const cause = diagnosis(next, points.slice(-60), document.hasFocus())
      if (settings.hudAlerts && cause && now - alertAt > 20000) {
        notify(cause + (next.stalled ? '，可从设置手动重连' : ''))
        alertAt = now
      }
      issue = cause
    } else issue = ''
    if (historyMs >= 15000) flush()
    render()
  }
  function subscribe() {
    // Never gate discovery on receivingVideo(): getStats can be the only
    // evidence of inbound video when the SDK renders into a canvas.
    const active = !suspended && (settings.showHud || panelOpen || settings.hudAlerts ||
      settings.historyEnabled || settings.latencyMode === 'adaptive')
    const probe = !eco && (settings.showHud && settings.hudMode !== 'compact' || panelOpen)
    const interval = eco ? 3000 : 1000
    const key = active ? [probe, interval].join('/') : ''
    if (key === sampling) return
    sampling = key
    playback = undefined
    if (!active) { sample = null; issue = '' }
    rtc.watch(active ? receive : null, probe, interval)
  }
  function checkStream() {
    const now = performance.now()
    account(now)
    if (!suspended) observePlayer(now)
    const recentFrames = now - lastProgress < (eco ? 6500 : 3500)
    const connected = !suspended && (sdk.active(now) || recentFrames || rtc.receivingVideo())
    // A short mute or ICE recovery should not collapse the game window, end
    // the local session and discard all sampler baselines.
    if (live && !connected && !suspended && rtc.interrupted()) {
      disturbedAt ||= now
      if (now - disturbedAt < 3000) return
    }
    if (connected !== live) {
      live = connected
      if (!connected) {
        sample = null
        issue = ''
        offlineAt = disturbedAt || now
        flush()
      } else {
        if (warned) notify('视频流已恢复')
        warned = false
        offlineAt = 0
      }
      render()
      onStream(live)
    }
    disturbedAt = 0
    if (!suspended && offlineAt && now - offlineAt > 3000 && !warned && rtc.interrupted()) {
      warned = true
      outages++
      notify('串流连接中断，正在等待恢复。可从设置手动重连')
    }
    if (!live) return
    const interval = settings.breakMinutes * 60000
    if (interval > 0 && elapsed - breakAt >= interval) {
      breakAt = elapsed
      notify('本次串流已持续 ' + Math.floor(elapsed / 60000) + ' 分钟，记得休息一下')
    }
    if (settings.quotaMinutes) {
      const remaining = remainingMinutes()
      const due = [0, 5, 10, 30].filter(mark => mark < settings.quotaMinutes && remaining <= mark)
      if (due.some(mark => !reminders.has(mark))) {
        for (const mark of due) reminders.add(mark)
        notify(remaining ? '本地计时还剩约 ' + remaining + ' 分钟，余额以官网为准' : '本地计时已结束，请确认官方剩余时长')
      }
    }
  }
  rtc.onStreamState(() => queueMicrotask(checkStream))
  // A connection may close without a final track event. This fallback never polls getStats.
  window.setInterval(checkStream, 2000)
  window.addEventListener('pagehide', () => {
    account(performance.now())
    suspended = true
    lastProgress = -Infinity
    playerFrames = undefined
    checkStream()
    subscribe()
  })
  window.addEventListener('pageshow', () => { suspended = false; updated = performance.now(); checkStream(); subscribe() })
  queueMicrotask(() => { checkStream(); subscribe(); render() })
  return {
    update(next: ClientConfig) {
      account(performance.now())
      if (next.historyEnabled !== settings.historyEnabled) { historyMs = 0; pending = counters() }
      if (next.breakMinutes !== settings.breakMinutes) breakAt = elapsed
      if (next.quotaMinutes !== settings.quotaMinutes) { quotaStart = elapsed; reminders.clear() }
      settings = next
      subscribe()
      render()
    },
    background(enabled: boolean) { eco = enabled; subscribe() },
    panel(open: boolean) { panelOpen = open; subscribe() },
    summary() {
      const s = sample
      const lines = [(live ? issue || '串流中' : offlineAt ? '视频已停止' : '等待串流') + ' · ' + uptime(elapsed) +
        ' · 采样流量 ' + formatBytes(totals.bytes) + ' · 中断 ' + outages + ' 次']
      if (live && !s && playerSummary()) lines.push(playerSummary() + ' · 暂无 WebRTC 统计')
      if (s) lines.push(link(s) + ' · ' + frameRate(s), latency(s, currentPoints(performance.now())), health(s))
      if (settings.quotaMinutes) lines.push('本页倒计时剩余约 ' + remainingMinutes() + ' 分钟 · 余额以官网为准')
      if (totals.fpsCount || totals.rttCount) lines.push('采样平均 ' +
        metric(totals.fpsCount ? totals.fps / totals.fpsCount : null, 1) + ' FPS · RTT ' +
        metric(totals.rttCount ? totals.rtt / totals.rttCount : null) + ' ms')
      return lines.join('\n')
    },
    report() {
      const now = performance.now()
      return {
        live, elapsedSeconds: Math.floor(elapsed / 1000), interruptions: outages,
        bytes: totals.bytes, freezes: totals.freezes, targetMs: rtc.targetMs(),
        udp: sample?.protocol ? sample.protocol === 'UDP' : null,
        relayed: sample?.route ? sample.route === 'relay' : null,
        hardware: sample?.hardware ?? null, width: sample?.width ?? null, height: sample?.height ?? null,
        samples: points.filter(p => now - p.at <= 60000).map(({ at, ...row }) => ({ ...row, agoMs: Math.round(now - at) }))
      }
    }
  }
}
