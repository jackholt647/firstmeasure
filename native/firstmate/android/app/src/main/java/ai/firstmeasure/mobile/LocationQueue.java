package ai.firstmeasure.mobile;

import ai.firstmeasure.mobile.LocationTrackingRules.Answer;
import ai.firstmeasure.mobile.LocationTrackingRules.Sampling;
import ai.firstmeasure.mobile.OfflineUploadRules.Rejected;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;
import java.util.function.LongSupplier;

/**
 * The durable side of location tracking: what to record (the shift, its owner and sampling) and the points
 * waiting to be sent, in private app storage (native/firstmate/README.md, "Location tracking").
 *
 * <ul>
 *   <li>{@code state.json}: the recording state, replaced in one step on every change.</li>
 *   <li>{@code points.jsonl}: one line per point not yet in a batch, appended as fixes arrive. A line cut short by
 *   process death is skipped when read.</li>
 *   <li>{@code pending.json}: the batch being sent. It is written before its points leave {@code points.jsonl} and
 *   sent again, under the same {@code batch_id}, until the server answers it. A crash between the two writes sends
 *   some points twice; the server ignores a repeated (person, device, time).</li>
 *   <li>{@code failed/}: batches the server refused outright (a 4xx other than sign-in), kept 30 days.</li>
 * </ul>
 *
 * Each point is stored with the key of its owner (organization, person and upload URL as they were when it was
 * recorded), so points recorded for one person are never sent while another is recording. No Android types.
 */
final class LocationQueue {
    static final long FAILED_TTL = 30 * OfflineUploadRules.DAY;

    /** What `start` gives: who records and where the points go. */
    static final class Owner {
        final String key, orgId, userId, uploadUrl, csrfCookie;
        Owner(String orgId, String userId, String uploadUrl, String csrfCookie) {
            this.orgId = orgId; this.userId = userId; this.uploadUrl = uploadUrl; this.csrfCookie = csrfCookie;
            key = OfflineUploadRules.hash(orgId + "\n" + userId + "\n" + uploadUrl).substring(0, 16);
        }
        JSONObject json() throws Exception {
            return new JSONObject().put("orgId", orgId).put("userId", userId).put("uploadUrl", uploadUrl).put("csrfCookie", csrfCookie);
        }
        static Owner parse(JSONObject o) { return o == null ? null : new Owner(o.optString("orgId"), o.optString("userId"), o.optString("uploadUrl"), o.optString("csrfCookie")); }
    }

    /** A batch to send: its id, owner and points. The device and permission are added at send time. */
    static final class Batch {
        /** {@code id} is the body's {@code batch_id}; {@code idempotencyKey} ({@code fmo1-<uuid>}) is the header, the same on every retry. */
        final String id, idempotencyKey; final Owner owner; final JSONArray points; final boolean permission;
        Batch(String id, String idempotencyKey, Owner owner, JSONArray points, boolean permission) { this.id = id; this.idempotencyKey = idempotencyKey; this.owner = owner; this.points = points; this.permission = permission; }
    }
    static String idempotencyKey() { return "fmo1-" + UUID.randomUUID(); }
    private static String idempotencyKey(JSONObject pending, File file) throws Exception {
        String key = pending.optString("idempotencyKey");
        if (key.startsWith("fmo1-")) return key;
        key = idempotencyKey(); // A batch saved before keys were stored: give it one now and keep it.
        pending.put("idempotencyKey", key);
        OfflineUploadStore.writeAtomically(file, pending.toString());
        return key;
    }

    private final File root, stateFile, pointsFile, pendingFile, failedDir;
    private final LongSupplier clock;
    private JSONObject state;
    private int queued = -1;

    LocationQueue(File root, LongSupplier clock) {
        this.root = root; this.clock = clock;
        stateFile = new File(root, "state.json"); pointsFile = new File(root, "points.jsonl");
        pendingFile = new File(root, "pending.json"); failedDir = new File(root, "failed");
    }

    // ---- state ----

