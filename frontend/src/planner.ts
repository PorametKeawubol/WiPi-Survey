import { uid } from './api'
import { channels, library } from './apLibrary'
import { grid, localRF, noise, rate, sharesChannel } from './predict'
import type { Survey, VirtualAP } from './types'

/** Minimize the cost of overlapping spectrum, reusing frequencies behind barriers first. */
export function planChannels(survey: Survey, aps: VirtualAP[], rf = localRF(survey), dfs = false) {
  const result = aps.slice()
  const used = [...rf.foreign]
  for (let i = 0; i < result.length; i++) {
    const a = result[i]
    if (!a.enabled) continue
    const choices = channels(a.band, a.width, dfs)
    if (!choices.length) { used.push(a); continue }
    const nearby = used.filter(other => other.band === a.band).map(other => ({ other,
      weight: Math.max(0.01, 90 + rf.signal(other, a.x, a.z)) ** 2 }))
    let best = Infinity
    for (const channel of choices) {
      const option = { ...a, channel }
      let cost = 0
      for (const { other, weight } of nearby) if (sharesChannel(option, other)) cost += weight
      if (cost < best) { result[i] = option; best = cost }
      if (!cost) break
    }
    used.push(result[i])
  }
  return result
}

/** Keep a 3 dB design margin at the edge of each primary and backup cell. */
export function tunePower(survey: Survey, aps: VirtualAP[], rf = localRF(survey)) {
  const required = new Float64Array(aps.length).fill(-Infinity)
  const { cells } = grid(survey, 38)
  for (const { x, z, bucket } of cells) {
    let first = -Infinity, second = -Infinity, best = -1, backup = -1
    for (let i = 0; i < aps.length; i++) {
      const value = rf.signal(aps[i], x, z)
      if (value > first) { second = first; backup = best; first = value; best = i }
      else if (value > second) { second = value; backup = i }
    }
    if (best >= 0) {
      const limit = Math.max(bucket.thresholds.rssi, noise(aps[best]) + bucket.thresholds.snr)
      required[best] = Math.max(required[best], aps[best].power + limit - first)
    }
    if (backup >= 0) required[backup] = Math.max(required[backup], aps[backup].power + bucket.thresholds.secondary - second)
  }
  return aps.map((ap, i) => {
    if (!Number.isFinite(required[i])) return ap
    const radio = library.find(m => m.name === ap.model)?.radios[ap.band]
    const ceiling = Math.min(radio?.maxPower ?? 20, Math.max(20, ap.power))
    return { ...ap, power: Math.min(ceiling, Math.max(0, Math.ceil(required[i] + 3))) }
  })
}

/** Ideal independent radios at 30 dB SNR. Reuse, obstacles and imbalance may require more. */
export function capacityFloor(ap: VirtualAP, active: number, demand: number, utilization: number) {
  if (!utilization && demand) return Infinity
  return Math.ceil(Math.max(active / 40, demand ? demand * 100 / (rate(ap, 30) * utilization) : 0))
}

/** Greedy weighted set cover. Cache each possible path once, not once per iteration. */
export function autoPlace(survey: Survey, aps: VirtualAP[], template: VirtualAP, maxAdd: number, rf = localRF(survey), dfs = false, redundancy = false) {
  const { cells, buckets } = grid(survey, 22)
  const sites = grid(survey, Math.max(6, Math.min(14, Math.floor(Math.sqrt(12e6 / Math.max(1, rf.barriers * cells.length)))))).cells
  const result = aps.slice()
  if (!cells.length || !sites.length) return result
  const needed = new Map(buckets.map(b => [b, Math.max(1, capacityFloor(template, b.active, b.demand, b.thresholds.utilization))]))
  const quality = new Float64Array(cells.length).fill(-Infinity)
  const count = new Uint16Array(cells.length), secondary = new Uint16Array(cells.length)
  function include(ap: VirtualAP, signals?: Float64Array) {
    const floor = noise(ap)
    for (let i = 0; i < cells.length; i++) {
      const { x, z, bucket } = cells[i]
      const value = signals ? signals[i] : rf.signal(ap, x, z)
      if (value >= bucket.thresholds.rssi && value - floor >= bucket.thresholds.snr) count[i]++
      if (value >= bucket.thresholds.secondary) secondary[i]++
      quality[i] = Math.max(quality[i], value)
    }
  }
  for (const ap of aps) if (ap.enabled) include(ap)
  const candidates = sites.map(({ x, z }) => {
    const ap = { ...template, x, z, enabled: true }
    const signals = Float64Array.from(cells, cell => rf.signal(ap, cell.x, cell.z))
    return { ap, signals }
  })
  const floor = noise(template)
  while (result.length < Math.min(500, aps.length + maxAdd)) {
    let best = -1, score = 0
    for (let j = 0; j < candidates.length; j++) {
      const { ap, signals } = candidates[j]
      if (result.some(a => a.enabled && Math.hypot(a.x - ap.x, a.z - ap.z) < Math.min(1, survey.width / 10, survey.height / 10))) continue
      let gain = 0
      for (let i = 0; i < cells.length; i++) {
        const { bucket } = cells[i], value = signals[i]
        const target = Math.max(bucket.thresholds.rssi, floor + bucket.thresholds.snr)
        if (redundancy && secondary[i] < 2 && value >= bucket.thresholds.secondary) gain += 0.25
        if (value < target) continue
        const margin = Math.min(20, value - target) / 100
        if (!count[i]) gain += 1 + margin
        else if (count[i] < needed.get(bucket)!) gain += (value > quality[i] ? 0.6 : 0.1) + margin
      }
      if (gain > score) { best = j; score = gain }
    }
    if (best < 0) break
    const [{ ap, signals }] = candidates.splice(best, 1)
    include(ap, signals)
    result.push({ ...ap, id: uid() })
  }
  // Preserve all existing assignments; choose frequencies only for new radios.
  const fixed = aps.filter(a => a.enabled)
  return aps.concat(planChannels(survey, result.slice(aps.length), { ...rf, foreign: rf.foreign.concat(fixed) }, dfs))
}
