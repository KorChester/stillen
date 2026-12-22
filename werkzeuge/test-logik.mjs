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
  assert.equal(L.gapText(5999), '99:59');
  assert.equal(L.gapText(6000), '4 Tg');
  assert.equal(L.gapText(25010), '17 Tg');
  assert.equal(L.gapText(-5), '0:00');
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
  // Datum von Hand gewählt: gilt wörtlich
  let r = L.buildTimes({ date: '2026-12-19', start: '23:40', end: '00:10', dateFixed: true }, null, t('2026-12-19T00:30'));
  assert.match(r.error, /Der Beginn liegt in der Zukunft/);
  r = L.buildTimes({ date: '2026-12-19', start: '14:21', end: null, dateFixed: true }, null, t('2026-12-19T14:20:30'));
  assert.match(r.error, /Zukunft/);
  r = L.buildTimes({ date: '2026-12-21', start: '10:00', end: '10:20', dateFixed: true }, null, t('2026-12-19T14:20:30'));
  assert.match(r.error, /Zukunft/);
  // das Ende darf nie in der Zukunft liegen
  r = L.buildTimes({ date: '2026-12-19', start: '14:05', end: '14:30' }, null, t('2026-12-19T14:20'));
  assert.equal(r.error, 'Das Ende liegt in der Zukunft.');
  r = L.buildTimes({ date: '2026-12-18', start: '23:45', end: '00:10' }, null, t('2026-12-18T23:50'));
  assert.equal(r.error, 'Das Ende liegt in der Zukunft.', 'über Mitternacht, nur ein paar Minuten zu früh');
  // vertauscht: das Ende steht vor dem Beginn, heute wie an früheren Tagen
  r = L.buildTimes({ date: '2026-12-19', start: '13:30', end: '13:10' }, null, t('2026-12-19T14:00'));
  assert.equal(r.error, 'Das Ende liegt vor dem Beginn.');
  r = L.buildTimes({ date: '2026-12-17', start: '13:30', end: '13:10', dateFixed: true }, null, t('2026-12-19T14:00'));
  assert.equal(r.error, 'Das Ende liegt vor dem Beginn.');
  r = L.buildTimes({ date: '2026-12-17', start: '02:00', end: '20:00', dateFixed: true }, null, t('2026-12-19T14:00'));
  assert.equal(r.error, 'Das wären 18 Std. Bitte die Zeiten prüfen.');
  // die laufende Minute geht
  r = L.buildTimes({ date: '2026-12-19', start: '14:20', end: null }, null, t('2026-12-19T14:20:30'));
  assert.equal(r.error, undefined);
  assert.equal(r.start, t('2026-12-19T14:20'));
});
test('Formular: zu lang', () => {
  let r = L.buildTimes({ date: '2026-12-19', start: '08:00', end: '14:00' }, null, t('2026-12-19T20:00'));
  assert.match(r.error, /Das wären 6 Std/);
  r = L.buildTimes({ date: '2026-12-19', start: '14:30', end: '14:00', dateFixed: true }, null, t('2026-12-20T20:00'));
  assert.equal(r.error, 'Das Ende liegt vor dem Beginn.');
  r = L.buildTimes({ date: '2026-12-19', start: '08:00', end: '13:00' }, null, t('2026-12-19T20:00'));
  assert.equal(r.error, undefined);
});
test('Formular ohne gewähltes Datum: die App findet den passenden Tag', () => {
  // nachts um 00:15 nachtragen; im Datumsfeld steht noch gestern (Vorgabe 23:55–00:15)
  let now = t('2026-12-19T00:15:20');
  let r = L.buildTimes({ date: '2026-12-18', start: '23:55', end: '00:15' }, null, now);
  assert.deepEqual([r.start, r.end, r.nextDay, r.date], [t('2026-12-18T23:55'), t('2026-12-19T00:15'), true, '2026-12-18']);
  r = L.buildTimes({ date: '2026-12-18', start: '00:02', end: '00:12' }, null, now);
  assert.deepEqual([r.start, r.end, r.nextDay, r.date], [t('2026-12-19T00:02'), t('2026-12-19T00:12'), false, '2026-12-19'], 'heute, nicht 24 Stunden früher');
  // Uhrzeit weit später als jetzt: Das war gestern Abend
  now = t('2026-12-19T09:00');
  r = L.buildTimes({ date: '2026-12-19', start: '22:00', end: '22:20' }, null, now);
  assert.deepEqual([r.start, r.end, r.date], [t('2026-12-18T22:00'), t('2026-12-18T22:20'), '2026-12-18']);
  // nur wenig später als jetzt: eher ein Versehen – nachfragen statt „gestern“ annehmen
  r = L.buildTimes({ date: '2026-12-19', start: '10:00', end: '10:20' }, null, now);
  assert.match(r.error, /Der Beginn liegt in der Zukunft/);
  r = L.buildTimes({ date: '2026-12-19', start: '15:00', end: '15:20' }, null, now);
  assert.match(r.error, /Der Beginn liegt in der Zukunft/, 'genau 6 Stunden voraus');
  r = L.buildTimes({ date: '2026-12-19', start: '15:01', end: '15:20' }, null, now);
  assert.equal(r.start, t('2026-12-18T15:01'));
  // spät abends etwas von heute früh nachtragen: heute
  r = L.buildTimes({ date: '2026-12-19', start: '00:30', end: '00:50' }, null, t('2026-12-19T23:30'));
  assert.deepEqual([r.start, r.end], [t('2026-12-19T00:30'), t('2026-12-19T00:50')]);
  // Datum von Hand gewählt: bleibt
  r = L.buildTimes({ date: '2026-12-17', start: '10:00', end: '10:20', dateFixed: true }, null, now);
  assert.deepEqual([r.start, r.date], [t('2026-12-17T10:00'), '2026-12-17']);

  // vorhandener Eintrag 23:55–00:15, Beginn auf 00:02 korrigiert
  const o = { start: t('2026-12-18T23:55:30'), end: t('2026-12-19T00:15:10') };
  now = t('2026-12-19T08:00');
  r = L.buildTimes({ date: '2026-12-18', start: '00:02', end: '00:15' }, o, now);
  assert.deepEqual([r.start, r.end, r.date], [t('2026-12-19T00:02'), o.end, '2026-12-19']);
  // und zurück: 00:02 → 23:55
  const o2 = { start: t('2026-12-19T00:02:00'), end: t('2026-12-19T00:15:10') };
  r = L.buildTimes({ date: '2026-12-19', start: '23:55', end: '00:15' }, o2, now);
  assert.deepEqual([r.start, r.end, r.nextDay, r.date], [t('2026-12-18T23:55'), o2.end, true, '2026-12-18']);
  // nur das Ende geändert: der Beginn bleibt, wo er war
  r = L.buildTimes({ date: '2026-12-18', start: '23:55', end: '00:20' }, o, now);
  assert.deepEqual([r.start, r.end], [o.start, t('2026-12-19T00:20')]);
  // laufende Uhr seit 23:55, nach Mitternacht auf 00:02 gestellt
  r = L.buildTimes({ date: '2026-12-18', start: '00:02', end: null }, { start: t('2026-12-18T23:55:30'), end: null }, t('2026-12-19T00:10'));
  assert.deepEqual([r.start, r.date], [t('2026-12-19T00:02'), '2026-12-19']);
  // … aber nicht in die Zukunft – und auch nicht still einen Tag zurück
  r = L.buildTimes({ date: '2026-12-18', start: '00:30', end: null }, { start: t('2026-12-18T23:55:30'), end: null }, t('2026-12-19T00:10'));
  assert.match(r.error, /Der Beginn liegt in der Zukunft/);
  r = L.buildMoment({ date: '2026-12-18', time: '00:30' }, t('2026-12-18T23:50:10'), t('2026-12-19T00:20'));
  assert.match(r.error, /Zukunft/);
  r = L.buildTimes({ date: '2026-12-19', start: '15:30', end: '15:40' }, { start: t('2026-12-19T14:00'), end: t('2026-12-19T14:20') }, t('2026-12-19T15:00'));
  assert.match(r.error, /Der Beginn liegt in der Zukunft/, 'vorhandener Eintrag springt nicht auf gestern');
});
test('Große Korrekturen bleiben am Tag, der im Formular steht', () => {
  const B = (now, o, start, end) => { const r = L.buildTimes({ date: L.dateValue(o.start), start, end }, o, t(now)); return r.error || [r.start, r.end]; };
  const M = (now, o, time) => { const r = L.buildMoment({ date: L.dateValue(o), time }, o, t(now)); return r.error || r.time; };
  // falscher Eintrag erwischt: morgens ↔ abends, auch genau 12 Stunden
  const m = { start: t('2026-12-19T06:00'), end: t('2026-12-19T06:20') };
  assert.deepEqual(B('2026-12-19T21:00', m, '19:00', '19:20'), [t('2026-12-19T19:00'), t('2026-12-19T19:20')]);
  assert.deepEqual(B('2026-12-19T21:00', m, '18:00', '18:20'), [t('2026-12-19T18:00'), t('2026-12-19T18:20')]);
  const ev = { start: t('2026-12-19T20:40'), end: t('2026-12-19T21:00') };
  assert.deepEqual(B('2026-12-19T21:05', ev, '08:10', '08:30'), [t('2026-12-19T08:10'), t('2026-12-19T08:30')], 'nicht „liegt in der Zukunft“');
  const mo = { start: t('2026-12-19T08:00'), end: t('2026-12-19T08:20') };
  assert.deepEqual(B('2026-12-19T21:05', mo, '20:30', '20:50'), [t('2026-12-19T20:30'), t('2026-12-19T20:50')], 'nicht gestern');
  assert.match(B('2026-12-19T21:05', mo, '22:00', '22:20'), /Der Beginn liegt in der Zukunft/);
  // nur der Beginn weit verschoben, Ende unberührt: kein stiller Sprung, sondern Nachfrage
  assert.equal(B('2026-12-19T21:00', m, '19:00', '06:20'), 'Das Ende liegt vor dem Beginn.');
  assert.deepEqual(B('2026-12-19T21:00', m, '05:50', '06:20'), [t('2026-12-19T05:50'), m.end]);
  // älterer Eintrag: bleibt an seinem Tag
  const old = { start: t('2026-12-10T14:00'), end: t('2026-12-10T14:20') };
  assert.deepEqual(B('2026-12-19T15:00', old, '02:00', '02:20'), [t('2026-12-10T02:00'), t('2026-12-10T02:20')]);
  assert.deepEqual(B('2026-12-19T15:00', old, '23:00', '23:20'), [t('2026-12-10T23:00'), t('2026-12-10T23:20')]);
  const y = { start: t('2026-12-18T23:00'), end: t('2026-12-18T23:20') };
  assert.deepEqual(B('2026-12-19T10:00', y, '08:00', '08:20'), [t('2026-12-18T08:00'), t('2026-12-18T08:20')], 'gezeigter Tag gilt');
  // Windeln genauso
  assert.equal(M('2026-12-19T22:00', t('2026-12-19T07:10'), '20:10'), t('2026-12-19T20:10'));
  assert.equal(M('2026-12-19T21:05', t('2026-12-19T21:00:12'), '08:30'), t('2026-12-19T08:30'));
  assert.equal(M('2026-12-19T21:05', t('2026-12-19T20:00'), '07:00'), t('2026-12-19T07:00'));
  assert.match(M('2026-12-19T21:05', t('2026-12-19T08:00'), '23:00'), /Zukunft/);
  assert.equal(M('2026-12-19T09:00', t('2026-12-18T23:50'), '08:30'), t('2026-12-18T08:30'));
  // kleine Korrektur, die in die Zukunft führt: ablehnen statt einen Tag zurückspringen
  assert.match(M('2026-12-19T00:20', t('2026-12-18T23:50:10'), '00:30'), /Zukunft/);
});
test('Uhr vergessen zu stoppen: der neue Beginn gehört zum Ende', () => {
  const lg = { start: t('2026-12-18T20:00:10'), end: t('2026-12-19T09:00:20') };
  const now = t('2026-12-19T09:00:25');
  const B = (o, start, end) => { const r = L.buildTimes({ date: L.dateValue(o.start), start, end }, o, now); return r.error || [r.start, r.end, r.date]; };
  assert.equal(B(lg, '20:00', '09:00'), 'Das wären 13 Std. Bitte die Zeiten prüfen.');
  assert.deepEqual(B(lg, '08:40', '09:00'), [t('2026-12-19T08:40'), lg.end, '2026-12-19'], 'heute, nicht gestern 08:40');
  assert.deepEqual(B(lg, '08:40', '08:55'), [t('2026-12-19T08:40'), t('2026-12-19T08:55'), '2026-12-19']);
  assert.deepEqual(B(lg, '20:00', '20:25'), [lg.start, t('2026-12-18T20:25'), '2026-12-18'], 'oder: gestern Abend gestillt, Ende korrigiert');
  assert.equal(B(lg, '20:30', '09:00'), 'Das wären 12 Std 30 Min. Bitte die Zeiten prüfen.');
  const lg3 = { start: t('2026-12-16T20:00:10'), end: t('2026-12-19T09:00:20') };
  assert.deepEqual(B(lg3, '08:40', '09:00'), [t('2026-12-19T08:40'), lg3.end, '2026-12-19'], 'auch nach mehreren Tagen');
});
test('Beginn der laufenden Uhr: die letzte passende Uhrzeit, nie die Zukunft', () => {
  const R = (now, s0, start) => { const r = L.buildTimes({ date: L.dateValue(s0), start, end: null }, { start: s0, end: null }, t(now)); return r.error || r.start; };
  assert.equal(R('2026-12-19T09:00:20', t('2026-12-18T20:00:10'), '08:50'), t('2026-12-19T08:50'), 'läuft seit gestern: 08:50 ist heute');
  assert.equal(R('2026-12-19T00:10', t('2026-12-18T23:55:30'), '00:02'), t('2026-12-19T00:02'));
  assert.equal(R('2026-12-19T00:10', t('2026-12-18T23:55:30'), '23:50'), t('2026-12-18T23:50'));
  assert.match(R('2026-12-19T00:10', t('2026-12-18T23:55:30'), '00:30'), /Der Beginn liegt in der Zukunft/);
  assert.match(R('2026-12-19T09:00', t('2026-12-19T08:50'), '12:00'), /Der Beginn liegt in der Zukunft/);
  assert.equal(R('2026-12-19T09:00', t('2026-12-19T08:50'), '21:30'), t('2026-12-18T21:30'));
  assert.equal(R('2026-12-19T09:00', t('2026-12-19T08:50:42'), '08:50'), t('2026-12-19T08:50:42'), 'gleiche Minute behält die Sekunden');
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
  // Eintrag in der zweiten 2-Uhr-Stunde: unverändert speichern verschiebt nichts
  let o = { start: z('2026-10-25T02:10:20+01:00'), end: z('2026-10-25T02:40:05+01:00') };
  let r = L.buildTimes({ date: '2026-10-25', start: '02:10', end: '02:40' }, o, now);
  assert.deepEqual([r.start, r.end], [o.start, o.end]);
  r = L.buildTimes({ date: '2026-10-25', start: '02:10', end: '02:40', dateFixed: true }, o, now);
  assert.deepEqual([r.start, r.end], [o.start, o.end]);
  // 02:50–03:10 nach der Umstellung bleibt 20 Minuten
  o = { start: z('2026-10-25T02:50:00+01:00'), end: z('2026-10-25T03:10:00+01:00') };
  r = L.buildTimes({ date: '2026-10-25', start: '02:50', end: '03:10' }, o, now);
  assert.equal(r.end - r.start, 20 * MIN);
  // Eintrag über die Umstellung: 02:50 (Sommerzeit) bis 02:10 (Winterzeit) = 20 Minuten
  o = { start: z('2026-10-25T02:50:00+02:00'), end: z('2026-10-25T02:10:00+01:00') };
  r = L.buildTimes({ date: '2026-10-25', start: '02:50', end: '02:10' }, o, now);
  assert.deepEqual([r.start, r.end, r.error], [o.start, o.end, undefined]);
  r = L.buildTimes({ date: '2026-10-25', start: '02:50', end: '02:15' }, o, now);
  assert.equal(r.end, z('2026-10-25T02:15:00+01:00'), 'Ende: erster Zeitpunkt nach dem Beginn');
  r = L.buildTimes({ date: '2026-10-25', start: '02:45', end: '02:10' }, o, now);
  assert.equal(r.start, z('2026-10-25T02:45:00+02:00'), 'geänderter Beginn bleibt in derselben der beiden Stunden');
  assert.equal(r.end, o.end);
  // 02:10 (erste Stunde) bis 02:20 (zweite Stunde) = 70 Minuten; nur der Beginn ändert sich: das Ende bleibt, wo es war
  o = { start: z('2026-10-25T02:10:20+02:00'), end: z('2026-10-25T02:20:40+01:00') };
  r = L.buildTimes({ date: '2026-10-25', start: '02:11', end: '02:20' }, o, now);
  assert.deepEqual([r.start, r.end], [z('2026-10-25T02:11:00+02:00'), o.end], 'nicht plötzlich 9 Minuten');
  // neu eintragen: das Vorkommen, das am nächsten an jetzt liegt und nicht in der Zukunft
  r = L.buildTimes({ date: '2026-10-25', start: '02:10', end: '02:40' }, null, z('2026-10-25T02:45:00+01:00'));
  assert.deepEqual([r.start, r.end], [z('2026-10-25T02:10:00+01:00'), z('2026-10-25T02:40:00+01:00')]);
  r = L.buildTimes({ date: '2026-10-25', start: '02:10', end: '02:40' }, null, z('2026-10-25T02:45:00+02:00'));
  assert.deepEqual([r.start, r.end], [z('2026-10-25T02:10:00+02:00'), z('2026-10-25T02:40:00+02:00')]);
  // Windel in der zweiten Stunde
  const d = z('2026-10-25T02:30:15+01:00');
  assert.equal(L.buildMoment({ date: '2026-10-25', time: '02:30' }, d, now).time, d);
  assert.equal(L.buildMoment({ date: '2026-10-25', time: '02:35' }, d, now).time, z('2026-10-25T02:35:00+01:00'));
  assert.equal(L.buildMoment({ date: '2026-10-25', time: '02:30' }, null, z('2026-10-25T02:40:00+01:00')).time, z('2026-10-25T02:30:00+01:00'));
  // Frühjahr: 02:30 gibt es nicht – kein Absturz, nichts in der Zukunft
  r = L.buildTimes({ date: '2026-03-29', start: '02:30', end: '03:40' }, null, z('2026-03-29T12:00:00+02:00'));
  assert.equal(r.error, undefined);
  assert.ok(r.start < r.end && r.end <= z('2026-03-29T12:00:00+02:00'));
});
test('Unverändert speichern ändert nie etwas (Stichproben rund ums Jahr)', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const centers = [t('2026-10-25T02:30'), t('2026-03-29T02:30'), t('2026-12-31T23:50'), t('2026-07-01T12:00'), t('2027-10-31T02:30')];
  for (let i = 0; i < 30000; i++) {
    const c = centers[i % centers.length];
    const start = c + Math.floor((rnd() - 0.5) * 6 * 3600) * 1000;
    const end = start + Math.floor(rnd() * 4.9 * 3600) * 1000;
    const now = end + Math.floor(rnd() * 72 * 3600) * 1000 + 60000;
    const o = { start, end };
    for (const fixed of [false, true]) {
      const r = L.buildTimes({ date: L.dateValue(start), start: L.clock(start), end: L.clock(end), dateFixed: fixed }, o, now);
      assert.deepEqual([r.start, r.end, r.error], [start, end, undefined], `${new Date(start).toISOString()} – ${new Date(end).toISOString()}`);
      const m = L.buildMoment({ date: L.dateValue(start), time: L.clock(start), dateFixed: fixed }, start, now);
      assert.equal(m.time, start);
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
    const r = L.buildTimes({ date: L.dateValue(now), start: time, end: null }, null, now);
    // dieselbe Uhrzeit heute (alle Vorkommen, falls die Stunde doppelt ist)
    const today = new Date(now); today.setHours(h, mi, 0, 0);
    const ahead = today.getTime() - now;
    if (m.error) {
      // abgelehnt wird nur, was heute noch bevorsteht und höchstens 6 Stunden (plus doppelte Stunde) entfernt ist
      assert.ok(ahead > -3600000 && ahead <= 7 * 3600000, `${time} um ${new Date(now).toISOString()} abgelehnt`);
      assert.ok(r.error);
      continue;
    }
    assert.ok(m.time <= now && now - m.time < 25 * 3600000, `${time} um ${new Date(now).toISOString()} → ${new Date(m.time).toISOString()}`);
    assert.equal(r.start, m.time);
    assert.equal(r.date, L.dateValue(r.start));
  }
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
  const g = L.groupDays(db.entries, [], now, 7);
  assert.deepEqual(g.groups.map((x) => x.label), ['Heute', 'Gestern', 'Mi, 16. Dez.']);
  assert.deepEqual(g.groups.map((x) => x.rows.length), [2, 2, 1]);
  assert.equal(g.groups[0].rows[0].gap, 170);
  assert.equal(g.groups[0].rows[1].gap, 390, 'Abstand über Mitternacht');
  assert.equal(g.groups[2].rows[0].gap, null);
  assert.equal(g.more, false);
  const g2 = L.groupDays(db.entries, [], now, 2);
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
test('Verlauf: Stillzeiten und Windeln nach Tagen', () => {
  const db = L.emptyDb();
  L.addEntry(db, { start: t('2026-12-19T09:00'), end: t('2026-12-19T09:20') });
  L.addEntry(db, { start: t('2026-12-17T08:00'), end: t('2026-12-17T08:20') });
  L.addDiaper(db, { time: t('2026-12-19T09:30'), kind: 'N' });
  L.addDiaper(db, { time: t('2026-12-19T07:00'), kind: 'NS' });
  L.addDiaper(db, { time: t('2026-12-18T23:59:59'), kind: 'S' });
  L.addDiaper(db, { time: t('2026-12-15T12:00'), kind: 'N' });
  const now = t('2026-12-19T10:00');
  const g = L.groupDays(db.entries, db.diapers, now, 7);
  assert.deepEqual(g.groups.map((x) => x.label), ['Heute', 'Gestern', 'Do, 17. Dez.', 'Di, 15. Dez.']);
  assert.deepEqual(g.groups.map((x) => x.rows.length), [1, 0, 1, 0]);
  assert.deepEqual(g.groups.map((x) => x.diapers.length), [2, 1, 0, 1]);
  assert.deepEqual([g.groups[0].wet, g.groups[0].stool], [2, 1]);
  assert.deepEqual([g.groups[1].wet, g.groups[1].stool], [0, 1]);
  assert.equal(g.groups[0].diapers[0].time, t('2026-12-19T09:30'), 'neueste Windel zuerst');
  assert.equal(g.groups[0].rows[0].gap, 49 * 60, 'Abstand über den Windel-Tag hinweg');
  assert.equal(g.more, false);
  const g2 = L.groupDays(db.entries, db.diapers, now, 3);
  assert.equal(g2.groups.length, 3);
  assert.equal(g2.more, true);
  const g3 = L.groupDays([], [], now, 7);
  assert.deepEqual(g3, { groups: [], more: false });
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
  L.deleteEntry(both, both.entries[0].id);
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
  L.addEntry(twin, { start: t('2026-12-19T12:00'), end: t('2026-12-19T12:20'), side: 'L' });
  L.addEntry(twin, { start: t('2026-12-19T12:00'), end: t('2026-12-19T12:20'), side: 'R' });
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

/* ---------- Zufallstest ---------- */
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
    if (op === 0) changed = L.startRunning(db, now);
    else if (op === 1) { if (L.stopRunning(db, now)) { changed = true; expected++; } }
    else if (op === 2) changed = !!L.discardRunning(db);
    else if (op === 3 && db.entries.length) { L.deleteEntry(db, db.entries[Math.floor(rnd() * db.entries.length)].id); changed = true; expected--; }
    else if (op === 4) { if (L.addEntry(db, { start: now - 40 * MIN, end: now - 20 * MIN })) { changed = true; expected++; } }
    else if (op === 5 && db.entries.length) { const e = db.entries[0]; changed = !!L.updateEntry(db, e.id, { start: e.start - MIN, end: e.end, side: 'L' }); }
    else if (op === 6) changed = L.toggleRunningSide(db, rnd() < 0.5 ? 'L' : 'R');
    else if (op === 7) { if (L.addDiaper(db, { time: now - Math.floor(rnd() * 30) * MIN, kind: ['N', 'S', 'NS'][Math.floor(rnd() * 3)] })) { changed = true; expectedD++; } }
    else if (op === 8 && db.diapers.length) { L.deleteDiaper(db, db.diapers[Math.floor(rnd() * db.diapers.length)].id); changed = true; expectedD--; }
    else if (op === 9 && db.diapers.length) { const d = db.diapers[Math.floor(rnd() * db.diapers.length)]; changed = !!L.updateDiaper(db, d.id, { time: d.time - MIN, kind: d.kind === 'N' ? 'S' : 'N' }); }
    else if (op === 10) { const ml = 10 + Math.floor(rnd() * 20) * 10; if (L.addBottle(db, { time: now - Math.floor(rnd() * 30) * MIN, ml })) { changed = true; expectedB++; expectedMl += ml; } }
    else if (op === 11 && db.bottles.length) { const gone = L.deleteBottle(db, db.bottles[Math.floor(rnd() * db.bottles.length)].id); changed = true; expectedB--; expectedMl -= gone.ml; }
    else if (op === 12 && db.bottles.length) { const b = db.bottles[Math.floor(rnd() * db.bottles.length)]; if (L.updateBottle(db, b.id, { time: b.time - MIN, ml: b.ml + 5 })) { changed = true; expectedMl += 5; } }
    if (changed) L.save(s, db);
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
    const g = L.groupDays(check.entries, check.diapers, now, 1e9, check.bottles);
    assert.equal(g.groups.reduce((n, x) => n + x.rows.length, 0), expected, 'Verlauf zeigt alle Stillzeiten');
    assert.equal(g.groups.reduce((n, x) => n + x.diapers.length, 0), expectedD, 'Verlauf zeigt alle Windeln');
    assert.equal(g.groups.reduce((n, x) => n + x.bottles.length, 0), expectedB, 'Verlauf zeigt alle Pre-Einträge');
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
  assert.equal(L.bottleSummary(1, 60), 'Pre-Milch · 1 Mal · 60 ml');
  assert.equal(L.bottleSummary(3, 210), 'Pre-Milch · 3 Mal · 210 ml');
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
  L.addEntry(db, { start: t('2026-12-21T08:00'), end: t('2026-12-21T08:20'), side: 'L' });
  L.addBottle(db, { time: t('2026-12-21T08:25'), ml: 60 });
  L.addBottle(db, { time: t('2026-12-21T12:00'), ml: 90 });
  L.addBottle(db, { time: t('2026-12-20T23:50'), ml: 45 });
  L.addBottle(db, { time: t('2026-12-18T07:00'), ml: 30 });
  L.addDiaper(db, { time: t('2026-12-20T09:00'), kind: 'S' });
  const g = L.groupDays(db.entries, db.diapers, now, 10, db.bottles);
  assert.deepEqual(g.groups.map((x) => x.label), ['Heute', 'Gestern', 'Fr, 18. Dez.']);
  assert.deepEqual(g.groups.map((x) => [x.rows.length, x.diapers.length, x.bottles.length, x.ml]), [[1, 0, 2, 150], [0, 1, 1, 45], [0, 0, 1, 30]]);
  assert.deepEqual(g.groups[0].bottles.map((b) => b.ml), [90, 60], 'neueste zuerst');
  // ohne die Liste (alter Aufruf) geht es weiter wie bisher
  const old = L.groupDays(db.entries, db.diapers, now, 10);
  assert.deepEqual(old.groups.map((x) => [x.label, x.bottles.length, x.ml]), [['Heute', 0, 0], ['Gestern', 0, 0]]);
  // „Ältere Tage“ zählt auch Tage, an denen es nur Pre-Milch gab
  assert.equal(L.groupDays(db.entries, db.diapers, now, 2, db.bottles).more, true);
  assert.equal(L.groupDays(db.entries, db.diapers, now, 3, db.bottles).more, false);
  // die große Anzeige oben bleibt beim Stillen
  assert.equal(L.heroInfo(db, now).last.start, t('2026-12-21T08:00'));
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

test('Auswertung: Im Schnitt zählen nur ganze Tage – keine Pause, kein Eintrag mit falschem Datum', () => {
  const now = t('2026-12-22T10:00:00');
  const day = (d, n = 9) => Array.from({ length: n }, (_, i) => ({ id: d + i, start: t(`2026-12-${d}T0${i}:00:00`), end: t(`2026-12-${d}T0${i}:20:00`), side: '' }));
  const book = (...days) => { const db = L.emptyDb(); db.entries = L.sortEntries(days.flat()); return db; };
  const mean = (db, n) => { const m = L.dayMean(L.dayStats(db, now, n)); return m && [m.days, m.feeds]; };
  const week = ['16', '17', '18', '19', '20', '21', '22'].map((d) => day(d, d === '16' ? 2 : d === '22' ? 4 : 9));
  for (const n of [7, 14, 30]) {
    assert.deepEqual(mean(book(...week), n), [5, 9], 'ohne den ersten Tag und ohne heute, ' + n);
    assert.deepEqual(mean(book(...week, day('01', 1)), n), [5, 9], 'ein Probe-Eintrag vom 1.12. ändert nichts, ' + n);
  }
  assert.deepEqual(mean(book(day('10', 3), day('11'), day('12', 2), ...week), 30), [6, 9], 'Pause: auch der letzte Tag davor und der erste danach nicht');
  assert.equal(mean(book(day('01', 1), day('22', 3)), 30), null);
  assert.equal(mean(book(day('21', 3), day('22', 3)), 7), null, 'gestern angefangen');
  assert.deepEqual(mean(book(day('20', 1), day('21'), []), 7), [1, 9], 'heute steht noch nichts da');
  // Windeln und Pre-Milch zählen genauso als Eintrag
  const db = book(day('20', 1), day('22', 1));
  db.diapers = [{ id: 'w', time: t('2026-12-21T08:00:00'), kind: 'N' }];
  const m = L.dayMean(L.dayStats(db, now, 7));
  assert.deepEqual([m.days, m.feeds, m.wet], [1, 0, 1]);
});
test('Nachtragen: sagt dazu, ob nur das Ende nicht passt', () => {
  const now = t('2026-12-22T17:20:30'), B = (start, end) => L.buildTimes({ date: '2026-12-22', start, end, dateFixed: false }, null, now);
  assert.deepEqual(B('09:30', '17:20'), { error: 'Das wären 7 Std 50 Min. Bitte die Zeiten prüfen.', needsEnd: true });
  assert.deepEqual(B('23:50', '17:20'), { error: 'Das Ende liegt vor dem Beginn.', needsEnd: true });
  assert.deepEqual(B('18:00', '17:20'), { error: 'Der Beginn liegt in der Zukunft. Stimmt das Datum?' });
});

console.log(`${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
