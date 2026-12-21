// Stillen – gemeinsame Datenbank für die Familie.
// Kleiner Dienst ohne fremde Pakete: Node und das eingebaute SQLite. Die App arbeitet weiter zuerst auf dem
// Handy; dieser Dienst gleicht die Handys nur miteinander ab.
//
//   node server/server.mjs                     Dienst starten
//   node server/server.mjs familie "Name"      neue Familie anlegen, zeigt die beiden Codes (nur dieses eine Mal)
//   node server/server.mjs familien            Familien auflisten (ohne Codes)
//   node server/server.mjs codes-neu <Nr>      neue Codes ausgeben, die alten gelten sofort nicht mehr
//   node server/server.mjs epoche              nach dem Zurückspielen einer Sicherung: Handys gleichen alles neu ab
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
const RUNNING = '_uhr';     // die laufende Uhr ist ein eigener Datensatz
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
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
      nr INTEGER PRIMARY KEY, name TEXT NOT NULL, schreiben TEXT NOT NULL UNIQUE, lesen TEXT NOT NULL UNIQUE, erstellt INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS verlauf (
      nr INTEGER PRIMARY KEY AUTOINCREMENT, familie INTEGER NOT NULL REFERENCES familie(nr), id TEXT NOT NULL, art TEXT NOT NULL,
      daten TEXT, weg INTEGER NOT NULL, wer TEXT NOT NULL, zeit INTEGER NOT NULL, eingang INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS eintrag (
      familie INTEGER NOT NULL REFERENCES familie(nr), id TEXT NOT NULL, art TEXT NOT NULL, daten TEXT NOT NULL, weg INTEGER NOT NULL,
      von TEXT NOT NULL, zeit INTEGER NOT NULL, wann INTEGER NOT NULL, nr INTEGER NOT NULL, PRIMARY KEY (familie, id)) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS eintrag_nr ON eintrag (familie, nr);
    CREATE INDEX IF NOT EXISTS eintrag_wann ON eintrag (familie, wann);`);
  db.prepare("INSERT OR IGNORE INTO angaben VALUES ('epoche', ?)").run(crypto.randomUUID());

  const q = {
    epoch: db.prepare("SELECT wert FROM angaben WHERE name = 'epoche'"),
    setEpoch: db.prepare("UPDATE angaben SET wert = ? WHERE name = 'epoche'"),
    byCode: db.prepare('SELECT nr, name, schreiben = ? AS darf FROM familie WHERE schreiben = ? OR lesen = ?'),
    addFamily: db.prepare('INSERT INTO familie (name, schreiben, lesen, erstellt) VALUES (?, ?, ?, ?)'),
    newCodes: db.prepare('UPDATE familie SET schreiben = ?, lesen = ? WHERE nr = ?'),
    families: db.prepare('SELECT f.nr, f.name, f.erstellt, (SELECT count(*) FROM eintrag e WHERE e.familie = f.nr AND e.weg = 0) AS eintraege FROM familie f ORDER BY f.nr'),
    get: db.prepare('SELECT * FROM eintrag WHERE familie = ? AND id = ?'),
    log: db.prepare('INSERT INTO verlauf (familie, id, art, daten, weg, wer, zeit, eingang) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    put: db.prepare(`INSERT INTO eintrag (familie, id, art, daten, weg, von, zeit, wann, nr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (familie, id) DO UPDATE SET art = excluded.art, daten = excluded.daten, weg = excluded.weg, zeit = excluded.zeit, wann = excluded.wann, nr = excluded.nr`),
    since: db.prepare('SELECT * FROM eintrag WHERE familie = ? AND nr > ? ORDER BY nr LIMIT ?'),
    from: db.prepare('SELECT * FROM eintrag WHERE familie = ? AND weg = 0 AND (wann >= ? OR id = ?) ORDER BY wann'),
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

  const out = (r) => ({ id: r.id, art: r.art, daten: r.weg ? null : JSON.parse(r.daten), weg: !!r.weg, von: r.von, nr: r.nr });

  // Eine Änderung übernehmen. Regel bei Überschneidungen: Kannte das Handy den letzten Stand (basis), gilt seine
  // Änderung. Sonst gewinnt, wer zuletzt geändert hat.
  function apply(family, c, name, now) {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !ID_RE.test(c.id)) return false;
    const old = q.get.get(family, c.id);
    const at = Math.min(now, Math.max(0, Number.isFinite(c.zeit) ? Math.round(c.zeit) : 0));
    if (c.weg) {
      if (!old || old.weg) return true;
      if (old.nr !== c.basis && at < old.zeit) return true;
      const { lastInsertRowid } = q.log.run(family, c.id, old.art, null, 1, name, at, now);
      q.put.run(family, c.id, old.art, old.daten, 1, old.von, at, old.wann, Number(lastInsertRowid));
      return true;
    }
    if ((c.id === RUNNING) !== (c.art === 'U') || (old && old.art !== c.art)) return false;
    const n = clean(c.art, c.id, c.daten);
    if (!n) return false;
    const json = JSON.stringify(n.data);
    if (old && !old.weg && old.daten === json) return true;
    if (old && old.nr !== c.basis && at < old.zeit) return true;
    const { lastInsertRowid } = q.log.run(family, c.id, c.art, json, 0, name, at, now);
    q.put.run(family, c.id, c.art, json, 0, old && c.id !== RUNNING ? old.von : name, at, n.at, Number(lastInsertRowid));
    return true;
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
      return f ? { nr: f.nr, name: f.name, write: !!f.darf, read: f.darf ? readCode(c) : '', mark: familyMark(f.nr) } : null;
    },
    addFamily(name) {
      const p = newPair();
      const r = q.addFamily.run(String(name || 'Familie').slice(0, 40), codeHash(p.code), codeHash(p.read), Date.now());
      return { nr: Number(r.lastInsertRowid), ...p };
    },
    renewCodes(nr) {
      const p = newPair();
      return q.newCodes.run(codeHash(p.code), codeHash(p.read), nr).changes ? p : null;
    },
    families: () => q.families.all(),
    sync(family, { seit = 0, epoche = '', name = '', aenderungen = [] }, now = Date.now()) {
      const epoch = q.epoch.get().wert;
      const max = q.max.get(family).n;
      // Andere Datenbank als beim letzten Mal (oder das Handy ist weiter als wir): von vorn abgleichen
      if (seit > 0 && (epoche !== epoch || seit > max)) return { epoche: epoch, vonVorn: true, nr: 0, eintraege: [], abgelehnt: [], mehr: false };
      const refused = [], touched = new Map();
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const c of aenderungen) {
          if (!apply(family, c, name, now)) { if (c && typeof c.id === 'string') refused.push(c.id); }
        }
        const rows = q.since.all(family, seit, PAGE + 1);
        const more = rows.length > PAGE;
        if (more) rows.pop();
        for (const r of rows) touched.set(r.id, out(r));
        // Zu allem, was das Handy geschickt hat, immer den gültigen Stand zurückgeben – auch wenn es verloren hat
        for (const c of aenderungen) {
          if (!c || touched.has(c.id) || typeof c.id !== 'string') continue;
          const r = q.get.get(family, c.id);
          if (r) touched.set(c.id, out(r));
          else if (c.weg) touched.set(c.id, { id: c.id, art: c.art || '', daten: null, weg: true, von: '', nr: 0 });
        }
        db.exec('COMMIT');
        const nr = rows.length ? rows[rows.length - 1].nr : seit;
        return { epoche: epoch, nr, eintraege: [...touched.values()], abgelehnt: refused, mehr: more };
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    since: (family, from) => ({ epoche: q.epoch.get().wert, eintraege: q.from.all(family, from, RUNNING).map(out) }),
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

export function createServer(store, { origins = [], proxy = false, perMinute = 240, failures = 20 } = {}) {
  const hits = new Map(), misses = new Map();
  const sweep = setInterval(() => { hits.clear(); }, 60000);
  const sweep2 = setInterval(() => { misses.clear(); }, 600000);
  sweep.unref(); sweep2.unref();
  const count = (map, key) => { const n = (map.get(key) || 0) + 1; map.set(key, n); return n; };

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
      if (req.method === 'GET' && url.pathname === '/gesund') { store.epoch(); return send(200, { ok: true }); }
      const known = (req.method === 'POST' && url.pathname === '/abgleich') || (req.method === 'GET' && url.pathname === '/stand');
      if (!known) return send(404, { fehler: 'nicht-gefunden' });

      const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
      let ip = (proxy && forwarded) || req.socket.remoteAddress || '';
      if (ip.includes(':') && !ip.startsWith('::ffff:')) ip = ip.split(':').slice(0, 4).join(':');   // IPv6: ein Anschluss hat unzählige Adressen
      if (count(hits, ip) > perMinute || (misses.get(ip) || 0) >= failures) return send(429, { fehler: 'zu-viele-anfragen' });
      const m = /^Bearer (.{1,40})$/.exec(req.headers.authorization || '');
      const family = m && store.find(m[1]);
      if (!family) { count(misses, ip); return send(401, { fehler: 'code' }); }

      if (req.method === 'GET') {
        const from = Number(url.searchParams.get('ab') || 0);
        return send(200, { ...store.since(family.nr, Number.isFinite(from) ? from : 0), jetzt: Date.now(), schreiben: family.write, ansehen: family.read, familie: family.mark });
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
      if (!body || typeof body !== 'object' || !Array.isArray(body.aenderungen) || body.aenderungen.length > MAX_CHANGES) return send(400, { fehler: 'aufbau' });
      const seit = Number.isSafeInteger(body.seit) && body.seit > 0 ? body.seit : 0;
      const name = String(body.name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 24);
      return send(200, { ...store.sync(family.nr, { seit, epoche: String(body.epoche || ''), name, aenderungen: body.aenderungen }), ansehen: family.read, familie: family.mark, jetzt: Date.now() });
    } catch (e) {
      console.error(new Date().toISOString(), 'Fehler:', e.message);
      if (!res.headersSent) send(500, { fehler: 'intern' }); else res.end();
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.on('close', () => { clearInterval(sweep); clearInterval(sweep2); });
  return server;
}

/* ---------- Aufruf ---------- */

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.env.STILLEN_DATEN || path.join(HERE, 'daten');
  const store = openStore(path.join(dir, 'stillen.sqlite'), loadSecret(path.join(dir, 'schluessel')));
  const [cmd, arg] = process.argv.slice(2);
  const print = (p) => console.log(`Zum Mitmachen (eintragen): ${showCode(p.code)}\nNur zum Ansehen:           ${showCode(p.read)}`);
  if (cmd === 'familie') { const f = store.addFamily(arg); console.log(`Familie ${f.nr} angelegt.`); print(f); store.close(); }
  else if (cmd === 'familien') { console.table(store.families()); store.close(); }
  else if (cmd === 'codes-neu') { const p = store.renewCodes(Number(arg)); if (p) print(p); else { console.error('Familie nicht gefunden'); process.exitCode = 1; } store.close(); }
  else if (cmd === 'epoche') { store.renewEpoch(); console.log('Erledigt: Alle Handys gleichen beim nächsten Mal alles neu ab.'); store.close(); }
  else if (cmd) { console.error('Unbekannter Befehl: ' + cmd); process.exitCode = 2; store.close(); }
  else {
    const port = Number(process.env.PORT || 3040);
    const origins = (process.env.STILLEN_ADRESSEN || 'https://stillen-mu.vercel.app,https://korchester.github.io').split(',').map((s) => s.trim()).filter(Boolean);
    const server = createServer(store, { origins, proxy: process.env.STILLEN_PROXY === '1', perMinute: Number(process.env.STILLEN_PRO_MINUTE || 240) });
    const save = () => { try { store.backup(path.join(dir, 'sicherung')); } catch (e) { console.error('Sicherung fehlgeschlagen:', e.message); } };
    save();
    setInterval(save, 6 * 3600000).unref();
    server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Stillen-Abgleich läuft auf Port ${port}`));
    const stop = () => { server.close(() => { store.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }
}
