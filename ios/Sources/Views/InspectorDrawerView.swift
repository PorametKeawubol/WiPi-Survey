import SwiftUI

// MARK: - Ekahau-Style Collapsible Right Inspector Panel

struct InspectorDrawerView: View {
    @ObservedObject var store: SurveyStore
    @ObservedObject var client: WlanPiClient
    let onOpenRFInspector: () -> Void

    private var knownSSIDs: [String] {
        store.knownSSIDs(liveScan: client.latestScan)
    }

    var body: some View {
        let stats = store.coverageStats
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // 1. Coverage Health Summary Card
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("COVERAGE HEALTH")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.secondary)
                        Spacer()
                        Text(store.currentMetricTargetLabel)
                            .font(.system(size: 10, weight: .medium, design: .monospaced))
                            .foregroundColor(.secondary)
                    }

                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(stats.measured == 0 ? "—" : "\(stats.passPct)%")
                            .font(.system(size: 26, weight: .bold, design: .monospaced))
                            .foregroundColor(
                                store.points.isEmpty ? .secondary :
                                (stats.passPct >= 80 ? Color(red: 0.10, green: 0.66, blue: 0.32) :
                                (stats.passPct >= 50 ? Color(red: 0.88, green: 0.56, blue: 0.08) :
                                Color(red: 0.84, green: 0.22, blue: 0.22)))
                            )
                        VStack(alignment: .leading, spacing: 2) {
                            Text(stats.measured == 0 ? "No readings for this metric" : String(format: "Avg %.0f%@ • Min %.0f%@ · %d/%d points", stats.avg, store.selectedMetric.unit, stats.min, store.selectedMetric.unit, stats.measured, store.points.count))
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                            if stats.roomW > 0.4 {
                                Text(String(format: "Area %.1f × %.1f m • %d pts", stats.roomW, stats.roomD, store.points.count))
                                    .font(.system(size: 10))
                                    .foregroundColor(.secondary)
                            } else {
                                Text("\(store.points.count) samples • \(store.notes.count) notes")
                                    .font(.system(size: 10))
                                    .foregroundColor(.secondary)
                            }
                        }
                    }
                }
                .padding(11)
                .background(Color(.secondarySystemBackground))
                .cornerRadius(9)

                // 2. Visualization Metric
                inspectorSection("VISUALIZATION") {
                    VStack(spacing: 4) {
                        ForEach(HeatmapMetric.allCases) { metric in
                            Button {
                                store.selectedMetric = metric
                            } label: {
                                HStack {
                                    Text(metric.rawValue)
                                        .font(.system(size: 12.5, weight: store.selectedMetric == metric ? .semibold : .regular))
                                    Spacer()
                                    if store.selectedMetric == metric {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 11, weight: .bold))
                                            .foregroundColor(.accentColor)
                                    }
                                }
                                .padding(.horizontal, 9).padding(.vertical, 6)
                                .background(store.selectedMetric == metric ? Color.accentColor.opacity(0.12) : Color.clear)
                                .cornerRadius(6)
                                .foregroundColor(.primary)
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Divider().padding(.vertical, 4)

                    HStack {
                        Text("Palette").font(.caption).foregroundColor(.secondary)
                        Spacer()
                        Picker("Palette", selection: $store.heatmapPalette) {
                            Text("Ekahau").tag(HeatmapPalette.ekahau)
                            Text("Thermal").tag(HeatmapPalette.thermal)
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 150)
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Text("Heatmap opacity · \(Int((store.heatmapOpacity * 100).rounded()))%")
                            .font(.caption).foregroundStyle(.secondary)
                        Slider(value: $store.heatmapOpacity, in: 0...1, step: 0.05)
                            .accessibilityLabel("Heatmap opacity")
                        if store.heatmapPalette == .ekahau &&
                            (store.selectedMetric == .primaryRSSI || store.selectedMetric == .secondaryRSSI) {
                            Text("Bands: −80 / −75 / −70 / −67 / −60 / −50 dBm")
                                .font(.caption2).foregroundStyle(.secondary)
                        }
                    }

                    HStack {
                        Text("Requirement").font(.caption).foregroundColor(.secondary)
                        Spacer()
                        Picker("Profile", selection: $store.requirementProfile) {
                            ForEach(RequirementProfile.allCases) { p in
                                Text(p.rawValue).tag(p)
                            }
                        }
                        .pickerStyle(.menu)
                        .font(.caption.weight(.medium))
                    }

                    HStack {
                        Text("Signal Cutoff").font(.caption).foregroundColor(.secondary)
                        Spacer()
                        Menu {
                            Button("-75 dBm") { store.rssiCutoffDbm = -75 }
                            Button("-80 dBm") { store.rssiCutoffDbm = -80 }
                            Button("-85 dBm") { store.rssiCutoffDbm = -85 }
                            Button("-95 dBm (Off)") { store.rssiCutoffDbm = -95 }
                        } label: {
                            Text("\(Int(store.rssiCutoffDbm)) dBm")
                                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                .padding(.horizontal, 8).padding(.vertical, 4)
                                .background(Color(.tertiarySystemFill))
                                .cornerRadius(5)
                        }
                    }
                }

                // 3. Band & My Networks (Multi-Select SSID)
                inspectorSection("MY NETWORKS & BAND") {
                    Picker("Band", selection: $store.selectedBand) {
                        ForEach(BandFilter.allCases) { b in
                            Text(b.rawValue).tag(b)
                        }
                    }
                    .pickerStyle(.segmented)

                    if knownSSIDs.isEmpty {
                        Text("No SSIDs detected yet")
                            .font(.caption)
                            .foregroundColor(.secondary)
                            .padding(.top, 2)
                    } else {
                        VStack(alignment: .leading, spacing: 4) {
                            Button {
                                store.clearSSIDFilter()
                            } label: {
                                HStack {
                                    Image(systemName: store.selectedSSIDs.isEmpty ? "checkmark.circle.fill" : "circle")
                                        .font(.caption)
                                        .foregroundColor(store.selectedSSIDs.isEmpty ? .accentColor : .secondary)
                                    Text("All Networks")
                                        .font(.system(size: 12, weight: store.selectedSSIDs.isEmpty ? .semibold : .regular))
                                    Spacer()
                                }
                                .padding(.vertical, 3)
                            }
                            .buttonStyle(.plain)

                            ForEach(knownSSIDs.prefix(12), id: \.self) { ssid in
                                let isOn = store.selectedSSIDs.contains(ssid)
                                Button {
                                    store.toggleSSID(ssid)
                                } label: {
                                    HStack {
                                        Image(systemName: isOn ? "checkmark.square.fill" : "square")
                                            .font(.caption)
                                            .foregroundColor(isOn ? .accentColor : .secondary)
                                        Text(ssid)
                                            .font(.system(size: 12, weight: isOn ? .semibold : .regular))
                                            .lineLimit(1)
                                        Spacer()
                                    }
                                    .padding(.vertical, 3)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.top, 4)
                    }
                }

                // 4. Detected APs (Tap to Isolate Single-AP Coverage)
                inspectorSection("ACCESS POINTS (TAP TO ISOLATE)") {
                    Toggle("Auto AP Position", isOn: $store.showEstimatedAPs)
                        .font(.subheadline.weight(.semibold))
                    Text("Estimates update as you measure. One AP can advertise several BSSIDs.")
                        .font(.caption2)
                        .foregroundColor(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if let isoLabel = store.isolatedAPLabel {
                        HStack {
                            Image(systemName: "scope").font(.caption2).foregroundColor(.accentColor)
                            Text(isoLabel).font(.caption.weight(.semibold)).lineLimit(1)
                            Spacer()
                            Button("Clear") { store.isolateAP(bssid: nil) }
                                .font(.caption2.weight(.bold))
                        }
                        .padding(7)
                        .background(Color.accentColor.opacity(0.12))
                        .cornerRadius(6)
                    }

                    if store.showEstimatedAPs {
                        let aps = store.estimatedAPs
                        if aps.isEmpty {
                            Text("Measure at least 3 locations across 2 m or more. Turn a corner and look for a change in signal strength.")
                                .font(.caption)
                                .foregroundColor(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        } else {
                            LazyVStack(spacing: 4) {
                                ForEach(aps) { ap in
                                    estimatedAPRow(ap)
                                }
                            }
                        }
                    }

                    Button {
                        onOpenRFInspector()
                    } label: {
                        HStack {
                            Label("Channel Spectrum & Clients", systemImage: "waveform.path.ecg")
                                .font(.caption.weight(.semibold))
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption2)
                        }
                        .padding(.horizontal, 9).padding(.vertical, 7)
                        .background(Color(.tertiarySystemFill))
                        .cornerRadius(7)
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 2)
                }

                // 5. Map Layers & Display
                inspectorSection("DISPLAY LAYERS") {
                    Toggle("Point dBm Values", isOn: $store.showPointLabels)
                        .font(.caption)
                    Toggle("Clip Heatmap to Room", isOn: $store.clipHeatmapToRoom)
                        .font(.caption)
                    Toggle("Light Canvas Theme", isOn: $store.ciscoLightTheme)
                        .font(.caption)
                }

                // 6. Field Notes & Manual APs list (if any)
                if !store.notes.isEmpty || !store.manualAPs.isEmpty {
                    inspectorSection("FIELD PINS (\(store.notes.count + store.manualAPs.count))") {
                        ForEach(store.notes) { note in
                            Button {
                                store.inspectedNote = note
                            } label: {
                                HStack(spacing: 7) {
                                    Image(systemName: note.category.symbolName)
                                        .font(.caption)
                                        .foregroundColor(.secondary)
                                    Text(note.title)
                                        .font(.caption.weight(.medium))
                                        .lineLimit(1)
                                    Spacer()
                                    if note.photoJpegBase64 != nil {
                                        Image(systemName: "photo").font(.caption2).foregroundColor(.accentColor)
                                    }
                                }
                                .padding(.vertical, 3)
                            }
                            .buttonStyle(.plain)
                        }
                        ForEach(store.manualAPs) { ap in
                            HStack(spacing: 7) {
                                Image(systemName: "wifi.router")
                                    .font(.caption)
                                    .foregroundColor(.indigo)
                                Text(ap.name)
                                    .font(.caption.weight(.medium))
                                    .lineLimit(1)
                                Spacer()
                                Button {
                                    store.deleteManualAP(id: ap.id)
                                } label: {
                                    Image(systemName: "trash").font(.caption2).foregroundColor(.secondary)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.vertical, 3)
                        }
                    }
                }
            }
            .padding(12)
        }
        .background(Color(.systemBackground))
    }

    private func estimatedAPRow(_ ap: EstimatedAP) -> some View {
        let isolated = store.isolatedBSSID == ap.bssid
        return Button {
            store.isolateAP(bssid: ap.bssid)
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(ap.ssid).font(.caption.weight(.semibold)).lineLimit(1)
                    Spacer()
                    Text(String(format: "%.0f dBm", ap.rssi))
                        .font(.caption.monospacedDigit())
                        .foregroundColor(CiscoColors.color(forRSSI: ap.rssi))
                }
                Text(ap.manufacturer).font(.caption).fixedSize(horizontal: false, vertical: true)
                Text(ap.bssid).font(.system(.caption2, design: .monospaced)).foregroundColor(.secondary)
                Text("\(ap.band) · Ch \(ap.ch) · \(ap.sampleCount) locations · \(ap.support) support")
                    .font(.caption2).foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(7)
            .background(isolated ? Color.accentColor.opacity(0.14) : Color.clear)
            .cornerRadius(6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(isolated ? "Show all access points" : "Isolate this BSSID on the map")
    }

    private func inspectorSection<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title)
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(.secondary)
                .tracking(0.4)
            VStack(alignment: .leading, spacing: 6) {
                content()
            }
            .padding(10)
            .background(Color(.secondarySystemBackground))
            .cornerRadius(9)
        }
    }
}
