/* Baby-Tagebuch – bebilderte Anleitung: Wie kommt die App auf den Home-Bildschirm?
   Jedes Gerät und jeder Browser bekommt die Schritte, die dort wirklich zu sehen sind, je Schritt ein Bild mit der
   Stelle zum Tippen. Die Bilder sind keine Fotos, sondern gezeichnet: Sie passen sich hell/dunkel an und gehen offline.
   Quellen der Schritte: Apple-Benutzerhandbuch (iOS 18, 26, 27), Google-Hilfe zu Chrome, iPhone-Simulator (iOS 27).
   detect() und plan() kommen ohne Seite aus und werden in werkzeuge/test-logik.mjs geprüft. */
(function (root) {
  'use strict';

  var BUILD = '2.0.0-12aeaf40';   // setzt werkzeuge/version.mjs

  /* ---------- Welches Gerät, welcher Browser? ---------- */

  // nav = { userAgent, platform, maxTouchPoints }
  // Rückgabe { os: 'ios' | 'android' | '', pad, browser, version, safariOnly }
  // version = iOS-Fassung (0 = unbekannt); safariOnly = nur Safari kann hier etwas auf den Home-Bildschirm legen
  function detect(nav) {
    var ua = String(nav.userAgent || '');
    var pad = /iPad/.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1 && !/iPhone/.test(ua));
    var os = pad || /iPhone|iPod/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : '';
    var m, browser = 'andere', version = 0, minor = 0;
    if (os === 'ios') {
      if (/CriOS\//.test(ua)) browser = 'chrome';
      else if (/EdgiOS\//.test(ua)) browser = 'edge';
      else if (/FxiOS\//.test(ua)) browser = 'firefox';
      else if (/OPT\/|OPiOS\/|DuckDuckGo\/|Ddg\/|GSA\/|YaBrowser\//.test(ua)) browser = 'andere';
      else if (/FBAN|FBAV|Instagram|Line\/|MicroMessenger|Snapchat|TikTok|musical_ly|LinkedInApp|Pinterest/.test(ua) || !/Safari\//.test(ua)) browser = 'inapp';
      else browser = 'safari';
      // Seit iOS 26 steht im Text „OS 18_…“ fest; die echte Fassung verrät nur Safari mit „Version/…“
      m = (browser === 'safari' && /Version\/(\d+)\.?(\d*)/.exec(ua)) || / OS (\d+)_(\d+)/.exec(ua);
      if (m) { version = Number(m[1]); minor = Number(m[2]); }
      if (browser !== 'safari' && version === 18 && minor >= 6) version = 26;
    } else if (os === 'android') {
      if (/; wv\)|FBAN|FBAV|Instagram|Line\/|MicroMessenger|Snapchat|TikTok/.test(ua)) browser = 'inapp';
      else if (/SamsungBrowser\//.test(ua)) browser = 'samsung';
      else if (/EdgA\//.test(ua)) browser = 'edge';
      else if (/Firefox\//.test(ua)) browser = 'firefox';
      else if (/OPR\//.test(ua)) browser = 'andere';
      else if (/Chrome\//.test(ua)) browser = 'chrome';
    }
    // Andere Browser dürfen das erst seit iOS 16.4, Apps mit eingebautem Browser gar nicht
    var old = version > 0 && (version < 16 || (version === 16 && minor < 4));
    return { os: os, pad: pad, browser: browser, version: version, safariOnly: os === 'ios' && browser !== 'safari' && (old || browser === 'inapp') };
  }

  var NAMES = { safari: 'Safari', chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', samsung: 'Samsung Internet' };

  /* ---------- Schritte ----------
     say = Text (Zeichenketten, { b: fett }, { i: Symbol }), aside = kleiner Zusatz, pic = Bild */

  // opts: { invited: kommt über eine Einladung, button: Android bietet das Hinzufügen selbst an }
  function plan(where, opts) {
    var o = opts || {}, s = [], fresh = where.version === 0 || where.version >= 26;
    function step(say, pic, aside) { s.push({ say: say, pic: pic, aside: aside || '' }); }

    if (where.os === 'ios') {
      if (where.safariOnly) {
        step(['Tippe auf diesen Knopf'], 'knopf');
        step(['Öffne ', { b: 'Safari' }], 'safariApp');
        step(['Halte dort die Adresse gedrückt und tippe auf ', { b: 'Einsetzen und öffnen' }], 'einsetzen', 'In Safari geht es dann mit Bildern weiter.');
        return { name: '', viaSafari: true, steps: s };
      }
      if (where.pad) step(['Tippe oben rechts auf ', { i: 'teilen' }], 'ipad');
      else if (where.browser === 'safari' && where.version >= 27) {
        step(['Tippe unten in der Adresse auf ', { i: 'seitenmenue' }], 'safari27', 'Siehst du unten gleich dieses Zeichen: {teilen}? Dann tippe darauf, weiter mit Schritt 3.');
        step(['Tippe auf ', { b: 'Teilen' }], 'menue27');
      } else if (where.browser === 'safari' && where.version >= 26) {
        step(['Tippe unten rechts auf ', { i: 'punkte' }], 'safari26', 'Siehst du unten gleich dieses Zeichen: {teilen}? Dann tippe darauf, weiter mit Schritt 3.');
        step(['Tippe auf ', { b: 'Teilen' }], 'menue26');
      } else if (where.browser === 'safari') step(['Tippe unten in der Mitte auf ', { i: 'teilen' }], 'safari18');
      else if (where.browser === 'chrome') step(['Tippe neben der Adresse auf ', { i: 'teilen' }], 'chrome');
      else step(['Tippe in deinem Browser auf ', { i: 'teilen' }], 'teilen', 'Das Zeichen steht neben der Adresse oder im Menü {punkte}. Findest du es nicht, öffne den Link in Safari.');
      if (fresh) {
        step(['Tippe unten rechts auf ', { b: 'Mehr anzeigen' }], 'mehr', 'Fehlt der Knopf? Dann einfach nach unten wischen.');
        step(['Tippe auf ', { b: 'Zum Home-Bildschirm' }], 'liste');
      } else step(['Tippe auf ', { b: 'Zum Home-Bildschirm' }], 'liste18', 'Dafür musst du etwas nach unten wischen.');
      step(['Tippe oben rechts auf ', { b: 'Hinzufügen' }], fresh ? 'hinzu' : 'hinzu18', fresh ? 'Ist der Knopf noch grau, kurz warten. „Als Web-App öffnen“ bleibt eingeschaltet.' : '');
      step(o.invited ? ['Öffne das neue Symbol und tippe an, ', { b: 'wer du bist' }, '. Fertig!'] : ['Öffne die App ab jetzt über das ', { b: 'neue Symbol' }], o.invited ? 'symbolName' : 'symbol');
      return { name: NAMES[where.browser] || '', viaSafari: false, steps: s };
    }

    if (where.os === 'android') {
      if (where.browser === 'inapp') {
        step(['Öffne den Link zuerst in ', { b: 'Chrome' }], 'inapp', 'Tippe dazu auf {punkteHoch}, dann auf „In Chrome öffnen“ oder „Im Browser öffnen“. Dort geht es weiter.');
        return { name: '', viaSafari: false, steps: s };
      }
      if (o.button) {
        step(['Tippe auf diesen Knopf'], 'knopf');
        step(['Tippe auf ', { b: 'Installieren' }], 'aFrage');
      }
      else if (where.browser === 'samsung') {
        step(['Tippe unten rechts auf ', { i: 'seitenmenueS' }], 'samsung');
        step(['Tippe auf ', { b: 'Seite hinzufügen zu' }, ', dann auf ', { b: 'Startbildschirm' }], 'sMenue');
        step(['Tippe auf ', { b: 'Hinzufügen' }], 'sFrage');
      } else {
        step(['Tippe oben rechts auf ', { i: 'punkteHoch' }], 'android');
        step(['Tippe auf ', { b: 'Zum Startbildschirm hinzufügen' }], 'aMenue', 'Manchmal heißt es auch „App installieren“.');
        step(['Tippe auf ', { b: 'Installieren' }], 'aFrage');
      }
      step(['Öffne die App ab jetzt über das ', { b: 'neue Symbol' }], 'symbol');
      return { name: NAMES[where.browser] || '', viaSafari: false, steps: s };
    }
    return { name: '', viaSafari: false, steps: s };
  }

  /* ---------- Bilder ---------- */

  var ICONS = {
    teilen: 'M12 3.5v11M8 7.5l4-4 4 4M8 10.5H6.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H16',
    seitenmenue: 'M4 7h16M4 12h16M4 17h10',
    seitenmenueS: 'M4 7h16M4 12h16M4 17h16',
    zurueck: 'M15 5l-7 7 7 7',
    vor: 'M9 5l7 7-7 7',
    neu: 'M19 12a7 7 0 1 1-2.1-5M19.5 3.5V8H15',
    tabs: 'M6.5 8.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM8.5 8.5v-2a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2',
    buch: 'M12 6.5C10 5 7 4.6 3.5 5v13c3.5-.4 6.5 0 8.5 1.5 2-1.5 5-1.9 8.5-1.5V5C17 4.6 14 5 12 6.5zM12 6.5v13',
    plusFeld: 'M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM12 8.5v7M8.5 12h7',
    plus: 'M12 5v14M5 12h14',
    runter: 'M6 9.5l6 6 6-6',
    kreuz: 'M6 6l12 12M18 6L6 18',
    haus: 'M4 11.5L12 4.5l8 7M6.5 10v9h11v-9',
    handyPlus: 'M15 3.5H8a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V13M18 4v6M15 7h6',
    pfeil: 'M5 12h13M13 7l5 5-5 5',
    ablage: 'M9 4h6v3.5H9zM9 5.5H7a1.5 1.5 0 0 0-1.5 1.5v11.5A1.5 1.5 0 0 0 7 20h10a1.5 1.5 0 0 0 1.5-1.5V7A1.5 1.5 0 0 0 17 5.5h-2',
    kompass: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17zM16.2 7.8l-2.6 5.8-5.8 2.6 2.6-5.8z',
    hand: 'M6 14V4a2 2 0 0 1 4 0v6V9a2 2 0 0 1 4 0v1a2 2 0 0 1 4 0v1a2 2 0 0 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82zM10 9v3.5M14 10v2.5M18 11v1.5'
  };
  var DOTS = { punkte: [[5, 12], [12, 12], [19, 12]], punkteHoch: [[12, 5], [12, 12], [12, 19]] };
  var SVG = 'http://www.w3.org/2000/svg';

  function icon(name, cls) {
    var svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'ico' + (cls ? ' ' + cls : ''));
    if (DOTS[name]) {
      DOTS[name].forEach(function (p) {
        var c = document.createElementNS(SVG, 'circle');
        c.setAttribute('cx', p[0]);
        c.setAttribute('cy', p[1]);
        c.setAttribute('r', 1.9);
        c.setAttribute('class', 'fill');
        svg.appendChild(c);
      });
    } else {
      var d = document.createElementNS(SVG, 'path');
      d.setAttribute('d', ICONS[name]);
      svg.appendChild(d);
    }
    return svg;
  }

  // h('klasse', Kind, Kind …) – Text oder Element
  function h(cls) {
    var n = document.createElement('span');
    n.className = cls;
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) n.appendChild(typeof arguments[i] === 'string' ? document.createTextNode(arguments[i]) : arguments[i]);
    return n;
  }

  // Hier tippen: Ring und Finger
  function hit(node) {
    node.classList.add('hit');
    node.appendChild(icon('hand', 'hand'));
    return node;
  }

  var APP = 'Tagebuch';   // so heißt die App unter dem neuen Symbol (index.html, manifest.webmanifest)

  function appIcon() {
    var img = document.createElement('img');
    img.src = 'icon-192.png';
    img.alt = '';
    img.className = 'p-app';
    return img;
  }

  function gap() { return h('p-gap'); }
  function lines(n) { var b = h('p-lines'); for (var i = 0; i < n; i++) b.appendChild(h('p-line')); return b; }
  function row(iconName, label, isHit, iconRight) {
    var r = h('p-row' + (iconRight ? ' right' : ''), icon(iconName), h('p-label', label));
    return isHit ? hit(r) : r;
  }
  function blind() { return h('p-row blind', h('p-dot'), h('p-line')); }

  // Ausschnitt vom Handy: „oben“ zeigt die obere Kante, „unten“ die untere, „mitte“ keine
  function phone(edge) {
    var p = h('p-phone');
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) p.appendChild(arguments[i]);
    return h('pic ' + edge, p);
  }
  function status() { return h('p-status', h('p-time', '9:41'), h('p-island'), h('p-battery')); }

  var PICS = {
    safari27: function (host) {
      return phone('unten', lines(2), h('p-bar', h('p-round dim', icon('zurueck')), h('p-addr', hit(h('p-key', icon('seitenmenue'))), h('p-host', host)), h('p-round dim', icon('tabs'))));
    },
    safari26: function (host) {
      return phone('unten', lines(2), h('p-bar', h('p-round dim', icon('zurueck')), h('p-addr', h('p-host', host), h('p-key dim', icon('neu'))), hit(h('p-round', icon('punkte')))));
    },
    safari18: function (host) {
      return phone('unten', lines(1), h('p-bar flat', h('p-addr', h('p-host', host))), h('p-tools', h('p-key dim', icon('zurueck')), h('p-key dim', icon('vor')), hit(h('p-key', icon('teilen'))), h('p-key dim', icon('buch')), h('p-key dim', icon('tabs'))));
    },
    menue27: function () { return phone('mitte', h('p-menu links', blind(), row('teilen', 'Teilen', true), blind())); },
    menue26: function () { return phone('mitte', h('p-menu rechts', blind(), row('teilen', 'Teilen', true), blind())); },
    chrome: function (host) {
      return phone('oben', status(), h('p-bar', hit(h('p-key', icon('teilen'))), h('p-addr', h('p-host', host)), h('p-key dim', icon('punkte'))), lines(2));
    },
    ipad: function (host) {
      return phone('oben breit', h('p-bar', h('p-key dim', icon('zurueck')), h('p-addr', h('p-host', host)), hit(h('p-key', icon('teilen'))), h('p-key dim', icon('plus')), h('p-key dim', icon('tabs'))), lines(2));
    },
    teilen: function (host) { return phone('oben', status(), h('p-bar', h('p-addr', h('p-host', host)), hit(h('p-key', icon('teilen')))), lines(2)); },
    inapp: function () { return phone('mitte', h('p-menu rechts weit', blind(), hit(h('p-row', icon('pfeil'), h('p-label', 'Im Browser öffnen'))), blind())); },
    mehr: function () {
      return phone('unten', h('p-sheet', h('p-four', h('p-act', h('p-disc'), h('p-line')), h('p-act', h('p-disc'), h('p-line')), h('p-act', h('p-disc'), h('p-line')),
        h('p-act', hit(h('p-disc on', icon('runter'))), h('p-cap', 'Mehr anzeigen')))));
    },
    liste: function () { return phone('mitte', h('p-sheet', blind(), row('plusFeld', 'Zum Home-Bildschirm', true), blind())); },
    liste18: function () { return phone('mitte', h('p-sheet', blind(), row('plusFeld', 'Zum Home-Bildschirm', true, true), blind())); },
    hinzu: function () {
      return phone('mitte', h('p-sheet', h('p-head', h('p-round', icon('kreuz')), gap(), hit(h('p-blue', 'Hinzufügen'))), h('p-row', appIcon(), h('p-label', APP)),
        h('p-row', h('p-label', 'Als Web-App öffnen'), gap(), h('p-switch'))));
    },
    hinzu18: function () {
      return phone('mitte', h('p-sheet', h('p-head', h('p-link', 'Abbrechen'), gap(), hit(h('p-link strong', 'Hinzufügen'))), h('p-row', appIcon(), h('p-label', APP))));
    },
    safariApp: function () { return phone('mitte', h('p-home', h('p-tile'), hit(h('p-tile mine', h('p-safari', icon('kompass')), h('p-cap', 'Safari'))), h('p-tile'), h('p-tile'))); },
    einsetzen: function () { return phone('mitte', h('p-menu', blind(), row('ablage', 'Einsetzen und öffnen', true)), h('p-addr', h('p-host', 'Adresse'))); },
    symbol: function () { return phone('mitte', h('p-home', h('p-tile'), h('p-tile'), hit(h('p-tile mine', appIcon(), h('p-cap', APP))), h('p-tile'))); },
    symbolName: function () {
      return phone('mitte', h('p-home', hit(h('p-tile mine', appIcon(), h('p-cap', APP))), icon('pfeil', 'p-arrow'), h('p-names', h('p-name', 'Mama'), h('p-name', 'Papa'), h('p-name on', 'Oma'), h('p-name', 'Opa'))));
    },
    android: function (host) {
      return phone('oben', status(), h('p-bar', h('p-key dim', icon('haus')), h('p-addr', h('p-host', host)), h('p-key dim', icon('plus')), hit(h('p-key', icon('punkteHoch')))), lines(2));
    },
    aMenue: function () { return phone('mitte', h('p-menu rechts weit', blind(), row('handyPlus', 'Zum Startbildschirm hinzufügen', true), blind())); },
    aFrage: function () {
      return phone('mitte', h('p-ask', h('p-row', appIcon(), h('p-label', APP)), h('p-foot', gap(), h('p-link', 'Abbrechen'), hit(h('p-link strong', 'Installieren')))));
    },
    samsung: function (host) {
      return phone('unten', lines(1), h('p-bar flat', h('p-addr', h('p-host', host))), h('p-tools', h('p-key dim', icon('zurueck')), h('p-key dim', icon('vor')), h('p-key dim', icon('haus')), h('p-key dim', icon('tabs')), hit(h('p-key', icon('seitenmenueS')))));
    },
    sMenue: function () { return phone('mitte', h('p-sheet', blind(), row('plus', 'Seite hinzufügen zu', true), blind())); },
    sFrage: function () {
      return phone('mitte', h('p-ask', h('p-row', appIcon(), h('p-label', APP)), h('p-foot', gap(), h('p-link', 'Abbrechen'), hit(h('p-link strong', 'Hinzufügen')))));
    }
  };

  /* ---------- Auf die Seite bringen ---------- */

  // Text mit Symbolen: „… {teilen} …“ im Zusatz, { i: … } im Hauptsatz
  function write(node, parts) {
    parts.forEach(function (p) {
      if (typeof p === 'string') node.appendChild(document.createTextNode(p));
      else if (p.b) { var b = document.createElement('b'); b.textContent = p.b; node.appendChild(b); }
      else node.appendChild(h('inline-ico', icon(p.i)));
    });
  }

  function split(text) {
    return text.split(/(\{\w+\})/).map(function (t) { var m = /^\{(\w+)\}$/.exec(t); return m ? { i: m[1] } : t; }).filter(Boolean);
  }

  // Was die Symbole im Satz für Vorleseprogramme heißen
  var SPOKEN = { teilen: 'Teilen', seitenmenue: 'drei Striche', seitenmenueS: 'drei Striche', punkte: 'drei Punkte', punkteHoch: 'drei Punkte' };

  // button = der echte Knopf („Jetzt hinzufügen“ an Android, „Link kopieren“ auf dem Weg zu Safari), steht dann im ersten Schritt
  function render(list, p, host, button) {
    list.textContent = '';
    p.steps.forEach(function (s, n) {
      var li = document.createElement('li'), say = document.createElement('p'), text = document.createElement('span');
      say.className = 'say';
      say.appendChild(h('num', String(n + 1)));
      write(text, s.say);
      say.appendChild(text);
      li.appendChild(say);
      if (s.pic === 'knopf') li.appendChild(button);
      else {
        var pic = PICS[s.pic](host);
        pic.setAttribute('aria-hidden', 'true');
        li.appendChild(pic);
      }
      if (s.aside) {
        var a = document.createElement('p');
        a.className = 'aside';
        write(a, split(s.aside));
        li.appendChild(a);
      }
      li.querySelectorAll('.inline-ico').forEach(function (i, k) {
        var names = s.say.concat(split(s.aside)).filter(function (x) { return x && x.i; });
        i.setAttribute('role', 'img');
        i.setAttribute('aria-label', SPOKEN[names[k].i] || '');
      });
      list.appendChild(li);
    });
  }

  var api = { BUILD: BUILD, detect: detect, plan: plan, render: render, PICS: Object.keys(PICS) };
  root.StillenAnleitung = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
