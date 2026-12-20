import Foundation
import RoomPlan
import simd
import UIKit

// MARK: - RoomPlan + Ekahau-Workflow RF Survey Store

@MainActor
final class SurveyStore: ObservableObject {
    @Published var surveyName: String
    @Published var surveyId: String
    @Published var points: [SurveyPoint] = [] {
        didSet {
            completenessChanged = true
            cachedEstimatedAPs = nil
        }
    }
    @Published var notes: [FieldNote] = []
    @Published var manualAPs: [ManualAPMarker] = []

    // Clean RoomPlan Architectural Geometry
    @Published var walls: [RoomSurfaceSegment] = [] {
        didSet { if walls != oldValue { completenessChanged = true } }
    }
    @Published var doors: [RoomSurfaceSegment] = []
    @Published var windows: [RoomSurfaceSegment] = []
    @Published var openings: [RoomSurfaceSegment] = []
    @Published var floorPolygons: [[RoomPoint2D]] = [] {
        didSet { if floorPolygons != oldValue { completenessChanged = true } }
    }
    @Published var objects: [RoomObjectBox] = []
    @Published var floorY: Double = -1.2
    @Published var roomPlanInstruction: String = "Slowly pan camera along walls to map room"
    @Published var roomPlanSupported: Bool = RoomCaptureSession.isSupported
    @Published var roomScanFinalized: Bool = false

    // Calibration & Display
    @Published var floorplanImage: UIImage? {
        didSet { cachedPlan = nil; completenessChanged = true }
    }
    private var cachedPlan: String?
    @Published var calibration: FloorplanCalibration = .empty {
        didSet { completenessChanged = true }
    }
    @Published var pickTarget: CalibrationPickTarget = .none
    @Published var showRoomWallsOnFloorplan: Bool = true
    @Published var mapRotationDeg: Double = 0.0 {
        didSet { completenessChanged = true }
    }
    @Published var hasAutoAligned: Bool = false
    @Published var ciscoLightTheme: Bool = true
    @Published var heatmapPalette: HeatmapPalette = .ekahau
    @Published var heatmapOpacity = 0.70
    @Published var requirementProfile: RequirementProfile = .standard
    @Published var showEstimatedAPs = false {
        didSet {
            if !showEstimatedAPs { cachedEstimatedAPs = nil }
            scene3DRevision += 1
        }
    }
    @Published var showPointLabels: Bool = false
    @Published var clipHeatmapToRoom: Bool = false
    @Published var rssiCutoffDbm: Double = -85.0

    // Multiple geometry changes (load, clear, re-anchor) coalesce on the next read.
    // Pose, zoom, RF selections and thresholds never invalidate the grid.
    @Published var surveyRadius: Double = 2 {
        didSet { completenessChanged = true }
    }
    @Published var showSurveyGaps = false
    private var completenessChanged = true
    private var cachedCompleteness: SurveyCompleteness?
    var completeness: SurveyCompleteness? {
        if completenessChanged {
            cachedCompleteness = SurveyCompleteness(
                points: points, walls: walls, floors: floorPolygons,
                calibration: floorplanImage == nil ? nil : calibration,
                rotationDeg: mapRotationDeg, radius: surveyRadius
            )
            completenessChanged = false
        }
        return cachedCompleteness
    }

    var showingGaps: Bool { showSurveyGaps && completeness != nil }

    // 3D Viewer Options
    @Published var useCisco3DDomes: Bool = true
    @Published var elevate3DHeatmap: Bool = true
    @Published var show3DWalls: Bool = true
    @Published var show3DObjects: Bool = true
    @Published var scene3DRevision: Int = 0

    // Live Camera Pose
    @Published var cameraX: Double = 0
    @Published var cameraY: Double = 0
    @Published var cameraZ: Double = 0
    @Published var cameraYaw: Double = 0
    @Published var trackingStatus: String = "Scanning Room..."
    private var lastGoodPose: TimeInterval?
    private var poseReady: Bool {
        guard let lastGoodPose else { return false }
        return ProcessInfo.processInfo.systemUptime - lastGoodPose < 1
    }
    @Published private(set) var simulated = false

    // Survey Controls & Filters
    @Published var activeTool: SurveyToolMode = .stopAndGo {
        didSet {
            if activeTool == .autoWalk {
                isAutoWalkEnabled = true
            } else if isAutoWalkEnabled {
                isAutoWalkEnabled = false
                autoWalkWaitingForFreshScan = false
            }
        }
    }
    @Published var isAutoWalkEnabled: Bool = false
    @Published var autoWalkSpacingMeters: Double = 1.0
    @Published var autoWalkWaitingForFreshScan: Bool = false

