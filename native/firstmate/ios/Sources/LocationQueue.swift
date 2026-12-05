import Foundation

/// The durable side of location tracking (native/firstmate/README.md, "Location tracking"), the same files and rules as
/// `LocationQueue.java`: `state.json` (what to record, replaced in one step), `points.jsonl` (one line per point not yet
/// in a batch; a line cut short is skipped), `pending.json` (the batch being sent, resent under the same `batch_id`
/// until answered) and `failed/` (batches refused outright, kept 30 days). Each point is stored with its owner's key, so
/// points recorded for one person are never sent while another is recording.
/// Not thread-safe: `LocationTracker` calls it on its own serial queue. No UIKit or CoreLocation, so unit tests cover it.
final class LocationQueue {
    static let failedTTL: Int64 = 30 * OfflineUploadRules.day

    struct Owner: Equatable {
        let orgId: String, userId: String, uploadUrl: String, csrfCookie: String
        var key: String { String(OfflineUploadRules.hash(orgId + "\n" + userId + "\n" + uploadUrl).prefix(16)) }
        var json: [String: Any] { ["orgId": orgId, "userId": userId, "uploadUrl": uploadUrl, "csrfCookie": csrfCookie] }
        static func parse(_ value: Any?) -> Owner? {
            guard let o = value as? [String: Any], let org = o["orgId"] as? String, let user = o["userId"] as? String,
                  let url = o["uploadUrl"] as? String, let csrf = o["csrfCookie"] as? String else { return nil }
            return Owner(orgId: org, userId: user, uploadUrl: url, csrfCookie: csrf)
        }
    }
    /// `id` is the body's `batch_id`; `idempotencyKey` (`fmo1-<uuid>`) is the header, the same on every retry.
    struct Batch { let id: String; let idempotencyKey: String; let owner: Owner; let points: [[String: Any]]; let permission: Bool }
    static func idempotencyKey() -> String { "fmo1-\(UUID().uuidString.lowercased())" }

    private let root: URL, stateFile: URL, pointsFile: URL, pendingFile: URL, failedDir: URL
    private let clock: () -> Int64
    private var state: [String: Any] = [:]
    private var queuedLines = -1

