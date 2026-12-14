const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const { Queries, verifyPassword, todayStr } = require('./db');
const { DeviceSimulator } = require('./simulator');

const PORT = Number(process.env.PORT || 3080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const APK_PATH = path.join(__dirname, '..', '..', 'android-app', 'build', 'PantauAnak.apk');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.apk': 'application/vnd.android.package-archive'
};

// Connected WebSocket registries
const parentSockets = new Map(); // parentId -> Set<ws>
const deviceSockets = new Map(); // deviceId -> ws

const hub = {
  broadcastToParent(parentId, payload) {
    const set = parentSockets.get(parentId);
    if (!set || set.size === 0) return;
    const msg = JSON.stringify(payload);
    for (const ws of set) {
      if (ws.readyState === 1) {
        try {
          ws.send(msg);
        } catch {}
      }
    }
  },

  sendToDevice(deviceId, payload) {
    if (simulator.isRunning(deviceId)) {
      return simulator.handleCommand(deviceId, payload);
    }
    const ws = deviceSockets.get(deviceId);
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
};

const simulator = new DeviceSimulator(hub);

function getLocalIPs() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload terlalu besar'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON tidak sah'));
      }
    });
    req.on('error', reject);
  });
}

function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/pantau_token=([a-f0-9]+)/i);
  return match ? match[1] : null;
}

function requireParent(req, res) {
  const token = extractToken(req);
  const parent = Queries.getSessionParent(token);
  if (!parent) {
    sendJson(res, 401, { error: 'Sesi tamat atau tidak log masuk.' });
    return null;
  }
  return { parent, token };
}

