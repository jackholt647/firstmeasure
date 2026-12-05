package ai.firstmeasure.mobile;

import ai.firstmeasure.mobile.LocationQueue.Batch;
import ai.firstmeasure.mobile.LocationQueue.Owner;
import ai.firstmeasure.mobile.LocationTrackingRules.Answer;
import ai.firstmeasure.mobile.LocationTrackingRules.Fix;
import ai.firstmeasure.mobile.LocationTrackingRules.Sampling;
import ai.firstmeasure.mobile.OfflineUploadRunner.Response;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import static org.junit.Assert.*;

/** The durable location queue and its uploader (README "Location tracking"). */
public class LocationUploadTest {
    private static final String ORIGIN = "https://dev.1m8.ai";
    private static final String URL = ORIGIN + "/v1/workforce/organizations/org_1/crew/me/location-points";
    @Rule public TemporaryFolder folder = new TemporaryFolder();
    private final long[] now = {1_764_870_000_000L};
    private final boolean[] connected = {true};
    private String cookies = "fm_platform_session=s1; fm_platform_session_csrf=tok1";
    private File root;
    private LocationQueue queue;
    private FakeTransport transport;
    private LocationUploadRunner runner;
    private final List<Answer> answers = new ArrayList<>();
    private JSONObject permission;

    private static final class Sent { String url; Map<String, String> headers; JSONObject body; }
    private final class FakeTransport implements LocationUploadRunner.Transport {
        final Deque<Object> replies = new ArrayDeque<>();
        final List<Sent> sent = new ArrayList<>();
        @Override public Response post(String url, Map<String, String> headers, byte[] body) throws IOException {
            Sent s = new Sent(); s.url = url; s.headers = headers;
            try { s.body = new JSONObject(new String(body, StandardCharsets.UTF_8)); } catch (org.json.JSONException e) { throw new IOException(e); }
            sent.add(s);
            Object next = replies.isEmpty() ? reply(200, "{\"ok\":true,\"accepted\":1,\"tracking\":{\"recording\":true}}") : replies.poll();
            if (next instanceof IOException) throw (IOException) next;
            return (Response) next;
        }
    }
    private static Response reply(int status, String body) { return new Response(status, body.getBytes(StandardCharsets.UTF_8), false); }

    @Before public void open() throws Exception {
        root = folder.newFolder("location-tracking");
        transport = new FakeTransport();
        permission = new JSONObject().put("foreground", "granted").put("background", "granted").put("precise", true);
        reopen();
    }
    private void reopen() {
        queue = new LocationQueue(root, () -> now[0]);
        runner = new LocationUploadRunner(queue, ORIGIN, transport, url -> cookies, () -> connected[0],
            () -> { try { return new JSONObject().put("id", queue.deviceId()).put("platform", "android"); } catch (Exception e) { throw new RuntimeException(e); } },
            () -> permission, answers::add);
    }
    private Owner owner(String user) { return new Owner("org_1", user, URL, "fm_platform_session_csrf"); }
    private void start(String user) { queue.start("time_shift_1", owner(user), Sampling.parse(null)); }
    private void points(int count) {
        for (int i = 0; i < count; i++) { now[0] += 15_000; assertTrue(queue.add(LocationTrackingRules.point(Fix.at(now[0], 40 + i * 1e-3, -74, 8), true, 0.5, false))); }
    }

    @Test public void recordsOnlyBetweenStartAndStopAndSurvivesARestart() throws Exception {
        assertFalse("nothing before start", queue.add(new JSONObject().put("t", 1)));
        start("u1"); points(3);
        assertEquals(3, queue.queued());
        assertTrue(queue.stop("another_shift") == false && queue.wanted());
        assertTrue(queue.stop("time_shift_1"));
        assertFalse("nothing after stop", queue.add(new JSONObject().put("t", 2)));
        String device = queue.deviceId();
        Files.write(new File(root, "points.jsonl").toPath(), "{\"k\":\"cut sh".getBytes(StandardCharsets.UTF_8), java.nio.file.StandardOpenOption.APPEND);
        reopen();
        assertEquals("a line cut short by a crash is skipped", 3, queue.queued());
        assertEquals("the device id is stable", device, queue.deviceId());
        assertFalse(queue.wanted());
    }

