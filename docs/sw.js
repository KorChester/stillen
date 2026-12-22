/* Stillen – Offline-Helfer. Speichert nur die App-Dateien, nie die Einträge.
   VERSION und FILES setzt werkzeuge/version.mjs (läuft in aktualisieren.sh). */
'use strict';

var VERSION = '1.3.0-6bec07a3';
var CACHE = 'stillen-' + VERSION;
// Datei → Prüfsumme (SHA-256). Eine neue Fassung wird nur übernommen, wenn jede Datei genau so ankommt.
// So landet nie eine Mischung aus alten und neuen Dateien im Offline-Speicher.
var FILES = {
  "./abgleich.js": "c15342c9e6206da4c6ad3e5503bcd2f9bfe16b5e7a05bf35085c70f3be54a6ad",
  "./app.css": "6d4241c5f95db58f2159b55119f81ce360fac2190dbcd5ef68d0818c57cc89ad",
  "./app.js": "7f830d996436535720cf75664bc12ea193bb31683180396b7ad8e78b1ba3b8e8",
  "./auswertung.css": "e2b0f772c18c3b7113778f45b97a3d4ff81a10da7aec446d2854ce195624560a",
  "./auswertung.html": "a8e9e9141c0dcb9171b3a22f5ff4b20561dabfafe090f1e99c229da1436c4d60",
  "./auswertung.js": "f4e262ff5c5918554dfb9c79763b20386d6be60e0e6520578dbd83d5f4d55495",
  "./icon-180.png": "f0cd3ef1a68400a0215375f3c82e3c02f6371babc2eb28e6d58ab137aff1751a",
  "./icon-192.png": "c5a8414da8229af4f76156a79c136150c31f9533359bb6bfeacdc0be0e45f6c6",
  "./icon-512.png": "8d37c0af4798c1a8bb377a9181513168715e4ee97e63611119234bd3b5fd3499",
  "./icon-maskable-512.png": "f952ae1797a87b43b95d228f0f9fc8d7edec264f58222369109196e4f34d521a",
  "./index.html": "74b1a1b041788f91f0f4bb250ef7f40f17934a74b27a720adc764e17abbc11e0",
  "./logic.js": "2f1ebaa0c3622bff142db20ced0fb3841923b6d5618321735d3de9123119ede5",
  "./manifest.webmanifest": "169992e732f4b0090e527840d010668c5225779e0e72ad9cddbe7533741bb673",
  "./mitmachen.html": "32cac264012848379eabcfbf2d8724b4ac5b6d2b80974908ff8e5e1d8533d74c",
  "./qr.js": "eadf6da5324877a1e92f46e14a47ed02b194604340f9b20c962894be7e9c245b"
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