function serveStatic(req, res, pathname) {
  if (pathname === '/download/PantauAnak.apk') {
    if (!fs.existsSync(APK_PATH)) {
      return sendJson(res, 404, { error: 'Fail APK belum dibina lagi.' });
    }
    const stat = fs.statSync(APK_PATH);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES['.apk'],
      'Content-Length': stat.size,
      'Content-Disposition': 'attachment; filename="PantauAnak.apk"'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(APK_PATH).pipe(res);
    return;
  }

  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, filePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(fallback).pipe(res);
    return;
  }

  const ext = path.extname(fullPath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
    });
    return res.end();
  }

  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    // Public API endpoints
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        apkReady: fs.existsSync(APK_PATH),
        time: Date.now()
      });
    }

    if (pathname === '/api/server-info' && req.method === 'GET') {
      return sendJson(res, 200, {
        port: PORT,
        localIps: getLocalIPs(),
        apkReady: fs.existsSync(APK_PATH),
        apkUrl: '/download/PantauAnak.apk'
      });
    }

    if (pathname === '/api/auth/register' && req.method === 'POST') {
      const { name, email, password } = await readJsonBody(req);
      if (!name || !email || !password || password.length < 6) {
        return sendJson(res, 400, { error: 'Sila isi nama, emel dan kata laluan (minimum 6 aksara).' });
      }
      if (Queries.findParentByEmail(email)) {
        return sendJson(res, 409, { error: 'Emel ini sudah didaftarkan.' });
      }
      const parent = Queries.createParent(name, email, password);
      const token = Queries.createSession(parent.id);
      return sendJson(res, 201, { token, parent });
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const { email, password } = await readJsonBody(req);
      const user = Queries.findParentByEmail(email || '');
      if (!user || !verifyPassword(password || '', user.password_hash)) {
        return sendJson(res, 401, { error: 'Emel atau kata laluan salah.' });
      }
      const token = Queries.createSession(user.id);
      return sendJson(res, 200, {
        token,
        parent: { id: user.id, name: user.name, email: user.email }
      });
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = extractToken(req);
      if (token) Queries.deleteSession(token);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const auth = requireParent(req, res);
      if (!auth) return;
      return sendJson(res, 200, { parent: auth.parent });
    }

    // Android Child App pairing endpoint
    if (pathname === '/api/pair' && req.method === 'POST') {
      const { pairingCode, model, androidVersion } = await readJsonBody(req);
      if (!pairingCode) return sendJson(res, 400, { error: 'Kod pasangan diperlukan.' });
      const result = Queries.pairByCode(pairingCode, model, androidVersion);
      if (result.error) return sendJson(res, 400, { error: result.error });

      const dev = Queries.getDeviceWithPolicy(result.deviceId);
      hub.broadcastToParent(dev.parentId, { type: 'device_update', device: dev });
      return sendJson(res, 200, result);
    }

    // Protected Parent API routes
    if (pathname === '/api/devices' && req.method === 'GET') {
      const auth = requireParent(req, res);
      if (!auth) return;
      return sendJson(res, 200, { devices: Queries.listDevicesForParent(auth.parent.id) });
    }

    if (pathname === '/api/devices' && req.method === 'POST') {
      const auth = requireParent(req, res);
      if (!auth) return;
      const { name, simulated } = await readJsonBody(req);
      if (!name || !name.trim()) return sendJson(res, 400, { error: 'Sila masukkan nama anak / peranti.' });
      const device = Queries.createDevice(auth.parent.id, name.trim(), Boolean(simulated));
      if (simulated) {
        simulator.start(device.id);
      }
      return sendJson(res, 201, { device: Queries.getDeviceWithPolicy(device.id) });
    }

    // Per-device routes: /api/devices/:id/...
    const devMatch = pathname.match(/^\/api\/devices\/([^/]+)(?:\/([^/]+))?$/);
    if (devMatch) {
      const auth = requireParent(req, res);
      if (!auth) return;
      const deviceId = devMatch[1];
      const action = devMatch[2] || '';
      const existing = Queries.getDeviceById(deviceId);
      if (!existing || existing.parent_id !== auth.parent.id) {
        return sendJson(res, 404, { error: 'Peranti tidak dijumpai.' });
      }

      if (!action && req.method === 'GET') {
        return sendJson(res, 200, { device: Queries.getDeviceWithPolicy(deviceId) });
      }

      if (!action && req.method === 'DELETE') {
        simulator.stop(deviceId);
        const ws = deviceSockets.get(deviceId);
        if (ws) {
          try {
            ws.close();
          } catch {}
          deviceSockets.delete(deviceId);
        }
        Queries.deleteDevice(deviceId, auth.parent.id);
        return sendJson(res, 200, { ok: true });
      }

      if (action === 'regenerate-code' && req.method === 'POST') {
        const updated = Queries.regeneratePairingCode(deviceId, auth.parent.id);
        return sendJson(res, 200, { device: updated });
      }

      if (action === 'policy' && req.method === 'PUT') {
        const body = await readJsonBody(req);
        const policy = Queries.updatePolicy(deviceId, body);
        Queries.addLog(
          deviceId,
          'policy',
          '',
          '',
          `Dasar dikemas kini (Had: ${policy.dailyLimitMinutes} min, Sekatan: ${policy.blockedApps.length} app${policy.devicePaused ? ', DIJEDA' : ''})`
        );
        hub.sendToDevice(deviceId, { type: 'policy_update', policy });
        const dev = Queries.getDeviceWithPolicy(deviceId);
        hub.broadcastToParent(auth.parent.id, { type: 'device_update', device: dev });
        return sendJson(res, 200, { policy, device: dev });
      }

      if (action === 'usage' && req.method === 'GET') {
        const dateStr = urlObj.searchParams.get('date') || todayStr();
        return sendJson(res, 200, Queries.getUsageReport(deviceId, dateStr));
      }

      if (action === 'logs' && req.method === 'GET') {
        return sendJson(res, 200, { logs: Queries.getLogs(deviceId, 80) });
      }

      if (action === 'locations' && req.method === 'GET') {
        return sendJson(res, 200, { locations: Queries.getLocationHistory(deviceId, 30) });
      }

      if (action === 'command' && req.method === 'POST') {
        const { command, payload } = await readJsonBody(req);
        const allowed = ['start_screen_share', 'stop_screen_share', 'request_location', 'ring_alert'];
        if (!allowed.includes(command)) {
          return sendJson(res, 400, { error: 'Arahan tidak sah.' });
        }
        const delivered = hub.sendToDevice(deviceId, { type: command, ...(payload || {}) });
        if (command === 'stop_screen_share') {
          Queries.setScreenSharing(deviceId, false);
          hub.broadcastToParent(auth.parent.id, {
            type: 'device_update',
            device: Queries.getDeviceWithPolicy(deviceId)
          });
        }
        return sendJson(res, 200, { ok: true, delivered });
      }
    }

    // Serve static Parent Portal files
    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Laluan tidak dijumpai.' });
  } catch (err) {
    console.error('[HTTP Error]', err);
    sendJson(res, 500, { error: err.message || 'Ralat pelayan dalaman.' });
  }
});

// WebSocket Hub
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 5 * 1024 * 1024 });

