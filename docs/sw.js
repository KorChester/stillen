/* Stillen – Offline-Helfer. Speichert nur die App-Dateien, nie die Einträge.
   VERSION und FILES setzt werkzeuge/version.mjs (läuft in aktualisieren.sh). */
'use strict';

var VERSION = '1.3.2-8d69c1e1';
var CACHE = 'stillen-' + VERSION;
// Datei → Prüfsumme (SHA-256). Eine neue Fassung wird nur übernommen, wenn jede Datei genau so ankommt.
// So landet nie eine Mischung aus alten und neuen Dateien im Offline-Speicher.
var FILES = {
  "./abgleich.js": "7b618158a9816f695dc16c9c4566fd8889b100bace4309ccd243aec42720c784",
  "./anleitung.js": "6b6e8448d3df9b81b9a93fbb6c9045fbbf677b9cb794688a38e167338a7b3dad",
  "./app.css": "654336e248d796f18404186b4469044ea7c7dbc8d39f8c1028d43dc2c0d55939",
  "./app.js": "2aa46466ccca2b3f23abc4b27a3227ef2cb0ad27e7115e5e64c43cf947b267b8",
  "./auswertung.css": "bc6d2f402ca19e530139cc0362b834af0d95ee0731f5263aeb48a550e4f5ed8d",
  "./auswertung.html": "8a497c46e6bc3a2e35e8a2432666b93817e33fc316f5a30e0d0b1e71d040c5bd",
  "./auswertung.js": "3dfff86e5068acec1e01710c730376aa528604cb1391aa865f45f70c6ac02a7e",
  "./icon-180.png": "f0cd3ef1a68400a0215375f3c82e3c02f6371babc2eb28e6d58ab137aff1751a",
  "./icon-192.png": "c5a8414da8229af4f76156a79c136150c31f9533359bb6bfeacdc0be0e45f6c6",
  "./icon-512.png": "8d37c0af4798c1a8bb377a9181513168715e4ee97e63611119234bd3b5fd3499",
  "./icon-maskable-512.png": "f952ae1797a87b43b95d228f0f9fc8d7edec264f58222369109196e4f34d521a",
  "./index.html": "2fe642e49c5b842a0c091d79f804095b9f95f4f8a8731ed6993217b0f10165d7",
  "./logic.js": "e08fdfac30581339453e4dfc72e58b4fe93cd22888559ed54bdef5d558dcbef2",
  "./manifest.webmanifest": "169992e732f4b0090e527840d010668c5225779e0e72ad9cddbe7533741bb673",
  "./mitmachen.html": "0bf077512961d48d3c607e9bfe31ebbfe347e3fe6555f3b3a1d62b8300593b93",
  "./qr.js": "63ad8bdd8943f49f906334005f3c5150a7c5c04bdcfc6a2a590cb685cdda2774"
};
var NAMES = Object.keys(FILES);
var SCOPE = new URL('./', self.location).pathname;
var SHELL = new URL('./index.html', self.location).pathname;
// Weitere Seiten neben der App selbst: Auswertung und Einladung
var PAGES = {};
['./auswertung.html', './mitmachen.html'].forEach(function (name) { PAGES[new URL(name, self.location).pathname] = name; });

function hex(buffer) {
  var bytes = new Uint8Array(buffer), out = '';
  for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return out;
}

function fetchChecked(name) {
  return fetch(new Request(name, { cache: 'reload' })).then(function (res) {
    if (!res.ok || res.redirected) throw new Error('nicht geladen: ' + name);
    if (!self.crypto || !self.crypto.subtle) return res;
    return checksum(res.clone()).then(function (got) {
      if (got !== FILES[name]) throw new Error('passt nicht zur Fassung ' + VERSION + ': ' + name);
      return res;
    });
  });
}

