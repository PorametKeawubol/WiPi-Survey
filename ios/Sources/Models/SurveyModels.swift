import Foundation
import CoreGraphics

// MARK: - Data Models (WLAN Pi Hybrid Dual-Radio JSON Contract)

struct ClientRecord: Codable, Identifiable, Hashable, Sendable {
    var id: String { mac }
    let mac: String
    let vendor: String
    let isRandomMac: Bool?
    let type: String?
    let bssid: String?
    let apSsid: String?
    let channel: Int?
    let rssiDbm: Double?
    let frames: Int?
    let retryPct: Double?
    let ageSec: Double?

    enum CodingKeys: String, CodingKey {
        case mac, vendor, type, bssid, channel, frames
        case isRandomMac = "is_random_mac"
        case apSsid = "ap_ssid"
        case rssiDbm = "rssi_dbm"
        case retryPct = "retry_pct"
        case ageSec = "age_sec"
    }
}

struct RadioCalibration: Codable, Hashable, Sendable {
    let reference: String
    let reference_dbm: Double
    let measured_dbm: Double
    let offset_db: Double
    let at: Double
    let by: String
}

struct APRecord: Codable, Identifiable, Hashable, Sendable {
    var id: String { bssid }
    let bssid: String
    let ssid: String
    let rssiDbm: Double
    let freqMhz: Int
    let band: String
    let channel: Int
    let widthMhz: Int
    let wifiGen: String
    let security: String
    let vendor: String?
    var ouiVendor: String? = nil
    var source: String? = nil
    var radioID: String? = nil
    var rawRSSI: Double? = nil
    var calibration: RadioCalibration? = nil
    var monitorID: String? = nil
    var monitorRawRSSI: Double? = nil
    var monitorRSSI: Double? = nil
    var monitorCalibration: RadioCalibration? = nil
    let apModel: String?
    let apName: String?
    let streams: String?
    let maxPhyMbps: Int?
    let dot11k: Bool?
    let dot11v: Bool?
    let dot11r: Bool?
    let pmf: String?
    let ciphers: [String]?
    let akm: [String]?
    let bssColor: Int?
    let country: String?
    let beaconIntervalMs: Double?
    let dtimPeriod: Int?
    let basicRatesMbps: [Double]?
    let minBasicRateMbps: Double?
    let legacyRatesEnabled: Bool?
    let physicalApId: String?
    let coBssidCount: Int?
    let siblingSsids: [String]?
    let cciCount: Int?
    let aciWarning: Bool?
    let healthWarnings: [String]?
    let qbssUtilPct: Double?
    let qbssStations: Int?
    let txPowerDbm: Int?
    let lastSeenMs: Int?
    let monFrames: Int?
    let monRetryPct: Double?
    let monClients: Int?
    let monClientList: [ClientRecord]?
    let monNoiseDbm: Double?
    let monSnrDb: Double?

    enum CodingKeys: String, CodingKey {
        case bssid, ssid, band, channel, security, vendor, streams
        case ouiVendor = "oui_vendor"
        case source, calibration
        case radioID = "radio_id"
        case rawRSSI = "rssi_raw_dbm"
        case monitorID = "mon_radio_id"
        case monitorRawRSSI = "mon_rssi_raw_dbm"
        case monitorRSSI = "mon_rssi_dbm"
        case monitorCalibration = "mon_calibration"
        case dot11k, dot11v, dot11r, pmf, ciphers, akm, country
        case rssiDbm = "rssi_dbm"
        case freqMhz = "freq_mhz"
        case widthMhz = "width_mhz"
        case wifiGen = "wifi_gen"
        case apModel = "ap_model"
        case apName = "ap_name"
        case maxPhyMbps = "max_phy_mbps"
        case bssColor = "bss_color"
        case beaconIntervalMs = "beacon_interval_ms"
        case dtimPeriod = "dtim_period"
        case basicRatesMbps = "basic_rates_mbps"
        case minBasicRateMbps = "min_basic_rate_mbps"
        case legacyRatesEnabled = "legacy_rates_enabled"
        case physicalApId = "physical_ap_id"
        case coBssidCount = "co_bssid_count"
        case siblingSsids = "sibling_ssids"
        case cciCount = "cci_count"
        case aciWarning = "aci_warning"
        case healthWarnings = "health_warnings"
        case qbssUtilPct = "qbss_util_pct"
        case qbssStations = "qbss_stations"
        case txPowerDbm = "tx_power_dbm"
        case lastSeenMs = "last_seen_ms"
        case monFrames = "mon_frames"
        case monRetryPct = "mon_retry_pct"
        case monClients = "mon_clients"
        case monClientList = "mon_client_list"
        case monNoiseDbm = "mon_noise_dbm"
        case monSnrDb = "mon_snr_db"
    }

