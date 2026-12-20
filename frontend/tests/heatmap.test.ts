import assert from 'node:assert/strict'
import test from 'node:test'
import { grade, readings, samplesFor, surface, type Sample } from '../src/heatmapMath'
import type { AP, Point, Segment } from '../src/types'
import { legend, signalBand } from '../src/heatmap'

test('signal contours use inclusive thresholds and binary target mode overrides the bands', () => {
  const scale = { layer: 'rssi', target: -67, binary: false } as const
  assert.deepEqual([-90, -80, -75, -70, -67.01, -67, -60, -50, -30].map(signalBand), [0, 1, 2, 3, 3, 4, 5, 6, 6])
  assert.equal(legend(scale).steps, true)
  assert.equal(legend({ ...scale, smooth: true }).steps, false)
  assert.deepEqual(legend({ ...scale, binary: true }).colors, [legend(scale).colors[0], legend(scale).colors[6]])
  assert.equal(legend({ ...scale, layer: 'latency' }).bands, '')
})

const a: AP = { bssid: '08:00:20:01:02:03', ssid: 'Guest', band: '2.4GHz', channel: 1, rssi_dbm: -70, mon_snr_db: 27, qbss_util_pct: 52 }
const b: AP = { bssid: '24:36:48:59:60:71', ssid: '', band: '5GHz', channel: 36, rssi_dbm: -55, max_phy_mbps: 433 }
const p: Point = { id: 'A', x: 0.5, z: 0.5, scan_id: 1, aps: [a, b], timestamp: 123 }

test('missing monitor fields must not borrow readings from a weaker AP', () => {
  assert.deepEqual(readings(p), {
    rssi: -55, secondary: -70, snr: null, utilization: null, throughput: null, latency: null, loss: null,
  })
  const single = readings({ ...p, aps: [a] })
  assert.equal(single.utilization, 52)
  assert.equal(single.secondary, null)
  assert.equal(readings({ ...p, aps: [{ ...a, qbss_util_pct: 0, mon_snr_db: 0 }] }).snr, 0)
})

test('test results are not radio measurements and measured zero is not missing', () => {
  const measured = { ...p, aps: [], test: { timestamp: 123, interface: 'eth0', target: 'peer', latency_ms: null, throughput_mbps: 0, loss_pct: 100 } }
  assert.equal(samplesFor([measured], 'throughput', { ssid: 'Guest' }, -67)[0]!.value, 0)
  assert.equal(readings(measured).loss, 100)
  assert.equal(samplesFor([measured], 'loss', { testSource: 'eth0 → other' }, -67)[0]!.value, null)
  assert.equal(samplesFor([measured], 'dead', {}, -67)[0]!.value, null)
})

test('hidden SSIDs, explicit none, combined filters and the cutoff affect all RF layers', () => {
  assert.equal(samplesFor([p], 'phy', { ssid: '' }, -67)[0]!.value, 433)
  assert.equal(samplesFor([p], 'rssi', { bssids: new Set() }, -67)[0]!.value, null)
  assert.equal(samplesFor([p], 'secondary', { band: '2.4GHz', ssid: 'Guest' }, -67)[0]!.value, null)
  assert.equal(samplesFor([p], 'utilization', { cutoff: -70, bssids: new Set([a.bssid]) }, -67)[0]!.value, 52)
  assert.equal(samplesFor([p], 'coverage', { cutoff: -50 }, -67)[0]!.value, null)
  assert.equal(samplesFor([p], 'coverage', {}, -55)[0]!.value, 1)
  assert.equal(samplesFor([p], 'coverage', {}, -54)[0]!.value, 0)
})

test('overlap compares the selected AP with other radios, even outside its SSID', () => {
  const other = { ...b, band: a.band, channel: a.channel }
  assert.equal(samplesFor([{ ...p, aps: [a, other] }], 'overlap', { ssid: 'Guest' }, -67)[0]!.value, 1)
  assert.equal(samplesFor([p], 'overlap', {}, -67)[0]!.value, 0)
})

test('thresholds are inclusive; failure direction and unknowns differ by layer', () => {
  assert.equal(grade('rssi', -67, -67), true)
  assert.equal(grade('dead', -68, -67), false)
  assert.equal(grade('loss', 2, 1), false)
  assert.equal(grade('utilization', 0, 0), true)
  assert.equal(grade('latency', null, 20), null)
  assert.equal(grade('phy', 433, null), null)
})

const left: Sample = { point: p, value: -50 }
const right: Sample = { point: { ...p, id: 'B', x: 2.5 }, value: -80 }

test('inverse-distance surface honors exact readings, limits extrapolation and flags sparse cells', () => {
  const grid = surface({ width: 6, height: 1, walls: [] }, [left, right], 2, 'rssi', 6)
  assert.deepEqual(Array.from(grid.values), [-50, -65, -80, -80, -80, NaN])
  assert.equal(grid.uncertain[1], 0)
  assert.equal(grid.uncertain[3], 1)
  const count = surface({ width: 3, height: 1, walls: [] }, [{ ...left, value: 2 }, { ...right, value: 5 }], 3, 'coverage', 3)
  assert.ok([2, 5].includes(count.values[1]!))
})

