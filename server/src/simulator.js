const { Queries, todayStr } = require('./db');

const DEMO_APPS = [
  {
    pkg: 'com.google.android.youtube',
    name: 'YouTube',
    titles: ['Menonton: Belajar Sains Tahun 5', 'Menonton: Animasi Upin & Ipin', 'Menonton: Eksperimen Gunung Berapi'],
    color: '#ef4444'
  },
  {
    pkg: 'com.roblox.client',
    name: 'Roblox',
    titles: ['Bermain: Brookhaven RP', 'Bermain: Obby Math Challenge', 'Lobi Utama Roblox'],
    color: '#3b82f6'
  },
  {
    pkg: 'com.whatsapp',
    name: 'WhatsApp',
    titles: ['Sembang Kumpulan Sekolah 5 Bijak', 'Mesej bersama Ibu'],
    color: '#22c55e'
  },
  {
    pkg: 'com.android.chrome',
    name: 'Chrome',
    titles: ['google.com — Kerja sekolah Sejarah', 'wikipedia.org — Sistem Suria'],
    color: '#eab308'
  },
  {
    pkg: 'com.zhiliaoapp.musically',
    name: 'TikTok',
    titles: ['Suapan Untuk Anda (For You)', 'Video pendek DIY Kraf'],
    color: '#ec4899'
  },
  {
    pkg: 'com.duolingo',
    name: 'Duolingo',
    titles: ['Latihan Bahasa Inggeris — Unit 4', 'Kuiz Kosa Kata Harian'],
    color: '#10b981'
  }
];

class DeviceSimulator {
  constructor(hub) {
    this.hub = hub;
    this.sims = new Map();
  }

  async start(deviceId) {
    if (this.sims.has(deviceId)) return;
    const dev = await Queries.getDeviceById(deviceId);
    if (!dev) return;

    const today = todayStr();
    const existing = await Queries.getUsageReport(deviceId, today);
    if (existing.totalSeconds === 0) {
      await Queries.upsertUsage(deviceId, today, 'com.google.android.youtube', 'YouTube', 24 * 60, true);
      await Queries.upsertUsage(deviceId, today, 'com.roblox.client', 'Roblox', 18 * 60, true);
      await Queries.upsertUsage(deviceId, today, 'com.duolingo', 'Duolingo', 12 * 60, true);
      await Queries.upsertUsage(deviceId, today, 'com.whatsapp', 'WhatsApp', 9 * 60, true);
      await Queries.upsertUsage(deviceId, today, 'com.android.chrome', 'Chrome', 7 * 60, true);
    }

    const state = {
      deviceId,
      parentId: Number(dev.parent_id),
      appIndex: 0,
      battery: 82,
      lat: 3.139 + (Math.random() - 0.5) * 0.01,
      lng: 101.6869 + (Math.random() - 0.5) * 0.01,
      streaming: false,
      tickCount: 0,
      frameTimer: null,
      telemetryTimer: null
    };

    await Queries.setDeviceOnline(deviceId, true);
    await Queries.updateInstalledApps(
      deviceId,
      DEMO_APPS.map((a) => ({ packageName: a.pkg, appName: a.name }))
    );
    await Queries.updateLocation(deviceId, state.lat, state.lng, 12);
    this.hub.broadcastToParent(state.parentId, {
      type: 'device_update',
      device: await Queries.getDeviceWithPolicy(deviceId)
    });

    state.telemetryTimer = setInterval(() => {
      this.tick(state).catch(() => {});
    }, 3000);
    this.sims.set(deviceId, state);
  }

  async stop(deviceId) {
    const state = this.sims.get(deviceId);
    if (!state) return;
    clearInterval(state.telemetryTimer);
    if (state.frameTimer) clearInterval(state.frameTimer);
    this.sims.delete(deviceId);
    await Queries.setDeviceOnline(deviceId, false);
    this.hub.broadcastToParent(state.parentId, {
      type: 'device_update',
      device: await Queries.getDeviceWithPolicy(deviceId)
    });
  }

  isRunning(deviceId) {
    return this.sims.has(deviceId);
  }

  handleCommand(deviceId, cmd) {
    const state = this.sims.get(deviceId);
    if (!state) return false;
    this._handleCommandAsync(state, cmd).catch(() => {});
    return true;
  }

  async _handleCommandAsync(state, cmd) {
    const deviceId = state.deviceId;
    if (cmd.type === 'start_screen_share') {
      state.streaming = true;
      await Queries.setScreenSharing(deviceId, true);
      await Queries.addLog(deviceId, 'screen_share', '', '', 'Paparan skrin langsung dimulakan (Simulasi)');
      if (!state.frameTimer) {
        state.frameTimer = setInterval(() => this.emitSimulatedFrame(state), 1000);
      }
      this.emitSimulatedFrame(state);
      this.hub.broadcastToParent(state.parentId, {
        type: 'device_update',
        device: await Queries.getDeviceWithPolicy(deviceId)
      });
    } else if (cmd.type === 'stop_screen_share') {
      state.streaming = false;
      await Queries.setScreenSharing(deviceId, false);
      if (state.frameTimer) {
        clearInterval(state.frameTimer);
        state.frameTimer = null;
      }
      await Queries.addLog(deviceId, 'screen_share', '', '', 'Paparan skrin langsung dihentikan');
      this.hub.broadcastToParent(state.parentId, {
        type: 'device_update',
        device: await Queries.getDeviceWithPolicy(deviceId)
      });
    } else if (cmd.type === 'policy_update') {
      await this.tick(state);
    } else if (cmd.type === 'request_location') {
      state.lat += (Math.random() - 0.5) * 0.0008;
      state.lng += (Math.random() - 0.5) * 0.0008;
      await Queries.updateLocation(deviceId, state.lat, state.lng, 9);
      this.hub.broadcastToParent(state.parentId, {
        type: 'device_update',
        device: await Queries.getDeviceWithPolicy(deviceId)
      });
    }
  }

