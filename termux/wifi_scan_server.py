#!/usr/bin/env python3
"""Signal Heatmap - Termux Wi-Fi helper (Python 3 standard library only).

Runs on the phone in Termux. Loops `termux-wifi-scaninfo` (and optionally `termux-location`)
and serves the latest result to the Signal Heatmap web app at:

    http://127.0.0.1:8765/scan     latest scan (JSON)
    http://127.0.0.1:8765/health   quick status (JSON)

Listen-only: it only reads Android's Wi-Fi scan list; it never connects to or transmits to anything.
Binds to 127.0.0.1 so nothing else on the network can reach it, and only answers CORS for the
allowed web origins (default: https://adioi909.github.io and local test servers).

Note: termux-wifi-scaninfo returns Android's *latest* scan results; it does not start a scan.
Android rescans on its own; keeping Settings > Network & internet > Internet (the Wi-Fi list)
open in split screen next to Chrome makes it rescan about every 10 s. Each result gets an
`age_s` (seconds since Android saw it) so the app can ignore stale readings.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.0.0"
DEFAULT_ORIGINS = ["https://adioi909.github.io"]
LOCAL_ORIGIN_PREFIXES = ("http://localhost", "http://127.0.0.1")

state_lock = threading.Lock()
state = {
    "ok": False, "seq": 0, "time": None, "scan": [], "error": "No scan yet", "warning": None,
    "newest_age_s": None, "location": None, "scans_run": 0, "started": time.time(),
}


def boottime_s():
    """Seconds since boot incl. deep sleep - same clock as Android ScanResult.timestamp (microseconds)."""
    try:
        return time.clock_gettime(time.CLOCK_BOOTTIME)
    except (AttributeError, OSError):
        try:
            with open("/proc/uptime") as f:
                return float(f.read().split()[0])
        except OSError:
            return None


def run_json(cmd, timeout):
    """Run a command, return (parsed_json | None, error_text | None)."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        return None, "%s not found. Run: pkg install termux-api  (and install the Termux:API app)" % cmd[0]
    except subprocess.TimeoutExpired:
        return None, "%s timed out after %ss. Is the Termux:API app installed from the same place as Termux?" % (cmd[0], timeout)
    out = (p.stdout or "").strip()
    if not out:
        err = (p.stderr or "").strip()
        return None, "%s gave no output%s. Check the Termux:API app is installed and has Location permission." % (cmd[0], (": " + err[:200]) if err else "")
    try:
        return json.loads(out), None
    except ValueError:
        return None, "%s returned non-JSON: %s" % (cmd[0], out[:200])


def normalize_scan(data, now_boot):
    """Validate termux-wifi-scaninfo output. Returns (list, error)."""
    if isinstance(data, dict):
        if data.get("API_ERROR"):
            return [], str(data["API_ERROR"])
        return [], "Unexpected scan format"
    if not isinstance(data, list):
        return [], "Unexpected scan format"
    out = []
    for r in data:
        if not isinstance(r, dict) or not r.get("bssid"):
            continue
        r = dict(r)
        if "rssi" not in r and "level" in r:
            r["rssi"] = r["level"]
        ts = r.get("timestamp")
        if now_boot is not None and isinstance(ts, (int, float)) and ts > 0:
            r["age_s"] = round(max(0.0, now_boot - ts / 1e6), 1)
        out.append(r)
    return out, None


def scan_loop(args):
    prev_sig = None
    unchanged = 0
    last_loc = 0.0
    while True:
        t0 = time.time()
        data, err = run_json(args.scan_cmd, args.timeout)
        now_boot = boottime_s()
        scan, perr = ([], err) if err else normalize_scan(data, now_boot)
        sig = tuple(sorted((str(r.get("bssid")), r.get("timestamp"), r.get("rssi")) for r in scan))
        loc = None
        if args.location and time.time() - last_loc >= args.location_every:
            last_loc = time.time()
            ld, lerr = run_json(["termux-location", "-p", "gps", "-r", "once"], args.timeout + 20)
            if isinstance(ld, dict) and "latitude" in ld:
                loc = {"lat": ld.get("latitude"), "lon": ld.get("longitude"), "acc": ld.get("accuracy"), "alt": ld.get("altitude"), "time": int(time.time() * 1000)}
        with state_lock:
            state["scans_run"] += 1
            if perr:
                state.update(ok=False, error=perr, scan=[], newest_age_s=None)
            else:
                if sig != prev_sig:
                    state["seq"] += 1
                    unchanged = 0
                else:
                    unchanged += 1
                ages = [r["age_s"] for r in scan if "age_s" in r]
                state.update(ok=True, error=None, scan=scan, time=int(time.time() * 1000),
                             newest_age_s=min(ages) if ages else None)
                state["warning"] = ("Scan list hasn't changed for %d polls. Android only rescans on its own: open Settings > "
                                    "Network & internet > Internet in split screen to force rescans." % unchanged) if unchanged >= 10 else None
            if loc:
                state["location"] = loc
        prev_sig = sig if not perr else None
        if args.once:
            return
        time.sleep(max(0.2, args.interval - (time.time() - t0)))


