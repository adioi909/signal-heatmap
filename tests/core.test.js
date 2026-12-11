const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');
const D = require('../js/demo.js');
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b} (±${eps})`);

const RAW = [
  { bssid: 'AA:BB:CC:00:00:01', frequency_mhz: 2437, rssi: -48, ssid: 'Shop-WiFi', timestamp: 1, channel_bandwidth_mhz: 20 },
  { bssid: 'aa:bb:cc:00:00:02', frequency_mhz: 5180, rssi: -71, ssid: 'Shop-WiFi', channel_bandwidth_mhz: 80, capabilities: '[WPA2-PSK-CCMP][ESS]' },
  { bssid: 'aa:bb:cc:00:00:03', frequency_mhz: 6135, level: -80, ssid: '' },
  { bssid: 'aa:bb:cc:00:00:04', frequency_mhz: 2412, rssi: 0, ssid: 'bogus' },
  { frequency_mhz: 2412, rssi: -50, ssid: 'no bssid' }
];

test('bandOf / channelOf', () => {
  assert.equal(C.bandOf(2412), '2.4'); assert.equal(C.channelOf(2412), 1);
  assert.equal(C.channelOf(2437), 6); assert.equal(C.channelOf(2484), 14);
  assert.equal(C.bandOf(5180), '5'); assert.equal(C.channelOf(5180), 36); assert.equal(C.channelOf(5745), 149);
  assert.equal(C.bandOf(5955), '6'); assert.equal(C.channelOf(5955), 1); assert.equal(C.channelOf(6135), 37);
  assert.equal(C.bandOf(0), ''); assert.equal(C.bandOf(900), '');
});

test('parseTermuxScan: normal array, level fallback, bad rows dropped, sorted', () => {
  const r = C.parseTermuxScan(JSON.stringify(RAW));
  assert.equal(r.ok, true); assert.equal(r.aps.length, 3);
  assert.deepEqual(r.aps.map(a => a.rssi), [-48, -71, -80]);
  assert.equal(r.aps[0].bssid, 'aa:bb:cc:00:00:01'); // lower-cased
  assert.equal(r.aps[0].band, '2.4'); assert.equal(r.aps[0].ch, 6);
  assert.equal(r.aps[1].width, 80); assert.equal(r.aps[1].caps, '[WPA2-PSK-CCMP][ESS]');
  assert.equal(r.aps[2].band, '6'); assert.equal(r.aps[2].ssid, '');
});
test('parseTermuxScan: empty / error / garbage / wrapped', () => {
  assert.deepEqual(C.parseTermuxScan('[]'), { ok: true, error: null, aps: [] });
  let r = C.parseTermuxScan('');
  assert.equal(r.ok, false); assert.match(r.error, /Empty output/);
  r = C.parseTermuxScan('{"API_ERROR":"Location needs to be enabled on the device"}');
  assert.equal(r.ok, false); assert.equal(r.error, 'Location needs to be enabled on the device');
  r = C.parseTermuxScan('Permission denied');
  assert.equal(r.ok, false); assert.match(r.error, /Not JSON/);
  assert.equal(C.parseTermuxScan({ foo: 1 }).ok, false);
  assert.equal(C.parseTermuxScan(42).ok, false);
  assert.equal(C.parseTermuxScan({ aps: RAW }).aps.length, 3);
  assert.equal(C.parseTermuxScan([null, 'x', {}]).aps.length, 0);
});
test('parseTermuxScan: maxAgeS drops stale results', () => {
  const raw = [{ bssid: 'a', rssi: -50, frequency_mhz: 2412, age_s: 3 }, { bssid: 'b', rssi: -60, frequency_mhz: 2412, age_s: 95 }];
  assert.equal(C.parseTermuxScan(raw).aps.length, 2);
  const r = C.parseTermuxScan(raw, { maxAgeS: 30 });
  assert.deepEqual(r.aps.map(a => a.bssid), ['a']); assert.equal(r.aps[0].age, 3);
});

const S1 = { wifi: [{ bssid: 'a1', ssid: 'Shop', rssi: -50, band: '2.4' }, { bssid: 'a2', ssid: 'Shop', rssi: -65, band: '5' }, { bssid: 'b1', ssid: 'Cam', rssi: -80, band: '2.4' }],
  ble: [{ id: 'tag', rssi: -45 }, { id: 'esp', rssi: -70 }] };
test('valueFor: filters', () => {
  assert.equal(C.valueFor(S1, { kind: 'strongest' }), -45);
  assert.equal(C.valueFor(S1, { kind: 'strongest', band: '5' }), -65);   // band limits to Wi-Fi in that band
  assert.equal(C.valueFor(S1, { kind: 'wifi', id: 'b1' }), -80);
  assert.equal(C.valueFor(S1, { kind: 'wifi', id: 'zz' }), null);
  assert.equal(C.valueFor(S1, { kind: 'ssid', id: 'Shop' }), -50);
  assert.equal(C.valueFor(S1, { kind: 'ssid', id: 'Shop', band: '5' }), -65);
  assert.equal(C.valueFor(S1, { kind: 'ble', id: 'esp' }), -70);
  assert.equal(C.valueFor(S1, { kind: 'allwifi' }), -50);
  assert.equal(C.valueFor(S1, { kind: 'band', band: '2.4' }), -50);
  assert.equal(C.valueFor(S1, { kind: 'band', band: '6' }), null);
  assert.equal(C.valueFor(S1, { kind: 'allble' }), -45);
  assert.equal(C.valueFor({}, { kind: 'strongest' }), null);
});
test('pointsFor: dead-zone mode fills unheard with -100 only once target heard', () => {
  const samples = [S1, { wifi: [], ble: [] }];
  assert.equal(C.pointsFor(samples, { kind: 'wifi', id: 'b1' }).length, 1);
  const dz = C.pointsFor(samples, { kind: 'wifi', id: 'b1' }, { deadZone: true });
  assert.deepEqual(dz.map(p => p.v), [-80, C.MISSING_DBM]);
  assert.equal(C.pointsFor(samples, { kind: 'wifi', id: 'never' }, { deadZone: true }).length, 0);
});
test('filterLabel', () => {
  assert.equal(C.filterLabel({ kind: 'strongest' }), 'Strongest of all');
  assert.equal(C.filterLabel({ kind: 'wifi', id: 'a1' }, { a1: 'Shop 00:01' }), 'Wi-Fi Shop 00:01');
  assert.equal(C.filterLabel({ kind: 'ssid', id: 'Shop', band: '5' }), 'SSID "Shop" (5 GHz)');
});

test('aggregate: avg vs max per key', () => {
  const pts = [{ key: 'a', x: 0, y: 0, v: -50 }, { key: 'a', x: 2, y: 0, v: -70 }, { key: 'b', x: 10, y: 10, v: -80 }];
  const avg = C.aggregate(pts, 'avg'), max = C.aggregate(pts, 'max');
  assert.equal(avg.length, 2); near(avg[0].v, -60); assert.equal(avg[0].x, 1); assert.equal(avg[0].n, 2);
  assert.equal(max[0].v, -50); assert.equal(max[0].min, -70); assert.equal(max[1].v, -80);
});

test('idwAt: exact hit, midpoint, power, radius cutoff', () => {
  const pts = [{ x: 0, y: 0, v: -40 }, { x: 10, y: 0, v: -80 }];
  assert.deepEqual(C.idwAt(pts, 0, 0, 2, 50), { v: -40, d: 0 });
  near(C.idwAt(pts, 5, 0, 2, 50).v, -60);
  // closer to first point => closer to its value; higher power pulls harder
  const p2 = C.idwAt(pts, 2, 0, 2, 50).v, p4 = C.idwAt(pts, 2, 0, 4, 50).v;
  assert.ok(p2 > -60 && p4 > p2, `${p2} ${p4}`);
  near(p2, (-40 / 4 + -80 / 64) / (1 / 4 + 1 / 64));
  assert.equal(C.idwAt(pts, 100, 100, 2, 20), null);
  const only = C.idwAt(pts, 3, 0, 2, 5); near(only.v, -40, 1e-9); assert.equal(only.d, 3); // second point outside radius
});
test('idwGrid: raster size, values bounded, alpha fades to 0 beyond radius', () => {
  const pts = [{ x: 10, y: 10, v: -40 }, { x: 50, y: 10, v: -90 }];
  const g = C.idwGrid(pts, 60, 30, 5, 2, 20);
  assert.equal(g.cols, 12); assert.equal(g.rows, 6); assert.equal(g.val.length, 72);
  let seen = 0;
  for (let i = 0; i < g.val.length; i++) {
    if (g.alpha[i] > 0) { seen++; assert.ok(g.val[i] <= -40 + 1e-6 && g.val[i] >= -90 - 1e-6); assert.ok(g.alpha[i] <= 1); }
    else assert.ok(Number.isNaN(g.val[i]) || g.alpha[i] === 0);
  }
  assert.ok(seen > 10);
  const at = (x, y) => g.val[Math.floor(y / 5) * g.cols + Math.floor(x / 5)];
  assert.ok(at(10, 10) > at(50, 10));     // strong near the strong AP
  assert.equal(C.idwGrid([], 10, 10, 5, 2, 5).alpha.every(a => a === 0), true);
});

test('colorFor + quality', () => {
  assert.deepEqual(C.colorFor(-120), C.STOPS[0][1]);
  assert.deepEqual(C.colorFor(-30), C.STOPS[C.STOPS.length - 1][1]);
  const mid = C.colorFor(-95); assert.equal(mid.length, 3); mid.forEach(v => assert.ok(v >= 0 && v <= 255));
  assert.equal(C.quality(-50), 'excellent'); assert.equal(C.quality(-66), 'good'); assert.equal(C.quality(-72), 'fair'); assert.equal(C.quality(-80), 'weak'); assert.equal(C.quality(-95), 'dead');
});

test('centroid: weighted toward strongest samples, null when nothing heard', () => {
  const pts = [{ x: 0, y: 0, v: -40 }, { x: 10, y: 0, v: -70 }, { x: 0, y: 10, v: -70 }, { x: 50, y: 50, v: -95 }, { x: 99, y: 99, v: C.MISSING_DBM }];
  const c = C.centroid(pts, 3);
  assert.equal(c.n, 3); assert.equal(c.best, -40);
  assert.ok(c.x < 2 && c.y < 2, JSON.stringify(c));
  assert.ok(c.spread > 0 && c.spread < 5);
  const sym = C.centroid([{ x: 0, y: 0, v: -60 }, { x: 10, y: 0, v: -60 }], 8); near(sym.x, 5); near(sym.y, 0);
  assert.equal(C.centroid([{ x: 1, y: 1, v: C.MISSING_DBM }]), null);
  assert.equal(C.centroid([]), null);
});
test('centroid finds a demo AP within a few meters from a simulated walk', () => {
  const w = new D.World(7), ap = D.APS[2], pts = [];
  for (let t = 0; t < 300; t++) { const m = w.walk(t, 3); const s = { wifi: C.parseTermuxScan(w.wifiAt(m.x, m.y)).aps }; const v = C.valueFor(s, { kind: 'wifi', id: ap.bssid }); if (v != null) pts.push({ x: m.x, y: m.y, v }); }
  const c = C.centroid(pts, 8);
  assert.ok(Math.hypot(c.x - ap.x, c.y - ap.y) < 10, `off by ${Math.hypot(c.x - ap.x, c.y - ap.y).toFixed(1)} m`);
});

test('haversine + projector round trip', () => {
  near(C.haversine(29.8833, -97.94, 29.8833 + 100 / 111195.08, -97.94), 100, 0.05);
  const p = C.projector(29.8833, -97.94), m = p.fwd(29.8836, -97.9396), back = p.inv(m.x, m.y);
  near(back.lat, 29.8836, 1e-9); near(back.lon, -97.9396, 1e-9);
  near(Math.hypot(m.x, m.y), C.haversine(29.8833, -97.94, 29.8836, -97.9396), 0.05);
});

const SESSION = { name: 'Yard, "north"', mode: 'gps' };
const SAMPLES = [
  { t: Date.UTC(2026, 11, 10, 18, 5, 9), mode: 'gps', lat: 29.88331, lon: -97.94012, acc: 4.2, alt: 180,
    wifi: [{ bssid: 'aa:bb:cc:00:00:01', ssid: 'Shop,WiFi', rssi: -48, freq: 2437, ch: 6, band: '2.4', caps: '[WPA2-PSK-CCMP][ESS]' }, { bssid: 'aa:bb:cc:00:00:02', ssid: '', rssi: -77, freq: 5180, ch: 36, band: '5', caps: '' }],
    ble: [{ id: 'tok+abc==', name: 'Tag A', rssi: -60 }] },
  { t: Date.UTC(2026, 11, 10, 18, 5, 12), mode: 'gps', lat: 29.88335, lon: -97.94016, acc: 5, wifi: [], ble: [] }
];
test('csvCell + parseCSV round trip with quotes, commas, newlines', () => {
  assert.equal(C.csvCell('a,b'), '"a,b"'); assert.equal(C.csvCell('say "hi"'), '"say ""hi"""'); assert.equal(C.csvCell(null), ''); assert.equal(C.csvCell(-5), '-5');
  const rows = C.parseCSV('a,b,c\r\n"x,1","he said ""yo""","line\nbreak"\n\n1,2,3');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['x,1', 'he said "yo"', 'line\nbreak'], ['1', '2', '3']]);
});
test('toCSV: header and one row per reading, escaped', () => {
  const csv = C.toCSV(SESSION, SAMPLES), rows = C.parseCSV(csv);
  assert.deepEqual(rows[0], C.CSV_HEADER);
  assert.equal(rows.length, 1 + 3 + 1); // 2 wifi + 1 ble + 1 empty sample
  assert.equal(rows[1][0], 'Yard, "north"'); assert.equal(rows[1][10], 'Shop,WiFi'); assert.equal(rows[1][11], '-48');
  assert.equal(rows[1][1], '2026-12-10T18:05:09.000Z'); assert.equal(rows[3][8], 'ble'); assert.equal(rows[4][8], 'none');
});
test('toWigle: WigleWifi-1.4 header, columns, WIFI rows only by default', () => {
  const lines = C.toWigle(SESSION, SAMPLES.concat([{ t: 1, mode: 'grid', r: 1, c: 1, wifi: SAMPLES[0].wifi }])).trim().split('\n');
  assert.match(lines[0], /^WigleWifi-1\.4,appRelease=1\.0\.0,model=Pixel 10,release=,device=signal-heatmap,display=,board=,brand=Google$/);
  assert.equal(lines[1], 'MAC,SSID,AuthMode,FirstSeen,Channel,RSSI,CurrentLatitude,CurrentLongitude,AltitudeMeters,AccuracyMeters,Type');
  assert.equal(lines.length, 4); // 2 wifi rows; grid sample (no GPS) and BLE skipped
  const r = C.parseCSV(lines[2])[0];
  assert.equal(r.length, 11);
  assert.deepEqual([r[0], r[1], r[2], r[4], r[5], r[6], r[7], r[8], r[9], r[10]], ['aa:bb:cc:00:00:01', 'Shop,WiFi', '[WPA2-PSK-CCMP][ESS]', '6', '-48', '29.8833100', '-97.9401200', '180', '4.2', 'WIFI']);
  assert.match(r[3], /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(C.parseCSV(lines[3])[0][2], '[ESS]');
  const withBle = C.toWigle(SESSION, SAMPLES, { includeBle: true }).trim().split('\n');
  assert.equal(withBle.length, 5); assert.match(withBle[4], /,BLE$/);
});
test('toGeoJSON + importText round trip (GeoJSON, CSV, WiGLE)', () => {
  const gj = C.toGeoJSON(SESSION, SAMPLES);
  assert.equal(gj.type, 'FeatureCollection'); assert.equal(gj.features.length, 2);
  assert.deepEqual(gj.features[0].geometry.coordinates, [-97.94012, 29.88331]);
  const g2 = C.importText(JSON.stringify(gj));
  assert.equal(g2.samples.length, 2); assert.equal(g2.samples[0].wifi[0].rssi, -48); assert.equal(g2.samples[0].ble[0].id, 'tok+abc=='); assert.equal(g2.name, SESSION.name);
  const c2 = C.importText(C.toCSV(SESSION, SAMPLES));
  assert.equal(c2.samples.length, 2); assert.equal(c2.samples[0].wifi.length, 2); assert.equal(c2.samples[0].wifi[0].band, '2.4'); assert.equal(c2.samples[0].lat, 29.88331); assert.equal(c2.samples[1].wifi.length, 0);
  const w2 = C.importText(C.toWigle(SESSION, SAMPLES));
  assert.equal(w2.samples.length, 1); assert.equal(w2.samples[0].wifi[1].freq, 5180); assert.equal(w2.samples[0].wifi[0].ch, 6);
  const grid = C.importText(C.toCSV({ name: 'g' }, [{ t: 5, mode: 'grid', r: 2, c: 3, wifi: [{ bssid: 'x', ssid: 'X', rssi: -60, freq: 2412 }], ble: [] }]));
  assert.equal(grid.mode, 'grid'); assert.equal(grid.samples[0].r, 2); assert.equal(grid.samples[0].c, 3); assert.equal(grid.samples[0].lat, undefined);
  assert.throws(() => C.importText('foo,bar\n1,2'), /Unrecognised CSV/);
  assert.throws(() => C.importText('{"type":"Feature"}'), /FeatureCollection/);
});
test('BLE helpers', () => {
  assert.equal(C.companyName(0x004C), 'Apple'); assert.equal(C.companyName(0x1234), '0x1234');
  near(C.estDistance(-59), 1); assert.ok(C.estDistance(-80) > C.estDistance(-60));
});
test('demo world: path stays in yard, signals fall off with distance', () => {
  const w = new D.World(1);
  for (let t = 0; t < 400; t += 7) { const p = w.walk(t); assert.ok(p.x >= -5 && p.x <= 65 && p.y >= -5 && p.y <= 45, JSON.stringify(p)); }
  const ap = D.APS[0], r = D.rng(3);
  assert.ok(D.rssiAt(ap, ap.x + 1, ap.y, r) > D.rssiAt(ap, ap.x + 40, ap.y, r));
  assert.ok(C.parseTermuxScan(w.wifiAt(10, 12)).aps.length >= 3);
});
