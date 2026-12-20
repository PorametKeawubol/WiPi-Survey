import assert from 'node:assert/strict';
import test from 'node:test';
import { completeness } from '../src/completeness';
import type { Design, Point, Zone } from '../src/types';
import { zoneAt } from '../src/design';

function scan(x: number, z = 0.25): Point {
  return { x, z, id: `${x},${z}`, timestamp: 123, scan_id: 1, aps: [] };
}

const strip = { width: 3, height: 0.5, walls: [], points: [scan(0.25)] };

test('an excluded boundary wins over requirements; no eligible cells is not a completed walk', () => {
  const zone = (left: number, right: number, exclude: boolean): Zone => ({
    name: 'Area', exclude, users: 1, devices: 1, concurrency: 1, mbps: 1,
    thresholds: { rssi: -67, secondary: -75, snr: 25, latency: 50, loss: 1, throughput: 25, utilization: 60 },
    polygon: [{ x: left, z: 0 }, { x: right, z: 0 }, { x: right, z: 1 }, { x: left, z: 1 }],
  });
  const design: Design = { areas: [zone(0, 2.5, false), zone(1, 2, true)], active: 0,
    height: 3, slab: 15, ownership: {}, scenarios: [{ name: 'A', aps: [] }] };
  assert.equal(zoneAt(design, 1, 0)?.exclude, true);
  const grid = completeness({ ...strip, design }, 0.5);
  assert.deepEqual([...grid.visited], [1, 1, 2, 2, 0, 2]);
  assert.equal(grid.percent, 66);
  assert.equal(grid.missingArea, 0.25);
  assert.equal(completeness({ ...strip, design, points: [scan(1)] }).percent, 0);
  design.areas = [zone(0, 3, true)];
  assert.equal(completeness({ ...strip, design }).eligible, 0);
});

test('an empty floor is entirely unvisited, including fractional edge cells', () => {
  const result = completeness({ width: 1.2, height: 0.7, walls: [], points: [] });
  assert.equal(result.percent, 0);
  assert.equal(result.missingArea, 0.84);
  assert.deepEqual([...result.visited], [0, 0, 0, 0, 0, 0]);
});

test('a no-AP scan counts once, including centers exactly at the selected radius', () => {
  const result = completeness({ ...strip, points: [scan(0.25), scan(0.25)] });
  assert.equal(result.percent, 83);
  assert.equal(result.missingArea, 0.25);
  assert.deepEqual([...result.visited], [1, 1, 1, 1, 1, 0]);
  assert.equal(completeness(strip, 1).percent, 50);
  assert.equal(completeness(strip, 3).percent, 100);
});

test('a wall blocks only intersecting rays and a second visible scan fills the gap', () => {
  const plan = { width: 2, height: 1, points: [scan(0.75)], walls: [{ x1: 1, z1: 0, x2: 1, z2: 0.45 }] };
  const result = completeness(plan);
  assert.deepEqual([...result.visited], [1, 1, 0, 0, 1, 1, 1, 0]);
  assert.equal(result.percent, 62);
  assert.equal(result.missingArea, 0.75);
  assert.equal(completeness({ ...plan, points: [...plan.points, scan(1.75)] }).missingArea, 0);
});

test('fractional bounds use actual cell dimensions and Euclidean distance', () => {
  const result = completeness({ width: 1.2, height: 0.8, walls: [], points: [scan(0, 0)] }, 1);
  assert.deepEqual([...result.visited], [1, 1, 0, 1, 1, 0]);
  assert.equal(result.percent, 66);
  assert.equal(result.missingArea, 0.32);
});

test('large sparse floors only credit centers in range and never round away the last gap', () => {
  const points = Array.from({ length: 199 }, (_, i) => scan(25 + i * 50, 0.25));
  const plan = { width: 10000, height: 0.5, walls: [], points };
  const result = completeness(plan);
  assert.equal(result.percent, 99);
  assert.equal(result.missingArea, 25);
  assert.equal(completeness({ ...plan, points: [scan(0)] }).missingArea, 5000);
});