  async tick(state) {
    state.tickCount += 1;
    const policy = await Queries.getPolicy(state.deviceId);
    if (!policy) {
      await this.stop(state.deviceId);
      return;
    }

    if (state.tickCount % 5 === 0) {
      state.appIndex = (state.appIndex + 1) % DEMO_APPS.length;
    }
    if (state.tickCount % 20 === 0 && state.battery > 15) {
      state.battery -= 1;
    }

    let app = DEMO_APPS[state.appIndex];
    let title = app.titles[state.tickCount % app.titles.length];

    if (policy.devicePaused) {
      app = { pkg: 'com.pantauanak.child', name: 'PantauAnak (Dikunci)', color: '#6366f1' };
      title = 'Peranti dijeda sementara oleh Ibu Bapa';
    } else if (policy.blockedApps.includes(app.pkg)) {
      await Queries.addLog(state.deviceId, 'blocked', app.pkg, app.name, `Sekatan automatik ke atas ${app.name}`);
      app = { pkg: 'com.pantauanak.child', name: 'Skrin Sekatan', color: '#dc2626' };
      title = `Akses kepada ${DEMO_APPS[state.appIndex].name} disekat oleh Ibu Bapa`;
    }

    state.currentApp = app;
    state.currentTitle = title;

    await Queries.updateDeviceTelemetry(state.deviceId, {
      packageName: app.pkg,
      appName: app.name,
      activityTitle: title,
      screenOn: true,
      batteryLevel: state.battery,
      deltaSeconds: 3
    });

    if (state.tickCount % 6 === 0) {
      state.lat += (Math.random() - 0.5) * 0.0004;
      state.lng += (Math.random() - 0.5) * 0.0004;
      await Queries.updateLocation(state.deviceId, state.lat, state.lng, 10 + Math.round(Math.random() * 8));
    }

    this.hub.broadcastToParent(state.parentId, {
      type: 'device_update',
      device: await Queries.getDeviceWithPolicy(state.deviceId)
    });
  }

  emitSimulatedFrame(state) {
    if (!state.streaming) return;
    const app = state.currentApp || DEMO_APPS[0];
    const title = state.currentTitle || app.titles[0];
    const timeStr = new Date().toLocaleTimeString('ms-MY', { hour12: false });
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const progress = (state.tickCount * 13) % 240;

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="640" viewBox="0 0 360 640">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0f172a"/>
          <stop offset="100%" stop-color="#1e293b"/>
        </linearGradient>
      </defs>
      <rect width="360" height="640" fill="url(#bg)"/>
      <rect width="360" height="36" fill="#020617" opacity="0.85"/>
      <text x="16" y="23" fill="#e2e8f0" font-family="sans-serif" font-size="13" font-weight="bold">${esc(timeStr)}</text>
      <text x="275" y="23" fill="#4ade80" font-family="sans-serif" font-size="12">LIVE • ${state.battery}%</text>
      <rect x="0" y="36" width="360" height="64" fill="${app.color}"/>
      <text x="20" y="75" fill="#ffffff" font-family="sans-serif" font-size="22" font-weight="bold">${esc(app.name)}</text>
      <rect x="20" y="122" width="320" height="190" rx="16" fill="#0f172a" stroke="${app.color}" stroke-width="2"/>
      <circle cx="180" cy="212" r="32" fill="${app.color}" opacity="0.9"/>
      <polygon points="170,196 170,228 200,212" fill="#ffffff"/>
      <rect x="36" y="286" width="288" height="6" rx="3" fill="#334155"/>
      <rect x="36" y="286" width="${Math.min(288, progress + 40)}" height="6" rx="3" fill="${app.color}"/>
      <text x="20" y="346" fill="#f8fafc" font-family="sans-serif" font-size="15" font-weight="bold">Aktiviti Semasa (Simulasi):</text>
      <text x="20" y="372" fill="#94a3b8" font-family="sans-serif" font-size="13">${esc(title.slice(0, 44))}</text>
      <rect x="20" y="400" width="320" height="64" rx="12" fill="#1e293b" stroke="#334155"/>
      <text x="36" y="427" fill="#cbd5e1" font-family="sans-serif" font-size="13" font-weight="bold">Pakej: ${esc(app.pkg)}</text>
      <text x="36" y="448" fill="#64748b" font-family="sans-serif" font-size="11">Strim skrin langsung melalui WebSocket</text>
      <rect x="20" y="545" width="320" height="44" rx="10" fill="#1d4ed8" opacity="0.25" stroke="#3b82f6"/>
      <text x="180" y="572" text-anchor="middle" fill="#93c5fd" font-family="sans-serif" font-size="12">🛡 Dilindungi PantauAnak • Perkongsian Skrin Aktif</text>
    </svg>`;

    const b64 = Buffer.from(svg).toString('base64');
    this.hub.broadcastToParent(state.parentId, {
      type: 'screen_frame',
      deviceId: state.deviceId,
      mime: 'image/svg+xml',
      data: b64,
      timestamp: Date.now()
    });
  }
}

module.exports = { DeviceSimulator };
