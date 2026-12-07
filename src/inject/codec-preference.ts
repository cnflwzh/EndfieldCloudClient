import type { ClientConfig } from '../shared'

type Codecs = NonNullable<ReturnType<typeof RTCRtpReceiver.getCapabilities>>['codecs']
type Preference = { name: string; codecs: Codecs }
const repair = new Set(['red', 'ulpfec', 'flexfec-03', 'rtx'])

/** Primary codecs the remote peer advertised for the selected incoming video m-section. */
export function remoteVideoCodecs(sdp: string, mid: string | null): string[] {
  const values = new Set<string>()
  for (const section of sdp.split(/(?=^m=)/m)) {
    const media = /^m=video ([0-9]+) \S+ ([^\r\n]+)/.exec(section)
    if (!media || media[1] === '0' || /^a=(recvonly|inactive)\r?$/m.test(section)) continue
    if (mid !== null && /^a=mid:([^\r\n]+)/m.exec(section)?.[1] !== mid) continue
    const payloads = media[2]!.trim().split(/\s+/)
    const types = new Map(Array.from(section.matchAll(/^a=rtpmap:(\d+) ([^/\s]+)\//gm), row => [row[1], row[2]!.toLowerCase()]))
    for (const pt of payloads) {
      const type = types.get(pt)
      if (type && !repair.has(type)) values.add(type.toUpperCase())
    }
  }
  return [...values]
}

/** Build a complete receive preference list. Unsupported choices leave native negotiation alone. */
export function receivePreference(choice: ClientConfig['codec']): Preference | null {
  if (choice === 'auto') return null
  const codecs = window.RTCRtpReceiver?.getCapabilities?.('video')?.codecs ?? []
  const name = choice.toLowerCase()
  const preferred = codecs.filter(codec => codec.mimeType.toLowerCase() === 'video/' + name)
  if (!preferred.length) return null
  const others = codecs.filter(codec => !preferred.includes(codec))
  const isRepair = (codec: Codecs[number]) => repair.has(codec.mimeType.toLowerCase().split('/')[1] ?? '')
  // Capabilities normally advertise a generic RTX entry without a PT or apt.
  // Keep every original profile and repair entry for the browser to associate.
  return { name, codecs: [...preferred, ...others.filter(isRepair), ...others.filter(c => !isRepair(c))] }
}

/** Reorder only existing payload IDs inside each RTP video m-line, preserving all attributes and line endings. */
export function reorderVideoPayloads(sdp: string, name: string): string {
  return sdp.replace(/^m=video [^\r\n]+(?:\r?\n(?!m=)[^\r\n]*)*/gm, section => {
    const [media] = section.split(/\r?\n/, 1)
    if (!media) return section
    const parts = media.split(/ +/)
    if (parts[1] === '0' || !/RTP/i.test(parts[2] ?? '')) return section
    const payloads = parts.slice(3)
    const types = new Map<string, string>()
    const apt = new Map<string, string>()
    for (const match of section.matchAll(/^a=rtpmap:(\d+)\s+([^/\s]+)\//gm)) {
      types.set(match[1]!, match[2]!.toLowerCase())
    }
    for (const match of section.matchAll(/^a=fmtp:(\d+) ([^\r\n]+)/gm)) {
      const base = /(?:^|;)\s*apt\s*=\s*(\d+)(?:\s*;|\s*$)/i.exec(match[2]!)
      if (base) apt.set(match[1]!, base[1]!)
    }
    const primary = payloads.filter(pt => types.get(pt) === name)
    if (!primary.length) return section
    const front = new Set<string>()
    for (const pt of primary) {
      front.add(pt)
      for (const rtx of payloads) {
        if (types.get(rtx) === 'rtx' && apt.get(rtx) === pt) front.add(rtx)
      }
    }
    for (const pt of payloads) {
      const type = types.get(pt) ?? ''
      if (type !== 'rtx' && repair.has(type)) front.add(pt)
    }
    const ordered = [...front, ...payloads.filter(pt => !front.has(pt))]
    return [...parts.slice(0, 3), ...ordered].join(' ') + section.slice(media.length)
  })
}
