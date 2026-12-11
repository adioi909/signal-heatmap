/* Signal Heatmap core: pure functions (no DOM). Termux scan parsing, filtering, aggregation,
   IDW interpolation, source locator, colour scale, CSV / GeoJSON / WiGLE export + import.
   Works in the browser (window.SHCore) and in Node (require) for unit tests. */
(function (root) {
  'use strict';
  var VERSION = '1.0.0';
  var MISSING_DBM = -100;   // value used for "not heard here" when dead-zone mode is on

  // ---------- radio helpers ----------
  function bandOf(f) {
    f = +f;
    if (!f) return '';
    if (f >= 2400 && f < 2500) return '2.4';
    if (f >= 4900 && f < 5925) return '5';   // 5 GHz incl. UNII-4 up to 5.895
    if (f >= 5925 && f <= 7125) return '6';
    return '';
  }
  function channelOf(f) {
    f = +f;
    if (f === 2484) return 14;
    if (f >= 2412 && f < 2484) return Math.round((f - 2407) / 5);
    if (f >= 5955 && f <= 7115) return Math.round((f - 5950) / 5);   // 6 GHz
    if (f === 5935) return 2;
    if (f >= 4910 && f <= 5895) return Math.round((f - 5000) / 5);
    return 0;
  }
  function normMac(s) { return String(s || '').trim().toLowerCase(); }

  // ---------- termux-wifi-scaninfo parsing ----------
  // Accepts the raw stdout string or parsed JSON. Returns { ok, error, aps: [...] }.
  // opts.maxAgeS drops results older than that (needs age_s, which the helper adds from the scan timestamp).
  function parseTermuxScan(input, opts) {
    opts = opts || {};
    var data = input;
    if (typeof input === 'string') {
      var s = input.trim();
      if (!s) return { ok: false, error: 'Empty output from termux-wifi-scaninfo (is the Termux:API app installed?)', aps: [] };
      try { data = JSON.parse(s); } catch (e) { return { ok: false, error: 'Not JSON: ' + s.slice(0, 120), aps: [] }; }
    }
    if (data && !Array.isArray(data) && typeof data === 'object') {
      if (data.API_ERROR || data.error) return { ok: false, error: String(data.API_ERROR || data.error), aps: [] };
      if (Array.isArray(data.aps)) data = data.aps; else if (Array.isArray(data.results)) data = data.results;
      else return { ok: false, error: 'Unexpected scan format', aps: [] };
    }
    if (!Array.isArray(data)) return { ok: false, error: 'Unexpected scan format', aps: [] };
    var aps = [];
    data.forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      var bssid = normMac(r.bssid || r.BSSID || r.mac);
      var rssi = r.rssi != null ? +r.rssi : (r.level != null ? +r.level : NaN);
      if (!bssid || !isFinite(rssi) || rssi >= 0 || rssi < -127) return;
      if (opts.maxAgeS && r.age_s != null && +r.age_s > opts.maxAgeS) return;
      var freq = +(r.frequency_mhz || r.frequency || 0);
      aps.push({
        bssid: bssid,
        ssid: r.ssid == null ? '' : String(r.ssid).replace(/^"|"$/g, ''),
        rssi: Math.round(rssi),
        freq: freq,
        ch: channelOf(freq),
        band: bandOf(freq),
        width: +(r.channel_bandwidth_mhz || 0) || 20,
        caps: r.capabilities ? String(r.capabilities) : '',
        age: r.age_s != null ? +r.age_s : null
      });
    });
    aps.sort(function (a, b) { return b.rssi - a.rssi; });
    return { ok: true, error: null, aps: aps };
  }

  // ---------- filtering ----------
  // filter: { kind: 'strongest'|'wifi'|'ssid'|'ble'|'band'|'allwifi'|'allble', id, band }
  // Returns the dBm value of the target in this sample, or null if the target wasn't heard.
  function valueFor(sample, filter) {
    filter = filter || { kind: 'strongest' };
    var wifi = sample.wifi || [], ble = sample.ble || [], best = null, i;
    function take(v) { if (best === null || v > best) best = v; }
    var band = filter.band || '';
    switch (filter.kind) {
      case 'wifi':
        for (i = 0; i < wifi.length; i++) if (wifi[i].bssid === filter.id) take(wifi[i].rssi);
        return best;
      case 'ssid':
        for (i = 0; i < wifi.length; i++) if (wifi[i].ssid === filter.id && (!band || wifi[i].band === band)) take(wifi[i].rssi);
        return best;
      case 'ble':
        for (i = 0; i < ble.length; i++) if (ble[i].id === filter.id) take(ble[i].rssi);
        return best;
      case 'band':
      case 'allwifi':
        for (i = 0; i < wifi.length; i++) if (!band || wifi[i].band === band) take(wifi[i].rssi);
        return best;
      case 'allble':
        for (i = 0; i < ble.length; i++) take(ble[i].rssi);
        return best;
      default: // strongest of everything (band limits Wi-Fi only)
        for (i = 0; i < wifi.length; i++) if (!band || wifi[i].band === band) take(wifi[i].rssi);
        if (!band) for (i = 0; i < ble.length; i++) take(ble[i].rssi);
        return best;
    }
  }
  function filterLabel(f, names) {
    f = f || {}; names = names || {};
    var b = f.band ? ' (' + f.band + ' GHz)' : '';
    switch (f.kind) {
      case 'wifi': return 'Wi-Fi ' + (names[f.id] || f.id);
      case 'ssid': return 'SSID "' + f.id + '"' + b;
      case 'ble': return 'BLE ' + (names[f.id] || f.id.slice(0, 8));
      case 'band': case 'allwifi': return 'All Wi-Fi' + b;
      case 'allble': return 'All Bluetooth';
      default: return 'Strongest of all' + b;
    }
  }
  // Pick the values of the target across samples. deadZone: unheard -> MISSING_DBM (only once heard somewhere).
  function pointsFor(samples, filter, opts) {
    opts = opts || {};
    var out = [], heardAny = false;
    samples.forEach(function (s) {
      var v = valueFor(s, filter);
      if (v !== null) heardAny = true;
      out.push({ s: s, v: v });
    });
    return out.filter(function (p) {
      if (p.v === null) { if (opts.deadZone && heardAny) { p.v = MISSING_DBM; return true; } return false; }
      return true;
    });
  }

  // ---------- geometry ----------
  var R_EARTH = 6371008.8;
  function haversine(lat1, lon1, lat2, lon2) {
    var r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  // Local equirectangular projection (meters) around an origin; fine for a job site / yard.
  function projector(lat0, lon0) {
    var ky = R_EARTH * Math.PI / 180, kx = Math.cos(lat0 * Math.PI / 180) * ky;
    return {
      fwd: function (lat, lon) { return { x: (lon - lon0) * kx, y: (lat - lat0) * ky }; },
      inv: function (x, y) { return { lat: lat0 + y / ky, lon: lon0 + x / kx }; }
    };
  }

  // ---------- aggregation ----------
  // points: [{ key, x, y, v, ... }] -> one per key with avg|max value, count, mean position
  function aggregate(points, mode) {
    var m = {}, order = [];
    points.forEach(function (p) {
      var g = m[p.key];
      if (!g) { g = m[p.key] = { key: p.key, x: 0, y: 0, sum: 0, max: -Infinity, min: Infinity, n: 0, extra: p.extra }; order.push(p.key); }
      g.x += p.x; g.y += p.y; g.sum += p.v; g.n++;
      if (p.v > g.max) g.max = p.v; if (p.v < g.min) g.min = p.v;
    });
    return order.map(function (k) {
      var g = m[k];
      return { key: k, x: g.x / g.n, y: g.y / g.n, v: mode === 'max' ? g.max : g.sum / g.n, avg: g.sum / g.n, max: g.max, min: g.min, n: g.n, extra: g.extra };
    });
  }
  // dBm averaging is done on the dB values (what survey tools show); good enough for display.

  // ---------- interpolation ----------
  // Inverse distance weighting at (x,y). points [{x,y,v}], power p, radius cutoff r (same units).
  // Returns { v, d } where d = distance to nearest point, or null if no point within r.
  function idwAt(points, x, y, power, radius) {
    var num = 0, den = 0, dmin = Infinity, r2 = radius * radius;
    for (var i = 0; i < points.length; i++) {
      var dx = points[i].x - x, dy = points[i].y - y, d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      if (d2 < 1e-12) return { v: points[i].v, d: 0 };
      var d = Math.sqrt(d2); if (d < dmin) dmin = d;
      var w = 1 / Math.pow(d, power);
      num += w * points[i].v; den += w;
    }
    if (!den) return null;
    return { v: num / den, d: dmin };
  }
  // Raster an IDW field: w x h output cells at given step. Returns { cols, rows, val: Float32Array, alpha: Float32Array }
  // alpha fades from 1 at a sample to 0 at radius so the heat doesn't spread past where you surveyed.
  function idwGrid(points, width, height, step, power, radius) {
    var cols = Math.max(1, Math.ceil(width / step)), rows = Math.max(1, Math.ceil(height / step));
    var val = new Float32Array(cols * rows), alpha = new Float32Array(cols * rows);
    // bucket points so each cell only looks at neighbours
    var bs = Math.max(radius, step), buckets = {};
    points.forEach(function (p) {
      var k = Math.floor(p.x / bs) + ',' + Math.floor(p.y / bs);
      (buckets[k] || (buckets[k] = [])).push(p);
    });
    for (var j = 0; j < rows; j++) {
      for (var i = 0; i < cols; i++) {
        var x = (i + 0.5) * step, y = (j + 0.5) * step, bx = Math.floor(x / bs), by = Math.floor(y / bs), near = [];
        for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) { var l = buckets[(bx + a) + ',' + (by + b)]; if (l) near = near.concat(l); }
        var r = near.length ? idwAt(near, x, y, power, radius) : null, k2 = j * cols + i;
        if (r) { val[k2] = r.v; alpha[k2] = Math.max(0, 1 - r.d / radius); } else { val[k2] = NaN; alpha[k2] = 0; }
      }
    }
    return { cols: cols, rows: rows, val: val, alpha: alpha };
  }

  // ---------- colour scale ----------
  var STOPS = [ // dBm -> rgb (weak purple/blue -> strong red)
    [-100, [70, 20, 110]], [-90, [40, 60, 200]], [-80, [0, 170, 230]], [-72, [0, 210, 120]],
    [-65, [170, 230, 0]], [-58, [255, 210, 0]], [-50, [255, 120, 0]], [-40, [230, 20, 40]]
  ];
  function colorFor(dbm) {
    if (!isFinite(dbm)) return [0, 0, 0];
    if (dbm <= STOPS[0][0]) return STOPS[0][1].slice();
    for (var i = 1; i < STOPS.length; i++) {
      if (dbm <= STOPS[i][0]) {
        var a = STOPS[i - 1], b = STOPS[i], t = (dbm - a[0]) / (b[0] - a[0]);
        return [0, 1, 2].map(function (c) { return Math.round(a[1][c] + (b[1][c] - a[1][c]) * t); });
      }
    }
    return STOPS[STOPS.length - 1][1].slice();
  }
  function quality(dbm) {
    if (dbm >= -55) return 'excellent'; if (dbm >= -67) return 'good'; if (dbm >= -75) return 'fair';
    if (dbm >= -85) return 'weak'; return 'dead';
  }

  // ---------- source locator ----------
  // RSSI-weighted centroid of the strongest samples. pts [{x,y,v}] -> { x, y, spread, n } | null
  function centroid(pts, topN) {
    var heard = pts.filter(function (p) { return isFinite(p.v) && p.v > MISSING_DBM; }).sort(function (a, b) { return b.v - a.v; });
    if (!heard.length) return null;
    var use = heard.slice(0, Math.max(1, topN || 8));
    var floor = use[use.length - 1].v - 3, sw = 0, sx = 0, sy = 0;
    use.forEach(function (p) { var w = Math.pow(10, (p.v - floor) / 20); p._w = w; sw += w; sx += w * p.x; sy += w * p.y; });
    var cx = sx / sw, cy = sy / sw, s2 = 0;
    use.forEach(function (p) { s2 += p._w * ((p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy)); delete p._w; });
    return { x: cx, y: cy, spread: Math.sqrt(s2 / sw), n: use.length, best: use[0].v };
  }

  // ---------- CSV helpers ----------
  function csvCell(v) {
    if (v == null) return '';
    var s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function parseCSV(text) {
    var rows = [], row = [], cell = '', q = false, i = 0, c;
    text = String(text).replace(/^\uFEFF/, '');
    for (; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return !(r.length === 1 && r[0] === ''); });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function localStamp(t) { var d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }

  // ---------- export: our CSV (one row per reading) ----------
  var CSV_HEADER = ['session', 'time_iso', 'mode', 'lat', 'lon', 'acc_m', 'row', 'col', 'type', 'id', 'name', 'rssi_dbm', 'freq_mhz', 'channel', 'band'];
  function toCSV(session, samples) {
    var out = [CSV_HEADER.join(',')];
    samples.forEach(function (s) {
      var base = [session.name || '', new Date(s.t).toISOString(), s.mode || '', s.lat != null ? (+s.lat).toFixed(7) : '', s.lon != null ? (+s.lon).toFixed(7) : '', s.acc != null ? Math.round(s.acc * 10) / 10 : '', s.r != null ? s.r : '', s.c != null ? s.c : ''];
      (s.wifi || []).forEach(function (w) { out.push(base.concat(['wifi', w.bssid, w.ssid, w.rssi, w.freq || '', w.ch || '', w.band || '']).map(csvCell).join(',')); });
      (s.ble || []).forEach(function (b) { out.push(base.concat(['ble', b.id, b.name || '', b.rssi, '', '', '']).map(csvCell).join(',')); });
      if (!(s.wifi || []).length && !(s.ble || []).length) out.push(base.concat(['none', '', '', '', '', '', '']).map(csvCell).join(','));
    });
    return out.join('\n') + '\n';
  }
  // ---------- export: GeoJSON (one Point feature per sample; grid samples have null geometry) ----------
  function toGeoJSON(session, samples) {
    return {
      type: 'FeatureCollection',
      properties: { app: 'signal-heatmap', version: VERSION, session: session.name || '', mode: session.mode || '', grid: session.grid ? { rows: session.grid.rows, cols: session.grid.cols, cell: session.grid.cell, unit: session.grid.unit } : null },
      features: samples.map(function (s) {
        return {
          type: 'Feature',
          geometry: s.lat != null && s.lon != null ? { type: 'Point', coordinates: [+(+s.lon).toFixed(7), +(+s.lat).toFixed(7)] } : null,
          properties: { time: new Date(s.t).toISOString(), mode: s.mode, acc_m: s.acc != null ? s.acc : null, row: s.r != null ? s.r : null, col: s.c != null ? s.c : null, wifi: s.wifi || [], ble: s.ble || [] }
        };
      })
    };
  }
  // ---------- export: WiGLE CSV (WigleWifi-1.4). Only GPS samples; one row per AP per sample. ----------
  function wigleAuth(w) {
    if (w.caps) return w.caps.charAt(0) === '[' ? w.caps : '[' + w.caps + ']';
    return '[ESS]';
  }
  function toWigle(session, samples, opts) {
    opts = opts || {};
    var lines = ['WigleWifi-1.4,appRelease=' + VERSION + ',model=' + (opts.model || 'Pixel 10') + ',release=' + (opts.release || '') + ',device=signal-heatmap,display=,board=,brand=' + (opts.brand || 'Google'),
      'MAC,SSID,AuthMode,FirstSeen,Channel,RSSI,CurrentLatitude,CurrentLongitude,AltitudeMeters,AccuracyMeters,Type'];
    samples.forEach(function (s) {
      if (s.lat == null || s.lon == null) return;
      (s.wifi || []).forEach(function (w) {
        lines.push([w.bssid.toLowerCase(), w.ssid, wigleAuth(w), localStamp(s.t), w.ch || channelOf(w.freq), w.rssi, (+s.lat).toFixed(7), (+s.lon).toFixed(7), s.alt != null ? s.alt : 0, s.acc != null ? Math.round(s.acc * 10) / 10 : 0, 'WIFI'].map(csvCell).join(','));
      });
      if (opts.includeBle) (s.ble || []).forEach(function (b) {
        lines.push([b.id, b.name || '', 'Misc [LE]', localStamp(s.t), 0, b.rssi, (+s.lat).toFixed(7), (+s.lon).toFixed(7), s.alt != null ? s.alt : 0, s.acc != null ? Math.round(s.acc * 10) / 10 : 0, 'BLE'].map(csvCell).join(','));
      });
    });
    return lines.join('\n') + '\n';
  }

  // ---------- import ----------
  function importText(text, filename) {
    var t = String(text).trim();
    if (t.charAt(0) === '{') return fromGeoJSON(JSON.parse(t));
    if (/^\uFEFF?WigleWifi-/.test(t)) return fromWigle(t);
    return fromCSV(t, filename);
  }
  function fromGeoJSON(gj) {
    if (!gj || gj.type !== 'FeatureCollection' || !Array.isArray(gj.features)) throw new Error('Not a GeoJSON FeatureCollection');
    var p = gj.properties || {};
    var samples = gj.features.map(function (f) {
      var pr = f.properties || {}, g = f.geometry;
      var s = { t: Date.parse(pr.time) || Date.now(), mode: pr.mode || (g ? 'gps' : 'grid'), wifi: (pr.wifi || []).map(normWifi), ble: pr.ble || [] };
      if (g && g.type === 'Point') { s.lon = g.coordinates[0]; s.lat = g.coordinates[1]; }
      if (pr.acc_m != null) s.acc = pr.acc_m;
      if (pr.row != null) { s.r = pr.row; s.c = pr.col; }
      return s;
    });
    return { name: p.session || 'Imported', mode: p.mode || (samples.some(function (s) { return s.mode === 'grid'; }) ? 'grid' : 'gps'), grid: p.grid || null, samples: samples };
  }
  function normWifi(w) { var f = +w.freq || 0; return { bssid: normMac(w.bssid), ssid: w.ssid || '', rssi: +w.rssi, freq: f, ch: w.ch || channelOf(f), band: w.band || bandOf(f), caps: w.caps || '' }; }
  function groupRows(rows, keyFn, makeSample, addReading) {
    var map = {}, order = [];
    rows.forEach(function (r) {
      var k = keyFn(r);
      if (!map[k]) { map[k] = makeSample(r); order.push(k); }
      addReading(map[k], r);
    });
    return order.map(function (k) { return map[k]; });
  }
  function fromCSV(text) {
    var rows = parseCSV(text);
    if (!rows.length) throw new Error('Empty CSV');
    var h = rows[0].map(function (x) { return x.trim(); });
    if (h.indexOf('rssi_dbm') < 0 || h.indexOf('type') < 0) throw new Error('Unrecognised CSV header (expected a Signal Heatmap or WiGLE CSV)');
    var ix = {}; h.forEach(function (n, i) { ix[n] = i; });
    var get = function (r, n) { return r[ix[n]] == null ? '' : r[ix[n]]; };
    var name = rows[1] ? get(rows[1], 'session') : '';
    var samples = groupRows(rows.slice(1), function (r) { return [get(r, 'time_iso'), get(r, 'lat'), get(r, 'lon'), get(r, 'row'), get(r, 'col')].join('|'); },
      function (r) {
        var s = { t: Date.parse(get(r, 'time_iso')) || Date.now(), mode: get(r, 'mode') || (get(r, 'lat') ? 'gps' : 'grid'), wifi: [], ble: [] };
        if (get(r, 'lat') !== '') { s.lat = +get(r, 'lat'); s.lon = +get(r, 'lon'); }
        if (get(r, 'acc_m') !== '') s.acc = +get(r, 'acc_m');
        if (get(r, 'row') !== '') { s.r = +get(r, 'row'); s.c = +get(r, 'col'); }
        return s;
      },
      function (s, r) {
        var type = get(r, 'type');
        if (type === 'wifi') s.wifi.push(normWifi({ bssid: get(r, 'id'), ssid: get(r, 'name'), rssi: +get(r, 'rssi_dbm'), freq: +get(r, 'freq_mhz'), ch: +get(r, 'channel') || 0, band: get(r, 'band') }));
        else if (type === 'ble') s.ble.push({ id: get(r, 'id'), name: get(r, 'name'), rssi: +get(r, 'rssi_dbm') });
      });
    return { name: name || 'Imported CSV', mode: samples.some(function (s) { return s.mode === 'grid'; }) ? 'grid' : 'gps', grid: null, samples: samples };
  }
  function fromWigle(text) {
    var rows = parseCSV(text);
    var h = rows[1] || [], ix = {}; h.forEach(function (n, i) { ix[n.trim()] = i; });
    if (ix.MAC == null || ix.RSSI == null) throw new Error('Bad WiGLE header');
    var data = rows.slice(2).filter(function (r) { return r.length >= h.length - 1; });
    var samples = groupRows(data, function (r) { return [r[ix.FirstSeen], r[ix.CurrentLatitude], r[ix.CurrentLongitude]].join('|'); },
      function (r) {
        var t = Date.parse(String(r[ix.FirstSeen]).replace(' ', 'T'));
        return { t: isFinite(t) ? t : Date.now(), mode: 'gps', lat: +r[ix.CurrentLatitude], lon: +r[ix.CurrentLongitude], acc: +r[ix.AccuracyMeters] || null, wifi: [], ble: [] };
      },
      function (s, r) {
        var type = String(r[ix.Type] || 'WIFI').toUpperCase();
        if (type === 'WIFI') {
          var ch = +r[ix.Channel] || 0, f = ch >= 1 && ch <= 14 ? (ch === 14 ? 2484 : 2407 + ch * 5) : (ch >= 32 && ch <= 177 ? 5000 + ch * 5 : 0);
          s.wifi.push(normWifi({ bssid: r[ix.MAC], ssid: r[ix.SSID], rssi: +r[ix.RSSI], freq: f, ch: ch, caps: r[ix.AuthMode] }));
        } else if (type === 'BLE' || type === 'BT') s.ble.push({ id: r[ix.MAC], name: r[ix.SSID] || '', rssi: +r[ix.RSSI] });
      });
    return { name: 'Imported WiGLE', mode: 'gps', grid: null, samples: samples };
  }

  // ---------- BLE helpers ----------
  var COMPANIES = { 0x004C: 'Apple', 0x0075: 'Samsung', 0x00E0: 'Google', 0x0006: 'Microsoft', 0x0087: 'Garmin', 0x02E5: 'Espressif', 0x0059: 'Nordic', 0x000D: 'TI', 0x0157: 'Huami', 0x038F: 'Xiaomi', 0x0171: 'Amazon', 0x01DA: 'Logitech', 0x0499: 'Ruuvi', 0x067C: 'Tile', 0x0822: 'Tile' };
  function companyName(id) { return COMPANIES[id] || ('0x' + ('0000' + id.toString(16).toUpperCase()).slice(-4)); }
  // Rough distance from RSSI using log-distance path loss (txPower = RSSI at 1 m).
  function estDistance(rssi, txAt1m, n) { txAt1m = txAt1m == null ? -59 : txAt1m; n = n || 2.5; return Math.pow(10, (txAt1m - rssi) / (10 * n)); }

  var API = {
    VERSION: VERSION, MISSING_DBM: MISSING_DBM, STOPS: STOPS,
    bandOf: bandOf, channelOf: channelOf, parseTermuxScan: parseTermuxScan,
    valueFor: valueFor, filterLabel: filterLabel, pointsFor: pointsFor,
    haversine: haversine, projector: projector, aggregate: aggregate,
    idwAt: idwAt, idwGrid: idwGrid, colorFor: colorFor, quality: quality, centroid: centroid,
    csvCell: csvCell, parseCSV: parseCSV, toCSV: toCSV, toGeoJSON: toGeoJSON, toWigle: toWigle, localStamp: localStamp,
    importText: importText, fromCSV: fromCSV, fromGeoJSON: fromGeoJSON, fromWigle: fromWigle,
    companyName: companyName, estDistance: estDistance, CSV_HEADER: CSV_HEADER
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.SHCore = API;
})(typeof self !== 'undefined' ? self : this);
