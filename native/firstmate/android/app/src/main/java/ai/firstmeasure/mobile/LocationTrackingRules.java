package ai.firstmeasure.mobile;

import ai.firstmeasure.mobile.OfflineUploadRules.Rejected;
import org.json.JSONObject;
import java.util.regex.Pattern;

/**
 * Sampling, motion and point rules of assignee location tracking (native/firstmate/README.md,
 * "Location tracking"). No Android types, so JVM tests cover them.
 */
final class LocationTrackingRules {
    private LocationTrackingRules() {}

    static final int MAX_BATCH_POINTS = 500;
    static final int MAX_BATCH_BYTES = 256 * 1024;
    static final int MAX_QUEUED_POINTS = 100_000;
    /** A fix this far from where the person stood means they left it (or the larger of twice its accuracy). */
    static final double LEAVE_METERS = 50;
    /** Moving this fast (m/s, about 3.6 km/h) with a usable fix counts as moving. */
    static final double MOVING_SPEED = 1.0;
    /** No displacement for this long while moving means the person stopped. */
    static final long STILL_AFTER_MS = 180_000L;
    /** Without a server answer confirming the shift for this long, recording stops by itself. */
    static final long UNCONFIRMED_LIMIT_MS = 20L * 3_600_000L;
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9._:-]{1,128}");

    /** The server's sampling values, clamped to what the phone will do. */
    static final class Sampling {
        final int movingIntervalS, stillIntervalS, distanceFilterM, maxAccuracyM, batchMaxPoints, uploadEveryS;
        Sampling(int moving, int still, int distance, int accuracy, int batch, int upload) {
            movingIntervalS = clamp(moving, 5, 300); stillIntervalS = clamp(still, 30, 1800);
            distanceFilterM = clamp(distance, 5, 500); maxAccuracyM = clamp(accuracy, 10, 2000);
            batchMaxPoints = clamp(batch, 1, MAX_BATCH_POINTS); uploadEveryS = clamp(upload, 15, 3600);
        }
        static Sampling defaults() { return new Sampling(15, 300, 25, 100, 200, 120); }
        static Sampling parse(JSONObject value) {
            Sampling d = defaults();
            if (value == null) return d;
            return new Sampling(value.optInt("moving_interval_s", d.movingIntervalS), value.optInt("still_interval_s", d.stillIntervalS),
                value.optInt("distance_filter_m", d.distanceFilterM), value.optInt("max_accuracy_m", d.maxAccuracyM),
                value.optInt("batch_max_points", d.batchMaxPoints), value.optInt("upload_every_s", d.uploadEveryS));
        }
        JSONObject json() {
            try {
                return new JSONObject().put("moving_interval_s", movingIntervalS).put("still_interval_s", stillIntervalS)
                    .put("distance_filter_m", distanceFilterM).put("max_accuracy_m", maxAccuracyM)
                    .put("batch_max_points", batchMaxPoints).put("upload_every_s", uploadEveryS);
            } catch (Exception e) { throw new IllegalStateException(e); }
        }
        @Override public boolean equals(Object o) {
            if (!(o instanceof Sampling)) return false;
            Sampling s = (Sampling) o;
            return s.movingIntervalS == movingIntervalS && s.stillIntervalS == stillIntervalS && s.distanceFilterM == distanceFilterM
                && s.maxAccuracyM == maxAccuracyM && s.batchMaxPoints == batchMaxPoints && s.uploadEveryS == uploadEveryS;
        }
        @Override public int hashCode() { return movingIntervalS * 31 + stillIntervalS; }
    }
    static int clamp(int value, int min, int max) { return Math.max(min, Math.min(max, value)); }

    static String id(Object value) throws Rejected {
        if (!(value instanceof String) || !ID.matcher((String) value).matches()) throw new Rejected("invalid_request");
        return (String) value;
    }

    /** One fix as the location API gave it. NaN for what it did not give. */
    static final class Fix {
        final long t; final double lat, lng, acc, alt, altAcc, spd, hdg, spdAcc;
        final String src; final boolean mock;
        Fix(long t, double lat, double lng, double acc, double alt, double altAcc, double spd, double hdg, double spdAcc, String src, boolean mock) {
            this.t = t; this.lat = lat; this.lng = lng; this.acc = acc; this.alt = alt; this.altAcc = altAcc;
            this.spd = spd; this.hdg = hdg; this.spdAcc = spdAcc; this.src = src; this.mock = mock;
        }
        static Fix at(long t, double lat, double lng, double acc) { return new Fix(t, lat, lng, acc, Double.NaN, Double.NaN, Double.NaN, Double.NaN, Double.NaN, "fused", false); }
        Fix speed(double value) { return new Fix(t, lat, lng, acc, alt, altAcc, value, hdg, spdAcc, src, mock); }
        boolean valid() {
            return t > 0 && !Double.isNaN(lat) && !Double.isNaN(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat == 0 && lng == 0);
        }
    }

    /** Great-circle distance in meters. */
    static double meters(double lat1, double lng1, double lat2, double lng2) {
        double r = 6_371_008.8, p1 = Math.toRadians(lat1), p2 = Math.toRadians(lat2);
        double dp = p2 - p1, dl = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
        return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
    }

    /**
     * Whether the person is moving, from the fixes alone (no activity-recognition permission). Moving: a usable fix
     * reports walking speed or more, or one lies clearly away from where they stood. Still: no displacement beyond the
     * fixes' accuracy for three minutes. The host samples fast while moving and slowly while still.
     */
    static final class Motion {
        boolean moving = true; // A shift starts sampling fast until the first fixes show otherwise.
        double anchorLat = Double.NaN, anchorLng = Double.NaN;
        long anchorAt;

        /** Feeds one fix; answers true when the state changed. */
        boolean sample(Fix fix) {
            if (!fix.valid()) return false;
            boolean before = moving;
            boolean usable = Double.isNaN(fix.acc) || fix.acc <= 50;
            double leave = Math.max(LEAVE_METERS, 2 * (Double.isNaN(fix.acc) ? 0 : fix.acc));
            double away = Double.isNaN(anchorLat) ? Double.POSITIVE_INFINITY : meters(anchorLat, anchorLng, fix.lat, fix.lng);
            boolean fast = usable && !Double.isNaN(fix.spd) && fix.spd >= MOVING_SPEED;
            if (Double.isNaN(anchorLat) || away >= leave || fast) {
                // Displacement (or speed) moves the anchor: the still clock starts again from here.
                if (!Double.isNaN(anchorLat) && (away >= leave || fast)) moving = true;
                anchorLat = fix.lat; anchorLng = fix.lng; anchorAt = fix.t;
            } else if (moving && fix.t - anchorAt >= STILL_AFTER_MS) moving = false;
            return before != moving;
        }
        /** The significant-motion sensor fired: sample fast until the fixes say otherwise. */
        boolean wake(long now) { boolean changed = !moving; moving = true; anchorAt = now; return changed; }
    }

    /**
     * Whether a fix is kept: accurate enough, newer than the last kept one, and either far enough from it, or the
     * still heartbeat is due (one point per still interval proves the phone was there and tracking).
     */
    static boolean keep(Fix fix, Fix lastKept, Sampling sampling) {
        if (!fix.valid()) return false;
        if (!Double.isNaN(fix.acc) && fix.acc > sampling.maxAccuracyM) return false;
        if (lastKept == null) return true;
        if (fix.t <= lastKept.t) return false;
        double moved = meters(lastKept.lat, lastKept.lng, fix.lat, fix.lng);
        if (moved >= sampling.distanceFilterM) return true;
        return fix.t - lastKept.t >= sampling.stillIntervalS * 1000L - 2000L;
    }

    /** A point as the server takes it (the contract's `points[]`). Battery is 0..1 or null. */
    static JSONObject point(Fix fix, boolean moving, double battery, Boolean charging) {
        try {
            JSONObject p = new JSONObject().put("t", fix.t).put("lat", round(fix.lat, 7)).put("lng", round(fix.lng, 7));
            putNumber(p, "acc", fix.acc, 1); putNumber(p, "alt", fix.alt, 1); putNumber(p, "alt_acc", fix.altAcc, 1);
            putNumber(p, "spd", fix.spd, 2); putNumber(p, "hdg", fix.hdg, 1); putNumber(p, "spd_acc", fix.spdAcc, 2);
            p.put("src", fix.src == null ? "fused" : fix.src).put("moving", moving);
            if (!Double.isNaN(battery)) p.put("battery", round(battery, 2));
            if (charging != null) p.put("charging", charging.booleanValue());
            return p.put("mock", fix.mock);
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
    private static void putNumber(JSONObject p, String key, double value, int digits) throws Exception {
        if (!Double.isNaN(value) && !Double.isInfinite(value)) p.put(key, round(value, digits));
    }
    static double round(double value, int digits) { double f = Math.pow(10, digits); return Math.round(value * f) / f; }

    /** What the server's answer asks of the phone: keep recording (with these values) or stop. */
    static final class Answer {
        final Boolean recording; final String shiftId; final Sampling sampling; final String uploadUrl;
        Answer(Boolean recording, String shiftId, Sampling sampling, String uploadUrl) { this.recording = recording; this.shiftId = shiftId; this.sampling = sampling; this.uploadUrl = uploadUrl; }
        static Answer parse(String body) {
            try {
                JSONObject tracking = new JSONObject(body).optJSONObject("tracking");
                if (tracking == null || !tracking.has("recording")) return null;
                JSONObject shift = tracking.optJSONObject("shift");
                return new Answer(tracking.optBoolean("recording"), shift == null ? null : shift.optString("id", null),
                    tracking.has("sampling") ? Sampling.parse(tracking.optJSONObject("sampling")) : null, tracking.optString("upload_url", null));
            } catch (Exception e) { return null; }
        }
    }
}