    private synchronized JSONObject state() {
        if (state != null) return state;
        root.mkdirs();
        try { state = stateFile.isFile() ? new JSONObject(read(stateFile)) : new JSONObject(); }
        catch (Exception e) { stateFile.renameTo(new File(root, "state.unreadable-" + clock.getAsLong() + ".json")); state = new JSONObject(); }
        try {
            if (!state.has("deviceId")) {
                byte[] bytes = new byte[8]; new SecureRandom().nextBytes(bytes);
                StringBuilder id = new StringBuilder();
                for (byte b : bytes) id.append(String.format(Locale.ROOT, "%02x", b & 255));
                state.put("deviceId", id.toString());
                save();
            }
        } catch (Exception e) { throw new IllegalStateException(e); }
        return state;
    }
    private void save() {
        try { OfflineUploadStore.writeAtomically(stateFile, state.toString()); }
        catch (IOException e) { throw new IllegalStateException(e); }
    }
    synchronized String deviceId() { return state().optString("deviceId"); }
    /** Recording was asked for and not stopped (by the page, the server, or the time limit). */
    synchronized boolean wanted() { return state().optBoolean("wanted"); }
    synchronized String shiftId() { return state().optString("shiftId", null); }
    synchronized Owner owner() { return Owner.parse(state().optJSONObject("owner")); }
    synchronized Sampling sampling() { return Sampling.parse(state().optJSONObject("sampling")); }
    synchronized long lastFixAt() { return state().optLong("lastFixAt"); }

    /** `locationTracking.start`. Answers true when anything changed. */
    synchronized boolean start(String shiftId, Owner owner, Sampling sampling) {
        JSONObject s = state();
        Owner before = owner();
        boolean changed = !s.optBoolean("wanted") || !shiftId.equals(s.optString("shiftId")) || before == null || !before.key.equals(owner.key)
            || !before.csrfCookie.equals(owner.csrfCookie) || !sampling.equals(sampling());
        try {
            long now = clock.getAsLong();
            if (!s.optBoolean("wanted") || !shiftId.equals(s.optString("shiftId"))) s.put("startedAt", now);
            s.put("wanted", true).put("shiftId", shiftId).put("owner", owner.json()).put("sampling", sampling.json()).put("confirmedAt", now);
            JSONObject owners = s.optJSONObject("owners");
            if (owners == null) s.put("owners", owners = new JSONObject());
            owners.put(owner.key, owner.json());
            s.put("lastError", JSONObject.NULL);
        } catch (Exception e) { throw new IllegalStateException(e); }
        save();
        return changed;
    }
    /** `locationTracking.stop`: stops when no shift is named or it is the one recording. */
    synchronized boolean stop(String shiftId) {
        JSONObject s = state();
        if (!s.optBoolean("wanted")) return false;
        if (shiftId != null && !shiftId.isEmpty() && !shiftId.equals(s.optString("shiftId"))) return false;
        try { s.put("wanted", false).put("stoppedAt", clock.getAsLong()); } catch (Exception e) { throw new IllegalStateException(e); }
        save();
        return true;
    }
    /** The server has not confirmed the shift for 20 hours: a shift that long was not closed, so recording stops. */
    synchronized boolean expired() {
        JSONObject s = state();
        return s.optBoolean("wanted") && clock.getAsLong() - s.optLong("confirmedAt") > LocationTrackingRules.UNCONFIRMED_LIMIT_MS;
    }
    synchronized void error(String code) {
        try { state().put("lastError", code == null ? JSONObject.NULL : code); } catch (Exception e) { throw new IllegalStateException(e); }
        save();
    }

    /**
     * The permission state now. Answers true when it differs from the last one recorded (ignoring `changed_at`):
     * then a batch carries it even without points.
     */
    synchronized boolean permission(JSONObject current) {
        JSONObject s = state();
        String text = comparable(current), before = s.optString("permissionKey", "");
        if (text.equals(before)) return false;
        try {
            JSONObject stored = new JSONObject(current.toString()).put("changed_at", clock.getAsLong());
            s.put("permission", stored).put("permissionKey", text).put("permissionDirty", true);
        } catch (Exception e) { throw new IllegalStateException(e); }
        save();
        return true;
    }
    /** Sends the permission state even unchanged: the answer says whether the shift is still open (after a restart). */
    synchronized void confirm() {
        if (!wanted()) return;
        try { state().put("permissionDirty", true); } catch (Exception e) { throw new IllegalStateException(e); }
        save();
    }
    synchronized JSONObject lastPermission() { return state().optJSONObject("permission"); }
    private static String comparable(JSONObject value) {
        TreeMap<String, Object> sorted = new TreeMap<>();
        for (Iterator<String> keys = value.keys(); keys.hasNext();) { String k = keys.next(); if (!k.equals("changed_at")) sorted.put(k, value.opt(k)); }
        return sorted.toString();
    }

