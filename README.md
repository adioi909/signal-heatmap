# Signal Heatmap

A Wi-Fi + Bluetooth signal heatmap mapper for Chrome on Android (built for a Google Pixel 10). Walk a yard, job site or building and it paints a smooth colour heatmap of signal strength, like WiGLE but more visual, plus a **dBm layer** that prints the actual measured value at every spot.

**Live app:** https://adioi909.github.io/signal-heatmap/ (try **Demo** first, which needs no setup)

**Listen-only.** The app never joins, connects to or transmits to any network or device. It only reads signal strengths that your phone already hears.

## What it does
- **Two survey modes**
  - **GPS map (outdoor):** an OpenStreetMap map. It logs a sample automatically as you walk, using high-accuracy GPS.
  - **Indoor grid:** you set rows × cols and the cell size in ft or m, and you can add a floor plan or photo as the background. Tap the square you're standing in and press **Sample**, or use **Auto**.
- **Layers** that toggle on and off independently:
  - **Heat:** inverse-distance-weighted (IDW) interpolation on a canvas, with adjustable opacity, spread radius and smoothness.
  - **dBm:** the measured value at each spot. You choose whether it shows the average or the max.
  - **Dots:** the sample points.
  - **Locate:** a rough position for the source (the RSSI-weighted centroid of the strongest samples). It's only accurate to a few meters.
- **Targets and filters:** strongest of all, all Wi-Fi, all Bluetooth, one band (2.4, 5 or 6 GHz), one access point (by BSSID), every AP with one SSID, or one BLE device. The **Signals** list shows every network and device it hears, sorted by strength, with a live sparkline for each.
- **Dead-zone mode:** spots where the target wasn't heard show as -100 dBm, so you can see the holes in coverage.
- **Sessions** are saved on the phone in IndexedDB, with batched writes. You can rename and delete them, and **export CSV, GeoJSON, or WiGLE CSV (WigleWifi-1.4)**. Import works for CSV, GeoJSON or WiGLE CSV.
- **Demo mode** simulates access points, beacons and a walk.
- It uses a high-contrast dark theme with big buttons for one-handed outdoor use, and it keeps the screen awake while you survey.

## How it gets the signals
| Source | How | Needs |
|---|---|---|
| Wi-Fi | Chrome can't read Wi-Fi scans, so a tiny **Termux helper** (`termux/wifi_scan_server.py`, Python stdlib only) runs `termux-wifi-scaninfo` and serves it at `http://127.0.0.1:8765/scan` | Termux + Termux:API app + `pkg install python termux-api` |
| Bluetooth LE | Web Bluetooth `navigator.bluetooth.requestLEScan({acceptAllAdvertisements:true})` | `chrome://flags/#enable-experimental-web-platform-features` set to **Enabled** |
| Position | `navigator.geolocation` (high accuracy) | Location on and allowed for the site |

## Phone setup (short)
1. Install **Termux:API** from the same place you got Termux (GitHub releases or F-Droid, **not** the Play Store): https://github.com/termux/termux-api/releases
2. In Termux:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/adioi909/signal-heatmap/main/termux/install.sh | bash
   ~/signal-heatmap/start.sh
   ```
3. Turn on Location. In Developer options, turn **Wi-Fi scan throttling OFF**. Give Termux:API the Location permission.
4. In Chrome, set `chrome://flags/#enable-experimental-web-platform-features` to **Enabled** and tap Relaunch. You only need this for Bluetooth.
5. Open the app, go to **Setup**, tap **Test helper**, and allow **"Apps on device"** if Chrome asks.

See [MANUAL.md](MANUAL.md) for the full guide and troubleshooting.

## Development
Plain HTML/CSS/JS with no build step. Leaflet 1.9.4 is vendored in `vendor/leaflet/` (BSD-2, see LICENSE there).
```sh
npm test                 # Node unit tests (core + sources with mocks) + Python helper test (fake termux-wifi-scaninfo)
npm i --no-save puppeteer-core && node tests/e2e-demo.js   # headless Chrome e2e: demo walk, grid, import/export, live helper
python3 -m http.server 8080   # serve locally
```
Files: `js/core.js` holds the pure logic (parsing, filters, IDW, centroid, exports). `js/sources.js` has the Termux helper client and the BLE scanner. `js/demo.js` is the simulated world. `js/heatmap.js` does the canvas drawing, `js/storage.js` handles IndexedDB, and `js/app.js` is the UI. The service worker in `sw.js` uses a versioned cache.

Version: see `package.json` (also shown in the app header).
