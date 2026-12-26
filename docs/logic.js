/* Baby-Tagebuch (früher „Stillen“) – Rechen- und Speicherlogik.
   Keine Oberfläche, damit sie auch in Node getestet werden kann (werkzeuge/test-logik.mjs). */
(function (root) {
  'use strict';

  var BUILD = '2.0.0-12aeaf40';   // setzt werkzeuge/version.mjs

  // Stand 2: zusätzlich Windeln („diapers“). Stand 3: zusätzlich Pre-Milch („bottles“, mit Milliliter).
  // Eine ältere App-Fassung schreibt in einen neueren Stand nicht mehr (Schutz „too-new“),
  // damit sie Windeln oder Pre-Milch nicht versehentlich wegwirft.
  // Seit 2.0 trägt man in der App keine Stillzeiten mehr ein. Die früheren („entries“) und eine damals laufende Uhr
  // („running“) bleiben trotzdem in jedem Stand: Sie werden weiter gespeichert, abgeglichen und mitgesichert.
  var SCHEMA = 3;
  // Der Name bleibt für immer gleich – unter einem neuen Namen wäre der Speicher leer.
  var KEY = 'stillen.daten.v1';
  var KEY_PREV = KEY + '.vorher';
  var KEY_RESCUE = KEY + '.defekt';
  var MIN = 60000;
  var HOUR = 60 * MIN;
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

  // Die laufende Uhr (gestartet wird sie nur noch in Fassungen vor 2.0). Ihre Kennung ist der ursprüngliche Beginn
  // und bleibt gleich, auch wenn der Beginn später korrigiert wird – nur dann steht sie extra dabei.
  // So wissen alle Handys, dass sie dieselbe Uhr meinen.
  function timer(id, start, side) {
    var r = { start: start, side: cleanSide(side) };
    if (typeof id === 'string' && /^[0-9a-z]{1,12}$/.test(id) && id !== start.toString(36)) r.id = id;
    return r;
  }
  function runId(r) { return r.id || r.start.toString(36); }
  // Zwei Uhren mit fast gleichem Beginn meinen dasselbe Stillen (zwei Handys, eines davon gerade ohne Netz).
  // Nur zehn Minuten: Neugeborene trinken oft schon nach einer halben Stunde wieder.
  function sameFeeding(a, b) { return Math.abs(a.start - b.start) <= 10 * MIN; }

  // Beendet die Uhr: Aus ihr wird eine Stillzeit bis jetzt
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

  function sideText(side) {
    if (side === 'L') return 'Links';
    if (side === 'R') return 'Rechts';
    if (side === 'LR') return 'Beide Seiten';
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

  // „2 Mal · 150 ml“
  function bottleSummary(count, total) {
    return count + ' Mal · ' + mlText(total);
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

  // Neuer Eintrag, Datum nicht von Hand gewählt:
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
  //     (Eintrag 23:55, geändert auf 00:02: gemeint ist der nächste Tag).
  //  2. Sonst der Tag, der im Formular steht.
  // null, wenn der gemeinte Zeitpunkt in der Zukunft läge (dann lieber nachfragen, als einen Tag zurückzuspringen).
  function resolveChanged(c, original, now) {
    var near = nearTo(c, original);
    if (near !== null) return near <= now ? near : null;
    var same = upTo(occurrences(dayOf(original), c, 0), now);
    return same.length ? nearest(same, original) : null;
  }

  // Formular (Datum, Uhrzeit) in einen Zeitpunkt umrechnen. „original“ ist der bisherige Zeitpunkt oder null.
  //  - form.dateFixed: Das Datum wurde von Hand gewählt (sonst findet die App den Tag nach den Regeln oben).
  //  - Ist der Text unverändert, bleibt genau der bisherige Zeitpunkt (samt Sekunden).
  // Ergebnis: { time, date } – „date“ ist der Tag für das Datumsfeld. Sonst { error }.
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
    else t = resolveChanged(c, original, now);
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

  // Was oben in der großen Anzeige steht: die letzte Pre-Milch und, wenn gewünscht, wann die nächste dran ist
  function heroInfo(db, now) {
    var last = db.bottles.length ? db.bottles[0] : null;
    if (!last) return null;
    var info = { last: last, since: Math.max(0, minutesBetween(last.time, now)), next: null, overdue: false };
    if (db.settings.target) {
      var next = last.time + db.settings.target * MIN;
      if (now < next) info.next = next;
      else if (now - next < 12 * HOUR) { info.next = next; info.overdue = true; }
    }
    return info;
  }

  // Verlauf nach Tagen. rows = Pre-Milch mit „gap“ (Abstand zur vorigen, Minuten), ml = Summe der Milliliter,
  // diapers = Windeln des Tages, wet/stool = wie oft nass bzw. Stuhl.
  function groupDays(bottles, diapers, now, maxDays) {
    var map = Object.create(null), order = [];
    function group(ts) {
      var key = dateValue(ts);
      var g = map[key];
      if (!g) {
        g = map[key] = { key: key, sort: dayStart(ts), label: dayLabel(ts, now), rows: [], ml: 0, diapers: [], wet: 0, stool: 0 };
        order.push(g);
      }
      return g;
    }
    var i, g;
    for (i = 0; i < bottles.length; i++) {
      var b = bottles[i], older = bottles[i + 1];
      g = group(b.time);
      g.rows.push({ bottle: b, gap: older ? Math.max(0, minutesBetween(older.time, b.time)) : null });
      g.ml += b.ml;
    }
    for (i = 0; i < diapers.length; i++) {
      var d = diapers[i];
      g = group(d.time);
      g.diapers.push(d);
      if (d.kind.indexOf('N') >= 0) g.wet++;
      if (d.kind.indexOf('S') >= 0) g.stool++;
    }
    order.sort(function (a, b) { return b.sort - a.sort; });
    return { groups: order.slice(0, maxDays), more: order.length > maxDays };
  }

  // Die früheren Stillzeiten zum Nachsehen (Einstellungen), nach Tagen: { label, items: ['08:10–08:30 Links', …] }
  function feedDays(entries, now) {
    var days = [], key = '';
    entries.forEach(function (e) {
      var k = dateValue(e.start), side = sideText(e.side);
      if (k !== key) days.push({ label: dayLabel(e.start, now), items: [] });
      key = k;
      days[days.length - 1].items.push(clock(e.start) + '–' + clock(e.end) + (side ? ' ' + side : ''));
    });
    return days;
  }

  /* ---------- Auswertung ---------- */

  // Minuten seit Mitternacht, so wie die Uhr sie zeigt
  function minuteOfDay(ts) { var d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); }

  // Ein Datensatz je Kalendertag, heute zuerst, höchstens „count“ Tage und nie weiter zurück als der erste Eintrag.
  //  bottles, ml      Pre-Milch: wie oft und wie viel, gap = mittlerer Abstand in Minuten
  //  diapers, wet, stool
  //  events           alles der Reihe nach, das Neueste zuerst: { id, art, at, x }
  //  full             ganzer Tag: nicht heute, und auch am Tag davor und danach steht etwas. Sonst hat an dem Tag jemand mit dem
  //                   Tagebuch erst angefangen, aufgehört oder nur einen Eintrag mit falschem Datum gemacht. Tage, an denen noch
  //                   gestillt wurde, zählen nicht als ganze: Da sagt die Menge der Pre-Milch allein nichts.
  function dayStats(db, now, count) {
    var w = db.diapers.length, p = db.bottles.length;
    var first = Math.min(w ? db.diapers[w - 1].time : now, p ? db.bottles[p - 1].time : now, now);
    var span = daysBetween(first, now) + 1;
    var days = [], map = Object.create(null), t = dayOf(now), i;
    for (i = 0; i < Math.min(count, span); i++) {
      var ts = new Date(t.y, t.mo, t.d - i).getTime();
      var day = {
        key: dateValue(ts), start: ts, label: dayLabel(ts, now), bottles: 0, ml: 0, gap: null,
        diapers: 0, wet: 0, stool: 0, events: [], full: false
      };
      days.push(day);
      map[day.key] = day;
    }
    var gaps = Object.create(null), used = Object.create(null), fed = Object.create(null);   // Tage mit Einträgen, Tage mit Stillzeiten
    function dayFor(ts) { var key = dateValue(ts); used[key] = true; return map[key]; }
    db.entries.forEach(function (e) { fed[dateValue(e.start)] = true; });
    db.bottles.forEach(function (b, k) {
      var d = dayFor(b.time), older = db.bottles[k + 1];
      if (!d) return;
      d.bottles++;
      d.ml += b.ml;
      d.events.push({ id: b.id, art: 'P', at: b.time, x: b });
      var gap = older ? minutesBetween(older.time, b.time) : null;
      if (gap !== null && gap <= 24 * 60) (gaps[d.key] = gaps[d.key] || []).push(gap);
    });
    db.diapers.forEach(function (x) {
      var d = dayFor(x.time);
      if (!d) return;
      d.diapers++;
      if (x.kind.indexOf('N') >= 0) d.wet++;
      if (x.kind.indexOf('S') >= 0) d.stool++;
      d.events.push({ id: x.id, art: 'W', at: x.time, x: x });
    });
    days.forEach(function (d, i) {
      var before = dateValue(new Date(t.y, t.mo, t.d - i - 1).getTime());
      d.full = i > 0 && !!used[d.key] && !fed[d.key] && !!used[before] && (i === 1 || !!used[days[i - 1].key]);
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
    return { days: full.length, bottles: mean('bottles'), ml: mean('ml'), wet: mean('wet'), stool: mean('stool') };
  }

  var api = {
    BUILD: BUILD, SCHEMA: SCHEMA, KEY: KEY, KEY_PREV: KEY_PREV, KEY_RESCUE: KEY_RESCUE,
    MIN: MIN, HOUR: HOUR, TARGETS: TARGETS, ML_MAX: ML_MAX,
    emptyDb: emptyDb, normalizeDb: normalizeDb, cleanEntry: cleanEntry, cleanDiaper: cleanDiaper, cleanBottle: cleanBottle,
    sortEntries: sortEntries, sortDiapers: sortDiapers, sortBottles: sortBottles,
    load: load, save: save, makeId: makeId,
    stopRunning: stopRunning, runId: runId, sameFeeding: sameFeeding,
    addDiaper: addDiaper, updateDiaper: updateDiaper, deleteDiaper: deleteDiaper, getDiaper: getDiaper,
    addBottle: addBottle, updateBottle: updateBottle, deleteBottle: deleteBottle, getBottle: getBottle, parseMl: parseMl,
    mergeEntries: mergeEntries, mergeDiapers: mergeDiapers, mergeBottles: mergeBottles, makeBackup: makeBackup, parseBackup: parseBackup,
    pad: pad, clock: clock, dateValue: dateValue, daysBetween: daysBetween, minutesBetween: minutesBetween,
    durText: durText, gapText: gapText, sinceText: sinceText, lastText: lastText,
    longDate: longDate, dayLabel: dayLabel, sideText: sideText, kindText: kindText,
    diaperSummary: diaperSummary, mlText: mlText, bottleSummary: bottleSummary, backupText: backupText,
    buildMoment: buildMoment, whenText: whenText, heroInfo: heroInfo, groupDays: groupDays, feedDays: feedDays,
    minuteOfDay: minuteOfDay, dayStats: dayStats, dayMean: dayMean
  };

  root.StillenLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
