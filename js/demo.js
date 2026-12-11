/* Demo world: simulated Wi-Fi APs, BLE beacons and a GPS walk, so the app can be tried (and tested) without the phone.
   Positions are in local meters around ORIGIN; readings use a log-distance path-loss model with noise. */
(function (root) {
  'use strict';
  var ORIGIN = { lat: 29.88330, lon: -97.94000 };
  var APS = [
    { bssid: 'a0:36:bc:10:00:01', ssid: 'Shop-WiFi', freq: 2437, x: 10, y: 12, tx: -32, n: 2.6, caps: '[WPA2-PSK-CCMP][ESS]' },
    { bssid: 'a0:36:bc:10:00:05', ssid: 'Shop-WiFi', freq: 5180, x: 10, y: 12, tx: -36, n: 3.1, caps: '[WPA2-PSK-CCMP][ESS]' },
    { bssid: 'e4:5f:01:22:33:44', ssid: 'Yard-Cam', freq: 2462, x: 52, y: 34, tx: -40, n: 2.8, caps: '[WPA2-PSK-CCMP][ESS]' },
    { bssid: '9c:53:22:aa:bb:06', ssid: 'Office-6E', freq: 6135, x: 28, y: 4, tx: -38, n: 3.4, caps: '[WPA3-SAE-CCMP][ESS]' },
    { bssid: '10:7b:44:5e:9d:02', ssid: 'Neighbor_2G', freq: 2412, x: -22, y: 48, tx: -38, n: 2.9, caps: '[WPA2-PSK-CCMP][ESS]' },
    { bssid: '10:7b:44:5e:9d:03', ssid: '', freq: 5745, x: 64, y: -6, tx: -40, n: 3.0, caps: '[WPA2-PSK-CCMP][ESS]' }
  ];
  var BEACONS = [
    { id: 'demoTagBinA+aaaa==', name: 'Tag-Bin-A', x: 40, y: 16, tx: -60, n: 2.4, mfr: 0x004C },
    { id: 'demoESP32bcn+bbb==', name: 'ESP32-Beacon', x: 6, y: 36, tx: -58, n: 2.3, mfr: 0x02E5 },
    { id: 'demoSVL-Tracker+c=', name: 'SVL75 tracker', x: 58, y: 10, tx: -62, n: 2.5, mfr: 0x0059 }
  ];
  function rng(seed) { var s = seed >>> 0 || 1; return function () { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
  function gauss(r) { var u = r() || 1e-9, v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  function rssiAt(src, x, y, r) { var d = Math.max(1, Math.hypot(src.x - x, src.y - y)); return Math.round(src.tx - 10 * src.n * Math.log10(d) + gauss(r) * 2.5); }

  function World(seed) { this.r = rng(seed || 12345); this.t0 = Date.now(); }
  World.prototype.wifiAt = function (x, y) {
    var r = this.r;
    return APS.map(function (a) { return { bssid: a.bssid, ssid: a.ssid, rssi: rssiAt(a, x, y, r), frequency_mhz: a.freq, channel_bandwidth_mhz: a.freq > 5900 ? 160 : (a.freq > 5000 ? 80 : 20), capabilities: a.caps }; })
      .filter(function (a) { return a.rssi >= -94; });
  };
  World.prototype.bleAt = function (x, y) {
    var r = this.r;
    return BEACONS.map(function (b) { return { id: b.id, name: b.name, rssi: rssiAt(b, x, y, r), txPower: null, mfr: b.mfr }; })
      .filter(function (b) { return b.rssi >= -98; });
  };
  // Serpentine walk over a 70 x 50 m yard at `speed` m/s; returns local meters for time t (s).
  World.prototype.walk = function (t, speed) {
    speed = speed || 3;
    var W = 70, lane = 8, lanes = 7, total = lanes * W + (lanes - 1) * lane;
    var d = (t * speed) % (total * 2); if (d > total) d = total * 2 - d;
    var x = 0, y = 0;
    for (var li = 0; li < lanes; li++) {
      if (d <= W) { x = li % 2 ? W - d : d; y = li * lane; break; }
      d -= W;
      if (li < lanes - 1 && d <= lane) { x = li % 2 ? 0 : W; y = li * lane + d; break; }
      d -= lane; x = li % 2 ? W : 0; y = (li + 1) * lane;
    }
    return { x: x - 5, y: y - 5 };
  };
  var API = { ORIGIN: ORIGIN, APS: APS, BEACONS: BEACONS, World: World, rssiAt: rssiAt, rng: rng };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.SHDemo = API;
})(typeof self !== 'undefined' ? self : this);
