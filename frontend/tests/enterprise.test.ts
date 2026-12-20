import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32 } from 'node:zlib'
import type { Point, Survey, VirtualAP, Zone } from '../src/types'
import { analyzeFloor, billOfMaterials, reportBlocks } from '../src/enterpriseReport'
import { wordFile } from '../src/enterpriseWord'

const thresholds = { rssi: -67, secondary: -72, snr: 20, utilization: 50, latency: 40, loss: 1, throughput: 50 }
function zone(name: string, start: number, end: number, exclude = false): Zone {
  return { name, exclude, thresholds: { ...thresholds, rssi: -60 }, users: 10, devices: 2, concurrency: .5, mbps: 3,
    polygon: [{ x: start, z: 0 }, { x: end, z: 0 }, { x: end, z: 6 }, { x: start, z: 6 }] }
}
function point(x: number, signal?: number): Point {
  return { id: String(x), x, z: 3, timestamp: 1700000000, scan_id: 3,
    aps: signal === undefined ? [] : [{ bssid: '00:01:02:03:04:05', ssid: 'Lab', band: '5 GHz', channel: 36, rssi_dbm: signal }] }
}
function ap(id: string, x: number, price: number, enabled = true): VirtualAP {
  return { id, x, z: 3, model: 'Test radio', enabled, price, height: 3, power: 15, gain: 4, band: '5', channel: 36,
    width: 20, azimuth: 90, tilt: 0, beamwidth: 100 }
}
function source(floor = '1'): Survey {
  return { id: `walk${floor}`, revision: 2, name: 'Lab', project: 'P', site: 'HQ', building: 'A', floor,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-02-01T00:00:00Z', width: 20, height: 6,
    points: [point(2, -64), point(4, -95), point(8), point(13, -67)], walls: [], doors: [], windows: [], thresholds,
    design: { areas: [zone('Office', 0, 10), zone('Stairs', 3, 5, true), zone('Empty', 15, 20)], ownership: {},
      height: 3, slab: 15, active: 1, scenarios: [{ name: 'Old', aps: [ap('old', 1, 3000)] },
        { name: 'Current', aps: [ap('a', 2, 1500.25), ap('off', 6, 999, false), ap('b', 11, 0)] }] } }
}

test('zone limits supersede floor limits; exclusions, missing samples and untouched rooms stay distinct', () => {
  const floor = analyzeFloor(source())
  assert.deepEqual(floor.signal, { passed: 1, failed: 1, unknown: 1 })
  assert.equal(floor.excluded, 1)
  assert.equal(floor.rooms[0].metrics.rssi.mean, -64)
  assert.equal(floor.rooms[0].metrics.rssi.worst?.point.x, 2)
  assert.equal(floor.rooms[1].count, 0)
  assert.equal(floor.rooms[2].metrics.rssi.passed, 1)
  assert.equal(floor.actions[0].key, 'rssi')
  assert.equal(floor.actions[0].room.zone?.name, 'Office')
  assert.ok(floor.actions.some(a => a.room.zone?.name === 'Empty' && a.key === 'survey'))
})

test('a known neighbor cannot satisfy coverage, and zero active throughput is still a failure', () => {
  const survey = source()
  survey.design!.ownership = { '00:01:02:03:04:05': 'neighbor' }
  survey.points[0].test = { timestamp: 1, target: 'peer', interface: 'wlan0', loss_pct: 0, throughput_mbps: 0, latency_ms: 40 }
  const floor = analyzeFloor(survey)
  assert.deepEqual(floor.signal, { passed: 0, failed: 0, unknown: 3 })
  assert.equal(floor.rooms[0].metrics.throughput.failed, 1)
  assert.equal(floor.rooms[0].metrics.loss.passed, 1)
  assert.ok(floor.actions.some(a => a.key === 'throughput'))
})

