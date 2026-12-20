import test from 'node:test'
import assert from 'node:assert/strict'
import { additions, snap } from '../src/wallEditor'
import { resize } from '../src/walkModel'
import { wallLoss } from '../src/materials'
import type { Survey } from '../src/types'

const line = (x1: number, x2: number, z = 2) => ({ x1, z1: z, x2, z2: z })

test('redetecting a plan preserves manual walls and door openings, including reversed endpoints', () => {
  const known = [line(4, 0), line(8, 7)]
  const traced = additions([line(0, 10), line(10, 0)], known, .05)
  assert.deepEqual(traced, [line(4, 7), line(8, 10)])
  assert.deepEqual(additions([line(0, 10, 2.02)], known.concat(traced), .05), [])
  assert.deepEqual(additions([line(0, 10, 2.3)], known, .05), [line(0, 10, 2.3)])
})

test('snap joins endpoints or a T-junction without jumping across a gap', () => {
  const existing = [line(0, 6)]
  assert.deepEqual(snap({ x: 3, z: 1.97 }, existing, .1), { x: 3, z: 2 })
  assert.deepEqual(snap({ x: 6.04, z: 2.02 }, existing, .1), { x: 6, z: 2 })
  assert.deepEqual(snap({ x: 7, z: 2 }, existing, .1), { x: 7, z: 2 })
})

test('resizing preserves material overrides, zero is not a default, old walls stay opaque', () => {
  const w = { ...line(1, 4), material: 'brick' as const, loss_db: 0 }
  const resized = resize({ width: 8, height: 4, walls: [w], doors: [], windows: [], points: [] } as unknown as Survey, { width: 16, height: 8 })
  assert.deepEqual(resized.walls[0], { ...line(2, 8, 4), material: 'brick', loss_db: 0 })
  assert.equal(wallLoss(resized.walls[0]), 0)
  assert.equal(wallLoss(line(1, 2)), Infinity)
})
