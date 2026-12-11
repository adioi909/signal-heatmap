#!/data/data/com.termux/files/usr/bin/bash
# Signal Heatmap helper installer for Termux.
# Needs the Termux:API *app* installed from the same source as Termux (GitHub or F-Droid, not Play Store).
set -e
pkg install -y python termux-api curl
mkdir -p ~/signal-heatmap
curl -fsSL https://raw.githubusercontent.com/adioi909/signal-heatmap/main/termux/wifi_scan_server.py -o ~/signal-heatmap/wifi_scan_server.py
cat > ~/signal-heatmap/start.sh <<'EOS'
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock 2>/dev/null || true
exec python ~/signal-heatmap/wifi_scan_server.py "$@"
EOS
chmod +x ~/signal-heatmap/start.sh
echo "Checking Termux:API (Android may ask for Location permission for Termux:API - tap Allow)..."
termux-wifi-scaninfo | head -c 300 || true
echo
echo "Installed. Start the helper with:  ~/signal-heatmap/start.sh"
