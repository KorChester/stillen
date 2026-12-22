/* Stillen – Offline-Helfer. Speichert nur die App-Dateien, nie die Einträge.
   VERSION und FILES setzt werkzeuge/version.mjs (läuft in aktualisieren.sh). */
'use strict';

var VERSION = '1.3.9-0af00d40';
var CACHE = 'stillen-' + VERSION;
// Datei → Prüfsumme (SHA-256). Eine neue Fassung wird nur übernommen, wenn jede Datei genau so ankommt.
// So landet nie eine Mischung aus alten und neuen Dateien im Offline-Speicher.
var FILES = {
  "./abgleich.js": "875b7d4411fd41d1e40a72f97b0ece34f8f2e3514a6bf4a6c6d853fa88956188",
  "./anleitung.js": "ecd5ae4c69959b57c91ebc3674c1a649338439c6a1b86c8393d671e7ff0cdb87",
  "./app.css": "1e7ac7a139c8e7a9cd23022af8435a249155180cb581a066c704de7d71626f72",
  "./app.js": "3a3c9872a4c611c2ad02e0d53e7dcce79ddf5e0ada0cc50c0ba9560ceed6e9d7",
  "./auswertung.css": "3a9f473472ad0de21672593f629e0e4f0dc8a9de5b500cfdd8295a1587a3cbd8",
  "./auswertung.html": "0d18bb6965519d13a9a56787cc6bb5253be8771c1c6d340d74181a28d4253212",
  "./auswertung.js": "c719ac10a85ade657eb12665d31f524e66bf8815de7dbdfe1dc7fcd1decf8627",
  "./icon-180.png": "f0cd3ef1a68400a0215375f3c82e3c02f6371babc2eb28e6d58ab137aff1751a",
  "./icon-192.png": "c5a8414da8229af4f76156a79c136150c31f9533359bb6bfeacdc0be0e45f6c6",
  "./icon-512.png": "8d37c0af4798c1a8bb377a9181513168715e4ee97e63611119234bd3b5fd3499",
  "./icon-maskable-512.png": "f952ae1797a87b43b95d228f0f9fc8d7edec264f58222369109196e4f34d521a",
  "./index.html": "8297e36ebbfe26c0721fcd9761e123592149fce360281c3690da44a766d990bb",
  "./logic.js": "f5fdb2784efb03fdf3117b2c9826b1ee9eac6ff51cd45671f07706144e56a891",
  "./manifest.webmanifest": "169992e732f4b0090e527840d010668c5225779e0e72ad9cddbe7533741bb673",
  "./mitmachen.html": "9315094eeb4ac6005a510a2a4c57c6668422c6cc3e1b40beb11691a9fcf3de91",
  "./qr.js": "43f81a05ee10dcae8799d5a6bcd2d18f9e723abbf6e81bed7dbc54cc85f5c235"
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
