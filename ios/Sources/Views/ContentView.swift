import SwiftUI

// MARK: - Main Ekahau-Style iPad Field Survey Workspace

struct ContentView: View {
    @StateObject private var client = WlanPiClient()
    @StateObject private var store = SurveyStore()
    @Environment(\.scenePhase) private var scenePhase

    @State private var layoutMode: ViewLayoutMode = .survey
    @State private var showInspectorDrawer: Bool = true
    @State private var showLiDARPiP: Bool = false
    @State private var showAPSheet: Bool = false
    @State private var showSettings: Bool = false
    @State private var showCalibration: Bool = false
    @State private var showSavedMaps: Bool = false
    @State private var showSavePrompt: Bool = false
    @State private var showResetConfirm: Bool = false
    @State private var saveNameInput: String = ""
    @State private var camera3DResetToken: Int = 0
    @State private var quickPDFURL: URL?

    private var currentBestAP: APRecord? {
        guard let scan = client.latestScan else { return nil }
        return scan.aps.first { store.apMatchesFilter($0) }
    }

    var body: some View {
        GeometryReader { outerGeo in
            let isWide = outerGeo.size.width >= 820

            ZStack(alignment: .top) {
                VStack(spacing: 0) {
                    topNavigationBar

                    Divider()

                    if store.isViewingSavedMap {
                        savedMapBanner
                    }
                    if store.manualResume || store.isAutoWalkEnabled || store.simulated {
                        Text(store.simulated ? "DEMO · Local measurements only" :
                            store.manualResume ? "Manual copy · Tap the plan to measure. Live LiDAR alignment is disabled." :
                            "Auto-Walk · \(store.trackingStatus) · \(client.latestScan == nil || store.autoWalkWaitingForFreshScan ? "Waiting for new scan" : "Move to next point")")
                            .font(.caption).frame(maxWidth: .infinity).padding(6).background(Color.accentColor.opacity(0.08))
                    }

                    completenessBar

                    // Main Workspace: Left Tool Rail + Canvas/3D/LiDAR + Right Collapsible Inspector
                    HStack(spacing: 0) {
                        if layoutMode == .survey {
                            leftToolRail
                            Divider()
                        }

                        // Central Map / 3D / RoomScan Stage
                        GeometryReader { stageGeo in
                            let pipW: CGFloat = min(248, stageGeo.size.width * 0.34)
                            let pipH: CGFloat = pipW * 0.68

                            ZStack(alignment: .bottomLeading) {
                                // Persistent Apple RoomCaptureView keeps ARKit & RoomPlan session alive across modes
                                let isFullRoomScan = (layoutMode == .roomScan)
                                let isPiPVisible = (layoutMode == .survey && showLiDARPiP)
                                let camW: CGFloat = isFullRoomScan ? stageGeo.size.width : (isPiPVisible ? pipW : 2)
                                let camH: CGFloat = isFullRoomScan ? stageGeo.size.height : (isPiPVisible ? pipH : 2)

                                if layoutMode == .survey {
                                    CiscoFloorplanView(store: store, client: client)
                                        .frame(width: stageGeo.size.width, height: stageGeo.size.height)
                                } else if layoutMode == .view3D {
                                    view3DPanel
                                        .frame(width: stageGeo.size.width, height: stageGeo.size.height)
                                }

                                // Single persistent RoomCaptureView
                                ZStack(alignment: .topLeading) {
                                    RoomPlanCaptureContainer(store: store, client: client)
                                        .frame(width: camW, height: camH)
                                        .clipped()

                                    if isFullRoomScan {
                                        roomScanFullHUD
                                    } else if isPiPVisible {
                                        roomScanPiPHUD
                                    }
                                }
                                .frame(width: camW, height: camH)
                                .cornerRadius(isPiPVisible ? 10 : 0)
                                .overlay(
                                    RoundedRectangle(cornerRadius: isPiPVisible ? 10 : 0)
                                        .stroke(Color.white.opacity(isPiPVisible ? 0.35 : 0), lineWidth: 1)
                                )
                                .shadow(color: .black.opacity(isPiPVisible ? 0.28 : 0), radius: 8, y: 3)
                                .padding(.leading, isPiPVisible ? 12 : 0)
                                .padding(.bottom, isPiPVisible ? 64 : 0)
                                .opacity((isFullRoomScan || isPiPVisible) ? 1.0 : 0.01)
                                .allowsHitTesting(isFullRoomScan || isPiPVisible)

                                // Isolated AP Banner (top-center)
                                if layoutMode == .survey, let isoLabel = store.isolatedAPLabel {
                                    VStack {
                                        HStack(spacing: 8) {
                                            Image(systemName: "scope")
                                                .font(.caption.weight(.semibold))
                                            Text("Isolated AP: \(isoLabel)")
                                                .font(.caption.weight(.semibold))
                                            Button("Show All") {
                                                store.isolateAP(bssid: nil)
                                            }
                                            .font(.caption.weight(.bold))
                                            .padding(.horizontal, 8).padding(.vertical, 3)
                                            .background(Color.white.opacity(0.22))
                                            .cornerRadius(5)
                                        }
                                        .foregroundColor(.white)
                                        .padding(.horizontal, 12).padding(.vertical, 7)
                                        .background(Color(red: 0.08, green: 0.45, blue: 0.92))
                                        .cornerRadius(8)
                                        .shadow(color: .black.opacity(0.15), radius: 4, y: 2)
                                        .padding(.top, 10)
                                        Spacer()
                                    }
                                    .frame(maxWidth: .infinity)
                                }

                                // Unified Compact Bottom Legend & Action Bar (Survey Mode)
                                if layoutMode == .survey {
                                    VStack {
                                        Spacer()
                                        bottomLegendActionBar
                                    }
                                }
                            }
                        }

                        // Right Collapsible Inspector Drawer (iPad landscape / wide)
                        if layoutMode == .survey && showInspectorDrawer && isWide {
                            Divider()
                            InspectorDrawerView(store: store, client: client) {
                                showAPSheet = true
                            }
                            .frame(width: 288)
                            .transition(.move(edge: .trailing))
                        }
                    }
                }
                .background(Color(.systemBackground))

                // Minimal Toast Pill
                if let toast = store.toastMessage {
                    Text(toast)
                        .font(.caption.weight(.medium))
                        .foregroundColor(.white)
                        .padding(.horizontal, 14).padding(.vertical, 8)
                        .background(Color(white: 0.12).opacity(0.92))
                        .clipShape(Capsule())
                        .shadow(color: .black.opacity(0.2), radius: 6, y: 2)
                        .padding(.top, 54)
                        .transition(.opacity)
                }
            }
            // Narrow-screen fallback sheet for Inspector
            .sheet(isPresented: Binding(
                get: { showInspectorDrawer && !isWide && layoutMode == .survey },
                set: { if !$0 { showInspectorDrawer = false } }
            )) {
                NavigationStack {
                    InspectorDrawerView(store: store, client: client) {
                        showInspectorDrawer = false
                        showAPSheet = true
                    }
                    .navigationTitle("Inspector")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Done") { showInspectorDrawer = false }
                        }
                    }
                }
            }
        }
        .onChange(of: store.scene3DRevision) { store.scheduleDraft() }
        .onChange(of: store.notes.count) { store.scheduleDraft() }
        .onChange(of: store.manualAPs.count) { store.scheduleDraft() }
        .onChange(of: store.calibration) { store.scheduleDraft() }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                store.flushDraft(wait: true)
                if store.isAutoWalkEnabled { store.activeTool = .inspect }
            } else {
                Task { await client.refreshRadios() }
            }
        }
        .sheet(isPresented: $showAPSheet) { APListSheet(client: client, store: store) }
        .sheet(isPresented: $showSettings) {
            SettingsSheet(client: client, store: store) {
                layoutMode = .survey
            }
            .safeAreaInset(edge: .top, spacing: 0) { sheetGapAdvisory }
        }
        .sheet(isPresented: $showCalibration) { FloorplanCalibrationSheet(store: store) }
        .sheet(isPresented: $showSavedMaps) {
            SavedMapsSheet(client: client, store: store) {
                layoutMode = .survey
            }
            .safeAreaInset(edge: .top, spacing: 0) { sheetGapAdvisory }
        }
        .sheet(item: $store.inspectedPoint) { pt in
            SurveyPointInspectorSheet(point: pt, store: store)
        }
        .sheet(item: $store.inspectedNote) { note in
            FieldNoteInspectorSheet(note: note, store: store)
        }
        .sheet(item: Binding(
            get: { store.pendingNoteLocation.map { IdentifiablePoint(point: $0) } },
            set: { if $0 == nil { store.pendingNoteLocation = nil } }
        )) { item in
            AddFieldNoteSheet(location: item.point, store: store)
        }
        .sheet(item: Binding(
            get: { store.pendingManualAPLocation.map { IdentifiablePoint(point: $0) } },
            set: { if $0 == nil { store.pendingManualAPLocation = nil } }
        )) { item in
            AddManualAPSheet(location: item.point, store: store)
        }
        .alert("Save Survey", isPresented: $showSavePrompt) {
            TextField("Project / Floor Name", text: $saveNameInput)
            if store.completeness?.hasGaps == true {
                Button("Review gaps") { reviewGaps() }
            }
            Button("Save on iPad") {
                if let payload = store.saveCurrentMapLocally(customName: saveNameInput) {
                    store.showToast("Saved on iPad: \(payload.name)")
                }
            }
            Button("Save & Sync") {
                if let payload = store.saveCurrentMapLocally(customName: saveNameInput) {
                    store.showToast("Saved '\(payload.name)'")
                    Task {
                        let ok = await client.uploadSurvey(payload)
                        if ok {
                            store.showToast("Synced '\(payload.name)' to WLAN Pi")
                        } else {
                            store.showToast("Saved on iPad only · \(client.syncStatus ?? "Retry from Maps")")
                        }
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("\(surveyAdvisory)\(store.points.count) readings · \(store.walls.count) walls. Sync publishes a new copy to \(client.project) / \(client.site) / \(client.building) / \(client.floor). Photos, notes and manual pins stay on iPad.")
        }
        .alert("Start New Survey?", isPresented: $showResetConfirm) {
            if store.completeness?.hasGaps == true {
                Button("Review gaps") { reviewGaps() }
            }
            Button("Clear & Start New", role: .destructive) {
                store.clearSurvey()
                layoutMode = .survey
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("\(surveyAdvisory)Clears the current workspace (\(store.points.count) samples). Saved surveys are kept in Maps.")
        }
    }

    @ViewBuilder private var completenessBar: some View {
        if let progress = store.completeness {
            let reviewing = layoutMode == .survey && store.showSurveyGaps
            SurveyCompletenessBar(progress: progress, radius: $store.surveyRadius, reviewing: reviewing) {
                if reviewing { store.showSurveyGaps = false }
                else { reviewGaps() }
            }
            Divider()
        } else if layoutMode == .survey {
            Label(store.floorplanImage == nil
                  ? "Survey completeness unavailable · Scan the floor with LiDAR or calibrate a plan."
                  : "Survey completeness unavailable · Finish two-point calibration in Plan.",
                  systemImage: "ruler")
                .font(.caption).foregroundStyle(.secondary)
                .padding(.horizontal, 12).padding(.vertical, 6)
        }
    }

    private var surveyAdvisory: String {
        guard let progress = store.completeness else {
            return "Survey completeness unknown. Scan the floor or calibrate a plan.\n\n"
        }
        guard progress.hasGaps else { return "" }
        return "\(progress.percent)% surveyed · \(progress.areaLabel). Check gaps before leaving the site.\n\n"
    }

    private func reviewGaps() {
        layoutMode = .survey
        showInspectorDrawer = false
        showLiDARPiP = false
        store.showSurveyGaps = true
    }

    // Remains visible while switching maps, publishing, clearing or stopping collection.
    // It never intercepts the radio controls or background saves.
    @ViewBuilder private var sheetGapAdvisory: some View {
        if let progress = store.completeness, progress.hasGaps {
            HStack {
                Label("\(progress.percent)% surveyed · \(progress.areaLabel)", systemImage: "exclamationmark.triangle")
                Spacer()
                Button("Review gaps") {
                    showSettings = false
                    showSavedMaps = false
                    reviewGaps()
                }
                .frame(minHeight: 44)
            }
            .font(.subheadline.weight(.medium))
            .padding(.horizontal)
            .background(Color.orange.opacity(0.12))
        }
    }

    // MARK: - Top Navigation Bar (Clean, Neutral Pro Toolbar)

    private var topNavigationBar: some View {
        HStack(spacing: 10) {
            // Left: Projects / Maps + Current Survey Title
            Button { showSavedMaps = true } label: {
                HStack(spacing: 5) {
                    Image(systemName: "folder")
                        .font(.system(size: 13, weight: .semibold))
                    Text("Maps")
                        .font(.system(size: 13, weight: .medium))
                    if !store.savedLocalMaps.isEmpty {
                        Text("\(store.savedLocalMaps.count)")
                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color(.tertiarySystemFill))
                            .cornerRadius(4)
                    }
                }
                .foregroundColor(.primary)
                .padding(.horizontal, 9).padding(.vertical, 6)
                .background(Color(.secondarySystemBackground))
                .cornerRadius(7)
            }

            Button {
                saveNameInput = store.surveyName
                showSavePrompt = true
            } label: {
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.surveyName)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.primary)
                        .lineLimit(1)
                    Text(store.showEstimatedAPs
                         ? "\(store.points.count) samples • \(store.estimatedAPs.count) estimates"
                         : "\(store.points.count) samples")
                        .font(.system(size: 10))
                        .foregroundColor(.secondary)
                }
            }
            .buttonStyle(.plain)

            Spacer()

            // Center: Clean Mode Segmented Control
            Picker("Mode", selection: $layoutMode) {
                ForEach(ViewLayoutMode.allCases) { mode in
                    Text(mode.rawValue).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 260)

            Spacer()

            // Right: Probe Status Pill + RF Inspector + Save/Export Menu
            Button { showSettings = true } label: {
                HStack(spacing: 6) {
                    Circle()
                        .fill(client.isConnected ? (client.isDemoMode ? Color.blue : Color(red: 0.10, green: 0.68, blue: 0.32)) : Color.red)
                        .frame(width: 8, height: 8)
                    Text(client.isDemoMode ? "Demo Probe" : (client.scanning == false ? "Scan off" : client.isConnected ? "WLAN Pi" : "Offline"))
                        .font(.system(size: 12, weight: .medium))
                    if client.isConnected, let scan = client.latestScan {
                        Text("· \(scan.apCount) BSSIDs")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundColor(.secondary)
                    }
                }
                .foregroundColor(.primary)
                .padding(.horizontal, 9).padding(.vertical, 6)
                .background(Color(.secondarySystemBackground))
                .overlay(RoundedRectangle(cornerRadius: 7).stroke(Color.primary.opacity(0.08), lineWidth: 0.75))
                .cornerRadius(7)
            }

            Button { showAPSheet = true } label: {
                Image(systemName: "waveform.path.ecg")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.primary)
                    .frame(width: 32, height: 30)
                    .background(Color(.secondarySystemBackground))
                    .cornerRadius(7)
            }
            .accessibilityLabel("RF & Channel Spectrum Inspector")

            Menu {
                Button {
                    saveNameInput = store.surveyName
                    showSavePrompt = true
                } label: {
                    Label("Save Survey", systemImage: "square.and.arrow.down")
                }
                .disabled(store.points.isEmpty && store.walls.isEmpty)

                Button {
                    if let url = store.exportPDFReportURL() {
                        quickPDFURL = url
                        showSettings = true
                        store.showToast("PDF ready — tap Share in Settings")
                    }
                } label: {
                    Label("Export PDF Report", systemImage: "doc.richtext")
                }
                .disabled(store.points.isEmpty)

                Button { showSettings = true } label: {
                    Label("Probe & Survey Settings", systemImage: "gearshape")
                }

                Divider()

                Button(role: .destructive) {
                    showResetConfirm = true
                } label: {
                    Label("New / Clear Survey", systemImage: "trash")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundColor(.primary)
                    .frame(width: 32, height: 30)
                    .background(Color(.secondarySystemBackground))
                    .cornerRadius(7)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(Color(.systemBackground))
    }

    private var savedMapBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "archivebox")
                .font(.caption)
                .foregroundColor(.accentColor)
            Text("Viewing saved survey: \(store.surveyName)")
                .font(.caption.weight(.medium))
                .lineLimit(1)
            Spacer()
            Button("Continue on copy") { store.resumeManualSurvey(); layoutMode = .survey }
                .buttonStyle(.bordered).controlSize(.small)
            Button("Start New Live Survey") {
                showResetConfirm = true
            }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderedProminent)
            .controlSize(.mini)
        }
        .padding(.horizontal, 14).padding(.vertical, 6)
        .background(Color.accentColor.opacity(0.08))
    }

    // MARK: - Left Vertical Tool Rail (Ekahau / CAD Style)

    private var leftToolRail: some View {
        VStack(spacing: 4) {
            ForEach(SurveyToolMode.allCases) { tool in
                let isSelected = (store.activeTool == tool)
                Button {
                    if tool == .autoWalk && store.activeTool == .autoWalk {
                        store.activeTool = .inspect
                    } else {
                        store.activeTool = tool
                    }
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: tool.symbolName)
                            .font(.system(size: 15, weight: isSelected ? .semibold : .regular))
                        Text(tool.rawValue)
                            .font(.system(size: 8.5, weight: isSelected ? .semibold : .medium))
                            .lineLimit(1)
                    }
                    .frame(width: 48, height: 44)
                    .background(
                        isSelected
                        ? (tool == .autoWalk ? Color(red: 0.10, green: 0.66, blue: 0.32).opacity(0.16) : Color.accentColor.opacity(0.14))
                        : Color.clear
                    )
                    .foregroundColor(
                        isSelected
                        ? (tool == .autoWalk ? Color(red: 0.08, green: 0.58, blue: 0.26) : .accentColor)
                        : .primary
                    )
                    .cornerRadius(8)
                }
                .buttonStyle(.plain)
                .disabled((store.isViewingSavedMap && tool != .inspect) || (store.manualResume && tool == .autoWalk))
                .opacity((store.isViewingSavedMap && tool != .inspect) ? 0.38 : 1.0)
            }

            Divider().frame(width: 32).padding(.vertical, 4)

            railActionButton(icon: "ruler", label: "Plan", isActive: store.floorplanImage != nil) {
                showCalibration = true
            }

            railActionButton(icon: "arkit", label: "LiDAR", isActive: showLiDARPiP) {
                withAnimation(.easeInOut(duration: 0.2)) {
                    showLiDARPiP.toggle()
                }
            }

            railActionButton(icon: "arrow.uturn.backward", label: "Undo", isActive: false, disabled: store.points.isEmpty) {
                store.undoLastPoint()
            }

            Spacer()

            railActionButton(icon: "sidebar.right", label: "Inspect", isActive: showInspectorDrawer) {
                withAnimation(.easeInOut(duration: 0.2)) {
                    showInspectorDrawer.toggle()
                }
            }
        }
        .padding(.vertical, 8)
        .padding(.horizontal, 4)
        .frame(width: 58)
        .background(Color(.systemBackground))
    }

    private func railActionButton(
        icon: String,
        label: String,
        isActive: Bool,
        disabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Image(systemName: icon)
                    .font(.system(size: 14, weight: isActive ? .semibold : .regular))
                Text(label)
                    .font(.system(size: 8.5, weight: .medium))
                    .lineLimit(1)
            }
            .frame(width: 48, height: 42)
            .background(isActive ? Color.accentColor.opacity(0.12) : Color.clear)
            .foregroundColor(isActive ? .accentColor : .primary)
            .cornerRadius(8)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.35 : 1.0)
    }

    // MARK: - Unified Compact Bottom Legend & Live Readout Bar

    private var bottomLegendActionBar: some View {
        HStack(spacing: 12) {
            // Left: Live Signal Readout + Active Tool Status
            HStack(spacing: 8) {
                if let ap = currentBestAP {
                    HStack(spacing: 5) {
                        Text(String(format: "%.0f dBm", ap.rssiDbm))
                            .font(.system(size: 12, weight: .bold, design: .monospaced))
                            .foregroundColor(CiscoColors.color(forRSSI: ap.rssiDbm))
                        Text("\(ap.displaySSID) · Ch \(ap.channel)")
                            .font(.system(size: 11.5, weight: .medium))
                            .lineLimit(1)
                    }
                    .onTapGesture { showAPSheet = true }
                } else {
                    Text(store.activeTool.hint)
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                }

                if store.activeTool == .autoWalk {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(store.autoWalkWaitingForFreshScan ? Color.orange : Color(red: 0.10, green: 0.68, blue: 0.32))
                            .frame(width: 7, height: 7)
                        Text(store.autoWalkWaitingForFreshScan ? "Waiting RF" : "Auto \(String(format: "%.1fm", store.autoWalkSpacingMeters))")
                            .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    }
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .background(Color(.tertiarySystemFill))
                    .cornerRadius(5)
                }
            }

            Spacer(minLength: 8)

            if store.showingGaps {
                Label("Hatching: unvisited", systemImage: "square.dashed")
                    .font(.caption.weight(.semibold))
            } else {
                rfLegend
            }

            // Right: Single Clean Primary Action Button (Measure at current AR position)
            if !store.isViewingSavedMap && !store.manualResume {
                Button {
                    if let scan = client.latestScan {
                        store.recordPoint(from: scan)
                    } else {
                        showSettings = true
                    }
                } label: {
                    Label(client.latestScan != nil ? "Measure" : "Connect Probe", systemImage: client.latestScan != nil ? "mappin.and.ellipse" : "antenna.radiowaves.left.and.right")
                        .font(.system(size: 12, weight: .semibold))
                        .padding(.horizontal, 12).padding(.vertical, 7)
                        .background(client.latestScan != nil ? Color.accentColor : Color(.tertiarySystemFill))
                        .foregroundColor(client.latestScan != nil ? .white : .primary)
                        .cornerRadius(7)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(.regularMaterial)
        .overlay(RoundedRectangle(cornerRadius: 11).stroke(Color.primary.opacity(0.10), lineWidth: 0.75))
        .cornerRadius(11)
        .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
        .padding(.horizontal, 12)
        .padding(.bottom, 10)
    }

    private var rfLegend: some View {
        let range = CiscoColors.legendRangeLabels(for: store.selectedMetric)
        let colors = CiscoColors.legendColors(for: store.selectedMetric, palette: store.heatmapPalette)
        return HStack(spacing: 6) {
            Text(store.selectedMetric.shortLabel)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundColor(.secondary)
            Text(range.left)
                .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                .foregroundColor(.secondary)
            Group {
                if store.heatmapPalette == .ekahau &&
                    (store.selectedMetric == .primaryRSSI || store.selectedMetric == .secondaryRSSI) {
                    HStack(spacing: 0) {
                        ForEach(colors.indices, id: \.self) { index in colors[index] }
                    }
                } else {
                    LinearGradient(colors: colors, startPoint: .leading, endPoint: .trailing)
                }
            }
                .frame(width: 108, height: 9)
                .cornerRadius(3)
                .overlay(RoundedRectangle(cornerRadius: 3).stroke(Color.primary.opacity(0.18), lineWidth: 0.5))
            Text(range.right)
                .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                .foregroundColor(.secondary)
            if !store.points.isEmpty {
                let stats = store.coverageStats
                Divider().frame(height: 14)
                Text(stats.measured == 0 ? "No RF readings" : "\(stats.passPct)% RF pass")
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .foregroundColor(stats.passPct >= 80 ? Color(red: 0.10, green: 0.66, blue: 0.32) : (stats.passPct >= 50 ? .orange : .red))
            }
        }
    }

    // MARK: - RoomPlan Camera HUDs (Full & Compact PiP)

    private var roomScanFullHUD: some View {
        VStack(alignment: .leading) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("LiDAR RoomPlan · \(store.walls.count) walls · \(store.doors.count) doors · \(store.windows.count) windows")
                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(.white)
                    Text(store.roomPlanInstruction)
                        .font(.caption2)
                        .foregroundColor(.white.opacity(0.85))
                }
                .padding(.horizontal, 11).padding(.vertical, 8)
                .background(Color.black.opacity(0.65))
                .cornerRadius(8)

                Spacer()

                if !store.roomScanFinalized && !store.walls.isEmpty && store.roomPlanSupported {
                    Button {
                        store.onFinalizeRoomScan?()
                    } label: {
                        Label("Lock Floorplan", systemImage: "lock.fill")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 11).padding(.vertical, 8)
                            .background(Color.white)
                            .foregroundColor(.black)
                            .cornerRadius(8)
                    }
                }
            }
            .padding(14)
            Spacer()
        }
    }

    private var roomScanPiPHUD: some View {
        VStack {
            HStack {
                Text("\(store.walls.count)W · \(store.doors.count)D")
                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                    .foregroundColor(.white)
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .background(Color.black.opacity(0.62))
                    .cornerRadius(5)
                Spacer()
                if !store.roomScanFinalized && !store.walls.isEmpty && store.roomPlanSupported {
                    Button {
                        store.onFinalizeRoomScan?()
                    } label: {
                        Text("Lock")
                            .font(.system(size: 9.5, weight: .bold))
                            .padding(.horizontal, 6).padding(.vertical, 3)
                            .background(Color.white.opacity(0.9))
                            .foregroundColor(.black)
                            .cornerRadius(5)
                    }
                }
                Button {
                    withAnimation { showLiDARPiP = false }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundColor(.white)
                        .padding(5)
                        .background(Color.black.opacity(0.62))
                        .clipShape(Circle())
                }
            }
            .padding(6)
            Spacer()
        }
    }

    // MARK: - 3D Room Visualizer Panel

    private var view3DPanel: some View {
        ZStack {
            RoomPlan3DSceneView(store: store, cameraResetToken: camera3DResetToken)

            VStack {
                HStack {
                    Text("3D Coverage · Drag to orbit, pinch to zoom")
                        .font(.caption.weight(.medium))
                        .foregroundColor(.secondary)
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(.regularMaterial)
                        .cornerRadius(7)
                    Spacer()
                }
                .padding(12)

                Spacer()

                HStack(spacing: 8) {
                    Picker("3D Style", selection: $store.useCisco3DDomes) {
                        Text("Coverage Domes").tag(true)
                        Text("Surface Heatmap").tag(false)
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 240)

                    Toggle("Walls", isOn: $store.show3DWalls)
                        .toggleStyle(.button)
                        .controlSize(.small)

                    Toggle("Furniture", isOn: $store.show3DObjects)
                        .toggleStyle(.button)
                        .controlSize(.small)

                    Spacer()

                    Button { camera3DResetToken += 1 } label: {
                        Label("Reset View", systemImage: "view.3d")
                            .font(.caption.weight(.medium))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(.regularMaterial)
                .cornerRadius(10)
                .padding(12)
            }
        }
    }
}

private struct SurveyCompletenessBar: View {
    let progress: SurveyCompleteness
    @Binding var radius: Double
    let reviewing: Bool
    let toggleGaps: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) {
                summary
                ProgressView(value: Double(progress.percent), total: 100)
                    .frame(width: 90)
                    .accessibilityHidden(true)
                Spacer(minLength: 0)
                controls
            }
            VStack(spacing: 0) {
                summary
                controls
            }
        }
        .font(.subheadline)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 14)
        .background(progress.hasGaps ? Color.orange.opacity(0.08) : Color.green.opacity(0.08))
    }

    private var summary: some View {
        Label("Survey completeness \(progress.percent)% · \(progress.areaLabel)",
              systemImage: progress.hasGaps ? "exclamationmark.triangle" : "checkmark.circle")
            .fontWeight(.semibold)
            .monospacedDigit()
    }

    private var controls: some View {
        HStack(spacing: 14) {
            Menu {
                Picker("Measurement radius", selection: $radius) {
                    ForEach(1...3, id: \.self) { metres in
                        Text("\(metres) m").tag(Double(metres))
                    }
                }
                Text("Counts all scans within the radius, not through walls. Signal quality is separate.")
            } label: {
                Label("Radius: \(Int(radius)) m", systemImage: "chevron.down")
                    .frame(minHeight: 44)
            }
            Button(action: toggleGaps) {
                Label(reviewing ? "Hide gaps" : "Show gaps", systemImage: reviewing ? "eye.slash" : "eye")
                    .frame(minHeight: 44)
            }
        }
    }
}

private struct IdentifiablePoint: Identifiable {
    let id = UUID()
    let point: RoomPoint2D
}
