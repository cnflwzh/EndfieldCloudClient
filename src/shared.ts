import type { Preferences } from './preferences'
export type Background = 'active' | 'blur' | 'minimized'
export const CODECS = ['auto', 'AV1', 'H265', 'H264', 'VP9'] as const

/** Parse the persisted width x height in physical pixels. Auto and invalid values return null. */
export function resolutionSize(value: unknown): { width: number; height: number } | null {
  const match = typeof value === 'string' && /^([1-9]\d{0,3})x([1-9]\d{0,3})$/.exec(value)
  if (!match) return null
  const width = Number(match[1]), height = Number(match[2])
  return width <= 8192 && height <= 8192 ? { width, height } : null
}

/** Persisted settings. Filter values are percentages; fullscreen is the host window mode. */
export interface ClientConfig extends Preferences {
  targetUrl: string
  codec: typeof CODECS[number]
  resolution: string
  lowLatency: boolean
  showHud: boolean
  showAddressBar: boolean
  keepAlive: boolean
  fullscreenTakeover: boolean
  fullscreen: boolean
  sharpen: number
  contrast: number
  saturation: number
  brightness: number
}

export interface HostActions {
  media(operation:string, payload?:unknown):Promise<any>
  history(seconds:number,bytes:number,fps:number,rtt:number,freezes:number):void
  stream(live:boolean):void
  control(operation:string, payload?:unknown):Promise<any>
  /** Open or focus the selected diagnostic tool for the game page. */
  diagnostic(target: 'devtools' | 'gpu' | 'webrtc-internals'): Promise<void>
  /** Read the current inbound stream's decoder from local Chromium diagnostics. Null cancels a pending lookup. */
  probeDecoder(stream: DecoderStream | null): Promise<DecoderInfo | null>
  nativePointer: boolean
  pointerLock(x: number, y: number): Promise<false | { x: number; y: number }>
  pointerRelease(): Promise<void>
  save(patch: Partial<ClientConfig>): Promise<ClientConfig>
  reload(currentPage?: boolean): Promise<void>
  fullscreen(enabled: boolean): Promise<boolean>
}

export interface DecoderStream { id: string; ssrc: number; track: string }
export interface DecoderInfo { implementation: string; efficient: boolean | null }

export type Command = 'panel' | 'cursor' | 'release' | 'shot' | 'record' | 'replay' | 'compare' | 'original-end'
export interface PageController {
  /** True only while receiving game video and with no settings, form or dialog taking input. */
  canSendKeepAlive(): Promise<boolean>
  background(state:Background):void
  notify(text:string):void
  pointerReleased(): void
  command(command: Command): void
  configure(config: ClientConfig): void
  hostFullscreen(enabled: boolean): void
}

/** Reserved screen coordinates carry exact cumulative Win32 deltas through Blink's trusted input path. */
export const RAW_COORD_BASE = -4194304
export const RAW_COORD_PERIOD = 1048576
