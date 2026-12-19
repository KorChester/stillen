// Prüft die Logik der App. Aufruf: TZ=Europe/Berlin node werkzeuge/test-logik.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const code = fs.readFileSync(new URL('../docs/logic.js', import.meta.url), 'utf8');
vm.runInThisContext(code, { filename: 'logic.js' });
const L = globalThis.StillenLogic;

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
  assert.equal(L.durShort(0), '<1 Min');
  assert.equal(L.durShort(59), '59 Min');
  assert.equal(L.durShort(65), '1:05 Std');
  assert.equal(L.gapText(160), '2:40');
  assert.equal(L.gapText(0), '0:00');
  assert.equal(L.gapText(null), '–');
  assert.equal(L.sinceText(0), 'gerade eben');
  assert.equal(L.sinceText(135), '2 Std 15 Min');
  assert.equal(L.timerText(754000), '12:34');
  assert.equal(L.timerText(3723000), '1:02:03');
  assert.equal(L.timerText(-5), '00:00');
  assert.equal(L.timerText(NaN), '00:00');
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
  assert.equal(L.sideText('L', true), 'Links');
  assert.equal(L.sideText('LR', false), 'L+R');
  assert.equal(L.sideText('', true), '');
  assert.equal(L.backupText(0, Date.now()), 'noch nie');
  const now = t('2026-12-19T09:00');
  assert.equal(L.backupText(t('2026-12-19T01:00'), now), 'heute');
  assert.equal(L.backupText(t('2026-12-18T23:00'), now), 'gestern');
  assert.equal(L.backupText(t('2026-12-09T10:00'), now), 'vor 10 Tagen');
});

/* ---------- Formular ---------- */
test('Formular: normaler Eintrag', () => {
  const r = L.buildTimes({ date: '2026-12-19', start: '14:05', end: '14:30' }, null, t('2026-12-19T15:00'));
  assert.equal(r.error, undefined);
  assert.equal(r.start, t('2026-12-19T14:05'));
  assert.equal(r.end, t('2026-12-19T14:30'));
  assert.equal(r.nextDay, false);
});
test('Formular: über Mitternacht', () => {
  const r = L.buildTimes({ date: '2026-12-18', start: '23:40', end: '00:10' }, null, t('2026-12-19T00:30'));
  assert.equal(r.end, t('2026-12-19T00:10'));
  assert.equal(r.nextDay, true);
});
test('Formular: Zukunft wird abgelehnt', () => {
  let r = L.buildTimes({ date: '2026-12-19', start: '23:40', end: '00:10' }, null, t('2026-12-19T00:30'));
  assert.match(r.error, /Zukunft/);
  r = L.buildTimes({ date: '2026-12-19', start: '14:05', end: '14:30' }, null, t('2026-12-19T14:20'));
  assert.equal(r.error, 'Das Ende liegt in der Zukunft.');
  r = L.buildTimes({ date: '2026-12-19', start: '14:21', end: null }, null, t('2026-12-19T14:20:30'));
  assert.match(r.error, /Zukunft/);
  r = L.buildTimes({ date: '2026-12-19', start: '14:20', end: null }, null, t('2026-12-19T14:20:30'));
  assert.equal(r.error, undefined);
});
test('Formular: zu lang', () => {
  let r = L.buildTimes({ date: '2026-12-19', start: '08:00', end: '14:00' }, null, t('2026-12-19T20:00'));
  assert.match(r.error, /Das wären 6 Std/);
  r = L.buildTimes({ date: '2026-12-19', start: '14:30', end: '14:00' }, null, t('2026-12-20T20:00'));
  assert.match(r.error, /23 Std 30 Min/);
  r = L.buildTimes({ date: '2026-12-19', start: '08:00', end: '13:00' }, null, t('2026-12-19T20:00'));
  assert.equal(r.error, undefined);
});
test('Formular: gleiche Minute erlaubt', () => {
  const r = L.buildTimes({ date: '2026-12-19', start: '14:05', end: '14:05' }, null, t('2026-12-19T15:00'));
  assert.equal(r.end - r.start, 0);
  assert.equal(r.nextDay, false);
});
test('Formular: Sekunden bleiben bei unveränderter Minute', () => {
  const o = { start: t('2026-12-19T14:05:40'), end: t('2026-12-19T14:05:55') };
  let r = L.buildTimes({ date: '2026-12-19', start: '14:05', end: '14:05' }, o, t('2026-12-19T15:00'));
  assert.equal(r.start, o.start);
  assert.equal(r.end, o.end);
  assert.equal(r.nextDay, false);
  const o2 = { start: t('2026-12-19T14:05:40'), end: t('2026-12-19T14:30:10') };
  r = L.buildTimes({ date: '2026-12-19', start: '14:00', end: '14:30' }, o2, t('2026-12-19T15:00'));
  assert.equal(r.start, t('2026-12-19T14:00'));
  assert.equal(r.end, o2.end);
  const o3 = { start: t('2026-12-18T23:50:20'), end: t('2026-12-19T00:20:30') };
  r = L.buildTimes({ date: '2026-12-18', start: '23:50', end: '00:20' }, o3, t('2026-12-19T09:00'));
  assert.equal(r.start, o3.start);
  assert.equal(r.end, o3.end);
  assert.equal(r.nextDay, true);
});
test('Formular: laufendes Stillen (ohne Ende)', () => {
  const r = L.buildTimes({ date: '2026-12-19', start: '14:05', end: null }, { start: t('2026-12-19T14:07:12'), end: null }, t('2026-12-19T14:30'));
  assert.equal(r.start, t('2026-12-19T14:05'));
  assert.equal(r.end, null);
});
test('Formular: kaputte Eingaben', () => {
  const now = t('2026-12-19T15:00');
  assert.ok(L.buildTimes({ date: '', start: '14:05', end: '14:30' }, null, now).error);
  assert.ok(L.buildTimes({ date: '2026-12-19', start: '', end: '14:30' }, null, now).error);
  assert.ok(L.buildTimes({ date: '2026-12-19', start: '14:05', end: '' }, null, now).error);
  assert.ok(L.buildTimes({ date: '2026-12-19', start: '25:00', end: '14:30' }, null, now).error);
  assert.ok(L.buildTimes({ date: '2026-02-31', start: '10:00', end: '10:30' }, null, now).error);
  assert.ok(L.buildTimes({ date: '1990-01-01', start: '10:00', end: '10:30' }, null, now).error);
  assert.ok(L.buildTimes({}, null, now).error);
  const ok = L.buildTimes({ date: '2026-12-19', start: '14:05:00', end: '14:30:00.000' }, null, now);
  assert.equal(ok.error, undefined);
});

