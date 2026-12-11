/* Headless browser test in Demo mode + a live run against the real Termux helper with a fake termux-wifi-scaninfo.
   Usage: node tests/e2e-demo.js [url]
   Needs: npm i --no-save puppeteer-core, Chrome at /usr/bin/google-chrome (or CHROME env), python3. */
const puppeteer = require('puppeteer-core');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown', '.webmanifest': 'application/manifest+json' };
const VERSION = require('../package.json').version;

(async () => {
  let url = process.argv[2], server;
  if (!url) {
    server = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
      const f = path.join(root, p);
      if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
    }).listen(0);
    url = 'http://127.0.0.1:' + server.address().port + '/';
  }
  const shots = path.join(root, 'test-shots'); fs.mkdirSync(shots, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const ctx = browser.defaultBrowserContext();
  await ctx.overridePermissions(new URL(url).origin, ['geolocation']);
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  const check = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); console.log('ok -', msg); passed++; };
  let passed = 0;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const tab = v => page.click('.tabs [data-view=' + v + ']');
  const samples = () => page.evaluate(() => window.SHApp.st.samples.length);
  const inked = sel => page.$eval(sel, cv => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 16) if (d[i] > 0) n++; return n; });

  await page.goto(url, { waitUntil: 'load' });
  check(await page.$('#btn-quick-demo') !== null, 'page loads, empty state shown');
  check(await page.$eval('#app-ver', e => e.textContent) === 'v' + VERSION, 'visible version is v' + VERSION);
  check(await page.$eval('#legend-bar', e => e.style.background.includes('linear-gradient')), 'dBm legend gradient drawn');

  // ---- GPS demo walk ----
  await page.click('#btn-quick-demo');
  await page.waitForFunction(() => window.SHApp.st.samples.length >= 8, { timeout: 20000 });
  check(true, 'demo GPS walk auto-logs samples: ' + await samples());
  check(await page.$eval('#btn-survey', e => e.textContent.includes('Stop')), 'survey running (Stop button)');
  check(await page.$eval('#chip-demo', e => !e.classList.contains('hidden')), 'DEMO chip shown');
  check(await inked('#map-heat') > 500, 'heatmap + labels painted on map overlay');
  check((await page.$eval('#stat-now', e => e.textContent)).includes('dBm'), 'live "now" dBm readout');
  await page.screenshot({ path: path.join(shots, '1-map-demo.png') });

  // layers toggle independently
  await page.click('#btn-heat'); await wait(150);
  const labelsOnly = await inked('#map-heat');
  await page.click('#btn-dbm'); await page.click('#btn-dots'); await wait(150);
  check(await inked('#map-heat') === 0, 'all layers off -> overlay empty');
  check(labelsOnly > 0, 'dBm layer alone still draws numbers');
  await page.click('#btn-dbm'); await wait(150);
  await page.screenshot({ path: path.join(shots, '2-map-dbm-only.png') });
  await page.click('#btn-heat'); await page.click('#btn-dots');

  // ---- Signals list + target ----
  await tab('signals'); await wait(1200);
  const rows = await page.$$eval('#sig-list .sig', r => r.length);
  check(rows >= 7, 'signals list shows networks + beacons: ' + rows);
  check((await page.$eval('#sig-list .sig .db', e => +e.textContent)) < 0, 'rows show dBm');
  await page.screenshot({ path: path.join(shots, '3-signals.png') });
  await page.click('.band[data-band="6"]'); await wait(200);
  check((await page.$$eval('#sig-list .sig', r => r.map(x => x.textContent))).every(t => t.includes('6 GHz')), 'band filter 6 GHz');
  await page.click('.band[data-band=""]'); await wait(200);
  await page.type('#sig-search', 'Office-6E'); await wait(200);
  await page.click('#sig-list .sig');
  check((await page.$eval('#target-label', e => e.textContent)).includes('Office-6E'), 'tap row -> heatmap target = Office-6E');
  check(await page.evaluate(() => window.SHApp.st.filter.kind === 'wifi'), 'filter kind wifi');
  await page.waitForFunction(() => window.SHApp.st.samples.length >= 40, { timeout: 60000 });
  await page.click('#btn-locate'); await wait(400);
  const loc = await page.evaluate(() => {
    const L = window.SHApp.st.lastLocator, ap = window.SHDemo.APS[3], o = window.SHDemo.ORIGIN, p = window.SHCore.projector(o.lat, o.lon).fwd(L.lat, L.lon);
    return { err: Math.hypot(p.x - ap.x, p.y - ap.y), spread: L.spread };
  });
  check(loc.err < 15, 'locator estimate within 15 m of simulated Office-6E AP (off by ' + loc.err.toFixed(1) + ' m)');
  await page.screenshot({ path: path.join(shots, '4-locate.png') });
  await page.click('#btn-locate');
  await page.$eval('#sig-search', e => { e.value = ''; });

  // ---- stop, persistence, exports ----
  await page.click('#btn-survey'); await wait(500);
  const n = await samples();
  const sid = await page.evaluate(() => window.SHApp.st.session.id);
  await page.reload({ waitUntil: 'load' }); await wait(1200);
  check(await page.evaluate(() => window.SHApp.st.session && window.SHApp.st.session.id) === sid, 'last session reopened after reload');
  check(await samples() === n, 'all ' + n + ' samples persisted in IndexedDB (batched writes)');
  const ex = await page.evaluate(() => { const a = window.SHApp, s = a.st.session, x = a.st.samples; return { csv: a.exportText('csv', s, x), wigle: a.exportText('wigle', s, x), gj: JSON.parse(a.exportText('geojson', s, x)) }; });
  check(ex.wigle.startsWith('WigleWifi-1.4,') && ex.wigle.split('\n')[1].startsWith('MAC,SSID,AuthMode,FirstSeen,Channel,RSSI'), 'WiGLE CSV export header');
  check(ex.gj.features.length === n, 'GeoJSON export has one feature per sample');
  check(ex.csv.split('\n')[0].startsWith('session,time_iso'), 'CSV export header');
  const csvFile = path.join(os.tmpdir(), 'sh-e2e.csv'); fs.writeFileSync(csvFile, ex.csv);

  // sessions list + export buttons + import
  await tab('sessions'); await wait(400);
  check(await page.$$eval('.sess', s => s.length) === 1, 'session listed');
  check(await page.$eval('.sess', s => s.textContent.includes('WiGLE CSV')), 'export buttons (CSV/GeoJSON/WiGLE) present');
  const input = await page.$('#imp-file'); await input.uploadFile(csvFile);
  await page.waitForFunction(id => window.SHApp.st.session && window.SHApp.st.session.id !== id && window.SHApp.st.samples.length > 0, { timeout: 10000 }, sid);
  check(await samples() === n, 'CSV import recreated all ' + n + ' samples');

  // ---- indoor grid in demo mode (demo isn't persisted across reloads; turn it back on from Setup) ----
  await tab('setup'); await page.click('#btn-demo'); await wait(200);
  await tab('sessions'); await wait(300);
  await page.click('#ns-grid'); await page.$eval('#ns-rows', e => { e.value = '6'; }); await page.$eval('#ns-cols', e => { e.value = '8'; });
  await page.type('#ns-name', 'Shop bay grid'); await page.click('#btn-new'); await wait(600);
  check(await page.evaluate(() => window.SHApp.st.session.mode === 'grid'), 'grid session opened');
  check(await page.$eval('#btn-sample', e => !e.classList.contains('hidden')), 'Sample button shown in grid mode');
  await page.click('#btn-survey'); await wait(1200);
  // tap cell R2 C3
  const box = await page.$eval('#grid-canvas', cv => { const r = cv.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const G = await page.evaluate(() => { const g = window.SHApp.st.session.grid, cv = document.getElementById('grid-canvas'); const cp = Math.floor(Math.min((cv.clientWidth - 8) / g.cols, (cv.clientHeight - 40) / g.rows)); return { cp, ox: Math.floor((cv.clientWidth - cp * g.cols) / 2), oy: Math.floor((cv.clientHeight - 30 - cp * g.rows) / 2) }; });
  await page.mouse.click(box.x + G.ox + G.cp * 2.5, box.y + G.oy + G.cp * 1.5);
  check((await page.$eval('#btn-sample', e => e.textContent)) === 'Sample R2 C3', 'tap selects grid cell R2 C3');
  await page.click('#btn-sample'); await wait(200);
  check(await page.evaluate(() => { const s = window.SHApp.st.samples.at(-1); return s && s.r === 1 && s.c === 2 && s.wifi.length > 0; }), 'manual Sample stores readings for that cell');
  await page.click('#btn-auto');
  await page.waitForFunction(() => window.SHApp.st.samples.length >= 10, { timeout: 20000 });
  check(true, 'Auto walks + samples the grid: ' + await samples());
  check(await inked('#grid-canvas') > 1000, 'grid heatmap + dBm labels painted');
  const cells = await page.evaluate(() => window.SHApp.aggPoints().length);
  check(cells >= 8, 'aggregated one value per cell: ' + cells + ' cells');
  await page.screenshot({ path: path.join(shots, '5-grid.png') });
  await page.click('#btn-survey'); await wait(300);

  // ---- setup page: BLE availability message ----
  await tab('setup'); await wait(200);
  const bleTxt = await page.$eval('#ble-avail', e => e.textContent);
  check(/available|enable-experimental-web-platform-features|not available/.test(bleTxt), 'BLE availability explained: ' + bleTxt.slice(0, 70));
  await page.screenshot({ path: path.join(shots, '6-setup.png') });

  // ---- real Wi-Fi path: Termux helper + fake termux-wifi-scaninfo, PWA polling it ----
  fs.chmodSync(path.join(root, 'tests/fake-termux/termux-wifi-scaninfo'), 0o755);
  const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shfake-'));
  const helperPort = 18000 + Math.floor(Math.random() * 1000);
  const helper = spawn('python3', [path.join(root, 'termux/wifi_scan_server.py'), '--port', String(helperPort), '--interval', '0.5', '--quiet'],
    { env: Object.assign({}, process.env, { PATH: path.join(root, 'tests/fake-termux') + path.delimiter + process.env.PATH, FAKE_DIR: fakeDir }), stdio: 'ignore' });
  try {
    await wait(1200);
    await page.evaluate(p => { localStorage.setItem('sh.settings.v1', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('sh.settings.v1') || '{}'), { helperUrl: 'http://127.0.0.1:' + p, pollMs: 1000, useBle: false }))); localStorage.removeItem('sh.lastSession'); }, helperPort);
    await page.setGeolocation({ latitude: 29.8833, longitude: -97.94, accuracy: 5 });
    await page.reload({ waitUntil: 'load' }); await wait(500);
    await page.evaluate(() => window.SHApp.newSession({ name: 'Helper live', mode: 'gps' }));
    await page.click('#btn-survey');
    await page.waitForFunction(() => document.getElementById('chip-wifi').classList.contains('on'), { timeout: 10000 });
    check(true, 'PWA reads scans from the Termux helper (CORS ok)');
    await page.waitForFunction(() => window.SHApp.st.samples.length >= 1, { timeout: 10000 });
    const s0 = await page.evaluate(() => window.SHApp.st.samples[0]);
    check(s0.wifi.length === 1 && s0.wifi[0].ssid === 'Shop-WiFi' && s0.lat === 29.8833, 'GPS sample logged with helper Wi-Fi (stale 120 s AP dropped)');
    fs.writeFileSync(path.join(fakeDir, 'mode'), 'error'); await wait(2500);
    check((await page.$eval('#chip-wifi', e => e.className + ' ' + e.title)).includes('Location needs to be enabled'), 'termux API_ERROR surfaced to the user');
    helper.kill(); await wait(3500);
    check(/Can't reach the Termux helper/.test(await page.$eval('#chip-wifi', e => e.title)), 'helper down -> clear "can\'t reach" message');
    await page.screenshot({ path: path.join(shots, '7-helper-down.png') });
    await page.click('#btn-survey');
  } finally { helper.kill(); }

  check(errors.length === 0, 'no JS errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\n' + passed + ' e2e checks passed');
  await browser.close(); if (server) server.close();
})().catch(e => { console.error(e.message || e); process.exit(1); });
