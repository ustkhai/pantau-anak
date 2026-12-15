package com.pantauanak.child;

import android.Manifest;
import android.app.AppOpsManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.Process;
import android.provider.Settings;
import java.net.URLEncoder;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public class MonitorService extends Service {
    private static final String CHANNEL_ID = "pantau_monitor";
    private static final String ALERT_CHANNEL_ID = "pantau_alerts";
    private static final int NOTIF_ID = 101;
    private static final int ALERT_NOTIF_ID = 105;

    private static volatile MonitorService instance;
    public static volatile boolean wsConnected = false;
    public static volatile long settingsUnlockedUntilMs = 0L;

    public static void unlockSettingsFor(long durationMs) {
        settingsUnlockedUntilMs = System.currentTimeMillis() + durationMs;
    }

    private Handler handler;
    private WebSocketClient wsClient;
    private boolean destroyed = false;

    private String lastForegroundPkg = "";
    private String lastForegroundName = "";
    private long lastBlockLaunchMs = 0L;
    private long todayTotalSeconds = 0L;
    private int tickCounter = 0;

    // Live Policy cache
    private int dailyLimitMinutes = 120;
    private boolean bedtimeEnabled = false;
    private String bedtimeStart = "22:00";
    private String bedtimeEnd = "06:30";
    private boolean devicePaused = false;
    private boolean lockSettings = true;
    private int bonusMinutes = 0;
    private String bonusDate = "";
    private final Set<String> blockedApps = new HashSet<>();
    private final Map<String, Integer> appLimits = new HashMap<>();
    private final Map<String, Long> perAppTodaySeconds = new HashMap<>();

    private boolean prevUsageOk = false;
    private boolean prevOverlayOk = false;
    private boolean prevLocOk = false;

    private LocationManager locationManager;
    private final LocationListener locationListener = new LocationListener() {
        @Override
        public void onLocationChanged(Location loc) {
            sendLocation(loc);
        }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
        @Override public void onProviderEnabled(String provider) {}
        @Override public void onProviderDisabled(String provider) {}
    };

    private final Runnable pollRunnable = new Runnable() {
        @Override
        public void run() {
            if (destroyed) return;
            tickCounter++;
            try {
                pollAndEnforce();
                if (tickCounter % 5 == 0) {
                    checkPermissionTamper();
                }
                if (tickCounter % 15 == 1) {
                    syncDailyUsage();
                }
                if (tickCounter % 150 == 3) {
                    syncInstalledApps();
                }
                if (tickCounter % 30 == 2) {
                    fetchAndSendLocation();
                }
            } catch (Exception ignored) {}
            handler.postDelayed(this, 2000);
        }
    };

    public static void sendScreenFrame(String base64Jpeg, int width, int height) {
        MonitorService svc = instance;
        if (svc == null || svc.wsClient == null || !svc.wsClient.isOpen()) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", "screen_frame");
            obj.put("mime", "image/jpeg");
            obj.put("width", width);
            obj.put("height", height);
            obj.put("data", base64Jpeg);
            svc.wsClient.sendText(obj.toString());
        } catch (Exception ignored) {}
    }

    public static void notifyScreenShareStatus(boolean active, String reason) {
        MonitorService svc = instance;
        if (svc == null || svc.wsClient == null || !svc.wsClient.isOpen()) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", "screen_share_status");
            obj.put("active", active);
            obj.put("reason", reason != null ? reason : "");
            svc.wsClient.sendText(obj.toString());
        } catch (Exception ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        handler = new Handler(Looper.getMainLooper());
        loadCachedPolicy();
        startForegroundSafe();
        setupLocationUpdates();
        connectWebSocket();
        handler.postDelayed(pollRunnable, 1500);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!Prefs.isPaired(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startForegroundSafe();
        if (wsClient == null || !wsClient.isOpen()) {
            connectWebSocket();
        }
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        wsConnected = false;
        instance = null;
        if (handler != null) handler.removeCallbacksAndMessages(null);
        if (wsClient != null) wsClient.close();
        if (locationManager != null) {
            try { locationManager.removeUpdates(locationListener); } catch (Exception ignored) {}
        }
        super.onDestroy();
    }

    private void startForegroundSafe() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "Status Perlindungan PantauAnak",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Menunjukkan peranti ini dilindungi secara telus oleh ibu bapa.");
            nm.createNotificationChannel(ch);

            NotificationChannel alertCh = new NotificationChannel(
                ALERT_CHANNEL_ID,
                "Peringatan & Permintaan Ibu Bapa",
                NotificationManager.IMPORTANCE_HIGH
            );
            nm.createNotificationChannel(alertCh);
        }

        Intent openMain = new Intent(this, MainActivity.class);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(this, 0, openMain, piFlags);

        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        Notification notif = nb
            .setContentTitle("PantauAnak Aktif")
            .setContentText("Peranti ini dilindungi & dipantau oleh ibu bapa.")
            .setSmallIcon(R.drawable.ic_shield)
            .setContentIntent(pi)
            .setOngoing(true)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            int fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
            if (hasLocationPermission()) {
                fgsType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
            }
            startForeground(NOTIF_ID, notif, fgsType);
        } else {
            startForeground(NOTIF_ID, notif);
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void connectWebSocket() {
        if (destroyed || !Prefs.isPaired(this)) return;
        try {
            String baseUrl = Prefs.getServerUrl(this);
            String token = Prefs.getDeviceToken(this);
            String wsBase = baseUrl.startsWith("https://")
                ? "wss://" + baseUrl.substring(8)
                : "ws://" + baseUrl.substring(7);
            String fullUrl = wsBase + "/ws?role=device&token=" + URLEncoder.encode(token, "UTF-8");

            if (wsClient != null) wsClient.close();
            wsClient = new WebSocketClient(fullUrl, new WebSocketClient.Listener() {
                @Override
                public void onOpen() {
                    wsConnected = true;
                    handler.post(() -> {
                        syncInstalledApps();
                        syncDailyUsage();
                        fetchAndSendLocation();
                        notifyScreenShareStatus(ScreenCaptureService.isRunning, "");
                    });
                }

                @Override
                public void onMessage(String text) {
                    handler.post(() -> handleServerMessage(text));
                }

                @Override
                public void onClose(String reason) {
                    wsConnected = false;
                    if (!destroyed && Prefs.isPaired(MonitorService.this)) {
                        handler.postDelayed(() -> connectWebSocket(), 5000);
                    }
                }
            });
            wsClient.connectAsync();
        } catch (Exception e) {
            handler.postDelayed(this::connectWebSocket, 5000);
        }
    }

    private void handleServerMessage(String raw) {
        try {
            JSONObject msg = new JSONObject(raw);
            String type = msg.optString("type", "");
            switch (type) {
                case "policy_update": {
                    JSONObject policy = msg.optJSONObject("policy");
                    if (policy != null) {
                        Prefs.savePolicyJson(this, policy.toString());
                        applyPolicyJson(policy);
                    }
                    break;
                }
                case "start_screen_share": {
                    if (ScreenCaptureService.isRunning) {
                        notifyScreenShareStatus(true, "Sudah aktif");
                    } else {
                        requestScreenShareFromUI();
                    }
                    break;
                }
                case "stop_screen_share": {
                    Intent stop = new Intent(this, ScreenCaptureService.class);
                    stop.setAction(ScreenCaptureService.ACTION_STOP);
                    startService(stop);
                    break;
                }
                case "request_location": {
                    fetchAndSendLocation();
                    break;
                }
                case "ring_alert": {
                    String customMsg = msg.optString("message", "").trim();
                    triggerParentAlert(customMsg);
                    break;
                }
            }
        } catch (Exception ignored) {}
    }

    private void requestScreenShareFromUI() {
        Intent req = new Intent(this, MainActivity.class);
        req.putExtra(MainActivity.EXTRA_REQUEST_SCREEN_SHARE, true);
        req.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(this, 7, req, piFlags);

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, ALERT_CHANNEL_ID)
            : new Notification.Builder(this);

        Notification notif = nb
            .setContentTitle("Ibu Bapa Meminta Paparan Skrin")
            .setContentText("Ketik di sini untuk membenarkan perkongsian skrin langsung.")
            .setSmallIcon(R.drawable.ic_shield)
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build();
        nm.notify(ALERT_NOTIF_ID, notif);

        try {
            startActivity(req);
        } catch (Exception ignored) {}
    }

    private void triggerParentAlert(String customMsg) {
        try {
            Uri tone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            Ringtone r = RingtoneManager.getRingtone(getApplicationContext(), tone);
            if (r != null) r.play();
        } catch (Exception ignored) {}

        String body = (customMsg != null && !customMsg.isEmpty())
            ? customMsg
            : "Ibu bapa menghantar isyarat peringatan kepada anda.";

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, ALERT_CHANNEL_ID)
            : new Notification.Builder(this);
        Notification notif = nb
            .setContentTitle("💬 Mesej daripada Ibu Bapa")
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setSmallIcon(R.drawable.ic_shield)
            .setAutoCancel(true)
            .build();
        nm.notify(ALERT_NOTIF_ID + 1, notif);
    }

    private void loadCachedPolicy() {
        String raw = Prefs.getPolicyJson(this);
        if (raw == null || raw.isEmpty()) return;
        try {
            applyPolicyJson(new JSONObject(raw));
        } catch (Exception ignored) {}
    }

    private void applyPolicyJson(JSONObject p) {
        dailyLimitMinutes = p.optInt("dailyLimitMinutes", 120);
        bedtimeEnabled = p.optBoolean("bedtimeEnabled", false);
        bedtimeStart = p.optString("bedtimeStart", "22:00");
        bedtimeEnd = p.optString("bedtimeEnd", "06:30");
        devicePaused = p.optBoolean("devicePaused", false);
        lockSettings = p.optBoolean("lockSettings", true);
        bonusMinutes = p.optInt("bonusMinutes", 0);
        bonusDate = p.optString("bonusDate", "");
        blockedApps.clear();
        JSONArray arr = p.optJSONArray("blockedApps");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String pkg = arr.optString(i, "").trim();
                if (!pkg.isEmpty()) blockedApps.add(pkg);
            }
        }
        appLimits.clear();
        JSONObject limObj = p.optJSONObject("appLimits");
        if (limObj != null) {
            Iterator<String> keys = limObj.keys();
            while (keys.hasNext()) {
                String pkg = keys.next();
                int mins = limObj.optInt(pkg, 0);
                if (mins > 0) appLimits.put(pkg, mins);
            }
        }
    }

    private void pollAndEnforce() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        boolean screenOn = pm == null || pm.isInteractive();

        String fgPkg = detectForegroundPackage();
        if (fgPkg != null && !fgPkg.isEmpty()) {
            lastForegroundPkg = fgPkg;
            lastForegroundName = getAppLabel(fgPkg);
        }

        int battery = getBatteryPercent();

        if (screenOn && !lastForegroundPkg.isEmpty()) {
            if (!lastForegroundPkg.equals(getPackageName())) {
                long curAppSec = perAppTodaySeconds.containsKey(lastForegroundPkg) ? perAppTodaySeconds.get(lastForegroundPkg) : 0L;
                perAppTodaySeconds.put(lastForegroundPkg, curAppSec + 2L);
                todayTotalSeconds += 2L;
            }
            enforcePolicy(lastForegroundPkg, lastForegroundName);
        }

        if (wsClient != null && wsClient.isOpen()) {
            try {
                JSONObject obj = new JSONObject();
                obj.put("type", "telemetry");
                obj.put("packageName", lastForegroundPkg);
                obj.put("appName", lastForegroundName.isEmpty() ? lastForegroundPkg : lastForegroundName);
                obj.put("activityTitle", screenOn ? "Sedang dibuka secara langsung" : "Skrin dikunci");
                obj.put("screenOn", screenOn);
                obj.put("batteryLevel", battery);
                obj.put("deltaSeconds", screenOn ? 2 : 0);
                wsClient.sendText(obj.toString());
            } catch (Exception ignored) {}
        }
    }

    private void enforcePolicy(String pkg, String appName) {
        // Never block ourselves, system UI, settings, or launchers
        if (pkg.equals(getPackageName())
            || pkg.equals("com.android.systemui")
            || pkg.contains("launcher")
            || pkg.contains("trebuchet")
            || pkg.contains("nexuslauncher")) {
            return;
        }

        String blockTitle = null;
        String blockReason = null;
        boolean allowPinUnlock = false;

        boolean isProtectedSettingsPkg =
            pkg.equals("com.android.settings")
            || pkg.equals("com.google.android.packageinstaller")
            || pkg.equals("com.android.packageinstaller")
            || pkg.equals("com.samsung.android.packageinstaller")
            || pkg.equals("com.google.android.permissioncontroller")
            || pkg.equals("com.android.permissioncontroller");

        Calendar calNow = Calendar.getInstance();
        String todayDateStr = String.format(
            Locale.US, "%04d-%02d-%02d",
            calNow.get(Calendar.YEAR), calNow.get(Calendar.MONTH) + 1, calNow.get(Calendar.DAY_OF_MONTH)
        );
        int effectiveDailyLimit = dailyLimitMinutes > 0
            ? dailyLimitMinutes + (todayDateStr.equals(bonusDate) ? bonusMinutes : 0)
            : 0;
        Integer perAppLimitMin = appLimits.get(pkg);
        long appUsedSec = perAppTodaySeconds.containsKey(pkg) ? perAppTodaySeconds.get(pkg) : 0L;

        if (isProtectedSettingsPkg && lockSettings && System.currentTimeMillis() > settingsUnlockedUntilMs) {
            blockTitle = "Tetapan Dikunci oleh Ibu Bapa";
            blockReason = "Akses kepada Tetapan & Kebenaran peranti memerlukan PIN Ibu Bapa.";
            allowPinUnlock = true;
        } else if (devicePaused) {
            blockTitle = "Telefon Dijeda Sementara";
            blockReason = "Ibu bapa telah menjeda penggunaan peranti ini buat sementara waktu.";
        } else if (bedtimeEnabled && isCurrentlyBedtime()) {
            blockTitle = "Waktu Tidur Aktif";
            blockReason = "Waktu tidur (" + bedtimeStart + " – " + bedtimeEnd + ") sedang berkuat kuasa.";
        } else if (effectiveDailyLimit > 0 && (todayTotalSeconds / 60) >= effectiveDailyLimit) {
            blockTitle = "Had Masa Skrin Tamat";
            blockReason = "Had masa skrin harian (" + effectiveDailyLimit + " minit) telah dicapai.";
        } else if (blockedApps.contains(pkg)) {
            blockTitle = "Aplikasi Disekat";
            blockReason = "Akses kepada " + appName + " disekat oleh ibu bapa.";
        } else if (perAppLimitMin != null && perAppLimitMin > 0 && (appUsedSec / 60) >= perAppLimitMin) {
            blockTitle = "Had Masa Aplikasi Tamat";
            blockReason = "Had penggunaan harian untuk " + appName + " (" + perAppLimitMin + " minit) telah tamat.";
        }

        if (blockTitle != null) {
            long now = System.currentTimeMillis();
            if (now - lastBlockLaunchMs > 2200) {
                lastBlockLaunchMs = now;
                Intent i = new Intent(this, BlockActivity.class);
                i.putExtra(BlockActivity.EXTRA_TITLE, blockTitle);
                i.putExtra(BlockActivity.EXTRA_REASON, blockReason);
                i.putExtra(BlockActivity.EXTRA_ALLOW_PIN_UNLOCK, allowPinUnlock);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                try {
                    startActivity(i);
                } catch (Exception ignored) {}

                if (wsClient != null && wsClient.isOpen()) {
                    try {
                        JSONObject ev = new JSONObject();
                        ev.put("type", "blocked_event");
                        ev.put("packageName", pkg);
                        ev.put("appName", appName);
                        ev.put("reason", blockReason);
                        wsClient.sendText(ev.toString());
                    } catch (Exception ignored) {}
                }
            }
        }
    }

    private void checkPermissionTamper() {
        boolean usageOk = false;
        try {
            AppOpsManager appOps = (AppOpsManager) getSystemService(Context.APP_OPS_SERVICE);
            int mode = appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), getPackageName());
            usageOk = (mode == AppOpsManager.MODE_ALLOWED);
        } catch (Exception ignored) {}
        boolean overlayOk = Settings.canDrawOverlays(this);
        boolean locOk = hasLocationPermission();

        if (prevUsageOk && !usageOk) sendTamperAlert("Kebenaran Akses Penggunaan App (Usage Access) telah dimatikan!");
        if (prevOverlayOk && !overlayOk) sendTamperAlert("Kebenaran Papar Atas App (Overlay) telah dimatikan!");
        if (prevLocOk && !locOk) sendTamperAlert("Kebenaran Lokasi GPS telah dimatikan!");

        prevUsageOk = usageOk;
        prevOverlayOk = overlayOk;
        prevLocOk = locOk;
    }

    private void sendTamperAlert(String reason) {
        if (wsClient == null || !wsClient.isOpen()) return;
        try {
            JSONObject ev = new JSONObject();
            ev.put("type", "blocked_event");
            ev.put("packageName", "com.android.settings");
            ev.put("appName", "Amaran Kebenaran");
            ev.put("reason", "⚠️ " + reason);
            wsClient.sendText(ev.toString());
        } catch (Exception ignored) {}
    }

    private boolean isCurrentlyBedtime() {
        try {
            int startMin = parseHHMM(bedtimeStart);
            int endMin = parseHHMM(bedtimeEnd);
            Calendar cal = Calendar.getInstance();
            int nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE);
            if (startMin <= endMin) {
                return nowMin >= startMin && nowMin < endMin;
            } else {
                // Overnight (e.g. 22:00 -> 06:30)
                return nowMin >= startMin || nowMin < endMin;
            }
        } catch (Exception e) {
            return false;
        }
    }

    private int parseHHMM(String s) {
        String[] parts = s.split(":");
        return Integer.parseInt(parts[0]) * 60 + Integer.parseInt(parts[1]);
    }

    private String detectForegroundPackage() {
        UsageStatsManager usm = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) return "";
        long end = System.currentTimeMillis();
        long begin = end - 30_000;
        String latestPkg = "";
        try {
            UsageEvents events = usm.queryEvents(begin, end);
            UsageEvents.Event ev = new UsageEvents.Event();
            while (events.hasNextEvent()) {
                events.getNextEvent(ev);
                int t = ev.getEventType();
                if (t == UsageEvents.Event.MOVE_TO_FOREGROUND
                    || (Build.VERSION.SDK_INT >= 29 && t == UsageEvents.Event.ACTIVITY_RESUMED)) {
                    latestPkg = ev.getPackageName();
                }
            }
        } catch (Exception ignored) {}
        return latestPkg;
    }

    private void syncDailyUsage() {
        UsageStatsManager usm = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) return;
        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        long startOfDay = cal.getTimeInMillis();
        long now = System.currentTimeMillis();

        List<UsageStats> stats = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, startOfDay, now);
        if (stats == null || stats.isEmpty()) return;

        Map<String, Long> totals = new HashMap<>();
        for (UsageStats st : stats) {
            long ms = st.getTotalTimeInForeground();
            if (ms < 5000) continue;
            String pkg = st.getPackageName();
            if (pkg.equals(getPackageName()) || pkg.equals("com.android.systemui")) continue;
            totals.put(pkg, totals.getOrDefault(pkg, 0L) + ms);
        }

        long sumSec = 0L;
        JSONArray arr = new JSONArray();
        for (Map.Entry<String, Long> entry : totals.entrySet()) {
            long sec = entry.getValue() / 1000L;
            sumSec += sec;
            long prevApp = perAppTodaySeconds.containsKey(entry.getKey()) ? perAppTodaySeconds.get(entry.getKey()) : 0L;
            perAppTodaySeconds.put(entry.getKey(), Math.max(prevApp, sec));
            try {
                JSONObject item = new JSONObject();
                item.put("packageName", entry.getKey());
                item.put("appName", getAppLabel(entry.getKey()));
                item.put("secondsUsed", sec);
                arr.put(item);
            } catch (Exception ignored) {}
        }
        todayTotalSeconds = Math.max(todayTotalSeconds, sumSec);

        if (wsClient != null && wsClient.isOpen() && arr.length() > 0) {
            try {
                String dateStr = String.format(
                    Locale.US, "%04d-%02d-%02d",
                    cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH)
                );
                JSONObject payload = new JSONObject();
                payload.put("type", "usage_sync");
                payload.put("date", dateStr);
                payload.put("apps", arr);
                wsClient.sendText(payload.toString());
            } catch (Exception ignored) {}
        }
    }

    private void syncInstalledApps() {
        if (wsClient == null || !wsClient.isOpen()) return;
        new Thread(() -> {
            try {
                PackageManager pm = getPackageManager();
                Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
                mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> resolved = pm.queryIntentActivities(mainIntent, 0);
                Map<String, String> unique = new HashMap<>();
                for (ResolveInfo ri : resolved) {
                    if (ri.activityInfo == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || pkg.equals(getPackageName())) continue;
                    if (!unique.containsKey(pkg)) {
                        CharSequence lbl = ri.loadLabel(pm);
                        unique.put(pkg, (lbl != null && lbl.length() > 0) ? lbl.toString() : pkg);
                    }
                }
                JSONArray arr = new JSONArray();
                for (Map.Entry<String, String> e : unique.entrySet()) {
                    JSONObject item = new JSONObject();
                    item.put("packageName", e.getKey());
                    item.put("appName", e.getValue());
                    arr.put(item);
                }
                JSONObject payload = new JSONObject();
                payload.put("type", "installed_apps");
                payload.put("apps", arr);
                if (wsClient != null && wsClient.isOpen()) {
                    wsClient.sendText(payload.toString());
                }
            } catch (Exception ignored) {}
        }, "PantauAppsSync").start();
    }

    private String getAppLabel(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(ai);
            if (label != null && label.length() > 0) return label.toString();
        } catch (Exception ignored) {}
        return pkg;
    }

    private int getBatteryPercent() {
        try {
            BatteryManager bm = (BatteryManager) getSystemService(Context.BATTERY_SERVICE);
            if (bm != null) {
                return bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
            }
        } catch (Exception ignored) {}
        return -1;
    }

    private void setupLocationUpdates() {
        if (!hasLocationPermission()) return;
        try {
            locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (locationManager == null) return;
            if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 60_000, 25f, locationListener, Looper.getMainLooper());
            }
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 60_000, 25f, locationListener, Looper.getMainLooper());
            }
        } catch (SecurityException ignored) {}
    }

    private void fetchAndSendLocation() {
        if (!hasLocationPermission()) return;
        try {
            if (locationManager == null) {
                locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            }
            if (locationManager == null) return;
            Location best = null;
            for (String p : locationManager.getProviders(true)) {
                Location l = locationManager.getLastKnownLocation(p);
                if (l != null && (best == null || l.getTime() > best.getTime())) {
                    best = l;
                }
            }
            if (best != null) sendLocation(best);
        } catch (SecurityException ignored) {}
    }

    private void sendLocation(Location loc) {
        if (loc == null || wsClient == null || !wsClient.isOpen()) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", "location");
            obj.put("lat", loc.getLatitude());
            obj.put("lng", loc.getLongitude());
            obj.put("accuracy", loc.getAccuracy());
            wsClient.sendText(obj.toString());
        } catch (Exception ignored) {}
    }
}
