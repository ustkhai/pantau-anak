package com.pantauanak.child;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;
import android.widget.Toast;

public class PantauDeviceAdminReceiver extends DeviceAdminReceiver {
    @Override
    public void onEnabled(Context context, Intent intent) {
        Toast.makeText(context, "Perlindungan Nyahpasang (Pentadbir Peranti) telah diaktifkan.", Toast.LENGTH_SHORT).show();
    }

    @Override
    public CharSequence onDisableRequested(Context context, Intent intent) {
        MonitorService.sendTamperAlertPublic("Cubaan menyahaktifkan Pentadbir Peranti (Device Admin) dikesan!");
        return "Menyahaktifkan Pentadbir Peranti akan membenarkan PantauAnak dipadam. Tindakan ini dilaporkan kepada Ibu Bapa.";
    }

    @Override
    public void onDisabled(Context context, Intent intent) {
        MonitorService.sendTamperAlertPublic("Pentadbir Peranti (Device Admin) telah dimatikan pada telefon anak!");
        Toast.makeText(context, "Pentadbir Peranti PantauAnak dinyahaktifkan.", Toast.LENGTH_SHORT).show();
    }
}