class Handler(BaseHTTPRequestHandler):
    server_version = "SignalHeatmapHelper/" + VERSION
    allowed = DEFAULT_ORIGINS
    any_origin = False
    quiet = False

    def origin_ok(self, origin):
        if not origin:
            return False
        if self.any_origin:
            return True
        return origin in self.allowed or origin.startswith(LOCAL_ORIGIN_PREFIXES)

    def cors(self):
        origin = self.headers.get("Origin")
        if self.any_origin:
            self.send_header("Access-Control-Allow-Origin", "*")
        elif self.origin_ok(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        # Private Network Access (older Chrome): allow https pages to reach this loopback server.
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Max-Age", "600")

    def send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        if path == "/scan":
            with state_lock:
                snap = dict(state)
            snap["helper_version"] = VERSION
            return self.send_json(200, {k: v for k, v in snap.items() if k != "started"})
        if path in ("/health", "/"):
            with state_lock:
                h = {"ok": state["ok"], "seq": state["seq"], "count": len(state["scan"]), "error": state["error"],
                     "warning": state["warning"], "scans_run": state["scans_run"], "uptime_s": round(time.time() - state["started"]),
                     "helper_version": VERSION, "app": "signal-heatmap"}
            return self.send_json(200, h)
        self.send_json(404, {"ok": False, "error": "not found"})

    def log_message(self, fmt, *a):
        if not self.quiet:
            sys.stderr.write("[helper] " + (fmt % a) + "\n")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Signal Heatmap Termux Wi-Fi helper")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--bind", default="127.0.0.1", help="address to listen on (keep 127.0.0.1)")
    ap.add_argument("--interval", type=float, default=2.5, help="seconds between termux-wifi-scaninfo calls")
    ap.add_argument("--timeout", type=float, default=15, help="seconds before a termux-api call is abandoned")
    ap.add_argument("--allow-origin", action="append", default=[], help="extra web origin allowed to read scans")
    ap.add_argument("--any-origin", action="store_true", help="allow ANY website to read scans (not recommended)")
    ap.add_argument("--location", action="store_true", help="also poll termux-location (the app normally uses Chrome's GPS)")
    ap.add_argument("--location-every", type=float, default=10)
    ap.add_argument("--scan-cmd", default="termux-wifi-scaninfo", help=argparse.SUPPRESS)
    ap.add_argument("--once", action="store_true", help="scan once, print JSON and exit")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args(argv)
    args.scan_cmd = args.scan_cmd.split()

    if not shutil.which(args.scan_cmd[0]):
        print("WARNING: %s not found on PATH. Run: pkg install termux-api" % args.scan_cmd[0], file=sys.stderr)
    if args.once:
        scan_loop(args)
        print(json.dumps(state, indent=1, default=str))
        return 0 if state["ok"] else 1

    Handler.allowed = DEFAULT_ORIGINS + args.allow_origin
    Handler.any_origin = args.any_origin
    Handler.quiet = args.quiet
    threading.Thread(target=scan_loop, args=(args,), daemon=True).start()
    srv = ThreadingHTTPServer((args.bind, args.port), Handler)
    print("Signal Heatmap helper %s on http://%s:%d/scan  (Ctrl+C to stop)" % (VERSION, args.bind, args.port), file=sys.stderr)
    print("Allowed web origins: %s" % ("ANY" if args.any_origin else ", ".join(Handler.allowed) + ", http://localhost*"), file=sys.stderr)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
