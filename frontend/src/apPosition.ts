import type { AP, Point } from './types';

export type APEstimate = {
  ap: AP;
  x: number;
  z: number;
  count: number;
  support: 'Fair' | 'Low';
  vendor: string;
};

type Sample = { point: Point; ap: AP };

function manufacturer(ap: AP): string {
  const oui = ap.oui_vendor?.trim();
  if (oui && !/^unknown$/i.test(oui)) return oui;
  // Older surveys only stored a vendor hint. Never infer it from a private MAC.
  const global = /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(ap.bssid) && ap.bssid !== '00:00:00:00:00:00' &&
    (parseInt(ap.bssid.slice(0, 2), 16) & 3) === 0;
  const vendor = ap.vendor?.trim();
  return global && vendor && !/^unknown$/i.test(vendor) ? vendor : 'Unknown/local';
}

function hasSpread(samples: Sample[]): boolean {
  const first = samples[0].point;
  let dx = 0, dz = 0, longest = 0;
  for (const { point } of samples) {
    const x = point.x - first.x, z = point.z - first.z;
    const squared = x * x + z * z;
    if (squared > longest) {
      longest = squared;
      dx = x;
      dz = z;
    }
  }
  const minArea = 0.75 * Math.sqrt(longest);
  if (!samples.some(({ point }) => Math.abs(dx * (point.z - first.z) - dz * (point.x - first.x)) >= minArea)) return false;
  if (longest >= 4) return true;
  // A central first point can hide a 2 m span. Only a small disc of half-metre bins remains here.
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i].point;
    for (let j = i + 1; j < samples.length; j++) {
      const b = samples[j].point;
      if ((a.x - b.x) ** 2 + (a.z - b.z) ** 2 >= 4) return true;
    }
  }
  return false;
}

export function estimateAPs(points: Point[], matches?: (ap: AP) => boolean): APEstimate[] {
  const radios = new Map<string, { latest: Sample; bins: Map<string, Sample> }>();
  for (const point of points) {
    const bin = `${Math.floor(point.x * 2)},${Math.floor(point.z * 2)}`;
    for (const ap of point.aps) {
      if (!ap.bssid || !Number.isFinite(ap.rssi_dbm) || (matches && !matches(ap))) continue;
      const id = ap.bssid.toLowerCase();
      let radio = radios.get(id);
      const previous = radio?.bins.get(bin);
      if (previous && previous.point.timestamp > point.timestamp) continue;
      const sample = { point, ap };
      if (!radio) {
        radio = { latest: sample, bins: new Map() };
        radios.set(id, radio);
      } else if (point.timestamp >= radio.latest.point.timestamp) radio.latest = sample;
      radio.bins.set(bin, sample);
    }
  }

  const estimates: APEstimate[] = [];
  for (const { bins, latest } of radios.values()) {
    if (bins.size < 3) continue;
    const samples = [...bins.values()];
    if (!hasSpread(samples)) continue;
    samples.sort((a, b) => b.ap.rssi_dbm - a.ap.rssi_dbm);
    const peak = samples[0].ap.rssi_dbm;
    const spread = peak - samples[samples.length - 1].ap.rssi_dbm;
    if (spread < 3) continue;
    let x = 0, z = 0, total = 0;
    for (let i = 0; i < Math.min(12, samples.length); i++) {
      const { ap, point } = samples[i];
      const weight = 10 ** ((ap.rssi_dbm - peak) / 15);
      x += point.x * weight;
      z += point.z * weight;
      total += weight;
    }
    estimates.push({ ap: latest.ap, x: x / total, z: z / total, count: bins.size,
      support: bins.size >= 6 && spread >= 8 ? 'Fair' : 'Low', vendor: manufacturer(latest.ap) });
  }
  return estimates;
}
