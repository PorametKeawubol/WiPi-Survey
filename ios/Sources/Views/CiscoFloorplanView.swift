import SwiftUI
import UIKit

// MARK: - Clean CAD 2D Floorplan & Async-Cached RF Heatmap Canvas

struct CiscoFloorplanView: View {
    @ObservedObject var store: SurveyStore
    @ObservedObject var client: WlanPiClient
    @StateObject private var heatmapCache = HeatmapCacheController()

    @State private var zoom: CGFloat = 1.0
    @State private var lastZoom: CGFloat = 1.0
    @State private var pan: CGSize = .zero
    @State private var lastPan: CGSize = .zero

    private struct RoomProjection {
        let rotRad: Double
        let cr: Double
        let sr: Double
        let scale: Double
        let ox: Double
        let oz: Double

        func rotW(_ x: Double, _ z: Double) -> (Double, Double) {
            (x * cr - z * sr, x * sr + z * cr)
        }

        func toScreen(_ wx: Double, _ wz: Double) -> CGPoint {
            let p = rotW(wx, wz)
            return CGPoint(x: p.0 * scale + ox, y: p.1 * scale + oz)
        }

        func toWorld(_ pt: CGPoint) -> (Double, Double) {
            let rx = (Double(pt.x) - ox) / max(0.001, scale)
            let rz = (Double(pt.y) - oz) / max(0.001, scale)
            return (rx * cr + rz * sr, -rx * sr + rz * cr)
        }

        func rotatedToScreen(_ rx: Double, _ rz: Double) -> CGPoint {
            CGPoint(x: rx * scale + ox, y: rz * scale + oz)
        }
    }

    // Keep the edges of the plan visible behind the map tools and bottom action bar.
    private func gapViewport(in size: CGSize) -> CGRect {
        let top: CGFloat = store.isolatedBSSID == nil ? 0 : 50
        return CGRect(x: 0, y: top, width: max(1, size.width - 56), height: max(1, size.height - top - 62))
    }

    private func computeRoomProjection(in size: CGSize) -> RoomProjection {
        let rot = store.mapRotationDeg * .pi / 180.0
        let cr = cos(rot), sr = sin(rot)
        func rotW(_ x: Double, _ z: Double) -> (Double, Double) { (x * cr - z * sr, x * sr + z * cr) }

        if store.showSurveyGaps, let bounds = store.completeness?.bounds {
            let view = gapViewport(in: size)
            let scale = min(max(1, view.width - 32) / bounds.width, max(1, view.height - 32) / bounds.height) * zoom
            return RoomProjection(rotRad: rot, cr: cr, sr: sr, scale: scale,
                                  ox: view.midX + pan.width - bounds.midX * scale,
                                  oz: view.midY + pan.height - bounds.midY * scale)
        }

        let camR = rotW(store.cameraX, store.cameraZ)
        var minX = camR.0 - 4.0, maxX = camR.0 + 4.0
        var minZ = camR.1 - 4.0, maxZ = camR.1 + 4.0
        for pt in store.points {
            let p = rotW(pt.x, pt.z)
            minX = min(minX, p.0 - 2.0); maxX = max(maxX, p.0 + 2.0)
            minZ = min(minZ, p.1 - 2.0); maxZ = max(maxZ, p.1 + 2.0)
        }
        for w in store.walls {
            let p1 = rotW(w.x1, w.z1), p2 = rotW(w.x2, w.z2)
            minX = min(minX, min(p1.0, p2.0) - 1.2); maxX = max(maxX, max(p1.0, p2.0) + 1.2)
            minZ = min(minZ, min(p1.1, p2.1) - 1.2); maxZ = max(maxZ, max(p1.1, p2.1) + 1.2)
        }

        let spanX = max(5.0, maxX - minX)
        let spanZ = max(5.0, maxZ - minZ)
        let scale = min(max(1, size.width - 60) / spanX, max(1, size.height - 100) / spanZ) * zoom
        let ox = size.width * 0.5 + pan.width - ((minX + maxX) * 0.5) * scale
        let oz = size.height * 0.5 + pan.height - ((minZ + maxZ) * 0.5) * scale
        return RoomProjection(rotRad: rot, cr: cr, sr: sr, scale: scale, ox: ox, oz: oz)
    }

