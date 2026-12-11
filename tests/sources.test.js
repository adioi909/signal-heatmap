const test = require('node:test');
const assert = require('node:assert/strict');
global.SHCore = require('../js/core.js');
const { WifiHelper, BleScanner, parseAdvert } = require('../js/sources.js');

const okResp = (j) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(j) });
const SCAN = [{ bssid: 'AA:00:00:00:00:01', rssi: -55, frequency_mhz: 2437, ssid: 'Shop', age_s: 2 }, { bssid: 'aa:00:00:00:00:02', rssi: -70, frequency_mhz: 5180, ssid: 'Old', age_s: 200 }];

test('WifiHelper: polls /scan with loopback hint, parses, drops stale, dedupes by seq', async () => {
  const calls = [], scans = [], statuses = [];
  let seq = 1;
  const h = new WifiHelper({ url: 'http://127.0.0.1:8765/', fetch: (url, opt) => { calls.push([url, opt]); return okResp({ ok: true, seq, scan: SCAN, newest_age_s: 2 }); },
    onScan: (aps, meta) => scans.push([aps, meta]), onStatus: (s, t) => statuses.push([s, t]) });
  await h.pollOnce(); await h.pollOnce(); seq = 2; await h.pollOnce();
  assert.equal(calls[0][0], 'http://127.0.0.1:8765/scan');
  assert.equal(calls[0][1].targetAddressSpace, 'loopback'); assert.equal(calls[0][1].cache, 'no-store');
  assert.equal(scans.length, 2); // seq 1 once, seq 2 once
  assert.deepEqual(scans[0][0].map(a => a.bssid), ['aa:00:00:00:00:01']);
  assert.equal(statuses.at(-1)[0], 'on'); assert.match(statuses.at(-1)[1], /1 networks · newest scan 2 s old/);
});
test('WifiHelper: helper-reported error, termux API_ERROR, HTTP error, unreachable', async () => {
  const st = [];
  const mk = (f) => new WifiHelper({ fetch: f, onStatus: (s, t) => st.push([s, t]) });
  await mk(() => okResp({ ok: false, error: 'Location needs to be enabled on the device' })).pollOnce();
  assert.deepEqual(st.at(-1), ['error', 'Helper: Location needs to be enabled on the device']);
  await mk(() => okResp({ ok: true, seq: 1, scan: { API_ERROR: 'Failed getting scan results' } })).pollOnce();
  assert.deepEqual(st.at(-1), ['error', 'Failed getting scan results']);
  await mk(() => Promise.resolve({ ok: false, status: 500 })).pollOnce();
  assert.match(st.at(-1)[1], /Helper HTTP 500/);
  await mk(() => Promise.reject(new TypeError('Failed to fetch'))).pollOnce();
  assert.match(st.at(-1)[1], /Can't reach the Termux helper at 127\.0\.0\.1:8765/);
  const r = await mk(() => okResp({ ok: true, seq: 3, scan: [] })).pollOnce();
  assert.equal(r.aps.length, 0); assert.match(st.at(-1)[1], /^0 networks/);
});
test('WifiHelper: start/stop loop', async () => {
  let n = 0; const st = [];
  const h = new WifiHelper({ interval: 20, fetch: () => { n++; return okResp({ ok: true, seq: n, scan: SCAN }); }, onStatus: (s) => st.push(s) });
  h.start(); await new Promise(r => setTimeout(r, 120)); h.stop(); const after = n; await new Promise(r => setTimeout(r, 60));
  assert.ok(after >= 3, 'polled ' + after); assert.equal(n, after); assert.equal(st[0], 'connecting'); assert.equal(st.at(-1), 'off');
});

function fakeBluetooth(opts = {}) {
  const listeners = [];
  return {
    listeners, stopped: 0,
    addEventListener: (t, f) => listeners.push(f), removeEventListener: (t, f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); },
    requestLEScan: function (o) { this.lastOpts = o; return opts.reject ? Promise.reject(opts.reject) : Promise.resolve({ active: true, stop: () => { this.stopped++; } }); },
    emit(e) { listeners.forEach(f => f(e)); }
  };
}
test('parseAdvert: id/name/rssi/manufacturer; rejects missing rssi', () => {
  const mfr = new Map([[0x004C, new DataView(new ArrayBuffer(2))]]);
  assert.deepEqual(parseAdvert({ device: { id: 'abc+/=', name: 'Tag' }, rssi: -61.4, txPower: -8, manufacturerData: mfr, uuids: ['180f'] }),
    { id: 'abc+/=', name: 'Tag', rssi: -61, txPower: -8, mfr: 0x004C, uuids: ['180f'] });
  assert.equal(parseAdvert({ device: { id: 'x' }, rssi: null }), null);
  assert.equal(parseAdvert({ device: { id: 'x' }, rssi: 127 }), null);
  assert.equal(parseAdvert({}), null);
  assert.equal(parseAdvert({ device: { id: 'x' }, rssi: -70, name: 'fromEvent' }).name, 'fromEvent');
});
test('BleScanner: availability messages (no bluetooth / flag off)', async () => {
  assert.match(BleScanner.availability(null).why, /not available/);
  const av = BleScanner.availability({});
  assert.equal(av.ok, false); assert.match(av.why, /chrome:\/\/flags\/#enable-experimental-web-platform-features/);
  const st = []; const ok = await new BleScanner({ bluetooth: {}, onStatus: (s, t) => st.push([s, t]) }).start();
  assert.equal(ok, false); assert.equal(st[0][0], 'error');
});
test('BleScanner: scans with acceptAllAdvertisements, forwards adverts, stops cleanly', async () => {
  const bt = fakeBluetooth(), got = [], st = [];
  const b = new BleScanner({ bluetooth: bt, onAdvert: a => got.push(a), onStatus: s => st.push(s) });
  assert.equal(await b.start(), true);
  assert.equal(bt.lastOpts.acceptAllAdvertisements, true);
  bt.emit({ device: { id: 'd1', name: 'Beacon' }, rssi: -66 }); bt.emit({ device: { id: 'd2' }, rssi: null });
  assert.equal(got.length, 1); assert.equal(got[0].id, 'd1');
  b.stop(); assert.equal(bt.stopped, 1); assert.equal(bt.listeners.length, 0); assert.deepEqual(st, ['connecting', 'on', 'off']);
});
test('BleScanner: permission denied gives a clear message and removes listener', async () => {
  const bt = fakeBluetooth({ reject: Object.assign(new Error('User denied'), { name: 'NotAllowedError' }) }), st = [];
  const ok = await new BleScanner({ bluetooth: bt, onStatus: (s, t) => st.push([s, t]) }).start();
  assert.equal(ok, false); assert.equal(bt.listeners.length, 0); assert.match(st.at(-1)[1], /not allowed/);
});
