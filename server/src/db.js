const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATABASE_URL = (process.env.DATABASE_URL || '').replace(/\s+/g, '');
const isPg = DATABASE_URL.startsWith('postgres://') || DATABASE_URL.startsWith('postgresql://');

let sqliteDb = null;
let pgPool = null;

if (isPg) {
  const { Pool } = require('pg');
  let host = '';
  try { host = new URL(DATABASE_URL).hostname; } catch {}
  const isInternalHost = !host.includes('.') || host === 'localhost' || host === '127.0.0.1';
  const forceSsl = DATABASE_URL.includes('sslmode=require') || DATABASE_URL.includes('sslmode=verify');
  const disableSsl = DATABASE_URL.includes('sslmode=disable');
  const needsSsl = forceSsl || (!disableSsl && !isInternalHost);
  pgPool = new Pool({
    connectionString: DATABASE_URL,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    max: 10,
    idleTimeoutMillis: 30000
  });
} else {
  const { DatabaseSync } = require('node:sqlite');
  const DATA_DIR = path.join(__dirname, '..', 'data');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  sqliteDb = new DatabaseSync(path.join(DATA_DIR, 'pantau_anak.db'));
  sqliteDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
}

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function dbGet(sql, params = []) {
  if (isPg) {
    const res = await pgPool.query(toPgSql(sql), params);
    return res.rows[0] || undefined;
  }
  return sqliteDb.prepare(sql).get(...params);
}

async function dbAll(sql, params = []) {
  if (isPg) {
    const res = await pgPool.query(toPgSql(sql), params);
    return res.rows;
  }
  return sqliteDb.prepare(sql).all(...params);
}

async function dbRun(sql, params = []) {
  if (isPg) {
    const res = await pgPool.query(toPgSql(sql), params);
    return { changes: res.rowCount || 0, rows: res.rows || [] };
  }
  const info = sqliteDb.prepare(sql).run(...params);
  return { changes: Number(info.changes || 0), lastInsertRowid: Number(info.lastInsertRowid || 0) };
}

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

