package ai.firstmeasure.mobile;

import ai.firstmeasure.mobile.LocationTrackingRules.Fix;
import ai.firstmeasure.mobile.LocationTrackingRules.Motion;
import ai.firstmeasure.mobile.LocationTrackingRules.Sampling;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import android.hardware.TriggerEvent;
import android.hardware.TriggerEventListener;
import android.location.Location;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;

/**
 * Samples the phone's location while a shift is open (native/firstmate/README.md, "Location tracking"). A foreground
 * service of type `location` with an ongoing notification, so Android keeps it running with the app closed. Fast,
 * accurate fixes while the person moves; slow, low-power ones while they stand still, woken by the significant-motion
 * sensor when they set off. `START_STICKY`: if the system kills the process it restarts the service, which continues
 * when the queue says a shift is still open and stops otherwise.
 */
public final class LocationTrackingService extends Service {
    static volatile boolean running;
    private static final int NOTIFICATION = 7301;

    private LocationTracking tracking;
    private FusedLocationProviderClient fused;
    private HandlerThread thread;
    private Handler handler;
    private final Motion motion = new Motion();
    private Fix lastKept;
    private Sampling sampling;
    private Boolean requestedMoving;
    private SensorManager sensors;
    private Sensor significant;
    private TriggerEventListener wakeListener;
    private long lastKick;

    private final LocationCallback callback = new LocationCallback() {
        @Override public void onLocationResult(LocationResult result) { for (Location location : result.getLocations()) fix(location); }
    };
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!check()) return;
            if (tracking.queue.queued() > 0 && System.currentTimeMillis() - lastKick >= sampling.uploadEveryS * 1000L) kick();
            handler.postDelayed(this, 30_000L);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        tracking = LocationTracking.get(this);
        LocationTracking.createChannel(this);
        // Android requires the notification within seconds of starting, before anything else can fail.
        try {
            ServiceCompat.startForeground(this, NOTIFICATION, notification(), Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0);
        } catch (Exception e) {
            // Android 14+ refuses a location service without the permission, or from the background without "all the time".
            tracking.queue.error("service_not_started");
            running = false; stopSelf(); return;
        }
        running = true;
        thread = new HandlerThread("location-tracking"); thread.start();
        handler = new Handler(thread.getLooper());
        fused = LocationServices.getFusedLocationProviderClient(this);
        sensors = getSystemService(SensorManager.class);
        significant = sensors == null ? null : sensors.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION);
        sampling = tracking.queue.sampling();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!running || handler == null) { stopSelf(); return START_NOT_STICKY; }
        // A null intent is the system restarting the service after it killed the process: ask the server whether the shift is open.
        boolean restarted = intent == null;
        handler.post(() -> {
            if (!check()) return;
            if (restarted) { tracking.queue.confirm(); kick(); }
            Sampling now = tracking.queue.sampling();
            if (!now.equals(sampling)) { sampling = now; requestedMoving = null; }
            request();
            handler.removeCallbacks(tick); handler.post(tick);
        });
        return START_STICKY;
    }

    /** Still recording? Stops the service when the shift ended, recording was stopped or the permission went. */
    private boolean check() {
        tracking.checkPermission();
        if (tracking.queue.expired()) { tracking.ensureRunning(); }
        if (!tracking.queue.wanted() || !tracking.foregroundGranted()) {
            if (tracking.queue.wanted()) tracking.queue.error("permission_denied");
            kick(); stopSelf(); return false;
        }
        return true;
    }

    @SuppressWarnings("MissingPermission")
    private void request() {
        if (requestedMoving != null && requestedMoving == motion.moving) return;
        requestedMoving = motion.moving;
        LocationRequest request = motion.moving
            ? new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, sampling.movingIntervalS * 1000L)
                .setMinUpdateIntervalMillis(Math.max(2000L, sampling.movingIntervalS * 500L)).setWaitForAccurateLocation(false).build()
            : new LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, sampling.stillIntervalS * 1000L)
                .setMinUpdateIntervalMillis(30_000L).build();
        try {
            fused.removeLocationUpdates(callback);
            fused.requestLocationUpdates(request, callback, handler.getLooper());
        } catch (SecurityException e) { tracking.queue.error("permission_denied"); stopSelf(); return; }
        watchForMotion(!motion.moving);
    }

    /** While still, the significant-motion sensor (a low-power hardware trigger) wakes fast sampling when they set off. */
    private void watchForMotion(boolean on) {
        if (significant == null) return;
        if (wakeListener != null) { sensors.cancelTriggerSensor(wakeListener, significant); wakeListener = null; }
        if (!on) return;
        wakeListener = new TriggerEventListener() {
            @Override public void onTrigger(TriggerEvent event) {
                wakeListener = null;
                handler.post(() -> { if (motion.wake(System.currentTimeMillis())) request(); });
            }
        };
        sensors.requestTriggerSensor(wakeListener, significant);
    }

    private void fix(Location location) {
        if (!tracking.queue.wanted()) { check(); return; }
        Fix fix = new Fix(location.getTime(), location.getLatitude(), location.getLongitude(),
            location.hasAccuracy() ? location.getAccuracy() : Double.NaN,
            location.hasAltitude() ? location.getAltitude() : Double.NaN,
            location.hasVerticalAccuracy() ? location.getVerticalAccuracyMeters() : Double.NaN,
            location.hasSpeed() ? location.getSpeed() : Double.NaN,
            location.hasBearing() ? location.getBearing() : Double.NaN,
            location.hasSpeedAccuracy() ? location.getSpeedAccuracyMetersPerSecond() : Double.NaN,
            source(location), Build.VERSION.SDK_INT >= 31 ? location.isMock() : mockOld(location));
        boolean changed = motion.sample(fix);
        if (LocationTrackingRules.keep(fix, lastKept, sampling)) {
            Intent battery = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            double level = Double.NaN; Boolean charging = null;
            if (battery != null) {
                int l = battery.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), s = battery.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                if (l >= 0 && s > 0) level = (double) l / s;
                int plugged = battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1);
                if (plugged >= 0) charging = plugged != 0;
            }
            if (tracking.queue.add(LocationTrackingRules.point(fix, motion.moving, level, charging))) lastKept = fix;
            if (tracking.queue.queued() >= sampling.batchMaxPoints) kick();
        }
        if (changed) request();
    }
    @SuppressWarnings("deprecation")
    private static boolean mockOld(Location location) { return location.isFromMockProvider(); }
    private static String source(Location location) {
        String provider = location.getProvider();
        if ("gps".equals(provider)) return "gps";
        if ("network".equals(provider)) return "network";
        if ("passive".equals(provider)) return "passive";
        return "fused";
    }
    private void kick() { lastKick = System.currentTimeMillis(); tracking.kick(); }

    private Notification notification() {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, NOTIFICATION, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, LocationTracking.CHANNEL)
            .setSmallIcon(R.drawable.ic_location_tracking)
            .setContentTitle(getString(R.string.location_notification_title))
            .setContentText(getString(R.string.location_notification_text))
            .setContentIntent(tap).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setPriority(NotificationCompat.PRIORITY_LOW).build();
    }

    @Override public void onDestroy() {
        running = false;
        if (fused != null) try { fused.removeLocationUpdates(callback); } catch (Exception ignored) {}
        if (significant != null && wakeListener != null) sensors.cancelTriggerSensor(wakeListener, significant);
        if (thread != null) thread.quitSafely();
        // Whatever was recorded goes now, not at the next timer.
        if (tracking != null) tracking.kick();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
