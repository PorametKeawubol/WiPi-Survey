import type { Segment } from './types'

// Position, unit tangent and extent in image pixels. Thickness is only used
// while tracing, not as a physical dimension or a guess at the material.
type Stroke = { x: number; z: number; dx: number; dz: number; length: number; thickness: number }
type Track = { center: number; n: number; sum: number; moment: number; size: number; slope: number }

// Bound the pairwise work even on a page of hatching or dense furniture.
const candidateLimit = 1600
const wallLimit = 500
const longestFirst = (a: Stroke, b: Stroke) => b.length - a.length

// Sweep perpendicular to each family of strokes. Fit the center of each dark
// span, rather than its edges, so a solid wall only produces one candidate.
// The transposed sweep covers steep lines with the same pixel tolerances.
function sweep(ink: Uint8Array, width: number, height: number, vertical: boolean, minRun: number, lines: Stroke[]) {
  const steps = vertical ? height : width
  const span = vertical ? width : height
  const stride = vertical ? 1 : width
  const maxSize = Math.max(24, Math.max(width, height) * 0.04)
  let prev: Track[] = []
  let next: Track[] = []
  let count = 0

  function finish(t: Track, end: number) {
    if (t.n < minRun || Math.abs(t.slope) > 1.02) return
    const scale = Math.sqrt(1 + t.slope * t.slope)
    const thickness = t.size / (t.n * scale)
    const length = (t.n - 1) * scale
    if (length < thickness * 2) return
    const first = t.sum / t.n - t.slope * (t.n - 1) / 2
    const start = end - t.n
    lines.push({
      x: vertical ? first : start, z: vertical ? start : first,
      dx: (vertical ? t.slope : 1) / scale, dz: (vertical ? 1 : t.slope) / scale,
      length, thickness,
    })
    if (lines.length >= candidateLimit * 2) lines.sort(longestFirst).length = candidateLimit
  }

  for (let i = 0; i < steps; i++) {
    const base = vertical ? i * width : i
    let p = 0
    let used = 0
    for (let j = 0; j < span;) {
      if (!ink[base + j * stride]) { j++; continue }
      const start = j++
      while (j < span && ink[base + j * stride]) j++
      const size = j - start
      if (size > maxSize) continue
      const center = (start + j - 1) / 2
      // Both lists are ordered by the transverse coordinate. Every track
      // is consumed at most once per step, even for a checkerboard image.
      while (p < count && prev[p].center < center - 1.5) finish(prev[p++], i)
      const t = next[used++] ??= { center: 0, n: 0, sum: 0, moment: 0, size: 0, slope: 0 }
      const old = p < count ? prev[p] : undefined
      if (old && old.center <= center + 1.5
        && Math.abs(old.size / old.n - size) <= Math.max(2, size * 0.4)
        && (old.n < 5 || Math.abs(center - old.sum / old.n - old.slope * (old.n + 1) / 2) <= 1.5)) {
        p++
        const n = old.n + 1
        t.n = n
        t.sum = old.sum + center
        t.moment = old.moment + old.n * center
        t.size = old.size + size
        // Least-squares slope for consecutive samples at 0, 1, ..., n-1.
        t.slope = 12 * (t.moment - (n - 1) * t.sum / 2) / (n * (n * n - 1))
      } else {
        t.n = 1
        t.sum = center
        t.moment = t.slope = 0
        t.size = size
      }
      t.center = center
    }
    while (p < count) finish(prev[p++], i)
    count = used
    const swap = prev
    prev = next
    next = swap
  }
  for (let p = 0; p < count; p++) finish(prev[p], steps)
}

// A crossing hides the center of a stroke. Look for ink through the gap;
// a few isolated marks in an otherwise blank doorway aren't enough.
function continuous(line: Stroke, from: number, to: number, ink: Uint8Array, width: number, spacing: number) {
  if (to - from <= 4) return true
  if (to - from > 64) return false

  function covered(offset: number, padding: number, allowance: number) {
    const startX = line.x - line.dz * offset, startZ = line.z + line.dx * offset
    for (let t = from + 1 - padding; t < to - 0.5 + padding; t++) {
      const x = Math.round(startX + line.dx * t)
      const z = Math.round(startZ + line.dz * t)
      if ((x < 0 || x >= width || !ink[z * width + x]) && --allowance < 0) return false
    }
    return true
  }

  if (covered(0, 0, 3)) return true
  // The inner edge at a hollow T is broken across the stem, but its
  // parallel outer edge continues on both sides of the junction.
  if (line.thickness <= 3.5 && to - from <= spacing + 3) {
    for (let d = 2; d <= spacing; d++) {
      if (covered(d, 6, 0) || covered(-d, 6, 0)) return true
    }
  }
  return false
}

