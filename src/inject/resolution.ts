import { resolutionSize } from '../shared'

type SetResolution = (this: object, width: number, height: number, ...extra: unknown[]) => unknown
type PlayerWindow = Window & { WelinkCloudGame?: { prototype: { setGameResolution?: SetResolution } } }

/** Override only the official player's outgoing size request. Layout, mouse coordinates and received frames stay native. */
export function createResolution(initial: string) {
  let preference = initial
  let wrapped: SetResolution | undefined
  let last: { player: WeakRef<object>; method: SetResolution; width: number; height: number } | undefined
  let status = ''
  let observer: ((value: string) => void) | null = null
  function report(text: string) {
    status = text
    observer?.(text)
  }
  function accepted(width: number, height: number) {
    report('已向播放器请求 ' + width + '×' + height + '，实际收流以 HUD 为准。')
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
      const result = original.call(this, size?.width ?? width, size?.height ?? height, ...rest)
      if (size) accepted(size.width, size.height)
      return result
    }
    if (Reflect.set(proto, 'setGameResolution', method)) {
      wrapped = method
      last = undefined
      if (preference !== 'auto') report('已保存，等待播放器同步分辨率。')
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
        last.method.call(player, width, height)
        if (size) accepted(width, height)
        else report('已恢复网页自动分辨率。')
      } catch { report('播放器暂未能处理请求，下次同步时会重试。') }
    },
    watch(listener: ((value: string) => void) | null) {
      attach()
      observer = listener
      listener?.(status || (preference === 'auto' ? '跟随网页自动选择分辨率。' : '已保存，等待兼容的云游戏播放器。'))
    }
  }
}