test('room scope applies to evidence and installation; BOM separates missing prices without counting disabled or inactive APs', () => {
  const first = source(), second = source('2')
  const office = analyzeFloor(first, 0)
  assert.deepEqual(office.signal, { passed: 0, failed: 1, unknown: 1 })
  assert.deepEqual(office.aps.map(a => a.id), ['a'])
  const bill = billOfMaterials([office, analyzeFloor(second)])
  assert.equal(bill.unpriced, 1)
  assert.equal(bill.subtotal, 3000.50)
  assert.deepEqual(bill.lines.map(l => [l.price, l.quantity]), [[1500.25, 2], [0, 1]])
})

test('radio ownership is case-insensitive and applies only to RF, not the active test path', () => {
  const survey = source()
  const point = survey.points[0]
  point.aps.push({ ...point.aps[0], bssid: 'AA:BB:CC:DD:EE:FF', rssi_dbm: -80 })
  point.test = { timestamp: 1, target: 'iperf', interface: 'wlan0', throughput_mbps: 70, latency_ms: 20, loss_pct: 2 }
  survey.design!.ownership = { 'aa:bb:cc:dd:ee:ff': 'mine' }
  const room = analyzeFloor(survey, 0).rooms[0]
  assert.equal(room.metrics.rssi.mean, -80)
  assert.equal(room.metrics.loss.failed, 1)
  assert.equal(room.metrics.throughput.passed, 1)
})

// Read the ZIP directory independently so a bad offset, truncated media or CRC error cannot pass as plain text.
async function wordParts(file: Blob) {
  const bytes = Buffer.from(await file.arrayBuffer())
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50)
  let pos = bytes.readUInt32LE(end + 16)
  const files = new Map<string, Buffer>()
  while (pos < end) {
    assert.equal(bytes.readUInt32LE(pos), 0x02014b50)
    const nameSize = bytes.readUInt16LE(pos + 28)
    const name = bytes.toString('utf8', pos + 46, pos + 46 + nameSize)
    const local = bytes.readUInt32LE(pos + 42)
    assert.equal(bytes.readUInt32LE(local), 0x04034b50)
    const from = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    const body = bytes.subarray(from, from + bytes.readUInt32LE(pos + 24))
    assert.equal(crc32(body), bytes.readUInt32LE(pos + 16))
    files.set(name, body)
    pos += 46 + nameSize + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32)
  }
  assert.equal(files.size, bytes.readUInt16LE(end + 10))
  return files
}

test('bilingual handover and executive templates use different sections and preserve Thai in the editable document', async () => {
  const floor = analyzeFloor(source())
  const options = { language: 'both', company: 'ACME & Co.', customer: '<ลูกค้า>', reference: 'R1', notes: '', date: '2026-05-01' } as const
  const image = { width: 1, height: 1, src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }
  const complete = reportBlocks([floor], { ...options, template: 'full', companyLogo: image, customerLogo: image }, new Map([[floor.survey.id, image]]))
  const summary = reportBlocks([floor], { ...options, template: 'summary' })
  assert.match(JSON.stringify(complete), /Bill of materials/)
  assert.doesNotMatch(JSON.stringify(summary), /Bill of materials/)
  const files = await wordParts(wordFile(complete))
  const text = files.get('word/document.xml')!.toString()
  const links = files.get('word/_rels/document.xml.rels')!.toString()
  for (let i = 1; i <= 3; i++) {
    assert.ok(text.includes(`r:embed="rId${i}"`))
    assert.ok(links.includes(`Target="media/image${i}.png"`))
    assert.equal(files.get(`word/media/image${i}.png`)!.toString('base64'), image.src.split(',')[1])
  }
  assert.match(text, /&lt;ลูกค้า&gt;/)
  assert.match(text, /ACME &amp; Co\./)
  assert.match(text, /รายการวัสดุ/)
  assert.match(files.get('_rels/.rels')!.toString(), /word\/document.xml/)
})
