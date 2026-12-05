import Foundation

/// Sampling, motion and point rules of assignee location tracking (native/firstmate/README.md, "Location tracking").
/// The same rules as `LocationTrackingRules.java`; keep the two in step. No UIKit or CoreLocation, so unit tests cover it.
enum LocationTrackingRules {
    static let maxBatchPoints = 500
    static let maxQueuedPoints = 100_000
    /// A fix this far from where the person stood means they left it (or the larger of twice its accuracy).
    static let leaveMeters = 50.0
    /// Moving this fast (m/s, about 3.6 km/h) with a usable fix counts as moving.
    static let movingSpeed = 1.0
    /// No displacement for this long while moving means the person stopped.
    static let stillAfterMs: Int64 = 180_000
    /// Without a server answer confirming the shift for this long, recording stops by itself.
    static let unconfirmedLimitMs: Int64 = 20 * 3_600_000

    /// The server's sampling values, clamped to what the phone will do.
    struct Sampling: Equatable {
        let movingIntervalS, stillIntervalS, distanceFilterM, maxAccuracyM, batchMaxPoints, uploadEveryS: Int
        init(moving: Int, still: Int, distance: Int, accuracy: Int, batch: Int, upload: Int) {
            movingIntervalS = clamp(moving, 5, 300); stillIntervalS = clamp(still, 30, 1800)
            distanceFilterM = clamp(distance, 5, 500); maxAccuracyM = clamp(accuracy, 10, 2000)
            batchMaxPoints = clamp(batch, 1, maxBatchPoints); uploadEveryS = clamp(upload, 15, 3600)
        }
        static let defaults = Sampling(moving: 15, still: 300, distance: 25, accuracy: 100, batch: 200, upload: 120)
        static func parse(_ value: Any?) -> Sampling {
            guard let o = value as? [String: Any] else { return defaults }
            let d = defaults
            func int(_ key: String, _ fallback: Int) -> Int { (o[key] as? NSNumber)?.intValue ?? fallback }
            return Sampling(moving: int("moving_interval_s", d.movingIntervalS), still: int("still_interval_s", d.stillIntervalS),
                            distance: int("distance_filter_m", d.distanceFilterM), accuracy: int("max_accuracy_m", d.maxAccuracyM),
                            batch: int("batch_max_points", d.batchMaxPoints), upload: int("upload_every_s", d.uploadEveryS))
        }
        var json: [String: Any] {
            ["moving_interval_s": movingIntervalS, "still_interval_s": stillIntervalS, "distance_filter_m": distanceFilterM,
             "max_accuracy_m": maxAccuracyM, "batch_max_points": batchMaxPoints, "upload_every_s": uploadEveryS]
        }
    }
    static func clamp(_ value: Int, _ low: Int, _ high: Int) -> Int { max(low, min(high, value)) }

    /// One fix as the location API gave it; nil for what it did not give.
    struct Fix {
        let t: Int64, lat: Double, lng: Double
        var acc: Double? = nil, alt: Double? = nil, altAcc: Double? = nil, spd: Double? = nil, hdg: Double? = nil, spdAcc: Double? = nil
        var src = "gps", mock = false
        var valid: Bool { t > 0 && abs(lat) <= 90 && abs(lng) <= 180 && !(lat == 0 && lng == 0) && lat.isFinite && lng.isFinite }
    }

    /// Great-circle distance in meters.
    static func meters(_ lat1: Double, _ lng1: Double, _ lat2: Double, _ lng2: Double) -> Double {
        let r = 6_371_008.8, p1 = lat1 * .pi / 180, p2 = lat2 * .pi / 180
        let dp = p2 - p1, dl = (lng2 - lng1) * .pi / 180
        let a = sin(dp / 2) * sin(dp / 2) + cos(p1) * cos(p2) * sin(dl / 2) * sin(dl / 2)
        return 2 * r * asin(min(1, sqrt(a)))
    }

    /// Whether the person is moving, from the fixes alone: walking speed or more from a usable fix, or a fix clearly
    /// away from where they stood. Still after three minutes without displacement beyond the fixes' accuracy.
    struct Motion {
        var moving = true
        var anchorLat: Double? = nil, anchorLng: Double? = nil
        var anchorAt: Int64 = 0

        /// Feeds one fix; answers true when the state changed.
        mutating func sample(_ fix: Fix) -> Bool {
            guard fix.valid else { return false }
            let before = moving
            let usable = (fix.acc ?? 0) <= 50
            let leave = max(leaveMeters, 2 * (fix.acc ?? 0))
            let away = anchorLat.map { meters($0, anchorLng!, fix.lat, fix.lng) } ?? .infinity
            let fast = usable && (fix.spd ?? -1) >= movingSpeed
            if anchorLat == nil || away >= leave || fast {
                if anchorLat != nil && (away >= leave || fast) { moving = true }
                anchorLat = fix.lat; anchorLng = fix.lng; anchorAt = fix.t
            } else if moving && fix.t - anchorAt >= stillAfterMs { moving = false }
            return before != moving
        }
        /// Standard updates resumed after a pause, or the person left the watched region: sample fast again.
        mutating func wake(_ now: Int64) -> Bool { let changed = !moving; moving = true; anchorAt = now; return changed }
    }

    /// Kept: accurate enough, newer than the last kept fix, and far enough from it or the still heartbeat is due.
    static func keep(_ fix: Fix, after last: Fix?, sampling: Sampling) -> Bool {
        guard fix.valid else { return false }
        if let acc = fix.acc, acc > Double(sampling.maxAccuracyM) { return false }
        guard let last else { return true }
        if fix.t <= last.t { return false }
        if meters(last.lat, last.lng, fix.lat, fix.lng) >= Double(sampling.distanceFilterM) { return true }
        return fix.t - last.t >= Int64(sampling.stillIntervalS) * 1000 - 2000
    }

    /// A point as the server takes it (the contract's `points[]`). Battery is 0...1 or nil.
    static func point(_ fix: Fix, moving: Bool, battery: Double?, charging: Bool?) -> [String: Any] {
        func round(_ value: Double, _ digits: Int) -> Double { let f = pow(10.0, Double(digits)); return (value * f).rounded() / f }
        var p: [String: Any] = ["t": fix.t, "lat": round(fix.lat, 7), "lng": round(fix.lng, 7), "src": fix.src, "moving": moving, "mock": fix.mock]
        let optional: [(String, Double?, Int)] = [("acc", fix.acc, 1), ("alt", fix.alt, 1), ("alt_acc", fix.altAcc, 1), ("spd", fix.spd, 2), ("hdg", fix.hdg, 1), ("spd_acc", fix.spdAcc, 2)]
        for (key, value, digits) in optional { if let value, value.isFinite { p[key] = round(value, digits) } }
        if let battery, battery >= 0 { p["battery"] = round(battery, 2) }
        if let charging { p["charging"] = charging }
        return p
    }

    /// What the server's answer asks of the phone: keep recording (with these values) or stop.
    struct Answer {
        let recording: Bool, shiftId: String?, sampling: Sampling?
        static func parse(_ body: String) -> Answer? {
            guard let data = body.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let tracking = object["tracking"] as? [String: Any], let recording = tracking["recording"] as? Bool else { return nil }
            return Answer(recording: recording, shiftId: (tracking["shift"] as? [String: Any])?["id"] as? String,
                          sampling: tracking["sampling"] != nil ? Sampling.parse(tracking["sampling"]) : nil)
        }
    }
}
