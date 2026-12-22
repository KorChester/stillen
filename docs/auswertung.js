/* Stillen – Auswertungsseite. Zeigt nur an, ändert nie etwas.
   Mit Code (QR-Code „Nur ansehen“): holt die Einträge aus dem gemeinsamen Tagebuch.
   Ohne Code, aus der App heraus: zeigt, was auf diesem Handy steht. */
(function () {
  'use strict';

  var L = window.StillenLogic, G = window.StillenAbgleich;
  var BUILD = '1.3.9-0af00d40';   // setzt werkzeuge/version.mjs
  var RELOAD_KEY = 'stillen.neu-laden';
  var VIEW_KEY = 'stillen.ansehen.v1';
  var INSTEAD_KEY = 'stillen.ansehen.statt.v1';   // Code in der Adresse, für den ein neuerer eingetippt wurde
  var WET_GOAL = 6;           // Richtwert: etwa 6 nasse Windeln am Tag
  var EVERY = 30000;

  function $(id) { return document.getElementById(id); }
  if ($('load-note')) $('load-note').hidden = true;

  /* Nur starten, wenn alle Teile zur selben Fassung gehören (wie in app.js) */
  function sameBuild() {
    var css = getComputedStyle(document.documentElement);
    function v(name) { return css.getPropertyValue(name).replace(/["'\s]/g, ''); }
    return !!L && !!G && !!BUILD && L.BUILD === BUILD && G.BUILD === BUILD && v('--fassung') === BUILD && v('--fassung-auswertung') === BUILD &&
      document.documentElement.getAttribute('data-fassung') === BUILD;
  }
  if (!sameBuild()) {
    var tries = 2;
    try { tries = Number(sessionStorage.getItem(RELOAD_KEY) || 0); } catch (e) { tries = 2; }
    if (tries < 2) {
      try { sessionStorage.setItem(RELOAD_KEY, String(tries + 1)); location.reload(); return; } catch (e) { /* dann die Meldung */ }
    }
    $('error-bar').textContent = 'Die Seite wurde nicht vollständig geladen. Bitte schließen und gleich noch einmal öffnen.';
    $('error-bar').hidden = false;
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      try { sessionStorage.removeItem(RELOAD_KEY); } catch (e) { /* egal */ }
      location.reload();
    });
    return;
  }
  try { sessionStorage.removeItem(RELOAD_KEY); } catch (e) { /* egal */ }

  var storage = null;
  try { storage = window.localStorage; storage.getItem('x'); } catch (e) { storage = null; }
  var env = { storage: storage, fetch: window.fetch.bind(window), now: function () { return Date.now(); } };

  var inApp = window.parent !== window;   // in der App liegt diese Seite in einem Fenster über der App
  var code = '';              // Ansehen-Code (leer = Daten dieses Handys)
  var db = null, von = {};
  var days = 7, want = 7, loadedDays = 0;   // angezeigter, gewünschter und geladener Zeitraum
  var chosen = '';            // angetippter Tag
  var loadedAt = 0, shared = false, busy = false, again = false, problem = '';
  var visibleSince = Date.now();

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function clear(node) { node.textContent = ''; return node; }
  function hm(m) { return Math.floor(m / 60) + ':' + L.pad(m % 60); }
  function times(n) { return n + ' Mal'; }
  function wetText(n) { return n + (n === 1 ? ' nasse Windel' : ' nasse Windeln'); }

  /* ---------- Daten holen ---------- */

  function codeFromAddress() {
    var h = '';
    try { h = decodeURIComponent(location.hash.slice(1)); } catch (e) { h = ''; }
    return G.normCode(h.replace(/^.*=/, ''));
  }

  function saved(key) {
    try { return G.normCode(storage.getItem(key)); } catch (e) { return ''; }
  }

  // Welcher Code gilt? Ein Symbol auf dem Home-Bildschirm bringt für immer den alten mit: Wurde dafür schon einmal ein
  // neuer eingetippt, zählt der neue.
  function currentCode() {
    var c = codeFromAddress();
    return c && c === saved(INSTEAD_KEY) && saved(VIEW_KEY) || c;
  }

  function names(st) {
    var out = {};
    if (st) for (var id in st.stand) if (st.stand[id][2]) out[id] = st.stand[id][2];
    return out;
  }

  function markRange(n) {
    document.querySelectorAll('.range button').forEach(function (b) { b.setAttribute('aria-pressed', Number(b.getAttribute('data-days')) === n ? 'true' : 'false'); });
  }

  // Solange noch gar nichts da ist: sagen, dass geladen wird
  function waiting(on) {
    $('loading').hidden = !on || !$('ask').hidden;
    setText($('ask-go'), on ? 'Lädt …' : 'Ansehen');
  }

  function load() {
    if (!code) {
      var st = storage ? G.load(storage) : null;
      db = storage ? L.load(storage).db : L.emptyDb();
      von = names(st);
      shared = !!st;
      loadedAt = st ? st.letzter : Date.now();   // so weit reicht das gemeinsame Tagebuch auf diesem Handy
      days = want;
      render();
      return;
    }
    if (db) render();   // schon einmal die Zeiten auffrischen („vor 5 Min“), das Neue kommt gleich dazu
    waiting(!db && !problem);
    if (busy) { again = true; return; }
    busy = true;
    var span = want, asked = code;
    var d = new Date();
    // ein Tag mehr als angezeigt: für den Abstand und für Stillzeiten über Mitternacht
    var from = new Date(d.getFullYear(), d.getMonth(), d.getDate() - span - 1).getTime();
    G.read(env, asked, from).then(function (r) {
      var more = again || code !== asked;
      busy = false;
      again = false;
      if (code !== asked) { load(); return; }   // inzwischen einen anderen Code eingegeben
      waiting(false);
      if (r.ok) {
        db = r.db;
        von = r.von;
        loadedAt = Date.now();
        loadedDays = span;
        if (want <= span) days = want;
        problem = '';
        keepCode();
      } else if (r.error === 'code') {
        db = null;
        problem = '';
        try { if (saved(VIEW_KEY) === code) storage.removeItem(VIEW_KEY); } catch (e) { /* egal */ }
        ask('Dieser Code gilt nicht (mehr). Bitte nach dem aktuellen fragen.');
        return;
      } else {
        problem = r.error;
        if (want > loadedDays && db) { want = days; markRange(days); }   // mehr Tage gibt es erst mit Netz
      }
      render();
      if (more && r.ok) load();
    });
  }

  function keepCode() {
    try {
      storage.setItem(VIEW_KEY, code);
      var a = codeFromAddress();
      if (a && a !== code) storage.setItem(INSTEAD_KEY, a);
    } catch (e) { /* dann eben beim nächsten Mal wieder über den QR-Code */ }
  }

  function ask(message) {
    $('main').hidden = true;
    $('ask').hidden = false;
    $('error-bar').hidden = true;
    var note = $('ask-note');
    note.textContent = message || '';
    note.classList.toggle('error', !!message);
  }

  /* ---------- Anzeige ---------- */

  function key(art) { return el('i', 'key ' + (art === 'S' ? 'feed' : art === 'P' ? 'pre' : 'dia')); }

  function eventText(e) {
    if (e.art === 'S') return 'Gestillt ' + L.durShort(L.minutesBetween(e.at, e.end)) + (e.x.side ? ' · ' + L.sideText(e.x.side, false) : '');
    if (e.art === 'P') return 'Pre-Milch · ' + L.mlText(e.x.ml);
    return 'Windel · ' + L.kindText(e.x.kind);
  }
  function eventTime(e) { return L.clock(e.at) + (e.art === 'S' ? ' – ' + L.clock(e.end) : ''); }

  function renderNow(now) {
    var box = clear($('now'));
    function row(art, name, value, sub) {
      var r = el('div'), dt = el('dt'), dd = el('dd', '', value);
      dt.appendChild(key(art));
      dt.appendChild(document.createTextNode(name));
      if (sub) dd.appendChild(el('small', '', sub));
      r.appendChild(dt);
      r.appendChild(dd);
      box.appendChild(r);
    }
    // Nach einem Tag nennt schon die große Zeile die Uhrzeit, dann hier nicht noch einmal
    function clock(ts, then) { return L.minutesBetween(ts, now) < 24 * 60 ? L.clock(ts) + then : ''; }
    var e = db.entries[0], p = db.bottles[0], w = db.diapers[0], run = db.running;
    if (run && now - run.start < 12 * L.HOUR) row('S', 'Stillt gerade', 'seit ' + L.clock(run.start), run.side ? L.sideText(run.side, true) : '');
    else row('S', 'Gestillt', e ? L.lastText(e.start, now) : 'noch nicht', e ? (clock(e.start, ' – ') || 'bis ') + L.clock(e.end) + (e.side ? ' · ' + L.sideText(e.side, true) : '') : '');
    row('P', 'Pre-Milch', p ? L.lastText(p.time, now) : 'noch nicht', p ? clock(p.time, ' · ') + L.mlText(p.ml) : '');
    row('W', 'Windel', w ? L.lastText(w.time, now) : 'noch nicht', w ? clock(w.time, ' · ') + L.kindText(w.kind) : '');
  }

  function renderTiles(all) {
    var box = clear($('tiles')), t = all[0], y = all[1];
    function tile(art, label, value, unit, sub) {
      var n = el('div', 'tile'), l = el('div', 't-label'), v = el('div', 't-value', String(value));
      if (art) l.appendChild(key(art));
      l.appendChild(document.createTextNode(label));
      if (unit) v.appendChild(el('small', '', unit));
      n.appendChild(l);
      n.appendChild(v);
      if (sub) n.appendChild(el('div', 't-sub', sub));
      box.appendChild(n);
      return n;
    }
    tile('S', 'Gestillt', t.feeds, 'Mal', y ? 'gestern ' + y.feeds : '');
    tile('P', 'Pre-Milch', t.ml, 'ml', y ? 'gestern ' + y.ml + ' ml' : (t.bottles ? times(t.bottles) : ''));
    var wet = tile('W', 'Nasse Windeln', t.wet, t.wet > WET_GOAL ? 'Stück' : 'von etwa ' + WET_GOAL, '');
    var m = el('div', 'meter');
    m.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < WET_GOAL; i++) m.appendChild(el('i', i < t.wet ? 'on' : ''));
    wet.appendChild(m);
    if (y) wet.appendChild(el('div', 't-sub', 'gestern ' + y.wet));
    tile('W', 'Stuhl', t.stool, 'Mal', y ? 'gestern ' + y.stool : '');
  }

  function shortDay(d, i) {
    if (i === 0) return ['Heute', ''];
    var x = new Date(d.start);
    return [['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][x.getDay()], x.getDate() + '.' + (x.getMonth() + 1) + '.'];
  }

  function pct(min) { return (Math.max(0, Math.min(1440, min)) / 14.4).toFixed(3) + '%'; }

  function renderChart(all, now) {
    var box = clear($('chart'));
    var axis = el('div', 'axis'), ticks = el('div', 'ticks');
    axis.setAttribute('aria-hidden', 'true');
    axis.appendChild(el('span'));
    [0, 6, 12, 18, 24].forEach(function (h) {
      var s = el('span', '', h + (h === 24 ? ' Uhr' : ''));
      s.style.left = pct(h * 60);
      ticks.appendChild(s);
    });
    axis.appendChild(ticks);
    box.appendChild(axis);
    all.forEach(function (d, i) {
      var row = el('button', 'd-row'), name = shortDay(d, i), label = el('span', 'd-name', name[0]), lane = el('span', 'lane');
      row.type = 'button';
      row.setAttribute('data-key', d.key);
      row.setAttribute('aria-pressed', d.key === chosen ? 'true' : 'false');
      row.setAttribute('aria-label', d.label + ': ' + times(d.feeds) + ' gestillt, ' + d.ml + ' Milliliter Pre-Milch, ' + wetText(d.wet) + ', ' + d.stool + ' Mal Stuhl');
      if (name[1]) label.appendChild(el('small', '', name[1]));
      d.bars.forEach(function (b) {
        var m = el('i', 'm feed');
        m.style.left = pct(b.from);
        m.style.width = pct(b.to - b.from);
        lane.appendChild(m);
      });
      d.events.forEach(function (e) {
        if (e.art === 'S') return;
        var m = el('i', 'm ' + (e.art === 'P' ? 'pre' : 'dia'));
        m.style.left = pct(L.minuteOfDay(e.at));
        lane.appendChild(m);
      });
      if (i === 0) {
        var line = el('i', 'm now-line');
        line.style.left = pct(L.minuteOfDay(now));
        lane.appendChild(line);
      }
      row.appendChild(label);
      row.appendChild(lane);
      box.appendChild(row);
    });
  }

  function renderList(all) {
    var d = all.filter(function (x) { return x.key === chosen; })[0] || all[0];
    setText($('list-title'), d.label + ' im Einzelnen');
    var box = clear($('list'));
    if (!d.events.length) {
      box.appendChild(el('p', 'empty', d.bars.length ? 'Das Stillen über Mitternacht zählt zum Tag davor.' : 'Für diesen Tag ist nichts eingetragen.'));
      return;
    }
    var who = {};
    for (var id in von) if (von[id]) who[von[id]] = true;
    var several = Object.keys(who).length > 1;
    d.events.forEach(function (e) {
      var r = el('div', 'ev');
      r.appendChild(key(e.art));
      r.appendChild(el('span', 'e-time', eventTime(e)));
      r.appendChild(el('span', 'e-text', eventText(e)));
      r.appendChild(el('span', 'e-by', several && von[e.id] ? von[e.id] : ''));
      box.appendChild(r);
    });
  }

  function renderTable(all) {
    var box = clear($('table'));
    all.forEach(function (d, i) {
      var tr = el('tr'), th = el('th', '', i < 2 ? d.label : shortDay(d, i).join(' '));
      th.scope = 'row';
      tr.appendChild(th);
      [d.feeds, d.gap === null ? '–' : hm(d.gap), d.ml || '–', d.wet, d.stool].forEach(function (v) { tr.appendChild(el('td', '', String(v))); });
      box.appendChild(tr);
    });
    var m = L.dayMean(all);
    $('mean').hidden = !m;
    if (m) setText($('mean'), 'Im Schnitt pro Tag: ' + times(m.feeds) + ' gestillt, ' + (m.ml ? m.ml + ' ml Pre, ' : '') + wetText(m.wet) + '.');
  }

  function render() {
    var now = Date.now();
    var bar = $('error-bar');
    var old = !!db && now - loadedAt > 3 * 60000;
    // Aus der App heraus gleicht die App ab. Beim Öffnen kurz Zeit lassen, bevor hier „ohne Verbindung“ steht.
    var cut = code ? !!problem && (!db || old) : shared && old && now - visibleSince > 20000;
    if (cut) {
      bar.textContent = !db ? 'Keine Verbindung. Sobald das Internet wieder da ist, erscheint hier die Auswertung.'
        : loadedAt ? 'Gerade ohne Verbindung. Stand: ' + L.whenText(loadedAt, now) + '.' : 'Noch nicht mit den anderen abgeglichen.';
      bar.hidden = false;
    } else bar.hidden = true;
    if (!db) return;
    $('ask').hidden = true;
    $('main').hidden = false;
    var all = L.dayStats(db, now, days);
    if (!all.some(function (d) { return d.key === chosen; })) chosen = all[0].key;
    renderNow(now);
    renderTiles(all);
    renderChart(all, now);
    renderList(all);
    renderTable(all);
    setText($('foot'), !loadedAt ? '' : 'Stand ' + (L.dateValue(loadedAt) === L.dateValue(now) ? L.clock(loadedAt) : L.whenText(loadedAt, now)) + (code ? ' · aktualisiert sich von selbst' : ''));
  }

  /* ---------- Bedienung ---------- */

  function choose(k) {
    chosen = k;
    $('chart').querySelectorAll('.d-row').forEach(function (r) { r.setAttribute('aria-pressed', r.getAttribute('data-key') === k ? 'true' : 'false'); });
    renderList(L.dayStats(db, Date.now(), days));
  }

  // Holt die Liste so weit hoch, dass Einträge zu sehen sind. Passt der angetippte Tag noch mit aufs Bild, bleibt er stehen,
  // sonst rückt die Überschrift (mit dem Tag darin) nach oben.
  function showList(row) {
    var title = $('list-title'), top = title.getBoundingClientRect().top, edge = parseFloat(getComputedStyle(title).scrollMarginTop) || 16;
    var most = window.innerHeight * 0.6;
    var want = top - row.getBoundingClientRect().top + edge <= most ? most : edge;
    if (top <= want) return;
    var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollBy({ top: top - want, behavior: calm ? 'auto' : 'smooth' });
  }

  // Mit der Maus: der Eintrag, der dem Zeiger am nächsten ist
  function onHover(ev) {
    var tip = $('tip');
    if (ev.pointerType !== 'mouse') return;
    var lane = ev.target.closest && ev.target.closest('.d-row') ? ev.target.closest('.d-row').querySelector('.lane') : null;
    if (!lane || !db) { tip.hidden = true; return; }
    var k = lane.parentNode.getAttribute('data-key'), box = lane.getBoundingClientRect();
    var min = (ev.clientX - box.left) / box.width * 1440, y = ev.clientY - box.top, art = y < 18 ? 'S' : y < 34 ? 'P' : 'W';
    var d = L.dayStats(db, Date.now(), days).filter(function (x) { return x.key === k; })[0];
    var best = null, dist = 30;   // höchstens 30 Minuten daneben
    if (d) d.events.forEach(function (e) {
      if (e.art !== art) return;
      var a = L.minuteOfDay(e.at), b = e.art === 'S' && L.dateValue(e.end) === k ? L.minuteOfDay(e.end) : a;
      var x = min < a ? a - min : min > b ? min - b : 0;
      if (x < dist) { dist = x; best = e; }
    });
    if (!best) { tip.hidden = true; return; }
    clear(tip).appendChild(el('b', '', eventTime(best)));
    tip.appendChild(document.createTextNode(eventText(best)));
    tip.hidden = false;
    tip.style.left = Math.max(8, Math.min(window.innerWidth - tip.offsetWidth - 8, ev.clientX + 12)) + 'px';
    tip.style.top = Math.max(8, ev.clientY - tip.offsetHeight - 12) + 'px';
  }

  $('chart').addEventListener('click', function (ev) {
    var r = ev.target.closest('.d-row');
    if (!r) return;
    choose(r.getAttribute('data-key'));
    showList(r);
  });
  $('chart').addEventListener('pointermove', onHover);
  $('chart').addEventListener('pointerleave', function () { $('tip').hidden = true; });
  document.querySelectorAll('.range button').forEach(function (b) {
    b.addEventListener('click', function () {
      want = Number(b.getAttribute('data-days'));
      markRange(want);
      if (code && want <= loadedDays) { days = want; render(); }   // sonst bleibt die alte Ansicht, bis die Tage da sind
      load();
    });
  });
  // Mit dem Finger: Ist der Code vollständig, geht die Tastatur zu, sie verdeckt sonst „Ansehen“
  var touched = false;
  $('ask-code').addEventListener('touchstart', function () { touched = true; }, { passive: true });
  $('ask-code').addEventListener('input', function () { if (G.readCode($('ask-code')) && touched) $('ask-code').blur(); });
  $('ask').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var c = G.readCode($('ask-code'));
    if (!c) { ask('Der Code hat 16 Zeichen, zum Beispiel ABCD-1234-EFGH-5678.'); return; }
    code = c;
    problem = '';
    $('ask-note').textContent = '';
    $('error-bar').hidden = true;
    load();
  });
  // Steht hier „Code eingeben“, wartet die Seite auf die Eingabe – außer es fehlt nur die Verbindung
  function wake() { if (!document.hidden && ($('ask').hidden || problem)) load(); }
  // Bei offener Seite einen anderen Link angetippt: Dann ändert sich nur die Adresse. Das Bisherige gleich ausblenden,
  // sonst stünde ohne Netz weiter das andere Tagebuch da.
  window.addEventListener('hashchange', function () {
    var c = currentCode();
    if (!c || c === code) return;
    code = c;
    db = null;
    loadedDays = 0;
    problem = '';
    $('main').hidden = true;
    $('back').hidden = true;
    $('error-bar').hidden = true;
    load();
  });
  G.keepTop();
  document.addEventListener('visibilitychange', function () { visibleSince = Date.now(); wake(); });
  window.addEventListener('online', wake);
  window.addEventListener('storage', function () { if (!code) wake(); });
  setInterval(wake, EVERY);

  document.documentElement.classList.toggle('in-app', inApp);
  code = inApp ? '' : currentCode();
  var here = storage ? L.load(storage).db : L.emptyDb();
  var local = inApp || here.entries.length + here.diapers.length + here.bottles.length > 0 || !!here.running || (storage && !!G.load(storage));
  if (!code && !local) code = saved(VIEW_KEY);
  $('back').hidden = !!code || !local;
  if (!code && !local) ask(''); else load();

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