    init(root: URL, clock: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) {
        self.root = root; self.clock = clock
        stateFile = root.appendingPathComponent("state.json"); pointsFile = root.appendingPathComponent("points.jsonl")
        pendingFile = root.appendingPathComponent("pending.json"); failedDir = root.appendingPathComponent("failed", isDirectory: true)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        if let data = try? Data(contentsOf: stateFile) {
            if let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] { state = object }
            else { try? FileManager.default.moveItem(at: stateFile, to: root.appendingPathComponent("state.unreadable-\(clock()).json")) }
        }
        if state["deviceId"] as? String == nil {
            var bytes = [UInt8](repeating: 0, count: 8)
            _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
            state["deviceId"] = bytes.map { String(format: "%02x", $0) }.joined()
            save()
        }
    }

    // MARK: State

    private func save() {
        guard let data = try? JSONSerialization.data(withJSONObject: state) else { return }
        try? data.write(to: stateFile, options: .atomic)
    }
    var deviceId: String { state["deviceId"] as? String ?? "" }
    var wanted: Bool { state["wanted"] as? Bool ?? false }
    var shiftId: String? { state["shiftId"] as? String }
    var owner: Owner? { Owner.parse(state["owner"]) }
    var sampling: LocationTrackingRules.Sampling { LocationTrackingRules.Sampling.parse(state["sampling"]) }
    private func int64(_ key: String) -> Int64 { (state[key] as? NSNumber)?.int64Value ?? 0 }

    /// `locationTracking.start`.
    func start(shiftId: String, owner: Owner, sampling: LocationTrackingRules.Sampling) {
        let now = clock()
        if !wanted || self.shiftId != shiftId { state["startedAt"] = now }
        state["wanted"] = true; state["shiftId"] = shiftId; state["owner"] = owner.json; state["sampling"] = sampling.json
        state["confirmedAt"] = now; state["lastError"] = NSNull()
        var owners = state["owners"] as? [String: Any] ?? [:]
        owners[owner.key] = owner.json
        state["owners"] = owners
        save()
    }
    /// `locationTracking.stop`: stops when no shift is named or it is the one recording.
    @discardableResult func stop(shiftId: String?) -> Bool {
        guard wanted else { return false }
        if let shiftId, !shiftId.isEmpty, shiftId != self.shiftId { return false }
        state["wanted"] = false; state["stoppedAt"] = clock(); save()
        return true
    }
    /// The server has not confirmed the shift for 20 hours: recording stops.
    var expired: Bool { wanted && clock() - int64("confirmedAt") > LocationTrackingRules.unconfirmedLimitMs }
    func error(_ code: String?) { state["lastError"] = code ?? NSNull(); save() }

    /// The permission state now; true when it differs from the last one recorded (ignoring `changed_at`).
    @discardableResult func permission(_ current: [String: Any]) -> Bool {
        let key = Self.comparable(current)
        guard key != state["permissionKey"] as? String else { return false }
        var stored = current; stored["changed_at"] = clock()
        state["permission"] = stored; state["permissionKey"] = key; state["permissionDirty"] = true
        save()
        return true
    }
    /// Sends the permission state even unchanged: the answer says whether the shift is still open (after a relaunch).
    func confirm() { guard wanted else { return }; state["permissionDirty"] = true; save() }
    private static func comparable(_ value: [String: Any]) -> String {
        var copy = value; copy.removeValue(forKey: "changed_at")
        guard let data = try? JSONSerialization.data(withJSONObject: copy, options: [.sortedKeys]) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: Points

    /// Appends one point for the current owner. False when not recording or the queue is full.
    @discardableResult func add(_ point: [String: Any]) -> Bool {
        guard wanted, let owner else { return false }
        if queued >= LocationTrackingRules.maxQueuedPoints { error("queue_full"); return false }
        guard let data = try? JSONSerialization.data(withJSONObject: ["k": owner.key, "p": point]) else { return false }
        var line = data; line.append(0x0A)
        if let handle = try? FileHandle(forWritingTo: pointsFile) {
            defer { try? handle.close() }
            handle.seekToEndOfFile(); handle.write(line)
        } else {
            do { try line.write(to: pointsFile) } catch { return false }
        }
        queuedLines += 1 // `queued` above counted the file already.
        state["lastFixAt"] = point["t"]; save()
        return true
    }
    var queued: Int {
        if queuedLines < 0 { queuedLines = lines().count }
        return queuedLines + ((pending()?["points"] as? [Any])?.count ?? 0)
    }
    private func lines() -> [[String: Any]] {
        guard let data = try? Data(contentsOf: pointsFile) else { return [] }
        return data.split(separator: 0x0A).compactMap { line in
            guard let object = (try? JSONSerialization.jsonObject(with: Data(line))) as? [String: Any], object["p"] is [String: Any], object["k"] is String else { return nil }
            return object
        }
    }
    private func pending() -> [String: Any]? {
        guard let data = try? Data(contentsOf: pendingFile) else { return nil }
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { try? FileManager.default.removeItem(at: pendingFile); return nil }
        return object
    }
    private func rewrite(_ rest: ArraySlice<[String: Any]>) {
        var out = Data()
        for line in rest { if let data = try? JSONSerialization.data(withJSONObject: line) { out.append(data); out.append(0x0A) } }
        try? out.write(to: pointsFile, options: .atomic)
        queuedLines = rest.count
    }

    // MARK: Batches

    /// The batch to send next: the one being sent, the oldest points of one owner, or none when only the permission changed.
    func next() -> Batch? {
        let owners = state["owners"] as? [String: Any] ?? [:]
        if let pending = pending() {
            if let id = pending["id"] as? String, let key = pending["key"] as? String, let owner = Owner.parse(owners[key]) {
                var idempotencyKey = pending["idempotencyKey"] as? String ?? ""
                if !idempotencyKey.hasPrefix("fmo1-") { // Saved before keys were stored: give it one now and keep it.
                    idempotencyKey = Self.idempotencyKey()
                    var updated = pending; updated["idempotencyKey"] = idempotencyKey
                    if let data = try? JSONSerialization.data(withJSONObject: updated) { try? data.write(to: pendingFile, options: .atomic) }
                }
                return Batch(id: id, idempotencyKey: idempotencyKey, owner: owner, points: pending["points"] as? [[String: Any]] ?? [], permission: pending["permission"] as? Bool ?? false)
            }
            try? FileManager.default.removeItem(at: pendingFile)
        }
        let all = lines()
        let dirty = state["permissionDirty"] as? Bool ?? false
        if all.isEmpty && !dirty { return nil }
        guard let key = all.first?["k"] as? String ?? owner?.key, let batchOwner = Owner.parse(owners[key]) else {
            if !all.isEmpty { rewrite(all.dropFirst()); return next() }
            return nil
        }
        let max = sampling.batchMaxPoints
        var points: [[String: Any]] = [], bytes = 0
        for line in all {
            guard line["k"] as? String == key, points.count < max, let p = line["p"] as? [String: Any] else { break }
            let size = (try? JSONSerialization.data(withJSONObject: p).count) ?? 200
            if !points.isEmpty && bytes + size > 200 * 1024 { break }
            points.append(p); bytes += size
        }
        let seq = int64("seq") + 1
        let id = "lb_\(deviceId)_\(seq)"
        state["seq"] = seq
        let carries = dirty && owner?.key == key
        let idempotencyKey = Self.idempotencyKey()
        let batch: [String: Any] = ["id": id, "idempotencyKey": idempotencyKey, "key": key, "points": points, "permission": carries, "createdAt": clock()]
        guard let data = try? JSONSerialization.data(withJSONObject: batch), (try? data.write(to: pendingFile, options: .atomic)) != nil else { return nil }
        save()
        rewrite(all.dropFirst(points.count))
        return Batch(id: id, idempotencyKey: idempotencyKey, owner: batchOwner, points: points, permission: carries)
    }

    /// The request body of a batch (the contract's `POST …/location-points`).
    func body(_ batch: Batch, device: [String: Any], permission now: [String: Any]?) -> Data {
        var permission = now ?? state["permission"] as? [String: Any]
        if let stored = state["permission"] as? [String: Any], let current = permission, Self.comparable(stored) == Self.comparable(current) { permission = stored }
        var body: [String: Any] = ["batch_id": batch.id, "device": device, "points": batch.points]
        if let permission { body["permission"] = permission }
        return (try? JSONSerialization.data(withJSONObject: body)) ?? Data()
    }

    func parked(_ batch: Batch) -> Bool { (state["refused"] as? [String: Any])?[batch.owner.key] != nil }
    var due: Bool { int64("nextAttemptAt") <= clock() }
    var nextAttemptAt: Int64 { int64("nextAttemptAt") }

    /// 2xx: the points arrived. Answers the server's wish for this phone.
    @discardableResult func done(_ batch: Batch, body: String) -> LocationTrackingRules.Answer? {
        try? FileManager.default.removeItem(at: pendingFile)
        let answer = LocationTrackingRules.Answer.parse(body)
        let now = clock()
        state["lastUploadAt"] = now; state["serverFailures"] = 0; state["networkFailures"] = 0; state["nextAttemptAt"] = 0; state["lastError"] = NSNull()
        if batch.permission { state["permissionDirty"] = false }
        if let answer, owner?.key == batch.owner.key, wanted {
            if answer.recording {
                state["confirmedAt"] = now
                if let sampling = answer.sampling { state["sampling"] = sampling.json }
                if let shift = answer.shiftId, !shift.isEmpty { state["shiftId"] = shift }
            } else { state["wanted"] = false; state["stoppedAt"] = now; state["lastError"] = "shift_ended" }
        }
        save()
        return answer
    }
    /// The server or the network asked for a later attempt; points are never given up.
    func retry(server: Bool, connected: Bool, error: String) {
        let counter = server ? "serverFailures" : "networkFailures"
        let count = Int(int64(counter)) + (server || connected ? 1 : 0)
        state[counter] = count
        state["nextAttemptAt"] = clock() + OfflineUploadRules.retryDelay(server: server, consecutive: max(1, count))
        state["lastError"] = error
        save()
    }
    /// 401, a refused CSRF token or another person signed in: wait until the session is another one.
    func park(_ batch: Batch, refused: String, error: String) {
        var map = state["refused"] as? [String: Any] ?? [:]
        map[batch.owner.key] = refused
        state["refused"] = map; state["lastError"] = error
        save()
    }
    /// Any other 4xx: set aside (kept 30 days) so the points after it still go.
    func fail(_ batch: Batch, status: Int, body: String) {
        try? FileManager.default.createDirectory(at: failedDir, withIntermediateDirectories: true)
        if var pending = pending() {
            pending["status"] = status; pending["answer"] = body
            if let data = try? JSONSerialization.data(withJSONObject: pending) { try? data.write(to: failedDir.appendingPathComponent(batch.id + ".json"), options: .atomic) }
        }
        try? FileManager.default.removeItem(at: pendingFile)
        if batch.permission { state["permissionDirty"] = false }
        error("rejected_\(status)")
    }
    /// Owners whose refused session is now another one may send again.
    @discardableResult func resume(_ session: (Owner) -> String?) -> Bool {
        guard var refused = state["refused"] as? [String: Any], !refused.isEmpty else { return false }
        let owners = state["owners"] as? [String: Any] ?? [:]
        var changed = false
        for (key, value) in refused {
            let owner = Owner.parse(owners[key])
            let now = owner.flatMap(session)
            if owner == nil || (now != nil && now != value as? String) { refused.removeValue(forKey: key); changed = true }
        }
        if changed { state["refused"] = refused; state["nextAttemptAt"] = 0; save() }
        return changed
    }
    var waiting: Bool { FileManager.default.fileExists(atPath: pendingFile.path) || queued > 0 || (state["permissionDirty"] as? Bool ?? false) }
    func prune() {
        let files = (try? FileManager.default.contentsOfDirectory(at: failedDir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let limit = Date(timeIntervalSince1970: Double(clock() - Self.failedTTL) / 1000)
        for file in files where ((try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantFuture) < limit {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// `locationTracking.status`, without what only the device can say.
    var status: [String: Any] {
        func nullable(_ key: String) -> Any { let v = int64(key); return v > 0 ? v : NSNull() }
        return ["wanted": wanted, "shiftId": shiftId ?? NSNull(), "queued": queued, "lastFixAt": nullable("lastFixAt"),
                "lastUploadAt": nullable("lastUploadAt"), "lastError": state["lastError"] as? String ?? NSNull(),
                "waitingForSignIn": !((state["refused"] as? [String: Any]) ?? [:]).isEmpty, "sampling": sampling.json]
    }

    /// Validates `locationTracking.start`'s payload against the portal origin.
    static func owner(_ payload: [String: Any], policy: OriginPolicy) throws -> Owner {
        let org = try OfflineUploadRules.id(payload["orgId"]), user = try OfflineUploadRules.id(payload["userId"])
        let url = try OfflineUploadRules.uploadURL(payload["uploadUrl"], policy: policy)
        guard url.path.hasSuffix("/location-points") else { throw OfflineUploadRejected("untrusted_url") }
        return Owner(orgId: org, userId: user, uploadUrl: url.absoluteString, csrfCookie: try OfflineUploadRules.csrfCookie(payload["csrfCookie"]))
    }
}