wss.on('connection', (ws, req) => {
  const urlObj = new URL(req.url, 'http://localhost');
  const role = urlObj.searchParams.get('role');
  const token = urlObj.searchParams.get('token');

  if (role === 'parent') {
    const parent = Queries.getSessionParent(token);
    if (!parent) {
      ws.close(4001, 'Unauthorized');
      return;
    }
    if (!parentSockets.has(parent.id)) parentSockets.set(parent.id, new Set());
    parentSockets.get(parent.id).add(ws);
    ws.isAlive = true;

    ws.send(
      JSON.stringify({
        type: 'init',
        devices: Queries.listDevicesForParent(parent.id)
      })
    );

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      } catch {}
    });

    ws.on('close', () => {
      const set = parentSockets.get(parent.id);
      if (set) {
        set.delete(ws);
        if (set.size === 0) parentSockets.delete(parent.id);
      }
    });
    return;
  }

  if (role === 'device') {
    const dev = Queries.getDeviceByToken(token);
    if (!dev) {
      ws.close(4001, 'Invalid device token');
      return;
    }
    const deviceId = dev.id;
    const parentId = dev.parent_id;

    // Close previous socket for this device if any
    const prev = deviceSockets.get(deviceId);
    if (prev && prev !== ws) {
      try {
        prev.close();
      } catch {}
    }

    deviceSockets.set(deviceId, ws);
    ws.isAlive = true;
    Queries.setDeviceOnline(deviceId, true);
    Queries.addLog(deviceId, 'online', '', '', 'Peranti anak disambungkan secara langsung');

    // Send latest policy immediately
    ws.send(
      JSON.stringify({
        type: 'policy_update',
        policy: Queries.getPolicy(deviceId)
      })
    );

    hub.broadcastToParent(parentId, {
      type: 'device_update',
      device: Queries.getDeviceWithPolicy(deviceId)
    });

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        switch (msg.type) {
          case 'ping':
            ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
            break;

          case 'telemetry':
            Queries.updateDeviceTelemetry(deviceId, {
              packageName: msg.packageName || '',
              appName: msg.appName || msg.packageName || '',
              activityTitle: msg.activityTitle || '',
              screenOn: msg.screenOn !== false,
              batteryLevel: msg.batteryLevel,
              deltaSeconds: msg.deltaSeconds || 0
            });
            hub.broadcastToParent(parentId, {
              type: 'device_update',
              device: Queries.getDeviceWithPolicy(deviceId)
            });
            break;

          case 'usage_sync': {
            const dateStr = msg.date || todayStr();
            const items = Array.isArray(msg.apps) ? msg.apps : [];
            for (const item of items) {
              if (item.packageName && item.secondsUsed >= 0) {
                Queries.upsertUsage(deviceId, dateStr, item.packageName, item.appName || item.packageName, item.secondsUsed, true);
              }
            }
            hub.broadcastToParent(parentId, {
              type: 'usage_updated',
              deviceId,
              report: Queries.getUsageReport(deviceId, dateStr)
            });
            break;
          }

          case 'location':
            if (typeof msg.lat === 'number' && typeof msg.lng === 'number') {
              Queries.updateLocation(deviceId, msg.lat, msg.lng, msg.accuracy || 0);
              hub.broadcastToParent(parentId, {
                type: 'device_update',
                device: Queries.getDeviceWithPolicy(deviceId)
              });
            }
            break;

          case 'screen_frame':
            if (msg.data) {
              hub.broadcastToParent(parentId, {
                type: 'screen_frame',
                deviceId,
                mime: msg.mime || 'image/jpeg',
                data: msg.data,
                width: msg.width || 0,
                height: msg.height || 0,
                timestamp: Date.now()
              });
            }
            break;

          case 'screen_share_status':
            Queries.setScreenSharing(deviceId, Boolean(msg.active));
            Queries.addLog(
              deviceId,
              'screen_share',
              '',
              '',
              msg.active ? 'Paparan skrin langsung sedang aktif' : msg.reason || 'Paparan skrin langsung dihentikan'
            );
            hub.broadcastToParent(parentId, {
              type: 'device_update',
              device: Queries.getDeviceWithPolicy(deviceId)
            });
            break;

          case 'blocked_event':
            Queries.addLog(
              deviceId,
              'blocked',
              msg.packageName || '',
              msg.appName || '',
              msg.reason || `Sekatan dikuatkuasakan ke atas ${msg.appName || msg.packageName}`
            );
            hub.broadcastToParent(parentId, {
              type: 'alert',
              deviceId,
              message: msg.reason || `Sekatan: ${msg.appName || msg.packageName}`
            });
            break;

          default:
            break;
        }
      } catch (err) {
        console.error('[WS Device Msg Error]', err.message);
      }
    });

    ws.on('close', () => {
      if (deviceSockets.get(deviceId) === ws) {
        deviceSockets.delete(deviceId);
        Queries.setDeviceOnline(deviceId, false);
        Queries.addLog(deviceId, 'offline', '', '', 'Sambungan peranti anak terputus');
        hub.broadcastToParent(parentId, {
          type: 'device_update',
          device: Queries.getDeviceWithPolicy(deviceId)
        });
      }
    });
    return;
  }

  ws.close(4000, 'Unknown role');
});

// Heartbeat to prune dead sockets
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {}
  });
}, 25000);

server.listen(PORT, HOST, () => {
  const ips = getLocalIPs();
  console.log(`\n🛡️  PantauAnak Portal & Server sedang berjalan!`);
  console.log(`   • Lokal  : http://localhost:${PORT}`);
  for (const ip of ips) {
    console.log(`   • Wi-Fi  : http://${ip}:${PORT}`);
  }
  console.log(`   • Akaun Lalai: ibubapa@pantau.local / pantau123\n`);
});
