import type { DecoderInfo, DecoderStream, HostActions } from '../shared'

/** A snapshot of the most active incoming video stream. Unknown and first-interval values are null. */
export interface StreamSample {
  stalled: boolean
  advancing: boolean
  codec: string
  decoder: string
  hardware: boolean | null
  stream: DecoderStream
  width: number | null
  height: number | null
  fps: number | null
  mbps: number | null
  decodeMs: number | null
  bufferMs: number | null
  rttMs: number | null
  lossPct: number | null
  jitterMs: number | null
  receiveFps: number | null
  decodeFps: number | null
  renderFps: number | null
  dropped: number | null
  freezes: number | null
  freezeSeconds: number | null
  newFreezes: number | null
  nack: number | null
  pli: number | null
  fir: number | null
  protocol: 'UDP' | 'TCP' | null
  route: 'direct' | 'relay' | null
  /** Combined transport payload for the sampling interval, excluding IP headers. */
  bytesDelta: number
}

type Inbound = RTCInboundRtpStreamStats & {
  decoderImplementation?: string
  powerEfficientDecoder?: boolean
}

function delta(now?: number, before?: number): number | null {
  if (now == null || before == null || now < before) return null
  return now - before
}

function ratio(total: number | null, count: number | null, scale: number): number | null {
  return total != null && count != null && count > 0 ? (total / count) * scale : null
}

function hardwareDecoder(name: string, efficient?: boolean | null): boolean | null {
  if (/ffmpeg|libvpx|openh264|dav1d|libgav1|libaom|vpxvideodecoder|aomvideodecoder/i.test(name)) return false
  if (/d3d11|d3d12|videotoolbox|va-?api|v4l2|dxva|nvdec/i.test(name)) return true
  // Chromium maps this field to the active decoder's hardware acceleration flag.
  return efficient ?? null
}

function connectionStats(report: RTCStatsReport, stream: Inbound): Pick<StreamSample, 'rttMs' | 'protocol' | 'route'> {
  const transport = stream.transportId && report.get(stream.transportId)
  let pair = transport?.selectedCandidatePairId && report.get(transport.selectedCandidatePairId)
  if (!pair) {
    const candidates: RTCIceCandidatePairStats[] = []
    report.forEach(row => {
      if (row.type !== 'candidate-pair' || row.state !== 'succeeded' || !row.nominated) return
      if (!stream.transportId || stream.transportId === row.transportId) candidates.push(row)
    })
    if (candidates.length === 1) pair = candidates[0]
  }
  const local = pair && report.get(pair.localCandidateId)
  const remote = pair && report.get(pair.remoteCandidateId)
  // Expose only transport categories. Candidate addresses, IDs and URLs stay here.
  return {
    rttMs: typeof pair?.currentRoundTripTime === 'number' ? pair.currentRoundTripTime * 1000 : null,
    protocol: local?.protocol === 'udp' ? 'UDP' : local?.protocol === 'tcp' ? 'TCP' : null,
    route: local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay'
      : local?.candidateType && remote?.candidateType ? 'direct' : null
  }
}

function measure(report: RTCStatsReport, current: Inbound, previous?: Inbound): StreamSample {
  const elapsed = delta(current.timestamp, previous?.timestamp)
  const frames = delta(current.framesDecoded, previous?.framesDecoded)
  const received = delta(current.packetsReceived, previous?.packetsReceived)
  // Late packets may decrease cumulative loss. They do not imply negative interval loss.
  const lost = current.packetsLost != null && previous?.packetsLost != null
    ? Math.max(0, current.packetsLost - previous.packetsLost) : null
  const codec = current.codecId && report.get(current.codecId)
  return {
    stalled: false,
    advancing: frames != null ? frames > 0 : (delta(current.bytesReceived, previous?.bytesReceived) ?? 0) > 0,
    codec: codec?.mimeType?.split('/')[1]?.toUpperCase() ?? '—',
    decoder: current.decoderImplementation || '',
    hardware: hardwareDecoder(current.decoderImplementation ?? '', current.powerEfficientDecoder),
    stream: { id: current.id, ssrc: current.ssrc, track: current.trackIdentifier ?? '' },
    width: current.frameWidth ?? null,
    height: current.frameHeight ?? null,
    fps: current.framesPerSecond ?? ratio(frames, elapsed, 1000),
    mbps: ratio(delta(current.bytesReceived, previous?.bytesReceived), elapsed, 0.008),
    decodeMs: ratio(delta(current.totalDecodeTime, previous?.totalDecodeTime), frames, 1000),
    bufferMs: ratio(delta(current.jitterBufferDelay, previous?.jitterBufferDelay),
      delta(current.jitterBufferEmittedCount, previous?.jitterBufferEmittedCount), 1000),
    ...connectionStats(report, current),
    jitterMs: current.jitter == null ? null : current.jitter * 1000,
    receiveFps: ratio(delta(current.framesReceived, previous?.framesReceived), elapsed, 1000),
    decodeFps: ratio(frames, elapsed, 1000),
    renderFps: ratio(delta(current.framesRendered, previous?.framesRendered), elapsed, 1000),
    dropped: current.framesDropped ?? null,
    freezes: current.freezeCount ?? null,
    freezeSeconds: current.totalFreezesDuration ?? null,
    newFreezes: delta(current.freezeCount, previous?.freezeCount),
    nack: current.nackCount ?? null,
    pli: current.pliCount ?? null,
    fir: current.firCount ?? null,
    bytesDelta: 0,
    lossPct: ratio(lost, received != null && lost != null ? received + lost : null, 100)
  }
}

