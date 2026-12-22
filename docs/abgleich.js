/* Stillen – gemeinsames Tagebuch: gleicht dieses Handy mit der Familien-Datenbank ab (server/server.mjs).
   Die App speichert immer zuerst auf dem Handy. Dieser Teil schickt danach, was sich geändert hat, und holt,
   was andere eingetragen haben. Ohne Netz passiert nichts – es wird später nachgeholt.
   Keine Oberfläche, damit es sich in Node testen lässt (werkzeuge/test-abgleich.mjs). */
(function (root) {
  'use strict';

  var BUILD = '1.3.9-0af00d40';   // setzt werkzeuge/version.mjs
  var SERVER = 'https://stillen.physiques-unlimited.de';
  var KEY = 'stillen.familie.v1';
  var RUNNING = '_uhr';      // die laufende Uhr ist ein eigener Datensatz
  var CHUNK = 400;           // so viele Änderungen gehen höchstens auf einmal hinaus
  var TIMEOUT = 15000;

  var L = root.StillenLogic || (typeof require === 'function' ? require('./logic.js') : null);

  /* ---------- Codes ---------- */

  // Verzeiht Kleinschreibung, Striche, Leerzeichen und die üblichen Verwechslungen (O/0, I/L/1)
  function normCode(s) {
    var c = String(s === null || s === undefined ? '' : s).toUpperCase().replace(/[\s-]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(c) ? c : '';
  }

  function showCode(c) { return c.replace(/(.{4})(?=.)/g, '$1-'); }
  // Der Code aus einem Eingabefeld. Wurde ein ganzer Link eingefügt, steht danach nur noch der Code darin.
  function readCode(input) {
    var text = input.value, code = normCode(text.replace(/^.*[#=]/, ''));
    if (code && /[#=]/.test(text)) input.value = showCode(code);
    return code;
  }

  // Auch für beide Seiten. Dreht man das iPhone quer und wieder zurück, verrutscht die installierte App um die Höhe der
  // Statusleiste: Die Kopfzeile mit ihren Knöpfen liegt dann darunter, oder es bleibt quer ein leerer Streifen (scrollY < 0).
  // War die Seite ganz oben, kommt sie deshalb wieder ganz nach oben – bis zur ersten Berührung, höchstens eine Sekunde lang.
  // Ist ein Fenster offen, rückt sie erst danach zurück (app.js, afterDialogClosed). Bei offener Tastatur gar nicht: Dann
  // schiebt iOS das Feld selbst in den sichtbaren Streifen.
  function keepTop() {
    var width = root.innerWidth, top = root.scrollY <= 0, until = 0;
    function hold() {
      if (performance.now() < until && Math.abs(root.scrollY) >= 1 && !document.querySelector('dialog[open], input:focus')) root.scrollTo(0, 0);
    }
    root.addEventListener('resize', function () {   // mal ist die Seite hier schon verrutscht, mal erst danach
      if (root.innerWidth !== width) until = top ? performance.now() + 1000 : 0;
      width = root.innerWidth;
      hold();
    });
    root.addEventListener('scroll', function () {
      hold();
      if (root.innerWidth === width) top = root.scrollY <= 0;
    }, { passive: true });
    ['touchstart', 'wheel', 'keydown'].forEach(function (type) {
      root.addEventListener(type, function () { until = 0; }, { passive: true });
    });
  }

  /* ---------- Merkzettel: was der Server schon kennt ----------
     code, name   womit dieses Handy verbunden ist
     ansehen      der Code nur zum Ansehen (kommt vom Server, für den QR-Code zur Auswertung)
     namen        wer in dieser Familie zur Auswahl steht
     familie      Kennzeichen des Tagebuchs (bleibt gleich, auch wenn es neue Codes gibt)
     epoche, nr   bis wohin schon abgeglichen ist
     handy        zufällige Kennung dieses Handys: So erkennt der Server eine eigene Fassung wieder, wenn die Antwort verloren ging
     stand        Kennung → [Nr., Prüfsumme des Inhalts (null = gelöscht), von wem, wann geändert];
                  bei der Uhr dazu [Kennung der Uhr, ihr Beginn]
     Nur solange noch nicht abgeglichen:
     zeit         Kennung → [wann hier geändert, Prüfsumme des neuen Inhalts]
     weg          Kennung → wann hier gelöscht
     wer          Kennung → wer es hier war (der Name lässt sich ja wechseln)
     uhr          Kennung der Uhr → { an: läuft / beendet, wieder: war schon beendet, zeit, von, basis: Stand, den das Handy dabei kannte }
     reserve      { fuer: Kennung, uhr }: eigene Uhr, die für eine fast gleichzeitige gemeinsame zurückgestellt wurde
     getrennt     Verbindung getrennt. Der Merkzettel bleibt, damit beim nächsten Verbinden nichts durcheinanderkommt. */

  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }

  function cleanName(s) { return String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 24).trim(); }

  function cleanNames(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (n) {
      n = typeof n === 'string' ? cleanName(n) : '';
      if (n && out.length < 12 && !out.some(function (x) { return x.toLowerCase() === n.toLowerCase(); })) out.push(n);
    });
    return out;
  }

  function blank(code, name) {
    return {
      v: 1, code: code, name: name, handy: L.makeId(), ansehen: '', familie: '', namen: [], epoche: '', nr: 0,
      stand: {}, zeit: {}, weg: {}, wer: {}, uhr: {}, reserve: null, letzter: 0, getrennt: false
    };
  }

  // Mit wem ist dieses Handy verbunden? null = mit niemandem (parted: auch eine getrennte Verbindung liefern)
  function load(storage, parted) {
    var raw = null;
    try { raw = JSON.parse(storage.getItem(KEY)); } catch (e) { raw = null; }
    if (!isObj(raw) || (raw.getrennt ? !parted : !normCode(raw.code))) return null;
    var st = blank(normCode(raw.code), String(raw.name || '').slice(0, 24));
    st.getrennt = !!raw.getrennt;
    if (typeof raw.handy === 'string' && raw.handy) st.handy = raw.handy;
    st.ansehen = normCode(raw.ansehen);
    if (typeof raw.familie === 'string') st.familie = raw.familie;
    st.namen = cleanNames(raw.namen);
    if (typeof raw.epoche === 'string') st.epoche = raw.epoche;
    if (raw.nr > 0) st.nr = raw.nr;
    if (raw.letzter > 0) st.letzter = raw.letzter;
    ['stand', 'zeit', 'weg', 'wer', 'uhr'].forEach(function (k) { if (isObj(raw[k])) st[k] = raw[k]; });
    var own = isObj(raw.reserve) ? L.normalizeDb({ running: raw.reserve.uhr }).running : null;
    if (own) st.reserve = { fuer: String(raw.reserve.fuer), uhr: own };
    return st;
  }

  // Wird der Speicher knapp, weicht zuerst die Kopie des vorigen Stands (wie beim Speichern der Einträge in logic.js)
  function store(storage, st) {
    var json = JSON.stringify(st);
    try { storage.setItem(KEY, json); } catch (e) {
      storage.removeItem(L.KEY_PREV);
      storage.setItem(KEY, json);
    }
  }

  // Verbindung trennen: Die Codes kommen weg, der Merkzettel bleibt
  function part(storage) {
    var st = load(storage);
    if (!st) return;
    st.code = '';
    st.ansehen = '';
    st.getrennt = true;
    store(storage, st);
  }

  // Dieselbe Familie wie bisher (neuer Code oder nach dem Trennen)? Dann mit dem alten Merkzettel weitermachen.
  function rejoin(st, code, name) {
    st.code = code;
    st.name = name;
    st.ansehen = '';
    st.getrennt = false;
    return st;
  }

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
    var u = { start: d.start, side: d.side };
    if (d.id) u.id = d.id;
    return { art: 'U', daten: u, sum: sum('U|' + L.runId(d) + '|' + d.start + '|' + d.side) };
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

  // Vor jedem Speichern in der App: Was wird neu, anders oder gelöscht? (before/after = Stand davor und danach)
  function note(st, before, after, now) {
    var a = records(before), b = records(after), id;
    for (id in b) {
      if (a[id] && a[id].sum === b[id].sum) continue;
      st.zeit[id] = [now, b[id].sum];
      if (st.stand[id] || !st.wer[id]) st.wer[id] = st.name;   // noch nie abgeschickt: von dem, der es eingetragen hat
      delete st.weg[id];
    }
    for (id in a) {
      if (b[id] || id === RUNNING) continue;
      st.weg[id] = now;
      st.wer[id] = st.name;
      delete st.zeit[id];
    }
    // Die Uhr: Welche wurde beendet, welche gestartet oder (mit „Rückgängig“) fortgesetzt?
    var x = before.running ? L.runId(before.running) : '', y = after.running ? L.runId(after.running) : '';
    if (x === y) return;
    var k = st.stand[RUNNING], again = !!y && (endedHere(st, y) || (!!k && k[1] === null && k[4] === y));
    if (x) st.uhr[x] = { an: false, zeit: now, von: st.name };
    if (y) st.uhr[y] = { an: true, wieder: again, zeit: now, von: st.name, basis: k ? k[0] : 0 };
    if (!y) { delete st.zeit[RUNNING]; delete st.wer[RUNNING]; }
  }

  function knownSum(st, id) { return st.stand[id] ? st.stand[id][1] : null; }

  // Wann wurde das hier geändert? Eine Notiz gilt nur, wenn dieser Inhalt auch wirklich gespeichert wurde.
  function editedAt(st, id, now) { var z = st.zeit[id]; return z && z[1] === now ? z[0] : undefined; }

  // Die Uhr, die zuletzt im gemeinsamen Tagebuch lief: { id, start } oder null
  function knownTimer(st) {
    var k = st.stand[RUNNING];
    return k && k[1] !== null ? { id: k[4], start: k[5] } : null;
  }

  function endedHere(st, id) { return !!st.uhr[id] && !st.uhr[id].an; }

  // Läuft hier (ohne Netz gestartet) eine ganz andere Uhr als im gemeinsamen Tagebuch? Dann bleibt sie auf diesem
  // Handy, bis sie hier beendet wird – so geht keine angefangene Stillzeit verloren.
  function apart(db, st) {
    var k = knownTimer(st);
    return !!db.running && !!k && k.id !== L.runId(db.running) && !endedHere(st, k.id) && !L.sameFeeding(db.running, k);
  }

  // Was muss zum Server? Alles, dessen Inhalt er noch nicht so kennt oder das hier geändert wurde – und alles, was hier
  // ausdrücklich gelöscht wurde. Fehlt etwas nur (zum Beispiel, weil der Speicher verloren ging), gilt das nie als gelöscht.
  function outgoing(db, st) {
    var here = records(db), list = [], sent = Object.create(null), timers = [], more = false, id;
    function add(id) {
      list.push({ id: id, art: here[id].art, daten: here[id].daten, basis: st.stand[id] ? st.stand[id][0] : 0, zeit: editedAt(st, id, here[id].sum) || 0, von: st.wer[id] });
      sent[id] = here[id].sum;
    }
    function open(id) { return knownSum(st, id) !== here[id].sum || editedAt(st, id, here[id].sum) !== undefined; }
    for (id in here) {
      if (id === RUNNING || !open(id)) continue;
      if (list.length >= CHUNK) { more = true; break; }
      add(id);
    }
    for (id in st.weg) {
      if (here[id]) continue;
      if (list.length >= CHUNK) { more = true; break; }
      list.push({ id: id, weg: true, basis: st.stand[id] ? st.stand[id][0] : 0, zeit: st.weg[id], von: st.wer[id] });
      sent[id] = null;
    }
    if (!more) {   // die Uhr zuletzt, damit der fertige Eintrag nie nach ihrem Ende ankommt
      var run = db.running ? L.runId(db.running) : '';
      for (id in st.uhr) {
        var u = st.uhr[id];
        if (u.an === (id === run)) timers.push({ id: id, an: u.an, wieder: !!u.wieder, zeit: u.zeit, von: u.von, basis: u.basis || 0 });
      }
      if (run && open(RUNNING) && !apart(db, st)) add(RUNNING);
    }
    return { list: list, timers: timers, run: db.running ? L.runId(db.running) : '', sent: sent, more: more, open: list.length + timers.length > 0 };
  }

  // Fehlt hier etwas, das schon abgeglichen war und nie gelöscht wurde? Dann noch einmal alles holen.
  function lost(db, st) {
    var here = records(db), k = knownTimer(st);
    for (var id in st.stand) {
      if (id !== RUNNING && st.stand[id][1] !== null && !here[id] && st.weg[id] === undefined) return true;
    }
    return !!k && !db.running && !endedHere(st, k.id);
  }

  // Antwort des Servers einarbeiten. Was hier inzwischen (während der Anfrage) geändert wurde, bleibt und geht
  // beim nächsten Mal hinaus. Rückgabe: Hat sich auf dem Handy etwas geändert?
  function merge(db, st, answer, out) {
    var here = records(db), sent = out.sent, changed = false, timer = null;
    out.timers.forEach(function (u) { var x = st.uhr[u.id]; if (x && x.an === u.an && x.zeit === u.zeit) delete st.uhr[u.id]; });
    answer.eintraege.forEach(function (r) {
      var id = r.id;
      if (id === RUNNING) { timer = r; return; }
      var now = here[id] ? here[id].sum : null;
      var touched = id in sent ? now !== sent[id] : ((st.weg[id] !== undefined && now === null) || (now !== null && (editedAt(st, id, now) !== undefined || now !== knownSum(st, id))));
      var value = clean(r);
      var next = value ? record(r.art, value).sum : null;
      if (touched && next !== now) {
        // Hier inzwischen geändert: Merken, was der Server jetzt hat, damit die eigene Änderung sicher noch hinausgeht –
        // aber mit der alten Nummer, damit der Server nach der Uhrzeit entscheidet, wer zuletzt geändert hat.
        st.stand[id] = [st.stand[id] ? st.stand[id][0] : 0, next, r.von || '', r.zeit || 0];
        return;
      }
      if (next !== now) {
        put(db, r, value);
        changed = true;
      }
      st.stand[id] = [r.nr, next, r.von || '', r.zeit || 0];
      delete st.zeit[id];
      delete st.weg[id];
    });
    if (mergeTimer(db, st, timer, answer.beendet ? out.run : '', sent)) changed = true;
    // Vom Server abgelehnt (dürfte nie vorkommen): nicht endlos wiederholen, hier bleibt es stehen
    (answer.abgelehnt || []).forEach(function (id) {
      if (!(id in sent) || !here[id] || here[id].sum !== sent[id]) return;
      st.stand[id] = [st.stand[id] ? st.stand[id][0] : 0, sent[id], '', 0];
      if (id === RUNNING && db.running) st.stand[id].push(L.runId(db.running), db.running.start);
    });
    if (changed) {
      L.sortEntries(db.entries);
      L.sortDiapers(db.diapers);
      L.sortBottles(db.bottles);
    }
    // Aufräumen: Was hier genauso steht wie beim Server, ist erledigt (zum Beispiel gelöscht und gleich zurückgenommen)
    var after = records(db);
    for (var z in st.zeit) if (!after[z] || editedAt(st, z, after[z].sum) === undefined || knownSum(st, z) === after[z].sum) delete st.zeit[z];
    for (var w in st.weg) if (after[w]) delete st.weg[w];
    for (var p in st.wer) if (st.zeit[p] === undefined && st.weg[p] === undefined) delete st.wer[p];
    st.epoche = answer.epoche;
    st.nr = answer.nr;
    return changed;
  }

  // Die Uhr: Der Server nennt die Uhr, die im gemeinsamen Tagebuch läuft oder zuletzt beendet wurde (r).
  // Hier kann inzwischen eine andere laufen. ended = Kennung der Uhr von diesem Handy, wenn sie schon jemand beendet hat.
  function mergeTimer(db, st, r, ended, sent) {
    var before = db.running, run = before, id = run ? L.runId(run) : '', k = st.stand[RUNNING];
    var own = st.reserve && st.reserve.fuer === id ? st.reserve.uhr : null;   // wer die gemeinsame Uhr hier selbst beendet, meint beide
    if (!own) st.reserve = null;
    function resumed(x) { return !!st.uhr[x] && st.uhr[x].an; }   // hier gerade erst fortgesetzt, der Server weiß es noch nicht
    if (run && id === ended && !resumed(id)) {
      // Steckt das eigene, zurückgestellte Stillen im fertigen (oder danach gelöschten) Eintrag? Sonst läuft es weiter:
      // Die andere Uhr wurde dann verworfen oder war schon vorher zu Ende.
      var done = knownSum(st, 'uhr-' + id) === null && !!st.stand['uhr-' + id];
      if (own) done = done || db.entries.some(function (e) { return e.id === 'uhr-' + id && e.end >= own.start; });
      run = done ? null : own;
      st.reserve = null;
      id = run ? L.runId(run) : '';
    }
    if (r && isObj(r.daten)) {
      var value = clean({ id: RUNNING, art: 'U', daten: r.daten }), theirs = value ? L.runId(value) : '';
      var next = value && !r.weg ? record('U', value).sum : null, nr = r.nr;
      if (value && !r.weg) {
        if (endedHere(st, theirs)) nr = k ? k[0] : 0;                 // hier gerade beendet, geht gleich hinaus
        else if (!run) run = value;
        else if (id === theirs) {
          var now = record('U', run).sum;
          if ((RUNNING in sent ? now !== sent[RUNNING] : editedAt(st, RUNNING, now) !== undefined) && now !== next) nr = k ? k[0] : 0;   // hier inzwischen geändert
          else run = value;
        } else if (L.sameFeeding(run, value) && (RUNNING in sent || run.start >= value.start)) {
          // Dasselbe Stillen: Die gemeinsame Uhr gilt, die eigene wird zurückgestellt. (Begann die eigene früher, geht sie
          // erst noch hinaus. Liegen beide weit auseinander, läuft die eigene hier weiter, siehe apart.)
          st.reserve = { fuer: theirs, uhr: own || run };
          run = value;
        }
      }
      if (value) st.stand[RUNNING] = [nr, next, r.von || '', r.zeit || 0, theirs, value.start];
    }
    db.running = run;
    var after = run ? L.runId(run) : '';
    // Eine Uhr, die es hier nicht mehr gibt, braucht auch keine Notiz mehr
    for (var x in st.uhr) if (st.uhr[x].an && x !== after) delete st.uhr[x];
    if (!run || (knownSum(st, RUNNING) === record('U', run).sum)) delete st.zeit[RUNNING];
    return (before ? record('U', before).sum : '') !== (run ? record('U', run).sum : '');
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

  // Andere Datenbank als bisher, zum Beispiel aus einer Sicherung: Alles geht noch einmal hinaus, jeweils mit der Zeit der
  // letzten Änderung – so setzt sich überall die neueste Fassung durch, und Gelöschtes bleibt gelöscht.
  function startOver(st, db) {
    var here = records(db), id, k = st.stand[RUNNING], again = {};
    for (id in st.stand) {
      if (id === RUNNING) continue;
      var s = st.stand[id];
      if (here[id] && editedAt(st, id, here[id].sum) === undefined) { st.zeit[id] = [s[3] || 0, here[id].sum]; st.wer[id] = s[2]; }
      if (!here[id] && s[1] === null && st.weg[id] === undefined) { st.weg[id] = s[3] || st.letzter; st.wer[id] = s[2]; }
      if (here[id] || st.weg[id] !== undefined) again[id] = [-1, here[id] ? '' : null, s[2], 0];   // -1: „kannte ich schon“, nur eben aus der anderen Datenbank
    }
    if (k && k[1] === null && k[4] && !st.uhr[k[4]]) st.uhr[k[4]] = { an: false, zeit: k[3] || st.letzter, von: k[2] };
    if (k && db.running && k[4] === L.runId(db.running) && editedAt(st, RUNNING, here[RUNNING].sum) === undefined) {
      st.zeit[RUNNING] = [k[3] || st.letzter, here[RUNNING].sum];
      st.wer[RUNNING] = k[2];
    }
    st.nr = 0;
    st.stand = again;
  }

  // Einmal abgleichen (mehrere Runden, falls viel zu tun ist). Wirft nie; Rückgabe { ok, changed, error }.
  function sync(env) {
    var storage = env.storage, changed = false, code = null, resets = 0, last = '';
    function round(n) {
      var st = load(storage);
      if (!st || (code && st.code !== code)) return { ok: false, changed: changed, error: 'aus' };
      code = st.code;
      var res = L.load(storage);
      if (res.tooNew) return { ok: false, changed: changed, error: 'version' };
      var from = n === 0 && lost(res.db, st) ? 0 : st.nr;   // nur in der ersten Runde, sonst käme man nie über die erste Seite hinaus
      var out = outgoing(res.db, st);
      var body = { seit: from, epoche: st.epoche, name: st.name, handy: st.handy, aenderungen: out.list, uhren: out.timers, laeuft: out.run };
      var same = JSON.stringify(body) === last;
      if (same) return { ok: true, changed: changed, error: '' };   // kein Fortschritt mehr: nicht im Kreis laufen
      last = JSON.stringify(body);
      return call(env, 'POST', '/abgleich', code, body).then(function (answer) {
        // Frisch lesen: Während der Anfrage kann hier weiter eingetragen worden sein
        st = load(storage);
        if (!st || st.code !== code) return { ok: false, changed: changed, error: 'aus' };
        if (normCode(answer.ansehen)) st.ansehen = normCode(answer.ansehen);
        if (typeof answer.familie === 'string') st.familie = answer.familie;
        if (Array.isArray(answer.namen)) st.namen = cleanNames(answer.namen);
        if (answer.vonVorn) {
          if (++resets > 2) throw problem('server');
          startOver(st, L.load(storage).db);
          st.epoche = answer.epoche;
          store(storage, st);
          return round(n + 1);
        }
        var db = L.load(storage).db;
        if (merge(db, st, answer, out)) {
          L.save(storage, db, { allowShrink: true });
          changed = true;
        }
        st.letzter = env.now();
        store(storage, st);
        if (n < 200 && (answer.mehr || out.more || outgoing(db, st).open)) return round(n + 1);
        return { ok: true, changed: changed, error: '' };
      });
    }
    return Promise.resolve().then(function () { return round(0); }).catch(function (e) {
      return { ok: false, changed: changed, error: e && e.code ? (e.code === 'quota' || e.code === 'verify' ? 'speicher' : e.code) : 'speicher' };
    });
  }

  // Prüft einen Code beim Server. Rückgabe { ok, write, family, names } oder { ok: false, error }.
  function check(env, code) {
    var c = normCode(code);
    if (!c) return Promise.resolve({ ok: false, error: 'code' });
    return call(env, 'GET', '/stand?ab=4102444800000', c).then(function (x) { return { ok: true, write: !!x.schreiben, family: String(x.familie || ''), names: cleanNames(x.namen) }; },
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
    normCode: normCode, showCode: showCode, readCode: readCode, keepTop: keepTop, cleanName: cleanName,
    blank: blank, load: load, store: store, part: part, rejoin: rejoin, note: note, outgoing: outgoing, merge: merge, lost: lost, records: records,
    sync: sync, check: check, read: read
  };

  root.StillenAbgleich = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
