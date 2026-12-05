package ai.firstmeasure.mobile;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/**
 * Sends recorded location points when there is a connection, whether or not the app is open. WorkManager keeps the
 * work across process death and restarts; `retry` brings it back with exponential backoff while batches wait.
 */
public final class LocationUploadWorker extends Worker {
    public LocationUploadWorker(@NonNull Context context, @NonNull WorkerParameters parameters) { super(context, parameters); }

    @NonNull @Override public Result doWork() {
        try {
            LocationTracking tracking = LocationTracking.get(getApplicationContext());
            boolean waiting = tracking.work(this::isStopped);
            // A process restarted by WorkManager (after a kill) brings the sampling back while a shift is open.
            tracking.ensureRunning();
            return waiting ? Result.retry() : Result.success();
        } catch (RuntimeException e) {
            return Result.retry();
        }
    }
}