function selectStream(samples: StreamSample[]): StreamSample | null {
  // Prefer progressing frames over an old high-resolution layer or a stalled decoder.
  const rank = (s: StreamSample) => (s.advancing ? 2e12 : s.stalled ? 0 : 1e12) + (s.width ?? 0) * (s.height ?? 0)
  return samples.reduce<StreamSample | null>((best, s) => !best || rank(s) > rank(best) ? s : best, null)
}

export type StatsListener = (sample: StreamSample | null) => void

// Count each transport once, even when audio, video and data are bundled on it.
// When Chromium omits transport counters, estimate using the non-remote RTP rows.
function byteCounter() {
  const history = new WeakMap<RTCPeerConnection, Map<string, number>>()
  return (pc: RTCPeerConnection, report: RTCStatsReport) => {
    const transports = new Map<string, number>(), rtp = new Map<string, number>()
    report.forEach(row => {
      const counters = row.type === 'transport' ? transports :
        row.type === 'inbound-rtp' || row.type === 'outbound-rtp' ? rtp : null
      if (!counters) return
      if (typeof row.bytesSent === 'number') counters.set(row.id + '/tx', row.bytesSent)
      if (typeof row.bytesReceived === 'number') counters.set(row.id + '/rx', row.bytesReceived)
    })
    const now = transports.size ? transports : rtp
    const previous = history.get(pc)
    history.set(pc, now)
    let total = 0
    for (const [id, bytes] of now) total += delta(bytes, previous?.get(id)) ?? 0
    return total
  }
}

/** Start/restart one sampler for the current HUD listener. Passing null stops it and discards baselines. */
export function createStatsWatcher(peers: () => RTCPeerConnection[], probe: HostActions['probeDecoder']) {
  let timer: number | undefined
  let generation = 0
  let probing = false
  return (listener: StatsListener | null, diagnostics = true, intervalMs = 1000): void => {
    window.clearInterval(timer)
    timer = undefined
    const token = ++generation
    if (probing) { probing = false; void probe(null).catch(() => {}) }
    if (!listener) return
    let cached: { key: string; nextProbe: number; info: DecoderInfo | null } | undefined
    function annotate(sample: StreamSample) {
      if (sample.hardware !== null) return
      const key = JSON.stringify([sample.stream, sample.codec])
      if (cached?.key !== key) cached = { key, nextProbe: 0, info: null }
      const entry = cached
      if (entry.info) {
        sample.decoder = entry.info.implementation
        sample.hardware = hardwareDecoder(sample.decoder, entry.info.efficient)
      }
      // Avoid opening Chromium's diagnostics for a transient track that
      // disappears while WebRTC Internals is still loading its peer list.
      if (!sample.advancing || probing || Date.now() < entry.nextProbe) return
      probing = true
      void probe(sample.stream).then(info => { entry.info = info }, () => { entry.info = null }).finally(() => {
        if (generation !== token) return
        entry.nextProbe = Date.now() + (entry.info ? 60000 : 20000)
        probing = false
      })
    }
    const history = new WeakMap<RTCPeerConnection, Map<string, { row: Inbound; lastProgress: number }>>()
    const countBytes = byteCounter()
    let busy = false
    const collect = async () => {
      if (busy || token !== generation) return
      busy = true
      try {
        let bytes = 0
        const perPeer = await Promise.all(peers().map(async pc => {
          const streams: StreamSample[] = []
          try {
            const report = await pc.getStats()
            if (token !== generation) return streams
            bytes += countBytes(pc, report)
            const previous = history.get(pc)
            const next = new Map<string, { row: Inbound; lastProgress: number }>()
            const now = performance.now()
            report.forEach(row => {
              if (row.type !== 'inbound-rtp' || (row.kind ?? row.mediaType) !== 'video') return
              const stream: Inbound = row
              const prior = previous?.get(stream.id)
              const last = prior && prior.row.ssrc === stream.ssrc ? prior.row : undefined
              const sample = measure(report, stream, last && last.timestamp < stream.timestamp ? last : undefined)
              const lastProgress = !prior || !last || sample.advancing ? now : prior.lastProgress
              sample.stalled = now - lastProgress >= 3000
              streams.push(sample)
              next.set(stream.id, { row: stream, lastProgress })
            })
            history.set(pc, next)
          } catch {
            // A peer can close during getStats; other peers still carry valid reports.
            history.delete(pc)
          }
          return streams
        }))
        if (token === generation) {
          const active = selectStream(perPeer.flat())
          if (active) {
            active.bytesDelta = bytes
            if (diagnostics && !active.stalled) annotate(active)
          }
          listener(active)
        }
      } finally {
        busy = false
      }
    }
    void collect()
    timer = window.setInterval(() => { void collect() }, intervalMs)
  }
}
