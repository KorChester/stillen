// Prüft den Offline-Helfer (docs/sw.js) in einer nachgebauten Umgebung: mehrere Fassungen, die sich
// einen Speicher teilen, Wechsel mitten im Laden, gelöschte Speicher, kaputte Lieferung.
// Aufruf: node werkzeuge/test-sw.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const SOURCE = fs.readFileSync(new URL('../docs/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://beispiel.test';
const SCOPE = '/stillen/';
const NAMES = ['index.html', 'auswertung.html', 'mitmachen.html', 'app.css', 'logic.js', 'app.js', 'manifest.webmanifest', 'icon-180.png'];

let passed = 0, failed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

class FakeResponse {
  constructor(body, url) { this.body = Buffer.from(body); this.url = url; this.ok = true; this.status = 200; this.redirected = false; this.type = 'basic'; }
  clone() { return new FakeResponse(this.body, this.url); }
  arrayBuffer() { return Promise.resolve(this.body.buffer.slice(this.body.byteOffset, this.body.byteOffset + this.body.byteLength)); }
  text() { return Promise.resolve(this.body.toString('utf8')); }
}

// Gemeinsame Welt: Netz (was der Server gerade ausliefert) und Speicher (für alle Fassungen derselbe)
function world() {
  const w = { net: new Map(), online: true, stores: new Map(), fetched: [], registration: { installing: null, waiting: null, active: null } };
  w.publish = (tag) => { for (const n of NAMES) w.net.set(SCOPE + n, `${n} der Fassung ${tag}`); };
  const abs = (x) => new URL(typeof x === 'string' ? x : x.url, ORIGIN + SCOPE + 'sw.js').href;
  const strip = (u) => { const x = new URL(u); x.search = ''; return x.href; };
  w.caches = {
    keys: async () => [...w.stores.keys()],
    delete: async (name) => w.stores.delete(name),
    open: async (name) => {
      if (!w.stores.has(name)) w.stores.set(name, new Map());
      const store = w.stores.get(name);
      return {
        match: async (req, opts) => {
          const u = abs(req);
          const hit = store.get(u) || (opts && opts.ignoreSearch ? store.get(strip(u)) : undefined);
          return hit ? hit.clone() : undefined;
        },
        put: async (req, res) => { if (!w.stores.has(name)) w.stores.set(name, store); store.set(strip(abs(req)), res.clone()); }
      };
    }
  };
  w.fetch = async (req) => {
    const u = new URL(abs(req));
    w.fetched.push(u.pathname);
    if (!w.online) throw new TypeError('kein Netz');
    const body = w.net.get(u.pathname.endsWith('/') ? u.pathname + 'index.html' : u.pathname);
    if (body === undefined) { const r = new FakeResponse('nicht gefunden', u.href); r.ok = false; r.status = 404; return r; }
    return new FakeResponse(body, u.href);
  };
  w.cached = (version) => [...(w.stores.get('stillen-' + version) || new Map()).keys()].map((u) => new URL(u).pathname.split('/').pop()).sort();
  return w;
}

