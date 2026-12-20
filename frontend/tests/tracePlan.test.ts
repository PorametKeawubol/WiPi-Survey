import assert from 'node:assert/strict'
import test from 'node:test'
import { tracePlan } from '../src/tracePlan'
import type { Segment } from '../src/types'

function plan(width = 240, height = 160) {
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
  function rect(x: number, z: number, w: number, h: number, gray = 0, alpha = 255) {
    for (let y = z; y < z + h; y++) {
      for (let i = x; i < x + w; i++) {
        const p = 4 * (y * width + i)
        pixels[p] = pixels[p + 1] = pixels[p + 2] = gray
        pixels[p + 3] = alpha
      }
    }
  }
  return { rect, trace: (sensitivity?: number) => tracePlan(pixels, width, height, sensitivity) }
}

// Segment order and the choice of start end don't affect the resulting wall.
function hasWall(lines: Segment[], x: number, z: number, endX: number, endZ: number, tolerance = 1) {
  const near = (a: number, b: number, c: number, d: number) => Math.hypot(a - c, b - d) <= tolerance
  assert.ok(lines.some(({ x1, z1, x2, z2 }) =>
    (near(x1, z1, x, z) && near(x2, z2, endX, endZ)) || (near(x2, z2, x, z) && near(x1, z1, endX, endZ))),
  `Missing (${x},${z})–(${endX},${endZ}) in ${JSON.stringify(lines)}`)
}

test('thick room corners and T junctions meet at the stroke centers without duplicate walls', () => {
  const { rect, trace } = plan()
  rect(10, 10, 221, 9)
  rect(10, 140, 221, 9)
  rect(10, 10, 9, 139)
  rect(222, 10, 9, 139)
  rect(116, 10, 9, 139)
  const walls = trace()
  assert.equal(walls.length, 5)
  hasWall(walls, 14, 14, 226, 14)
  hasWall(walls, 14, 144, 226, 144)
  for (const x of [14, 120, 226]) hasWall(walls, x, 14, x, 144)
})

test('bridges a small scan break but leaves a doorway open', () => {
  const { rect, trace } = plan()
  rect(10, 40, 45, 7)
  rect(58, 41, 48, 7)
  rect(127, 40, 97, 7)
  const walls = trace()
  assert.equal(walls.length, 2)
  hasWall(walls, 10, 43, 105, 44)
  hasWall(walls, 127, 43, 223, 43)
})

test('pairs nearby outline strokes, leaving a separate parallel wall intact', () => {
  const { rect, trace } = plan()
  for (const z of [20, 28, 60, 68]) rect(20, z, 200, 1)
  const walls = trace()
  assert.equal(walls.length, 2)
  hasWall(walls, 20, 24, 219, 24)
  hasWall(walls, 20, 64, 219, 64)
})

test('an unbroken outer edge and interrupted inner edge at a hollow T give one centerline', () => {
  const { rect, trace } = plan()
  rect(16, 10, 209, 1)
  rect(16, 18, 101, 1)
  rect(124, 18, 101, 1)
  rect(116, 18, 1, 120)
  rect(124, 18, 1, 120)
  const walls = trace()
  hasWall(walls, 16, 14, 224, 14)
  hasWall(walls, 120, 14, 120, 137)
  assert.equal(walls.length, 2)
})

test('a crossing does not cut a thick slanted wall into duplicate segments', () => {
  const { rect, trace } = plan()
  rect(0, 68, 240, 13)
  for (let i = 0; i <= 138; i++) rect(12 + i, 5 + i, 1, 9)
  const walls = trace()
  hasWall(walls, 12, 9, 150, 147)
  hasWall(walls, 0, 74, 239, 74)
  assert.equal(walls.length, 2)
})

test('dark dots in a doorway must not justify filling the gap', () => {
  const { rect, trace } = plan()
  rect(10, 40, 90, 5)
  rect(120, 40, 90, 5)
  for (let x = 101; x < 120; x += 3) rect(x, 42, 1, 1)
  const walls = trace()
  hasWall(walls, 10, 42, 99, 42)
  hasWall(walls, 120, 42, 209, 42)
  assert.equal(walls.length, 2)
})

test('fits shallow and steep diagonals and counts a 45 degree wall only once', () => {
  const { rect, trace } = plan()
  for (let i = 0; i <= 100; i++) {
    rect(5 + i, 15 + Math.round(i * 0.37), 1, 5)
    rect(135 + Math.round(i * 0.42), 140 - i, 3, 1)
    if (i <= 80) rect(5 + i, 155 - i, 1, 1)
  }
  const walls = trace()
  assert.equal(walls.length, 3)
  hasWall(walls, 5, 17, 105, 54)
  hasWall(walls, 136, 140, 178, 40)
  hasWall(walls, 5, 155, 85, 75)
})

test('ignores transparent ink, speckle and small printed letters', () => {
  const { rect, trace } = plan()
  assert.deepEqual(trace(), [])
  rect(5, 120, 230, 10, 0, 0)
  for (let x = 10; x <= 220; x += 10) {
    rect(x, 40, 7, 1)
    rect(x, 45, 6, 1)
    rect(x, 40, 1, 10)
  }
  for (let i = 0; i < 100; i++) rect((i * 23) % 240, (i * 17) % 160, 1, 1)
  assert.deepEqual(trace(), [])
})

test('increasing sensitivity recovers faint walls, including at the border', () => {
  const { rect, trace } = plan()
  rect(0, 159, 240, 1, 185)
  assert.deepEqual(trace(0), [])
  const walls = trace(100)
  assert.equal(walls.length, 1)
  hasWall(walls, 0, 159, 239, 159, 0)
})
