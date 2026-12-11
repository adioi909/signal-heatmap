/* Network-first service worker: always tries the latest version, falls back to cache offline (yards often have no signal).
   Only the same-origin app shell is cached. Map tiles (tile.openstreetmap.org), the Termux helper (127.0.0.1) and docs are never cached. */
var CACHE = 'signal-heatmap-v1.0.0';
var ASSETS = ['./', 'index.html', 'css/app.css', 'js/core.js', 'js/demo.js', 'js/sources.js', 'js/storage.js', 'js/heatmap.js', 'js/app.js',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'manifest.webmanifest', 'icons/icon.svg', 'manual.html'];
var NO_CACHE = /(\.pdf|\.zip|\.md|\.py|\.sh)$/i;
self.addEventListener('install', function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); })); });
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (NO_CACHE.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then(function (r) { var copy = r.clone(); if (r.ok) caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); return r; })
    .catch(function () { return caches.match(e.request, { ignoreSearch: true }); }));
});
