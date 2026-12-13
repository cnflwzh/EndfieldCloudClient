import type { StreamSample } from './rtc-stats'

type Report = Record<string, unknown>
type Reporter = (this: object, data: Report, ...args: unknown[]) => unknown
type PlayerWindow = Window & { WelinkCloudGame?: { prototype?: { _handleRtcReportDataList?: Reporter } } }

/** The worker/Canvas renderer reports decoded frames through Welink, outside
 * RTCPeerConnection. Read numeric fields only, leaving missing metrics unknown. */
function readReport(data: Report): StreamSample | null {
  function number(key: string, max = Number.MAX_SAFE_INTEGER) {
    const value = data[key]
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : null
  }
  const width = number('frameWidth', 32768), height = number('frameHeight', 32768)
  const decodeFps = number('fpsReal', 1000), renderFps = number('renderFps', 1000)
  if (!width || !height || (decodeFps === null && renderFps === null)) return null
  const bandwidth = number('bandWidth')
  return {
    stream: { id: 'welink', ssrc: 0, track: '' }, codec: '播放器', decoder: '', hardware: null,
    width, height, fps: decodeFps ?? renderFps, decodeFps, renderFps,
    advancing: !!(decodeFps || renderFps), stalled: false,
    receiveFps: number('fpsReceived'), decodeMs: number('decodeTime'), rttMs: number('udpDelay'),
    mbps: bandwidth === null ? null : bandwidth * 8 / 1e6,
    lossPct: number('packetLossRate', 100), dropped: number('framesDropped'),
    nack: number('nackCount'), pli: number('pliCount'), fir: null,
    jitterMs: null, bufferMs: null, freezes: null, freezeSeconds: null, newFreezes: null,
    protocol: null, route: null, bytesDelta: 0
  }
}

/** Observe the existing per-second SDK report. No extra requests or decoders.
 * A cached last frame or a canvas element alone must never keep a session alive. */
export function observePlayerStats() {
  let wrapped: Reporter | undefined
  let latest: StreamSample | null = null
  let updated = -Infinity, progress = -Infinity
  function attach() {
    try {
      const prototype = (window as PlayerWindow).WelinkCloudGame?.prototype
      const original = prototype?._handleRtcReportDataList
      if (!prototype || typeof original !== 'function' || original === wrapped) return
      const observer: Reporter = function (data, ...args) {
        const result = original.call(this, data, ...args)
        try {
          const sample = readReport(data)
          if (sample) {
            latest = sample
            updated = performance.now()
            if (sample.advancing) progress = updated
          }
        } catch { /* A changed SDK report must not interrupt the player's own stats loop. */ }
        return result
      }
      if (Reflect.set(prototype, '_handleRtcReportDataList', observer)) wrapped = observer
    } catch { /* Optional SDK may be absent or read-only. */ }
  }
  document.addEventListener('load', attach, true)
  document.addEventListener('DOMContentLoaded', attach)
  window.addEventListener('pagehide', () => { latest = null; updated = progress = -Infinity })
  attach()
  return {
    active(now: number) {
      attach()
      return now - progress < 3500
    },
    current(now: number) {
      return now - updated < 3500 ? latest : null
    }
  }
}
