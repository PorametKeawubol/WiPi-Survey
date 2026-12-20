import SwiftUI

// MARK: - Probe Connection, Demo Mode, Survey Options & Export Sheet

struct SettingsSheet: View {
    @ObservedObject var client: WlanPiClient
    @ObservedObject var store: SurveyStore
    let onLoadDemoMap: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var shareJSONURL: URL?
    @State private var sharePDFURL: URL?
    @State private var username = ""
    @State private var password = ""
    @State private var signingIn = false
    @State private var confirmStart = false
    @State private var approvedMode: String?
    @State private var confirmClock = false

    var body: some View {
        NavigationStack {
            Form {
                Section("WLAN Pi R4 Probe Connection") {
                    HStack {
                        TextField("host:port", text: $client.hostAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .font(.system(.body, design: .monospaced))
                        Button { client.autoFindProbe() } label: {
                            if client.isAutoSearching { ProgressView() }
                            else { Label("Auto-Find", systemImage: "magnifyingglass") }
                        }.buttonStyle(.borderedProminent)
                    }
                    ForEach(WlanPiClient.presetHosts, id: \.host) { preset in
                        Button {
                            client.isDemoMode = false
                            client.hostAddress = preset.host
                        } label: {
                            HStack {
                                Text(preset.label); Spacer()
                                Text(preset.host).font(.system(.caption, design: .monospaced)).foregroundColor(.secondary)
                                if !client.isDemoMode && client.hostAddress == preset.host {
                                    Image(systemName: "checkmark").foregroundColor(.accentColor)
                                }
                            }
                        }
                    }
                    HStack {
                        Text("Status"); Spacer()
                        Text(client.isDemoMode ? "Demo Probe Active (\(client.latencyMs)ms)" : client.lastError ?? (client.scanning == false ? "Connected · Scan off" : client.isConnected ? "Connected (\(client.latencyMs)ms)" : "No readings"))
                            .foregroundColor(client.isConnected ? .green : .red).font(.caption)
                    }
                    if let mon = client.latestScan?.monitor, mon.active == true {
                        HStack {
                            Text("Monitor (\(mon.interface ?? "wlan1"))"); Spacer()
                            Text(String(format: "%d f/10s • %.1f%% retry • %d STA", mon.totalFrames10s ?? 0, mon.retryPct10s ?? 0, mon.uniqueClients10s ?? 0))
                                .font(.caption).foregroundColor(.green)
                        }
                    }
                }

                Section("WiPi Survey · HTTPS") {
                    if client.signedIn {
                        LabeledContent("Collection", value: client.scanning.map { $0 ? "Enabled" : "Off" } ?? "Unknown")
                        LabeledContent("Pi radio mode", value: client.radioMode?.capitalized ?? "Unknown")
                        if let bssid = client.latestScan?.associatedBSSID {
                            LabeledContent("Pi client BSSID", value: bssid)
                        }
                        LabeledContent("Monitor", value: client.monitorActive ? "Active" : "Inactive")
                        if client.clockMismatch {
                            Text("Survey time differs from this iPad by over 5 minutes. Stop collection and sync as admin.")
                                .foregroundStyle(.orange)
                            if client.canSyncClock && client.scanning == false {
                                Button("Sync survey time") { confirmClock = true }
                                    .disabled(client.changingRadio)
                                    .alert("Use this iPad’s clock?", isPresented: $confirmClock) {
                                        Button("Sync time") { Task { await client.syncSurveyTime() } }
                                        Button("Cancel", role: .cancel) {}
                                    } message: {
                                        Text("This applies to new survey records for all users until the Pi service restarts.")
                                    }
                            }
                        } else if client.fieldClock {
                            Text("Survey clock synced from a field device until restart.").font(.caption)
                        }
                        if client.canCollect {
                            if client.scanning != false {
                                Button("Stop collection", role: .destructive) { Task { await client.setCollection(false) } }
                                    .disabled(client.changingRadio)
                            } else {
                                Button("Start collection") {
                                    approvedMode = client.radioMode
                                    confirmStart = true
                                }
                                    .disabled(client.changingRadio || client.radioMode == nil)
                                    .alert("Site permission required", isPresented: $confirmStart) {
                                        Button("Authorized — Start") { Task { await client.setCollection(true, approvedMode: approvedMode) } }
                                        Button("Cancel", role: .cancel) {}
                                    } message: {
                                        Text("Mode: \(approvedMode ?? "Unknown"). Scan and Full may send probes. Collection continues on the Pi after closing this app until stopped or the service restarts.")
                                    }
                            }
                        }
                        Button("Sign out") { Task { await client.signOut() } }
                    } else {
                        TextField("Web username", text: $username)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .textContentType(.username)
                        SecureField("Web password", text: $password).textContentType(.password)
                        Button(signingIn ? "Signing in…" : "Sign in") {
                            signingIn = true
                            Task {
                                await client.signIn(username: username, password: password)
                                password = ""
                                signingIn = false
                            }
                        }.disabled(signingIn || username.isEmpty || password.isEmpty || client.isAutoSearching)
                    }
                }
                Section("Publish to web") {
                    TextField("Project", text: $client.project)
                    TextField("Site", text: $client.site)
                    TextField("Building", text: $client.building)
                    TextField("Floor", text: $client.floor)
                    Text("Each upload creates a new survey for this floor. Keep the local original for LiDAR objects, field notes, photos and AP pins.")
                        .font(.caption).foregroundStyle(.secondary)
                }

                Section("Simulator & Demo Mode") {
                    Toggle(isOn: $client.isDemoMode) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Demo / Mock WLAN Pi Probe")
                            Text("Simulates live multi-band enterprise APs & Monitor Mode without hardware")
                                .font(.caption2).foregroundColor(.secondary)
                        }
                    }
                    Button {
                        client.isDemoMode = true
                        store.loadDemoSurvey()
                        onLoadDemoMap()
                        dismiss()
                    } label: {
                        Label("Load Sample Office Survey (18 pts + RoomPlan)", systemImage: "sparkles.rectangle.stack.fill")
                    }
                }

                Section("Survey & 3D Options") {
                    TextField("Survey Name", text: $store.surveyName)
                    Picker("Requirement Profile", selection: $store.requirementProfile) {
                        ForEach(RequirementProfile.allCases) { p in Text(p.rawValue).tag(p) }
                    }
                    Picker("Heatmap Palette", selection: $store.heatmapPalette) {
                        ForEach(HeatmapPalette.allCases) { p in Text(p.rawValue).tag(p) }
                    }
                    Picker("Auto-Walk Spacing", selection: $store.autoWalkSpacingMeters) {
                        Text("0.5 m").tag(0.5); Text("1.0 m").tag(1.0); Text("1.5 m").tag(1.5); Text("2.0 m").tag(2.0)
                    }
                    Toggle("Light CAD Canvas Theme", isOn: $store.ciscoLightTheme)
                    Toggle("Clip Heatmap to RoomPlan Floor", isOn: $store.clipHeatmapToRoom)
                    Toggle("3D Heatmap Elevation Hills", isOn: $store.elevate3DHeatmap)
                    Toggle("Show 3D RoomPlan Walls", isOn: $store.show3DWalls)
                    Toggle("Show 3D RoomPlan Furniture", isOn: $store.show3DObjects)
                }

                Section("Sync & Export") {
                    Button {
                        Task { await client.uploadSurvey(store.buildExportPayload()) }
                    } label: {
                        HStack {
                            Label(client.isSyncing ? "Syncing to WLAN Pi..." : "Sync RoomPlan + RF Survey to WLAN Pi", systemImage: "arrow.up.to.line.circle.fill")
                            if client.isSyncing { Spacer(); ProgressView() }
                        }
                    }.disabled((store.points.isEmpty && store.walls.isEmpty) || client.isSyncing)

                    if let status = client.syncStatus {
                        Text(status).font(.caption).foregroundColor(status.hasPrefix("Published") ? .green : .orange)
                    }

                    if let pdfURL = sharePDFURL {
                        ShareLink(item: pdfURL) {
                            Label("Share Executive PDF Report", systemImage: "doc.richtext.fill")
                                .foregroundColor(.blue)
                        }
                    } else {
                        Button { sharePDFURL = store.exportPDFReportURL() } label: {
                            Label("Generate Executive PDF Report", systemImage: "doc.text.magnifyingglass")
                        }.disabled(store.points.isEmpty)
                    }

                    if let url = shareJSONURL {
                        ShareLink(item: url) { Label("Share Survey JSON (\(store.points.count) pts)", systemImage: "square.and.arrow.up") }
                    } else {
                        Button { shareJSONURL = store.exportJSONFileURL() } label: {
                            Label("Prepare JSON Export", systemImage: "doc.badge.arrow.up")
                        }.disabled(store.points.isEmpty)
                    }

                    Button(role: .destructive) {
                        store.clearSurvey()
                        shareJSONURL = nil
                        sharePDFURL = nil
                    } label: {
                        Label("Restart RoomPlan & Clear Survey", systemImage: "trash")
                    }
                }
            }
            .navigationTitle("Probe & Survey")
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } } }
        }
    }
}
