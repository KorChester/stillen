/* Stillen – Offline-Helfer. Speichert nur die App-Dateien, nie die Einträge.
   VERSION setzt werkzeuge/version.mjs bei jeder Änderung neu (aktualisieren.sh macht das). */
'use strict';

var VERSION = '1.0.0-10108548';
var CACHE = 'stillen-' + VERSION;
var FILES = [
  './index.html',
  './app.css',
  './logic.js',
  './app.js',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];
var SCOPE = new URL('./', self.location).pathname;
var SHELL = new URL('./index.html', self.location).pathname;
var KNOWN = FILES.map(function (f) { return new URL(f, self.location).pathname; });

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(FILES.map(function (url) { return new Request(url, { cache: 'reload' }); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf('stillen-') === 0 && key !== CACHE) return caches.delete(key);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

// Holt aus dem Speicher; fehlt etwas (z. B. gelöscht), aus dem Netz holen und wieder ablegen.
function fromCache(request, key, mayStore) {
  return caches.open(CACHE).then(function (cache) {
    return cache.match(key, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(request).then(function (res) {
        if (mayStore && res && res.ok && res.type === 'basic' && !res.redirected) cache.put(key, res.clone());
        return res;
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.indexOf(SCOPE) !== 0) return;

  if (req.mode === 'navigate') {
    var isShell = url.pathname === SCOPE || url.pathname === SHELL;
    event.respondWith(fromCache(req, SHELL, isShell).catch(function () { return fetch(req); }));
    return;
  }
  var known = KNOWN.indexOf(url.pathname) >= 0;
  event.respondWith(fromCache(req, req, known).catch(function () { return fetch(req); }));
});
