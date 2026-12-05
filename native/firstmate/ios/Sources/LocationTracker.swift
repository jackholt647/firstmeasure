import Foundation
import CoreLocation
import UIKit
import WebKit

/// Location tracking while clocked in (native/firstmate/README.md, "Location tracking"): samples between
/// `locationTracking.start` and `stop`, also with the app in the background, and sends the points itself through a
/// background `URLSession`, as `OfflineUploader` sends files.
///
/// - Standard updates with `allowsBackgroundLocationUpdates` and the blue status-bar indicator. Accurate and frequent
///   while moving; coarse with a wide distance filter while still (`LocationTrackingRules.Motion`).
/// - When iOS pauses standard updates (`pausesLocationUpdatesAutomatically`, the person stood still a while), a region
///   around the last fix and significant-change monitoring bring them back when the person sets off. Significant-change
///   monitoring also relaunches the app after it was terminated (not after a force-quit from the app switcher).
/// - Requires "Always" for the background; the page asks When In Use first, then Always.
final class LocationTracker: NSObject, CLLocationManagerDelegate, URLSessionDataDelegate {
    static let shared = LocationTracker()
    private static let regionId = "fm.location-tracking.stop"

    private let work = DispatchQueue(label: "ai.firstmeasure.mobile.location-tracking")
    private let policy = OriginPolicy(Bundle.main.object(forInfoDictionaryKey: "PortalOrigin") as? String ?? "https://dev.1m8.ai")
    private var queue: LocationQueue!
    private var manager: CLLocationManager!
    private var session: URLSession!
    private var motion = LocationTrackingRules.Motion()
    private var lastKept: LocationTrackingRules.Fix?
    private var configuredMoving: Bool?
    private var sending = false
    private var answer = Data()
    private var sendingBatch: LocationQueue.Batch?
    private var backgroundCompletion: (() -> Void)?
    private var permissionCallback: (([String: Any]) -> Void)?
    private var lastFlush: Date = .distantPast
    private var authorizationAsked: Set<String> = []
    private var osVersion = ""

