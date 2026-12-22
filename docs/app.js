/* Stillen – Oberfläche */
(function () {
  'use strict';

  var L = window.StillenLogic, G = window.StillenAbgleich, Q = window.StillenQR, A = window.StillenAnleitung;
  var VERSION = '1.3.9';
  var BUILD = '1.3.9-0af00d40';   // setzt werkzeuge/version.mjs, gleich in index.html, app.css und logic.js
  var DAYS_STEP = 7;
  var RELOAD_KEY = 'stillen.neu-laden';

  function $(id) { return document.getElementById(id); }

  // Das Programm läuft: der Hinweis „Die App lädt gerade nicht“ wird nicht gebraucht.
  if ($('load-note')) $('load-note').hidden = true;

  // Passen Seite, Aussehen und beide Programmteile zur selben Fassung?
  // Wenn nicht (halb geladen, Update mitten im Laden), bis zu zweimal neu laden statt mit einer Mischung zu arbeiten.
  function sameBuild() {
    var css = '';
    try { css = getComputedStyle(document.documentElement).getPropertyValue('--fassung').replace(/["'\s]/g, ''); } catch (e) { css = ''; }
    return !!L && !!G && !!Q && !!A && !!BUILD && L.BUILD === BUILD && G.BUILD === BUILD && Q.BUILD === BUILD && A.BUILD === BUILD && css === BUILD &&
      document.documentElement.getAttribute('data-fassung') === BUILD;
  }

  if (!sameBuild()) {
    var tries = 2;
    try { tries = Number(window.sessionStorage.getItem(RELOAD_KEY) || 0); } catch (e) { tries = 2; }
    if (tries < 2) {
      try {
        window.sessionStorage.setItem(RELOAD_KEY, String(tries + 1));
        window.location.reload();
        return;
      } catch (e) { /* dann eben die Meldung */ }
    }
    var missing = $('error-bar');
    if (missing) {
      missing.textContent = 'Die App wurde nicht vollständig geladen. Bitte schließen und gleich noch einmal öffnen. Die Einträge bleiben erhalten.';
      missing.hidden = false;
    }
    // Kommt die App das nächste Mal nach vorn (oder tippt jemand auf die Meldung), von selbst neu versuchen
    var retry = function () {
      if (document.hidden) return;
      try { window.sessionStorage.removeItem(RELOAD_KEY); } catch (e) { /* egal */ }
      window.location.reload();
    };
    document.addEventListener('visibilitychange', retry);
    if (missing) missing.addEventListener('click', retry);
    return;
  }
  try { window.sessionStorage.removeItem(RELOAD_KEY); } catch (e) { /* egal */ }

  // Einladung (mitmachen.html#CODE): Am iPhone läuft die App gleich auf dieser Seite, damit das Symbol den Code behält.
  // Überall sonst geht es zur normalen Adresse weiter.
  var onInvitePage = /\/mitmachen\.html$/.test(location.pathname);
  if (onInvitePage && !isIOS()) {
    location.replace('./' + (location.hash.length > 1 ? '#mitmachen=' + location.hash.slice(1) : ''));
    return;
  }

  var store = null;
  var db = L.emptyDb();
  var daysShown = DAYS_STEP;
  var lastDayKey = '';
  var toastTimer = 0;
  var toastUndo = null;
  var toastUntil = 0;     // Uhrzeit, ab der sie nicht mehr gilt (falls das Handy zwischendurch schlief)
  var edit = null;   // offenes Fenster „Eintrag ändern / Nachtragen / Beginn ändern“
  var dia = null;    // offenes Fenster „Wickeln / Windel ändern“
  var bot = null;    // offenes Fenster „Pre-Milch / Pre-Milch ändern“

  // Tipp-Schutz gegen Doppeltipps. Gemessen mit einer Uhr, die nie zurückspringt (auch wenn jemand die Uhrzeit verstellt).
  // Öffnet oder schließt ein Tipp ein Fenster (oder rutscht die Liste), liegt unter dem Finger plötzlich etwas
  // anderes. Deshalb zählt ein zweiter Tipp auf fast dieselbe Stelle kurz nicht. Ein Tipp an einer anderen Stelle
  // ist Absicht und zählt sofort.
  var guardUntil = 0;                      // Hauptknopf: kurz nach Start/Stopp kein zweiter Tipp
  var lastTap = { x: -9999, y: -9999, known: true };   // wo zuletzt getippt wurde
  var spot = null;                         // geschützte Stelle: { x, y, until }
  var SPOT = 32;                           // Umkreis in Pixeln (gut eine Fingerkuppe)
  var SPOT_MS = 600;

  function ticks() {
    return window.performance && performance.now ? performance.now() : Date.now();
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function show(el, on) {
    if (el && el.hidden === !!on) el.hidden = !on;
  }

  function setPressed(el, on) {
    var v = on ? 'true' : 'false';
    if (el.getAttribute('aria-pressed') !== v) el.setAttribute('aria-pressed', v);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // Die Stelle des letzten Tipps kurz schützen (nach allem, was unter dem Finger etwas anderes erscheinen lässt)
  function guardSpot() {
    var now = ticks();
    spot = { x: lastTap.x, y: lastTap.y, known: lastTap.known, until: now + SPOT_MS, max: now + 2 * SPOT_MS };
  }

  // false, wenn derselbe Knopf gerade eben schon getippt wurde (Doppeltipp)
  function fresh(node) {
    var now = ticks();
    if (node._tapAt !== undefined && now - node._tapAt < 350) return false;
    node._tapAt = now;
    return true;
  }

  var lastTouchAt = -1e9;   // letzte Berührung (für das Zurückrollen nach der Tastatur)

  /* ---------- Speicher ---------- */

  function getStore() {
    try {
      var s = window.localStorage;
      s.getItem(L.KEY);
      return s;
    } catch (e) {
      return null;
    }
  }

  function errorText(e) {
    var c = e && e.code;
    if (c === 'shrink') return 'Schutz ausgelöst: Dabei wären Einträge verschwunden. Es wurde nichts geändert.';
    if (c === 'too-new') return 'Es gibt eine neuere Version. Bitte die App ganz schließen und neu öffnen.';
    if (c === 'quota') return 'Der Speicher ist voll. Bitte auf dem iPhone etwas Platz schaffen.';
    return 'Konnte nicht speichern. Bitte noch einmal versuchen.';
  }

  function showError(text) {
    setText($('error-bar'), text);
    show($('error-bar'), true);
  }

  function clearError() { show($('error-bar'), false); }

  // Jede Änderung: frisch lesen, ändern, sichern, neu zeichnen.
  // Rückgabe: Ergebnis von fn; false = nichts geändert; undefined = Fehler.
  function mutate(fn, opts) {
    if (!store) {
      showError('Speichern ist auf diesem Gerät gerade nicht möglich.');
      return undefined;
    }
    var before = L.load(store).db;
    var next = L.load(store).db;
    var result = fn(next);
    if (!result) {
      db = L.load(store).db;
      renderAll();
      return false;
    }
    var noted = store.getItem(G.KEY);
    try {
      remember(before, next);
      L.save(store, next, opts);
    } catch (e) {
      try { if (noted !== null) store.setItem(G.KEY, noted); } catch (e2) { /* eine Notiz ohne Änderung gilt ohnehin nicht */ }
      showError(errorText(e));
      db = L.load(store).db;
      renderAll();
      return undefined;
    }
    db = next;
    syncSoon(200);
    clearError();
    renderAll();
    askPersist();
    return result;
  }

  function refresh() {
    if (toastUntil && Date.now() >= toastUntil) hideToast();   // war das Handy zwischendurch gesperrt, gilt „Rückgängig“ nicht mehr
    var ran = db.running && L.runId(db.running);
    if (store) db = L.load(store).db;
    // Hat gerade ein anderes Handy gestartet oder beendet, wechselt der große Knopf (oder die Uhr darüber) womöglich unter
    // dem Finger: Der Tipp galt noch dem alten Stand und darf die Uhr der anderen nicht beenden oder verwerfen.
    if (ran !== (db.running && L.runId(db.running))) {
      guardUntil = Math.max(guardUntil, ticks() + 800);
      disarm($('btn-discard'), 'Verwerfen');
    }
    renderAll();
    if (hasData()) askPersist();
  }

  function hasData() {
    return db.entries.length + db.diapers.length + db.bottles.length > 0;
  }

  // Bittet das Gerät, den Speicher dauerhaft zu schützen. iOS sagt beim ersten Mal oft noch nein,
  // deshalb in der Home-Bildschirm-App ab und zu wieder fragen.
  var persistOk = false, persistTries = 0, persistAt = -1e9;
  function askPersist() {
    if (persistOk) return;
    var now = ticks();
    if (persistTries >= (isStandalone() ? 30 : 1) || now - persistAt < 20000) return;
    persistAt = now;
    persistTries++;
    try {
      if (navigator.storage && navigator.storage.persist && navigator.storage.persisted) {
        navigator.storage.persisted().then(function (p) {
          if (p) { persistOk = true; return null; }
          return navigator.storage.persist().then(function (granted) { if (granted) persistOk = true; });
        }).catch(function () {});
      }
    } catch (e) { /* nicht schlimm */ }
  }

  /* ---------- Anzeige ---------- */

  function renderAll() {
    var now = Date.now();
    renderHero(now);
    renderLastCard(now);
    renderList(now);
    renderFamily();
  }

  function renderHero(now) {
    var r = db.running;
    var hero = $('hero');
    show($('idle'), !r);
    show($('running'), !!r);
    hero.classList.toggle('is-running', !!r);
    show($('ic-play'), !r);
    show($('ic-stop'), !!r);
    // „ starten“ steht in einem eigenen Stück: Auf sehr schmalen Handys blendet das Aussehen es aus.
    setText($('btn-main-word'), r ? 'Fertig' : 'Stillen');
    setText($('btn-main-extra'), r ? '' : ' starten');

    if (r) {
      hero.classList.remove('is-empty');
      setText($('run-since'), L.clock(r.start));
      setText($('timer'), L.timerText(now - r.start));
      setPressed($('side-L'), r.side.indexOf('L') >= 0);
      setPressed($('side-R'), r.side.indexOf('R') >= 0);
      var last = db.entries[0];
      var gap = '';
      if (last && last.start <= r.start) {
        gap = L.durText(L.minutesBetween(last.start, r.start)) + ' nach dem letzten Anlegen';
      }
      setText($('run-gap'), gap);
      show($('run-gap'), !!gap);
      show($('run-long'), now - r.start > L.LONG);
      return;
    }

    var info = L.heroInfo(db, now);
    hero.classList.toggle('is-empty', !info);
    if (!info) {
      var onlyOther = db.diapers.length + db.bottles.length > 0;
      setText($('idle-label'), onlyOther ? 'Stillen' : 'Willkommen');
      setText($('idle-big'), onlyOther ? 'Noch kein Eintrag' : 'Noch keine Einträge');
      setText($('idle-detail'), 'Tippe unten auf „Stillen starten“, sobald du anlegst.');
      show($('idle-next'), false);
      return;
    }
    var e = info.last;
    setText($('idle-label'), 'Seit dem letzten Anlegen');
    setText($('idle-big'), L.sinceText(info.since));
    var day = L.dayLabel(e.start, now);   // „Heute 14:05“, aber „Di, 22. Dez., 14:05“
    var detail = day + (/\d/.test(day) ? ', ' : ' ') + L.clock(e.start) + ' – ' + L.clock(e.end) +
      ' · ' + L.durText(L.minutesBetween(e.start, e.end));
    if (e.side) detail += ' · ' + L.sideText(e.side, true).replace(' ', '\u00a0');   // „Beide Seiten“ bleibt beisammen
    setText($('idle-detail'), detail);
    if (info.next) {
      setText($('idle-next'), info.overdue ? 'Fällig seit etwa ' + L.clock(info.next) : 'Nächstes etwa um ' + L.clock(info.next));
    }
    show($('idle-next'), !!info.next);
  }

  // Kleine Karte unter der großen Anzeige: letzte Pre-Milch und letzte Windel (jeweils nur, wenn es eine gibt)
  function renderLastCard(now) {
    var bottle = db.bottles.length ? db.bottles[0] : null;
    var diaper = db.diapers.length ? db.diapers[0] : null;
    show($('bottle-card'), !!bottle);
    if (bottle) setText($('bottle-last'), L.lastText(bottle.time, now) + ' · ' + L.mlText(bottle.ml));
    show($('diaper-card'), !!diaper);
    if (diaper) setText($('diaper-last'), L.lastText(diaper.time, now) + ' · ' + L.kindText(diaper.kind));
    show($('last-card'), !!(bottle || diaper));
  }

  function renderList(now) {
    lastDayKey = L.dateValue(now);
    var res = L.groupDays(db.entries, db.diapers, now, daysShown, db.bottles);
    var frag = document.createDocumentFragment();

    if (!res.groups.length) {
      frag.appendChild(el('p', 'list-empty', 'Hier erscheinen die Einträge. Frühere Zeiten kannst du über „Nachtragen“ eintragen.'));
    } else {
      var anyRows = res.groups.some(function (g) { return g.rows.length > 0; });
      if (anyRows) {
        var cols = el('div', 'cols');
        cols.setAttribute('aria-hidden', 'true');
        cols.appendChild(el('span', '', 'Zeit'));
        cols.appendChild(el('span', '', 'Dauer'));
        cols.appendChild(el('span', '', 'Seite'));
        cols.appendChild(el('span', '', 'Abstand'));
        frag.appendChild(cols);
      }

      res.groups.forEach(function (g) {
        var day = el('section', 'day');
        var head = el('div', 'day-head');
        head.appendChild(el('h3', 'day-title', g.label));
        head.appendChild(el('span', 'day-count', g.rows.length ? g.rows.length + ' Mal gestillt' : ''));
        day.appendChild(head);
        var card = el('div', 'day-rows');

        g.rows.forEach(function (r) {
          var e = r.entry;
          var mins = L.minutesBetween(e.start, e.end);
          var b = el('button', 'row');
          b.type = 'button';
          b.setAttribute('data-id', e.id);
          b.setAttribute('aria-label', L.clock(e.start) + ' bis ' + L.clock(e.end) + ', ' + L.durText(mins) +
            (e.side ? ', ' + L.sideText(e.side, true) : '') +
            (r.gap !== null ? ', Abstand ' + L.durText(r.gap) : '') + '. Zum Ändern tippen.');
          b.appendChild(el('span', 'c-time', L.clock(e.start) + ' – ' + L.clock(e.end)));
          b.appendChild(el('span', 'c-dur', L.durShort(mins)));
          b.appendChild(el('span', 'c-side', L.sideText(e.side, false)));
          b.appendChild(el('span', 'c-gap', L.gapText(r.gap)));
          card.appendChild(b);
        });

        if (g.bottles.length) {
          var pre = el('div', 'day-diapers');
          pre.appendChild(el('p', 'dd-summary', L.bottleSummary(g.bottles.length, g.ml)));
          var preChips = el('div', 'dd-chips');
          g.bottles.forEach(function (x) {
            var c = el('button', 'dchip', L.clock(x.time) + ' ' + L.mlText(x.ml));
            c.type = 'button';
            c.setAttribute('data-bottle', x.id);
            c.setAttribute('aria-label', 'Pre-Milch um ' + L.clock(x.time) + ', ' + L.mlText(x.ml) + '. Zum Ändern tippen.');
            preChips.appendChild(c);
          });
          pre.appendChild(preChips);
          card.appendChild(pre);
        }

        if (g.diapers.length) {
          var box = el('div', 'day-diapers');
          box.appendChild(el('p', 'dd-summary', L.diaperSummary(g.diapers.length, g.wet, g.stool)));
          var chips = el('div', 'dd-chips');
          g.diapers.forEach(function (d) {
            var c = el('button', 'dchip', L.clock(d.time) + ' ' + L.kindText(d.kind));
            c.type = 'button';
            c.setAttribute('data-diaper', d.id);
            c.setAttribute('aria-label', 'Windel um ' + L.clock(d.time) + ', ' + L.kindText(d.kind) + '. Zum Ändern tippen.');
            chips.appendChild(c);
          });
          box.appendChild(chips);
          card.appendChild(box);
        }

        day.appendChild(card);
        frag.appendChild(day);
      });
    }

    var list = $('list');
    list.textContent = '';
    list.appendChild(frag);
    show($('btn-more'), res.more);
    show($('backup-line'), hasData() && !fam);
    setText($('backup-when'), 'Zuletzt gesichert: ' + L.backupText(db.lastBackup, now) + ' ·');
  }

  function tick() {
    var now = Date.now();
    if (toastUntil && now >= toastUntil) hideToast();
    if (L.dateValue(now) !== lastDayKey) renderList(now);
    renderHero(now);
    renderLastCard(now);
    syncDiaperClock(now);
    syncBottleClock(now);
  }

  /* ---------- Kurzmeldung mit „Rückgängig“ ---------- */

  function toast(text, undo) {
    var ms = undo ? 6000 : 3500;
    clearTimeout(toastTimer);
    toastUndo = undo || null;
    toastUntil = Date.now() + ms;
    if (undo) guardSpot();   // erschiene „Rückgängig“ doch einmal unter dem Finger: der zweite Tipp nimmt nichts zurück
    setText($('toast-text'), text);
    show($('toast-undo'), !!undo);
    show($('toast'), true);
    toastTimer = setTimeout(hideToast, ms);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastUndo = null;
    toastUntil = 0;
    show($('toast'), false);
  }

  // Damit ein zweiter Tipp das eben Gespeicherte nicht gleich wieder zurücknimmt, sitzt die Meldung oben –
  // weit weg von „Speichern“ und „Beides“ (und die Stelle des letzten Tipps ist kurz geschützt, siehe tapShield).
  function onUndo() {
    var fn = toastUndo;
    hideToast();
    guardSpot();   // ein zweiter Tipp trifft nicht, was unter der Meldung liegt
    var done = fn && fn();
    if (done) toast('Zurückgenommen');
    else if (done === false) toast('Geht nicht mehr – inzwischen woanders geändert.');
  }

  // Gefährliche Knöpfe brauchen zwei Tipps (der zweite frühestens nach 0,6 s – schnelles Mehrfachtippen zählt nicht).
  function twoTap(btn, label, armedLabel, action) {
    var now = ticks();
    if (btn._armedAt !== undefined) {
      if (now - btn._armedAt < 600) return;
      disarm(btn, label);
      action();
      return;
    }
    btn._armedAt = now;
    btn.textContent = armedLabel;
    btn.classList.add('armed');
    clearTimeout(btn._disarm);
    btn._disarm = setTimeout(function () { disarm(btn, label); }, 6000);   // genug Zeit zum Lesen, auch für Oma und Opa
  }

  function disarm(btn, label) {
    clearTimeout(btn._disarm);
    btn._armedAt = undefined;
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.remove('armed');
  }

  /* ---------- Starten und Stoppen ---------- */

  function guard() {
    var now = ticks();
    if (now < guardUntil) return false;
    guardUntil = now + 800;
    return true;
  }

  function onMain() {
    if (!guard()) return;
    hideToast();
    disarm($('btn-discard'), 'Verwerfen');
    if (db.running) stopFeeding(); else startFeeding();
  }

  // Läuft noch die Uhr, die hier zu sehen ist? Der Abgleich kann gerade eine andere gebracht haben.
  function sameTimer(d) { return !!d.running && !!db.running && L.runId(d.running) === L.runId(db.running); }

  function startFeeding() {
    var now = Date.now();
    if (!mutate(function (d) { return L.startRunning(d, now); })) return;
    // Weit unten im Verlauf getippt? Die Uhr und „Links / Rechts“ stehen oben
    var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
  }

  function stopFeeding() {
    var now = Date.now();
    var before = null;
    var entry = mutate(function (d) {
      if (!sameTimer(d)) return false;
      before = d.running;
      return L.stopRunning(d, now);
    });
    if (!entry) return;
    function saved() {
      // War ein anderes Handy mit dem Beenden schneller, gilt dessen Eintrag
      var cur = L.getEntry(db, entry.id);
      if (!unchanged(cur, entry)) { toast(elsewhere(cur)); return; }
      toast('Gespeichert · ' + L.durText(L.minutesBetween(entry.start, entry.end)), function () {
        return mutate(function (d) {
          if (d.running || !unchanged(L.getEntry(d, entry.id), entry)) return false;
          L.deleteEntry(d, entry.id);
          return L.restoreRunning(d, before);
        });
      });
    }
    if (entry.end - entry.start > L.LONG) {
      openEdit('entry', entry.id, 'long');
      if (edit) edit.unchanged = saved;   // Fenster ohne Änderung geschlossen: zeigen, was jetzt gespeichert ist
    } else saved();
  }

  function onDiscard() {
    twoTap($('btn-discard'), 'Verwerfen', 'Wirklich verwerfen?', function () {
      var removed = null;
      var ok = mutate(function (d) { removed = sameTimer(d) ? L.discardRunning(d) : null; return !!removed; });
      if (ok && removed) {
        toast('Verworfen', function () {
          return mutate(function (d) { return L.restoreRunning(d, removed); });
        });
      }
    });
  }

  function onSide(which, node) {
    if (!fresh(node)) return;
    mutate(function (d) { return sameTimer(d) && L.toggleRunningSide(d, which); });
  }

  /* ---------- Fenster ---------- */

  var pageY = null;   // wo die Seite stand, als das Fenster aufging

  function openDialog(dlg) {
    if (dlg.open) return;
    dlg._used = false;
    pageY = window.scrollY;
    try {
      dlg.showModal();
    } catch (e) {
      dlg.setAttribute('open', '');
    }
    guardSpot();
    document.documentElement.classList.add('modal-open');
  }

  function closeDialog(dlg) {
    if (dlg.open) {
      try { dlg.close(); } catch (e) { dlg.removeAttribute('open'); }
    }
    afterDialogClosed();
  }

  function afterDialogClosed() {
    guardSpot();
    if (document.querySelector('dialog[open]')) return;
    document.documentElement.classList.remove('modal-open');
    // Die Tastatur schiebt auf dem iPhone die Seite hinter dem Fenster hoch: danach wieder dorthin, wo sie war.
    var y = pageY;
    pageY = null;
    if (y === null || Math.abs(window.scrollY - y) < 2) return;
    window.scrollTo(0, y);
    setTimeout(function () {   // noch einmal, wenn die Tastatur ganz weg ist – außer sie ist schon weitergerollt oder ein Fenster ist offen
      if (pageY === null && Math.abs(window.scrollY - y) > 2 && ticks() - lastTouchAt > 350) window.scrollTo(0, y);
    }, 350);
  }

  // Ein Tipp neben das Fenster schließt es. Ist darin schon etwas eingetippt oder gewählt, schließt er nur die Tastatur –
  // sonst wäre es weg, ohne dass jemand „Abbrechen“ getippt hat.
  function closeOnBackdrop(ev) {
    var dlg = ev.currentTarget;
    if (ev.target !== dlg) { onUse(ev); return; }
    if (!dlg._used || !dlg.querySelector('form')) { closeDialog(dlg); return; }
    if (document.activeElement) document.activeElement.blur();
  }

  // Hier wurde etwas eingetippt oder ausgewählt („Löschen“ zählt nicht dazu)
  function onUse(ev) {
    var t = ev.target, dlg = t && t.closest && t.closest('dialog');
    if (dlg && (ev.type !== 'click' || t.closest('button:not(.danger)'))) dlg._used = true;
  }

  // Doppeltipps abfangen: Der zweite Tipp träfe sonst das, was nach dem Öffnen oder Schließen
  // eines Fensters plötzlich unter dem Finger liegt (zum Beispiel „Stillen starten“).
  // Läuft vor allen anderen Tipp-Empfängern. Ein Tipp auf die geschützte Stelle zählt nicht und verlängert
  // den Schutz ein wenig (höchstens auf das Doppelte), damit auch drei schnelle Tipps nichts auslösen.
  function tapShield(ev) {
    if (!ev.isTrusted) return;
    var now = ticks();
    var x = ev.clientX, y = ev.clientY;
    var known = typeof x === 'number' && typeof y === 'number' && isFinite(x) && isFinite(y);
    // Fehlt die Stelle einmal (kein Fingertipp), gilt vorsichtshalber jede Stelle als dieselbe.
    var same = spot && (!known || !spot.known || (Math.abs(x - spot.x) <= SPOT && Math.abs(y - spot.y) <= SPOT));
    if (spot && now < spot.until && same) {
      spot.until = Math.min(now + SPOT_MS, spot.max);
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    lastTap = { x: x, y: y, known: known };
  }

  /* ---------- Eintrag ändern / nachtragen ---------- */

  function setField(input, value) {
    // defaultValue: Das iOS-„Zurücksetzen“ springt dann auf die alte Zeit statt auf leer
    input.defaultValue = value;
    input.value = value;
  }

  function openEdit(mode, id, reason) {
    hideToast();
    var now = Date.now();
    var start, end, side, entry = null;
    if (mode === 'entry') {
      entry = L.getEntry(db, id);
      if (!entry) { refresh(); return; }
      start = entry.start; end = entry.end; side = entry.side;
    } else if (mode === 'running') {
      if (!db.running) return;
      start = db.running.start; end = null; side = db.running.side;
    } else {
      end = now;
      start = now - 20 * L.MIN;
      side = '';
    }
    edit = {
      mode: mode,
      id: entry ? entry.id : null,
      side: side,
      original: mode === 'new' ? null : { start: start, end: end },
      before: entry ? { id: entry.id, start: entry.start, end: entry.end, side: entry.side } : null,
      touched: false,
      endTouched: false,
      dateTouched: false   // erst wenn das Datum von Hand gewählt wurde, gilt es wörtlich
    };

    setText($('edit-title'), mode === 'new' ? 'Stillen nachtragen' : mode === 'running' ? 'Beginn ändern' : 'Eintrag ändern');
    setField($('edit-date'), L.dateValue(start));
    $('edit-date').max = L.dateValue(now);
    setField($('edit-start'), L.clock(start));
    setField($('edit-end'), end !== null ? L.clock(end) : '');
    show($('edit-end-field'), mode !== 'running');
    show($('edit-side-row'), mode !== 'running');
    $('edit-times').classList.toggle('single', mode === 'running');
    renderEditSide();
    show($('edit-delete'), mode === 'entry');
    showAuthor($('edit-by'), mode === 'entry' ? id : null);
    disarm($('edit-delete'), 'Eintrag löschen');
    var hint = '';
    if (reason === 'long') {
      hint = 'Das waren ' + L.durText(L.minutesBetween(start, end)) +
        '. Falls du vergessen hast zu stoppen: Ende korrigieren und speichern.';
    }
    setText($('edit-hint'), hint);
    show($('edit-hint'), !!hint);
    setText($('edit-cancel'), hint ? 'So lassen' : 'Abbrechen');   // die lange Zeit ist schon gespeichert
    updateEditPreview();
    openDialog($('dlg-edit'));
  }

  function renderEditSide() {
    if (!edit) return;
    setPressed($('edit-side-L'), edit.side.indexOf('L') >= 0);
    setPressed($('edit-side-R'), edit.side.indexOf('R') >= 0);
  }

  function readForm() {
    return {
      date: $('edit-date').value,
      start: $('edit-start').value,
      end: edit && edit.mode === 'running' ? null : $('edit-end').value,
      dateFixed: !!(edit && edit.dateTouched)
    };
  }

  // Liest das Formular. Solange das Datum nicht von Hand gewählt wurde, zeigt das Datumsfeld den Tag,
  // den die App für die Uhrzeit gefunden hat (zum Beispiel heute statt gestern kurz nach Mitternacht).
  function resolveEdit(now) {
    var r = L.buildTimes(readForm(), edit.original, now);
    if (!r.error && !edit.dateTouched && $('edit-date').value !== r.date) setField($('edit-date'), r.date);
    return r;
  }

  function setNote(id, text, isError) {
    var p = $(id);
    setText(p, text);
    p.classList.toggle('error', !!isError);
  }

  function updateEditPreview() {
    if (!edit) return;
    var now = Date.now();
    var r = resolveEdit(now);
    if (r.error) {
      var next = edit.mode === 'new' && r.needsEnd && !edit.endTouched;   // Beginn liegt länger zurück, das Ende steht noch auf jetzt
      setNote('edit-preview', next ? 'Jetzt noch das Ende einstellen.' : edit.touched ? r.error : '', !next);
      return;
    }
    if (edit.mode === 'running') {
      var m = L.minutesBetween(r.start, now);
      setNote('edit-preview', m < 1 ? 'Läuft dann ab jetzt' : 'Läuft dann seit ' + L.durText(m), false);
      return;
    }
    setNote('edit-preview', L.dayLabel(r.start, now) + ' · Dauer: ' + L.durText(L.minutesBetween(r.start, r.end)) +
      (r.nextDay ? ' (endet am nächsten Tag)' : '') + alreadyThere(r), false);
  }

  // Steht für diese Zeit schon ein Eintrag da, vielleicht von jemand anderem? Sonst zählt dasselbe Stillen doppelt.
  function alreadyThere(r) {
    function min(t) { return Math.floor(t / L.MIN); }
    var hit = db.entries.filter(function (e) { return e.id !== edit.id && min(e.start) < min(r.end) && min(e.end) > min(r.start); })[0];
    return hit ? '. Von ' + L.clock(hit.start) + ' bis ' + L.clock(hit.end) + ' steht schon ein Eintrag.' : '';
  }

  function onEditInput(ev) {
    if (!edit) return;
    edit.touched = true;
    if (ev && ev.target && ev.target.id === 'edit-date') edit.dateTouched = true;
    if (ev && ev.target && ev.target.id === 'edit-end') edit.endTouched = true;
    updateEditPreview();
  }

  // Steht der Eintrag noch genauso da, wie er hier zu sehen war?
  function unchanged(cur, before) {
    return !!cur && ['start', 'end', 'side', 'time', 'kind', 'ml'].every(function (k) { return cur[k] === before[k]; });
  }

  // Ein anderes Handy war schneller: Was ist mit dem Eintrag passiert?
  function elsewhere(cur) { return cur ? 'Inzwischen woanders geändert – bitte noch einmal ansehen.' : 'Inzwischen woanders gelöscht.'; }

  function onEditSave(ev) {
    ev.preventDefault();
    if (!edit) return;
    var now = Date.now();
    var r = resolveEdit(now);
    if (r.error) {
      edit.touched = true;
      setNote('edit-preview', r.error, true);
      return;
    }
    var mode = edit.mode, id = edit.id, side = edit.side, before = edit.before, original = edit.original;
    var res, other = '';
    if (mode === 'running') {
      res = mutate(function (d) {
        if (!d.running || d.running.start !== original.start) { other = d.running ? elsewhere(true) : 'Inzwischen woanders beendet.'; return false; }
        return L.moveRunning(d, r.start);
      });
    } else if (mode === 'new') {
      res = mutate(function (d) { return L.addEntry(d, { start: r.start, end: r.end, side: side }) || false; });
    } else {
      res = mutate(function (d) {
        var cur = L.getEntry(d, id);
        if (!unchanged(cur, before)) { other = elsewhere(cur); return false; }
        return L.updateEntry(d, id, { start: r.start, end: r.end, side: side }) || false;
      });
    }
    if (res === undefined) {
      setNote('edit-preview', 'Konnte nicht speichern. Bitte noch einmal versuchen.', true);
      return;
    }
    edit.unchanged = null;
    closeDialog($('dlg-edit'));
    if (other) {
      toast(other);
      return;
    }
    if (mode === 'new' && res) {
      var added = res;
      toast('Nachgetragen · ' + L.durText(L.minutesBetween(added.start, added.end)), function () {
        return mutate(function (d) { return L.deleteEntry(d, added.id) ? true : false; });
      });
    } else if (mode === 'entry' && res && before) {
      toast('Gespeichert', function () {
        return mutate(function (d) { return L.updateEntry(d, before.id, before) ? true : false; });
      });
    }
  }

  function onEditDelete() {
    twoTap($('edit-delete'), 'Eintrag löschen', 'Wirklich löschen?', function () {
      if (!edit || !edit.id) return;
      var id = edit.id, before = edit.before, removed = null, other = '';
      var ok = mutate(function (d) {
        var cur = L.getEntry(d, id);
        if (unchanged(cur, before)) removed = L.deleteEntry(d, id); else other = elsewhere(cur);
        return !!removed;
      });
      if (ok === undefined) {
        setNote('edit-preview', 'Konnte nicht löschen. Bitte noch einmal versuchen.', true);
        return;
      }
      edit.unchanged = null;
      closeDialog($('dlg-edit'));
      if (other) { toast(other); return; }
      toast('Gelöscht', function () {
        // Steht er schon wieder da, weil ihn ein anderes Handy zuletzt geändert hat, nicht doppelt anlegen
        return mutate(function (d) { return !!(L.getEntry(d, removed.id) || L.addEntry(d, removed)); });
      });
    });
  }

  function onEditSide(which, node) {
    if (!edit || !fresh(node)) return;
    edit.side = L.toggleSide(edit.side, which);
    renderEditSide();
  }

  /* ---------- Wickeln ---------- */

  var KIND_IDS = { N: 'kind-N', S: 'kind-S', NS: 'kind-NS' };

  function openDiaper(mode, id) {
    hideToast();
    var now = Date.now();
    var entry = null, time = now, kind = '';
    if (mode === 'entry') {
      entry = L.getDiaper(db, id);
      if (!entry) { refresh(); return; }
      time = entry.time;
      kind = entry.kind;
    }
    dia = {
      mode: mode,
      id: entry ? entry.id : null,
      kind: kind,
      original: entry ? entry.time : null,
      before: entry ? { id: entry.id, time: entry.time, kind: entry.kind } : null,
      touched: false,       // Datum oder Uhrzeit angefasst: nicht mehr „jetzt“, sondern was im Formular steht
      dateTouched: false    // Datum von Hand gewählt: gilt wörtlich
    };
    $('dlg-diaper').setAttribute('data-mode', mode);
    setText($('diaper-title'), mode === 'new' ? 'Wickeln' : 'Windel ändern');
    setField($('diaper-date'), L.dateValue(time));
    $('diaper-date').max = L.dateValue(now);
    setField($('diaper-time'), L.clock(time));
    show($('diaper-save'), mode === 'entry');
    show($('diaper-delete'), mode === 'entry');
    showAuthor($('diaper-by'), mode === 'entry' ? id : null);
    disarm($('diaper-delete'), 'Eintrag löschen');
    renderDiaperKinds();
    setNote('diaper-note', mode === 'new' ? DIAPER_HINT : '', false);
    openDialog($('dlg-diaper'));
  }

  function renderDiaperKinds() {
    Object.keys(KIND_IDS).forEach(function (k) {
      setPressed($(KIND_IDS[k]), !!dia && dia.mode === 'entry' && dia.kind === k);
    });
  }

  // Solange beim neuen Eintrag niemand die Uhrzeit anfasst, zeigt das Fenster die aktuelle Zeit.
  function syncDiaperClock(now) {
    if (!dia || dia.mode !== 'new' || dia.touched || !$('dlg-diaper').open) return;
    var dv = L.dateValue(now), tv = L.clock(now);
    if ($('diaper-date').value !== dv) setField($('diaper-date'), dv);
    if ($('diaper-date').max !== dv) $('diaper-date').max = dv;
    if ($('diaper-time').value !== tv) setField($('diaper-time'), tv);
  }

  var DIAPER_HINT = 'Antippen genügt – das wird sofort gespeichert.';

  function resolveDiaper(now) {
    var r = L.buildMoment({ date: $('diaper-date').value, time: $('diaper-time').value, dateFixed: dia.dateTouched }, dia.original, now);
    if (!r.error && !dia.dateTouched && $('diaper-date').value !== r.date) setField($('diaper-date'), r.date);
    return r;
  }

  function onDiaperTouched(ev) {
    if (!dia) return;
    dia.touched = true;
    if (ev && ev.type === 'focus') return;   // Feld geöffnet: ab jetzt läuft die Uhrzeit nicht mehr von selbst mit
    if (ev && ev.target && ev.target.id === 'diaper-date') dia.dateTouched = true;
    var now = Date.now();
    var r = resolveDiaper(now);
    if (r.error) {
      setNote('diaper-note', r.error, true);
      return;
    }
    // nicht heute? Dann ausdrücklich sagen, für wann notiert wird
    var other = r.date !== L.dateValue(now) ? 'Für ' + L.whenText(r.time, now) + '.' : '';
    if (dia.mode === 'new') setNote('diaper-note', (other ? other + ' ' : '') + DIAPER_HINT, false);
    else setNote('diaper-note', other, false);
  }

  function onDiaperKind(kind) {
    if (!dia) return;
    if (dia.mode === 'new') {
      saveDiaper(kind);
      return;
    }
    dia.kind = kind;
    renderDiaperKinds();
  }

  function onDiaperSubmit(ev) {
    ev.preventDefault();
    if (!dia) return;
    if (dia.mode === 'new') {
      setNote('diaper-note', 'Bitte antippen, was in der Windel war.', true);
      return;
    }
    saveDiaper(dia.kind);
  }

  function saveDiaper(kind) {
    if (!dia) return;
    var now = Date.now();
    var mode = dia.mode, id = dia.id, before = dia.before;
    var time;
    if (mode === 'new' && !dia.touched) {
      time = now;
    } else {
      var r = resolveDiaper(now);
      if (r.error) {
        setNote('diaper-note', r.error, true);
        return;
      }
      time = r.time;
    }
    var res, other = '';
    if (mode === 'new') {
      res = mutate(function (d) { return L.addDiaper(d, { time: time, kind: kind }) || false; });
    } else {
      res = mutate(function (d) {
        var cur = L.getDiaper(d, id);
        if (!unchanged(cur, before)) { other = elsewhere(cur); return false; }
        return L.updateDiaper(d, id, { time: time, kind: kind }) || false;
      });
    }
    if (res === undefined) {
      setNote('diaper-note', 'Konnte nicht speichern. Bitte noch einmal versuchen.', true);
      return;
    }
    closeDialog($('dlg-diaper'));
    if (other) {
      toast(other);
      return;
    }
    if (mode === 'new' && res) {
      var added = res;
      toast('Windel notiert · ' + L.kindText(added.kind), function () {
        return mutate(function (d) { return L.deleteDiaper(d, added.id) ? true : false; });
      });
    } else if (mode === 'entry' && res && before) {
      toast('Gespeichert', function () {
        return mutate(function (d) { return L.updateDiaper(d, before.id, before) ? true : false; });
      });
    }
  }

  function onDiaperDelete() {
    twoTap($('diaper-delete'), 'Eintrag löschen', 'Wirklich löschen?', function () {
      if (!dia || !dia.id) return;
      var id = dia.id, before = dia.before, removed = null, other = '';
      var ok = mutate(function (d) {
        var cur = L.getDiaper(d, id);
        if (unchanged(cur, before)) removed = L.deleteDiaper(d, id); else other = elsewhere(cur);
        return !!removed;
      });
      if (ok === undefined) {
        setNote('diaper-note', 'Konnte nicht löschen. Bitte noch einmal versuchen.', true);
        return;
      }
      closeDialog($('dlg-diaper'));
      if (other) { toast(other); return; }
      toast('Gelöscht', function () {
        return mutate(function (d) { return !!(L.getDiaper(d, removed.id) || L.addDiaper(d, removed)); });
      });
    });
  }

  /* ---------- Pre-Milch (Fläschchen mit Menge) ---------- */

  function setMl(n) {
    $('bottle-ml').value = n > 0 ? String(n) : '';
    fitMl();
  }

  // Das Feld ist so breit wie die Zahl, damit sie zusammen mit „ml“ in der Mitte steht
  function fitMl() {
    var input = $('bottle-ml');
    input.style.width = Math.max(1, input.value.length) + 0.3 + 'ch';
  }

  function openBottle(mode, id) {
    hideToast();
    var now = Date.now();
    var entry = null, time = now;
    var ml = db.bottles.length ? db.bottles[0].ml : 0;   // Vorschlag: die Menge vom letzten Mal
    if (mode === 'entry') {
      entry = L.getBottle(db, id);
      if (!entry) { refresh(); return; }
      time = entry.time;
      ml = entry.ml;
    }
    bot = {
      mode: mode,
      id: entry ? entry.id : null,
      original: entry ? entry.time : null,
      before: entry ? { id: entry.id, time: entry.time, ml: entry.ml } : null,
      touched: false,       // Datum oder Uhrzeit angefasst: nicht mehr „jetzt“, sondern was im Formular steht
      dateTouched: false    // Datum von Hand gewählt: gilt wörtlich
    };
    $('dlg-bottle').setAttribute('data-mode', mode);
    setText($('bottle-title'), mode === 'new' ? 'Pre-Milch' : 'Pre-Milch ändern');
    setField($('bottle-date'), L.dateValue(time));
    $('bottle-date').max = L.dateValue(now);
    setField($('bottle-time'), L.clock(time));
    setMl(ml);
    show($('bottle-delete'), mode === 'entry');
    showAuthor($('bottle-by'), mode === 'entry' ? id : null);
    disarm($('bottle-delete'), 'Eintrag löschen');
    setNote('bottle-note', '', false);
    openDialog($('dlg-bottle'));
  }

  // Solange beim neuen Eintrag niemand die Uhrzeit anfasst, zeigt das Fenster die aktuelle Zeit.
  function syncBottleClock(now) {
    if (!bot || bot.mode !== 'new' || bot.touched || !$('dlg-bottle').open) return;
    var dv = L.dateValue(now), tv = L.clock(now);
    if ($('bottle-date').value !== dv) setField($('bottle-date'), dv);
    if ($('bottle-date').max !== dv) $('bottle-date').max = dv;
    if ($('bottle-time').value !== tv) setField($('bottle-time'), tv);
  }

  function resolveBottle(now) {
    var r = L.buildMoment({ date: $('bottle-date').value, time: $('bottle-time').value, dateFixed: bot.dateTouched }, bot.original, now);
    if (!r.error && !bot.dateTouched && $('bottle-date').value !== r.date) setField($('bottle-date'), r.date);
    return r;
  }

  // Hinweis unter den Feldern: Fehler bei der Zeit – oder für welchen Tag notiert wird, wenn es nicht heute ist
  function showBottleTime(now) {
    var r = resolveBottle(now);
    if (r.error) {
      setNote('bottle-note', r.error, true);
      return;
    }
    setNote('bottle-note', r.date !== L.dateValue(now) ? 'Für ' + L.whenText(r.time, now) + '.' : '', false);
  }

  function onBottleTouched(ev) {
    if (!bot) return;
    bot.touched = true;
    if (ev && ev.type === 'focus') return;   // Feld geöffnet: ab jetzt läuft die Uhrzeit nicht mehr von selbst mit
    if (ev && ev.target && ev.target.id === 'bottle-date') bot.dateTouched = true;
    showBottleTime(Date.now());
  }

  // Im Feld steht meist schon die Menge vom letzten Mal. Wer es antippt und „90“ tippt, meint 90 – nicht „6090“.
  // Deshalb ist die alte Zahl beim Antippen markiert, und das Erste, was getippt wird, ersetzt sie
  // (auch wenn das Handy die Markierung nicht setzt). Ein zweiter Tipp ins Feld ändert einzelne Ziffern.
  function onBottleMlFocus() {
    if (!bot) return;
    var input = $('bottle-ml');
    bot.oldMl = input.value;
    bot.focusAt = ticks();
    setTimeout(function () {
      try { if (document.activeElement === input) input.setSelectionRange(0, input.value.length); } catch (e) { /* nicht schlimm */ }
    }, 0);
  }

  function onBottleMlClick() {
    if (bot && bot.focusAt !== undefined && ticks() - bot.focusAt > 600) bot.oldMl = '';
  }

  // Im Mengenfeld zählen nur Ziffern (höchstens drei)
  function onBottleMl(ev) {
    if (!bot) return;
    var input = $('bottle-ml');
    var text = input.value.replace(/\D+/g, '');
    var old = bot.oldMl || '';
    if (ev && old && text.length > old.length && text.indexOf(old) === 0) text = text.slice(old.length);
    bot.oldMl = '';
    var clean = text.slice(0, 3);
    if (clean !== input.value) input.value = clean;
    fitMl();
    if (bot.touched) showBottleTime(Date.now()); else setNote('bottle-note', '', false);
  }

  function onBottleStep(delta) {
    if (!bot) return;
    var cur = L.parseMl($('bottle-ml').value) || 0;
    setMl(Math.max(0, Math.min(L.ML_MAX, cur + delta)));
    onBottleMl();
  }

  function onBottleSubmit(ev) {
    ev.preventDefault();
    if (!bot) return;
    var now = Date.now();
    var ml = L.parseMl($('bottle-ml').value);
    if (ml === null) {
      setNote('bottle-note', 'Bitte die Menge in Milliliter eintragen.', true);
      return;
    }
    var mode = bot.mode, id = bot.id, before = bot.before;
    var time;
    if (mode === 'new' && !bot.touched) {
      time = now;
    } else {
      var r = resolveBottle(now);
      if (r.error) {
        setNote('bottle-note', r.error, true);
        return;
      }
      time = r.time;
    }
    var res, other = '';
    if (mode === 'new') {
      res = mutate(function (d) { return L.addBottle(d, { time: time, ml: ml }) || false; });
    } else {
      res = mutate(function (d) {
        var cur = L.getBottle(d, id);
        if (!unchanged(cur, before)) { other = elsewhere(cur); return false; }
        return L.updateBottle(d, id, { time: time, ml: ml }) || false;
      });
    }
    if (res === undefined) {
      setNote('bottle-note', 'Konnte nicht speichern. Bitte noch einmal versuchen.', true);
      return;
    }
    closeDialog($('dlg-bottle'));
    if (other) {
      toast(other);
      return;
    }
    if (mode === 'new' && res) {
      var added = res;
      toast('Pre-Milch notiert · ' + L.mlText(added.ml), function () {
        return mutate(function (d) { return L.deleteBottle(d, added.id) ? true : false; });
      });
    } else if (mode === 'entry' && res && before) {
      toast('Gespeichert', function () {
        return mutate(function (d) { return L.updateBottle(d, before.id, before) ? true : false; });
      });
    }
  }

  function onBottleDelete() {
    twoTap($('bottle-delete'), 'Eintrag löschen', 'Wirklich löschen?', function () {
      if (!bot || !bot.id) return;
      var id = bot.id, before = bot.before, removed = null, other = '';
      var ok = mutate(function (d) {
        var cur = L.getBottle(d, id);
        if (unchanged(cur, before)) removed = L.deleteBottle(d, id); else other = elsewhere(cur);
        return !!removed;
      });
      if (ok === undefined) {
        setNote('bottle-note', 'Konnte nicht löschen. Bitte noch einmal versuchen.', true);
        return;
      }
      closeDialog($('dlg-bottle'));
      if (other) { toast(other); return; }
      toast('Gelöscht', function () {
        return mutate(function (d) { return !!(L.getBottle(d, removed.id) || L.addBottle(d, removed)); });
      });
    });
  }

  /* ---------- Gemeinsames Tagebuch ----------
     Gespeichert wird immer zuerst auf dem Handy. Danach gleicht abgleich.js im Hintergrund mit den anderen ab. */

  var fam = null;            // { code, name } – oder null, wenn dieses Handy für sich allein ist
  var joinCode = '';         // Code aus dem Einladungs-Link
  var syncTimer = 0, syncing = null, syncAgain = false, syncError = '', syncFailAt = 0;   // syncing = der laufende Abgleich
  var SYNC_EVERY = 15000;

  function loadFamily() {
    var st = store ? G.load(store) : null;
    fam = st ? { code: st.code, name: st.name } : null;
  }

  // Merkt sich für die anderen Handys, was hier gleich geändert oder gelöscht wird. Geschieht vor dem Speichern des
  // Eintrags: Klappt es nicht (Speicher voll), wird gar nichts geändert – sonst käme etwas Gelöschtes später zurück.
  // Umgekehrt schadet eine Notiz ohne Änderung nicht. Auch nach dem Trennen, damit ein neues Verbinden nichts verliert.
  function remember(before, after) {
    var st = G.load(store, true);
    if (!st) return;
    G.note(st, before, after, Date.now());
    try { G.store(store, st); } catch (e) { throw { code: 'quota' }; }
  }

  function syncSoon(ms) {
    if (!fam) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncTimer = 0; syncNow(); }, ms);
  }

  function syncEnv() {
    return { storage: store, fetch: window.fetch.bind(window), now: function () { return Date.now(); } };
  }

  function syncNow() {
    if (!fam || !store) return Promise.resolve(null);
    if (syncing) { syncAgain = true; return syncing; }
    function run() { return G.sync(syncEnv()); }
    // Ist die App zweimal offen, gleicht immer nur ein Fenster ab
    var work = navigator.locks && navigator.locks.request
      ? navigator.locks.request('stillen-abgleich', { ifAvailable: true }, function (lock) { return lock ? run() : null; })
      : run();
    syncing = Promise.resolve(work).catch(function () { return { ok: false, changed: false, error: 'server' }; }).then(function (r) {
      syncing = null;
      if (r) {
        if (r.ok) { syncError = ''; syncFailAt = 0; } else if (r.error !== 'aus') { syncError = r.error; if (!syncFailAt) syncFailAt = ticks(); }
        if (r.changed) refresh(); else renderFamily();
      }
      if (syncAgain) { syncAgain = false; syncSoon(200); }
      return r;
    });
    return syncing;
  }

  // Von wem ist der Eintrag? Nur, wenn ihn jemand anders eingetragen hat.
  function showAuthor(node, id) {
    var who = '';
    if (fam && id) {
      var st = G.load(store);
      if (st && st.stand[id] && st.stand[id][2] && st.stand[id][2] !== fam.name) who = st.stand[id][2];
    }
    setText(node, who ? 'Eingetragen von ' + who : '');
    show(node, !!who);
  }

  // Was beim Abgleichen gerade nicht klappt
  function syncProblem() {
    if (syncError === 'code') return 'Der Familien-Code gilt nicht mehr. Bitte in den Einstellungen neu verbinden.';
    if (syncError === 'speicher') return 'Der Speicher ist voll. Neues von den anderen kann gerade nicht geladen werden.';
    return syncError ? 'Gerade ohne Verbindung. Einträge werden von selbst nachgeholt.' : '';
  }

  // Zeile unter dem Verlauf. Ein kurzer Aussetzer ist dort keine Meldung wert.
  function familyText() {
    var brief = syncError && syncError !== 'code' && syncError !== 'speicher' && ticks() - syncFailAt <= 20000;
    return (!brief && syncProblem()) || 'Gemeinsames Tagebuch · ' + fam.name;
  }

  function renderFamily() {
    show($('family-line'), !!fam);
    if (fam) setText($('family-line'), familyText());
    show($('btn-who'), !!fam);
    if (fam) {
      setText($('who-now'), fam.name);
      $('btn-who').setAttribute('aria-label', 'Es trägt ein: ' + fam.name + '. Wechseln');
    }
    var expired = !!fam && syncError === 'code';   // alter Code: neu verbinden anbieten, Einladen ergibt keinen Sinn
    show($('family-off'), !fam || expired);
    setText($('family-hint'), expired ? 'Der Familien-Code gilt nicht mehr. Verbinde dich mit dem neuen Code, dann geht es mit allen Einträgen weiter.'
      : 'Mehrere Handys, ein Tagebuch: Alle sehen dieselben Einträge und können selbst eintragen. Dafür braucht ihr den Familien-Code.');
    show($('family-on'), !!fam);
    show($('btn-invite'), !expired);
    show($('btn-share'), !expired);
    // Mit altem Code kann schon etwas nur hier stehen: dann nichts versprechen
    setText($('backup-where'), 'Die Einträge liegen ' + (!fam ? 'nur auf diesem Gerät'
      : expired ? 'auf diesem Gerät' : 'im gemeinsamen Tagebuch und auf diesem Gerät') + '.');
    show($('family-status'), !expired);   // steht dann schon im Hinweis darüber
    if (!fam || expired || !$('dlg-settings').open) return;
    var st = G.load(store);
    setText($('family-status'), 'Verbunden als ' + fam.name + '. ' + (syncError ? syncProblem()
      : st && st.letzter ? 'Abgeglichen ' + (L.minutesBetween(st.letzter, Date.now()) < 1 ? 'gerade eben' : 'um ' + L.clock(st.letzter) + ' Uhr') + '.' : ''));
  }

  function setJoinName(name) {
    $('join-name').value = name;
    pressNames();
  }
  function pressNames() {
    var v = $('join-name').value.trim();
    document.querySelectorAll('#join-form [data-name]').forEach(function (b) { setPressed(b, b.getAttribute('data-name') === v); });
  }

  var joining = false, keepHere = true, otherDiary = false;   // otherDiary: bisher mit einem anderen Tagebuch verbunden

  function chooseKeep(yes) {
    keepHere = yes;
    setPressed($('keep-yes'), yes);
    setPressed($('keep-no'), !yes);
    var one = db.entries.length + db.diapers.length + db.bottles.length === 1;
    setText($('join-keep-note'), yes ? '' : 'Dann ' + (one ? 'verschwindet er' : 'verschwinden sie') + ' hier aus dem Verlauf. '
      + (otherDiary ? 'Zurück ' + (one ? 'kommt er' : 'kommen sie') + ', wenn du dich wieder mit dem bisherigen Tagebuch verbindest.'
        : 'In den Einstellungen kannst du ' + (one ? 'ihn' : 'sie') + ' später noch dazuholen.'));
  }

  // Frage wieder auf Anfang: beim Öffnen, und wenn nach „anderes Tagebuch“ ein anderer Code eingegeben wird
  function resetKeep() {
    otherDiary = false;
    chooseKeep(true);
    show($('join-keep'), hasData() && !fam);
    setNote('join-note', '', false);
  }

  /* Namen zur Auswahl: die aus der Familie; solange der Server noch keine nennt, die üblichen */
  var USUAL_NAMES = ['Mama', 'Papa', 'Oma', 'Opa'];

  function nameButtons(box, cls, names, current, pick) {
    box.textContent = '';
    names.forEach(function (n) {
      var b = el('button', cls, n);
      b.type = 'button';
      b.setAttribute('data-name', n);
      setPressed(b, n === current);
      b.addEventListener('click', function () { pick(n); });
      box.appendChild(b);
    });
  }

  // Schreibt jemand „oma“, obwohl es „Oma“ schon gibt, gilt die vorhandene Schreibweise
  function tidyName(text, names) {
    var n = G.cleanName(text);
    var hit = names.filter(function (x) { return x.toLowerCase() === n.toLowerCase(); })[0];
    return hit || n;
  }

  function familyNames() {
    var st = fam ? G.load(store) : null;
    var names = st && st.namen.length ? st.namen.slice() : USUAL_NAMES.slice();
    if (fam && names.indexOf(fam.name) < 0) names.unshift(fam.name);
    return names;
  }

  // Wer trägt ein? Ein Tipp auf den Namen genügt, geht auch ohne Netz.
  function openWho() {
    if (!fam) return;
    hideToast();
    nameButtons($('who-names'), 'kind', familyNames(), fam.name, switchName);
    $('who-other').value = '';
    setNote('who-note', '', false);
    openDialog($('dlg-who'));
  }

  function switchName(name) {
    if (!fam) return;
    if (name !== fam.name) {
      try {
        var st = G.load(store);
        if (!st) return;
        st.name = name;
        G.store(store, st);
      } catch (e) {
        setNote('who-note', 'Der Name konnte nicht gespeichert werden.', true);
        return;
      }
      loadFamily();
      toast('Ab jetzt trägt ' + name + ' ein');
    }
    closeDialog($('dlg-who'));
    renderFamily();
  }

  function onWhoOther(ev) {
    ev.preventDefault();
    var name = tidyName($('who-other').value, familyNames());
    if (!name) { setNote('who-note', 'Bitte einen Namen eintippen oder oben antippen.', true); return; }
    switchName(name);
  }

  // Beim Verbinden: Sobald der Code vollständig ist, die Namen dieser Familie holen
  var joinNames = USUAL_NAMES, askedCode = '';

  function showJoinNames(names) {
    if (!names.length) names = USUAL_NAMES;
    if ($('join-names').firstChild && names.join('\n') === joinNames.join('\n')) return;   // nichts unter dem Finger austauschen
    joinNames = names;
    nameButtons($('join-names'), 'chip', joinNames, $('join-name').value.trim(), function (n) {
      setJoinName(n);
      setNote('join-note', '', false);
    });
  }

  function lookUpNames() {
    var code = G.readCode($('join-code'));
    if (!code || code === askedCode) return;
    askedCode = code;
    G.check(syncEnv(), code).then(function (r) {
      if (askedCode !== code || !$('dlg-join').open) return;
      if (!r.ok) { askedCode = ''; return; }
      if (r.write && r.names.length) showJoinNames(r.names);
    });
  }

  function openJoin(code) {
    hideToast();
    var n = db.entries.length + db.diapers.length + db.bottles.length;
    joining = false;
    resetKeep();
    $('join-code').value = code ? G.showCode(code) : '';
    askedCode = '';
    showJoinNames(fam ? familyNames() : USUAL_NAMES);
    setJoinName(fam ? fam.name : '');
    setText($('join-keep-label'), 'Auf diesem Handy ' + (n === 1 ? 'steht schon 1 Eintrag' : 'stehen schon ' + n + ' Einträge') + '. Ins gemeinsame Tagebuch mitnehmen?');
    setText($('join-save'), 'Verbinden');
    openDialog($('dlg-join'));
    lookUpNames();
  }

  function onJoin(ev) {
    ev.preventDefault();
    if (joining || !store) return;
    var code = G.readCode($('join-code'));
    var name = tidyName($('join-name').value, joinNames);
    if (!code) { setNote('join-note', 'Der Familien-Code hat 16 Zeichen, zum Beispiel ABCD-1234-EFGH-5678.', true); return; }
    if (!name) { setNote('join-note', 'Bitte noch ein Familienmitglied auswählen.', true); return; }
    joining = true;
    setText($('join-save'), 'Verbinde …');
    setNote('join-note', '', false);
    G.check(syncEnv(), code).then(function (r) {
      joining = false;
      setText($('join-save'), 'Verbinden');
      if (!$('dlg-join').open) return;
      if (!r.ok) {
        setNote('join-note', r.error === 'code' ? 'Dieser Code stimmt nicht. Bitte noch einmal vergleichen.' : 'Keine Verbindung. Bitte gleich noch einmal versuchen.', true);
        return;
      }
      if (!r.write) { setNote('join-note', 'Das ist der Code nur zum Ansehen. Zum Eintragen braucht es den Familien-Code.', true); return; }
      // Dieselbe Familie wie bisher (neuer Code, oder nach dem Trennen)? Dann geht es mit allem weiter, was noch nicht
      // abgeglichen ist. War es ein anderes Tagebuch, nichts ungefragt vermischen.
      var known = G.load(store, true);
      var same = !!known && (known.code === code || (!!known.familie && known.familie === r.family));
      if (known && known.familie && !same && hasData() && !otherDiary) {
        otherDiary = true;
        chooseKeep(false);
        show($('join-keep'), true);
        setNote('join-note', 'Das ist ein anderes Tagebuch als bisher. Bitte auswählen und noch einmal auf „Verbinden“ tippen.', true);
        return;
      }
      var leave = !keepHere && hasData(), copy = ALONE + Date.now() + (known && known.familie ? '.' + known.familie : '');
      var keys = [L.KEY, G.KEY, L.KEY_PREV], had = keys.map(function (k) { return store.getItem(k); });
      try {
        if (leave) setAside(copy, known, !same);
        if (same || (!leave && hasData()) || !bringBack(r.family, code, name)) {
          G.store(store, same && keepHere ? G.rejoin(known, code, name) : G.blank(code, name));
        }
      } catch (e) {
        // Kein Platz mehr: Es bleibt alles, wie es war
        store.removeItem(copy);
        store.removeItem(L.KEY_PREV);
        keys.forEach(function (k, i) { if (had[i] === null) store.removeItem(k); else store.setItem(k, had[i]); });
        setNote('join-note', 'Der Speicher ist voll. Bitte auf dem Handy etwas Platz schaffen.', true);
        return;
      }
      try { if (joinCode) store.setItem(INVITE_KEY, joinCode); } catch (e) { /* dann fragt die Einladung noch einmal */ }
      dropCode();
      loadFamily();
      syncError = '';
      syncFailAt = 0;
      closeDialog($('dlg-join'));
      refresh();
      syncNow().then(function (x) {
        toast(x && !x.ok ? 'Verbunden – die Einträge kommen gleich.' : 'Verbunden als ' + name);
        offerGuide();
      });
    });
  }

  // Nicht mitnehmen heißt nicht wegwerfen: Der bisherige Stand bleibt als Kopie auf dem Handy, eine laufende Uhr als Eintrag
  // bis jetzt. Geht es in ein anderes Tagebuch, kommt der Merkzettel dazu: Er weiß, was noch nicht abgeglichen ist.
  function setAside(copy, known, other) {
    var was = L.load(store).db, old = L.load(store).db, now = Date.now();
    L.stopRunning(old, now);
    if (known && known.familie && other) {
      G.note(known, was, old, now);
      old.merkzettel = known;
    }
    store.setItem(copy, JSON.stringify(old));
    var empty = L.emptyDb();
    empty.settings = db.settings;
    L.save(store, empty, { allowShrink: true });
  }

  // Zurück im früheren Tagebuch: Es geht weiter, als wäre dieses Handy nur eine Weile ohne Netz gewesen.
  // false = keine Kopie davon da
  function bringBack(family, code, name) {
    var key = '', x = null;
    for (var i = 0; family && i < store.length; i++) {
      var k = store.key(i);
      if (k.indexOf(ALONE) !== 0 || k.slice(ALONE.length).split('.')[1] !== family || k <= key) continue;
      var y = null;
      try { y = JSON.parse(store.getItem(k)); } catch (e) { y = null; }
      if (y && y.merkzettel) { key = k; x = y; }
    }
    if (!x) return false;
    store.setItem(G.KEY, JSON.stringify(x.merkzettel));
    var st = G.load(store, true), back = L.normalizeDb(x);
    if (!st) return false;
    back.settings = db.settings;
    L.save(store, back, { allowShrink: true });
    G.store(store, G.rejoin(st, code, name));
    store.removeItem(key);   // erst jetzt, wo alles wieder steht
    return true;
  }

  // Die Kopien von „Nicht mitnehmen“ und wie viele Einträge daraus hier fehlen. „into“ = Stand, in den sie eingefügt werden.
  // Gehörten sie zu einem gemeinsamen Tagebuch, hängt dessen Kennung am Namen der Kopie: Angeboten werden sie nur dort,
  // sonst kämen die Einträge eines anderen Kindes in dieses Tagebuch.
  var ALONE = L.KEY + '.allein.';
  function leftBehind(into) {
    var st = store && G.load(store), keys = [], n = 0;
    for (var i = 0; store && i < store.length; i++) {
      if (store.key(i).indexOf(ALONE) !== 0) continue;
      var from = store.key(i).slice(ALONE.length).split('.')[1];
      if (!from || (st && st.familie === from)) keys.push(store.key(i));
    }
    // Was im gemeinsamen Tagebuch inzwischen ausdrücklich gelöscht wurde, bleibt gelöscht
    function wanted(e) { return !(st && st.stand[e.id] && st.stand[e.id][1] === null); }
    keys.forEach(function (k) {
      var p = L.parseBackup(store.getItem(k));
      if (p.error) return;
      n += L.mergeEntries(into, p.entries.filter(wanted)) + L.mergeDiapers(into, p.diapers.filter(wanted)) + L.mergeBottles(into, p.bottles.filter(wanted));
    });
    return { keys: keys, n: n };
  }

  function oldLabel(n) { return n === 1 ? 'Früheren Eintrag dazuholen' : 'Frühere Einträge dazuholen (' + n + ')'; }

  function renderOld() {
    var n = store ? leftBehind(L.load(store).db).n : 0;
    disarm($('btn-old'), oldLabel(n));
    show($('btn-old'), n > 0);
  }

  function onOld() {
    twoTap($('btn-old'), $('btn-old').textContent, 'Wirklich dazuholen?', function () {
      var old = null;
      var ok = mutate(function (d) { old = leftBehind(d); return old.n > 0; });
      if (ok === undefined) { importNote('Das hat nicht geklappt. Bitte noch einmal versuchen.', true); return; }
      old.keys.forEach(function (k) { store.removeItem(k); });
      renderSettingsInfo();
      importNote(!old.n ? 'Die Einträge sind schon da.' : old.n === 1 ? '1 Eintrag ist wieder da.' : old.n + ' Einträge sind wieder da.', false);
    });
  }

  // Der Familien-Code steht nur so lange in der Adresse, wie er dort gebraucht wird: Wer die Seite weitergibt, gäbe ihn mit
  function dropCode() {
    joinCode = '';
    if (location.hash) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* egal */ } }
  }

  function onLeave() {
    twoTap($('btn-leave'), 'Verbindung trennen', 'Wirklich trennen?', function () {
      try { G.part(store); } catch (e) { return; }
      dropCode();
      loadFamily();
      closeDialog($('dlg-settings'));
      refresh();
      toast('Getrennt. Die Einträge bleiben auf diesem Handy.');
    });
  }

  var shareUrl = '', shareName = '';

  function openShare(view) {
    if (!fam) return;
    var st = G.load(store);
    var c = view ? st && st.ansehen : fam.code;
    if (!c) {   // kommt mit dem ersten Abgleich vom Server
      setText($('family-status'), 'Einen Moment …');
      syncNow().then(function () {
        if (!$('dlg-settings').open) return;
        st = G.load(store);
        if (st && st.ansehen) openShare(true);
        else setText($('family-status'), 'Dafür braucht es einmal kurz Internet. Bitte gleich noch einmal versuchen.');
      });
      return;
    }
    try {
      var base = location.origin + location.pathname.replace(/[^/]*$/, '');
      shareUrl = base + (view ? 'auswertung.html#' : 'mitmachen.html#') + G.showCode(c);
      shareName = view ? 'Stillen – Auswertung' : 'Stillen – gemeinsames Tagebuch';   // liest, wer den Link bekommt
      setText($('share-title'), view ? 'Auswertung ansehen' : 'Jemanden dazuholen');
      setText($('share-text'), view
        ? 'Mit der Handy-Kamera scannen. Zeigt nur die Auswertung – ändern kann man damit nichts.'
        : 'Mit der Handy-Kamera scannen. Wer diesen Code hat, kann alles sehen und mit eintragen.');
      $('share-qr').textContent = '';
      $('share-qr').appendChild(Q.svg(shareUrl, view ? 'QR-Code zur Auswertung' : 'QR-Code zum Mitmachen'));
      setText($('share-code'), G.showCode(c));
      setNote('share-status', '', false);
      closeDialog($('dlg-settings'));
      openDialog($('dlg-share'));
    } catch (e) {
      setText($('family-status'), 'Der QR-Code konnte nicht erstellt werden.');
    }
  }

  function onShareSend() {
    if (navigator.share) {
      navigator.share({ title: shareName, url: shareUrl }).catch(function () { /* abgebrochen */ });
      return;
    }
    (navigator.clipboard ? navigator.clipboard.writeText(shareUrl) : Promise.reject()).then(function () {
      setNote('share-status', 'Link kopiert.', false);
    }, function () { setNote('share-status', shareUrl, false); });
  }

  // Aufruf über eine Einladung: …/mitmachen.html#CODE (iPhone) oder …/#mitmachen=CODE (überall sonst).
  // Ein Symbol auf dem Home-Bildschirm bringt den Code bei jedem Start wieder mit – gefragt wird nur, bis es erledigt ist.
  var INVITE_KEY = 'stillen.einladung.v1';
  var inviteWaiting = false;   // Anleitung für den Home-Bildschirm ist offen, danach geht es zum Verbinden

  function checkInvite() {
    var m = (onInvitePage ? /^#(.+)$/ : /^#mitmachen=(.+)$/).exec(location.hash || '');
    joinCode = m ? G.normCode(m[1]) : '';
    if (!store) return;
    if (!joinCode) {
      // Hat das neue Symbol den Code nicht mitgebracht (manche Browser kürzen die Adresse), fragt die App danach
      if (onInvitePage && isStandalone() && !fam && !hasData()) {
        openJoin('');
        setNote('join-note', 'Füge hier den Familien-Code aus deiner Einladung ein.', false);
      }
      return;
    }
    var done = '';
    try { done = store.getItem(INVITE_KEY) || ''; } catch (e) { done = ''; }
    if (fam && fam.code === joinCode) {
      if (!isIOS()) dropCode();   // am iPhone bleibt er stehen: Nur aus der Adresse bekommt ihn ein neues Symbol
      return;
    }
    if (done === joinCode && isStandalone()) return;   // im Browser hat den Link gerade jemand geöffnet, etwa nach dem Trennen
    if (isIOS() && !isStandalone()) {
      showGuide('einladung');
      inviteWaiting = true;
      return;   // nach „Lieber im Browser öffnen“ geht es weiter
    }
    openJoin(joinCode);
  }

  /* ---------- Auswertung (auswertung.html in einem Fenster über der App) ---------- */

  function openStats(ev) {
    ev.preventDefault();
    hideToast();
    var frame = document.createElement('iframe');
    frame.title = 'Auswertung';
    frame.src = 'auswertung.html';
    $('stats-frame').textContent = '';
    $('stats-frame').appendChild(frame);
    openDialog($('dlg-stats'));
  }


  /* ---------- Einstellungen und Sicherung ---------- */

  function openSettings() {
    hideToast();
    $('set-target').value = String(db.settings.target);
    setNote('import-status', '', false);
    renderSettingsInfo();
    disarm($('btn-leave'), 'Verbindung trennen');
    openDialog($('dlg-settings'));
    renderFamily();
    syncSoon(0);
  }

  function countText() {
    var n = db.entries.length, w = db.diapers.length, p = db.bottles.length;
    if (!n && !w && !p) return 'Noch keine Einträge';
    var parts = [];
    if (n) parts.push(n + (n === 1 ? ' Stillzeit' : ' Stillzeiten'));
    if (w) parts.push(w + (w === 1 ? ' Windel' : ' Windeln'));
    if (p) parts.push(p + ' Mal Pre-Milch');
    var first = Math.min(n ? db.entries[n - 1].start : Infinity, w ? db.diapers[w - 1].time : Infinity,
      p ? db.bottles[p - 1].time : Infinity);
    return parts.join(' · ') + ' seit ' + L.longDate(first);
  }

  function renderSettingsInfo() {
    var now = Date.now();
    setText($('info-backup'), 'Zuletzt gesichert: ' + L.backupText(db.lastBackup, now));
    setText($('info-count'), countText());
    renderOld();
    setText($('info-version'), 'Version ' + BUILD);
    try {
      if (navigator.storage && navigator.storage.persisted) {
        navigator.storage.persisted().then(function (p) {
          setText($('info-storage'), p ? 'Speicher: dauerhaft geschützt' : '');
        }).catch(function () {});
      }
    } catch (e) { /* egal */ }
  }

  function onTargetChange() {
    var t = Number($('set-target').value);
    if (L.TARGETS.indexOf(t) < 0) return;
    mutate(function (d) {
      if (d.settings.target === t) return false;
      d.settings.target = t;
      return true;
    });
  }

  // Meldung unter „Sicherung einlesen“: Auf kleinen iPhones läge sie sonst unter dem Rand
  function importNote(text, isError) {
    setNote('import-status', text, isError);
    $('import-status').scrollIntoView({ block: 'nearest' });
  }

  function markBackup(now) {
    mutate(function (d) { d.lastBackup = now; return true; });
    renderSettingsInfo();
  }

  var sharing = false;

  function onExport() {
    if (sharing) return;
    var now = Date.now();
    var text = L.makeBackup(db, now);
    var name = 'Stillen-Sicherung-' + L.dateValue(now) + '.json';
    var file = null;
    try { file = new File([text], name, { type: 'application/json' }); } catch (e) { file = null; }
    var canShare = false;
    try { canShare = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { canShare = false; }
    if (canShare) {
      sharing = true;
      navigator.share({ files: [file] }).then(function () {
        sharing = false;
        markBackup(now);
        importNote('Sicherung erstellt.', false);
      }, function (err) {
        sharing = false;
        // Abgebrochen oder es läuft schon ein Teilen-Fenster: nichts tun und nichts als gesichert vermerken
        if (err && (err.name === 'AbortError' || err.name === 'InvalidStateError')) return;
        download(text, name, now);
      });
      return;
    }
    download(text, name, now);
  }

  function download(text, name, now) {
    try {
      var blob = new Blob([text], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      markBackup(now);
      importNote('Sicherung als Datei gespeichert.', false);
    } catch (e) {
      importNote('Sicherung hat nicht geklappt.', true);
    }
  }

  function onImportFile() {
    var input = $('file-import');
    var file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      input.value = '';
      importNote('Diese Datei ist zu groß für eine Stillen-Sicherung.', true);
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      input.value = '';
      var parsed = L.parseBackup(String(reader.result || ''));
      if (parsed.error) {
        importNote('Das ist keine Stillen-Sicherung.', true);
        return;
      }
      var added = 0;
      var res = mutate(function (d) {
        added = L.mergeEntries(d, parsed.entries) + L.mergeDiapers(d, parsed.diapers) + L.mergeBottles(d, parsed.bottles);
        var changed = added > 0;
        if (!d.settings.target && parsed.target) { d.settings.target = parsed.target; changed = true; }
        return changed;
      });
      if (res === undefined) {
        importNote('Konnte die Sicherung nicht übernehmen.', true);
        return;
      }
      $('set-target').value = String(db.settings.target);
      renderSettingsInfo();
      if (added > 0) importNote(added + (added === 1 ? ' Eintrag' : ' Einträge') + ' übernommen.', false);
      else importNote('Alles schon da – nichts Neues in der Sicherung.', false);
    };
    reader.onerror = function () {
      input.value = '';
      importNote('Die Datei konnte nicht gelesen werden.', true);
    };
    reader.readAsText(file);
  }

  /* ---------- Home-Bildschirm ---------- */

  function isIOS() { return A.detect(navigator).os === 'ios'; }
  function isAndroid() { return A.detect(navigator).os === 'android'; }

  function isStandalone() {
    if (window.navigator.standalone === true) return true;
    try {
      return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches;
    } catch (e) {
      return false;
    }
  }

  /* Die bebilderte Anleitung (anleitung.js) in drei Lagen:
     „einladung“  am iPhone, bevor man sich verbindet (das neue Symbol hat einen eigenen Speicher)
     „verbunden“  an Android, gleich nach dem Verbinden (App und Browser teilen sich dort den Speicher)
     „allgemein“  sonst, auch über den Hinweis oben auf der Seite */
  var TIP_KEY = 'stillen.anleitung.v1';
  var guideKind = 'allgemein', installEvent = null;

  // Schon im Browser verbunden und jetzt aufs Symbol: Am iPhone hat die neue App einen eigenen, leeren Speicher. Den
  // Familien-Code bekommt sie nur mit, wenn er in der Adresse steht – das geht nur auf der Einladungs-Seite.
  var GUIDE_KEY = 'stillen.anleitung.zeigen';
  function onBanner() {
    if (isIOS() && fam) {
      joinCode = fam.code;
      var hash = '#' + G.showCode(fam.code);
      try {
        if (!onInvitePage) {
          window.sessionStorage.setItem(GUIDE_KEY, '1');
          location.replace('mitmachen.html' + hash);
          return;
        }
        history.replaceState(null, '', location.pathname + hash);
      } catch (e) { /* dann ohne Code: Die neue App fragt danach */ }
    }
    showGuide('allgemein');
  }

  function showGuide(kind) {
    guideKind = kind;
    renderGuide();
    show($('install'), true);
    $('install').scrollTop = 0;
  }

  function renderGuide() {
    var w = A.detect(navigator), android = w.os === 'android', inApp = w.browser === 'inapp';
    var oneTap = android && !!installEvent;
    var brings = guideKind === 'einladung' || (w.os === 'ios' && !!fam);   // das neue Symbol bringt den Familien-Code mit
    var p = tooOld() ? { name: '', steps: [] } : A.plan(w, { invited: brings, button: oneTap });
    var place = android ? 'Startbildschirm' : 'Home-Bildschirm';
    var how = inApp ? '' : ' So geht es ' + (p.name ? 'in ' + p.name : 'hier') + ':';
    var button = oneTap || !!p.viaSafari;
    setText($('install-title'), guideKind === 'einladung' ? 'Du bist eingeladen' : guideKind === 'verbunden' ? 'Fast fertig' : 'Stillen auf den ' + place);
    setText($('install-why'), (guideKind === 'einladung' ? 'Leg dir Stillen auf den ' + place + ', dann kannst du mit eintragen.'
      : guideKind === 'verbunden' ? 'Du bist als ' + fam.name + ' verbunden. Leg dir Stillen noch auf den ' + place + ', dann ist es mit einem Tipp da.'
      : fam || android ? 'Dann ist die App mit einem Tipp da.'
      : 'So bleiben die Einträge dauerhaft gespeichert, und die App ist mit einem Tipp da.') + how);
    if (p.viaSafari) setText($('install-why'), 'Auf den Home-Bildschirm kommt Stillen hier nur mit Safari. So geht es dort weiter:');
    if (tooOld()) setText($('install-why'), tooOldText());
    var now = $('install-now');
    $('guide').parentNode.insertBefore(now, $('install-code'));   // aus dem alten ersten Schritt herausnehmen
    A.render($('guide'), p, location.host, now);
    setText(now, p.viaSafari ? 'Link kopieren' : 'Jetzt hinzufügen');
    show(now, button);
    show($('install-code'), brings && w.browser !== 'safari' && !inApp && !p.viaSafari && !tooOld());
    setText($('install-copy'), 'Code kopieren');
    show($('install-continue'), !tooOld());
    setText($('install-continue'), guideKind === 'einladung' ? 'Lieber im Browser öffnen' : guideKind === 'verbunden' ? 'Später'
      : fam || android ? 'Weiter im Browser' : 'Erst mal im Browser ausprobieren');
    setText($('install-note'), 'Was du im Browser einträgst, kommt nicht mit in die App.');
    show($('install-note'), guideKind === 'allgemein' && !fam && !android);
  }

  function onInstallContinue() {
    try {
      window.sessionStorage.setItem('stillen.browser', '1');
      if (guideKind === 'verbunden') window.localStorage.setItem(TIP_KEY, '1');
    } catch (e) { /* egal */ }
    show($('install'), false);
    show($('install-banner'), true);
    if (inviteWaiting) {
      inviteWaiting = false;
      openJoin(joinCode);
    } else if (fam) dropCode();   // siehe onBanner
  }

  // Die Fenster der App brauchen einen Browser ab 2022 (iOS 15.4)
  function tooOld() { return typeof window.HTMLDialogElement !== 'function'; }
  function tooOldText() {
    return isIOS() ? 'Dein iPhone ist dafür noch zu alt eingestellt: Stillen braucht mindestens iOS 15.4. Schau unter Einstellungen → Allgemein → Softwareupdate.'
      : 'Dein Browser ist dafür zu alt. Bitte im Play Store aktualisieren.';
  }

  // In die Zwischenablage; ältere Browser und manche Apps können es nur über ein Textfeld
  function copyText(text) {
    function old() {
      return new Promise(function (resolve, reject) {
        var t = document.createElement('textarea'), done = false;
        t.className = 'visually-hidden';
        t.setAttribute('readonly', '');
        t.value = text;
        $('install').appendChild(t);
        t.select();
        t.setSelectionRange(0, text.length);
        try { done = document.execCommand('copy'); } catch (e) { done = false; }
        t.remove();
        if (done) resolve(); else reject();
      });
    }
    return navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text).catch(old) : old();
  }

  // Weg zu Safari: den Link mitnehmen, samt Code aus der Einladung
  function onCopyLink() {
    var link = location.origin + location.pathname + (joinCode ? '#' + G.showCode(joinCode) : '');
    copyText(link).then(function () { setText($('install-now'), 'Kopiert'); }, function () {
      setText($('install-note'), 'Das Kopieren klappt hier nicht. Öffne in Safari diese Adresse: ' + link);
      show($('install-note'), true);
    });
  }

  // An Android genügt oft ein Tipp auf den eigenen Knopf, der Browser fragt dann selbst nach
  function onInstallNow() {
    if (isIOS()) { onCopyLink(); return; }
    var ev = installEvent;
    if (!ev) return;
    installEvent = null;   // lässt sich nur einmal benutzen
    ev.prompt();
    Promise.resolve(ev.userChoice).then(function (r) { if (!r || r.outcome !== 'accepted') renderGuide(); }, renderGuide);
  }

  function onInstalled() {
    installEvent = null;
    show($('install'), false);
    show($('install-banner'), false);
    toast('Stillen liegt jetzt auf deinem Startbildschirm');
  }

  function onCopyCode() {
    var code = G.showCode(joinCode);
    copyText(code).then(function () { setText($('install-copy'), 'Kopiert'); }, function () { setText($('install-copy'), code); });
  }

  // Nach dem Verbinden an Android: einmal zeigen, wie die App auf den Startbildschirm kommt
  function offerGuide() {
    var seen = true;
    try { seen = window.localStorage.getItem(TIP_KEY) === '1'; } catch (e) { seen = true; }
    if (isAndroid() && !isStandalone() && !seen) showGuide('verbunden');
  }

  function setupInstall() {
    var os = A.detect(navigator).os;
    if (!os || isStandalone()) return;
    setText($('install-banner'), 'Tipp: Stillen als App auf den ' + (os === 'android' ? 'Startbildschirm' : 'Home-Bildschirm') + ' legen');
    // Mit Familien-Code liegt alles auf dem Server, da stört die Anleitung bei jedem Öffnen nur
    var quiet = os === 'android' || !!fam, wanted = false;
    try {
      quiet = quiet || window.sessionStorage.getItem('stillen.browser') === '1';
      wanted = window.sessionStorage.getItem(GUIDE_KEY) === '1';   // siehe onBanner
      window.sessionStorage.removeItem(GUIDE_KEY);
    } catch (e) { /* dann eben zeigen */ }
    if (!quiet || (wanted && fam)) showGuide('allgemein');
    show($('install-banner'), quiet);
  }

  /* ---------- Offline-Helfer und Updates ----------
     Eine neue Fassung wird im Hintergrund vollständig geladen und geprüft (sw.js). Die offene Seite
     arbeitet so lange unverändert weiter. Beim nächsten Öffnen lädt sie einmal neu und ist dann aktuell.
     Die Einträge liegen im Gerätespeicher und bleiben davon unberührt. */

  var swReg = null;
  var reloadPending = false;
  var updateCheckedAt = 0;

  function registerWorker() {
    if (!('serviceWorker' in navigator)) return;
    var h = location.hostname;
    if (location.protocol !== 'https:' && h !== 'localhost' && h !== '127.0.0.1') return;
    var sw = navigator.serviceWorker;
    var hadController = !!sw.controller;
    sw.addEventListener('controllerchange', function () {
      if (!hadController) { hadController = true; return; }   // allererster Start: nichts neu zu laden
      reloadPending = true;
    });
    sw.register('sw.js').then(function (reg) { swReg = reg; }).catch(function () {});
  }

  // App kommt nach vorn: höchstens alle 30 Minuten nach einer neuen Fassung sehen
  function checkUpdate() {
    var now = Date.now();
    if (!swReg || Math.abs(now - updateCheckedAt) < 30 * L.MIN) return;
    updateCheckedAt = now;
    try { swReg.update().catch(function () {}); } catch (e) { /* egal */ }
  }

  // App kommt aus dem Hintergrund nach vorn. Liegt eine neue Fassung bereit, jetzt einmal neu laden –
  // in diesem Moment stört es nicht (kein Fenster offen, noch nichts angetippt).
  function onShow() {
    if (document.hidden) {   // gleich nach dem Tippen gesperrt: noch schnell hinausschicken
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = 0; syncNow(); }
      return;
    }
    if (reloadPending && !document.querySelector('dialog[open]')) {
      reloadPending = false;
      window.location.reload();
      return;
    }
    onFocus();
  }

  function onFocus() {
    if (document.hidden) return;
    refresh();
    checkUpdate();
    syncSoon(0);
  }

  // Wechselt das iPhone zwischen hell und dunkel, während ein Fenster offen ist, bleibt der Streifen hinter der Uhr in der
  // alten Farbe stehen – nachts ein heller Balken. Zwei Bilder lang ausgeblendet, nimmt er die neue Farbe an.
  function onSchemeChange() {
    var scheme = window.matchMedia('(prefers-color-scheme: dark)');
    if (!scheme.addEventListener) return;
    scheme.addEventListener('change', function () {
      var open = document.querySelector('dialog[open]');
      if (!open) return;
      function back() { open.style.visibility = ''; }
      open.style.visibility = 'hidden';
      requestAnimationFrame(function () { requestAnimationFrame(back); });
      setTimeout(back, 400);   // zur Sicherheit, damit ein Fenster nie unsichtbar bleibt
    });
  }

  /* ---------- Start ---------- */

  function bind() {
    document.addEventListener('click', tapShield, true);
    ['touchstart', 'touchmove', 'wheel'].forEach(function (type) {
      document.addEventListener(type, function () { lastTouchAt = ticks(); }, { passive: true });
    });
    G.keepTop();

    document.addEventListener('input', onUse);
    document.addEventListener('change', onUse);

    $('btn-main').addEventListener('click', onMain);
    $('btn-diaper').addEventListener('click', function () { openDiaper('new'); });
    $('btn-bottle').addEventListener('click', function () { openBottle('new'); });
    $('btn-settings').addEventListener('click', openSettings);
    $('btn-add').addEventListener('click', function () { openEdit('new'); });
    $('btn-adjust').addEventListener('click', function () { openEdit('running'); });
    $('btn-discard').addEventListener('click', onDiscard);
    $('side-L').addEventListener('click', function () { onSide('L', this); });
    $('side-R').addEventListener('click', function () { onSide('R', this); });
    $('list').addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var row = t.closest('.row');
      if (row) { openEdit('entry', row.getAttribute('data-id')); return; }
      var chip = t.closest('.dchip');
      if (!chip) return;
      if (chip.hasAttribute('data-bottle')) openBottle('entry', chip.getAttribute('data-bottle'));
      else openDiaper('entry', chip.getAttribute('data-diaper'));
    });
    $('btn-more').addEventListener('click', function () {
      if (!fresh(this)) return;
      daysShown += DAYS_STEP * 2;
      renderList(Date.now());
      guardSpot();   // der Knopf rutscht nach unten: ein zweiter Tipp trifft nicht die Zeile, die jetzt dort steht
    });
    $('btn-backup-open').addEventListener('click', openSettings);
    $('error-bar').addEventListener('click', clearError);
    $('toast-undo').addEventListener('click', onUndo);

    $('edit-form').addEventListener('submit', onEditSave);
    $('edit-cancel').addEventListener('click', function () { closeDialog($('dlg-edit')); });
    $('edit-delete').addEventListener('click', onEditDelete);
    $('edit-side-L').addEventListener('click', function () { onEditSide('L', this); });
    $('edit-side-R').addEventListener('click', function () { onEditSide('R', this); });
    ['edit-date', 'edit-start', 'edit-end'].forEach(function (id) {
      $(id).addEventListener('input', onEditInput);
      $(id).addEventListener('change', onEditInput);
    });
    $('dlg-edit').addEventListener('click', closeOnBackdrop);
    $('dlg-edit').addEventListener('close', function () {
      var unchanged = edit && edit.unchanged;
      if (!$('dlg-edit').open) edit = null;
      afterDialogClosed();
      if (unchanged) unchanged();
    });

    $('diaper-form').addEventListener('submit', onDiaperSubmit);
    $('diaper-cancel').addEventListener('click', function () { closeDialog($('dlg-diaper')); });
    $('diaper-delete').addEventListener('click', onDiaperDelete);
    Object.keys(KIND_IDS).forEach(function (k) {
      $(KIND_IDS[k]).addEventListener('click', function () { onDiaperKind(k); });
    });
    ['diaper-date', 'diaper-time'].forEach(function (id) {
      $(id).addEventListener('input', onDiaperTouched);
      $(id).addEventListener('change', onDiaperTouched);
      $(id).addEventListener('focus', onDiaperTouched);
    });
    $('dlg-diaper').addEventListener('click', closeOnBackdrop);
    $('dlg-diaper').addEventListener('close', function () {
      if (!$('dlg-diaper').open) dia = null;
      afterDialogClosed();
    });

    $('bottle-form').addEventListener('submit', onBottleSubmit);
    $('bottle-cancel').addEventListener('click', function () { closeDialog($('dlg-bottle')); });
    $('bottle-delete').addEventListener('click', onBottleDelete);
    $('bottle-minus').addEventListener('click', function () { onBottleStep(-10); });
    $('bottle-plus').addEventListener('click', function () { onBottleStep(10); });
    $('bottle-ml').addEventListener('input', onBottleMl);
    $('bottle-ml').addEventListener('focus', onBottleMlFocus);
    $('bottle-ml').addEventListener('click', onBottleMlClick);
    ['bottle-date', 'bottle-time'].forEach(function (id) {
      $(id).addEventListener('input', onBottleTouched);
      $(id).addEventListener('change', onBottleTouched);
      $(id).addEventListener('focus', onBottleTouched);
    });
    $('dlg-bottle').addEventListener('click', closeOnBackdrop);
    $('dlg-bottle').addEventListener('close', function () {
      if (!$('dlg-bottle').open) bot = null;
      afterDialogClosed();
    });

    $('btn-stats').addEventListener('click', openStats);
    $('stats-close').addEventListener('click', function () { closeDialog($('dlg-stats')); });
    $('dlg-stats').addEventListener('close', function () {
      $('stats-frame').textContent = '';
      afterDialogClosed();
      refresh();
    });
    // Gilt der Code nicht mehr, den das Symbol in der Adresse mitbringt, nicht noch einmal denselben vorschlagen
    $('btn-join').addEventListener('click', function () { closeDialog($('dlg-settings')); openJoin(fam && fam.code === joinCode ? '' : joinCode); });
    $('btn-who').addEventListener('click', openWho);
    $('who-form').addEventListener('submit', onWhoOther);
    $('who-cancel').addEventListener('click', function () { closeDialog($('dlg-who')); });
    $('dlg-who').addEventListener('click', closeOnBackdrop);
    $('dlg-who').addEventListener('close', afterDialogClosed);
    $('join-code').addEventListener('input', function () {
      if (otherDiary) resetKeep();
      lookUpNames();
      // Ist der Code vollständig, geht die Tastatur zu: Am iPhone liegt „Verbinden“ sonst unter ihrer Leiste und reagiert nicht
      if (lastTouchAt > 0 && G.readCode($('join-code'))) $('join-code').blur();
    });
    $('btn-invite').addEventListener('click', function () { openShare(false); });
    $('btn-share').addEventListener('click', function () { openShare(true); });
    $('btn-leave').addEventListener('click', onLeave);
    $('join-form').addEventListener('submit', onJoin);
    $('join-cancel').addEventListener('click', function () { closeDialog($('dlg-join')); });
    $('join-name').addEventListener('input', pressNames);
    ['keep-yes', 'keep-no'].forEach(function (id) {
      $(id).addEventListener('click', function () { chooseKeep(id === 'keep-yes'); });
    });
    $('dlg-join').addEventListener('click', closeOnBackdrop);
    $('dlg-join').addEventListener('close', afterDialogClosed);
    $('share-close').addEventListener('click', function () { closeDialog($('dlg-share')); });
    $('share-send').addEventListener('click', onShareSend);
    $('dlg-share').addEventListener('click', closeOnBackdrop);
    $('dlg-share').addEventListener('close', afterDialogClosed);
    window.addEventListener('online', function () { syncSoon(0); });
    // Bei offener Seite eine andere Einladung angetippt: Safari ändert dann nur die Adresse, und es gälte weiter die alte
    window.addEventListener('hashchange', function () { if (location.hash.length > 1) location.reload(); });
    // Gilt der Code nicht mehr, genügt es, alle paar Minuten nachzusehen
    var beats = 0;
    setInterval(function () { beats++; if (!document.hidden && (syncError !== 'code' || beats % 20 === 0)) syncSoon(0); }, SYNC_EVERY);

    $('set-close').addEventListener('click', function () { closeDialog($('dlg-settings')); });
    $('set-target').addEventListener('change', onTargetChange);
    $('btn-export').addEventListener('click', onExport);
    $('btn-old').addEventListener('click', onOld);
    $('file-import').addEventListener('change', onImportFile);
    $('btn-import').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); $('file-import').click(); }
    });
    $('dlg-settings').addEventListener('click', closeOnBackdrop);
    $('dlg-settings').addEventListener('close', afterDialogClosed);

    $('install-continue').addEventListener('click', onInstallContinue);
    $('install-now').addEventListener('click', onInstallNow);
    $('install-copy').addEventListener('click', onCopyCode);
    $('install-banner').addEventListener('click', onBanner);
    window.addEventListener('beforeinstallprompt', function (ev) {
      if (!isAndroid()) return;   // am Computer macht der Browser das selbst
      ev.preventDefault();
      installEvent = ev;
      if (!$('install').hidden) renderGuide();
    });
    window.addEventListener('appinstalled', onInstalled);

    if (isIOS() && isStandalone()) onSchemeChange();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('pageshow', onShow);
    window.addEventListener('focus', onFocus);
    window.addEventListener('storage', function (ev) {
      if (!ev.key || ev.key === G.KEY) loadFamily();
      if (!ev.key || ev.key === L.KEY || ev.key === G.KEY) refresh();
    });
    window.addEventListener('error', function (ev) {
      var src = ev && ev.filename ? String(ev.filename) : '';
      if (/\/(app|logic)\.js/.test(src)) {
        showError('Da ist etwas schiefgelaufen. Bitte die App schließen und neu öffnen. Die Einträge bleiben erhalten.');
      }
    });
  }

  function init() {
    store = getStore();
    if (!store) {
      showError('Dieses Gerät lässt die App gerade nichts speichern. Tipp: In den Safari-Einstellungen „Alle Cookies blockieren“ ausschalten.');
    } else {
      var res = L.load(store);
      db = res.db;
      if (res.tooNew) showError(errorText({ code: 'too-new' }));
      if (res.corrupt !== null && res.source !== 'main') {
        // Den unlesbaren Stand aufheben (falls sich daraus noch etwas retten lässt), dann sauber weiterarbeiten
        try {
          var rescueKey = L.KEY_RESCUE;
          var kept = store.getItem(rescueKey);
          if (kept !== null && kept !== res.corrupt) rescueKey += '.' + Date.now();
          if (kept !== res.corrupt) store.setItem(rescueKey, res.corrupt);
        } catch (e) { /* egal */ }
        try { L.save(store, db, { allowShrink: true }); } catch (e) { /* zeigt sich beim nächsten Speichern */ }
        if (res.source === 'prev') toast('Die Einträge wurden wiederhergestellt.');
        else showError('Die gespeicherten Daten waren beschädigt. Falls du eine Sicherung hast: Einstellungen → Sicherung einlesen.');
      }
      if (isStandalone() || hasData()) askPersist();
    }
    if (tooOld()) showError(tooOldText());
    loadFamily();
    bind();
    renderAll();
    setInterval(tick, 1000);
    registerWorker();
    setupInstall();
    checkInvite();
    syncSoon(0);
  }

  init();
})();
