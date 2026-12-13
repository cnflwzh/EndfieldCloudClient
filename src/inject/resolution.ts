import { resolutionSize } from '../shared'

type SetResolution = (this: object, width: number, height: number, ...extra: unknown[]) => unknown
type PlayerWindow = Window & { WelinkCloudGame?: { prototype: { setGameResolution?: SetResolution } } }

/** Override only the official player's outgoing size request. Layout, mouse coordinates and received frames stay native. */
export function createResolution(initial: string) {
  let preference = initial
  let wrapped: SetResolution | undefined
  let last: { player: WeakRef<object>; method: SetResolution; width: number; height: number } | undefined
  let status = ''
  let revision = 0
  let timer: number | undefined
  let displayed = ''
  function refresh() {
    if (!observer) return
    let server = ''
    try {
      const value = (last?.player.deref() as { lastServerResolutionRatio?: unknown } | undefined)?.lastServerResolutionRatio
      if (typeof value === 'string' && resolutionSize(value)) server = value.replace('x', '×')
    } catch { /* Optional SDK diagnostic. Never interfere with playback. */ }
    const text = (status || (preference === 'auto' ? '跟随网页自动选择分辨率。' : '已保存，等待兼容的云游戏播放器。')) +
      ' 服务端最近回报 ' + (server || '未知') + '。实际收流请查看 HUD。'
    if (displayed !== text) observer(text)
    displayed = text
  }
  let observer: ((value: string) => void) | null = null
  function report(text: string) {
    status = text
    refresh()
  }
  function send(method: SetResolution, player: object, width: number, height: number, extra: unknown[]) {
    const token = ++revision
    const failure = () => {
      if (token === revision) report('播放器未能处理请求，下次同步时会重试。')
    }
    try {
      const result = method.call(player, width, height, ...extra)
      if (result === false) failure()
      else {
        report((preference === 'auto' ? '网页自动请求 ' : '已向播放器请求 ') + width + '×' + height + '。')
        if (result instanceof Promise) void result.then(value => { if (value === false) failure() }, failure)
      }
      return result
    } catch (error) { failure(); throw error }
  }
  function attach() {
    const proto = (window as PlayerWindow).WelinkCloudGame?.prototype
    const original = proto?.setGameResolution
    if (!proto || typeof original !== 'function' || original === wrapped) return
    const method: SetResolution = function (width, height, ...rest) {
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
        return original.call(this, width, height, ...rest)
      last = { player: new WeakRef(this), method: original, width, height }
      const size = resolutionSize(preference)
      return send(original, this, size?.width ?? width, size?.height ?? height, rest)
    }
    if (Reflect.set(proto, 'setGameResolution', method)) {
      wrapped = method
      last = undefined
      revision++
      report(preference === 'auto' ? '跟随网页自动选择分辨率。' : '已保存，等待播放器同步分辨率。')
    }
  }
  // The site registers its SDK from a deferred script before starting the authenticated stream.
  document.addEventListener('load', attach, true)
  document.addEventListener('DOMContentLoaded', attach)
  attach()
  return {
    configure(next: string) {
      if (next === preference) return
      preference = next
      attach()
      const size = resolutionSize(next)
      const player = last?.player.deref()
      if (!last || !player) {
        report(size ? (wrapped ? '已保存，等待播放器同步分辨率。' : '已保存，等待兼容的云游戏播放器。') : '跟随网页自动选择分辨率。')
        return
      }
      const { width, height } = size ?? last
      try {
        // Welink's optional third argument marks an SDK resend. A manual change
        // is a fresh appCall, just like the site's two-argument invocation.
        send(last.method, player, width, height, [])
      } catch { /* send already reported the failure to the panel. */ }
    },
    watch(listener: ((value: string) => void) | null) {
      attach()
      observer = listener
      window.clearInterval(timer)
      displayed = ''
      if (listener) {
        refresh()
        timer = window.setInterval(refresh, 1000)
      }
    }
  }
}
