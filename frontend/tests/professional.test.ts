import test from 'node:test'
import assert from 'node:assert/strict'
import type { AP, Point, Survey, Zone } from '../src/types'
import { getDesign } from '../src/design'
import { analyze, healthGrid, radioList, validPolygon } from '../src/professionalModel'

const a = '02:00:00:00:00:ab', b = '04:00:00:00:00:cd'
const ap = (bssid: string, rssi_dbm: number): AP => ({
  bssid, ssid: 'Main', rssi_dbm, band: '5GHz', channel: 36, mon_snr_db: 25, qbss_util_pct: 50,
})
const point = (x: number, associated_bssid?: string): Point => ({
  id: `p${x}`, x, z: 2, timestamp: x, scan_id: x, associated_bssid, aps: [ap(a, -65), ap(b, -55)],
})
const survey = (...points: Point[]): Survey => ({
  id: 's', revision: 1, name: 'Plan', project: 'Project', site: 'HQ', building: 'A', floor: '1',
  created_at: '', updated_at: '', width: 12, height: 5, points, walls: [], doors: [], windows: [],
  thresholds: { rssi: -67, secondary: -72, snr: 25, utilization: 50, latency: 40, loss: 1, throughput: 50 },
})
const area = (x: number, end: number, exclude = false): Zone => ({
  name: exclude ? 'Void' : 'Lab', exclude, users: 10, devices: 2, concurrency: 0.5, mbps: 5,
  polygon: [{ x, z: 0 }, { x: end, z: 0 }, { x: end, z: 5 }, { x, z: 5 }],
  thresholds: { ...survey().thresholds, rssi: -50 },
})

test('association uses only recorded BSSIDs in capture order; gaps and exclusions break a sequence', () => {
  const s = survey(point(6, b), point(1, a), point(2, a.toUpperCase()), point(5, a), point(3), point(4, b), point(7, a))
  const design = getDesign(s)
  design.areas = [area(4.5, 5.5, true)]
  const { rows } = analyze(s, design, 'all')
  assert.deepEqual(rows.map(row => row.associated), [a, a, null, b, b, a])
  assert.deepEqual(rows.filter(row => row.changed).map(row => row.point.x), [7])
  assert.equal(rows[0].linked?.rssi_dbm, -65)
  assert.equal(rows[2].linked, undefined)
})

test('per-area compliance uses all seven criteria, treats missing as unknown, and excludes voids', () => {
  const complete = point(9)
  complete.test = { timestamp: 9, interface: 'wlan1', target: 'peer', latency_ms: 40, loss_pct: 0, throughput_mbps: 50 }
  const s = survey(point(1), point(2), point(7), complete)
  const design = getDesign(s)
  design.areas = [area(0, 6), area(1.5, 2.5, true)]
  const result = analyze(s, design, 'all')
  assert.deepEqual(result.rows.map(row => row.status), ['Fail', 'Incomplete', 'Pass'])
  assert.deepEqual(result.rows[0].failures, ['rssi'])
  assert.equal(result.rows[0].known, 4)
  assert.equal(result.rows[0].zone, design.areas[0])
  assert.equal(result.rows[1].zone, undefined)
  assert.equal(result.rows[2].values.loss, 0)
  complete.test.loss_pct = 2
  complete.test.throughput_mbps = 0
  assert.deepEqual(analyze(s, design, 'all').rows[2].failures, ['loss', 'throughput'])
})

test('shared edges count once, exclusions override, and tied captures cannot establish change order', () => {
  const s = survey(point(1, a), point(3, b), { ...point(4, a), timestamp: 3 }, point(5, b), point(7, a))
  const design = getDesign(s)
  design.areas = [area(0, 3), area(3, 8), area(7, 8, true)]
  const { rows, changes, excluded } = analyze(s, design, 'all')
  assert.equal(changes, 0)
  assert.equal(excluded, 1)
  assert.equal(rows[1].zone, design.areas[0])
  assert.equal(rows[2].zone, design.areas[1])
  const { coverage } = healthGrid(s, design, rows)
  const [outside, first, second, hole] = coverage
  assert.equal(first.total * 4, outside.total * 3)
  assert.equal(first.total * 4, second.total * 3)
  assert.equal(hole.total, 0)
})

test('support requires two distinct nearby locations and discloses unmeasured floor', () => {
  const s = survey(point(1), point(2))
  const design = getDesign(s)
  const { coverage: [floor] } = healthGrid(s, design, analyze(s, design, 'all').rows)
  assert.ok(floor.total > floor.visited)
  assert.ok(floor.visited > floor.supported)
  assert.ok(floor.supported > 0)
})

test('ownership filters RF without assigning path tests or rewriting recorded association', () => {
  const s = survey(point(2, b))
  const design = getDesign(s)
  design.ownership = { [a]: 'mine', [b]: 'neighbor' }
  s.points[0].aps[0].bssid = a.toUpperCase()
  const { rows: [row] } = analyze(s, design, 'mine')
  assert.equal(row.values.rssi, -65)
  assert.equal(row.values.secondary, null)
  assert.equal(row.associated, b)
  assert.equal(row.linked?.rssi_dbm, -55)
  assert.equal(analyze(s, design, 'unknown').rows[0].status, 'Unknown')
  assert.equal(s.points[0].aps.length, 2)
})

test('inventory deduplicates case and retains recorded associations missing from scans', () => {
  const absent = '06:00:00:00:01:01'
  const s = survey(point(1, absent), point(2, a))
  s.points[1].aps[0] = ap(a.toUpperCase(), -40)
  const radios = radioList(analyze(s, getDesign(s), 'all').rows)
  assert.deepEqual(radios.map(r => r.bssid).sort(), [a, b, absent])
  assert.equal(radios.find(r => r.bssid === absent)?.ap, undefined)
  assert.equal(radios.find(r => r.bssid === a)?.peak, -40)
})

test('spatial support stops at walls and zones, excludes holes, and cannot double-count repeat visits', () => {
  const s = survey(point(1), point(4), { ...point(1), timestamp: 10, id: 'repeat' })
  s.walls = [{ x1: 1.4, z1: 0, x2: 1.4, z2: 5 }]
  const design = getDesign(s)
  design.areas = [area(0, 4.5), area(2.5, 3.5, true)]
  const { rows } = analyze(s, design, 'all')
  const grid = healthGrid(s, design, rows)
  const at = (x: number) => Math.floor(2 * grid.height / s.height) * grid.width + Math.floor(x * grid.width / s.width)
  assert.equal(rows[grid.values[at(1)]].point.id, 'repeat')
  assert.equal(grid.uncertain[at(1)], 1)
  for (const x of [1.7, 3, 5, 11]) assert.ok(Number.isNaN(grid.values[at(x)]))
})

test('rejects degenerate and crossed outlines without disallowing concave rooms', () => {
  const [p, q, r, s] = area(1, 6).polygon
  assert.equal(validPolygon([p, q]), false)
  assert.equal(validPolygon([p, q, p, r]), false)
  assert.equal(validPolygon([p, q, s, { x: 4, z: 5 }]), false)
  assert.equal(validPolygon([p, q, { x: 3, z: 0 }]), false)
  assert.equal(validPolygon([p, q, r, { x: 4, z: 2 }, s]), true)
})
