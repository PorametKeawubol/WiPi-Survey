import { wallLoss } from './materials'
import { groupRadios, overlaps } from './radio'
import type { AP, Point, Segment, Survey, Thresholds } from './types'

export type Layer = keyof Thresholds | 'dead' | 'coverage' | 'overlap' | 'phy'
export type Filter = { band?: string; ssid?: string; bssids?: ReadonlySet<string>; cutoff?: number; testSource?: string }
export type Sample = { point: Point; value: number | null; ap?: AP }
export type Surface = { width: number; height: number; values: Float64Array; uncertain: Uint8Array }

export function isTest(layer: Layer): boolean {
  return layer === 'throughput' || layer === 'latency' || layer === 'loss'
}

export function lowerIsBetter(layer: Layer): boolean {
  return layer === 'latency' || layer === 'loss' || layer === 'utilization' || layer === 'overlap'
}

export function grade(layer: Layer, value: number | null, target: number | null): boolean | null {
  if (value === null || target === null) return null
  return lowerIsBetter(layer) ? value <= target : value >= target
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function strongest(aps: AP[]): AP | undefined {
  let best: AP | undefined
  for (const ap of aps) {
    if (Number.isFinite(ap.rssi_dbm) && (!best || best.rssi_dbm < ap.rssi_dbm)) best = ap
  }
  return best
}

function secondary(aps: AP[], best: AP): AP | undefined {
  let second: AP | undefined
  for (const group of groupRadios(aps)) {
    if (group.aps.some(ap => ap.bssid === best.bssid)) continue
    const radio = strongest(group.aps)
    if (radio && (!second || second.rssi_dbm < radio.rssi_dbm)) second = radio
  }
  return second
}

function overlapCount(aps: AP[], best: AP): number | null {
  if (best.channel <= 0 || !best.band || best.band === 'Unknown') return null
  let count = 0
  for (const group of groupRadios(aps)) {
    if (group.aps.some(ap => ap.bssid === best.bssid)) continue
    let shared: boolean | null = false
    for (const ap of group.aps) {
      const match = overlaps(best, ap)
      if (match === true) { shared = true; break }
      if (match === null) shared = null
    }
    if (shared === null) return null
    if (shared) count++
  }
  return count
}

function utilization(ap?: AP): number | null {
  return finite(ap?.qbss_util_pct) ?? finite(ap?.qbss_utilization_pct)
}

export function readings(point: Point): Record<keyof Thresholds, number | null> {
  const best = strongest(point.aps)
  return {
    rssi: best?.rssi_dbm ?? null,
    secondary: best ? secondary(point.aps, best)?.rssi_dbm ?? null : null,
    snr: finite(best?.mon_snr_db),
    utilization: utilization(best),
    throughput: finite(point.test?.throughput_mbps),
    latency: finite(point.test?.latency_ms),
    loss: finite(point.test?.loss_pct),
  }
}

export function matches(ap: AP, filter: Filter): boolean {
  return (filter.band === undefined || ap.band === filter.band)
    && (filter.ssid === undefined || ap.ssid === filter.ssid)
    && (filter.cutoff === undefined || ap.rssi_dbm >= filter.cutoff)
    && (!filter.bssids || filter.bssids.has(ap.bssid))
}

export function testSource(point: Point): string | undefined {
  if (!point.test) return undefined
  return `${point.test.interface} → ${point.test.target}`
}

export function samplesFor(points: Point[], layer: Layer, filter: Filter, minRssi: number): Sample[] {
  return points.map(point => {
    // The active test has an interface and peer, but no association to a scanned BSSID.
    if (filter.testSource && isTest(layer) && testSource(point) !== filter.testSource) return { point, value: null }
    if (layer === 'throughput') return { point, value: finite(point.test?.throughput_mbps) }
    if (layer === 'latency') return { point, value: finite(point.test?.latency_ms) }
    if (layer === 'loss') return { point, value: finite(point.test?.loss_pct) }
    const selected = point.aps.filter(ap => matches(ap, filter))
    const ap = strongest(selected)
    if (!ap) return { point, value: null }
    switch (layer) {
      case 'rssi': case 'dead': return { point, value: ap.rssi_dbm, ap }
      case 'secondary': {
        const second = secondary(selected, ap)
        return second ? { point, ap: second, value: second.rssi_dbm } : { point, value: null }
      }
      case 'coverage': {
        const groups = groupRadios(selected.filter(candidate => candidate.rssi_dbm >= minRssi))
        return { point, value: groups.length, ap }
      }
      case 'overlap': {
        const { cutoff } = filter
        const eligible = cutoff === undefined ? point.aps : point.aps.filter(other => other.rssi_dbm >= cutoff)
        return { point, value: overlapCount(eligible, ap), ap }
      }
      case 'utilization': return { point, value: utilization(ap), ap }
      case 'snr': return { point, value: finite(ap.mon_snr_db), ap }
      case 'phy': return { point, value: finite(ap.max_phy_mbps), ap }
    }
  })
}

export function isDiscrete(layer: Layer): boolean {
  return layer === 'coverage' || layer === 'overlap' || layer === 'phy'
}

export function usesWallLoss(layer: Layer): boolean {
  return layer === 'rssi' || layer === 'secondary' || layer === 'dead'
}

type Barrier = { segment: Segment; loss: number }

function nearby(w: Segment, p: Point, radius: number): boolean {
  return Math.min(w.x1, w.x2) <= p.x + radius && Math.max(w.x1, w.x2) >= p.x - radius
    && Math.min(w.z1, w.z2) <= p.z + radius && Math.max(w.z1, w.z2) >= p.z - radius
}

// Keep dense traces within a texture work budget. Reduce pixel density, never drop walls
// or observations. Count actual nearby pairs only when the upper bound exceeds the budget.
function textureScale(width: number, height: number, resolution: number, radius: number, samples: Map<string, Sample>, walls: Barrier[]): number {
  const scale = resolution / Math.max(width, height)
  const spanX = Math.min(width, 2 * radius), spanZ = Math.min(height, 2 * radius)
  const budget = 24_000_000
  const cells = Math.max(1, spanX * scale) * Math.max(1, spanZ * scale)
  if (cells * samples.size * (1 + walls.length) <= budget) return scale
  let work = samples.size
  for (const { point } of samples.values()) {
    for (const { segment } of walls) if (nearby(segment, point, radius)) work++
  }
  const perSample = budget / work
  return Math.min(scale, Math.sqrt(perSample / (spanX * spanZ)), perSample / Math.max(spanX, spanZ))
}

// One scratch table per texture, not a collection per ray. Quantizing the distance fraction
// to 1/10,000 groups coincident crossings within at most 1 mm at the largest map radius.
function pathLossFor(attenuate: boolean) {
  const bins = attenuate ? 10_000 : 0
  const seen = new Uint32Array(bins + 1), losses = new Float64Array(bins + 1)
  let ray = 0
  return (x: number, z: number, point: Point, walls: Barrier[]): number => {
    const dx = point.x - x, dz = point.z - z
    ray++
    let total = 0
    for (const { segment: w, loss } of walls) {
      const wx = w.x2 - w.x1, wz = w.z2 - w.z1
      const det = dx * wz - dz * wx
      if (!det) continue
      const t = ((w.x1 - x) * wz - (w.z1 - z) * wx) / det
      if (t <= 1e-10 || t >= 1 - 1e-10) continue
      const u = ((w.x1 - x) * dz - (w.z1 - z) * dx) / det
      if (u < -1e-10 || u > 1 + 1e-10) continue
      if (loss === Infinity) return Infinity
      // At a shared corner or duplicate line only the strongest barrier applies.
      const key = Math.round(t * bins)
      const previous = seen[key] === ray ? losses[key] : 0
      if (loss <= previous) continue
      total += loss - previous
      seen[key] = ray
      losses[key] = loss
    }
    return total
  }
}

/** Bounded inverse-square interpolation at cell centres. Counts use the nearest observation.
 * A missing nearest capture masks a cell, rather than letting distant data fill an unknown area. */
export function surface(plan: Pick<Survey, 'width' | 'height' | 'walls'>, samples: Sample[], radius: number, layer: Layer, resolution = 300): Surface {
  // Repeated measurements at the same position are not independent spatial support.
  const latest = new Map<string, Sample>()
  for (const sample of samples) {
    const key = `${sample.point.x},${sample.point.z}`
    const previous = latest.get(key)
    if (!previous || sample.point.timestamp >= previous.point.timestamp) latest.set(key, sample)
  }
  const discrete = isDiscrete(layer)
  const attenuate = usesWallLoss(layer)
  const barriers: Barrier[] = []
  for (const segment of plan.walls) {
    const loss = attenuate ? wallLoss(segment) : Infinity
    if (loss) barriers.push({ segment, loss })
  }
  const pathLoss = pathLossFor(barriers.some(w => w.loss !== Infinity))
  const scale = textureScale(plan.width, plan.height, resolution, radius, latest, barriers)
  const width = Math.max(1, Math.round(plan.width * scale)), height = Math.max(1, Math.round(plan.height * scale))
  const stepX = plan.width / width, stepZ = plan.height / height
  const size = width * height
  const values = new Float64Array(size).fill(NaN)
  const nearest = new Float64Array(size).fill(Infinity)
  const uncertain = new Uint8Array(size)
  const weight = discrete ? null : new Float64Array(size)
  const sum = discrete ? null : new Float64Array(size)
  const radius2 = radius * radius
  // Visit only the cells within each reading's support, independent of display resolution and zoom.
  for (const { point, value } of latest.values()) {
    const x0 = Math.max(0, Math.floor((point.x - radius) / stepX))
    const x1 = Math.min(width, Math.ceil((point.x + radius) / stepX))
    const z0 = Math.max(0, Math.floor((point.z - radius) / stepZ))
    const z1 = Math.min(height, Math.ceil((point.z + radius) / stepZ))
    const walls = barriers.filter(w => nearby(w.segment, point, radius))
    for (let row = z0; row < z1; row++) {
      const z = (row + 0.5) * stepZ, dz2 = (point.z - z) ** 2
      for (let col = x0; col < x1; col++) {
        const x = (col + 0.5) * stepX, distance2 = dz2 + (point.x - x) ** 2
        if (distance2 > radius2) continue
        const loss = walls.length && distance2 ? pathLoss(x, z, point, walls) : 0
        if (loss === Infinity) continue
        const i = row * width + col
        if (distance2 < nearest[i]!) {
          nearest[i] = distance2
          values[i] = value ?? NaN
        }
        if (value === null) continue
        if (uncertain[i]! < 2) uncertain[i] = uncertain[i]! + 1
        if (sum && weight && distance2 > 0) {
          sum[i] = sum[i]! + (value - loss) / distance2
          weight[i] = weight[i]! + 1 / distance2
        }
      }
    }
  }
  for (let i = 0; i < size; i++) {
    if (Number.isNaN(values[i])) continue
    if (sum && weight && nearest[i]! > 0) values[i] = sum[i]! / weight[i]!
    uncertain[i] = uncertain[i]! < 2 || nearest[i]! > radius2 / 4 ? 1 : 0
  }
  return { width, height, values, uncertain }
}
