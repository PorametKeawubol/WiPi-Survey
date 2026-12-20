import test from 'node:test'
import assert from 'node:assert/strict'
import type { AP, Point, Survey } from '../src/types'
import { compare, csv, inventoryCsv, pointsCsv, summarize } from '../src/report'

const ap = (rssi: number, extra: Partial<AP> = {}): AP => ({
  bssid: '02:00:00:00:00:ab', ssid: 'Office', rssi_dbm: rssi, band: '5 GHz', channel: 36, ...extra,
})
const point = (x: number, ...aps: AP[]): Point => ({
  id: String(x), x, z: 0, timestamp: 1700000000 + x, scan_id: 1, aps,
})
const survey = (...points: Point[]): Survey => ({
  id: 'walk', revision: 1, name: 'Walk', project: 'Test', site: 'Headquarters', building: 'A', floor: '1',
  created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z', width: 50, height: 20,
  points, walls: [], windows: [], doors: [],
  thresholds: { rssi: -67, secondary: -72, snr: 20, utilization: 50, latency: 40, loss: 1, throughput: 50 },
})

test('coverage rates use known points only; gaps cannot become passes or failures', () => {
  const empty = summarize(survey())
  assert.equal(empty.stats.rssi.rate, null)
  assert.equal(empty.stats.rssi.status, 'Unknown')
  const partial = summarize(survey(point(0), point(1, ap(-67))))
  assert.equal(partial.stats.rssi.rate, 100)
  assert.equal(partial.stats.rssi.status, 'Incomplete')
  assert.equal(partial.stats.rssi.unknown, 1)
  assert.equal(partial.stats.secondary.rate, null)
  const mixed = summarize(survey(point(0), point(1, ap(-67)), point(2, ap(-75))))
  assert.equal(mixed.stats.rssi.rate, 50)
  assert.equal(mixed.stats.rssi.mean, -71)
  assert.equal(mixed.stats.rssi.status, 'Fail')
})

test('never substitute another AP’s monitor results or a PHY estimate for measured throughput', () => {
  const p = point(1, ap(-70, { bssid: '08:cc:dd:ee:ff:00', mon_snr_db: 35 }), ap(-50, { max_phy_mbps: 600 }))
  const { stats } = summarize(survey(p))
  assert.equal(stats.snr.mean, null)
  assert.equal(stats.throughput.mean, null)
  assert.equal(stats.rssi.status, 'Pass')
})

test('zeroes and equality count as measurements; upper and lower bounds differ', () => {
  const p = point(0, ap(-67, { qbss_util_pct: 50, mon_snr_db: 0 }))
  p.test = { target: '192.0.2.1', interface: 'eth0', timestamp: p.timestamp, latency_ms: 40, loss_pct: 0, throughput_mbps: 0 }
  const { stats } = summarize(survey(p))
  assert.equal(stats.utilization.status, 'Pass')
  assert.equal(stats.latency.status, 'Pass')
  assert.equal(stats.loss.mean, 0)
  assert.equal(stats.loss.status, 'Pass')
  assert.equal(stats.snr.status, 'Fail')
  assert.equal(stats.throughput.status, 'Fail')
})

test('inventory uses one row per BSSID, preserving the latest settings and strongest level', () => {
  const walk = survey(point(2, ap(-75, { channel: 40 })), point(1, ap(-50, { bssid: '02:00:00:00:00:AB' })))
  const { inventory } = summarize(walk)
  assert.equal(inventory.length, 1)
  assert.equal(inventory[0].peak, -50)
  assert.equal(inventory[0].ap.channel, 40)
  assert.equal(inventory[0].seen, 2)
})

test('before/after uses the after threshold, matching closest locations once within one metre', () => {
  const before = survey(point(1, ap(-70)), point(5, ap(-80)), point(10, ap(-50)))
  before.thresholds.rssi = -85
  const after = survey(point(1.7, ap(-30)), point(1.1, ap(-60)), point(6, ap(-85)), point(10), point(12, ap(-30)))
  const result = compare(before, summarize(after))
  assert.equal(result.before.stats.rssi.passed, 1)
  assert.deepEqual(result.matches.map(pair => [pair.afterIndex, pair.delta]), [[1, 10], [2, -5], [3, null]])
  assert.equal(result.meanDelta, 2.5)
  assert.equal(result.measured, 2)
})

test('same coordinates on different floors or scales are not comparable', () => {
  const current = summarize(survey(point(0, ap(-60))))
  const prior = survey(point(0, ap(-70)))
  for (const changed of [{ floor: 'B' }, { project: 'Other' }, { site: 'Branch' }, { width: 60 }]) {
    const result = compare({ ...prior, ...changed }, current)
    assert.equal(result.meanDelta, null)
    assert.equal(result.matches.length, 0)
  }
})

test('point export distinguishes zero change, missing signal and unmatched locations', () => {
  const before = survey(point(0, ap(-60)), point(2, ap(-50)))
  const after = summarize(survey(point(0, ap(-60)), point(2), point(5, ap(-60))))
  const rows = pointsCsv(after, compare(before, after)).split('\r\n')
  assert.ok(rows[1].endsWith(',"walk",1,0,-60,0'))
  assert.ok(rows[2].endsWith(',"walk",2,0,-50,'))
  assert.ok(rows[3].endsWith(',"walk",,,,'))
})

test('CSV quotes delimiters, neutralizes formulas in text, and preserves numbers and blanks', () => {
  assert.equal(csv([['a,"b"\nค', '=1+2', ' \t@SUM()', '+10', '-2', '＝2', -67, 0, null]]),
    `\uFEFF"a,""b""\nค","'=1+2","' \t@SUM()","'+10","'-2","'＝2",-67,0,\r\n`)
  const p = point(1, ap(-62, { ssid: '=bad()', vendor: '@vendor' }))
  p.note = '\t=bad()'
  const report = summarize(survey(p))
  assert.ok(inventoryCsv(report).includes(`"'=bad()"`))
  assert.ok(inventoryCsv(report).includes(`"'@vendor"`))
  assert.ok(pointsCsv(report).includes(`"'\t=bad()"`))
  assert.ok(pointsCsv(report).includes(',-62,'))
})