async function initDb() {
  if (isPg) {
    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS parents (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        parent_id INTEGER NOT NULL REFERENCES parents(id) ON DELETE CASCADE,
        created_at BIGINT NOT NULL,
        expires_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        parent_id INTEGER NOT NULL REFERENCES parents(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        model TEXT DEFAULT '',
        android_version TEXT DEFAULT '',
        device_token TEXT UNIQUE,
        pairing_code TEXT UNIQUE,
        pairing_expires_at BIGINT DEFAULT 0,
        is_paired INTEGER DEFAULT 0,
        online INTEGER DEFAULT 0,
        is_simulated INTEGER DEFAULT 0,
        current_app_pkg TEXT DEFAULT '',
        current_app_name TEXT DEFAULT '',
        current_activity_title TEXT DEFAULT '',
        screen_on INTEGER DEFAULT 1,
        battery_level INTEGER DEFAULT -1,
        screen_sharing INTEGER DEFAULT 0,
        last_seen_at BIGINT DEFAULT 0,
        last_lat DOUBLE PRECISION,
        last_lng DOUBLE PRECISION,
        last_loc_accuracy DOUBLE PRECISION,
        last_loc_at BIGINT DEFAULT 0,
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS policies (
        device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
        daily_limit_minutes INTEGER DEFAULT 120,
        bedtime_enabled INTEGER DEFAULT 1,
        bedtime_start TEXT DEFAULT '22:00',
        bedtime_end TEXT DEFAULT '06:30',
        blocked_apps_json TEXT DEFAULT '[]',
        device_paused INTEGER DEFAULT 0,
        parent_pin TEXT DEFAULT '1234',
        lock_settings INTEGER DEFAULT 1,
        updated_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage_daily (
        id SERIAL PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        date_str TEXT NOT NULL,
        package_name TEXT NOT NULL,
        app_name TEXT NOT NULL,
        seconds_used INTEGER DEFAULT 0,
        last_used_at BIGINT DEFAULT 0,
        UNIQUE(device_id, date_str, package_name)
      );
      CREATE TABLE IF NOT EXISTS activity_logs (
        id SERIAL PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        package_name TEXT DEFAULT '',
        app_name TEXT DEFAULT '',
        detail TEXT DEFAULT '',
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS location_history (
        id SERIAL PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        accuracy DOUBLE PRECISION DEFAULT 0,
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        sender TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_logs_device_time ON activity_logs(device_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_device_date ON usage_daily(device_id, date_str);
      CREATE INDEX IF NOT EXISTS idx_loc_device_time ON location_history(device_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_msg_device_time ON messages(device_id, created_at DESC);
    `);
    try { await pgPool.query("ALTER TABLE policies ADD COLUMN IF NOT EXISTS parent_pin TEXT DEFAULT '1234'"); } catch {}
    try { await pgPool.query("ALTER TABLE policies ADD COLUMN IF NOT EXISTS lock_settings INTEGER DEFAULT 1"); } catch {}
    try { await pgPool.query("ALTER TABLE policies ADD COLUMN IF NOT EXISTS app_limits_json TEXT DEFAULT '{}'"); } catch {}
    try { await pgPool.query("ALTER TABLE policies ADD COLUMN IF NOT EXISTS bonus_minutes INTEGER DEFAULT 0"); } catch {}
    try { await pgPool.query("ALTER TABLE policies ADD COLUMN IF NOT EXISTS bonus_date TEXT DEFAULT ''"); } catch {}
    try { await pgPool.query("ALTER TABLE devices ADD COLUMN IF NOT EXISTS installed_apps_json TEXT DEFAULT '[]'"); } catch {}
  } else {
    sqliteDb.exec(`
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
        parent_pin TEXT DEFAULT '1234',
        lock_settings INTEGER DEFAULT 1,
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
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_logs_device_time ON activity_logs(device_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_device_date ON usage_daily(device_id, date_str);
      CREATE INDEX IF NOT EXISTS idx_loc_device_time ON location_history(device_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_msg_device_time ON messages(device_id, created_at DESC);
    `);
    try { sqliteDb.exec("ALTER TABLE policies ADD COLUMN parent_pin TEXT DEFAULT '1234'"); } catch {}
    try { sqliteDb.exec("ALTER TABLE policies ADD COLUMN lock_settings INTEGER DEFAULT 1"); } catch {}
    try { sqliteDb.exec("ALTER TABLE policies ADD COLUMN app_limits_json TEXT DEFAULT '{}'"); } catch {}
    try { sqliteDb.exec("ALTER TABLE policies ADD COLUMN bonus_minutes INTEGER DEFAULT 0"); } catch {}
    try { sqliteDb.exec("ALTER TABLE policies ADD COLUMN bonus_date TEXT DEFAULT ''"); } catch {}
    try { sqliteDb.exec("ALTER TABLE devices ADD COLUMN installed_apps_json TEXT DEFAULT '[]'"); } catch {}
  }

  const row = await dbGet('SELECT COUNT(*) as c FROM parents');
  if (Number(row?.c || 0) === 0) {
    await dbRun(
      'INSERT INTO parents (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)',
      ['Ibu Bapa', 'ibubapa@pantau.local', hashPassword('pantau123'), Date.now()]
    );
  }

  await dbRun('UPDATE devices SET online = 0, screen_sharing = 0');
  return { storage: isPg ? 'postgres' : 'sqlite' };
}

const Queries = {
  storageType: isPg ? 'postgres' : 'sqlite',

  async createParent(name, email, password) {
    const now = Date.now();
    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    if (isPg) {
      const res = await dbRun(
        'INSERT INTO parents (name, email, password_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id',
        [cleanName, cleanEmail, hashPassword(password), now]
      );
      return { id: Number(res.rows[0].id), name: cleanName, email: cleanEmail };
    }
    const res = await dbRun(
      'INSERT INTO parents (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)',
      [cleanName, cleanEmail, hashPassword(password), now]
    );
    return { id: res.lastInsertRowid, name: cleanName, email: cleanEmail };
  },

  async findParentByEmail(email) {
    return dbGet('SELECT * FROM parents WHERE email = ?', [email.trim().toLowerCase()]);
  },

  async findParentById(id) {
    return dbGet('SELECT id, name, email, created_at FROM parents WHERE id = ?', [id]);
  },

  async createSession(parentId) {
    const token = generateToken(32);
    const now = Date.now();
    const expiresAt = now + 30 * 24 * 60 * 60 * 1000;
    await dbRun(
      'INSERT INTO sessions (token, parent_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      [token, parentId, now, expiresAt]
    );
    return token;
  },

  async getSessionParent(token) {
    if (!token) return null;
    const row = await dbGet(
      `SELECT p.id, p.name, p.email, s.expires_at
       FROM sessions s JOIN parents p ON p.id = s.parent_id
       WHERE s.token = ?`,
      [token]
    );
    if (!row || Number(row.expires_at) < Date.now()) return null;
    return { id: Number(row.id), name: row.name, email: row.email };
  },

  async deleteSession(token) {
    await dbRun('DELETE FROM sessions WHERE token = ?', [token]);
  },

  async createDevice(parentId, name, isSimulated = false) {
    const id = 'dev_' + generateToken(6);
    let pairingCode = generatePairingCode();
    while (await dbGet('SELECT id FROM devices WHERE pairing_code = ?', [pairingCode])) {
      pairingCode = generatePairingCode();
    }
    const now = Date.now();
    const expiresAt = now + 24 * 60 * 60 * 1000;
    const deviceToken = generateToken(24);

    await dbRun(
      `INSERT INTO devices (id, parent_id, name, device_token, pairing_code, pairing_expires_at, is_paired, is_simulated, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, parentId, name.trim(), deviceToken, pairingCode, expiresAt, isSimulated ? 1 : 0, isSimulated ? 1 : 0, now]
    );

    await dbRun(
      `INSERT INTO policies (device_id, daily_limit_minutes, bedtime_enabled, bedtime_start, bedtime_end, blocked_apps_json, device_paused, parent_pin, lock_settings, updated_at)
       VALUES (?, 120, 1, '22:00', '06:30', '[]', 0, '1234', 1, ?)`,
      [id, now]
    );

    return Queries.getDeviceWithPolicy(id);
  },

  async regeneratePairingCode(deviceId, parentId) {
    let pairingCode = generatePairingCode();
    while (await dbGet('SELECT id FROM devices WHERE pairing_code = ?', [pairingCode])) {
      pairingCode = generatePairingCode();
    }
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    await dbRun(
      'UPDATE devices SET pairing_code = ?, pairing_expires_at = ? WHERE id = ? AND parent_id = ?',
      [pairingCode, expiresAt, deviceId, parentId]
    );
    return Queries.getDeviceWithPolicy(deviceId);
  },

  async pairByCode(pairingCode, model, androidVersion) {
    const dev = await dbGet('SELECT * FROM devices WHERE pairing_code = ?', [String(pairingCode).trim()]);
    if (!dev) return { error: 'Kod pasangan tidak sah.' };
    if (Number(dev.pairing_expires_at) && Number(dev.pairing_expires_at) < Date.now() && !dev.is_paired) {
      return { error: 'Kod pasangan telah tamat tempoh. Sila jana kod baru di portal.' };
    }
    const newToken = dev.device_token || generateToken(24);
    await dbRun(
      `UPDATE devices
       SET is_paired = 1, model = ?, android_version = ?, device_token = ?, last_seen_at = ?
       WHERE id = ?`,
      [model || 'Android', androidVersion || '', newToken, Date.now(), dev.id]
    );
    await Queries.addLog(dev.id, 'paired', '', '', `Peranti dipautkan (${model || 'Android'})`);
    return {
      deviceId: dev.id,
      deviceName: dev.name,
      deviceToken: newToken,
      policy: await Queries.getPolicy(dev.id)
    };
  },

  async getDeviceByToken(token) {
    return dbGet('SELECT * FROM devices WHERE device_token = ?', [token]);
  },

  async getDeviceById(id) {
    return dbGet('SELECT * FROM devices WHERE id = ?', [id]);
  },

  async getPolicy(deviceId) {
    const p = await dbGet('SELECT * FROM policies WHERE device_id = ?', [deviceId]);
    if (!p) return null;
    let blockedApps = [];
    let appLimits = {};
    try { blockedApps = JSON.parse(p.blocked_apps_json || '[]'); } catch {}
    try { appLimits = JSON.parse(p.app_limits_json || '{}'); } catch {}
    const today = todayStr();
    const bonusMinutes = p.bonus_date === today ? Number(p.bonus_minutes || 0) : 0;
    return {
      deviceId: p.device_id,
      dailyLimitMinutes: Number(p.daily_limit_minutes),
      bedtimeEnabled: Boolean(Number(p.bedtime_enabled)),
      bedtimeStart: p.bedtime_start,
      bedtimeEnd: p.bedtime_end,
      blockedApps,
      appLimits,
      bonusMinutes,
      bonusDate: bonusMinutes > 0 ? today : '',
      devicePaused: Boolean(Number(p.device_paused)),
      parentPin: p.parent_pin || '1234',
      lockSettings: p.lock_settings !== undefined && p.lock_settings !== null ? Boolean(Number(p.lock_settings)) : true,
      updatedAt: Number(p.updated_at)
    };
  },

  async updatePolicy(deviceId, updates) {
    const current = await Queries.getPolicy(deviceId);
    if (!current) return null;
    const rawPin = updates.parentPin !== undefined ? String(updates.parentPin).replace(/\D/g, '').slice(0, 8) : current.parentPin;

    let appLimits = current.appLimits || {};
    if (updates.appLimits && typeof updates.appLimits === 'object' && !Array.isArray(updates.appLimits)) {
      appLimits = {};
      for (const [pkg, mins] of Object.entries(updates.appLimits)) {
        const m = Math.max(0, Math.round(Number(mins) || 0));
        if (pkg && m > 0) appLimits[pkg] = m;
      }
    }

    const today = todayStr();
    let bonusMinutes = current.bonusMinutes || 0;
    let bonusDate = bonusMinutes > 0 ? today : '';
    if (updates.addBonusMinutes !== undefined) {
      bonusMinutes = Math.max(0, bonusMinutes + Math.round(Number(updates.addBonusMinutes) || 0));
      bonusDate = bonusMinutes > 0 ? today : '';
    } else if (updates.bonusMinutes !== undefined) {
      bonusMinutes = Math.max(0, Math.round(Number(updates.bonusMinutes) || 0));
      bonusDate = bonusMinutes > 0 ? today : '';
    }

    const next = {
      dailyLimitMinutes:
        updates.dailyLimitMinutes !== undefined ? Math.max(0, Number(updates.dailyLimitMinutes)) : current.dailyLimitMinutes,
      bedtimeEnabled: updates.bedtimeEnabled !== undefined ? Boolean(updates.bedtimeEnabled) : current.bedtimeEnabled,
      bedtimeStart: updates.bedtimeStart || current.bedtimeStart,
      bedtimeEnd: updates.bedtimeEnd || current.bedtimeEnd,
      blockedApps: Array.isArray(updates.blockedApps) ? updates.blockedApps : current.blockedApps,
      appLimits,
      bonusMinutes,
      bonusDate,
      devicePaused: updates.devicePaused !== undefined ? Boolean(updates.devicePaused) : current.devicePaused,
      parentPin: rawPin.length >= 4 ? rawPin : (current.parentPin || '1234'),
      lockSettings: updates.lockSettings !== undefined ? Boolean(updates.lockSettings) : current.lockSettings
    };
    const now = Date.now();
    await dbRun(
      `UPDATE policies
       SET daily_limit_minutes = ?, bedtime_enabled = ?, bedtime_start = ?, bedtime_end = ?, blocked_apps_json = ?, app_limits_json = ?, bonus_minutes = ?, bonus_date = ?, device_paused = ?, parent_pin = ?, lock_settings = ?, updated_at = ?
       WHERE device_id = ?`,
      [
        next.dailyLimitMinutes,
        next.bedtimeEnabled ? 1 : 0,
        next.bedtimeStart,
        next.bedtimeEnd,
        JSON.stringify(next.blockedApps),
        JSON.stringify(next.appLimits),
        next.bonusMinutes,
        next.bonusDate,
        next.devicePaused ? 1 : 0,
        next.parentPin,
        next.lockSettings ? 1 : 0,
        now,
        deviceId
      ]
    );
    return Queries.getPolicy(deviceId);
  },

  async updateInstalledApps(deviceId, apps) {
    if (!Array.isArray(apps)) return;
    const clean = apps
      .filter((a) => a && a.packageName)
      .slice(0, 400)
      .map((a) => ({ packageName: String(a.packageName), appName: String(a.appName || a.packageName) }));
    await dbRun('UPDATE devices SET installed_apps_json = ?, last_seen_at = ? WHERE id = ?', [
      JSON.stringify(clean),
      Date.now(),
      deviceId
    ]);
  },

  async getDeviceWithPolicy(deviceId) {
    const d = await dbGet('SELECT * FROM devices WHERE id = ?', [deviceId]);
    if (!d) return null;
    const today = todayStr();
    const usageRow = await dbGet(
      'SELECT COALESCE(SUM(seconds_used), 0) as total_sec FROM usage_daily WHERE device_id = ? AND date_str = ?',
      [deviceId, today]
    );
    let installedApps = [];
    try { installedApps = JSON.parse(d.installed_apps_json || '[]'); } catch {}
    return {
      id: d.id,
      parentId: Number(d.parent_id),
      name: d.name,
      model: d.model,
      androidVersion: d.android_version,
      pairingCode: d.pairing_code,
      isPaired: Boolean(Number(d.is_paired)),
      online: Boolean(Number(d.online)),
      isSimulated: Boolean(Number(d.is_simulated)),
      currentAppPkg: d.current_app_pkg,
      currentAppName: d.current_app_name,
      currentActivityTitle: d.current_activity_title,
      screenOn: Boolean(Number(d.screen_on)),
      batteryLevel: Number(d.battery_level),
      screenSharing: Boolean(Number(d.screen_sharing)),
      lastSeenAt: Number(d.last_seen_at),
      todayUsageSeconds: usageRow ? Number(usageRow.total_sec) : 0,
      installedApps,
      location:
        d.last_lat !== null && d.last_lng !== null && d.last_lat !== undefined
          ? {
              lat: Number(d.last_lat),
              lng: Number(d.last_lng),
              accuracy: Number(d.last_loc_accuracy || 0),
              updatedAt: Number(d.last_loc_at || 0)
            }
          : null,
      policy: await Queries.getPolicy(d.id),
      createdAt: Number(d.created_at)
    };
  },

  async listDevicesForParent(parentId) {
    const rows = await dbAll('SELECT id FROM devices WHERE parent_id = ? ORDER BY created_at DESC', [parentId]);
    const list = [];
    for (const r of rows) {
      const item = await Queries.getDeviceWithPolicy(r.id);
      if (item) list.push(item);
    }
    return list;
  },

  async deleteDevice(deviceId, parentId) {
    const res = await dbRun('DELETE FROM devices WHERE id = ? AND parent_id = ?', [deviceId, parentId]);
    return res.changes > 0;
  },

  async setDeviceOnline(deviceId, online) {
    await dbRun(
      'UPDATE devices SET online = ?, screen_sharing = CASE WHEN ? = 0 THEN 0 ELSE screen_sharing END, last_seen_at = ? WHERE id = ?',
      [online ? 1 : 0, online ? 1 : 0, Date.now(), deviceId]
    );
  },

  async setScreenSharing(deviceId, active) {
    await dbRun('UPDATE devices SET screen_sharing = ?, last_seen_at = ? WHERE id = ?', [active ? 1 : 0, Date.now(), deviceId]);
  },

  async updateDeviceTelemetry(deviceId, data) {
    const prev = await dbGet('SELECT current_app_pkg, current_app_name FROM devices WHERE id = ?', [deviceId]);
    const now = Date.now();
    const pkg = data.packageName ?? '';
    const appName = data.appName ?? pkg;
    const title = data.activityTitle ?? '';
    const screenOn = data.screenOn !== undefined ? (data.screenOn ? 1 : 0) : 1;
    const battery = data.batteryLevel !== undefined ? Number(data.batteryLevel) : -1;

    await dbRun(
      `UPDATE devices
       SET online = 1, current_app_pkg = ?, current_app_name = ?, current_activity_title = ?, screen_on = ?, battery_level = ?, last_seen_at = ?
       WHERE id = ?`,
      [pkg, appName, title, screenOn, battery, now, deviceId]
    );

    if (pkg && data.deltaSeconds > 0 && screenOn) {
      await Queries.upsertUsage(deviceId, todayStr(), pkg, appName, Math.round(data.deltaSeconds), false);
    }

    if (prev && pkg && prev.current_app_pkg !== pkg) {
      await Queries.addLog(deviceId, 'app_switch', pkg, appName, title || `Membuka ${appName}`);
    }
  },

  async upsertUsage(deviceId, dateStr, packageName, appName, seconds, absolute = true) {
    const now = Date.now();
    const sec = Math.max(0, Math.round(seconds));
    if (absolute) {
      const fn = isPg ? 'GREATEST' : 'MAX';
      await dbRun(
        `INSERT INTO usage_daily (device_id, date_str, package_name, app_name, seconds_used, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, date_str, package_name)
         DO UPDATE SET app_name = EXCLUDED.app_name, seconds_used = ${fn}(usage_daily.seconds_used, EXCLUDED.seconds_used), last_used_at = EXCLUDED.last_used_at`,
        [deviceId, dateStr, packageName, appName || packageName, sec, now]
      );
    } else {
      await dbRun(
        `INSERT INTO usage_daily (device_id, date_str, package_name, app_name, seconds_used, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, date_str, package_name)
         DO UPDATE SET app_name = EXCLUDED.app_name, seconds_used = usage_daily.seconds_used + EXCLUDED.seconds_used, last_used_at = EXCLUDED.last_used_at`,
        [deviceId, dateStr, packageName, appName || packageName, sec, now]
      );
    }
  },

  async getUsageReport(deviceId, dateStr = todayStr()) {
    const appsRaw = await dbAll(
      `SELECT package_name as "packageName", app_name as "appName", seconds_used as "secondsUsed", last_used_at as "lastUsedAt"
       FROM usage_daily
       WHERE device_id = ? AND date_str = ?
       ORDER BY seconds_used DESC`,
      [deviceId, dateStr]
    );
    const apps = appsRaw.map((a) => ({
      packageName: a.packageName,
      appName: a.appName,
      secondsUsed: Number(a.secondsUsed),
      lastUsedAt: Number(a.lastUsedAt)
    }));
    const totalSeconds = apps.reduce((sum, a) => sum + a.secondsUsed, 0);

    const weeklyRaw = await dbAll(
      `SELECT date_str as date, SUM(seconds_used) as "totalSeconds"
       FROM usage_daily
       WHERE device_id = ?
       GROUP BY date_str
       ORDER BY date_str DESC
       LIMIT 7`,
      [deviceId]
    );
    const weekly = weeklyRaw.reverse().map((w) => ({
      date: w.date,
      totalSeconds: Number(w.totalSeconds)
    }));

    return { date: dateStr, totalSeconds, apps, weekly };
  },

  async updateLocation(deviceId, lat, lng, accuracy = 0) {
    const now = Date.now();
    await dbRun(
      'UPDATE devices SET last_lat = ?, last_lng = ?, last_loc_accuracy = ?, last_loc_at = ?, last_seen_at = ? WHERE id = ?',
      [lat, lng, accuracy, now, now, deviceId]
    );
    await dbRun(
      'INSERT INTO location_history (device_id, lat, lng, accuracy, created_at) VALUES (?, ?, ?, ?, ?)',
      [deviceId, lat, lng, accuracy, now]
    );
  },

  async getLocationHistory(deviceId, limit = 30) {
    const rows = await dbAll(
      'SELECT lat, lng, accuracy, created_at as "createdAt" FROM location_history WHERE device_id = ? ORDER BY created_at DESC LIMIT ?',
      [deviceId, limit]
    );
    return rows.map((r) => ({
      lat: Number(r.lat),
      lng: Number(r.lng),
      accuracy: Number(r.accuracy || 0),
      createdAt: Number(r.createdAt)
    }));
  },

  async addLog(deviceId, eventType, packageName = '', appName = '', detail = '') {
    await dbRun(
      'INSERT INTO activity_logs (device_id, event_type, package_name, app_name, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [deviceId, eventType, packageName, appName, detail, Date.now()]
    );
  },

  async getLogs(deviceId, limit = 60) {
    const rows = await dbAll(
      `SELECT id, event_type as "eventType", package_name as "packageName", app_name as "appName", detail, created_at as "createdAt"
       FROM activity_logs WHERE device_id = ? ORDER BY created_at DESC LIMIT ?`,
      [deviceId, limit]
    );
    return rows.map((r) => ({
      id: Number(r.id),
      eventType: r.eventType,
      packageName: r.packageName,
      appName: r.appName,
      detail: r.detail,
      createdAt: Number(r.createdAt)
    }));
  },

  async addMessage(deviceId, sender, body) {
    const now = Date.now();
    const clean = String(body || '').trim();
    if (isPg) {
      const res = await dbRun(
        'INSERT INTO messages (device_id, sender, body, created_at) VALUES (?, ?, ?, ?) RETURNING id',
        [deviceId, sender, clean, now]
      );
      return { id: Number(res.rows[0].id), deviceId, sender, body: clean, createdAt: now };
    }
    const res = await dbRun(
      'INSERT INTO messages (device_id, sender, body, created_at) VALUES (?, ?, ?, ?)',
      [deviceId, sender, clean, now]
    );
    return { id: res.lastInsertRowid, deviceId, sender, body: clean, createdAt: now };
  },

  async getMessages(deviceId, limit = 60) {
    const rows = await dbAll(
      `SELECT id, device_id as "deviceId", sender, body, created_at as "createdAt"
       FROM messages WHERE device_id = ? ORDER BY created_at DESC LIMIT ?`,
      [deviceId, limit]
    );
    return rows.reverse().map((r) => ({
      id: Number(r.id),
      deviceId: r.deviceId,
      sender: r.sender,
      body: r.body,
      createdAt: Number(r.createdAt)
    }));
  }
};

module.exports = {
  initDb,
  Queries,
  verifyPassword,
  todayStr
};
