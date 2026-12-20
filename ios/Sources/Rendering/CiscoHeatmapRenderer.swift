import Foundation
import CoreGraphics
import SwiftUI

// MARK: - Survey completeness (independent of RF filters and interpolation)

struct SurveyCompleteness {
    /// Image metres or rotated RoomPlan metres; never the camera or RF bloom bounds.
    let bounds: CGRect
    let percent: Int
    let unvisitedArea: Double
    let gapPath: Path // Unit rectangle, top left origin

    var hasGaps: Bool { percent < 100 }

    var areaLabel: String {
        let area = hasGaps && unvisitedArea < 0.1 ? "<0.1" : String(format: "%.1f", unvisitedArea)
        return "\(area) m² unvisited"
    }

    init?(points: [SurveyPoint], walls: [RoomSurfaceSegment], floors: [[RoomPoint2D]],
          calibration: FloorplanCalibration?, rotationDeg: Double, radius: Double) {
        let project: (Double, Double) -> CGPoint
        let rect: CGRect
        if let cal = calibration {
            guard cal.isCalibrated, cal.scalePxPerMeter > 0 else { return nil }
            let width = cal.imgWidth / cal.scalePxPerMeter
            let height = cal.imgHeight / cal.scalePxPerMeter
            guard width > 0, height > 0 else { return nil }
            rect = CGRect(x: 0, y: 0, width: width, height: height)
            project = { x, z in
                let uv = cal.worldToNormalized(x, z)
                return CGPoint(x: uv.x * width, y: uv.y * height)
            }
        } else {
            let angle = rotationDeg * .pi / 180
            // Avoid a spurious extra grid row from cos(π/2) on an exact half-metre edge.
            let quarterTurn = rotationDeg.truncatingRemainder(dividingBy: 90) == 0
            let c = quarterTurn ? cos(angle).rounded() : cos(angle)
            let s = quarterTurn ? sin(angle).rounded() : sin(angle)
            project = { x, z in CGPoint(x: c * x - s * z, y: s * x + c * z) }
            var extent = CGRect.null
            func include(_ x: Double, _ z: Double) {
                extent = extent.union(CGRect(origin: project(x, z), size: .zero))
            }
            for polygon in floors where polygon.count >= 3 {
                for p in polygon { include(p.x, p.z) }
            }
            if extent.isEmpty {
                guard walls.count >= 2 else { return nil }
                extent = .null
                for wall in walls {
                    include(wall.x1, wall.z1)
                    include(wall.x2, wall.z2)
                }
            }
            guard !extent.isEmpty else { return nil }
            rect = extent
        }

        let width = Double(rect.width), height = Double(rect.height)
        guard width.isFinite, height.isFinite else { return nil }
        let step = max(0.5, max(width, height) / 200)
        let cols = Int(ceil(width / step)), rows = Int(ceil(height / step))
        let dx = width / Double(cols), dz = height / Double(rows)
        let total = cols * rows
        var visited = [Bool](repeating: false, count: total)
        var count = 0
        let barriers = walls.map { wall in
            let a = project(wall.x1, wall.z1), b = project(wall.x2, wall.z2)
            return (a: a, dx: Double(b.x - a.x), dz: Double(b.y - a.y))
        }

        // Visit only the small window of cells within each measurement's radius.
        func indices(_ position: Double, step: Double, count: Int) -> Range<Int> {
            let start = max(0, (position - radius) / step)
            let end = min(Double(count), (position + radius) / step + 1)
            return Int(start)..<Int(end)
        }
        for point in points {
            let p = project(point.x, point.z)
            let x = Double(p.x - rect.minX), z = Double(p.y - rect.minY)
            guard x >= -radius, x <= width + radius, z >= -radius, z <= height + radius else { continue }
            let columns = indices(x, step: dx, count: cols)
            for row in indices(z, step: dz, count: rows) {
                let vz = (Double(row) + 0.5) * dz - z
                for col in columns {
                    let index = row * cols + col
                    if visited[index] { continue }
                    let vx = (Double(col) + 0.5) * dx - x
                    guard vx * vx + vz * vz <= radius * radius else { continue }
                    let blocked = barriers.contains { wall in
                        let det = vx * wall.dz - vz * wall.dx
                        guard abs(det) > 1e-10 else { return false }
                        let qx = Double(wall.a.x - p.x), qz = Double(wall.a.y - p.y)
                        let t = (qx * wall.dz - qz * wall.dx) / det
                        let u = (qx * vz - qz * vx) / det
                        // Allow a reading or cell on a wall, but not sight through a wall joint.
                        return t > 1e-10 && t < 1 - 1e-10 && u >= -1e-10 && u <= 1 + 1e-10
                    }
                    if !blocked {
                        visited[index] = true
                        count += 1
                    }
                }
            }
            if count == total { break }
        }

        // Cache horizontal runs, not thousands of individual shapes on every pose update.
        var gaps = Path()
        if count == 0 {
            gaps.addRect(CGRect(x: 0, y: 0, width: 1, height: 1))
        } else if count < total {
            let w = 1 / Double(cols), h = 1 / Double(rows)
            for row in 0..<rows {
                var col = 0
                while col < cols {
                    if visited[row * cols + col] { col += 1; continue }
                    let start = col
                    repeat { col += 1 } while col < cols && !visited[row * cols + col]
                    gaps.addRect(CGRect(x: Double(start) * w, y: Double(row) * h,
                                        width: Double(col - start) * w, height: h))
                }
            }
        }
        bounds = rect
        percent = 100 * count / total
        unvisitedArea = Double(total - count) * dx * dz
        gapPath = gaps
    }
}

