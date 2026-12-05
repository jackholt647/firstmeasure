package ai.firstmeasure.mobile;

import ai.firstmeasure.mobile.LocationQueue.Batch;
import ai.firstmeasure.mobile.LocationTrackingRules.Answer;
import ai.firstmeasure.mobile.OfflineUploadRules.Outcome;
import ai.firstmeasure.mobile.OfflineUploadRunner.Response;
import org.json.JSONObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Sends waiting location batches, oldest first, with the offline uploader's session and answer rules
 * (native/firstmate/README.md, "What the uploader does"): cookies and the CSRF token are read fresh for every
 * attempt, 401 / csrf_required / offline_identity_mismatch wait for a sign-in, 5xx and friends back off. One
 * difference: points are never given up after repeated server errors; they wait, backing off to an hour.
 * No Android types, so JVM tests cover it.
 */
final class LocationUploadRunner {
    interface Transport { Response post(String url, Map<String, String> headers, byte[] body) throws IOException; }

    private final LocationQueue queue;
    private final OriginPolicy policy;
    private final String origin;
    private final Transport transport;
    private final OfflineUploadRunner.Cookies cookies;
    private final BooleanSupplier connected;
    private final Supplier<JSONObject> device, permission;
    private final Consumer<Answer> answered;

    LocationUploadRunner(LocationQueue queue, String origin, Transport transport, OfflineUploadRunner.Cookies cookies, BooleanSupplier connected,
                         Supplier<JSONObject> device, Supplier<JSONObject> permission, Consumer<Answer> answered) {
        this.queue = queue; this.origin = origin; policy = new OriginPolicy(origin); this.transport = transport; this.cookies = cookies;
        this.connected = connected; this.device = device; this.permission = permission; this.answered = answered;
    }

    /** Answers true when something still waits for a later attempt (not for a sign-in). */
    boolean run(BooleanSupplier stopped) {
        JSONObject now = permission.get();
        if (now != null) queue.permission(now);
        while (!stopped.getAsBoolean()) {
            if (!queue.waiting()) return false;
            if (!queue.due()) return true;
            Batch batch = queue.next();
            if (batch == null) return false;
            if (queue.parked(batch)) return false;
            String url;
            try { url = OfflineUploadRules.uploadUrl(policy, batch.owner.uploadUrl); }
            catch (OfflineUploadRules.Rejected e) { queue.fail(batch, 0, "untrusted_url"); continue; }
            String header = cookies.header(url), csrf = OfflineUploadRules.cookieValue(header, batch.owner.csrfCookie);
            if (csrf == null || csrf.isEmpty()) { queue.park(batch, "", "needs_sign_in"); return false; }
            byte[] body = queue.body(batch, device.get(), now).getBytes(StandardCharsets.UTF_8);
            Response response;
            try { response = transport.post(url, headers(batch, header, csrf), body); }
            catch (IOException e) { queue.retry(false, connected.getAsBoolean(), "network"); return true; }
            String text = response.body == null ? "" : new String(response.body, StandardCharsets.UTF_8);
            Outcome outcome = OfflineUploadRules.classify(response.status, text);
            if (outcome == Outcome.DONE) {
                Answer answer = queue.done(batch, text);
                if (answer != null) answered.accept(answer);
            } else if (outcome == Outcome.RETRY) { queue.retry(true, true, "server_" + response.status); return true; }
            else if (outcome == Outcome.FAILED) queue.fail(batch, response.status, text);
            else { queue.park(batch, OfflineUploadRules.hash(csrf), response.status == 409 ? "signed_in_as_someone_else" : "needs_sign_in"); return false; }
        }
        return queue.waiting();
    }

    Map<String, String> headers(Batch batch, String cookieHeader, String csrf) {
        Map<String, String> out = new LinkedHashMap<>();
        out.put("Accept", "application/json");
        out.put("Content-Type", "application/json");
        out.put("Idempotency-Key", batch.idempotencyKey);
        out.put("X-FM-Offline-User", batch.owner.userId);
        out.put("X-FM-Offline-Org", batch.owner.orgId);
        out.put("Cookie", cookieHeader);
        out.put("X-Platform-CSRF", csrf);
        out.put("Origin", origin);
        return out;
    }

    /** The hash `LocationQueue.resume` compares: of the CSRF token the WebView holds now for an owner's URL. */
    String session(LocationQueue.Owner owner) {
        String csrf = OfflineUploadRules.cookieValue(cookies.header(owner.uploadUrl), owner.csrfCookie);
        return csrf == null || csrf.isEmpty() ? null : OfflineUploadRules.hash(csrf);
    }
}
