import assert from 'node:assert/strict';
import test from 'node:test';
import { calibratedSize, resize, measurement, hitSegment } from '../src/walkModel';
import type { Survey } from '../src/types';

const floor: Survey = {
  id: 'a', revision: 1, project: 'Project', site: 'Site', building: 'Office', floor: '1', name: 'Before',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', width: 12, height: 8,
  thresholds: { rssi: -65, snr: 20, secondary: -72, utilization: 60, latency: 10, loss: 1, throughput: 50 },
  walls: [{ x1: 0, z1: 0, x2: 12, z2: 8 }], windows: [], doors: [{ x1: 2, z1: 0, x2: 4, z2: 0 }],
  points: [{ id: 'p', x: 6, z: 6, timestamp: 123, scan_id: 34, aps: [] }],
};

test('diagonal calibration keeps all annotations on the same image pixels', () => {
  const size = calibratedSize(floor, { x: 1, z: 1 }, { x: 4, z: 5 }, 10);
  const changed = resize(floor, size);
  assert.deepEqual([changed.width, changed.height], [24, 16]);
  assert.deepEqual(changed.points[0], { ...floor.points[0], x: 12, z: 12 });
  assert.deepEqual(changed.walls[0], { x1: 0, z1: 0, x2: 24, z2: 16 });
  assert.equal(changed.doors[0].x2, 8);
  assert.equal(floor.points[0].x, 6);
  assert.throws(() => calibratedSize(floor, { x: 1, z: 1 }, { x: 1, z: 1 }, 10));
});

test('touch selection selects the nearest finite segment, not its extension', () => {
  assert.deepEqual(hitSegment(floor, { x: 3, z: 0.05 }, 0.15), { kind: 'doors', index: 0 });
  assert.equal(hitSegment(floor, { x: 8, z: 0.05 }, 0.15), undefined);
});

test('capture uses radio time, allows scan ID restart and never saves client traces', () => {
  const scan = { scan_id: 1, timestamp_unix: 127, associated_bssid: '00:22:33:44:55:66',
    aps: [{ bssid: '00:11:22:33:44:55', ssid: 'Example', source: 'scan', rssi_raw_dbm: -64, calibration: { offset_db: 3 },
    band: '5GHz', channel: 36, rssi_dbm: -61, oui_vendor: 'Aruba', mon_client_list: ['client'], mon_snr_db: 19, qbss_util_pct: 0 }] };
  const point = measurement(floor, 'b', { x: 4, z: 2 }, scan);
  assert.equal(point.timestamp, 127);
  assert.equal(point.associated_bssid, '00:22:33:44:55:66');
  assert.equal(point.aps[0].rssi_raw_dbm, -64);
  assert.deepEqual(point.aps[0].calibration, { offset_db: 3 });
  assert.equal(point.aps[0].mon_snr_db, 19);
  assert.equal(point.aps[0].oui_vendor, 'Aruba');
  assert.equal(point.aps[0].qbss_util_pct, 0);
  assert.equal('mon_client_list' in point.aps[0], false);
  assert.throws(() => measurement(floor, 'c', { x: 2, z: 0 }, { ...scan, scan_id: 34, timestamp_unix: 123 }));
});
