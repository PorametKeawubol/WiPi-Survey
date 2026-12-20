import SwiftUI
import UIKit

// MARK: - RF Heatmap Color Engine (Ekahau Green-Yellow-Red & Classic Thermal)

struct CiscoColors {
    // Inclusive lower bounds. Keep the survey canvas and printed scale in the same bands.
    private static let ekahauStops: [(dbm: Double, r: Double, g: Double, b: Double)] = [
        (-50, 0.06, 0.75, 0.19),
        (-60, 0.24, 0.94, 0.24),
        (-67, 0.65, 0.98, 0.18),
        (-70, 0.95, 0.99, 0.20),
        (-75, 1.00, 0.75, 0.19),
        (-80, 1.00, 0.43, 0.20),
        (-.infinity, 0.99, 0.15, 0.17)
    ]

    /// Classic Thermal Rainbow (-35 dBm Deep Red -> -90 dBm Indigo)
    private static let primeStops: [(dbm: Double, r: Double, g: Double, b: Double)] = [
        (-35, 0.50, 0.00, 0.00), // Deep Crimson
        (-42, 0.88, 0.14, 0.14), // Bright Red
        (-50, 0.98, 0.45, 0.09), // Vivid Orange
        (-57, 0.98, 0.80, 0.08), // Warm Yellow
        (-64, 0.09, 0.83, 0.31), // Emerald Green
        (-72, 0.02, 0.76, 0.91), // Bright Cyan
        (-81, 0.11, 0.31, 0.85), // Royal Blue
        (-90, 0.12, 0.04, 0.36)  // Deep Indigo
    ]

    private static func interpolate(_ stops: [(dbm: Double, r: Double, g: Double, b: Double)], value: Double) -> (r: Double, g: Double, b: Double) {
        if value >= stops[0].dbm { return (stops[0].r, stops[0].g, stops[0].b) }
        guard let last = stops.last else { return (0.5, 0.5, 0.5) }
        if value <= last.dbm { return (last.r, last.g, last.b) }
        for i in 0..<(stops.count - 1) {
            let a = stops[i], b = stops[i + 1]
            if value <= a.dbm && value >= b.dbm {
                let t = (a.dbm - value) / (a.dbm - b.dbm)
                return (a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t)
            }
        }
        return (last.r, last.g, last.b)
    }

    static func ekahauRGB(forRSSI dbm: Double) -> (r: Double, g: Double, b: Double) {
        let stop = ekahauStops.first { dbm >= $0.dbm } ?? ekahauStops[6]
        return (stop.r, stop.g, stop.b)
    }

    static func primeThermalRGB(forRSSI dbm: Double) -> (r: Double, g: Double, b: Double) {
        interpolate(primeStops, value: dbm)
    }

    static func rgb(forRSSI dbm: Double, palette: HeatmapPalette = .ekahau) -> (r: Double, g: Double, b: Double) {
        switch palette {
        case .ekahau: return ekahauRGB(forRSSI: dbm)
        case .thermal: return primeThermalRGB(forRSSI: dbm)
        }
    }

    static func legendColors(for metric: HeatmapMetric, palette: HeatmapPalette) -> [Color] {
        switch metric {
        case .networkHealth:
            return [
                Color(red: 0.10, green: 0.72, blue: 0.34),
                Color(red: 0.96, green: 0.74, blue: 0.14),
                Color(red: 0.86, green: 0.22, blue: 0.22)
            ]
        case .cci, .qbssUtil, .monRetry:
            return [
                Color(red: 0.10, green: 0.72, blue: 0.34),
                Color(red: 0.76, green: 0.86, blue: 0.18),
                Color(red: 0.98, green: 0.72, blue: 0.12),
                Color(red: 0.94, green: 0.42, blue: 0.14),
                Color(red: 0.86, green: 0.20, blue: 0.20)
            ]
        default:
            if palette == .thermal {
                return primeStops.map { Color(red: $0.r, green: $0.g, blue: $0.b) }
            }
            return ekahauStops.map { Color(red: $0.r, green: $0.g, blue: $0.b) }
        }
    }

