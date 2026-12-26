// Prüft die Logik der App. Aufruf: TZ=Europe/Berlin node werkzeuge/test-logik.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const code = fs.readFileSync(new URL('../docs/logic.js', import.meta.url), 'utf8');
vm.runInThisContext(code, { filename: 'logic.js' });
const L = globalThis.StillenLogic;
vm.runInThisContext(fs.readFileSync(new URL('../docs/anleitung.js', import.meta.url), 'utf8'), { filename: 'anleitung.js' });
const A = globalThis.StillenAnleitung;

// Bis 1.3.9 gab es die Stilluhr. Handys mit dieser Fassung tragen damit weiter ein, und was damals gespeichert wurde, darf
// nie verloren gehen: Dafür kommt hier der echte Code von damals aus dem Verlauf dran.
const code139 = execFileSync('git', ['-C', fileURLToPath(new URL('..', import.meta.url)), 'show', 'b327f9d:docs/logic.js'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
vm.runInThisContext(code139, { filename: 'logic-1.3.9.js' });
const Alt = globalThis.StillenLogic;
globalThis.StillenLogic = L;
assert.match(Alt.BUILD, /^1\.3\.9-/);
assert.notEqual(Alt, L);

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.log('FEHLER:', name, '\n   ', e.message); }
}

class Mem {
  constructor(quota = Infinity) { this.m = new Map(); this.quota = quota; this.silent = false; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) {
    if (this.silent) return;
    v = String(v);
    let size = 0;
    for (const [kk, vv] of this.m) if (kk !== k) size += kk.length + vv.length;
    if (size + k.length + v.length > this.quota) { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; }
    this.m.set(k, v);
  }
  removeItem(k) { this.m.delete(k); }
}

const t = (s) => new Date(s).getTime(); // ohne Z = Ortszeit
const MIN = 60000;

assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'Europe/Berlin', 'Bitte mit TZ=Europe/Berlin starten');

/* ---------- Texte ---------- */
test('Uhrzeit und Datum', () => {
  assert.equal(L.clock(t('2026-12-19T04:05:09')), '04:05');
  assert.equal(L.dateValue(t('2026-12-19T23:59:59')), '2026-12-19');
  assert.equal(L.minutesBetween(t('2026-12-19T14:05:40'), t('2026-12-19T14:30:10')), 25);
  assert.equal(L.minutesBetween(t('2026-12-19T14:05:59'), t('2026-12-19T14:06:00')), 1);
});
test('Dauer-Texte', () => {
  assert.equal(L.durText(0), 'unter 1 Min');
  assert.equal(L.durText(25), '25 Min');
  assert.equal(L.durText(60), '1 Std');
  assert.equal(L.durText(65), '1 Std 5 Min');
  assert.equal(L.gapText(160), '2:40');
  assert.equal(L.gapText(0), '0:00');
  assert.equal(L.gapText(null), '–');
  assert.equal(L.gapText(5999), '99:59');
  assert.equal(L.gapText(6000), '4 Tg');
  assert.equal(L.gapText(25010), '17 Tg');
  assert.equal(L.gapText(-5), '0:00');
  assert.equal(L.sinceText(0), 'gerade eben');
  assert.equal(L.sinceText(135), '2 Std 15 Min');
});
test('Tagesnamen', () => {
  const now = t('2026-12-19T00:30');
  assert.equal(L.dayLabel(t('2026-12-19T00:10'), now), 'Heute');
  assert.equal(L.dayLabel(t('2026-12-18T23:50'), now), 'Gestern');
  assert.equal(L.dayLabel(t('2026-12-17T10:00'), now), 'Do, 17. Dez.');
  assert.equal(L.dayLabel(t('2025-12-31T10:00'), now), 'Mi, 31. Dez. 2025');
  assert.equal(L.dayLabel(t('2026-03-28T23:30'), t('2026-03-29T12:00')), 'Gestern'); // Zeitumstellung
  assert.equal(L.dayLabel(t('2026-10-24T23:30'), t('2026-10-25T23:30')), 'Gestern'); // Zeitumstellung
  assert.equal(L.longDate(t('2026-12-02T10:00')), '2. Dez. 2026');
});
test('Seiten und Sicherungs-Text', () => {
  assert.deepEqual(['L', 'R', 'LR', '', '?'].map(L.sideText), ['Links', 'Rechts', 'Beide Seiten', '', '']);
  assert.equal(L.backupText(0, Date.now()), 'noch nie');
  const now = t('2026-12-19T09:00');
  assert.equal(L.backupText(t('2026-12-19T01:00'), now), 'heute');
  assert.equal(L.backupText(t('2026-12-18T23:00'), now), 'gestern');
  assert.equal(L.backupText(t('2026-12-09T10:00'), now), 'vor 10 Tagen');
});