// Eine Fassung des Helfers: sw.js mit eigener VERSION und den Prüfsummen dessen, was gerade im Netz liegt
function worker(w, tag) {
  const sums = {};
  for (const n of NAMES) sums['./' + n] = crypto.createHash('sha256').update(w.net.get(SCOPE + n)).digest('hex');
  const code = SOURCE
    .replace(/(var VERSION = ')[^']*(';)/, `$1${tag}$2`)
    .replace(/(var FILES = )\{[\s\S]*?\n\};/, `$1${JSON.stringify(sums)};`);
  const handlers = {};
  const me = { tag, skipped: false, state: 'neu' };
  const self = {
    location: new URL(ORIGIN + SCOPE + 'sw.js'),
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => { me.skipped = true; },
    clients: { claim: async () => {} },
    registration: w.registration,
    crypto: crypto.webcrypto
  };
  class Req { constructor(url, opts) { this.url = new URL(url, self.location).href; this.opts = opts || {}; } }
  vm.runInNewContext(code, { self, caches: w.caches, fetch: w.fetch, Request: Req, URL, Promise, Uint8Array, Object, console });

  me.install = async () => {
    w.registration.installing = me;
    let waited = Promise.resolve();
    try {
      handlers.install({ waitUntil: (p) => { waited = p; } });
      await waited;
    } catch (e) {
      w.registration.installing = null;
      me.state = 'gescheitert';
      throw e;
    }
    w.registration.installing = null;
    w.registration.waiting = me;      // kurzer Moment zwischen „fertig geladen“ und „übernommen“
    me.state = 'wartet';
  };
  me.activate = async () => {
    let waited = Promise.resolve();
    handlers.activate({ waitUntil: (p) => { waited = p; } });
    await waited;
    w.registration.waiting = null;
    w.registration.active = me;
    me.state = 'aktiv';
  };
  me.get = async (path, mode = 'no-cors') => {
    let answer = null;
    handlers.fetch({ request: { method: 'GET', url: ORIGIN + path, mode }, respondWith: (p) => { answer = p; } });
    if (!answer) return null;
    const res = await answer;
    await new Promise((r) => setTimeout(r, 15));   // Ablegen im Speicher läuft nebenher
    return res ? res.text() : null;
  };
  me.open = (path = SCOPE) => me.get(path, 'navigate');
  return me;
}

const page = async (sw) => [await sw.open(), await sw.get(SCOPE + 'app.css'), await sw.get(SCOPE + 'logic.js'), await sw.get(SCOPE + 'app.js')];
const all = (tag) => ['index.html', 'app.css', 'logic.js', 'app.js'].map((n) => `${n} der Fassung ${tag}`);

test('Einrichten legt alle Dateien ab und übernimmt sofort', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A');
  await a.install();
  assert.equal(a.skipped, true);
  assert.deepEqual(w.cached('A'), [...NAMES].sort());
  await a.activate();
  w.fetched.length = 0;
  assert.deepEqual(await page(a), all('A'));
  assert.deepEqual(w.fetched, [], 'alles aus dem Speicher, nichts aus dem Netz');
  assert.equal(await a.open(SCOPE + 'irgendwas'), 'index.html der Fassung A', 'jede Adresse der App zeigt die Seite');
  assert.equal(await a.get('/wehen-app/app.js'), null, 'fremde Apps auf derselben Adresse bleiben unberührt');
  assert.equal(await a.get(SCOPE + 'app.js?v=3'), 'app.js der Fassung A');
});

test('Auswertungsseite: eigene Seite aus dem Speicher, auch ohne Netz und nach einem Update', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A'); await a.install(); await a.activate();
  w.fetched.length = 0;
  assert.equal(await a.open(SCOPE + 'auswertung.html'), 'auswertung.html der Fassung A');
  assert.equal(await a.open(SCOPE + 'auswertung.html?x=1'), 'auswertung.html der Fassung A');
  assert.equal(await a.open(SCOPE + 'mitmachen.html'), 'mitmachen.html der Fassung A');
  assert.equal(await a.open(SCOPE), 'index.html der Fassung A');
  assert.deepEqual(w.fetched, []);
  w.publish('B');
  const b = worker(w, 'B'); await b.install(); await b.activate();
  w.online = false;
  assert.equal(await b.open(SCOPE + 'auswertung.html'), 'auswertung.html der Fassung B');
  assert.deepEqual([...w.stores.keys()], ['stillen-B'], 'auch diese Seite räumt den alten Speicher auf');
  // Speicher weg: kommt geprüft aus dem Netz zurück
  w.stores.clear(); w.online = true;
  assert.equal(await b.open(SCOPE + 'auswertung.html'), 'auswertung.html der Fassung B');
  w.online = false;
  assert.equal(await b.open(SCOPE + 'auswertung.html'), 'auswertung.html der Fassung B');
});

test('Umstieg: Der vorige Speicher kennt die Auswertungsseite noch nicht', async () => {
  const w = world(); w.publish('A'); w.net.delete(SCOPE + 'auswertung.html');
  w.stores.set('stillen-alt', new Map([[ORIGIN + SCOPE + 'index.html', new FakeResponse('alte Seite', ORIGIN + SCOPE + 'index.html')]]));
  w.publish('B');
  const b = worker(w, 'B'); await b.install();
  w.registration.waiting = null;
  await b.activate();
  assert.equal(await b.open(SCOPE + 'auswertung.html'), 'auswertung.html der Fassung B');
});

test('Kaputte Lieferung wird nicht übernommen und hinterlässt nichts', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A');
  w.net.set(SCOPE + 'app.css', 'unterwegs verändert');
  await assert.rejects(a.install(), /passt nicht zur Fassung/);
  assert.equal(a.skipped, false);
  assert.deepEqual([...w.stores.keys()], []);
  w.publish('A');
  const again = worker(w, 'A');
  w.net.delete(SCOPE + 'logic.js');
  await assert.rejects(again.install(), /nicht geladen/);
  assert.deepEqual([...w.stores.keys()], []);
});