    static func legendRangeLabels(for metric: HeatmapMetric) -> (left: String, right: String) {
        switch metric {
        case .primaryRSSI, .secondaryRSSI: return ("-40", "-85 dBm")
        case .snr: return ("40 dB", "10 dB")
        case .cci: return ("0 AP", "5+ AP")
        case .qbssUtil: return ("0%", "80%")
        case .monRetry: return ("0%", "30%")
        case .networkHealth: return ("Pass", "Fail")
        }
    }

    static func bandInfo(
        forRSSI dbm: Double,
        palette: HeatmapPalette = .ekahau
    ) -> (r: Double, g: Double, b: Double, band: Int) {
        let (r, g, b) = rgb(forRSSI: dbm, palette: palette)
        let band: Int
        if dbm >= -50 { band = 5 }
        else if dbm >= -60 { band = 4 }
        else if dbm >= -67 { band = 3 }
        else if dbm >= -70 { band = 2 }
        else if dbm >= -80 { band = 1 }
        else { band = 0 }
        return (r, g, b, band)
    }

    static func bandInfo(
        forMetric metric: HeatmapMetric,
        value v: Double,
        palette: HeatmapPalette = .ekahau,
        profile: RequirementProfile = .standard
    ) -> (r: Double, g: Double, b: Double, band: Int) {
        switch metric {
        case .primaryRSSI, .secondaryRSSI:
            return bandInfo(forRSSI: v, palette: palette)
        case .snr:
            // Map 40 dB -> -45 dBm (green), 10 dB -> -85 dBm (red)
            let eq = -85.0 + max(0.0, min(1.0, (v - 10.0) / 30.0)) * 40.0
            return bandInfo(forRSSI: eq, palette: palette)
        case .cci:
            // Lower is better: 0..5+ co-channel APs
            let ratio = max(0.0, min(1.0, v / 5.0))
            let eq = -45.0 - ratio * 40.0
            return bandInfo(forRSSI: eq, palette: .ekahau)
        case .qbssUtil:
            let ratio = max(0.0, min(1.0, v / 80.0))
            let eq = -45.0 - ratio * 40.0
            return bandInfo(forRSSI: eq, palette: .ekahau)
        case .monRetry:
            let ratio = max(0.0, min(1.0, v / 30.0))
            let eq = -45.0 - ratio * 40.0
            return bandInfo(forRSSI: eq, palette: .ekahau)
        case .networkHealth:
            // v is 0..100 health score (100 = Pass, 50 = Marginal, 0 = Fail)
            if v >= 75 {
                return (0.10, 0.72, 0.34, 4)
            } else if v >= 40 {
                return (0.96, 0.74, 0.14, 2)
            } else {
                return (0.86, 0.22, 0.22, 0)
            }
        }
    }

    static func color(forRSSI dbm: Double) -> Color {
        if dbm >= -55 { return Color(red: 0.08, green: 0.68, blue: 0.30) }
        if dbm >= -67 { return Color(red: 0.36, green: 0.78, blue: 0.22) }
        if dbm >= -75 { return Color(red: 0.92, green: 0.68, blue: 0.08) }
        if dbm >= -82 { return Color(red: 0.94, green: 0.44, blue: 0.12) }
        return Color(red: 0.86, green: 0.22, blue: 0.22)
    }

    static func uiColor(forRSSI dbm: Double, palette: HeatmapPalette = .ekahau) -> UIColor {
        let c = rgb(forRSSI: dbm, palette: palette)
        return UIColor(red: c.r, green: c.g, blue: c.b, alpha: 1.0)
    }

    static func pointInPolygon(x: Double, z: Double, poly: [RoomPoint2D]) -> Bool {
        guard poly.count >= 3 else { return false }
        var inside = false
        var j = poly.count - 1
        for i in 0..<poly.count {
            let xi = poly[i].x, zi = poly[i].z
            let xj = poly[j].x, zj = poly[j].z
            let intersect = ((zi > z) != (zj > z)) && (x < (xj - xi) * (z - zi) / ((zj - zi) + 1e-12) + xi)
            if intersect { inside.toggle() }
            j = i
        }
        return inside
    }
}