/* ---------- Formular ---------- */
test('Formular ohne gewähltes Datum: die App findet den passenden Tag', () => {
  const N = (now, date, time) => { const r = L.buildMoment({ date, time }, null, t(now)); return r.error || [r.time, r.date]; };
  // nachts um 00:15 nachtragen; im Datumsfeld steht noch gestern
  assert.deepEqual(N('2026-12-19T00:15:20', '2026-12-18', '23:55'), [t('2026-12-18T23:55'), '2026-12-18']);
  assert.deepEqual(N('2026-12-19T00:15:20', '2026-12-18', '00:02'), [t('2026-12-19T00:02'), '2026-12-19'], 'heute, nicht 24 Stunden früher');
  // Uhrzeit weit später als jetzt: Das war gestern Abend. Nur wenig später: eher ein Versehen – nachfragen statt „gestern“ annehmen
  assert.deepEqual(N('2026-12-19T09:00', '2026-12-19', '22:00'), [t('2026-12-18T22:00'), '2026-12-18']);
  assert.match(N('2026-12-19T09:00', '2026-12-19', '10:00'), /Zukunft/);
  assert.match(N('2026-12-19T09:00', '2026-12-19', '15:00'), /Zukunft/, 'genau 6 Stunden voraus');
  assert.deepEqual(N('2026-12-19T09:00', '2026-12-19', '15:01'), [t('2026-12-18T15:01'), '2026-12-18']);
  // spät abends etwas von heute früh nachtragen: heute
  assert.deepEqual(N('2026-12-19T23:30', '2026-12-19', '00:30'), [t('2026-12-19T00:30'), '2026-12-19']);
  // Datum von Hand gewählt: bleibt
  const r = L.buildMoment({ date: '2026-12-17', time: '10:00', dateFixed: true }, null, t('2026-12-19T09:00'));
  assert.deepEqual([r.time, r.date], [t('2026-12-17T10:00'), '2026-12-17']);
});
test('Große Korrekturen bleiben am Tag, der im Formular steht', () => {
  const M = (now, o, time) => { const r = L.buildMoment({ date: L.dateValue(t(o)), time }, t(o), t(now)); return r.error || r.time; };
  // falscher Eintrag erwischt: morgens ↔ abends, auch genau 12 Stunden
  assert.equal(M('2026-12-19T21:00', '2026-12-19T06:00', '19:00'), t('2026-12-19T19:00'));
  assert.equal(M('2026-12-19T21:00', '2026-12-19T06:00', '18:00'), t('2026-12-19T18:00'));
  assert.equal(M('2026-12-19T21:05', '2026-12-19T20:40', '08:10'), t('2026-12-19T08:10'), 'nicht „liegt in der Zukunft“');
  assert.equal(M('2026-12-19T21:05', '2026-12-19T08:00', '20:30'), t('2026-12-19T20:30'), 'nicht gestern');
  assert.match(M('2026-12-19T21:05', '2026-12-19T08:00', '22:00'), /Zukunft/);
  // älterer Eintrag: bleibt an seinem Tag
  assert.equal(M('2026-12-19T15:00', '2026-12-10T14:00', '02:00'), t('2026-12-10T02:00'));
  assert.equal(M('2026-12-19T15:00', '2026-12-10T14:00', '23:00'), t('2026-12-10T23:00'));
  assert.equal(M('2026-12-19T10:00', '2026-12-18T23:00', '08:00'), t('2026-12-18T08:00'), 'gezeigter Tag gilt');
  assert.equal(M('2026-12-19T22:00', '2026-12-19T07:10', '20:10'), t('2026-12-19T20:10'));
  assert.equal(M('2026-12-19T21:05', '2026-12-19T21:00:12', '08:30'), t('2026-12-19T08:30'));
  assert.match(M('2026-12-19T21:05', '2026-12-19T08:00', '23:00'), /Zukunft/);
  assert.equal(M('2026-12-19T09:00', '2026-12-18T23:50', '08:30'), t('2026-12-18T08:30'));
  // kleine Korrektur über Mitternacht: der Tag wechselt mit, in beide Richtungen
  assert.equal(M('2026-12-19T08:00', '2026-12-18T23:55:30', '00:02'), t('2026-12-19T00:02'));
  assert.equal(M('2026-12-19T08:00', '2026-12-19T00:02', '23:55'), t('2026-12-18T23:55'));
  // … führt sie in die Zukunft: ablehnen statt einen Tag zurückspringen
  assert.match(M('2026-12-19T00:20', '2026-12-18T23:50:10', '00:30'), /Zukunft/);
  assert.match(M('2026-12-19T15:00', '2026-12-19T14:00', '15:30'), /Zukunft/);
});
test('Geänderte Uhrzeit: abgelehnt wird nur echte Zukunft, der Tag wechselt nur bei kleiner Korrektur', () => {
  let seed = 5;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 40000; i++) {
    const now = t('2026-12-19T12:00') + Math.floor((rnd() - 0.5) * 48 * 3600) * 1000;
    const orig = now - Math.floor(rnd() * 96 * 3600) * 1000;
    const h = Math.floor(rnd() * 24), mi = Math.floor(rnd() * 60), time = L.pad(h) + ':' + L.pad(mi);
    const r = L.buildMoment({ date: L.dateValue(orig), time }, orig, now);
    const at = (k) => { const x = new Date(orig); x.setDate(x.getDate() + k); x.setHours(h, mi, 0, 0); return x.getTime(); };
    const info = `${new Date(orig).toString()} → ${time}, jetzt ${new Date(now).toString()}`;
    if (r.error) {
      const nearFuture = [at(-1), at(0), at(1)].some((x) => Math.abs(x - orig) <= 3 * 3600000 && x > now);
      assert.ok(at(0) > now || nearFuture, 'unnötig abgelehnt: ' + info);
    } else {
      assert.ok(r.time <= now, 'Zukunft gespeichert: ' + info);
      assert.ok(r.time === at(0) || Math.abs(r.time - orig) <= 3 * 3600000 || L.clock(r.time) === L.clock(orig), 'Tag gewechselt: ' + info);
    }
  }
});
test('Zeitumstellung im Herbst: doppelte Stunde', () => {
  const z = (s) => new Date(s).getTime();
  const now = z('2026-10-25T12:00:00+01:00');
  const M = (time, orig, at = now, fixed = false) => L.buildMoment({ date: '2026-10-25', time, dateFixed: fixed }, orig, at).time;
  // Eintrag in der zweiten 2-Uhr-Stunde: unverändert speichern verschiebt nichts
  const late = z('2026-10-25T02:30:15+01:00'), early = z('2026-10-25T02:30:15+02:00');
  assert.deepEqual([M('02:30', late), M('02:30', late, now, true), M('02:30', early), M('02:30', early, now, true)], [late, late, early, early]);
  // geändert: bleibt in derselben der beiden Stunden
  assert.equal(M('02:35', late), z('2026-10-25T02:35:00+01:00'));
  assert.equal(M('02:25', early), z('2026-10-25T02:25:00+02:00'));
  // neu eintragen: das Vorkommen, das am nächsten an jetzt liegt und nicht in der Zukunft
  assert.equal(M('02:30', null, z('2026-10-25T02:40:00+01:00')), z('2026-10-25T02:30:00+01:00'));
  assert.equal(M('02:30', null, z('2026-10-25T02:40:00+02:00')), z('2026-10-25T02:30:00+02:00'));
  assert.equal(M('02:50', null, z('2026-10-25T02:40:00+01:00')), z('2026-10-25T02:50:00+02:00'), 'in der zweiten Stunde: 02:50 war es schon einmal');
  // Frühjahr: 02:30 gibt es nicht – kein Absturz, nichts in der Zukunft
  const noon = z('2026-03-29T12:00:00+02:00'), r = L.buildMoment({ date: '2026-03-29', time: '02:30' }, null, noon);
  assert.equal(r.error, undefined);
  assert.ok(r.time <= noon && r.date === '2026-03-29');
  // Abstand über die Umstellung: 02:50 (Sommerzeit) bis 02:10 (Winterzeit) sind 20 Minuten
  const db = L.emptyDb();
  L.addBottle(db, { time: z('2026-10-25T02:50:00+02:00'), ml: 60 });
  L.addBottle(db, { time: z('2026-10-25T02:10:00+01:00'), ml: 70 });
  assert.deepEqual(L.groupDays(db.bottles, [], now, 7).groups[0].rows.map((x) => [x.bottle.ml, x.gap]), [[70, 20], [60, null]]);
});
test('Unverändert speichern ändert nie etwas (Stichproben rund ums Jahr)', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const centers = [t('2026-10-25T02:30'), t('2026-03-29T02:30'), t('2026-12-31T23:50'), t('2026-07-01T12:00'), t('2027-10-31T02:30')];
  for (let i = 0; i < 30000; i++) {
    const c = centers[i % centers.length];
    const at = c + Math.floor((rnd() - 0.5) * 6 * 3600) * 1000;
    const now = at + Math.floor(rnd() * 72 * 3600) * 1000 + 60000;
    for (const fixed of [false, true]) {
      const m = L.buildMoment({ date: L.dateValue(at), time: L.clock(at), dateFixed: fixed }, at, now);
      assert.deepEqual([m.time, m.date, m.error], [at, L.dateValue(at), undefined], new Date(at).toISOString());
    }
  }
});
test('Neu eintragen landet nie in der Zukunft und nie mehr als einen Tag zurück', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const centers = [t('2026-10-25T02:30'), t('2026-03-29T02:30'), t('2026-12-19T00:10'), t('2026-07-01T12:00')];
  for (let i = 0; i < 20000; i++) {
    const now = centers[i % centers.length] + Math.floor((rnd() - 0.5) * 8 * 3600) * 1000;
    const h = Math.floor(rnd() * 24), mi = Math.floor(rnd() * 60);
    const time = L.pad(h) + ':' + L.pad(mi);
    const m = L.buildMoment({ date: L.dateValue(now), time }, null, now);
    // dieselbe Uhrzeit heute (alle Vorkommen, falls die Stunde doppelt ist)
    const today = new Date(now); today.setHours(h, mi, 0, 0);
    const ahead = today.getTime() - now;
    if (m.error) {
      // abgelehnt wird nur, was heute noch bevorsteht und höchstens 6 Stunden (plus doppelte Stunde) entfernt ist
      assert.ok(ahead > -3600000 && ahead <= 7 * 3600000, `${time} um ${new Date(now).toISOString()} abgelehnt`);
      continue;
    }
    assert.ok(m.time <= now && now - m.time < 25 * 3600000, `${time} um ${new Date(now).toISOString()} → ${new Date(m.time).toISOString()}`);
    assert.equal(m.date, L.dateValue(m.time));
  }
});
test('Formular: kaputte Eingaben', () => {
  const now = t('2026-12-19T15:00'), E = (date, time) => L.buildMoment({ date, time }, null, now).error;
  assert.equal(E('', '14:05'), 'Bitte ein Datum wählen.');
  assert.equal(E('2026-12-19', ''), 'Bitte die Uhrzeit wählen.');
  for (const [date, time] of [['2026-12-19', '25:00'], ['2026-12-19', '14:60'], ['2026-02-31', '10:00'], ['1990-01-01', '10:00'], ['19.12.2026', '10:00']]) assert.ok(E(date, time), date + ' ' + time);
  assert.ok(L.buildMoment({}, null, now).error);
  assert.equal(E('2026-12-19', '14:05:00'), undefined);
  assert.equal(E('2026-12-19', '14:05:00.000'), undefined);
});

/* ---------- Speichern ---------- */
function sample(n, base = t('2026-12-19T12:00')) {
  const db = L.emptyDb();
  for (let i = 0; i < n; i++) Alt.addEntry(db, { start: base - i * 3 * 3600000, end: base - i * 3 * 3600000 + 20 * MIN, side: i % 2 ? 'L' : 'R' });
  return db;
}
test('Leerer Speicher', () => {
  const r = L.load(new Mem());
  assert.equal(r.source, 'empty');
  assert.equal(r.db.entries.length, 0);
  assert.equal(r.db.running, null);
});
test('Speichern und Laden', () => {
  const s = new Mem();
  const db = sample(3);
  db.running = { start: t('2026-12-19T13:00'), side: 'L' };
  db.settings.target = 180;
  assert.equal(L.save(s, db), true);
  const r = L.load(s);
  assert.equal(r.source, 'main');
  assert.deepEqual(r.db.entries, db.entries);
  assert.deepEqual(r.db.running, db.running);
  assert.equal(r.db.settings.target, 180);
  assert.equal(L.save(s, r.db), false, 'unverändert wird nicht geschrieben');
});
test('Vorherige Kopie und Wiederherstellung', () => {
  const s = new Mem();
  const a = sample(2); L.save(s, a);
  const b = sample(3); L.save(s, b);
  assert.equal(JSON.parse(s.getItem(L.KEY_PREV)).entries.length, 2);
  s.setItem(L.KEY, '{kaputt');
  const r = L.load(s);
  assert.equal(r.source, 'prev');
  assert.equal(r.corrupt, '{kaputt');
  assert.equal(r.db.entries.length, 2);
  L.save(s, r.db, { allowShrink: true });
  assert.equal(L.load(s).source, 'main');
  assert.equal(JSON.parse(s.getItem(L.KEY_PREV)).entries.length, 2, 'kaputter Stand landet nicht in der Kopie');
});
test('Alles kaputt', () => {
  const s = new Mem();
  s.setItem(L.KEY, 'null');
  s.setItem(L.KEY_PREV, '[1,2]');
  const r = L.load(s);
  assert.equal(r.source, 'lost');
  assert.equal(r.db.entries.length, 0);
});
test('Schutz gegen Verschwinden', () => {
  const s = new Mem();
  L.save(s, sample(5));
  assert.throws(() => L.save(s, sample(3)), (e) => e.code === 'shrink');
  assert.equal(L.load(s).db.entries.length, 5);
  assert.equal(L.save(s, sample(4)), true);
  assert.equal(L.save(s, sample(1), { allowShrink: true }), true);
});
test('Neuere Version wird nicht überschrieben', () => {
  const s = new Mem();
  s.setItem(L.KEY, JSON.stringify({ v: L.SCHEMA + 1, entries: [] }));
  assert.equal(L.load(s).tooNew, true);
  assert.throws(() => L.save(s, sample(1)), (e) => e.code === 'too-new');
});
test('Speicher voll', () => {
  const s = new Mem(4000);
  L.save(s, sample(5));
  L.save(s, sample(6));
  const before = s.getItem(L.KEY);
  assert.throws(() => L.save(s, sample(60)), (e) => e.code === 'quota');
  assert.equal(s.getItem(L.KEY), before, 'alter Stand bleibt');
});
test('Speichern ohne Wirkung wird bemerkt', () => {
  const s = new Mem();
  s.silent = true;
  assert.throws(() => L.save(s, sample(1)), (e) => e.code === 'verify');
});
test('Müll wird aussortiert', () => {
  for (const raw of [null, [], 'x', 5, { entries: 'x' }, { entries: [null, 1, 'a', {}] }]) {
    const db = L.normalizeDb(raw);
    assert.equal(db.entries.length, 0);
  }
  const db = L.normalizeDb({
    entries: [
      { id: 'a', start: t('2026-12-19T10:00'), end: t('2026-12-19T10:20') },
      { id: 'a', start: t('2026-12-19T11:00'), end: t('2026-12-19T11:20') },
      { id: 'b', start: t('2026-12-19T12:00'), end: t('2026-12-19T11:20') },
      { id: 'c', start: 5, end: 10 },
      { id: 'd e', start: String(t('2026-12-19T09:00')), end: t('2026-12-19T09:10'), side: 'X' }
    ],
    running: { start: null },
    settings: { target: 77 },
    lastBackup: 'gestern'
  });
  assert.equal(db.entries.length, 2);
  assert.equal(db.entries[0].id, 'a');
  assert.notEqual(db.entries[1].id, 'd e');
  assert.equal(db.entries[1].side, '');
  assert.equal(db.running, null);
  assert.equal(db.settings.target, 0);
  assert.equal(db.lastBackup, 0);
});

