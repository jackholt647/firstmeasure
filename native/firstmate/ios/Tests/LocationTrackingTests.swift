import XCTest
@testable import FirstMate

/// The same cases as LocationTrackingRulesTest.java and LocationUploadTest.java (README "Location tracking").
final class LocationTrackingTests: XCTestCase {
    private let lat = 40.0, lng = -74.0
    private func north(_ meters: Double) -> Double { lat + meters / 111_195.0 }
    private var root: URL!
    private var now: Int64 = 1_764_870_000_000

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("location-\(UUID().uuidString)", isDirectory: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }
    private func queue() -> LocationQueue { LocationQueue(root: root, clock: { [unowned self] in self.now }) }
    private let url = "https://dev.1m8.ai/v1/workforce/organizations/org_1/crew/me/location-points"
    private func owner(_ user: String) -> LocationQueue.Owner { .init(orgId: "org_1", userId: user, uploadUrl: url, csrfCookie: "fm_platform_session_csrf") }
    private func add(_ q: LocationQueue, _ count: Int) {
        for i in 0..<count {
            now += 15_000
            XCTAssertTrue(q.add(LocationTrackingRules.point(.init(t: now, lat: 40 + Double(i) * 1e-3, lng: -74, acc: 8), moving: true, battery: 0.5, charging: false)))
        }
    }

    func testSamplingIsClamped() {
        let s = LocationTrackingRules.Sampling.parse(["moving_interval_s": 0, "still_interval_s": 999_999, "batch_max_points": 5000])
        XCTAssertEqual(s.movingIntervalS, 5); XCTAssertEqual(s.stillIntervalS, 1800); XCTAssertEqual(s.batchMaxPoints, 500)
        XCTAssertEqual(LocationTrackingRules.Sampling.parse(nil), .defaults)
        XCTAssertEqual(LocationTrackingRules.Sampling.parse(s.json), s)
    }

    func testKeepAndMotion() {
        let s = LocationTrackingRules.Sampling.defaults
        let first = LocationTrackingRules.Fix(t: 1_000_000, lat: lat, lng: lng, acc: 8)
        XCTAssertTrue(LocationTrackingRules.keep(first, after: nil, sampling: s))
        XCTAssertFalse(LocationTrackingRules.keep(.init(t: 1_015_000, lat: north(10), lng: lng, acc: 8), after: first, sampling: s))
        XCTAssertTrue(LocationTrackingRules.keep(.init(t: 1_015_000, lat: north(30), lng: lng, acc: 8), after: first, sampling: s))
        XCTAssertTrue(LocationTrackingRules.keep(.init(t: 1_300_000, lat: north(2), lng: lng, acc: 8), after: first, sampling: s))
        XCTAssertFalse(LocationTrackingRules.keep(.init(t: 1_000_000, lat: lat, lng: lng, acc: 150), after: nil, sampling: s))
        var m = LocationTrackingRules.Motion()
        var t: Int64 = 1
        XCTAssertFalse(m.sample(.init(t: t, lat: lat, lng: lng, acc: 10)))
        for i in 1...11 { t += 15_000; XCTAssertFalse(m.sample(.init(t: t, lat: north(Double(i % 2) * 12), lng: lng, acc: 10))) }
        t += 15_000
        XCTAssertTrue(m.sample(.init(t: t, lat: lat, lng: lng, acc: 10)))
        XCTAssertFalse(m.moving)
        t += 300_000
        XCTAssertTrue(m.sample(.init(t: t, lat: north(80), lng: lng, acc: 10)))
        XCTAssertTrue(m.moving)
    }

    func testBatchesKeepTheirIdUntilAnsweredAndNeverMixPeople() throws {
        let q = queue()
        XCTAssertFalse(q.add(["t": 1]), "nothing before start")
        q.start(shiftId: "time_shift_1", owner: owner("u1"), sampling: .defaults)
        add(q, 250)
        q.start(shiftId: "time_shift_1", owner: owner("u2"), sampling: .defaults)
        add(q, 3)
        let first = try XCTUnwrap(q.next())
        XCTAssertEqual(first.points.count, 200); XCTAssertEqual(first.owner.userId, "u1")
        XCTAssertEqual(queue().next()?.id, first.id, "a relaunch sends the same batch again")
        XCTAssertEqual(queue().next()?.idempotencyKey, first.idempotencyKey, "with the same key")
        XCTAssertTrue(first.idempotencyKey.hasPrefix("fmo1-"))
        q.retry(server: true, connected: true, error: "server_503")
        XCTAssertFalse(q.due)
        now += 30_000
        XCTAssertTrue(q.due)
        XCTAssertNotNil(q.done(first, body: "{\"ok\":true,\"tracking\":{\"recording\":true}}"))
        let second = try XCTUnwrap(q.next())
        XCTAssertEqual(second.points.count, 50); XCTAssertEqual(second.owner.userId, "u1")
        q.done(second, body: "{}")
        let third = try XCTUnwrap(q.next())
        XCTAssertEqual(third.owner.userId, "u2"); XCTAssertEqual(third.points.count, 3)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: q.body(third, device: ["platform": "ios"], permission: nil)) as? [String: Any])
        XCTAssertEqual(body["batch_id"] as? String, third.id)
        q.done(third, body: "{\"ok\":true,\"tracking\":{\"recording\":false}}")
        XCTAssertFalse(q.wanted, "the server ended the shift")
        XCTAssertEqual(q.queued, 0)
    }

    func testSignInAndPermission() throws {
        let q = queue()
        q.start(shiftId: "s", owner: owner("u1"), sampling: .defaults)
        XCTAssertTrue(q.permission(["foreground": "granted", "background": "denied"]))
        XCTAssertFalse(q.permission(["foreground": "granted", "background": "denied"]))
        let empty = try XCTUnwrap(q.next(), "a permission change is sent without points")
        XCTAssertTrue(empty.points.isEmpty); XCTAssertTrue(empty.permission)
        q.park(empty, refused: OfflineUploadRules.hash("tok1"), error: "needs_sign_in")
        XCTAssertTrue(q.parked(empty))
        XCTAssertFalse(q.resume { _ in OfflineUploadRules.hash("tok1") })
        XCTAssertTrue(q.resume { _ in OfflineUploadRules.hash("tok2") })
        XCTAssertFalse(q.parked(empty))
    }

    func testStartRefusesAnotherOrigin() {
        let policy = OriginPolicy("https://dev.1m8.ai")
        let ok: [String: Any] = ["orgId": "org_1", "userId": "u1", "uploadUrl": url, "csrfCookie": "fm_platform_session_csrf"]
        XCTAssertEqual(try LocationQueue.owner(ok, policy: policy).userId, "u1")
        for bad in ["https://evil.test/v1/x/location-points", "https://dev.1m8.ai/v1/files/upload"] {
            var payload = ok; payload["uploadUrl"] = bad
            XCTAssertThrowsError(try LocationQueue.owner(payload, policy: policy))
        }
    }
}