    @Test public void sendsBatchesWithTheSessionAndIdempotencyKeyAndEmptiesTheQueue() throws Exception {
        start("u1"); points(450);
        assertFalse("everything sent", runner.run(() -> false));
        assertEquals("200 per batch by default, then the rest", 3, transport.sent.size());
        Sent first = transport.sent.get(0);
        assertEquals(URL, first.url);
        assertEquals(200, first.body.getJSONArray("points").length());
        assertEquals(50, transport.sent.get(2).body.getJSONArray("points").length());
        String id = first.body.getString("batch_id");
        assertTrue(id, id.matches("lb_[0-9a-f]{16}_1"));
        String key = first.headers.get("Idempotency-Key");
        assertTrue(key, key.matches("fmo1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"));
        assertNotEquals("each batch has its own key", key, transport.sent.get(1).headers.get("Idempotency-Key"));
        assertEquals("tok1", first.headers.get("X-Platform-CSRF"));
        assertEquals("u1", first.headers.get("X-FM-Offline-User"));
        assertEquals("org_1", first.headers.get("X-FM-Offline-Org"));
        assertEquals(ORIGIN, first.headers.get("Origin"));
        assertEquals("application/json", first.headers.get("Content-Type"));
        assertTrue(first.headers.get("Cookie").contains("fm_platform_session=s1"));
        assertEquals("android", first.body.getJSONObject("device").getString("platform"));
        assertEquals("granted", first.body.getJSONObject("permission").getString("foreground"));
        assertTrue(first.body.getJSONObject("permission").has("changed_at"));
        assertEquals(0, queue.queued());
        assertEquals(0, queue.status().getInt("queued"));
    }

    @Test public void aFailedSendRepeatsTheSameBatchIdAfterTheWait() throws Exception {
        start("u1"); points(3);
        transport.replies.add(new IOException("offline"));
        assertTrue(runner.run(() -> false));
        assertTrue("waits", runner.run(() -> false));
        assertEquals(1, transport.sent.size());
        reopen(); // and the process died meanwhile
        now[0] += 15_000;
        transport.replies.add(reply(503, "{}"));
        assertTrue(runner.run(() -> false));
        now[0] += 30_000;
        assertFalse(runner.run(() -> false));
        assertEquals(3, transport.sent.size());
        String id = transport.sent.get(0).body.getString("batch_id");
        String key = transport.sent.get(0).headers.get("Idempotency-Key");
        for (Sent s : transport.sent) {
            assertEquals("the same batch every time", id, s.body.getString("batch_id"));
            assertEquals("the same key every time, after a restart too", key, s.headers.get("Idempotency-Key"));
        }
        for (int i = 0; i < 20; i++) { transport.replies.add(reply(500, "{}")); points(1); now[0] += 3_600_000; runner.run(() -> false); }
        assertTrue("points are never given up after server errors", queue.queued() > 0);
    }

    @Test public void signInRefusalsWaitForAnotherSession() throws Exception {
        start("u1"); points(2);
        transport.replies.add(reply(409, "{\"ok\":false,\"error\":\"offline_identity_mismatch\"}"));
        assertFalse(runner.run(() -> false));
        assertEquals("signed_in_as_someone_else", queue.status().getString("lastError"));
        assertTrue(queue.status().getBoolean("waitingForSignIn"));
        assertFalse("parked", runner.run(() -> false));
        assertEquals(1, transport.sent.size());
        queue.resume(runner::session);
        assertFalse("the same session stays parked", runner.run(() -> false));
        assertEquals(1, transport.sent.size());
        cookies = "fm_platform_session=s2; fm_platform_session_csrf=tok2";
        assertTrue(queue.resume(runner::session));
        assertFalse(runner.run(() -> false));
        assertEquals(2, transport.sent.size());
        assertEquals(0, queue.queued());

        points(1);
        cookies = "other=1";
        assertFalse("no CSRF cookie: nothing is sent", runner.run(() -> false));
        assertEquals(2, transport.sent.size());
        cookies = "fm_platform_session=s3; fm_platform_session_csrf=tok3";
        queue.resume(runner::session);
        transport.replies.add(reply(401, "{}"));
        runner.run(() -> false);
        assertEquals("needs_sign_in", queue.status().getString("lastError"));
    }