    // ---- points ----

    /** Appends one point for the current owner. Answers false when not recording or the queue is full. */
    synchronized boolean add(JSONObject point) {
        Owner owner = owner();
        if (!wanted() || owner == null) return false;
        if (queued() >= LocationTrackingRules.MAX_QUEUED_POINTS) { error("queue_full"); return false; }
        try (Writer out = new OutputStreamWriter(new FileOutputStream(pointsFile, true), StandardCharsets.UTF_8)) {
            out.write(new JSONObject().put("k", owner.key).put("p", point).toString());
            out.write('\n');
        } catch (Exception e) { throw new IllegalStateException(e); }
        queued++;
        try { state().put("lastFixAt", point.optLong("t")); } catch (Exception ignored) {}
        save();
        return true;
    }
    /** Points waiting, in a batch being sent or not. */
    synchronized int queued() {
        if (queued < 0) queued = lines().size();
        return queued + pendingPoints();
    }
    private int pendingPoints() {
        JSONObject pending = pending();
        JSONArray points = pending == null ? null : pending.optJSONArray("points");
        return points == null ? 0 : points.length();
    }
    private List<JSONObject> lines() {
        List<JSONObject> out = new ArrayList<>();
        if (!pointsFile.isFile()) return out;
        try (BufferedReader in = new BufferedReader(new InputStreamReader(new FileInputStream(pointsFile), StandardCharsets.UTF_8))) {
            for (String line; (line = in.readLine()) != null;) {
                if (line.isEmpty()) continue;
                try { JSONObject o = new JSONObject(line); if (o.optJSONObject("p") != null) out.add(o); }
                catch (Exception skip) { /* A line cut short when the process died. */ }
            }
        } catch (IOException e) { throw new IllegalStateException(e); }
        return out;
    }
    private JSONObject pending() {
        if (!pendingFile.isFile()) return null;
        try { return new JSONObject(read(pendingFile)); } catch (Exception e) { pendingFile.delete(); return null; }
    }

    // ---- batches ----

    /**
     * The batch to send next: the one already being sent, or the oldest points of one owner (at most the sampling's
     * batch size and 200 KB of points), or no points at all when only the permission changed. Null when nothing waits.
     */
    synchronized Batch next() {
        JSONObject s = state();
        JSONObject pending = pending();
        try {
            if (pending != null) {
                Owner owner = Owner.parse(s.optJSONObject("owners") == null ? null : s.optJSONObject("owners").optJSONObject(pending.optString("key")));
                if (owner != null) return new Batch(pending.getString("id"), idempotencyKey(pending, pendingFile), owner, pending.getJSONArray("points"), pending.optBoolean("permission"));
                pendingFile.delete(); // Its owner is unknown (state lost): the points cannot be sent to anyone.
            }
            List<JSONObject> lines = lines();
            boolean permission = s.optBoolean("permissionDirty");
            if (lines.isEmpty() && !permission) return null;
            String key = lines.isEmpty() ? (owner() == null ? null : owner().key) : lines.get(0).getString("k");
            JSONObject owners = s.optJSONObject("owners");
            Owner owner = key == null || owners == null ? null : Owner.parse(owners.optJSONObject(key));
            if (owner == null) {
                if (lines.isEmpty()) return null;
                rewrite(lines.subList(1, lines.size())); // A point without an owner record: drop it.
                return next();
            }
            int max = sampling().batchMaxPoints, bytes = 0, taken = 0;
            JSONArray points = new JSONArray();
            for (JSONObject line : lines) {
                if (!line.getString("k").equals(key) || taken >= max) break;
                String text = line.getJSONObject("p").toString();
                if (taken > 0 && bytes + text.length() > 200 * 1024) break;
                points.put(line.getJSONObject("p")); bytes += text.length(); taken++;
            }
            long seq = s.optLong("seq") + 1;
            String id = "lb_" + deviceId() + "_" + seq;
            s.put("seq", seq);
            // Only the current owner's batch reports the permission: it describes this phone now.
            Owner current = owner();
            boolean carries = permission && current != null && current.key.equals(key);
            String idempotencyKey = idempotencyKey();
            JSONObject batch = new JSONObject().put("id", id).put("idempotencyKey", idempotencyKey).put("key", key).put("points", points).put("permission", carries).put("createdAt", clock.getAsLong());
            OfflineUploadStore.writeAtomically(pendingFile, batch.toString());
            save();
            rewrite(lines.subList(taken, lines.size()));
            return new Batch(id, idempotencyKey, owner, points, carries);
        } catch (IOException e) { throw new IllegalStateException(e); }
        catch (Exception e) { pendingFile.delete(); return null; }
    }
    private void rewrite(List<JSONObject> rest) throws IOException {
        StringBuilder text = new StringBuilder();
        for (JSONObject line : rest) text.append(line.toString()).append('\n');
        OfflineUploadStore.writeAtomically(pointsFile, text.toString());
        queued = rest.size();
    }

