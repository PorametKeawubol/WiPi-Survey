import type { AP, Survey, Thresholds } from './types'
import { grade, lowerIsBetter, readings } from './heatmapMath'
import { groupRadios } from './radio'

type Metric = keyof Thresholds
type Status = 'Unknown' | 'Incomplete' | 'Pass' | 'Fail'
interface Criterion {
  key: Metric
  label: string
  unit: string
  advice: string
}

export const criteria: Criterion[] = [
  { key: 'rssi', label: 'Primary RSSI', unit: 'dBm', advice: 'Check for obstructions and survey adjacent rooms before moving or adding an access point.' },
  { key: 'secondary', label: 'Secondary RSSI', unit: 'dBm', advice: 'Check overlap between neighboring cells. Verify a second radio serves the intended network before testing roaming.' },
  { key: 'snr', label: 'Signal-to-noise ratio', unit: 'dB', advice: 'Check the noise floor and channel activity at the affected locations. Recheck after adjusting channel assignments.' },
  { key: 'utilization', label: 'Channel utilization', unit: '%', advice: 'Measure again at peak load. Check competing transmitters and channel widths before changing the channel plan.' },
  { key: 'latency', label: 'Latency', unit: 'ms', advice: 'Compare with a wired test to the same peer to distinguish RF delay from path congestion.' },
  { key: 'loss', label: 'Packet loss', unit: '%', advice: 'Repeat the test on the same interface and inspect link quality and congestion along the path.' },
  { key: 'throughput', label: 'Throughput', unit: 'Mbps', advice: 'Check the peer and wired uplink for bottlenecks, then retest the wireless path.' },
]

interface Stats {
  passed: number
  failed: number
  unknown: number
  rate: number | null
  mean: number | null
  status: Status
  worstIndex: number | null
}

type Values = Record<Metric, number | null>
interface InventoryEntry {
  ap: AP
  timestamp: number
  peak: number | null
  seen: number
}
export interface Report {
  survey: Survey
  values: Values[]
  stats: Record<Metric, Stats>
  inventory: InventoryEntry[]
  groups: { confidence: string; aps: AP[] }[]
  paths: string[]
}

function evaluate(rule: Criterion, rows: Values[], limits: Thresholds): Stats {
  let passed = 0, failed = 0, total = 0
  let worst: number | null = null, worstIndex: number | null = null
  rows.forEach((row, index) => {
    const value = row[rule.key]
    if (value === null) return
    total += value
    if (grade(rule.key, value, limits[rule.key])) passed++
    else failed++
    if (worst === null || (lowerIsBetter(rule.key) ? value > worst : value < worst)) {
      worst = value
      worstIndex = index
    }
  })
  const known = passed + failed
  const unknown = rows.length - known
  return {
    passed, failed, unknown, worstIndex,
    mean: known ? total / known : null,
    rate: known ? 100 * passed / known : null,
    status: !known ? 'Unknown' : failed ? 'Fail' : unknown ? 'Incomplete' : 'Pass',
  }
}

export function summarize(survey: Survey, limits = survey.thresholds): Report {
  const values = survey.points.map(point => readings(point))
  const stats = {} as Record<Metric, Stats>
  for (const rule of criteria) stats[rule.key] = evaluate(rule, values, limits)

  const entries = new Map<string, InventoryEntry>()
  const paths = new Set<string>()
  for (const point of survey.points) {
    if (point.test) paths.add(`${point.test.interface} → ${point.test.target}`)
    for (const ap of point.aps) {
      const key = ap.bssid.toLowerCase()
      const peak = Number.isFinite(ap.rssi_dbm) ? ap.rssi_dbm : null
      const entry = entries.get(key)
      if (!entry) {
        entries.set(key, { ap, timestamp: point.timestamp, seen: 1, peak })
        continue
      }
      entry.seen++
      if (peak !== null && (entry.peak === null || peak > entry.peak)) entry.peak = peak
      if (point.timestamp >= entry.timestamp) {
        entry.timestamp = point.timestamp
        entry.ap = ap
      }
    }
  }
  const inventory = Array.from(entries.values()).sort((a, b) =>
    (b.peak ?? -Infinity) - (a.peak ?? -Infinity) || a.ap.bssid.localeCompare(b.ap.bssid))
  const groups = groupRadios(inventory.map(entry => entry.ap))
  return { survey, values, stats, inventory, groups, paths: Array.from(paths) }
}

interface Pair {
  beforeIndex: number
  afterIndex: number
  distance: number
  delta: number | null
}

