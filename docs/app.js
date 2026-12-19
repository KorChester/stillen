/* Stillen – Oberfläche */
(function () {
  'use strict';

  var L = window.StillenLogic;
  var VERSION = '1.0.0';
  var DAYS_STEP = 7;

  var store = null;
  var db = L.emptyDb();
  var daysShown = DAYS_STEP;
  var lastDayKey = '';
  var guardUntil = 0;
  var toastTimer = 0;
  var toastUndo = null;
  var edit = null;
  var persistAsked = false;

  function $(id) { return document.getElementById(id); }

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
    var fresh = L.load(store).db;
    var result = fn(fresh);
    if (!result) {
      db = L.load(store).db;
      renderAll();
      return false;
    }
    try {
      L.save(store, fresh, opts);
    } catch (e) {
      showError(errorText(e));
      db = L.load(store).db;
      renderAll();
      return undefined;
    }
    db = fresh;
    clearError();
    renderAll();
    askPersist();
    return result;
  }

  function refresh() {
    if (store) db = L.load(store).db;
    renderAll();
  }

  function askPersist() {
    if (persistAsked) return;
    persistAsked = true;
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persisted().then(function (p) {
          if (!p) return navigator.storage.persist();
        }).catch(function () {});
      }
    } catch (e) { /* nicht schlimm */ }
  }

  /* ---------- Anzeige ---------- */

  function renderAll() {
    var now = Date.now();
    renderHero(now);
    renderList(now);
  }

  function renderHero(now) {
    var r = db.running;
    var hero = $('hero');
    show($('idle'), !r);
    show($('running'), !!r);
    hero.classList.toggle('is-running', !!r);
    show($('ic-play'), !r);
    show($('ic-stop'), !!r);
    setText($('btn-main-label'), r ? 'Fertig' : 'Stillen starten');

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
      setText($('idle-label'), 'Willkommen');
      setText($('idle-big'), 'Noch keine Einträge');
      setText($('idle-detail'), 'Tippe unten auf „Stillen starten“, sobald du anlegst.');
      show($('idle-next'), false);
      return;
    }
    var e = info.last;
    setText($('idle-label'), 'Seit dem letzten Anlegen');
    setText($('idle-big'), L.sinceText(info.since));
    var detail = L.dayLabel(e.start, now) + ' ' + L.clock(e.start) + ' – ' + L.clock(e.end) +
      ' · ' + L.durText(L.minutesBetween(e.start, e.end));
    if (e.side) detail += ' · ' + L.sideText(e.side, true);
    setText($('idle-detail'), detail);
    if (info.next) {
      setText($('idle-next'), info.overdue ? 'Fällig seit etwa ' + L.clock(info.next) : 'Nächstes etwa um ' + L.clock(info.next));
    }
    show($('idle-next'), !!info.next);
  }

  function renderList(now) {
    lastDayKey = L.dateValue(now);
    var res = L.groupDays(db.entries, now, daysShown);
    var frag = document.createDocumentFragment();

    if (!res.groups.length) {
      frag.appendChild(el('p', 'list-empty', 'Hier erscheinen die Einträge. Frühere Zeiten kannst du über „Nachtragen“ eintragen.'));
    } else {
      var cols = el('div', 'cols');
      cols.setAttribute('aria-hidden', 'true');
      cols.appendChild(el('span', '', 'Zeit'));
      cols.appendChild(el('span', '', 'Dauer'));
      cols.appendChild(el('span', '', 'Seite'));
      cols.appendChild(el('span', '', 'Abstand'));
      frag.appendChild(cols);

      res.groups.forEach(function (g) {
        var day = el('section', 'day');
        var head = el('div', 'day-head');
        head.appendChild(el('h3', 'day-title', g.label));
        head.appendChild(el('span', 'day-count', g.rows.length + ' Mal'));
        day.appendChild(head);
        var rows = el('div', 'day-rows');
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
          rows.appendChild(b);
        });
        day.appendChild(rows);
        frag.appendChild(day);
      });
    }

    var list = $('list');
    list.textContent = '';
    list.appendChild(frag);
    show($('btn-more'), res.more);
    show($('backup-line'), db.entries.length > 0);
    setText($('backup-when'), 'Zuletzt gesichert: ' + L.backupText(db.lastBackup, now) + ' ·');
  }

  function tick() {
    var now = Date.now();
    if (L.dateValue(now) !== lastDayKey) renderList(now);
    renderHero(now);
  }

  /* ---------- Kurzmeldung mit „Rückgängig“ ---------- */

  function toast(text, undo) {
    clearTimeout(toastTimer);
    toastUndo = undo || null;
    setText($('toast-text'), text);
    show($('toast-undo'), !!undo);
    show($('toast'), true);
    toastTimer = setTimeout(hideToast, undo ? 6000 : 3500);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastUndo = null;
    show($('toast'), false);
  }

  function onUndo() {
    var fn = toastUndo;
    hideToast();
    if (fn) fn();
  }

  // Gefährliche Knöpfe brauchen zwei Tipps (der zweite frühestens nach 0,4 s).
  function twoTap(btn, label, armedLabel, action) {
    var now = Date.now();
    if (btn.getAttribute('data-armed') === '1') {
      if (now - Number(btn.getAttribute('data-armed-at')) < 400) return;
      disarm(btn, label);
      action();
      return;
    }
    btn.setAttribute('data-armed', '1');
    btn.setAttribute('data-armed-at', String(now));
    btn.textContent = armedLabel;
    btn.classList.add('armed');
    clearTimeout(btn._disarm);
    btn._disarm = setTimeout(function () { disarm(btn, label); }, 3500);
  }

  function disarm(btn, label) {
    clearTimeout(btn._disarm);
    btn.removeAttribute('data-armed');
    btn.textContent = label;
    btn.classList.remove('armed');
  }

  /* ---------- Starten und Stoppen ---------- */

  function guard() {
    var now = Date.now();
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

  function startFeeding() {
    var now = Date.now();
    mutate(function (d) { return L.startRunning(d, now); });
  }

  function stopFeeding() {
    var now = Date.now();
    var before = null;
    var entry = mutate(function (d) {
      if (d.running) before = { start: d.running.start, side: d.running.side };
      return L.stopRunning(d, now);
    });
    if (!entry) return;
    if (entry.end - entry.start > L.LONG) {
      openEdit('entry', entry.id, 'long');
      return;
    }
    toast('Gespeichert · ' + L.durText(L.minutesBetween(entry.start, entry.end)), function () {
      mutate(function (d) {
        if (d.running || !L.getEntry(d, entry.id)) return false;
        L.deleteEntry(d, entry.id);
        return L.restoreRunning(d, before);
      });
    });
  }

  function onDiscard() {
    twoTap($('btn-discard'), 'Verwerfen', 'Wirklich verwerfen?', function () {
      var removed = null;
      var ok = mutate(function (d) { removed = L.discardRunning(d); return !!removed; });
      if (ok && removed) {
        toast('Verworfen', function () {
          mutate(function (d) { return L.restoreRunning(d, removed); });
        });
      }
    });
  }

  function onSide(which) {
    mutate(function (d) { return L.toggleRunningSide(d, which); });
  }

  /* ---------- Fenster ---------- */

  function openDialog(dlg) {
    if (dlg.open) return;
    try {
      dlg.showModal();
    } catch (e) {
      dlg.setAttribute('open', '');
    }
    document.documentElement.classList.add('modal-open');
  }

  function closeDialog(dlg) {
    if (dlg.open) {
      try { dlg.close(); } catch (e) { dlg.removeAttribute('open'); }
    }
    afterDialogClosed();
  }

  function afterDialogClosed() {
    if (!document.querySelector('dialog[open]')) document.documentElement.classList.remove('modal-open');
  }

  function closeOnBackdrop(ev) {
    if (ev.target === ev.currentTarget) closeDialog(ev.currentTarget);
  }

  /* ---------- Eintrag ändern / nachtragen ---------- */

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
      touched: false
    };

    setText($('edit-title'), mode === 'new' ? 'Nachtragen' : mode === 'running' ? 'Beginn ändern' : 'Eintrag ändern');
    // defaultValue: iOS-„Zurücksetzen“ springt dann auf die alte Zeit statt auf leer
    setField($('edit-date'), L.dateValue(start));
    $('edit-date').max = L.dateValue(now);
    setField($('edit-start'), L.clock(start));
    setField($('edit-end'), end !== null ? L.clock(end) : '');
    show($('edit-end-field'), mode !== 'running');
    show($('edit-side-row'), mode !== 'running');
    $('edit-form').querySelector('.field-row').classList.toggle('single', mode === 'running');
    renderEditSide();
    show($('edit-delete'), mode === 'entry');
    disarm($('edit-delete'), 'Eintrag löschen');
    var hint = '';
    if (reason === 'long') {
      hint = 'Das waren ' + L.durText(L.minutesBetween(start, end)) +
        '. Falls du vergessen hast zu stoppen: Ende korrigieren und speichern.';
    }
    setText($('edit-hint'), hint);
    show($('edit-hint'), !!hint);
    updateEditPreview();
    openDialog($('dlg-edit'));
  }

  function setField(input, value) {
    input.defaultValue = value;
    input.value = value;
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
      end: edit && edit.mode === 'running' ? null : $('edit-end').value
    };
  }

  function setPreview(text, isError) {
    var p = $('edit-preview');
    setText(p, text);
    p.classList.toggle('error', !!isError);
  }

  function updateEditPreview() {
    if (!edit) return;
    var now = Date.now();
    var r = L.buildTimes(readForm(), edit.original, now);
    if (r.error) {
      setPreview(edit.touched ? r.error : '', true);
      return;
    }
    if (edit.mode === 'running') {
      setPreview('Läuft dann seit ' + L.durText(L.minutesBetween(r.start, now)), false);
      return;
    }
    setPreview('Dauer: ' + L.durText(L.minutesBetween(r.start, r.end)) + (r.nextDay ? ' (endet am nächsten Tag)' : ''), false);
  }

  function onEditInput() {
    if (!edit) return;
    edit.touched = true;
    updateEditPreview();
  }

  function onEditSave(ev) {
    ev.preventDefault();
    if (!edit) return;
    var now = Date.now();
    var r = L.buildTimes(readForm(), edit.original, now);
    if (r.error) {
      edit.touched = true;
      setPreview(r.error, true);
      return;
    }
    var mode = edit.mode, id = edit.id, side = edit.side, before = edit.before;
    var res;
    if (mode === 'running') {
      res = mutate(function (d) {
        if (!d.running || d.running.start === r.start) return false;
        d.running.start = r.start;
        return true;
      });
    } else if (mode === 'new') {
      res = mutate(function (d) { return L.addEntry(d, { start: r.start, end: r.end, side: side }) || false; });
    } else {
      res = mutate(function (d) { return L.updateEntry(d, id, { start: r.start, end: r.end, side: side }) || false; });
    }
    if (res === undefined) {
      setPreview('Konnte nicht speichern. Bitte noch einmal versuchen.', true);
      return;
    }
    closeDialog($('dlg-edit'));
    if (mode === 'new' && res) {
      var added = res;
      toast('Nachgetragen · ' + L.durText(L.minutesBetween(added.start, added.end)), function () {
        mutate(function (d) { return L.deleteEntry(d, added.id) ? true : false; });
      });
    } else if (mode === 'entry' && res && before) {
      toast('Gespeichert', function () {
        mutate(function (d) { return L.updateEntry(d, before.id, before) ? true : false; });
      });
    }
  }

  function onEditDelete() {
    twoTap($('edit-delete'), 'Eintrag löschen', 'Wirklich löschen?', function () {
      if (!edit || !edit.id) return;
      var id = edit.id;
      var removed = null;
      var ok = mutate(function (d) { removed = L.deleteEntry(d, id); return !!removed; });
      if (ok === undefined) {
        setPreview('Konnte nicht löschen. Bitte noch einmal versuchen.', true);
        return;
      }
      closeDialog($('dlg-edit'));
      if (removed) {
        toast('Gelöscht', function () {
          mutate(function (d) { return L.addEntry(d, removed) ? true : false; });
        });
      }
    });
  }

  function onEditSide(which) {
    if (!edit) return;
    edit.side = L.toggleSide(edit.side, which);
    renderEditSide();
  }

  /* ---------- Einstellungen und Sicherung ---------- */

  function openSettings() {
    hideToast();
    $('set-target').value = String(db.settings.target);
    setImportStatus('', false);
    renderSettingsInfo();
    openDialog($('dlg-settings'));
  }

  function renderSettingsInfo() {
    var now = Date.now();
    var n = db.entries.length;
    setText($('info-backup'), 'Zuletzt gesichert: ' + L.backupText(db.lastBackup, now));
    setText($('info-count'), n ? n + (n === 1 ? ' Eintrag' : ' Einträge') + ' seit ' + L.longDate(db.entries[n - 1].start) : 'Noch keine Einträge');
    setText($('info-version'), 'Version ' + VERSION);
    try {
      if (window.caches) {
        caches.keys().then(function (keys) {
          var k = keys.filter(function (x) { return x.indexOf('stillen-') === 0; }).sort().pop();
          if (k) setText($('info-version'), 'Version ' + k.replace('stillen-', ''));
        }).catch(function () {});
      }
    } catch (e) { /* egal */ }
    try {
      if (navigator.storage && navigator.storage.persisted) {
        navigator.storage.persisted().then(function (p) {
          setText($('info-storage'), p ? 'Speicher: dauerhaft geschützt' : 'Speicher: Standard');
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

  function markBackup(now) {
    mutate(function (d) { d.lastBackup = now; return true; });
    renderSettingsInfo();
  }

  function onExport() {
    var now = Date.now();
    var text = L.makeBackup(db, now);
    var name = 'Stillen-Sicherung-' + L.dateValue(now) + '.json';
    var file = null;
    try { file = new File([text], name, { type: 'application/json' }); } catch (e) { file = null; }
    var canShare = false;
    try { canShare = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { canShare = false; }
    if (canShare) {
      navigator.share({ files: [file] }).then(function () {
        markBackup(now);
        setImportStatus('Sicherung erstellt.', false);
      }, function (err) {
        if (err && err.name === 'AbortError') return;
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
      setImportStatus('Sicherung als Datei gespeichert.', false);
    } catch (e) {
      setImportStatus('Sicherung hat nicht geklappt.', true);
    }
  }

  function setImportStatus(text, isError) {
    var p = $('import-status');
    setText(p, text);
    p.classList.toggle('error', !!isError);
  }

  function onImportFile() {
    var input = $('file-import');
    var file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      input.value = '';
      setImportStatus('Diese Datei ist zu groß für eine Stillen-Sicherung.', true);
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      input.value = '';
      var parsed = L.parseBackup(String(reader.result || ''));
      if (parsed.error) {
        setImportStatus('Das ist keine Stillen-Sicherung.', true);
        return;
      }
      var added = 0;
      var res = mutate(function (d) {
        added = L.mergeEntries(d, parsed.entries);
        var changed = added > 0;
        if (!d.settings.target && parsed.target) { d.settings.target = parsed.target; changed = true; }
        return changed;
      });
      if (res === undefined) {
        setImportStatus('Konnte die Sicherung nicht übernehmen.', true);
        return;
      }
      $('set-target').value = String(db.settings.target);
      renderSettingsInfo();
      if (added > 0) setImportStatus(added + (added === 1 ? ' Eintrag' : ' Einträge') + ' übernommen.', false);
      else setImportStatus('Alles schon da – nichts Neues in der Sicherung.', false);
    };
    reader.onerror = function () {
      input.value = '';
      setImportStatus('Die Datei konnte nicht gelesen werden.', true);
    };
    reader.readAsText(file);
  }

  /* ---------- Home-Bildschirm ---------- */

  function isIOS() {
    var ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isStandalone() {
    if (window.navigator.standalone === true) return true;
    try {
      return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches;
    } catch (e) {
      return false;
    }
  }

  function setupInstall() {
    if (!isIOS() || isStandalone()) return;
    var dismissed = false;
    try { dismissed = window.sessionStorage.getItem('stillen.browser') === '1'; } catch (e) { dismissed = false; }
    show($('install'), !dismissed);
    show($('install-banner'), dismissed);
  }

  function registerWorker() {
    if (!('serviceWorker' in navigator)) return;
    var h = location.hostname;
    if (location.protocol !== 'https:' && h !== 'localhost' && h !== '127.0.0.1') return;
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  /* ---------- Start ---------- */

  function bind() {
    $('btn-main').addEventListener('click', onMain);
    $('btn-settings').addEventListener('click', openSettings);
    $('btn-add').addEventListener('click', function () { openEdit('new'); });
    $('btn-adjust').addEventListener('click', function () { openEdit('running'); });
    $('btn-discard').addEventListener('click', onDiscard);
    $('side-L').addEventListener('click', function () { onSide('L'); });
    $('side-R').addEventListener('click', function () { onSide('R'); });
    $('list').addEventListener('click', function (ev) {
      var t = ev.target;
      var row = t && t.closest ? t.closest('.row') : null;
      if (row) openEdit('entry', row.getAttribute('data-id'));
    });
    $('btn-more').addEventListener('click', function () {
      daysShown += DAYS_STEP * 2;
      renderList(Date.now());
    });
    $('btn-backup-open').addEventListener('click', openSettings);
    $('error-bar').addEventListener('click', clearError);
    $('toast-undo').addEventListener('click', onUndo);

    $('edit-form').addEventListener('submit', onEditSave);
    $('edit-cancel').addEventListener('click', function () { closeDialog($('dlg-edit')); });
    $('edit-delete').addEventListener('click', onEditDelete);
    $('edit-side-L').addEventListener('click', function () { onEditSide('L'); });
    $('edit-side-R').addEventListener('click', function () { onEditSide('R'); });
    ['edit-date', 'edit-start', 'edit-end'].forEach(function (id) {
      $(id).addEventListener('input', onEditInput);
      $(id).addEventListener('change', onEditInput);
    });
    $('dlg-edit').addEventListener('click', closeOnBackdrop);
    $('dlg-edit').addEventListener('close', function () {
      if (!$('dlg-edit').open) edit = null;
      afterDialogClosed();
    });

    $('set-close').addEventListener('click', function () { closeDialog($('dlg-settings')); });
    $('set-target').addEventListener('change', onTargetChange);
    $('btn-export').addEventListener('click', onExport);
    $('file-import').addEventListener('change', onImportFile);
    $('dlg-settings').addEventListener('click', closeOnBackdrop);
    $('dlg-settings').addEventListener('close', afterDialogClosed);

    $('install-continue').addEventListener('click', function () {
      try { window.sessionStorage.setItem('stillen.browser', '1'); } catch (e) { /* egal */ }
      show($('install'), false);
      show($('install-banner'), true);
    });
    $('install-banner').addEventListener('click', function () { show($('install'), true); });

    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', function (ev) {
      if (!ev.key || ev.key === L.KEY) refresh();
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
        try { if (store.getItem(L.KEY_RESCUE) === null) store.setItem(L.KEY_RESCUE, res.corrupt); } catch (e) { /* egal */ }
        try { L.save(store, db, { allowShrink: true }); } catch (e) { /* zeigt sich beim nächsten Speichern */ }
        if (res.source === 'prev') toast('Die Einträge wurden wiederhergestellt.');
        else showError('Die gespeicherten Daten waren beschädigt. Falls du eine Sicherung hast: Einstellungen → Sicherung einlesen.');
      }
      if (isStandalone() || db.entries.length) askPersist();
    }
    bind();
    renderAll();
    setInterval(tick, 1000);
    registerWorker();
    setupInstall();
  }

  init();
})();