// MARK: - Thread-Safe High-Res Cisco Contour Bitmap Generator + Async Cache

struct HeatmapSample: Equatable, Sendable {
    let x: Double
    let z: Double
    let val: Double
}

struct HeatmapBounds: Equatable, Sendable {
    let minRX: Double
    let maxRX: Double
    let minRZ: Double
    let maxRZ: Double

    var width: Double { max(0.1, maxRX - minRX) }
    var height: Double { max(0.1, maxRZ - minRZ) }
}

enum HeatmapModeKey: Equatable, Sendable {
    case roomPlan(bounds: HeatmapBounds, rotationDeg: Double)
    case calibrated(calibration: FloorplanCalibration)
}

struct HeatmapRenderSpec: Equatable, Sendable {
    let mode: HeatmapModeKey
    let widthPx: Int
    let heightPx: Int
    let samples: [HeatmapSample]
    let metric: HeatmapMetric
    let palette: HeatmapPalette
    let profile: RequirementProfile
    let rssiCutoffDbm: Double
    let floorPolygons: [[RoomPoint2D]]
    let clipToRoom: Bool
}

struct CachedHeatmapResult: Sendable {
    let spec: HeatmapRenderSpec
    let image: CGImage
}

struct CiscoHeatmapRenderer {
    /// Pure, thread-safe Cisco Prime Infrastructure Thermal Rainbow CGImage generator.
    static func renderContourImage(spec: HeatmapRenderSpec) -> CGImage? {
        let widthPx = spec.widthPx
        let heightPx = spec.heightPx
        let samples = spec.samples
        guard !samples.isEmpty, widthPx > 4, heightPx > 4 else { return nil }

        let count = widthPx * heightPx
        var rgba = [UInt8](repeating: 0, count: count * 4)

        let hasPolys = spec.clipToRoom && !spec.floorPolygons.isEmpty
        let cutoff = spec.rssiCutoffDbm
        let metric = spec.metric
        let isRSSIMetric = (metric == .primaryRSSI || metric == .secondaryRSSI)

        // Precompute inverse rotation for RoomPlan mode
        let rotRad: Double
        let cr: Double
        let sr: Double
        let bounds: HeatmapBounds
        let cal: FloorplanCalibration?

        switch spec.mode {
        case .roomPlan(let b, let rotDeg):
            bounds = b
            rotRad = rotDeg * .pi / 180.0
            cr = cos(rotRad)
            sr = sin(rotRad)
            cal = nil
        case .calibrated(let c):
            bounds = HeatmapBounds(minRX: 0, maxRX: 1, minRZ: 0, maxRZ: 1)
            rotRad = 0
            cr = 1
            sr = 0
            cal = c
        }

        let invW = 1.0 / Double(widthPx)
        let invH = 1.0 / Double(heightPx)
        let spanRX = bounds.maxRX - bounds.minRX
        let spanRZ = bounds.maxRZ - bounds.minRZ

        for py in 0..<heightPx {
            let v = (Double(py) + 0.5) * invH
            for px in 0..<widthPx {
                let u = (Double(px) + 0.5) * invW
                let wx: Double
                let wz: Double
                if let c = cal {
                    (wx, wz) = c.normalizedToWorld(u, v)
                } else {
                    let rx = bounds.minRX + u * spanRX
                    let rz = bounds.minRZ + v * spanRZ
                    wx = rx * cr + rz * sr
                    wz = -rx * sr + rz * cr
                }

                if hasPolys {
                    var insideAny = false
                    for poly in spec.floorPolygons {
                        if CiscoColors.pointInPolygon(x: wx, z: wz, poly: poly) {
                            insideAny = true
                            break
                        }
                    }
                    if !insideAny { continue }
                }

                var num = 0.0
                var den = 0.0
                var minD2 = Double.greatestFiniteMagnitude
                for s in samples {
                    let dx = wx - s.x
                    let dz = wz - s.z
                    let d2 = dx * dx + dz * dz
                    if d2 < minD2 { minD2 = d2 }
                    let w = 1.0 / (d2 + 0.18)
                    num += w * s.val
                    den += w
                }
                guard den > 0 else { continue }

                let minD = sqrt(minD2)
                var val = num / den
                if isRSSIMetric {
                    // Realistic radial path-loss bloom outside measured points (Cisco Prime style)
                    let decay = minD > 1.0 ? 2.6 * (minD - 1.0) : 0.0
                    val -= decay
                    if val < cutoff { continue }
                } else if !hasPolys && minD > 5.5 {
                    continue
                }

                let info = CiscoColors.bandInfo(
                    forMetric: metric,
                    value: val,
                    palette: spec.palette,
                    profile: spec.profile
                )
                let edgeFade: Double = isRSSIMetric
                    ? min(1.0, (val - cutoff) / 4.0)
                    : (hasPolys ? 1.0 : max(0.0, min(1.0, (1.0 - minD / 5.5) * 1.4)))

                let o = (py * widthPx + px) * 4
                rgba[o]     = UInt8(max(0, min(255, Int(info.r * 255))))
                rgba[o + 1] = UInt8(max(0, min(255, Int(info.g * 255))))
                rgba[o + 2] = UInt8(max(0, min(255, Int(info.b * 255))))
                rgba[o + 3] = UInt8(max(0, min(255, Int(edgeFade * 255.0))))
            }
        }

        let cs = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue)
        guard let provider = CGDataProvider(data: Data(rgba) as CFData) else { return nil }
        return CGImage(
            width: widthPx, height: heightPx,
            bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: widthPx * 4,
            space: cs, bitmapInfo: bitmapInfo, provider: provider,
            decode: nil, shouldInterpolate: true, intent: .defaultIntent
        )
    }

    /// Computes a stable rotated-world bounding box from samples and walls (independent of live camera pose/pan/zoom).
    static func stableRoomPlanBounds(
        samples: [HeatmapSample],
        walls: [RoomSurfaceSegment],
        rotationDeg: Double
    ) -> HeatmapBounds? {
        guard !samples.isEmpty else { return nil }
        let rot = rotationDeg * .pi / 180.0
        let cr = cos(rot), sr = sin(rot)
        func rotW(_ x: Double, _ z: Double) -> (Double, Double) { (x * cr - z * sr, x * sr + z * cr) }

        var minRX = Double.greatestFiniteMagnitude
        var maxRX = -Double.greatestFiniteMagnitude
        var minRZ = Double.greatestFiniteMagnitude
        var maxRZ = -Double.greatestFiniteMagnitude

        // Pad around samples by 6.5m so radial path-loss bloom fits cleanly
        let samplePad = 6.5
        for s in samples {
            let p = rotW(s.x, s.z)
            minRX = min(minRX, p.0 - samplePad)
            maxRX = max(maxRX, p.0 + samplePad)
            minRZ = min(minRZ, p.1 - samplePad)
            maxRZ = max(maxRZ, p.1 + samplePad)
        }
        for w in walls {
            let p1 = rotW(w.x1, w.z1)
            let p2 = rotW(w.x2, w.z2)
            minRX = min(minRX, min(p1.0, p2.0) - 1.0)
            maxRX = max(maxRX, max(p1.0, p2.0) + 1.0)
            minRZ = min(minRZ, min(p1.1, p2.1) - 1.0)
            maxRZ = max(maxRZ, max(p1.1, p2.1) + 1.0)
        }
        return HeatmapBounds(minRX: minRX, maxRX: maxRX, minRZ: minRZ, maxRZ: maxRZ)
    }
}

