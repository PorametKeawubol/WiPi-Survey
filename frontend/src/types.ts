export type Role = 'admin' | 'surveyor' | 'viewer'
export type User = { username: string; role: Role }
export type Thresholds = {
  rssi: number
  snr: number
  secondary: number
  utilization: number
  latency: number
  loss: number
  throughput: number
}
export type AP = {
  bssid: string
  ssid: string
  band: string
  channel: number
  rssi_dbm: number
  vendor?: string
  oui_vendor?: string | null
  ap_name?: string
  ap_model?: string
  wifi_gen?: string
  security?: string
  physical_ap_id?: string
  mon_snr_db?: number | null
  mon_noise_dbm?: number | null
  mon_retry_pct?: number | null
  qbss_utilization_pct?: number | null
  max_phy_mbps?: number | null
  channel_width_mhz?: number
  width_mhz?: number
  qbss_util_pct?: number | null
  [key: string]: unknown
}
export type Scan = {
  associated_bssid?: string | null
  scan_id: number
  timestamp_unix: number
  aps: AP[]
  monitor: Monitor
  scan_duration_ms: number
  interface: string
  band_counts: Record<string, number>
}
export type Monitor = {
  active: boolean
  interface: string | null
  total_frames_10s: number
  retry_pct_10s: number
  unique_clients_10s: number
  current_channel: number | null
  clients: Record<string, unknown>[]
  per_channel: Record<string, Record<string, number | null>>
  error?: string | null
}
export type TestResult = {
  timestamp: number
  latency_ms: number | null
  loss_pct: number | null
  throughput_mbps: number | null
  target: string
  interface: string
  error?: string | null
}
export type Point = {
  associated_bssid?: string | null
  id: string
  x: number
  z: number
  timestamp: number
  scan_id: number
  aps: AP[]
  test?: TestResult
  note?: string
}
export type Material = 'partition' | 'glass' | 'brick' | 'concrete' | 'block'
export type Segment = {
  x1: number; z1: number; x2: number; z2: number
  material?: Material | null
  loss_db?: number | null
}
export type Zone = {
  name: string
  polygon: { x: number; z: number }[]
  exclude: boolean
  users: number
  devices: number
  concurrency: number
  mbps: number
  thresholds: Thresholds
}
export type VirtualAP = {
  id: string; model: string; x: number; z: number; height: number
  power: number; gain: number; azimuth: number; tilt: number; beamwidth: number
  band: '2.4' | '5' | '6'; channel: number; width: number; enabled: boolean; price: number
}
export type Scenario = { name: string; aps: VirtualAP[] }
export type Design = {
  areas: Zone[]
  scenarios: Scenario[]
  active: number
  height: number
  slab: number
  ownership: Record<string, 'mine' | 'neighbor' | 'unknown'>
}
export type Survey = {
  design?: Design
  id: string
  revision: number
  project: string
  site: string
  building: string
  floor: string
  name: string
  created_at: string
  updated_at: string
  width: number
  height: number
  floorplan_jpeg_b64?: string
  points: Point[]
  walls: Segment[]
  windows: Segment[]
  doors: Segment[]
  thresholds: Thresholds
}
export type SurveyInfo = Omit<Survey, 'points' | 'walls' | 'doors' | 'windows' | 'floorplan_jpeg_b64' | 'design'> & {
  point_count: number
}
export type HistoryEntry = { timestamp: number; aps: AP[] }
