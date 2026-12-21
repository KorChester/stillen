/* Stillen – gemeinsames Tagebuch: gleicht dieses Handy mit der Familien-Datenbank ab (server/server.mjs).
   Die App speichert immer zuerst auf dem Handy. Dieser Teil schickt danach, was sich geändert hat, und holt,
   was andere eingetragen haben. Ohne Netz passiert nichts – es wird später nachgeholt.
   Keine Oberfläche, damit es sich in Node testen lässt (werkzeuge/test-abgleich.mjs). */
(function (root) {
  'use strict';

  var BUILD = '1.3.0-46ef3264';   // setzt werkzeuge/version.mjs
  var SERVER = 'https://stillen.physiques-unlimited.de';
  var KEY = 'stillen.familie.v1';
  var RUNNING = '_uhr';      // die laufende Uhr ist ein eigener Datensatz
  var CHUNK = 400;           // so viele Änderungen gehen höchstens auf einmal hinaus
  var TIMEOUT = 15000;
  var ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

  var L = root.StillenLogic || (typeof require === 'function' ? require('./logic.js') : null);

  /* ---------- Codes ---------- */

  // Verzeiht Kleinschreibung, Striche, Leerzeichen und die üblichen Verwechslungen (O/0, I/L/1)
  function normCode(s) {
    var c = String(s === null || s === undefined ? '' : s).toUpperCase().replace(/[\s-]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(c) ? c : '';
  }

  function showCode(c) { return c.replace(/(.{4})(?=.)/g, '$1-'); }

  // Aus dem Mitmach-Code entsteht der Code nur zum Ansehen (gleiche Regel im Server). Zurück geht es nicht.
  function readCode(code) {
    var bytes = new TextEncoder().encode('stillen-ansehen:' + code);
    return root.crypto.subtle.digest('SHA-256', bytes).then(function (buf) {
      var b = new Uint8Array(buf), bits = 0, n = 0, out = '';
      for (var i = 0; out.length < 12; i++) {
        bits = (bits << 8) | b[i];
        n += 8;
        while (n >= 5 && out.length < 12) { n -= 5; out += ABC[(bits >> n) & 31]; bits &= (1 << n) - 1; }
      }
      return out;
    });
  }

  /* ---------- Merkzettel: was der Server schon kennt ----------
     code, name   womit dieses Handy verbunden ist
     epoche, nr   bis wohin schon abgeglichen ist
     stand        Kennung → [Nr., Prüfsumme des Inhalts (null = gelöscht), von wem]
     zeit         Kennung → wann hier geändert (nur solange noch nicht abgeglichen)
     weg          Kennung → wann hier gelöscht (nur solange noch nicht abgeglichen) */

  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }

  function blank(code, name) {
    return { v: 1, code: code, name: name, epoche: '', nr: 0, stand: {}, zeit: {}, weg: {}, letzter: 0 };
  }

  function load(storage) {
    var raw = null;
    try { raw = JSON.parse(storage.getItem(KEY)); } catch (e) { raw = null; }
    if (!isObj(raw) || !normCode(raw.code)) return null;
    var st = blank(normCode(raw.code), String(raw.name || '').slice(0, 24));
    if (typeof raw.epoche === 'string') st.epoche = raw.epoche;
    if (raw.nr > 0) st.nr = raw.nr;
    if (raw.letzter > 0) st.letzter = raw.letzter;
    ['stand', 'zeit', 'weg'].forEach(function (k) { if (isObj(raw[k])) st[k] = raw[k]; });
    return st;
  }

  function store(storage, st) { storage.setItem(KEY, JSON.stringify(st)); }

  function forget(storage) { storage.removeItem(KEY); }

  // Kurze Prüfsumme (53 Bit), damit der Merkzettel klein bleibt
  function sum(text) {
    var a = 0xdeadbeef, b = 0x41c6ce57;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }

  /* ---------- Datensätze ---------- */

  function record(art, d) {
    if (art === 'S') return { art: art, daten: { start: d.start, end: d.end, side: d.side }, sum: sum('S|' + d.start + '|' + d.end + '|' + d.side) };
    if (art === 'W') return { art: art, daten: { time: d.time, kind: d.kind }, sum: sum('W|' + d.time + '|' + d.kind) };
    if (art === 'P') return { art: art, daten: { time: d.time, ml: d.ml }, sum: sum('P|' + d.time + '|' + d.ml) };
    return { art: 'U', daten: { start: d.start, side: d.side }, sum: sum('U|' + d.start + '|' + d.side) };
  }

  // Alles, was auf dem Handy steht: Kennung → Datensatz
  function records(db) {
    var out = Object.create(null);
    db.entries.forEach(function (e) { out[e.id] = record('S', e); });
    db.diapers.forEach(function (e) { out[e.id] = record('W', e); });
    db.bottles.forEach(function (e) { out[e.id] = record('P', e); });
    if (db.running) out[RUNNING] = record('U', db.running);
    return out;
  }

  // Was der Server schickt, mit den Regeln der App bereinigen. null = nichts damit anzufangen.
  function clean(r) {
    if (r.weg || !isObj(r.daten)) return null;
    var d = { id: r.id };
    for (var k in r.daten) d[k] = r.daten[k];
    if (r.art === 'S') return L.cleanEntry(d);
    if (r.art === 'W') return L.cleanDiaper(d);
    if (r.art === 'P') return L.cleanBottle(d);
    if (r.art === 'U') return L.normalizeDb({ running: d }).running;
    return null;
  }

  function dropFrom(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) { list.splice(i, 1); return; }
  }

  function put(db, r, value) {
    if (r.id === RUNNING) { db.running = value; return; }
    dropFrom(db.entries, r.id);
    dropFrom(db.diapers, r.id);
    dropFrom(db.bottles, r.id);
    if (!value) return;
    if (r.art === 'S') db.entries.push(value);
    if (r.art === 'W') db.diapers.push(value);
    if (r.art === 'P') db.bottles.push(value);
  }

  /* ---------- Änderungen merken ---------- */

  // Nach jedem Speichern in der App: Was ist neu, anders oder gelöscht? (before/after = Stand davor und danach)
  function note(st, before, after, now) {
    var a = records(before), b = records(after), id;
    for (id in b) {
      if (a[id] && a[id].sum === b[id].sum) continue;
      st.zeit[id] = now;
      delete st.weg[id];
    }
    for (id in a) {
      if (b[id]) continue;
      st.weg[id] = now;
      delete st.zeit[id];
    }
  }

  function knownSum(st, id) { return st.stand[id] ? st.stand[id][1] : null; }

  // Was muss zum Server? Alles, dessen Inhalt er noch nicht so kennt – und alles, was hier ausdrücklich gelöscht wurde.
  // Fehlt etwas nur (zum Beispiel, weil der Speicher verloren ging), gilt das nie als gelöscht.
  function outgoing(db, st) {
    var here = records(db), list = [], sent = Object.create(null), more = false, id;
    for (id in here) {
      if (knownSum(st, id) === here[id].sum) continue;
      if (list.length >= CHUNK) { more = true; break; }
      list.push({ id: id, art: here[id].art, daten: here[id].daten, basis: st.stand[id] ? st.stand[id][0] : 0, zeit: st.zeit[id] || 0 });
      sent[id] = here[id].sum;
    }
    for (id in st.weg) {
      if (here[id]) continue;
      if (list.length >= CHUNK) { more = true; break; }
      list.push({ id: id, weg: true, basis: st.stand[id] ? st.stand[id][0] : 0, zeit: st.weg[id] });
      sent[id] = null;
    }
    return { list: list, sent: sent, more: more };
  }

  // Fehlt hier etwas, das schon abgeglichen war und nie gelöscht wurde? Dann noch einmal alles holen.
  function lost(db, st) {
    var here = records(db);
    for (var id in st.stand) {
      if (id !== RUNNING && st.stand[id][1] !== null && !here[id] && st.weg[id] === undefined) return true;
    }
    return false;
  }

  // Antwort des Servers einarbeiten. Was hier inzwischen (während der Anfrage) geändert wurde, bleibt und geht
  // beim nächsten Mal hinaus. Rückgabe: Hat sich auf dem Handy etwas geändert?
  function merge(db, st, answer, sent) {
    var here = records(db), changed = false, refused = Object.create(null);
    (answer.abgelehnt || []).forEach(function (id) { refused[id] = true; });
    answer.eintraege.forEach(function (r) {
      var id = r.id;
      var now = here[id] ? here[id].sum : null;
      var deletedHere = st.weg[id] !== undefined && !here[id];
      var wasSent = id in sent;
      var touched = wasSent ? now !== sent[id] : (deletedHere || (now !== null && now !== knownSum(st, id)));
      var value = clean(r);
      var next = value ? record(r.art, value).sum : null;
      if (touched) {
        // Hier inzwischen geändert: Merken, was der Server jetzt hat, damit die eigene Änderung sicher noch hinausgeht –
        // aber mit der alten Nummer, damit der Server nach der Uhrzeit entscheidet, wer zuletzt geändert hat.
        st.stand[id] = [st.stand[id] ? st.stand[id][0] : 0, next, r.von || ''];
        return;
      }
      if (next !== now) {
        put(db, r, value);
        changed = true;
      }
      st.stand[id] = [r.nr, next, r.von || ''];
      delete st.zeit[id];
      delete st.weg[id];
    });
    // Vom Server abgelehnt (dürfte nie vorkommen): nicht endlos wiederholen, hier bleibt es stehen
    for (var id in refused) {
      if (id in sent && here[id] && here[id].sum === sent[id]) st.stand[id] = [st.stand[id] ? st.stand[id][0] : 0, sent[id], ''];
    }
    if (changed) {
      L.sortEntries(db.entries);
      L.sortDiapers(db.diapers);
      L.sortBottles(db.bottles);
    }
    // Aufräumen: Was hier genauso steht wie beim Server, ist erledigt (zum Beispiel gelöscht und gleich zurückgenommen)
    var after = records(db);
    for (var z in st.zeit) if (!after[z] || knownSum(st, z) === after[z].sum) delete st.zeit[z];
    for (var w in st.weg) if (after[w]) delete st.weg[w];
    st.epoche = answer.epoche;
    st.nr = answer.nr;
    return changed;
  }

  /* ---------- Verbindung ---------- */

  function problem(code) { var e = new Error(code); e.code = code; return e; }

  function call(env, method, path, code, body) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, TIMEOUT) : 0;
    var opts = { method: method, headers: { Authorization: 'Bearer ' + code }, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' };
    if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    if (ctl) opts.signal = ctl.signal;
    return env.fetch((env.server || SERVER) + path, opts).then(function (res) {
      if (res.status === 401) throw problem('code');
      if (res.status === 403) throw problem('nur-ansehen');
      if (!res.ok) throw problem('server');
      return res.json();
    }, function () { throw problem('offline'); }).then(function (x) { clearTimeout(timer); return x; }, function (e) {
      clearTimeout(timer);
      throw e.code ? e : problem('offline');
    });
  }

  // Einmal abgleichen (mehrere Runden, falls viel zu tun ist). Wirft nie; Rückgabe { ok, changed, error }.
  function sync(env) {
    var storage = env.storage, changed = false, code = null, resets = 0;
    function round(n) {
      var st = load(storage);
      if (!st || (code && st.code !== code)) return { ok: false, changed: changed, error: 'aus' };
      code = st.code;
      var res = L.load(storage);
      if (res.tooNew) return { ok: false, changed: changed, error: 'version' };
      var from = lost(res.db, st) ? 0 : st.nr;
      var out = outgoing(res.db, st);
      return call(env, 'POST', '/abgleich', code, { seit: from, epoche: st.epoche, name: st.name, aenderungen: out.list }).then(function (answer) {
        // Frisch lesen: Während der Anfrage kann hier weiter eingetragen worden sein
        st = load(storage);
        if (!st || st.code !== code) return { ok: false, changed: changed, error: 'aus' };
        if (answer.vonVorn) {
          if (++resets > 2) throw problem('server');
          // Andere Datenbank (zum Beispiel aus einer Sicherung): Was hier steht, gilt mit der Zeit des letzten Abgleichs
          var all = records(L.load(storage).db);
          for (var id in all) if (!st.zeit[id]) st.zeit[id] = st.letzter;
          st.epoche = answer.epoche;
          st.nr = 0;
          st.stand = {};
          store(storage, st);
          return round(n + 1);
        }
        var db = L.load(storage).db;
        if (merge(db, st, answer, out.sent)) {
          L.save(storage, db, { allowShrink: true });
          changed = true;
        }
        st.letzter = env.now();
        store(storage, st);
        if (n < 60 && (answer.mehr || out.more || outgoing(db, st).list.length)) return round(n + 1);
        return { ok: true, changed: changed, error: '' };
      });
    }
    return Promise.resolve().then(function () { return round(0); }).catch(function (e) {
      return { ok: false, changed: changed, error: e && e.code ? (e.code === 'quota' || e.code === 'verify' ? 'speicher' : e.code) : 'speicher' };
    });
  }

  // Prüft einen Code beim Server. Rückgabe { ok, write } oder { ok: false, error }.
  function check(env, code) {
    var c = normCode(code);
    if (!c) return Promise.resolve({ ok: false, error: 'code' });
    return call(env, 'GET', '/stand?ab=4102444800000', c).then(function (x) { return { ok: true, write: !!x.schreiben }; },
      function (e) { return { ok: false, error: e.code }; });
  }

  // Nur ansehen: alles ab einem Zeitpunkt holen. Rückgabe wie der Speicher der App, dazu „von“ (Kennung → Name).
  function read(env, code, from) {
    return call(env, 'GET', '/stand?ab=' + from, normCode(code)).then(function (x) {
      var db = L.emptyDb(), von = Object.create(null);
      x.eintraege.forEach(function (r) {
        var value = clean(r);
        if (!value) return;
        put(db, r, value);
        von[r.id] = r.von || '';
      });
      L.sortEntries(db.entries);
      L.sortDiapers(db.diapers);
      L.sortBottles(db.bottles);
      return { ok: true, db: db, von: von };
    }).catch(function (e) { return { ok: false, error: e.code || 'server' }; });
  }

  var api = {
    BUILD: BUILD, SERVER: SERVER, KEY: KEY, RUNNING: RUNNING, CHUNK: CHUNK,
    normCode: normCode, showCode: showCode, readCode: readCode,
    blank: blank, load: load, store: store, forget: forget, note: note, outgoing: outgoing, merge: merge, lost: lost, records: records,
    sync: sync, check: check, read: read
  };

  root.StillenAbgleich = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
