/* Signal sources. All listen-only: nothing here connects to, joins or transmits to a network or device.
   - WifiHelper: polls the Termux helper (termux/wifi_scan_server.py) at http://127.0.0.1:8765/scan
   - BleScanner: Web Bluetooth requestLEScan (needs the Experimental Web Platform features flag on Android)
   Both take injectable dependencies so they can be unit-tested with mocks. */
(function (root) {
  'use strict';
  var C = root.SHCore || (typeof require !== 'undefined' ? require('./core.js') : null);
  var DEFAULT_URL = 'http://127.0.0.1:8765';

  function WifiHelper(opts) {
    opts = opts || {};
    this.url = (opts.url || DEFAULT_URL).replace(/\/+$/, '');
    this.interval = opts.interval || 2500;
    this.fetch = opts.fetch || (typeof fetch !== 'undefined' ? fetch.bind(root) : null);
    this.onScan = opts.onScan || function () {};
    this.onStatus = opts.onStatus || function () {};
    this.timeoutMs = opts.timeoutMs || 4000;
    this.maxAgeS = opts.maxAgeS == null ? 30 : opts.maxAgeS;
    this.state = 'off'; this.lastSeq = null; this.timer = null; this.running = false; this.fails = 0;
  }
  WifiHelper.explain = function (err) {
    var m = String(err && err.message || err || '');
    if (/abort|timeout/i.test(m)) return 'Termux helper timed out at 127.0.0.1:8765. Is it still running in Termux?';
    if (/failed to fetch|networkerror|load failed|ECONNREFUSED|fetch failed/i.test(m))
      return 'Can\'t reach the Termux helper at 127.0.0.1:8765. Start it in Termux (python wifi_scan_server.py) and, if Chrome asks, allow "Apps on device" access for this site.';
    return m || 'Unknown error';
  };
  WifiHelper.prototype.setStatus = function (state, text) { this.state = state; this.onStatus(state, text || ''); };
  WifiHelper.prototype.pollOnce = function () {
    var self = this, ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var to = setTimeout(function () { if (ctl) ctl.abort(); }, this.timeoutMs);
    // targetAddressSpace tells Chrome (Local Network Access) this is a loopback request: exempts it from mixed-content
    // blocking and lets Chrome show its "Apps on device" permission prompt. Older Chrome ignores the option.
    return this.fetch(this.url + '/scan', { cache: 'no-store', signal: ctl ? ctl.signal : undefined, targetAddressSpace: 'loopback' })
      .then(function (r) { if (!r.ok) throw new Error('Helper HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        clearTimeout(to); self.fails = 0;
        if (!j || j.ok === false) { self.setStatus('error', 'Helper: ' + ((j && j.error) || 'scan failed')); return null; }
        var parsed = C.parseTermuxScan(j.scan != null ? j.scan : j.aps, { maxAgeS: self.maxAgeS });
        if (!parsed.ok) { self.setStatus('error', parsed.error); return null; }
        var fresh = j.seq == null || j.seq !== self.lastSeq;
        self.lastSeq = j.seq;
        self.setStatus('on', parsed.aps.length + ' networks' + (j.newest_age_s != null ? ' · newest scan ' + Math.round(j.newest_age_s) + ' s old' : ''));
        if (fresh) self.onScan(parsed.aps, { seq: j.seq, time: j.time || Date.now(), location: j.location || null, warning: j.warning || null });
        return parsed;
      })
      .catch(function (e) { clearTimeout(to); self.fails++; self.setStatus('error', WifiHelper.explain(e)); return null; });
  };
  WifiHelper.prototype.start = function () {
    var self = this;
    if (this.running) return; this.running = true; this.setStatus('connecting', 'Connecting to ' + this.url + ' …');
    (function loop() {
      if (!self.running) return;
      self.pollOnce().then(function () { if (self.running) self.timer = setTimeout(loop, self.fails > 3 ? Math.min(10000, self.interval * 2) : self.interval); });
    })();
  };
  WifiHelper.prototype.stop = function () { this.running = false; clearTimeout(this.timer); this.setStatus('off', ''); };

  // ---- BLE ----
  function parseAdvert(e) {
    if (!e || !e.device) return null;
    var rssi = e.rssi;
    if (rssi == null || !isFinite(rssi) || rssi >= 20 || rssi === 127) return null;
    var mfr = null;
    if (e.manufacturerData && typeof e.manufacturerData.forEach === 'function') e.manufacturerData.forEach(function (v, k) { if (mfr === null) mfr = k; });
    return { id: String(e.device.id), name: e.device.name || e.name || '', rssi: Math.round(rssi), txPower: e.txPower == null ? null : e.txPower, mfr: mfr, uuids: (e.uuids || []).slice(0, 4) };
  }
  function BleScanner(opts) {
    opts = opts || {};
    this.bt = opts.bluetooth || (typeof navigator !== 'undefined' ? navigator.bluetooth : null);
    this.onAdvert = opts.onAdvert || function () {};
    this.onStatus = opts.onStatus || function () {};
    this.scan = null; this.handler = null; this.count = 0;
  }
  BleScanner.FLAG = 'chrome://flags/#enable-experimental-web-platform-features';
  BleScanner.availability = function (bt) {
    if (!bt) return { ok: false, why: 'Web Bluetooth is not available in this browser. Use Chrome on Android.' };
    if (typeof bt.requestLEScan !== 'function') return { ok: false, why: 'Bluetooth scanning is turned off in Chrome. Open ' + BleScanner.FLAG + ', set it to Enabled, then tap Relaunch.' };
    return { ok: true, why: '' };
  };
  BleScanner.prototype.start = function () {
    var self = this, av = BleScanner.availability(this.bt);
    if (!av.ok) { this.onStatus('error', av.why); return Promise.resolve(false); }
    this.handler = function (e) { var a = parseAdvert(e); if (a) { self.count++; self.onAdvert(a); } };
    this.bt.addEventListener('advertisementreceived', this.handler);
    this.onStatus('connecting', 'Asking for Bluetooth scan permission…');
    return this.bt.requestLEScan({ acceptAllAdvertisements: true, keepRepeatedDevices: true })
      .then(function (scan) { self.scan = scan; self.onStatus('on', 'Scanning'); return true; })
      .catch(function (e) {
        self.bt.removeEventListener('advertisementreceived', self.handler); self.handler = null;
        var m = String(e && (e.name + ': ' + e.message) || e);
        if (/NotAllowed|denied|cancel/i.test(m)) m = 'Bluetooth scan was not allowed. Tap Start again and allow it, and make sure Bluetooth and Location are on.';
        self.onStatus('error', m); return false;
      });
  };
  BleScanner.prototype.stop = function () {
    try { if (this.scan && this.scan.active !== false) this.scan.stop(); } catch (e) { /* ignore */ }
    if (this.handler && this.bt) this.bt.removeEventListener('advertisementreceived', this.handler);
    this.scan = null; this.handler = null; this.onStatus('off', '');
  };

  var API = { WifiHelper: WifiHelper, BleScanner: BleScanner, parseAdvert: parseAdvert, DEFAULT_URL: DEFAULT_URL };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.SHSources = API;
})(typeof self !== 'undefined' ? self : this);
