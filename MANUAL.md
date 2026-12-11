# Signal Heatmap User Manual (v1.0.0)

Signal Heatmap turns your phone into a signal survey tool. Walk an area and it builds a colour heatmap of Wi-Fi and Bluetooth strength. A second layer prints the real dBm numbers so you can see the actual values as well as the colours.

The app is **listen-only**. It never joins, connects to or transmits to networks or devices.

## 1. One-time phone setup

### 1a. Termux:API app (needed for Wi-Fi)
Chrome isn't allowed to read Wi-Fi scan results, so a small helper runs in Termux and passes them to the app.

- You installed Termux from the APK (GitHub), so **Termux:API must come from the same place**. Apps signed by the Play Store and by GitHub/F-Droid can't talk to each other.
  - GitHub: https://github.com/termux/termux-api/releases (download the `termux-api-app_*.apk` that matches your Termux build: *github* builds go with *github* builds)
  - or F-Droid, but only if Termux also came from F-Droid.
- Open Termux:API once. Then go to Android Settings → Apps → Termux:API → Permissions → **Location → Allow**. Android only shows Wi-Fi scan results to apps that have Location permission.

### 1b. Install the helper (copy and paste into Termux)
```sh
pkg update -y && pkg install -y python termux-api curl
curl -fsSL https://raw.githubusercontent.com/adioi909/signal-heatmap/main/termux/install.sh | bash
```
Then start it, which you'll do every time you survey:
```sh
~/signal-heatmap/start.sh
```
You should see `Signal Heatmap helper 1.0.0 on http://127.0.0.1:8765/scan`. Leave Termux running in the background. The start script takes a Termux wake lock so Android doesn't put it to sleep.

To check it by hand, run this in a second Termux session: `curl -s 127.0.0.1:8765/health`

### 1c. Android settings
- **Location ON** (quick settings tile). If it's off, Android returns no Wi-Fi results and the helper shows *"Location needs to be enabled on the device"*.
- **Developer options → Wi-Fi scan throttling → OFF**. This removes the limit of four scans every two minutes. To turn on Developer options, go to Settings → About phone and tap Build number seven times.
- **Getting fresh scans:** `termux-wifi-scaninfo` returns Android's *latest* scan list. It doesn't start a new scan itself. Android rescans on its own every so often (more often when the screen is on). For a fast, steady stream while you survey, open **Settings → Network & internet → Internet** (the Wi-Fi list) in **split screen** with Chrome. That screen rescans about every 10 seconds. The helper marks each result with its age, and the app ignores anything older than 30 seconds, so stale readings never get painted in the wrong place.

### 1d. Chrome flag (needed for Bluetooth)
Open `chrome://flags/#enable-experimental-web-platform-features`, set it to **Enabled**, and tap **Relaunch**. Without it, Bluetooth scanning is off, but Wi-Fi mapping still works.

### 1e. First run in the app
1. Open https://adioi909.github.io/signal-heatmap/. From Chrome's ⋮ menu you can choose **Add to Home screen** to install it like an app.
2. Go to **Setup** and tap **Test helper**. Chrome may ask to let the site **"access other apps and services on this device"**. Tap **Allow**, because that's how the page reaches the helper on 127.0.0.1. If you tapped Block, open the lock icon → Site settings → **Apps on device** (or **Local network access**) → Allow.
3. When you tap Start the first time, allow **Location**, and allow **Bluetooth scanning** if Chrome asks.

## 2. Doing a survey

### GPS map (outdoor)
1. Go to **Sessions**, choose **GPS map**, give it a name, and tap **Create & open**.
2. Tap **▶ Start** and walk. The app takes a sample whenever there's new Wi-Fi or Bluetooth data and the GPS fix is good, which by default means better than ±25 m. You can change that in Setup.
3. Walk slowly and in lanes, like mowing a lawn, for even coverage. Hold the phone the same way the whole time, because your body blocks signal.
4. Tap **◎** to make the map follow you.
5. Tap **■ Stop** when you're done. Samples are saved as you go.

### Indoor grid
1. Go to **Sessions**, choose **Indoor grid**, and set rows, cols, cell size and unit (ft or m). You can add a floor plan, a photo or a screenshot as the background.
2. Tap **▶ Start**, tap the square you're standing in, and tap **Sample**. Stand still for a few seconds first so a fresh Wi-Fi scan arrives.
3. **Auto** samples the selected square on every new scan. Tap the next square as you move. In Demo, Auto walks the whole grid by itself.

