import type { Segment } from './types'
import type { Position } from './walkModel'

export function snap(p: Position, lines: Segment[], tolerance: number): Position {
  let nearest = p, best = tolerance ** 2
  for (const w of lines) {
    const dx = w.x2 - w.x1, dz = w.z2 - w.z1
    const length2 = dx * dx + dz * dz
    if (!length2) continue
    const t = Math.min(1, Math.max(0, ((p.x - w.x1) * dx + (p.z - w.z1) * dz) / length2))
    const x = w.x1 + t * dx, z = w.z1 + t * dz
    const d = (p.x - x) ** 2 + (p.z - z) ** 2
    if (d <= best) { best = d; nearest = { x, z } }
  }
  return nearest
}

// Subtract already drawn spans along each detected axis. Never extend or replace a
// manual wall, or fill a marked door/window when tracing the same plan again.
export function additions(lines: Segment[], existing: Segment[], tolerance: number) {
  const result: Segment[] = []
  const known = existing.slice()
  for (const line of lines) {
    const a = snap({ x: line.x1, z: line.z1 }, known, tolerance)
    const b = snap({ x: line.x2, z: line.z2 }, known, tolerance)
    const length = Math.hypot(b.x - a.x, b.z - a.z)
    if (length <= tolerance) continue
    const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length
    const spans: [number, number][] = []
    for (const w of known) {
      const x1 = w.x1 - a.x, z1 = w.z1 - a.z, x2 = w.x2 - a.x, z2 = w.z2 - a.z
      if (Math.abs(dx * z1 - dz * x1) > tolerance || Math.abs(dx * z2 - dz * x2) > tolerance) continue
      const u = dx * x1 + dz * z1, v = dx * x2 + dz * z2
      if (Math.max(u, v) > 0 && Math.min(u, v) < length) spans.push([Math.min(u, v), Math.max(u, v)])
    }
    function add(from: number, to: number) {
      if (to - from <= tolerance) return
      const piece = { x1: a.x + from * dx, z1: a.z + from * dz,
        x2: to === length ? b.x : a.x + to * dx, z2: to === length ? b.z : a.z + to * dz }
      result.push(piece)
      known.push(piece)
    }
    let cursor = 0
    for (const [start, end] of spans.sort((u, v) => u[0] - v[0])) {
      add(cursor, start)
      cursor = Math.max(cursor, end)
    }
    add(cursor, length)
  }
  return result
}
