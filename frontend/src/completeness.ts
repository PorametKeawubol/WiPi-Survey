import type { Point, Segment, Survey } from './types';
import { zoneAt } from './design';

// As on the signal map, a shared wall corner blocks the ray, but a wall
// touching the measurement or cell center is not between them.
function blocked(point: Point, dx: number, dz: number, walls: Segment[]) {
  for (const wall of walls) {
    const wx = wall.x2 - wall.x1, wz = wall.z2 - wall.z1;
    const det = dx * wz - dz * wx;
    if (!det) continue;
    const x = wall.x1 - point.x, z = wall.z1 - point.z;
    const t = (x * wz - z * wx) / det;
    if (t <= 1e-10 || t >= 1 - 1e-10) continue;
    const u = (x * dz - z * dx) / det;
    if (u >= -1e-10 && u <= 1 + 1e-10) return true;
  }
  return false;
}

export type CompletenessGrid = {
  cols: number;
  rows: number;
  visited: Uint8Array; // 0 missing, 1 sampled, 2 outside survey scope
  eligible: number;
  percent: number;
  missingArea: number;
};

/** Surveyed floor area estimated at cell centers, independently of signal quality. */
export function completeness({ width, height, walls, points, design }: Pick<Survey, 'width' | 'height' | 'walls' | 'points' | 'design'>, radius = 2): CompletenessGrid {
  const step = Math.max(0.5, Math.max(width, height) / 200);
  const cols = Math.ceil(width / step), rows = Math.ceil(height / step);
  const cellWidth = width / cols, cellHeight = height / rows;
  const total = cols * rows, visited = new Uint8Array(total);
  const nearby: Segment[] = [];
  let count = 0;
  let eligible = total;
  if (design?.areas.length) {
    const restricted = design.areas.some(area => !area.exclude);
    for (let i = 0; i < total; i++) {
      const zone = zoneAt(design, (i % cols + 0.5) * cellWidth, (Math.floor(i / cols) + 0.5) * cellHeight);
      if (zone ? zone.exclude : restricted) {
        visited[i] = 2;
        eligible--;
      }
    }
  }

  // Mark the union of the scan disks. Even on large floors, test the actual
  // center distance rather than automatically crediting a scan's own cell.
  for (const point of points) {
    if (count === eligible) break;
    if (design && zoneAt(design, point.x, point.z)?.exclude) continue;
    const left = point.x - radius, right = point.x + radius;
    const top = point.z - radius, bottom = point.z + radius;
    const firstCol = Math.max(0, Math.floor(left / cellWidth));
    const lastCol = Math.min(cols - 1, Math.floor(right / cellWidth));
    const firstRow = Math.max(0, Math.floor(top / cellHeight));
    const lastRow = Math.min(rows - 1, Math.floor(bottom / cellHeight));
    nearby.length = 0;
    for (const w of walls) {
      if (Math.max(w.x1, w.x2) >= left && Math.min(w.x1, w.x2) <= right &&
          Math.max(w.z1, w.z2) >= top && Math.min(w.z1, w.z2) <= bottom) nearby.push(w);
    }
    for (let row = firstRow; row <= lastRow; row++) {
      const dz = (row + 0.5) * cellHeight - point.z;
      for (let col = firstCol; col <= lastCol; col++) {
        const i = row * cols + col;
        if (visited[i]) continue;
        const dx = (col + 0.5) * cellWidth - point.x;
        if (dx * dx + dz * dz > radius * radius || blocked(point, dx, dz, nearby)) continue;
        visited[i] = 1;
        count++;
      }
    }
  }
  return { cols, rows, visited, eligible, percent: eligible ? Math.floor(100 * count / eligible) : 0,
    missingArea: width * height * (eligible - count) / total };
}
