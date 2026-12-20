import type { AP } from './types'

export type RadioGroup = {
  id: string
  aps: AP[]
  confidence: 'High' | 'Medium' | 'Unknown'
  reason: string
}

// The scanner's physical_ap_id ignores the first and last octets, and includes
// the band. It can both collide and split devices. Require a narrower address
// block, allowing only the local bit and the low four bits to vary.
function addressBlock(bssid: string): string | null {
  if (!/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(bssid) || bssid === '00:00:00:00:00:00') return null
  const first = parseInt(bssid.slice(0, 2), 16)
  if (first & 1) return null
  return (first & ~2).toString(16).padStart(2, '0') + bssid.slice(2, -1).toLowerCase()
}

function namedDevice(ap: AP): boolean {
  const name = ap.ap_name?.trim().toLowerCase()
  const vendor = ap.vendor?.trim().toLowerCase()
  return !!name && !!vendor && vendor !== 'unknown' && name !== vendor &&
    name !== ap.ap_model?.trim().toLowerCase() && name !== ap.ssid.toLowerCase() &&
    !/^(unknown|default|ap|router|access point|wireless router)$/.test(name)
}

function isolated(ap: AP): RadioGroup {
  return {
    id: `${ap.band}:${ap.bssid}`, aps: [ap], confidence: 'Unknown',
    reason: 'No unambiguous match. Counted separately, but it could belong to another listed AP.',
  }
}

// Compare the entire candidate set: chaining a series of individually plausible
// RSSI differences would join distant radios. Repeated SSIDs on one channel
// may be nearby managed APs, not virtual BSSIDs.
function consistentRadio(aps: AP[]): boolean {
  if (aps.length === 1) return true
  const ssids = new Set<string>()
  let min = Infinity
  let max = -Infinity
  for (const ap of aps) {
    if (!ap.ssid || ssids.has(ap.ssid) || ap.rssi_dbm <= -100 || widthMHz(ap) !== widthMHz(aps[0])) return false
    ssids.add(ap.ssid)
    min = Math.min(min, ap.rssi_dbm)
    max = Math.max(max, ap.rssi_dbm)
  }
  return max - min <= 6
}

export function groupRadios(aps: AP[]): RadioGroup[] {
  const result: RadioGroup[] = []
  const candidates = new Map<string, AP[]>()
  for (const ap of aps) {
    const block = addressBlock(ap.bssid)
    if (!block || ap.channel <= 0 || ap.band === 'Unknown') {
      result.push(isolated(ap))
      continue
    }
    const key = JSON.stringify([block, ap.vendor?.trim().toLowerCase(), ap.ap_name?.trim() || ''])
    const list = candidates.get(key)
    if (list) list.push(ap)
    else candidates.set(key, [ap])
  }

  for (const [key, list] of candidates) {
    if (list.length === 1) {
      result.push(isolated(list[0]))
      continue
    }
    const radios = new Map<string, AP[]>()
    const bands = new Set<string>()
    for (const ap of list) {
      bands.add(ap.band)
      const radio = `${ap.band}:${ap.channel}`
      const members = radios.get(radio)
      if (members) members.push(ap)
      else radios.set(radio, [ap])
    }
    const first = list[0]
    if (bands.size === radios.size && list.every(namedDevice) && [...radios.values()].every(consistentRadio)) {
      result.push({
        id: key, aps: list, confidence: 'High',
        reason: `Same advertised AP name “${first.ap_name}”, vendor ${first.vendor} and address block; one channel per band.`,
      })
      continue
    }
    for (const [radio, members] of radios) {
      if (members.length > 1 && consistentRadio(members)) {
        result.push({
          id: `${key}:${radio}`, aps: members, confidence: 'Medium',
          reason: `Related addresses, different SSIDs on ${members[0].band} channel ${members[0].channel} and RSSI within 6 dB.`,
        })
      } else {
        for (const ap of members) result.push(isolated(ap))
      }
    }
  }
  return result
}

export function widthMHz(ap: AP): number | null {
  const width = ap.width_mhz ?? ap.channel_width_mhz
  return typeof width === 'number' && width > 0 ? width : null
}

// Possible nominal block centers (MHz). The scan includes primary and width,
// not the secondary offset or center segment. Do not assume a wide channel
// is centered on its primary, especially at the edges of bonded blocks.
function centers({ band, channel: ch }: AP, width: number): number[] {
  if (band === '2.4GHz') {
    if (ch === 14 && width === 20) return [2484]
    if (ch < 1 || ch > 13) return []
    const primary = 2407 + 5 * ch
    if (width === 20) return [primary]
    if (width !== 40) return []
    if (ch < 5) return [primary + 10]
    if (ch > 9) return [primary - 10]
    return [primary - 10, primary + 10]
  }
  if (band === '6GHz' && width === 20 && ch === 2) return [5935]
  const six = band === '6GHz'
  if (!six && band !== '5GHz') return []
  const base = six ? 5950 : 5000
  if (width === 20) return [base + 5 * ch]
  const start = six ? 1 : ch >= 149 ? 149 : ch >= 100 ? 100 : 36
  const end = six ? 233 : ch >= 149 ? 177 : ch >= 100 ? 144 : 64
  if (ch < start || ch > end || (ch - start) % 4 !== 0) return []
  if (![40, 80, 160, 320].includes(width) || (width === 320 && !six)) return []
  // 6 GHz has two interleaved 320 MHz plans spaced 160 MHz apart.
  const step = Math.min(width, 160) / 5
  const block = ch - (ch - start) % step
  const found: number[] = []
  for (let low = block; low >= start && low > ch - width / 5; low -= step) {
    if (low + width / 5 - 4 <= end) found.push(base + low * 5 + width / 2 - 10)
  }
  return found
}

/** True for nominal overlap, false for disjoint spectrum, null if insufficient evidence. */
export function overlaps(a: AP, b: AP): boolean | null {
  if (a.band === 'Unknown' || b.band === 'Unknown') return null
  if (a.band !== b.band) return false
  if (a.channel <= 0 || b.channel <= 0) return null
  if (a.channel === b.channel) return true
  const aw = widthMHz(a)
  const bw = widthMHz(b)
  if (!aw || !bw) return null
  const ac = centers(a, aw)
  const bc = centers(b, bw)
  let result: boolean | null = null
  for (const x of ac) {
    for (const y of bc) {
      const shared = Math.abs(x - y) < (aw + bw) / 2
      if (result !== null && result !== shared) return null
      result = shared
    }
  }
  return result
}
