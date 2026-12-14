package com.pantauanak.child;

import android.content.Context;
import android.content.SharedPreferences;

public class Prefs {
    private static final String NAME = "pantau_anak_prefs";
    private static final String KEY_SERVER = "server_url";
    private static final String KEY_TOKEN = "device_token";
    private static final String KEY_DEVICE_ID = "device_id";
    private static final String KEY_DEVICE_NAME = "device_name";
    private static final String KEY_POLICY = "policy_json";

    private static SharedPreferences sp(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(NAME, Context.MODE_PRIVATE);
    }

    public static boolean isPaired(Context ctx) {
        String token = getDeviceToken(ctx);
        String url = getServerUrl(ctx);
        return token != null && !token.isEmpty() && url != null && !url.isEmpty();
    }

    public static void savePairing(Context ctx, String serverUrl, String deviceId, String deviceName, String token) {
        sp(ctx).edit()
            .putString(KEY_SERVER, normalizeUrl(serverUrl))
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_DEVICE_NAME, deviceName)
            .putString(KEY_TOKEN, token)
            .apply();
    }

    public static void clearPairing(Context ctx) {
        sp(ctx).edit()
            .remove(KEY_TOKEN)
            .remove(KEY_DEVICE_ID)
            .remove(KEY_DEVICE_NAME)
            .remove(KEY_POLICY)
            .apply();
    }

    public static String getServerUrl(Context ctx) {
        return sp(ctx).getString(KEY_SERVER, "");
    }

    public static String getDeviceToken(Context ctx) {
        return sp(ctx).getString(KEY_TOKEN, "");
    }

    public static String getDeviceId(Context ctx) {
        return sp(ctx).getString(KEY_DEVICE_ID, "");
    }

    public static String getDeviceName(Context ctx) {
        return sp(ctx).getString(KEY_DEVICE_NAME, "Telefon Anak");
    }

    public static void savePolicyJson(Context ctx, String json) {
        sp(ctx).edit().putString(KEY_POLICY, json).apply();
    }

    public static String getPolicyJson(Context ctx) {
        return sp(ctx).getString(KEY_POLICY, "");
    }

    public static String getParentPin(Context ctx) {
        String raw = getPolicyJson(ctx);
        if (raw != null && !raw.isEmpty()) {
            try {
                org.json.JSONObject obj = new org.json.JSONObject(raw);
                String pin = obj.optString("parentPin", "1234").trim();
                if (pin.length() >= 4) return pin;
            } catch (Exception ignored) {}
        }
        return "1234";
    }

    public static String normalizeUrl(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        if (!s.startsWith("http://") && !s.startsWith("https://")) {
            s = "http://" + s;
        }
        return s;
    }
}