    private func fittedImageRect(in size: CGSize, image: UIImage) -> CGRect {
        let pad: CGFloat = 24
        let view = store.showingGaps ? gapViewport(in: size) : CGRect(origin: .zero, size: size)
        let availW = max(1, view.width - pad * 2)
        let availH = max(1, view.height - pad * 2)
        let imgAspect = image.size.width / max(1, image.size.height)
        let viewAspect = availW / availH
        let baseW = imgAspect > viewAspect ? availW : availH * imgAspect
        let baseH = imgAspect > viewAspect ? availW / imgAspect : availH
        let w = baseW * zoom, h = baseH * zoom
        return CGRect(x: view.midX - w * 0.5 + pan.width, y: view.midY - h * 0.5 + pan.height, width: w, height: h)
    }

    private var currentSamples: [HeatmapSample] {
        guard !store.showingGaps else { return [] }
        return store.points.compactMap { pt in
            guard let v = store.metricValue(for: pt) else { return nil }
            return HeatmapSample(x: pt.x, z: pt.z, val: v)
        }
    }

    private var currentHeatmapSpec: HeatmapRenderSpec? {
        let samples = currentSamples
        guard !samples.isEmpty else { return nil }

        if let img = store.floorplanImage {
            guard store.calibration.isCalibrated else { return nil }
            let bmpW = 220
            let aspect = img.size.height / max(1, img.size.width)
            let bmpH = max(90, min(340, Int(Double(bmpW) * Double(aspect))))
            return HeatmapRenderSpec(
                mode: .calibrated(calibration: store.calibration),
                widthPx: bmpW,
                heightPx: bmpH,
                samples: samples,
                metric: store.selectedMetric,
                palette: store.heatmapPalette,
                profile: store.requirementProfile,
                rssiCutoffDbm: store.rssiCutoffDbm,
                floorPolygons: [],
                clipToRoom: false
            )
        } else {
            guard let bounds = CiscoHeatmapRenderer.stableRoomPlanBounds(
                samples: samples,
                walls: store.walls,
                rotationDeg: store.mapRotationDeg
            ) else { return nil }
            let bmpW = 220
            let aspect = bounds.height / max(0.1, bounds.width)
            let bmpH = max(90, min(340, Int(Double(bmpW) * aspect)))
            return HeatmapRenderSpec(
                mode: .roomPlan(bounds: bounds, rotationDeg: store.mapRotationDeg),
                widthPx: bmpW,
                heightPx: bmpH,
                samples: samples,
                metric: store.selectedMetric,
                palette: store.heatmapPalette,
                profile: store.requirementProfile,
                rssiCutoffDbm: store.rssiCutoffDbm,
                floorPolygons: store.floorPolygons,
                clipToRoom: store.clipHeatmapToRoom
            )
        }
    }

    private func screenToWorld(location: CGPoint, in size: CGSize) -> (Double, Double)? {
        if let img = store.floorplanImage {
            guard store.calibration.isCalibrated else { return nil }
            let rect = fittedImageRect(in: size, image: img)
            let u = Double((location.x - rect.minX) / max(1, rect.width))
            let v = Double((location.y - rect.minY) / max(1, rect.height))
            guard u >= 0 && u <= 1 && v >= 0 && v <= 1 else { return nil }
            return store.calibration.normalizedToWorld(u, v)
        } else {
            let proj = computeRoomProjection(in: size)
            return proj.toWorld(location)
        }
    }

    private func worldToScreenMapper(in size: CGSize) -> ((Double, Double) -> CGPoint)? {
        if let img = store.floorplanImage {
            guard store.calibration.isCalibrated else { return nil }
            let rect = fittedImageRect(in: size, image: img)
            let cal = store.calibration
            return { wx, wz in
                let uv = cal.worldToNormalized(wx, wz)
                return CGPoint(x: rect.minX + uv.x * rect.width, y: rect.minY + uv.y * rect.height)
            }
        } else {
            let proj = computeRoomProjection(in: size)
            return { proj.toScreen($0, $1) }
        }
    }

