package ai.firstmeasure.mobile;

import ai.firstmeasure.mobile.LocationTrackingRules.Answer;
import ai.firstmeasure.mobile.LocationTrackingRules.Fix;
import ai.firstmeasure.mobile.LocationTrackingRules.Motion;
import ai.firstmeasure.mobile.LocationTrackingRules.Sampling;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class LocationTrackingRulesTest {
    private static final double LAT = 40.0, LNG = -74.0;
    /** Meters north of the start, as latitude. */
    private static double north(double meters) { return LAT + meters / 111_195.0; }

    @Test public void samplingFollowsTheServerWithinLimits() throws Exception {
        Sampling s = Sampling.parse(new JSONObject("{\"moving_interval_s\":10,\"still_interval_s\":600,\"distance_filter_m\":40,\"max_accuracy_m\":80,\"batch_max_points\":100,\"upload_every_s\":60}"));
        assertEquals(10, s.movingIntervalS); assertEquals(600, s.stillIntervalS); assertEquals(40, s.distanceFilterM);
        assertEquals(80, s.maxAccuracyM); assertEquals(100, s.batchMaxPoints); assertEquals(60, s.uploadEveryS);
        Sampling wild = Sampling.parse(new JSONObject("{\"moving_interval_s\":0,\"still_interval_s\":999999,\"batch_max_points\":5000,\"upload_every_s\":1}"));
        assertEquals(5, wild.movingIntervalS); assertEquals(1800, wild.stillIntervalS);
        assertEquals(LocationTrackingRules.MAX_BATCH_POINTS, wild.batchMaxPoints); assertEquals(15, wild.uploadEveryS);
        assertEquals(Sampling.defaults(), Sampling.parse(null));
        assertEquals(s, Sampling.parse(s.json()));
    }

    @Test public void distanceIsGreatCircle() {
        assertEquals(1000, LocationTrackingRules.meters(LAT, LNG, north(1000), LNG), 1);
        assertEquals(0, LocationTrackingRules.meters(LAT, LNG, LAT, LNG), 1e-6);
    }

    @Test public void keepsAccurateFixesThatMovedOrAreTheStillHeartbeat() {
        Sampling s = Sampling.defaults(); // 25 m, 300 s still, 100 m accuracy
        Fix first = Fix.at(1_000_000, LAT, LNG, 8);
        assertTrue("the first fix", LocationTrackingRules.keep(first, null, s));
        assertFalse("too inaccurate", LocationTrackingRules.keep(Fix.at(1_000_000, LAT, LNG, 150), null, s));
        assertFalse("not newer", LocationTrackingRules.keep(Fix.at(1_000_000, north(100), LNG, 8), first, s));
        assertFalse("10 m after 15 s", LocationTrackingRules.keep(Fix.at(1_015_000, north(10), LNG, 8), first, s));
        assertTrue("30 m after 15 s", LocationTrackingRules.keep(Fix.at(1_015_000, north(30), LNG, 8), first, s));
        assertTrue("the still heartbeat", LocationTrackingRules.keep(Fix.at(1_300_000, north(2), LNG, 8), first, s));
        assertFalse("null island", LocationTrackingRules.keep(Fix.at(1_000_000, 0, 0, 5), null, s));
    }

    @Test public void motionGoesStillAfterThreeMinutesAndMovesOnDisplacementOrSpeed() {
        Motion m = new Motion();
        assertTrue("a shift starts fast", m.moving);
        long t = 1;
        assertFalse(m.sample(Fix.at(t, LAT, LNG, 10)));
        for (int i = 1; i <= 11; i++) assertFalse("jitter within accuracy for " + (i * 15) + " s", m.sample(Fix.at(t += 15_000, north(i % 2 * 12), LNG, 10)));
        assertTrue("still after 180 s", m.sample(Fix.at(t += 15_000, LAT, LNG, 10)));
        assertFalse(m.moving);
        assertFalse("a coarse fix 120 m off is within twice its accuracy", m.sample(Fix.at(t += 300_000, north(120), LNG, 80)));
        assertTrue("80 m off with a good fix", m.sample(Fix.at(t += 300_000, north(80), LNG, 10)));
        assertTrue(m.moving);
        Motion slow = new Motion();
        slow.sample(Fix.at(1, LAT, LNG, 10));
        slow.sample(Fix.at(200_000, LAT, LNG, 10));
        assertFalse(slow.moving);
        assertTrue("walking speed in place", slow.sample(Fix.at(500_000, north(5), LNG, 10).speed(1.4)));
        Motion poor = new Motion();
        poor.moving = false; poor.anchorLat = LAT; poor.anchorLng = LNG;
        assertFalse("speed from a poor fix does not count", poor.sample(Fix.at(1, LAT, LNG, 120).speed(5)));
        assertTrue("the motion sensor wakes it", poor.wake(2));
        assertTrue(poor.moving);
    }

    @Test public void pointsCarryTheContractFields() throws Exception {
        Fix fix = new Fix(1_764_870_000_000L, 40.12345678, -74.2, 8.04, 12.3, 4, 1.234, 270.12, 0.5, "fused", true);
        JSONObject p = LocationTrackingRules.point(fix, true, 0.823, Boolean.FALSE);
        assertEquals(1_764_870_000_000L, p.getLong("t"));
        assertEquals(40.1234568, p.getDouble("lat"), 1e-9);
        assertEquals(8.0, p.getDouble("acc"), 1e-9);
        assertEquals(1.23, p.getDouble("spd"), 1e-9);
        assertEquals("fused", p.getString("src"));
        assertTrue(p.getBoolean("moving")); assertTrue(p.getBoolean("mock")); assertFalse(p.getBoolean("charging"));
        assertEquals(0.82, p.getDouble("battery"), 1e-9);
        JSONObject bare = LocationTrackingRules.point(Fix.at(5, 1, 2, Double.NaN), false, Double.NaN, null);
        assertFalse(bare.has("acc")); assertFalse(bare.has("battery")); assertFalse(bare.has("charging")); assertFalse(bare.has("hdg"));
    }

    @Test public void answersSayWhetherToKeepRecording() {
        Answer on = Answer.parse("{\"ok\":true,\"tracking\":{\"recording\":true,\"shift\":{\"id\":\"time_shift_1\"},\"sampling\":{\"moving_interval_s\":20}}}");
        assertTrue(on.recording); assertEquals("time_shift_1", on.shiftId); assertEquals(20, on.sampling.movingIntervalS);
        assertFalse(Answer.parse("{\"ok\":true,\"tracking\":{\"recording\":false,\"shift\":null}}").recording);
        assertNull("no tracking object", Answer.parse("{\"ok\":true}"));
        assertNull("not JSON", Answer.parse("<html>"));
    }
}
