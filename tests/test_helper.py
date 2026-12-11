"""Runs termux/wifi_scan_server.py against a fake termux-wifi-scaninfo on PATH and checks JSON + CORS/PNA headers.
Usage: python3 tests/test_helper.py"""
import json, os, socket, stat, subprocess, sys, tempfile, time, unittest, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(ROOT, "termux", "wifi_scan_server.py")
FAKE_BIN = os.path.join(ROOT, "tests", "fake-termux")

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

class HelperTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        fake = os.path.join(FAKE_BIN, "termux-wifi-scaninfo")
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)  # exec bit may be lost when files come from a zip/web upload
        cls.setmode("ok")
        cls.port = free_port()
        env = dict(os.environ, PATH=FAKE_BIN + os.pathsep + os.environ["PATH"], FAKE_DIR=cls.dir)
        cls.proc = subprocess.Popen([sys.executable, SERVER, "--port", str(cls.port), "--interval", "0.3", "--quiet"], env=env,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.base = "http://127.0.0.1:%d" % cls.port
        for _ in range(50):
            try: urllib.request.urlopen(cls.base + "/health", timeout=1).close(); break
            except Exception: time.sleep(0.1)
        time.sleep(0.8)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate(); cls.proc.wait(5)

    @classmethod
    def setmode(cls, m):
        with open(os.path.join(cls.dir, "mode"), "w") as fh: fh.write(m)

    def get(self, path, origin="https://adioi909.github.io", method="GET", headers=None):
        h = {"Origin": origin} if origin else {}
        h.update(headers or {})
        req = urllib.request.Request(self.base + path, method=method, headers=h)
        with urllib.request.urlopen(req, timeout=3) as r:
            return r.status, r.headers, r.read()

    def test_1_scan_json(self):
        st, h, body = self.get("/scan")
        self.assertEqual(st, 200)
        j = json.loads(body)
        self.assertTrue(j["ok"], j)
        self.assertEqual(len(j["scan"]), 2)
        self.assertGreaterEqual(j["seq"], 1)
        a = j["scan"][0]
        self.assertEqual(a["rssi"], -48); self.assertEqual(a["ssid"], "Shop-WiFi")
        self.assertLess(a["age_s"], 10); self.assertGreater(j["scan"][1]["age_s"], 100)
        self.assertEqual(h["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(h["Cache-Control"], "no-store")

    def test_2_cors_and_pna_on_get(self):
        _, h, _ = self.get("/scan")
        self.assertEqual(h["Access-Control-Allow-Origin"], "https://adioi909.github.io")
        self.assertEqual(h["Access-Control-Allow-Private-Network"], "true")

    def test_3_preflight(self):
        st, h, body = self.get("/scan", method="OPTIONS", headers={"Access-Control-Request-Method": "GET", "Access-Control-Request-Private-Network": "true"})
        self.assertEqual(st, 204); self.assertEqual(body, b"")
        self.assertEqual(h["Access-Control-Allow-Origin"], "https://adioi909.github.io")
        self.assertEqual(h["Access-Control-Allow-Private-Network"], "true")
        self.assertIn("GET", h["Access-Control-Allow-Methods"])

    def test_4_other_origin_not_allowed(self):
        _, h, _ = self.get("/scan", origin="https://evil.example")
        self.assertIsNone(h.get("Access-Control-Allow-Origin"))
        _, h, _ = self.get("/scan", origin="http://localhost:8080")
        self.assertEqual(h["Access-Control-Allow-Origin"], "http://localhost:8080")

    def test_5_health_and_404(self):
        st, _, body = self.get("/health")
        j = json.loads(body); self.assertTrue(j["ok"]); self.assertEqual(j["count"], 2); self.assertEqual(j["app"], "signal-heatmap")
        with self.assertRaises(urllib.error.HTTPError) as cm: self.get("/nope")
        self.assertEqual(cm.exception.code, 404)

    def test_6_api_error_empty_garbage(self):
        for mode, needle in (("error", "Location needs to be enabled"), ("empty", "no output"), ("garbage", "non-JSON")):
            self.setmode(mode); time.sleep(1.0)
            j = json.loads(self.get("/scan")[2])
            self.assertFalse(j["ok"], mode); self.assertIn(needle, j["error"]); self.assertEqual(j["scan"], [])
        self.setmode("ok"); time.sleep(1.0)
        self.assertTrue(json.loads(self.get("/scan")[2])["ok"])

if __name__ == "__main__":
    unittest.main(verbosity=2)
