// Prüft das gemeinsame Tagebuch: mehrere simulierte Handys, ein echter Server (server/server.mjs) mit Datenbank im Speicher.
// Aufruf: TZ=Europe/Berlin node werkzeuge/test-abgleich.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { openStore, createServer, loadSecret, showCode, normCode } from '../server/server.mjs';

for (const f of ['logic.js', 'abgleich.js']) vm.runInThisContext(fs.readFileSync(new URL('../docs/' + f, import.meta.url), 'utf8'), { filename: f });
const L = globalThis.StillenLogic, G = globalThis.StillenAbgleich;
const MIN = 60000, HOUR = 60 * MIN;
const t = (s) => new Date(s).getTime();

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.log('FEHLER:', name, '\n   ', String(e.stack).split('\n').slice(0, 14).join('\n    ')); }
}

class Mem {
  constructor() { this.m = new Map(); this.fail = ''; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { if (this.fail && k === this.fail) throw new Error('voll'); this.m.set(k, String(v)); }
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
      res = reply(200, { ...store.sync(f.nr, JSON.parse(opts.body), net.now()), ansehen: f.read, familie: f.mark });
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
  join(code) { G.store(this.s, G.blank(normCode(code), this.name)); return this.sync(); }
  sync() { return G.sync(this.env()); }
  get db() { return L.load(this.s).db; }
  // genau wie mutate() in app.js
  do(fn) {
    const before = L.load(this.s).db, next = L.load(this.s).db;
    const r = fn(next);
    if (!r) return r;
    L.save(this.s, next);
    const st = G.load(this.s);
    if (st) { G.note(st, before, next, this.now()); G.store(this.s, st); }
    return r;
  }
  feed(start, end, side = 'L') { return this.do((d) => L.addEntry(d, { start: t(start), end: t(end), side })); }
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
  mama.do((d) => L.startRunning(d, clock.t));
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
  a.do((d) => L.startRunning(d, clock.t));
  await a.sync(); await b.sync();
  assert.equal(b.db.running.start, a.db.running.start);
  clock.t += 5 * MIN;
  a.do((d) => L.toggleRunningSide(d, 'R'));
  await a.sync(); await b.sync();
  assert.equal(b.db.running.side, 'R');
  clock.t += 10 * MIN;
  a.do((d) => L.stopRunning(d, clock.t));
  clock.t += 2000;
  b.do((d) => L.stopRunning(d, clock.t));     // noch nicht abgeglichen
  await a.sync(); await b.sync(); await a.sync();
  same(a, b);
  assert.equal(a.db.running, null);
  assert.equal(a.db.entries.length, 1, 'aus einer Uhr wird ein Eintrag');
  assert.equal(a.db.entries[0].side, 'R');
  // Rückgängig nach „Fertig“: Uhr läuft bei beiden weiter
  const e = a.db.entries[0];
  clock.t += 1000;
  a.do((d) => L.deleteEntry(d, e.id) && L.restoreRunning(d, { start: e.start, side: e.side }));
  await a.sync(); await b.sync();
  same(a, b);
  assert.deepEqual([b.db.entries.length, b.db.running.start], [0, e.start]);
  clock.t += MIN;
  a.do((d) => L.stopRunning(d, clock.t));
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
      else if (op === 2) { const x = p.do((q) => L.addEntry(q, { start: at, end: at + 20 * MIN, side: pick(['L', 'R', '']) })); if (x) touch(x.id, x.side); }
      else if (op === 3 && d.bottles.length) { const o = pick(d.bottles), ml = 10 + Math.floor(rnd() * 200); if (p.do((q) => L.updateBottle(q, o.id, { time: o.time, ml }))) touch(o.id, ml); }
      else if (op === 4 && d.bottles.length) { const o = pick(d.bottles); p.do((q) => L.deleteBottle(q, o.id)); touch(o.id, null); }
      else if (op === 5 && d.diapers.length) { const o = pick(d.diapers); p.do((q) => L.deleteDiaper(q, o.id)); touch(o.id, null); }
      else if (op === 6) p.do((q) => (q.running ? L.stopRunning(q, Math.max(p.now(), q.running.start)) : L.startRunning(q, p.now())));
      else if (op === 7) p.do((q) => L.toggleRunningSide(q, pick(['L', 'R'])));
      else if (op === 8 && d.entries.length) { const o = pick(d.entries); p.do((q) => L.deleteEntry(q, o.id)); touch(o.id, null); }
    };
    net.hook = async () => { if (rnd() < 0.3) act(pick(phones)); };
    for (let i = 0; i < 120; i++) {
      clock.t += Math.floor(rnd() * 3 * MIN);
      const p = pick(phones);
      if (rnd() < 0.55) act(p); else if (rnd() < 0.1) await Promise.all([p.sync(), pick(phones).sync()]); else await p.sync();
    }
    net.mode = 'an'; net.lost = null; net.hook = null;
    for (let k = 0; k < 3; k++) for (const p of phones) assert.equal((await p.sync()).ok, true);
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
  const server = createServer(store, { origins: ['https://app.test'], failures: 5 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const env = { storage: new Mem(), server: base, fetch: globalThis.fetch, now: () => Date.now() };
  const post = (code, body, headers = {}) => fetch(base + '/abgleich', { method: 'POST', headers: { Authorization: 'Bearer ' + code, 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  try {
    assert.deepEqual(await (await fetch(base + '/gesund')).json(), { ok: true });
    assert.equal((await fetch(base + '/')).status, 404);
    const mark = store.find(fam.code).mark;
    assert.match(mark, /^[0-9a-f]{12}$/);
    assert.deepEqual(await G.check(env, showCode(fam.code)), { ok: true, write: true, family: mark });
    assert.deepEqual(await G.check(env, fam.read), { ok: true, write: false, family: mark });
    assert.deepEqual(await G.check(env, 'ABCD'), { ok: false, error: 'code' });
    // ganzer Weg über echtes Netz
    L.save(env.storage, (() => { const d = L.emptyDb(); L.addBottle(d, { time: Date.now() - HOUR, ml: 60 }); return d; })());
    G.store(env.storage, G.blank(fam.code, 'Mama'));
    assert.deepEqual(await G.sync(env), { ok: true, changed: false, error: '' });
    const v = await G.read(env, fam.read, Date.now() - 2 * HOUR);
    assert.deepEqual([v.db.bottles.length, Object.values(v.von)], [1, ['Mama']]);
    assert.equal((await G.read(env, fam.read, Date.now())).db.bottles.length, 0, 'ältere werden nicht mitgeschickt');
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
    // Codes erraten: nach wenigen Versuchen ist Schluss
    let last = 0;
    for (let i = 0; i < 8; i++) last = (await post('0000-0000-0000-000' + i, { aenderungen: [] })).status;
    assert.equal(last, 429);
  } finally { await new Promise((r) => { server.close(r); server.closeAllConnections(); }); store.close(); }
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