/* ---------- Was aus 1.3 übrig ist: Stillzeiten und eine laufende Uhr ---------- */
test('Eine laufende Uhr aus 1.3 lässt sich als Stillzeit ablegen (beim Wechsel in ein anderes Tagebuch)', () => {
  const db = L.emptyDb();
  assert.equal(L.stopRunning(db, t('2026-12-19T14:30:10')), null, 'es läuft keine');
  Alt.startRunning(db, t('2026-12-19T14:05:40'));
  Alt.toggleRunningSide(db, 'L');
  const e = L.stopRunning(db, t('2026-12-19T14:30:10'));
  assert.deepEqual([e.start, e.end, e.side, db.running, db.entries.length], [t('2026-12-19T14:05:40'), t('2026-12-19T14:30:10'), 'L', null, 1]);
  Alt.startRunning(db, t('2026-12-19T15:00'));
  const skew = L.stopRunning(db, t('2026-12-19T14:59'));
  assert.equal(skew.end, skew.start, 'Uhr zurückgestellt: Dauer 0');
});
test('Frühere Stillzeiten zum Nachlesen, nach Tagen', () => {
  const now = t('2026-12-26T10:00'), db = L.emptyDb();
  const add = (s, e, side = '') => Alt.addEntry(db, { start: t(s), end: t(e), side });
  assert.deepEqual(L.feedDays(db.entries, now), []);
  add('2026-12-25T08:10', '2026-12-25T08:30', 'L');
  add('2026-12-25T11:05', '2026-12-25T11:25');
  add('2026-12-24T23:50', '2026-12-25T00:10', 'LR');
  add('2026-12-26T06:00', '2026-12-26T06:15', 'R');
  assert.deepEqual(L.feedDays(db.entries, now), [
    { label: 'Heute', items: ['06:00–06:15 Rechts'] },
    { label: 'Gestern', items: ['11:05–11:25', '08:10–08:30 Links'] },
    { label: 'Do, 24. Dez.', items: ['23:50–00:10 Beide Seiten'] }]);
});
test('Der Speicher von 1.3.9 geht durch 2.0 verlustfrei hindurch, 1.3.9 liest ihn danach auch wieder', () => {
  assert.equal(L.SCHEMA, Alt.SCHEMA);
  assert.deepEqual([L.KEY, L.KEY_PREV, L.KEY_RESCUE], [Alt.KEY, Alt.KEY_PREV, Alt.KEY_RESCUE]);
  const s = new Mem(), old = Alt.load(s).db;
  for (let i = 0; i < 40; i++) {
    Alt.addEntry(old, { start: t('2026-12-20T06:00') + i * 97 * MIN, end: t('2026-12-20T06:18') + i * 97 * MIN, side: ['L', 'R', 'LR', ''][i % 4] });
    Alt.addBottle(old, { time: t('2026-12-20T07:00') + i * 131 * MIN, ml: 40 + i });
    Alt.addDiaper(old, { time: t('2026-12-20T07:10') + i * 113 * MIN, kind: ['N', 'S', 'NS'][i % 3] });
  }
  Alt.startRunning(old, t('2026-12-24T22:00:07'));
  Alt.toggleRunningSide(old, 'R');
  old.settings.target = 150;
  old.lastBackup = t('2026-12-22T09:00');
  Alt.save(s, old);
  const raw = s.getItem(L.KEY), db = L.load(s).db;
  assert.equal(JSON.stringify(db), JSON.stringify(old), 'genau derselbe Stand');
  assert.equal(L.save(s, db), false, 'Öffnen allein schreibt nichts');
  assert.equal(s.getItem(L.KEY), raw);
  // in 2.0 etwas eintragen, ändern, löschen: Stillzeiten und Uhr rührt das nicht an
  L.addBottle(db, { time: t('2026-12-26T09:00'), ml: 90 });
  L.updateBottle(db, db.bottles[3].id, { time: db.bottles[3].time, ml: 111 });
  L.deleteDiaper(db, db.diapers[0].id);
  L.save(s, db);
  for (const X of [L, Alt]) {
    const back = X.load(s);
    assert.deepEqual([back.source, back.tooNew], ['main', false]);
    assert.deepEqual(back.db.entries, old.entries);
    assert.deepEqual(back.db.running, old.running);
    assert.deepEqual([back.db.bottles.length, back.db.diapers.length, back.db.settings.target, back.db.lastBackup], [41, 39, 150, old.lastBackup]);
  }
  // Sicherungen gehen in beide Richtungen
  for (const [von, nach] of [[L, Alt], [Alt, L]]) {
    const p = nach.parseBackup(von.makeBackup(L.load(s).db, t('2026-12-26T10:00')));
    assert.deepEqual([p.error, p.entries.length, p.bottles.length, p.diapers.length, p.target], [undefined, 40, 41, 39, 150]);
    assert.deepEqual(p.entries, old.entries);
  }
  // auch hier gilt der Schutz: Ein Stand, in dem die Stillzeiten fehlen, wird nicht geschrieben
  const less = L.load(s).db;
  less.entries = [];
  assert.throws(() => L.save(s, less), (e) => e.code === 'shrink');
  assert.equal(L.load(s).db.entries.length, 40);
});

/* ---------- Sicherung ---------- */
test('Sicherung: erstellen, einlesen, zusammenführen', () => {
  const db = sample(4);
  db.settings.target = 150;
  const text = L.makeBackup(db, t('2026-12-19T15:00'));
  const p = L.parseBackup(text);
  assert.equal(p.entries.length, 4);
  assert.equal(p.target, 150);
  const other = sample(2);
  assert.equal(L.mergeEntries(other, p.entries), 2);
  assert.equal(other.entries.length, 4);
  assert.equal(L.mergeEntries(other, p.entries), 0, 'zweimal einlesen bringt nichts doppelt');
  const sameTime = p.entries.map((e) => ({ ...e, id: e.id + 'x' }));
  assert.equal(L.mergeEntries(other, sameTime), 0, 'gleiche Zeiten mit anderer Kennung');
  assert.ok(L.parseBackup('kein json').error);
  assert.ok(L.parseBackup('{"app":"anders","entries":[]}').error);
  assert.ok(L.parseBackup('[]').error);
  assert.equal(L.parseBackup(JSON.stringify({ v: 1, entries: db.entries })).entries.length, 4, 'roher Speicherstand geht auch');
});

/* ---------- Anzeige ---------- */
test('Verlauf nach Tagen mit Abständen', () => {
  const db = L.emptyDb();
  ['2026-12-19T09:00', '2026-12-19T06:10', '2026-12-18T23:40', '2026-12-18T20:00', '2026-12-16T08:00'].forEach((s, i) => L.addBottle(db, { time: t(s), ml: 60 + i }));
  const now = t('2026-12-19T10:00');
  const g = L.groupDays(db.bottles, [], now, 7);
  assert.deepEqual(g.groups.map((x) => x.label), ['Heute', 'Gestern', 'Mi, 16. Dez.']);
  assert.deepEqual(g.groups.map((x) => x.rows.length), [2, 2, 1]);
  assert.deepEqual(g.groups.map((x) => x.rows.map((r) => r.bottle.ml)), [[60, 61], [62, 63], [64]], 'neueste zuerst');
  assert.equal(g.groups[0].rows[0].gap, 170);
  assert.equal(g.groups[0].rows[1].gap, 390, 'Abstand über Mitternacht');
  assert.equal(g.groups[2].rows[0].gap, null);
  assert.equal(g.more, false);
  const g2 = L.groupDays(db.bottles, [], now, 2);
  assert.equal(g2.groups.length, 2);
  assert.equal(g2.more, true);
  assert.equal(g2.groups[1].rows[1].gap, 3600, 'Abstand zum nicht gezeigten Tag stimmt trotzdem');
});
test('Große Anzeige und nächste Pre-Milch', () => {
  const db = L.emptyDb();
  assert.equal(L.heroInfo(db, Date.now()), null);
  Alt.addEntry(db, { start: t('2026-12-19T15:00'), end: t('2026-12-19T15:20') });
  L.addDiaper(db, { time: t('2026-12-19T15:30'), kind: 'N' });
  assert.equal(L.heroInfo(db, t('2026-12-19T16:20')), null, 'Windeln und frühere Stillzeiten zählen hier nicht');
  L.addBottle(db, { time: t('2026-12-19T10:00'), ml: 80 });
  L.addBottle(db, { time: t('2026-12-19T14:05'), ml: 90 });
  let h = L.heroInfo(db, t('2026-12-19T16:20'));
  assert.deepEqual([h.last.ml, h.since, h.next, h.overdue], [90, 135, null, false]);
  db.settings.target = 180;
  h = L.heroInfo(db, t('2026-12-19T16:20'));
  assert.deepEqual([L.clock(h.next), h.overdue], ['17:05', false]);
  h = L.heroInfo(db, t('2026-12-19T17:30'));
  assert.deepEqual([L.clock(h.next), h.overdue], ['17:05', true]);
  h = L.heroInfo(db, t('2026-12-20T08:00'));
  assert.equal(h.next, null, 'nach 12 Std nicht mehr anzeigen');
  assert.equal(L.heroInfo(db, t('2026-12-19T14:00')).since, 0, 'Uhr verstellt: nie weniger als 0');
});