    var displaySSID: String {
        ssid.isEmpty ? "<Hidden>" : ssid
    }

    var manufacturer: String {
        let unknown = "Unknown/local"
        let octets = bssid.split(separator: ":")
        guard octets.count == 6, let first = UInt8(octets[0], radix: 16), first & 0x03 == 0,
              octets.allSatisfy({ $0.count == 2 && UInt8($0, radix: 16) != nil }) else {
            return unknown
        }
        // Older surveys only stored a vendor hint, not a direct OUI lookup.
        func name(_ value: String?) -> String? {
            guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
            switch value.lowercased() {
            case "", "unknown", "unknown/local", "private / unknown", "private / random": return nil
            default: return value
            }
        }
        return name(ouiVendor) ?? name(vendor) ?? unknown
    }

    var displayLabel: String {
        if let n = apName, !n.isEmpty { return n }
        return "\(manufacturer) · \(displaySSID)"
    }

    var roamingTags: [String] {
        var out: [String] = []
        if dot11k == true { out.append("11k") }
        if dot11v == true { out.append("11v") }
        if dot11r == true { out.append("11r") }
        return out
    }

    /// Compact copy for survey export/sync (cuts payload size ~65% for fast Bluetooth PAN upload)
    func compactForSurvey() -> APRecord {
        APRecord(
            bssid: bssid,
            ssid: ssid,
            rssiDbm: rssiDbm.isFinite ? rssiDbm : -95.0,
            freqMhz: freqMhz,
            band: band,
            channel: channel,
            widthMhz: widthMhz,
            wifiGen: wifiGen,
            security: security,
            vendor: vendor,
            ouiVendor: ouiVendor,
            source: source,
            radioID: radioID,
            rawRSSI: rawRSSI,
            calibration: calibration,
            monitorID: monitorID,
            monitorRawRSSI: monitorRawRSSI,
            monitorRSSI: monitorRSSI,
            monitorCalibration: monitorCalibration,
            apModel: apModel,
            apName: apName,
            streams: streams,
            maxPhyMbps: maxPhyMbps,
            dot11k: dot11k,
            dot11v: dot11v,
            dot11r: dot11r,
            pmf: pmf,
            ciphers: nil,
            akm: nil,
            bssColor: bssColor,
            country: country,
            beaconIntervalMs: nil,
            dtimPeriod: nil,
            basicRatesMbps: nil,
            minBasicRateMbps: nil,
            legacyRatesEnabled: nil,
            physicalApId: nil,
            coBssidCount: nil,
            siblingSsids: nil,
            cciCount: nil,
            aciWarning: nil,
            healthWarnings: nil,
            qbssUtilPct: qbssUtilPct,
            qbssStations: qbssStations,
            txPowerDbm: txPowerDbm,
            lastSeenMs: nil,
            monFrames: monFrames,
            monRetryPct: monRetryPct,
            monClients: monClients,
            monClientList: nil,
            monNoiseDbm: monNoiseDbm,
            monSnrDb: monSnrDb
        )
    }
}

