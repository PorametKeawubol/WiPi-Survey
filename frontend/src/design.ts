import type { Design, Survey, Zone } from './types'

export function getDesign(survey: Survey): Design {
  return survey.design ?? {
    areas: [], scenarios: [{ name: 'Plan A', aps: [] }], active: 0,
    height: 3.5, slab: 18, ownership: {},
  }
}

// Include boundary points, including horizontal edges and shared corners.
export function inside(zone: Zone, x: number, z: number): boolean {
  const vertices = zone.polygon
  let contained = false
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const a = vertices[j], b = vertices[i]
    const dx = b.x - a.x, dz = b.z - a.z
    const cross = dx * (z - a.z) - dz * (x - a.x)
    if (Math.abs(cross) <= 1e-9 && (x - a.x) * (x - b.x) <= 0 && (z - a.z) * (z - b.z) <= 0) return true
    if ((a.z > z) !== (b.z > z) && cross / dz > 0) contained = !contained
  }
  return contained
}

export function zoneAt(design: Design, x: number, z: number): Zone | undefined {
  let first: Zone | undefined
  for (const area of design.areas) {
    if ((area.exclude || !first) && inside(area, x, z)) {
      if (area.exclude) return area
      first = area
    }
  }
  return first
}
