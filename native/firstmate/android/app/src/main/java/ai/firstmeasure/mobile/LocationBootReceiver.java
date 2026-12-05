package ai.firstmeasure.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * After a reboot or an app update, sampling continues while a shift is open: the queue remembers it, and the first
 * batch's answer stops it if the shift ended meanwhile. Android lets a location service start from here only with
 * "Allow all the time"; without it, sampling resumes when the app is next opened, and the permission is reported.
 */
public final class LocationBootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                LocationTracking tracking = LocationTracking.get(context);
                if (tracking.queue.wanted()) {
                    if (tracking.backgroundGranted()) tracking.ensureRunning();
                    else tracking.queue.error("waiting_for_app");
                    tracking.checkPermission();
                    tracking.queue.confirm(); // A batch without points asks the server whether the shift is still open.
                    tracking.kick();
                }
            } catch (Exception ignored) {
            } finally { pending.finish(); }
        }, "location-boot").start();
    }
}
