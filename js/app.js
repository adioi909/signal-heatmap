/* Signal Heatmap app: UI, survey loop, rendering. Listen-only. */
(function () {
  'use strict';
  var C = window.SHCore, D = window.SHDemo, SRC = window.SHSources, ST = window.SHStore, H = window.SHHeat;
  var $ = function (id) { return document.getElementById(id); };
  var S = ST.loadSettings();
  var FT = 0.3048;
  var st = {
    session: null, samples: [], surveying: false, demo: false,
    filter: { kind: 'strongest', band: '' }, band: '',
    wifi: { aps: [], t: 0, seq: 0 }, ble: new Map(), signals: new Map(), newSince: false,
    pos: null, selCell: null, auto: false, bgImg: null,
    map: null, meMarker: null, meCircle: null, wakeLock: null,
    helper: null, bleScan: null, geoWatch: null, demoTimer: null, tickTimer: null, world: null, demoT: 0, lastBleHist: 0
  };

  // ---------- small UI helpers ----------
  function toast(msg, ms) { var t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.add('hidden'); }, ms || 4500); }
  function chip(name, state, title) { var c = $('chip-' + name); c.className = 'chip ' + (state || ''); if (title) c.title = title; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function showView(name) {
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    document.querySelectorAll('.tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.view === name); });
    if (name === 'survey') setTimeout(function () { if (st.map) st.map.invalidateSize(); sizeCanvases(); redraw(); }, 30);
    if (name === 'signals') renderSignals(true);
    if (name === 'sessions') renderSessions();
  }
  function dl(name, text, type) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  function safeName(s) { return String(s || 'survey').replace(/[^\w\-]+/g, '_').slice(0, 60); }

  // ---------- readings ----------
  function nameMap() { var m = {}; st.signals.forEach(function (g) { m[g.id] = g.type === 'wifi' ? (g.name || '(hidden)') + ' ' + g.id.slice(-5) : (g.name || 'BLE ' + g.id.slice(0, 6)); }); return m; }
  function touchSignal(type, id, name, rssi, extra, pushHist) {
    var key = type[0] + ':' + id, g = st.signals.get(key);
    if (!g) { g = { key: key, type: type, id: id, name: name, hist: [], best: rssi }; st.signals.set(key, g); }
    if (name) g.name = name;
    g.rssi = rssi; g.t = Date.now(); if (rssi > g.best) g.best = rssi;
    if (extra) Object.assign(g, extra);
    if (pushHist) { g.hist.push(rssi); if (g.hist.length > 40) g.hist.shift(); }
  }
  function onWifiScan(aps) {
    st.wifi = { aps: aps, t: Date.now(), seq: st.wifi.seq + 1 }; st.newSince = true;
    aps.forEach(function (a) { touchSignal('wifi', a.bssid, a.ssid, a.rssi, { band: a.band, ch: a.ch, freq: a.freq, caps: a.caps }, true); });
  }
  function onBle(a) {
    var e = st.ble.get(a.id), now = Date.now();
    // keep the strongest reading within a short window; adverts arrive many times a second
    if (!e || now - e.t > 1500 || a.rssi > e.rssi) st.ble.set(a.id, { id: a.id, name: a.name, rssi: a.rssi, mfr: a.mfr, t: now });
    st.newSince = true;
    touchSignal('ble', a.id, a.name, a.rssi, { mfr: a.mfr }, false);
  }
  function currentReadings() {
    var now = Date.now(), wifi = [], ble = [];
    if (now - st.wifi.t < 8000) wifi = st.wifi.aps.map(function (a) { return { bssid: a.bssid, ssid: a.ssid, rssi: a.rssi, freq: a.freq, ch: a.ch, band: a.band, caps: a.caps }; });
    st.ble.forEach(function (b) { if (now - b.t < 5000) ble.push({ id: b.id, name: b.name, rssi: b.rssi, mfr: b.mfr }); });
    return { wifi: wifi, ble: ble };
  }
  function addSample(extra) {
    var r = currentReadings();
    if (!r.wifi.length && !r.ble.length) return null;
    var s = Object.assign({ sid: st.session.id, t: Date.now(), mode: st.session.mode, wifi: r.wifi, ble: r.ble }, extra);
    st.samples.push(s); st.session.count = st.samples.length; st.newSince = false;
    if (st.session.mode === 'gps' && !st.session.origin) { st.session.origin = { lat: s.lat, lon: s.lon }; ST.saveSession(st.session); }
    ST.addSample(s);
    redraw(); updateStats();
    return s;
  }
  function sampleGps() {
    var p = st.pos;
    if (!p || Date.now() - p.t > 10000 || !st.newSince) return null;
    if (p.acc > S.minAcc) { $('stat-pos').textContent = 'GPS ±' + Math.round(p.acc) + ' m (waiting < ' + S.minAcc + ')'; return null; }
    return addSample({ lat: p.lat, lon: p.lon, acc: p.acc, alt: p.alt });
  }
  function sampleCell() {
    if (!st.selCell) { toast('Tap the grid square you are standing in first.'); return null; }
    var s = addSample({ r: st.selCell.r, c: st.selCell.c });
    if (!s) toast('No signals yet: wait for a Wi-Fi scan or a Bluetooth advert.', 3000);
    return s;
  }

  // ---------- sources ----------
  function onPos(p) {
    st.pos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy || 0, alt: p.coords.altitude, t: Date.now() };
    chip('gps', p.coords.accuracy <= S.minAcc ? 'on' : 'connecting', 'GPS ±' + Math.round(p.coords.accuracy) + ' m');
    updateMe(); updateStats();
  }
  function startSources() {
    stopSources();
    if (st.demo) return startDemo();
    if (S.useBle) {
      st.bleScan = new SRC.BleScanner({ onAdvert: onBle, onStatus: function (s, t) { chip('ble', s, t); if (s === 'error') toast(t, 9000); } });
      st.bleScan.start();
    }
    if (S.useWifi) {
      st.helper = new SRC.WifiHelper({ url: S.helperUrl, interval: S.pollMs, onScan: onWifiScan, onStatus: function (s, t) {
        chip('wifi', s, t); if (s === 'error' && st.lastWifiErr !== t) { st.lastWifiErr = t; toast(t, 9000); } if (s === 'on') st.lastWifiErr = null; } });
      st.helper.start();
    }
    if (st.session.mode === 'gps') {
      if (!navigator.geolocation) { chip('gps', 'error'); toast('No GPS in this browser.'); }
      else {
        chip('gps', 'connecting', 'Waiting for GPS…');
        st.geoWatch = navigator.geolocation.watchPosition(onPos, function (e) {
          chip('gps', 'error', e.message);
          toast(e.code === 1 ? 'Location permission denied. Allow Location for this site in Chrome (lock icon > Permissions) and make sure Location is on.' : 'GPS: ' + e.message, 8000);
        }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
      }
    }
    st.tickTimer = setInterval(tick, Math.max(1000, S.pollMs));
  }
  function stopSources() {
    if (st.helper) st.helper.stop(); st.helper = null;
    if (st.bleScan) st.bleScan.stop(); st.bleScan = null;
    if (st.geoWatch != null) navigator.geolocation.clearWatch(st.geoWatch); st.geoWatch = null;
    clearInterval(st.tickTimer); clearInterval(st.demoTimer); st.tickTimer = st.demoTimer = null;
    ['wifi', 'ble', 'gps'].forEach(function (n) { chip(n, ''); });
  }
  function startDemo() {
    st.world = st.world || new D.World(4242);
    chip('wifi', 'on', 'Demo Wi-Fi'); chip('ble', 'on', 'Demo BLE'); chip('gps', st.session.mode === 'gps' ? 'on' : '', 'Demo GPS');
    var proj = C.projector(D.ORIGIN.lat, D.ORIGIN.lon);
    function step() {
      st.demoT += 1;
      var m;
      if (st.session.mode === 'gps') {
        m = st.world.walk(st.demoT, 3);
        var ll = proj.inv(m.x, m.y);
        onPos({ coords: { latitude: ll.lat, longitude: ll.lon, accuracy: 4 + Math.abs(Math.sin(st.demoT)) * 3, altitude: 180 } });
      } else {
        if (!st.selCell) st.selCell = { r: 0, c: 0 };
        var g = st.session.grid, cm = g.cell * (g.unit === 'ft' ? FT : 1);
        m = { x: (st.selCell.c + 0.5) * cm * 4, y: (st.selCell.r + 0.5) * cm * 4 };  // demo grid spans part of the yard
      }
      onWifiScan(C.parseTermuxScan(st.world.wifiAt(m.x, m.y)).aps);
      st.world.bleAt(m.x, m.y).forEach(onBle);
      tick();
      if (st.session.mode === 'grid' && st.auto) advanceCell();
    }
    step();
    st.demoTimer = setInterval(step, 1000);
  }
  function advanceCell() {
    var g = st.session.grid, c = st.selCell, n = c.r * g.cols + (c.r % 2 ? g.cols - 1 - c.c : c.c) + 1;
    if (n >= g.rows * g.cols) n = 0;
    var r = Math.floor(n / g.cols), col = n % g.cols; if (r % 2) col = g.cols - 1 - col;
    st.selCell = { r: r, c: col }; updateSampleBtn();
  }
  function tick() {
    var now = Date.now();
    if (now - st.lastBleHist > 1000) {   // BLE sparkline: one point per second
      st.lastBleHist = now;
      st.ble.forEach(function (b) { var g = st.signals.get('b:' + b.id); if (g && now - b.t < 3000) { g.hist.push(b.rssi); if (g.hist.length > 40) g.hist.shift(); } });
    }
    if (st.surveying && st.session) {
      if (st.session.mode === 'gps') sampleGps();
      else if (st.auto && st.selCell && st.newSince) sampleCell();
    }
    renderSignals(false); updateStats();
  }
  function wake(on) {
    if (on && 'wakeLock' in navigator) navigator.wakeLock.request('screen').then(function (l) { st.wakeLock = l; }).catch(function () {});
    if (!on && st.wakeLock) { st.wakeLock.release().catch(function () {}); st.wakeLock = null; }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && st.surveying) wake(true);
    if (document.visibilityState === 'hidden') ST.flush();
  });

  function startSurvey() {
    if (!st.session) { return newSession({ name: 'Survey ' + C.localStamp(Date.now()).slice(0, 16), mode: 'gps' }).then(startSurvey); }
    st.surveying = true; startSources(); wake(true);
    $('btn-survey').textContent = '■ Stop'; $('btn-survey').className = 'btn big stop';
    return Promise.resolve();
  }
  function stopSurvey() {
    st.surveying = false; st.auto = false; $('btn-auto').classList.remove('on'); stopSources(); wake(false);
    $('btn-survey').textContent = '▶ Start'; $('btn-survey').className = 'btn big go';
    return ST.flush().then(function () { if (st.session) return ST.saveSession(st.session); });
  }

  // ---------- sessions ----------
  function newSession(o) {
    var s = { id: ST.newId(), name: o.name || 'Survey', mode: o.mode || 'gps', created: Date.now(), count: 0, grid: o.grid || null, origin: null };
    return ST.saveSession(s).then(function () { return openSession(s.id, s); });
  }
  function openSession(id, obj) {
    var stop = st.surveying ? stopSurvey() : ST.flush();
    return stop.then(function () { return obj ? obj : ST.listSessions().then(function (l) { return l.find(function (x) { return x.id === id; }); }); })
      .then(function (s) {
        if (!s) throw new Error('Session not found');
        st.session = s; localStorage.setItem('sh.lastSession', s.id);
        return ST.getSamples(s.id).then(function (samples) {
          st.samples = samples; s.count = samples.length; st.selCell = null; st.bgImg = null;
          $('session-label').textContent = s.name + ' · ' + (s.mode === 'gps' ? 'GPS map' : 'grid');
          setupStage();
          if (s.mode === 'grid' && s.grid && s.grid.bg) { var im = new Image(); im.onload = function () { st.bgImg = im; redraw(); }; im.src = s.grid.bg; }
          showView('survey'); updateStats();
          return s;
        });
      });
  }
  function setupStage() {
    var s = st.session, gps = s && s.mode === 'gps';
    $('stage-empty').classList.toggle('hidden', !!s);
    $('map').classList.toggle('hidden', !gps);
    $('grid-wrap').classList.toggle('hidden', !s || gps);
    $('btn-sample').classList.toggle('hidden', !s || gps);
    $('btn-auto').classList.toggle('hidden', !s || gps);
    if (gps) {
      initMap();
      var c = s.origin || (st.samples[0] ? { lat: st.samples[0].lat, lon: st.samples[0].lon } : (st.demo ? D.ORIGIN : (st.pos || null)));
      if (c) st.map.setView([c.lat, c.lon], 19); else st.map.setView([39.5, -98.35], 4);
      if (st.samples.length > 1) fitSamples();
      setTimeout(function () { st.map.invalidateSize(); sizeCanvases(); redraw(); }, 50);
    } else { sizeCanvases(); updateSampleBtn(); }
  }
  function renderSessions() {
    ST.listSessions().then(function (list) {
      var el = $('sess-list');
      if (!list.length) { el.innerHTML = '<p class="muted">No sessions yet.</p>'; return; }
      el.innerHTML = list.map(function (s) {
        var cur = st.session && st.session.id === s.id;
        return '<div class="sess' + (cur ? ' cur' : '') + '" data-id="' + s.id + '"><b>' + esc(s.name) + '</b><div class="muted small">' + (s.mode === 'gps' ? 'GPS map' : 'Grid ' + s.grid.rows + '×' + s.grid.cols + ' @ ' + s.grid.cell + ' ' + s.grid.unit) +
          ' · ' + (s.count || 0) + ' samples · ' + C.localStamp(s.created).slice(0, 16) + '</div><div class="acts">' +
          '<button class="btn" data-act="open">' + (cur ? 'Opened' : 'Open') + '</button><button class="btn" data-act="rename">Rename</button>' +
          '<button class="btn" data-act="csv">CSV</button><button class="btn" data-act="geojson">GeoJSON</button>' + (s.mode === 'gps' ? '<button class="btn" data-act="wigle">WiGLE CSV</button>' : '') +
          '<button class="btn" data-act="del">Delete</button></div></div>';
      }).join('');
    });
  }
  function exportText(kind, session, samples) {
    if (kind === 'csv') return C.toCSV(session, samples);
    if (kind === 'geojson') return JSON.stringify(C.toGeoJSON(session, samples), null, 1);
    return C.toWigle(session, samples, { includeBle: false });
  }
  function doExport(kind, id) {
    ST.flush().then(function () { return Promise.all([ST.listSessions(), ST.getSamples(id)]); }).then(function (r) {
      var s = r[0].find(function (x) { return x.id === id; }), samples = r[1];
      if (!samples.length) return toast('That session has no samples yet.');
      var ext = kind === 'geojson' ? '.geojson' : '.csv', pre = kind === 'wigle' ? 'WigleWifi_' : '';
      dl(pre + safeName(s.name) + ext, exportText(kind, s, samples), kind === 'geojson' ? 'application/geo+json' : 'text/csv');
    });
  }
  function importFile(file) {
    return file.text().then(function (text) {
      var imp = C.importText(text, file.name);
      if (!imp.samples.length) throw new Error('No samples found in that file');
      var grid = imp.grid;
      if (imp.mode === 'grid' && !grid) {
        var mr = 0, mc = 0; imp.samples.forEach(function (s) { if (s.r != null) { mr = Math.max(mr, s.r); mc = Math.max(mc, s.c); } });
        grid = { rows: mr + 1, cols: mc + 1, cell: 5, unit: 'ft' };
      }
      var s = { id: ST.newId(), name: imp.name + ' (import)', mode: imp.mode, created: Date.now(), count: imp.samples.length, grid: grid, origin: null };
      var first = imp.samples.find(function (x) { return x.lat != null; }); if (first) s.origin = { lat: first.lat, lon: first.lon };
      return ST.saveSession(s).then(function () {
        imp.samples.forEach(function (x) { x.sid = s.id; ST.addSample(x); });
        return ST.flush();
      }).then(function () { toast('Imported ' + imp.samples.length + ' samples.'); return openSession(s.id); });
    }).catch(function (e) { toast('Import failed: ' + e.message, 7000); });
  }
  function resizeImage(file, max) {
    return new Promise(function (res, rej) {
      var im = new Image(), url = URL.createObjectURL(file);
      im.onload = function () {
        var k = Math.min(1, max / Math.max(im.width, im.height)), c = document.createElement('canvas');
        c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.85));
      };
      im.onerror = function () { rej(new Error('Could not read that image')); }; im.src = url;
    });
  }

  // ---------- map ----------
  function initMap() {
    if (st.map) return;
    st.map = L.map('map', { zoomControl: true, zoomAnimation: false, maxZoom: 21, attributionControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 21,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(st.map);
    st.map.on('move zoom resize viewreset', redraw);
    st.map.on('resize', sizeCanvases);
  }
  function updateMe() {
    if (!st.map || !st.pos || !st.session || st.session.mode !== 'gps') return;
    var ll = [st.pos.lat, st.pos.lon];
    if (!st.meMarker) {
      st.meCircle = L.circle(ll, { radius: st.pos.acc, color: '#00e0a4', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(st.map);
      st.meMarker = L.circleMarker(ll, { radius: 8, color: '#000', weight: 3, fillColor: '#00e0a4', fillOpacity: 1, interactive: false }).addTo(st.map);
      if (!st.samples.length) st.map.setView(ll, 19);
    } else { st.meMarker.setLatLng(ll); st.meCircle.setLatLng(ll).setRadius(st.pos.acc); }
    if (st.follow) st.map.panTo(ll, { animate: false });
  }
  function fitSamples() {
    var ll = st.samples.filter(function (s) { return s.lat != null; }).map(function (s) { return [s.lat, s.lon]; });
    if (ll.length) st.map.fitBounds(L.latLngBounds(ll).pad(0.15), { maxZoom: 20 });
  }

  // ---------- rendering ----------
  var raf = 0;
  function redraw() { if (!raf) raf = requestAnimationFrame(function () { raf = 0; draw(); }); }
  function sizeCanvas(cv, w, h) {
    var dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr)); cv.style.width = w + 'px'; cv.style.height = h + 'px';
    var ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); return ctx;
  }
  function sizeCanvases() {
    var m = $('map'); if (!m.classList.contains('hidden')) sizeCanvas($('map-heat'), m.clientWidth, m.clientHeight);
    var g = $('grid-wrap'); if (!g.classList.contains('hidden')) sizeCanvas($('grid-canvas'), g.clientWidth, g.clientHeight);
  }
  window.addEventListener('resize', function () { sizeCanvases(); redraw(); });
  function singleTarget() { return ['wifi', 'ssid', 'ble'].indexOf(st.filter.kind) >= 0; }
  function draw() {
    if (!st.session || !$('view-survey').classList.contains('active')) return;
    if (st.session.mode === 'gps') drawMap(); else drawGrid();
  }
  // Aggregated target values per spot: [{x,y (meters or cells), v, n}]
  function aggPoints() {
    var pts = C.pointsFor(st.samples, st.filter, { deadZone: S.deadZone }), s = st.session;
    if (s.mode === 'gps') {
      var o = s.origin || (st.samples[0] && { lat: st.samples[0].lat, lon: st.samples[0].lon }); if (!o) return [];
      var pr = C.projector(o.lat, o.lon), b = S.binM;
      return C.aggregate(pts.filter(function (p) { return p.s.lat != null; }).map(function (p) {
        var m = pr.fwd(p.s.lat, p.s.lon); return { key: Math.round(m.x / b) + ',' + Math.round(m.y / b), x: m.x, y: m.y, v: p.v };
      }), S.agg).map(function (a) { var ll = pr.inv(a.x, a.y); a.lat = ll.lat; a.lon = ll.lon; return a; });
    }
    return C.aggregate(pts.filter(function (p) { return p.s.r != null; }).map(function (p) { return { key: p.s.r + ',' + p.s.c, x: p.s.c + 0.5, y: p.s.r + 0.5, v: p.v, extra: { r: p.s.r, c: p.s.c } }; }), S.agg);
  }
  function drawMap() {
    var cv = $('map-heat'), m = st.map, w = cv.clientWidth, h = cv.clientHeight, ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    var agg = aggPoints(); if (!agg.length) return;
    var px = agg.map(function (a) { var p = m.latLngToContainerPoint([a.lat, a.lon]); return { x: p.x, y: p.y, v: a.v, n: a.n }; });
    var c = m.getCenter(), mpp = 156543.03392 * Math.cos(c.lat * Math.PI / 180) / Math.pow(2, m.getZoom());
    var vis = px.filter(function (p) { return p.x > -w && p.y > -h && p.x < 2 * w && p.y < 2 * h; });
    if (S.showHeat) H.drawHeat(ctx, vis, { w: w, h: h, radius: S.radiusM / mpp, power: S.power, opacity: S.opacity, step: 5 });
    if (S.showDots) H.drawDots(ctx, vis);
    if (S.showDbm) H.drawLabels(ctx, vis, { w: w, h: h, size: S.labelSize });
    if (S.showLocator && singleTarget()) {
      var cen = C.centroid(agg.map(function (a) { return { x: a.x, y: a.y, v: a.v }; }), 8);
      if (cen) {
        var o = st.session.origin || { lat: agg[0].lat, lon: agg[0].lon }, ll = C.projector(o.lat, o.lon).inv(cen.x, cen.y), p = m.latLngToContainerPoint([ll.lat, ll.lon]);
        var sp = Math.max(3, cen.spread);
        H.drawLocator(ctx, p, sp / mpp, '≈ source ±' + Math.round(sp) + ' m'); st.lastLocator = { lat: ll.lat, lon: ll.lon, spread: sp };
      }
    }
  }
  function gridGeom() {
    var cv = $('grid-canvas'), g = st.session.grid, W = cv.clientWidth, Hh = cv.clientHeight;
    var cp = Math.floor(Math.min((W - 8) / g.cols, (Hh - 40) / g.rows)), gw = cp * g.cols, gh = cp * g.rows;
    return { cp: cp, ox: Math.floor((W - gw) / 2), oy: Math.floor((Hh - 30 - gh) / 2), gw: gw, gh: gh, W: W, H: Hh };
  }
  function drawGrid() {
    var cv = $('grid-canvas'), ctx = cv.getContext('2d'), g = st.session.grid, G = gridGeom();
    ctx.clearRect(0, 0, G.W, G.H);
    ctx.save(); ctx.translate(G.ox, G.oy);
    ctx.fillStyle = '#0d141b'; ctx.fillRect(0, 0, G.gw, G.gh);
    if (st.bgImg) { ctx.globalAlpha = 0.85; ctx.drawImage(st.bgImg, 0, 0, G.gw, G.gh); ctx.globalAlpha = 1; }
    var agg = aggPoints(), px = agg.map(function (a) { return { x: a.x * G.cp, y: a.y * G.cp, v: a.v, n: a.n }; });
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, G.gw, G.gh); ctx.clip();
    if (S.showHeat && px.length) H.drawHeat(ctx, px, { w: G.gw, h: G.gh, radius: S.gridRadius * G.cp, power: S.power, opacity: S.opacity, step: Math.max(3, Math.round(G.cp / 6)) });
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1; ctx.beginPath();
    for (var r = 0; r <= g.rows; r++) { ctx.moveTo(0, r * G.cp + 0.5); ctx.lineTo(G.gw, r * G.cp + 0.5); }
    for (var c = 0; c <= g.cols; c++) { ctx.moveTo(c * G.cp + 0.5, 0); ctx.lineTo(c * G.cp + 0.5, G.gh); }
    ctx.stroke();
    if (S.showDots && !S.showDbm) H.drawDots(ctx, px);
    if (S.showDbm) H.drawLabels(ctx, px, { w: G.gw, h: G.gh, size: Math.max(10, Math.min(22, Math.round(G.cp * 0.34))), gap: G.cp * 0.6 });
    if (st.selCell) { ctx.strokeStyle = '#00e0a4'; ctx.lineWidth = 4; ctx.strokeRect(st.selCell.c * G.cp + 2, st.selCell.r * G.cp + 2, G.cp - 4, G.cp - 4); }
    if (S.showLocator && singleTarget()) {
      var cen = C.centroid(agg.map(function (a) { return { x: a.x, y: a.y, v: a.v }; }), 6);
      if (cen) { var sp = Math.max(0.7, cen.spread); H.drawLocator(ctx, { x: cen.x * G.cp, y: cen.y * G.cp }, sp * G.cp, '≈ source ±' + (sp * g.cell).toFixed(0) + ' ' + g.unit); st.lastLocator = { x: cen.x, y: cen.y, spread: sp }; }
    }
    ctx.restore();
    ctx.fillStyle = '#93a4b4'; ctx.font = '13px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(g.cols + ' × ' + g.rows + ' cells · ' + g.cell + ' ' + g.unit + ' each (' + (g.cols * g.cell) + ' × ' + (g.rows * g.cell) + ' ' + g.unit + ')', G.W / 2, G.oy + G.gh + 18);
  }
  $('grid-canvas').addEventListener('click', function (e) {
    if (!st.session || st.session.mode !== 'grid') return;
    var rect = e.target.getBoundingClientRect(), G = gridGeom(), x = e.clientX - rect.left - G.ox, y = e.clientY - rect.top - G.oy;
    if (x < 0 || y < 0 || x >= G.gw || y >= G.gh) return;
    st.selCell = { r: Math.floor(y / G.cp), c: Math.floor(x / G.cp) }; updateSampleBtn(); redraw();
  });
  function updateSampleBtn() { $('btn-sample').textContent = st.selCell ? 'Sample R' + (st.selCell.r + 1) + ' C' + (st.selCell.c + 1) : 'Tap a cell'; }

  function updateStats() {
    var n = st.samples.length;
    $('stat-samples').textContent = n + ' sample' + (n === 1 ? '' : 's') + (st.surveying ? ' · REC' : '');
    if (st.session && st.session.mode === 'grid') $('stat-pos').textContent = st.selCell ? 'Cell R' + (st.selCell.r + 1) + ' C' + (st.selCell.c + 1) : 'No cell selected';
    else if (st.pos) $('stat-pos').textContent = 'GPS ±' + Math.round(st.pos.acc) + ' m';
    var now = C.valueFor(currentReadings(), st.filter);
    $('stat-now').textContent = now == null ? 'now: —' : 'now: ' + now + ' dBm (' + C.quality(now) + ')';
  }
  function setFilter(f) {
    st.filter = f; $('target-label').textContent = C.filterLabel(f, nameMap());
    document.querySelectorAll('.pick').forEach(function (b) { b.classList.toggle('on', b.dataset.kind === f.kind); });
    renderSignals(true); redraw(); updateStats();
  }

  // ---------- signals list ----------
  var lastSig = 0;
  function renderSignals(force) {
    if (!$('view-signals').classList.contains('active')) return;
    if (!force && Date.now() - lastSig < 1000) return; lastSig = Date.now();
    var q = $('sig-search').value.trim().toLowerCase(), now = Date.now(), band = st.band;
    var list = Array.from(st.signals.values()).filter(function (g) {
      if (band && (g.type !== 'wifi' || g.band !== band)) return false;
      return !q || (g.name || '').toLowerCase().indexOf(q) >= 0 || g.id.toLowerCase().indexOf(q) >= 0;
    });
    list.sort(function (a, b) { var sa = now - a.t > 15000, sb = now - b.t > 15000; return sa !== sb ? (sa ? 1 : -1) : b.rssi - a.rssi; });
    var el = $('sig-list');
    if (!list.length) { el.innerHTML = '<p class="muted">Nothing heard yet. Start a survey (or Demo) to listen.</p>'; return; }
    el.innerHTML = list.slice(0, 120).map(function (g) {
      var sel = (st.filter.kind === g.type && st.filter.id === g.id) || (st.filter.kind === 'ssid' && g.type === 'wifi' && st.filter.id === g.name);
      var sub = g.type === 'wifi' ? g.id + ' · ' + g.band + ' GHz ch ' + g.ch + (g.caps && /WPA|WEP/.test(g.caps) ? '' : ' · open') : 'BLE · ' + (g.mfr != null ? C.companyName(g.mfr) + ' · ' : '') + g.id.slice(0, 10) + '… · ~' + C.estDistance(g.rssi).toFixed(1) + ' m';
      var nm = g.type === 'wifi' ? (g.name ? esc(g.name) : '<i>(hidden)</i>') : (g.name ? esc(g.name) : '<i>unnamed BLE</i>');
      return '<div class="sig' + (sel ? ' sel' : '') + '" data-key="' + esc(g.key) + '"><div class="' + (now - g.t > 15000 ? 'stale' : '') + '"><div class="nm">' + (g.type === 'wifi' ? '📶 ' : 'ᛒ ') + nm +
        (g.type === 'wifi' && g.name ? '<button class="ssidbtn" data-ssid="1">SSID</button>' : '') + '</div><div class="sub">' + esc(sub) + '</div></div>' +
        '<canvas width="172" height="60" style="width:86px;height:30px"></canvas><div class="db" style="color:rgb(' + C.colorFor(g.rssi).map(function (x) { return Math.min(255, x + 50); }).join(',') + ')">' + g.rssi + '</div></div>';
    }).join('');
    el.querySelectorAll('.sig').forEach(function (row) {
      var g = st.signals.get(row.dataset.key), cv = row.querySelector('canvas'), ctx = cv.getContext('2d'), hs = g.hist;
      if (hs.length < 2) return;
      ctx.strokeStyle = '#00e0a4'; ctx.lineWidth = 3; ctx.beginPath();
      hs.forEach(function (v, i) { var x = i / (hs.length - 1) * 170 + 1, y = 58 - (Math.max(-100, Math.min(-30, v)) + 100) / 70 * 56; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      ctx.stroke();
    });
  }
  $('sig-list').addEventListener('click', function (e) {
    var row = e.target.closest('.sig'); if (!row) return;
    var g = st.signals.get(row.dataset.key); if (!g) return;
    if (e.target.dataset.ssid) setFilter({ kind: 'ssid', id: g.name, band: st.band });
    else setFilter({ kind: g.type, id: g.id });
    showView('survey');
  });
  document.querySelectorAll('.pick').forEach(function (b) { b.addEventListener('click', function () { setFilter({ kind: b.dataset.kind, band: st.band }); showView('survey'); }); });
  document.querySelectorAll('.band').forEach(function (b) {
    b.addEventListener('click', function () {
      st.band = b.dataset.band; document.querySelectorAll('.band').forEach(function (x) { x.classList.toggle('on', x === b); });
      if (['strongest', 'allwifi', 'band', 'ssid'].indexOf(st.filter.kind) >= 0) setFilter(Object.assign({}, st.filter, { band: st.band })); else renderSignals(true);
    });
  });
  $('sig-search').addEventListener('input', function () { renderSignals(true); });

  // ---------- wiring ----------
  document.querySelectorAll('.tabs button').forEach(function (b) { b.addEventListener('click', function () { showView(b.dataset.view); }); });
  $('btn-target').addEventListener('click', function () { showView('signals'); });
  $('btn-survey').addEventListener('click', function () { if (st.surveying) stopSurvey(); else startSurvey(); });
  $('btn-sample').addEventListener('click', function () { if (!st.surveying) { toast('Tap Start first so the app is listening.'); return; } if (sampleCell()) toast('Sampled R' + (st.selCell.r + 1) + ' C' + (st.selCell.c + 1), 1200); });
  $('btn-auto').addEventListener('click', function () {
    st.auto = !st.auto; $('btn-auto').classList.toggle('on', st.auto);
    if (st.auto && !st.surveying) startSurvey();
    if (st.auto) toast(st.demo ? 'Auto: demo walks the grid cell by cell.' : 'Auto: samples the selected cell on every new scan. Tap the next cell as you move.', 3500);
  });
  function layerToggle(id, key) { var b = $(id); b.classList.toggle('on', !!S[key]); b.addEventListener('click', function () { S[key] = !S[key]; ST.saveSettings(S); b.classList.toggle('on', S[key]); redraw(); if (key === 'showLocator' && S[key] && !singleTarget()) toast('Locate works on one network or device: pick it in Signals.'); }); }
  layerToggle('btn-heat', 'showHeat'); layerToggle('btn-dbm', 'showDbm'); layerToggle('btn-dots', 'showDots'); layerToggle('btn-locate', 'showLocator');
  $('btn-center').addEventListener('click', function () {
    if (!st.map || st.session.mode !== 'gps') return;
    st.follow = !st.follow; $('btn-center').classList.toggle('on', st.follow);
    if (st.pos) st.map.setView([st.pos.lat, st.pos.lon], Math.max(18, st.map.getZoom())); else fitSamples();
  });
  // new session form
  var nsMode = 'gps';
  $('ns-gps').addEventListener('click', function () { nsMode = 'gps'; $('ns-gps').classList.add('on'); $('ns-grid').classList.remove('on'); $('ns-grid-opts').classList.add('hidden'); });
  $('ns-grid').addEventListener('click', function () { nsMode = 'grid'; $('ns-grid').classList.add('on'); $('ns-gps').classList.remove('on'); $('ns-grid-opts').classList.remove('hidden'); });
  $('btn-new').addEventListener('click', function () {
    var name = $('ns-name').value.trim() || (nsMode === 'gps' ? 'Map ' : 'Grid ') + C.localStamp(Date.now()).slice(0, 16), grid = null;
    var p = Promise.resolve(null);
    if (nsMode === 'grid') {
      grid = { rows: Math.max(1, Math.min(60, +$('ns-rows').value || 8)), cols: Math.max(1, Math.min(60, +$('ns-cols').value || 10)), cell: Math.max(0.5, +$('ns-cell').value || 5), unit: $('ns-unit').value };
      var f = $('ns-bg').files[0]; if (f) p = resizeImage(f, 1600);
    }
    p.then(function (bg) { if (grid && bg) grid.bg = bg; return newSession({ name: name, mode: nsMode, grid: grid }); })
      .then(function () { $('ns-name').value = ''; toast(nsMode === 'gps' ? 'GPS session ready. Tap Start and walk.' : 'Grid ready. Tap Start, tap your square, then Sample.'); })
      .catch(function (e) { toast(e.message); });
  });
  $('sess-list').addEventListener('click', function (e) {
    var b = e.target.closest('button'), card = e.target.closest('.sess'); if (!b || !card) return;
    var id = card.dataset.id, act = b.dataset.act;
    if (act === 'open') openSession(id);
    else if (act === 'rename') ST.listSessions().then(function (l) { var s = l.find(function (x) { return x.id === id; }), n = prompt('Rename session', s.name); if (n && n.trim()) { s.name = n.trim(); if (st.session && st.session.id === id) { st.session.name = s.name; $('session-label').textContent = s.name; } return ST.saveSession(s).then(renderSessions); } });
    else if (act === 'del') { if (confirm('Delete this session and all its samples?')) { if (st.session && st.session.id === id) { stopSurvey(); st.session = null; st.samples = []; setupStage(); $('session-label').textContent = 'No session'; } ST.deleteSession(id).then(renderSessions); } }
    else doExport(act, id);
  });
  $('imp-file').addEventListener('change', function (e) { var f = e.target.files[0]; if (f) importFile(f); e.target.value = ''; });

  function setDemo(on) {
    st.demo = on; $('chip-demo').classList.toggle('hidden', !on); $('btn-demo').textContent = on ? 'Turn Demo off' : 'Turn Demo on';
    if (st.surveying) startSources();
  }
  $('btn-demo').addEventListener('click', function () { setDemo(!st.demo); toast(st.demo ? 'Demo on: simulated signals.' : 'Demo off: real sources.'); });
  $('btn-quick-demo').addEventListener('click', function () {
    setDemo(true); newSession({ name: 'Demo walk', mode: 'gps' }).then(startSurvey);
  });

  // settings
  function bindRange(id, key, fmt) {
    var el = $(id), out = $('v-' + id.replace('set-', ''));
    el.value = S[key]; if (out) out.textContent = fmt(S[key]);
    el.addEventListener('input', function () { S[key] = +el.value; if (out) out.textContent = fmt(S[key]); ST.saveSettings(S); redraw(); });
  }
  bindRange('set-opacity', 'opacity', function (v) { return Math.round(v * 100) + '%'; });
  bindRange('set-radius', 'radiusM', function (v) { return v + ' m'; });
  bindRange('set-gradius', 'gridRadius', function (v) { return v + ' cells'; });
  bindRange('set-power', 'power', function (v) { return v; });
  bindRange('set-bin', 'binM', function (v) { return v + ' m'; });
  bindRange('set-acc', 'minAcc', function (v) { return v + ' m'; });
  function aggBtns() { $('agg-avg').classList.toggle('on', S.agg === 'avg'); $('agg-max').classList.toggle('on', S.agg === 'max'); }
  $('agg-avg').addEventListener('click', function () { S.agg = 'avg'; ST.saveSettings(S); aggBtns(); redraw(); });
  $('agg-max').addEventListener('click', function () { S.agg = 'max'; ST.saveSettings(S); aggBtns(); redraw(); });
  aggBtns();
  $('set-dead').checked = S.deadZone; $('set-dead').addEventListener('change', function (e) { S.deadZone = e.target.checked; ST.saveSettings(S); redraw(); });
  $('set-wifi').checked = S.useWifi; $('set-wifi').addEventListener('change', function (e) { S.useWifi = e.target.checked; ST.saveSettings(S); });
  $('set-ble').checked = S.useBle; $('set-ble').addEventListener('change', function (e) { S.useBle = e.target.checked; ST.saveSettings(S); });
  $('set-url').value = S.helperUrl; $('set-url').addEventListener('change', function (e) { S.helperUrl = e.target.value.trim() || SRC.DEFAULT_URL; ST.saveSettings(S); });
  $('set-poll').value = S.pollMs; $('set-poll').addEventListener('change', function (e) { S.pollMs = Math.max(1000, +e.target.value || 2500); ST.saveSettings(S); });
  $('btn-test-helper').addEventListener('click', function () {
    $('helper-status').textContent = 'Testing…';
    new SRC.WifiHelper({ url: S.helperUrl, onStatus: function (s, t) { $('helper-status').textContent = (s === 'on' ? '✅ ' : s === 'error' ? '❌ ' : '') + t; } }).pollOnce();
  });
  var av = SRC.BleScanner.availability(navigator.bluetooth);
  $('ble-avail').innerHTML = av.ok ? '✅ Bluetooth scanning is available in this Chrome.' : '⚠️ ' + esc(av.why);
  $('legend-bar').style.background = H.legendGradient();

  // test / debug hook
  window.SHApp = { st: st, S: S, setFilter: setFilter, sampleCell: sampleCell, exportText: exportText, openSession: openSession, newSession: newSession, aggPoints: aggPoints, setDemo: setDemo, startSurvey: startSurvey, stopSurvey: stopSurvey, importFile: importFile };

  // startup
  var params = new URLSearchParams(location.search);
  if (params.get('demo') === '1') setDemo(true);
  var last = localStorage.getItem('sh.lastSession');
  if (last) openSession(last).catch(function () { localStorage.removeItem('sh.lastSession'); });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
})();