// Neue Fassung: erst alles laden und prüfen, dann in einen eigenen Speicher legen und übernehmen.
// Der Speicher der vorigen Fassung bleibt dabei liegen: Eine Seite, die noch offen ist (oder gerade lädt),
// bekommt ihre Dateien weiter von dort. Erst wenn die Seite das nächste Mal neu geladen wird,
// gilt nur noch die neue Fassung. So entsteht nie eine Mischung aus alten und neuen Dateien.
self.addEventListener('install', function (event) {
  event.waitUntil(
    Promise.all(NAMES.map(fetchChecked)).then(function (responses) {
      return caches.open(CACHE).then(function (cache) {
        return Promise.all(responses.map(function (res, i) { return cache.put(NAMES[i], res); }));
      });
    }).then(function () {
      return self.skipWaiting();
    }, function (err) {
      // nichts Halbes liegen lassen
      return caches.delete(CACHE).then(function () { throw err; }, function () { throw err; });
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

function otherCaches() {
  return caches.keys().then(function (keys) {
    return keys.filter(function (key) { return key.indexOf('stillen-') === 0 && key !== CACHE; });
  });
}

// Wird gerade eine neuere Fassung geladen? Dann gehört ein fremder Speicher vielleicht schon ihr –
// nichts davon löschen und nichts daraus an die jetzige Seite ausliefern.
function newerComing() {
  var reg = self.registration;
  return !!(reg && (reg.installing || reg.waiting));
}

function checksum(response) {
  return response.arrayBuffer().then(function (data) { return self.crypto.subtle.digest('SHA-256', data); }).then(hex);
}

// Fehlt etwas im Speicher (zum Beispiel, weil eine andere App auf derselben Adresse alle Speicher
// gelöscht hat): frisch aus dem Netz holen. Wieder abgelegt wird nur, was genau zu dieser Fassung passt.
function fromNetwork(request, key, name) {
  return fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
    var sum = name ? FILES[name] : null;
    if (sum && res && res.ok && res.type === 'basic' && !res.redirected && self.crypto && self.crypto.subtle) {
      var forCheck = res.clone(), forCache = res.clone();
      checksum(forCheck).then(function (got) {
        if (got !== sum) return null;
        return caches.open(CACHE).then(function (cache) { return cache.put(key, forCache); });
      }).catch(function () { return null; });
    }
    return res;
  });
}

// Sucht in den übrigen Speichern (eine vorige, vollständige Fassung)
function fromOthers(key) {
  return otherCaches().then(function (names) {
    var i = 0;
    function next() {
      if (i >= names.length) return null;
      return caches.open(names[i++])
        .then(function (cache) { return cache.match(key, { ignoreSearch: true }); })
        .then(function (hit) { return hit || next(); });
    }
    return next();
  });
}

// Die Seite selbst. Liegt die eigene Fassung im Speicher, gilt ab hier nur noch sie: erst die Speicher
// voriger Fassungen löschen, dann ausliefern. Fehlt sie, wird nichts gelöscht – dann lieber eine vorige
// vollständige Fassung zeigen oder aus dem Netz laden.
function serveShell(request, page, name) {
  return caches.open(CACHE)
    .then(function (cache) { return cache.match(page); })
    .then(function (hit) {
      if (!hit) {
        return fromOthers(page).then(function (old) { return old || fromNetwork(request, page, name); });
      }
      if (newerComing()) return hit;
      return otherCaches()
        .then(function (names) { return Promise.all(names.map(function (key) { return caches.delete(key); })); })
        .catch(function () { return null; })
        .then(function () { return hit; });
    });
}

// Alles andere. Gibt es noch den Speicher einer vorigen Fassung, ist deren Seite noch offen – sie bekommt
// ihre Dateien von dort. Sonst aus dem eigenen Speicher, zur Not aus dem Netz.
function serveFile(request, name) {
  var own = caches.open(CACHE).then(function (cache) { return cache.match(request, { ignoreSearch: true }); });
  var first = newerComing() ? Promise.resolve(null) : fromOthers(request);
  return first
    .then(function (hit) { return hit || own; })
    .then(function (hit) { return hit || fromNetwork(request, request, name); });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.indexOf(SCOPE) !== 0) return;

  if (req.mode === 'navigate') {
    var isShell = url.pathname === SCOPE || url.pathname === SHELL;
    var other = PAGES[url.pathname];
    event.respondWith(serveShell(req, other ? url.pathname : SHELL, other || (isShell ? './index.html' : null))
      .catch(function () { return fetch(req); }));
    return;
  }
  var name = './' + url.pathname.slice(SCOPE.length);
  event.respondWith(serveFile(req, FILES[name] ? name : null).catch(function () { return fetch(req); }));
});
