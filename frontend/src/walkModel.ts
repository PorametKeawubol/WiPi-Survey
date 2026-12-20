import type { AP, Point, Scan, Segment, Survey } from './types';

export type Position = Pick<Point, 'x' | 'z'>;
type Size = Pick<Survey, 'width' | 'height'>;
export const kinds = ['walls', 'windows', 'doors'] as const;
export type Kind = typeof kinds[number];
export type Selection = { kind: Kind; index: number };
export const pointLimit = 3000;
export const labels = ['project', 'site', 'building', 'floor', 'name'] as const;
export type Details = Pick<Survey, typeof labels[number]> & Size;

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function calibratedSize({ width, height }: Size, a: Position, b: Position, metres: number): Size {
  const distance = Math.hypot(a.x - b.x, a.z - b.z);
  if (!distance) throw new Error('Mark two different reference points.');
  return { width: width * metres / distance, height: height * metres / distance };
}

export function resize(survey: Survey, { width, height }: Size): Survey {
  if (!(width >= 0.1 && height >= 0.1 && width <= 10_000 && height <= 10_000)) {
    throw new Error('Both floor dimensions must be between 0.1 and 10,000 m.');
  }
  if (width === survey.width && height === survey.height) return survey;
  const x = (value: number) => value / survey.width * width;
  const z = (value: number) => value / survey.height * height;
  const move = (s: Segment) => ({ ...s, x1: x(s.x1), z1: z(s.z1), x2: x(s.x2), z2: z(s.z2) });
  return {
    ...survey, width, height,
    design: survey.design && {
      ...survey.design,
      areas: survey.design.areas.map(area => ({ ...area, polygon: area.polygon.map(p => ({ x: x(p.x), z: z(p.z) })) })),
      scenarios: survey.design.scenarios.map(plan => ({
        ...plan, aps: plan.aps.map(ap => ({ ...ap, x: x(ap.x), z: z(ap.z) })),
      })),
    },
    points: survey.points.map(p => ({ ...p, x: x(p.x), z: z(p.z) })),
    walls: survey.walls.map(move), windows: survey.windows.map(move), doors: survey.doors.map(move),
  };
}

export function hitSegment(survey: Survey, p: Position, radius: number) {
  let nearest: Selection | undefined;
  for (const kind of kinds) {
    survey[kind].forEach(({ x1, z1, x2, z2 }, index) => {
      const dx = x2 - x1, dz = z2 - z1;
      const projection = ((p.x - x1) * dx + (p.z - z1) * dz) / (dx * dx + dz * dz || 1);
      const t = Math.min(1, Math.max(0, projection));
      const distance = Math.hypot(p.x - x1 - t * dx, p.z - z1 - t * dz);
      if (distance <= radius) {
        nearest = { kind, index };
        radius = distance;
      }
    });
  }
  return nearest;
}

// Explicit allowlist: monitor traces and future live-only fields must not enter surveys.
function radio(ap: AP): AP {
  const { bssid, ssid, band, channel, rssi_dbm, vendor, oui_vendor, ap_name, ap_model, wifi_gen, security,
    physical_ap_id, mon_snr_db, mon_noise_dbm, mon_retry_pct, qbss_utilization_pct, qbss_util_pct,
    max_phy_mbps, channel_width_mhz, width_mhz, source, radio_id, rssi_raw_dbm, calibration,
    mon_radio_id, mon_rssi_raw_dbm, mon_rssi_dbm, mon_calibration } = ap;
  return { bssid, ssid, band, channel, rssi_dbm, vendor, oui_vendor, ap_name, ap_model, wifi_gen, security,
    physical_ap_id, mon_snr_db, mon_noise_dbm, mon_retry_pct, qbss_utilization_pct, qbss_util_pct,
    max_phy_mbps, channel_width_mhz, width_mhz, source, radio_id, rssi_raw_dbm, calibration,
    mon_radio_id, mon_rssi_raw_dbm, mon_rssi_dbm, mon_calibration };
}

export function measurement(survey: Survey, id: string, position: Position,
  scan: Pick<Scan, 'scan_id' | 'timestamp_unix' | 'aps' | 'associated_bssid'>): Point {
  const { scan_id, timestamp_unix: timestamp } = scan;
  if (!(timestamp > 0 && scan_id > 0) || survey.points.some(p => p.scan_id === scan_id && p.timestamp === timestamp)) {
    throw new Error('No new scan received. Wait for the next scan.');
  }
  return { id, ...position, scan_id, timestamp, associated_bssid: scan.associated_bssid, aps: scan.aps.map(radio) };
}