    /// Multi-select "My Networks" SSID filter (empty = All SSIDs)
    @Published var selectedSSIDs: Set<String> = [] {
        didSet { cachedEstimatedAPs = nil }
    }
    /// Single-AP Coverage Isolation (BSSID)
    @Published var isolatedBSSID: String? = nil {
        didSet { cachedEstimatedAPs = nil }
    }
    @Published var selectedBand: BandFilter = .all {
        didSet { cachedEstimatedAPs = nil }
    }
    @Published var selectedMetric: HeatmapMetric = .primaryRSSI

    // Backward-compatible single-SSID facade for legacy views
    var selectedSSID: String {
        get {
            if selectedSSIDs.isEmpty { return "ALL" }
            if selectedSSIDs.count == 1, let first = selectedSSIDs.first { return first }
            return "\(selectedSSIDs.count) SSIDs"
        }
        set {
            isolatedBSSID = nil
            if newValue == "ALL" || newValue.isEmpty {
                selectedSSIDs.removeAll()
            } else {
                selectedSSIDs = [newValue]
            }
        }
    }

    // Saved Maps Library, Inspection, Field Notes & Toast Feedback
    @Published var savedLocalMaps: [SavedLocalMapMeta] = []
    @Published var isViewingSavedMap: Bool = false
    @Published private(set) var manualResume = false
    private var draftTask: Task<Void, Never>?
    private let draftWriter = DispatchQueue(label: "WiPi.draft", qos: .utility)
    @Published var inspectedPoint: SurveyPoint?
    @Published var inspectedNote: FieldNote?
    @Published var pendingNoteLocation: RoomPoint2D?
    @Published var pendingManualAPLocation: RoomPoint2D?
    @Published var toastMessage: String?

    var onRestartRoomScan: (() -> Void)?
    var onFinalizeRoomScan: (() -> Void)?

    private var lastAutoWalkPos: SIMD2<Double>?
    private var lastRecordedScanId: Int?
    private var lastRecordedScanTimestamp: Double = 0

