package ai.firstmeasure.mobile;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.PowerManager;
import android.webkit.CookieManager;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import org.json.JSONObject;
import java.io.File;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/**
 * Location tracking for the whole process (native/firstmate/README.md, "Location tracking"): the durable queue, the
 * foreground service that samples while a shift is open, and the WorkManager work that sends the points, also
 * after the app is closed. One instance, because the activity, the service and the worker share the files.
 */
final class LocationTracking {
    static final String WORK = "location-uploads", CHANNEL = "firstmate_location";
    private static final String PREFS = "location-tracking";
    private static LocationTracking instance;
    static synchronized LocationTracking get(Context context) {
        if (instance == null) instance = new LocationTracking(context.getApplicationContext());
        return instance;
    }

    final LocationQueue queue;
    private final Context context;
    private final OriginPolicy policy = new OriginPolicy(BuildConfig.PORTAL_ORIGIN);
    private final LocationUploadRunner runner;
    private boolean running, again;

    private LocationTracking(Context context) {
        this.context = context;
        queue = new LocationQueue(new File(context.getFilesDir(), "location-tracking"), System::currentTimeMillis);
        runner = new LocationUploadRunner(queue, BuildConfig.PORTAL_ORIGIN, new HttpJsonTransport(),
            url -> CookieManager.getInstance().getCookie(url), this::connected, this::device, this::permission, answer -> {
                if (!queue.wanted()) stopService();
            });
    }

    // ---- bridge ----

    /** `locationTracking.start { shiftId, orgId, userId, uploadUrl, sampling, csrfCookie }`. */
    JSONObject start(JSONObject payload) throws Exception {
        String shift = LocationTrackingRules.id(payload.opt("shiftId"));
        LocationQueue.Owner owner = LocationQueue.owner(payload, policy);
        queue.start(shift, owner, LocationTrackingRules.Sampling.parse(payload.optJSONObject("sampling")));
        ensureRunning();
        checkPermission();
        return status();
    }
    /** `locationTracking.stop { shiftId? }`: stops sampling and sends what waits. */
    JSONObject stop(JSONObject payload) throws Exception {
        Object shift = payload.opt("shiftId");
        queue.stop(shift instanceof String ? (String) shift : null);
        if (!queue.wanted()) stopService();
        kick();
        return status();
    }
    JSONObject status() throws Exception {
        JSONObject status = queue.status();
        boolean wanted = status.optBoolean("wanted");
        return status.put("recording", wanted && LocationTrackingService.running).put("permission", permission())
            .put("platform", "android").put("appVersion", BuildConfig.VERSION_NAME);
    }

    // ---- service ----

    /**
     * App start, boot, a page load, a permission granted: sample if a shift is open and the phone allows it. A shift
     * the server has not confirmed for 20 hours stops. Starting a location service from the background (boot) needs
     * "Allow all the time"; without it the service starts when the app is next opened.
     */
    void ensureRunning() {
        if (queue.expired()) { queue.stop(null); queue.error("unconfirmed_shift"); stopService(); kick(); return; }
        if (!queue.wanted()) { if (LocationTrackingService.running) stopService(); return; }
        if (!foregroundGranted()) { queue.error("permission_denied"); return; }
        try { ContextCompat.startForegroundService(context, new Intent(context, LocationTrackingService.class)); }
        catch (Exception e) { queue.error("service_not_started"); }
    }
    void stopService() {
        try { context.stopService(new Intent(context, LocationTrackingService.class)); } catch (Exception ignored) {}
    }

    static void createChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, context.getString(R.string.location_channel), NotificationManager.IMPORTANCE_LOW);
        channel.setDescription(context.getString(R.string.location_channel_description));
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    // ---- permission ----

    boolean foregroundGranted() {
        return granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION);
    }
    boolean backgroundGranted() {
        return Build.VERSION.SDK_INT < 29 ? foregroundGranted() : granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION);
    }
    private boolean granted(String permission) { return ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED; }
    void asked(String level) { prefs().edit().putBoolean("asked_" + level, true).apply(); }
    private boolean wasAsked(String level) { return prefs().getBoolean("asked_" + level, false); }
    private SharedPreferences prefs() { return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** The contract's `permission` object, without `changed_at` (the queue stamps it when it changes). */
    JSONObject permission() {
        try {
            boolean fg = foregroundGranted();
            String background = Build.VERSION.SDK_INT < 29 ? "not_applicable" : backgroundGranted() ? "granted" : wasAsked("background") ? "denied" : "undetermined";
            // Android 13 and newer: the tracking notification shows only with the notification permission.
            boolean enabled = NotificationManagerCompat.from(context).areNotificationsEnabled();
            String notifications = enabled ? "granted"
                : Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS) || wasAsked("notifications") ? "denied" : "undetermined";
            PowerManager power = context.getSystemService(PowerManager.class);
            return new JSONObject()
                .put("foreground", fg ? "granted" : wasAsked("foreground") ? "denied" : "undetermined")
                .put("background", background)
                .put("precise", granted(Manifest.permission.ACCESS_FINE_LOCATION))
                .put("services_enabled", servicesEnabled())
                .put("battery_unrestricted", power != null && power.isIgnoringBatteryOptimizations(context.getPackageName()))
                .put("low_power_mode", power != null && power.isPowerSaveMode())
                .put("notifications", notifications);
        } catch (Exception e) { return null; }
    }
    private boolean servicesEnabled() {
        LocationManager manager = context.getSystemService(LocationManager.class);
        if (manager == null) return false;
        if (Build.VERSION.SDK_INT >= 28) return manager.isLocationEnabled();
        return manager.isProviderEnabled(LocationManager.GPS_PROVIDER) || manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
    }
    /** Records a permission change and sends it (a batch without points) when there is one. */
    void checkPermission() {
        JSONObject now = permission();
        if (now != null && queue.permission(now)) kick();
    }
    JSONObject device() {
        try {
            return new JSONObject().put("id", queue.deviceId()).put("platform", "android").put("app_version", BuildConfig.VERSION_NAME)
                .put("os_version", Build.VERSION.RELEASE).put("model", Build.MANUFACTURER + " " + Build.MODEL);
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    // ---- uploads ----

    private boolean connected() {
        try {
            ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
            NetworkCapabilities network = manager == null ? null : manager.getNetworkCapabilities(manager.getActiveNetwork());
            return network != null && network.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) { return true; }
    }
    /** Starts the upload work unless it runs in this process already; then that run goes round once more. */
    void kick() {
        synchronized (this) { if (running) { again = true; return; } }
        try {
            OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(LocationUploadWorker.class)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build();
            WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.REPLACE, request);
        } catch (Exception ignored) { /* The next fix, page load or app start schedules it. */ }
    }
    /** The worker's body. Answers true when batches still wait, so WorkManager comes back with its backoff. */
    boolean work(BooleanSupplier stopped) {
        synchronized (this) { if (running) { again = true; return false; } running = true; again = false; }
        boolean waiting = false;
        try {
            do { waiting = runner.run(stopped); } while (repeat() && !stopped.getAsBoolean());
        } finally { synchronized (this) { running = false; } }
        return waiting;
    }
    private synchronized boolean repeat() {
        if (again) { again = false; return true; }
        running = false;
        return false;
    }
    /** A page finished loading or the app came back: batches refused for their session go again once it is another one. */
    void sessionChanged() {
        try { queue.resume(runner::session); } catch (Exception ignored) {}
        checkPermission();
        ensureRunning();
        if (queue.waiting()) kick();
    }
    void appStarted() { queue.prune(); sessionChanged(); }
}
