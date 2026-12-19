/* Stillen – Rechen- und Speicherlogik.
   Keine Oberfläche, damit sie auch in Node getestet werden kann (werkzeuge/test-logik.mjs). */
(function (root) {
  'use strict';

  var SCHEMA = 1;
  var KEY = 'stillen.daten.v1';
  var KEY_PREV = KEY + '.vorher';
  var KEY_RESCUE = KEY + '.defekt';
  var MIN = 60000;
  var HOUR = 60 * MIN;
  var LONG = 2 * HOUR;          // ab hier fragt die App nach, ob das Stoppen vergessen wurde
  var MAX_MANUAL = 5 * HOUR;    // länger lässt sich ein Eintrag von Hand nicht speichern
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

  function cleanEntry(x) {
    if (!isObj(x)) return null;
    var s = toTime(x.start), e = toTime(x.end);
    if (s === null || e === null || e < s) return null;
    var id = typeof x.id === 'string' && ID_RE.test(x.id) ? x.id : makeId();
    return { id: id, start: s, end: e, side: cleanSide(x.side) };
  }

  function emptyDb() {
    return { v: SCHEMA, entries: [], running: null, settings: { target: 0 }, lastBackup: 0 };
  }

  // Neueste zuerst
  function sortEntries(list) {
    list.sort(function (a, b) {
      return (b.start - a.start) || (b.end - a.end) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    return list;
  }

  // Macht aus beliebigen gespeicherten Daten einen gültigen Stand, ohne je abzustürzen.
  function normalizeDb(raw) {
    var db = emptyDb();
    if (!isObj(raw)) return db;
    var list = Array.isArray(raw.entries) ? raw.entries : [];
    var seen = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var c = cleanEntry(list[i]);
      if (c && !seen[c.id]) { seen[c.id] = true; db.entries.push(c); }
    }
    sortEntries(db.entries);
    if (isObj(raw.running)) {
      var rs = toTime(raw.running.start);
      if (rs !== null) db.running = { start: rs, side: cleanSide(raw.running.side) };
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
  // Schutz: Verschwinden auf einmal mehr als ein Eintrag, wird nichts geschrieben.
  function save(storage, db, opts) {
    opts = opts || {};
    var json = JSON.stringify({
      v: SCHEMA,
      entries: db.entries,
      running: db.running,
      settings: db.settings,
      lastBackup: db.lastBackup
    });
    var current = storage.getItem(KEY);
    var currentObj = parseDbJson(current);
    if (currentObj) {
      if (Number(currentObj.v) > SCHEMA) throw fail('too-new');
      if (!opts.allowShrink && db.entries.length < normalizeDb(currentObj).entries.length - 1) throw fail('shrink');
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

  function findIndex(db, id) {
    for (var i = 0; i < db.entries.length; i++) if (db.entries[i].id === id) return i;
    return -1;
  }

  function getEntry(db, id) {
    var i = findIndex(db, id);
    return i < 0 ? null : db.entries[i];
  }

  function startRunning(db, now) {
    if (db.running) return false;
    db.running = { start: now, side: '' };
    return true;
  }

  function stopRunning(db, now) {
    if (!db.running) return null;
    var e = { id: makeId(), start: db.running.start, end: Math.max(now, db.running.start), side: db.running.side };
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
    db.running = { start: s, side: cleanSide(r.side) };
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
    if (findIndex(db, e.id) >= 0) e.id = makeId();
    db.entries.push(e);
    sortEntries(db.entries);
    return e;
  }

  function updateEntry(db, id, x) {
    var i = findIndex(db, id);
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
    var i = findIndex(db, id);
    if (i < 0) return null;
    return db.entries.splice(i, 1)[0];
  }

  // Sicherung einlesen: nur fehlende Einträge kommen dazu, nichts wird überschrieben.
  function mergeEntries(db, list) {
    var ids = Object.create(null), times = Object.create(null), added = 0;
    db.entries.forEach(function (e) { ids[e.id] = 1; times[e.start + ':' + e.end] = 1; });
    for (var i = 0; i < list.length; i++) {
      var e = cleanEntry(list[i]);
      if (!e || ids[e.id] || times[e.start + ':' + e.end]) continue;
      db.entries.push(e);
      ids[e.id] = 1;
      times[e.start + ':' + e.end] = 1;
      added++;
    }
    if (added) sortEntries(db.entries);
    return added;
  }

  function makeBackup(db, now) {
    return JSON.stringify({
      app: 'stillen',
      v: SCHEMA,
      erstellt: new Date(now).toISOString(),
      anzahl: db.entries.length,
      entries: db.entries,
      settings: db.settings
    }, null, 1);
  }

  function parseBackup(text) {
    var p = tryParse(text);
    if (!p.ok || !isObj(p.value) || !Array.isArray(p.value.entries)) return { error: true };
    if (p.value.app !== 'stillen' && Number(p.value.v) !== SCHEMA) return { error: true };
    var list = [];
    p.value.entries.forEach(function (x) { var e = cleanEntry(x); if (e) list.push(e); });
    var t = isObj(p.value.settings) ? Number(p.value.settings.target) : 0;
    return { entries: list, target: TARGETS.indexOf(t) >= 0 ? t : 0 };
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

  function gapText(m) {
    if (m === null || m === undefined) return '–';
    if (m < 0) m = 0;
    return Math.floor(m / 60) + ':' + pad(m % 60);
  }

  function sinceText(m) { return m >= 1 ? durText(m) : 'gerade eben'; }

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

  function backupText(ts, now) {
    if (!ts) return 'noch nie';
    var d = daysBetween(ts, now);
    if (d <= 0) return 'heute';
    if (d === 1) return 'gestern';
    return 'vor ' + d + ' Tagen';
  }

  // Formular (Datum, Beginn, Ende) in Zeitpunkte umrechnen.
  // Unveränderte Minuten behalten die Sekunden des Originals.
  // Ende vor Beginn heißt: über Mitternacht.
  function buildTimes(form, original, now) {
    var dm = DATE_RE.exec(form.date || '');
    if (!dm) return { error: 'Bitte ein Datum wählen.' };
    var sm = TIME_RE.exec(form.start || '');
    if (!sm || +sm[1] > 23 || +sm[2] > 59) return { error: 'Bitte die Uhrzeit für den Beginn wählen.' };
    var y = +dm[1], mo = +dm[2] - 1, d = +dm[3];
    var check = new Date(y, mo, d);
    if (check.getFullYear() !== y || check.getMonth() !== mo || check.getDate() !== d) return { error: 'Bitte ein Datum wählen.' };
    var startMin = new Date(y, mo, d, +sm[1], +sm[2]).getTime();
    if (toTime(startMin) === null) return { error: 'Bitte ein Datum wählen.' };
    var start = startMin;
    if (original && original.start != null && Math.floor(original.start / MIN) * MIN === startMin) start = original.start;
    if (startMin > now) return { error: 'Der Beginn liegt in der Zukunft. Stimmt das Datum?' };
    if (form.end === null || form.end === undefined) return { start: start, end: null, nextDay: false };

    var em = TIME_RE.exec(form.end || '');
    if (!em || +em[1] > 23 || +em[2] > 59) return { error: 'Bitte die Uhrzeit für das Ende wählen.' };
    var endMin = new Date(y, mo, d, +em[1], +em[2]).getTime();
    var nextDay = false;
    if (endMin < startMin) {
      endMin = new Date(y, mo, d + 1, +em[1], +em[2]).getTime();
      nextDay = true;
    }
    var end = endMin;
    if (original && original.end != null && Math.floor(original.end / MIN) * MIN === endMin) end = original.end;
    if (end < start) end = start;
    if (endMin > now) return { error: 'Das Ende liegt in der Zukunft.' };
    if (end - start > MAX_MANUAL) {
      return { error: 'Das wären ' + durText(minutesBetween(start, end)) + '. Bitte die Zeiten prüfen.' };
    }
    return { start: start, end: end, nextDay: nextDay };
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

  // Verlauf nach Tagen; „gap“ = Abstand zum Beginn des vorherigen Stillens in Minuten
  function groupDays(entries, now, maxDays) {
    var groups = [], cur = null, more = false;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i], key = dateValue(e.start);
      if (!cur || cur.key !== key) {
        if (groups.length >= maxDays) { more = true; break; }
        cur = { key: key, label: dayLabel(e.start, now), rows: [] };
        groups.push(cur);
      }
      var older = entries[i + 1];
      cur.rows.push({ entry: e, gap: older ? Math.max(0, minutesBetween(older.start, e.start)) : null });
    }
    return { groups: groups, more: more };
  }

  var api = {
    SCHEMA: SCHEMA, KEY: KEY, KEY_PREV: KEY_PREV, KEY_RESCUE: KEY_RESCUE,
    MIN: MIN, HOUR: HOUR, LONG: LONG, MAX_MANUAL: MAX_MANUAL, TARGETS: TARGETS,
    emptyDb: emptyDb, normalizeDb: normalizeDb, cleanEntry: cleanEntry, sortEntries: sortEntries,
    load: load, save: save, makeId: makeId,
    startRunning: startRunning, stopRunning: stopRunning, discardRunning: discardRunning,
    restoreRunning: restoreRunning, toggleSide: toggleSide, toggleRunningSide: toggleRunningSide,
    addEntry: addEntry, updateEntry: updateEntry, deleteEntry: deleteEntry, getEntry: getEntry,
    mergeEntries: mergeEntries, makeBackup: makeBackup, parseBackup: parseBackup,
    pad: pad, clock: clock, dateValue: dateValue, daysBetween: daysBetween, minutesBetween: minutesBetween,
    durText: durText, durShort: durShort, gapText: gapText, sinceText: sinceText, timerText: timerText,
    longDate: longDate, dayLabel: dayLabel, sideText: sideText, backupText: backupText,
    buildTimes: buildTimes, heroInfo: heroInfo, groupDays: groupDays
  };

  root.StillenLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
