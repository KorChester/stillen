// Prüft das gemeinsame Tagebuch: mehrere simulierte Handys, ein echter Server (server/server.mjs) mit Datenbank im Speicher.
// Aufruf: TZ=Europe/Berlin node werkzeuge/test-abgleich.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore, createServer, loadSecret, restore, showCode, normCode } from '../server/server.mjs';

for (const f of ['logic.js', 'abgleich.js']) vm.runInThisContext(fs.readFileSync(new URL('../docs/' + f, import.meta.url), 'utf8'), { filename: f });
const L = globalThis.StillenLogic, G = globalThis.StillenAbgleich;
// Stillzeiten und die Stilluhr trägt nur noch 1.3.9 ein. Solche Handys dürfen weiter mitmachen, deshalb kommt für sie der
// echte Code von damals dran (Alt). Gespeichert und abgeglichen wird alles mit dem heutigen Code.
vm.runInThisContext(execFileSync('git', ['-C', fileURLToPath(new URL('..', import.meta.url)), 'show', 'b327f9d:docs/logic.js'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }), { filename: 'logic-1.3.9.js' });
const Alt = globalThis.StillenLogic;
globalThis.StillenLogic = L;
assert.match(Alt.BUILD, /^1\.3\.9-/);
const MIN = 60000, HOUR = 60 * MIN;
const t = (s) => new Date(s).getTime();

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.log('FEHLER:', name, '\n   ', String(e.stack).split('\n').slice(0, 14).join('\n    ')); }
}

class Mem {
  constructor() { this.m = new Map(); this.fail = ''; this.limit = Infinity; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  size(without) { let n = 0; for (const [k, v] of this.m) if (k !== without) n += k.length + v.length; return n; }
  setItem(k, v) {
    if ((this.fail && k === this.fail) || this.size(k) + k.length + String(v).length > this.limit) throw new Error('voll');
    this.m.set(k, String(v));
  }
  removeItem(k) { this.m.delete(k); }
}

// Server ohne Netz dazwischen – damit tausende Abläufe schnell gehen
function link(store) {
  const net = { mode: 'an', hook: null, calls: 0 };
  net.fetch = async (url, opts) => {
    net.calls++;
    if (net.mode === 'aus' || (net.mode instanceof Function && net.mode() === 'hin')) throw new TypeError('kein Netz');
    const u = new URL(url);
    const code = opts.headers.Authorization.slice(7);
    const f = store.find(code);
    const reply = (status, body) => ({ status, ok: status === 200, json: async () => JSON.parse(JSON.stringify(body)) });
    if (!f) return reply(401, {});
    let res;
    if (u.pathname === '/abgleich') {
      if (!f.write) return reply(403, {});
      res = reply(200, { ...store.sync(f.nr, JSON.parse(opts.body), net.now()), ansehen: f.read, familie: f.mark, namen: store.names(f.nr) });
    } else res = reply(200, { ...store.since(f.nr, Number(u.searchParams.get('ab'))), schreiben: f.write, ansehen: f.read, familie: f.mark });
    if (net.hook) await net.hook();
    if (net.lost && net.lost()) throw new TypeError('Antwort verloren');
    return res;
  };
  return net;
}

class Phone {
  constructor(name, net, clock) { this.name = name; this.net = net; this.clock = clock; this.s = new Mem(); this.skew = 0; }
  now() { return this.clock.t + this.skew; }
  env() { return { storage: this.s, server: 'http://probe', fetch: (u, o) => { this.net.now = () => this.clock.t; return this.net.fetch(u, o); }, now: () => this.now() }; }
  // wie onJoin() in app.js: Ist es dieselbe Familie wie bisher, geht es mit dem alten Merkzettel weiter
  async join(code) {
    const c = normCode(code), r = await G.check(this.env(), c), known = G.load(this.s, true);
    const same = known && (known.code === c || (known.familie && known.familie === r.family));
    G.store(this.s, same ? G.rejoin(known, c, this.name) : G.blank(c, this.name));
    return this.sync();
  }
  sync() { return G.sync(this.env()); }
  get db() { return L.load(this.s).db; }
  // genau wie mutate() in app.js: erst der Merkzettel, dann der Eintrag
  do(fn) {
    const before = L.load(this.s).db, next = L.load(this.s).db;
    const r = fn(next);
    if (!r) return r;
    const st = G.load(this.s, true);
    if (st) { G.note(st, before, next, this.now()); G.store(this.s, st); }
    L.save(this.s, next);
    return r;
  }
  start() { return this.do((d) => Alt.startRunning(d, this.now())); }
  // „Fertig“; liefert den Eintrag und das, was „Rückgängig“ täte
  stop() {
    let before = null;
    const e = this.do((d) => { before = d.running; return Alt.stopRunning(d, this.now()); });
    // „Rückgängig“ und Löschen gelten nur, solange der Eintrag noch so dasteht (wie unchanged() in app.js)
    const mine = (d) => { const x = Alt.getEntry(d, e.id); return !!x && x.start === e.start && x.end === e.end && x.side === e.side; };
    if (e) e.undo = () => this.do((d) => { if (d.running || !mine(d)) return false; Alt.deleteEntry(d, e.id); return Alt.restoreRunning(d, before); });
    if (e) e.drop = () => this.do((d) => mine(d) && !!Alt.deleteEntry(d, e.id));
    return e;
  }
  feed(start, end, side = 'L') { return this.do((d) => Alt.addEntry(d, { start: t(start), end: t(end), side })); }
  diaper(time, kind = 'N') { return this.do((d) => L.addDiaper(d, { time: t(time), kind })); }
  bottle(time, ml = 60) { return this.do((d) => L.addBottle(d, { time: t(time), ml })); }
  view() { const d = this.db; return { e: d.entries, w: d.diapers, p: d.bottles, r: d.running }; }
}
const same = (a, b, msg) => assert.deepEqual(a.view(), b.view(), msg);

function setup(...names) {
  const store = openStore(':memory:');
  const fam = store.addFamily('Probe');
  const clock = { t: t('2026-12-21T12:00:00') };
  const net = link(store);
  net.now = () => clock.t;
  const phones = names.map((n) => new Phone(n, net, clock));
  return { store, fam, clock, net, phones };
}

await test('Codes: lang genug, Tippfehler werden verziehen, Ansehen führt nicht zum Mitmachen', async () => {
  const store = openStore(':memory:');
  const seen = new Set();
  for (let i = 0; i < 300; i++) {
    const f = store.addFamily('x');
    assert.match(showCode(f.code), /^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.equal(normCode(f.code), f.code);
    assert.equal(G.showCode(f.code), showCode(f.code));
    assert.equal(G.normCode(' ' + showCode(f.code).toLowerCase() + ' '), f.code);
    assert.deepEqual([store.find(f.code).write, store.find(f.read).write], [true, false]);
    assert.equal(store.find(f.code).read, f.read, 'wer mitmacht, bekommt den Ansehen-Code für den QR-Code');
    assert.equal(store.find(f.read).read, '', 'wer nur ansieht, erfährt nichts weiter');
    seen.add(f.code).add(f.read);
  }
  assert.equal(seen.size, 600, 'alle verschieden');
  // jede Stelle nutzt den ganzen Zeichenvorrat (16 × 5 Bit = 80 Bit)
  for (let k = 0; k < 16; k++) assert.ok(new Set([...seen].map((c) => c[k])).size >= 28, 'Stelle ' + k);
  assert.equal(G.normCode('OIL0-1234-5678-9ABC'), '0110123456789ABC');
  for (const bad of ['', null, undefined, 'ABC', 'ABCD-1234-EFGH', '1234-5678-90AU-0000', '12345678901234567']) assert.equal(G.normCode(bad), '');
  assert.equal(store.find('0000-0000-0000-0000'), null);
});

await test('Datenbank allein genügt nicht: ohne den Schlüssel des Servers gilt kein Code', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-server-'));
  try {
    const key = path.join(dir, 'schluessel'), secret = loadSecret(key);
    assert.equal(secret.length, 32);
    assert.equal(fs.statSync(key).mode & 0o777, 0o600, 'nur für den Dienst lesbar');
    assert.deepEqual(loadSecret(key), secret, 'bleibt derselbe');
    assert.deepEqual(fs.readdirSync(dir), ['schluessel'], 'keine Reste');
    const file = path.join(dir, 'x.sqlite');
    let store = openStore(file, secret);
    const f = store.addFamily('Probe');
    const dump = JSON.stringify(store.db.prepare('SELECT * FROM familie').all());
    for (const c of [f.code, f.read, showCode(f.code), secret.toString('hex')]) assert.equal(dump.includes(c), false, 'nichts davon steht in der Datenbank');
    store.close();
    store = openStore(file, loadSecret(key));
    assert.equal(store.find(f.code).read, f.read, 'nach einem Neustart gelten die Codes weiter');
    store.close();
    store = openStore(file);   // fremder Schlüssel
    assert.deepEqual([store.find(f.code), store.find(f.read)], [null, null]);
    store.close();
    fs.writeFileSync(key, 'kaputt');
    assert.throws(() => loadSecret(key), /beschädigt/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await test('Vorhandene Einträge wandern beim Verbinden mit – das zweite Handy sieht alles', async () => {
  const { fam, phones: [mama, oma], clock } = setup('Mama', 'Oma');
  // Mama hat schon mit Fassung 1.2 eingetragen (ohne Familie)
  mama.feed('2026-12-20T08:00', '2026-12-20T08:20');
  mama.diaper('2026-12-20T09:00', 'NS');
  mama.bottle('2026-12-21T10:00', 90);
  mama.do((d) => Alt.startRunning(d, clock.t));
  const before = mama.view();
  assert.deepEqual(await mama.join(fam.code), { ok: true, changed: false, error: '' });
  assert.equal(G.load(mama.s).ansehen, fam.read, 'der Code für die Auswertung kommt mit');
  assert.deepEqual(mama.view(), before, 'auf dem eigenen Handy ändert sich nichts');
  assert.equal((await oma.join(fam.code)).changed, true);
  same(mama, oma, 'Oma sieht genau dasselbe, auch die laufende Uhr');
  assert.equal(G.load(oma.s).stand[before.p[0].id][2], 'Mama', 'man sieht, wer es eingetragen hat');
  // nichts zu tun: kein Hin und Her
  const n = mama.net.calls;
  await mama.sync();
  assert.equal(mama.net.calls, n + 1, 'eine Anfrage, eine Runde');
});

await test('1.3.9 und 2.0 in einer Familie: Stillzeiten und Uhr bleiben überall stehen, auch wenn 2.0 sie nur noch aufbewahrt', async () => {
  const { fam, store, phones: [alt, neu], clock } = setup('Oma', 'Mama');
  // Das alte Handy führt sein eigenes Tagebuch, das neue auch – beide verbinden sich
  alt.feed('2026-12-20T08:00', '2026-12-20T08:20'); alt.bottle('2026-12-20T10:00', 40);
  neu.feed('2026-12-19T08:00', '2026-12-19T08:20', 'R'); neu.bottle('2026-12-21T09:00', 80); neu.diaper('2026-12-21T09:10');
  await neu.join(fam.code); await alt.join(fam.code); await neu.sync();
  same(alt, neu);
  assert.deepEqual([neu.view().e.length, neu.view().p.length, neu.view().w.length], [2, 2, 1]);
  // Das alte startet die Uhr; das neue trägt derweil ohne Netz ein, ändert und löscht
  alt.start(); await alt.sync();
  const run = alt.view().r;
  neu.net.mode = 'aus';
  clock.t += 5 * MIN;
  const p = neu.bottle('2026-12-21T11:50', 90);
  neu.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 95 }));
  neu.do((d) => L.deleteDiaper(d, d.diapers[0].id));
  await neu.sync();
  neu.net.mode = 'an';
  await neu.sync(); await alt.sync();
  same(alt, neu);
  assert.deepEqual(neu.view().r, run, 'die Uhr des alten Handys läuft weiter');
  clock.t += 10 * MIN;
  const e = alt.stop(); await alt.sync(); await neu.sync();
  assert.deepEqual([neu.view().r, neu.view().e.length, neu.view().e[0].id], [null, 3, e.id], 'die Stillzeit liegt auch auf dem neuen');
  // Das neue verliert seinen Speicher und holt alles zurück, auch die Stillzeiten
  neu.s.removeItem(L.KEY); neu.s.removeItem(L.KEY_PREV);
  await neu.sync();
  same(alt, neu);
  assert.deepEqual([neu.view().e.length, neu.view().p.length, neu.view().w.length, store.since(fam.nr, 0).eintraege.filter((x) => x.art === 'S').length], [3, 3, 0, 3]);
});

await test('Eintragen, ändern, löschen und zurücknehmen kommt überall an', async () => {
  const { fam, phones: [a, b], clock } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  const p = b.bottle('2026-12-21T11:00', 60);
  await b.sync(); await a.sync();
  same(a, b);
  assert.equal(a.db.bottles[0].ml, 60);
  // Mama ändert Omas Eintrag
  clock.t += MIN;
  a.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 80 }));
  await a.sync(); await b.sync();
  same(a, b);
  assert.equal(b.db.bottles[0].ml, 80);
  assert.equal(G.load(a.s).stand[p.id][2], 'Oma', 'bleibt Omas Eintrag');
  // löschen
  a.do((d) => L.deleteBottle(d, p.id));
  await a.sync(); await b.sync();
  same(a, b);
  assert.equal(b.db.bottles.length, 0);
  // zurücknehmen, nachdem das Löschen schon überall war
  clock.t += 3000;
  a.do((d) => L.addBottle(d, { ...p, ml: 80 }));
  await a.sync(); await b.sync();
  same(a, b);
  assert.deepEqual(b.db.bottles.map((x) => [x.id, x.ml]), [[p.id, 80]]);
  // löschen und zurücknehmen, bevor abgeglichen wurde: für andere ist nie etwas passiert
  a.do((d) => L.deleteBottle(d, p.id));
  a.do((d) => L.addBottle(d, { ...p, ml: 80 }));
  await a.sync(); await b.sync();
  same(a, b);
  assert.equal(b.db.bottles.length, 1);
  assert.deepEqual([G.load(a.s).weg, G.load(a.s).zeit], [{}, {}]);
});

