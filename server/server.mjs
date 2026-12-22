// Stillen – gemeinsame Datenbank für die Familie.
// Kleiner Dienst ohne fremde Pakete: Node und das eingebaute SQLite. Die App arbeitet weiter zuerst auf dem
// Handy; dieser Dienst gleicht die Handys nur miteinander ab.
//
//   node server/server.mjs                     Dienst starten
//   node server/server.mjs familie "Name"      neue Familie anlegen, zeigt die beiden Codes (nur dieses eine Mal)
//   node server/server.mjs familien            Familien auflisten (ohne Codes)
//   node server/server.mjs namen <Nr> "A, B"   Namen, die beim Verbinden zur Auswahl stehen (neue kommen von selbst dazu)
//   node server/server.mjs codes-neu <Nr>      neue Codes ausgeben, die alten gelten sofort nicht mehr
//   node server/server.mjs zurueckholen <Datei> eine Sicherung zurückspielen (Dienst vorher anhalten). Die Handys
//                                              gleichen danach alles neu ab; was sie seither eingetragen haben, bleibt.
//
// Zwei Codes je Familie: Mit dem einen darf man eintragen, mit dem anderen nur ansehen. In der Datenbank stehen nur
// Prüfsummen der Codes, gebildet mit einem geheimen Schlüssel aus einer eigenen Datei (daten/schluessel). Wer nur die
// Datenbank hat oder nur den Ansehen-Code, kommt damit nicht an den Mitmach-Code.
// Jede Änderung bleibt zusätzlich im Verlauf stehen – auch Gelöschtes lässt sich zurückholen.
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const L = require(process.env.STILLEN_LOGIK || path.join(HERE, '..', 'docs', 'logic.js'));

const MAX_BODY = 2 * 1024 * 1024;
const MAX_CHANGES = 1000;   // je Anfrage
const PAGE = 2000;          // Einträge je Antwort
const MAX_SHOWN = 5000;     // Einträge für die Auswertung (30 Tage sind etwa 700)
const MAX_PER_DAY = 20000;  // Änderungen je Familie und Tag – nur damit ein Fehler nie die Festplatte füllt
const RUNNING = '_uhr';     // die laufende Uhr ist ein eigener Datensatz
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const TIMER_RE = /^[0-9a-z]{1,12}$/;
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // ohne I, L, O, U – leicht abzutippen

/* ---------- Codes ---------- */

