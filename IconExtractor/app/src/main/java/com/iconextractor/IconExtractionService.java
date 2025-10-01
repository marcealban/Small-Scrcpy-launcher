package com.iconextractor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.TaskStackBuilder;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * IconExtractionService performs the heavy lifting of retrieving application icons and metadata
 * from all launchable applications installed on the device. The service runs in the foreground to
 * comply with Android background execution limits and provides user feedback through a persistent
 * notification that displays the current progress.
 */
public class IconExtractionService extends Service {

    private static final String CHANNEL_ID = "icon_extraction_channel";
    private static final int NOTIFICATION_ID = 1002;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        // This service is designed to be started with startService and does not support binding.
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = buildProgressNotification(0, 0);
        startForeground(NOTIFICATION_ID, notification);

        new Thread(this::performExtraction, "IconExtractionThread").start();

        return START_NOT_STICKY;
    }

    private void performExtraction() {
        NotificationManager notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        PackageManager packageManager = getPackageManager();

        File downloadDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        File targetDir = new File(downloadDir, "cache_iconos");

        // Ensure the directory is clean before we start.
        if (targetDir.exists()) {
            deleteRecursively(targetDir);
        }
        if (!targetDir.mkdirs() && !targetDir.exists()) {
            // If creation fails, notify the user and stop the service gracefully.
            Notification failureNotification = new NotificationCompat.Builder(this, CHANNEL_ID)
                    .setContentTitle(getString(R.string.notification_title))
                    .setContentText(getString(R.string.notification_error_creating_directory))
                    .setSmallIcon(android.R.drawable.stat_notify_error)
                    .setColor(Color.RED)
                    .build();
            notificationManager.notify(NOTIFICATION_ID, failureNotification);
            stopForeground(false);
            stopSelf();
            return;
        }

        // Create the .nomedia file to prevent media scanners from indexing the directory.
        try {
            File nomedia = new File(targetDir, ".nomedia");
            if (!nomedia.exists()) {
                nomedia.createNewFile();
            }
        } catch (IOException e) {
            e.printStackTrace();
        }

        Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
        mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);

        List<ResolveInfo> resolveInfos = packageManager.queryIntentActivities(mainIntent, PackageManager.MATCH_ALL);
        int totalApps = resolveInfos.size();
        int processedApps = 0;

        Gson gson = new GsonBuilder().setPrettyPrinting().create();
        JsonObject appsObject = new JsonObject();

        for (ResolveInfo info : resolveInfos) {
            processedApps++;

            ApplicationInfo applicationInfo = info.activityInfo.applicationInfo;
            String packageName = info.activityInfo.packageName;
            CharSequence label = packageManager.getApplicationLabel(applicationInfo);

            Drawable drawable;
            try {
                drawable = packageManager.getApplicationIcon(applicationInfo);
            } catch (PackageManager.NameNotFoundException e) {
                drawable = null;
            }

            if (drawable != null) {
                Bitmap bitmap = convertDrawableToBitmap(drawable, 512);
                File iconFile = new File(targetDir, packageName + ".png");
                saveBitmapToFile(bitmap, iconFile);
            }

            JsonObject appDetails = new JsonObject();
            appDetails.addProperty("name", label != null ? label.toString() : packageName);
            appsObject.add(packageName, appDetails);

            Notification progressNotification = buildProgressNotification(totalApps, processedApps);
            notificationManager.notify(NOTIFICATION_ID, progressNotification);
        }

        // Persist the JSON metadata file.
        File jsonFile = new File(targetDir, "apps.json");
        try (OutputStreamWriter writer = new OutputStreamWriter(new FileOutputStream(jsonFile), StandardCharsets.UTF_8)) {
            gson.toJson(appsObject, writer);
        } catch (IOException e) {
            e.printStackTrace();
        }

        // Create the finish flag file to signal completion.
        try {
            File finishFlag = new File(targetDir, "finish.flag");
            if (!finishFlag.exists()) {
                finishFlag.createNewFile();
            }
        } catch (IOException e) {
            e.printStackTrace();
        }

        Notification completedNotification = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(getString(R.string.notification_title_completed))
                .setContentText(getString(R.string.notification_text_completed))
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setProgress(0, 0, false)
                .setAutoCancel(false)
                .build();
        notificationManager.notify(NOTIFICATION_ID, completedNotification);

        mainHandler.postDelayed(() -> {
            stopForeground(false);
            stopSelf();
        }, 3000);
    }

    private Notification buildProgressNotification(int totalApps, int processedApps) {
        PendingIntent pendingIntent = TaskStackBuilder.create(this)
                .addNextIntentWithParentStack(new Intent(this, MainActivity.class))
                .getPendingIntent(0, PendingIntent.FLAG_UPDATE_CURRENT | resolveMutableFlag());

        String contentText;
        if (totalApps <= 0) {
            contentText = getString(R.string.notification_initializing);
        } else {
            contentText = getString(R.string.notification_progress, processedApps, totalApps);
        }

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(getString(R.string.notification_title))
                .setContentText(contentText)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setProgress(totalApps, processedApps, totalApps == 0)
                .setColor(Color.parseColor("#03A9F4"))
                .setContentIntent(pendingIntent);

        return builder.build();
    }

    private int resolveMutableFlag() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return PendingIntent.FLAG_IMMUTABLE;
        }
        return 0;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.notification_channel_name),
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription(getString(R.string.notification_channel_description));
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    private void saveBitmapToFile(Bitmap bitmap, File file) {
        FileOutputStream outputStream = null;
        try {
            outputStream = new FileOutputStream(file);
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, outputStream);
        } catch (IOException e) {
            e.printStackTrace();
        } finally {
            if (outputStream != null) {
                try {
                    outputStream.flush();
                    outputStream.close();
                } catch (IOException e) {
                    e.printStackTrace();
                }
            }
        }
    }

    private Bitmap convertDrawableToBitmap(Drawable drawable, int size) {
        if (drawable instanceof BitmapDrawable) {
            Bitmap bitmap = ((BitmapDrawable) drawable).getBitmap();
            if (bitmap.getWidth() == size && bitmap.getHeight() == size) {
                return bitmap;
            }
        }

        Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        drawable.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
        drawable.draw(canvas);
        return bitmap;
    }

    private void deleteRecursively(File file) {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        // Delete the file or directory. Ignore the result to continue cleanup.
        file.delete();
    }
}