## 3. Reading the map
- **Heat** blends between your samples using inverse-distance weighting. It fades out past the *spread radius*, so it never invents coverage where you didn't walk.
  - Colours run from purple and blue (weak, around -100 to -85 dBm) through cyan and green (fair to good, -80 to -67) and yellow (strong, around -60) to orange and red (very strong, -50 to -40).
- **dBm** prints the measured number at each spot. In Setup you choose **Average** (typical) or **Max** (best case) for spots with several samples. On the map, nearby samples are binned together (3 m by default). The grid uses one value per cell. A **—** means not heard (dead zone).
- Rough guide to dBm: **-55 or better** is excellent, **-67** is good enough for video, **-75** is fair, **-85** is weak, and **below -90** is basically dead.
- **Dots** shows where samples were taken.
- **Locate** marks a rough position for the selected AP or beacon: the RSSI-weighted centre of the strongest samples, with a ± circle. Expect a few meters of error, and more if you only walked one side of it. Walls, metal buildings and your body all skew it.

### Choosing what's mapped
Tap the **Showing …** bar or open **Signals**:
- **Strongest of all**, **All Wi-Fi** or **All Bluetooth**. Use the **Band** buttons (2.4, 5 or 6 GHz) to limit Wi-Fi to one band.
- Tap a row to map **one access point** (one BSSID, which is one radio).
- Tap **SSID** on a row to map **every AP with that network name**. This is good for mesh systems with several units.
- Tap a Bluetooth row to map that device. Bluetooth IDs are tokens Chrome makes up for this site. Many phones and AirTags change their address every few minutes, so a phone may show up as several devices. Fixed beacons and tags (ESP32, Tile, asset tags) usually stay put.
- **Dead zone** (Setup): when it's on, places where the target wasn't heard count as -100 dBm, so weak spots show up as purple holes.

## 4. Sessions, export and import
Under **Sessions** you can open, rename or delete a session, and export it as:
- **CSV:** one row per reading (`session,time_iso,mode,lat,lon,acc_m,row,col,type,id,name,rssi_dbm,freq_mhz,channel,band`)
- **GeoJSON:** one point per sample with all its readings. Grid samples have no geometry and carry their row and col instead.
- **WiGLE CSV** (WigleWifi-1.4): Wi-Fi rows from GPS sessions, which you can upload to wigle.net. Bluetooth is left out because Chrome hides the real Bluetooth MAC addresses.

**Import** accepts any of the three, including WiGLE files from the WiGLE app.

## 5. Demo mode
Tap **Try Demo** on the empty screen, or go to Setup → **Turn Demo on**. It simulates six access points (2.4, 5 and 6 GHz, including a hidden one), three beacons, and a walk around a 70 × 50 m yard. Use it to learn the controls. Demo turns off when you reload the page.

## 6. Troubleshooting
| Message | Fix |
|---|---|
| *Can't reach the Termux helper at 127.0.0.1:8765* | Start it with `~/signal-heatmap/start.sh` and keep Termux open in the background. Allow "Apps on device" for the site in Chrome. |
| *Location needs to be enabled on the device* | Turn Location on. |
| Helper shows *termux-wifi-scaninfo timed out* or *gave no output* | Install the Termux:API **app** from the same source as Termux, open it once, and give it Location permission. |
| Wi-Fi list never changes | Android hasn't rescanned. Open Settings → Internet (the Wi-Fi list) in split screen, and check that Wi-Fi scan throttling is OFF. |
| *Bluetooth scanning is turned off in Chrome* | Turn on the `enable-experimental-web-platform-features` flag and relaunch Chrome. |
| *Location permission denied* | Lock icon → Permissions → Location → Allow. |
| GPS stuck at ±40 m | Go outside, away from metal buildings, and wait. Fixes worse than the Setup limit are skipped. |

## 7. Limits (honest notes)
- It maps **signal strength**, not walls or objects.
- Signal strength jumps around by ±5 dB from moment to moment. Take several samples per spot and use Average.
- Wi-Fi updates only as fast as Android scans, typically every 10–30 seconds. Bluetooth updates many times a second.
- Phone GPS is accurate to a few meters outdoors, so for indoor work use the grid.
- The source locator is a rough guide, accurate to a few meters at best.
- Map tiles need data the first time you view an area. Your samples are saved offline either way.