function merge(lines: Stroke[], ink: Uint8Array, width: number, spacing: number) {
  const joined: Stroke[] = []
  for (const candidate of lines) {
    let current = candidate
    for (let i = joined.length - 1; i >= 0; i--) {
      // Project the shorter stroke onto the longer one's axis. Checking
      // both ends rejects lines that merely meet at a shallow angle.
      const other = joined[i]
      const a = current.length >= other.length ? current : other
      const b = a === current ? other : current
      const sin = a.dx * b.dz - a.dz * b.dx
      if (Math.abs(sin) >= 0.06) continue
      const x = b.x - a.x, z = b.z - a.z
      const offset = a.dx * z - a.dz * x
      if (Math.abs(offset) > 2 || Math.abs(offset + sin * b.length) > 2) continue
      const start = x * a.dx + z * a.dz
      const end = start + (a.dx * b.dx + a.dz * b.dz) * b.length
      const low = Math.min(start, end), high = Math.max(start, end)
      if (high < 0 && !continuous(a, high, 0, ink, width, spacing)) continue
      if (low > a.length && !continuous(a, a.length, low, ink, width, spacing)) continue
      const shift = Math.min(low, 0)
      a.x += shift * a.dx
      a.z += shift * a.dz
      a.length = Math.max(high, a.length) - shift
      joined.splice(i, 1)
      current = a
    }
    joined.push(current)
  }
  return joined
}

// Two thin, parallel edges with matching extents describe one hollow wall.
// Only pair once, so a row of parallel strokes cannot collapse transitively.
function pairOutlines(lines: Stroke[], maxSpacing: number) {
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i]
    if (a.thickness > 3.5) continue
    let match = -1, distance = Infinity
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j]
      if (b.thickness > 3.5 || Math.abs(a.length - b.length) > 2 * maxSpacing) continue
      const sin = a.dx * b.dz - a.dz * b.dx
      if (Math.abs(sin * b.length) > 2) continue
      const x = b.x - a.x, z = b.z - a.z
      const offset = a.dx * z - a.dz * x + sin * b.length / 2
      if (Math.abs(offset) > maxSpacing || Math.abs(offset) >= Math.abs(distance)) continue
      const from = x * a.dx + z * a.dz
      const to = from + (a.dx * b.dx + a.dz * b.dz) * b.length
      if (Math.abs(Math.min(from, to)) > maxSpacing || Math.abs(Math.max(from, to) - a.length) > maxSpacing) continue
      match = j
      distance = offset
    }
    if (match < 0) continue
    a.x -= a.dz * distance / 2
    a.z += a.dx * distance / 2
    a.thickness = Math.abs(distance) + (a.thickness + lines[match].thickness) / 2
    lines.splice(match, 1)
  }
}

function snap(a: Stroke, walls: Stroke[], width: number, height: number): Segment {
  let start = 0, end = a.length
  let nearestStart = Infinity, nearestEnd = Infinity
  for (const b of walls) {
    const sin = a.dx * b.dz - a.dz * b.dx
    if (Math.abs(sin) < 0.4) continue
    const x = b.x - a.x, z = b.z - a.z
    const alongB = (x * a.dz - z * a.dx) / sin
    const marginB = 3 + a.thickness / (2 * Math.abs(sin))
    if (alongB < -marginB || alongB > b.length + marginB) continue
    const alongA = (x * b.dz - z * b.dx) / sin
    const tolerance = Math.min(a.length / 3, 3 + b.thickness / (2 * Math.abs(sin)))
    if (Math.abs(alongA) <= tolerance && Math.abs(alongA) < nearestStart) {
      start = alongA
      nearestStart = Math.abs(alongA)
    }
    if (Math.abs(alongA - a.length) <= tolerance && Math.abs(alongA - a.length) < nearestEnd) {
      end = alongA
      nearestEnd = Math.abs(alongA - a.length)
    }
  }
  return {
    x1: Math.max(0, Math.min(width - 1, a.x + start * a.dx)),
    z1: Math.max(0, Math.min(height - 1, a.z + start * a.dz)),
    x2: Math.max(0, Math.min(width - 1, a.x + end * a.dx)),
    z2: Math.max(0, Math.min(height - 1, a.z + end * a.dz)),
  }
}

export function tracePlan(rgba: Uint8ClampedArray, width: number, height: number, sensitivity = 50): Segment[] {
  const level = Math.min(100, Math.max(0, sensitivity)) / 100
  const ink = new Uint8Array(width * height)
  const darkness = (255 - (80 + 145 * level)) * 255 * 100
  let count = 0
  for (let i = 0, p = 0; i < ink.length; i++, p += 4) {
    // Composite over white: a transparent black background is not ink.
    const luminance = 30 * rgba[p] + 59 * rgba[p + 1] + 11 * rgba[p + 2]
    if ((25500 - luminance) * rgba[p + 3] >= darkness) {
      ink[i] = 1
      count++
    }
  }
  if (!count || count === ink.length) return []
  const size = Math.max(width, height)
  const minLength = Math.max(22 - 10 * level, size * (0.032 - 0.02 * level))
  const minRun = Math.max(11, Math.ceil(minLength / 2))
  const lines: Stroke[] = []
  sweep(ink, width, height, false, minRun, lines)
  sweep(ink, width, height, true, minRun, lines)
  lines.sort(longestFirst)
  if (lines.length > candidateLimit) lines.length = candidateLimit
  const spacing = Math.max(10, size * 0.0125)
  const walls = merge(lines, ink, width, spacing).filter(line => line.length >= minLength).sort(longestFirst)
  pairOutlines(walls, spacing)
  if (walls.length > wallLimit) walls.length = wallLimit
  return walls.map(wall => snap(wall, walls, width, height))
}