/* ---------- Windeln ---------- */
test('Windeln: hinzufügen, ändern, löschen', () => {
  const db = L.emptyDb();
  assert.equal(L.addDiaper(db, { time: t('2026-12-19T10:00'), kind: 'X' }), null);
  assert.equal(L.addDiaper(db, { time: 5, kind: 'N' }), null);
  const a = L.addDiaper(db, { time: t('2026-12-19T10:00:30'), kind: 'N' });
  const b = L.addDiaper(db, { time: t('2026-12-19T12:00'), kind: 'NS' });
  const c = L.addDiaper(db, { time: t('2026-12-18T23:00'), kind: 'S' });
  assert.deepEqual(db.diapers.map((d) => d.id), [b.id, a.id, c.id], 'neueste zuerst');
  assert.equal(L.getDiaper(db, a.id).kind, 'N');
  assert.equal(L.updateDiaper(db, a.id, { time: a.time, kind: 'N' }), null, 'unverändert');
  const u = L.updateDiaper(db, a.id, { time: t('2026-12-19T13:00'), kind: 'S' });
  assert.equal(u.id, a.id);
  assert.equal(db.diapers[0].id, a.id, 'neu sortiert');
  assert.equal(L.updateDiaper(db, 'gibtsnicht', u), null);
  assert.equal(L.updateDiaper(db, a.id, { time: u.time, kind: '' }), null, 'ohne Art wird nichts geändert');
  const removed = L.deleteDiaper(db, a.id);
  assert.equal(removed.id, a.id);
  assert.equal(L.getDiaper(db, a.id), null);
  assert.equal(L.deleteDiaper(db, a.id), null);
  assert.equal(L.addDiaper(db, removed).id, a.id, 'Rückgängig behält die Kennung');
  assert.equal(db.entries.length, 0, 'Stillzeiten bleiben unberührt');
});
test('Windeln: Texte', () => {
  assert.equal(L.kindText('N'), 'nass');
  assert.equal(L.kindText('S'), 'Stuhl');
  assert.equal(L.kindText('NS'), 'beides');
  assert.equal(L.kindText('?'), '');
  assert.equal(L.diaperSummary(1, 1, 0), '1 Windel · 1 nass · 0 Stuhl');
  assert.equal(L.diaperSummary(5, 4, 2), '5 Windeln · 4 nass · 2 Stuhl');
  const now = t('2026-12-19T15:00');
  assert.equal(L.lastText(t('2026-12-19T14:59:40'), now), 'vor 1 Min');
  assert.equal(L.lastText(t('2026-12-19T15:00:00'), now + 20000), 'gerade eben');
  assert.equal(L.lastText(t('2026-12-19T13:40'), now), 'vor 1 Std 20 Min');
  assert.equal(L.lastText(t('2026-12-18T15:01'), now), 'vor 23 Std 59 Min');
  assert.equal(L.lastText(t('2026-12-18T15:00'), now), 'Gestern, 15:00');
  assert.equal(L.lastText(t('2026-12-16T08:10'), now), 'Mi, 16. Dez., 08:10');
  assert.equal(L.lastText(now + 5 * MIN, now), 'gerade eben', 'Uhr verstellt');
});
test('Windeln: Formular', () => {
  const now = t('2026-12-19T15:00:30');
  let r = L.buildMoment({ date: '2026-12-19', time: '14:05' }, null, now);
  assert.deepEqual([r.time, r.date], [t('2026-12-19T14:05'), '2026-12-19']);
  r = L.buildMoment({ date: '2026-12-19', time: '15:00' }, null, now);
  assert.equal(r.time, t('2026-12-19T15:00'), 'laufende Minute geht');
  // viel später als jetzt: gestern
  r = L.buildMoment({ date: '2026-12-19', time: '23:00' }, null, now);
  assert.deepEqual([r.time, r.date], [t('2026-12-18T23:00'), '2026-12-18']);
  // nur wenig später als jetzt: Versehen
  assert.match(L.buildMoment({ date: '2026-12-19', time: '15:01' }, null, now).error, /Zukunft/);
  assert.match(L.buildMoment({ date: '2026-12-19', time: '21:00' }, null, now).error, /Zukunft/);
  assert.equal(L.buildMoment({ date: '2026-12-19', time: '21:01' }, null, now).time, t('2026-12-18T21:01'));
  // Datum von Hand gewählt: Zukunft wird abgelehnt
  r = L.buildMoment({ date: '2026-12-19', time: '15:01', dateFixed: true }, null, now);
  assert.match(r.error, /Zukunft/);
  r = L.buildMoment({ date: '2026-12-20', time: '00:10', dateFixed: true }, null, now);
  assert.match(r.error, /Zukunft/);
  r = L.buildMoment({ date: '2026-12-17', time: '22:15', dateFixed: true }, null, now);
  assert.equal(r.time, t('2026-12-17T22:15'));
  const orig = t('2026-12-19T14:05:42');
  r = L.buildMoment({ date: '2026-12-19', time: '14:05' }, orig, now);
  assert.equal(r.time, orig, 'Sekunden bleiben bei gleicher Minute');
  r = L.buildMoment({ date: '2026-12-19', time: '14:06' }, orig, now);
  assert.equal(r.time, t('2026-12-19T14:06'));
  // Windel von 23:50, nach Mitternacht auf 00:05 korrigiert – und zurück
  const late = t('2026-12-18T23:50:10');
  r = L.buildMoment({ date: '2026-12-18', time: '00:05' }, late, t('2026-12-19T00:20'));
  assert.deepEqual([r.time, r.date], [t('2026-12-19T00:05'), '2026-12-19']);
  r = L.buildMoment({ date: '2026-12-19', time: '23:50' }, t('2026-12-19T00:05'), t('2026-12-19T00:20'));
  assert.deepEqual([r.time, r.date], [t('2026-12-18T23:50'), '2026-12-18']);
  assert.equal(L.buildMoment({ date: '', time: '14:05' }, null, now).error, 'Bitte ein Datum wählen.');
  assert.equal(L.buildMoment({ date: '2026-12-19', time: '' }, null, now).error, 'Bitte die Uhrzeit wählen.');
  assert.ok(L.buildMoment({ date: '2026-02-30', time: '10:00' }, null, now).error);
  assert.ok(L.buildMoment({}, null, now).error);
  assert.equal(L.whenText(t('2026-12-18T23:00'), now), 'gestern, 23:00');
  assert.equal(L.whenText(t('2026-12-19T09:05'), now), 'heute, 09:05');
  assert.equal(L.whenText(t('2026-12-16T08:10'), now), 'Mi, 16. Dez., 08:10');
});
test('Verlauf: Pre-Milch und Windeln nach Tagen', () => {
  const db = L.emptyDb();
  L.addBottle(db, { time: t('2026-12-19T09:00'), ml: 60 });
  L.addBottle(db, { time: t('2026-12-17T08:00'), ml: 50 });
  L.addDiaper(db, { time: t('2026-12-19T09:30'), kind: 'N' });
  L.addDiaper(db, { time: t('2026-12-19T07:00'), kind: 'NS' });
  L.addDiaper(db, { time: t('2026-12-18T23:59:59'), kind: 'S' });
  L.addDiaper(db, { time: t('2026-12-15T12:00'), kind: 'N' });
  const now = t('2026-12-19T10:00');
  const g = L.groupDays(db.bottles, db.diapers, now, 7);
  assert.deepEqual(g.groups.map((x) => x.label), ['Heute', 'Gestern', 'Do, 17. Dez.', 'Di, 15. Dez.']);
  assert.deepEqual(g.groups.map((x) => x.rows.length), [1, 0, 1, 0]);
  assert.deepEqual(g.groups.map((x) => x.diapers.length), [2, 1, 0, 1]);
  assert.deepEqual([g.groups[0].wet, g.groups[0].stool], [2, 1]);
  assert.deepEqual([g.groups[1].wet, g.groups[1].stool], [0, 1]);
  assert.equal(g.groups[0].diapers[0].time, t('2026-12-19T09:30'), 'neueste Windel zuerst');
  assert.equal(g.groups[0].rows[0].gap, 49 * 60, 'Abstand über den Windel-Tag hinweg');
  assert.equal(g.more, false);
  const g2 = L.groupDays(db.bottles, db.diapers, now, 3);
  assert.equal(g2.groups.length, 3);
  assert.equal(g2.more, true);
  assert.deepEqual(L.groupDays([], [], now, 7), { groups: [], more: false });
});