struct MonitorSummary: Codable, Sendable {
    let active: Bool?
    let interface: String?
    let currentChannel: Int?
    let totalFrames10s: Int?
    let retryPct10s: Double?
    let dataClients10s: Int?
    let probeClients10s: Int?
    let uniqueClients10s: Int?
    let probeRequests10s: Int?
    let clients: [ClientRecord]?

    enum CodingKeys: String, CodingKey {
        case active, interface, clients
        case currentChannel = "current_channel"
        case totalFrames10s = "total_frames_10s"
        case retryPct10s = "retry_pct_10s"
        case dataClients10s = "data_clients_10s"
        case probeClients10s = "probe_clients_10s"
        case uniqueClients10s = "unique_clients_10s"
        case probeRequests10s = "probe_requests_10s"
    }
}

struct ScanPayload: Codable, Sendable {
    var associatedBSSID: String? = nil
    var ageMs: Int? = nil
    var receivedAt = Date()
    var isFresh: Bool {
        let elapsed = Date().timeIntervalSince(receivedAt)
        return elapsed >= 0 && elapsed + Double(ageMs ?? 0) / 1000 < 6
    }
    var simulated: Bool { hostname == "wlanpi-demo-r4" }
    let scanId: Int
    let hostname: String
    let interface: String
    let timestampUnix: Double
    let timestampIso: String
    let scanDurationMs: Int
    let apCount: Int
    let qbssTotalClients: Int?
    let bandCounts: [String: Int]
    let strongestRssi: Double?
    let monitor: MonitorSummary?
    let aps: [APRecord]

    enum CodingKeys: String, CodingKey {
        case hostname, interface, aps, monitor
        case associatedBSSID = "associated_bssid"
        case ageMs = "age_ms"
        case scanId = "scan_id"
        case timestampUnix = "timestamp_unix"
        case timestampIso = "timestamp_iso"
        case scanDurationMs = "scan_duration_ms"
        case apCount = "ap_count"
        case qbssTotalClients = "qbss_total_clients"
        case bandCounts = "band_counts"
        case strongestRssi = "strongest_rssi"
    }
}

struct SurveyPoint: Codable, Identifiable, Sendable {
    var associatedBSSID: String? = nil
    let id: UUID
    let timestamp: Double
    let x: Double
    let y: Double
    let z: Double
    let headingRad: Double
    let scanId: Int
    let aps: [APRecord]

    enum CodingKeys: String, CodingKey {
        case id, timestamp, x, y, z, aps
        case associatedBSSID = "associated_bssid"
        case headingRad = "heading_rad"
        case scanId = "scan_id"
    }
}

// MARK: - RoomPlan Architectural Geometry Models

struct RoomSurfaceSegment: Codable, Hashable, Sendable {
    let kind: String // "wall", "door", "window", "opening"
    let x1: Double
    let z1: Double
    let x2: Double
    let z2: Double
    let yMin: Double
    let yMax: Double

    enum CodingKeys: String, CodingKey {
        case kind, x1, z1, x2, z2
        case yMin = "y_min"
        case yMax = "y_max"
    }
}

struct RoomPoint2D: Codable, Hashable, Sendable {
    let x: Double
    let z: Double
}

struct RoomObjectBox: Codable, Hashable, Sendable {
    let category: String
    let cx: Double
    let cy: Double
    let cz: Double
    let width: Double
    let height: Double
    let depth: Double
    let yawRad: Double
    let corners: [RoomPoint2D]

    enum CodingKeys: String, CodingKey {
        case category, cx, cy, cz, width, height, depth, corners
        case yawRad = "yaw_rad"
    }
}

/// 2D Similarity Transform aligning RoomPlan/ARKit world (x, z) meters <-> Floorplan image UV (0..1)
struct FloorplanCalibration: Codable, Equatable, Sendable {
    var imgWidth: Double
    var imgHeight: Double
    var scalePxPerMeter: Double
    var rotationRad: Double
    var offsetPxX: Double
    var offsetPxY: Double
    var isCalibrated: Bool