// 16 Zeichen zu je 5 Bit = 80 Bit Zufall: nicht zu erraten und trotzdem noch abzutippen (vier Vierergruppen)
export function normCode(s) {
  const c = String(s || '').toUpperCase().replace(/[\s-]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(c) ? c : '';
}
export const showCode = (c) => c.replace(/(.{4})(?=.)/g, '$1-');
function encode(tenBytes) {
  let bits = 0n, out = '';
  for (const b of tenBytes) bits = (bits << 8n) | BigInt(b);
  for (let i = 0; i < 16; i++) { out = ABC[Number(bits & 31n)] + out; bits >>= 5n; }
  return out;
}

// Geheimer Schlüssel des Servers. Entsteht beim ersten Start und liegt neben, nicht in der Datenbank.
export function loadSecret(file) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.neu`;
    fs.writeFileSync(tmp, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
    try { fs.linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { fs.rmSync(tmp, { force: true }); }
  }
  const hex = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('Der Schlüssel in ' + file + ' ist beschädigt');
  return Buffer.from(hex, 'hex');
}

const MAX_NAMES = 12;
const USUAL_NAMES = ['Mama', 'Papa', 'Oma', 'Opa'];
export const cleanName = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
const sameName = (a, b) => a.toLocaleLowerCase('de') === b.toLocaleLowerCase('de');
const cleanNames = (list) => {
  const out = [];
  for (const n of list.map(cleanName)) if (n && !out.some((x) => sameName(x, n)) && out.length < MAX_NAMES) out.push(n);
  return out;
};

/* ---------- Datenbank ---------- */

export function openStore(file, secret = crypto.randomBytes(32)) {
  const mac = (purpose, code) => crypto.createHmac('sha256', secret).update(purpose + ':' + code).digest();
  const codeHash = (code) => mac('zugang', code).toString('hex');
  // Der Ansehen-Code gehört fest zum Mitmach-Code; ohne den Schlüssel des Servers lässt er sich weder berechnen noch umkehren
  const readCode = (code) => encode(mac('ansehen', code).subarray(0, 10));
  // Daran erkennt ein Handy, ob ein neuer Code zu demselben Tagebuch gehört
  const familyMark = (nr) => mac('familie', nr).toString('hex').slice(0, 12);

  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS angaben (name TEXT PRIMARY KEY, wert TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS familie (
      nr INTEGER PRIMARY KEY, name TEXT NOT NULL, schreiben TEXT NOT NULL UNIQUE, lesen TEXT NOT NULL UNIQUE, erstellt INTEGER NOT NULL,
      namen TEXT NOT NULL DEFAULT '${JSON.stringify(USUAL_NAMES)}') STRICT;
    CREATE TABLE IF NOT EXISTS verlauf (
      nr INTEGER PRIMARY KEY AUTOINCREMENT, familie INTEGER NOT NULL REFERENCES familie(nr), id TEXT NOT NULL, art TEXT NOT NULL,
      daten TEXT, weg INTEGER NOT NULL, wer TEXT NOT NULL, handy TEXT NOT NULL, zeit INTEGER NOT NULL, eingang INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS eintrag (
      familie INTEGER NOT NULL REFERENCES familie(nr), id TEXT NOT NULL, art TEXT NOT NULL, daten TEXT NOT NULL, weg INTEGER NOT NULL,
      von TEXT NOT NULL, handy TEXT NOT NULL, zeit INTEGER NOT NULL, wann INTEGER NOT NULL, nr INTEGER NOT NULL, PRIMARY KEY (familie, id)) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS uhr (
      familie INTEGER NOT NULL REFERENCES familie(nr), id TEXT NOT NULL, beendet INTEGER NOT NULL, handy TEXT NOT NULL, zeit INTEGER NOT NULL,
      PRIMARY KEY (familie, id)) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS eintrag_nr ON eintrag (familie, nr);
    CREATE INDEX IF NOT EXISTS eintrag_wann ON eintrag (familie, wann);`);
  db.prepare("INSERT OR IGNORE INTO angaben VALUES ('epoche', ?)").run(crypto.randomUUID());

  const q = {
    epoch: db.prepare("SELECT wert FROM angaben WHERE name = 'epoche'"),
    setEpoch: db.prepare("UPDATE angaben SET wert = ? WHERE name = 'epoche'"),
    byCode: db.prepare('SELECT nr, name, namen, schreiben = ? AS darf FROM familie WHERE schreiben = ? OR lesen = ?'),
    addFamily: db.prepare('INSERT INTO familie (name, schreiben, lesen, erstellt) VALUES (?, ?, ?, ?)'),
    names: db.prepare('SELECT namen FROM familie WHERE nr = ?'),
    version: db.prepare('SELECT daten, weg FROM verlauf WHERE nr = ? AND familie = ? AND id = ?'),
    had: db.prepare('SELECT 1 FROM verlauf WHERE familie = ? AND id = ? AND daten = ? LIMIT 1'),
    setNames: db.prepare('UPDATE familie SET namen = ? WHERE nr = ?'),
    newCodes: db.prepare('UPDATE familie SET schreiben = ?, lesen = ? WHERE nr = ?'),
    families: db.prepare('SELECT f.nr, f.name, f.namen, f.erstellt, (SELECT count(*) FROM eintrag e WHERE e.familie = f.nr AND e.weg = 0) AS eintraege FROM familie f ORDER BY f.nr'),
    get: db.prepare('SELECT * FROM eintrag WHERE familie = ? AND id = ?'),
    log: db.prepare('INSERT INTO verlauf (familie, id, art, daten, weg, wer, handy, zeit, eingang) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    put: db.prepare(`INSERT INTO eintrag (familie, id, art, daten, weg, von, handy, zeit, wann, nr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (familie, id) DO UPDATE SET art = excluded.art, daten = excluded.daten, weg = excluded.weg, von = excluded.von, handy = excluded.handy,
        zeit = excluded.zeit, wann = excluded.wann, nr = excluded.nr`),
    timer: db.prepare('SELECT * FROM uhr WHERE familie = ? AND id = ?'),
    setTimer: db.prepare(`INSERT INTO uhr (familie, id, beendet, handy, zeit) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (familie, id) DO UPDATE SET beendet = excluded.beendet, handy = excluded.handy, zeit = excluded.zeit`),
    since: db.prepare('SELECT * FROM eintrag WHERE familie = ? AND nr > ? ORDER BY nr LIMIT ?'),
    from: db.prepare(`SELECT * FROM eintrag WHERE familie = ? AND weg = 0 AND wann >= ? ORDER BY wann DESC LIMIT ${MAX_SHOWN}`),
    newest: db.prepare('SELECT * FROM eintrag WHERE familie = ? AND weg = 0 AND art = ? ORDER BY wann DESC LIMIT 1'),
    max: db.prepare('SELECT coalesce(max(nr), 0) AS n FROM eintrag WHERE familie = ?')
  };

  function newPair() {
    const code = encode(crypto.randomBytes(10));
    return { code, read: readCode(code) };
  }

  // Prüft und bereinigt den Inhalt mit denselben Regeln wie die App
  function clean(art, id, d) {
    if (!d || typeof d !== 'object') return null;
    if (art === 'S') { const e = L.cleanEntry({ ...d, id }); return e && { data: { start: e.start, end: e.end, side: e.side }, at: e.start }; }
    if (art === 'W') { const e = L.cleanDiaper({ ...d, id }); return e && { data: { time: e.time, kind: e.kind }, at: e.time }; }
    if (art === 'P') { const e = L.cleanBottle({ ...d, id }); return e && { data: { time: e.time, ml: e.ml }, at: e.time }; }
    if (art === 'U' && id === RUNNING) { const r = L.normalizeDb({ running: d }).running; return r && { data: r, at: r.start }; }
    return null;
  }

  // Wer zum ersten Mal etwas einträgt, steht danach auch bei den anderen zur Auswahl
  function learnName(family, name) {
    if (!name) return;
    const known = JSON.parse(q.names.get(family).namen);
    const next = cleanNames([...known, name]);
    if (next.length > known.length) q.setNames.run(JSON.stringify(next), family);
  }

  // „wann geändert“ geht mit, damit die Handys nach dem Zurückspielen einer Sicherung wissen, wer die neuere Fassung hat.
  // Bei einer beendeten Uhr steht dabei, welche es war.
  const out = (r) => ({ id: r.id, art: r.art, daten: r.weg && r.id !== RUNNING ? null : JSON.parse(r.daten), weg: !!r.weg, von: r.von, zeit: r.zeit, nr: r.nr });

  const budget = { day: 0, used: new Map() };
  function write(family, id, art, json, weg, von, who, at, wann, now) {
    const day = Math.floor(now / 86400000), n = (budget.day === day && budget.used.get(family)) || 0;
    if (budget.day !== day) { budget.day = day; budget.used.clear(); }
    if (n >= MAX_PER_DAY) throw new Error('Familie ' + family + ': ungewöhnlich viele Änderungen an einem Tag');
    budget.used.set(family, n + 1);
    const { lastInsertRowid } = q.log.run(family, id, art, json, weg, who.name, who.handy, at, now);
    q.put.run(family, id, art, json, weg, von, who.handy, at, wann, Number(lastInsertRowid));
    learnName(family, who.name);
  }

  const timeOf = (z, now) => Math.min(now, Math.max(0, Number.isFinite(z) ? Math.round(z) : 0));

  // Regel bei Überschneidungen: Kannte das Handy den letzten Stand (basis) oder stammt er von ihm selbst (nur die
  // Antwort ging verloren), gilt seine Änderung. Sonst gewinnt, wer zuletzt geändert hat; ohne Zeitangabe bleibt es, wie es ist.
  const wins = (old, c, who, at) => old.nr === c.basis || (who.handy !== '' && old.handy === who.handy) || (at > 0 && at >= old.zeit);

  const ended = (family, id) => { const t = q.timer.get(family, id); return !!t && !!t.beendet; };

  // Die Fassung des Eintrags, die das Handy zuletzt vom Server hatte
  const seen = (family, c) => (Number.isInteger(c.basis) && c.basis > 0 ? q.version.get(c.basis, family, c.id) : undefined);

  // Einen Eintrag übernehmen (ends: wann das Handy welche Uhr beendet hat). false = unbrauchbar
  function apply(family, c, sender, now, ends) {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !ID_RE.test(c.id) || c.id === RUNNING) return false;
    // Wer hat es eingetragen? Auf einem Handy können mehrere eintragen, auch ohne Netz nacheinander.
    const who = { name: cleanName(c.von) || sender.name, handy: sender.handy };
    const old = q.get.get(family, c.id), at = timeOf(c.zeit, now);
    if (c.weg) {
      if (old && (old.weg ? at <= old.zeit : !wins(old, c, who, at))) return true;   // schon gelöscht: das spätere Löschen zählt
      // Gelöscht wird nur, was man gesehen hat: Steht hier inzwischen etwas anderes von einem anderen Handy, als das löschende kannte
      // (basis; -1 = aus einer anderen Datenbank), bleibt es stehen. Das kann eine Änderung sein oder, bei „uhr-…“, dessen „Fertig“.
      if (old && !old.weg && old.handy !== who.handy && old.nr !== c.basis && !(c.basis < 0) && seen(family, c)?.daten !== old.daten) return true;
      // Auch Unbekanntes als gelöscht vermerken: Nach dem Zurückholen einer Sicherung könnte es ein anderes Handy noch haben
      if (old) write(family, c.id, old.art, old.daten, 1, old.von, who, at, old.wann, now);
      else write(family, c.id, '', 'null', 1, who.name, who, at, 0, now);
      return true;
    }
    if (c.art === 'U' || (old && old.art && old.art !== c.art)) return false;
    const n = clean(c.art, c.id, c.daten);
    if (!n) return false;
    const json = JSON.stringify(n.data);
    if (old && !old.weg && old.daten === json) return true;
    // Tippen zwei auf „Fertig“, ohne voneinander zu wissen, gilt, wer zuerst getippt hat – auch wenn das ohne Netz war und erst
    // später ankommt, und egal, was der andere mit seinem Eintrag gemacht hat. Ein späteres „Fertig“ ändert nichts mehr daran.
    // Ist der Eintrag gelöscht, zählt „Fertig“ trotzdem, wenn die Uhr danach noch einmal lief („Rückgängig“), wenn es erst nach dem
    // Löschen kam oder wenn der Löschende diese Fassung nie gesehen haben kann: Da hat jemand ohne Netz weitergestillt.
    // Lieber ein Eintrag zu viel als einer zu wenig.
    if (old && !c.basis && old.handy !== who.handy && c.id.startsWith('uhr-') && ended(family, c.id.slice(4))) {
      const t = q.timer.get(family, c.id.slice(4)), mine = ends.get(c.id.slice(4)) || at;
      const first = mine > 0 && mine < t.zeit && t.handy !== who.handy, again = old.weg && (old.zeit < t.zeit || at > old.zeit || (at > 0 && !q.had.get(family, c.id, json)));
      if (first || again) write(family, c.id, c.art, json, 0, who.name, who, now, n.at, now);
      return true;
    }
    // Gelöscht und gleich wieder geholt: Das Handy schickt genau das, was es schon kannte. Dann bleibt, was ein anderer inzwischen geändert hat.
    if (old && !old.weg && old.nr !== c.basis && old.handy !== who.handy && seen(family, c)?.daten === json) return true;
    if (old && !wins(old, c, who, at)) return true;
    write(family, c.id, c.art, json, 0, old ? old.von : who.name, who, at, n.at, now);
    return true;
  }

  // Die Uhr: Jede hat eine feste Kennung. Beendet bleibt beendet – außer jemand nimmt es ausdrücklich zurück.
  function decideTimer(family, u, sender, now) {
    const who = { name: cleanName(u.von) || sender.name, handy: sender.handy }, at = timeOf(u.zeit, now);
    const t = q.timer.get(family, u.id), old = q.get.get(family, RUNNING);
    if (u.an) {
      // Hat ein anderes Handy sie beendet, ohne dass dieses es wusste, nimmt „Rückgängig“ nur das eigene „Fertig“ zurück
      const may = t && t.beendet ? t.handy === who.handy || old?.nr === u.basis : !!u.wieder && at >= (t ? t.zeit : 0);
      if (may) q.setTimer.run(family, u.id, 0, who.handy, at);
      return;
    }
    if (t && t.beendet) {
      if (t.handy === who.handy || !at || at >= t.zeit) return;
      q.setTimer.run(family, u.id, 1, who.handy, at);   // war zuerst fertig, siehe apply. Wer jetzt noch „Rückgängig“ tippt, wusste das nicht:
      if (old && old.weg && L.runId(JSON.parse(old.daten)) === u.id) write(family, RUNNING, 'U', old.daten, 1, old.von, who, now, old.wann, now);
      return;
    }
    if (t && t.handy !== who.handy && at < t.zeit) return;   // inzwischen hat sie jemand ausdrücklich fortgesetzt
    q.setTimer.run(family, u.id, 1, who.handy, at);
    if (old && !old.weg && L.runId(JSON.parse(old.daten)) === u.id) write(family, RUNNING, 'U', old.daten, 1, who.name, who, at, old.wann, now);
  }

  // Eine Uhr läuft auf einem Handy. false = unbrauchbar
  function putTimer(family, c, sender, now) {
    const n = c.art === 'U' && clean('U', RUNNING, c.daten);
    if (!n) return false;
    const who = { name: cleanName(c.von) || sender.name, handy: sender.handy }, id = L.runId(n.data);
    if (ended(family, id)) return true;   // das Handy erfährt es mit der Antwort (beendet)
    const old = q.get.get(family, RUNNING);
    let at = timeOf(c.zeit, now), d = n.data;
    if (old && !old.weg) {
      const o = JSON.parse(old.daten);
      if (L.runId(o) !== id) {
        // Zwei Uhren zugleich: Die im Tagebuch läuft weiter. Ist es dasselbe Stillen, gilt die, die früher begann.
        if (!L.sameFeeding(o, d) || o.start <= d.start) return true;
      } else if (old.nr !== c.basis && old.handy !== who.handy) {
        // Beide haben an derselben Uhr etwas geändert, ohne voneinander zu wissen: korrigierter Beginn und Seite
        // ergänzen sich; nur wenn beide dasselbe geändert haben, gilt das Spätere.
        const mine = wins(old, c, who, at);
        const from = !!d.id !== !!o.id ? (d.id ? d : o) : (mine ? d : o);
        const side = !!d.side !== !!o.side ? d.side || o.side : (mine ? d : o).side;
        d = clean('U', RUNNING, { id, start: from.start, side }).data;
        at = Math.max(at, old.zeit);
      }
      if (old.daten === JSON.stringify(d)) return true;
    }
    write(family, RUNNING, 'U', JSON.stringify(d), 0, who.name, who, at, d.start, now);
    return true;
  }

  // Eintrag und Uhr gehören zusammen: Steht der fertige Eintrag schon da, läuft diese Uhr nicht mehr
  function settle(family, who, now) {
    const run = q.get.get(family, RUNNING);
    if (!run || run.weg) return;
    const id = L.runId(JSON.parse(run.daten)), e = q.get.get(family, 'uhr-' + id);
    if (!e || e.weg) return;
    q.setTimer.run(family, id, 1, e.handy, Math.min(now, e.zeit));
    write(family, RUNNING, 'U', run.daten, 1, who.name, who, now, run.wann, now);
  }

  return {
    db,
    epoch: () => q.epoch.get().wert,
    renewEpoch: () => q.setEpoch.run(crypto.randomUUID()),
    find(code) {
      const c = normCode(code);
      if (!c) return null;
      const h = codeHash(c);
      const f = q.byCode.get(h, h, h);
      return f ? { nr: f.nr, name: f.name, write: !!f.darf, read: f.darf ? readCode(c) : '', mark: familyMark(f.nr), names: f.darf ? JSON.parse(f.namen) : [] } : null;
    },
    addFamily(name) {
      const p = newPair();
      const r = q.addFamily.run(String(name || 'Familie').slice(0, 40), codeHash(p.code), codeHash(p.read), Date.now());
      return { nr: Number(r.lastInsertRowid), ...p };
    },
    setNames(nr, list) {
      const names = cleanNames(list);
      return q.setNames.run(JSON.stringify(names), nr).changes ? names : null;
    },
    names: (nr) => JSON.parse(q.names.get(nr).namen),
    renewCodes(nr) {
      const p = newPair();
      return q.newCodes.run(codeHash(p.code), codeHash(p.read), nr).changes ? p : null;
    },
    families: () => q.families.all(),
    sync(family, { seit = 0, epoche = '', name = '', handy = '', aenderungen = [], uhren = [], laeuft = '' }, now = Date.now()) {
      const epoch = q.epoch.get().wert;
      const max = q.max.get(family).n;
      // Andere Datenbank als beim letzten Mal (oder das Handy ist weiter als wir): von vorn abgleichen
      if ((epoche && epoche !== epoch) || seit > max) return { epoche: epoch, vonVorn: true, nr: 0, eintraege: [], abgelehnt: [], beendet: false, mehr: false };
      const refused = [], touched = new Map(), ends = new Map(), who = { name, handy };
      const timers = uhren.filter((u) => u && typeof u === 'object' && typeof u.id === 'string' && TIMER_RE.test(u.id)).slice(0, 100);
      db.exec('BEGIN IMMEDIATE');
      try {
        // Reihenfolge: zurückgenommene Uhren, Einträge, beendete Uhren, laufende Uhr
        for (const u of timers) if (u.an) decideTimer(family, u, who, now); else ends.set(u.id, timeOf(u.zeit, now));
        // „Rückgängig“ geht nur ganz: Läuft die Uhr nicht weiter, bleibt auch der Eintrag stehen …
        const stays = new Set(timers.filter((u) => u.an && ended(family, u.id)).map((u) => 'uhr-' + u.id));
        for (const c of aenderungen) {
          if (c && (c.id === RUNNING || (c.weg && stays.has(c.id)))) continue;
          if (!apply(family, c, who, now, ends) && c && typeof c.id === 'string') refused.push(c.id);
        }
        // … und „Fertig“ auch: Gilt der Eintrag nicht, weil inzwischen jemand weiterstillt, läuft die Uhr weiter
        const sent = new Set(aenderungen.filter((c) => c && !c.weg).map((c) => c.id));
        for (const u of timers) if (!u.an && !(sent.has('uhr-' + u.id) && q.get.get(family, 'uhr-' + u.id)?.weg)) decideTimer(family, u, who, now);
        for (const c of aenderungen) if (c && c.id === RUNNING && !putTimer(family, c, who, now)) refused.push(RUNNING);
        settle(family, who, now);
        const rows = q.since.all(family, seit, PAGE + 1);
        const more = rows.length > PAGE;
        if (more) rows.pop();
        for (const r of rows) touched.set(r.id, out(r));
        // Zu allem, was das Handy geschickt hat, immer den gültigen Stand zurückgeben – auch wenn es verloren hat
        for (const c of timers.length ? [...aenderungen, { id: RUNNING }] : aenderungen) {
          if (!c || touched.has(c.id) || typeof c.id !== 'string') continue;
          const r = q.get.get(family, c.id);
          if (r) touched.set(c.id, out(r));
        }
        // Läuft auf dem Handy eine Uhr, die längst jemand beendet hat?
        const over = laeuft !== '' && ended(family, laeuft);
        db.exec('COMMIT');
        const nr = rows.length ? rows[rows.length - 1].nr : seit;
        return { epoche: epoch, nr, eintraege: [...touched.values()], abgelehnt: refused, beendet: over, mehr: more };
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    // Für die Auswertung: alles ab einem Zeitpunkt, dazu die laufende Uhr und von jeder Art das Neueste, auch wenn es älter ist
    since(family, from) {
      const rows = new Map(q.from.all(family, from).map((r) => [r.id, r]));
      for (const art of ['S', 'W', 'P']) { const r = q.newest.get(family, art); if (r) rows.set(r.id, r); }
      const run = q.get.get(family, RUNNING);
      if (run && !run.weg) rows.set(RUNNING, run); else rows.delete(RUNNING);
      return { epoche: q.epoch.get().wert, eintraege: [...rows.values()].map(out) };
    },
    intact: () => db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok',
    backup(dir, keep = 14) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const name = `stillen-${new Date().toISOString().slice(0, 10)}.sqlite`;
      const target = path.join(dir, name), tmp = target + '.neu';
      fs.rmSync(tmp, { force: true });
      db.prepare('VACUUM INTO ?').run(tmp);
      fs.renameSync(tmp, target);
      const all = fs.readdirSync(dir).filter((n) => /^stillen-\d{4}-\d{2}-\d{2}\.sqlite$/.test(n)).sort();
      for (const n of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(dir, n));
      return name;
    },
    close: () => db.close()
  };
}

/* ---------- Dienst ---------- */

// Anfragen sind je Anschluss begrenzt. Falsche Codes zählen dabei wie richtige und sperren niemanden aus: Bei 80 Bit
// hilft Durchprobieren nicht, und im selben Haushalt kann noch ein Handy mit einem alten Code nachfragen.
export function createServer(store, { origins = [], proxy = false, perMinute = 240, healthy = () => true } = {}) {
  const hits = new Map();
  const sweep = setInterval(() => { hits.clear(); }, 60000);
  sweep.unref();

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
    if (origins.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
    const send = (status, body) => {
      let data = Buffer.from(JSON.stringify(body));
      const h = { ...headers, 'Content-Type': 'application/json; charset=utf-8' };
      if (data.length > 1500 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { data = zlib.gzipSync(data); h['Content-Encoding'] = 'gzip'; }
      h['Content-Length'] = data.length;
      res.writeHead(status, h);
      res.end(data);
    };
    try {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' });
        return res.end();
      }
      if (req.method === 'GET' && url.pathname === '/gesund') { store.epoch(); return healthy() ? send(200, { ok: true, stand: L.SCHEMA }) : send(500, { fehler: 'datenbank' }); }
      const known = (req.method === 'POST' && url.pathname === '/abgleich') || (req.method === 'GET' && url.pathname === '/stand');
      if (!known) return send(404, { fehler: 'nicht-gefunden' });
      if (!healthy()) return send(503, { fehler: 'datenbank' });   // beschädigt: nichts mehr schreiben, die Handys behalten alles bei sich

      const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
      let ip = (proxy && forwarded) || req.socket.remoteAddress || '';
      if (ip.includes(':') && !ip.startsWith('::ffff:')) ip = ip.split(':').slice(0, 4).join(':');   // IPv6: ein Anschluss hat unzählige Adressen
      hits.set(ip, (hits.get(ip) || 0) + 1);
      if (hits.get(ip) > perMinute) return send(429, { fehler: 'zu-viele-anfragen' });
      const m = /^Bearer (.{1,40})$/.exec(req.headers.authorization || '');
      const family = m && store.find(m[1]);
      if (!family) return send(401, { fehler: 'code' });

      if (req.method === 'GET') {
        const from = Number(url.searchParams.get('ab') || 0);
        return send(200, { ...store.since(family.nr, Number.isFinite(from) ? from : 0), jetzt: Date.now(), schreiben: family.write, ansehen: family.read, familie: family.mark, namen: family.names });
      }
      if (!family.write) return send(403, { fehler: 'nur-ansehen' });
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY) { send(413, { fehler: 'zu-gross' }); return req.destroy(); }
        chunks.push(c);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { fehler: 'kein-json' }); }
      if (!body || typeof body !== 'object' || !Array.isArray(body.aenderungen) || body.aenderungen.length > MAX_CHANGES || (body.uhren !== undefined && !Array.isArray(body.uhren))) return send(400, { fehler: 'aufbau' });
      const seit = Number.isSafeInteger(body.seit) && body.seit > 0 ? body.seit : 0;
      const answer = store.sync(family.nr, { seit, epoche: String(body.epoche || ''), name: cleanName(body.name), handy: ID_RE.test(body.handy) ? String(body.handy) : '', aenderungen: body.aenderungen, uhren: body.uhren, laeuft: TIMER_RE.test(body.laeuft) ? String(body.laeuft) : '' });
      return send(200, { ...answer, ansehen: family.read, familie: family.mark, namen: store.names(family.nr), jetzt: Date.now() });
    } catch (e) {
      console.error(new Date().toISOString(), 'Fehler:', e.message);
      if (!res.headersSent) send(500, { fehler: 'intern' }); else res.end();
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.on('close', () => clearInterval(sweep));
  return server;
}

// Eine Sicherung zurückspielen. Der bisherige Stand bleibt daneben liegen. Reste der alten Datenbank (-wal, -shm) müssen
// mit weg, sonst mischt SQLite sie in die Sicherung.
export function restore(file, from, secret) {
  if (path.resolve(from) === path.resolve(file)) throw new Error('Das ist die Datenbank selbst, keine Sicherung');
  if (!fs.existsSync(from)) throw new Error('Diese Datei gibt es nicht: ' + from);
  fs.rmSync(file + '.neu', { force: true });
  const src = new DatabaseSync(from);
  let families;
  try {
    if (src.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Die Sicherung ist beschädigt');
    families = src.prepare('SELECT count(*) AS n FROM familie').get().n;
    src.prepare('VACUUM INTO ?').run(file + '.neu');
  } finally { src.close(); }
  const aside = `${file}.vorher-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
  for (const end of ['', '-wal', '-shm']) if (fs.existsSync(file + end)) fs.renameSync(file + end, aside + end);
  fs.renameSync(file + '.neu', file);
  const store = openStore(file, secret);
  store.renewEpoch();
  store.close();
  return { families, aside: path.basename(aside) };
}

/* ---------- Aufruf ---------- */

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);   // Datenbank, Schlüssel und Sicherungen sind nur für diesen Dienst lesbar
  const dir = process.env.STILLEN_DATEN || path.join(HERE, 'daten');
  const file = path.join(dir, 'stillen.sqlite'), secret = loadSecret(path.join(dir, 'schluessel'));
  const [cmd, arg, more] = process.argv.slice(2);
  if (cmd === 'zurueckholen') {
    let r;
    try { r = restore(file, String(arg || ''), secret); } catch (e) { console.error('Nicht zurückgeholt: ' + e.message); process.exit(1); }
    console.log(`Erledigt (${r.families} Familie(n)). Der Stand von vorher liegt als ${r.aside} daneben. Jetzt den Dienst wieder starten.`);
    process.exit(0);
  }
  const store = openStore(file, secret);
  const print = (p) => console.log(`Zum Mitmachen (eintragen): ${showCode(p.code)}\nNur zum Ansehen:           ${showCode(p.read)}`);
  if (cmd === 'familie') { const f = store.addFamily(arg); console.log(`Familie ${f.nr} angelegt.`); print(f); store.close(); }
  else if (cmd === 'familien') { console.table(store.families()); store.close(); }
  else if (cmd === 'namen') { const n = store.setNames(Number(arg), String(more || '').split(',')); if (n) console.log('Zur Auswahl: ' + n.join(', ')); else { console.error('Familie nicht gefunden'); process.exitCode = 1; } store.close(); }
  else if (cmd === 'codes-neu') { const p = store.renewCodes(Number(arg)); if (p) print(p); else { console.error('Familie nicht gefunden'); process.exitCode = 1; } store.close(); }
  else if (cmd) { console.error('Unbekannter Befehl: ' + cmd); process.exitCode = 2; store.close(); }
  else {
    const port = Number(process.env.PORT || 3040);
    const origins = (process.env.STILLEN_ADRESSEN || 'https://stillen-mu.vercel.app,https://korchester.github.io').split(',').map((s) => s.trim()).filter(Boolean);
    let fine = true;
    const server = createServer(store, { origins, proxy: process.env.STILLEN_PROXY === '1', perMinute: Number(process.env.STILLEN_PRO_MINUTE || 240), healthy: () => fine });
    // Alle sechs Stunden: Ist die Datenbank heil? Nur dann ersetzt eine neue Sicherung die alten.
    const save = () => {
      try {
        fine = store.intact();
        if (fine) store.backup(path.join(dir, 'sicherung')); else console.error('Die Datenbank ist beschädigt. Bitte eine Sicherung zurückholen (zurueckholen).');
      } catch (e) { console.error('Sicherung fehlgeschlagen:', e.message); }
    };
    save();
    setInterval(save, 6 * 3600000).unref();
    server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Stillen-Abgleich läuft auf Port ${port}`));
    const end = () => { try { store.close(); } catch { /* schon zu */ } process.exit(0); };
    const stop = () => { server.close(end); setTimeout(end, 3000).unref(); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }
}