/* ---------- Umstieg von Stand 1 (ohne Windeln) ---------- */
test('Alter Stand 1 wird gelesen und im heutigen Stand gespeichert', () => {
  const s = new Mem();
  const alt = { v: 1, entries: [{ id: 'a1', start: t('2026-12-19T10:00'), end: t('2026-12-19T10:20'), side: 'L' }], running: { start: t('2026-12-19T12:00'), side: 'R' }, settings: { target: 180 }, lastBackup: t('2026-12-18T10:00') };
  s.setItem(L.KEY, JSON.stringify(alt));
  const r = L.load(s);
  assert.equal(r.tooNew, false);
  assert.equal(r.db.entries.length, 1);
  assert.deepEqual(r.db.diapers, []);
  assert.deepEqual(r.db.running, alt.running);
  assert.equal(r.db.settings.target, 180);
  assert.equal(r.db.lastBackup, alt.lastBackup);
  L.addDiaper(r.db, { time: t('2026-12-19T12:30'), kind: 'N' });
  L.save(s, r.db);
  const neu = JSON.parse(s.getItem(L.KEY));
  assert.equal(neu.v, L.SCHEMA);
  assert.deepEqual(neu.bottles, []);
  assert.equal(neu.entries[0].id, 'a1');
  assert.equal(neu.diapers.length, 1);
  assert.equal(JSON.parse(s.getItem(L.KEY_PREV)).v, 1, 'alter Stand liegt als Kopie daneben');
});
test('Alte App-Fassung (Stand 1) lässt Stand 2 in Ruhe', () => {
  // So prüft die Fassung 1.0.0: „v > 1“ heißt zu neu, dann wird nicht geschrieben.
  const s = new Mem();
  const db = sample(2);
  L.addDiaper(db, { time: t('2026-12-19T12:30'), kind: 'N' });
  L.save(s, db);
  assert.ok(JSON.parse(s.getItem(L.KEY)).v > 1);
});
test('Schutz gegen Verschwinden gilt auch für Windeln', () => {
  const s = new Mem();
  const db = sample(3);
  for (let i = 0; i < 5; i++) L.addDiaper(db, { time: t('2026-12-19T10:00') + i * MIN, kind: 'N' });
  L.save(s, db);
  const less = L.load(s).db;
  less.diapers = less.diapers.slice(0, 3);
  assert.throws(() => L.save(s, less), (e) => e.code === 'shrink');
  assert.equal(L.load(s).db.diapers.length, 5);
  const one = L.load(s).db;
  L.deleteDiaper(one, one.diapers[0].id);
  assert.equal(L.save(s, one), true);
  const both = L.load(s).db;
  L.deleteDiaper(both, both.diapers[0].id);
  Alt.deleteEntry(both, both.entries[0].id);
  assert.equal(L.save(s, both), true, 'je eins weniger ist erlaubt');
});
test('Sicherung mit Windeln und alte Sicherung ohne', () => {
  const db = sample(3);
  L.addDiaper(db, { time: t('2026-12-19T10:00'), kind: 'N' });
  L.addDiaper(db, { time: t('2026-12-19T11:00'), kind: 'S' });
  const text = L.makeBackup(db, t('2026-12-19T15:00'));
  const p = L.parseBackup(text);
  assert.equal(p.entries.length, 3);
  assert.equal(p.diapers.length, 2);
  assert.equal(JSON.parse(text).windeln, 2);
  const other = L.emptyDb();
  assert.equal(L.mergeEntries(other, p.entries), 3);
  assert.equal(L.mergeDiapers(other, p.diapers), 2);
  assert.equal(L.mergeDiapers(other, p.diapers), 0);
  assert.equal(L.mergeDiapers(other, p.diapers.map((d) => ({ ...d, id: d.id + 'x' }))), 0, 'gleiche Zeit und Art');
  assert.equal(L.mergeDiapers(other, [{ id: 'neu', time: p.diapers[0].time, kind: 'NS' }]), 1, 'gleiche Zeit, andere Art');
  assert.equal(L.mergeDiapers(other, undefined), 0);

  // Zwei gleiche Einträge (gleiche Minute, gleiche Art) fallen beim Einlesen nicht zu einem zusammen
  const twin = L.emptyDb();
  L.addDiaper(twin, { time: t('2026-12-19T13:05'), kind: 'N' });
  L.addDiaper(twin, { time: t('2026-12-19T13:05'), kind: 'N' });
  Alt.addEntry(twin, { start: t('2026-12-19T12:00'), end: t('2026-12-19T12:20'), side: 'L' });
  Alt.addEntry(twin, { start: t('2026-12-19T12:00'), end: t('2026-12-19T12:20'), side: 'R' });
  const tp = L.parseBackup(L.makeBackup(twin, t('2026-12-19T15:00')));
  const empty = L.emptyDb();
  assert.deepEqual([L.mergeEntries(empty, tp.entries), L.mergeDiapers(empty, tp.diapers)], [2, 2]);
  assert.deepEqual([L.mergeEntries(empty, tp.entries), L.mergeDiapers(empty, tp.diapers)], [0, 0], 'zweimal einlesen: nichts doppelt');
  // hier gibt es schon einen davon (gleiche Kennung): nur der fehlende kommt dazu – egal in welcher Reihenfolge
  for (const order of [[0, 1], [1, 0]]) {
    const half = L.emptyDb();
    L.mergeDiapers(half, [tp.diapers[0]]);
    assert.equal(L.mergeDiapers(half, order.map((i) => tp.diapers[i])), 1);
    assert.equal(half.diapers.length, 2);
  }
  // gleicher Inhalt unter anderen Kennungen (zum Beispiel von einem anderen Gerät): gilt als vorhanden
  const copy = L.emptyDb();
  L.mergeDiapers(copy, tp.diapers.map((d, i) => ({ ...d, id: 'fremd' + i })));
  assert.equal(L.mergeDiapers(copy, tp.diapers), 0);
  assert.equal(copy.diapers.length, 2);
  // dieselbe Kennung zweimal in einer Sicherung: kommt nur einmal an
  const dup = L.emptyDb();
  assert.equal(L.mergeDiapers(dup, [tp.diapers[0], tp.diapers[0]]), 1);
  // hier inzwischen geändert (gleiche Kennung, andere Zeit): der Stand hier bleibt
  const changed = L.emptyDb();
  L.mergeDiapers(changed, [{ ...tp.diapers[0], time: t('2026-12-19T09:00') }]);
  assert.equal(L.mergeDiapers(changed, [tp.diapers[0]]), 0);
  assert.equal(changed.diapers[0].time, t('2026-12-19T09:00'));
  const alt = JSON.stringify({ app: 'stillen', v: 1, entries: db.entries, settings: { target: 120 } });
  const pa = L.parseBackup(alt);
  assert.equal(pa.entries.length, 3);
  assert.deepEqual(pa.diapers, []);
  assert.equal(pa.target, 120);
  assert.equal(L.parseBackup(JSON.stringify({ v: 2, entries: [], diapers: [{ id: 'x', time: t('2026-12-19T10:00'), kind: 'N' }, { time: 1, kind: 'N' }, 'quatsch'] })).diapers.length, 1);
  assert.ok(L.parseBackup(JSON.stringify({ v: 7, entries: [] })).error, 'unbekannter roher Stand');
  assert.equal(L.parseBackup(JSON.stringify({ app: 'stillen', v: 7, entries: [] })).error, undefined, 'neuere Sicherung: Bekanntes wird gelesen');
});
test('Müll bei Windeln wird aussortiert', () => {
  const db = L.normalizeDb({ v: 2, entries: [], diapers: [null, 3, {}, { time: t('2026-12-19T10:00') }, { id: 'a', time: t('2026-12-19T10:00'), kind: 'N' }, { id: 'a', time: t('2026-12-19T11:00'), kind: 'S' }, { id: 'b', time: 'gestern', kind: 'S' }] });
  assert.equal(db.diapers.length, 1);
  assert.equal(db.diapers[0].kind, 'N');
  assert.deepEqual(L.normalizeDb({ diapers: 'x' }).diapers, []);
});

/* ---------- Zufallstest: 1.3.9 und 2.0 abwechselnd auf demselben Stand ---------- */
test('Zufällige Abläufe zerstören nichts', () => {
  const s = new Mem();
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let now = t('2026-12-01T00:00');
  let expected = 0, expectedD = 0, expectedB = 0, expectedMl = 0;
  for (let i = 0; i < 5000; i++) {
    now += Math.floor(rnd() * 90) * MIN + 1000;
    const db = L.load(s).db;
    const op = Math.floor(rnd() * 13);
    let changed = false;
    if (op === 0) changed = Alt.startRunning(db, now);
    else if (op === 1) { if (L.stopRunning(db, now)) { changed = true; expected++; } }
    else if (op === 2) changed = !!Alt.discardRunning(db);
    else if (op === 3 && db.entries.length) { Alt.deleteEntry(db, db.entries[Math.floor(rnd() * db.entries.length)].id); changed = true; expected--; }
    else if (op === 4) { if (Alt.addEntry(db, { start: now - 40 * MIN, end: now - 20 * MIN })) { changed = true; expected++; } }
    else if (op === 5 && db.entries.length) { const e = db.entries[0]; changed = !!Alt.updateEntry(db, e.id, { start: e.start - MIN, end: e.end, side: 'L' }); }
    else if (op === 6) changed = Alt.toggleRunningSide(db, rnd() < 0.5 ? 'L' : 'R');
    else if (op === 7) { if (L.addDiaper(db, { time: now - Math.floor(rnd() * 30) * MIN, kind: ['N', 'S', 'NS'][Math.floor(rnd() * 3)] })) { changed = true; expectedD++; } }
    else if (op === 8 && db.diapers.length) { L.deleteDiaper(db, db.diapers[Math.floor(rnd() * db.diapers.length)].id); changed = true; expectedD--; }
    else if (op === 9 && db.diapers.length) { const d = db.diapers[Math.floor(rnd() * db.diapers.length)]; changed = !!L.updateDiaper(db, d.id, { time: d.time - MIN, kind: d.kind === 'N' ? 'S' : 'N' }); }
    else if (op === 10) { const ml = 10 + Math.floor(rnd() * 20) * 10; if (L.addBottle(db, { time: now - Math.floor(rnd() * 30) * MIN, ml })) { changed = true; expectedB++; expectedMl += ml; } }
    else if (op === 11 && db.bottles.length) { const gone = L.deleteBottle(db, db.bottles[Math.floor(rnd() * db.bottles.length)].id); changed = true; expectedB--; expectedMl -= gone.ml; }
    else if (op === 12 && db.bottles.length) { const b = db.bottles[Math.floor(rnd() * db.bottles.length)]; if (L.updateBottle(db, b.id, { time: b.time - MIN, ml: b.ml + 5 })) { changed = true; expectedMl += 5; } }
    if (changed) (rnd() < 0.5 ? Alt : L).save(s, db);
    const check = L.load(s).db;
    assert.equal(check.entries.length, expected);
    assert.equal(check.diapers.length, expectedD);
    assert.equal(check.bottles.length, expectedB);
    assert.equal(check.bottles.reduce((n, b) => n + b.ml, 0), expectedMl, 'Summe der Milliliter stimmt');
    assert.equal(new Set(check.bottles.map((b) => b.id)).size, check.bottles.length, 'Pre-Kennungen eindeutig');
    for (let k = 1; k < check.bottles.length; k++) assert.ok(check.bottles[k - 1].time >= check.bottles[k].time, 'Pre-Milch sortiert');
    assert.equal(new Set(check.entries.map((e) => e.id)).size, check.entries.length, 'Kennungen eindeutig');
    assert.equal(new Set(check.diapers.map((d) => d.id)).size, check.diapers.length, 'Windel-Kennungen eindeutig');
    for (let k = 1; k < check.entries.length; k++) assert.ok(check.entries[k - 1].start >= check.entries[k].start, 'sortiert');
    for (let k = 1; k < check.diapers.length; k++) assert.ok(check.diapers[k - 1].time >= check.diapers[k].time, 'Windeln sortiert');
    assert.equal(L.feedDays(check.entries, now).reduce((n, x) => n + x.items.length, 0), expected, 'alle früheren Stillzeiten sind nachzulesen');
    const g = L.groupDays(check.bottles, check.diapers, now, 1e9);
    assert.equal(g.groups.reduce((n, x) => n + x.diapers.length, 0), expectedD, 'Verlauf zeigt alle Windeln');
    assert.equal(g.groups.reduce((n, x) => n + x.rows.length, 0), expectedB, 'Verlauf zeigt alle Pre-Einträge');
    assert.equal(g.groups.reduce((n, x) => n + x.ml, 0), expectedMl, 'Tagessummen ergeben die Gesamtmenge');
    for (let k = 1; k < g.groups.length; k++) assert.ok(g.groups[k - 1].key > g.groups[k].key, 'Tage absteigend');
  }
});

