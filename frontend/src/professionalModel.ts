import { inside, zoneAt } from './design'
import { grade, readings, surface, type Surface } from './heatmapMath'
import { criteria } from './report'
import type { AP, Design, Point, Survey, Thresholds, Zone } from './types'

export type Owner = Design['ownership'][string]
export type Scope = 'all' | Owner
export type Position = Zone['polygon'][number]
export type Health = 'Pass' | 'Fail' | 'Incomplete' | 'Unknown'
export interface Observation {
  point: Point
  zone?: Zone
  associated: string | null
  linked?: AP
  changed: boolean
  known: number
  failures: (keyof Thresholds)[]
  values: Record<keyof Thresholds, number | null>
  status: Health
}

export function analyze(survey: Survey, design: Design, scope: Scope) {
  const rows: Observation[] = []
  let previous: string | null = null
  let changes = 0, linkedCount = 0
  const ordered = [...survey.points].sort((a, b) => a.timestamp - b.timestamp)
  for (const [index, point] of ordered.entries()) {
    const zone = zoneAt(design, point.x, point.z)
    if (zone?.exclude) {
      previous = null
      continue
    }
    const associated = point.associated_bssid?.trim().toLowerCase() || null
    // Capture order among equal timestamps isn't known. Never bridge unobserved intervals.
    const tied = ordered[index - 1]?.timestamp === point.timestamp || ordered[index + 1]?.timestamp === point.timestamp
    const changed = !tied && !!previous && !!associated && previous !== associated
    if (changed) changes++
    if (associated) linkedCount++
    previous = tied ? null : associated
    const linked = associated ? point.aps.find(ap => ap.bssid.toLowerCase() === associated) : undefined
    const values = readings(scope === 'all' ? point : {
      ...point, aps: point.aps.filter(ap => (design.ownership[ap.bssid.toLowerCase()] ?? 'unknown') === scope),
    })
    const limits = zone?.thresholds ?? survey.thresholds
    const failures: (keyof Thresholds)[] = []
    let known = 0
    for (const { key } of criteria) {
      const pass = grade(key, values[key], limits[key])
      if (pass !== null) known++
      if (pass === false) failures.push(key)
    }
    const status = failures.length ? 'Fail' : known === criteria.length ? 'Pass' : known ? 'Incomplete' : 'Unknown'
    rows.push({ point, zone, associated, linked, changed, known, failures, values, status })
  }
  return { rows, changes, linkedCount, excluded: survey.points.length - rows.length }
}

export interface Radio { bssid: string; ap?: AP; peak: number | null; associations: number }

export function radioList(rows: Observation[]): Radio[] {
  const inventory = new Map<string, Radio>()
  function radio(bssid: string): Radio {
    let entry = inventory.get(bssid)
    if (!entry) {
      entry = { bssid, peak: null, associations: 0 }
      inventory.set(bssid, entry)
    }
    return entry
  }
  for (const { point, associated } of rows) {
    if (associated) radio(associated).associations++
    for (const ap of point.aps) {
      const entry = radio(ap.bssid.toLowerCase())
      entry.ap = ap
      if (entry.peak === null || ap.rssi_dbm > entry.peak) entry.peak = ap.rssi_dbm
    }
  }
  return [...inventory.values()].sort((a, b) => (b.peak ?? -Infinity) - (a.peak ?? -Infinity) || a.bssid.localeCompare(b.bssid))
}

export interface HealthGrid extends Surface {
  coverage: { total: number; visited: number; supported: number }[]
}

// The discrete surface carries indexes, not averaged pass rates or invented associations.
// A requirement boundary also blocks support so confidence cannot span two different rooms.
export function healthGrid(survey: Survey, design: Design, rows: Observation[]): HealthGrid {
  const walls = [...survey.walls]
  for (const { polygon } of design.areas) {
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      walls.push({ x1: polygon[j].x, z1: polygon[j].z, x2: polygon[i].x, z2: polygon[i].z })
    }
  }
  const grid = surface({ width: survey.width, height: survey.height, walls },
    rows.map(({ point }, value) => ({ point, value })), 2, 'coverage')
  const { width, height, values, uncertain } = grid
  const dx = survey.width / width, dz = survey.height / height
  // Paint low-priority areas first, visiting only the cells within each bounding box.
  const areas = new Int16Array(values.length).fill(-1)
  for (let i = design.areas.length - 1; i >= 0; i--) {
    const zone = design.areas[i]
    let left = width, top = height, right = 0, bottom = 0
    for (const { x, z } of zone.polygon) {
      left = Math.min(left, Math.floor(x / dx))
      top = Math.min(top, Math.floor(z / dz))
      right = Math.max(right, Math.ceil(x / dx))
      bottom = Math.max(bottom, Math.ceil(z / dz))
    }
    for (let r = top; r < Math.min(bottom, height); r++) {
      for (let c = left; c < Math.min(right, width); c++) {
        const k = r * width + c
        if (areas[k] !== -2 && inside(zone, (c + 0.5) * dx, (r + 0.5) * dz)) areas[k] = zone.exclude ? -2 : i
      }
    }
  }
  const coverage = Array.from({ length: design.areas.length + 1 }, () => ({ total: 0, visited: 0, supported: 0 }))
  for (let i = 0; i < values.length; i++) {
    const id = areas[i]
    if (id === -2) { values[i] = NaN; continue }
    const counts = coverage[id + 1]
    counts.total++
    const row = rows[values[i]]
    if (!row || row.zone !== design.areas[id]) { values[i] = NaN; continue }
    counts.visited++
    if (!uncertain[i]) counts.supported++
  }
  return { ...grid, coverage }
}

function cross(a: Position, b: Position, c: Position) {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)
}

/** Reject repeated vertices, backtracking edges and self-intersections (including touches). */
export function validPolygon(points: Position[]): boolean {
  const n = points.length
  if (n < 3 || n > 512) return false
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n], next = points[(i + 2) % n]
    if (a.x === b.x && a.z === b.z) return false
    if (Math.abs(cross(a, b, next)) < 1e-9 && (a.x - b.x) * (next.x - b.x) + (a.z - b.z) * (next.z - b.z) > 0) return false
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      const c = points[j], d = points[(j + 1) % n]
      if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
        Math.max(a.z, b.z) < Math.min(c.z, d.z) || Math.max(c.z, d.z) < Math.min(a.z, b.z)) continue
      if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return false
    }
  }
  return true
}
