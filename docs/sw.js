/* Stillen – Offline-Helfer. Speichert nur die App-Dateien, nie die Einträge.
   VERSION und FILES setzt werkzeuge/version.mjs (läuft in aktualisieren.sh). */
'use strict';

var VERSION = '1.3.7-2916f4d7';
var CACHE = 'stillen-' + VERSION;
// Datei → Prüfsumme (SHA-256). Eine neue Fassung wird nur übernommen, wenn jede Datei genau so ankommt.
// So landet nie eine Mischung aus alten und neuen Dateien im Offline-Speicher.
var FILES = {
  "./abgleich.js": "712e4463d62c6de52f874a1c951dcb36ccaa83659181f7fc6cbad2b2ddb1487d",
  "./anleitung.js": "c6c78cf16c3a540863e4b01ffe9b75a03841af292d1e579176e5e1ee6ca0edc5",
  "./app.css": "fc5e1df12927cc508525316b46f1aa6a181f67429d07bcb40db7e5632e8f806e",
  "./app.js": "01602c3eb4f902f25da7be669aaf9e05d1bb8eb9b3d2db05af684b2be6b4e85f",
  "./auswertung.css": "ac25cec8a0a9c99f13e627a05bb5d6a11221977f73ecb7a02bf5dec782252b3f",
  "./auswertung.html": "ee3d57dc15e08156d73168174788cfe2808b73ce774f0d2a4013fed3b8326fc4",
  "./auswertung.js": "bd0790f50246caa466cfa7125ea673305ae89bc731d75c8f84eba4154b63a4dc",
  "./icon-180.png": "f0cd3ef1a68400a0215375f3c82e3c02f6371babc2eb28e6d58ab137aff1751a",
  "./icon-192.png": "c5a8414da8229af4f76156a79c136150c31f9533359bb6bfeacdc0be0e45f6c6",
  "./icon-512.png": "8d37c0af4798c1a8bb377a9181513168715e4ee97e63611119234bd3b5fd3499",
  "./icon-maskable-512.png": "f952ae1797a87b43b95d228f0f9fc8d7edec264f58222369109196e4f34d521a",
  "./index.html": "c167ef0b72d22686d05064c4aac64a48db329a24d77fc537ebfd86d2a95d640b",
  "./logic.js": "8c8a92df68fdb4ce6fdb6d3a0255df4f54dea35a0c613789bb598d1df0da1b42",
  "./manifest.webmanifest": "169992e732f4b0090e527840d010668c5225779e0e72ad9cddbe7533741bb673",
  "./mitmachen.html": "cb6e078ef0f4c66bc4abae1d2d980ca388a472f2c83abfac44aa474dd0fbeeca",
  "./qr.js": "5d70c92689117062c648bb25af5468ad4662e639450f0be8a2f0235bd6caa542"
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