/* ---------- Pre-Milch (Stand 3) ---------- */
test('Pre-Milch: hinzufügen, ändern, löschen', () => {
  const db = L.emptyDb();
  assert.equal(db.v, 3);
  assert.deepEqual(db.bottles, []);
  const a = L.addBottle(db, { time: t('2026-12-21T10:00'), ml: 60 });
  const b = L.addBottle(db, { time: t('2026-12-21T13:30'), ml: 90 });
  const c = L.addBottle(db, { time: t('2026-12-20T22:15'), ml: 45 });
  assert.deepEqual(db.bottles.map((x) => x.ml), [90, 60, 45], 'neueste zuerst');
  assert.ok(a.id && b.id && c.id && new Set([a.id, b.id, c.id]).size === 3);
  assert.equal(L.getBottle(db, a.id).ml, 60);
  assert.equal(L.getBottle(db, 'gibtsnicht'), null);
  // ungültig: nichts kommt dazu
  for (const bad of [{ time: t('2026-12-21T10:00') }, { time: t('2026-12-21T10:00'), ml: 0 }, { time: t('2026-12-21T10:00'), ml: -5 },
    { time: t('2026-12-21T10:00'), ml: 1000 }, { time: t('2026-12-21T10:00'), ml: 60.5 }, { time: t('2026-12-21T10:00'), ml: 'viel' },
    { time: t('2026-12-21T10:00'), ml: NaN }, { time: 5, ml: 60 }, { ml: 60 }, null, 'x', []]) {
    assert.equal(L.addBottle(db, bad), null, JSON.stringify(bad));
  }
  assert.equal(db.bottles.length, 3);
  assert.equal(L.addBottle(db, { time: t('2026-12-21T09:00'), ml: '75' }).ml, 75, 'Ziffern als Text gehen');
  assert.equal(L.addBottle(db, { time: t('2026-12-21T08:00'), ml: 1 }).ml, 1);
  assert.equal(L.addBottle(db, { time: t('2026-12-21T07:00'), ml: 999 }).ml, 999);
  assert.equal(db.bottles.length, 6);
  // gleiche Kennung noch einmal: bekommt eine neue
  const twin = L.addBottle(db, { id: a.id, time: t('2026-12-21T06:00'), ml: 30 });
  assert.notEqual(twin.id, a.id);
  // ändern
  const up = L.updateBottle(db, a.id, { time: t('2026-12-21T14:00'), ml: 70 });
  assert.deepEqual([up.id, up.time, up.ml], [a.id, t('2026-12-21T14:00'), 70]);
  assert.equal(db.bottles[0].id, a.id, 'neu einsortiert');
  assert.equal(L.updateBottle(db, a.id, { time: t('2026-12-21T14:00'), ml: 70 }), null, 'nichts geändert');
  assert.equal(L.updateBottle(db, a.id, { time: t('2026-12-21T14:00'), ml: 0 }), null, 'ungültige Menge');
  assert.equal(L.getBottle(db, a.id).ml, 70);
  assert.equal(L.updateBottle(db, 'gibtsnicht', { time: t('2026-12-21T14:00'), ml: 70 }), null);
  // löschen und zurückholen
  const gone = L.deleteBottle(db, b.id);
  assert.equal(gone.ml, 90);
  assert.equal(L.getBottle(db, b.id), null);
  assert.equal(L.deleteBottle(db, b.id), null);
  assert.equal(L.addBottle(db, gone).id, b.id, 'Rückgängig behält die Kennung');
});
test('Pre-Milch: Menge aus dem Formular', () => {
  assert.equal(L.parseMl('60'), 60);
  assert.equal(L.parseMl(' 120 '), 120);
  assert.equal(L.parseMl('90 ml'), 90);
  assert.equal(L.parseMl('90ML'), 90);
  assert.equal(L.parseMl('005'), 5);
  assert.equal(L.parseMl('999'), 999);
  for (const bad of ['', ' ', '0', '000', '1000', '-5', '60,5', '60.5', 'abc', '6o', '1e2', null, undefined, '12 34 5']) {
    assert.equal(L.parseMl(bad), null, JSON.stringify(bad));
  }
  assert.equal(L.parseMl(75), 75);
  assert.equal(L.mlText(60), '60 ml');
  assert.equal(L.bottleSummary(1, 60), '1 Mal · 60 ml');
  assert.equal(L.bottleSummary(3, 210), '3 Mal · 210 ml');
});
test('Stand 2 (ohne Pre-Milch) wird gelesen und als Stand 3 gespeichert', () => {
  const s = new Mem();
  const alt = { v: 2, entries: [{ id: 'a1', start: t('2026-12-19T10:00'), end: t('2026-12-19T10:20'), side: 'L' }],
    diapers: [{ id: 'd1', time: t('2026-12-19T11:00'), kind: 'NS' }], running: { start: t('2026-12-19T12:00'), side: 'R' },
    settings: { target: 180 }, lastBackup: t('2026-12-18T09:00') };
  const text = JSON.stringify(alt);
  s.setItem(L.KEY, text);
  const r = L.load(s);
  assert.equal(r.tooNew, false);
  assert.deepEqual(r.db.entries, alt.entries);
  assert.deepEqual(r.db.diapers, alt.diapers);
  assert.deepEqual(r.db.bottles, []);
  assert.deepEqual(r.db.running, alt.running);
  assert.deepEqual([r.db.settings.target, r.db.lastBackup], [180, alt.lastBackup]);
  assert.equal(s.getItem(L.KEY), text, 'Lesen allein ändert den Speicher nicht');
  L.addBottle(r.db, { time: t('2026-12-19T12:30'), ml: 60 });
  L.save(s, r.db);
  const neu = JSON.parse(s.getItem(L.KEY));
  assert.equal(neu.v, 3);
  assert.deepEqual(neu.entries, alt.entries);
  assert.deepEqual(neu.diapers, alt.diapers);
  assert.deepEqual(neu.running, alt.running);
  assert.equal(neu.bottles.length, 1);
  assert.equal(s.getItem(L.KEY_PREV), text, 'der alte Stand liegt unverändert als Kopie daneben');
  // noch einmal laden: alles da
  const again = L.load(s).db;
  assert.deepEqual([again.entries.length, again.diapers.length, again.bottles.length], [1, 1, 1]);
});
test('Schutz gegen Verschwinden gilt auch für Pre-Milch', () => {
  const s = new Mem();
  const db = sample(3);
  for (let i = 0; i < 5; i++) L.addBottle(db, { time: t('2026-12-19T10:00') + i * MIN, ml: 60 + i });
  L.save(s, db);
  const less = L.load(s).db;
  less.bottles = less.bottles.slice(0, 3);
  assert.throws(() => L.save(s, less), (e) => e.code === 'shrink');
  assert.equal(L.load(s).db.bottles.length, 5);
  const one = L.load(s).db;
  L.deleteBottle(one, one.bottles[0].id);
  assert.equal(L.save(s, one), true, 'eine einzelne löschen geht');
  assert.equal(L.load(s).db.bottles.length, 4);
  // ein Stand ganz ohne das Feld (wie ihn eine alte Fassung schriebe) würde alle auf einmal wegnehmen: abgelehnt
  const old = L.load(s).db;
  delete old.bottles;
  assert.throws(() => L.save(s, L.normalizeDb(old)), (e) => e.code === 'shrink');
  assert.equal(L.load(s).db.bottles.length, 4);
});
test('Fassung 1.1 (echter Code aus dem Verlauf) schreibt nicht in Stand 3, 1.2 liest Stand 2 verlustfrei', () => {
  const oldCode = execFileSync('git', ['-C', fileURLToPath(new URL('..', import.meta.url)), 'show', '5d2c4ef:docs/logic.js'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const ctx = { crypto: globalThis.crypto };
  ctx.globalThis = ctx;
  vm.runInNewContext(oldCode, ctx, { filename: 'logic-1.1.js' });
  const OLD = ctx.StillenLogic;
  assert.equal(OLD.SCHEMA, 2);
  const s = new Mem();
  // 1.1 legt Daten an
  const d = OLD.load(s).db;
  OLD.addEntry(d, { start: t('2026-12-21T08:00'), end: t('2026-12-21T08:20'), side: 'L' });
  OLD.addDiaper(d, { time: t('2026-12-21T08:30'), kind: 'N' });
  OLD.startRunning(d, t('2026-12-21T11:00'));
  OLD.save(s, d);
  const v2 = s.getItem(L.KEY);
  assert.equal(JSON.parse(v2).v, 2);
  // 1.2 liest sie vollständig, ergänzt Pre-Milch und schreibt Stand 3
  const n = L.load(s).db;
  assert.equal(JSON.stringify([n.entries, n.diapers, n.running]), JSON.stringify([d.entries, d.diapers, d.running]));
  L.addBottle(n, { time: t('2026-12-21T11:05'), ml: 80 });
  L.save(s, n);
  const v3 = s.getItem(L.KEY);
  assert.equal(JSON.parse(v3).v, 3);
  // eine noch offene Seite der Fassung 1.1 sieht „zu neu“ und schreibt nichts mehr
  const o = OLD.load(s);
  assert.equal(o.tooNew, true);
  assert.equal(o.db.entries.length, 1, 'anzeigen kann sie die bekannten Einträge weiter');
  OLD.stopRunning(o.db, t('2026-12-21T11:20'));
  assert.throws(() => OLD.save(s, o.db), (e) => e.code === 'too-new');
  assert.throws(() => OLD.save(s, o.db, { allowShrink: true }), (e) => e.code === 'too-new');
  assert.equal(s.getItem(L.KEY), v3, 'der Speicher bleibt, wie 1.2 ihn geschrieben hat');
  // 1.1 liest eine Sicherung der 1.2: Bekanntes kommt an, Pre-Milch ignoriert sie
  const b = OLD.parseBackup(L.makeBackup(L.load(s).db, t('2026-12-21T12:00')));
  assert.equal(b.error, undefined);
  assert.deepEqual([b.entries.length, b.diapers.length], [1, 1]);
});
test('Sicherung mit Pre-Milch und ältere Sicherungen ohne', () => {
  const db = sample(2);
  L.addDiaper(db, { time: t('2026-12-19T10:00'), kind: 'N' });
  L.addBottle(db, { time: t('2026-12-19T10:30'), ml: 60 });
  L.addBottle(db, { time: t('2026-12-19T13:30'), ml: 90 });
  const text = L.makeBackup(db, t('2026-12-19T15:00'));
  const j = JSON.parse(text);
  assert.deepEqual([j.app, j.v, j.anzahl, j.windeln, j.pre], ['stillen', 3, 2, 1, 2]);
  const p = L.parseBackup(text);
  assert.deepEqual([p.entries.length, p.diapers.length, p.bottles.length], [2, 1, 2]);
  const other = L.emptyDb();
  assert.equal(L.mergeBottles(other, p.bottles), 2);
  assert.equal(L.mergeBottles(other, p.bottles), 0, 'zweimal einlesen bringt nichts doppelt');
  assert.equal(L.mergeBottles(other, p.bottles.map((b) => ({ ...b, id: b.id + 'x' }))), 0, 'gleiche Zeit und Menge');
  assert.equal(L.mergeBottles(other, [{ id: 'neu', time: p.bottles[0].time, ml: 30 }]), 1, 'gleiche Zeit, andere Menge');
  assert.equal(L.mergeBottles(other, undefined), 0);
  assert.deepEqual(other.bottles.map((b) => b.ml).sort((x, y) => x - y), [30, 60, 90]);
  for (let k = 1; k < other.bottles.length; k++) assert.ok(other.bottles[k - 1].time >= other.bottles[k].time, 'sortiert');
  // zwei gleiche (gleiche Minute, gleiche Menge) bleiben zwei
  const twin = L.emptyDb();
  L.addBottle(twin, { time: t('2026-12-19T13:05'), ml: 60 });
  L.addBottle(twin, { time: t('2026-12-19T13:05'), ml: 60 });
  const tp = L.parseBackup(L.makeBackup(twin, t('2026-12-19T15:00')));
  const empty = L.emptyDb();
  assert.equal(L.mergeBottles(empty, tp.bottles), 2);
  assert.equal(L.mergeBottles(empty, tp.bottles), 0);
  // ältere Sicherungen (Stand 1 und 2) haben kein Feld für Pre-Milch
  for (const v of [1, 2]) {
    const alt = L.parseBackup(JSON.stringify({ app: 'stillen', v, entries: db.entries, diapers: v === 2 ? db.diapers : undefined, settings: { target: 120 } }));
    assert.deepEqual(alt.bottles, []);
    assert.equal(alt.entries.length, 2);
  }
  // Müll in der Liste wird übersprungen
  const junk = L.parseBackup(JSON.stringify({ v: 3, entries: [], bottles: [{ id: 'x', time: t('2026-12-19T10:00'), ml: 60 }, { time: 1, ml: 60 }, { time: t('2026-12-19T10:00'), ml: 0 }, 'quatsch', null] }));
  assert.equal(junk.bottles.length, 1);
  assert.ok(L.parseBackup(JSON.stringify({ v: 9, entries: [] })).error, 'unbekannter roher Stand');
});
test('Verlauf: Pre-Milch je Tag mit Summe', () => {
  const now = t('2026-12-21T15:00');
  const db = L.emptyDb();
  L.addBottle(db, { time: t('2026-12-21T08:25'), ml: 60 });
  L.addBottle(db, { time: t('2026-12-21T12:00'), ml: 90 });
  L.addBottle(db, { time: t('2026-12-20T23:50'), ml: 45 });
  L.addBottle(db, { time: t('2026-12-18T07:00'), ml: 30 });
  L.addDiaper(db, { time: t('2026-12-20T09:00'), kind: 'S' });
  const g = L.groupDays(db.bottles, db.diapers, now, 10);
  assert.deepEqual(g.groups.map((x) => x.label), ['Heute', 'Gestern', 'Fr, 18. Dez.']);
  assert.deepEqual(g.groups.map((x) => [x.rows.length, x.diapers.length, x.ml]), [[2, 0, 150], [1, 1, 45], [1, 0, 30]]);
  // „Ältere Tage“ zählt auch Tage, an denen es nur Pre-Milch gab
  assert.equal(L.groupDays(db.bottles, db.diapers, now, 2).more, true);
  assert.equal(L.groupDays(db.bottles, db.diapers, now, 3).more, false);
});
test('Stand aufräumen: kaputte Pre-Milch-Einträge fallen heraus, der Rest bleibt', () => {
  const db = L.normalizeDb({ v: 3, entries: [], bottles: [null, 3, {}, { time: t('2026-12-19T10:00') }, { id: 'a', time: t('2026-12-19T10:00'), ml: 60 },
    { id: 'a', time: t('2026-12-19T11:00'), ml: 70 }, { id: 'b', time: t('2026-12-19T09:00'), ml: '45' }, { id: 'c', time: t('2026-12-19T12:00'), ml: 2000 }] });
  assert.deepEqual(db.bottles.map((b) => [b.id, b.ml]), [['a', 60], ['b', 45]]);
  assert.deepEqual(L.normalizeDb({ v: 3, bottles: 'unsinn' }).bottles, []);
  assert.deepEqual(L.normalizeDb(null).bottles, []);
});

const IOS = (rest, os = '18_7') => `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${rest}`;
const PHONES = {
  safari27: [IOS('Version/27.2 Mobile/15E148 Safari/604.1'), 'iPhone', 5, ['ios', false, 'safari', 27]],
  safari26: [IOS('Version/26.1 Mobile/15E148 Safari/604.1', '18_6'), 'iPhone', 5, ['ios', false, 'safari', 26]],
  safari18: [IOS('Version/18.5 Mobile/15E148 Safari/604.1', '18_5'), 'iPhone', 5, ['ios', false, 'safari', 18]],
  safari15: [IOS('Version/15.6 Mobile/15E148 Safari/604.1', '15_8'), 'iPhone', 5, ['ios', false, 'safari', 15]],
  chrome: [IOS('CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1'), 'iPhone', 5, ['ios', false, 'chrome', 26]],
  chrome27: [IOS('CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1', '27_2'), 'iPhone', 5, ['ios', false, 'chrome', 27]],
  chrome17: [IOS('CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1', '17_5'), 'iPhone', 5, ['ios', false, 'chrome', 17]],
  chrome15: [IOS('CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1', '15_8'), 'iPhone', 5, ['ios', false, 'chrome', 15, true]],
  chrome163: [IOS('CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1', '16_3'), 'iPhone', 5, ['ios', false, 'chrome', 16, true]],
  chrome164: [IOS('CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1', '16_4'), 'iPhone', 5, ['ios', false, 'chrome', 16]],
  firefox15: [IOS('FxiOS/120.0 Mobile/15E148 Safari/605.1.15', '15_7_9'), 'iPhone', 5, ['ios', false, 'firefox', 15, true]],
  edge: [IOS('Version/18.0 EdgiOS/143.0.3650.45 Mobile/15E148 Safari/604.1'), 'iPhone', 5, ['ios', false, 'edge', 26]],
  firefox: [IOS('FxiOS/145.0 Mobile/15E148 Safari/605.1.15'), 'iPhone', 5, ['ios', false, 'firefox', 26]],
  google: [IOS('GSA/391.0.836500203 Mobile/15E148 Safari/604.1'), 'iPhone', 5, ['ios', false, 'andere', 26]],
  instagram: [IOS('Mobile/15E148 Instagram 400.0.0.21.77 (iPhone16,1; iOS 26_1)'), 'iPhone', 5, ['ios', false, 'inapp', 26, true]],
  facebook: [IOS('Mobile/15E148 [FBAN/FBIOS;FBAV/530.0.0;]'), 'iPhone', 5, ['ios', false, 'inapp', 26, true]],
  ipad: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15', 'MacIntel', 5, ['ios', true, 'safari', 26]],
  ipadChrome: ['Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1', 'iPad', 5, ['ios', true, 'chrome', 26]],
  mac: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15', 'MacIntel', 0, ['', false, 'andere', 0]],
  windows: ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 'Win32', 0, ['', false, 'andere', 0]],
  android: ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 'Linux armv81', 5, ['android', false, 'chrome', 0]],
  samsung: ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36', 'Linux armv81', 5, ['android', false, 'samsung', 0]],
  androidFirefox: ['Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0', 'Linux armv81', 5, ['android', false, 'firefox', 0]],
  androidEdge: ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 EdgA/143.0.0.0', 'Linux armv81', 5, ['android', false, 'edge', 0]],
  androidApp: ['Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 Instagram 400.0.0', 'Linux armv81', 5, ['android', false, 'inapp', 0]]
};
const where = (k) => A.detect({ userAgent: PHONES[k][0], platform: PHONES[k][1], maxTouchPoints: PHONES[k][2] });