    private func handleTap(at location: CGPoint, in size: CGSize) {
        // 1. Calibration picking takes priority
        if store.pickTarget != .none, let img = store.floorplanImage {
            let rect = fittedImageRect(in: size, image: img)
            let u = Double((location.x - rect.minX) / max(1, rect.width))
            let v = Double((location.y - rect.minY) / max(1, rect.height))
            if u >= 0 && u <= 1 && v >= 0 && v <= 1 {
                store.handleFloorplanTap(normalizedU: u, normalizedV: v)
            }
            return
        }

        // 2. Active placement tools (Stop & Go, Note, Manual AP)
        if !store.isViewingSavedMap {
            switch store.activeTool {
            case .stopAndGo:
                if store.floorplanImage != nil && !store.calibration.isCalibrated {
                    store.showToast("Open Plan and complete 2-point calibration first.")
                    return
                }
                guard let (wx, wz) = screenToWorld(location: location, in: size) else { return }
                if let scan = client.latestScan {
                    store.recordPointAt(worldX: wx, worldZ: wz, from: scan, updateCameraPose: true)
                } else {
                    store.showToast("Connect WLAN Pi or enable Demo Mode in Settings")
                }
                return

            case .addNote:
                guard let (wx, wz) = screenToWorld(location: location, in: size) else { return }
                store.pendingNoteLocation = RoomPoint2D(x: wx, z: wz)
                return

            case .placeAP:
                guard let (wx, wz) = screenToWorld(location: location, in: size) else { return }
                store.pendingManualAPLocation = RoomPoint2D(x: wx, z: wz)
                return

            case .inspect, .autoWalk:
                break
            }
        }

        // 3. Inspect mode: hit-test Notes -> Estimated APs (isolate) -> Survey Points
        guard let toScreen = worldToScreenMapper(in: size) else { return }

        // Check Field Notes
        for note in store.notes {
            let sp = toScreen(note.x, note.z)
            if hypot(sp.x - location.x, sp.y - location.y) < 22 {
                store.inspectedNote = note
                return
            }
        }

        // Check Estimated AP icons -> tap to isolate coverage
        if store.showEstimatedAPs {
            for ap in store.estimatedAPs {
                let sp = toScreen(ap.x, ap.z)
                if hypot(sp.x - location.x, sp.y - location.y) < 22 {
                    store.isolateAP(bssid: ap.bssid)
                    return
                }
            }
        }

        // Check Survey Points
        var bestPt: SurveyPoint?
        var bestDist: CGFloat = 24.0
        for pt in store.points {
            let sp = toScreen(pt.x, pt.z)
            let d = hypot(sp.x - location.x, sp.y - location.y)
            if d < bestDist {
                bestDist = d
                bestPt = pt
            }
        }
        if let hit = bestPt {
            store.inspectedPoint = hit
        }
    }