    var pointAWorldX: Double?
    var pointAWorldZ: Double?
    var pointAImgU: Double?
    var pointAImgV: Double?

    var pointBWorldX: Double?
    var pointBWorldZ: Double?
    var pointBImgU: Double?
    var pointBImgV: Double?

    static let empty = FloorplanCalibration(
        imgWidth: 1000, imgHeight: 1000,
        scalePxPerMeter: 50, rotationRad: 0,
        offsetPxX: 500, offsetPxY: 500,
        isCalibrated: false
    )

    func worldToNormalized(_ wx: Double, _ wz: Double) -> CGPoint {
        let c = cos(rotationRad)
        let s = sin(rotationRad)
        let px = scalePxPerMeter * (c * wx - s * wz) + offsetPxX
        let py = scalePxPerMeter * (s * wx + c * wz) + offsetPxY
        return CGPoint(x: px / max(1, imgWidth), y: py / max(1, imgHeight))
    }

    func normalizedToWorld(_ u: Double, _ v: Double) -> (Double, Double) {
        let px = u * imgWidth - offsetPxX
        let py = v * imgHeight - offsetPxY
        let invScale = 1.0 / max(0.001, scalePxPerMeter)
        let c = cos(-rotationRad)
        let s = sin(-rotationRad)
        return (invScale * (c * px - s * py), invScale * (s * px + c * py))
    }

    mutating func solveFromTwoPoints() -> Bool {
        guard let ax = pointAWorldX, let az = pointAWorldZ,
              let au = pointAImgU, let av = pointAImgV,
              let bx = pointBWorldX, let bz = pointBWorldZ,
              let bu = pointBImgU, let bv = pointBImgV else { return false }
        let dwx = bx - ax, dwz = bz - az
        let worldDist = hypot(dwx, dwz)
        guard worldDist >= 0.5 else { return false }

        let dpx = (bu - au) * imgWidth
        let dpy = (bv - av) * imgHeight
        let pxDist = hypot(dpx, dpy)
        guard pxDist >= 10.0 else { return false }

        let s = pxDist / worldDist
        let rot = atan2(dpy, dpx) - atan2(dwz, dwx)
        let c = cos(rot), sn = sin(rot)
        scalePxPerMeter = s
        rotationRad = rot
        offsetPxX = au * imgWidth - s * (c * ax - sn * az)
        offsetPxY = av * imgHeight - s * (sn * ax + c * az)
        isCalibrated = true
        return true
    }

    mutating func reAnchor(worldX wx: Double, worldZ wz: Double, toImgU u: Double, imgV v: Double) {
        let c = cos(rotationRad), sn = sin(rotationRad)
        offsetPxX = u * imgWidth - scalePxPerMeter * (c * wx - sn * wz)
        offsetPxY = v * imgHeight - scalePxPerMeter * (sn * wx + c * wz)
        isCalibrated = true
    }
}

struct FieldNote: Codable, Identifiable, Hashable, Sendable {
    let id: UUID
    var x: Double
    var z: Double
    var title: String
    var body: String
    var category: FieldNoteCategory
    var photoJpegBase64: String?
    var createdAt: Double

    enum CodingKeys: String, CodingKey {
        case id, x, z, title, body, category
        case photoJpegBase64 = "photo_jpeg_b64"
        case createdAt = "created_at"
    }
}

enum FieldNoteCategory: String, Codable, CaseIterable, Identifiable, Sendable {
    case general = "Note"
    case apPhoto = "AP Photo"
    case issue = "RF Issue"
    case rack = "Rack / MDF"

    var id: String { rawValue }

    var symbolName: String {
        switch self {
        case .general: return "note.text"
        case .apPhoto: return "camera.fill"
        case .issue: return "exclamationmark.triangle.fill"
        case .rack: return "server.rack"
        }
    }
}

