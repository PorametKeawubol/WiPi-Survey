import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AP } from '../src/types'
import { groupRadios, overlaps } from '../src/radio'

function ap(bssid: string, fields: Partial<AP> = {}): AP {
  return {
    bssid, ssid: 'Office', vendor: 'Example', rssi_dbm: -52,
    band: '2.4GHz', channel: 1, width_mhz: 20,
    physical_ap_id: '11:22:33:44@2.4GHz', ...fields,
  }
}

const office = ap('00:11:22:33:44:10')
const guest = ap('02:11:22:33:44:11', { ssid: 'Guest', rssi_dbm: -55 })
const five = ap('00:11:22:33:44:12', { band: '5GHz', channel: 36, physical_ap_id: '11:22:33:44@5GHz' })

test('groups related virtual BSSIDs, but not an anonymous second band', () => {
  const groups = groupRadios([office, guest, five])
  assert.equal(groups.length, 2)
  const shared = groups.find(group => group.aps.includes(office))!
  assert.deepEqual(new Set(shared.aps), new Set([office, guest]))
  assert.equal(shared.confidence, 'Medium')
  assert.match(shared.reason, /channel/i)
  assert.equal(groups.find(group => group.aps.includes(five))?.confidence, 'Unknown')
})

test('matching device name, vendor and related addresses link bands even when received power differs', () => {
  const aps = [office, guest, { ...five, rssi_dbm: -73 }].map(radio => ({ ...radio, ap_name: 'West-17' }))
  const groups = groupRadios(aps)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].confidence, 'High')
  assert.match(groups[0].reason, /West-17/)
  assert.equal(groups[0].id, groupRadios([...aps].reverse())[0].id)
  assert.deepEqual(groupRadios([]), [])
})

test('an inherited middle-byte fingerprint is not a device identity', () => {
  for (const conflict of [
    { bssid: '10:11:22:33:44:11' }, { bssid: '00:11:22:33:44:80' }, { bssid: 'invalid' },
    { channel: 6 }, { rssi_dbm: -76 }, { vendor: 'Other' }, { ssid: office.ssid },
    { ap_name: 'South' },
  ]) {
    const groups = groupRadios([{ ...office, ap_name: 'North' }, { ...guest, ap_name: 'North', ...conflict }])
    assert.equal(groups.length, 2, JSON.stringify(conflict))
    assert.notEqual(groups[0].id, groups[1].id)
  }
})

test('avoids transitive joins across a wide signal range', () => {
  const distant = ap('00:11:22:33:44:13', { ssid: 'Staff', rssi_dbm: -62 })
  const middle = { ...guest, rssi_dbm: -57 }
  for (const order of [[middle, office, distant], [distant, middle, office]]) {
    assert.ok(!groupRadios(order).some(group => group.aps.includes(office) && group.aps.includes(distant)))
  }
})

test('overlap compares spectrum, not just channel numbers', () => {
  assert.equal(overlaps(office, guest), true)
  assert.equal(overlaps(office, { ...guest, channel: 3 }), true)
  assert.equal(overlaps(office, { ...guest, channel: 6 }), false)
  assert.equal(overlaps(office, { ...five, band: '6GHz', channel: 1 }), false)
  assert.equal(overlaps(office, { ...guest, channel: 0 }), null)
  assert.equal(overlaps(office, { ...guest, channel: 6, width_mhz: 40 }), null)
  assert.equal(overlaps({ ...office, width_mhz: 40 }, { ...guest, channel: 6 }), true)
})

test('bonded channel edges use the standard blocks rather than symmetric primary padding', () => {
  const wide = { ...five, width_mhz: 80, channel: 48 }
  assert.equal(overlaps(wide, five), true)
  assert.equal(overlaps(wide, { ...five, channel: 52 }), false)
  const upper = { ...five, channel: 149, width_mhz: 80 }
  assert.equal(overlaps(upper, { ...five, channel: 161 }), true)
  const six = { ...five, band: '6GHz', channel: 33, width_mhz: 320 }
  assert.equal(overlaps(six, { ...six, channel: 1, width_mhz: 20 }), null)
  assert.equal(overlaps(six, { ...six, channel: 61, width_mhz: 20 }), true)
  assert.equal(overlaps(six, { ...six, channel: 97, width_mhz: 20 }), false)
})