test('recapturing the same place uses the latest reading without claiming more spatial support', () => {
  const newer = { point: { ...p, timestamp: 124 }, value: -80 }
  const grid = surface({ width: 2, height: 1, walls: [] }, [newer, left], 3, 'rssi', 2)
  assert.deepEqual(Array.from(grid.values), [-80, -80])
  assert.equal(grid.uncertain[1], 1)
})

test('walls block interpolation and unknown captures cannot turn into a pass', () => {
  const walls = [{ x1: 1, z1: 0, x2: 1, z2: 1 }]
  const grid = surface({ width: 3, height: 1, walls }, [left], 4, 'rssi', 3)
  assert.deepEqual(Array.from(grid.values), [-50, NaN, NaN])
  const gap = surface({ width: 3, height: 1, walls: [] }, [left, { ...right, value: null }], 4, 'rssi', 3)
  assert.ok(Number.isNaN(gap.values[2]))
})

const partition: Segment = { x1: 1, z1: 0, x2: 1, z2: 1, material: 'partition', loss_db: 5 }

test('primary, secondary and dead-zone estimates lose dB per crossing without changing measured grades', () => {
  const plan = { width: 3, height: 1, walls: [partition, { ...partition, x1: 2, x2: 2, loss_db: 8 }] }
  for (const layer of ['rssi', 'secondary', 'dead'] as const) {
    const samples = samplesFor([p], layer, {}, -67)
    const grid = surface(plan, samples, 4, layer, 3)
    assert.deepEqual(Array.from(grid.values), layer === 'secondary' ? [-70, -75, -83] : [-55, -60, -68])
    assert.equal(samples[0]!.value, layer === 'secondary' ? -70 : -55)
    if (layer === 'dead') {
      assert.equal(grade(layer, samples[0]!.value, -67), true)
      assert.equal(grade(layer, grid.values[2]!, -67), false)
    }
  }
})

test('a material preset applies in both directions, but parallel and out-of-path walls have no effect', () => {
  const walls: Segment[] = [
    { x1: 1, z1: 0, x2: 1, z2: 1, material: 'brick' },
    { x1: 0, z1: 0.5, x2: 3, z2: 0.5, material: 'concrete' },
    { x1: 2, z1: 0.6, x2: 2, z2: 1, material: 'block' },
  ]
  const plan = { width: 3, height: 1, walls }
  assert.deepEqual(Array.from(surface(plan, [left], 4, 'rssi', 3).values), [-50, -58, -58])
  assert.deepEqual(Array.from(surface(plan, [right], 4, 'rssi', 3).values), [-88, -80, -80])
})

test('loss applies before blending and cannot override exact readings or fill an unknown location', () => {
  const plan = { width: 3, height: 1, walls: [partition] }
  const both = surface(plan, [left, right], 4, 'rssi', 3)
  assert.deepEqual(Array.from(both.values), [-50, -67.5, -80])
  const unknown = surface(plan, [left, { ...right, value: null }], 4, 'rssi', 3)
  assert.ok(Number.isNaN(unknown.values[2]))
})

test('shared corners and reversed or overlapping segments count once at the highest loss, in either order', () => {
  const walls: Segment[] = [
    partition, { ...partition, z1: 1, z2: 0 }, { ...partition, z1: 0.5, loss_db: 7 },
    { ...partition, x2: 1.5, z1: 0.5, z2: 0, loss_db: 9 },
    { ...partition, x1: 2, x2: 2 },
  ]
  for (const segments of [walls, [...walls].reverse()]) {
    const grid = surface({ width: 3, height: 1, walls: segments }, [left], 4, 'rssi', 3)
    assert.deepEqual(Array.from(grid.values), [-50, -59, -64])
  }
})

test('zero loss and contacts at the sample or destination do not attenuate; block wins over a material', () => {
  const walls: Segment[] = [
    { ...partition, x1: 0.5, x2: 0.5 }, { ...partition, loss_db: 0 },
    { ...partition, x1: 1.5, x2: 1.5 }, { ...partition, x1: 2, x2: 2 },
    { ...partition, x1: 2, x2: 2, material: 'block' },
  ]
  const grid = surface({ width: 3, height: 1, walls }, [left], 4, 'rssi', 3)
  assert.deepEqual(Array.from(grid.values), [-50, -50, NaN])
})

test('non-RSSI layers retain wall boundaries rather than subtracting dB from unrelated units', () => {
  const plan = { width: 2, height: 1, walls: [partition] }
  for (const layer of ['latency', 'throughput', 'loss', 'snr', 'utilization', 'coverage', 'overlap', 'phy'] as const) {
    const grid = surface(plan, [{ point: p, value: 12 }], 4, layer, 2)
    assert.deepEqual(Array.from(grid.values), [12, NaN])
  }
})