struct ManualAPMarker: Codable, Identifiable, Hashable, Sendable {
    let id: UUID
    var x: Double
    var z: Double
    var name: String
    var model: String
    var notes: String
}

struct SurveySessionExport: Codable, Sendable {
    let id: String
    let name: String
    let createdAt: String
    let points: [SurveyPoint]
    let walls: [RoomSurfaceSegment]
    let doors: [RoomSurfaceSegment]
    let windows: [RoomSurfaceSegment]
    let floors: [[RoomPoint2D]]
    let objects: [RoomObjectBox]
    let floorY: Double
    let mapRotationDeg: Double
    let calibration: FloorplanCalibration?
    let floorplanJpegBase64: String?
    let notes: [FieldNote]?
    let manualAPs: [ManualAPMarker]?
    var simulated: Bool? = nil
    var profile: String? = nil

    init(
        id: String,
        name: String,
        createdAt: String,
        points: [SurveyPoint],
        walls: [RoomSurfaceSegment],
        doors: [RoomSurfaceSegment],
        windows: [RoomSurfaceSegment],
        floors: [[RoomPoint2D]],
        objects: [RoomObjectBox],
        floorY: Double,
        mapRotationDeg: Double,
        calibration: FloorplanCalibration?,
        floorplanJpegBase64: String?,
        notes: [FieldNote]? = nil,
        manualAPs: [ManualAPMarker]? = nil
    ) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
        self.points = points
        self.walls = walls
        self.doors = doors
        self.windows = windows
        self.floors = floors
        self.objects = objects
        self.floorY = floorY
        self.mapRotationDeg = mapRotationDeg
        self.calibration = calibration
        self.floorplanJpegBase64 = floorplanJpegBase64
        self.notes = notes
        self.manualAPs = manualAPs
    }

    enum CodingKeys: String, CodingKey {
        case id, name, points, walls, doors, windows, floors, objects, calibration, notes
        case createdAt = "created_at"
        case floorY = "floor_y"
        case mapRotationDeg = "map_rotation_deg"
        case floorplanJpegBase64 = "floorplan_jpeg_b64"
        case manualAPs = "manual_aps"
        case simulated, profile
    }
}

// The web workspace uses positive coordinates in metres, rather than ARKit world space.
extension SurveySessionExport {
    private typealias Object = [String: Any]

