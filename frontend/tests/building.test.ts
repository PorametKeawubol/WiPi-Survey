import assert from 'node:assert/strict'
import test from 'node:test'
import { levels, footprint, placement, layoutOf } from '../src/buildingModel'

const item = (floor: string, id = floor, updated_at = '2026-03-01') => ({ project: 'A', site: 'Site', building: 'HQ', floor, updated_at, id, name: 'walk', width: 20, height: 10 })

test('separate nearby sites, do not stack duplicate surveys as levels, choose current and latest elsewhere', () => {
  const current = item('2', 'inspect')
  const floors = levels(current, [item('G'), item('B1'), item('B2'), item('10'), item('2'), current,
    item('10', 'new', '2026-04-01'), { ...item('3'), project: 'B' }, { ...item('4'), building: 'Annex' }, { ...item('5'), site: 'Elsewhere' }])
  assert.deepEqual(floors.map(s => s.survey.id), ['new', 'inspect', 'G', 'B1', 'B2'])
  assert.equal(floors[1].choices.length, 2)
})

test('saved order and offsets survive new surveys and include every rotated corner', () => {
  const layout = [{ floor: 'G', x: 0, z: 0, rotation: 0 }, { floor: '2', x: -5, z: 1, rotation: 90 }]
  const ground = item('G')
  const floors = levels(ground, [item('3'), ground, item('2'), item('2', 'latest', '2026-04-01')], layout)
  assert.deepEqual(floors.map(r => r.survey.id), ['G', 'latest', '3'])
  assert.deepEqual(layoutOf(floors).slice(0, 2), layout)
  const box = footprint(floors)
  assert.deepEqual(box, { left: -15, top: 0, width: 35, height: 21 })
  assert.deepEqual(placement(floors[1], box), { width: 35, height: 21, x: 10, z: 1, rotation: 90 })
  assert.equal(placement(floors[0], box).x, 15)
})

test('offsets use one metric origin and hidden floors do not shrink the stack', () => {
  const [a,b,c] = levels(item('1'), [item('1'), item('2'), item('3')])
  assert.deepEqual(footprint([{ ...a, x: -4, z: 3 }, b, { ...c, x: 60, visible: false }]), { left: -4, top: 0, width: 24, height: 13 })
})