await test('Ohne Netz eintragen und später nachholen', async () => {
  const { fam, net, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  net.mode = 'aus';
  a.feed('2026-12-21T08:00', '2026-12-21T08:20');
  b.diaper('2026-12-21T08:30', 'S');
  assert.deepEqual(await a.sync(), { ok: false, changed: false, error: 'offline' });
  assert.equal(a.db.entries.length, 1, 'auf dem Handy ist es sofort da');
  net.mode = 'an';
  await a.sync(); await b.sync(); await a.sync();
  same(a, b);
  assert.deepEqual([a.db.entries.length, a.db.diapers.length], [1, 1]);
});

await test('Antwort geht unterwegs verloren: nichts doppelt, nichts weg', async () => {
  const { fam, net, store, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  a.bottle('2026-12-21T08:00', 70);
  net.lost = () => true;                      // Server hat es bekommen, das Handy erfährt es nicht
  assert.equal((await a.sync()).ok, false);
  net.lost = null;
  await a.sync(); await b.sync();
  same(a, b);
  assert.equal(b.db.bottles.length, 1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM verlauf').get().n, 1, 'kein zweites Mal gespeichert');
});

await test('Laufende Uhr: Oma sieht sie, beide tippen auf „Fertig“ – ein Eintrag', async () => {
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  a.do((d) => Alt.startRunning(d, clock.t));
  await a.sync(); await b.sync();
  assert.equal(b.db.running.start, a.db.running.start);
  clock.t += 5 * MIN;
  a.do((d) => Alt.toggleRunningSide(d, 'R'));
  await a.sync(); await b.sync();
  assert.equal(b.db.running.side, 'R');
  clock.t += 10 * MIN;
  a.do((d) => Alt.stopRunning(d, clock.t));
  clock.t += 2000;
  b.do((d) => Alt.stopRunning(d, clock.t));     // noch nicht abgeglichen
  await a.sync(); await b.sync(); await a.sync();
  same(a, b);
  assert.equal(a.db.running, null);
  assert.equal(a.db.entries.length, 1, 'aus einer Uhr wird ein Eintrag');
  assert.equal(a.db.entries[0].side, 'R');
  // Rückgängig nach „Fertig“: Uhr läuft bei beiden weiter
  const e = a.db.entries[0];
  clock.t += 1000;
  a.do((d) => { Alt.deleteEntry(d, e.id); return Alt.restoreRunning(d, { start: e.start, side: e.side }); });
  await a.sync(); await b.sync();
  same(a, b);
  assert.deepEqual([b.db.entries.length, b.db.running.start], [0, e.start]);
  clock.t += MIN;
  a.do((d) => Alt.stopRunning(d, clock.t));
  await a.sync(); await b.sync();
  same(a, b);
  assert.equal(b.db.entries.length, 1);
});

await test('Beide ändern denselben Eintrag: die spätere Änderung gilt, auch wenn sie zuerst ankommt', async () => {
  for (const order of ['ab', 'ba']) {
    const { fam, clock, phones: [a, b] } = setup('Mama', 'Oma');
    await a.join(fam.code);
    const p = a.bottle('2026-12-21T08:00', 60);
    await a.sync(); await b.join(fam.code);
    clock.t += MIN;
    a.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 70 }));
    clock.t += MIN;
    b.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 90 }));   // später
    if (order === 'ab') { await a.sync(); await b.sync(); await a.sync(); } else { await b.sync(); await a.sync(); await b.sync(); }
    same(a, b, order);
    assert.equal(a.db.bottles[0].ml, 90, order);
  }
  // löschen gegen ändern: auch da zählt das Spätere
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code);
  const p = a.bottle('2026-12-21T08:00', 60);
  await a.sync(); await b.join(fam.code);
  clock.t += MIN; a.do((d) => L.deleteBottle(d, p.id));
  clock.t += MIN; b.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 90 }));
  await a.sync(); await b.sync(); await a.sync();
  same(a, b);
  assert.equal(a.db.bottles.length, 1, 'die spätere Änderung holt ihn zurück');
});

await test('Während der Anfrage weiter eingetragen: nichts geht verloren', async () => {
  const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  const p = a.bottle('2026-12-21T08:00', 60);
  const q = a.diaper('2026-12-21T08:05', 'N');
  let once = true;
  net.hook = async () => {
    if (!once) return;
    once = false;
    clock.t += 1000;
    a.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 120 }));
    a.do((d) => L.deleteDiaper(d, q.id));
    a.bottle('2026-12-21T09:00', 30);
  };
  assert.equal((await a.sync()).ok, true);
  assert.deepEqual([a.db.bottles.map((x) => x.ml), a.db.diapers.length], [[30, 120], 0]);
  await b.sync();
  same(a, b);
});

await test('Löschen wird genau beim Senden zurückgenommen: der Eintrag bleibt überall', async () => {
  const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code);
  const p = a.bottle('2026-12-21T08:00', 60);
  await a.sync(); await b.join(fam.code);
  clock.t += MIN;
  a.do((d) => L.deleteBottle(d, p.id));
  let once = true;
  net.hook = async () => { if (once) { once = false; clock.t += 500; a.do((d) => L.addBottle(d, p)); } };
  await a.sync();
  net.hook = null;
  await b.sync(); await a.sync();
  same(a, b);
  assert.equal(b.db.bottles.length, 1);
});

await test('Speicher eines Handys weg oder kaputt: es holt alles zurück und löscht nichts bei den anderen', async () => {
  const { fam, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code);
  for (let i = 0; i < 5; i++) { a.bottle(`2026-12-21T0${i}:00`, 60 + i); a.diaper(`2026-12-21T0${i}:30`); }
  await a.sync(); await b.join(fam.code);
  // nur die Einträge sind weg, der Merkzettel ist noch da
  a.s.removeItem(L.KEY); a.s.removeItem(L.KEY_PREV);
  assert.equal(a.db.bottles.length, 0);
  assert.equal((await a.sync()).changed, true);
  same(a, b, 'alles wieder da');
  assert.equal(b.db.bottles.length, 5);
  // Merkzettel kaputt: wie nicht verbunden, die Einträge bleiben
  a.s.setItem(G.KEY, '{kaputt');
  assert.equal(G.load(a.s), null);
  assert.equal((await a.sync()).error, 'aus');
  assert.equal(a.db.bottles.length, 5);
  await a.join(fam.code); await b.sync();
  same(a, b);
  assert.equal(b.db.bottles.length, 5, 'noch einmal verbinden macht nichts doppelt');
});

await test('Sicherung des Servers zurückgespielt: Handys bringen den neueren Stand wieder ein', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-server-'));
  try {
    const file = path.join(dir, 'a.sqlite'), secret = loadSecret(path.join(dir, 'schluessel'));
    let store = openStore(file, secret);
    const fam = store.addFamily('Probe');
    const clock = { t: t('2026-12-21T12:00:00') };
    let net = link(store);
    const a = new Phone('Mama', net, clock), b = new Phone('Oma', net, clock);
    await a.join(fam.code);
    const p = a.bottle('2026-12-21T08:00', 60);
    await a.sync(); await b.join(fam.code);
    const saved = store.backup(path.join(dir, 'sicherung'));
    clock.t += HOUR;
    a.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 100 }));
    a.feed('2026-12-21T09:00', '2026-12-21T09:20');
    await a.sync(); await b.sync();
    store.close();
    // Zurück auf die Sicherung
    fs.copyFileSync(path.join(dir, 'sicherung', saved), path.join(dir, 'b.sqlite'));
    store = openStore(path.join(dir, 'b.sqlite'), secret);
    store.renewEpoch();
    assert.equal(store.families()[0].eintraege, 1, 'die Sicherung ist älter');
    net = link(store); a.net = net; b.net = net;
    assert.equal((await a.sync()).ok, true);
    assert.equal((await b.sync()).ok, true);
    same(a, b);
    assert.deepEqual([a.db.bottles[0].ml, a.db.entries.length, store.families()[0].eintraege], [100, 1, 2]);
    store.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await test('Sicherungen des Servers: vollständig, höchstens so viele wie gewünscht', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-server-'));
  try {
    const secret = loadSecret(path.join(dir, 'schluessel'));
    const store = openStore(path.join(dir, 'x.sqlite'), secret);
    const f = store.addFamily('Probe');
    store.sync(f.nr, { name: 'Mama', aenderungen: [{ id: 'a', art: 'P', daten: { time: t('2026-12-21T08:00'), ml: 60 }, basis: 0, zeit: 1 }] });
    const out = path.join(dir, 's');
    fs.mkdirSync(out);
    for (let i = 1; i <= 20; i++) fs.writeFileSync(path.join(out, `stillen-2026-11-${String(i).padStart(2, '0')}.sqlite`), 'alt');
    fs.writeFileSync(path.join(out, 'andere-datei.txt'), 'bleibt');
    const name = store.backup(out, 14);
    store.backup(out, 14);
    const left = fs.readdirSync(out).filter((n) => n.endsWith('.sqlite'));
    assert.equal(left.length, 14);
    assert.ok(left.includes(name) && fs.existsSync(path.join(out, 'andere-datei.txt')));
    const copy = openStore(path.join(out, name), secret);
    assert.equal(copy.families()[0].eintraege, 1);
    assert.equal(copy.find(f.code).write, true);
    copy.close(); store.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await test('Fremde Familien sehen einander nicht, Ungültiges wird abgelehnt ohne Endlosschleife', async () => {
  const { store, fam, net, phones: [a, b] } = setup('Mama', 'Fremd');
  const other = store.addFamily('Andere');
  await a.join(fam.code); await b.join(other.code);
  const p = a.bottle('2026-12-21T08:00', 60);
  await a.sync(); await b.sync();
  assert.equal(b.db.bottles.length, 0);
  // gleiche Kennung in einer anderen Familie: getrennte Einträge
  b.do((d) => L.addBottle(d, { id: p.id, time: p.time, ml: 200 }));
  await b.sync(); await a.sync();
  assert.deepEqual([a.db.bottles[0].ml, b.db.bottles[0].ml], [60, 200]);
  const f = store.find(fam.code).nr;
  const bad = [null, 5, {}, { id: 'x' }, { id: 'x', art: 'Q', daten: {} }, { id: 'x', art: 'P', daten: { time: 1, ml: 5 } }, { id: 'x', art: 'P', daten: { time: t('2026-12-21T08:00'), ml: 5000 } },
    { id: '<böse>', art: 'P', daten: { time: t('2026-12-21T08:00'), ml: 50 } }, { id: '_uhr', art: 'P', daten: { time: t('2026-12-21T08:00'), ml: 50 } }, { id: 'y', art: 'U', daten: { start: t('2026-12-21T08:00'), side: '' } },
    { id: p.id, art: 'W', daten: { time: p.time, kind: 'N' } }];
  const r = store.sync(f, { aenderungen: bad });
  assert.equal(store.families()[0].eintraege, 1, 'nichts davon gespeichert');
  assert.ok(r.abgelehnt.length >= 8);
  // Lehnt der Server etwas ab, hört das Handy nach einem Versuch auf und behält den Eintrag
  const real = net.fetch;
  a.bottle('2026-12-21T09:00', 61);
  net.fetch = async (u, o) => {
    const x = JSON.parse(o.body);
    const res = await (await real(u, { ...o, body: JSON.stringify({ ...x, aenderungen: [] }) })).json();
    return { status: 200, ok: true, json: async () => ({ ...res, abgelehnt: x.aenderungen.map((c) => c.id) }) };
  };
  const n = net.calls;
  assert.equal((await a.sync()).ok, true);
  assert.ok(net.calls - n <= 2, 'keine Endlosschleife');
  assert.equal(a.db.bottles.length, 2);
});

await test('Handy-Uhr geht falsch: eine Änderung „aus der Zukunft“ blockiert spätere nicht', async () => {
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code);
  const p = a.bottle('2026-12-21T08:00', 60);
  await a.sync(); await b.join(fam.code);
  b.skew = 3 * 24 * HOUR;
  b.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 70 }));
  await b.sync(); await a.sync();
  assert.equal(a.db.bottles[0].ml, 70);
  clock.t += MIN;
  a.do((d) => L.updateBottle(d, p.id, { time: p.time, ml: 80 }));
  await a.sync(); await b.sync();
  same(a, b);
  assert.equal(b.db.bottles[0].ml, 80);
});

