package com.pantauanak.child;

import android.util.Base64;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.SSLSocketFactory;

/**
 * Lightweight RFC 6455 WebSocket client supporting ws:// and wss:// with background write queue
 * so sendText() is 100% safe to call from the Android Main UI thread.
 */
public class WebSocketClient {
    public interface Listener {
        void onOpen();
        void onMessage(String text);
        void onClose(String reason);
    }

    private final URI uri;
    private final Listener listener;
    private final SecureRandom random = new SecureRandom();
    private final Object writeLock = new Object();
    private final ExecutorService sendExecutor = Executors.newSingleThreadExecutor();

    private volatile boolean connecting = false;
    private volatile boolean open = false;
    private volatile boolean closed = false;
    private Socket socket;
    private OutputStream out;

    public WebSocketClient(String url, Listener listener) {
        this.uri = URI.create(url);
        this.listener = listener;
    }

    public boolean isOpen() {
        return open && !closed;
    }

    public boolean isActive() {
        return (connecting || open) && !closed;
    }

    public void connectAsync() {
        connecting = true;
        Thread t = new Thread(this::runLoop, "PantauWS");
        t.setDaemon(true);
        t.start();
    }

    private void runLoop() {
        try {
            boolean secure = "wss".equalsIgnoreCase(uri.getScheme());
            String host = uri.getHost();
            int port = uri.getPort();
            if (port == -1) port = secure ? 443 : 80;

            String path = uri.getRawPath();
            if (path == null || path.isEmpty()) path = "/";
            if (uri.getRawQuery() != null && !uri.getRawQuery().isEmpty()) {
                path += "?" + uri.getRawQuery();
            }

            if (secure) {
                socket = SSLSocketFactory.getDefault().createSocket(host, port);
            } else {
                socket = new Socket();
                socket.connect(new InetSocketAddress(host, port), 12000);
            }
            socket.setTcpNoDelay(true);

            InputStream in = new BufferedInputStream(socket.getInputStream(), 16384);
            out = socket.getOutputStream();

            byte[] keyBytes = new byte[16];
            random.nextBytes(keyBytes);
            String wsKey = Base64.encodeToString(keyBytes, Base64.NO_WRAP);

            String hostHeader = (port == 80 && !secure) || (port == 443 && secure)
                ? host : host + ":" + port;

            String handshake =
                "GET " + path + " HTTP/1.1\r\n" +
                "Host: " + hostHeader + "\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Key: " + wsKey + "\r\n" +
                "Sec-WebSocket-Version: 13\r\n\r\n";

            out.write(handshake.getBytes(StandardCharsets.US_ASCII));
            out.flush();

            String statusLine = readLine(in);
            if (statusLine == null || !statusLine.contains("101")) {
                throw new IOException("Handshake gagal: " + statusLine);
            }
            String header;
            while ((header = readLine(in)) != null && !header.isEmpty()) {
                // ignore
            }

            connecting = false;
            open = true;
            if (listener != null) listener.onOpen();

            while (!closed) {
                int b0 = in.read();
                if (b0 == -1) break;
                int b1 = in.read();
                if (b1 == -1) break;

                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7F;
                if (len == 126) {
                    len = ((in.read() & 0xFF) << 8) | (in.read() & 0xFF);
                } else if (len == 127) {
                    len = 0;
                    for (int i = 0; i < 8; i++) {
                        len = (len << 8) | (in.read() & 0xFF);
                    }
                }

                byte[] maskKey = null;
                if (masked) {
                    maskKey = readExact(in, 4);
                }

                if (len > 8 * 1024 * 1024) {
                    throw new IOException("Frame terlalu besar");
                }
                byte[] payload = readExact(in, (int) len);
                if (masked && maskKey != null) {
                    for (int i = 0; i < payload.length; i++) {
                        payload[i] = (byte) (payload[i] ^ maskKey[i % 4]);
                    }
                }

                if (opcode == 0x1) {
                    String text = new String(payload, StandardCharsets.UTF_8);
                    if (listener != null) listener.onMessage(text);
                } else if (opcode == 0x8) {
                    break;
                } else if (opcode == 0x9) {
                    final byte[] pongPayload = payload;
                    sendExecutor.execute(() -> {
                        try { sendFrame(0xA, pongPayload); } catch (Exception ignored) {}
                    });
                }
            }
        } catch (Exception e) {
            connecting = false;
            if (!closed && listener != null) {
                listener.onClose(e.getMessage() != null ? e.getMessage() : "Terputus");
            }
            closeQuietly();
            return;
        }
        connecting = false;
        closeQuietly();
        if (listener != null) listener.onClose("Ditutup");
    }

    /** Safe to call from any thread (including Android Main UI thread). */
    public boolean sendText(String text) {
        if (!isOpen() || text == null) return false;
        try {
            sendExecutor.execute(() -> {
                if (!isOpen()) return;
                try {
                    sendFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
                } catch (Exception e) {
                    close();
                }
            });
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void sendFrame(int opcode, byte[] payload) throws IOException {
        synchronized (writeLock) {
            if (out == null || closed) throw new IOException("Closed");
            ByteArrayOutputStream frame = new ByteArrayOutputStream(payload.length + 14);
            frame.write(0x80 | (opcode & 0x0F));
            int len = payload.length;
            if (len <= 125) {
                frame.write(0x80 | len);
            } else if (len <= 65535) {
                frame.write(0x80 | 126);
                frame.write((len >>> 8) & 0xFF);
                frame.write(len & 0xFF);
            } else {
                frame.write(0x80 | 127);
                for (int i = 7; i >= 0; i--) {
                    frame.write((int) ((len >>> (8 * i)) & 0xFF));
                }
            }
            byte[] mask = new byte[4];
            random.nextBytes(mask);
            frame.write(mask);
            for (int i = 0; i < payload.length; i++) {
                frame.write(payload[i] ^ mask[i % 4]);
            }
            out.write(frame.toByteArray());
            out.flush();
        }
    }

    public void close() {
        closed = true;
        connecting = false;
        open = false;
        closeQuietly();
        try { sendExecutor.shutdownNow(); } catch (Exception ignored) {}
    }

    private void closeQuietly() {
        open = false;
        connecting = false;
        try {
            if (socket != null) socket.close();
        } catch (Exception ignored) {}
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
        }
        if (c == -1 && buf.size() == 0) return null;
        return buf.toString("UTF-8");
    }

    private static byte[] readExact(InputStream in, int length) throws IOException {
        byte[] out = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(out, offset, length - offset);
            if (n == -1) throw new EOFException("Stream tamat");
            offset += n;
        }
        return out;
    }
}
