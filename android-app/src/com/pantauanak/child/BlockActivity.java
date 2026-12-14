package com.pantauanak.child;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;

public class BlockActivity extends Activity {
    public static final String EXTRA_TITLE = "block_title";
    public static final String EXTRA_REASON = "block_reason";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_block);
        updateUI(getIntent());

        Button homeBtn = findViewById(R.id.btn_go_home);
        homeBtn.setOnClickListener(v -> goHome());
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
        TextView tView = findViewById(R.id.block_title);
        TextView rView = findViewById(R.id.block_reason);
        if (title != null && !title.isEmpty()) tView.setText(title);
        if (reason != null && !reason.isEmpty()) rView.setText(reason);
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
