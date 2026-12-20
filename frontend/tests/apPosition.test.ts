import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateAPs } from '../src/apPosition';
import type { AP, Point } from '../src/types';

const radio: AP = {
  bssid: '00:1a:2b:3c:4d:5e', ssid: 'Office', band: '5 GHz', channel: 36, rssi_dbm: -60, vendor: 'Legacy',
};

function scan(x: number, z: number, rssi: number, timestamp = 1): Point {
  return { id: `${x},${z},${timestamp}`, x, z, timestamp, scan_id: timestamp, aps: [{ ...radio, rssi_dbm: rssi }] };
}

const triangle = [scan(0, 0, -60), scan(2, 0, -45), scan(1, 0.75, -60)];

test('requires three distinct half-metre bins, two metres of span, lateral spread and 3 dB variation', () => {
  const [origin, east, north] = triangle;
  assert.deepEqual(estimateAPs([origin, east, scan(0.49, 0.49, -40)]), []);
  assert.deepEqual(estimateAPs([origin, scan(1.99, 0, -45), north]), []);
  assert.deepEqual(estimateAPs([origin, east, scan(1, 0.74, -50)]), []);
  assert.deepEqual(estimateAPs([origin, scan(2, 0, -58), north]), []);
  assert.equal(estimateAPs([origin, scan(2, 0, -57), north])[0].support, 'Low');
});

test('uses the maximum pairwise span even when the first point is central', () => {
  const result = estimateAPs([scan(1, 1, -45), scan(0, 0, -60), scan(2, 0, -60)]);
  assert.ok(Math.abs(result[0].x - 1) < 1e-10);
});

test('weights stronger locations and replaces, rather than accumulating, repeat captures', () => {
  const [initial] = estimateAPs(triangle);
  assert.ok(Math.abs(initial.x - 21 / 12) < 1e-10);
  assert.ok(Math.abs(initial.z - 0.75 / 12) < 1e-10);
  // Tilting the baseline within its bin drops the third point below 0.75 m of lateral spread.
  assert.deepEqual(estimateAPs([...triangle, scan(2.25, 0.25, -75, 3)]), []);
  const revision = scan(2.25, 0, -75, 3);
  revision.aps[0].bssid = radio.bssid.toUpperCase();
  revision.aps[0].channel = 44;
  const [updated] = estimateAPs([...triangle, revision, scan(2, 0, -30, 2)]);
  assert.equal(updated.count, 3);
  assert.equal(updated.ap.channel, 44);
  assert.ok(Math.abs(updated.x - 1.225 / 2.1) < 1e-10);
  assert.ok(Math.abs(updated.z - 0.75 / 2.1) < 1e-10);
  assert.deepEqual(estimateAPs([...triangle, scan(2, 0, -60, 4)]), []);
});

test('uses all bins for support but only the strongest twelve for the centroid', () => {
  const points = Array.from({ length: 12 }, (_, i) => scan(i % 4, Math.floor(i / 4), -60));
  const [result] = estimateAPs([scan(40, 12, -68), ...points]);
  assert.equal(result.count, 13);
  assert.equal(result.support, 'Fair');
  assert.equal(result.x, 1.5);
  assert.equal(result.z, 1);
  assert.equal(estimateAPs([...points, scan(40, 12, -67)])[0].support, 'Low');
  assert.equal(estimateAPs([...points.slice(0, 4), scan(40, 12, -68)])[0].support, 'Low');
  assert.equal(estimateAPs([...points.slice(0, 5), scan(40, 12, -68)])[0].support, 'Fair');
});

test('keeps co-located BSSIDs separate and applies filters to readings before testing eligibility', () => {
  const points = triangle.map(p => ({ ...p, aps: [p.aps[0], { ...p.aps[0], bssid: '00:1a:2b:3c:4d:5f', channel: 40 }] }));
  assert.deepEqual(estimateAPs(points).map(e => e.ap.channel), [36, 40]);
  assert.deepEqual(estimateAPs(points, ap => ap.channel === 40).map(e => e.ap.channel), [40]);
  assert.deepEqual(estimateAPs(points, ap => ap.rssi_dbm > -50), []);
});

test('prefers the direct OUI vendor and limits legacy attribution to global unicast addresses', () => {
  function vendor(fields: Partial<AP>) {
    return estimateAPs(triangle.map(p => ({ ...p, aps: [{ ...p.aps[0], ...fields }] })))[0].vendor;
  }
  const local = '02:1a:2b:3c:4d:5e';
  assert.equal(vendor({ oui_vendor: 'IEEE name' }), 'IEEE name');
  assert.equal(vendor({}), 'Legacy');
  assert.equal(vendor({ oui_vendor: null }), 'Legacy');
  assert.equal(vendor({ vendor: 'Unknown' }), 'Unknown/local');
  assert.equal(vendor({ vendor: undefined }), 'Unknown/local');
  assert.equal(vendor({ bssid: local }), 'Unknown/local');
  assert.equal(vendor({ bssid: local, oui_vendor: 'Verified' }), 'Verified');
  assert.equal(vendor({ bssid: 'ff:ff:ff:ff:ff:ff' }), 'Unknown/local');
});