/* ---------- Speichern ---------- */
function sample(n, base = t('2026-12-19T12:00')) {
  const db = L.emptyDb();
  for (let i = 0; i < n; i++) L.addEntry(db, { start: base - i * 3 * 3600000, end: base - i * 3 * 3600000 + 20 * MIN, side: i % 2 ? 'L' : 'R' });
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
  s.setItem(L.KEY, JSON.stringify({ v: 2, entries: [] }));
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

/* ---------- Änderungen ---------- */
test('Start, Stopp, Verwerfen', () => {
  const db = L.emptyDb();
  assert.equal(L.startRunning(db, t('2026-12-19T14:05:40')), true);
  assert.equal(L.startRunning(db, t('2026-12-19T14:06')), false);
  assert.equal(L.toggleRunningSide(db, 'L'), true);
  const e = L.stopRunning(db, t('2026-12-19T14:30:10'));
  assert.equal(e.start, t('2026-12-19T14:05:40'));
  assert.equal(e.side, 'L');
  assert.equal(db.running, null);
  assert.equal(L.stopRunning(db, Date.now()), null);
  L.startRunning(db, t('2026-12-19T15:00'));
  const skew = L.stopRunning(db, t('2026-12-19T14:59'));
  assert.equal(skew.end, skew.start, 'Uhr zurückgestellt: Dauer 0');
  L.startRunning(db, t('2026-12-19T16:00'));
  const r = L.discardRunning(db);
  assert.equal(db.running, null);
  assert.equal(L.restoreRunning(db, r), true);
  assert.equal(db.running.start, t('2026-12-19T16:00'));
  assert.equal(L.restoreRunning(db, r), false);
});
test('Seiten umschalten', () => {
  assert.equal(L.toggleSide('', 'L'), 'L');
  assert.equal(L.toggleSide('L', 'R'), 'LR');
  assert.equal(L.toggleSide('LR', 'L'), 'R');
  assert.equal(L.toggleSide('R', 'R'), '');
});
test('Hinzufügen, Ändern, Löschen', () => {
  const db = sample(3);
  const e = L.addEntry(db, { start: t('2026-12-19T13:00'), end: t('2026-12-19T13:10'), side: 'R' });
  assert.equal(db.entries[0].id, e.id, 'neueste zuerst');
  assert.equal(L.updateEntry(db, e.id, { start: e.start, end: e.end, side: 'R' }), null, 'unverändert');
  const u = L.updateEntry(db, e.id, { start: t('2026-12-18T01:00'), end: t('2026-12-18T01:10'), side: '' });
  assert.equal(u.id, e.id);
  assert.equal(db.entries[db.entries.length - 1].id, e.id, 'neu sortiert');
  assert.equal(L.updateEntry(db, 'gibtsnicht', u), null);
  const removed = L.deleteEntry(db, e.id);
  assert.equal(removed.id, e.id);
  assert.equal(L.getEntry(db, e.id), null);
  const back = L.addEntry(db, removed);
  assert.equal(back.id, e.id, 'Rückgängig behält die Kennung');
  assert.equal(L.addEntry(db, { start: 1, end: 2 }), null);
});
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
  const add = (s, e) => L.addEntry(db, { start: t(s), end: t(e) });
  add('2026-12-19T09:00', '2026-12-19T09:20');
  add('2026-12-19T06:10', '2026-12-19T06:30');
  add('2026-12-18T23:40', '2026-12-19T00:05');
  add('2026-12-18T20:00', '2026-12-18T20:15');
  add('2026-12-16T08:00', '2026-12-16T08:20');
  const now = t('2026-12-19T10:00');
  const g = L.groupDays(db.entries, now, 7);
  assert.deepEqual(g.groups.map((x) => x.label), ['Heute', 'Gestern', 'Mi, 16. Dez.']);
  assert.deepEqual(g.groups.map((x) => x.rows.length), [2, 2, 1]);
  assert.equal(g.groups[0].rows[0].gap, 170);
  assert.equal(g.groups[0].rows[1].gap, 390, 'Abstand über Mitternacht');
  assert.equal(g.groups[2].rows[0].gap, null);
  assert.equal(g.more, false);
  const g2 = L.groupDays(db.entries, now, 2);
  assert.equal(g2.groups.length, 2);
  assert.equal(g2.more, true);
  assert.equal(g2.groups[1].rows[1].gap, 3600, 'Abstand zum nicht gezeigten Tag stimmt trotzdem');
});
test('Große Anzeige und nächstes Stillen', () => {
  const db = L.emptyDb();
  assert.equal(L.heroInfo(db, Date.now()), null);
  L.addEntry(db, { start: t('2026-12-19T14:05'), end: t('2026-12-19T14:30') });
  let h = L.heroInfo(db, t('2026-12-19T16:20'));
  assert.equal(h.since, 135);
  assert.equal(h.next, null);
  db.settings.target = 180;
  h = L.heroInfo(db, t('2026-12-19T16:20'));
  assert.equal(L.clock(h.next), '17:05');
  assert.equal(h.overdue, false);
  h = L.heroInfo(db, t('2026-12-19T17:30'));
  assert.equal(h.overdue, true);
  h = L.heroInfo(db, t('2026-12-20T08:00'));
  assert.equal(h.next, null, 'nach 12 Std nicht mehr anzeigen');
});

