import { library, type Band } from './apLibrary'
import { getDesign, zoneAt } from './design'
import { wallLoss } from './materials'
import type { Surface } from './heatmapMath'
import type { Segment, Survey, Thresholds, VirtualAP, Zone } from './types'

export type Floor = { x: number; z: number; rotation: number; survey: Survey }
export type RF = { signal: (ap: VirtualAP, x: number, z: number) => number; foreign: VirtualAP[]; barriers: number }
export type Metric = 'rssi' | 'secondary' | 'leakage' | 'overlap' | 'utilization'
export type ZoneLoad = {
  name: string; count: number; covered: number; backup: number; demand: number
  active: number; served: number; peak: number; thresholds: Thresholds
}
export type Summary = {
  coverage: number; secondary: number; overlap: number; demand: number
  served: number; peak: number; samples: number
}
export type Assessment = Summary & { buckets: ZoneLoad[]; surface: Surface }
const rad = Math.PI / 180
const receiver = 1.2
const base: Record<Band, number> = { '2.4': 2407, '5': 5000, '6': 5950 }
const factor: Record<Band, number> = { '2.4': 0.75, '5': 1, '6': 1.15 }
function centre(a: VirtualAP) {
  const start = a.band === '6' ? 1 : a.channel >= 149 ? 149 : a.channel >= 100 ? 100 : 36
  const low = a.band === '2.4' ? a.channel : a.channel - (a.channel - start) % (a.width / 5)
  return base[a.band] + low * 5 + a.width / 2 - 10
}
export const noise = (a: VirtualAP) => -94 + 10 * Math.log10(a.width / 20)
export const sharesChannel = (a: VirtualAP, b: VirtualAP) => a.band === b.band && Math.abs(centre(a) - centre(b)) < (a.width + b.width) / 2

// A symmetric half-power cone, or a 120° vertical lobe for horizontally omnidirectional antennas.
export function pattern(ap: VirtualAP, bearing: number, depression: number) {
  const angle = ap.beamwidth === 360 ? depression - ap.tilt * rad : Math.acos(Math.max(-1, Math.min(1,
    Math.cos(depression) * Math.cos(ap.tilt * rad) * Math.cos(bearing - ap.azimuth * rad) + Math.sin(depression) * Math.sin(ap.tilt * rad))))
  return Math.min(30, 12 * (angle / (rad * (ap.beamwidth === 360 ? 120 : ap.beamwidth))) ** 2)
}

type Barrier = { x: number; z: number; dx: number; dz: number; bottom: number; top: number; loss: number; opening: boolean }

/** Floors are ordered top first, as in Building. All rays are in the receiving plan's local frame. */
export function buildingRF(floors: Floor[], target: number): RF {
  const origin = floors[target]
  const c = Math.cos(origin.rotation * rad), s = Math.sin(origin.rotation * rad)
  const walls: Barrier[] = [], foreign: VirtualAP[] = []
  const designs = floors.map(f => getDesign(f.survey))
  let bottom = 0, slab = 0
  for (let i = target + 1; i < floors.length; i++) { bottom -= designs[i].height; slab -= designs[i].slab }
  for (let i = floors.length - 1; i >= 0; i--) {
    const { survey, x, z, rotation } = floors[i], d = designs[i]
    const turn = rotation - origin.rotation, cos = Math.cos(turn * rad), sin = Math.sin(turn * rad)
    const ox = c * (x - origin.x) + s * (z - origin.z), oz = c * (z - origin.z) - s * (x - origin.x)
    const project = (x: number, z: number) => ({ x: ox + x * cos - z * sin, z: oz + x * sin + z * cos })
    if (i !== target) for (const ap of d.scenarios[d.active].aps) {
      if (ap.enabled) foreign.push({ ...ap, ...project(ap.x, ap.z), height: ap.height + bottom, azimuth: ap.azimuth + turn, power: ap.power - Math.abs(slab) })
    }
    const append = (line: Segment, loss: number, opening: boolean) => {
      const a = project(line.x1, line.z1), b = project(line.x2, line.z2)
      walls.push({ ...a, dx: b.x - a.x, dz: b.z - a.z, loss, bottom, top: bottom + d.height, opening })
    }
    for (const w of survey.windows) append(w, w.loss_db ?? 2, true)
    for (const w of survey.doors) append(w, w.loss_db ?? 1, true)
    for (const w of survey.walls) append(w, wallLoss(w), false)
    bottom += d.height; slab += d.slab
  }
  // Co-located line ends count once. Apertures come first and replace the wall behind them.
  const hits = new Map<number, number>()
  function signal(ap: VirtualAP, x: number, z: number) {
    if (!ap.enabled) return -Infinity
    const dx = x - ap.x, dz = z - ap.z, dy = receiver - ap.height
    let loss = 0
    if (hits.size) hits.clear()
    for (const w of walls) {
      const det = dx * w.dz - dz * w.dx
      if (!det) continue
      const ax = w.x - ap.x, az = w.z - ap.z
      const t = (ax * w.dz - az * w.dx) / det
      if (t <= 1e-10 || t >= 1 - 1e-10) continue
      const y = ap.height + dy * t
      if (y < w.bottom || y >= w.top) continue
      const u = (ax * dz - az * dx) / det
      if (u < -1e-10 || u > 1 + 1e-10) continue
      const key = Math.round(t * 1e7), previous = hits.get(key) ?? 0
      if (previous < 0 || previous >= w.loss && !w.opening) continue
      if (w.loss === Infinity) return -Infinity
      hits.set(key, w.opening ? -1 : w.loss)
      loss += w.loss - previous
    }
    const horizontal = Math.hypot(dx, dz), distance = Math.max(1, Math.hypot(horizontal, dy))
    const attenuation = pattern(ap, Math.atan2(dz, dx), Math.atan2(-dy, horizontal))
    return ap.power + ap.gain - attenuation - 32.44 - 20 * Math.log10(centre(ap) / 1000) - 28 * Math.log10(distance) - loss * factor[ap.band]
  }
  return { signal, foreign, barriers: walls.length }
}