/// Manages background rendering and caching of the 2D heatmap bitmap so pan/zoom and 12.5 Hz AR pose updates never stall the main thread.
@MainActor
final class HeatmapCacheController: ObservableObject {
    @Published private(set) var cached: CachedHeatmapResult?
    @Published private(set) var isRendering: Bool = false

    private var requestedSpec: HeatmapRenderSpec?
    private var renderTask: Task<Void, Never>?

    deinit {
        renderTask?.cancel()
    }

    func update(spec: HeatmapRenderSpec?) {
        guard let spec else {
            renderTask?.cancel()
            requestedSpec = nil
            if cached != nil { cached = nil }
            isRendering = false
            return
        }
        if spec == requestedSpec || spec == cached?.spec {
            return
        }
        requestedSpec = spec
        renderTask?.cancel()
        isRendering = true

        renderTask = Task.detached(priority: .userInitiated) { [spec] in
            if Task.isCancelled { return }
            let img = CiscoHeatmapRenderer.renderContourImage(spec: spec)
            if Task.isCancelled { return }
            await MainActor.run { [weak self] in
                guard let self, self.requestedSpec == spec else { return }
                if let img {
                    self.cached = CachedHeatmapResult(spec: spec, image: img)
                }
                self.isRendering = false
            }
        }
    }
}
