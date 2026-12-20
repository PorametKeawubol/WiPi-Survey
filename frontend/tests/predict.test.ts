import assert from 'node:assert/strict'
import test from 'node:test'
import { assess, buildingRF, predict, sharesChannel } from '../src/predict'
import { autoPlace, planChannels, tunePower } from '../src/planner'
import { configure, library } from '../src/apLibrary'
import type { Design, Survey, VirtualAP, Zone } from '../src/types'

const ap: VirtualAP = { id: 'a', model: 'UniFi U6 Pro', band: '5', channel: 36, width: 20, x: 2, z: 5,
  height: 1.2, gain: 6, power: 16, beamwidth: 360, azimuth: 0, tilt: 0, enabled: true, price: 0 }
const thresholds = { rssi: -67, secondary: -75, snr: 25, utilization: 60, latency: 50, loss: 1, throughput: 25 }
const room: Zone = { name: 'Hall', exclude: false, thresholds, users: 100, devices: 2, concurrency: 0.5, mbps: 5,
  polygon: [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }] }
const design: Design = { areas: [room], scenarios: [{ name: 'A', aps: [ap] }], active: 0, ownership: {}, height: 3, slab: 17 }
const survey: Survey = { id: 's', name: 'Office', project: '', site: '', building: '', floor: 'G', updated_at: '', created_at: '', revision: 1,
  width: 10, height: 10, walls: [], doors: [], windows: [], design, thresholds, points: [] }
const wall = { x1: 5, z1: 0, x2: 5, z2: 10, material: 'brick' as const }
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`)

test('ray losses use materials once per crossing, openings override walls, disabled radios do not emit', () => {
  const clear = predict(survey, [ap], 8, 5)
  const blocked = { ...survey, walls: [wall, wall] }
  close(clear - predict(blocked, [ap], 8, 5), 8)
  close(clear - predict({ ...blocked, doors: [{ ...wall, loss_db: 1 }] }, [ap], 8, 5), 1)
  close(clear - predict({ ...survey, walls: [{ ...wall, loss_db: 13 }] }, [ap], 8, 5), 13)
  assert.equal(predict(survey, [{ ...ap, enabled: false }], 8, 5), -Infinity)
  assert.equal(predict({ ...survey, walls: [{ ...wall, material: 'block' }] }, [ap], 8, 5), -Infinity)
})

test('antenna pattern follows azimuth, tilt, height, frequency and power', () => {
  const face = { ...ap, beamwidth: 60 }
  const level = predict(survey, [face], 8, 5)
  close(level - predict(survey, [{ ...face, azimuth: 30 }], 8, 5), 3)
  close(level - predict(survey, [{ ...face, tilt: 30 }], 8, 5), 3)
  close(level - predict(survey, [{ ...face, power: 11 }], 8, 5), 5)
  assert.ok(predict(survey, [{ ...face, height: 8 }], 8, 5) < level)
  assert.ok(predict(survey, [{ ...face, band: '2.4', channel: 1 }], 8, 5) > level)
})

test('alignment rotates AP origins and headings; each lower storey supplies its own height and slab loss', () => {
  const top = { ...survey, floor: '2', design: { ...design, scenarios: [{ name: 'A', aps: [{ ...ap, beamwidth: 60 }] }] } }
  const middle = { ...survey, floor: '1', design: { ...design, height: 4, slab: 11, scenarios: [{ name: 'Empty', aps: [] }] } }
  const rf = buildingRF([{ survey: top, x: 10, z: 0, rotation: 90 }, { survey: middle, x: 0, z: 0, rotation: 0 }, { survey, x: 0, z: 0, rotation: 0 }], 2)
  const other = rf.foreign[0]
  close(other.x, 5); close(other.z, 2); close(other.height, 8.2); close(other.azimuth, 90)
  close(predict(survey, [{ ...other, power: ap.power }], 5, 8) - rf.signal(other, 5, 8), 28)
})

test('capacity is shared across rooms and restricted by airtime; failure removes coverage and served load', () => {
  const full = assess(survey, [ap])
  close(full.demand, 500); close(full.coverage, 100)
  assert.ok(full.served > 0 && full.served < full.demand)
  const left = { ...room, polygon: room.polygon.map(p => ({ ...p, x: p.x / 2 })) }
  const split = { ...survey, design: { ...design, areas: [left, { ...room, name: 'Right' }] } }
  const divided = assess(split, [ap])
  close(divided.demand, 1000); close(divided.served, full.served)
  const failed = assess(survey, [{ ...ap, enabled: false }])
  assert.equal(failed.served, 0); assert.equal(failed.coverage, 0)
  const paired = [{ ...ap, width: 80 }, { ...ap, id: 'b', x: 8, width: 80, channel: 40 }]
  assert.ok(assess(survey, planChannels(survey, paired)).served > assess(survey, paired).served)
})

test('planner avoids exclusions, protects existing APs, fills wall shadows and adds capacity in dense areas', () => {
  const excluded = { ...room, exclude: true, polygon: room.polygon.map(p => ({ ...p, x: 4 + p.x / 5 })) }
  const floor = { ...survey, design: { ...design, areas: [room, excluded] }, walls: [{ ...wall, material: 'block' as const }] }
  const planned = autoPlace(floor, [ap], ap, 6)
  assert.deepEqual(planned[0], ap)
  assert.ok(planned.every(a => a.x < 4 || a.x > 6))
  assert.ok(planned.some(a => a.x > 6))
  assert.ok(assess(floor, planned).coverage > assess(floor, [ap]).coverage)
  assert.ok(autoPlace(survey, [], ap, 6).length > autoPlace({ ...survey, design: { ...design, areas: [] } }, [], ap, 6).length)
})

test('bonded radios share a channel even when primaries differ; adjacent blocks do not', () => {
  const bonded = { ...ap, width: 80, channel: 48 }
  assert.equal(sharesChannel(bonded, ap), true)
  assert.equal(sharesChannel(bonded, { ...ap, channel: 52 }), false)
  const low = { ...ap, band: '2.4' as const, channel: 1 }
  assert.equal(sharesChannel(low, { ...low, channel: 3 }), true)
  assert.equal(sharesChannel(low, { ...low, channel: 6 }), false)
  assert.equal(sharesChannel(low, { ...low, band: '6' }), false)
})

test('an exclusion masking the whole floor is not reported as good coverage', () => {
  const masked = { ...survey, design: { ...design, areas: [room, { ...room, exclude: true }] } }
  const report = assess(masked, [ap])
  assert.equal(report.samples, 0)
  assert.equal(report.served, 0)
  assert.ok(report.surface.values.every(Number.isNaN))
  assert.deepEqual(autoPlace(masked, [], ap, 4), [])
})

test('power optimization trims excess margin while retaining service; band changes respect model limits', () => {
  const tuned = tunePower(survey, [ap])
  assert.ok(tuned[0].power < ap.power)
  close(assess(survey, tuned).coverage, 100)
  const directional = library.find(m => m.name === 'UniFi U7 Outdoor')!
  const next = configure({ ...ap, width: 160, power: 26 }, directional, '2.4')
  assert.equal(next.gain, 8); assert.equal(next.beamwidth, 90); assert.equal(next.width, 40)
  assert.ok(next.power <= 23 && next.channel <= 13)
})
