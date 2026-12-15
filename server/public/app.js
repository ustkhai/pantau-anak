(() => {
  const POPULAR_APPS = [
    { pkg: 'com.google.android.youtube', name: 'YouTube' },
    { pkg: 'com.zhiliaoapp.musically', name: 'TikTok' },
    { pkg: 'com.roblox.client', name: 'Roblox' },
    { pkg: 'com.mobile.legends', name: 'Mobile Legends' },
    { pkg: 'com.dts.freefireth', name: 'Free Fire' },
    { pkg: 'com.instagram.android', name: 'Instagram' },
    { pkg: 'com.facebook.katana', name: 'Facebook' },
    { pkg: 'com.whatsapp', name: 'WhatsApp' },
    { pkg: 'com.android.chrome', name: 'Chrome' },
    { pkg: 'com.discord', name: 'Discord' }
  ];

  const state = {
    token: localStorage.getItem('pantau_token') || '',
    parent: null,
    devices: [],
    selectedId: null,
    activeTab: 'screen',
    ws: null,
    wsRetryTimer: null,
    serverInfo: null,
    draftBlockedApps: [],
    draftAppLimits: {},
    appSearchQuery: '',
    lastMapKey: ''
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add('hidden'), 3400);
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}j ${m}m`;
    if (m > 0) return `${m} min`;
    return `${s} saat`;
  }

  function formatTime(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleTimeString('ms-MY', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && path !== '/api/auth/login') {
        logoutLocal();
      }
      throw new Error(data.error || `Ralat HTTP ${res.status}`);
    }
    return data;
  }

  function logoutLocal() {
    state.token = '';
    state.parent = null;
    localStorage.removeItem('pantau_token');
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
    $('portal-view').classList.add('hidden');
    $('auth-view').classList.remove('hidden');
  }

  // Auth tabs
  $('tab-login').addEventListener('click', () => {
    $('tab-login').classList.add('active');
    $('tab-register').classList.remove('active');
    $('login-form').classList.remove('hidden');
    $('register-form').classList.add('hidden');
  });

  $('tab-register').addEventListener('click', () => {
    $('tab-register').classList.add('active');
    $('tab-login').classList.remove('active');
    $('register-form').classList.remove('hidden');
    $('login-form').classList.add('hidden');
  });

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: $('login-email').value,
          password: $('login-password').value
        })
      });
      state.token = data.token;
      state.parent = data.parent;
      localStorage.setItem('pantau_token', data.token);
      enterPortal();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: $('reg-name').value,
          email: $('reg-email').value,
          password: $('reg-password').value
        })
      });
      state.token = data.token;
      state.parent = data.parent;
      localStorage.setItem('pantau_token', data.token);
      showToast('Akaun berjaya dicipta!');
      enterPortal();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    logoutLocal();
  });

  // WebSocket Connection
  function connectWS() {
    if (!state.token) return;
    if (state.ws && state.ws.readyState <= 1) return;

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws?role=parent&token=${encodeURIComponent(state.token)}`;
    const ws = new WebSocket(url);
    state.ws = ws;

    ws.onopen = () => {
      $('ws-status').textContent = 'Langsung (Live)';
      $('ws-status').className = 'pill pill-online';
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'init') {
          state.devices = msg.devices || [];
          if (!state.selectedId && state.devices.length > 0) {
            state.selectedId = state.devices[0].id;
          }
          renderDeviceList();
          renderSelectedDevice();
        } else if (msg.type === 'device_update' && msg.device) {
          const idx = state.devices.findIndex((d) => d.id === msg.device.id);
          const prevCount = idx >= 0 ? (state.devices[idx].installedApps || []).length : 0;
          if (idx >= 0) state.devices[idx] = msg.device;
          else state.devices.unshift(msg.device);
          renderDeviceList();
          if (state.selectedId === msg.device.id) {
            renderSelectedDevice(false);
            if ((msg.device.installedApps || []).length !== prevCount) {
              renderBlockedControls();
            }
          }
        } else if (msg.type === 'screen_frame' && msg.deviceId === state.selectedId) {
          const img = $('live-screen-img');
          img.src = `data:${msg.mime || 'image/jpeg'};base64,${msg.data}`;
          img.classList.remove('hidden');
          $('screen-placeholder').classList.add('hidden');
          $('screen-status-label').textContent = 'Menstrim Langsung 🟢';
          $('screen-fps-label').textContent = formatTime(msg.timestamp);
          $('btn-start-screen').classList.add('hidden');
          $('btn-stop-screen').classList.remove('hidden');
        } else if (msg.type === 'usage_updated' && msg.deviceId === state.selectedId) {
          renderUsageReport(msg.report);
        } else if (msg.type === 'chat_message' && msg.message) {
          if (msg.deviceId === state.selectedId) {
            appendChatMessage(msg.message);
          }
          if (msg.message.sender === 'child' && (state.activeTab !== 'messages' || msg.deviceId !== state.selectedId)) {
            const tabBtn = document.querySelector('.sub-tab[data-tab="messages"]');
            if (tabBtn) tabBtn.textContent = '💬 Mesej Anak 🔴';
          }
        } else if (msg.type === 'alert') {
          showToast(`🛡️ ${msg.message}`);
          if (msg.deviceId === state.selectedId && state.activeTab === 'usage') {
            loadLogs(state.selectedId);
          }
        }
      } catch {}
    };

    ws.onclose = () => {
      $('ws-status').textContent = 'Terputus • Menyambung...';
      $('ws-status').className = 'pill pill-warn';
      clearTimeout(state.wsRetryTimer);
      if (state.token) {
        state.wsRetryTimer = setTimeout(connectWS, 2500);
      }
    };
  }

  async function enterPortal() {
    $('auth-view').classList.add('hidden');
    $('portal-view').classList.remove('hidden');
    $('parent-name-label').textContent = state.parent ? state.parent.name : '';
    $('usage-date-picker').value = todayStr();

    try {
      state.serverInfo = await api('/api/server-info');
      if (state.serverInfo.apkReady) {
        $('apk-download-btn').classList.remove('hidden');
      }
    } catch {}

    try {
      const data = await api('/api/devices');
      state.devices = data.devices || [];
      if (state.devices.length > 0 && !state.selectedId) {
        state.selectedId = state.devices[0].id;
      }
      renderDeviceList();
      renderSelectedDevice();
    } catch (err) {
      showToast(err.message);
    }

    connectWS();
  }

  function getSelectedDevice() {
    return state.devices.find((d) => d.id === state.selectedId) || null;
  }

  function renderDeviceList() {
    const list = $('device-list');
    list.innerHTML = '';
    if (state.devices.length === 0) {
      list.innerHTML = '<p class="muted tiny" style="padding:8px 4px;">Belum ada telefon dipautkan.</p>';
      return;
    }

    for (const dev of state.devices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `device-item ${dev.id === state.selectedId ? 'active' : ''}`;
      btn.innerHTML = `
        <div class="device-item-top">
          <strong>${escapeHtml(dev.name)}</strong>
          <span class="dot ${dev.online ? 'dot-on' : 'dot-off'}"></span>
        </div>
        <div class="tiny muted">
          ${dev.online ? `Aktif: ${escapeHtml(dev.currentAppName || 'Skrin Utama')}` : (dev.isPaired ? 'Luar talian' : `Kod: ${dev.pairingCode}`)}
        </div>
      `;
      btn.addEventListener('click', () => {
        state.selectedId = dev.id;
        state.lastMapKey = '';
        resetScreenViewer();
        renderDeviceList();
        renderSelectedDevice(true);
      });
      list.appendChild(btn);
    }
  }

  function resetScreenViewer() {
    $('live-screen-img').classList.add('hidden');
    $('live-screen-img').removeAttribute('src');
    $('screen-placeholder').classList.remove('hidden');
    $('screen-status-label').textContent = 'Tidak aktif';
    $('screen-fps-label').textContent = '—';
  }

  function renderSelectedDevice(fullRefresh = true) {
    const dev = getSelectedDevice();
    if (!dev) {
      $('empty-state').classList.remove('hidden');
      $('device-detail').classList.add('hidden');
      return;
    }

    $('empty-state').classList.add('hidden');
    $('device-detail').classList.remove('hidden');

    $('dev-title').textContent = dev.name;
    $('dev-online-pill').textContent = dev.online ? 'Dalam Talian (Live)' : 'Luar Talian';
    $('dev-online-pill').className = dev.online ? 'pill pill-online' : 'pill pill-offline';
    $('dev-sim-pill').classList.toggle('hidden', !dev.isSimulated);
    $('dev-meta').textContent = dev.isPaired
      ? `${dev.model || 'Android'} ${dev.androidVersion ? '• Android ' + dev.androidVersion : ''} • ID: ${dev.id}`
      : `Menunggu pautan • Kod Pasangan: ${dev.pairingCode}`;

    // Hero live stats
    $('live-app-name').textContent = dev.online ? (dev.currentAppName || 'Skrin Utama') : 'Tiada sambungan';
    $('live-activity-title').textContent = dev.online
      ? (dev.currentActivityTitle || dev.currentAppPkg || 'Aktif di latar depan')
      : 'Telefon anak berada di luar talian';

    const usedMin = Math.floor((dev.todayUsageSeconds || 0) / 60);
    const baseLimit = dev.policy ? dev.policy.dailyLimitMinutes : 120;
    const bonusMin = dev.policy ? (dev.policy.bonusMinutes || 0) : 0;
    const limitMin = baseLimit > 0 ? baseLimit + bonusMin : 0;
    $('live-usage-today').textContent = formatDuration(dev.todayUsageSeconds || 0);
    $('live-limit-text').textContent =
      limitMin > 0
        ? `Had harian: ${baseLimit} min${bonusMin > 0 ? ` (+${bonusMin}m bonus)` : ''}`
        : 'Had harian: Tiada had';
    const pct = limitMin > 0 ? Math.min(100, Math.round((usedMin / limitMin) * 100)) : 0;
    const bar = $('usage-progress-bar');
    bar.style.width = `${pct}%`;
    bar.classList.toggle('over', limitMin > 0 && usedMin >= limitMin);

    $('live-battery').textContent = dev.batteryLevel >= 0 ? `🔋 ${dev.batteryLevel}%` : '—';
    $('live-screen-state').textContent = `Skrin: ${dev.online ? (dev.screenOn ? 'Menyala' : 'Padam / Kunci') : '—'}`;
    $('live-last-seen').textContent = `Kemas kini: ${formatTime(dev.lastSeenAt)}`;

    // Pause button state
    const paused = dev.policy && dev.policy.devicePaused;
    const pauseBtn = $('btn-toggle-pause');
    pauseBtn.textContent = paused ? '▶ Sambung Semula Telefon' : '⏸ Jeda Telefon';
    pauseBtn.className = paused ? 'btn btn-primary btn-sm' : 'btn btn-danger btn-sm';

    // Screen share button state
    $('screen-app-label').textContent = dev.currentAppName || '—';
    if (dev.screenSharing) {
      $('btn-start-screen').classList.add('hidden');
      $('btn-stop-screen').classList.remove('hidden');
      $('screen-status-label').textContent = 'Menstrim Langsung 🟢';
    } else {
      $('btn-start-screen').classList.remove('hidden');
      $('btn-stop-screen').classList.add('hidden');
      $('screen-status-label').textContent = 'Tidak aktif';
    }

    // Location update
    renderLocation(dev);

    if (fullRefresh) {
      populatePolicyForm(dev.policy);
      loadUsage(dev.id);
      loadLogs(dev.id);
      loadLocations(dev.id);
      loadMessages(dev.id);
    }
  }

  function populatePolicyForm(policy) {
    if (!policy) return;
    $('policy-limit-range').value = Math.min(480, policy.dailyLimitMinutes);
    $('policy-limit-num').value = policy.dailyLimitMinutes;
    $('policy-bedtime-enabled').checked = policy.bedtimeEnabled;
    $('policy-bedtime-start').value = policy.bedtimeStart || '22:00';
    $('policy-bedtime-end').value = policy.bedtimeEnd || '06:30';
    $('policy-parent-pin').value = policy.parentPin || '1234';
    $('policy-lock-settings').checked = policy.lockSettings !== false;
    state.draftBlockedApps = [...(policy.blockedApps || [])];
    state.draftAppLimits = { ...(policy.appLimits || {}) };
    renderBlockedControls();
  }

  function renderBlockedControls() {
    const dev = getSelectedDevice();
    const listEl = $('installed-apps-list');
    if (!listEl) return;

    // Merge installed apps from child phone + popular apps + any custom blocked/limited pkgs
    const appMap = new Map();
    if (dev && Array.isArray(dev.installedApps)) {
      for (const a of dev.installedApps) {
        if (a.packageName) appMap.set(a.packageName, a.appName || a.packageName);
      }
    }
    for (const a of POPULAR_APPS) {
      if (!appMap.has(a.pkg)) appMap.set(a.pkg, a.name);
    }
    for (const pkg of state.draftBlockedApps) {
      if (!appMap.has(pkg)) appMap.set(pkg, pkg);
    }
    for (const pkg of Object.keys(state.draftAppLimits)) {
      if (!appMap.has(pkg)) appMap.set(pkg, pkg);
    }

    const q = (state.appSearchQuery || '').trim().toLowerCase();
    const entries = [...appMap.entries()]
      .map(([pkg, name]) => ({
        pkg,
        name,
        blocked: state.draftBlockedApps.includes(pkg),
        limitMin: Number(state.draftAppLimits[pkg] || 0)
      }))
      .filter((item) => !q || item.name.toLowerCase().includes(q) || item.pkg.toLowerCase().includes(q))
      .sort((a, b) => {
        if (a.blocked !== b.blocked) return a.blocked ? -1 : 1;
        if ((a.limitMin > 0) !== (b.limitMin > 0)) return a.limitMin > 0 ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    const badge = $('installed-count-badge');
    if (badge) badge.textContent = `${appMap.size} app`;

    listEl.innerHTML = '';
    if (entries.length === 0) {
      listEl.innerHTML = '<p class="muted tiny">Tiada aplikasi sepadan dengan carian anda.</p>';
      return;
    }

    for (const item of entries) {
      const row = document.createElement('div');
      row.className = `app-control-row ${item.blocked ? 'is-blocked' : ''}`;
      row.innerHTML = `
        <div class="app-control-info">
          <div class="app-control-name">${escapeHtml(item.name)}</div>
          <div class="app-control-pkg">${escapeHtml(item.pkg)}</div>
        </div>
        <div class="app-control-actions">
          <input type="number" min="0" max="720" value="${item.limitMin}" title="Had minit sehari (0 = tiada had)" class="app-limit-input" />
          <span class="tiny muted">min</span>
          <button type="button" class="btn btn-sm ${item.blocked ? 'btn-danger' : 'btn-outline'}">
            ${item.blocked ? '🚫 Disekat' : 'Sekat'}
          </button>
        </div>
      `;

      const numInput = row.querySelector('input');
      numInput.addEventListener('change', () => {
        const val = Math.max(0, Math.round(Number(numInput.value) || 0));
        numInput.value = val;
        if (val > 0) state.draftAppLimits[item.pkg] = val;
        else delete state.draftAppLimits[item.pkg];
      });

      const toggleBtn = row.querySelector('button');
      toggleBtn.addEventListener('click', () => {
        if (state.draftBlockedApps.includes(item.pkg)) {
          state.draftBlockedApps = state.draftBlockedApps.filter((p) => p !== item.pkg);
        } else {
          state.draftBlockedApps.push(item.pkg);
        }
        renderBlockedControls();
      });

      listEl.appendChild(row);
    }
  }

  async function loadUsage(deviceId) {
    try {
      const dateStr = $('usage-date-picker').value || todayStr();
      const report = await api(`/api/devices/${deviceId}/usage?date=${encodeURIComponent(dateStr)}`);
      renderUsageReport(report);
    } catch {}
  }

  function renderUsageReport(report) {
    const dev = getSelectedDevice();
    const blocked = (dev && dev.policy && dev.policy.blockedApps) || [];
    const container = $('usage-bars');
    container.innerHTML = '';

    if (!report || !report.apps || report.apps.length === 0) {
      container.innerHTML = '<p class="muted tiny">Tiada rekod penggunaan aplikasi untuk tarikh ini.</p>';
    } else {
      const maxSec = Math.max(60, report.apps[0].secondsUsed);
      for (const app of report.apps) {
        const pct = Math.max(4, Math.round((app.secondsUsed / maxSec) * 100));
        const isBlocked = blocked.includes(app.packageName);
        const row = document.createElement('div');
        row.className = 'usage-row';
        row.innerHTML = `
          <div class="usage-row-top">
            <div>
              <strong>${escapeHtml(app.appName)}</strong>
              <span class="tiny muted"> • ${formatDuration(app.secondsUsed)}</span>
            </div>
            <button type="button" class="btn btn-sm ${isBlocked ? 'btn-danger' : 'btn-outline'}">
              ${isBlocked ? '🚫 Disekat' : 'Sekat'}
            </button>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${isBlocked ? 'over' : ''}" style="width:${pct}%"></div>
          </div>
        `;
        row.querySelector('button').addEventListener('click', async () => {
          if (!dev) return;
          const next = isBlocked
            ? blocked.filter((p) => p !== app.packageName)
            : [...blocked, app.packageName];
          await savePolicyPatch(dev.id, { blockedApps: next });
          state.draftBlockedApps = next;
          renderBlockedControls();
          loadUsage(dev.id);
        });
        container.appendChild(row);
      }
    }

    const weekEl = $('weekly-chart');
    weekEl.innerHTML = '';
    const weekly = (report && report.weekly) || [];
    if (weekly.length === 0) {
      weekEl.innerHTML = '<p class="muted tiny" style="margin:auto;">Belum ada data 7 hari.</p>';
      return;
    }
    const maxW = Math.max(60, ...weekly.map((w) => w.totalSeconds));
    for (const day of weekly) {
      const h = Math.max(8, Math.round((day.totalSeconds / maxW) * 85));
      const col = document.createElement('div');
      col.className = 'week-col';
      col.innerHTML = `
        <span class="tiny muted">${Math.round(day.totalSeconds / 60)}m</span>
        <div class="week-bar" style="height:${h}px"></div>
        <span class="tiny muted">${day.date.slice(5)}</span>
      `;
      weekEl.appendChild(col);
    }
  }

  async function loadLogs(deviceId) {
    try {
      const { logs } = await api(`/api/devices/${deviceId}/logs`);
      const list = $('activity-log-list');
      list.innerHTML = '';
      if (!logs || logs.length === 0) {
        list.innerHTML = '<p class="muted tiny">Tiada log aktiviti lagi.</p>';
        return;
      }
      for (const log of logs) {
        const item = document.createElement('div');
        item.className = `log-item log-${log.eventType}`;
        item.innerHTML = `
          <div style="display:flex;justify-content:space-between;gap:8px;">
            <strong>${escapeHtml(log.appName || log.eventType.toUpperCase())}</strong>
            <span class="tiny muted">${formatTime(log.createdAt)}</span>
          </div>
          <div class="muted tiny">${escapeHtml(log.detail || log.packageName)}</div>
        `;
        list.appendChild(item);
      }
    } catch {}
  }

  function renderLocation(dev) {
    const loc = dev.location;
    const summary = $('loc-summary');
    const mapBox = $('map-container');
    if (!loc) {
      mapBox.innerHTML =
        '<div style="padding:18px;text-align:center;"><p class="muted tiny">Belum ada koordinat GPS diterima daripada peranti anak.</p><p class="muted tiny" style="margin-top:6px;">Pastikan <strong>Location / GPS</strong> dihidupkan di tablet anak &amp; kebenaran <strong>#3 Lokasi GPS</strong> berwarna hijau di app PantauAnak, kemudian tekan <strong>📍 Kemas Kini Lokasi</strong>.</p></div>';
      summary.innerHTML = '';
      return;
    }
    const key = `${loc.lat.toFixed(4)},${loc.lng.toFixed(4)}`;
    if (state.lastMapKey !== key) {
      state.lastMapKey = key;
      const gmapSrc = `https://maps.google.com/maps?q=${loc.lat},${loc.lng}&z=16&output=embed`;
      mapBox.innerHTML = `<iframe src="${gmapSrc}" loading="lazy" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>`;
    }
    summary.innerHTML = `
      <div class="info-row"><span>Koordinat</span><strong>${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}</strong></div>
      <div class="info-row"><span>Ketepatan</span><strong>±${Math.round(loc.accuracy || 0)} meter</strong></div>
      <div class="info-row"><span>Kemas Kini</span><strong>${formatTime(loc.updatedAt)}</strong></div>
      <div class="btn-row">
        <a class="btn btn-primary btn-sm" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${loc.lat},${loc.lng}">
          🗺️ Buka di Google Maps
        </a>
        <a class="btn btn-outline btn-sm" target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lng}#map=16/${loc.lat}/${loc.lng}">
          OpenStreetMap
        </a>
      </div>
    `;
  }

  async function loadMessages(deviceId) {
    try {
      const { messages } = await api(`/api/devices/${deviceId}/messages`);
      const el = $('chat-thread');
      if (!el) return;
      el.innerHTML = '';
      if (!messages || messages.length === 0) {
        el.innerHTML = '<p class="muted tiny" style="margin:auto;">Belum ada mesej lagi. Taip mesej di bawah — ia akan muncul penuh skrin di telefon anak!</p>';
        return;
      }
      for (const m of messages) {
        appendChatMessage(m, false);
      }
      el.scrollTop = el.scrollHeight;
    } catch {}
  }

  function appendChatMessage(m, scroll = true) {
    const el = $('chat-thread');
    if (!el || !m) return;
    if (el.querySelector(`[data-msg-id="${m.id}"]`)) return;
    const emptyP = el.querySelector('p.muted');
    if (emptyP) emptyP.remove();
    const div = document.createElement('div');
    div.dataset.msgId = String(m.id);
    div.className = `chat-bubble ${m.sender === 'child' ? 'chat-child' : 'chat-parent'}`;
    div.innerHTML = `
      <div>${escapeHtml(m.body)}</div>
      <div class="chat-meta">${m.sender === 'child' ? '👧 Anak' : '🛡️ Ibu Bapa'} • ${formatTime(m.createdAt)}</div>
    `;
    el.appendChild(div);
    if (scroll) el.scrollTop = el.scrollHeight;
  }

  async function loadLocations(deviceId) {
    try {
      const { locations } = await api(`/api/devices/${deviceId}/locations`);
      const list = $('loc-history-list');
      list.innerHTML = '';
      if (!locations || locations.length === 0) {
        list.innerHTML = '<p class="muted tiny">Tiada sejarah lokasi lagi.</p>';
        return;
      }
      for (const loc of locations) {
        const item = document.createElement('div');
        item.className = 'log-item';
        item.innerHTML = `
          <div style="display:flex;justify-content:space-between;">
            <strong>${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}</strong>
            <span class="tiny muted">${formatTime(loc.createdAt)}</span>
          </div>
          <div class="tiny muted">Ketepatan ±${Math.round(loc.accuracy || 0)}m • <a target="_blank" style="color:#93c5fd;" href="https://www.google.com/maps?q=${loc.lat},${loc.lng}">Peta</a></div>
        `;
        list.appendChild(item);
      }
    } catch {}
  }

  async function savePolicyPatch(deviceId, patch) {
    try {
      const res = await api(`/api/devices/${deviceId}/policy`, {
        method: 'PUT',
        body: JSON.stringify(patch)
      });
      const idx = state.devices.findIndex((d) => d.id === deviceId);
      if (idx >= 0 && res.device) state.devices[idx] = res.device;
      renderSelectedDevice(false);
      showToast('Dasar berjaya disimpan & dihantar ke telefon anak!');
    } catch (err) {
      showToast(err.message);
    }
  }

  async function sendCommand(command, payload = {}) {
    const dev = getSelectedDevice();
    if (!dev) return;
    try {
      const res = await api(`/api/devices/${dev.id}/command`, {
        method: 'POST',
        body: JSON.stringify({ command, payload })
      });
      if (!res.delivered) {
        showToast('Peranti anak sedang di luar talian. Arahan tidak dapat dihantar.');
      } else {
        showToast('Arahan dihantar ke telefon anak.');
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  // Event listeners for tabs & controls
  document.querySelectorAll('.sub-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      state.activeTab = tab;
      document.querySelectorAll('.sub-tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.add('hidden'));
      $(`pane-${tab}`).classList.remove('hidden');

      const dev = getSelectedDevice();
      if (dev) {
        if (tab === 'usage') {
          loadUsage(dev.id);
          loadLogs(dev.id);
        } else if (tab === 'location') {
          loadLocations(dev.id);
        } else if (tab === 'messages') {
          const tabBtn = document.querySelector('.sub-tab[data-tab="messages"]');
          if (tabBtn) tabBtn.textContent = '💬 Mesej Anak';
          loadMessages(dev.id);
        }
      }
    });
  });

  $('policy-limit-range').addEventListener('input', (e) => {
    $('policy-limit-num').value = e.target.value;
  });
  $('policy-limit-num').addEventListener('input', (e) => {
    $('policy-limit-range').value = Math.min(480, Number(e.target.value) || 0);
  });

  $('btn-add-custom-pkg').addEventListener('click', () => {
    const val = $('custom-pkg-input').value.trim();
    if (!val) return;
    if (!state.draftBlockedApps.includes(val)) {
      state.draftBlockedApps.push(val);
      renderBlockedControls();
    }
    $('custom-pkg-input').value = '';
  });

  function submitAllPolicy() {
    const dev = getSelectedDevice();
    if (!dev) return;
    const pin = $('policy-parent-pin').value.replace(/\D/g, '');
    if (pin.length < 4) {
      showToast('PIN Ibu Bapa mestilah sekurang-kurangnya 4 digit.');
      return;
    }
    savePolicyPatch(dev.id, {
      dailyLimitMinutes: Number($('policy-limit-num').value) || 0,
      bedtimeEnabled: $('policy-bedtime-enabled').checked,
      bedtimeStart: $('policy-bedtime-start').value,
      bedtimeEnd: $('policy-bedtime-end').value,
      parentPin: pin,
      lockSettings: $('policy-lock-settings').checked,
      blockedApps: state.draftBlockedApps,
      appLimits: state.draftAppLimits
    });
  }

  $('btn-save-policy').addEventListener('click', submitAllPolicy);
  $('btn-save-apps-policy').addEventListener('click', submitAllPolicy);
  $('app-search-input').addEventListener('input', (e) => {
    state.appSearchQuery = e.target.value || '';
    renderBlockedControls();
  });

  $('btn-add-bonus').addEventListener('click', () => {
    const dev = getSelectedDevice();
    if (!dev) return;
    savePolicyPatch(dev.id, { addBonusMinutes: 15 });
  });

  $('btn-toggle-pause').addEventListener('click', () => {
    const dev = getSelectedDevice();
    if (!dev) return;
    const paused = !(dev.policy && dev.policy.devicePaused);
    savePolicyPatch(dev.id, { devicePaused: paused });
  });

  $('btn-ring').addEventListener('click', () => {
    const tabBtn = document.querySelector('.sub-tab[data-tab="messages"]');
    if (tabBtn) tabBtn.click();
    const inp = $('chat-input');
    if (inp) inp.focus();
  });

  $('chat-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('chat-input');
    const text = inp.value.trim();
    if (!text) return;
    inp.value = '';
    await sendCommand('ring_alert', { message: text });
  });

  document.querySelectorAll('.quick-msg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = btn.dataset.msg;
      if (text) sendCommand('ring_alert', { message: text });
    });
  });

  $('btn-refresh-msgs').addEventListener('click', () => {
    const dev = getSelectedDevice();
    if (dev) loadMessages(dev.id);
  });
  $('btn-start-screen').addEventListener('click', () => sendCommand('start_screen_share'));
  $('btn-stop-screen').addEventListener('click', () => {
    sendCommand('stop_screen_share');
    resetScreenViewer();
  });
  $('btn-req-location').addEventListener('click', () => sendCommand('request_location'));
  $('btn-refresh-logs').addEventListener('click', () => {
    const dev = getSelectedDevice();
    if (dev) {
      loadLogs(dev.id);
      loadUsage(dev.id);
    }
  });
  $('usage-date-picker').addEventListener('change', () => {
    const dev = getSelectedDevice();
    if (dev) loadUsage(dev.id);
  });

  $('btn-delete-dev').addEventListener('click', async () => {
    const dev = getSelectedDevice();
    if (!dev) return;
    if (!confirm(`Padam peranti "${dev.name}" daripada portal?`)) return;
    try {
      await api(`/api/devices/${dev.id}`, { method: 'DELETE' });
      state.devices = state.devices.filter((d) => d.id !== dev.id);
      state.selectedId = state.devices[0] ? state.devices[0].id : null;
      resetScreenViewer();
      renderDeviceList();
      renderSelectedDevice(true);
      showToast('Peranti dipadam.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Add Device / Pairing Modal
  function openCreateModal() {
    $('modal-title').textContent = 'Tambah Telefon Anak Baru';
    $('modal-create-step').classList.remove('hidden');
    $('modal-code-step').classList.add('hidden');
    $('new-device-name').value = '';
    $('pair-modal').classList.remove('hidden');
  }

  function openCodeModal(dev) {
    $('modal-title').textContent = `Pautkan: ${dev.name}`;
    $('modal-create-step').classList.add('hidden');
    $('modal-code-step').classList.remove('hidden');
    $('modal-pairing-code').textContent = dev.pairingCode || '------';

    const urlsEl = $('modal-server-urls');
    urlsEl.innerHTML = '';
    const urls = new Set([location.origin]);
    if (state.serverInfo && Array.isArray(state.serverInfo.localIps)) {
      for (const ip of state.serverInfo.localIps) {
        urls.add(`http://${ip}:${state.serverInfo.port}`);
      }
    }
    for (const u of urls) {
      const div = document.createElement('div');
      div.innerHTML = `<code>${escapeHtml(u)}</code>`;
      urlsEl.appendChild(div);
    }
    $('pair-modal').classList.remove('hidden');
  }

  function closeModal() {
    $('pair-modal').classList.add('hidden');
  }

  $('open-add-modal-btn').addEventListener('click', openCreateModal);
  $('empty-add-btn').addEventListener('click', openCreateModal);
  $('close-modal-btn').addEventListener('click', closeModal);
  document.querySelector('.modal-backdrop').addEventListener('click', closeModal);

  $('btn-pair-info').addEventListener('click', () => {
    const dev = getSelectedDevice();
    if (dev) openCodeModal(dev);
  });

  $('create-device-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { device } = await api('/api/devices', {
        method: 'POST',
        body: JSON.stringify({ name: $('new-device-name').value.trim(), simulated: false })
      });
      state.devices.unshift(device);
      state.selectedId = device.id;
      renderDeviceList();
      renderSelectedDevice(true);
      openCodeModal(device);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('modal-regen-btn').addEventListener('click', async () => {
    const dev = getSelectedDevice();
    if (!dev) return;
    try {
      const { device } = await api(`/api/devices/${dev.id}/regenerate-code`, { method: 'POST' });
      const idx = state.devices.findIndex((d) => d.id === device.id);
      if (idx >= 0) state.devices[idx] = device;
      openCodeModal(device);
      showToast('Kod pasangan baru dijana.');
    } catch (err) {
      showToast(err.message);
    }
  });

  async function createDemoDevice() {
    try {
      const count = state.devices.filter((d) => d.isSimulated).length + 1;
      const { device } = await api('/api/devices', {
        method: 'POST',
        body: JSON.stringify({ name: `Telefon Anak Simulasi #${count}`, simulated: true })
      });
      state.devices.unshift(device);
      state.selectedId = device.id;
      resetScreenViewer();
      renderDeviceList();
      renderSelectedDevice(true);
      showToast('Telefon simulasi aktif! Cuba tekan "Minta Paparan Skrin" atau sekat app.');
    } catch (err) {
      showToast(err.message);
    }
  }

  $('add-demo-btn').addEventListener('click', createDemoDevice);
  $('empty-demo-btn').addEventListener('click', createDemoDevice);

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Boot check
  async function init() {
    if (state.token) {
      try {
        const { parent } = await api('/api/auth/me');
        state.parent = parent;
        return enterPortal();
      } catch {
        logoutLocal();
      }
    }
  }

  init();
})();