    func webSnapshot(project: String, site: String, building: String, floor: String) throws -> Data {
        guard simulated != true, !id.hasPrefix("demo_") else {
            throw ProbeError("Demo surveys stay on the iPad. Start a new survey for real measurements.")
        }
        var width: Double, height: Double
        let projectPoint: (Double, Double) -> (Double, Double)
        if floorplanJpegBase64 != nil {
            guard let c = calibration, c.isCalibrated, c.scalePxPerMeter > 0 else {
                throw ProbeError("Calibrate the floor plan before publishing.")
            }
            width = c.imgWidth / c.scalePxPerMeter
            height = c.imgHeight / c.scalePxPerMeter
            let w = width, h = height
            projectPoint = { x, z in
                let uv = c.worldToNormalized(x, z)
                return (Double(uv.x) * w, Double(uv.y) * h)
            }
        } else {
            var xs = points.map(\.x), zs = points.map(\.z)
            for edge in walls + windows + doors {
                xs.append(contentsOf: [edge.x1, edge.x2])
                zs.append(contentsOf: [edge.z1, edge.z2])
            }
            for vertex in floors.joined() { xs.append(vertex.x); zs.append(vertex.z) }
            let x0 = (xs.min() ?? 0) - 0.5, z0 = (zs.min() ?? 0) - 0.5
            width = (xs.max() ?? 0) - x0 + 0.5
            height = (zs.max() ?? 0) - z0 + 0.5
            projectPoint = { ($0 - x0, $1 - z0) }
        }
        func segments(_ edges: [RoomSurfaceSegment]) -> [Object] {
            edges.map {
                let a = projectPoint($0.x1, $0.z1), b = projectPoint($0.x2, $0.z2)
                return ["x1": a.0, "z1": a.1, "x2": b.0, "z2": b.1]
            }
        }
        let encoder = JSONEncoder()
        let readings: [Object] = try points.map { p in
            let (x, z) = projectPoint(p.x, p.z)
            guard x >= 0, z >= 0, x <= width, z <= height else {
                throw ProbeError("Survey point outside the calibrated plan. Check alignment.")
            }
            let aps = try JSONSerialization.jsonObject(with: encoder.encode(p.aps))
            var reading: Object = ["id": p.id.uuidString, "timestamp": p.timestamp, "scan_id": p.scanId, "x": x, "z": z, "aps": aps]
            reading["associated_bssid"] = p.associatedBSSID
            return reading
        }
        var body: Object = ["id": UUID().uuidString, "revision": 0, "name": name,
            "project": project, "site": site, "building": building, "floor": floor,
            "width": width, "height": height, "points": readings, "walls": segments(walls),
            "doors": segments(doors), "windows": segments(windows)]
        body["floorplan_jpeg_b64"] = floorplanJpegBase64
        if let profile, let p = RequirementProfile(rawValue: profile) {
            body["thresholds"] = ["rssi": p.minPrimaryDbm, "secondary": p.minSecondaryDbm,
                                  "snr": p.minSnrDb, "utilization": p.maxUtilPct]
        }
        return try JSONSerialization.data(withJSONObject: body)
    }

    static func fromWeb(_ data: Data) throws -> SurveySessionExport {
        guard var body = try JSONSerialization.jsonObject(with: data) as? Object,
              let width = body["width"] as? Double, let height = body["height"] as? Double,
              let readings = body["points"] as? [Object] else { throw ProbeError("Invalid web survey.") }
        body["points"] = readings.map { point -> Object in
            var p = point
            if UUID(uuidString: p["id"] as? String ?? "") == nil { p["id"] = UUID().uuidString }
            p["y"] = 0
            p["heading_rad"] = 0
            return p
        }
        for (key, kind) in [("walls","wall"), ("doors","door"), ("windows","window")] {
            body[key] = (body[key] as? [Object] ?? []).map {
                $0.merging(["kind": kind, "y_min": 0, "y_max": 2.5]) { old, _ in old }
            }
        }
        body["floor_y"] = 0
        body["map_rotation_deg"] = 0
        body["objects"] = []
        body["floors"] = [[["x": 0.0, "z": 0.0], ["x": width, "z": 0.0],
                           ["x": width, "z": height], ["x": 0.0, "z": height]]]
        if body["floorplan_jpeg_b64"] is String {
            body["calibration"] = ["imgWidth": width * 100, "imgHeight": height * 100,
                "scalePxPerMeter": 100, "rotationRad": 0, "offsetPxX": 0, "offsetPxY": 0, "isCalibrated": true] as Object
        }
        return try JSONDecoder().decode(Self.self, from: JSONSerialization.data(withJSONObject: body))
    }
}

struct SavedLocalMapMeta: Identifiable, Sendable {
    var isDraft: Bool { fileURL.pathExtension == "draft" }
    let id: String
    let name: String
    let createdAt: String
    let pointCount: Int
    let wallCount: Int
    let fileURL: URL
}

struct EstimatedAP: Identifiable, Sendable {
    var id: String { bssid }
    let bssid: String
    let ssid: String
    let manufacturer: String
    var label: String { "Est. \(manufacturer)" }
    let ch: Int
    let band: String
    let rssi: Double
    let x: Double
    let z: Double
    let sampleCount: Int
    let support: String

    private struct Observation {
        let position: SIMD2<Double>
        let rssi: Double
        let pointIndex: Int
        let apIndex: Int
    }