    private override init() {
        super.init()
        var root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("LocationTracking", isDirectory: true)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try? root.setResourceValues(values)
        work.sync { queue = LocationQueue(root: root) }
        authorizationAsked = Set(UserDefaults.standard.stringArray(forKey: "fm.location-tracking.asked") ?? [])
        let configuration = URLSessionConfiguration.background(withIdentifier: (Bundle.main.bundleIdentifier ?? "ai.firstmeasure.mobile") + ".location-uploads")
        configuration.sessionSendsLaunchEvents = true
        configuration.isDiscretionary = false
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        let delegateQueue = OperationQueue(); delegateQueue.maxConcurrentOperationCount = 1; delegateQueue.underlyingQueue = work
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegateQueue)
        // CLLocationManager delivers to the thread it was made on; make it on the main thread.
        let make = {
            self.manager = CLLocationManager()
            self.manager.delegate = self
            self.manager.activityType = .otherNavigation
            self.manager.pausesLocationUpdatesAutomatically = true
            self.manager.showsBackgroundLocationIndicator = true
        }
        if Thread.isMainThread { make() } else { DispatchQueue.main.sync(execute: make) }
        osVersion = Thread.isMainThread ? UIDevice.current.systemVersion : ProcessInfo.processInfo.operatingSystemVersionString
    }

    // MARK: Lifecycle

    /// App start (also a relaunch for a location event or an upload): continue a shift that is still open.
    func start() {
        work.async {
            self.queue.prune()
            if self.queue.wanted { self.queue.confirm() } // Ask the server whether the shift is still open.
            DispatchQueue.main.async { self.apply() }
            self.flush()
        }
    }
    /// A page finished loading or the app returned: batches refused for their session go again once it is another one.
    func sessionChanged() {
        cookies { header in
            self.queue.resume { owner in
                OfflineUploadRules.cookieValue(header: header(owner.uploadUrl), name: owner.csrfCookie).flatMap { $0.isEmpty ? nil : OfflineUploadRules.hash($0) }
            }
            DispatchQueue.main.async { self.checkPermission(); self.apply() }
            self.flush()
        }
    }
    func handleEvents(completion: @escaping () -> Void) { work.async { self.backgroundCompletion = completion } }
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        let completion = backgroundCompletion; backgroundCompletion = nil
        DispatchQueue.main.async { completion?() }
    }

    // MARK: Bridge

    func perform(_ method: String, payload: [String: Any], completion: @escaping (Any?, String?) -> Void) {
        switch method {
        case "locationTracking.requestPermission":
            let level = payload["level"] as? String ?? "foreground"
            guard level == "foreground" || level == "background" else { completion(nil, "invalid_request"); return }
            DispatchQueue.main.async { self.request(level) { completion($0, nil) } }
        case "locationTracking.openSettings":
            // iOS opens only the app's own settings page (Location, Notifications, Background App Refresh are there).
            DispatchQueue.main.async {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                completion(true, nil)
            }
        default:
            DispatchQueue.main.async {
                let permission = self.permission()
                self.work.async {
                    do {
                        switch method {
                        case "locationTracking.start":
                            let shift = try OfflineUploadRules.id(payload["shiftId"])
                            let owner = try LocationQueue.owner(payload, policy: self.policy)
                            self.queue.start(shiftId: shift, owner: owner, sampling: LocationTrackingRules.Sampling.parse(payload["sampling"]))
                            self.queue.permission(permission)
                        case "locationTracking.stop":
                            self.queue.stop(shiftId: payload["shiftId"] as? String)
                        case "locationTracking.status":
                            self.queue.permission(permission)
                        default:
                            completion(nil, "unsupported"); return
                        }
                        let status = self.status(permission)
                        DispatchQueue.main.async { self.apply() }
                        self.flush()
                        completion(status, nil)
                    } catch let error as OfflineUploadRejected { completion(nil, error.code) }
                    catch { completion(nil, "invalid_request") }
                }
            }
        }
    }
    private func status(_ permission: [String: Any]) -> [String: Any] {
        var status = queue.status
        status["recording"] = queue.wanted && (permission["foreground"] as? String == "granted")
        status["permission"] = permission
        status["platform"] = "ios"
        status["appVersion"] = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        return status
    }

    // MARK: Permission (main thread)

    private func request(_ level: String, completion: @escaping ([String: Any]) -> Void) {
        let status = manager.authorizationStatus
        if level == "background" && status != .authorizedWhenInUse && status != .authorizedAlways { completion(permission()); return }
        if (level == "foreground" && status != .notDetermined) || (level == "background" && (status == .authorizedAlways || authorizationAsked.contains("background"))) {
            completion(permission()); return
        }
        // The same disclosure as Android shows, before the system's prompt.
        let message = NSLocalizedString("location.disclosure.message", comment: "") + (level == "background" ? "\n\n" + NSLocalizedString("location.disclosure.background", comment: "") : "")
        let alert = UIAlertController(title: NSLocalizedString("location.disclosure.title", comment: ""), message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("location.disclosure.not_now", comment: ""), style: .cancel) { _ in completion(self.permission()) })
        alert.addAction(UIAlertAction(title: NSLocalizedString("location.disclosure.continue", comment: ""), style: .default) { _ in
            self.authorizationAsked.insert(level)
            UserDefaults.standard.set(Array(self.authorizationAsked), forKey: "fm.location-tracking.asked")
            self.permissionCallback = completion
            if level == "foreground" { self.manager.requestWhenInUseAuthorization() } else { self.manager.requestAlwaysAuthorization() }
            // Always after When In Use may show its prompt later (or not at all); do not keep the page waiting for it.
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { if let callback = self.permissionCallback { self.permissionCallback = nil; callback(self.permission()) } }
        })
        guard let top = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first?.rootViewController ?? UIApplication.shared.delegate?.window??.rootViewController else { completion(permission()); return }
        var presenter = top
        while let next = presenter.presentedViewController { presenter = next }
        presenter.present(alert, animated: true)
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if let callback = permissionCallback, manager.authorizationStatus != .notDetermined { permissionCallback = nil; callback(permission()) }
        checkPermission()
        apply()
    }
    /// The contract's `permission` object (main thread).
    func permission() -> [String: Any] {
        let status = manager.authorizationStatus
        let foreground: String
        switch status {
        case .authorizedAlways, .authorizedWhenInUse: foreground = "granted"
        case .notDetermined: foreground = "undetermined"
        default: foreground = "denied"
        }
        let background = status == .authorizedAlways ? "granted" : status == .authorizedWhenInUse ? (authorizationAsked.contains("background") ? "denied" : "undetermined") : foreground == "undetermined" ? "undetermined" : "denied"
        let refresh = UIApplication.shared.backgroundRefreshStatus
        return ["foreground": foreground, "background": background, "precise": manager.accuracyAuthorization == .fullAccuracy,
                "services_enabled": CLLocationManager.locationServicesEnabled(), "battery_unrestricted": NSNull(),
                "low_power_mode": ProcessInfo.processInfo.isLowPowerModeEnabled, "notifications": NSNull(),
                "background_refresh": refresh == .available]
    }
    private func checkPermission() {
        let now = permission()
        work.async { if self.queue.permission(now) { self.flush() } }
    }

    // MARK: Sampling (main thread)

    /// Starts, adjusts or stops CoreLocation to match the queue.
    private func apply() {
        let (wanted, expired, sampling) = work.sync { (queue.wanted, queue.expired, queue.sampling) }
        if expired { work.async { self.queue.stop(shiftId: nil); self.queue.error("unconfirmed_shift"); self.flush() } }
        let status = manager.authorizationStatus
        guard wanted && !expired && (status == .authorizedAlways || status == .authorizedWhenInUse) else {
            manager.stopUpdatingLocation(); manager.stopMonitoringSignificantLocationChanges()
            for region in manager.monitoredRegions where region.identifier == Self.regionId { manager.stopMonitoring(for: region) }
            configuredMoving = nil
            return
        }
        manager.allowsBackgroundLocationUpdates = true
        if configuredMoving != motion.moving {
            configuredMoving = motion.moving
            manager.desiredAccuracy = motion.moving ? kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
            manager.distanceFilter = motion.moving ? CLLocationDistance(sampling.distanceFilterM) : 50
        }
        manager.startUpdatingLocation()
        // Survives the app being terminated by the system, and wakes it when the person has moved about 500 m.
        if status == .authorizedAlways { manager.startMonitoringSignificantLocationChanges() }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        for location in locations { fix(location) }
    }
    func locationManagerDidPauseLocationUpdates(_ manager: CLLocationManager) {
        // Standing still: a region around here brings standard updates back as soon as they leave it.
        guard let here = manager.location, CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self) else { return }
        let region = CLCircularRegion(center: here.coordinate, radius: max(100, here.horizontalAccuracy), identifier: Self.regionId)
        region.notifyOnExit = true; region.notifyOnEntry = false
        manager.startMonitoring(for: region)
    }
    func locationManagerDidResumeLocationUpdates(_ manager: CLLocationManager) { wake() }
    func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        guard region.identifier == Self.regionId else { return }
        manager.stopMonitoring(for: region)
        wake()
    }
    private func wake() {
        if motion.wake(Int64(Date().timeIntervalSince1970 * 1000)) { configuredMoving = nil }
        apply()
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .denied { checkPermission(); apply() }
    }

    private func fix(_ location: CLLocation) {
        var fix = LocationTrackingRules.Fix(t: Int64(location.timestamp.timeIntervalSince1970 * 1000), lat: location.coordinate.latitude, lng: location.coordinate.longitude)
        if location.horizontalAccuracy >= 0 { fix.acc = location.horizontalAccuracy }
        if location.verticalAccuracy > 0 { fix.alt = location.altitude; fix.altAcc = location.verticalAccuracy }
        if location.speed >= 0 { fix.spd = location.speed }
        if location.speedAccuracy >= 0 { fix.spdAcc = location.speedAccuracy }
        if location.course >= 0 { fix.hdg = location.course }
        if #available(iOS 15.0, *), let info = location.sourceInformation { fix.mock = info.isSimulatedBySoftware }
        // Fixes the app was relaunched with (significant change) are coarse: say where they came from.
        fix.src = location.horizontalAccuracy > 500 ? "significant_change" : location.horizontalAccuracy > 65 ? "network" : "gps"
        let changed = motion.sample(fix)
        UIDevice.current.isBatteryMonitoringEnabled = true
        let level = UIDevice.current.batteryLevel, state = UIDevice.current.batteryState
        let battery: Double? = level >= 0 ? Double(level) : nil
        let charging: Bool? = state == .unknown ? nil : (state == .charging || state == .full)
        let moving = motion.moving
        work.async {
            guard self.queue.wanted else { return }
            if LocationTrackingRules.keep(fix, after: self.lastKept, sampling: self.queue.sampling),
               self.queue.add(LocationTrackingRules.point(fix, moving: moving, battery: battery, charging: charging)) { self.lastKept = fix }
            let sampling = self.queue.sampling
            if self.queue.queued >= sampling.batchMaxPoints || Date().timeIntervalSince(self.lastFlush) >= Double(sampling.uploadEveryS) { self.flush() }
        }
        if changed { configuredMoving = nil; apply() }
    }

    // MARK: Uploads (work queue)

    private func cookies(_ completion: @escaping (@escaping (String) -> String?) -> Void) {
        DispatchQueue.main.async {
            WKWebsiteDataStore.default().httpCookieStore.getAllCookies { all in
                self.work.async { completion { url in URL(string: url).flatMap { OfflineUploadRules.cookieHeader(all, for: $0) } } }
            }
        }
    }
    private func device() -> [String: Any] {
        ["id": queue.deviceId, "platform": "ios", "app_version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
         "os_version": osVersion]
    }
    /// Hands the next batch to the system when nothing is in flight and its wait is over.
    private func flush() {
        lastFlush = Date()
        guard !sending, queue.waiting else { return }
        DispatchQueue.main.async {
            let permission = self.permission()
            self.cookies { header in self.send(header, permission: permission) }
        }
    }
    private func send(_ header: @escaping (String) -> String?, permission: [String: Any]) {
        guard !sending else { return }
        queue.permission(permission)
        guard queue.waiting, let batch = queue.next(), !queue.parked(batch) else { return }
        sending = true
        // After a relaunch the system may still hold this batch's transfer: wait for its answer instead of sending twice.
        session.getAllTasks { tasks in
            self.work.async {
                if tasks.contains(where: { $0.taskDescription == batch.id && ($0.state == .running || $0.state == .suspended) }) { self.sendingBatch = batch; return }
                self.sending = false
                self.transfer(batch, header: header, permission: permission)
            }
        }
    }
    private func transfer(_ batch: LocationQueue.Batch, header: (String) -> String?, permission: [String: Any]) {
        guard let url = try? OfflineUploadRules.uploadURL(batch.owner.uploadUrl, policy: policy) else { queue.fail(batch, status: 0, body: "untrusted_url"); flush(); return }
        guard let cookie = header(url.absoluteString), let csrf = OfflineUploadRules.cookieValue(header: cookie, name: batch.owner.csrfCookie), !csrf.isEmpty else {
            queue.park(batch, refused: "", error: "needs_sign_in"); return
        }
        // A background transfer is sent from a file.
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("location-\(batch.id).json")
        do { try queue.body(batch, device: device(), permission: permission).write(to: file, options: .atomic) } catch { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        for (name, value) in ["Accept": "application/json", "Content-Type": "application/json", "Idempotency-Key": batch.idempotencyKey,
                              "X-FM-Offline-User": batch.owner.userId, "X-FM-Offline-Org": batch.owner.orgId,
                              "Cookie": cookie, "X-Platform-CSRF": csrf, "Origin": policy.origin.absoluteString] {
            request.setValue(value, forHTTPHeaderField: name)
        }
        let task = session.uploadTask(with: request, fromFile: file)
        task.taskDescription = batch.id
        let wait = Double(queue.nextAttemptAt - Int64(Date().timeIntervalSince1970 * 1000)) / 1000
        if wait > 1 { task.earliestBeginDate = Date().addingTimeInterval(wait) }
        sending = true; sendingBatch = batch; answer = Data()
        task.resume()
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if answer.count < OfflineUploadRules.maxBodyBytes { answer.append(data.prefix(OfflineUploadRules.maxBodyBytes - answer.count)) }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        sending = false
        if let id = task.taskDescription { try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appendingPathComponent("location-\(id).json")) }
        // After a relaunch the batch in flight is the pending one; its id must match.
        guard let batch = sendingBatch ?? queue.next(), batch.id == task.taskDescription else { flush(); return }
        sendingBatch = nil
        let body = String(decoding: answer, as: UTF8.self); answer = Data()
        guard error == nil, let response = task.response as? HTTPURLResponse else { queue.retry(server: false, connected: true, error: "network"); flush(); return }
        // A background session follows redirects by itself; an answer from anywhere else is not this batch's answer.
        if response.url?.absoluteString != task.originalRequest?.url?.absoluteString { queue.retry(server: true, connected: true, error: "redirected"); flush(); return }
        switch OfflineUploadRules.classify(status: response.statusCode, body: body) {
        case .done:
            if let answer = queue.done(batch, body: body), !answer.recording { DispatchQueue.main.async { self.apply() } }
        case .retry: queue.retry(server: true, connected: true, error: "server_\(response.statusCode)")
        case .failed: queue.fail(batch, status: response.statusCode, body: body)
        case .needsSignIn:
            let csrf = OfflineUploadRules.cookieValue(header: task.originalRequest?.value(forHTTPHeaderField: "Cookie"), name: batch.owner.csrfCookie) ?? ""
            queue.park(batch, refused: OfflineUploadRules.hash(csrf), error: response.statusCode == 409 ? "signed_in_as_someone_else" : "needs_sign_in")
            return
        }
        flush()
    }
}