test('Anleitung: Gerät und Browser werden richtig erkannt', () => {
  for (const k in PHONES) { const w = where(k); assert.deepEqual([w.os, w.pad, w.browser, w.version, w.safariOnly], [...PHONES[k][3], false].slice(0, 5), k); }
  assert.deepEqual(A.detect({}), { os: '', pad: false, browser: 'andere', version: 0, safariOnly: false });
});
test('Anleitung: jedes Handy bekommt seine eigenen Schritte', () => {
  const pics = (k, o) => A.plan(where(k), o).steps.map((s) => s.pic).join(' ');
  const inv = { invited: true };
  assert.equal(pics('safari27', inv), 'safari27 menue27 mehr liste hinzu symbolName');
  assert.equal(pics('safari26', inv), 'safari26 menue26 mehr liste hinzu symbolName');
  assert.equal(pics('safari18', inv), 'safari18 liste18 hinzu18 symbolName');
  assert.equal(pics('chrome', inv), 'chrome mehr liste hinzu symbolName');
  assert.equal(pics('chrome17', inv), 'chrome liste18 hinzu18 symbolName');
  assert.equal(pics('firefox', inv), 'teilen mehr liste hinzu symbolName');
  assert.equal(pics('ipad', inv), 'ipad mehr liste hinzu symbolName');
  // andere Browser können es erst seit iOS 16.4, eingebaute gar nicht: weiter in Safari
  for (const k of ['chrome15', 'chrome163', 'firefox15', 'instagram', 'facebook']) { assert.equal(pics(k, inv), 'knopf safariApp einsetzen', k); assert.equal(A.plan(where(k), inv).viaSafari, true); }
  assert.equal(pics('chrome164', inv), 'chrome liste18 hinzu18 symbolName');
  assert.equal(pics('safari15', inv), 'safari18 liste18 hinzu18 symbolName');
  assert.equal(pics('safari27'), 'safari27 menue27 mehr liste hinzu symbol', 'ohne Einladung ist nichts auszuwählen');
  assert.equal(pics('android'), 'android aMenue aFrage symbol');
  assert.equal(pics('samsung'), 'samsung sMenue sFrage symbol');
  assert.equal(pics('android', { button: true }), 'knopf aFrage symbol');
  assert.equal(pics('androidApp', { button: true }), 'inapp');
  assert.equal(pics('mac'), '');
  assert.deepEqual(['safari27', 'chrome', 'firefox', 'samsung', 'android', 'google'].map((k) => A.plan(where(k)).name), ['Safari', 'Chrome', 'Firefox', 'Samsung Internet', 'Chrome', '']);
});
test('Anleitung: zu jedem Schritt gibt es Text und Bild, Verweise auf andere Schritte stimmen', () => {
  const used = new Set();
  const words = (s) => s.say.map((x) => (typeof x === 'string' ? x : x.b || '')).join('');
  for (const k in PHONES) for (const o of [{}, { invited: true }, { button: true }]) {
    const p = A.plan(where(k), o);
    for (const s of p.steps) {
      assert.ok(words(s).length > 8, k);
      assert.ok(s.pic === 'knopf' || A.PICS.includes(s.pic), k + ': ' + s.pic);
      used.add(s.pic);
      const m = /weiter mit Schritt (\d)/.exec(s.aside);
      if (m) assert.match(words(p.steps[m[1] - 1]), /Mehr anzeigen/, k);
      for (const x of [...s.say.filter((y) => y.i).map((y) => y.i), ...[...s.aside.matchAll(/\{(\w+)\}/g)].map((y) => y[1])]) assert.ok(['teilen', 'seitenmenue', 'seitenmenueS', 'punkte', 'punkteHoch'].includes(x), x);
    }
  }
  assert.deepEqual(A.PICS.filter((p) => !used.has(p)), [], 'kein Bild ohne Verwendung');
});