    private var savedMapsDir: URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("SavedMaps", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    init() {
        self.surveyId = UUID().uuidString
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyy-MM-dd HH:mm"
        self.surveyName = "Site Survey \(fmt.string(from: Date()))"
        refreshSavedMaps()
    }

    func showToast(_ msg: String) {
        self.toastMessage = msg
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_600_000_000)
            if self.toastMessage == msg {
                self.toastMessage = nil
            }
        }
    }

    // MARK: - Network & AP Filtering Helpers

    func toggleSSID(_ ssid: String) {
        isolatedBSSID = nil
        if selectedSSIDs.contains(ssid) {
            selectedSSIDs.remove(ssid)
        } else {
            selectedSSIDs.insert(ssid)
        }
        scene3DRevision += 1
    }

    func clearSSIDFilter() {
        selectedSSIDs.removeAll()
        isolatedBSSID = nil
        scene3DRevision += 1
    }

    func isolateAP(bssid: String?) {
        if isolatedBSSID == bssid {
            isolatedBSSID = nil
        } else {
            isolatedBSSID = bssid
        }
        scene3DRevision += 1
    }

    func apMatchesFilter(_ ap: APRecord) -> Bool {
        if let iso = isolatedBSSID {
            return ap.bssid.caseInsensitiveCompare(iso) == .orderedSame
        }
        if !selectedSSIDs.isEmpty && !selectedSSIDs.contains(ap.ssid) {
            return false
        }
        if selectedBand != .all && ap.band != selectedBand.rawValue {
            return false
        }
        return true
    }

    var isolatedAPLabel: String? {
        guard let iso = isolatedBSSID else { return nil }
        if let est = estimatedAPs.first(where: { $0.bssid.caseInsensitiveCompare(iso) == .orderedSame }) {
            return "\(est.ssid) · \(est.manufacturer) (Ch \(est.ch))"
        }
        for pt in points {
            if let ap = pt.aps.first(where: { $0.bssid.caseInsensitiveCompare(iso) == .orderedSame }) {
                return "\(ap.displayLabel) (Ch \(ap.channel))"
            }
        }
        return iso
    }

    func knownSSIDs(liveScan: ScanPayload?) -> [String] {
        var set: Set<String> = []
        if let aps = liveScan?.aps {
            for ap in aps where !ap.ssid.isEmpty { set.insert(ap.ssid) }
        }
        for pt in points {
            for ap in pt.aps where !ap.ssid.isEmpty { set.insert(ap.ssid) }
        }
        return set.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }

    // MARK: - Local Map Persistence

    func refreshSavedMaps() {
        let fm = FileManager.default
        guard let files = try? fm.contentsOfDirectory(at: savedMapsDir, includingPropertiesForKeys: [.contentModificationDateKey], options: .skipsHiddenFiles) else {
            savedLocalMaps = []
            return
        }
        let sorted = files.filter { ["json", "draft"].contains($0.pathExtension) }.sorted { a, b in
            let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return da > db
        }
        var items: [SavedLocalMapMeta] = []
        let dec = JSONDecoder()
        for url in sorted {
            if let data = try? Data(contentsOf: url),
               let payload = try? dec.decode(SurveySessionExport.self, from: data) {
                items.append(SavedLocalMapMeta(
                    id: url.lastPathComponent,
                    name: payload.name,
                    createdAt: payload.createdAt,
                    pointCount: payload.points.count,
                    wallCount: payload.walls.count,
                    fileURL: url
                ))
            }
        }
        self.savedLocalMaps = items
    }

    private var draftURL: URL { savedMapsDir.appendingPathComponent(surveyId + ".draft") }

    func scheduleDraft() {
        guard !isViewingSavedMap, draftTask == nil else { return }
        draftTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            self?.flushDraft()
        }
    }

    func flushDraft(wait: Bool = false) {
        let pending = draftTask != nil
        draftTask?.cancel()
        draftTask = nil
        if pending && !isViewingSavedMap {
            let url = draftURL
            if points.isEmpty && walls.isEmpty && notes.isEmpty && manualAPs.isEmpty && floorplanImage == nil {
                draftWriter.async { try? FileManager.default.removeItem(at: url) }
            } else {
                let payload = buildExportPayload()
                draftWriter.async { [weak self] in
                    do { try JSONEncoder().encode(payload).write(to: url, options: .atomic) }
                    catch { Task { @MainActor in self?.showToast("Autosave failed. Check storage and save manually.") } }
                }
            }
        }
        if wait { draftWriter.sync {} }
    }

    func resumeManualSurvey() {
        guard isViewingSavedMap else { return }
        manualResume = true
        isViewingSavedMap = false
        lastRecordedScanId = nil
        lastAutoWalkPos = nil
        surveyId = UUID().uuidString
        activeTool = .stopAndGo
        showToast("Working on a copy. Tap the existing plan to measure.")
    }

    func saveCurrentMapLocally(customName: String? = nil) -> SurveySessionExport? {
        if let n = customName?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty {
            self.surveyName = n
        }
        let payload = buildExportPayload()
        guard let data = try? JSONEncoder().encode(payload) else {
            showToast("Cannot encode survey. The local draft is unchanged.")
            return nil
        }
        let safeId = payload.id.filter { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }
        let fileURL = savedMapsDir.appendingPathComponent("\(safeId.isEmpty ? "map" : safeId).json")
        do {
            try data.write(to: fileURL, options: .atomic)
            draftTask?.cancel()
            draftTask = nil
            let url = draftURL
            draftWriter.sync { try? FileManager.default.removeItem(at: url) }
            refreshSavedMaps()
            UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            return payload
        } catch {
            showToast("Save failed: \(error.localizedDescription)")
            return nil
        }
    }

    func loadSavedMap(from url: URL) {
        guard let data = try? Data(contentsOf: url),
              let payload = try? JSONDecoder().decode(SurveySessionExport.self, from: data) else {
            showToast("Failed to load saved map")
            return
        }
        applyLoadedSurvey(payload)
    }

    func loadDemoSurvey() {
        let demo = DemoSurveyFactory.sampleOfficeSurvey()
        applyLoadedSurvey(demo)
        if let last = demo.points.last {
            cameraX = last.x
            cameraY = last.y
            cameraZ = last.z
            cameraYaw = last.headingRad
        }
        trackingStatus = "Demo Sample Loaded"
    }

    func applyLoadedSurvey(_ payload: SurveySessionExport) {
        flushDraft(wait: true)
        manualResume = false
        self.isViewingSavedMap = true
        self.activeTool = .inspect
        self.isAutoWalkEnabled = false
        self.autoWalkWaitingForFreshScan = false
        showSurveyGaps = false
        self.surveyId = payload.id
        self.surveyName = payload.name
        self.points = payload.points
        simulated = payload.simulated == true || payload.id.hasPrefix("demo_")
        if let profile = payload.profile.flatMap(RequirementProfile.init(rawValue:)) { requirementProfile = profile }
        self.notes = payload.notes ?? []
        self.manualAPs = payload.manualAPs ?? []
        self.walls = payload.walls
        self.doors = payload.doors
        self.windows = payload.windows
        self.openings = []
        self.floorPolygons = payload.floors
        self.objects = payload.objects
        self.floorY = payload.floorY
        self.mapRotationDeg = payload.mapRotationDeg
        self.hasAutoAligned = true
        self.isolatedBSSID = nil
        if let cal = payload.calibration {
            self.calibration = cal
        } else {
            self.calibration = .empty
        }
        if let b64 = payload.floorplanJpegBase64, let d = Data(base64Encoded: b64), let img = UIImage(data: d) {
            self.floorplanImage = img
        } else {
            self.floorplanImage = nil
        }
        self.inspectedPoint = nil
        self.inspectedNote = nil
        self.scene3DRevision += 1
        showToast("Loaded '\(payload.name)' (\(payload.points.count) pts)")
    }

    func deleteLocalMap(id: String) {
        if let meta = savedLocalMaps.first(where: { $0.id == id }) {
            try? FileManager.default.removeItem(at: meta.fileURL)
            refreshSavedMaps()
        }
    }

    // MARK: - RoomPlan & Pose Updates

    func updateRoomPlan(_ room: CapturedRoom) {
        guard !isViewingSavedMap, !manualResume else { return }
        func extractSurfaces(_ list: [CapturedRoom.Surface], kind: String) -> [RoomSurfaceSegment] {
            list.compactMap { s in
                let halfW = s.dimensions.x * 0.5
                let halfH = s.dimensions.y * 0.5
                if halfW < 0.08 { return nil }
                let p1 = s.transform * SIMD4<Float>(-halfW, 0, 0, 1)
                let p2 = s.transform * SIMD4<Float>(+halfW, 0, 0, 1)
                let cy = Double(s.transform.columns.3.y)
                return RoomSurfaceSegment(
                    kind: kind,
                    x1: Double(p1.x), z1: Double(p1.z),
                    x2: Double(p2.x), z2: Double(p2.z),
                    yMin: cy - Double(halfH),
                    yMax: cy + Double(halfH)
                )
            }
        }

        let newWalls = extractSurfaces(room.walls, kind: "wall")
        let newDoors = extractSurfaces(room.doors, kind: "door")
        let newWindows = extractSurfaces(room.windows, kind: "window")
        let newOpenings = extractSurfaces(room.openings, kind: "opening")

        var newFloors: [[RoomPoint2D]] = []
        var detectedFloorY: Double? = nil
        for fl in room.floors {
            let corners = fl.polygonCorners
            if corners.count >= 3 {
                var poly: [RoomPoint2D] = []
                for c in corners {
                    let wp = fl.transform * SIMD4<Float>(c.x, c.y, c.z, 1)
                    poly.append(RoomPoint2D(x: Double(wp.x), z: Double(wp.z)))
                    detectedFloorY = Double(wp.y)
                }
                newFloors.append(poly)
            } else if fl.dimensions.x > 0.3 && fl.dimensions.y > 0.3 {
                let hx = fl.dimensions.x * 0.5
                let hy = fl.dimensions.y * 0.5
                let localCorners = [
                    SIMD4<Float>(-hx, -hy, 0, 1), SIMD4<Float>(hx, -hy, 0, 1),
                    SIMD4<Float>(hx, hy, 0, 1), SIMD4<Float>(-hx, hy, 0, 1)
                ]
                var poly: [RoomPoint2D] = []
                for lc in localCorners {
                    let wp = fl.transform * lc
                    poly.append(RoomPoint2D(x: Double(wp.x), z: Double(wp.z)))
                    detectedFloorY = Double(wp.y)
                }
                newFloors.append(poly)
            }
        }
        if detectedFloorY == nil, let firstWall = newWalls.first {
            detectedFloorY = firstWall.yMin
        }

        let newObjects: [RoomObjectBox] = room.objects.map { obj in
            let hx = obj.dimensions.x * 0.5
            let hz = obj.dimensions.z * 0.5
            let localRect = [
                SIMD4<Float>(-hx, 0, -hz, 1), SIMD4<Float>(hx, 0, -hz, 1),
                SIMD4<Float>(hx, 0, hz, 1), SIMD4<Float>(-hx, 0, hz, 1)
            ]
            let corners = localRect.map { lc -> RoomPoint2D in
                let wp = obj.transform * lc
                return RoomPoint2D(x: Double(wp.x), z: Double(wp.z))
            }
            let pos = obj.transform.columns.3
            let yaw = atan2(Double(obj.transform.columns.0.z), Double(obj.transform.columns.0.x))
            return RoomObjectBox(
                category: "\(obj.category)",
                cx: Double(pos.x), cy: Double(pos.y), cz: Double(pos.z),
                width: Double(obj.dimensions.x),
                height: Double(obj.dimensions.y),
                depth: Double(obj.dimensions.z),
                yawRad: yaw,
                corners: corners
            )
        }

        self.walls = newWalls
        self.doors = newDoors
        self.windows = newWindows
        self.openings = newOpenings
        self.floorPolygons = newFloors
        self.objects = newObjects
        if let fy = detectedFloorY { self.floorY = fy }

        if !hasAutoAligned && !newWalls.isEmpty {
            autoStraightenWalls()
            hasAutoAligned = true
        }
        self.scene3DRevision += 1
    }

    func updatePose(x: Double, y: Double, z: Double, yaw: Double, tracking: String, reliable: Bool, latestScan: ScanPayload?) {
        guard !manualResume, !isViewingSavedMap else { lastGoodPose = nil; return }
        lastGoodPose = reliable ? ProcessInfo.processInfo.systemUptime : nil
        cameraX = x
        cameraY = y
        cameraZ = z
        cameraYaw = yaw
        trackingStatus = tracking

        guard !isViewingSavedMap, isAutoWalkEnabled, reliable, pickTarget == .none,
              floorplanImage == nil || calibration.isCalibrated,
              let scan = latestScan, scan.isFresh else {
            if autoWalkWaitingForFreshScan { autoWalkWaitingForFreshScan = false }
            return
        }

        let cur = SIMD2<Double>(x, z)
        let movedEnough: Bool
        if let prev = lastAutoWalkPos {
            movedEnough = simd_distance(cur, prev) >= autoWalkSpacingMeters
        } else {
            movedEnough = true
        }
        guard movedEnough else { return }

        let recorded = recordPointAt(worldX: x, worldZ: z, from: scan, updateCameraPose: false, automatic: true)
        if !recorded && !autoWalkWaitingForFreshScan { autoWalkWaitingForFreshScan = true }
    }

    func autoStraightenWalls() {
        if let longest = walls.max(by: { hypot($0.x2 - $0.x1, $0.z2 - $0.z1) < hypot($1.x2 - $1.x1, $1.z2 - $1.z1) }) {
            let angDeg = atan2(longest.z2 - longest.z1, longest.x2 - longest.x1) * 180.0 / .pi
            mapRotationDeg = -angDeg
        } else {
            mapRotationDeg = -(cameraYaw * 180.0 / .pi) - 90.0
        }
    }

    // MARK: - Floorplan Calibration

    func setFloorplanImage(_ img: UIImage) {
        floorplanImage = img
        var cal = FloorplanCalibration.empty
        cal.imgWidth = Double(img.size.width)
        cal.imgHeight = Double(img.size.height)
        cal.offsetPxX = cal.imgWidth * 0.5
        cal.offsetPxY = cal.imgHeight * 0.5
        cal.scalePxPerMeter = max(20.0, min(cal.imgWidth, cal.imgHeight) / 20.0)
        cal.isCalibrated = false
        calibration = cal
        pickTarget = .none
        scene3DRevision += 1
        showToast("Floorplan imported — calibrate two points before measuring")
    }

    func handleFloorplanTap(normalizedU u: Double, normalizedV v: Double) {
        guard poseReady else { showToast("Wait for stable tracking before calibration."); return }
        switch pickTarget {
        case .pickA:
            calibration.pointAImgU = u; calibration.pointAImgV = v
            calibration.pointAWorldX = cameraX; calibration.pointAWorldZ = cameraZ
            calibration.pointBWorldX = nil
            calibration.pointBWorldZ = nil
            calibration.pointBImgU = nil
            calibration.pointBImgV = nil
            pickTarget = .pickB
            scene3DRevision += 1
        case .pickB:
            calibration.pointBImgU = u; calibration.pointBImgV = v
            calibration.pointBWorldX = cameraX; calibration.pointBWorldZ = cameraZ
            if calibration.solveFromTwoPoints() {
                pickTarget = .none
                showToast("Floorplan calibrated (\(String(format: "%.1f", calibration.scalePxPerMeter)) px/m)")
            }
            else { showToast("Move farther from A and pick a distinct point B.") }
            scene3DRevision += 1
        case .reAnchor:
            calibration.reAnchor(worldX: cameraX, worldZ: cameraZ, toImgU: u, imgV: v)
            pickTarget = .none
            scene3DRevision += 1
            showToast("Position re-anchored")
        case .none:
            break
        }
    }

    // MARK: - Survey Point Recording (ARKit & Stop-and-Go)

    func recordPoint(from scan: ScanPayload) {
        recordPointAt(worldX: cameraX, worldZ: cameraZ, from: scan, updateCameraPose: false)
    }

    @discardableResult
    func recordPointAt(worldX wx: Double, worldZ wz: Double, from scan: ScanPayload,
                       updateCameraPose: Bool = true, automatic: Bool = false) -> Bool {
        func reject(_ message: String) -> Bool {
            if !automatic { showToast(message) }
            return false
        }
        guard !isViewingSavedMap, pickTarget == .none, floorplanImage == nil || calibration.isCalibrated else {
            return reject("Finish floorplan calibration before measuring.")
        }
        guard updateCameraPose || poseReady else { return reject("Tracking unavailable. Tap the map to place a point.") }
        // A fresh scan with no APs is still a measurement of this location.
        guard scan.isFresh,
              scan.scanId != lastRecordedScanId || scan.timestampUnix != lastRecordedScanTimestamp else {
            return reject("Wait for a new Wi-Fi reading.")
        }
        guard points.isEmpty || simulated == scan.simulated else {
            return reject("Start a new survey before switching between demo and real data.")
        }
        simulated = scan.simulated
        let pt = SurveyPoint(
            associatedBSSID: scan.associatedBSSID,
            id: UUID(),
            timestamp: scan.timestampUnix,
            x: wx, y: cameraY, z: wz,
            headingRad: cameraYaw,
            scanId: scan.scanId,
            aps: scan.aps
        )
        points.append(pt)
        if updateCameraPose {
            cameraX = wx
            cameraZ = wz
        }
        lastAutoWalkPos = SIMD2<Double>(wx, wz)
        lastRecordedScanId = scan.scanId
        lastRecordedScanTimestamp = scan.timestampUnix
        autoWalkWaitingForFreshScan = false
        scene3DRevision += 1
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        return true
    }

    func undoLastPoint() {
        guard !points.isEmpty else { return }
        let removed = points.removeLast()
        if inspectedPoint?.id == removed.id { inspectedPoint = nil }
        if let last = points.last {
            lastAutoWalkPos = SIMD2<Double>(last.x, last.z)
        } else {
            lastAutoWalkPos = nil
        }
        lastRecordedScanId = nil
        autoWalkWaitingForFreshScan = false
        scene3DRevision += 1
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        showToast("Undid last point (\(points.count) left)")
    }

    func deletePoint(id: UUID) {
        guard let idx = points.firstIndex(where: { $0.id == id }) else { return }
        points.remove(at: idx)
        if inspectedPoint?.id == id { inspectedPoint = nil }
        if let last = points.last {
            lastAutoWalkPos = SIMD2<Double>(last.x, last.z)
        } else {
            lastAutoWalkPos = nil
        }
        scene3DRevision += 1
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        showToast("Deleted survey point (\(points.count) left)")
    }

    // MARK: - Field Notes & Manual AP Markers

    func addFieldNote(x: Double, z: Double, title: String, body: String, category: FieldNoteCategory, photo: UIImage?) {
        var b64: String? = nil
        if let img = photo {
            let maxDim: CGFloat = 900
            let sc = min(1.0, maxDim / max(img.size.width, img.size.height))
            let sz = CGSize(width: img.size.width * sc, height: img.size.height * sc)
            let resized = UIGraphicsImageRenderer(size: sz).image { _ in img.draw(in: CGRect(origin: .zero, size: sz)) }
            b64 = resized.jpegData(compressionQuality: 0.7)?.base64EncodedString()
        }
        let note = FieldNote(
            id: UUID(),
            x: x,
            z: z,
            title: title.isEmpty ? category.rawValue : title,
            body: body,
            category: category,
            photoJpegBase64: b64,
            createdAt: Date().timeIntervalSince1970
        )
        notes.append(note)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        showToast("Added \(category.rawValue)")
    }

    func deleteFieldNote(id: UUID) {
        notes.removeAll { $0.id == id }
        if inspectedNote?.id == id { inspectedNote = nil }
        showToast("Deleted note")
    }

    func addManualAP(x: Double, z: Double, name: String, model: String, notes: String) {
        let ap = ManualAPMarker(
            id: UUID(),
            x: x,
            z: z,
            name: name.isEmpty ? "AP-\(manualAPs.count + 1)" : name,
            model: model,
            notes: notes
        )
        manualAPs.append(ap)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        showToast("Marked \(ap.name)")
    }

    func deleteManualAP(id: UUID) {
        manualAPs.removeAll { $0.id == id }
        showToast("Removed AP marker")
    }

    // MARK: - Metrics, Stats & RSSI-Weighted Centroid AP Estimation

    func bandInfoForCurrentMetric(_ v: Double) -> (r: Double, g: Double, b: Double, band: Int) {
        CiscoColors.bandInfo(
            forMetric: selectedMetric,
            value: v,
            palette: heatmapPalette,
            profile: requirementProfile
        )
    }

    func colorForCurrentMetricUI(_ v: Double) -> UIColor {
        let c = bandInfoForCurrentMetric(v)
        return UIColor(red: c.r, green: c.g, blue: c.b, alpha: 1.0)
    }

    /// Computes Co-Channel Interference (other distinct physical APs on same channel with RSSI >= -85 dBm)
    private func computeCCI(for primary: APRecord, in allAPs: [APRecord]) -> Int {
        let primaryPhys = primary.physicalApId ?? String(primary.bssid.prefix(14))
        var otherPhys: Set<String> = []
        for ap in allAPs {
            if ap.channel == primary.channel && ap.band == primary.band && ap.rssiDbm >= -85.0 {
                let phys = ap.physicalApId ?? String(ap.bssid.prefix(14))
                if phys != primaryPhys {
                    otherPhys.insert(phys)
                }
            }
        }
        return otherPhys.count
    }

    func metricValue(for pt: SurveyPoint) -> Double? {
        let filtered = pt.aps.filter { apMatchesFilter($0) }.sorted { $0.rssiDbm > $1.rssiDbm }
        guard let best = filtered.first else { return nil }

        switch selectedMetric {
        case .primaryRSSI:
            return best.rssiDbm
        case .secondaryRSSI:
            return filtered.dropFirst().first { other in
                guard other.bssid != best.bssid else { return false }
                if let id = best.physicalApId, !id.isEmpty, id == other.physicalApId, best.band == other.band { return false }
                return true
            }?.rssiDbm
        case .snr:
            if let s = best.monSnrDb { return s }
            guard let noise = best.monNoiseDbm else { return nil }
            return max(0.0, best.rssiDbm - noise)
        case .cci:
            return Double(computeCCI(for: best, in: pt.aps))
        case .qbssUtil:
            return best.qbssUtilPct
        case .monRetry:
            return best.monRetryPct
        case .networkHealth:
            let rssiOK = best.rssiDbm >= requirementProfile.minPrimaryDbm
            let rssiMarginal = best.rssiDbm >= (requirementProfile.minPrimaryDbm - 6.0)
            guard let snrVal = best.monSnrDb ?? best.monNoiseDbm.map({ max(0, best.rssiDbm - $0) }) else { return nil }
            let snrOK = snrVal >= requirementProfile.minSnrDb
            let cciVal = computeCCI(for: best, in: pt.aps)
            let cciOK = cciVal <= requirementProfile.maxCciCount
            if rssiOK && snrOK && cciOK { return 100.0 }
            if rssiMarginal && cciVal <= (requirementProfile.maxCciCount + 1) { return 55.0 }
            return 10.0
        }
    }

    var currentMetricTargetLabel: String {
        switch selectedMetric {
        case .primaryRSSI: return "Target ≥ \(Int(requirementProfile.minPrimaryDbm)) dBm"
        case .secondaryRSSI: return "Target ≥ \(Int(requirementProfile.minSecondaryDbm)) dBm"
        case .snr: return "Target ≥ \(Int(requirementProfile.minSnrDb)) dB"
        case .cci: return "Target ≤ \(requirementProfile.maxCciCount) APs"
        case .qbssUtil: return "Target ≤ \(Int(requirementProfile.maxUtilPct))%"
        case .monRetry: return "Target ≤ \(Int(requirementProfile.maxRetryPct))%"
        case .networkHealth: return requirementProfile.rawValue
        }
    }

    /// Requirement-profile driven Coverage Health Summary
    var coverageStats: (passPct: Int, avg: Double, min: Double, max: Double, roomW: Double, roomD: Double, measured: Int) {
        let vals = points.compactMap { metricValue(for: $0) }
        let avg = vals.isEmpty ? 0 : vals.reduce(0, +) / Double(vals.count)
        let mn = vals.min() ?? 0
        let mx = vals.max() ?? 0
        let passCount: Int
        switch selectedMetric {
        case .primaryRSSI:
            passCount = vals.filter { $0 >= requirementProfile.minPrimaryDbm }.count
        case .secondaryRSSI:
            passCount = vals.filter { $0 >= requirementProfile.minSecondaryDbm }.count
        case .snr:
            passCount = vals.filter { $0 >= requirementProfile.minSnrDb }.count
        case .cci:
            passCount = vals.filter { $0 <= Double(requirementProfile.maxCciCount) }.count
        case .qbssUtil:
            passCount = vals.filter { $0 <= requirementProfile.maxUtilPct }.count
        case .monRetry:
            passCount = vals.filter { $0 <= requirementProfile.maxRetryPct }.count
        case .networkHealth:
            passCount = vals.filter { $0 >= 75.0 }.count
        }
        let passPct = vals.isEmpty ? 0 : Int((Double(passCount) * 100.0 / Double(vals.count)).rounded())

        var minX = Double.greatestFiniteMagnitude, maxX = -Double.greatestFiniteMagnitude
        var minZ = Double.greatestFiniteMagnitude, maxZ = -Double.greatestFiniteMagnitude
        for w in walls {
            minX = min(minX, min(w.x1, w.x2)); maxX = max(maxX, max(w.x1, w.x2))
            minZ = min(minZ, min(w.z1, w.z2)); maxZ = max(maxZ, max(w.z1, w.z2))
        }
        let rw = walls.isEmpty ? 0 : max(0, maxX - minX)
        let rd = walls.isEmpty ? 0 : max(0, maxZ - minZ)
        return (passPct, avg, mn, mx, rw, rd, vals.count)
    }

    // Only measurements and AP filters affect the estimates, never live camera poses.
    private var cachedEstimatedAPs: [EstimatedAP]?
    var estimatedAPs: [EstimatedAP] {
        guard showEstimatedAPs else { return [] }
        if let cachedEstimatedAPs { return cachedEstimatedAPs }
        let estimates = EstimatedAP.estimates(from: points, matching: apMatchesFilter)
        cachedEstimatedAPs = estimates
        return estimates
    }

    // MARK: - Reset & Export

    func clearSurvey() {
        flushDraft(wait: true)
        manualResume = false
        isViewingSavedMap = false
        isAutoWalkEnabled = false
        autoWalkWaitingForFreshScan = false
        activeTool = .stopAndGo
        showSurveyGaps = false
        points.removeAll()
        notes.removeAll()
        manualAPs.removeAll()
        walls.removeAll()
        doors.removeAll()
        windows.removeAll()
        openings.removeAll()
        floorPolygons.removeAll()
        objects.removeAll()
        floorplanImage = nil
        calibration = .empty
        pickTarget = .none
        inspectedPoint = nil
        inspectedNote = nil
        pendingNoteLocation = nil
        pendingManualAPLocation = nil
        isolatedBSSID = nil
        lastAutoWalkPos = nil
        lastRecordedScanId = nil
        lastRecordedScanTimestamp = 0
        lastGoodPose = nil
        simulated = false
        hasAutoAligned = false
        roomScanFinalized = false
        surveyId = UUID().uuidString
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyy-MM-dd HH:mm"
        surveyName = "Site Survey \(fmt.string(from: Date()))"
        onRestartRoomScan?()
        scene3DRevision += 1
        showToast("Ready for new survey")
    }

    func buildExportPayload() -> SurveySessionExport {
        if let img = floorplanImage, cachedPlan == nil {
            let maxDim: CGFloat = 1000
            let sc = min(1.0, maxDim / max(img.size.width, img.size.height))
            let sz = CGSize(width: img.size.width * sc, height: img.size.height * sc)
            let resized = UIGraphicsImageRenderer(size: sz).image { _ in img.draw(in: CGRect(origin: .zero, size: sz)) }
            cachedPlan = resized.jpegData(compressionQuality: 0.65)?.base64EncodedString()
        }
        var payload = SurveySessionExport(
            id: surveyId,
            name: surveyName,
            createdAt: ISO8601DateFormatter().string(from: Date()),
            points: points,
            walls: walls,
            doors: doors,
            windows: windows,
            floors: floorPolygons,
            objects: objects,
            floorY: floorY,
            mapRotationDeg: mapRotationDeg,
            calibration: floorplanImage != nil ? calibration : nil,
            floorplanJpegBase64: cachedPlan,
            notes: notes.isEmpty ? nil : notes,
            manualAPs: manualAPs.isEmpty ? nil : manualAPs
        )
        payload.simulated = simulated
        payload.profile = requirementProfile.rawValue
        return payload
    }

    func exportJSONFileURL() -> URL? {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? enc.encode(buildExportPayload()) else { return nil }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(surveyId).json")
        try? data.write(to: url)
        return url
    }

    func exportPDFReportURL() -> URL? {
        SurveyReportExporter.generatePDFReport(store: self)
    }
}