    @Test public void aRefusedBatchIsSetAsideAndTheRestStillGo() throws Exception {
        start("u1"); points(3);
        transport.replies.add(reply(400, "{\"ok\":false,\"error\":\"invalid\"}"));
        assertFalse(runner.run(() -> false));
        assertEquals(1, new File(root, "failed").listFiles().length);
        points(2);
        assertFalse(runner.run(() -> false));
        assertEquals(2, transport.sent.size());
        assertEquals(0, queue.queued());
    }

    @Test public void theServerStopsRecordingWhenTheShiftIsOver() throws Exception {
        start("u1"); points(2);
        transport.replies.add(reply(200, "{\"ok\":true,\"tracking\":{\"recording\":false,\"shift\":null}}"));
        runner.run(() -> false);
        assertFalse(queue.wanted());
        assertEquals("shift_ended", queue.status().getString("lastError"));
        assertEquals(1, answers.size());
        start("u1");
        transport.replies.add(reply(200, "{\"ok\":true,\"tracking\":{\"recording\":true,\"sampling\":{\"moving_interval_s\":30}}}"));
        points(1); runner.run(() -> false);
        assertTrue(queue.wanted());
        assertEquals("the server's sampling is taken", 30, queue.sampling().movingIntervalS);
    }

    @Test public void aPermissionChangeIsSentWithoutPoints() throws Exception {
        start("u1");
        runner.run(() -> false);
        assertEquals("the first permission state is reported", 1, transport.sent.size());
        assertEquals(0, transport.sent.get(0).body.getJSONArray("points").length());
        runner.run(() -> false);
        assertEquals("unchanged: nothing more", 1, transport.sent.size());
        permission = new JSONObject(permission.toString()).put("background", "denied");
        now[0] += 1000;
        runner.run(() -> false);
        assertEquals(2, transport.sent.size());
        JSONObject sent = transport.sent.get(1).body.getJSONObject("permission");
        assertEquals("denied", sent.getString("background"));
        assertEquals(now[0], sent.getLong("changed_at"));
        queue.confirm();
        runner.run(() -> false);
        assertEquals("a restart asks the server whether the shift is open", 3, transport.sent.size());
    }

    @Test public void pointsOfOnePersonAreNeverSentAsAnother() throws Exception {
        start("u1"); points(2);
        start("u2"); points(3);
        cookies = "fm_platform_session=s1; fm_platform_session_csrf=tok1";
        runner.run(() -> false);
        assertEquals(2, transport.sent.size());
        assertEquals("u1", transport.sent.get(0).headers.get("X-FM-Offline-User"));
        assertEquals(2, transport.sent.get(0).body.getJSONArray("points").length());
        assertEquals("u2", transport.sent.get(1).headers.get("X-FM-Offline-User"));
        assertEquals(3, transport.sent.get(1).body.getJSONArray("points").length());
    }

    @Test public void unconfirmedShiftsExpire() {
        start("u1");
        now[0] += LocationTrackingRules.UNCONFIRMED_LIMIT_MS - 1000;
        assertFalse(queue.expired());
        now[0] += 2000;
        assertTrue(queue.expired());
    }

    @Test public void startRefusesAnotherOriginOrRoute() throws Exception {
        OriginPolicy policy = new OriginPolicy(ORIGIN);
        JSONObject ok = new JSONObject().put("orgId", "org_1").put("userId", "u1").put("uploadUrl", URL).put("csrfCookie", "fm_platform_session_csrf");
        assertEquals("u1", LocationQueue.owner(ok, policy).userId);
        for (String url : new String[]{"https://evil.test/v1/x/location-points", ORIGIN + "/v1/files/upload", ORIGIN + "/portal/location-points", ORIGIN + "/v1/a/%2e%2e/location-points"}) {
            try { LocationQueue.owner(new JSONObject(ok.toString()).put("uploadUrl", url), policy); fail(url); }
            catch (OfflineUploadRules.Rejected e) { assertEquals("untrusted_url", e.code); }
        }
        try { LocationQueue.owner(new JSONObject(ok.toString()).put("userId", "a b"), policy); fail(); }
        catch (OfflineUploadRules.Rejected e) { assertEquals("invalid_request", e.code); }
    }
}
