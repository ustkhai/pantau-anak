package com.pantauanak.child;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

public class ScreenCaptureService extends Service {
    public static final String ACTION_START = "com.pantauanak.child.SCREEN_START";
    public static final String ACTION_PAUSE = "com.pantauanak.child.SCREEN_PAUSE";
    public static final String ACTION_RESUME = "com.pantauanak.child.SCREEN_RESUME";
    public static final String ACTION_STOP = "com.pantauanak.child.SCREEN_STOP";
    public static final String EXTRA_RESULT_CODE = "result_code";
    public static final String EXTRA_RESULT_DATA = "result_data";

    private static final String CHANNEL_ID = "pantau_screen_share";
    private static final int NOTIF_ID = 202;

    /** True while MediaProjection session is authorized & alive (standby or streaming) */
    public static volatile boolean isReady = false;
    /** True while actively transmitting frames to parent portal */
    public static volatile boolean isRunning = false;

    private MediaProjection mediaProjection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private long lastFrameMs = 0L;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }
        String action = intent.getAction();

        if (ACTION_STOP.equals(action)) {
            stopCapture("Sesi perkongsian skrin ditamatkan");
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_PAUSE.equals(action)) {
            if (isReady) {
                isRunning = false;
                updateNotification(false);
                MonitorService.notifyScreenShareStatus(false, "Dijeda (Sedia untuk permintaan seterusnya)");
            }
            return START_STICKY;
        }

        if (ACTION_RESUME.equals(action)) {
            if (isReady) {
                isRunning = true;
                lastFrameMs = 0L;
                updateNotification(true);
                MonitorService.notifyScreenShareStatus(true, "Menstrim secara langsung");
            }
            return START_STICKY;
        }

        if (ACTION_START.equals(action)) {
            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
            Intent data = intent.getParcelableExtra(EXTRA_RESULT_DATA);
            if (resultCode == 0 || data == null) {
                stopSelf();
                return START_NOT_STICKY;
            }
            startForegroundNotification(true);
            startCapture(resultCode, data);
        }
        return START_STICKY;
    }

    private Notification buildNotification(boolean streaming) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "Perkongsian Skrin Langsung",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Notifikasi aktif semasa kebenaran skrin PantauAnak aktif");
            nm.createNotificationChannel(ch);
        }

        // Tapping notification opens MainActivity (stopping session requires Parent PIN inside MainActivity)
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent openPi = PendingIntent.getActivity(this, 2, openIntent, piFlags);

        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        String title = streaming
            ? "PantauAnak: Skrin Sedang Dilihat"
            : "PantauAnak: Skrin Sedia (Mod Tunggu Sedia)";
        String text = streaming
            ? "Ibu bapa sedang melihat paparan skrin (Kunci PIN Ibu Bapa aktif)."
            : "Kebenaran skrin aktif — sedia apabila diminta ibu bapa.";

        return nb
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentIntent(openPi)
            .setOngoing(true)
            .build();
    }

    private void startForegroundNotification(boolean streaming) {
        Notification notif = buildNotification(streaming);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIF_ID, notif);
        }
    }

    private void updateNotification(boolean streaming) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            nm.notify(NOTIF_ID, buildNotification(streaming));
        } catch (Exception ignored) {}
    }

    private void startCapture(int resultCode, Intent data) {
        stopCapture(null);

        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            mediaProjection = mpm.getMediaProjection(resultCode, data);
            if (mediaProjection == null) {
                MonitorService.notifyScreenShareStatus(false, "Gagal memulakan MediaProjection");
                stopSelf();
                return;
            }

            captureThread = new HandlerThread("PantauScreenCapture");
            captureThread.start();
            captureHandler = new Handler(captureThread.getLooper());

            mediaProjection.registerCallback(new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopCapture("Sesi perkongsian skrin tamat");
                    stopSelf();
                }
            }, captureHandler);

            DisplayMetrics dm = new DisplayMetrics();
            WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
            wm.getDefaultDisplay().getRealMetrics(dm);

            int targetWidth = 360;
            float scale = (float) targetWidth / Math.max(1, dm.widthPixels);
            int targetHeight = Math.max(240, Math.round(dm.heightPixels * scale));
            int density = Math.max(120, Math.round(dm.densityDpi * scale));

            imageReader = ImageReader.newInstance(targetWidth, targetHeight, PixelFormat.RGBA_8888, 2);
            imageReader.setOnImageAvailableListener(reader -> {
                Image image = null;
                try {
                    image = reader.acquireLatestImage();
                    if (image == null) return;
                    // In standby mode, drop frame immediately (0 bandwidth, minimal CPU)
                    if (!isRunning) return;

                    long now = System.currentTimeMillis();
                    if (now - lastFrameMs < 650) return;
                    lastFrameMs = now;

                    Image.Plane[] planes = image.getPlanes();
                    ByteBuffer buffer = planes[0].getBuffer();
                    int pixelStride = planes[0].getPixelStride();
                    int rowStride = planes[0].getRowStride();
                    int rowPadding = rowStride - pixelStride * targetWidth;

                    Bitmap padded = Bitmap.createBitmap(
                        targetWidth + rowPadding / pixelStride,
                        targetHeight,
                        Bitmap.Config.ARGB_8888
                    );
                    padded.copyPixelsFromBuffer(buffer);
                    Bitmap cropped = Bitmap.createBitmap(padded, 0, 0, targetWidth, targetHeight);
                    padded.recycle();

                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    cropped.compress(Bitmap.CompressFormat.JPEG, 45, baos);
                    cropped.recycle();

                    String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                    MonitorService.sendScreenFrame(b64, targetWidth, targetHeight);
                } catch (Exception ignored) {
                } finally {
                    if (image != null) {
                        try { image.close(); } catch (Exception ignored) {}
                    }
                }
            }, captureHandler);

            virtualDisplay = mediaProjection.createVirtualDisplay(
                "PantauAnakLiveScreen",
                targetWidth,
                targetHeight,
                density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                captureHandler
            );

            isReady = true;
            isRunning = true;
            MonitorService.notifyScreenShareStatus(true, "Aktif");
        } catch (Exception e) {
            MonitorService.notifyScreenShareStatus(false, "Ralat skrin: " + e.getMessage());
            stopCapture(null);
            stopSelf();
        }
    }

    private void stopCapture(String notifyReason) {
        boolean wasActive = isRunning || isReady;
        isRunning = false;
        isReady = false;
        if (virtualDisplay != null) {
            try { virtualDisplay.release(); } catch (Exception ignored) {}
            virtualDisplay = null;
        }
        if (imageReader != null) {
            try { imageReader.close(); } catch (Exception ignored) {}
            imageReader = null;
        }
        if (mediaProjection != null) {
            try { mediaProjection.stop(); } catch (Exception ignored) {}
            mediaProjection = null;
        }
        if (captureThread != null) {
            try { captureThread.quitSafely(); } catch (Exception ignored) {}
            captureThread = null;
        }
        if (wasActive && notifyReason != null) {
            MonitorService.notifyScreenShareStatus(false, notifyReason);
        }
    }

    @Override
    public void onDestroy() {
        stopCapture("Perkhidmatan skrin dihentikan");
        super.onDestroy();
    }
}
