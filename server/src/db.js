const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'pantau_anak.db');

const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS parents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    parent_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (parent_id) REFERENCES parents(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    parent_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    model TEXT DEFAULT '',
    android_version TEXT DEFAULT '',
    device_token TEXT UNIQUE,
    pairing_code TEXT UNIQUE,
    pairing_expires_at INTEGER DEFAULT 0,
    is_paired INTEGER DEFAULT 0,
    online INTEGER DEFAULT 0,
    is_simulated INTEGER DEFAULT 0,
    current_app_pkg TEXT DEFAULT '',
    current_app_name TEXT DEFAULT '',
    current_activity_title TEXT DEFAULT '',
    screen_on INTEGER DEFAULT 1,
    battery_level INTEGER DEFAULT -1,
    screen_sharing INTEGER DEFAULT 0,
    last_seen_at INTEGER DEFAULT 0,
    last_lat REAL,
    last_lng REAL,
    last_loc_accuracy REAL,
    last_loc_at INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (parent_id) REFERENCES parents(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS policies (
    device_id TEXT PRIMARY KEY,
    daily_limit_minutes INTEGER DEFAULT 120,
    bedtime_enabled INTEGER DEFAULT 1,
    bedtime_start TEXT DEFAULT '22:00',
    bedtime_end TEXT DEFAULT '06:30',
    blocked_apps_json TEXT DEFAULT '[]',
    device_paused INTEGER DEFAULT 0,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS usage_daily (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    date_str TEXT NOT NULL,
    package_name TEXT NOT NULL,
    app_name TEXT NOT NULL,
    seconds_used INTEGER DEFAULT 0,
    last_used_at INTEGER DEFAULT 0,
    UNIQUE(device_id, date_str, package_name),
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    package_name TEXT DEFAULT '',
    app_name TEXT DEFAULT '',
    detail TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS location_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    accuracy REAL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_logs_device_time ON activity_logs(device_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_usage_device_date ON usage_daily(device_id, date_str);
  CREATE INDEX IF NOT EXISTS idx_loc_device_time ON location_history(device_id, created_at DESC);
`);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const [salt, key] = String(stored).split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(derived, 'hex'));
}

function todayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function generatePairingCode() {
  return String(crypto.randomInt(100000, 999999));
}

function generateToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

// Safe column migrations for existing databases
try { db.exec("ALTER TABLE policies ADD COLUMN parent_pin TEXT DEFAULT '1234'"); } catch {}
try { db.exec("ALTER TABLE policies ADD COLUMN lock_settings INTEGER DEFAULT 1"); } catch {}

// Seed default parent account if database is empty
const parentCount = db.prepare('SELECT COUNT(*) as c FROM parents').get().c;
if (parentCount === 0) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO parents (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)'
  ).run('Ibu Bapa', 'ibubapa@pantau.local', hashPassword('pantau123'), now);
}

// Reset stale online/screen_sharing flags on server restart
db.prepare('UPDATE devices SET online = 0, screen_sharing = 0').run();

const Queries = {
  // Auth
  createParent(name, email, password) {
    const now = Date.now();
    const res = db
      .prepare('INSERT INTO parents (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(name.trim(), email.trim().toLowerCase(), hashPassword(password), now);
    return { id: Number(res.lastInsertRowid), name: name.trim(), email: email.trim().toLowerCase() };
  },

  findParentByEmail(email) {
    return db.prepare('SELECT * FROM parents WHERE email = ?').get(email.trim().toLowerCase());
  },

  findParentById(id) {
    return db.prepare('SELECT id, name, email, created_at FROM parents WHERE id = ?').get(id);
  },

  createSession(parentId) {
    const token = generateToken(32);
    const now = Date.now();
    const expiresAt = now + 30 * 24 * 60 * 60 * 1000;
    db.prepare('INSERT INTO sessions (token, parent_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      token,
      parentId,
      now,
      expiresAt
    );
    return token;
  },

  getSessionParent(token) {
    if (!token) return null;
    const row = db
      .prepare(
        `SELECT p.id, p.name, p.email, s.expires_at
         FROM sessions s JOIN parents p ON p.id = s.parent_id
         WHERE s.token = ?`
      )
      .get(token);
    if (!row || row.expires_at < Date.now()) return null;
    return { id: row.id, name: row.name, email: row.email };
  },

  deleteSession(token) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  },

  // Devices
  createDevice(parentId, name, isSimulated = false) {
    const id = 'dev_' + generateToken(6);
    let pairingCode = generatePairingCode();
    while (db.prepare('SELECT id FROM devices WHERE pairing_code = ?').get(pairingCode)) {
      pairingCode = generatePairingCode();
    }
    const now = Date.now();
    const expiresAt = now + 24 * 60 * 60 * 1000;
    const deviceToken = generateToken(24);

    db.prepare(
      `INSERT INTO devices (id, parent_id, name, device_token, pairing_code, pairing_expires_at, is_paired, is_simulated, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, parentId, name.trim(), deviceToken, pairingCode, expiresAt, isSimulated ? 1 : 0, isSimulated ? 1 : 0, now);

    db.prepare(
      `INSERT INTO policies (device_id, daily_limit_minutes, bedtime_enabled, bedtime_start, bedtime_end, blocked_apps_json, device_paused, updated_at)
       VALUES (?, 120, 1, '22:00', '06:30', '[]', 0, ?)`
    ).run(id, now);

    return Queries.getDeviceWithPolicy(id);
  },

  regeneratePairingCode(deviceId, parentId) {
    let pairingCode = generatePairingCode();
    while (db.prepare('SELECT id FROM devices WHERE pairing_code = ?').get(pairingCode)) {
      pairingCode = generatePairingCode();
    }
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    db.prepare('UPDATE devices SET pairing_code = ?, pairing_expires_at = ? WHERE id = ? AND parent_id = ?').run(
      pairingCode,
      expiresAt,
      deviceId,
      parentId
    );
    return Queries.getDeviceWithPolicy(deviceId);
  },

  pairByCode(pairingCode, model, androidVersion) {
    const dev = db.prepare('SELECT * FROM devices WHERE pairing_code = ?').get(String(pairingCode).trim());
    if (!dev) return { error: 'Kod pasangan tidak sah.' };
    if (dev.pairing_expires_at && dev.pairing_expires_at < Date.now() && !dev.is_paired) {
      return { error: 'Kod pasangan telah tamat tempoh. Sila jana kod baru di portal.' };
    }
    const newToken = dev.device_token || generateToken(24);
    db.prepare(
      `UPDATE devices
       SET is_paired = 1, model = ?, android_version = ?, device_token = ?, last_seen_at = ?
       WHERE id = ?`
    ).run(model || 'Android', androidVersion || '', newToken, Date.now(), dev.id);
    Queries.addLog(dev.id, 'paired', '', '', `Peranti dipautkan (${model || 'Android'})`);
    return {
      deviceId: dev.id,
      deviceName: dev.name,
      deviceToken: newToken,
      policy: Queries.getPolicy(dev.id)
    };
  },

  getDeviceByToken(token) {
    return db.prepare('SELECT * FROM devices WHERE device_token = ?').get(token);
  },

  getDeviceById(id) {
    return db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  },

  getPolicy(deviceId) {
    const p = db.prepare('SELECT * FROM policies WHERE device_id = ?').get(deviceId);
    if (!p) return null;
    let blockedApps = [];
    try {
      blockedApps = JSON.parse(p.blocked_apps_json || '[]');
    } catch {}
    return {
      deviceId: p.device_id,
      dailyLimitMinutes: p.daily_limit_minutes,
      bedtimeEnabled: Boolean(p.bedtime_enabled),
      bedtimeStart: p.bedtime_start,
      bedtimeEnd: p.bedtime_end,
      blockedApps,
      devicePaused: Boolean(p.device_paused),
      parentPin: p.parent_pin || '1234',
      lockSettings: p.lock_settings !== undefined ? Boolean(p.lock_settings) : true,
      updatedAt: p.updated_at
    };
  },

  updatePolicy(deviceId, updates) {
    const current = Queries.getPolicy(deviceId);
    if (!current) return null;
    const rawPin = updates.parentPin !== undefined ? String(updates.parentPin).replace(/\D/g, '').slice(0, 8) : current.parentPin;
    const next = {
      dailyLimitMinutes:
        updates.dailyLimitMinutes !== undefined ? Math.max(0, Number(updates.dailyLimitMinutes)) : current.dailyLimitMinutes,
      bedtimeEnabled: updates.bedtimeEnabled !== undefined ? Boolean(updates.bedtimeEnabled) : current.bedtimeEnabled,
      bedtimeStart: updates.bedtimeStart || current.bedtimeStart,
      bedtimeEnd: updates.bedtimeEnd || current.bedtimeEnd,
      blockedApps: Array.isArray(updates.blockedApps) ? updates.blockedApps : current.blockedApps,
      devicePaused: updates.devicePaused !== undefined ? Boolean(updates.devicePaused) : current.devicePaused,
      parentPin: rawPin.length >= 4 ? rawPin : (current.parentPin || '1234'),
      lockSettings: updates.lockSettings !== undefined ? Boolean(updates.lockSettings) : current.lockSettings
    };
    const now = Date.now();
    db.prepare(
      `UPDATE policies
       SET daily_limit_minutes = ?, bedtime_enabled = ?, bedtime_start = ?, bedtime_end = ?, blocked_apps_json = ?, device_paused = ?, parent_pin = ?, lock_settings = ?, updated_at = ?
       WHERE device_id = ?`
    ).run(
      next.dailyLimitMinutes,
      next.bedtimeEnabled ? 1 : 0,
      next.bedtimeStart,
      next.bedtimeEnd,
      JSON.stringify(next.blockedApps),
      next.devicePaused ? 1 : 0,
      next.parentPin,
      next.lockSettings ? 1 : 0,
      now,
      deviceId
    );
    return Queries.getPolicy(deviceId);
  },

  getDeviceWithPolicy(deviceId) {
    const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
    if (!d) return null;
    const today = todayStr();
    const usageRow = db
      .prepare('SELECT COALESCE(SUM(seconds_used), 0) as total_sec FROM usage_daily WHERE device_id = ? AND date_str = ?')
      .get(deviceId, today);
    return {
      id: d.id,
      parentId: d.parent_id,
      name: d.name,
      model: d.model,
      androidVersion: d.android_version,
      pairingCode: d.pairing_code,
      isPaired: Boolean(d.is_paired),
      online: Boolean(d.online),
      isSimulated: Boolean(d.is_simulated),
      currentAppPkg: d.current_app_pkg,
      currentAppName: d.current_app_name,
      currentActivityTitle: d.current_activity_title,
      screenOn: Boolean(d.screen_on),
      batteryLevel: d.battery_level,
      screenSharing: Boolean(d.screen_sharing),
      lastSeenAt: d.last_seen_at,
      todayUsageSeconds: usageRow ? usageRow.total_sec : 0,
      location:
        d.last_lat !== null && d.last_lng !== null
          ? { lat: d.last_lat, lng: d.last_lng, accuracy: d.last_loc_accuracy, updatedAt: d.last_loc_at }
          : null,
      policy: Queries.getPolicy(d.id),
      createdAt: d.created_at
    };
  },

  listDevicesForParent(parentId) {
    const rows = db.prepare('SELECT id FROM devices WHERE parent_id = ? ORDER BY created_at DESC').all(parentId);
    return rows.map((r) => Queries.getDeviceWithPolicy(r.id));
  },

  deleteDevice(deviceId, parentId) {
    const res = db.prepare('DELETE FROM devices WHERE id = ? AND parent_id = ?').run(deviceId, parentId);
    return res.changes > 0;
  },

  setDeviceOnline(deviceId, online) {
    db.prepare('UPDATE devices SET online = ?, screen_sharing = CASE WHEN ? = 0 THEN 0 ELSE screen_sharing END, last_seen_at = ? WHERE id = ?').run(
      online ? 1 : 0,
      online ? 1 : 0,
      Date.now(),
      deviceId
    );
  },

  setScreenSharing(deviceId, active) {
    db.prepare('UPDATE devices SET screen_sharing = ?, last_seen_at = ? WHERE id = ?').run(active ? 1 : 0, Date.now(), deviceId);
  },

  updateDeviceTelemetry(deviceId, data) {
    const prev = db.prepare('SELECT current_app_pkg, current_app_name FROM devices WHERE id = ?').get(deviceId);
    const now = Date.now();
    const pkg = data.packageName ?? '';
    const appName = data.appName ?? pkg;
    const title = data.activityTitle ?? '';
    const screenOn = data.screenOn !== undefined ? (data.screenOn ? 1 : 0) : 1;
    const battery = data.batteryLevel !== undefined ? Number(data.batteryLevel) : -1;

    db.prepare(
      `UPDATE devices
       SET online = 1, current_app_pkg = ?, current_app_name = ?, current_activity_title = ?, screen_on = ?, battery_level = ?, last_seen_at = ?
       WHERE id = ?`
    ).run(pkg, appName, title, screenOn, battery, now, deviceId);

    // Increment daily usage if deltaSeconds provided
    if (pkg && data.deltaSeconds > 0 && screenOn) {
      Queries.upsertUsage(deviceId, todayStr(), pkg, appName, Math.round(data.deltaSeconds), false);
    }

    // Log app switch
    if (prev && pkg && prev.current_app_pkg !== pkg) {
      Queries.addLog(deviceId, 'app_switch', pkg, appName, title || `Membuka ${appName}`);
    }
  },

  upsertUsage(deviceId, dateStr, packageName, appName, seconds, absolute = true) {
    const now = Date.now();
    if (absolute) {
      db.prepare(
        `INSERT INTO usage_daily (device_id, date_str, package_name, app_name, seconds_used, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, date_str, package_name)
         DO UPDATE SET app_name = excluded.app_name, seconds_used = MAX(usage_daily.seconds_used, excluded.seconds_used), last_used_at = excluded.last_used_at`
      ).run(deviceId, dateStr, packageName, appName || packageName, Math.max(0, Math.round(seconds)), now);
    } else {
      db.prepare(
        `INSERT INTO usage_daily (device_id, date_str, package_name, app_name, seconds_used, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, date_str, package_name)
         DO UPDATE SET app_name = excluded.app_name, seconds_used = usage_daily.seconds_used + excluded.seconds_used, last_used_at = excluded.last_used_at`
      ).run(deviceId, dateStr, packageName, appName || packageName, Math.max(0, Math.round(seconds)), now);
    }
  },

  getUsageReport(deviceId, dateStr = todayStr()) {
    const apps = db
      .prepare(
        `SELECT package_name as packageName, app_name as appName, seconds_used as secondsUsed, last_used_at as lastUsedAt
         FROM usage_daily
         WHERE device_id = ? AND date_str = ?
         ORDER BY seconds_used DESC`
      )
      .all(deviceId, dateStr);
    const totalSeconds = apps.reduce((sum, a) => sum + a.secondsUsed, 0);

    // Also last 7 days totals
    const weekly = db
      .prepare(
        `SELECT date_str as date, SUM(seconds_used) as totalSeconds
         FROM usage_daily
         WHERE device_id = ?
         GROUP BY date_str
         ORDER BY date_str DESC
         LIMIT 7`
      )
      .all(deviceId)
      .reverse();

    return { date: dateStr, totalSeconds, apps, weekly };
  },

  updateLocation(deviceId, lat, lng, accuracy = 0) {
    const now = Date.now();
    db.prepare(
      'UPDATE devices SET last_lat = ?, last_lng = ?, last_loc_accuracy = ?, last_loc_at = ?, last_seen_at = ? WHERE id = ?'
    ).run(lat, lng, accuracy, now, now, deviceId);
    db.prepare('INSERT INTO location_history (device_id, lat, lng, accuracy, created_at) VALUES (?, ?, ?, ?, ?)').run(
      deviceId,
      lat,
      lng,
      accuracy,
      now
    );
  },

  getLocationHistory(deviceId, limit = 30) {
    return db
      .prepare(
        'SELECT lat, lng, accuracy, created_at as createdAt FROM location_history WHERE device_id = ? ORDER BY created_at DESC LIMIT ?'
      )
      .all(deviceId, limit);
  },

  addLog(deviceId, eventType, packageName = '', appName = '', detail = '') {
    db.prepare(
      'INSERT INTO activity_logs (device_id, event_type, package_name, app_name, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(deviceId, eventType, packageName, appName, detail, Date.now());
  },

  getLogs(deviceId, limit = 60) {
    return db
      .prepare(
        `SELECT id, event_type as eventType, package_name as packageName, app_name as appName, detail, created_at as createdAt
         FROM activity_logs WHERE device_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(deviceId, limit);
  }
};

module.exports = {
  db,
  Queries,
  verifyPassword,
  todayStr
};
