package com.pantauanak.child;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

public class BlockActivity extends Activity {
    public static final String EXTRA_TITLE = "block_title";
    public static final String EXTRA_REASON = "block_reason";
    public static final String EXTRA_ALLOW_PIN_UNLOCK = "allow_pin_unlock";

    private Button pinUnlockBtn;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_block);

        Button homeBtn = findViewById(R.id.btn_go_home);
        pinUnlockBtn = findViewById(R.id.btn_pin_unlock);

        homeBtn.setOnClickListener(v -> goHome());
        pinUnlockBtn.setOnClickListener(v -> showPinDialog());

        updateUI(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        updateUI(intent);
    }

    private void updateUI(Intent intent) {
        String title = intent != null ? intent.getStringExtra(EXTRA_TITLE) : null;
        String reason = intent != null ? intent.getStringExtra(EXTRA_REASON) : null;
        boolean allowPin = intent != null && intent.getBooleanExtra(EXTRA_ALLOW_PIN_UNLOCK, false);

        TextView tView = findViewById(R.id.block_title);
        TextView rView = findViewById(R.id.block_reason);
        if (title != null && !title.isEmpty()) tView.setText(title);
        if (reason != null && !reason.isEmpty()) rView.setText(reason);
        pinUnlockBtn.setVisibility(allowPin ? View.VISIBLE : View.GONE);
    }

    private void showPinDialog() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        input.setHint("Masukkan PIN Ibu Bapa");
        input.setPadding(40, 30, 40, 30);

        new AlertDialog.Builder(this)
            .setTitle("Pengesahan Ibu Bapa")
            .setMessage("Masukkan PIN Ibu Bapa untuk membuka Tetapan selama 3 minit.")
            .setView(input)
            .setPositiveButton("Sahkan", (dialog, which) -> {
                String entered = input.getText().toString().trim();
                String expected = Prefs.getParentPin(this);
                if (entered.equals(expected)) {
                    MonitorService.unlockSettingsFor(180_000L);
                    Toast.makeText(this, "Tetapan dibuka selama 3 minit untuk Ibu Bapa.", Toast.LENGTH_LONG).show();
                    finish();
                } else {
                    Toast.makeText(this, "PIN Ibu Bapa tidak sah!", Toast.LENGTH_SHORT).show();
                }
            })
            .setNegativeButton("Batal", null)
            .show();
    }

    @Override
    public void onBackPressed() {
        goHome();
    }

    private void goHome() {
        Intent home = new Intent(Intent.ACTION_MAIN);
        home.addCategory(Intent.CATEGORY_HOME);
        home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(home);
        finish();
    }
}