    private struct Samples {
        var indices: [SIMD2<Double>: Int] = [:]
        var readings: [Observation] = []

        // Preserve first-visited bin order for the baseline, but use the latest reading.
        mutating func record(_ observation: Observation, in bin: SIMD2<Double>) {
            if let i = indices[bin] {
                readings[i] = observation
            } else {
                indices[bin] = readings.count
                readings.append(observation)
            }
        }

        func estimate(bssid: String, points: [SurveyPoint]) -> EstimatedAP? {
            guard readings.count >= 3 else { return nil }
            let start = readings[0].position
            var baseline = SIMD2<Double>.zero
            var length = 0.0
            var weakest = Double.infinity
            var strongest: [Int] = []
            strongest.reserveCapacity(min(12, readings.count))
            for (i, reading) in readings.enumerated() {
                let delta = reading.position - start
                let distance = hypot(delta.x, delta.y)
                if distance > length {
                    baseline = delta
                    length = distance
                }
                weakest = min(weakest, reading.rssi)
                let rank = strongest.firstIndex { readings[$0].rssi < reading.rssi } ?? strongest.count
                if rank < 12 {
                    if strongest.count == 12 { strongest.removeLast() }
                    strongest.insert(i, at: rank)
                }
            }
            let peak = readings[strongest[0]]
            let spread = peak.rssi - weakest
            guard spread >= 3, readings.contains(where: { reading in
                let d = reading.position - start
                return abs(baseline.x * d.y - baseline.y * d.x) >= 0.75 * length
            }) else { return nil }

            // Only a bounded set of half-metre bins fits within 2 m of the first point.
            // When it is central, two other samples may still span the required 2 m.
            if length < 2 {
                let spansTwoMetres = readings.indices.contains { i in
                    readings.dropFirst(i + 1).contains {
                        let d = $0.position - readings[i].position
                        return d.x * d.x + d.y * d.y >= 4
                    }
                }
                guard spansTwoMetres else { return nil }
            }

            var sum = SIMD2<Double>.zero
            var total = 0.0
            for i in strongest {
                let reading = readings[i]
                let weight = pow(10.0, (reading.rssi - peak.rssi) / 15.0)
                sum += reading.position * weight
                total += weight
            }
            let ap = points[peak.pointIndex].aps[peak.apIndex]
            return EstimatedAP(
                bssid: bssid, ssid: ap.displaySSID, manufacturer: ap.manufacturer,
                ch: ap.channel, band: ap.band, rssi: peak.rssi,
                x: sum.x / total, z: sum.y / total, sampleCount: readings.count,
                support: readings.count >= 6 && spread >= 8 ? "Fair" : "Low"
            )
        }
    }

    static func estimates(from points: [SurveyPoint], matching include: (APRecord) -> Bool) -> [EstimatedAP] {
        guard points.count >= 3 else { return [] }
        var groups: [String: Samples] = [:]
        for (i, point) in points.enumerated() where point.x.isFinite && point.z.isFinite {
            let bin = SIMD2(floor(point.x * 2), floor(point.z * 2))
            let position = SIMD2(point.x, point.z)
            for (j, ap) in point.aps.enumerated() where !ap.bssid.isEmpty && ap.rssiDbm.isFinite && include(ap) {
                let reading = Observation(position: position, rssi: ap.rssiDbm, pointIndex: i, apIndex: j)
                groups[ap.bssid.lowercased(), default: Samples()].record(reading, in: bin)
            }
        }
        var result = groups.compactMap { $0.value.estimate(bssid: $0.key, points: points) }
        result.sort { $0.rssi == $1.rssi ? $0.bssid < $1.bssid : $0.rssi > $1.rssi }
        return result
    }
}

enum HeatmapPalette: String, CaseIterable, Identifiable, Sendable {
    case ekahau = "Ekahau (Green-Red)"
    case thermal = "Thermal Rainbow"

    var id: String { rawValue }
}

