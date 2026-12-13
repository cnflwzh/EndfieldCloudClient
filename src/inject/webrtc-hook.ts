import type { ClientConfig, HostActions } from '../shared'
import { receivePreference, remoteVideoCodecs, reorderVideoPayloads } from './codec-preference'
import { createStatsWatcher, type StreamSample } from './rtc-stats'
export type { StreamSample } from './rtc-stats'

const hints = ['playoutDelayHint', 'jitterBufferTarget'] as const
type DelayHint = typeof hints[number]
type HintValues = Partial<Record<DelayHint, number | null>>
type AdjustableReceiver = RTCRtpReceiver & HintValues

/** Install once at document start. Changes to low latency apply to live receivers; codec changes take effect at negotiation. */
export function createRtc(config: ClientConfig, probe: HostActions['probeDecoder']) {
  const Native = window.RTCPeerConnection
  let latencyMode = config.latencyMode
  let adaptiveMs = 15
  let rough = 0, stable = 0, adjustedAt = 0
  const targetMs = () => latencyMode === 'auto' ? null : latencyMode === 'fast' ? 0 :
    latencyMode === 'balanced' ? 25 : adaptiveMs
  let codec = config.codec
  let preference = receivePreference(codec)
  const savedHints = new WeakMap<RTCRtpReceiver, { original: HintValues; applied: HintValues }>()
  const edited = new WeakSet<RTCRtpTransceiver>()
  const connections = new Set<WeakRef<RTCPeerConnection>>()
  const collected = new FinalizationRegistry<WeakRef<RTCPeerConnection>>(ref => { connections.delete(ref) })
  let onNegotiation: (() => void) | null = null
  let onStreamState: (() => void) | undefined

  function peers(): RTCPeerConnection[] {
    const list: RTCPeerConnection[] = []
    for (const ref of connections) {
      const peer = ref.deref()
      if (peer && peer.signalingState !== 'closed') list.push(peer)
      else connections.delete(ref)
    }
    return list
  }

  function tune(receiver: AdjustableReceiver): void {
    if (receiver.track?.kind !== 'video') return
    const delay = targetMs()
    const saved = savedHints.get(receiver)
    if (delay === null && !saved) return
    const { original, applied } = saved ?? { original: {} as HintValues, applied: {} as HintValues }
    for (const key of hints) {
      if (!(key in receiver)) continue
      try {
        if (delay !== null) {
          // Chrome's legacy playout hint is in seconds. jitterBufferTarget is in ms.
          const value = key === 'playoutDelayHint' ? delay / 1000 : delay
          if (!(key in original) || receiver[key] !== applied[key]) original[key] = receiver[key] ?? null
          if (receiver[key] !== value) receiver[key] = value
          applied[key] = receiver[key]
        } else if (key in original && receiver[key] === applied[key]) {
          // Restore what the game selected before our override, including the UA default (null).
          receiver[key] = original[key] ?? null
        }
      } catch {
        // Experimental setters can be exposed but rejected on a particular platform.
      }
    }
    if (delay !== null) savedHints.set(receiver, { original, applied })
    else savedHints.delete(receiver)
  }

  function retune() {
    for (const peer of peers()) peer.getReceivers()
  }

  function adapt(sample: StreamSample | null) {
    if (latencyMode !== 'adaptive') return
    if (!sample || sample.stalled) { rough = stable = 0; return }
    const unstable = (sample.jitterMs ?? 0) >= 15 || (sample.lossPct ?? 0) >= 1 || !!sample.newFreezes
    rough = unstable ? rough + 1 : 0
    stable = !unstable && sample.advancing && sample.jitterMs !== null && sample.jitterMs < 8 ? stable + 1 : 0
    const now = performance.now()
    if (now - adjustedAt < 5000) return
    // Back off quickly under sustained pressure, reclaim latency conservatively.
    const next = rough >= 3 ? Math.min(80, adaptiveMs + 10) : stable >= 15 ? Math.max(0, adaptiveMs - 5) : adaptiveMs
    if (next === adaptiveMs) return
    adaptiveMs = next
    adjustedAt = now
    rough = stable = 0
    retune()
  }

  function applyPreference(tx: RTCRtpTransceiver): boolean {
    if (tx.receiver.track.kind !== 'video') return true
    if (!preference && !edited.has(tx)) return true
    try {
      tx.setCodecPreferences(preference?.codecs ?? [])
      if (preference) edited.add(tx)
      else edited.delete(tx)
      return true
    } catch {
      return false
    }
  }

  function prepare(peer: RTCPeerConnection): string | null {
    preference = receivePreference(codec)
    let fallback = typeof window.RTCRtpTransceiver?.prototype.setCodecPreferences !== 'function'
    for (const tx of peer.getTransceivers()) {
      if (!applyPreference(tx)) fallback = true
    }
    return fallback ? preference?.name ?? null : null
  }

  function rewrite(description: RTCSessionDescriptionInit, name: string): RTCSessionDescriptionInit {
    if (!description.sdp) return description
    const sdp = reorderVideoPayloads(description.sdp, name)
    if (sdp === description.sdp) return description
    const init = { type: description.type, sdp }
    return description instanceof RTCSessionDescription ? new RTCSessionDescription(init) : init
  }

  function instrument(peer: RTCPeerConnection) {
    const ref = new WeakRef(peer)
    connections.add(ref)
    collected.register(peer, ref, ref)
    peer.addEventListener('signalingstatechange', () => onNegotiation?.())
    peer.addEventListener('connectionstatechange', () => { onNegotiation?.(); onStreamState?.() })
    peer.addEventListener('track', event => {
      tune(event.receiver)
      if (event.track.kind !== 'video') return
      for (const name of ['mute', 'unmute', 'ended']) event.track.addEventListener(name, () => onStreamState?.())
      onStreamState?.()
    })
    peer.getReceivers = new Proxy(peer.getReceivers, {
      apply(target, self, args) {
        const receivers = Reflect.apply(target, self, args)
        for (const receiver of receivers) tune(receiver)
        return receivers
      }
    })
    peer.close = new Proxy(peer.close, {
      apply(target, self, args) {
        const result = Reflect.apply(target, self, args)
        if (self === peer) {
          collected.unregister(ref)
          connections.delete(ref)
          onStreamState?.()
        }
        return result
      }
    })
    peer.addTransceiver = new Proxy(peer.addTransceiver, {
      apply(target, self, args) {
        const tx = Reflect.apply(target, self, args)
        applyPreference(tx)
        return tx
      }
    })
    for (const method of ['createOffer', 'createAnswer'] as const) {
      peer[method] = new Proxy(peer[method], {
        apply(target, self: RTCPeerConnection, args) {
          const fallback = prepare(self)
          if (fallback && typeof args[0] === 'function') {
            const success = args[0]
            args[0] = (description: RTCSessionDescriptionInit) => success(rewrite(description, fallback))
          }
          const result = Reflect.apply(target, self, args)
          return fallback && typeof args[0] !== 'function'
            ? result.then((desc: RTCSessionDescriptionInit) => rewrite(desc, fallback)) : result
        }
      })
    }
    peer.setLocalDescription = new Proxy(peer.setLocalDescription, {
      apply(target, self: RTCPeerConnection, args) {
        // The native implicit offer/answer does not call the public JS create* methods.
        if (!args[0]?.type && !args[0]?.sdp) {
          const fallback = prepare(self)
          if (fallback) {
            const offer = ['stable', 'have-local-offer', 'have-remote-pranswer'].includes(self.signalingState)
            const implicit = offer ? self.createOffer() : self.createAnswer()
            return implicit.then(desc => Reflect.apply(target, self, [desc]))
          }
        }
        return Reflect.apply(target, self, args)
      }
    })
  }

  if (typeof Native === 'function') {
    const wrapped = new Proxy(Native, {
      construct(target, args, newTarget) {
        const pc = Reflect.construct(target, args, newTarget) as RTCPeerConnection
        instrument(pc)
        return pc
      }
    })
    window.RTCPeerConnection = wrapped
    const legacy = window as Window & { webkitRTCPeerConnection?: typeof Native }
    if (legacy.webkitRTCPeerConnection === Native) legacy.webkitRTCPeerConnection = wrapped
    const descriptor = Object.getOwnPropertyDescriptor(Native.prototype, 'constructor')
    if (descriptor?.configurable && descriptor.value === Native) {
      Object.defineProperty(Native.prototype, 'constructor', { ...descriptor, value: wrapped })
    }
  }

  return {
    // Sample only at a keep-alive tick, without leaving the HUD sampler running.
    async videoProgressing(): Promise<boolean> {
      const active = peers().filter(peer => peer.connectionState === 'connected')
      if (!active.length) return false
      const progress = await Promise.all(active.map(async peer => {
        try {
          const before = await peer.getStats()
          await new Promise(resolve => window.setTimeout(resolve, 500))
          const after = await peer.getStats()
          let advancing = false
          after.forEach(row => {
            if (row.type !== 'inbound-rtp' || row.kind !== 'video') return
            const last = before.get(row.id)
            if (last && last.ssrc === row.ssrc && row.framesDecoded > last.framesDecoded) advancing = true
          })
          return advancing && peer.connectionState === 'connected'
        } catch { return false }
      }))
      return progress.some(Boolean)
    },
    receivingVideo(): boolean {
      return peers().some(peer => peer.connectionState === 'connected' && peer.getTransceivers().some(tx =>
        (tx.currentDirection === 'recvonly' || tx.currentDirection === 'sendrecv') &&
        tx.receiver.track.kind === 'video' && tx.receiver.track.readyState === 'live' && !tx.receiver.track.muted))
    },
    update(next: ClientConfig): void {
      if (codec !== next.codec) {
        codec = next.codec
        preference = receivePreference(codec)
      }
      if (latencyMode === next.latencyMode) return
      latencyMode = next.latencyMode
      adaptiveMs = 15
      rough = stable = adjustedAt = 0
      retune()
    },
    adapt, targetMs,
    onStreamState(listener: () => void) { onStreamState = listener },
    interrupted() {
      return peers().some(peer => peer.getTransceivers().some(tx => {
        const track = tx.receiver.track
        if (track.kind !== 'video') return false
        if (peer.connectionState === 'disconnected' || peer.connectionState === 'failed') return true
        return peer.connectionState === 'connected' && track.readyState === 'live' && track.muted &&
          (tx.currentDirection === 'recvonly' || tx.currentDirection === 'sendrecv')
      }))
    },
    onNegotiation(listener: (() => void) | null) { onNegotiation = listener },
    codecStatus() {
      const local = (window.RTCRtpReceiver?.getCapabilities?.('video')?.codecs ?? [])
        .map(c => c.mimeType.split('/')[1]?.toUpperCase())
      const ordered = peers().reverse().sort((a, b) => Number(b.connectionState === 'connected') - Number(a.connectionState === 'connected'))
      for (const peer of ordered) {
        const remote = peer.currentRemoteDescription
        if (!remote?.sdp) continue
        for (const tx of peer.getTransceivers()) {
          if (tx.receiver.track.kind !== 'video' || !['recvonly', 'sendrecv'].includes(tx.currentDirection ?? '')) continue
          const offered = remoteVideoCodecs(remote.sdp, tx.mid)
          if (offered.length) return { local, offered }
        }
      }
      return { local, offered: [] as string[] }
    },
    watch: createStatsWatcher(peers, probe)
  }
}
