package com.pantauanak.child;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

public class MessageActivity extends Activity {
    public static final String EXTRA_MESSAGE = "parent_message";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_message);
        setupUI(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        setupUI(intent);
    }

    private void setupUI(Intent intent) {
        String body = intent != null ? intent.getStringExtra(EXTRA_MESSAGE) : null;
        TextView msgView = findViewById(R.id.msg_body);
        if (body != null && !body.isEmpty()) msgView.setText(body);

        EditText replyInput = findViewById(R.id.input_reply);
        replyInput.setText("");

        findViewById(R.id.btn_quick_1).setOnClickListener(v -> replyAndClose("👍 Baik Ibu/Ayah"));
        findViewById(R.id.btn_quick_2).setOnClickListener(v -> replyAndClose("⏳ Sekejap lagi ya"));
        findViewById(R.id.btn_quick_3).setOnClickListener(v -> replyAndClose("📚 Saya sedang belajar"));

        findViewById(R.id.btn_send_reply).setOnClickListener(v -> {
            String txt = replyInput.getText().toString().trim();
            if (txt.isEmpty()) {
                Toast.makeText(this, "Sila taip balasan atau pilih balasan pantas.", Toast.LENGTH_SHORT).show();
                return;
            }
            replyAndClose(txt);
        });

        findViewById(R.id.btn_close_msg).setOnClickListener(v -> replyAndClose("✓ Mesej dibaca"));
    }

    private void replyAndClose(String text) {
        MonitorService.sendChildReply(text);
        Toast.makeText(this, "Balasan dihantar kepada Ibu Bapa!", Toast.LENGTH_SHORT).show();
        finish();
    }
}