export const localRF = (survey: Survey) => buildingRF([{ survey, x: 0, z: 0, rotation: 0 }], 0)

export function predict(survey: Survey, aps: VirtualAP[], x: number, z: number, rf = localRF(survey)) {
  let best = -Infinity
  for (const ap of aps) best = Math.max(best, rf.signal(ap, x, z))
  return best
}

export const clients = (z: Zone) => z.users * z.devices * z.concurrency
export function rate(ap: VirtualAP, snr: number) {
  // Two client streams, up to 6 bits/s/Hz each and 50% payload efficiency.
  return Math.min(library.find(m => m.name === ap.model)?.uplink ?? 1000, ap.width * Math.min(6, Math.max(0.25, (snr - 5) / 5)))
}

export function grid(survey: Survey, resolution: number) {
  const scale = resolution / Math.max(survey.width, survey.height)
  const width = Math.max(1, Math.round(survey.width * scale)), height = Math.max(1, Math.round(survey.height * scale))
  const design = getDesign(survey)
  const zones = design.areas.filter(z => !z.exclude)
  const cells = []
  const buckets = [...zones, undefined].map(zone => ({ name: zone?.name ?? 'Outside areas', count: 0, covered: 0, backup: 0, demand: zone ? clients(zone) * zone.mbps : 0,
    active: zone ? clients(zone) : 0, served: 0, peak: 0, thresholds: zone?.thresholds ?? survey.thresholds }))
  const index = new Map(zones.map((zone, i) => [zone, i]))
  for (let i = 0; i < width * height; i++) {
    const x = (i % width + 0.5) * survey.width / width, z = (Math.floor(i / width) + 0.5) * survey.height / height
    const zone = zoneAt(design, x, z)
    if (zone?.exclude) continue
    const bucket = buckets[zone ? index.get(zone)! : zones.length]
    bucket.count++
    cells.push({ x, z, i, bucket, server: -1 })
  }
  return { cells, buckets, width, height }
}

/** Calculate load per serving radio before apportioning its available airtime across zones. */
export function assess(survey: Survey, aps: VirtualAP[], rf = localRF(survey), metric: Metric = 'rssi', resolution = 54) {
  const radios = [...aps.filter(a => a.enabled), ...rf.foreign]
  const local = radios.length - rf.foreign.length
  const budget = Math.sqrt(12e6 / Math.max(1, rf.barriers * radios.length))
  const { cells, buckets, width, height } = grid(survey, Math.min(resolution, Math.max(20, budget)))
  const surface: Surface = { width, height, values: new Float64Array(width * height).fill(NaN), uncertain: new Uint8Array(width * height) }
  const rssi = new Float64Array(radios.length)
  const loads = radios.map(ap => ({ ap, airtime: 0, active: 0, limit: 100, fraction: 1 }))
  let covered = 0, backup = 0, conflicts = 0
  for (const cell of cells) {
    const { x, z, i, bucket } = cell
    let first = -Infinity, second = -Infinity, leak = -Infinity
    for (let j = 0; j < radios.length; j++) {
      const value = rssi[j] = rf.signal(radios[j], x, z)
      if (j >= local) leak = Math.max(leak, value)
      if (value > first) { second = first; first = value; cell.server = j }
      else if (value > second) second = value
    }
    const ap = radios[cell.server]
    let overlap = 0
    if (ap) {
      for (let j = 0; j < radios.length; j++) {
        if (j !== cell.server && rssi[j] >= -82 && sharesChannel(ap, radios[j])) overlap++
      }
      if (overlap) conflicts++
      const snr = first - noise(ap)
      if (first >= bucket.thresholds.rssi && snr >= bucket.thresholds.snr) {
        covered++; bucket.covered++
        const load = loads[cell.server]
        if (bucket.demand || bucket.active) load.limit = Math.min(load.limit, bucket.thresholds.utilization)
        load.airtime += 100 * (1 + overlap) * bucket.demand / bucket.count / rate(ap, snr)
        load.active += bucket.active / bucket.count
      } else cell.server = -1
      if (second >= bucket.thresholds.secondary) { backup++; bucket.backup++ }
    }
    const value = metric === 'secondary' ? second : metric === 'leakage' ? leak : metric === 'overlap' ? overlap : first
    if (Number.isFinite(value)) surface.values[i] = value
  }
  for (const load of loads) {
    load.fraction = Math.min(1, load.airtime ? load.limit / load.airtime : 1, load.active ? 40 / load.active : 1)
  }
  for (const { server, bucket, i } of cells) {
    const load = loads[server]
    if (metric === 'utilization') surface.values[i] = load?.airtime ?? NaN
    if (!load) continue
    bucket.served += bucket.demand * load.fraction / bucket.count
    bucket.peak = Math.max(bucket.peak, load.airtime)
  }
  let demand = 0, served = 0, peak = 0
  for (const b of buckets) { demand += b.demand; served += b.served; peak = Math.max(peak, b.peak) }
  const pct = 100 / Math.max(1, cells.length)
  return { coverage: covered * pct, secondary: backup * pct, overlap: conflicts * pct, demand, served, peak, buckets, surface, samples: cells.length }
}