test('Update: die offene Seite behält ihre Fassung, die nächste bekommt nur die neue', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A'); await a.install(); await a.activate();
  assert.equal(await a.open(), 'index.html der Fassung A');          // Seite lädt gerade …
  w.publish('B');
  const b = worker(w, 'B'); await b.install(); await b.activate();      // … da übernimmt die neue Fassung
  assert.deepEqual([...w.stores.keys()].sort(), ['stillen-A', 'stillen-B']);
  w.fetched.length = 0;
  assert.equal(await b.get(SCOPE + 'app.css'), 'app.css der Fassung A', 'der Rest der alten Seite kommt weiter aus der alten Fassung');
  assert.equal(await b.get(SCOPE + 'app.js'), 'app.js der Fassung A');
  assert.deepEqual(w.fetched, []);
  assert.deepEqual(await page(b), all('B'), 'beim nächsten Öffnen ist alles neu');
  assert.deepEqual([...w.stores.keys()], ['stillen-B'], 'und der alte Speicher ist aufgeräumt');
});

test('Seite wird genau in der Lücke geöffnet, in der die neue Fassung fertig geladen, aber noch nicht übernommen ist', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A'); await a.install(); await a.activate();
  w.publish('B');
  const b = worker(w, 'B'); await b.install();                         // B wartet einen Moment
  assert.deepEqual(await page(a), all('A'), 'die alte Fassung liefert in sich stimmig aus');
  assert.deepEqual(w.cached('B'), [...NAMES].sort(), 'und rührt den Speicher der neuen nicht an');
  await b.activate();
  assert.equal(await b.get(SCOPE + 'app.js'), 'app.js der Fassung A', 'die eben geöffnete alte Seite bleibt heil');
  w.online = false;
  assert.deepEqual(await page(b), all('B'), 'nächstes Öffnen: neue Fassung, auch ohne Netz');
  assert.deepEqual([...w.stores.keys()], ['stillen-B']);
});

test('Während eine neue Fassung lädt, bekommt die jetzige Seite nichts aus deren Speicher', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A'); await a.install(); await a.activate();
  w.publish('B');
  const b = worker(w, 'B');
  const loading = b.install();
  assert.equal(w.registration.installing, b);
  assert.deepEqual(await page(a), all('A'));
  await loading;
  assert.deepEqual(await page(a), all('A'));
  assert.deepEqual(w.cached('A').length, NAMES.length);
  assert.deepEqual(w.cached('B').length, NAMES.length);
});

test('Alle Speicher gelöscht (andere App auf derselben Adresse): füllt sich geprüft wieder', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A'); await a.install(); await a.activate();
  w.stores.clear();
  assert.deepEqual(await page(a), all('A'), 'kommt aus dem Netz');
  assert.deepEqual(w.cached('A'), ['app.css', 'app.js', 'index.html', 'logic.js']);
  w.online = false;
  assert.deepEqual(await page(a), all('A'), 'danach wieder ohne Netz');

  // Inzwischen liegt schon eine neuere Fassung auf dem Server: sie wird gezeigt, aber nicht unter falschem Namen abgelegt
  w.online = true;
  w.stores.clear();
  w.publish('B');
  assert.deepEqual(await page(a), all('B'));
  assert.deepEqual(w.cached('A'), [], 'nichts Ungeprüftes im Speicher der alten Fassung');
  const b = worker(w, 'B'); await b.install(); await b.activate();
  w.online = false;
  assert.deepEqual(await page(b), all('B'));
});

test('Eigener Speicher fehlt, eine vorige Fassung ist noch da: lieber die zeigen als nichts', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A'); await a.install(); await a.activate();
  w.publish('B');
  const b = worker(w, 'B'); await b.install(); await b.activate();
  w.stores.delete('stillen-B');
  w.online = false;
  assert.deepEqual(await page(b), all('A'), 'alte, aber vollständige Fassung statt Fehlerseite');
  assert.deepEqual([...w.stores.keys()].filter((k) => w.stores.get(k).size), ['stillen-A'], 'und sie wird nicht gelöscht');
});

test('Ohne Netz und ohne Speicher: Fehler statt halber Seite', async () => {
  const w = world(); w.publish('A');
  const a = worker(w, 'A'); await a.install(); await a.activate();
  w.stores.clear();
  w.online = false;
  await assert.rejects(a.open());
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; } catch (e) { failed++; console.log('FEHLER:', name, '\n   ', String(e.message).split('\n').slice(0, 12).join('\n    ')); }
}
console.log(`${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