enum RequirementProfile: String, CaseIterable, Identifiable, Sendable {
    case voiceVideo = "Voice & Video"
    case standard = "Enterprise Data"
    case basic = "Basic Coverage"

    var id: String { rawValue }

    var minPrimaryDbm: Double {
        switch self {
        case .voiceVideo: return -65
        case .standard: return -67
        case .basic: return -72
        }
    }

    var minSecondaryDbm: Double {
        switch self {
        case .voiceVideo: return -70
        case .standard: return -72
        case .basic: return -78
        }
    }

    var minSnrDb: Double {
        switch self {
        case .voiceVideo: return 25
        case .standard: return 20
        case .basic: return 15
        }
    }

    var maxCciCount: Int {
        switch self {
        case .voiceVideo: return 2
        case .standard: return 3
        case .basic: return 4
        }
    }

    var maxUtilPct: Double {
        switch self {
        case .voiceVideo: return 40
        case .standard: return 50
        case .basic: return 65
        }
    }

    var maxRetryPct: Double {
        switch self {
        case .voiceVideo: return 10
        case .standard: return 15
        case .basic: return 20
        }
    }

    var shortSummary: String {
        "≥ \(Int(minPrimaryDbm)) dBm • SNR ≥ \(Int(minSnrDb)) dB • CCI ≤ \(maxCciCount)"
    }
}

enum HeatmapMetric: String, CaseIterable, Identifiable, Sendable {
    case primaryRSSI = "Signal Strength"
    case secondaryRSSI = "Secondary Signal"
    case snr = "SNR (dB)"
    case cci = "Channel Interference"
    case qbssUtil = "Channel Util %"
    case monRetry = "Retry Rate %"
    case networkHealth = "Network Health"

    var id: String { rawValue }

    var shortLabel: String {
        switch self {
        case .primaryRSSI: return "Signal"
        case .secondaryRSSI: return "Secondary"
        case .snr: return "SNR"
        case .cci: return "CCI"
        case .qbssUtil: return "Util %"
        case .monRetry: return "Retry %"
        case .networkHealth: return "Health"
        }
    }

    var unit: String {
        switch self {
        case .primaryRSSI, .secondaryRSSI: return " dBm"
        case .snr: return " dB"
        case .cci: return " APs"
        case .qbssUtil, .monRetry: return "%"
        case .networkHealth: return "%"
        }
    }
}

enum BandFilter: String, CaseIterable, Identifiable, Sendable {
    case all = "All"
    case ghz24 = "2.4GHz"
    case ghz5 = "5GHz"
    case ghz6 = "6GHz"

    var id: String { rawValue }
}

enum ViewLayoutMode: String, CaseIterable, Identifiable, Sendable {
    case survey = "Survey"
    case view3D = "3D View"
    case roomScan = "LiDAR Scan"

    var id: String { rawValue }
}

enum SurveyToolMode: String, CaseIterable, Identifiable, Sendable {
    case inspect = "Inspect"
    case stopAndGo = "Stop & Go"
    case autoWalk = "Auto-Walk"
    case addNote = "Note"
    case placeAP = "Mark AP"

    var id: String { rawValue }

    var symbolName: String {
        switch self {
        case .inspect: return "cursorarrow"
        case .stopAndGo: return "mappin.and.ellipse"
        case .autoWalk: return "figure.walk"
        case .addNote: return "camera.fill"
        case .placeAP: return "wifi.router"
        }
    }

    var hint: String {
        switch self {
        case .inspect: return "Tap any point, AP, or note to inspect"
        case .stopAndGo: return "Tap your position on the map to measure"
        case .autoWalk: return "Walk smoothly — samples record automatically"
        case .addNote: return "Tap the map to drop a photo or text note"
        case .placeAP: return "Tap the map to mark a physical AP location"
        }
    }
}

enum CalibrationPickTarget: Equatable, Sendable {
    case none, pickA, pickB, reAnchor
}