test('Auswertung: Zahlen je Tag', () => {
  const now = t('2026-12-22T10:00:00'), db = L.emptyDb();
  const [p1, p2, p3, p4] = [['2026-12-22T09:00', 90], ['2026-12-22T05:30', 70], ['2026-12-21T23:10', 60], ['2026-12-20T20:00', 50]].map(([s, ml]) => L.addBottle(db, { time: t(s), ml }).id);
  const [w1, w2, w3] = [['2026-12-22T05:30', 'NS'], ['2026-12-21T12:00', 'N'], ['2026-12-21T08:00', 'S']].map(([s, kind]) => L.addDiaper(db, { time: t(s), kind }).id);
  Alt.addEntry(db, { start: t('2026-12-10T08:00'), end: t('2026-12-10T08:20') });
  const days = L.dayStats(db, now, 30);
  assert.deepEqual(days.map((d) => d.label), ['Heute', 'Gestern', 'So, 20. Dez.'], 'frühere Stillzeiten machen die Liste nicht länger');
  assert.deepEqual(days.map((d) => [d.bottles, d.ml, d.gap, d.diapers, d.wet, d.stool]), [[2, 160, 295, 1, 1, 1], [1, 60, null, 2, 1, 1], [1, 50, null, 0, 0, 0]]);
  assert.deepEqual(days.map((d) => d.events.map((e) => e.id)), [[p1, ...[p2, w1].sort()], [p3, w2, w3], [p4]], 'alles der Reihe nach, das Neueste zuerst');
  assert.deepEqual(days[0].events.map((e) => e.art).sort(), ['P', 'P', 'W']);
  assert.equal(L.dayStats(db, now, 2).length, 2);
  assert.deepEqual(L.dayStats(L.emptyDb(), now, 7).map((d) => [d.label, d.bottles, d.events.length, d.full]), [['Heute', 0, 0, false]]);
});
test('Auswertung: Im Schnitt zählen nur ganze Tage – keine Pause, kein Eintrag mit falschem Datum, kein Tag mit Stillen', () => {
  const now = t('2026-12-22T10:00:00');
  const day = (d, n = 9) => Array.from({ length: n }, (_, i) => ({ id: d + i, time: t(`2026-12-${d}T0${i}:00:00`), ml: 50 }));
  const book = (...days) => { const db = L.emptyDb(); db.bottles = L.sortBottles(days.flat()); return db; };
  const mean = (db, n) => { const m = L.dayMean(L.dayStats(db, now, n)); return m && [m.days, m.bottles, m.ml]; };
  const week = ['16', '17', '18', '19', '20', '21', '22'].map((d) => day(d, d === '16' ? 2 : d === '22' ? 4 : 9));
  for (const n of [7, 14, 30]) {
    assert.deepEqual(mean(book(...week), n), [5, 9, 450], 'ohne den ersten Tag und ohne heute, ' + n);
    assert.deepEqual(mean(book(...week, day('01', 1)), n), [5, 9, 450], 'ein Probe-Eintrag vom 1.12. ändert nichts, ' + n);
  }
  assert.deepEqual(mean(book(day('10', 3), day('11'), day('12', 2), ...week), 30), [6, 9, 450], 'Pause: auch der letzte Tag davor und der erste danach nicht');
  assert.equal(mean(book(day('01', 1), day('22', 3)), 30), null);
  assert.equal(mean(book(day('21', 3), day('22', 3)), 7), null, 'gestern angefangen');
  assert.deepEqual(mean(book(day('20', 1), day('21'), []), 7), [1, 9, 450], 'heute steht noch nichts da');
  // Windeln zählen genauso als Eintrag
  const db = book(day('20', 1), day('22', 1));
  db.diapers = [{ id: 'w', time: t('2026-12-21T08:00:00'), kind: 'N' }];
  const m = L.dayMean(L.dayStats(db, now, 7));
  assert.deepEqual([m.days, m.bottles, m.ml, m.wet], [1, 0, 0, 1]);
  // Umstellung vom Stillen: Tage mit einer Stillzeit sagen über die Pre-Milch nichts und zählen nicht mit
  const mix = book(day('16', 1), day('17', 1), day('18', 2), day('19', 3), day('20'), day('21'), day('22', 4));
  for (const d of ['17', '18', '19']) Alt.addEntry(mix, { start: t(`2026-12-${d}T12:00`), end: t(`2026-12-${d}T12:20`) });
  assert.deepEqual(mean(mix, 7), [2, 9, 450]);
});

console.log(`${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