    /** The request body of a batch (the contract's `POST …/location-points`). */
    synchronized String body(Batch batch, JSONObject device, JSONObject permission) {
        try {
            JSONObject perm = permission == null ? lastPermission() : permission;
            JSONObject stored = lastPermission();
            if (perm != null && stored != null && comparable(perm).equals(comparable(stored))) perm = stored; // keep its changed_at
            JSONObject body = new JSONObject().put("batch_id", batch.id).put("device", device).put("points", batch.points);
            if (perm != null) body.put("permission", perm);
            return body.toString();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    /** Is a batch's owner waiting for a sign-in other than the one refused? */
    synchronized boolean parked(Batch batch) { JSONObject refused = state().optJSONObject("refused"); return refused != null && refused.has(batch.owner.key); }
    synchronized boolean due() { return state().optLong("nextAttemptAt") <= clock.getAsLong(); }
    synchronized long nextAttemptAt() { return state().optLong("nextAttemptAt"); }

    /** 2xx: the points arrived. Answers the server's wish for this phone (null when it says nothing). */
    synchronized Answer done(Batch batch, String body) {
        JSONObject s = state();
        pendingFile.delete();
        Answer answer = Answer.parse(body);
        try {
            long now = clock.getAsLong();
            s.put("lastUploadAt", now).put("serverFailures", 0).put("networkFailures", 0).put("nextAttemptAt", 0).put("lastError", JSONObject.NULL);
            if (batch.permission) s.put("permissionDirty", false);
            Owner owner = owner();
            if (answer != null && owner != null && owner.key.equals(batch.owner.key) && s.optBoolean("wanted")) {
                if (answer.recording) {
                    s.put("confirmedAt", now);
                    if (answer.sampling != null) s.put("sampling", answer.sampling.json());
                    if (answer.shiftId != null && !answer.shiftId.isEmpty()) s.put("shiftId", answer.shiftId);
                } else s.put("wanted", false).put("stoppedAt", now).put("lastError", "shift_ended");
            }
        } catch (Exception e) { throw new IllegalStateException(e); }
        save();
        return answer;
    }
    /** The server or the network asked for a later attempt. The batch stays, with its id; points are never given up. */
    synchronized void retry(boolean server, boolean connected, String error) {
        JSONObject s = state();
        try {
            String counter = server ? "serverFailures" : "networkFailures";
            int count = s.optInt(counter) + (server || connected ? 1 : 0);
            s.put(counter, count).put("nextAttemptAt", clock.getAsLong() + OfflineUploadRules.retryDelay(server, Math.max(1, count))).put("lastError", error);
        } catch (Exception e) { throw new IllegalStateException(e); }
        save();
    }
    /** 401, a refused CSRF token or another person signed in: wait until the session is another one. */
    synchronized void park(Batch batch, String refusedHash, String error) {
        JSONObject s = state();
        try {
            JSONObject refused = s.optJSONObject("refused");
            if (refused == null) s.put("refused", refused = new JSONObject());
            refused.put(batch.owner.key, refusedHash == null ? "" : refusedHash);
            s.put("lastError", error);
        } catch (Exception e) { throw new IllegalStateException(e); }
        save();
    }
    /** Any other 4xx: the batch is set aside (kept 30 days) so the points after it still go. */
    synchronized void fail(Batch batch, int status, String body) {
        failedDir.mkdirs();
        File target = new File(failedDir, batch.id + ".json");
        try {
            JSONObject pending = pending();
            if (pending != null) OfflineUploadStore.writeAtomically(target, pending.put("status", status).put("answer", body == null ? "" : body).toString());
        } catch (Exception ignored) { /* Losing the copy is better than blocking every later point. */ }
        pendingFile.delete();
        if (batch.permission) try { state().put("permissionDirty", false); } catch (Exception ignored) {}
        error("rejected_" + status);
    }
    /** A page loaded or the app returned: owners whose refused session is now another one may send again. */
    synchronized boolean resume(java.util.function.Function<Owner, String> sessionHash) {
        JSONObject s = state(), refused = s.optJSONObject("refused"), owners = s.optJSONObject("owners");
        if (refused == null || refused.length() == 0) return false;
        boolean changed = false;
        for (Iterator<String> keys = refused.keys(); keys.hasNext();) {
            String key = keys.next();
            Owner owner = owners == null ? null : Owner.parse(owners.optJSONObject(key));
            String now = owner == null ? null : sessionHash.apply(owner);
            if (owner == null || (now != null && !now.equals(refused.optString(key)))) { keys.remove(); changed = true; }
        }
        if (changed) { try { s.put("nextAttemptAt", 0); } catch (Exception ignored) {} save(); }
        return changed;
    }
    /** Something to send now: a batch or points, not parked, and its wait is over. */
    synchronized boolean waiting() {
        JSONObject s = state();
        if (pendingFile.isFile() || queued() > 0) return true;
        return s.optBoolean("permissionDirty");
    }
    synchronized void prune() {
        File[] files = failedDir.listFiles();
        if (files != null) for (File f : files) if (f.lastModified() < clock.getAsLong() - FAILED_TTL) f.delete();
    }

    /** `locationTracking.status`, without what only the device can say (permission, whether sampling runs). */
    synchronized JSONObject status() {
        JSONObject s = state();
        try {
            return new JSONObject().put("wanted", s.optBoolean("wanted")).put("shiftId", s.optString("shiftId", null) == null ? JSONObject.NULL : s.optString("shiftId"))
                .put("queued", queued()).put("lastFixAt", nullable(s.optLong("lastFixAt"))).put("lastUploadAt", nullable(s.optLong("lastUploadAt")))
                .put("lastError", s.isNull("lastError") || !s.has("lastError") ? JSONObject.NULL : s.optString("lastError"))
                .put("waitingForSignIn", s.optJSONObject("refused") != null && s.optJSONObject("refused").length() > 0)
                .put("sampling", sampling().json());
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
    private static Object nullable(long value) { return value > 0 ? value : JSONObject.NULL; }

    private static String read(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buffer = new byte[8192];
            for (int n; (n = in.read(buffer)) > 0;) out.write(buffer, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    /** Validates `locationTracking.start`'s payload against the portal origin. */
    static Owner owner(JSONObject payload, OriginPolicy policy) throws Rejected {
        String org = LocationTrackingRules.id(payload.opt("orgId")), user = LocationTrackingRules.id(payload.opt("userId"));
        String url = OfflineUploadRules.uploadUrl(policy, payload.opt("uploadUrl"));
        if (!url.endsWith("/location-points")) throw new Rejected("untrusted_url");
        return new Owner(org, user, url, OfflineUploadRules.csrfCookie(payload.opt("csrfCookie")));
    }
}
