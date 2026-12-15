package com.pantauanak.child;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.AppOpsManager;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.Process;
import android.provider.Settings;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends Activity {
    public static final String EXTRA_REQUEST_SCREEN_SHARE = "request_screen_share";
    private static final int REQ_LOCATION = 1001;
    private static final int REQ_NOTIF = 1002;
    private static final int REQ_SCREEN_CAPTURE = 1003;

    private LinearLayout cardPairing;
    private LinearLayout cardStatus;
    private EditText inputServerUrl;
    private EditText inputPairingCode;
    private TextView txtPairError;
    private TextView txtDeviceName;
    private TextView txtConnStatus;
    private TextView txtPolicySummary;
    private Button btnPair;
    private Button btnScreenShare;
    private Button btnCheckUpdate;
    private Button btnUnpair;

    private TextView statusUsage;
    private TextView statusOverlay;
    private TextView statusLocation;
    private TextView statusNotif;
    private TextView statusBattery;
    private TextView statusAdmin;
    private Button btnPermAdmin;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        cardPairing = findViewById(R.id.card_pairing);
        cardStatus = findViewById(R.id.card_status);
        inputServerUrl = findViewById(R.id.input_server_url);
        inputPairingCode = findViewById(R.id.input_pairing_code);
        txtPairError = findViewById(R.id.txt_pair_error);
        txtDeviceName = findViewById(R.id.txt_device_name);
        txtConnStatus = findViewById(R.id.txt_conn_status);
        txtPolicySummary = findViewById(R.id.txt_policy_summary);
        btnPair = findViewById(R.id.btn_pair);
        btnScreenShare = findViewById(R.id.btn_screen_share);
        btnCheckUpdate = findViewById(R.id.btn_check_update);
        btnUnpair = findViewById(R.id.btn_unpair);

        statusUsage = findViewById(R.id.status_usage);
        statusOverlay = findViewById(R.id.status_overlay);
        statusLocation = findViewById(R.id.status_location);
        statusNotif = findViewById(R.id.status_notif);
        statusBattery = findViewById(R.id.status_battery);
        statusAdmin = findViewById(R.id.status_admin);
        btnPermAdmin = findViewById(R.id.btn_perm_admin);

        String savedUrl = Prefs.getServerUrl(this);
        if (!savedUrl.isEmpty()) {
            inputServerUrl.setText(savedUrl);
        }

        btnPair.setOnClickListener(v -> doPair());
        btnUnpair.setOnClickListener(v -> requireParentPin("Nyahpaut Peranti", this::doUnpair));
        btnScreenShare.setOnClickListener(v -> toggleScreenShare());
        btnCheckUpdate.setOnClickListener(v -> requireParentPin("Semak Kemas Kini", this::checkForAppUpdate));

        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            TextView verTxt = findViewById(R.id.txt_app_version);
            if (verTxt != null) verTxt.setText("Perlindungan Peranti Anak • v" + pi.versionName);
        } catch (Exception ignored) {}

        findViewById(R.id.btn_perm_usage).setOnClickListener(v ->
            runPermissionAction(hasUsageAccess(), () -> {
                MonitorService.unlockSettingsFor(180_000L);
                startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS));
            }));

        findViewById(R.id.btn_perm_overlay).setOnClickListener(v ->
            runPermissionAction(Settings.canDrawOverlays(this), () -> {
                MonitorService.unlockSettingsFor(180_000L);
                Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getPackageName()));
                startActivity(i);
            }));

        findViewById(R.id.btn_perm_location).setOnClickListener(v ->
            runPermissionAction(hasFullLocationPerm(), () -> {
                MonitorService.unlockSettingsFor(180_000L);
                if (!hasLocationPerm()) {
                    requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                    }, REQ_LOCATION);
                } else if (Build.VERSION.SDK_INT >= 29 && !hasBackgroundLocationPerm()) {
                    requestPermissions(new String[]{
                        Manifest.permission.ACCESS_BACKGROUND_LOCATION
                    }, REQ_LOCATION);
                } else {
                    Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                }
            }));

        findViewById(R.id.btn_perm_notif).setOnClickListener(v ->
            runPermissionAction(hasNotifPerm(), () -> {
                if (Build.VERSION.SDK_INT >= 33) {
                    MonitorService.unlockSettingsFor(180_000L);
                    requestPermissions(new String[]{ Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIF);
                } else {
                    Toast.makeText(this, "Notifikasi sudah aktif.", Toast.LENGTH_SHORT).show();
                }
            }));

        findViewById(R.id.btn_perm_battery).setOnClickListener(v ->
            runPermissionAction(hasBatteryUnrestricted(), () -> {
                MonitorService.unlockSettingsFor(180_000L);
                try {
                    Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                } catch (Exception e) {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                }
            }));

        btnPermAdmin.setOnClickListener(v -> {
            if (isDeviceAdminActive()) {
                requireParentPin("Nyahaktifkan Pentadbir Peranti", () -> {
                    deactivateDeviceAdmin();
                    Toast.makeText(this, "Pentadbir Peranti dimatikan. App kini boleh dipadam.", Toast.LENGTH_LONG).show();
                    btnPermAdmin.postDelayed(this::refreshUI, 300);
                });
            } else {
                MonitorService.unlockSettingsFor(180_000L);
                ComponentName comp = new ComponentName(this, PantauDeviceAdminReceiver.class);
                Intent i = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
                i.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, comp);
                i.putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                    "Mengaktifkan Pentadbir Peranti menghalang anak daripada memadam aplikasi PantauAnak tanpa kebenaran ibu bapa.");
                startActivity(i);
            }
        });

        if (Prefs.isPaired(this)) {
            startMonitorService();
        }
        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshUI();
        if (Prefs.isPaired(this) && hasLocationPerm()) {
            MonitorService.triggerLocationFromForeground();
        }
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent != null && intent.getBooleanExtra(EXTRA_REQUEST_SCREEN_SHARE, false)) {
            intent.removeExtra(EXTRA_REQUEST_SCREEN_SHARE);
            if (!ScreenCaptureService.isRunning && Prefs.isPaired(this)) {
                launchScreenCapturePrompt();
            }
        }
    }

    private void refreshUI() {
        boolean paired = Prefs.isPaired(this);
        cardPairing.setVisibility(paired ? View.GONE : View.VISIBLE);
        cardStatus.setVisibility(paired ? View.VISIBLE : View.GONE);

        if (paired) {
            txtDeviceName.setText(Prefs.getDeviceName(this));
            txtConnStatus.setText(MonitorService.wsConnected
                ? "● Disambung Langsung ke Portal Ibu Bapa"
                : "● Menunggu Sambungan Pelayan...");
            txtConnStatus.setTextColor(MonitorService.wsConnected ? 0xFF4ADE80 : 0xFFFBBF24);
            String screenState = ScreenCaptureService.isRunning
                ? "Sedang Dilihat Ibu Bapa"
                : (ScreenCaptureService.isReady ? "Sedia (Mod Tunggu Sedia — tiada dialog lagi)" : "Tidak Aktif");
            txtPolicySummary.setText("Pelayan: " + Prefs.getServerUrl(this) +
                "\nStatus Skrin Langsung: " + screenState);
            btnScreenShare.setText(ScreenCaptureService.isReady
                ? "⏹ Tamat Sesi Skrin Langsung"
                : "📺 Aktifkan Skrin Langsung (1x Izin)");
        }

        // Permissions checklist
        setPermBadge(statusUsage, hasUsageAccess());
        setPermBadge(statusOverlay, Settings.canDrawOverlays(this));
        if (hasFullLocationPerm()) {
            statusLocation.setText("✓ Dibenarkan (Sepanjang masa)");
            statusLocation.setTextColor(0xFF4ADE80);
        } else if (hasLocationPerm()) {
            statusLocation.setText("⚠ Pilih 'Allow all the time' (Sepanjang masa)");
            statusLocation.setTextColor(0xFFFBBF24);
        } else {
            statusLocation.setText("⚠ Perlu tetapan");
            statusLocation.setTextColor(0xFFFBBF24);
        }
        setPermBadge(statusNotif, hasNotifPerm());
        setPermBadge(statusBattery, hasBatteryUnrestricted());

        boolean adminActive = isDeviceAdminActive();
        statusAdmin.setText(adminActive ? "✓ Dilindungi (Tidak boleh dipadam)" : "⚠ Belum aktif (halang anak padam app)");
        statusAdmin.setTextColor(adminActive ? 0xFF4ADE80 : 0xFFFBBF24);
        btnPermAdmin.setText(adminActive ? "Matikan (PIN)" : "Aktifkan");
    }

    private void setPermBadge(TextView tv, boolean granted) {
        tv.setText(granted ? "✓ Dibenarkan" : "⚠ Perlu tetapan");
        tv.setTextColor(granted ? 0xFF4ADE80 : 0xFFFBBF24);
    }

    private boolean hasUsageAccess() {
        try {
            AppOpsManager appOps = (AppOpsManager) getSystemService(Context.APP_OPS_SERVICE);
            int mode = appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), getPackageName());
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean hasLocationPerm() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasBackgroundLocationPerm() {
        if (Build.VERSION.SDK_INT >= 29) {
            return checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private boolean hasFullLocationPerm() {
        return hasLocationPerm() && hasBackgroundLocationPerm();
    }

    private boolean hasNotifPerm() {
        if (Build.VERSION.SDK_INT >= 33) {
            return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private boolean hasBatteryUnrestricted() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    private boolean isDeviceAdminActive() {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName comp = new ComponentName(this, PantauDeviceAdminReceiver.class);
            return dpm != null && dpm.isAdminActive(comp);
        } catch (Exception e) {
            return false;
        }
    }

    private void deactivateDeviceAdmin() {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName comp = new ComponentName(this, PantauDeviceAdminReceiver.class);
            if (dpm != null && dpm.isAdminActive(comp)) {
                dpm.removeActiveAdmin(comp);
            }
        } catch (Exception ignored) {}
    }

    private void doPair() {
        String rawUrl = inputServerUrl.getText().toString().trim();
        String code = inputPairingCode.getText().toString().trim();
        txtPairError.setVisibility(View.GONE);

        if (rawUrl.isEmpty() || code.length() != 6) {
            txtPairError.setText("Sila masukkan Server URL dan Kod Pasangan 6 digit.");
            txtPairError.setVisibility(View.VISIBLE);
            return;
        }

        final String serverUrl = Prefs.normalizeUrl(rawUrl);
        btnPair.setEnabled(false);
        btnPair.setText("Memautkan...");

        new Thread(() -> {
            try {
                URL url = new URL(serverUrl + "/api/pair");
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setDoOutput(true);

                JSONObject body = new JSONObject();
                body.put("pairingCode", code);
                body.put("model", Build.MANUFACTURER + " " + Build.MODEL);
                body.put("androidVersion", Build.VERSION.RELEASE);

                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }

                int status = conn.getResponseCode();
                InputStream is = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
                BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                JSONObject resp = new JSONObject(sb.toString());

                if (status >= 200 && status < 300) {
                    Prefs.savePairing(
                        this,
                        serverUrl,
                        resp.getString("deviceId"),
                        resp.optString("deviceName", "Telefon Anak"),
                        resp.getString("deviceToken")
                    );
                    if (resp.has("policy") && !resp.isNull("policy")) {
                        Prefs.savePolicyJson(this, resp.getJSONObject("policy").toString());
                    }
                    runOnUiThread(() -> {
                        btnPair.setEnabled(true);
                        btnPair.setText("Pautkan Peranti Sekarang");
                        startMonitorService();
                        refreshUI();
                        Toast.makeText(this, "Berjaya dipautkan ke Portal Ibu Bapa!", Toast.LENGTH_LONG).show();
                    });
                } else {
                    String errMsg = resp.optString("error", "Gagal memautkan (HTTP " + status + ")");
                    runOnUiThread(() -> showPairError(errMsg));
                }
            } catch (Exception e) {
                runOnUiThread(() -> showPairError("Tidak dapat menghubungi pelayan: " + e.getMessage()));
            }
        }).start();
    }

    private void showPairError(String msg) {
        btnPair.setEnabled(true);
        btnPair.setText("Pautkan Peranti Sekarang");
        txtPairError.setText(msg);
        txtPairError.setVisibility(View.VISIBLE);
    }

    private void runPermissionAction(boolean alreadyGranted, Runnable action) {
        if (Prefs.isPaired(this) && alreadyGranted) {
            requireParentPin("Ubah Kebenaran", action);
        } else {
            action.run();
        }
    }

    private void requireParentPin(String title, Runnable onSuccess) {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        input.setHint("Masukkan PIN Ibu Bapa");
        input.setPadding(40, 30, 40, 30);

        new AlertDialog.Builder(this)
            .setTitle("🔒 " + title)
            .setMessage("Tindakan ini dilindungi oleh PIN Ibu Bapa.")
            .setView(input)
            .setPositiveButton("Sahkan", (dialog, which) -> {
                String entered = input.getText().toString().trim();
                if (entered.equals(Prefs.getParentPin(this))) {
                    onSuccess.run();
                } else {
                    Toast.makeText(this, "PIN Ibu Bapa salah!", Toast.LENGTH_SHORT).show();
                }
            })
            .setNegativeButton("Batal", null)
            .show();
    }

    private void doUnpair() {
        KeepAliveJobService.cancel(this);
        deactivateDeviceAdmin();
        Intent stopScreen = new Intent(this, ScreenCaptureService.class);
        stopScreen.setAction(ScreenCaptureService.ACTION_STOP);
        startService(stopScreen);
        stopService(new Intent(this, MonitorService.class));
        Prefs.clearPairing(this);
        refreshUI();
        Toast.makeText(this, "Peranti telah dinyahpaut.", Toast.LENGTH_SHORT).show();
    }

    private void checkForAppUpdate() {
        String serverUrl = Prefs.getServerUrl(this);
        if (serverUrl == null || serverUrl.isEmpty()) {
            Toast.makeText(this, "Alamat pelayan belum ditetapkan.", Toast.LENGTH_SHORT).show();
            return;
        }
        btnCheckUpdate.setEnabled(false);
        btnCheckUpdate.setText("Menyemak kemas kini...");

        new Thread(() -> {
            try {
                PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                int currentCode = pi.versionCode;
                String currentName = pi.versionName;

                URL url = new URL(serverUrl + "/api/app-version");
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                JSONObject meta = new JSONObject(sb.toString());

                int remoteCode = meta.optInt("versionCode", currentCode);
                String remoteName = meta.optString("versionName", currentName);
                String notes = meta.optString("notes", "");
                String apkPath = meta.optString("apkUrl", "/download/PantauAnak.apk");
                String fullApkUrl = apkPath.startsWith("http") ? apkPath : (serverUrl + apkPath);

                runOnUiThread(() -> {
                    btnCheckUpdate.setEnabled(true);
                    btnCheckUpdate.setText("🔄 Semak & Kemas Kini App");

                    if (remoteCode > currentCode) {
                        new AlertDialog.Builder(this)
                            .setTitle("Kemas Kini Tersedia (v" + remoteName + ")")
                            .setMessage("Versi semasa: v" + currentName + "\nVersi baharu: v" + remoteName +
                                (notes.isEmpty() ? "" : "\n\nPerubahan:\n" + notes))
                            .setPositiveButton("Muat Turun & Pasang", (d, w) -> downloadAndInstallApk(fullApkUrl))
                            .setNegativeButton("Nanti", null)
                            .show();
                    } else {
                        new AlertDialog.Builder(this)
                            .setTitle("Sudah Versi Terkini")
                            .setMessage("PantauAnak sudah menggunakan versi terkini (v" + currentName + ").")
                            .setPositiveButton("OK", null)
                            .setNeutralButton("Pasang Semula", (d, w) -> downloadAndInstallApk(fullApkUrl))
                            .show();
                    }
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    btnCheckUpdate.setEnabled(true);
                    btnCheckUpdate.setText("🔄 Semak & Kemas Kini App");
                    Toast.makeText(this, "Gagal menyemak kemas kini: " + e.getMessage(), Toast.LENGTH_LONG).show();
                });
            }
        }).start();
    }

    private void downloadAndInstallApk(String apkUrl) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
            MonitorService.unlockSettingsFor(180_000L);
            Toast.makeText(this, "Sila benarkan 'Install unknown apps' untuk PantauAnak dahulu, kemudian cuba lagi.", Toast.LENGTH_LONG).show();
            Intent perm = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()));
            startActivity(perm);
            return;
        }

        btnCheckUpdate.setEnabled(false);
        btnCheckUpdate.setText("Memuat turun APK...");

        new Thread(() -> {
            try {
                URL url = new URL(apkUrl);
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                File outFile = ApkFileProvider.getUpdateApkFile(this);
                try (InputStream is = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(outFile)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                    }
                }

                runOnUiThread(() -> {
                    btnCheckUpdate.setEnabled(true);
                    btnCheckUpdate.setText("🔄 Semak & Kemas Kini App");
                    // Unlock Settings/PackageInstaller lock for 3 min so update proceeds smoothly
                    MonitorService.unlockSettingsFor(180_000L);

                    Uri apkUri = ApkFileProvider.getUpdateApkUri();
                    Intent install = new Intent(Intent.ACTION_VIEW);
                    install.setDataAndType(apkUri, "application/vnd.android.package-archive");
                    install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(install);
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    btnCheckUpdate.setEnabled(true);
                    btnCheckUpdate.setText("🔄 Semak & Kemas Kini App");
                    Toast.makeText(this, "Gagal memuat turun kemas kini: " + e.getMessage(), Toast.LENGTH_LONG).show();
                });
            }
        }).start();
    }

    private void startMonitorService() {
        Intent svc = new Intent(this, MonitorService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }
    }

    private void toggleScreenShare() {
        if (ScreenCaptureService.isReady) {
            requireParentPin("Tamat Sesi Skrin", () -> {
                Intent stop = new Intent(this, ScreenCaptureService.class);
                stop.setAction(ScreenCaptureService.ACTION_STOP);
                startService(stop);
                btnScreenShare.postDelayed(this::refreshUI, 400);
            });
        } else {
            launchScreenCapturePrompt();
        }
    }

    private void launchScreenCapturePrompt() {
        MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mpm != null) {
            startActivityForResult(mpm.createScreenCaptureIntent(), REQ_SCREEN_CAPTURE);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_SCREEN_CAPTURE) {
            if (resultCode == RESULT_OK && data != null) {
                Intent svc = new Intent(this, ScreenCaptureService.class);
                svc.setAction(ScreenCaptureService.ACTION_START);
                svc.putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, resultCode);
                svc.putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, data);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc);
                } else {
                    startService(svc);
                }
                Toast.makeText(this, "Perkongsian skrin langsung bermula.", Toast.LENGTH_SHORT).show();
            } else {
                MonitorService.notifyScreenShareStatus(false, "Kebenaran perkongsian skrin dibatalkan");
                Toast.makeText(this, "Perkongsian skrin dibatalkan.", Toast.LENGTH_SHORT).show();
            }
            btnScreenShare.postDelayed(this::refreshUI, 500);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        refreshUI();
        btnPermAdmin.setOnClickListener(v -> {
            if (isDeviceAdminActive()) {
                requireParentPin("Nyahaktifkan Pentadbir Peranti", () -> {
                    deactivateDeviceAdmin();
                    Toast.makeText(this, "Pentadbir Peranti dimatikan. App kini boleh dipadam.", Toast.LENGTH_LONG).show();
                    btnPermAdmin.postDelayed(this::refreshUI, 300);
                });
            } else {
                MonitorService.unlockSettingsFor(180_000L);
                ComponentName comp = new ComponentName(this, PantauDeviceAdminReceiver.class);
                Intent i = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
                i.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, comp);
                i.putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                    "Mengaktifkan Pentadbir Peranti menghalang anak daripada memadam aplikasi PantauAnak tanpa kebenaran ibu bapa.");
                startActivity(i);
            }
        });

        if (Prefs.isPaired(this)) {
            startMonitorService();
        }
    }
}