/* ---------- Zufallstest ---------- */
test('Zufällige Abläufe zerstören nichts', () => {
  const s = new Mem();
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let now = t('2026-12-01T00:00');
  let expected = 0;
  for (let i = 0; i < 3000; i++) {
    now += Math.floor(rnd() * 90) * MIN + 1000;
    const db = L.load(s).db;
    const op = Math.floor(rnd() * 7);
    let changed = false;
    if (op === 0) changed = L.startRunning(db, now);
    else if (op === 1) { if (L.stopRunning(db, now)) { changed = true; expected++; } }
    else if (op === 2) changed = !!L.discardRunning(db);
    else if (op === 3 && db.entries.length) { L.deleteEntry(db, db.entries[Math.floor(rnd() * db.entries.length)].id); changed = true; expected--; }
    else if (op === 4) { if (L.addEntry(db, { start: now - 40 * MIN, end: now - 20 * MIN })) { changed = true; expected++; } }
    else if (op === 5 && db.entries.length) { const e = db.entries[0]; changed = !!L.updateEntry(db, e.id, { start: e.start - MIN, end: e.end, side: 'L' }); }
    else if (op === 6) changed = L.toggleRunningSide(db, rnd() < 0.5 ? 'L' : 'R');
    if (changed) L.save(s, db);
    const check = L.load(s).db;
    assert.equal(check.entries.length, expected);
    const ids = new Set(check.entries.map((e) => e.id));
    assert.equal(ids.size, check.entries.length, 'Kennungen eindeutig');
    for (let k = 1; k < check.entries.length; k++) assert.ok(check.entries[k - 1].start >= check.entries[k].start, 'sortiert');
  }
});

console.log(`${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