// One-metre buckets bound the search to the current cell and its eight neighbors.
// Keep the closest claimant only: repeat samples must not duplicate a baseline point.
function pairPoints(before: Report, after: Report): Pair[] {
  const cells = new Map<string, number[]>()
  before.survey.points.forEach((point, index) => {
    const key = `${Math.floor(point.x)},${Math.floor(point.z)}`
    const cell = cells.get(key)
    if (cell) cell.push(index)
    else cells.set(key, [index])
  })
  const claims = new Map<number, Pair>()
  after.survey.points.forEach((point, afterIndex) => {
    let beforeIndex = -1, distance = Infinity
    const x = Math.floor(point.x), z = Math.floor(point.z)
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = z - 1; j <= z + 1; j++) {
        const cell = cells.get(`${i},${j}`)
        if (!cell) continue
        for (const index of cell) {
          const other = before.survey.points[index]
          const d = Math.hypot(point.x - other.x, point.z - other.z)
          if (d <= 1 && d < distance) {
            distance = d
            beforeIndex = index
          }
        }
      }
    }
    if (beforeIndex < 0 || (claims.get(beforeIndex)?.distance ?? Infinity) <= distance) return
    const a = before.values[beforeIndex].rssi, b = after.values[afterIndex].rssi
    claims.set(beforeIndex, { beforeIndex, afterIndex, distance, delta: a === null || b === null ? null : b - a })
  })
  return Array.from(claims.values()).sort((a, b) => a.afterIndex - b.afterIndex)
}

export interface Comparison {
  before: Report
  aligned: boolean
  matches: Pair[]
  measured: number
  meanDelta: number | null
}

export function compare(baseline: Survey, after: Report): Comparison {
  const current = after.survey
  const before = summarize(baseline, current.thresholds)
  const aligned = baseline.project === current.project && baseline.site === current.site && baseline.building === current.building &&
    baseline.floor === current.floor && baseline.width === current.width && baseline.height === current.height
  const matches = aligned ? pairPoints(before, after) : []
  let total = 0, measured = 0
  for (const pair of matches) {
    if (pair.delta === null) continue
    total += pair.delta
    measured++
  }
  return { before, aligned, matches, measured, meanDelta: measured ? total / measured : null }
}

type Cell = string | number | null | undefined
function csvCell(value: Cell): string {
  if (value == null) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  // Spreadsheet apps can trim controls/whitespace or normalize full-width operators.
  const prefix = /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－\r\n\t]/u.test(value) ? "'" : ''
  return `"${prefix}${value.replaceAll('"', '""')}"`
}

export function csv(rows: Iterable<Cell[]>): string {
  let result = '\uFEFF'
  for (const row of rows) result += row.map(csvCell).join(',') + '\r\n'
  return result
}

export function pointsCsv(report: Report, comparison?: Comparison): string {
  const { survey, values } = report
  const matches = new Map(comparison?.matches.map(pair => [pair.afterIndex, pair]))
  function* rows(): Generator<Cell[]> {
    yield ['survey_id', 'survey', 'site', 'building', 'floor', 'point_no', 'point_id', 'timestamp_unix', 'scan_id', 'x_m', 'z_m', 'bssid_observations',
      'test_interface', 'test_target', 'test_timestamp_unix', 'test_error',
      ...criteria.flatMap(({ key, unit }) => [`${key}_${unit === '%' ? 'pct' : unit.toLowerCase()}`, `${key}_threshold`, `${key}_result`]),
      'note', ...(comparison ? ['before_survey_id', 'before_point_no', 'distance_m', 'before_rssi_dbm', 'delta_db'] : [])]
    for (const [index, p] of survey.points.entries()) {
      const row: Cell[] = [survey.id, survey.name, survey.site, survey.building, survey.floor, index + 1, p.id, p.timestamp, p.scan_id, p.x, p.z,
        p.aps.length, p.test?.interface, p.test?.target, p.test?.timestamp, p.test?.error]
      for (const rule of criteria) {
        const value = values[index][rule.key]
        const target = survey.thresholds[rule.key]
        row.push(value, target, value === null ? 'Unknown' : grade(rule.key, value, target) ? 'Pass' : 'Fail')
      }
      row.push(p.note)
      if (comparison) {
        const match = matches.get(index)
        row.push(comparison.before.survey.id, match && match.beforeIndex + 1, match?.distance,
          match && comparison.before.values[match.beforeIndex].rssi, match?.delta)
      }
      yield row
    }
  }
  return csv(rows())
}

export function inventoryCsv(report: Report): string {
  function* rows(): Generator<Cell[]> {
    yield ['survey_id', 'bssid', 'ssid', 'band', 'channel', 'vendor', 'ap_name', 'ap_model', 'wifi_gen', 'security',
      'observations', 'peak_rssi_dbm', 'last_seen_unix']
    for (const { ap, peak, seen, timestamp } of report.inventory) {
      yield [report.survey.id, ap.bssid, ap.ssid, ap.band, ap.channel || null, ap.vendor, ap.ap_name, ap.ap_model,
        ap.wifi_gen, ap.security, seen, peak, timestamp]
    }
  }
  return csv(rows())
}