await test('Voller Speicher: Fehler wird gemeldet, nichts geht kaputt, danach geht es weiter', async () => {
  const { fam, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  b.bottle('2026-12-21T08:00', 60); await b.sync();
  a.s.fail = L.KEY;
  assert.equal((await a.sync()).error, 'speicher');
  a.s.fail = G.KEY;
  assert.equal((await a.sync()).error, 'speicher');
  a.s.fail = '';
  assert.equal((await a.sync()).ok, true);
  same(a, b);
});

await test('Speicher wird knapp: Zuerst weicht die Kopie, eingetragen und abgeglichen wird weiter', async () => {
  const { fam, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  for (let i = 0; i < 40; i++) a.do((d) => L.addBottle(d, { time: t('2026-12-20T08:00') + i * MIN, ml: 60 }));
  await a.sync();
  assert.ok(a.s.getItem(L.KEY_PREV), 'eine Kopie gibt es');
  a.s.limit = a.s.size() + 10;
  a.bottle('2026-12-21T07:00', 90);
  assert.equal((await a.sync()).ok, true);
  await b.sync(); same(a, b);
  assert.equal(b.db.bottles.length, 41);
  // Auch ohne Kopie kein Platz mehr: Dann bleibt alles, wie es war
  a.s.removeItem(L.KEY_PREV);
  a.s.limit = a.s.size() + 10;
  const was = a.view();
  assert.throws(() => a.bottle('2026-12-21T07:30', 95));
  assert.deepEqual(a.view(), was);
  a.s.limit = Infinity;
  assert.equal((await a.sync()).ok, true);
  await b.sync(); same(a, b);
  assert.equal(b.db.bottles.length, 41);
});

await test('Sehr viele Einträge auf einmal (ein Jahr) gehen in Stücken', async () => {
  const { fam, phones: [a, b] } = setup('Mama', 'Oma');
  a.do((d) => {
    for (let i = 0; i < 2600; i++) {
      const s = t('2026-12-21T08:00') - i * 3 * HOUR;
      d.entries.push({ id: 'e' + i, start: s, end: s + 20 * MIN, side: 'L' });
      d.diapers.push({ id: 'w' + i, time: s + MIN, kind: 'N' });
      if (i % 3 === 0) d.bottles.push({ id: 'p' + i, time: s + 2 * MIN, ml: 60 });
    }
    return true;
  });
  const started = Date.now();
  assert.equal((await a.join(fam.code)).ok, true);
  assert.equal((await b.join(fam.code)).ok, true);
  same(a, b);
  assert.equal(b.db.entries.length, 2600);
  assert.ok(Date.now() - started < 8000, 'dauert ' + (Date.now() - started) + ' ms');
  const size = [...a.s.m.values()].reduce((n, v) => n + v.length, 0);
  assert.ok(size < 2.0e6, 'Speicher auf dem Handy: ' + size);
});

await test('Antwort verloren, danach „Rückgängig“: gilt überall, was auf dem Handy steht', async () => {
  for (const during of [false, true]) {
    const lose = async (net, clock, p, undo) => {   // Abgleich, dessen Antwort nie ankommt; „Rückgängig“ währenddessen oder danach
      net.lost = () => true;
      if (during) { let once = true; net.hook = async () => { if (once) { once = false; clock.t += 3000; undo(); } }; }
      assert.equal((await p.sync()).ok, false);
      net.lost = null; net.hook = null;
      if (!during) { clock.t += 3000; undo(); }
    };
    // löschen
    const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Oma');
    await a.join(fam.code); await b.join(fam.code);
    const x = a.bottle('2026-12-21T08:00', 60);
    await a.sync(); await b.sync(); clock.t += MIN;
    a.do((d) => L.deleteBottle(d, x.id));
    await lose(net, clock, a, () => a.do((d) => L.addBottle(d, x)));
    await a.sync(); await b.sync(); same(a, b);
    assert.deepEqual(b.db.bottles, [x], 'gelöscht und zurückgenommen: ist da');
    // Menge ändern
    clock.t += MIN;
    a.do((d) => L.updateBottle(d, x.id, { time: x.time, ml: 90 }));
    await lose(net, clock, a, () => a.do((d) => L.updateBottle(d, x.id, { time: x.time, ml: 60 })));
    await a.sync(); await b.sync(); same(a, b);
    assert.equal(b.db.bottles[0].ml, 60, 'geändert und zurückgenommen: alte Menge');
    // „Fertig“
    a.start(); await a.sync(); await b.sync(); clock.t += 10 * MIN;
    const run = a.db.running, e = a.stop();
    await lose(net, clock, a, () => e.undo());
    await a.sync(); await b.sync(); same(a, b);
    assert.deepEqual([b.db.running, b.db.entries.length], [run, 0], '„Fertig“ zurückgenommen: die Uhr läuft weiter');
    clock.t += MIN; assert.ok(b.stop()); await b.sync(); await a.sync(); same(a, b);
    assert.deepEqual([a.db.running, a.db.entries.length], [null, 1]);
    // „Verwerfen“
    a.start(); await a.sync(); await b.sync(); clock.t += MIN;
    const run2 = a.db.running;
    a.do((d) => Alt.discardRunning(d));
    await lose(net, clock, a, () => a.do((d) => Alt.restoreRunning(d, run2)));
    await a.sync(); await b.sync(); same(a, b);
    assert.deepEqual(b.db.running, run2, '„Verwerfen“ zurückgenommen: die Uhr läuft weiter');
  }
});

await test('Uhr: Verbinden mitten im Stillen; eine fremde, längst beendete Uhr beendet die eigene nicht', async () => {
  // Papa hat das Tagebuch schon ausprobiert, Mama verbindet sich beim Stillen
  const { fam, clock, phones: [mama, papa] } = setup('Mama', 'Papa');
  await papa.join(fam.code); papa.start(); await papa.sync(); clock.t += MIN; papa.do((d) => Alt.discardRunning(d)); await papa.sync();
  clock.t += 3 * HOUR;
  mama.start(); mama.do((d) => Alt.toggleRunningSide(d, 'L')); clock.t += 12 * MIN;
  const run = mama.db.running;
  await mama.join(fam.code); await papa.sync();
  assert.deepEqual([mama.db.running, papa.db.running], [run, run]);
  // Mama startet ohne Netz, Papa startet und verwirft inzwischen eine andere Uhr
  clock.t += 5 * MIN; mama.stop(); await mama.sync(); await papa.sync();
  clock.t += 3 * HOUR;
  mama.start(); const own = mama.db.running;
  clock.t += MIN; papa.start(); await papa.sync(); clock.t += MIN; papa.do((d) => Alt.discardRunning(d)); await papa.sync();
  await mama.sync(); await papa.sync();
  assert.deepEqual([mama.db.running, papa.db.running], [own, own]);
});

await test('Uhr: Wer nicht weiß, dass schon jemand „Fertig“ getippt hat, ändert nichts mehr daran', async () => {
  const { fam, clock, phones: [a, b, c] } = setup('Mama', 'Papa', 'Oma');
  for (const p of [a, b, c]) await p.join(fam.code);
  a.start(); for (const p of [a, b, c]) await p.sync();
  clock.t += 20 * MIN; const e = a.stop(); delete e.undo; delete e.drop; await a.sync();
  // Papa wechselt bei der alten Uhr die Seite, Oma tippt Stunden später „Fertig“
  clock.t += 10000; b.do((d) => Alt.toggleRunningSide(d, 'R')); await b.sync();
  clock.t += 100 * MIN; assert.ok(c.stop()); await c.sync();
  for (const p of [a, b, c]) await p.sync();
  for (const p of [a, b, c]) assert.deepEqual([p.db.running, p.db.entries], [null, [e]], p.name);
  // Eine alte Uhr beenden darf die neue nicht anhalten
  clock.t += 2 * HOUR; a.start(); await a.sync(); await b.sync(); clock.t += 5 * MIN; a.stop(); await a.sync();
  clock.t += 2 * HOUR; a.start(); await a.sync(); const now = a.db.running;
  clock.t += MIN; assert.ok(b.stop(), 'Papa sieht noch die vorige Uhr'); await b.sync(); await a.sync();
  assert.deepEqual([a.db.running, b.db.running, a.db.entries.length], [now, now, 2]);
  same(a, b);
});

await test('Uhr: Beginn korrigiert, dann stoppen beide – ein Eintrag mit dem richtigen Beginn', async () => {
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
  await a.join(fam.code); await b.join(fam.code);
  a.start(); await a.sync(); await b.sync();
  clock.t += 20 * MIN;
  a.do((d) => Alt.moveRunning(d, d.running.start - 5 * MIN));
  const start = a.db.running.start;
  const e = a.stop(); await a.sync();
  clock.t += 10000; b.stop(); await b.sync(); await a.sync();
  same(a, b);
  assert.deepEqual(a.db.entries.map((x) => [x.id, x.start, x.end]), [[e.id, start, e.end]]);
  // zurücknehmen und noch einmal korrigieren: bleibt dieselbe Uhr
  e.undo(); a.do((d) => Alt.moveRunning(d, start - MIN)); await a.sync(); await b.sync(); same(a, b);
  assert.deepEqual([b.db.entries.length, b.db.running.start, 'uhr-' + L.runId(b.db.running)], [0, start - MIN, e.id]);
  clock.t += MIN; b.stop(); await b.sync(); await a.sync(); same(a, b);
  assert.deepEqual(a.db.entries.map((x) => x.id), [e.id]);
});

await test('Uhr: zwei Handys starten fast zugleich – eine Uhr mit dem früheren Beginn', async () => {
  for (const first of ['Mama', 'Papa']) {
    const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
    await a.join(fam.code); await b.join(fam.code);
    a.start(); const early = a.db.running.start;      // Mama ohne Netz
    clock.t += 4 * MIN; b.start();
    if (first === 'Mama') { await a.sync(); await b.sync(); } else { await b.sync(); await a.sync(); await b.sync(); }
    same(a, b, first);
    assert.equal(a.db.running.start, early, first);
    clock.t += 10 * MIN; b.stop(); await b.sync(); await a.sync(); same(a, b, first);
    assert.deepEqual([a.db.running, a.db.entries.map((e) => e.start)], [null, [early]], first);
  }
});

await test('Uhr: ohne Netz gestartet und vergessen, woanders läuft längst die nächste – beide bleiben erhalten', async () => {
  const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Papa');
  await a.join(fam.code); await b.join(fam.code);
  a.start(); const one = L.runId(a.db.running);       // noch nicht abgeglichen
  clock.t += 3 * HOUR; b.start(); const two = L.runId(b.db.running); await b.sync();
  const n = net.calls;
  for (let i = 0; i < 3; i++) await a.sync();
  assert.ok(net.calls - n <= 6, 'kein Kreislauf: ' + (net.calls - n));
  assert.equal(L.runId(a.db.running), one, 'Mamas Uhr läuft auf ihrem Handy weiter');
  await b.sync(); assert.equal(L.runId(b.db.running), two);
  clock.t += MIN; assert.ok(a.stop()); await a.sync(); await b.sync();
  same(a, b);
  assert.deepEqual([L.runId(a.db.running), a.db.entries.map((e) => e.id)], [two, ['uhr-' + one]], 'danach sieht sie Papas Uhr');
  clock.t += MIN; a.stop(); await a.sync(); await b.sync(); same(a, b);
  assert.deepEqual([a.db.running, a.db.entries.length], [null, 2]);
});

await test('Uhr: spät nachgeholter Start weckt keine beendete Uhr', async () => {
  const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Papa');
  await a.join(fam.code); await b.join(fam.code);
  a.start(); net.lost = () => true; await a.sync(); net.lost = null;   // der Server weiß es, Mama nicht
  await b.sync(); clock.t += 15 * MIN; b.stop(); await b.sync();
  clock.t += MIN; await a.sync(); await b.sync(); same(a, b);
  assert.deepEqual([a.db.running, a.db.entries.length], [null, 1]);
});

await test('Neuer Code oder neu verbinden: Offenes bleibt erhalten, nichts Altes kommt zurück', async () => {
  for (const how of ['neuer Code', 'getrennt']) {
    const { store, fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
    await a.join(fam.code);
    const x = a.bottle('2026-12-21T08:00', 60), y = a.bottle('2026-12-21T09:00', 70), z = a.diaper('2026-12-21T09:05', 'N');
    a.start(); await a.sync(); await b.join(fam.code);
    const code = how === 'getrennt' ? fam : store.renewCodes(fam.nr);
    if (how === 'getrennt') { G.part(a.s); assert.equal(G.load(a.s), null); assert.equal(a.s.getItem(G.KEY).includes(fam.code), false, 'der Code ist weg'); }
    assert.equal((await a.sync()).ok, false);
    // solange nicht verbunden: ändern, löschen, „Fertig“, neu eintragen
    clock.t += 10 * MIN;
    a.do((d) => L.updateBottle(d, x.id, { time: x.time, ml: 95 })); a.do((d) => L.deleteBottle(d, y.id)); a.stop(); a.bottle('2026-12-21T10:00', 33);
    // Papa ändert inzwischen etwas anderes (nur solange sein Code noch gilt)
    if (how === 'getrennt') { b.do((d) => L.deleteDiaper(d, z.id)); await b.sync(); }
    assert.equal((await a.join(code.code)).ok, true); await b.join(code.code); await a.sync();
    same(a, b, how);
    assert.deepEqual([b.db.bottles.map((q) => q.ml), b.db.running, b.db.entries.length], [[33, 95], null, 1], how);
    assert.equal(b.db.diapers.length, how === 'getrennt' ? 0 : 1);
  }
});

await test('Über 2000 Einträge und ein Handy verliert einen Teil: es holt alles nach und bekommt weiter Neues', async () => {
  const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Papa');
  a.do((d) => { for (let i = 0; i < 5200; i++) d.diapers.push({ id: 'w' + i, time: t('2026-12-21T08:00') - i * HOUR, kind: 'N' }); return true; });
  await a.join(fam.code); await b.join(fam.code);
  // Papas Speicher verliert die zuletzt übertragenen Einträge
  const d = b.db, st = G.load(b.s), late = new Set(Object.entries(st.stand).sort((x, y) => y[1][0] - x[1][0]).slice(0, 40).map((x) => x[0]));
  d.diapers = d.diapers.filter((x) => !late.has(x.id));
  L.save(b.s, d, { allowShrink: true });
  clock.t += MIN; a.bottle('2026-12-21T11:00', 77); await a.sync();
  const n = net.calls;
  assert.equal((await b.sync()).ok, true);
  assert.ok(net.calls - n < 6, 'Anfragen: ' + (net.calls - n));
  same(a, b);
  assert.deepEqual([b.db.diapers.length, b.db.bottles.length], [5200, 1]);
});

await test('Sicherung zurückgeholt: Gelöschtes bleibt gelöscht, ein altes Handy überschreibt nichts Neueres', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-server-'));
  try {
    const file = path.join(dir, 'stillen.sqlite'), secret = loadSecret(path.join(dir, 'schluessel'));
    let store = openStore(file, secret);
    const fam = store.addFamily('Probe'), clock = { t: t('2026-12-21T12:00:00') };
    let net = link(store);
    const a = new Phone('Mama', net, clock), b = new Phone('Oma', net, clock), old = new Phone('Opa', net, clock);
    await a.join(fam.code);
    const x = a.bottle('2026-12-21T08:00', 60), y = a.bottle('2026-12-21T09:00', 70);
    a.start(); await a.sync(); await b.join(fam.code); await old.join(fam.code);
    // Oma ändert ohne Netz, gleicht aber erst ab, nachdem Opas Handy zum letzten Mal da war
    clock.t += MIN; b.do((d) => L.updateBottle(d, x.id, { time: x.time, ml: 80 }));
    clock.t += HOUR; await old.sync();
    clock.t += MIN; await b.sync(); await a.sync();
    const saved = store.backup(path.join(dir, 'sicherung'));
    // danach: löschen, „Fertig“, neu eintragen
    clock.t += HOUR;
    a.do((d) => L.deleteBottle(d, y.id)); a.stop(); await a.sync(); await b.sync();
    b.bottle('2026-12-21T13:00', 55); await b.sync(); await a.sync();
    const want = a.view();
    // Absturz: die alte Datenbank lässt ihre Nebendateien liegen
    for (const end of ['-wal', '-shm']) fs.copyFileSync(file + end, path.join(dir, 'rest' + end));
    store.close();
    for (const end of ['-wal', '-shm']) fs.renameSync(path.join(dir, 'rest' + end), file + end);
    const r = restore(file, path.join(dir, 'sicherung', saved), secret);
    assert.equal(r.families, 1);
    assert.ok(fs.existsSync(path.join(dir, r.aside)), 'der Stand von vorher liegt daneben');
    store = openStore(file, secret);
    assert.equal(store.intact(), true);
    net = link(store); for (const p of [a, b, old]) p.net = net;
    // Opas altes Handy meldet sich als Erstes
    for (let k = 0; k < 2; k++) for (const p of [old, a, b]) assert.equal((await p.sync()).ok, true);
    for (const p of [a, b, old]) assert.deepEqual(p.view(), want, p.name);
    assert.equal(G.load(old.s).stand[a.db.bottles[0].id][2], 'Oma', 'von wem es ist, bleibt erhalten');
    // Eintragen, abgleichen, löschen – und genau dann wird auf einen Stand davor zurückgegangen: bleibt überall gelöscht
    const again = store.backup(path.join(dir, 'sicherung'));
    clock.t += MIN; const z = a.bottle('2026-12-21T13:30', 44); await a.sync(); await b.sync();
    clock.t += MIN; a.do((d) => L.deleteBottle(d, z.id)); net.mode = 'aus'; await a.sync();
    store.close(); restore(file, path.join(dir, 'sicherung', again), secret); store = openStore(file, secret);
    net = link(store); for (const p of [a, b, old]) p.net = net;
    for (let k = 0; k < 2; k++) for (const p of [a, b, old]) assert.equal((await p.sync()).ok, true);
    for (const p of [a, b, old]) assert.deepEqual(p.view(), want, p.name);
    assert.ok(a.do((d) => L.addBottle(d, z)), 'zurücknehmen geht trotzdem'); await a.sync(); await b.sync(); same(a, b);
    assert.ok(b.db.bottles.some((q) => q.id === z.id)); a.do((d) => L.deleteBottle(d, z.id)); await a.sync();
    // Unsinn wird nicht eingespielt, der Stand bleibt
    store.close();
    fs.writeFileSync(path.join(dir, 'kaputt.sqlite'), 'keine Datenbank, nur Text'.repeat(400));
    assert.throws(() => restore(file, path.join(dir, 'kaputt.sqlite'), secret));
    assert.throws(() => restore(file, path.join(dir, 'fehlt.sqlite'), secret), /gibt es nicht/);
    assert.throws(() => restore(file, file, secret), /selbst/);
    store = openStore(file, secret); assert.equal(store.families()[0].eintraege, 3); store.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await test('Speicher voll beim Löschen: dann wird gar nichts geändert, statt später zurückzukommen', async () => {
  const { fam, phones: [a, b] } = setup('Mama', 'Papa');
  await a.join(fam.code); const x = a.bottle('2026-12-21T08:00', 60); a.start(); await a.sync(); await b.join(fam.code);
  const was = a.view();
  for (const key of [G.KEY, L.KEY]) {
    a.s.fail = key;
    assert.throws(() => a.do((d) => L.deleteBottle(d, x.id)));
    assert.throws(() => a.do((d) => Alt.stopRunning(d, a.now())));
    a.s.fail = '';
    assert.deepEqual(a.view(), was, 'auf dem Handy unverändert');
    await a.sync(); await b.sync(); same(a, b);
    assert.deepEqual(b.view(), was, 'bei den anderen auch');
  }
  a.do((d) => L.deleteBottle(d, x.id)); a.do((d) => Alt.stopRunning(d, a.now())); await a.sync(); await b.sync(); same(a, b);
  assert.deepEqual([b.db.bottles.length, b.db.running, b.db.entries.length], [0, null, 1]);
});

await test('Zwei Handys mit derselben alten Sicherung: Wer zuerst verbunden ist, behält seine Fassung', async () => {
  const { fam, phones: [a, b] } = setup('Mama', 'Papa');
  const x = a.bottle('2026-12-21T08:00', 90);
  b.do((d) => L.addBottle(d, { ...x, ml: 60 }));
  await a.join(fam.code); await b.join(fam.code); await a.sync(); same(a, b);
  assert.equal(a.db.bottles[0].ml, 90);
});

await test('Uhr: „Fertig“ von gestern gegen „Rückgängig“ von heute – Uhr und Eintrag gehören zusammen', async () => {
  // Oma tippt ohne Netz „Fertig“. Mama tippt später aus Versehen „Fertig“, nimmt es zurück und stillt weiter.
  // Kommt Mamas Wunsch zuerst an, läuft die Uhr weiter. Steht Omas Eintrag schon im Tagebuch, bleibt er stehen.
  for (const order of ['Mama zuerst', 'Oma zuerst']) {
    const { fam, clock, phones: [a, b] } = setup('Mama', 'Oma');
    await a.join(fam.code); await b.join(fam.code); a.start(); await a.sync(); await b.sync();
    clock.t += 20 * MIN; b.stop(); clock.t += 5 * MIN; const e = a.stop(); clock.t += 3000; e.undo(); clock.t += 2000;
    for (const p of order === 'Mama zuerst' ? [a, b, a, b] : [b, a, b, a]) await p.sync();
    same(a, b, order);
    if (order === 'Oma zuerst') { assert.deepEqual([a.db.running, a.db.entries.map((x) => x.end - x.start)], [null, [20 * MIN]], order); continue; }
    assert.ok(a.db.running && a.db.entries.length === 0, order + ': die Uhr läuft weiter');
    clock.t += MIN; a.stop(); await a.sync(); await b.sync(); same(a, b); assert.equal(b.db.entries.length, 1);
  }
  // Beide tippen „Fertig“, Mama nimmt ihres zurück, ihre Uhr geht eine Minute nach: Uhr oder Eintrag muss übrig bleiben
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
  a.skew = -MIN; await a.join(fam.code); await b.join(fam.code); a.start(); await a.sync(); await b.sync();
  clock.t += 20 * MIN; b.stop(); await b.sync(); clock.t += 3000; const e = a.stop(); await a.sync(); clock.t += 3000; e.undo(); await a.sync(); await b.sync(); same(a, b);
  assert.equal(a.db.entries.length + (a.db.running ? 1 : 0), 1);
});

await test('Uhr: Veraltetes „Fertig“, dann gelöscht, zurückgenommen oder verworfen – der Eintrag der anderen bleibt', async () => {
  // Mama hat längst beendet. Papas Handy war ohne Netz, zeigt noch die alte Uhr, und er räumt sie auf seine Weise weg.
  const ways = {
    'löschen': (p) => p.stop().drop(),
    'zurücknehmen': (p, wait) => { const e = p.stop(); wait(3000); e.undo(); },
    'zurücknehmen und verwerfen': (p, wait) => { const e = p.stop(); wait(3000); e.undo(); wait(5000); p.do((d) => !!Alt.discardRunning(d)); },
    'zurücknehmen und noch einmal beenden': (p, wait) => { const e = p.stop(); wait(3000); e.undo(); wait(MIN); p.stop(); },
    'verwerfen': (p) => p.do((d) => !!Alt.discardRunning(d)),
    'verwerfen und zurücknehmen': (p, wait) => { const r = p.db.running; p.do((d) => !!Alt.discardRunning(d)); wait(3000); p.do((d) => Alt.restoreRunning(d, r)); }
  };
  for (const [way, clear] of Object.entries(ways)) for (const later of [5 * MIN, 4 * HOUR]) for (const net of ['ohne Netz', 'Antwort unterwegs', 'Antwort verloren']) {
    const what = [way, later / MIN + ' Minuten', net].join(', ');
    const { fam, clock, net: line, phones: [a, b, c] } = setup('Mama', 'Papa', 'Oma');
    for (const p of [a, b, c]) await p.join(fam.code);
    a.start(); for (const p of [a, b, c]) await p.sync();
    clock.t += 20 * MIN; const e = a.stop(); await a.sync(); delete e.undo; delete e.drop;
    clock.t += later;
    const wait = (ms) => { clock.t += ms; };
    if (net === 'ohne Netz') clear(b, wait);
    else if (net === 'Antwort unterwegs') { line.hook = () => { line.hook = null; clear(b, wait); }; await b.sync(); }   // Papa tippt, bevor er vom Ende erfährt
    else { line.lost = () => true; await b.sync(); clear(b, wait); await b.sync(); line.lost = null; }
    for (let k = 0; k < 2; k++) for (const p of [b, a, c]) await p.sync();
    for (const p of [a, b, c]) assert.deepEqual([p.db.entries, p.db.running], [[e], null], what + ', ' + p.name);
    for (const p of [a, b, c]) { const st = G.load(p.s); assert.deepEqual([st.zeit, st.weg, st.uhr], [{}, {}, {}], what + ': nichts offen'); }
    // Wer den Eintrag gesehen hat, darf ihn natürlich löschen
    b.do((d) => !!Alt.deleteEntry(d, e.id)); for (const p of [b, a, c]) { await p.sync(); assert.equal(p.db.entries.length, 0, what); }
  }
});

await test('Uhr: „Fertig“ nach fremdem „Verwerfen“ ergibt einen Eintrag – auch wenn es davor „Fertig“ und „Rückgängig“ gab', async () => {
  for (const undone of [false, true]) {
    const { fam, clock, phones: [a, b, c] } = setup('Mama', 'Papa', 'Oma');
    for (const p of [a, b, c]) await p.join(fam.code);
    a.start(); for (const p of [a, b, c]) await p.sync();
    if (undone) { clock.t += MIN; const e = a.stop(); await a.sync(); await c.sync(); clock.t += 3000; assert.ok(e.undo()); await a.sync(); await c.sync(); }
    clock.t += 10 * MIN; assert.ok(c.do((d) => !!Alt.discardRunning(d))); await c.sync(); await a.sync();
    clock.t += 10 * MIN; const e = b.stop(); delete e.undo; delete e.drop;   // ohne Netz, weiß von nichts
    for (const p of [b, a, c, b]) await p.sync();
    for (const p of [a, b, c]) assert.deepEqual([p.db.entries, p.db.running], [[e], null], p.name + (undone ? ', mit Vorgeschichte' : ''));
  }
});

await test('Uhr: „Fertig“ und gelöscht, während jemand ohne Netz weiterstillt – dessen Stillzeit geht nicht verloren', async () => {
  const { fam, clock, net, phones: [a, b, c] } = setup('Mama', 'Papa', 'Oma');
  for (const p of [a, b, c]) await p.join(fam.code);
  a.start(); for (const p of [a, b, c]) await p.sync();
  const from = clock.t, all = async () => { for (const p of [a, b, c, a, b, c]) await p.sync(); };
  // Papa tippt zu früh auf „Fertig“ und löscht den Eintrag. Mama hat gerade kein Netz und stillt weiter
  clock.t += 10 * MIN; const early = b.stop(); await b.sync();
  clock.t += MIN; early.drop(); await b.sync(); await c.sync();
  assert.deepEqual([c.view().e, c.view().r], [[], null]);
  clock.t += 14 * MIN; const e = a.stop(); await all();
  for (const p of [a, b, c]) assert.deepEqual([p.view().e, p.view().r], [[{ id: e.id, start: from, end: from + 25 * MIN, side: e.side }], null], p.name);
  // Papa löscht erst, nachdem Mama ohne Netz fertig ist. Ihren Eintrag hat er nie gesehen: Er bleibt
  clock.t += HOUR; const from2 = clock.t; a.start(); for (const p of [a, b, c]) await p.sync();
  clock.t += 10 * MIN; const early2 = b.stop(); await b.sync();
  clock.t += 8 * MIN; const e2 = a.stop();
  clock.t += MIN; early2.drop(); await b.sync(); assert.deepEqual(b.view().e.map((x) => x.id), [e.id]);
  clock.t += MIN; await all();
  for (const p of [a, b, c]) assert.deepEqual(p.view().e.map((x) => [x.id, x.start, x.end]), [[e2.id, from2, from2 + 18 * MIN], [e.id, from, from + 25 * MIN]], p.name);
  clock.t += MIN; a.do((d) => !!Alt.deleteEntry(d, e2.id)); await all();
  // Diesmal ist Mamas „Fertig“ angekommen, nur die Antwort ging verloren. Papa sieht den Eintrag und löscht ihn: weg ist weg
  clock.t += HOUR; a.start(); for (const p of [a, b, c]) await p.sync();
  clock.t += 20 * MIN; const f = a.stop(); net.lost = () => true; await a.sync(); net.lost = null;
  await b.sync(); assert.ok(b.view().e.some((x) => x.id === f.id), 'Papa sieht ihn');
  clock.t += MIN; b.do((d) => !!Alt.deleteEntry(d, f.id)); await all();
  for (const p of [a, b, c]) assert.deepEqual(p.view().e.map((x) => x.id), [e.id], p.name);
});

await test('Uhr: Ohne Netz gelöscht bleibt gelöscht, auch wenn ein anderer denselben Eintrag inzwischen gelöscht und zurückgeholt hat', async () => {
  for (const change of [false, true]) {
    const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
    await a.join(fam.code); await b.join(fam.code);
    a.start(); clock.t += 20 * MIN; const e = a.stop(); delete e.undo; delete e.drop;
    for (const p of [a, b, a]) await p.sync();
    clock.t += 5 * MIN; a.do((d) => !!Alt.deleteEntry(d, e.id)); await a.sync();
    clock.t += 3000; a.do((d) => !!Alt.addEntry(d, e)); await a.sync();
    if (change) { clock.t += MIN; a.do((d) => !!Alt.updateEntry(d, e.id, { ...e, side: 'R' })); await a.sync(); }
    clock.t += MIN; b.do((d) => !!Alt.deleteEntry(d, e.id));   // die ganze Zeit ohne Netz
    for (const p of [b, a, b]) await p.sync();
    for (const p of [a, b]) assert.deepEqual(p.db.entries, change ? [{ ...e, side: 'R' }] : [], p.name + (change ? ': geändert, das hat Papa nie gesehen' : ''));
  }
});

await test('Gelöscht wird nur, was man gesehen hat: Eine Änderung, die das Handy noch nicht kannte, geht dabei nicht verloren', async () => {
  const { fam, clock, phones: [a, b, c] } = setup('Mama', 'Papa', 'Oma');
  for (const p of [a, b, c]) await p.join(fam.code);
  const x = a.bottle('2026-12-21T08:00', 60), y = a.bottle('2026-12-21T09:00', 70);
  for (const p of [a, b, c]) await p.sync();
  const ml = (p) => p.db.bottles.map((z) => z.ml).sort();
  // Papa verbessert die Menge, Oma löscht später den alten Stand (ohne Netz)
  clock.t += MIN; b.do((d) => !!L.updateBottle(d, x.id, { time: x.time, ml: 90 })); await b.sync();
  clock.t += 5 * MIN; c.do((d) => !!L.deleteBottle(d, x.id));
  assert.deepEqual(ml(c), [70]);
  for (const p of [c, a, b]) await p.sync();
  for (const p of [a, b, c]) assert.deepEqual(ml(p), [70, 90], p.name);
  assert.deepEqual([G.load(c.s).zeit, G.load(c.s).weg], [{}, {}], 'nichts mehr offen');
  // Jetzt hat sie ihn gesehen: weg ist weg
  clock.t += MIN; c.do((d) => !!L.deleteBottle(d, x.id));
  for (const p of [c, a, b]) await p.sync();
  for (const p of [a, b, c]) assert.deepEqual(ml(p), [70], p.name);
  // Gelöscht und „Rückgängig“ mit Netz dazwischen, während Papa etwas ändert: Papas Änderung bleibt
  clock.t += MIN; b.do((d) => !!L.updateBottle(d, y.id, { time: y.time, ml: 100 })); await b.sync();
  clock.t += 1000; c.do((d) => !!L.deleteBottle(d, y.id)); await c.sync();
  clock.t += 1000; c.do((d) => !!(L.getBottle(d, y.id) || L.addBottle(d, y)));   // wie „Rückgängig“ in app.js
  for (const p of [c, a, b]) await p.sync();
  for (const p of [a, b, c]) assert.deepEqual(ml(p), [100], p.name);
});

await test('Ohne Netz gelöscht und gleich zurückgeholt: überschreibt nicht, was inzwischen jemand anders geändert hat', async () => {
  const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Papa');
  await a.join(fam.code); await b.join(fam.code);
  a.feed('2026-12-21T09:00:00', '2026-12-21T09:20:00'); await a.sync(); await b.sync();
  const [e] = b.db.entries, back = (p, x) => { p.do((d) => !!Alt.deleteEntry(d, x.id)); clock.t += 3000; p.do((d) => !!Alt.addEntry(d, x)); };
  clock.t += MIN; a.do((d) => !!Alt.updateEntry(d, e.id, { ...e, end: e.end + 5 * MIN })); await a.sync();
  clock.t += MIN; back(b, e);
  for (const p of [b, a, b]) await p.sync();
  for (const p of [a, b]) assert.equal(p.db.entries[0].end, e.end + 5 * MIN, 'Mamas Änderung gilt: ' + p.name);
  assert.deepEqual([G.load(b.s).zeit, G.load(b.s).weg], [{}, {}], 'nichts mehr offen');
  // Wirklich geändert: Das Spätere gilt weiterhin
  clock.t += MIN; a.do((d) => !!Alt.updateEntry(d, e.id, { ...e, side: 'R' })); await a.sync();
  clock.t += MIN; b.do((d) => !!Alt.updateEntry(d, e.id, { ...e, side: 'LR' }));
  for (const p of [b, a, b]) await p.sync();
  for (const p of [a, b]) assert.equal(p.db.entries[0].side, 'LR', p.name);
  // Mama ändert etwas, während Papa gerade gelöscht hat und gleich „Rückgängig“ tippt: Ihre Änderung bleibt
  const y = b.db.entries[0];
  clock.t += MIN; b.do((d) => !!Alt.deleteEntry(d, y.id)); await b.sync();
  clock.t += 1000; a.do((d) => !!Alt.updateEntry(d, y.id, { ...y, side: 'L' })); await a.sync();
  clock.t += 1000; b.do((d) => !!Alt.addEntry(d, y));
  for (const p of [b, a, b]) await p.sync();
  for (const p of [a, b]) assert.equal(p.db.entries[0].side, 'L', p.name);
  // Beide löschen, nur Papa holt es zurück: Es ist wieder da, ob er dazwischen Netz hatte oder nicht
  const z = b.db.entries[0];
  for (const online of [true, false]) {
    clock.t += MIN; b.do((d) => !!Alt.deleteEntry(d, z.id)); if (online) await b.sync();
    clock.t += 1000; a.do((d) => !!Alt.deleteEntry(d, z.id)); await a.sync();
    clock.t += 1000; b.do((d) => !!Alt.addEntry(d, z));
    for (const p of [b, a, b]) await p.sync();
    for (const p of [a, b]) assert.deepEqual(p.db.entries, [z], p.name + (online ? '' : ', ohne Netz'));
  }
  // Das Löschen kam an, nur die Antwort ging verloren: „Rückgängig“ holt den Eintrag trotzdem zurück
  const x = b.db.entries[0];
  clock.t += MIN; b.do((d) => !!Alt.deleteEntry(d, x.id)); net.lost = () => true; await b.sync(); net.lost = null;
  await a.sync(); assert.equal(a.db.entries.length, 0);
  clock.t += 3000; b.do((d) => !!Alt.addEntry(d, x));
  for (const p of [b, a, b]) await p.sync();
  for (const p of [a, b]) assert.deepEqual(p.db.entries, [x], p.name);
});

await test('Uhr: Wer zuerst „Fertig“ getippt hat, gilt – auch wenn das ohne Netz war und erst später ankommt', async () => {
  // Mama tippt „Fertig“, ihr Handy hat gerade kein Netz (oder sie macht es sofort aus). Bei allen anderen läuft die Uhr weiter,
  // bis Papa sie Stunden später beendet. Danach geht Mamas Handy wieder an.
  const ways = {
    'lässt es so': () => {},
    'berichtigt das Ende': (p, e) => p.do((d) => !!Alt.updateEntry(d, e.id, { start: e.start, end: e.start + 30 * MIN, side: 'R' })),
    'löscht': (p, e) => e.drop(),
    'nimmt zurück und verwirft': (p, e) => { e.undo(); p.do((d) => !!Alt.discardRunning(d)); },
    'verwirft gleich': null
  };
  for (const [way, then] of Object.entries(ways)) for (const late of [false, true]) for (const edited of [false, true]) {
    const what = [way, late ? 'kommt erst nach Mamas an' : 'kommt vor Mamas an', edited ? 'Mama hat noch die Seite ergänzt' : ''].join(', ');
    const { fam, clock, phones: [a, b, c] } = setup('Mama', 'Papa', 'Oma');
    for (const p of [a, b, c]) await p.join(fam.code);
    a.start(); for (const p of [a, b, c]) await p.sync();
    clock.t += 20 * MIN; let e = a.stop(); delete e.undo; delete e.drop;
    if (edited) { clock.t += MIN; a.do((d) => !!Alt.updateEntry(d, e.id, { start: e.start, end: e.end, side: 'L' })); e = a.db.entries[0]; }
    clock.t += 4 * HOUR;
    if (then) { const x = b.stop(); await b.sync(); clock.t += 3000; then(b, x); } else b.do((d) => !!Alt.discardRunning(d));
    clock.t += MIN;
    if (!late) { await b.sync(); await c.sync(); }
    for (const p of [a, b, c, a]) await p.sync();
    for (const p of [a, b, c]) assert.deepEqual([p.db.entries, p.db.running], [[e], null], what + ': ' + p.name);
    for (const p of [a, b, c]) { const st = G.load(p.s); assert.deepEqual([st.zeit, st.weg, st.uhr], [{}, {}, {}], what + ': nichts offen'); }
    // Danach ist es ein ganz normaler Eintrag: ändern und löschen geht von jedem Handy
    b.do((d) => !!Alt.updateEntry(d, e.id, { start: e.start, end: e.end - MIN, side: 'LR' })); for (const p of [b, a, c]) await p.sync();
    for (const p of [a, c]) assert.equal(p.db.entries[0].side, 'LR', what);
    c.do((d) => !!Alt.deleteEntry(d, e.id)); for (const p of [c, a, b]) { await p.sync(); assert.equal(p.db.entries.length, 0, what); }
  }
});

await test('Zufall: eine Uhr, mehrere tippen ohne Netz auf „Fertig“ und räumen auf – es bleibt der Eintrag, der zuerst da war', async () => {
  let seed = Number(process.env.SEED || 1) + 17;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  for (let game = 0; game < Number(process.env.SPIELE || 60) * 3; game++) {
    const { fam, clock, net, phones } = setup('Mama', 'Papa', 'Oma', 'Opa');
    for (const p of phones) await p.join(fam.code);
    pick(phones).start(); for (let k = 0; k < 2; k++) for (const p of phones) await p.sync();
    const id = 'uhr-' + L.runId(phones[0].db.running), log = [];
    net.mode = () => (rnd() < 0.5 ? 'hin' : ''); net.lost = () => rnd() < 0.2;
    let first = null;   // was zuerst beendet wurde – so, wie es dieses Handy zuletzt haben wollte
    const order = [...phones].sort(() => rnd() - 0.5).slice(0, 2 + Math.floor(rnd() * 3));
    for (const p of order) {
      clock.t += Math.ceil(rnd() * 90) * MIN;
      if (rnd() < 0.3) await pick(phones).sync();
      if (!p.db.running) continue;                       // hat es schon erfahren
      const e = p.stop(); log.push(p.name + ' ' + L.clock(clock.t));
      const way = first ? pick(['', 'löschen', 'zurück', 'ändern']) : pick(['', 'ändern']);
      if (rnd() < 0.5) await p.sync();
      clock.t += 3000;
      if (way === 'löschen') e.drop();
      if (way === 'zurück') { e.undo(); clock.t += 2000; if (p.db.running) p.do((d) => !!Alt.discardRunning(d)); }
      if (way === 'ändern' && Alt.getEntry(p.db, id) && Alt.getEntry(p.db, id).end === e.end) p.do((d) => !!Alt.updateEntry(d, id, { start: e.start, end: e.end, side: 'R' }));
      log.push(way);
      if (!first) first = { p, e: Alt.getEntry(p.db, id) };
    }
    net.mode = 'an'; net.lost = null; clock.t += 1000;
    for (let k = 0; k < 3; k++) for (const p of [...phones].sort(() => rnd() - 0.5)) await p.sync();
    for (const p of phones) assert.deepEqual([p.db.entries, p.db.running], [[first.e], null], `Spiel ${game}, ${p.name}: ${log.join(', ')}`);
  }
});

await test('Uhr: Fremden Eintrag gelöscht, danach Sicherung des Servers zurückgespielt – er bleibt gelöscht', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-server-'));
  try {
    const secret = loadSecret(path.join(dir, 'schluessel'));
    let store = openStore(path.join(dir, 'a.sqlite'), secret), net = link(store);
    const fam = store.addFamily('Probe'), clock = { t: t('2026-12-21T12:00:00') };
    const a = new Phone('Mama', net, clock), b = new Phone('Papa', net, clock);
    await a.join(fam.code); await b.join(fam.code);
    a.start(); await a.sync(); clock.t += 20 * MIN; const e = a.stop(); await a.sync(); await b.sync();
    assert.equal(b.db.entries.length, 1);
    const saved = store.backup(path.join(dir, 'sicherung'));
    clock.t += MIN; b.do((d) => !!Alt.deleteEntry(d, e.id)); await b.sync(); await a.sync();
    assert.deepEqual([a.db.entries.length, b.db.entries.length], [0, 0]);
    store.close();
    fs.copyFileSync(path.join(dir, 'sicherung', saved), path.join(dir, 'b.sqlite'));
    store = openStore(path.join(dir, 'b.sqlite'), secret);
    store.renewEpoch();
    assert.equal(store.families()[0].eintraege, 1, 'in der Sicherung steht er noch');
    net = link(store); a.net = net; b.net = net;
    for (const p of [b, a]) {   // Papa zuerst: Er hat gelöscht, eingetragen hatte es Mama
      assert.equal((await p.sync()).ok, true);
      assert.deepEqual([p.db.entries.length, store.families()[0].eintraege], [0, 0], p.name);
    }
    store.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await test('Uhr: Papa startet aus Versehen und verwirft – Mamas Stillen läuft weiter, auch wenn beides zusammenfiel', async () => {
  for (const gap of [2, 40]) for (const mamaFirst of [true, false]) for (const seen of [true, false]) {
    const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
    await a.join(fam.code); await b.join(fam.code);
    const [one, two] = mamaFirst ? [a, b] : [b, a];
    one.start(); clock.t += gap * MIN; two.start();
    const mine = L.runId(a.db.running), start = a.db.running.start, his = L.runId(b.db.running);
    await b.sync(); await a.sync(); clock.t += MIN;
    if (seen) await b.sync();                          // weiß Papa schon, dass Mama auch stillt?
    const he = L.runId(b.db.running);
    if (he === his) { b.do((d) => Alt.discardRunning(d)); await b.sync(); } else { b.stop(); await b.sync(); }   // sieht er Mamas Uhr, verwirft er nicht
    await a.sync(); await b.sync(); await a.sync();
    clock.t += 10 * MIN; if (a.db.running) a.stop(); await a.sync(); await b.sync();
    const hit = a.db.entries.some((x) => x.id === 'uhr-' + mine || (x.start <= start + 1000 && x.end >= start));
    assert.ok(hit, JSON.stringify({ gap, mamaFirst, seen }));
  }
});

await test('Uhr: kurz gestillt, „Fertig“ noch unterwegs, Papa startet schon die nächste Stillzeit – beide bleiben', async () => {
  for (const pause of [4, 25]) {
    const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
    await a.join(fam.code); await b.join(fam.code);
    a.start(); await a.sync(); clock.t += 5 * MIN; a.stop();          // Papa weiß von nichts
    clock.t += pause * MIN; b.start(); const second = b.db.running.start; await b.sync();
    clock.t += 5 * MIN; await a.sync(); await b.sync(); await a.sync(); same(a, b);
    assert.equal(a.db.running && a.db.running.start, second, 'Papas Uhr läuft');
    clock.t += 5 * MIN; b.stop(); await b.sync(); await a.sync(); same(a, b); assert.equal(a.db.entries.length, 2);
  }
});

await test('Uhr: Beginn und Seite auf zwei Handys geändert ergänzen sich; frühere eigene Uhr geht beim Verbinden nicht verloren', async () => {
  for (const first of [0, 1]) {
    const { fam, clock, phones } = setup('Mama', 'Papa'), [a, b] = phones;
    await a.join(fam.code); await b.join(fam.code); a.start(); await a.sync(); await b.sync();
    const start = a.db.running.start;
    clock.t += 5 * MIN;
    const acts = [() => a.do((d) => Alt.moveRunning(d, start - 20 * MIN)), () => b.do((d) => Alt.toggleRunningSide(d, 'L'))];
    acts[first](); clock.t += 5000; acts[1 - first]();
    await phones[first].sync(); await phones[1 - first].sync(); await a.sync(); await b.sync(); same(a, b);
    assert.deepEqual([a.db.running.start, a.db.running.side], [start - 20 * MIN, 'L']);
  }
  // Mama stillt schon, hat über 400 Einträge und verbindet sich; Papas Uhr begann fünf Minuten später
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
  a.do((d) => { for (let i = 0; i < 900; i++) d.diapers.push({ id: 'w' + i, time: t('2026-12-21T08:00') - i * HOUR, kind: 'N' }); return true; });
  a.start(); const start = a.db.running.start; clock.t += 5 * MIN;
  await b.join(fam.code); b.start(); await b.sync(); clock.t += MIN;
  await a.join(fam.code); await b.sync(); same(a, b); assert.equal(b.db.running.start, start);
});

await test('Zweimal gelöscht: das spätere Löschen zählt, eine Änderung von dazwischen holt nichts zurück', async () => {
  const { fam, clock, phones: [oma, mama, papa] } = setup('Oma', 'Mama', 'Papa');
  await mama.join(fam.code); const x = mama.bottle('2026-12-21T08:00', 60); await mama.sync(); await oma.join(fam.code); await papa.join(fam.code);
  clock.t += MIN; oma.do((d) => L.deleteBottle(d, x.id)); await oma.sync();
  clock.t += MIN; mama.do((d) => L.updateBottle(d, x.id, { time: x.time, ml: 90 }));   // ohne Netz
  clock.t += 10000; papa.do((d) => L.deleteBottle(d, x.id)); await papa.sync();
  await mama.sync(); for (const p of [oma, papa]) await p.sync();
  same(oma, mama); same(papa, mama); assert.equal(mama.db.bottles.length, 0);
});

await test('Uhr: gemeinsames Stillen beendet und der Eintrag gelöscht – die zurückgestellte Uhr läuft nicht wieder los', async () => {
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Papa');
  await a.join(fam.code); await b.join(fam.code);
  a.start(); clock.t += 3 * MIN; b.start(); await a.sync(); await b.sync();
  assert.equal(L.runId(b.db.running), L.runId(a.db.running), 'Papa übernimmt Mamas Uhr');
  clock.t += 10 * MIN; const e = a.stop(); await a.sync(); clock.t += MIN; a.do((d) => Alt.deleteEntry(d, e.id)); await a.sync();
  clock.t += 3 * HOUR; await b.sync(); await a.sync(); same(a, b);
  assert.deepEqual([b.db.running, b.db.entries.length], [null, 0]);
  // beendet Papa die übernommene Uhr selbst, ist auch seine eigene erledigt
  a.start(); clock.t += 3 * MIN; b.start(); await a.sync(); await b.sync(); clock.t += 5 * MIN; b.do((d) => Alt.discardRunning(d)); await b.sync(); await a.sync(); await b.sync(); same(a, b);
  assert.equal(b.db.running, null);
});

await test('Notiz ohne Änderung (Absturz oder voller Speicher genau dazwischen) überschreibt bei niemandem etwas', async () => {
  const { fam, clock, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); const x = a.bottle('2026-12-21T08:00', 60); a.start(); await a.sync(); await b.join(fam.code);
  clock.t += MIN; b.do((d) => L.updateBottle(d, x.id, { time: x.time, ml: 90 })); await b.sync();
  const half = (fn) => { a.s.fail = L.KEY; assert.throws(() => a.do(fn)); a.s.fail = ''; };   // Notiz geschrieben, Eintrag nicht
  clock.t += 5000;
  half((d) => L.updateBottle(d, x.id, { time: x.time, ml: 65 })); half((d) => Alt.stopRunning(d, a.now()));
  half((d) => L.addDiaper(d, { time: a.now(), kind: 'N' })); half((d) => Alt.discardRunning(d)); half((d) => L.deleteBottle(d, x.id));
  await a.sync(); await b.sync(); same(a, b);
  assert.deepEqual([b.db.bottles[0].ml, !!b.db.running, b.db.entries.length, b.db.diapers.length], [90, true, 0, 0]);
});

await test('Sicherung mitten im Stillen zurückgeholt: Beendetes läuft nicht wieder, Berichtigtes und Altes bleiben richtig', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-server-'));
  try {
    for (const again of [false, true]) {
      const file = path.join(dir, again + '.sqlite'), secret = Buffer.alloc(32, 5);
      let store = openStore(file, secret); const fam = store.addFamily('x'), clock = { t: t('2026-12-21T05:00:00') }; let net = link(store);
      const a = new Phone('Mama', net, clock), b = new Phone('Papa', net, clock);
      const x = a.bottle('2026-12-21T03:00', 60), y = a.bottle('2026-12-21T03:30', 50);   // aus der Zeit vor dem Verbinden
      await a.join(fam.code); await b.join(fam.code);
      clock.t += MIN; a.do((d) => L.updateBottle(d, x.id, { time: x.time, ml: 90 })); a.do((d) => L.deleteBottle(d, y.id));
      if (!again) { await a.sync(); }                       // Papa bekommt davon nichts mehr mit
      a.start(); await a.sync(); await (again ? b.sync() : null); clock.t += 10 * MIN;
      const saved = store.backup(path.join(dir, 's' + again));
      clock.t += 10 * MIN; const e = a.stop(); await a.sync();
      clock.t += MIN; a.do((d) => Alt.updateEntry(d, e.id, { start: e.start, end: e.start + 15 * MIN, side: 'L' })); await a.sync();
      clock.t += 25 * MIN; a.start(); if (!again) { clock.t += 15 * MIN; a.stop(); } await a.sync();
      const want = a.view();
      store.close(); restore(file, path.join(dir, 's' + again, saved), secret); store = openStore(file, secret); net = link(store); a.net = b.net = net;
      clock.t += MIN; for (const p of again ? [a, b, a] : [b, a, b, a]) await p.sync();
      assert.deepEqual(a.view(), want, 'Mama ' + again); assert.deepEqual(b.view(), want, 'Papa ' + again);
      store.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await test('Zufall: eine bedient, schlechtes Netz – überall steht genau das, was sie zuletzt wollte', async () => {
  let seed = Number(process.env.SEED || 1) + 7, undos = 0;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let game = 0; game < Number(process.env.SPIELE || 60) * 2; game++) {
    const { fam, clock, net, phones: [a, b] } = setup('Mama', 'Papa');
    await a.join(fam.code); await b.join(fam.code);
    net.lost = () => rnd() < 0.25;
    const want = L.emptyDb(); let undo = null;   // bekommt dieselben Handlungen, aber ohne jeden Abgleich
    const both = (fn) => { fn(want); a.do(fn); };
    for (let i = 0; i < 50; i++) {
      clock.t += Math.floor(rnd() * 5000);
      if (rnd() < 0.15) clock.t += Math.floor(rnd() * 25) * MIN;
      const n = a.now(), o = rnd();
      if (undo && rnd() < 0.4) { const u = undo; undo = null; undos++; both(u); }
      else if (o < 0.18) { undo = null; both((d) => Alt.startRunning(d, n)); }
      else if (o < 0.34 && want.running) { const r = { ...want.running }, id = 'uhr-' + L.runId(r); both((d) => Alt.stopRunning(d, n)); undo = (d) => { if (d.running || !Alt.getEntry(d, id)) return false; Alt.deleteEntry(d, id); return Alt.restoreRunning(d, r); }; }
      else if (o < 0.4 && want.running) { const r = { ...want.running }; both((d) => !!Alt.discardRunning(d)); undo = (d) => Alt.restoreRunning(d, r); }
      else if (o < 0.46 && want.running) { const w = rnd() < 0.5 ? 'L' : 'R'; both((d) => Alt.toggleRunningSide(d, w)); }
      else if (o < 0.5 && want.running) { const s = want.running.start - Math.floor(rnd() * 9) * MIN; both((d) => Alt.moveRunning(d, s)); }
      else if (o < 0.55 && want.entries.length) { const e = want.entries[Math.floor(rnd() * want.entries.length)]; both((d) => !!Alt.deleteEntry(d, e.id)); undo = (d) => !!Alt.addEntry(d, e); }
      else if (o < 0.88) await a.sync(); else await b.sync();
    }
    net.lost = null;
    for (let k = 0; k < 2; k++) { await a.sync(); await b.sync(); }
    for (const p of [a, b]) assert.deepEqual([p.db.entries, p.db.running], [want.entries, want.running], `Spiel ${game}, ${p.name}`);
  }
  assert.ok(undos > 100);
});

await test('Zufall: Uhren auf vier Handys, oft ohne Netz – keine angefangene Stillzeit verschwindet', async () => {
  let seed = Number(process.env.SEED || 1) + 13, seen = 0;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  for (let game = 0; game < Number(process.env.SPIELE || 60); game++) {
    const { fam, clock, net, phones } = setup('Mama', 'Papa', 'Oma', 'Opa');
    for (const p of phones) await p.join(fam.code);
    const timers = new Map(), gone = new Set(); let undo = null;
    net.mode = () => (rnd() < 0.35 ? 'hin' : ''); net.lost = () => rnd() < 0.15;
    for (let i = 0; i < 70; i++) {
      clock.t += undo && rnd() < 0.5 ? 1000 : Math.floor(rnd() * 4 * MIN) + (rnd() < 0.12 ? Math.floor(rnd() * 5 * HOUR) : 0);
      const p = undo && rnd() < 0.4 ? undo.p : pick(phones), o = rnd(), run = p.db.running;
      if (o < 0.16 && !run) { p.start(); timers.set(L.runId(p.db.running), p.db.running.start); undo = null; }
      else if (undo && undo.p === p && clock.t <= undo.until && o < 0.6) { const u = undo; undo = null; if (u.fn()) gone.delete(u.id); }
      else if (o < 0.3 && run) { const e = p.stop(); undo = { p, id: L.runId(run), until: clock.t + 6000, fn: e.undo }; if (rnd() < 0.4) clock.t += 3000; else undo.until = 0; }
      else if (o < 0.34 && run) {
        // Wer verwirft, sieht die Uhr – auch das eigene Stillen, das darin aufgegangen ist
        const res = G.load(p.s).reserve, own = res && res.fuer === L.runId(run) ? res.uhr : null;
        p.do((d) => Alt.discardRunning(d)); gone.add(L.runId(run)); if (own) gone.add(L.runId(own));
        undo = own ? null : { p, id: L.runId(run), until: clock.t + 6000, fn: () => p.do((d) => Alt.restoreRunning(d, run)) };
      }
      else if (o < 0.4 && run) p.do((d) => Alt.toggleRunningSide(d, pick(['L', 'R'])));
      else if (o < 0.43 && run) p.do((d) => Alt.moveRunning(d, d.running.start - Math.floor(rnd() * 5) * MIN));
      else await p.sync();
    }
    net.mode = 'an'; net.lost = null;
    // Zum Schluss beendet jeder, was bei ihm noch läuft
    for (let k = 0; k < 6; k++) { for (const p of phones) await p.sync(); clock.t += MIN; for (const p of phones) if (p.db.running) { p.stop(); await p.sync(); } }
    for (const p of phones) { same(phones[0], p, `Spiel ${game}, ${p.name}`); assert.equal(p.db.running, null, `Spiel ${game}`); const st = G.load(p.s); assert.deepEqual([st.zeit, st.weg, st.uhr], [{}, {}, {}], 'nichts offen'); }
    const list = phones[0].db.entries, ids = new Set(list.map((e) => e.id));
    assert.equal(ids.size, list.length);
    for (const e of list) assert.ok(timers.has(e.id.slice(4)), 'jeder Eintrag gehört zu genau einer Uhr');
    for (const [id, start] of timers) {
      seen++;
      // steht als eigener Eintrag da, wurde verworfen, oder steckt in einem fast gleichzeitig begonnenen (Beginn wird hier bis zu 4 Minuten je Mal korrigiert)
      const inside = list.some((e) => e.start <= start + 12 * MIN && e.end >= start - 12 * MIN);
      assert.ok(ids.has('uhr-' + id) || gone.has(id) || inside, `Spiel ${game}: Stillzeit ab ${new Date(start).toISOString()} fehlt`);
    }
  }
  assert.ok(seen > 200, String(seen));
});

await test('Zufall: vier Handys, schlechtes Netz, falsche Uhren – am Ende überall derselbe Stand', async () => {
  let seed = Number(process.env.SEED || 1);
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  for (let game = 0; game < Number(process.env.SPIELE || 60); game++) {
    const { fam, store, clock, net, phones } = setup('Mama', 'Papa', 'Oma', 'Opa');
    phones.forEach((p) => { p.skew = Math.floor((rnd() - 0.5) * 4 * MIN); });
    if (game % 3 === 0) phones[0].bottle('2026-12-20T08:00', 55);
    for (const p of phones) await p.join(fam.code);
    net.mode = () => (rnd() < 0.15 ? 'hin' : '');
    net.lost = () => rnd() < 0.12;
    const alone = new Map();   // Einträge, die nur ein einziges Handy je angefasst hat: die müssen am Ende genau stimmen
    const act = (p) => {
      const op = Math.floor(rnd() * 9), at = clock.t - Math.floor(rnd() * 600) * MIN;
      const d = p.db;
      const touch = (id, value) => { const o = alone.get(id); if (o && o.p !== p) o.shared = true; if (!o) alone.set(id, { p, value, shared: false }); else o.value = value; };
      if (op === 0) { const x = p.do((q) => L.addBottle(q, { time: at, ml: 10 + Math.floor(rnd() * 200) })); if (x) touch(x.id, x.ml); }
      else if (op === 1) { const x = p.do((q) => L.addDiaper(q, { time: at, kind: pick(['N', 'S', 'NS']) })); if (x) touch(x.id, x.kind); }
      else if (op === 2) { const x = p.do((q) => Alt.addEntry(q, { start: at, end: at + 20 * MIN, side: pick(['L', 'R', '']) })); if (x) touch(x.id, x.side); }
      else if (op === 3 && d.bottles.length) { const o = pick(d.bottles), ml = 10 + Math.floor(rnd() * 200); if (p.do((q) => L.updateBottle(q, o.id, { time: o.time, ml }))) touch(o.id, ml); }
      else if (op === 4 && d.bottles.length) { const o = pick(d.bottles); p.do((q) => L.deleteBottle(q, o.id)); touch(o.id, null); }
      else if (op === 5 && d.diapers.length) { const o = pick(d.diapers); p.do((q) => L.deleteDiaper(q, o.id)); touch(o.id, null); }
      else if (op === 6) p.do((q) => (q.running ? Alt.stopRunning(q, Math.max(p.now(), q.running.start)) : Alt.startRunning(q, p.now())));
      else if (op === 7) p.do((q) => Alt.toggleRunningSide(q, pick(['L', 'R'])));
      else if (op === 8 && d.entries.length) { const o = pick(d.entries); p.do((q) => Alt.deleteEntry(q, o.id)); touch(o.id, null); }
    };
    net.hook = async () => { if (rnd() < 0.3) act(pick(phones)); };
    for (let i = 0; i < 120; i++) {
      clock.t += Math.floor(rnd() * 3 * MIN);
      const p = pick(phones);
      if (rnd() < 0.55) act(p); else if (rnd() < 0.1) await Promise.all([p.sync(), pick(phones).sync()]); else await p.sync();
    }
    net.mode = 'an'; net.lost = null; net.hook = null;
    for (let k = 0; k < 3; k++) for (const p of phones) assert.equal((await p.sync()).ok, true);
    // Uhren, die weit auseinander begannen, laufen jede auf ihrem Handy weiter – erst beendet jeder seine
    for (const p of phones) assert.deepEqual([p.db.entries, p.db.diapers, p.db.bottles], [phones[0].db.entries, phones[0].db.diapers, phones[0].db.bottles], `Spiel ${game}, ${p.name}`);
    for (let k = 0; k < 4; k++) for (const p of phones) { if (p.db.running && k) p.stop(); assert.equal((await p.sync()).ok, true); }
    for (const p of phones) await p.sync();
    for (const p of phones) same(phones[0], p, `Spiel ${game}, ${p.name}`);
    const all = new Map([...phones[0].db.bottles.map((x) => [x.id, x.ml]), ...phones[0].db.diapers.map((x) => [x.id, x.kind]), ...phones[0].db.entries.map((x) => [x.id, x.side])]);
    // („uhr-…“ entsteht aus der gemeinsamen Uhr und kann von mehreren Handys kommen – da zählt nur, dass alle gleich sind)
    for (const [id, o] of alone) if (!o.shared && !id.startsWith('uhr-')) assert.equal(all.has(id) ? all.get(id) : null, o.value, `Spiel ${game}: ${id}`);
    for (const p of phones) { const st = G.load(p.s); assert.deepEqual([st.zeit, st.weg], [{}, {}], 'nichts offen'); }
    const d = phones[0].db;
    assert.equal(store.families()[0].eintraege, d.entries.length + d.diapers.length + d.bottles.length + (d.running ? 1 : 0), 'Server hat dasselbe');
    // die Ansehen-Seite sieht dasselbe
    const v = await G.read(phones[0].env(), fam.read, 0);
    assert.deepEqual([v.db.entries, v.db.diapers, v.db.bottles, v.db.running], [d.entries, d.diapers, d.bottles, d.running]);
  }
});

await test('Über das echte Netz: Anmeldung, Rechte, Grenzen, nur erlaubte Seiten', async () => {
  const store = openStore(':memory:');
  const fam = store.addFamily('Probe');
  let fine = true;
  const server = createServer(store, { origins: ['https://app.test'], perMinute: 60, healthy: () => fine });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const env = { storage: new Mem(), server: base, fetch: globalThis.fetch, now: () => Date.now() };
  const post = (code, body, headers = {}) => fetch(base + '/abgleich', { method: 'POST', headers: { Authorization: 'Bearer ' + code, 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  try {
    assert.deepEqual(await (await fetch(base + '/gesund')).json(), { ok: true, stand: L.SCHEMA });
    assert.equal((await fetch(base + '/')).status, 404);
    const mark = store.find(fam.code).mark;
    assert.match(mark, /^[0-9a-f]{12}$/);
    assert.deepEqual(await G.check(env, showCode(fam.code)), { ok: true, write: true, family: mark, names: ['Mama', 'Papa', 'Oma', 'Opa'] });
    assert.deepEqual(await G.check(env, fam.read), { ok: true, write: false, family: mark, names: [] });   // wer nur ansieht, braucht keine Auswahl
    assert.deepEqual(await G.check(env, 'ABCD'), { ok: false, error: 'code' });
    // ganzer Weg über echtes Netz
    L.save(env.storage, (() => { const d = L.emptyDb(); L.addBottle(d, { time: Date.now() - HOUR, ml: 60 }); return d; })());
    G.store(env.storage, G.blank(fam.code, 'Mama'));
    assert.deepEqual(await G.sync(env), { ok: true, changed: false, error: '' });
    const v = await G.read(env, fam.read, Date.now() - 2 * HOUR), d2 = L.emptyDb();
    assert.deepEqual([v.db.bottles.length, Object.values(v.von)], [1, ['Mama']]);
    // ältere werden nicht mitgeschickt – nur das jeweils Neueste, damit „zuletzt“ stimmt
    L.addBottle(d2, { time: Date.now() - 40 * 24 * HOUR, ml: 31 });
    assert.equal((await post(fam.code, { aenderungen: d2.bottles.map((b) => ({ id: b.id, art: 'P', daten: { time: b.time, ml: b.ml }, basis: 0, zeit: 1 })) })).status, 200);
    assert.deepEqual((await G.read(env, fam.read, Date.now())).db.bottles.map((b) => b.ml), [60]);
    // nur ansehen darf nichts ändern
    assert.equal((await post(fam.read, { seit: 0, aenderungen: [] })).status, 403);
    const seenBy = async (c) => (await (await fetch(base + '/stand?ab=0', { headers: { Authorization: 'Bearer ' + c } })).json()).ansehen;
    assert.deepEqual([await seenBy(fam.read), await seenBy(fam.code)], ['', fam.read]);
    assert.equal(G.load(env.storage).ansehen, fam.read);
    assert.equal((await post(fam.code, 'kein json')).status, 400);
    assert.equal((await post(fam.code, { aenderungen: 'x' })).status, 400);
    assert.equal((await post(fam.code, { aenderungen: Array(1001).fill({}) })).status, 400);
    const big = await post(fam.code, '"' + 'x'.repeat(2.2 * 1024 * 1024) + '"').then((r) => r.status, () => 'abgebrochen');
    assert.ok(big === 413 || big === 'abgebrochen', String(big));
    // Browser: nur die eigenen Seiten dürfen zugreifen
    const pre = await fetch(base + '/abgleich', { method: 'OPTIONS', headers: { Origin: 'https://app.test' } });
    assert.deepEqual([pre.status, pre.headers.get('access-control-allow-origin'), /Authorization/.test(pre.headers.get('access-control-allow-headers'))], [204, 'https://app.test', true]);
    assert.equal((await fetch(base + '/gesund', { headers: { Origin: 'https://fremd.test' } })).headers.get('access-control-allow-origin'), null);
    // Datenbank beschädigt: nichts mehr annehmen, aber Bescheid geben
    fine = false;
    assert.deepEqual([(await fetch(base + '/gesund')).status, (await post(fam.code, { aenderungen: [] })).status, (await G.sync(env)).error], [500, 503, 'server']);
    fine = true;
    // Ein altes Handy im selben Haushalt fragt mit seinem abgelaufenen Code immer wieder nach: sperrt niemanden aus
    for (let i = 0; i < 25; i++) assert.equal((await post('0000-0000-0000-000' + (i % 3), { aenderungen: [] })).status, 401);
    assert.equal((await post(fam.code, { aenderungen: [] })).status, 200);
    // Dauerfeuer wird gebremst
    let last = 0;
    for (let i = 0; i < 60; i++) last = (await post(fam.code, { aenderungen: [] })).status;
    assert.equal(last, 429);
  } finally { await new Promise((r) => { server.close(r); server.closeAllConnections(); }); store.close(); }
});

await test('Namen: übliche von Anfang an, neue kommen dazu, jede Änderung gehört dem, der sie gemacht hat', async () => {
  const { store, fam, net, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); await b.join(fam.code);
  assert.deepEqual(store.names(fam.nr), ['Mama', 'Papa', 'Oma', 'Opa']);
  const rename = (p, name) => { const st = G.load(p.s); st.name = name; G.store(p.s, st); };
  // ohne Netz: Mama trägt ein, gibt das Handy weiter, Tante Ida trägt ein und löscht
  net.mode = 'aus';
  const one = a.bottle('2026-12-21T08:00', 60), gone = a.bottle('2026-12-21T09:00', 70);
  await a.sync();
  rename(a, 'Tante Ida');
  a.do((d) => L.updateBottle(d, one.id, { time: one.time, ml: 65 }));   // eingetragen hat es trotzdem Mama
  const two = a.bottle('2026-12-21T10:00', 80);
  a.do((d) => L.deleteBottle(d, gone.id));
  await a.sync();
  net.mode = 'an';
  await a.sync(); await b.sync();
  assert.deepEqual([G.load(b.s).stand[one.id][2], G.load(b.s).stand[two.id][2]], ['Mama', 'Tante Ida']);
  assert.deepEqual(b.db.bottles.map((x) => x.ml).sort(), [65, 80]);
  assert.deepEqual(G.load(a.s).wer, {}, 'nach dem Abgleich ist nichts mehr zu merken');
  assert.deepEqual(store.names(fam.nr), ['Mama', 'Papa', 'Oma', 'Opa', 'Tante Ida']);
  // gleiche Namen nicht doppelt, Unsinn wird bereinigt, nicht endlos viele
  rename(b, 'tante ida'); b.bottle('2026-12-21T11:00', 30); await b.sync();
  assert.equal(store.names(fam.nr).length, 5);
  rename(b, '<b>Opa  Heinz</b>\n'); b.bottle('2026-12-21T11:10', 30); await b.sync();
  assert.equal(store.names(fam.nr).at(-1), 'b Opa Heinz /b');
  for (let i = 0; i < 20; i++) { rename(b, 'Gast ' + i); b.bottle('2026-12-21T11:' + (20 + i), 30); await b.sync(); }
  assert.equal(store.names(fam.nr).length, 12);
  // von Hand festlegen
  assert.deepEqual(store.setNames(fam.nr, ['Anna', ' Ben ', 'anna', '']), ['Anna', 'Ben']);
  assert.deepEqual([store.names(fam.nr), store.setNames(99, ['x'])], [['Anna', 'Ben'], null]);
});

await test('Neue Codes: die alten gelten sofort nicht mehr, die Einträge bleiben', async () => {
  const { store, fam, phones: [a, b] } = setup('Mama', 'Oma');
  await a.join(fam.code); a.bottle('2026-12-21T08:00', 60); await a.sync();
  const p = store.renewCodes(fam.nr);
  assert.equal((await a.sync()).error, 'code');
  assert.equal(a.db.bottles.length, 1);
  assert.equal(store.find(fam.read), null);
  await b.join(p.code);
  assert.equal(b.db.bottles.length, 1);
  assert.equal(store.renewCodes(99), null);
  // dasselbe Tagebuch bleibt erkennbar, ein anderes ist ein anderes
  const mark = store.find(p.code).mark;
  assert.equal(G.load(b.s).familie, mark);
  assert.equal(G.load(a.s).familie, mark, 'auch auf dem Handy mit dem alten Code');
  assert.notEqual(store.find(store.addFamily('Andere').code).mark, mark);
});

console.log(`${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
