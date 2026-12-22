/* Stillen – Rechen- und Speicherlogik.
   Keine Oberfläche, damit sie auch in Node getestet werden kann (werkzeuge/test-logik.mjs). */
(function (root) {
  'use strict';

  var BUILD = '1.3.6-64fac88b';   // setzt werkzeuge/version.mjs

  // Stand 2: zusätzlich Windeln („diapers“). Stand 3: zusätzlich Pre-Milch („bottles“, mit Milliliter).
  // Eine ältere App-Fassung schreibt in einen neueren Stand nicht mehr (Schutz „too-new“),
  // damit sie Windeln oder Pre-Milch nicht versehentlich wegwirft.
  var SCHEMA = 3;
  // Der Name bleibt für immer gleich – unter einem neuen Namen wäre der Speicher leer.
  var KEY = 'stillen.daten.v1';
  var KEY_PREV = KEY + '.vorher';
  var KEY_RESCUE = KEY + '.defekt';
  var MIN = 60000;
  var HOUR = 60 * MIN;
  var LONG = 2 * HOUR;          // ab hier fragt die App nach, ob das Stoppen vergessen wurde
  var MAX_MANUAL = 5 * HOUR;    // länger lässt sich ein Eintrag von Hand nicht speichern
  var NEAR = 3 * HOUR;          // so weit darf eine kleine Korrektur vom bisherigen Zeitpunkt abweichen
  var AHEAD = 6 * HOUR;         // liegt eine Uhrzeit heute nur so weit voraus, ist sie eher ein Versehen als „gestern“
  var ML_MAX = 999;             // größte Menge Pre-Milch in einem Eintrag (drei Ziffern)
  var T_MIN = Date.UTC(2000, 0, 1);
  var T_MAX = Date.UTC(2100, 0, 1);
  var TARGETS = [0, 90, 120, 150, 180, 210, 240];
  var ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var TIME_RE = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
  var WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  var MON = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'];

  function fail(code) {
    var e = new Error(code);
    e.code = code;
    return e;
  }

  function tryParse(s) {
    try { return { ok: true, value: JSON.parse(s) }; } catch (e) { return { ok: false }; }
  }

  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }

  function toTime(x) {
    if (typeof x === 'string' && /^\d{9,15}$/.test(x)) x = Number(x);
    if (typeof x !== 'number' || !isFinite(x)) return null;
    x = Math.round(x);
    return x >= T_MIN && x <= T_MAX ? x : null;
  }

  function cleanSide(s) { return s === 'L' || s === 'R' || s === 'LR' ? s : ''; }

  // Windel: N = nass, S = Stuhl, NS = beides
  function cleanKind(k) { return k === 'N' || k === 'S' || k === 'NS' ? k : ''; }

  function makeId() {
    var r;
    try {
      var a = new Uint32Array(2);
      root.crypto.getRandomValues(a);
      r = a[0].toString(36) + a[1].toString(36);
    } catch (e) {
      r = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
    }
    return Date.now().toString(36) + '-' + r;
  }

  function cleanId(id) { return typeof id === 'string' && ID_RE.test(id) ? id : makeId(); }

  function cleanEntry(x) {
    if (!isObj(x)) return null;
    var s = toTime(x.start), e = toTime(x.end);
    if (s === null || e === null || e < s) return null;
    return { id: cleanId(x.id), start: s, end: e, side: cleanSide(x.side) };
  }

  function cleanDiaper(x) {
    if (!isObj(x)) return null;
    var t = toTime(x.time), k = cleanKind(x.kind);
    if (t === null || !k) return null;
    return { id: cleanId(x.id), time: t, kind: k };
  }

  // Menge in Milliliter: ganze Zahl von 1 bis 999, sonst 0 (= ungültig)
  function cleanMl(x) {
    if (typeof x === 'string' && /^\d{1,3}$/.test(x)) x = Number(x);
    if (typeof x !== 'number' || !isFinite(x) || Math.floor(x) !== x) return 0;
    return x >= 1 && x <= ML_MAX ? x : 0;
  }

  // Pre-Milch (Fläschchen): Zeitpunkt und Menge
  function cleanBottle(x) {
    if (!isObj(x)) return null;
    var t = toTime(x.time), ml = cleanMl(x.ml);
    if (t === null || !ml) return null;
    return { id: cleanId(x.id), time: t, ml: ml };
  }

  function emptyDb() {
    return { v: SCHEMA, entries: [], diapers: [], bottles: [], running: null, settings: { target: 0 }, lastBackup: 0 };
  }

  function byId(a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }

  // Neueste zuerst
  function sortEntries(list) {
    list.sort(function (a, b) { return (b.start - a.start) || (b.end - a.end) || byId(a, b); });
    return list;
  }

  function sortDiapers(list) {
    list.sort(function (a, b) { return (b.time - a.time) || byId(a, b); });
    return list;
  }

  function sortBottles(list) {
    list.sort(function (a, b) { return (b.time - a.time) || byId(a, b); });
    return list;
  }

  function cleanList(raw, clean) {
    var out = [], seen = Object.create(null);
    if (!Array.isArray(raw)) return out;
    for (var i = 0; i < raw.length; i++) {
      var c = clean(raw[i]);
      if (c && !seen[c.id]) { seen[c.id] = true; out.push(c); }
    }
    return out;
  }

  // Macht aus beliebigen gespeicherten Daten einen gültigen Stand, ohne je abzustürzen.
  // Ältere Stände (1: ohne Windeln, 2: ohne Pre-Milch) bekommen dabei einfach leere Listen dazu.
  function normalizeDb(raw) {
    var db = emptyDb();
    if (!isObj(raw)) return db;
    db.entries = sortEntries(cleanList(raw.entries, cleanEntry));
    db.diapers = sortDiapers(cleanList(raw.diapers, cleanDiaper));
    db.bottles = sortBottles(cleanList(raw.bottles, cleanBottle));
    if (isObj(raw.running)) {
      var rs = toTime(raw.running.start);
      if (rs !== null) db.running = timer(raw.running.id, rs, raw.running.side);
    }
    if (isObj(raw.settings)) {
      var t = Number(raw.settings.target);
      if (TARGETS.indexOf(t) >= 0) db.settings.target = t;
    }
    var lb = toTime(raw.lastBackup);
    if (lb !== null) db.lastBackup = lb;
    return db;
  }

  /* ---------- Speichern ---------- */

  function readKey(storage, key) {
    try { return storage.getItem(key); } catch (e) { return null; }
  }

  function parseDbJson(s) {
    if (s === null || s === undefined) return null;
    var p = tryParse(s);
    return p.ok && isObj(p.value) ? p.value : null;
  }

  // Liest den Hauptstand; ist er kaputt, die Kopie davor.
  function load(storage) {
    var main = readKey(storage, KEY);
    var mainObj = parseDbJson(main);
    if (mainObj) {
      return { db: normalizeDb(mainObj), source: 'main', tooNew: Number(mainObj.v) > SCHEMA, corrupt: null };
    }
    var prevObj = parseDbJson(readKey(storage, KEY_PREV));
    if (prevObj) {
      return { db: normalizeDb(prevObj), source: 'prev', tooNew: Number(prevObj.v) > SCHEMA, corrupt: main };
    }
    return { db: emptyDb(), source: main === null ? 'empty' : 'lost', tooNew: false, corrupt: main };
  }

  // Schreibt den Stand. Vorher wandert der alte Stand in eine Kopie.
  // Schutz: Verschwindet auf einmal mehr als ein Eintrag einer Art (Stillzeit, Windel, Pre-Milch), wird nichts geschrieben.
  function save(storage, db, opts) {
    opts = opts || {};
    var json = JSON.stringify({
      v: SCHEMA,
      entries: db.entries,
      diapers: db.diapers,
      bottles: db.bottles,
      running: db.running,
      settings: db.settings,
      lastBackup: db.lastBackup
    });
    var current = storage.getItem(KEY);
    var currentObj = parseDbJson(current);
    if (currentObj) {
      if (Number(currentObj.v) > SCHEMA) throw fail('too-new');
      if (!opts.allowShrink) {
        var before = normalizeDb(currentObj);
        if (db.entries.length < before.entries.length - 1 || db.diapers.length < before.diapers.length - 1 ||
            db.bottles.length < before.bottles.length - 1) {
          throw fail('shrink');
        }
      }
    }
    if (current === json) return false;
    if (currentObj) {
      try { storage.setItem(KEY_PREV, current); } catch (e) { /* Kopie ist nur ein Zusatz */ }
    }
    try {
      storage.setItem(KEY, json);
    } catch (e) {
      try {
        storage.removeItem(KEY_PREV);
        storage.setItem(KEY, json);
      } catch (e2) {
        throw fail('quota');
      }
    }
    if (storage.getItem(KEY) !== json) throw fail('verify');
    return true;
  }

  /* ---------- Änderungen am Stand ---------- */

  function indexOfId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return i;
    return -1;
  }

  function getEntry(db, id) {
    var i = indexOfId(db.entries, id);
    return i < 0 ? null : db.entries[i];
  }

  // Die laufende Uhr. Ihre Kennung ist der ursprüngliche Beginn und bleibt gleich, auch wenn der Beginn später
  // korrigiert wird – nur dann steht sie extra dabei. So wissen alle Handys, dass sie dieselbe Uhr meinen.
  function timer(id, start, side) {
    var r = { start: start, side: cleanSide(side) };
    if (typeof id === 'string' && /^[0-9a-z]{1,12}$/.test(id) && id !== start.toString(36)) r.id = id;
    return r;
  }
  function runId(r) { return r.id || r.start.toString(36); }
  function moveRunning(db, start) {
    if (!db.running || db.running.start === start) return false;
    db.running = timer(runId(db.running), start, db.running.side);
    return true;
  }
  // Zwei Uhren mit fast gleichem Beginn meinen dasselbe Stillen (zwei Handys, eines davon gerade ohne Netz).
  // Nur zehn Minuten: Neugeborene trinken oft schon nach einer halben Stunde wieder.
  function sameFeeding(a, b) { return Math.abs(a.start - b.start) <= 10 * MIN; }

  function startRunning(db, now) {
    if (db.running) return false;
    db.running = { start: now, side: '' };
    return true;
  }

  function stopRunning(db, now) {
    if (!db.running) return null;
    // Kennung aus der Uhr: Tippen zwei Handys bei derselben Uhr auf „Fertig“, wird daraus trotzdem nur ein Eintrag.
    var id = 'uhr-' + runId(db.running), old = indexOfId(db.entries, id);
    if (old >= 0) db.entries.splice(old, 1);   // diese Uhr war schon einmal beendet und lief weiter: gilt bis jetzt
    var e = { id: id, start: db.running.start, end: Math.max(now, db.running.start), side: db.running.side };
    db.entries.push(e);
    sortEntries(db.entries);
    db.running = null;
    return e;
  }

  function discardRunning(db) {
    var r = db.running;
    if (!r) return null;
    db.running = null;
    return r;
  }

  function restoreRunning(db, r) {
    if (db.running || !r) return false;
    var s = toTime(r.start);
    if (s === null) return false;
    db.running = timer(r.id, s, r.side);
    return true;
  }

  function toggleSide(side, which) {
    var l = side.indexOf('L') >= 0, r = side.indexOf('R') >= 0;
    if (which === 'L') l = !l;
    if (which === 'R') r = !r;
    return (l ? 'L' : '') + (r ? 'R' : '');
  }

  function toggleRunningSide(db, which) {
    if (!db.running) return false;
    db.running.side = toggleSide(db.running.side, which);
    return true;
  }

  function addEntry(db, x) {
    var e = cleanEntry(x);
    if (!e) return null;
    if (indexOfId(db.entries, e.id) >= 0) e.id = makeId();
    db.entries.push(e);
    sortEntries(db.entries);
    return e;
  }

  function updateEntry(db, id, x) {
    var i = indexOfId(db.entries, id);
    if (i < 0) return null;
    var e = cleanEntry({ id: id, start: x.start, end: x.end, side: x.side });
    if (!e) return null;
    var old = db.entries[i];
    if (old.start === e.start && old.end === e.end && old.side === e.side) return null;
    db.entries[i] = e;
    sortEntries(db.entries);
    return e;
  }

  function deleteEntry(db, id) {
    var i = indexOfId(db.entries, id);
    if (i < 0) return null;
    return db.entries.splice(i, 1)[0];
  }

  /* Windeln */

  function getDiaper(db, id) {
    var i = indexOfId(db.diapers, id);
    return i < 0 ? null : db.diapers[i];
  }

  function addDiaper(db, x) {
    var d = cleanDiaper(x);
    if (!d) return null;
    if (indexOfId(db.diapers, d.id) >= 0) d.id = makeId();
    db.diapers.push(d);
    sortDiapers(db.diapers);
    return d;
  }

  function updateDiaper(db, id, x) {
    var i = indexOfId(db.diapers, id);
    if (i < 0) return null;
    var d = cleanDiaper({ id: id, time: x.time, kind: x.kind });
    if (!d) return null;
    var old = db.diapers[i];
    if (old.time === d.time && old.kind === d.kind) return null;
    db.diapers[i] = d;
    sortDiapers(db.diapers);
    return d;
  }

  function deleteDiaper(db, id) {
    var i = indexOfId(db.diapers, id);
    if (i < 0) return null;
    return db.diapers.splice(i, 1)[0];
  }

  /* Pre-Milch */

  function getBottle(db, id) {
    var i = indexOfId(db.bottles, id);
    return i < 0 ? null : db.bottles[i];
  }

  function addBottle(db, x) {
    var b = cleanBottle(x);
    if (!b) return null;
    if (indexOfId(db.bottles, b.id) >= 0) b.id = makeId();
    db.bottles.push(b);
    sortBottles(db.bottles);
    return b;
  }

  function updateBottle(db, id, x) {
    var i = indexOfId(db.bottles, id);
    if (i < 0) return null;
    var b = cleanBottle({ id: id, time: x.time, ml: x.ml });
    if (!b) return null;
    var old = db.bottles[i];
    if (old.time === b.time && old.ml === b.ml) return null;
    db.bottles[i] = b;
    sortBottles(db.bottles);
    return b;
  }

  function deleteBottle(db, id) {
    var i = indexOfId(db.bottles, id);
    if (i < 0) return null;
    return db.bottles.splice(i, 1)[0];
  }

  // Menge aus dem Formular: nur Ziffern (ein angehängtes „ml“ und Leerzeichen stören nicht). null = ungültig.
  function parseMl(text) {
    var t = String(text === null || text === undefined ? '' : text).replace(/\s+/g, '').replace(/ml$/i, '');
    if (!/^\d{1,4}$/.test(t)) return null;
    var n = Number(t);
    return n >= 1 && n <= ML_MAX ? n : null;
  }

  // Sicherung einlesen: nur Fehlendes kommt dazu, nichts wird überschrieben.
  // Fügt aus einer Sicherung dazu, was fehlt. Zweimal dieselbe Sicherung einlesen bringt nichts doppelt:
  // Ein Eintrag gilt als vorhanden, wenn seine Kennung schon da ist oder wenn es hier einen mit gleichem Inhalt gibt.
  // Stehen in der Sicherung zwei Einträge mit gleichem Inhalt, gibt es danach auch hier zwei – nichts fällt zusammen.
  function mergeInto(target, list, clean, sameKey, sort) {
    var idKey = Object.create(null), free = Object.create(null), seen = Object.create(null);
    var rest = [], added = 0, i, x, k;
    target.forEach(function (t) {
      var key = sameKey(t);
      idKey[t.id] = key;
      free[key] = (free[key] || 0) + 1;
    });
    // 1. Was die Sicherung über die Kennung hier wiederfindet, ist damit vergeben.
    for (i = 0; i < list.length; i++) {
      x = clean(list[i]);
      if (!x) continue;
      if (idKey[x.id] === undefined) { rest.push(x); continue; }
      k = sameKey(x);
      if (idKey[x.id] === k && !seen[x.id]) { free[k]--; seen[x.id] = 1; }
    }
    // 2. Der Rest: Gleicher Inhalt, der hier noch keinem Eintrag der Sicherung zugeordnet ist, gilt als vorhanden.
    for (i = 0; i < rest.length; i++) {
      x = rest[i];
      if (idKey[x.id] !== undefined) continue;   // dieselbe Kennung zweimal in der Sicherung
      k = sameKey(x);
      if ((free[k] || 0) > 0) { free[k]--; continue; }
      target.push(x);
      idKey[x.id] = k;
      added++;
    }
    if (added) sort(target);
    return added;
  }

  function mergeEntries(db, list) {
    return mergeInto(db.entries, list || [], cleanEntry, function (e) { return e.start + ':' + e.end; }, sortEntries);
  }

  function mergeDiapers(db, list) {
    return mergeInto(db.diapers, list || [], cleanDiaper, function (d) { return d.time + ':' + d.kind; }, sortDiapers);
  }

  function mergeBottles(db, list) {
    return mergeInto(db.bottles, list || [], cleanBottle, function (b) { return b.time + ':' + b.ml; }, sortBottles);
  }

  function makeBackup(db, now) {
    return JSON.stringify({
      app: 'stillen',
      v: SCHEMA,
      erstellt: new Date(now).toISOString(),
      anzahl: db.entries.length,
      windeln: db.diapers.length,
      pre: db.bottles.length,
      entries: db.entries,
      diapers: db.diapers,
      bottles: db.bottles,
      settings: db.settings
    }, null, 1);
  }

  // Nimmt Sicherungen aller Stände an (auch alte ohne Windeln oder Pre-Milch) und zur Not den rohen Speicherstand.
  function parseBackup(text) {
    var p = tryParse(text);
    if (!p.ok || !isObj(p.value) || !Array.isArray(p.value.entries)) return { error: true };
    var v = Number(p.value.v);
    if (p.value.app !== 'stillen' && !(v >= 1 && v <= SCHEMA)) return { error: true };
    var t = isObj(p.value.settings) ? Number(p.value.settings.target) : 0;
    return {
      entries: cleanList(p.value.entries, cleanEntry),
      diapers: cleanList(p.value.diapers, cleanDiaper),
      bottles: cleanList(p.value.bottles, cleanBottle),
      target: TARGETS.indexOf(t) >= 0 ? t : 0
    };
  }

  /* ---------- Zeiten und Texte ---------- */

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function clock(ts) {
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function dateValue(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function dayStart(ts) {
    var d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function daysBetween(a, b) { return Math.round((dayStart(b) - dayStart(a)) / 86400000); }

  // Ganze Minuten so, wie sie auf der Uhr stehen (14:05 bis 14:30 = 25 Min)
  function minutesBetween(a, b) { return Math.floor(b / MIN) - Math.floor(a / MIN); }

  function durText(m) {
    if (!(m >= 1)) return 'unter 1 Min';
    var h = Math.floor(m / 60), mm = m % 60;
    if (!h) return mm + ' Min';
    return mm ? h + ' Std ' + mm + ' Min' : h + ' Std';
  }

  function durShort(m) {
    if (!(m >= 1)) return '<1 Min';
    if (m < 60) return m + ' Min';
    return Math.floor(m / 60) + ':' + pad(m % 60) + ' Std';
  }

  // Abstand als Stunden:Minuten; ab 100 Stunden in Tagen, damit es in die Spalte passt
  function gapText(m) {
    if (m === null || m === undefined) return '–';
    if (m < 0) m = 0;
    if (m >= 6000) return Math.floor(m / 1440) + ' Tg';
    return Math.floor(m / 60) + ':' + pad(m % 60);
  }

  function sinceText(m) { return m >= 1 ? durText(m) : 'gerade eben'; }

  // „vor 1 Std 20 Min“, nach einem Tag lieber Datum und Uhrzeit
  function lastText(ts, now) {
    var m = minutesBetween(ts, now);
    if (m < 1) return 'gerade eben';
    if (m < 24 * 60) return 'vor ' + durText(m);
    return dayLabel(ts, now) + ', ' + clock(ts);
  }

  function timerText(ms) {
    if (!(ms > 0)) ms = 0;
    var s = Math.floor(ms / 1000);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h ? h + ':' + pad(m) + ':' + pad(sec) : pad(m) + ':' + pad(sec);
  }

  function longDate(ts) {
    var d = new Date(ts);
    return d.getDate() + '. ' + MON[d.getMonth()] + ' ' + d.getFullYear();
  }

  function dayLabel(ts, now) {
    var diff = daysBetween(ts, now);
    if (diff === 0) return 'Heute';
    if (diff === 1) return 'Gestern';
    var d = new Date(ts);
    var label = WD[d.getDay()] + ', ' + d.getDate() + '. ' + MON[d.getMonth()];
    if (d.getFullYear() !== new Date(now).getFullYear()) label += ' ' + d.getFullYear();
    return label;
  }

  function sideText(side, long) {
    if (side === 'L') return long ? 'Links' : 'L';
    if (side === 'R') return long ? 'Rechts' : 'R';
    if (side === 'LR') return long ? 'Beide Seiten' : 'L+R';
    return '';
  }

  function kindText(kind) {
    if (kind === 'N') return 'nass';
    if (kind === 'S') return 'Stuhl';
    if (kind === 'NS') return 'beides';
    return '';
  }

  function diaperSummary(count, wet, stool) {
    return count + (count === 1 ? ' Windel' : ' Windeln') + ' · ' + wet + ' nass · ' + stool + ' Stuhl';
  }

  function mlText(ml) { return ml + ' ml'; }

  // „Pre-Milch · 2 Mal · 150 ml“
  function bottleSummary(count, total) {
    return 'Pre-Milch · ' + count + ' Mal · ' + mlText(total);
  }

  function backupText(ts, now) {
    if (!ts) return 'noch nie';
    var d = daysBetween(ts, now);
    if (d <= 0) return 'heute';
    if (d === 1) return 'gestern';
    return 'vor ' + d + ' Tagen';
  }

  /* ---------- Formulare: aus Datum und Uhrzeit einen Zeitpunkt machen ---------- */

  function parseDate(s) {
    var dm = DATE_RE.exec(s || '');
    if (!dm) return null;
    var y = +dm[1], mo = +dm[2] - 1, d = +dm[3];
    var check = new Date(y, mo, d);
    if (check.getFullYear() !== y || check.getMonth() !== mo || check.getDate() !== d) return null;
    if (toTime(check.getTime()) === null) return null;
    return { y: y, mo: mo, d: d };
  }

  function parseClock(s) {
    var tm = TIME_RE.exec(s || '');
    if (!tm || +tm[1] > 23 || +tm[2] > 59) return null;
    return { h: +tm[1], m: +tm[2], text: pad(+tm[1]) + ':' + tm[2] };
  }

  function dayOf(ts) {
    var d = new Date(ts);
    return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate() };
  }

  // Alle Zeitpunkte, an denen die Uhr an diesem Tag (plus „offset“ Tage) diese Uhrzeit zeigt.
  // Fast immer genau einer; in der doppelten Stunde der Zeitumstellung im Herbst zwei.
  function occurrences(day, c, offset) {
    var t = new Date(day.y, day.mo, day.d + (offset || 0), c.h, c.m).getTime();
    var shown = new Date(t), out = [t];
    [t - HOUR, t + HOUR].forEach(function (x) {
      var dx = new Date(x);
      if (dx.getHours() === shown.getHours() && dx.getMinutes() === shown.getMinutes() && dx.getDate() === shown.getDate()) out.push(x);
    });
    return out.sort(function (a, b) { return a - b; });
  }

  // Der Zeitpunkt aus der Liste, der „ref“ am nächsten liegt
  function nearest(list, ref) {
    var best = null;
    for (var i = 0; i < list.length; i++) {
      if (best === null || Math.abs(list[i] - ref) < Math.abs(best - ref)) best = list[i];
    }
    return best;
  }

  function upTo(list, limit) {
    return list.filter(function (t) { return t <= limit; });
  }

  function around(base, c) {
    return occurrences(base, c, -1).concat(occurrences(base, c, 0), occurrences(base, c, 1));
  }

  /* Welcher Tag ist gemeint, wenn nur eine Uhrzeit im Formular steht?
     Grundsatz: Es gilt, was im Formular steht. Die App weicht davon nur ab, wo das Ergebnis sonst
     offensichtlich nicht gemeint wäre – und niemals stillschweigend um einen Tag bei großen Änderungen. */

  // Datum von Hand gewählt: genau dieser Tag. null, wenn das in der Zukunft läge.
  function resolveFixed(day, c, ref, now) {
    var list = upTo(occurrences(day, c, 0), now);
    return list.length ? nearest(list, ref) : null;
  }

  // Neuer Zeitpunkt (Nachtragen, neue Windel, Beginn der laufenden Uhr), Datum nicht von Hand gewählt:
  // heute, wenn die Uhrzeit heute schon war. Sonst gestern (nachts um 00:20 ist „23:50“ gestern) –
  // außer sie läge heute nur wenige Stunden voraus: Das ist eher ein Versehen als „gestern“ (null).
  function resolveRecent(c, now) {
    var today = dayOf(now);
    var list = occurrences(today, c, 0);
    var past = upTo(list, now);
    if (past.length) return past[past.length - 1];
    if (list[0] - now <= AHEAD) return null;
    var before = occurrences(today, c, -1);
    return before[before.length - 1];
  }

  // Das Vorkommen der Uhrzeit, das höchstens NEAR von „ref“ entfernt ist – oder null
  function nearTo(c, ref) {
    var list = around(dayOf(ref), c).filter(function (t) { return Math.abs(t - ref) <= NEAR; });
    return list.length ? nearest(list, ref) : null;
  }

  // Vorhandener Zeitpunkt, dessen Uhrzeit geändert wurde (Datum nicht von Hand gewählt):
  //  1. Kleine Korrektur: das Vorkommen nahe am bisherigen Zeitpunkt – auch über Mitternacht hinweg
  //     (Eintrag 23:55–00:15, Beginn auf 00:02: gemeint ist der nächste Tag).
  //  2. Das Ende steht fest und der neue Beginn liegt kurz davor
  //     (Uhr über Nacht vergessen, morgens den Beginn auf 08:40 gestellt: gemeint ist heute).
  //  3. Sonst der Tag, der im Formular steht.
  // null, wenn der gemeinte Zeitpunkt in der Zukunft läge (dann lieber nachfragen, als einen Tag zurückzuspringen).
  function resolveChanged(c, original, end, now) {
    var near = nearTo(c, original);
    if (near !== null) return near <= now ? near : null;
    if (end !== null && end !== undefined) {
      var eb = dayOf(end);
      var before = upTo(occurrences(eb, c, -1).concat(occurrences(eb, c, 0)), Math.min(end, now))
        .filter(function (t) { return end - t <= MAX_MANUAL; });
      if (before.length) return before[before.length - 1];
    }
    var same = upTo(occurrences(dayOf(original), c, 0), now);
    return same.length ? nearest(same, original) : null;
  }

  // Formular (Datum, Beginn, Ende) in Zeitpunkte umrechnen.
  //  - form.dateFixed: Das Datum wurde von Hand gewählt (sonst findet die App den Tag nach den Regeln oben).
  //  - Ein Feld, dessen Text unverändert ist, behält genau seinen bisherigen Zeitpunkt (samt Sekunden).
  //  - Das Ende ist sonst der erste Zeitpunkt ab dem Beginn, an dem die Uhr die Ende-Zeit zeigt (also auch über Mitternacht).
  //  - form.end === null: nur der Beginn (laufende Uhr).
  // Ergebnis: { start, end, nextDay, date } – „date“ ist der Tag des Beginns für das Datumsfeld.
  // Sonst { error }, dazu „needsEnd“, wenn nur das Ende nicht zum Beginn passt.
  function buildTimes(form, original, now) {
    var day = parseDate(form.date);
    if (!day) return { error: 'Bitte ein Datum wählen.' };
    var sc = parseClock(form.start);
    if (!sc) return { error: 'Bitte die Uhrzeit für den Beginn wählen.' };
    var wantsEnd = !(form.end === null || form.end === undefined);
    var ec = wantsEnd ? parseClock(form.end) : null;
    var fixed = !!form.dateFixed;
    var hasOrig = !!original && original.start != null;
    var hasEnd = hasOrig && original.end != null;
    var endSame = hasEnd && !!ec && ec.text === clock(original.end);
    var startSame = hasOrig && sc.text === clock(original.start) && (!fixed || form.date === dateValue(original.start));
    var start;
    if (startSame) {
      start = original.start;
    } else {
      if (fixed) {
        start = resolveFixed(day, sc, hasOrig ? original.start : now, now);
      } else if (!hasOrig || !wantsEnd) {
        start = resolveRecent(sc, now);
      } else {
        // Woran hängt der Eintrag, wenn der Beginn weit wandert? Am Ende – sofern es bleibt oder nur wenig korrigiert wird.
        var anchor = null;
        if (endSame) anchor = original.end;
        else if (hasEnd && ec) anchor = nearTo(ec, original.end);
        if (anchor !== null && anchor > now) anchor = null;
        start = resolveChanged(sc, original.start, anchor, now);
      }
      if (start === null) return { error: 'Der Beginn liegt in der Zukunft. Stimmt das Datum?' };
      if (hasOrig && Math.floor(original.start / MIN) * MIN === start) start = original.start;
    }
    if (toTime(start) === null) return { error: 'Bitte ein Datum wählen.' };
    var out = { start: start, end: null, nextDay: false, date: dateValue(start) };
    if (!wantsEnd) return out;

    if (!ec) return { error: 'Bitte die Uhrzeit für das Ende wählen.' };
    var end;
    if (endSame && (startSame || (original.end >= start && original.end - start <= MAX_MANUAL))) {
      // Text unverändert und passt weiter zum Beginn: bleibt genau, wie es war
      end = original.end;
    } else {
      var startMin = Math.floor(start / MIN) * MIN;
      var sd = dayOf(start);
      var list = occurrences(sd, ec, 0).concat(occurrences(sd, ec, 1)).filter(function (t) { return t >= startMin; });
      end = list[0];
      if (hasEnd && Math.floor(original.end / MIN) * MIN === end) end = original.end;
      if (end < start) end = start;
    }
    // Ginge nur über Mitternacht auf und wäre dann viel zu lang: Da liegt das Ende vor dem Beginn. (Lief die Uhr wirklich
    // über Nacht, stimmt die lange Dauer, und genau die steht dann da.)
    var overnight = hasEnd && dateValue(original.end) !== dateValue(original.start);
    if (!overnight && end - start > MAX_MANUAL && dateValue(end) !== dateValue(start)) return { error: 'Das Ende liegt vor dem Beginn.', needsEnd: true };
    if (Math.floor(end / MIN) * MIN > now) return { error: 'Das Ende liegt in der Zukunft.' };
    if (end - start > MAX_MANUAL) {
      return { error: 'Das wären ' + durText(minutesBetween(start, end)) + '. Bitte die Zeiten prüfen.', needsEnd: true };
    }
    out.end = end;
    out.nextDay = dateValue(end) !== dateValue(start);
    return out;
  }

  // Formular (Datum, Uhrzeit) für eine Windel. „original“ ist der bisherige Zeitpunkt oder null.
  // Regeln wie bei buildTimes. Ergebnis: { time, date }.
  function buildMoment(form, original, now) {
    var day = parseDate(form.date);
    if (!day) return { error: 'Bitte ein Datum wählen.' };
    var c = parseClock(form.time);
    if (!c) return { error: 'Bitte die Uhrzeit wählen.' };
    var fixed = !!form.dateFixed;
    var has = original !== null && original !== undefined;
    if (has && c.text === clock(original) && (!fixed || form.date === dateValue(original))) {
      return { time: original, date: dateValue(original) };
    }
    var t;
    if (fixed) t = resolveFixed(day, c, has ? original : now, now);
    else if (!has) t = resolveRecent(c, now);
    else t = resolveChanged(c, original, null, now);
    if (t === null) return { error: 'Die Uhrzeit liegt in der Zukunft. Stimmt das Datum?' };
    if (has && Math.floor(original / MIN) * MIN === t) t = original;
    return { time: t, date: dateValue(t) };
  }

  // „heute, 14:05“ / „gestern, 23:00“ / „Mi, 16. Dez., 08:10“ – für Hinweise mitten im Satz
  function whenText(ts, now) {
    var label = dayLabel(ts, now);
    if (label === 'Heute' || label === 'Gestern') label = label.toLowerCase();
    return label + ', ' + clock(ts);
  }

  // Was oben in der großen Anzeige steht
  function heroInfo(db, now) {
    var last = db.entries.length ? db.entries[0] : null;
    if (!last) return null;
    var info = { last: last, since: Math.max(0, minutesBetween(last.start, now)), next: null, overdue: false };
    if (db.settings.target) {
      var next = last.start + db.settings.target * MIN;
      if (now < next) info.next = next;
      else if (now - next < 12 * HOUR) { info.next = next; info.overdue = true; }
    }
    return info;
  }

  // Verlauf nach Tagen. rows = Stillzeiten mit „gap“ (Abstand zum Beginn des vorherigen Stillens, Minuten),
  // diapers = Windeln des Tages, wet/stool = wie oft nass bzw. Stuhl,
  // bottles = Pre-Milch des Tages, ml = Summe der Milliliter. („bottles“ steht hinten, weil es später dazukam.)
  function groupDays(entries, diapers, now, maxDays, bottles) {
    var map = Object.create(null), order = [];
    function group(ts) {
      var key = dateValue(ts);
      var g = map[key];
      if (!g) {
        g = map[key] = { key: key, sort: dayStart(ts), label: dayLabel(ts, now), rows: [], diapers: [], wet: 0, stool: 0, bottles: [], ml: 0 };
        order.push(g);
      }
      return g;
    }
    var i;
    for (i = 0; i < entries.length; i++) {
      var e = entries[i], older = entries[i + 1];
      group(e.start).rows.push({ entry: e, gap: older ? Math.max(0, minutesBetween(older.start, e.start)) : null });
    }
    for (i = 0; i < diapers.length; i++) {
      var d = diapers[i], g = group(d.time);
      g.diapers.push(d);
      if (d.kind.indexOf('N') >= 0) g.wet++;
      if (d.kind.indexOf('S') >= 0) g.stool++;
    }
    bottles = bottles || [];
    for (i = 0; i < bottles.length; i++) {
      var b = bottles[i], gb = group(b.time);
      gb.bottles.push(b);
      gb.ml += b.ml;
    }
    order.sort(function (a, b) { return b.sort - a.sort; });
    return { groups: order.slice(0, maxDays), more: order.length > maxDays };
  }

  /* ---------- Auswertung ---------- */

  // Minuten seit Mitternacht, so wie die Uhr sie zeigt
  function minuteOfDay(ts) { var d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); }

  // Ein Datensatz je Kalendertag, heute zuerst, höchstens „count“ Tage und nie weiter zurück als der erste Eintrag.
  //  feeds, minutes   wie oft und wie lange gestillt (zählt zum Tag des Beginns), gap = mittlerer Abstand in Minuten
  //  bottles, ml      Pre-Milch
  //  diapers, wet, stool
  //  bars             Stillzeiten als Abschnitte des Tages { from, to } in Minuten (über Mitternacht geteilt)
  //  events           alles der Reihe nach, das Neueste zuerst: { id, art, at, end, x }
  //  full             ganzer Tag: nicht heute, und auch am Tag davor und danach steht etwas. Sonst hat an dem Tag jemand mit dem
  //                   Tagebuch erst angefangen, aufgehört oder nur einen Eintrag mit falschem Datum gemacht.
  function dayStats(db, now, count) {
    var n = db.entries.length, w = db.diapers.length, p = db.bottles.length;
    var first = Math.min(n ? db.entries[n - 1].start : now, w ? db.diapers[w - 1].time : now, p ? db.bottles[p - 1].time : now, now);
    var span = daysBetween(first, now) + 1;
    var days = [], map = Object.create(null), t = dayOf(now), i;
    for (i = 0; i < Math.min(count, span); i++) {
      var ts = new Date(t.y, t.mo, t.d - i).getTime();
      var day = {
        key: dateValue(ts), start: ts, label: dayLabel(ts, now), feeds: 0, minutes: 0, gap: null, bottles: 0, ml: 0,
        diapers: 0, wet: 0, stool: 0, bars: [], events: [], full: false
      };
      days.push(day);
      map[day.key] = day;
    }
    var gaps = Object.create(null), used = Object.create(null);   // used = Tage, an denen etwas eingetragen ist
    function dayFor(ts) { var key = dateValue(ts); used[key] = true; return map[key]; }
    db.entries.forEach(function (e, k) {
      var d = dayFor(e.start), from = minuteOfDay(e.start), to = minuteOfDay(e.end);
      var over = dateValue(e.end) !== dateValue(e.start);
      if (d) {
        d.feeds++;
        d.minutes += minutesBetween(e.start, e.end);
        d.events.push({ id: e.id, art: 'S', at: e.start, end: e.end, x: e });
        d.bars.push({ from: from, to: over ? 1440 : Math.max(from, to) });
        var older = db.entries[k + 1];
        var gap = older ? minutesBetween(older.start, e.start) : null;
        if (gap !== null && gap <= 24 * 60) (gaps[d.key] = gaps[d.key] || []).push(gap);
      }
      if (over && map[dateValue(e.end)] && to > 0) map[dateValue(e.end)].bars.push({ from: 0, to: to });
    });
    db.bottles.forEach(function (b) {
      var d = dayFor(b.time);
      if (!d) return;
      d.bottles++;
      d.ml += b.ml;
      d.events.push({ id: b.id, art: 'P', at: b.time, end: null, x: b });
    });
    db.diapers.forEach(function (x) {
      var d = dayFor(x.time);
      if (!d) return;
      d.diapers++;
      if (x.kind.indexOf('N') >= 0) d.wet++;
      if (x.kind.indexOf('S') >= 0) d.stool++;
      d.events.push({ id: x.id, art: 'W', at: x.time, end: null, x: x });
    });
    days.forEach(function (d, i) {
      var before = dateValue(new Date(t.y, t.mo, t.d - i - 1).getTime());
      d.full = i > 0 && !!used[d.key] && !!used[before] && (i === 1 || !!used[days[i - 1].key]);
      var g = gaps[d.key];
      if (g) d.gap = Math.round(g.reduce(function (a, b) { return a + b; }, 0) / g.length);
      d.events.sort(function (a, b) { return b.at - a.at || (a.id < b.id ? -1 : 1); });
    });
    return days;
  }

  // Durchschnitt über die ganzen Tage; null, wenn es noch keinen gibt
  function dayMean(days) {
    var full = days.filter(function (d) { return d.full; });
    if (!full.length) return null;
    function mean(key) { return Math.round(full.reduce(function (a, d) { return a + d[key]; }, 0) / full.length); }
    return { days: full.length, feeds: mean('feeds'), ml: mean('ml'), wet: mean('wet'), stool: mean('stool') };
  }

  var api = {
    BUILD: BUILD, SCHEMA: SCHEMA, KEY: KEY, KEY_PREV: KEY_PREV, KEY_RESCUE: KEY_RESCUE,
    MIN: MIN, HOUR: HOUR, LONG: LONG, MAX_MANUAL: MAX_MANUAL, TARGETS: TARGETS, ML_MAX: ML_MAX,
    emptyDb: emptyDb, normalizeDb: normalizeDb, cleanEntry: cleanEntry, cleanDiaper: cleanDiaper, cleanBottle: cleanBottle,
    sortEntries: sortEntries, sortDiapers: sortDiapers, sortBottles: sortBottles,
    load: load, save: save, makeId: makeId,
    startRunning: startRunning, stopRunning: stopRunning, discardRunning: discardRunning,
    restoreRunning: restoreRunning, moveRunning: moveRunning, runId: runId, sameFeeding: sameFeeding, toggleSide: toggleSide, toggleRunningSide: toggleRunningSide,
    addEntry: addEntry, updateEntry: updateEntry, deleteEntry: deleteEntry, getEntry: getEntry,
    addDiaper: addDiaper, updateDiaper: updateDiaper, deleteDiaper: deleteDiaper, getDiaper: getDiaper,
    addBottle: addBottle, updateBottle: updateBottle, deleteBottle: deleteBottle, getBottle: getBottle, parseMl: parseMl,
    mergeEntries: mergeEntries, mergeDiapers: mergeDiapers, mergeBottles: mergeBottles, makeBackup: makeBackup, parseBackup: parseBackup,
    pad: pad, clock: clock, dateValue: dateValue, daysBetween: daysBetween, minutesBetween: minutesBetween,
    durText: durText, durShort: durShort, gapText: gapText, sinceText: sinceText, lastText: lastText,
    timerText: timerText, longDate: longDate, dayLabel: dayLabel, sideText: sideText, kindText: kindText,
    diaperSummary: diaperSummary, mlText: mlText, bottleSummary: bottleSummary, backupText: backupText,
    buildTimes: buildTimes, buildMoment: buildMoment, whenText: whenText, heroInfo: heroInfo, groupDays: groupDays,
    minuteOfDay: minuteOfDay, dayStats: dayStats, dayMean: dayMean
  };

  root.StillenLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