    var body: some View {
        let isLight = store.ciscoLightTheme
        let bgCol = isLight
            ? Color(red: 0.945, green: 0.953, blue: 0.965)
            : Color(red: 0.085, green: 0.095, blue: 0.115)
        let spec = currentHeatmapSpec

        GeometryReader { geo in
            ZStack {
                Canvas { ctx, size in
                    if let img = store.floorplanImage {
                        drawCalibratedMap(ctx: ctx, size: size, image: img)
                    } else {
                        drawRoomPlanMap(ctx: ctx, size: size)
                    }
                }
                .background(bgCol)
                .contentShape(Rectangle())
                .onTapGesture { location in
                    handleTap(at: location, in: geo.size)
                }
                .gesture(
                    MagnificationGesture()
                        .onChanged { val in zoom = max(0.35, min(6.0, lastZoom * val)) }
                        .onEnded { _ in lastZoom = zoom }
                )
                .simultaneousGesture(
                    DragGesture()
                        .onChanged { val in
                            pan = CGSize(width: lastPan.width + val.translation.width, height: lastPan.height + val.translation.height)
                        }
                        .onEnded { _ in lastPan = pan }
                )

                // Minimal Calibration Prompt Banner (only shown during A->B / Re-Anchor)
                if store.pickTarget != .none {
                    VStack {
                        HStack(spacing: 10) {
                            Image(systemName: "scope")
                                .foregroundColor(.white)
                            Text(calibrationPromptText)
                                .font(.caption.weight(.semibold))
                                .foregroundColor(.white)
                            Button("Cancel") { store.pickTarget = .none }
                                .font(.caption.weight(.bold))
                                .padding(.horizontal, 8).padding(.vertical, 3)
                                .background(Color.white.opacity(0.2))
                                .foregroundColor(.white)
                                .cornerRadius(5)
                        }
                        .padding(.horizontal, 14).padding(.vertical, 9)
                        .background(Color(red: 0.10, green: 0.42, blue: 0.86))
                        .cornerRadius(10)
                        .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
                        .padding(.top, 12)
                        Spacer()
                    }
                }

                // Subtle CAD Canvas Controls (top-right inside canvas, compact and neutral)
                VStack {
                    HStack {
                        Spacer()
                        VStack(spacing: 1) {
                            mapUtilityButton(icon: "plus") {
                                withAnimation(.easeOut(duration: 0.15)) {
                                    zoom = min(6.0, zoom * 1.28)
                                    lastZoom = zoom
                                }
                            }
                            Divider().frame(width: 24)
                            mapUtilityButton(icon: "minus") {
                                withAnimation(.easeOut(duration: 0.15)) {
                                    zoom = max(0.35, zoom / 1.28)
                                    lastZoom = zoom
                                }
                            }
                            Divider().frame(width: 24)
                            mapUtilityButton(icon: "viewfinder") {
                                withAnimation(.easeOut(duration: 0.2)) {
                                    zoom = 1.0; lastZoom = 1.0; pan = .zero; lastPan = .zero
                                }
                            }
                            if store.floorplanImage == nil {
                                Divider().frame(width: 24)
                                mapUtilityButton(icon: "rotate.right") {
                                    withAnimation(.easeOut(duration: 0.2)) { store.autoStraightenWalls() }
                                }
                            } else if store.calibration.isCalibrated {
                                Divider().frame(width: 24)
                                mapUtilityButton(icon: "pin.fill") {
                                    store.pickTarget = .reAnchor
                                }
                            }
                        }
                        .background(isLight ? Color.white.opacity(0.92) : Color(red: 0.14, green: 0.16, blue: 0.19).opacity(0.92))
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.primary.opacity(0.12), lineWidth: 0.75))
                        .cornerRadius(8)
                        .shadow(color: .black.opacity(0.08), radius: 4, y: 1)
                        .padding(12)
                    }
                    Spacer()
                }
            }
        }
        .onAppear {
            heatmapCache.update(spec: spec)
        }
        .onChange(of: spec) { _, newSpec in
            heatmapCache.update(spec: newSpec)
        }
        .onReceive(store.$showSurveyGaps) { review in
            if review {
                zoom = 1; lastZoom = 1; pan = .zero; lastPan = .zero
            }
        }
    }

    private func mapUtilityButton(icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(.primary)
                .frame(width: 34, height: 32)
        }
    }

    private var calibrationPromptText: String {
        switch store.pickTarget {
        case .pickA: return "Step 1/2: Stand at Point A, then tap Point A on the floorplan"
        case .pickB: return "Step 2/2: Walk ≥2m to Point B, then tap Point B on the floorplan"
        case .reAnchor: return "Tap your current real-world position on the floorplan to re-anchor"
        case .none: return ""
        }
    }

    private func drawGaps(_ gaps: SurveyCompleteness, ctx: GraphicsContext, rect: CGRect, size: CGSize) {
        guard gaps.hasGaps else { return }
        let transform = CGAffineTransform(translationX: rect.minX, y: rect.minY)
            .scaledBy(x: rect.width, y: rect.height)
        let mask = gaps.gapPath.applying(transform)
        var layer = ctx
        layer.clip(to: mask, style: FillStyle(antialiased: false))
        layer.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.orange.opacity(0.34)))
        var hatch = Path()
        for x in stride(from: -size.height, to: size.width, by: 10) {
            hatch.move(to: CGPoint(x: x, y: size.height))
            hatch.addLine(to: CGPoint(x: x + size.height, y: 0))
        }
        layer.stroke(hatch, with: .color(Color(red: 0.85, green: 0.36, blue: 0.04)), lineWidth: 1.5)
    }

    // MARK: - RoomPlan Architectural CAD Map

    private func drawRoomPlanMap(ctx: GraphicsContext, size: CGSize) {
        let isLight = store.ciscoLightTheme
        let proj = computeRoomProjection(in: size)

        // 1. Subtle 1m architectural grid
        let visMinX = Int(floor((0 - proj.ox) / proj.scale)), visMaxX = Int(ceil((size.width - proj.ox) / proj.scale))
        let visMinZ = Int(floor((0 - proj.oz) / proj.scale)), visMaxZ = Int(ceil((size.height - proj.oz) / proj.scale))
        var grid = Path()
        if visMaxX - visMinX < 120 {
            for gx in visMinX...visMaxX {
                let sx = Double(gx) * proj.scale + proj.ox
                grid.move(to: CGPoint(x: sx, y: 0)); grid.addLine(to: CGPoint(x: sx, y: size.height))
            }
        }
        if visMaxZ - visMinZ < 120 {
            for gz in visMinZ...visMaxZ {
                let sz = Double(gz) * proj.scale + proj.oz
                grid.move(to: CGPoint(x: 0, y: sz)); grid.addLine(to: CGPoint(x: size.width, y: sz))
            }
        }
        ctx.stroke(grid, with: .color(isLight ? Color.black.opacity(0.045) : Color.white.opacity(0.05)), lineWidth: 0.75)

        // 2. RoomPlan Floor Polygon base fill
        for poly in store.floorPolygons where poly.count >= 3 {
            var fp = Path()
            for (i, pt) in poly.enumerated() {
                let sp = proj.toScreen(pt.x, pt.z)
                if i == 0 { fp.move(to: sp) } else { fp.addLine(to: sp) }
            }
            fp.closeSubpath()
            ctx.fill(fp, with: .color(isLight ? .white : Color(red: 0.12, green: 0.14, blue: 0.17)))
        }

        // 3. Measurements and gaps replace the interpolated RF layer while reviewing.
        if store.showSurveyGaps, let gaps = store.completeness {
            let b = gaps.bounds
            let origin = proj.rotatedToScreen(b.minX, b.minY)
            let extent = CGSize(width: b.width * proj.scale, height: b.height * proj.scale)
            drawGaps(gaps, ctx: ctx, rect: CGRect(origin: origin, size: extent), size: size)
        } else if let cached = heatmapCache.cached,
           case let .roomPlan(bounds, _) = cached.spec.mode {
            let tl = proj.rotatedToScreen(bounds.minRX, bounds.minRZ)
            let br = proj.rotatedToScreen(bounds.maxRX, bounds.maxRZ)
            let targetRect = CGRect(x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y)
            var layer = ctx
            layer.opacity = store.heatmapOpacity
            layer.draw(Image(decorative: cached.image, scale: 1.0), in: targetRect)
        }

        // 4. Subtle Furniture Outlines
        for obj in store.objects where obj.corners.count == 4 {
            var op = Path()
            for (i, c) in obj.corners.enumerated() {
                let sp = proj.toScreen(c.x, c.z)
                if i == 0 { op.move(to: sp) } else { op.addLine(to: sp) }
            }
            op.closeSubpath()
            ctx.fill(op, with: .color(isLight ? Color.black.opacity(0.035) : Color.white.opacity(0.05)))
            ctx.stroke(op, with: .color(isLight ? Color(red: 0.56, green: 0.60, blue: 0.66) : Color.white.opacity(0.24)), lineWidth: 1.0)
        }

        // 5. Crisp Architectural Walls, Windows & Doors
        drawRoomSurfaces(ctx: ctx, toScreen: proj.toScreen, isLight: isLight)

        // 6. Survey Overlays
        drawSurveyOverlays(
            ctx: ctx,
            samples: currentSamples,
            toScreen: proj.toScreen,
            headingRad: store.cameraYaw + proj.rotRad,
            isLight: isLight,
            scale: proj.scale
        )
    }

    // MARK: - Calibrated Imported Floorplan Map

    private func drawCalibratedMap(ctx: GraphicsContext, size: CGSize, image: UIImage) {
        let rect = fittedImageRect(in: size, image: image)
        ctx.draw(Image(uiImage: image), in: rect)

        let cal = store.calibration
        func toScreen(_ wx: Double, _ wz: Double) -> CGPoint {
            let uv = cal.worldToNormalized(wx, wz)
            return CGPoint(x: rect.minX + uv.x * rect.width, y: rect.minY + uv.y * rect.height)
        }

        if let au = cal.pointAImgU, let av = cal.pointAImgV, store.pickTarget != .none {
            drawAnchorBadge(ctx: ctx, at: CGPoint(x: rect.minX + au * rect.width, y: rect.minY + av * rect.height), label: "A", color: .orange)
        }
        if let bu = cal.pointBImgU, let bv = cal.pointBImgV, store.pickTarget != .none {
            drawAnchorBadge(ctx: ctx, at: CGPoint(x: rect.minX + bu * rect.width, y: rect.minY + bv * rect.height), label: "B", color: .green)
        }
        guard cal.isCalibrated else { return }

        if store.showSurveyGaps, let gaps = store.completeness {
            drawGaps(gaps, ctx: ctx, rect: rect, size: size)
        } else if let cached = heatmapCache.cached,
           case .calibrated = cached.spec.mode {
            var layer = ctx
            layer.opacity = store.heatmapOpacity
            layer.blendMode = .multiply
            layer.draw(Image(decorative: cached.image, scale: 1.0), in: rect)
        }

        if store.showRoomWallsOnFloorplan && !store.walls.isEmpty {
            drawRoomSurfaces(ctx: ctx, toScreen: toScreen, isLight: true)
        }
        drawSurveyOverlays(ctx: ctx, samples: currentSamples, toScreen: toScreen, headingRad: store.cameraYaw + cal.rotationRad, isLight: true, scale: Double(zoom) * 35.0)
    }

    private func drawRoomSurfaces(ctx: GraphicsContext, toScreen: (Double, Double) -> CGPoint, isLight: Bool) {
        if !store.walls.isEmpty {
            var wp = Path()
            for w in store.walls {
                wp.move(to: toScreen(w.x1, w.z1))
                wp.addLine(to: toScreen(w.x2, w.z2))
            }
            ctx.stroke(
                wp,
                with: .color(isLight ? Color(red: 0.14, green: 0.17, blue: 0.22) : Color(red: 0.86, green: 0.89, blue: 0.93)),
                style: StrokeStyle(lineWidth: 3.8, lineCap: .round, lineJoin: .round)
            )
        }
        if !store.windows.isEmpty {
            var winP = Path()
            for w in store.windows {
                winP.move(to: toScreen(w.x1, w.z1)); winP.addLine(to: toScreen(w.x2, w.z2))
            }
            ctx.stroke(winP, with: .color(Color(red: 0.20, green: 0.58, blue: 0.86)), style: StrokeStyle(lineWidth: 3.5, lineCap: .butt))
        }
        if !store.doors.isEmpty {
            var doorP = Path()
            for d in store.doors {
                doorP.move(to: toScreen(d.x1, d.z1)); doorP.addLine(to: toScreen(d.x2, d.z2))
            }
            ctx.stroke(doorP, with: .color(Color(red: 0.44, green: 0.56, blue: 0.48)), style: StrokeStyle(lineWidth: 3.0, lineCap: .round, dash: [5, 4]))
        }
    }

    private func drawAnchorBadge(ctx: GraphicsContext, at p: CGPoint, label: String, color: Color) {
        let r = CGRect(x: p.x - 11, y: p.y - 11, width: 22, height: 22)
        ctx.fill(Path(ellipseIn: r), with: .color(color))
        ctx.stroke(Path(ellipseIn: r), with: .color(.white), lineWidth: 2)
        ctx.draw(Text(label).font(.system(size: 11, weight: .bold)).foregroundColor(.white), at: p)
    }

    private func drawSurveyOverlays(
        ctx: GraphicsContext,
        samples: [HeatmapSample],
        toScreen: (Double, Double) -> CGPoint,
        headingRad: Double,
        isLight: Bool,
        scale: Double
    ) {
        // 1. Clean Survey Walk Path
        if store.points.count > 1 {
            var walk = Path()
            for (i, pt) in store.points.enumerated() {
                let sp = toScreen(pt.x, pt.z)
                if i == 0 { walk.move(to: sp) } else { walk.addLine(to: sp) }
            }
            ctx.stroke(
                walk,
                with: .color(isLight ? Color(red: 0.16, green: 0.34, blue: 0.56).opacity(0.55) : Color.white.opacity(0.45)),
                style: StrokeStyle(lineWidth: 1.75, dash: [4, 4])
            )
        }

        // 2. Survey Measurement Points (clean Ekahau dots; labels only when toggled or closely zoomed)
        let reviewing = store.showingGaps
        for point in store.points where reviewing || point.aps.isEmpty {
            let p = toScreen(point.x, point.z)
            let marker = Path(ellipseIn: CGRect(x: p.x - 4, y: p.y - 4, width: 8, height: 8))
            ctx.fill(marker, with: .color(.indigo))
            ctx.stroke(marker, with: .color(.white), lineWidth: 1.5)
        }
        let showLabels = store.showPointLabels || scale > 48
        for s in samples {
            let p = toScreen(s.x, s.z)
            let c = store.bandInfoForCurrentMetric(s.val)
            let fillCol = Color(red: c.r, green: c.g, blue: c.b)

            let outer = Path(ellipseIn: CGRect(x: p.x - 5.5, y: p.y - 5.5, width: 11, height: 11))
            ctx.fill(outer, with: .color(.white))
            ctx.stroke(outer, with: .color(fillCol), lineWidth: 2.4)

            let inner = Path(ellipseIn: CGRect(x: p.x - 2.3, y: p.y - 2.3, width: 4.6, height: 4.6))
            ctx.fill(inner, with: .color(fillCol))

            if showLabels {
                let lbl: String
                switch store.selectedMetric {
                case .qbssUtil, .monRetry, .networkHealth:
                    lbl = String(format: "%.0f%%", s.val)
                case .cci:
                    lbl = String(format: "%.0f", s.val)
                case .snr:
                    lbl = String(format: "%.0fdB", s.val)
                default:
                    lbl = String(format: "%.0f", s.val)
                }
                let pillRect = CGRect(x: p.x - 14, y: p.y - 21, width: 28, height: 13)
                ctx.fill(Path(roundedRect: pillRect, cornerRadius: 3.5), with: .color(isLight ? Color.white.opacity(0.88) : Color.black.opacity(0.75)))
                ctx.stroke(Path(roundedRect: pillRect, cornerRadius: 3.5), with: .color(Color.primary.opacity(0.16)), lineWidth: 0.6)
                ctx.draw(
                    Text(lbl).font(.system(size: 8.5, weight: .semibold, design: .monospaced)).foregroundColor(isLight ? Color(white: 0.12) : .white),
                    at: CGPoint(x: p.x, y: p.y - 14.5)
                )
            }
        }

        // 3. Estimated AP Markers (clean CAD circles; tap to isolate)
        if store.showEstimatedAPs {
            var placedTagRects: [CGRect] = []
            for ap in store.estimatedAPs {
                let p = toScreen(ap.x, ap.z)
                let isIso = store.isolatedBSSID?.caseInsensitiveCompare(ap.bssid) == .orderedSame
                let circleCol = isIso ? Color(red: 0.08, green: 0.45, blue: 0.92) : Color(red: 0.22, green: 0.26, blue: 0.32)

                let outer = Path(ellipseIn: CGRect(x: p.x - 9, y: p.y - 9, width: 18, height: 18))
                ctx.fill(outer, with: .color(circleCol))
                ctx.stroke(outer, with: .color(.white), lineWidth: isIso ? 2.5 : 1.8)

                // Minimal concentric Wi-Fi/radio dot
                let ring = Path(ellipseIn: CGRect(x: p.x - 4.5, y: p.y - 4.5, width: 9, height: 9))
                ctx.stroke(ring, with: .color(.white.opacity(0.85)), lineWidth: 1.1)
                let dot = Path(ellipseIn: CGRect(x: p.x - 1.5, y: p.y - 1.5, width: 3, height: 3))
                ctx.fill(dot, with: .color(.white))

                let tag = "\(ap.label.prefix(23)) · Ch \(ap.ch) · \(ap.support)"
                let text = ctx.resolve(
                    Text(tag).font(.system(size: 10, weight: .semibold))
                        .foregroundColor(isIso || !isLight ? .white : Color(white: 0.12))
                )
                let tagW = text.measure(in: CGSize(width: CGFloat.infinity, height: CGFloat.infinity)).width + 12
                let tagRect = CGRect(x: p.x + 12, y: p.y - 9, width: tagW, height: 18)

                // Skip drawing overlapping AP tags to keep canvas crisp (always draw isolated AP tag)
                let overlaps = !isIso && placedTagRects.contains(where: { $0.intersects(tagRect.insetBy(dx: -2, dy: -2)) })
                if !overlaps {
                    placedTagRects.append(tagRect)
                    ctx.fill(Path(roundedRect: tagRect, cornerRadius: 4), with: .color(isIso ? circleCol : (isLight ? Color.white.opacity(0.94) : Color(red: 0.16, green: 0.18, blue: 0.22).opacity(0.94))))
                    ctx.stroke(Path(roundedRect: tagRect, cornerRadius: 4), with: .color(isIso ? .white : Color.primary.opacity(0.22)), lineWidth: 0.8)
                    ctx.draw(text, at: CGPoint(x: tagRect.midX, y: tagRect.midY))
                }
            }
        }

        // 4. Manual Physical AP Markers (user-placed)
        for ap in store.manualAPs {
            let p = toScreen(ap.x, ap.z)
            let rect = CGRect(x: p.x - 10, y: p.y - 10, width: 20, height: 20)
            ctx.fill(Path(roundedRect: rect, cornerRadius: 5), with: .color(Color(red: 0.28, green: 0.34, blue: 0.78)))
            ctx.stroke(Path(roundedRect: rect, cornerRadius: 5), with: .color(.white), lineWidth: 1.8)
            ctx.draw(Text("AP").font(.system(size: 8, weight: .bold)).foregroundColor(.white), at: p)

            let lbl = ap.name
            let lw = CGFloat(max(44, lbl.count * 6 + 10))
            let lRect = CGRect(x: p.x - lw * 0.5, y: p.y + 12, width: lw, height: 15)
            ctx.fill(Path(roundedRect: lRect, cornerRadius: 3.5), with: .color(Color(red: 0.28, green: 0.34, blue: 0.78)))
            ctx.draw(Text(lbl).font(.system(size: 8.5, weight: .semibold)).foregroundColor(.white), at: CGPoint(x: lRect.midX, y: lRect.midY))
        }

        // 5. Field Notes & Photo Pins
        for note in store.notes {
            let p = toScreen(note.x, note.z)
            let badgeCol: Color = {
                switch note.category {
                case .issue: return Color(red: 0.86, green: 0.30, blue: 0.24)
                case .apPhoto: return Color(red: 0.14, green: 0.52, blue: 0.82)
                case .rack: return Color(red: 0.38, green: 0.42, blue: 0.50)
                case .general: return Color(red: 0.84, green: 0.58, blue: 0.12)
                }
            }()
            let r = CGRect(x: p.x - 9.5, y: p.y - 9.5, width: 19, height: 19)
            ctx.fill(Path(ellipseIn: r), with: .color(badgeCol))
            ctx.stroke(Path(ellipseIn: r), with: .color(.white), lineWidth: 1.8)
            let glyph = note.photoJpegBase64 != nil ? "P" : "N"
            ctx.draw(Text(glyph).font(.system(size: 9, weight: .bold)).foregroundColor(.white), at: p)
        }

        // 6. Live Surveyor Position + Heading Cone
        let camPt = toScreen(store.cameraX, store.cameraZ)
        var cone = Path()
        let coneLen: CGFloat = 24, spread = 0.42
        cone.move(to: camPt)
        cone.addLine(to: CGPoint(x: camPt.x + cos(headingRad - spread) * coneLen, y: camPt.y + sin(headingRad - spread) * coneLen))
        cone.addLine(to: CGPoint(x: camPt.x + cos(headingRad + spread) * coneLen, y: camPt.y + sin(headingRad + spread) * coneLen))
        cone.closeSubpath()
        ctx.fill(cone, with: .color(Color.accentColor.opacity(0.28)))

        let meDot = Path(ellipseIn: CGRect(x: camPt.x - 6.5, y: camPt.y - 6.5, width: 13, height: 13))
        ctx.fill(meDot, with: .color(.accentColor))
        ctx.stroke(meDot, with: .color(.white), lineWidth: 2.2)
    }
}
