// Spielt die App in einem unsichtbaren Chrome wie am Handy durch: echte Tipps, verstellbare Uhr,
// eigener kleiner Server. Braucht nur Google Chrome und Node.
// Aufruf: node werkzeuge/test-e2e.mjs            (alles)
//         node werkzeuge/test-e2e.mjs Wickeln    (nur Tests, deren Name das Wort enthält)
//         node werkzeuge/test-e2e.mjs --teil=1/8 (einer von acht etwa gleich langen Teilen; Teile laufen gleichzeitig,
//         jeder mit eigenem Server und Chrome. Zusammen sind es genau alle Tests.)
process.env.TZ = 'Europe/Berlin';

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { stamp } from './version.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TEIL = (process.argv.find((a) => a.startsWith('--teil=')) || '--teil=1/1').slice(7).split('/').map(Number);
if (!(TEIL[0] >= 1 && TEIL[0] <= TEIL[1])) { console.error('--teil=1/8 erwartet'); process.exit(2); }
const WEB_PORT = Number(process.env.E2E_WEB_PORT || 3921 + TEIL[0]);
const CDP_PORT = Number(process.env.E2E_CDP_PORT || 9543 + TEIL[0]);
const API_PORT = Number(process.env.E2E_API_PORT || 3960 + TEIL[0]);
const BASE = `http://localhost:${WEB_PORT}/stillen/`;
// Andere Handys: gleiche App unter anderem Namen – der Browser gibt jeder Adresse einen eigenen Speicher
const OMA = `http://oma.localhost:${WEB_PORT}/stillen/`;
const GAST = `http://gast.localhost:${WEB_PORT}/stillen/`;
const FRUEHER = `http://frueher.localhost:${WEB_PORT}/stillen/`;   // das Handy, auf dem noch die alte Fassung läuft
const API = `http://127.0.0.1:${API_PORT}`;
const SHOTS = process.env.E2E_SHOTS || path.join(os.tmpdir(), 'stillen-e2e');
const FILTER = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const KEY = 'stillen.daten.v1';
const MIN = 60000, HOUR = 3600000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = (s) => new Date(s).getTime();
const hhmm = (ms) => new Date(ms).toTimeString().slice(0, 5);
const near = (a, b, tol = 8000) => assert.ok(Math.abs(a - b) <= tol, `${new Date(a).toISOString()} sollte nahe ${new Date(b).toISOString()} sein`);

// Uhr der Seite verstellbar machen (nur „jetzt“; feste Zeitpunkte bleiben, wie sie sind)
const CLOCK = `(() => {
  const R = Date, K = '__qa_offset';
  let off = 0;
  try { off = Number(sessionStorage.getItem(K) || 0); } catch (e) {}
  class D extends R {
    constructor(...a) { if (a.length) super(...a); else super(R.now() + off); }
    static now() { return R.now() + off; }
  }
  window.Date = D;
  const keep = () => { try { sessionStorage.setItem(K, String(off)); } catch (e) {} };
  window.__qa = { set(ms) { off = ms - R.now(); keep(); }, add(ms) { off += ms; keep(); } };
})();`;

/* ---------- Chrome fernsteuern ---------- */

class Tab {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.waiting = new Map();
    this.problems = [];
    ws.addEventListener('message', (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id) {
        const w = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (!w) return;
        if (msg.error) w.reject(new Error(msg.error.message)); else w.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        this.problems.push('Fehler: ' + ((d.exception && d.exception.description) || d.text));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.problems.push('console.error: ' + msg.params.args.map((a) => a.value || a.description).join(' '));
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        this.problems.push('Log: ' + msg.params.entry.text + ' ' + (msg.params.entry.url || ''));
      }
    });
  }

  static async open() {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' });
    const info = await r.json();
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('Keine Verbindung zu Chrome')), { once: true });
    });
    const tab = new Tab(ws);
    tab.id = info.id;
    if (A) Tab.several = true;
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    await tab.send('Log.enable');
    await tab.send('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Berlin' });
    await tab.send('Emulation.setLocaleOverride', { locale: 'de-DE' }).catch(() => {});
    await tab.viewport(375, 812);
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
    return tab;
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  // Führt Testcode aus dieser Datei in der Seite aus (kein fremder Text).
  async js(body) {
    const r = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${body}\n})()`, awaitPromise: true, returnByValue: true, userGesture: true
    });
    if (r.exceptionDetails) {
      throw new Error('In der Seite: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    }
    return r.result.value;
  }

  // insets: Ränder, die ein iPhone für Aussparung, Statusleiste und Home-Balken freihält (env(safe-area-inset-…))
  async viewport(width, height, insets = {}) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
    const full = { top: 0, left: 0, bottom: 0, right: 0, ...insets };
    this.insets = full;
    await this.send('Emulation.setSafeAreaInsetsOverride', { insets: full }).catch(() => { this.insets = null; });
  }

  async ready() {
    for (let i = 0; i < 200; i++) {
      // zweite Zeile: Seiten bis 1.3.9 (die Update-Tests laden echte alte Fassungen)
      const ok = await this.js(`const g = (i) => document.getElementById(i);
        return !window.__alt && document.readyState === 'complete' && !!window.__qa && (g('last-label') ? g('last-label').textContent !== ''
          : !!g('btn-main') && (g('idle-label').textContent !== '' || !g('running').hidden));`).catch(() => false);
      if (ok) return;
      await sleep(50);
    }
    throw new Error('Seite wurde nicht fertig');
  }

  async goto(url = BASE) {
    await this.js('window.__alt = true;').catch(() => {});
    await this.send('Page.navigate', { url });
    await sleep(60);
    await this.ready();
  }

  async reload() {
    await this.js('window.__alt = true;');
    await this.send('Page.reload', { ignoreCache: false });
    await sleep(60);
    await this.ready();
  }

  // Speicher leeren, Uhr stellen, neu laden
  async fresh(when = '2026-12-19T14:00:00', data = null) {
    await this.js(`localStorage.clear(); sessionStorage.removeItem('stillen.browser'); __qa.set(${typeof when === 'number' ? when : ts(when)});
      ${data ? `localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(data))});` : ''}`);
    await this.reload();
    this.problems.length = 0;
  }

  async clock(when) {
    await this.js(`__qa.set(${typeof when === 'number' ? when : ts(when)}); window.dispatchEvent(new Event('focus'));`);
  }

  async advance(ms) {
    await this.js(`__qa.add(${ms}); window.dispatchEvent(new Event('focus'));`);
  }

  async locate(sel) {
    return this.js(`
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return { err: 'nicht gefunden' };
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return { err: 'nicht sichtbar' };
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, w: r.width, h: r.height, ok: !!hit && (hit === el || el.contains(hit)),
        hit: hit ? hit.tagName + (hit.id ? '#' + hit.id : '') + '.' + String(hit.className).trim().split(/\\s+/).join('.') : 'nichts' };`);
  }

  async rawTap(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }

  openDialog() {
    return this.js(`const d = document.querySelector('dialog[open]'); return d ? d.id : '';`);
  }

  // Echter Tipp in die Mitte des Elements. Öffnet oder schließt er ein Fenster, wartet er danach, bis die
  // Stelle des Tipps wieder frei ist (die App sperrt sie kurz gegen Doppeltipps).
  async tap(sel) {
    if (Tab.several) await this.send('Page.bringToFront');   // getippt wird immer in dem Fenster, das vorn ist
    const before = await this.openDialog();
    const p = await this.locate(sel);
    assert.ok(!p.err, `${sel}: ${p.err}`);
    assert.ok(p.ok, `${sel} ist verdeckt von ${p.hit}`);
    await this.rawTap(p.x, p.y);
    await sleep(70);
    const after = await this.openDialog();
    if (after !== before) await sleep(660);
    else if (sel === '#btn-main') await sleep(860);
    return p;
  }

  async fill(sel, value) {
    await this.js(`const el = document.querySelector(${JSON.stringify(sel)});
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));`);
  }

  txt(sel) {
    return this.js(`const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null;`);
  }

  all(sel) {
    return this.js(`return [...document.querySelectorAll(${JSON.stringify(sel)})].map((el) => el.textContent.replace(/\\s+/g, ' ').trim());`);
  }

  val(sel) {
    return this.js(`return document.querySelector(${JSON.stringify(sel)}).value;`);
  }

  shown(sel) {
    return this.js(`const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';`);
  }

  pressed(sel) {
    return this.js(`return document.querySelector(${JSON.stringify(sel)}).getAttribute('aria-pressed') === 'true';`);
  }

  raw(key = KEY) {
    return this.js(`return localStorage.getItem(${JSON.stringify(key)});`);
  }

  async store(key = KEY) {
    const s = await this.raw(key);
    return s === null ? null : JSON.parse(s);
  }

  async key(name, code, text) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
  }

  async shot(name) {
    try {
      fs.mkdirSync(SHOTS, { recursive: true });
      const r = await this.send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(SHOTS, name.replace(/[^\w-]+/g, '_') + '.png');
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      return file;
    } catch (e) {
      return '(kein Bild: ' + e.message + ')';
    }
  }
}

/* ---------- Ablauf ---------- */

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
let A = null;        // Hauptfenster
let api = null, apiDir = null;
const apiEnv = () => ({ ...process.env, PORT: String(API_PORT), STILLEN_DATEN: apiDir, STILLEN_PRO_MINUTE: '100000', STILLEN_ADRESSEN: [BASE, OMA, GAST, FRUEHER].map((u) => new URL(u).origin).join(',') });
function startApi() { api = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], { stdio: 'ignore', env: apiEnv() }); }
async function stopApi() { const done = new Promise((r) => api.once('exit', r)); api.kill('SIGTERM'); await done; }
// Befehl an den Test-Server; liefert die ausgegebenen Codes: { nr, code, read }
function serverCommand(...args) {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'server', 'server.mjs'), ...args], { encoding: 'utf8', env: apiEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
  const c = out.match(/[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}/g);
  return { nr: (/Familie (\d+) angelegt/.exec(out) || [])[1], code: c[0], read: c[1] };
}
const newFamily = () => serverCommand('familie', 'Test');
let server = null, chrome = null, profile = null;
let site = null;     // Kopie von docs/, die der Testserver ausliefert (Tests dürfen sie verändern)
const REAL_API = 'https://stillen.physiques-unlimited.de';
// Die Testkopie spricht mit einem eigenen kleinen Familien-Server statt mit dem echten
function useTestApi(folder) {
  for (const n of ['abgleich.js', 'index.html', 'auswertung.html']) {
    const f = path.join(folder, n), text = fs.readFileSync(f, 'utf8');
    assert.ok(text.includes(REAL_API), n + ': Adresse des Familien-Servers fehlt');
    fs.writeFileSync(f, text.split(REAL_API).join(API));
  }
  stamp(folder);
}
// Eine echte frühere Fassung aus dem Verlauf in einen Ordner legen
function oldVersion(commit, folder) {
  const names = execFileSync('git', ['-C', ROOT, 'ls-tree', '--name-only', commit, 'docs/'], { encoding: 'utf8' }).split('\n').filter(Boolean).map((n) => n.replace(/^docs\//, ''));
  assert.ok(names.includes('index.html'), 'die alte Fassung fehlt im Verlauf');
  for (const n of names) fs.writeFileSync(path.join(folder, n), execFileSync('git', ['-C', ROOT, 'show', `${commit}:docs/${n}`], { maxBuffer: 2e7 }));
}
const V100 = 'fec5c98', V139 = 'b327f9d';   // 1.0.0 (nur Stillen) und 1.3.9 (die letzte mit Stillen)

function entry(id, start, end, side = '') { return { id, start: ts(start), end: ts(end), side }; }
function diaper(id, time, kind) { return { id, time: ts(time), kind }; }
function bottle(id, time, ml) { return { id, time: ts(time), ml }; }
// Frühere Stillzeiten (entries) und eine laufende Uhr (running) kommen über „extra“ dazu: Seit 2.0 trägt sie niemand mehr ein
function state(bottles = [], diapers = [], extra = {}) {
  return { v: 3, entries: [], diapers, bottles, running: null, settings: { target: 0 }, lastBackup: 0, ...extra };
}

/* ---------- Tests ---------- */

test('Erster Start: leere App, alle Dateien im Offline-Speicher', async () => {
  await A.fresh();
  assert.deepEqual([await A.js('return document.title;'), await A.txt('.top h1')], ['Baby-Tagebuch', 'Tagebuch']);
  assert.deepEqual([await A.txt('#last-label'), await A.txt('#last-big'), await A.txt('#last-detail')],
    ['Willkommen', 'Noch keine Einträge', 'Tippe unten auf „Pre-Milch“, wenn es ein Fläschchen gab.']);
  assert.equal(await A.shown('#last-next'), false);
  assert.deepEqual(await A.all('.bar button'), ['Pre-Milch', 'Wickeln']);
  assert.match(await A.txt('.list-empty'), /Hier erscheinen die Einträge/);
  assert.equal(await A.shown('#diaper-card'), false);
  assert.equal(await A.shown('#backup-line'), false);
  assert.equal(await A.shown('#install'), false, 'kein Installations-Hinweis am Computer');
  assert.equal(await A.shown('#error-bar'), false);
  assert.equal(await A.shown('#toast'), false);
  assert.equal(await A.raw(), null, 'ohne Eingabe wird nichts gespeichert');
  const cached = await A.js(`
    await Promise.race([navigator.serviceWorker.ready, new Promise((r, j) => setTimeout(() => j(new Error('Offline-Helfer startet nicht')), 8000))]);
    for (let i = 0; i < 80; i++) {
      const keys = (await caches.keys()).filter((k) => k.startsWith('stillen-'));
      if (keys.length === 1) {
        const names = (await (await caches.open(keys[0])).keys()).map((r) => new URL(r.url).pathname.split('/').pop());
        if (names.length >= 9) return names.sort();
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return [];`);
  assert.deepEqual(cached, ['abgleich.js', 'anleitung.js', 'app.css', 'app.js', 'auswertung.css', 'auswertung.html', 'auswertung.js', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'index.html', 'logic.js', 'manifest.webmanifest', 'mitmachen.html', 'qr.js']);
});

test('Kurzmeldung verschwindet von selbst', async () => {
  await A.fresh('2026-12-19T14:00:00');
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  assert.equal(await A.shown('#toast'), true);
  await sleep(6300);
  assert.equal(await A.shown('#toast'), false);
  assert.equal((await A.store()).diapers.length, 1);
});

test('Doppeltipps richten nichts an', async () => {
  await A.fresh('2026-12-19T14:00:00', state([bottle('b0', '2026-12-19T10:00:00', 90)]));
  const count = async () => { const s = await A.store(); return [s.bottles.length, s.diapers.length]; };

  // zwei- und dreimal schnell auf „Pre-Milch“: Fenster offen, nichts gespeichert – obwohl genau dort jetzt „Speichern“ liegt
  const pre = await A.locate('#btn-bottle');
  for (const gap of [40, 150, 350]) {
    await A.rawTap(pre.x, pre.y);
    await sleep(gap);
    assert.equal(await A.openDialog(), 'dlg-bottle');
    assert.equal(await A.js(`return document.elementFromPoint(${pre.x}, ${pre.y}).id;`), 'bottle-save');
    await A.rawTap(pre.x + 5, pre.y - 4);
    await sleep(gap);
    await A.rawTap(pre.x - 4, pre.y + 3);
    await sleep(120);
    assert.equal(await A.openDialog(), 'dlg-bottle', gap + ' ms');
    assert.deepEqual(await count(), [1, 0], `Doppeltipp (${gap} ms) speichert nichts`);
    await sleep(700);
    await A.tap('#bottle-cancel');
  }

  // zweimal schnell auf „Wickeln“: Fenster offen, noch nichts gespeichert – auch nicht durch den Knopf darunter
  const dia = await A.locate('#btn-diaper');
  await A.rawTap(dia.x, dia.y);
  await A.rawTap(dia.x, dia.y);
  await sleep(60);
  assert.equal(await A.openDialog(), 'dlg-diaper');
  assert.deepEqual(await count(), [1, 0]);
  await sleep(700);
  // Doppeltipp auf „Beides“: die Kurzmeldung mit „Rückgängig“ erscheint genau unter dem Finger
  for (const gap of [120, 250, 450, 900, 1500]) {
    const before = (await A.store()).diapers.length;
    if ((await A.openDialog()) !== 'dlg-diaper') await A.tap('#btn-diaper');
    const k = await A.locate('#kind-NS');
    for (const [dx, dy] of [[0, 0], [k.w / 2 - 6, -k.h / 2 + 6]]) {
      if ((await A.openDialog()) !== 'dlg-diaper') await A.tap('#btn-diaper');
      const n = (await A.store()).diapers.length;
      await A.rawTap(k.x + dx, k.y + dy);
      await sleep(gap);
      await A.rawTap(k.x + dx, k.y + dy);
      await sleep(150);
      assert.equal((await A.store()).diapers.length, n + 1, `Doppeltipp (${gap} ms) nimmt die Windel nicht wieder weg`);
      assert.equal(await A.openDialog(), '', 'und öffnet nichts');
      assert.equal(await A.txt('#toast-text'), 'Windel notiert · beides');
      await A.rawTap(k.x + dx, k.y + dy);   // und noch ein dritter, später Tipp an derselben Stelle
      await sleep(150);
      assert.equal((await A.store()).diapers.length, n + 1, 'auch ein später Tipp an derselben Stelle trifft nicht „Rückgängig“');
      await A.js(`document.querySelectorAll('dialog[open]').forEach((d) => d.close());`);
      await sleep(700);
    }
    assert.equal((await A.store()).diapers.length, before + 2);
  }
  assert.deepEqual(await count(), [1, 10], 'dabei kam keine Pre-Milch dazu');

  // „Speichern“ doppelt und dreifach: der zweite Tipp trifft nicht, was nach dem Schließen darunter liegt („Pre-Milch“, „Wickeln“)
  await A.tap('#btn-bottle');
  const save = await A.locate('#bottle-save');
  for (const [dx, dy] of [[0, 0], [-save.w / 2 + 30, 0], [save.w / 2 - 30, save.h / 2 - 4]]) {
    if ((await A.openDialog()) !== 'dlg-bottle') await A.tap('#btn-bottle');
    await A.rawTap(save.x + dx, save.y + dy);
    await A.rawTap(save.x + dx + 6, save.y + dy - 5);
    await sleep(250);
    await A.rawTap(save.x + dx - 4, save.y + dy + 3);
    await sleep(120);
    assert.deepEqual(await count(), [2, 10], 'gespeichert, genau einmal');
    assert.equal(await A.openDialog(), '', 'kein Fenster geöffnet');
    await sleep(700);
    await A.tap('#toast-undo');
    assert.deepEqual(await count(), [1, 10]);
  }
  await A.tap('#btn-bottle');
  await A.tap('#bottle-save');
  assert.deepEqual(await count(), [2, 10]);

  // „Speichern“ beim Ändern doppelt: die Änderung bleibt (kein versehentliches Rückgängig)
  await A.tap('.row:first-child');
  await A.tap('#bottle-plus');
  const es = await A.locate('#bottle-save');
  await A.rawTap(es.x + es.w / 2 - 20, es.y);
  await sleep(200);
  await A.rawTap(es.x + es.w / 2 - 20, es.y);
  await sleep(150);
  assert.equal((await A.store()).bottles[0].ml, 100, 'Doppeltipp auf „Speichern“ behält die Änderung');
  assert.equal(await A.txt('#toast-text'), 'Gespeichert');
  await sleep(700);

  // Löschen braucht zwei getrennte Tipps
  await A.tap('.row:first-child');
  const del = await A.locate('#bottle-delete');
  await A.rawTap(del.x, del.y);
  await A.rawTap(del.x, del.y);
  await sleep(100);
  assert.equal((await A.store()).bottles.length, 2, 'Doppeltipp löscht nicht');
  assert.equal(await A.txt('#bottle-delete'), 'Wirklich löschen?');
  // auch ein dritter schneller Tipp löscht noch nicht
  await sleep(230);
  await A.rawTap(del.x, del.y);
  await sleep(100);
  assert.equal((await A.store()).bottles.length, 2, 'Dreifachtipp löscht nicht');
  await sleep(400);
  await A.tap('#bottle-delete');
  assert.deepEqual((await A.store()).bottles.map((x) => x.id), ['b0']);
  assert.equal(await A.txt('#toast-text'), 'Gelöscht');
  await A.tap('#toast-undo');
  assert.equal((await A.store()).bottles.length, 2, 'Rückgängig holt den Eintrag zurück');

  // Scharf geschalteter Knopf entschärft sich von selbst
  await A.tap('.row:first-child');
  await A.tap('#bottle-delete');
  assert.equal(await A.txt('#bottle-delete'), 'Wirklich löschen?');
  await sleep(4500);
  assert.equal(await A.txt('#bottle-delete'), 'Wirklich löschen?', 'wer langsam liest, hat noch Zeit');
  await sleep(1800);
  assert.equal(await A.txt('#bottle-delete'), 'Eintrag löschen');
  assert.equal((await A.store()).bottles.length, 2);
  await A.tap('#bottle-cancel');
});

test('Schnell hintereinander an verschiedenen Stellen: jeder Tipp zählt sofort', async () => {
  await A.fresh('2026-12-19T14:00:00');
  const pre = await A.locate('#btn-bottle'), dia = await A.locate('#btn-diaper');
  // Wickeln → Nass → Pre-Milch, ohne zu warten
  await A.rawTap(dia.x, dia.y);
  await sleep(60);
  assert.equal(await A.openDialog(), 'dlg-diaper');
  const wet = await A.locate('#kind-N');
  await A.rawTap(wet.x, wet.y);
  await sleep(60);
  let s = await A.store();
  assert.equal(s.diapers.length, 1, 'Wickeln → Nass direkt hintereinander');
  assert.equal(await A.openDialog(), '');
  await A.rawTap(pre.x, pre.y);
  await sleep(60);
  assert.equal(await A.openDialog(), 'dlg-bottle', 'Nass → Pre-Milch direkt hintereinander');
  await A.fill('#bottle-ml', '90');
  await sleep(700);
  // Speichern → Wickeln, ohne zu warten
  const save = await A.locate('#bottle-save');
  await A.rawTap(save.x, save.y);
  await sleep(60);
  assert.equal((await A.store()).bottles.length, 1);
  await A.rawTap(dia.x, dia.y);
  await sleep(60);
  assert.equal(await A.openDialog(), 'dlg-diaper', 'Speichern → Wickeln direkt hintereinander');

  // „Rückgängig“ gleich nach dem Erscheinen
  const both = await A.locate('#kind-NS');
  await A.rawTap(both.x, both.y);
  await sleep(80);
  assert.equal((await A.store()).diapers.length, 2);
  const undo = await A.locate('#toast-undo');
  await A.rawTap(undo.x, undo.y);
  await sleep(100);
  assert.equal((await A.store()).diapers.length, 1, 'Rückgängig zählt sofort');
  assert.equal(await A.txt('#toast-text'), 'Zurückgenommen');

  // Einstellungen: Doppeltipp aufs Zahnrad schließt das Fenster nicht gleich wieder,
  // ein Tipp daneben auf den dunklen Rand (andere Stelle) schließt es sofort
  await sleep(700);
  const gear = await A.locate('#btn-settings');
  await A.rawTap(gear.x, gear.y);
  await A.rawTap(gear.x + 5, gear.y + 4);
  await sleep(80);
  assert.equal(await A.openDialog(), 'dlg-settings', 'zweiter Tipp schließt nicht');
  await sleep(150);
  await A.rawTap(gear.x - 6, gear.y - 3);
  await sleep(100);
  assert.equal(await A.openDialog(), 'dlg-settings', 'dritter Tipp auch nicht');
  const edge = await A.js(`return document.getElementById('dlg-settings').getBoundingClientRect().top;`);
  assert.ok(edge >= 12, 'über dem Fenster bleibt ein Rand zum Schließen: ' + edge);
  await A.rawTap(gear.x - 150, edge / 2);
  await sleep(100);
  assert.equal(await A.openDialog(), '', 'Tipp an anderer Stelle schließt sofort');

  // nach einer Pause geht auch dieselbe Stelle wieder
  await sleep(1400);
  await A.rawTap(gear.x, gear.y);
  await sleep(100);
  assert.equal(await A.openDialog(), 'dlg-settings');
  await A.tap('#set-close');
});

test('„Ältere Tage“ doppelt getippt öffnet keinen Eintrag', async () => {
  const many = Array.from({ length: 400 }, (_, i) => bottle('b' + i, ts('2026-12-19T14:00:00') - i * 175 * MIN, 60 + i % 50));
  for (const gap of [40, 120, 300]) {
    await A.fresh('2026-12-19T15:00:00', state(many));
    assert.equal((await A.all('.day')).length, 7);
    const more = await A.locate('#btn-more');
    await A.rawTap(more.x, more.y);
    await sleep(gap);
    // dort, wo eben der Knopf war (höchstens 12 px daneben), liegt jetzt eine Zeile
    const dy = await A.js(`for (const d of [0, 12, -12]) { const h = document.elementFromPoint(${more.x}, ${more.y} + d); if (h && h.closest('.row')) return d; } return null;`);
    assert.notEqual(dy, null, 'unter dem Finger liegt jetzt eine Zeile');
    await A.rawTap(more.x, more.y + dy);
    await sleep(150);
    assert.equal(await A.openDialog(), '', `zweiter Tipp nach ${gap} ms öffnet die Zeile nicht`);
    assert.equal((await A.all('.day')).length, 21, 'genau einmal erweitert');
    // nach kurzer Pause lässt sich dieselbe Zeile ganz normal öffnen
    await sleep(1300);
    await A.rawTap(more.x, more.y + dy);
    await sleep(100);
    assert.equal(await A.openDialog(), 'dlg-bottle');
    await A.tap('#bottle-cancel');
  }
});

test('Sekunden bleiben beim Ändern erhalten, solange die Uhrzeit dieselbe ist', async () => {
  const at = ts('2026-12-19T14:05:40');
  await A.fresh('2026-12-19T15:00:00', state([{ id: 'p', time: at, ml: 60 }], [{ id: 'w', time: at + 5000, kind: 'N' }]));
  await A.tap('.row');
  await A.tap('#bottle-plus');
  await A.tap('#bottle-save');
  assert.deepEqual((await A.store()).bottles, [{ id: 'p', time: at, ml: 70 }]);
  await A.tap('.row');
  await A.fill('#bottle-time', '14:06');
  await A.fill('#bottle-time', '14:05');
  await A.tap('#bottle-minus');
  await A.tap('#bottle-save');
  assert.deepEqual((await A.store()).bottles, [{ id: 'p', time: at, ml: 60 }], 'hin und zurück gestellt: dieselbe Zeit');
  await A.tap('.row');
  await A.fill('#bottle-time', '14:06');
  await A.tap('#bottle-save');
  assert.deepEqual((await A.store()).bottles, [{ id: 'p', time: ts('2026-12-19T14:06:00'), ml: 60 }]);
  await A.tap('.dchip');
  await A.tap('#kind-S');
  await A.tap('#diaper-save');
  assert.deepEqual((await A.store()).diapers, [{ id: 'w', time: at + 5000, kind: 'S' }]);
});

test('Tipp neben ein Fenster: Eingetipptes bleibt, ein leeres Fenster schließt', async () => {
  await A.fresh('2026-12-19T15:00:00', state([bottle('p1', '2026-12-19T14:05:00', 60)], [diaper('d1', '2026-12-19T12:00:00', 'N')]));
  const beside = async () => {
    const y = await A.js(`return document.querySelector('dialog[open]').getBoundingClientRect().top / 2;`);
    await sleep(660);   // andere Stelle als eben und nicht mehr geschützt
    await A.rawTap(40, y);
    await sleep(120);
    const open = await A.openDialog();
    if (!open) await sleep(660);
    return open;
  };
  // nichts angefasst: zu
  for (const open of [['#btn-bottle'], ['#btn-diaper'], ['.row'], ['.dchip'], ['#btn-settings'], ['#btn-settings', '#btn-join']]) {
    for (const sel of open) await A.tap(sel);
    assert.notEqual(await A.openDialog(), '');
    assert.equal(await beside(), '', open.join(' → '));
  }
  // etwas eingetragen: bleibt offen, mit allem darin
  await A.tap('#btn-settings');
  await A.tap('#btn-join');
  await A.fill('#join-code', 'ABCD-1234');
  await A.tap('#join-form [data-name="Oma"]');
  assert.equal(await beside(), 'dlg-join');
  assert.deepEqual([await A.val('#join-code'), await A.val('#join-name')], ['ABCD-1234', 'Oma']);
  await A.tap('#join-cancel');
  await A.tap('#btn-diaper');
  await A.fill('#diaper-time', '13:10');
  assert.equal(await beside(), 'dlg-diaper');
  assert.equal(await A.val('#diaper-time'), '13:10');
  await A.tap('#diaper-cancel');
  await A.tap('#btn-bottle');
  await A.tap('#bottle-plus');
  assert.equal(await beside(), 'dlg-bottle');
  await A.tap('#bottle-cancel');
  // „Löschen“ nur halb getippt: Tipp daneben ist der Rückzieher
  await A.tap('.row');
  await A.tap('#bottle-delete');
  assert.equal(await beside(), '');
  assert.equal((await A.store()).bottles.length, 1);
  // beim nächsten Öffnen zählt nichts von vorher
  await A.tap('#btn-bottle');
  assert.equal(await beside(), '');
  // Escape (Tastatur am iPad) schließt immer; danach ist „Löschen“ wieder entschärft
  await A.tap('.row');
  await A.tap('#bottle-delete');
  await A.key('Escape', 27);
  await sleep(660);
  assert.equal(await A.openDialog(), '');
  await A.tap('.row');
  assert.deepEqual([await A.txt('#bottle-title'), await A.txt('#bottle-delete')], ['Pre-Milch ändern', 'Eintrag löschen']);
  await A.tap('#bottle-cancel');
});

test('Wickeln: notieren, nachtragen, ändern, löschen', async () => {
  await A.fresh('2026-12-19T14:00:10');
  await A.tap('#btn-diaper');
  assert.equal(await A.openDialog(), 'dlg-diaper');
  assert.equal(await A.txt('#diaper-title'), 'Wickeln');
  assert.equal(await A.val('#diaper-date'), '2026-12-19');
  assert.equal(await A.val('#diaper-time'), '14:00');
  assert.equal(await A.txt('#diaper-note'), 'Antippen genügt – das wird sofort gespeichert.');
  assert.equal(await A.shown('#diaper-save'), false);
  assert.equal(await A.shown('#diaper-delete'), false);
  assert.deepEqual([await A.pressed('#kind-N'), await A.pressed('#kind-S'), await A.pressed('#kind-NS')], [false, false, false]);

  await A.tap('#kind-N');
  let s = await A.store();
  assert.equal(s.diapers.length, 1);
  assert.equal(s.diapers[0].kind, 'N');
  near(s.diapers[0].time, ts('2026-12-19T14:00:10'));
  assert.equal(s.v, 3);
  assert.equal(await A.openDialog(), '');
  assert.equal(await A.txt('#toast-text'), 'Windel notiert · nass');
  assert.equal(await A.shown('#diaper-card'), true);
  assert.equal(await A.txt('#diaper-last'), 'gerade eben · nass');
  assert.equal(await A.txt('.dd-summary'), '1 Windel · 1 nass · 0 Stuhl');
  assert.deepEqual(await A.all('.dchip'), ['14:00 nass']);
  assert.equal(await A.txt('#last-label'), 'Pre-Milch');
  assert.equal(await A.txt('#last-big'), 'Noch kein Eintrag');
  assert.equal(await A.shown('.cols'), false, 'keine Spalten ohne Pre-Milch');
  assert.equal(await A.txt('.day-count'), '');
  assert.equal(await A.shown('#backup-line'), true);

  await A.tap('#toast-undo');
  assert.equal((await A.store()).diapers.length, 0);
  assert.equal(await A.shown('#diaper-card'), false);
  assert.match(await A.txt('.list-empty'), /Hier erscheinen/);

  await A.tap('#btn-diaper');
  await A.tap('#kind-S');
  await A.clock('2026-12-19T15:20:05');
  assert.equal(await A.txt('#diaper-last'), 'vor 1 Std 20 Min · Stuhl');
  await A.tap('#btn-diaper');
  assert.equal(await A.val('#diaper-time'), '15:20');
  await A.tap('#kind-NS');
  assert.equal(await A.txt('#toast-text'), 'Windel notiert · beides');
  assert.equal(await A.txt('#diaper-last'), 'gerade eben · beides');
  await A.clock('2026-12-19T15:25:05');
  assert.equal(await A.txt('#diaper-last'), 'vor 5 Min · beides');
  assert.equal(await A.txt('.dd-summary'), '2 Windeln · 1 nass · 2 Stuhl');
  assert.deepEqual(await A.all('.dchip'), ['15:20 beides', '14:00 Stuhl']);

  // nachtragen mit eigener Uhrzeit
  await A.tap('#btn-diaper');
  await A.fill('#diaper-time', '12:30');
  await A.tap('#kind-N');
  s = await A.store();
  assert.equal(s.diapers.length, 3);
  assert.equal(s.diapers[2].time, ts('2026-12-19T12:30:00'), 'genau die gewählte Minute');
  assert.deepEqual(await A.all('.dchip'), ['15:20 beides', '14:00 Stuhl', '12:30 nass']);
  assert.equal(await A.txt('#diaper-last'), 'vor 5 Min · beides', 'die letzte Windel bleibt die späteste');

  // Uhrzeit später als jetzt: das war gestern – Datum und Hinweis zeigen es sofort
  const before = await A.raw();
  await A.tap('#btn-diaper');
  await A.fill('#diaper-time', '23:00');
  assert.equal(await A.val('#diaper-date'), '2026-12-18');
  assert.equal(await A.txt('#diaper-note'), 'Für gestern, 23:00. Antippen genügt – das wird sofort gespeichert.');
  await A.fill('#diaper-time', '15:10');
  assert.equal(await A.val('#diaper-date'), '2026-12-19');
  assert.equal(await A.txt('#diaper-note'), 'Antippen genügt – das wird sofort gespeichert.');
  // nur wenig später als jetzt: Versehen – nichts wird gespeichert
  await A.fill('#diaper-time', '15:40');
  assert.equal(await A.txt('#diaper-note'), 'Die Uhrzeit liegt in der Zukunft. Stimmt das Datum?');
  assert.equal(await A.val('#diaper-date'), '2026-12-19');
  await A.tap('#kind-N');
  assert.equal(await A.openDialog(), 'dlg-diaper');
  assert.equal(await A.raw(), before);
  // Datum von Hand auf heute und eine Zeit, die noch kommt: geht nicht
  await A.fill('#diaper-date', '2026-12-19');
  await A.fill('#diaper-time', '23:00');
  assert.match(await A.txt('#diaper-note'), /Die Uhrzeit liegt in der Zukunft/);
  await A.tap('#kind-S');
  assert.match(await A.txt('#diaper-note'), /Die Uhrzeit liegt in der Zukunft/);
  assert.equal(await A.openDialog(), 'dlg-diaper');
  await A.fill('#diaper-time', '');
  await A.tap('#kind-S');
  assert.equal(await A.txt('#diaper-note'), 'Bitte die Uhrzeit wählen.');
  assert.equal(await A.raw(), before);
  await A.tap('#diaper-cancel');

  // gestern
  await A.tap('#btn-diaper');
  await A.fill('#diaper-date', '2026-12-18');
  await A.fill('#diaper-time', '22:15');
  await A.tap('#kind-S');
  assert.deepEqual(await A.all('.day-title'), ['Heute', 'Gestern']);
  assert.deepEqual(await A.all('.dd-summary'), ['3 Windeln · 2 nass · 2 Stuhl', '1 Windel · 0 nass · 1 Stuhl']);

  // ändern: Art wählen speichert hier noch nicht
  await A.tap('.day:first-of-type .dchip:nth-child(3)');
  assert.equal(await A.txt('#diaper-title'), 'Windel ändern');
  assert.deepEqual([await A.pressed('#kind-N'), await A.pressed('#kind-S'), await A.pressed('#kind-NS')], [true, false, false]);
  assert.equal(await A.shown('#diaper-save'), true);
  assert.equal(await A.shown('#diaper-delete'), true);
  assert.equal(await A.val('#diaper-time'), '12:30');
  assert.equal(await A.txt('#diaper-note'), '');
  const mid = await A.raw();
  await A.tap('#kind-NS');
  assert.deepEqual([await A.pressed('#kind-N'), await A.pressed('#kind-NS')], [false, true]);
  assert.equal(await A.raw(), mid);
  assert.equal(await A.openDialog(), 'dlg-diaper');
  await A.fill('#diaper-time', '12:45');
  await A.tap('#diaper-save');
  s = await A.store();
  let d = s.diapers.find((x) => x.time === ts('2026-12-19T12:45'));
  assert.equal(d.kind, 'NS');
  assert.equal(await A.txt('#toast-text'), 'Gespeichert');
  await A.tap('#toast-undo');
  assert.equal(await A.raw(), mid, 'Rückgängig stellt genau den alten Stand her');

  // unverändert speichern
  await A.tap('.day:first-of-type .dchip:nth-child(3)');
  await A.tap('#diaper-save');
  assert.equal(await A.openDialog(), '');
  assert.equal(await A.raw(), mid);
  assert.equal(await A.shown('#toast'), false);

  // löschen und zurückholen
  await A.tap('.day:first-of-type .dchip:nth-child(1)');
  await A.tap('#diaper-delete');
  assert.equal(await A.txt('#diaper-delete'), 'Wirklich löschen?');
  await sleep(650);
  await A.tap('#diaper-delete');
  s = await A.store();
  assert.equal(s.diapers.length, 3);
  assert.equal(await A.txt('#toast-text'), 'Gelöscht');
  assert.equal(await A.txt('#diaper-last'), 'vor 1 Std 25 Min · Stuhl');
  await A.tap('#toast-undo');
  assert.equal(await A.raw(), mid);

  // Eingabetaste im neuen Fenster speichert nichts
  await A.tap('#btn-diaper');
  await A.js(`document.getElementById('diaper-form').requestSubmit();`);
  assert.equal(await A.txt('#diaper-note'), 'Bitte antippen, was in der Windel war.');
  assert.equal(await A.raw(), mid);
  await A.tap('#diaper-cancel');
});

test('Pre-Milch: Menge eintragen, nachtragen, ändern, löschen', async () => {
  await A.fresh('2026-12-21T14:00:00');
  await A.tap('#btn-bottle');
  assert.equal(await A.openDialog(), 'dlg-bottle');
  assert.equal(await A.txt('#bottle-title'), 'Pre-Milch');
  assert.deepEqual([await A.val('#bottle-date'), await A.val('#bottle-time'), await A.val('#bottle-ml')], ['2026-12-21', '14:00', '']);
  assert.equal(await A.shown('#bottle-delete'), false);
  assert.notEqual(await A.js(`return document.activeElement && document.activeElement.id;`), 'bottle-ml', 'das Mengenfeld ist nicht vorgewählt (keine Tastatur springt auf)');
  // ohne Menge geht nichts
  await A.tap('#bottle-save');
  assert.equal(await A.txt('#bottle-note'), 'Bitte die Menge in Milliliter eintragen.');
  assert.equal(await A.openDialog(), 'dlg-bottle');
  assert.equal(await A.raw(), null);
  // +10 und −10: jeder Tipp zählt, auch schnell hintereinander; nie unter null
  const plus = await A.locate('#bottle-plus'), minus = await A.locate('#bottle-minus');
  for (let i = 0; i < 6; i++) await A.rawTap(plus.x, plus.y);
  assert.equal(await A.val('#bottle-ml'), '60');
  assert.equal(await A.txt('#bottle-note'), '', 'die Fehlermeldung ist weg');
  await A.rawTap(minus.x, minus.y);
  assert.equal(await A.val('#bottle-ml'), '50');
  for (let i = 0; i < 8; i++) await A.rawTap(minus.x, minus.y);
  assert.equal(await A.val('#bottle-ml'), '');
  // eintippen: nur Ziffern, höchstens drei
  await A.fill('#bottle-ml', '8a5 ml');
  assert.equal(await A.val('#bottle-ml'), '85');
  await A.fill('#bottle-ml', '12345');
  assert.equal(await A.val('#bottle-ml'), '123');
  await A.fill('#bottle-ml', '995');
  await A.rawTap(plus.x, plus.y);
  assert.equal(await A.val('#bottle-ml'), '999', 'mehr als 999 geht nicht');
  await A.fill('#bottle-ml', '0');
  await A.tap('#bottle-save');
  assert.equal(await A.txt('#bottle-note'), 'Bitte die Menge in Milliliter eintragen.');
  await A.fill('#bottle-ml', '75');
  await A.tap('#bottle-save');
  let s = await A.store();
  assert.equal(s.v, 3);
  assert.equal(s.bottles.length, 1);
  assert.equal(s.bottles[0].ml, 75);
  near(s.bottles[0].time, ts('2026-12-21T14:00:05'));
  assert.equal(await A.openDialog(), '');
  assert.equal(await A.txt('#toast-text'), 'Pre-Milch notiert · 75 ml');
  assert.deepEqual([await A.txt('#last-label'), await A.txt('#last-big'), await A.txt('#last-detail')], ['Seit der letzten Pre-Milch', 'gerade eben', 'Heute 14:00 · 75 ml']);
  assert.equal(await A.shown('#diaper-card'), false);
  assert.deepEqual(await A.all('.cols span'), ['Zeit', 'Menge', 'Abstand']);
  assert.equal(await A.txt('.day-count'), '1 Mal · 75 ml');
  assert.deepEqual(await A.all('.row span'), ['14:00', '75 ml', '–']);
  assert.equal(await A.shown('#backup-line'), true);
  await A.tap('#toast-undo');
  assert.equal((await A.store()).bottles.length, 0);
  assert.deepEqual([await A.txt('#last-label'), await A.txt('#last-big')], ['Willkommen', 'Noch keine Einträge']);

  // beim nächsten Mal ist die Menge vom letzten Mal vorgeschlagen: ein Tipp genügt
  await A.tap('#btn-bottle');
  await A.fill('#bottle-ml', '90');
  await A.tap('#bottle-save');
  await A.clock('2026-12-21T15:20:05');
  assert.deepEqual([await A.txt('#last-big'), await A.txt('#last-detail')], ['1 Std 20 Min', 'Heute 14:00 · 90 ml']);
  await A.tap('#btn-bottle');
  assert.deepEqual([await A.val('#bottle-time'), await A.val('#bottle-ml')], ['15:20', '90']);
  // antippen und tippen ersetzt die alte Zahl („120“ statt „90120“) …
  const box = await A.locate('#bottle-ml');
  const type = async (digits) => { for (const d of digits) await A.key(d, 48 + Number(d), d); };
  await A.rawTap(box.x, box.y);
  await sleep(60);
  await type('120');
  assert.equal(await A.val('#bottle-ml'), '120');
  // … auch wenn das Handy die Markierung nicht setzt
  await A.js(`const i = document.getElementById('bottle-ml'); i.blur(); i.focus();`);
  await sleep(40);
  await A.js(`document.getElementById('bottle-ml').setSelectionRange(3, 3);`);
  await type('85');
  assert.equal(await A.val('#bottle-ml'), '85');
  // ein zweiter Tipp ins Feld: einzelne Ziffern ändern
  await sleep(700);
  await A.rawTap(box.x, box.y);
  await A.js(`document.getElementById('bottle-ml').setSelectionRange(2, 2);`);
  await type('0');
  assert.equal(await A.val('#bottle-ml'), '850');
  await A.fill('#bottle-ml', '90');
  await A.js(`document.activeElement.blur();`);
  // das offene Fenster geht mit der Uhr mit, bis jemand die Zeit anfasst
  await A.clock('2026-12-21T15:22:05');
  await sleep(1200);
  assert.equal(await A.val('#bottle-time'), '15:22');
  await A.tap('#bottle-save');
  s = await A.store();
  assert.equal(s.bottles.length, 2);
  near(s.bottles[0].time, ts('2026-12-21T15:22:06'));
  assert.equal(await A.txt('.day-count'), '2 Mal · 180 ml');

  // nachtragen mit eigener Uhrzeit
  await A.tap('#btn-bottle');
  await A.fill('#bottle-time', '12:30');
  await A.fill('#bottle-ml', '40');
  await A.tap('#bottle-save');
  s = await A.store();
  assert.equal(s.bottles[2].time, ts('2026-12-21T12:30:00'), 'genau die gewählte Minute');
  assert.deepEqual(await A.all('.row span'), ['15:22', '90 ml', '1:22', '14:00', '90 ml', '1:30', '12:30', '40 ml', '–']);
  assert.equal(await A.txt('#last-detail'), 'Heute 15:22 · 90 ml', 'die letzte bleibt die späteste');
  // viel später als jetzt: gestern; nur wenig später: Versehen
  const before = await A.raw();
  await A.tap('#btn-bottle');
  await A.fill('#bottle-time', '23:00');
  assert.equal(await A.val('#bottle-date'), '2026-12-20');
  assert.equal(await A.txt('#bottle-note'), 'Für gestern, 23:00.');
  await A.fill('#bottle-time', '15:40');
  assert.equal(await A.txt('#bottle-note'), 'Die Uhrzeit liegt in der Zukunft. Stimmt das Datum?');
  await A.tap('#bottle-save');
  assert.equal(await A.openDialog(), 'dlg-bottle');
  assert.equal(await A.raw(), before);
  await A.fill('#bottle-time', '23:00');
  await A.tap('#bottle-save');
  s = await A.store();
  assert.equal(s.bottles[3].time, ts('2026-12-20T23:00:00'));
  assert.deepEqual(await A.all('.day-title'), ['Heute', 'Gestern']);
  assert.deepEqual(await A.all('.day-count'), ['3 Mal · 220 ml', '1 Mal · 90 ml']);
  assert.deepEqual(await A.all('.c-gap'), ['1:22', '1:30', '13:30', '–'], 'Abstand über Mitternacht');

  // ändern, zurücknehmen
  await A.tap('.row');
  assert.equal(await A.txt('#bottle-title'), 'Pre-Milch ändern');
  assert.deepEqual([await A.val('#bottle-time'), await A.val('#bottle-ml')], ['15:22', '90']);
  assert.equal(await A.shown('#bottle-delete'), true);
  await A.tap('#bottle-plus');
  await A.tap('#bottle-plus');
  await A.tap('#bottle-save');
  assert.equal(await A.txt('#toast-text'), 'Gespeichert');
  s = await A.store();
  assert.equal(s.bottles[0].ml, 110);
  near(s.bottles[0].time, ts('2026-12-21T15:22:06'), 2000);
  await A.tap('#toast-undo');
  assert.equal((await A.store()).bottles[0].ml, 90);
  // unverändert speichern ändert nichts
  const same = await A.raw();
  await A.tap('.row');
  await A.tap('#bottle-save');
  assert.equal(await A.raw(), same);
  assert.equal(await A.shown('#toast'), false);
  // inzwischen woanders geändert: nichts wird überschrieben
  await A.tap('.row');
  await A.js(`const d = JSON.parse(localStorage.getItem(${JSON.stringify(KEY)})); d.bottles[0].ml = 30; localStorage.setItem(${JSON.stringify(KEY)}, JSON.stringify(d));`);
  await A.tap('#bottle-plus');
  await A.tap('#bottle-save');
  assert.match(await A.txt('#toast-text'), /Inzwischen woanders geändert/);
  assert.equal((await A.store()).bottles[0].ml, 30);
  // löschen braucht zwei Tipps und lässt sich zurücknehmen
  await sleep(700);
  await A.tap('.row');
  await A.tap('#bottle-delete');
  assert.equal(await A.txt('#bottle-delete'), 'Wirklich löschen?');
  assert.equal((await A.store()).bottles.length, 4);
  await sleep(650);
  await A.tap('#bottle-delete');
  assert.equal((await A.store()).bottles.length, 3);
  assert.equal(await A.txt('#toast-text'), 'Gelöscht');
  await A.tap('#toast-undo');
  assert.equal((await A.store()).bottles.length, 4);
  await A.tap('#btn-settings');
  assert.equal(await A.txt('#info-count'), '4 Mal Pre-Milch seit 20. Dez. 2026');
  await A.tap('#set-close');

  // Doppeltipp auf „Speichern“: genau ein Eintrag, nichts wird zurückgenommen
  await A.tap('#btn-bottle');
  const save = await A.locate('#bottle-save');
  await A.rawTap(save.x, save.y);
  await A.rawTap(save.x + 4, save.y - 3);
  await sleep(250);
  await A.rawTap(save.x, save.y);
  await sleep(150);
  assert.equal((await A.store()).bottles.length, 5);
  assert.equal(await A.openDialog(), '');
});

test('Daten der Fassung 1.1 werden übernommen: Stillzeiten und eine laufende Uhr bleiben gespeichert, auch wenn sie niemand mehr sieht', async () => {
  // genau so hat Fassung 1.1 gespeichert (Stand 2, kein Feld für Pre-Milch)
  const alt = { v: 2, entries: [entry('a1', '2026-12-21T11:00:00', '2026-12-21T11:25:00', 'L')], diapers: [diaper('w1', '2026-12-21T11:30:00', 'NS')],
    running: { start: ts('2026-12-21T13:40:00'), side: 'R' }, settings: { target: 180 }, lastBackup: ts('2026-12-20T09:00:00') };
  await A.js(`localStorage.clear(); __qa.set(${ts('2026-12-21T13:45:00')}); localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(alt))});`);
  await A.reload();
  assert.equal(await A.shown('#error-bar'), false);
  assert.deepEqual([await A.txt('#last-label'), await A.txt('#last-big')], ['Pre-Milch', 'Noch kein Eintrag']);
  assert.equal(await A.txt('#diaper-last'), 'vor 2 Std 15 Min · beides');
  assert.equal((await A.store()).v, 2, 'nur ansehen ändert den Speicher nicht');
  await A.tap('#btn-bottle');
  await A.fill('#bottle-ml', '60');
  await A.tap('#bottle-save');
  let s = await A.store();
  assert.equal(s.v, 3);
  assert.deepEqual([s.entries, s.diapers, s.running, s.settings.target, s.lastBackup], [alt.entries, alt.diapers, alt.running, 180, alt.lastBackup]);
  assert.equal(s.bottles.length, 1);
  assert.equal((await A.store(KEY + '.vorher')).v, 2, 'der alte Stand liegt als Kopie daneben');
  assert.deepEqual([await A.txt('#last-detail'), await A.txt('#last-next')], ['Heute 13:45 · 60 ml', 'Nächste etwa um 16:45']);
  assert.deepEqual([await A.all('.day-count'), await A.all('.dd-summary')], [['1 Mal · 60 ml'], ['1 Windel · 1 nass · 1 Stuhl']]);
  // Antippen öffnet jeweils das richtige Fenster
  await A.tap('.row');
  assert.equal(await A.openDialog(), 'dlg-bottle');
  await A.tap('#bottle-cancel');
  await A.tap('.dchip');
  assert.equal(await A.openDialog(), 'dlg-diaper');
  await A.tap('#diaper-delete');
  await sleep(650);
  await A.tap('#diaper-delete');
  s = await A.store();
  assert.deepEqual([s.entries, s.diapers, s.running, s.bottles.length], [alt.entries, [], alt.running, 1]);
  await A.tap('#toast-undo');
  await A.tap('#btn-settings');
  assert.deepEqual([await A.txt('#info-count'), await A.txt('#feeds-count')], ['1 Mal Pre-Milch · 1 Windel seit 21. Dez. 2026', '1 frühere Stillzeit ist noch da.']);
  await A.tap('#set-close');
});

test('Frühere Stillzeiten: in den Einstellungen nachzulesen, sonst nirgends', async () => {
  const alt = [entry('s1', '2026-12-25T11:05:00', '2026-12-25T11:25:00', 'R'), entry('s2', '2026-12-25T08:10:00', '2026-12-25T08:30:00'), entry('s3', '2026-12-24T23:50:00', '2026-12-25T00:10:00', 'LR')];
  // nur frühere Stillzeiten: keine Begrüßung wie beim ersten Start, sichern geht
  await A.fresh('2026-12-26T10:00:00', state([], [], { entries: alt }));
  assert.deepEqual([await A.txt('#last-label'), await A.txt('#last-big'), await A.shown('#backup-line')], ['Pre-Milch', 'Noch kein Eintrag', true]);
  assert.match(await A.txt('.list-empty'), /Hier erscheinen/);
  await A.fresh('2026-12-26T10:00:00', state([bottle('p', '2026-12-26T09:00:00', 80)], [diaper('w', '2026-12-25T09:00:00', 'N')], { entries: alt, running: { start: ts('2026-12-26T09:50:00'), side: 'L' } }));
  const raw = await A.raw();
  assert.deepEqual([await A.all('.day-title'), await A.all('.day-count'), await A.all('.row span')], [['Heute', 'Gestern'], ['1 Mal · 80 ml', ''], ['09:00', '80 ml', '–']]);
  assert.doesNotMatch(await A.js('return document.body.innerText;'), /still/i, 'auf der Startseite steht nichts davon');
  await A.tap('#btn-settings');
  assert.equal(await A.txt('#feeds-count'), '3 frühere Stillzeiten sind noch da.');
  assert.deepEqual([await A.txt('#btn-feeds'), await A.shown('#feeds-list')], ['Ansehen', false]);
  await A.tap('#btn-feeds');
  assert.deepEqual([await A.txt('#btn-feeds'), await A.shown('#feeds-list')], ['Ausblenden', true]);
  assert.deepEqual(await A.all('#feeds-list p'), ['Gestern 11:05–11:25 Rechts · 08:10–08:30', 'Do, 24. Dez. 23:50–00:10 Beide Seiten']);
  assert.ok(await A.js(`const l = document.getElementById('feeds-list').getBoundingClientRect(), s = document.querySelector('#dlg-settings .sheet-inner').getBoundingClientRect(); return l.bottom <= s.bottom + 1;`), 'aufgeklappt und gleich zu sehen');
  await sleep(400);
  await A.tap('#btn-feeds');
  assert.deepEqual([await A.txt('#btn-feeds'), await A.shown('#feeds-list')], ['Ansehen', false]);
  // beim nächsten Öffnen ist die Liste wieder zu
  await sleep(400);
  await A.tap('#btn-feeds');
  await A.tap('#set-close');
  await A.tap('#btn-settings');
  assert.equal(await A.shown('#feeds-list'), false);
  await A.tap('#set-close');
  assert.equal(await A.raw(), raw, 'ansehen ändert nichts');
  // ohne frühere Stillzeiten steht davon nichts da
  await A.fresh('2026-12-26T10:00:00', state([bottle('p', '2026-12-26T09:00:00', 80)]));
  await A.tap('#btn-settings');
  assert.equal(await A.shown('#info-feeds'), false);
  await A.tap('#set-close');
});

test('Wickeln: offenes Fenster geht mit der Uhr mit', async () => {
  await A.fresh('2026-12-19T15:25:00');
  await A.tap('#btn-diaper');
  assert.equal(await A.val('#diaper-time'), '15:25');
  await A.js('__qa.add(2 * 60000);');
  await sleep(1300);
  assert.equal(await A.val('#diaper-time'), '15:27', 'unberührt zeigt das Fenster die aktuelle Zeit');
  await A.tap('#kind-N');
  near((await A.store()).diapers[0].time, ts('2026-12-19T15:27:02'));

  // angefasst: bleibt stehen
  await A.tap('#btn-diaper');
  await A.fill('#diaper-time', '15:00');
  await A.js('__qa.add(3 * 60000);');
  await sleep(1300);
  assert.equal(await A.val('#diaper-time'), '15:00');
  await A.tap('#kind-S');
  assert.equal((await A.store()).diapers[1].time, ts('2026-12-19T15:00:00'));
});

test('Tageswechsel um Mitternacht', async () => {
  await A.fresh('2026-12-19T23:58:30', state([bottle('p1', '2026-12-19T23:30:00', 90)], [diaper('d1', '2026-12-19T23:57:00', 'N')]));
  assert.deepEqual(await A.all('.day-title'), ['Heute']);
  assert.equal(await A.txt('#last-detail'), 'Heute 23:30 · 90 ml');
  await A.js('__qa.add(2 * 60000);');
  await sleep(1300);
  assert.deepEqual(await A.all('.day-title'), ['Gestern'], 'die Liste rückt von selbst um');
  assert.equal(await A.txt('#last-detail'), 'Gestern 23:30 · 90 ml');
  assert.equal(await A.txt('#last-big'), '30 Min');
  assert.equal(await A.txt('#diaper-last'), 'vor 3 Min · nass');
  // neuer Eintrag nach Mitternacht landet unter Heute
  await A.tap('#btn-diaper');
  assert.equal(await A.val('#diaper-date'), '2026-12-20');
  await A.tap('#kind-S');
  assert.deepEqual(await A.all('.day-title'), ['Heute', 'Gestern']);
  // kurz nach Mitternacht etwas von eben nachtragen: Das Datum springt auf gestern, und das steht auch da
  await A.clock('2026-12-20T00:10:00');
  await A.tap('#btn-bottle');
  assert.deepEqual([await A.val('#bottle-date'), await A.val('#bottle-time')], ['2026-12-20', '00:10']);
  await A.fill('#bottle-time', '23:50');
  assert.deepEqual([await A.val('#bottle-date'), await A.txt('#bottle-note')], ['2026-12-19', 'Für gestern, 23:50.']);
  await A.tap('#bottle-save');
  assert.deepEqual([await A.all('.day-title'), await A.all('.row span')], [['Heute', 'Gestern'], ['23:50', '90 ml', '0:20', '23:30', '90 ml', '–']]);
  // vor drei Tagen: Tag mit Komma vor der Uhrzeit
  await A.clock('2026-12-22T12:00:00');
  assert.equal(await A.txt('#last-detail'), 'Sa, 19. Dez., 23:50 · 90 ml');
});

test('Kurz nach Mitternacht korrigieren: nichts rutscht um einen Tag', async () => {
  // Nachtragen um 00:15: erst gestern, dann doch heute
  await A.fresh('2026-12-19T00:15:10');
  await A.tap('#btn-bottle');
  await A.fill('#bottle-time', '23:55');
  assert.equal(await A.val('#bottle-date'), '2026-12-18');
  await A.fill('#bottle-time', '00:02');
  assert.equal(await A.val('#bottle-date'), '2026-12-19', 'das Datumsfeld springt mit auf heute');
  await A.fill('#bottle-ml', '60');
  await A.tap('#bottle-save');
  assert.equal((await A.store()).bottles[0].time, ts('2026-12-19T00:02'));
  assert.deepEqual([await A.txt('#last-big'), await A.all('.day-title')], ['13 Min', ['Heute']]);

  // Eintrag von 23:55 am nächsten Morgen auf 00:02 korrigieren
  await A.fresh('2026-12-19T08:00:00', state([bottle('n1', '2026-12-18T23:55:20', 60)]));
  await A.tap('.row');
  assert.equal(await A.val('#bottle-date'), '2026-12-18');
  await A.fill('#bottle-time', '00:02');
  assert.equal(await A.val('#bottle-date'), '2026-12-19');
  await A.tap('#bottle-save');
  assert.equal((await A.store()).bottles[0].time, ts('2026-12-19T00:02'));
  // und wieder zurück auf 23:55
  await sleep(700);
  await A.tap('.row');
  await A.fill('#bottle-time', '23:55');
  assert.deepEqual([await A.val('#bottle-date'), await A.txt('#bottle-note')], ['2026-12-18', 'Für gestern, 23:55.']);
  await A.tap('#bottle-save');
  assert.equal((await A.store()).bottles[0].time, ts('2026-12-18T23:55'));

  // Windel von 23:50, um 00:20 auf 00:05 korrigieren
  await A.fresh('2026-12-19T00:20:00', state([], [diaper('w1', '2026-12-18T23:50:00', 'N')]));
  await A.tap('.dchip');
  await A.fill('#diaper-time', '00:05');
  assert.equal(await A.val('#diaper-date'), '2026-12-19');
  await A.tap('#diaper-save');
  assert.equal((await A.store()).diapers[0].time, ts('2026-12-19T00:05'));
  assert.equal(await A.txt('#diaper-last'), 'vor 15 Min · nass');
});

test('Große Korrekturen: der Tag im Formular gilt, nichts springt um einen Tag', async () => {
  // abends den Eintrag von eben auf heute früh stellen (falschen Eintrag erwischt) – und wieder zurück
  await A.fresh('2026-12-19T21:05:00', state([bottle('a', '2026-12-19T20:40:00', 60)], [diaper('w', '2026-12-19T21:00:12', 'N')]));
  await A.tap('.row');
  await A.fill('#bottle-time', '08:10');
  assert.deepEqual([await A.val('#bottle-date'), await A.txt('#bottle-note')], ['2026-12-19', '']);
  await A.tap('#bottle-save');
  assert.equal((await A.store()).bottles[0].time, ts('2026-12-19T08:10'));
  await A.tap('.row');
  await A.fill('#bottle-time', '20:30');
  assert.equal(await A.val('#bottle-date'), '2026-12-19');
  await A.tap('#bottle-save');
  assert.equal((await A.store()).bottles[0].time, ts('2026-12-19T20:30'));
  assert.deepEqual(await A.all('.day-title'), ['Heute']);

  // Windel von 21:00 auf 08:30
  await A.tap('.dchip');
  await A.fill('#diaper-time', '08:30');
  assert.equal(await A.val('#diaper-date'), '2026-12-19');
  assert.equal(await A.txt('#diaper-note'), '');
  await A.tap('#diaper-save');
  assert.equal((await A.store()).diapers[0].time, ts('2026-12-19T08:30'));
  // eine Uhrzeit, die heute erst noch kommt: Nachfrage statt „gestern“
  await A.tap('.dchip');
  await A.fill('#diaper-time', '23:00');
  assert.equal(await A.txt('#diaper-note'), 'Die Uhrzeit liegt in der Zukunft. Stimmt das Datum?');
  await A.tap('#diaper-save');
  assert.equal(await A.openDialog(), 'dlg-diaper');
  assert.equal((await A.store()).diapers[0].time, ts('2026-12-19T08:30'));
  // mit dem Datum von gestern geht es
  await A.fill('#diaper-date', '2026-12-18');
  assert.equal(await A.txt('#diaper-note'), 'Für gestern, 23:00.');
  await A.tap('#diaper-save');
  assert.equal((await A.store()).diapers[0].time, ts('2026-12-18T23:00'));

});

test('Zeitumstellung: Abstände stimmen', async () => {
  // Nacht auf den 25.10.2026: 3 Uhr wird wieder 2 Uhr
  const a = ts('2026-10-25T01:30:00'), b = a + 3 * HOUR;
  await A.fresh(b + 30 * MIN, state([bottle('b', b, 60), bottle('a', a, 70)]));
  assert.deepEqual(await A.all('.c-time'), ['03:30', '01:30']);
  assert.deepEqual(await A.all('.c-gap'), ['3:00', '–'], 'echte 3 Stunden, auch wenn die Uhr nur 2 zeigt');
  assert.equal(await A.txt('#last-big'), '30 Min');

  // Eintrag in der zweiten 2-Uhr-Stunde: nur die Menge ändern verschiebt die Zeit nicht
  const c = new Date('2026-10-25T02:10:20+01:00').getTime(), e0 = new Date('2026-10-24T23:30:00+02:00').getTime();
  await A.fresh(new Date('2026-10-25T09:00:00+01:00').getTime(), state([bottle('z', c, 60), bottle('y', e0, 70)]));
  assert.deepEqual(await A.all('.c-gap'), ['3:40', '–']);
  await A.tap('.row:first-child');
  assert.equal(await A.val('#bottle-time'), '02:10');
  await A.tap('#bottle-plus');
  await A.tap('#bottle-save');
  assert.deepEqual((await A.store()).bottles.find((x) => x.id === 'z'), { id: 'z', time: c, ml: 70 });
  assert.deepEqual(await A.all('.c-gap'), ['3:40', '–']);
});

test('Nächste Pre-Milch anzeigen', async () => {
  await A.fresh('2026-12-19T16:20:00', state([bottle('p1', '2026-12-19T14:05:00', 60)]));
  assert.equal(await A.shown('#last-next'), false);
  await A.tap('#btn-settings');
  assert.equal(await A.openDialog(), 'dlg-settings');
  assert.equal(await A.val('#set-target'), '0');
  await A.fill('#set-target', '180');
  assert.equal((await A.store()).settings.target, 180);
  await A.tap('#set-close');
  assert.equal(await A.txt('#last-next'), 'Nächste etwa um 17:05');
  await A.clock('2026-12-19T17:30:00');
  assert.equal(await A.txt('#last-next'), 'Fällig seit etwa 17:05');
  await A.clock('2026-12-20T05:30:00');
  assert.equal(await A.shown('#last-next'), false, 'nach 12 Stunden kein Hinweis mehr');
  await A.clock('2026-12-19T16:20:00');
  await A.reload();
  assert.equal(await A.txt('#last-next'), 'Nächste etwa um 17:05', 'Einstellung bleibt gespeichert');
  await A.tap('#btn-settings');
  assert.equal(await A.val('#set-target'), '180');
  await A.fill('#set-target', '0');
  await A.tap('#set-close');
  assert.equal(await A.shown('#last-next'), false);
});

test('Sicherung erstellen und einlesen', async () => {
  // mit früheren Stillzeiten und einer Uhr, die beim Umstieg noch lief: Auch die gehören in die Sicherung
  const data = state([bottle('b1', '2026-12-19T13:00:00', 60), bottle('b2', '2026-12-18T23:00:00', 90)],
    [diaper('d1', '2026-12-19T12:00:00', 'N'), diaper('d2', '2026-12-18T21:00:00', 'NS')],
    { settings: { target: 150 }, running: { start: ts('2026-12-19T15:50:00'), side: 'R' },
      entries: [entry('e1', '2026-12-19T14:05:00', '2026-12-19T14:30:00', 'L'), entry('e2', '2026-12-19T11:00:00', '2026-12-19T11:20:00', 'R'), entry('e3', '2026-12-18T22:00:00', '2026-12-18T22:25:00', 'LR')] });
  await A.fresh('2026-12-19T16:00:00', data);
  await A.tap('#btn-settings');
  assert.equal(await A.txt('#info-count'), '2 Mal Pre-Milch · 2 Windeln seit 18. Dez. 2026');
  assert.equal(await A.txt('#feeds-count'), '3 frühere Stillzeiten sind noch da.');
  assert.equal(await A.txt('#info-backup'), 'Zuletzt gesichert: noch nie');
  assert.match(await A.txt('#info-version'), /^Version \d+\.\d+\.\d+-[0-9a-f]{8}$/);
  await A.js(`window.__dl = null;
    URL.createObjectURL = (b) => { window.__blob = b; return 'blob:qa'; };
    HTMLAnchorElement.prototype.click = function () { window.__dl = this.download; };`);
  await A.tap('#btn-export');
  assert.equal(await A.txt('#import-status'), 'Sicherung als Datei gespeichert.');
  assert.equal(await A.js('return window.__dl;'), 'Baby-Tagebuch-Sicherung-2026-12-19.json');
  const text = await A.js('return await window.__blob.text();');
  const backup = JSON.parse(text);
  assert.equal(backup.app, 'stillen');
  assert.equal(backup.v, 3);
  assert.deepEqual([backup.entries.length, backup.diapers.length, backup.bottles.length, backup.anzahl, backup.windeln, backup.pre, backup.settings.target], [3, 2, 2, 3, 2, 2, 150]);
  near((await A.store()).lastBackup, ts('2026-12-19T16:00:00'));
  assert.equal(await A.txt('#info-backup'), 'Zuletzt gesichert: heute');
  await A.tap('#set-close');
  assert.match(await A.txt('#backup-when'), /^Zuletzt gesichert: heute/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-sicherung-'));
  const good = path.join(dir, 'Sicherung.json');
  const junk = path.join(dir, 'Quatsch.json');
  const old = path.join(dir, 'Alt.json');
  fs.writeFileSync(good, text);
  fs.writeFileSync(junk, 'Hallo, das ist keine Sicherung');
  fs.writeFileSync(old, JSON.stringify({ app: 'stillen', v: 1, entries: [{ id: 'alt1', start: ts('2026-12-10T10:00:00'), end: ts('2026-12-10T10:15:00'), side: 'L' }], settings: { target: 0 } }));
  const pick = async (file) => {
    const { result } = await A.send('Runtime.evaluate', { expression: `document.getElementById('file-import')` });
    await A.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
    await sleep(350);
  };

  // leeres Gerät: alles kommt zurück
  await A.fresh('2026-12-19T16:05:00');
  await A.tap('#btn-settings');
  await pick(good);
  assert.equal(await A.txt('#import-status'), '7 Einträge übernommen.');
  let s = await A.store();
  assert.deepEqual([s.entries.length, s.diapers.length, s.bottles.length, s.settings.target], [3, 2, 2, 150]);
  assert.equal(await A.val('#set-target'), '150');
  assert.deepEqual([await A.txt('#info-count'), await A.txt('#feeds-count')], ['2 Mal Pre-Milch · 2 Windeln seit 18. Dez. 2026', '3 frühere Stillzeiten sind noch da.']);
  assert.deepEqual([s.entries, s.diapers, s.bottles], [data.entries, data.diapers, data.bottles], 'Byte für Byte dieselben Einträge');
  // zweimal einlesen verdoppelt nichts
  await pick(good);
  assert.equal(await A.txt('#import-status'), 'Alles schon da – nichts Neues in der Sicherung.');
  assert.equal((await A.store()).entries.length, 3);
  // falsche Datei
  const before = await A.raw();
  await pick(junk);
  assert.equal(await A.txt('#import-status'), 'Das ist keine Sicherung aus dieser App.');
  assert.equal(await A.raw(), before);
  // alte Sicherung (ohne Windeln) geht weiter
  await pick(old);
  assert.equal(await A.txt('#import-status'), '1 Eintrag übernommen.');
  s = await A.store();
  assert.deepEqual([s.entries.length, s.diapers.length], [4, 2]);
  assert.equal(await A.txt('#feeds-count'), '4 frühere Stillzeiten sind noch da.');
  await A.tap('#set-close');
  assert.deepEqual([(await A.all('.row')).length, (await A.all('.dchip')).length], [2, 2]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Sicherung über das Teilen-Fenster des iPhones: als gesichert gilt nur, was geklappt hat', async () => {
  await A.fresh('2026-12-19T16:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)]));
  // So antwortet das iPhone: Fenster offen, dann entweder fertig oder mit Grund abgebrochen
  await A.js(`window.__asked = []; window.__dl = 0;
    navigator.canShare = (x) => !!x.files;
    navigator.share = (x) => new Promise((ok, no) => { window.__asked.push(x); window.__done = ok; window.__fail = (name) => no(new DOMException('Test', name)); });
    HTMLAnchorElement.prototype.click = function () { window.__dl++; };`);
  await A.tap('#btn-settings');
  const seen = async () => [await A.js('return [window.__asked.length, window.__dl];'), await A.txt('#import-status'), await A.txt('#info-backup'), (await A.store()).lastBackup > 0];
  await A.tap('#btn-export');
  await A.tap('#btn-export');   // zweiter Tipp, während das Fenster aufgeht
  assert.deepEqual(await seen(), [[1, 0], '', 'Zuletzt gesichert: noch nie', false], 'nur ein Fenster, noch nichts als gesichert vermerkt');
  await A.js(`window.__fail('AbortError');`);
  await sleep(50);
  assert.deepEqual(await seen(), [[1, 0], '', 'Zuletzt gesichert: noch nie', false], 'abgebrochen heißt nicht gesichert');
  await A.tap('#btn-export');
  const f = await A.js(`const x = window.__asked[1].files[0]; return [x.name, x.type, JSON.parse(await x.text()).bottles.length];`);
  assert.deepEqual(f, ['Baby-Tagebuch-Sicherung-2026-12-19.json', 'application/json', 1]);
  await A.js('window.__done();');
  await sleep(50);
  assert.deepEqual(await seen(), [[2, 0], 'Sicherung erstellt.', 'Zuletzt gesichert: heute', true]);
  // geht das Teilen gar nicht, gibt es die Datei auf dem anderen Weg
  await A.tap('#btn-export');
  await A.js(`window.__fail('NotAllowedError');`);
  await sleep(50);
  assert.deepEqual(await seen(), [[3, 1], 'Sicherung als Datei gespeichert.', 'Zuletzt gesichert: heute', true]);
  await A.reload();
});

test('Sicherung auf kleinen iPhones: Die Meldung danach ist zu sehen', async () => {
  try {
    for (const [w, h, top] of [[375, 667, 20], [320, 568, 20], [667, 375, 0]]) {
      await A.viewport(w, h, { top });
      await A.fresh('2026-12-19T16:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)]));
      await A.js(`URL.createObjectURL = () => 'blob:qa'; HTMLAnchorElement.prototype.click = function () {};`);
      await A.tap('#btn-settings');
      // so weit gerollt, dass der Knopf gerade am unteren Rand steht
      await A.js(`document.getElementById('btn-export').scrollIntoView({ block: 'end' });`);
      const b = await A.js(`const r = document.getElementById('btn-export').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
      await A.rawTap(b.x, b.y);
      await sleep(150);
      assert.equal(await A.txt('#import-status'), 'Sicherung als Datei gespeichert.');
      assert.equal(await A.js(`const r = document.getElementById('import-status').getBoundingClientRect(), hit = document.elementFromPoint(r.left + 20, r.top + r.height / 2); return r.top > 0 && r.bottom <= innerHeight && !!hit && hit.id === 'import-status';`), true, `${w}×${h}`);
      await A.tap('#set-close');
    }
  } finally { await A.viewport(375, 812); }
});

test('Sicherung einlesen: zu große oder unlesbare Datei, voller Speicher – klare Meldung, nichts geändert', async () => {
  await A.fresh('2026-12-19T16:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)]));
  const before = await A.raw(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-einlesen-'));
  const big = path.join(dir, 'gross.json'), good = path.join(dir, 'gut.json');
  fs.writeFileSync(big, Buffer.alloc(5 * 1024 * 1024 + 1, 32));
  fs.writeFileSync(good, JSON.stringify({ app: 'stillen', v: 3, entries: [], diapers: [], bottles: [bottle('alt1', '2026-12-10T10:00:00', 50)], settings: { target: 0 } }));
  const pick = async (file) => {
    const { result } = await A.send('Runtime.evaluate', { expression: `document.getElementById('file-import')` });
    await A.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
    await sleep(350);
    return [await A.txt('#import-status'), await A.js(`return document.getElementById('import-status').classList.contains('error');`)];
  };
  await A.tap('#btn-settings');
  assert.deepEqual(await pick(big), ['Diese Datei ist zu groß für eine Sicherung.', true]);
  await A.js(`window.__read = FileReader.prototype.readAsText; FileReader.prototype.readAsText = function () { setTimeout(() => this.onerror()); };`);
  assert.deepEqual(await pick(good), ['Die Datei konnte nicht gelesen werden.', true]);
  await A.js(`FileReader.prototype.readAsText = window.__read; window.__set = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; };`);
  assert.deepEqual(await pick(good), ['Konnte die Sicherung nicht übernehmen.', true]);
  await A.js(`Storage.prototype.setItem = window.__set;`);
  assert.equal(await A.raw(), before, 'kein Byte geändert');
  // dieselbe Datei gleich noch einmal: jetzt klappt es
  assert.deepEqual(await pick(good), ['1 Eintrag übernommen.', false]);
  assert.equal((await A.store()).bottles.length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Daten der ersten Fassung (ohne Windeln) werden übernommen', async () => {
  // genau so hat Fassung 1.0.0 gespeichert
  const alt = { v: 1, entries: [{ id: 'mj5k2a-1x9zq7abcd', start: ts('2026-12-19T15:18:02'), end: ts('2026-12-19T15:19:01'), side: 'L' }, { id: 'mj5k1z-77aa', start: ts('2026-12-19T11:00:00'), end: ts('2026-12-19T11:25:00'), side: '' }], running: { start: ts('2026-12-19T15:40:00'), side: 'R' }, settings: { target: 180 }, lastBackup: ts('2026-12-19T15:19:30') };
  await A.js(`localStorage.clear(); __qa.set(${ts('2026-12-19T15:45:00')});
    localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(alt))});
    localStorage.setItem(${JSON.stringify(KEY + '.vorher')}, ${JSON.stringify(JSON.stringify({ ...alt, running: null }))});`);
  await A.reload();
  assert.equal(await A.shown('#error-bar'), false);
  assert.equal(await A.txt('#last-big'), 'Noch kein Eintrag');
  await A.tap('#btn-settings');
  assert.equal(await A.txt('#feeds-count'), '2 frühere Stillzeiten sind noch da.');
  await A.tap('#btn-feeds');
  assert.deepEqual(await A.all('#feeds-list p'), ['Heute 15:18–15:19 Links · 11:00–11:25']);
  await A.tap('#set-close');
  assert.equal((await A.store()).v, 1, 'nur ansehen ändert den Speicher nicht');
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  const s = await A.store();
  assert.equal(s.v, 3);
  assert.deepEqual(s.entries, alt.entries);
  assert.deepEqual(s.running, alt.running);
  assert.equal(s.settings.target, 180);
  assert.equal(s.lastBackup, alt.lastBackup);
  assert.equal(s.diapers.length, 1);
  assert.equal((await A.store(KEY + '.vorher')).v, 1, 'der alte Stand liegt als Kopie daneben');
});

test('Beschädigter oder gesperrter Speicher', async () => {
  // Hauptstand kaputt: die Kopie davor springt ein
  await A.fresh('2026-12-19T14:00:00', state([bottle('b1', '2026-12-19T10:00:00', 60)], [], { entries: [entry('e1', '2026-12-19T08:00:00', '2026-12-19T08:20:00')] }));
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');   // erzeugt die Kopie „vorher“ (1 Stillzeit, 1 Pre-Milch, 0 Windeln)
  await A.js(`localStorage.setItem(${JSON.stringify(KEY)}, '{"v":2,"entries":[{"id":"x"');`);
  await A.reload();
  assert.equal(await A.txt('#toast-text'), 'Die Einträge wurden wiederhergestellt.');
  assert.equal((await A.all('.row')).length, 1);
  assert.deepEqual([(await A.store()).entries.length, (await A.store()).bottles.length], [1, 1], 'repariert zurückgeschrieben');
  assert.equal(await A.raw(KEY + '.defekt'), '{"v":2,"entries":[{"id":"x"', 'kaputter Stand aufgehoben');
  assert.equal(await A.shown('#error-bar'), false);

  // beides kaputt: klare Meldung, App bleibt benutzbar
  await A.js(`localStorage.setItem(${JSON.stringify(KEY)}, 'kaputt'); localStorage.setItem(${JSON.stringify(KEY + '.vorher')}, '[]');`);
  await A.reload();
  assert.match(await A.txt('#error-bar'), /Die gespeicherten Daten waren beschädigt/);
  assert.equal(await A.txt('#last-big'), 'Noch keine Einträge');
  const wet = async () => { await A.tap('#btn-diaper'); await A.tap('#kind-N'); };
  await wet();
  assert.equal((await A.store()).diapers.length, 1);
  assert.equal(await A.shown('#error-bar'), false, 'Meldung verschwindet nach dem ersten gelungenen Speichern');

  // Stand einer neueren Fassung: nicht überschreiben
  const neuer = JSON.stringify({ v: 4, bottles: [bottle('n1', '2026-12-19T10:00:00', 60)], neu: { etwas: 1 } });
  await A.js(`localStorage.clear(); localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(neuer)});`);
  await A.reload();
  assert.match(await A.txt('#error-bar'), /Es gibt eine neuere Version/);
  assert.equal((await A.all('.row')).length, 1, 'zeigt, was sie versteht');
  await wet();
  assert.equal(await A.raw(), neuer, 'kein Byte geändert');
  assert.match(await A.txt('#error-bar'), /Es gibt eine neuere Version/);
  assert.equal(await A.openDialog(), 'dlg-diaper', 'Fenster bleibt offen, damit nichts als gespeichert gilt');
  assert.match(await A.txt('#diaper-note'), /Konnte nicht speichern/);
  await A.tap('#diaper-cancel');

  // Speicher voll: Meldung, nichts tut so, als wäre gespeichert
  await A.fresh('2026-12-19T14:00:00', state([bottle('b1', '2026-12-19T10:00:00', 60)]));
  const before = await A.raw();
  await A.js(`window.__set = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { const e = new Error('voll'); e.name = 'QuotaExceededError'; throw e; };`);
  await A.tap('#btn-bottle');
  await A.tap('#bottle-save');
  assert.match(await A.txt('#error-bar'), /Der Speicher ist voll/);
  assert.equal(await A.openDialog(), 'dlg-bottle', 'Fenster bleibt offen');
  assert.match(await A.txt('#bottle-note'), /Konnte nicht speichern/);
  assert.deepEqual([await A.raw(), (await A.all('.row')).length], [before, 1]);
  await A.js(`Storage.prototype.setItem = window.__set;`);
  await A.tap('#bottle-save');
  assert.equal((await A.store()).bottles.length, 2, 'mit wieder etwas Platz genügt noch ein Tipp');
  assert.equal(await A.shown('#error-bar'), false);

  // Speicher ganz gesperrt (z. B. „Alle Cookies blockieren“)
  const { identifier } = await A.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('gesperrt', 'SecurityError'); } });`
  });
  await A.reload();
  assert.match(await A.txt('#error-bar'), /lässt die App gerade nichts speichern/);
  await wet();
  assert.match(await A.txt('#error-bar'), /Speichern ist auf diesem Gerät gerade nicht möglich/);
  assert.equal(await A.openDialog(), 'dlg-diaper');
  await A.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await A.reload();
  assert.equal((await A.all('.row')).length, 2, 'danach ist alles wieder da');
});

test('Zwei Fenster gleichzeitig bleiben auf demselben Stand', async () => {
  await A.fresh('2026-12-19T14:00:00');
  const B = await Tab.open();
  try {
    await B.goto(BASE);
    await B.js(`__qa.set(${ts('2026-12-19T14:00:00')});`);
    await A.tap('#btn-bottle');
    await A.fill('#bottle-ml', '60');
    await A.tap('#bottle-save');
    await sleep(400);
    assert.deepEqual([await B.txt('#last-detail'), (await B.all('.row')).length], ['Heute 14:00 · 60 ml', 1], 'das andere Fenster zieht nach');
    await B.js(`__qa.set(${ts('2026-12-19T14:15:00')});`);
    await B.tap('#btn-bottle');
    await B.tap('#bottle-plus');
    await B.tap('#bottle-save');
    await sleep(400);
    assert.deepEqual([await A.txt('#last-detail'), (await A.all('.row')).length], ['Heute 14:15 · 70 ml', 2]);
    // Fenster A hat ein offenes Formular, während B etwas ändert: nichts geht verloren
    await A.tap('#btn-diaper');
    await B.tap('#btn-diaper');
    await B.tap('#kind-S');
    await A.tap('#kind-N');
    const s = await A.store();
    assert.deepEqual([s.diapers.length, s.bottles.length], [2, 2], 'beide Windeln sind gespeichert');
    assert.deepEqual(B.problems, []);
  } finally {
    await fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${B.id}`).catch(() => {});
  }
});

/* ---------- Darstellung ---------- */

// Viel von allem, dazu frühere Stillzeiten: Die dürfen nirgends auftauchen außer in den Einstellungen
const RICH = () => state(
  ['06:50', '09:15', '11:30', '13:40', '14:20'].map((t, i) => bottle('p' + i, `2026-12-19T${t}:00`, [60, 90, 120, 150, 999][i]))
    .concat([bottle('p9', '2026-12-18T20:10:00', 80), bottle('p10', '2026-12-18T09:05:00', 75), bottle('p11', '2026-11-30T23:10:00', 40)]),
  ['07:05', '08:40', '10:10', '11:45', '12:30', '13:20', '14:10', '14:50'].map((t, i) => diaper('w' + i, `2026-12-19T${t}:00`, ['N', 'S', 'NS'][i % 3]))
    .concat([diaper('w9', '2026-12-18T22:22:00', 'NS')]),
  { settings: { target: 240 },
    entries: [entry('r1', '2026-12-18T13:00:00', '2026-12-18T14:05:00', 'LR'), entry('r2', '2026-12-18T00:26:00', '2026-12-18T00:48:00', 'L'), entry('r3', '2026-11-30T23:10:00', '2026-11-30T23:59:00', 'LR')] });

// Breite, Höhe, Name, freigehaltene Ränder wie am echten Gerät (Statusleiste/Aussparung oben, Home-Balken unten, quer: seitlich)
const SIZES = [
  [320, 568, 'schmales iPhone', { top: 20 }],
  [360, 740, 'Android', {}],
  [375, 667, 'iPhone SE', { top: 20 }],
  [375, 812, 'iPhone mini', { top: 50, bottom: 34 }],
  [393, 852, 'iPhone Pro', { top: 59, bottom: 34 }],
  [390, 844, 'iPhone 14', { top: 47, bottom: 34 }],
  [402, 874, 'iPhone 17', { top: 62, bottom: 34 }],
  [430, 932, 'großes iPhone', { top: 59, bottom: 34 }],
  [812, 375, 'iPhone mini quer', { left: 50, right: 50, bottom: 21 }],
  [874, 402, 'iPhone 17 quer', { left: 62, right: 62, bottom: 21 }],
  [667, 375, 'iPhone SE quer', {}],
  [740, 360, 'Android quer', {}],
  [569, 277, 'Android quer, Schrift 130 %', {}]
];
// Große Schrift: Chrome auf Android vergrößert damit die ganze Seite, sie bekommt also entsprechend weniger Platz
const GROSS = [[313, 556, 'Android, Schrift 115 %', {}], [277, 492, 'Android, Schrift 130 %', {}], [240, 427, 'Android, Schrift 150 %', {}], [206, 458, 'Android, Schrift 200 %', {}]];

const LAYOUT = `
  const out = [];
  const vw = window.innerWidth, vh = window.innerHeight;
  const eng = vw < 300 || vh < 300;   // große Schrift: Hier darf gerollt werden, und die Knöpfe unten stehen in zwei Reihen
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + ' „' + el.textContent.trim().slice(0, 24) + '“';
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  if (document.documentElement.scrollWidth > vw) out.push('Seite ist breiter als der Bildschirm: ' + document.documentElement.scrollWidth + ' > ' + vw);
  const dlg = document.querySelector('dialog[open]');
  const scope = dlg || document;
  // freigehaltene Ränder des Geräts (Aussparung, Statusleiste, Home-Balken)
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  document.body.appendChild(probe);
  const pcs = getComputedStyle(probe);
  const safe = { t: parseFloat(pcs.paddingTop) || 0, r: parseFloat(pcs.paddingRight) || 0, b: parseFloat(pcs.paddingBottom) || 0, l: parseFloat(pcs.paddingLeft) || 0 };
  probe.remove();
  if (EXPECT && (safe.t !== EXPECT.top || safe.l !== EXPECT.left || safe.b !== EXPECT.bottom || safe.r !== EXPECT.right)) out.push('Ränder nicht nachgestellt: ' + JSON.stringify(safe));
  window.scrollTo(0, 0);
  for (const el of scope.querySelectorAll('button, select, input, label.as-button, h1, h2, .hero-big, .mini-value, #toast-text')) {
    if (!vis(el) || el.classList.contains('visually-hidden')) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > vh) continue;   // weiter unten in der Liste: kommt beim Rollen in den freien Bereich
    if (r.left < safe.l - 0.5 || r.right > vw - safe.r + 0.5) out.push('liegt seitlich in der Aussparung: ' + name(el));
    const rolled = dlg && dlg.querySelector('.sheet-inner').scrollTop > 0;   // im Fenster nach oben gerollt: vom Fenster verdeckt, nicht von der Aussparung
    if (!rolled && r.top < safe.t - 0.5) out.push('liegt oben unter Statusleiste/Aussparung: ' + name(el) + ' ' + Math.round(r.top) + ' < ' + safe.t);
    // Fenster mit langem Inhalt rollen: dort zählt weiter unten, ob das unterste Element erreichbar ist
    const sheet = dlg && dlg.querySelector('.sheet-inner');
    const rolls = sheet && sheet.scrollHeight > sheet.clientHeight + 1;
    const fixed = (dlg && !rolls) || el.closest('.bar') || el.closest('.toast');
    if (fixed && r.bottom > vh - safe.b + 0.5) out.push('liegt unten im Bereich des Home-Balkens: ' + name(el) + ' ' + Math.round(r.bottom) + ' > ' + (vh - safe.b));
  }
  // nichts darf abgeschnitten sein
  for (const el of scope.querySelectorAll('h1, .c-time, .c-ml, .c-gap, .cols span, .day-title, .day-count, .dchip, #btn-diaper, .kind, .chip, .primary, .secondary, .link, .hero-label, .hero-big, .hero-detail, .hero-next, .mini-value, .sheet-head h2, input, select, #toast-text, #toast-undo, .step, #btn-bottle, .mini-label, .dd-summary, .qr-code, .by, #family-line, #who-now, .feeds-line span, .feeds-list span')) {
    if (!vis(el) || el.classList.contains('visually-hidden')) continue;
    if (el.id === 'join-code' && vw < 240) continue;   // 16 Zeichen passen bei doppelter Schrift nicht mehr; das Feld rollt
    if (el.id === 'who-other' || (el.id === 'who-now' && el.textContent.length > 12)) continue;   // lange Namen: Das Feld rollt, oben steht „Großmut…“
    if (el.scrollWidth > el.clientWidth + 1) out.push('abgeschnitten: ' + name(el) + ' ' + el.scrollWidth + ' > ' + el.clientWidth);
    const r = el.getBoundingClientRect();
    if (r.left < -0.5 || r.right > vw + 0.5) out.push('ragt seitlich hinaus: ' + name(el));
  }
  // Mehrzeiliges: Ragt der Text unten aus seinem Platz heraus, verdeckt ihn das Nächste
  for (const el of scope.querySelectorAll('p, h2, h3, label, .hint, .preview, button')) {
    if (!vis(el) || el.classList.contains('visually-hidden') || getComputedStyle(el).display === 'inline') continue;
    if (el.matches('.hero-big, .feeds-line')) continue;   // Absicht: enge Zeile für große Ziffern, größere Tippfläche für „Ansehen“
    if (el.scrollHeight > el.clientHeight + 2) out.push('Text ragt unten heraus: ' + name(el) + ' ' + el.scrollHeight + ' > ' + el.clientHeight);
  }
  // Datum und Uhrzeit: Was in den Feldern steht, meldet der Browser nicht als abgeschnitten – also nachmessen
  const pen = document.createElement('canvas').getContext('2d');
  for (const el of scope.querySelectorAll('input[type=date], input[type=time]')) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el);
    pen.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const need = pen.measureText(el.type === 'date' ? '22.12.2026' : '22:38').width, room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (need > room) out.push('Feld zu schmal für seinen Inhalt: ' + name(el) + ' ' + Math.ceil(need) + ' > ' + Math.floor(room));
  }
  // Tippflächen groß genug
  for (const el of scope.querySelectorAll('button, select, input[type=date], input[type=time], label.as-button, label.amount-box')) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 44 || r.width < 44) out.push('Tippfläche zu klein: ' + name(el) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
  }
  // Die Kurzmeldung mit „Rückgängig“ darf nie dort erscheinen, wo ein Knopf liegt, der speichert oder löscht:
  // sonst nähme ein zweiter Tipp auf dieselbe Stelle das Gespeicherte gleich wieder zurück.
  {
    const toast = document.getElementById('toast'), undo = document.getElementById('toast-undo');
    const th = toast.hidden, uh = undo.hidden;
    toast.hidden = false; undo.hidden = false;
    const t = toast.getBoundingClientRect();
    toast.hidden = th; undo.hidden = uh;
    for (const el of document.querySelectorAll('#btn-diaper, #btn-bottle, #dlg-diaper .kind, #diaper-save, #diaper-delete, #bottle-save, #bottle-delete')) {
      if (!vis(el) || (el.matches('.kind') && el.closest('dialog').dataset.mode === 'entry')) continue;   // beim Ändern wählen sie nur aus
      const b = el.getBoundingClientRect();
      if (b.left < t.right && b.right > t.left && b.top < t.bottom + (eng ? 0 : 8) && b.bottom > t.top - (eng ? 0 : 8)) out.push('Kurzmeldung erscheint über einem Knopf: ' + name(el) + ' (' + Math.round(b.top) + '–' + Math.round(b.bottom) + ', Meldung ' + Math.round(t.top) + '–' + Math.round(t.bottom) + ')');
    }
  }
  if (dlg) {
    const r = dlg.getBoundingClientRect();
    if (r.top < -0.5 || r.bottom > vh + 0.5) out.push('Fenster passt nicht auf den Bildschirm: ' + Math.round(r.top) + ' bis ' + Math.round(r.bottom) + ' von ' + vh);
    // Eintrag und Windel: „Abbrechen“ und der Speichern-Knopf sind ohne Rollen zu sehen (auch quer)
    const long = dlg.id === 'dlg-settings' || ((dlg.id === 'dlg-join' || dlg.id === 'dlg-share') && vh < 700);   // darf rollen
    if (!long && !eng && !dlg.querySelector('.hint:not([hidden])')) {
      for (const el of dlg.querySelectorAll('.sheet-head button, .primary, .kind, .step, .amount-box')) {
        if (!vis(el)) continue;
        const b = el.getBoundingClientRect();
        if (b.top < r.top - 0.5 || b.bottom > Math.min(vh, r.bottom) + 0.5) out.push('ohne Rollen nicht zu sehen: ' + name(el));
      }
    }
    // die Knöpfe „Nass/Stuhl/Beides“ liegen nicht über den Knöpfen der unteren Leiste (Doppeltipp-Gefahr)
    if (dlg.id === 'dlg-diaper') {
      const barTop = Math.min(document.getElementById('btn-bottle').getBoundingClientRect().top, document.getElementById('btn-diaper').getBoundingClientRect().top);
      for (const el of dlg.querySelectorAll('.kind')) {
        const b = el.getBoundingClientRect();
        if (vh > 480 && !eng && b.bottom > barTop + 0.5 && b.top < vh) out.push('liegt über der unteren Leiste: ' + name(el) + ' ' + Math.round(b.bottom) + ' > ' + Math.round(barTop));
      }
    }
    const inner = dlg.querySelector('.sheet-inner');
    if (inner.scrollWidth > inner.clientWidth + 1) out.push('Fenster-Inhalt zu breit');
    // unterster Knopf muss erreichbar sein (zur Not durch Rollen im Fenster)
    inner.scrollTop = inner.scrollHeight;
    const last = [...inner.querySelectorAll('button, label.as-button, p')].filter(vis).pop();
    if (last) { const lr = last.getBoundingClientRect(); if (lr.bottom > vh - safe.b + 0.5) out.push('unterstes Element nicht erreichbar: ' + name(last) + ' ' + Math.round(lr.bottom) + ' > ' + (vh - safe.b)); }
    if (dlg.scrollHeight > dlg.clientHeight + 1) out.push('das Fenster selbst lässt sich verschieben: ' + dlg.scrollHeight + ' > ' + dlg.clientHeight);
    // Ganz nach unten gerollt: „Fertig“ und „Abbrechen“ stehen trotzdem noch oben im Fenster, und darüber schaut nichts heraus
    if (!eng && vh > 480 && inner.scrollTop > 20) {
      const strip = document.elementFromPoint(r.left + r.width / 2, r.top + 3);
      if (!strip || !strip.closest('.sheet-head')) out.push('über der Kopfzeile schaut etwas heraus: ' + (strip ? name(strip) : 'nichts'));
    }
    if (!eng && vh > 480) for (const el of dlg.querySelectorAll('.sheet-head button')) {
      const b = el.getBoundingClientRect(), hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      if (b.top < r.top - 0.5 || (hit !== el && !el.contains(hit))) out.push('beim Rollen verschwunden: ' + name(el));
    }
    inner.scrollTop = 0;
    // Nichts liegt unter der Kopfzeile, solange nicht gerollt ist
    for (const el of inner.querySelectorAll('label, span, p, h3, input, select, button')) {
      if (!vis(el) || el.closest('.sheet-head') || el.classList.contains('visually-hidden')) continue;
      const b = el.getBoundingClientRect(), head = dlg.querySelector('.sheet-head').getBoundingClientRect();
      if (b.top < head.bottom - 0.5) out.push('liegt unter der Kopfzeile: ' + name(el) + ' ' + Math.round(b.top) + ' < ' + Math.round(head.bottom));
    }
    // Menge und „ml“ stehen zusammen in der Mitte ihres Felds (eine Ziffer ist 1ch breit, das Feld 0,3ch breiter als die Zahl)
    if (dlg.id === 'dlg-bottle') {
      const field = document.getElementById('bottle-ml'), f = field.getBoundingClientRect(), box = dlg.querySelector('.amount-box').getBoundingClientRect();
      const n = Math.max(1, field.value.length), from = f.right - f.width * n / (n + 0.3), to = dlg.querySelector('.unit').getBoundingClientRect().right;
      const off = (from + to) / 2 - (box.left + box.right) / 2;
      if (Math.abs(off) > 1.5) out.push('Menge steht nicht in der Mitte: ' + off.toFixed(1));
      pen.font = getComputedStyle(field).fontWeight + ' ' + getComputedStyle(field).fontSize + ' ' + getComputedStyle(field).fontFamily;
      if (pen.measureText('0'.repeat(n)).width > f.width) out.push('Menge abgeschnitten');
    }
  } else {
    const bar = document.querySelector('.bar').getBoundingClientRect();
    const pre = document.getElementById('btn-bottle').getBoundingClientRect(), side = document.getElementById('btn-diaper').getBoundingClientRect();
    if (Math.abs(pre.top - side.top) > 0.5 || Math.abs(pre.height - side.height) > 0.5 || Math.abs(pre.width - side.width) > 0.5) out.push('Knöpfe unten stehen schief oder sind verschieden groß');
    if (pre.right > side.left) out.push('Knöpfe unten überlappen');
    // die Schrift bleibt in den Knöpfen
    for (const el of [document.getElementById('btn-bottle'), document.getElementById('btn-diaper')]) {
      const range = document.createRange(); range.selectNodeContents(el);
      const w = range.getBoundingClientRect(), b = el.getBoundingClientRect();
      if (w.left < b.left + 4 || w.right > b.right - 4) out.push('Schrift im Knopf zu breit: ' + name(el) + ' ' + Math.round(w.width) + ' in ' + Math.round(b.width));
    }
    // Kopfzeile: Titel, Name und beide Knöpfe liegen nicht übereinander, die beiden Zeichen stehen neben dem Titel
    const words = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect(); };
    const top = [...document.querySelectorAll('.top > *')].filter(vis);
    top.forEach((a, i) => top.slice(i + 1).forEach((b) => {
      const text = a.tagName === 'H1' || b.tagName === 'H1';   // zum Titel zählt nur die Schrift: Bei großer Schrift reicht die Tippfläche des Namens bis an ihn heran
      const r = text && !a.matches('.icon-btn') ? words(a) : a.getBoundingClientRect(), q = text && !b.matches('.icon-btn') ? words(b) : b.getBoundingClientRect();
      if (r.left < q.right - 0.5 && q.left < r.right - 0.5 && r.top < q.bottom - 0.5 && q.top < r.bottom - 0.5) out.push('Kopfzeile überlappt: ' + name(a) + ' / ' + name(b));
      if (a.matches('.icon-btn') && b.matches('.icon-btn') && Math.abs(r.top - q.top) > 0.5) out.push('Kopfzeile: Die Zeichen stehen nicht nebeneinander');
    }));
    // Zeit, Menge und Abstand stehen genau unter ihren Überschriften
    const cols = [...document.querySelectorAll('.cols span')].map((el) => el.getBoundingClientRect().right), row = document.querySelector('.row');
    if (cols.length && row) [...row.children].forEach((el, i) => { if (i && Math.abs(el.getBoundingClientRect().right - cols[i]) > 1.5) out.push('Spalte ' + (i + 1) + ' steht nicht unter ihrer Überschrift'); });
    if (bar.bottom > vh + 0.5 || bar.top < vh - 140) out.push('Leiste unten sitzt falsch: ' + Math.round(bar.top) + '–' + Math.round(bar.bottom));
    const toast = document.getElementById('toast');
    if (vis(toast)) {
      const t = toast.getBoundingClientRect();
      const gear = document.getElementById('btn-settings').getBoundingClientRect();
      if (t.bottom > bar.top) out.push('Kurzmeldung liegt auf der Leiste');
      if (t.left < 0 || t.right > vw || t.top < 0) out.push('Kurzmeldung ragt hinaus');
      if (t.top < gear.bottom - 0.5) out.push('Kurzmeldung verdeckt die Einstellungen');
      if (t.top > vh / 2) out.push('Kurzmeldung sitzt unten statt oben');
      const big = document.getElementById('last-big');
      if (vis(big) && t.height < 60) {   // einzeilige Meldung: Die Zeit darunter bleibt ganz zu sehen
        const b = big.getBoundingClientRect(), top = b.top + (parseFloat(getComputedStyle(big).lineHeight) - parseFloat(getComputedStyle(big).fontSize) * 0.72) / 2;
        if (t.bottom > top) out.push('Kurzmeldung verdeckt die Zeit: ' + t.bottom.toFixed(1) + ' > ' + top.toFixed(1));
      }
    }
    // letztes Listenelement lässt sich über die Leiste rollen
    window.scrollTo(0, document.documentElement.scrollHeight);
    const lastEl = [...document.querySelectorAll('.app > section:last-of-type button, .app > section:last-of-type p')].filter(vis).pop();
    if (lastEl) { const lr = lastEl.getBoundingClientRect(); if (lr.bottom > bar.top + 0.5) out.push('Listenende bleibt hinter der Leiste: ' + name(lastEl)); }
    window.scrollTo(0, 0);
  }
  return out;`;

for (const [w, h, label, insets] of [...SIZES, ...GROSS]) test(`Darstellung ${label} (${w}×${h}): nichts abgeschnitten, alles erreichbar`, async () => {
  const found = [];
  const family = newFamily();
  const check = async (label) => { for (const m of await A.js(`const EXPECT = ${JSON.stringify(A.insets)};` + LAYOUT)) found.push(`${label}: ${m}`); };
  try {
    {
      await A.viewport(w, h, insets);
      // leer
      await A.fresh('2026-12-19T15:00:00');
      await check(`${label}, leer`);
      // gefüllt
      await A.fresh('2026-12-19T15:00:00', RICH());
      await check(`${label}, Verlauf`);
      // Kurzmeldung mit Rückgängig
      await A.tap('#btn-diaper');
      await check(`${label}, Wickeln`);
      await A.tap('#kind-NS');
      await check(`${label}, Kurzmeldung`);
      await A.tap('#toast-undo');
      // Fenster
      await A.tap('#btn-bottle');
      await check(`${label}, Pre-Milch`);
      await A.fill('#bottle-ml', '');
      await A.tap('#bottle-save');
      await check(`${label}, Pre-Milch mit Fehler`);
      await A.fill('#bottle-ml', '999');
      await A.tap('#bottle-save');
      await check(`${label}, Kurzmeldung Pre-Milch`);
      await A.tap('#toast-undo');
      await A.tap('.row');
      await check(`${label}, Pre-Milch ändern`);
      await A.tap('#bottle-delete');
      await check(`${label}, Pre-Milch löschen scharf`);
      await A.tap('#bottle-cancel');
      await A.tap('.dchip');
      await check(`${label}, Windel ändern`);
      await A.tap('#diaper-delete');
      await check(`${label}, Windel löschen scharf`);
      await A.tap('#diaper-cancel');
      // Nachtragen für gestern, und mit dem längsten Hinweis
      await A.tap('#btn-bottle');
      await A.fill('#bottle-time', '23:50');
      assert.equal(await A.txt('#bottle-note'), 'Für gestern, 23:50.');
      await check(`${label}, Pre-Milch für gestern`);
      await A.fill('#bottle-date', '2026-12-19');
      assert.equal(await A.txt('#bottle-note'), 'Die Uhrzeit liegt in der Zukunft. Stimmt das Datum?');
      await check(`${label}, Pre-Milch mit dem längsten Hinweis`);
      await A.tap('#bottle-cancel');
      await A.tap('#btn-diaper');
      await A.fill('#diaper-time', '23:50');
      await check(`${label}, Wickeln für gestern`);
      await A.tap('#diaper-cancel');
      await A.tap('#btn-settings');
      await check(`${label}, Einstellungen`);
      await A.tap('#btn-feeds');
      await check(`${label}, frühere Stillzeiten`);
      await A.tap('#btn-join');
      await check(`${label}, Verbinden`);
      await A.tap('#join-save');
      await check(`${label}, Verbinden mit Fehler`);
      await A.tap('#join-cancel');
      await join(A, family.code, 'Mama');
      await sleep(3600);
      await check(`${label}, verbunden`);
      await A.tap('#btn-settings');
      await check(`${label}, Einstellungen verbunden`);
      await A.tap('#btn-share');
      await until('QR-Code fehlt', async () => (await A.openDialog()) === 'dlg-share');
      await sleep(660);
      await check(`${label}, QR-Code`);
      await A.tap('#share-close');
      // die breitesten Angaben oben: viele Stunden, Tage, langes Datum, „Fällig seit“; danach ein langer Name in der Kopfzeile
      await A.advance(3 * HOUR + 38 * MIN);
      await check(`${label}, fällig`);
      await A.advance(19 * HOUR + 10 * MIN);
      await check(`${label}, gestern`);
      await A.advance(9 * 24 * HOUR);
      assert.match(await A.txt('#last-detail'), /^Sa, 19\. Dez\., 14:20 · 999 ml$/);
      await check(`${label}, vor Tagen`);
      await A.tap('#btn-who');
      await A.fill('#who-other', 'Großmutter Annemarie Kö');
      await check(`${label}, Wer trägt ein`);
      await A.tap('#who-form button[type="submit"]');
      await sleep(3600);
      await check(`${label}, langer Name`);
      // Fehlerbalken
      await A.js(`document.getElementById('error-bar').textContent = 'Schutz ausgelöst: Dabei wären Einträge verschwunden. Es wurde nichts geändert.'; document.getElementById('error-bar').hidden = false;`);
      await check(`${label}, Fehlermeldung`);
    }
  } finally {
    await A.viewport(375, 812);
  }
  assert.deepEqual(found, []);
});

const CONTRAST = `
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const parse = (s) => { const m = /rgba?\\(([^)]+)\\)/.exec(s); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 }; };
  const bgOf = (el) => { for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0.99) return c.rgb; } return parse(getComputedStyle(document.documentElement).backgroundColor).rgb; };
  const out = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('.app *, .bar *, .toast *, .install:not([hidden]) *, dialog[open] *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const field = el.matches('input, select');
    if (!own && !field) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden') continue;
    const fg = parse(cs.color);
    const bg = bgOf(el);
    const l1 = lum(fg.rgb), l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 600;
    const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    const key = (el.id || el.className || el.tagName) + cs.color + bg;
    if (ratio < need && !seen.has(key)) { seen.add(key); out.push((el.id ? '#' + el.id : '.' + String(el.className).trim().split(/\\s+/).join('.')) + ' „' + (el.textContent || el.value).trim().slice(0, 20) + '“ ' + ratio.toFixed(2) + ' < ' + need); }
  }
  return out;`;

test('Lesbarkeit: Kontrast hell und dunkel', async () => {
  const found = [];
  try {
    for (const scheme of ['light', 'dark']) {
      await A.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      const check = async (label) => { for (const m of await A.js(CONTRAST)) found.push(`${scheme}, ${label}: ${m}`); };
      await A.fresh('2026-12-19T15:00:00');
      await check('leer');
      await A.fresh('2026-12-19T15:00:00', RICH());
      await check('Verlauf');
      await A.tap('#btn-diaper');
      await check('Wickeln');
      await A.fill('#diaper-time', '23:59');
      await check('Wickeln für gestern');
      await A.fill('#diaper-date', '2026-12-19');
      await A.tap('#kind-N');
      await check('Wickeln mit Fehler');
      await A.tap('#diaper-cancel');
      await A.tap('#btn-bottle');
      await check('Pre-Milch');
      await A.fill('#bottle-ml', '');
      await A.tap('#bottle-save');
      await check('Pre-Milch mit Fehler');
      await A.tap('#bottle-cancel');
      await A.tap('.row');
      await A.tap('#bottle-delete');
      await check('Pre-Milch ändern, Löschen scharf');
      await A.tap('#bottle-cancel');
      await A.tap('.dchip');
      await A.tap('#diaper-delete');
      await check('Windel ändern, Löschen scharf');
      await A.tap('#diaper-cancel');
      await A.tap('#btn-settings');
      await A.tap('#btn-feeds');
      await A.js(`const p = document.getElementById('import-status'); p.textContent = 'Das ist keine Sicherung aus dieser App.'; p.classList.add('error');`);
      await check('Einstellungen');
      await A.tap('#btn-join');
      await A.tap('#join-form [data-name="Oma"]');
      await A.tap('#join-save');
      await check('Verbinden mit Fehler');
      await A.tap('#join-cancel');
      const family = newFamily();
      await join(A, family.code, 'Mama');
      await A.tap('#btn-who');
      await A.tap('#who-form button[type="submit"]');
      await check('Wer trägt ein?');
      await A.tap('#who-cancel');
      await A.js(`localStorage.setItem('stillen.daten.v1.allein.1', ${JSON.stringify(JSON.stringify(state([bottle('alt', '2026-12-10T10:00:00', 50)])))});`);
      await A.tap('#btn-settings');
      await check('Einstellungen verbunden');
      await A.tap('#btn-old');
      await check('Dazuholen scharf');
      const red = (sel) => A.js(`const e = document.querySelector('${sel}'); return [e.textContent, getComputedStyle(e).backgroundColor];`);
      const [first, color] = await red('#btn-old');
      await A.tap('#btn-leave');
      await check('Trennen scharf');
      assert.deepEqual([first, await red('#btn-leave')], ['Wirklich dazuholen?', ['Wirklich trennen?', color]], 'beide sehen gleich aus');
      await A.tap('#btn-invite');
      await until('QR-Code fehlt', async () => (await A.openDialog()) === 'dlg-share');
      await sleep(660);
      await check('QR-Code');
      await A.tap('#share-close');
      await A.tap('#btn-diaper');
      await A.tap('#kind-N');
      await check('Kurzmeldung');
      await A.advance(4 * HOUR);
      await check('fällig');
      await A.js(`document.getElementById('error-bar').textContent = 'Der Speicher ist voll.'; document.getElementById('error-bar').hidden = false;`);
      await check('Fehlermeldung');
    }
  } finally {
    await A.send('Emulation.setEmulatedMedia', { features: [] });
  }
  assert.deepEqual(found, []);
});

/* ---------- Gemeinsames Tagebuch ---------- */

// Ein zweites „Handy“ öffnen; „done“ schließt es wieder
async function phone(url, when = '2026-12-19T15:00:00') {
  const t = await Tab.open();
  await t.send('Page.navigate', { url });
  await sleep(150);
  await t.ready();
  await t.js(`localStorage.clear(); __qa.set(${ts(when)});`);
  await t.js('window.__alt = true;');
  await t.send('Page.navigate', { url: 'about:blank' });
  await t.send('Page.navigate', { url });
  await sleep(200);
  await t.ready();
  return t;
}
const closeTab = (t) => fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${t.id}`).catch(() => {});
async function until(what, fn, ms = 6000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(80); }
  throw new Error(what + ' – zuletzt: ' + JSON.stringify(last));
}
async function join(t, code, name) {
  await t.tap('#btn-settings');
  await t.tap('#btn-join');
  await t.fill('#join-code', code);
  await t.tap(`#join-form [data-name="${name}"]`);
  await t.tap('#join-save');
  await until('verbindet nicht', async () => (await t.openDialog()) === '');
  await sleep(660);
}
// Fenster nach vorn holen, wie wenn jemand die App öffnet (im Hintergrund ruht der Abgleich)
const nudge = async (t) => { await t.send('Page.bringToFront'); await t.js(`window.dispatchEvent(new Event('focus'));`); };
// „from“ schickt alles ab, dann holt „to“ es sich
async function handOver(from, to) {
  await from.send('Page.bringToFront');
  await until('Abgleich bleibt hängen', () => from.js(`const f = JSON.parse(localStorage.getItem('stillen.familie.v1')); return !f || (!Object.keys(f.zeit).length && !Object.keys(f.weg).length);`));
  await nudge(to);
}
const offline = (t, on) => t.send('Network.enable').then(() => t.send('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }));

test('Familie: vorhandene Einträge wandern mit, Oma trägt ein, beide sehen dasselbe', async () => {
  const f = newFamily();
  const old = state([bottle('b1', '2026-12-19T13:00:00', 60)], [diaper('d1', '2026-12-19T12:00:00', 'NS')],
    { entries: [entry('e1', '2026-12-19T14:05:00', '2026-12-19T14:30:00', 'L'), entry('e2', '2026-12-19T11:00:00', '2026-12-19T11:20:00', 'R')] });
  await A.fresh('2026-12-19T15:00:00', old);
  assert.equal(await A.shown('#family-line'), false, 'ohne Familie sieht alles aus wie immer');
  assert.equal(await A.shown('#backup-line'), true);
  await A.tap('#btn-settings');
  assert.equal(await A.shown('#family-on'), false);
  await A.tap('#btn-join');
  assert.match(await A.txt('#join-keep-label'), /stehen schon 4 Einträge/);
  // Fehler: kein Code, kein Name, falscher Code, Code nur zum Ansehen
  await A.tap('#join-save');
  assert.match(await A.txt('#join-note'), /16 Zeichen/);
  await A.fill('#join-code', f.code.toLowerCase().replace(/-/g, ' '));
  await A.tap('#join-save');
  assert.match(await A.txt('#join-note'), /Familienmitglied auswählen/);
  await A.tap('#join-form [data-name="Mama"]');
  assert.equal(await A.val('#join-name'), 'Mama');
  await A.fill('#join-code', '0000-0000-0000-0000');
  await A.tap('#join-save');
  await until('Meldung fehlt', async () => /stimmt nicht/.test(await A.txt('#join-note')));
  await A.fill('#join-code', f.read);
  await A.tap('#join-save');
  await until('Meldung fehlt', async () => /nur zum Ansehen/.test(await A.txt('#join-note')));
  assert.equal(await A.raw('stillen.familie.v1'), null, 'noch nicht verbunden');
  A.problems.length = 0;
  await A.fill('#join-code', f.code);
  await A.tap('#join-save');
  await until('Meldung fehlt', async () => (await A.txt('#toast-text')) === 'Verbunden als Mama');
  assert.equal(await A.txt('#family-line'), 'Gemeinsames Tagebuch · Mama');
  assert.equal(await A.shown('#backup-line'), false);
  assert.deepEqual((await A.store()).entries, old.entries, 'auf Mamas Handy ändert sich nichts');

  // Oma kommt über den Einladungs-Link
  const B = await phone(OMA + 'mitmachen.html#' + f.code);
  try {
    assert.equal(await B.openDialog(), 'dlg-join');
    assert.equal(await B.val('#join-code'), f.code);
    assert.equal(await B.shown('#join-keep'), false, 'nichts mitzunehmen');
    await sleep(650);
    await B.tap('#join-form [data-name="Oma"]');
    await B.tap('#join-save');
    await until('Oma sieht nichts', async () => (await B.all('.row')).length === 1);
    assert.equal(await B.js('return location.hash;'), '', 'der Code steht nicht mehr in der Adresse');
    // den Link noch einmal geöffnet: keine Frage, und der Code verschwindet wieder aus der Adresse
    await B.js(`window.__alt = true; location.href = 'mitmachen.html#${f.code}';`);
    await sleep(400);
    await B.ready();
    assert.deepEqual([await B.openDialog(), await B.js('return location.pathname + location.hash;')], ['', '/stillen/']);
    const a = await A.store(), b = await B.store();
    assert.deepEqual([b.entries, b.diapers, b.bottles], [a.entries, a.diapers, a.bottles], 'samt den früheren Stillzeiten');
    assert.equal(b.entries.length, 2);
    // Oma trägt Pre-Milch ein – Mama sieht es und von wem
    await sleep(700);
    await B.tap('#btn-bottle');
    await B.fill('#bottle-ml', '90');
    await B.tap('#bottle-save');
    await handOver(B, A);
    await until('Mama sieht Omas Eintrag nicht', async () => (await A.txt('#last-detail')) === 'Heute 15:00 · 90 ml');
    await A.tap('.row');
    assert.equal(await A.txt('#bottle-by'), 'Eingetragen von Oma');
    await A.tap('#bottle-cancel');
    await A.tap('.dchip');
    assert.equal(await A.shown('#diaper-by'), false, 'bei eigenen Einträgen steht nichts');
    await A.tap('#diaper-cancel');
    // Mama ändert, löscht und nimmt zurück
    await A.tap('.row');
    await A.tap('#bottle-plus');
    await A.tap('#bottle-save');
    await handOver(A, B);
    await until('Änderung kommt nicht an', async () => (await B.store()).bottles[0].ml === 100);
    await A.tap('.row');
    await A.tap('#bottle-delete');
    await sleep(650);
    await A.tap('#bottle-delete');
    await handOver(A, B);
    await until('Löschen kommt nicht an', async () => (await B.store()).bottles.length === 1);
    await A.tap('#toast-undo');
    await handOver(A, B);
    await until('Zurücknehmen kommt nicht an', async () => (await B.store()).bottles.length === 2);
    assert.deepEqual([(await B.store()).entries, (await A.store()).entries], [old.entries, old.entries], 'die früheren Stillzeiten sind überall unverändert');
    // ohne Zutun: Neues erscheint von selbst innerhalb weniger Sekunden
    await B.tap('#btn-diaper');
    await B.tap('#kind-S');
    await A.send('Page.bringToFront');
    await until('erscheint nicht von selbst', async () => (await A.store()).diapers.length === 2, 17000);
    assert.deepEqual([A.problems, B.problems], [[], []]);
  } finally { await closeTab(B); }
});

test('Familie: ohne Netz weiter eintragen, später nachholen; Server kurz weg', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00');
  await join(A, f.code, 'Mama');
  const B = await phone(OMA);
  try {
    await join(B, f.code, 'Oma');
    await offline(A, true);
    await A.tap('#btn-diaper');
    await A.tap('#kind-N');
    assert.equal(await A.txt('#diaper-last'), 'gerade eben · nass', 'sofort auf dem Handy');
    await B.tap('#btn-bottle');
    await B.fill('#bottle-ml', '70');
    await B.tap('#bottle-save');
    await sleep(500);
    await offline(A, false);
    await nudge(A);
    await until('Mama holt nicht nach', async () => (await A.store()).bottles.length === 1);
    await handOver(A, B);
    await until('Oma bekommt es nicht', async () => (await B.store()).diapers.length === 1);
    // Server ist weg: Meldung erst nach einer Weile, Einträge gehen trotzdem; danach kommt alles an
    await stopApi();
    await A.tap('#btn-bottle');
    await A.fill('#bottle-ml', '40');
    await A.tap('#bottle-save');
    await until('merkt den Ausfall nicht', async () => { await A.tap('#btn-settings'); const x = await A.txt('#family-status'); await A.tap('#set-close'); return x === 'Verbunden als Mama. Gerade ohne Verbindung. Einträge werden von selbst nachgeholt.'; });
    assert.equal(await A.txt('#family-line'), 'Gemeinsames Tagebuch · Mama', 'ein kurzer Aussetzer macht niemanden nervös');
    assert.equal(await A.js(`return getComputedStyle(document.getElementById('family-line')).textAlign;`), 'center', 'auch zweizeilig mittig');
    startApi();
    await waitFor(API + '/gesund', 'Familien-Server');
    await handOver(A, B);
    await until('kommt nach dem Ausfall nicht an', async () => (await B.store()).bottles.length === 2);
    A.problems.length = 0; B.problems.length = 0;
  } finally { await offline(A, false); await closeTab(B); }
});

test('Familie: Namen auswählen und wechseln, auch ohne Netz; Neue stehen danach bei allen zur Auswahl', async () => {
  const names = (t, box) => t.js(`return [...document.querySelectorAll('${box} [data-name]')].map((b) => b.dataset.name + (b.getAttribute('aria-pressed') === 'true' ? '*' : ''));`);
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00');
  assert.equal(await A.shown('#btn-who'), false, 'ohne Familie gibt es nichts zu wählen');
  await join(A, f.code, 'Mama');
  assert.equal(await A.txt('#who-now'), 'Mama');
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  await sleep(700);
  // ein Tipp auf den Namen genügt
  await A.tap('#btn-who');
  assert.equal(await A.openDialog(), 'dlg-who');
  assert.deepEqual(await names(A, '#who-names'), ['Mama*', 'Papa', 'Oma', 'Opa']);
  await A.tap('#who-names [data-name="Papa"]');
  assert.deepEqual([await A.openDialog(), await A.txt('#toast-text'), await A.txt('#who-now')], ['', 'Ab jetzt trägt Papa ein', 'Papa']);
  await sleep(700);
  await A.tap('.dchip');
  assert.equal(await A.txt('#diaper-by'), 'Eingetragen von Mama', 'was schon da war, bleibt bei Mama');
  await A.tap('#diaper-cancel');
  // ohne Netz nacheinander: Papa trägt ein, dann Tante Ida (neuer Name)
  await offline(A, true);
  await A.tap('#btn-bottle');
  await A.fill('#bottle-ml', '50');
  await A.tap('#bottle-save');
  await sleep(700);
  await A.tap('#btn-who');
  await A.tap('#who-form button[type="submit"]');
  assert.match(await A.txt('#who-note'), /Namen eintippen oder oben antippen/);
  await A.fill('#who-other', '  Tante   Ida ');
  await A.tap('#who-form button[type="submit"]');
  assert.equal(await A.txt('#who-now'), 'Tante Ida');
  await sleep(700);
  await A.advance(20 * MIN);
  await A.tap('#btn-bottle');
  await A.fill('#bottle-ml', '80');
  await A.tap('#bottle-save');
  await offline(A, false);
  await nudge(A);
  A.problems.length = 0;
  // Opa verbindet: Namen kommen von der Familie, „tante ida“ wird nicht doppelt angelegt
  const B = await phone(OMA + 'mitmachen.html#' + f.code);
  try {
    await handOver(A, B);
    await B.reload();
    await until('Namen der Familie fehlen', async () => (await names(B, '#join-names')).join() === 'Mama,Papa,Oma,Opa,Tante Ida');
    await B.fill('#join-name', 'tante ida');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.txt('#who-now')) === 'Tante Ida');
    await until('Einträge fehlen', async () => (await B.store()).bottles.length === 2);
    await sleep(700);
    const by = Object.fromEntries(await B.js(`const f = JSON.parse(localStorage.getItem('stillen.familie.v1')), d = JSON.parse(localStorage.getItem('stillen.daten.v1')); return d.bottles.map((x) => [x.ml, f.stand[x.id][2]]);`));
    assert.deepEqual(by, { 50: 'Papa', 80: 'Tante Ida' }, 'jeder Eintrag gehört dem, der ihn gemacht hat');
    await B.tap('#btn-who');
    assert.deepEqual(await names(B, '#who-names'), ['Mama', 'Papa', 'Oma', 'Opa', 'Tante Ida*']);
    await B.tap('#who-names [data-name="Opa"]');
    await B.reload();
    assert.equal(await B.txt('#who-now'), 'Opa', 'bleibt nach dem Neustart');
    assert.deepEqual([A.problems, B.problems], [[], []]);
  } finally { await offline(A, false); await closeTab(B); }
});

// Der QR-Code, wie er auf dem Bildschirm steht (hell und dunkel): Jedes Feld muss eindeutig hell oder dunkel sein und zum
// Inhalt passen, samt weißem Rand. Prüft Bildpunkte, nicht die Zeichenbefehle – sonst fällt falsches Aussehen nicht auf.
// Liest QR-Codes aus Bildern mit dem Leser, den Mac und iPhone mitbringen. Fehlt er, fällt der Test durch:
// Ein Test, der ohne Leser still „bestanden“ meldet, hat schon einmal einen unlesbaren Code durchgelassen.
function readQr(files) {
  const reader = `function run(argv) {
    ObjC.import('CoreImage'); ObjC.import('Foundation');
    const d = $.CIDetector.detectorOfTypeContextOptions($.CIDetectorTypeQRCode, $(), $());
    return JSON.stringify(argv.map((p) => {
      const f = d.featuresInImage($.CIImage.imageWithContentsOfURL($.NSURL.fileURLWithPath(p))), out = [];
      for (let i = 0; i < f.count; i++) out.push(ObjC.unwrap(f.objectAtIndex(i).messageString));
      return out;
    }));
  }`;
  return JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', reader, ...files], { encoding: 'utf8' }));
}

async function qrReadable(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-qr-')), files = [];
  for (const [scheme, w, h] of [['light', 375, 812], ['dark', 375, 812], ['light', 320, 568], ['dark', 812, 375]]) {
    await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await t.viewport(w, h);
    await sleep(120);
    const box = await t.js(`const e = document.querySelector('#share-qr svg'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height };`);
    assert.ok(box.width > 150 && Math.abs(box.width - box.height) < 1 && box.y >= 0 && box.y + box.height <= h, `${w}×${h}: ${JSON.stringify(box)}`);
    const { data } = await t.send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 3 } });
    files.push(path.join(dir, files.length + '.png'));
    fs.writeFileSync(files[files.length - 1], Buffer.from(data, 'base64'));
    const wrong = await t.js(`
      const want = StillenQR.matrix(${JSON.stringify(text)}), n = want.length + 8;
      const img = new Image(); img.src = 'data:image/png;base64,${data}'; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data, size = c.width / n;
      const lum = (x, y) => { const i = (Math.floor(y) * c.width + Math.floor(x)) * 4; return px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11; };
      let bad = 0;
      for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) {
        const dark = !!(want[r - 4] && want[r - 4][k - 4]);
        if ([[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]].some(([dx, dy]) => { const v = lum((k + dx) * size, (r + dy) * size); return dark ? v > 90 : v < 200; })) bad++;
      }
      return bad + ' von ' + n * n;`);
    assert.match(wrong, /^0 von /, `QR-Code ${scheme}, ${w}×${h}: Felder falsch: ${wrong}`);
  }
  assert.deepEqual(readQr(files), files.map(() => [text]), 'die Kamera liest etwas anderes');
  fs.rmSync(dir, { recursive: true, force: true });
  await t.send('Emulation.setEmulatedMedia', { features: [] });
  await t.viewport(375, 812);
}

test('Familie: Ist der Code vollständig, geht die Tastatur zu – am iPhone liegt „Verbinden“ sonst unter ihrer Leiste', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00', state([]));
  await A.tap('#btn-settings');
  await A.tap('#btn-join');
  const active = () => A.js('return document.activeElement.id;');
  const type = (text) => A.send('Input.insertText', { text });
  const clear = () => A.js(`document.querySelector('#join-code').select(); document.execCommand('delete');`);
  // Mit Maus und echter Tastatur bleibt das Feld angewählt: „Enter“ verbindet
  await A.tap('#join-code');
  await type(f.code);
  assert.deepEqual([await A.val('#join-code'), await active()], [f.code, 'join-code']);
  await clear();
  // Mit dem Finger: Zeichen für Zeichen; erst das letzte schließt die Tastatur
  const finger = async (sel, T = A) => {
    const p = await T.locate(sel);
    await T.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] });
    await T.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await T.tap(sel);
  };
  await finger('#join-code');
  for (const c of f.code.slice(0, -1)) { await type(c); assert.equal(await active(), 'join-code', 'noch nicht vollständig'); }
  await type(f.code.slice(-1));
  assert.deepEqual([await A.val('#join-code'), await active() === 'join-code'], [f.code, false], 'vollständig: Tastatur zu');
  // Vertippt: noch einmal antippen, verbessern – wieder erst beim letzten Zeichen; ebenso ein eingesetzter Link
  await finger('#join-code');
  assert.equal(await active(), 'join-code', 'lässt sich wieder anwählen');
  await A.js(`document.querySelector('#join-code').setSelectionRange(19, 19); document.execCommand('delete');`);
  assert.equal(await active(), 'join-code');
  await type(f.code.slice(-1));
  assert.notEqual(await active(), 'join-code');
  await finger('#join-code');
  await clear();
  await type(BASE + 'mitmachen.html#' + f.code);
  assert.deepEqual([await A.val('#join-code'), await active() === 'join-code'], [f.code, false], 'eingesetzter Link');
  await A.tap('#join-form [data-name="Papa"]');
  await A.tap('#join-save');
  await until('verbindet nicht', async () => (await A.txt('#toast-text')) === 'Verbunden als Papa');
  // dasselbe Feld in der Auswertung: mit der Maus bleibt es angewählt, mit dem Finger geht die Tastatur zu
  const V = await Tab.open();
  try {
    await V.send('Page.navigate', { url: GAST + 'auswertung.html' });
    await until('fragt nicht nach dem Code', async () => V.shown('#ask').catch(() => false));
    const there = () => V.js('return document.activeElement.id;');
    await V.tap('#ask-code');
    await V.send('Input.insertText', { text: f.read });
    assert.deepEqual([await V.val('#ask-code'), await there()], [f.read, 'ask-code']);
    await V.js(`document.querySelector('#ask-code').select(); document.execCommand('delete');`);
    await finger('#ask-code', V);
    await V.send('Input.insertText', { text: f.read.slice(0, -1) });
    assert.equal(await there(), 'ask-code');
    await V.send('Input.insertText', { text: f.read.slice(-1) });
    assert.deepEqual([await V.val('#ask-code'), await there() === 'ask-code'], [f.read, false]);
    await V.tap('#ask-go');
    await until('zeigt nichts an', async () => V.shown('#main'));
    assert.deepEqual(V.problems, []);
  } finally { await closeTab(V); }
});

test('Handy quer gedreht und zurück: Die Kopfzeile verschwindet nicht unter der Statusleiste', async () => {
  // Beim Zurückdrehen rückt das iPhone die installierte App 62 Punkte weiter – hier nachgemacht. War die Seite oben, bleibt sie oben.
  const y = (T) => T.js('return Math.round(window.scrollY);');
  const turn = async (T, w, h) => { await T.viewport(w, h); await until('dreht sich nicht', async () => (await T.js('return window.innerWidth;')) === w); await sleep(60); };
  const back = async (T) => { await turn(T, 402, 874); await T.js('window.scrollBy(0, 62);'); await sleep(120); };
  const roll = async (T, to) => {   // mit dem Finger
    await T.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 300 }] });
    await T.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await T.js(`window.scrollTo(0, ${to});`);
    await sleep(120);
  };
  // window.__vorher läuft einmal beim Drehen, noch vor der App (deshalb schon beim Laden angemeldet)
  const first = { source: `window.addEventListener('resize', () => { const f = window.__vorher; window.__vorher = null; if (f) f(); });` };
  const V = await Tab.open(), hook = await A.send('Page.addScriptToEvaluateOnNewDocument', first);
  try {
    await A.viewport(402, 874);
    await A.fresh('2026-12-19T15:00:00', RICH());
    await V.send('Page.addScriptToEvaluateOnNewDocument', first);
    await V.viewport(402, 874);
    await V.send('Page.navigate', { url: BASE + 'auswertung.html' });
    await until('Auswertung lädt nicht', async () => V.shown('#main').catch(() => false));
    for (const T of [V, A]) {
      await T.send('Page.bringToFront');   // nur ein sichtbares Fenster meldet Drehen und Rollen
      await turn(T, 874, 402);
      await back(T);
      assert.equal(await y(T), 0, 'war ganz oben und bleibt es');
      // quer gestartet: Dann ist die Seite schon verrutscht, wenn sie vom Drehen erfährt
      await turn(T, 874, 402);
      await sleep(1050);
      await T.js(`window.__vorher = () => { window.scrollTo(0, 62); window.__rutsch = window.scrollY; };`);
      await turn(T, 402, 874);
      await sleep(120);
      assert.deepEqual([await T.js('return window.__rutsch;'), await y(T)], [62, 0]);
      // und beim nächsten Mal quer steht sie zu tief: Das iPhone meldet dann −62, hier nur vorgetäuscht
      await sleep(1050);
      await T.js(`const echt = window.scrollTo, wo = Object.getOwnPropertyDescriptor(window, 'scrollY'); window.__zu = [];
        Object.defineProperty(window, 'scrollY', { get: () => -62, configurable: true });
        window.scrollTo = (...a) => { window.__zu.push(a); Object.defineProperty(window, 'scrollY', wo); window.scrollTo = echt; };`);
      await turn(T, 874, 402);
      await sleep(120);
      assert.deepEqual([await T.js('return window.__zu;'), await y(T)], [[[0, 0]], 0]);
      // weiter unten gelesen: bleibt an der Stelle
      await turn(T, 874, 402);
      await roll(T, 150);
      await back(T);
      assert.equal(await y(T), 212, 'weiter unten bleibt dieselbe Stelle zu sehen');
      // gleich nach dem Drehen selbst gerollt: gilt
      await roll(T, 0);
      await turn(T, 874, 402);
      await turn(T, 402, 874);
      await roll(T, 90);
      assert.equal(await y(T), 90, 'selbst gerollt');
      await roll(T, 0);
      // und nach einer Sekunde ohnehin
      await turn(T, 874, 402);
      await turn(T, 402, 874);
      await sleep(1050);
      await T.js('window.scrollTo(0, 70);');
      await sleep(120);
      assert.equal(await y(T), 70, 'später gerollt');
      await roll(T, 0);
    }
    // mit offenem Fenster: Solange es offen ist, bestimmt das iPhone (Tastatur); danach ist die Kopfzeile wieder da
    await turn(A, 874, 402);
    await A.tap('#btn-bottle');
    await back(A);
    assert.equal(await y(A), 62);
    await A.tap('#bottle-cancel');
    await until('rückt nicht zurück', async () => (await y(A)) === 0);
    // ebenso die Auswertung, solange die Tastatur für den Code offen ist
    await V.send('Page.bringToFront');
    await V.send('Page.navigate', { url: GAST + 'auswertung.html' });
    await until('fragt nicht nach dem Code', async () => V.shown('#ask').catch(() => false));
    await V.js(`document.body.style.minHeight = '2000px';`);
    await turn(V, 874, 402);
    await V.js(`document.querySelector('#ask-code').focus({ preventScroll: true });`);
    await back(V);
    assert.equal(await y(V), 62, 'das Feld bleibt über der Tastatur');
    await V.js(`document.activeElement.blur();`);
    await roll(V, 0);
    await turn(V, 874, 402);
    await back(V);
    assert.equal(await y(V), 0);
    assert.deepEqual([A.problems, V.problems], [[], []]);
  } finally {
    await A.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: hook.identifier });
    await closeTab(V);
    await A.viewport(375, 812);
  }
});

test('Handy quer mit offener Tastatur: „Speichern“ steht dicht unter der Menge, und das Feld springt nicht', async () => {
  // Das iPhone rückt das Feld in die Mitte des freien Streifens; darunter bleiben bis zur Leiste der Tastatur rund 80 Punkte
  try {
    for (const [w, h, insets] of [[874, 402, { left: 62, right: 62, bottom: 21 }], [812, 375, { left: 50, right: 50, bottom: 21 }], [667, 375, {}]]) {
      await A.viewport(w, h, insets);
      await A.fresh('2026-12-19T15:00:00', RICH());
      const place = () => A.js(`const f = document.querySelector('.amount-box').getBoundingClientRect(), s = document.querySelector('#bottle-save').getBoundingClientRect(), d = document.querySelector('#dlg-bottle').getBoundingClientRect();
        return { feld: f.top, abstand: s.top - f.bottom, bis: s.bottom - (f.top + f.bottom) / 2, hoehe: d.height, unten: d.bottom - s.bottom };`);
      for (const open of ['#btn-bottle', '.row']) {   // neu und ändern
        await A.tap(open);
        assert.equal(await A.openDialog(), 'dlg-bottle');
        await sleep(350);
        const a = await place();
        assert.ok(a.bis <= 79 && a.abstand >= 8, `${w}×${h} ${open}: ${JSON.stringify(a)}`);
        await A.fill('#bottle-ml', '');
        await A.tap('#bottle-save');
        assert.equal(await A.txt('#bottle-note'), 'Bitte die Menge in Milliliter eintragen.');
        const b = await place(), note = await A.js(`const n = document.querySelector('#bottle-note').getBoundingClientRect(), f = document.querySelector('.amount-box').getBoundingClientRect(), s = document.querySelector('#bottle-save').getBoundingClientRect(); return n.top >= f.bottom && n.bottom <= s.top;`);
        assert.ok(note, 'der Hinweis steht zwischen Feld und Knopf');
        assert.deepEqual([b.feld, b.hoehe], [a.feld, a.hoehe], 'mit Hinweis bleibt alles stehen, nur der Knopf rückt nach unten');
        await A.fill('#bottle-ml', '80');
        assert.deepEqual(await place(), a, 'ohne Hinweis steht der Knopf wieder dicht darunter');
        await A.tap('#bottle-cancel');
      }
    }
  } finally { await A.viewport(375, 812); }
});

test('Familie: nicht mitnehmen, trennen, neu verbinden, QR-Codes', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)]));
  await A.tap('#btn-settings');
  assert.equal(await A.txt('#backup-where'), 'Die Einträge liegen nur auf diesem Gerät.');
  await A.tap('#set-close'); await sleep(700);
  await join(A, f.code, 'Mama');
  await A.tap('#btn-settings');
  assert.match(await A.txt('#family-status'), /^Verbunden als Mama\. Abgeglichen gerade eben\.$/);
  assert.equal(await A.txt('#backup-where'), 'Die Einträge liegen im gemeinsamen Tagebuch und auf diesem Gerät.');
  // zwei QR-Codes mit dem richtigen Inhalt, geprüft an dem, was wirklich auf dem Bildschirm steht
  await A.tap('#btn-invite');
  assert.equal(await A.openDialog(), 'dlg-share');
  assert.equal(await A.txt('#share-code'), f.code);
  await qrReadable(A, BASE + 'mitmachen.html#' + f.code);
  await A.tap('#share-close');
  await A.tap('#btn-settings');
  await A.tap('#btn-share');
  await until('zweiter QR-Code fehlt', async () => (await A.openDialog()) === 'dlg-share');
  assert.equal(await A.txt('#share-code'), f.read, 'der Ansehen-Code ist ein anderer');
  await qrReadable(A, BASE + 'auswertung.html#' + f.read);
  await sleep(660);
  await A.tap('#share-close');

  // ein Handy mit eigenen Test-Einträgen: nicht mitnehmen
  const B = await phone(OMA);
  try {
    await B.js(`localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(state([], [diaper('test1', '2026-12-19T09:00:00', 'N')])))});`);
    await B.reload();
    await B.tap('#btn-settings');
    await B.tap('#btn-join');
    assert.match(await B.txt('#join-keep-label'), /steht schon 1 Eintrag/);
    await B.fill('#join-code', OMA + 'mitmachen.html#' + f.code);   // ganzer Link eingefügt
    assert.equal(await B.val('#join-code'), f.code, 'im Feld steht nur der Code');
    await B.fill('#join-name', 'Tante Ida');
    await B.tap('#keep-no');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.all('.row')).length === 1);
    const b = await B.store();
    assert.deepEqual([b.bottles.length, b.diapers.length], [1, 0], 'nur die gemeinsamen Einträge');
    assert.ok(await B.js(`return Object.keys(localStorage).some((k) => k.startsWith('stillen.daten.v1.allein.') && localStorage.getItem(k).includes('test1'));`), 'der alte Stand liegt als Kopie daneben');
    await handOver(B, A); await sleep(400);
    assert.equal((await A.store()).diapers.length, 0, 'der Test-Eintrag kommt nicht zu Mama');
    // trennen: Einträge bleiben, danach gleicht nichts mehr ab
    await B.tap('#btn-settings');
    await B.tap('#btn-leave');
    assert.equal(await B.txt('#btn-leave'), 'Wirklich trennen?');
    await sleep(650);
    await B.tap('#btn-leave');
    assert.equal(await B.shown('#family-line'), false);
    assert.equal(await B.shown('#btn-who'), false);
    assert.equal(await B.txt('#backup-where'), 'Die Einträge liegen nur auf diesem Gerät.');
    assert.equal((await B.raw('stillen.familie.v1')).includes(f.code.replace(/-/g, '')), false, 'der Code ist weg');
    assert.equal((await B.store()).bottles.length, 1);
    await sleep(700);
    await B.tap('#btn-diaper');
    await B.tap('#kind-N');
    await sleep(300); await nudge(A); await sleep(400);
    assert.equal((await A.store()).diapers.length, 0, 'getrennt heißt getrennt');
    // wieder verbinden: nichts doppelt
    await join(B, f.code, 'Oma');
    await handOver(B, A);
    await until('kommt nicht an', async () => (await A.store()).diapers.length === 1);
    assert.equal((await A.store()).bottles.length, 1);
    assert.deepEqual([A.problems, B.problems], [[], []]);
  } finally { await closeTab(B); }
});

test('Familie: Eintrag inzwischen woanders geändert – Löschen und „Rückgängig“ treffen ihn nicht', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T13:00:00', 60)], [diaper('d1', '2026-12-19T12:00:00', 'N')]));
  await join(A, f.code, 'Mama');
  const B = await phone(OMA);
  const CHANGED = 'Inzwischen woanders geändert – bitte noch einmal ansehen.';
  const both = async (t) => { const s = await t.store(); return JSON.stringify([s.bottles, s.diapers]); };
  const same = () => until('noch nicht abgeglichen', async () => (await both(A)) === (await both(B)));
  try {
    await join(B, f.code, 'Papa');
    await until('noch nicht abgeglichen', async () => (await B.store()).bottles.length === 1);
    // Papa hat den Eintrag offen, Mama ändert ihn, Papa löscht das, was er noch vor sich sieht
    for (const [open, change, save, btn] of [['.dchip', ['#diaper-time', '11:50'], '#diaper-save', '#diaper-delete'], ['.row', ['#bottle-ml', '70'], '#bottle-save', '#bottle-delete']]) {
      await B.send('Page.bringToFront');
      await B.tap(open);
      await A.send('Page.bringToFront');
      await A.tap(open); await A.fill(...change); await A.tap(save);
      await handOver(A, B);
      await same();
      await B.tap(btn); await sleep(650); await B.tap(btn);
      assert.deepEqual([await B.txt('#toast-text'), await B.openDialog()], [CHANGED, ''], btn);
      await sleep(660);
    }
    let s = await B.store();
    assert.deepEqual([hhmm(s.diapers[0].time), s.bottles[0].ml], ['11:50', 70]);

    // Papa trägt ein, Mama verbessert es gleich – sein „Rückgängig“ nimmt ihre Verbesserung nicht weg
    const GONE = 'Geht nicht mehr – inzwischen woanders geändert.';
    const correct = async (open, change, save) => {   // so schnell, dass bei Papa noch „Rückgängig“ steht
      await B.js('const halt = Date.now(); window.__uhr = Date.now; Date.now = () => halt;');   // die Meldung bleibt für den Test stehen
      await handOver(B, A);
      await same();
      await A.tap(open); await A.fill(...change); await A.tap(save);
      assert.deepEqual([await A.openDialog(), await A.txt('#toast-text')], ['', 'Gespeichert']);
      await handOver(A, B);
      await same();
      assert.equal(await B.shown('#toast-undo'), true);
      await B.js(`document.getElementById('toast-undo').click(); Date.now = window.__uhr;`);
    };
    await B.tap('#btn-bottle');
    await B.fill('#bottle-ml', '90');
    await B.tap('#bottle-save');
    await correct('.row', ['#bottle-ml', '100'], '#bottle-save');
    assert.equal(await B.txt('#toast-text'), GONE);
    await sleep(660);
    await B.tap('#btn-diaper');
    await B.tap('#kind-S');
    await correct('.dchip', ['#diaper-time', '14:30'], '#diaper-save');
    assert.equal(await B.txt('#toast-text'), GONE);
    await sleep(660);
    // dasselbe nach dem Ändern
    await B.tap('.row');
    await B.fill('#bottle-ml', '110');
    await B.tap('#bottle-save');
    await correct('.row', ['#bottle-ml', '120'], '#bottle-save');
    assert.equal(await B.txt('#toast-text'), GONE);
    await handOver(B, A);
    await sleep(400);
    s = await A.store();
    assert.deepEqual([s.bottles.map((x) => x.ml), s.diapers.map((x) => hhmm(x.time))], [[120, 70], ['14:30', '11:50']]);
    assert.equal(await both(A), await both(B));
    assert.deepEqual([A.problems, B.problems], [[], []]);
  } finally { await closeTab(B); }
});

test('Familie: Eintrag inzwischen woanders gelöscht – die Meldung sagt genau das', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T13:00:00', 60), bottle('b2', '2026-12-19T09:00:00', 60)], [diaper('d1', '2026-12-19T12:00:00', 'N')]));
  await join(A, f.code, 'Mama');
  const B = await phone(OMA);
  const del = async (open, btn) => { await A.send('Page.bringToFront'); await A.tap(open); await A.tap(btn); await sleep(650); await A.tap(btn); await handOver(A, B); await sleep(500); };
  try {
    await join(B, f.code, 'Papa');
    await until('noch nicht abgeglichen', async () => (await B.store()).bottles.length === 2);
    for (const [open, change, save, theirs] of [['.dchip', ['#diaper-time', '11:50'], '#diaper-save', '#diaper-delete'], ['.row', ['#bottle-ml', '70'], '#bottle-save', '#bottle-delete']]) {
      await B.send('Page.bringToFront');
      await B.tap(open);
      await B.fill(...change);
      await del(open, theirs);
      await B.tap(save);
      assert.equal(await B.txt('#toast-text'), 'Inzwischen woanders gelöscht.', save);
      assert.equal(await B.openDialog(), '');
      await sleep(660);
    }
    assert.deepEqual([(await B.store()).bottles.length, (await B.store()).diapers.length], [1, 0]);
    // auch wer selbst löschen will, erfährt es
    await B.tap('.row');
    await del('.row', '#bottle-delete');
    await B.tap('#bottle-delete');
    await sleep(650);
    await B.tap('#bottle-delete');
    assert.equal(await B.txt('#toast-text'), 'Inzwischen woanders gelöscht.');
  } finally { await closeTab(B); }
});

test('Familie: „Nicht mitnehmen“ sagt vorher, was passiert, und lässt sich später nachholen', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00', state([bottle('m1', '2026-12-19T10:05:00', 60)]));
  await join(A, f.code, 'Mama');
  const B = await phone(OMA);
  try {
    await B.js(`localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(state([bottle('p1', '2026-12-19T14:05:00', 80)], [diaper('p2', '2026-12-19T09:00:00', 'N')], { entries: [entry('p3', '2026-12-19T12:05:00', '2026-12-19T12:30:00', 'L')], running: { start: ts('2026-12-19T14:50:00'), side: 'L' } })))});`);
    await B.reload();
    await B.tap('#btn-settings');
    assert.equal(await B.shown('#btn-old'), false, 'ohne Anlass kein zusätzlicher Knopf');
    await B.tap('#btn-join');
    assert.equal(await B.txt('#join-keep-note'), '');
    await B.fill('#join-code', f.code);
    await B.tap('#join-form [data-name="Papa"]');
    await B.tap('#keep-no');
    assert.equal(await B.txt('#join-keep-note'), 'Dann verschwinden sie hier aus dem Verlauf. In den Einstellungen kannst du sie später noch dazuholen.');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.all('.row')).length === 1);
    await sleep(700);
    await B.tap('#btn-settings');
    assert.deepEqual([(await B.store()).running, (await B.store()).entries], [null, []]);
    assert.equal(await B.txt('#btn-old'), 'Frühere Einträge dazuholen (4)', 'auch die frühere Stillzeit und die Uhr, die beim Umstieg noch lief');
    await B.tap('#btn-old');
    assert.equal(await B.txt('#btn-old'), 'Wirklich dazuholen?');
    assert.equal((await B.store()).bottles.length, 1, 'erst der zweite Tipp zählt');
    await sleep(650);
    await B.tap('#btn-old');
    assert.equal(await B.txt('#import-status'), '4 Einträge sind wieder da.');
    assert.equal(await B.shown('#btn-old'), false);
    const s = await B.store();
    assert.deepEqual([s.bottles.map((x) => x.id), s.diapers.map((x) => x.id), s.entries.map((e) => hhmm(e.start) + '–' + hhmm(e.end))], [['p1', 'm1'], ['p2'], ['14:50–15:00', '12:05–12:30']]);
    assert.equal(await B.txt('#feeds-count'), '2 frühere Stillzeiten sind noch da.');
    assert.equal(await B.js(`return Object.keys(localStorage).some((k) => k.includes('.allein.'));`), false, 'die Kopie hat ihren Dienst getan');
    await B.tap('#set-close');
    await handOver(B, A);
    await until('kommt nicht bei Mama an', async () => { const x = await A.store(); return x.bottles.length === 2 && x.entries.length === 2; });
    assert.deepEqual([A.problems, B.problems], [[], []]);
  } finally { await closeTab(B); }
});

test('Familie: zwei Tagebücher auf einem Handy (zwei Enkel) – die Einträge des einen werden im anderen nie angeboten', async () => {
  const one = newFamily(), two = newFamily();
  const once = [entry('s1', '2026-12-18T10:05:00', '2026-12-18T10:30:00', 'R')];   // eine frühere Stillzeit
  await A.fresh('2026-12-19T15:00:00', state([bottle('a1', '2026-12-19T10:05:00', 60), bottle('a2', '2026-12-19T09:05:00', 70), bottle('a3', '2026-12-19T08:05:00', 80)], [], { entries: once }));
  await join(A, one.code, 'Oma');
  await until('noch nicht abgeglichen', async () => (await A.store('stillen.familie.v1')).familie !== '');
  const leave = async () => { await A.tap('#btn-settings'); await A.tap('#btn-leave'); await sleep(650); await A.tap('#btn-leave'); await sleep(700); };
  // getrennt weiter eingetragen: Das steht nur auf diesem Handy
  await leave();
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  assert.equal((await A.store()).diapers.length, 1);
  await sleep(700);
  await A.tap('.row[data-id="a1"]'); await A.fill('#bottle-ml', '65'); await A.tap('#bottle-save');
  await A.tap('.row[data-id="a3"]'); await A.tap('#bottle-delete'); await sleep(650); await A.tap('#bottle-delete');
  const openJoin = async () => { await sleep(700); await A.tap('#btn-settings'); await A.tap('#btn-join'); };
  const joined = (code) => until('verbindet nicht', async () => (await A.store('stillen.familie.v1')).code === code.replace(/-/g, '') && (await A.store('stillen.familie.v1')).familie !== '');
  const keep = async () => [await A.shown('#join-keep'), await A.pressed('#keep-yes'), await A.txt('#join-keep-note'), await A.txt('#join-note')];
  const asks = [true, false, 'Dann verschwinden sie hier aus dem Verlauf. Zurück kommen sie, wenn du dich wieder mit dem bisherigen Tagebuch verbindest.',
    'Das ist ein anderes Tagebuch als bisher. Bitte auswählen und noch einmal auf „Verbinden“ tippen.'];
  await openJoin();
  await A.fill('#join-code', two.code);
  await A.tap('#join-form [data-name="Oma"]');
  assert.deepEqual(await keep(), [true, true, '', ''], 'welches Tagebuch es ist, weiß die App hier noch nicht');
  await A.tap('#join-save');   // steht noch auf „Mitnehmen“
  await until('vermischt ungefragt', async () => (await A.txt('#join-note')) !== '');
  assert.deepEqual(await keep(), asks);
  assert.equal((await A.store('stillen.familie.v1')).code, '', 'noch nicht verbunden');
  // anderer Code: Die Frage fängt von vorn an
  await A.fill('#join-code', one.code);
  assert.deepEqual(await keep(), [true, true, '', '']);
  await A.fill('#join-code', two.code);
  await sleep(700);
  await A.tap('#join-save');
  await until('fragt kein zweites Mal', async () => (await A.txt('#join-note')) !== '');
  assert.deepEqual(await keep(), asks);
  await sleep(700);
  await A.tap('#join-save');
  await joined(two.code);
  let s = await A.store();
  assert.deepEqual([s.bottles.length, s.diapers.length, s.entries.length], [0, 0, 0]);
  await sleep(700);
  await A.tap('#btn-settings');
  assert.deepEqual([await A.shown('#btn-old'), await A.shown('#info-feeds')], [false, false], 'im Tagebuch des anderen Kindes');
  await A.tap('#set-close');
  await sleep(700);
  // Mama löscht inzwischen im ersten Tagebuch etwas
  const B = await phone(OMA);
  try {
    await join(B, one.code, 'Mama');
    await until('noch nicht abgeglichen', async () => (await B.store()).bottles.length === 3);
    await B.tap('.row[data-id="a2"]'); await B.tap('#bottle-delete'); await sleep(650); await B.tap('#bottle-delete');
    await until('nicht abgeglichen', () => B.js(`return !Object.keys(JSON.parse(localStorage.getItem('stillen.familie.v1')).weg).length;`));
  } finally { await closeTab(B); }
  await A.send('Page.bringToFront');
  await leave();
  await openJoin();
  await A.fill('#join-code', one.code);
  await A.tap('#join-form [data-name="Oma"]');
  assert.equal(await A.shown('#join-keep'), false, 'hier steht gerade nichts');
  await A.tap('#join-save');
  await joined(one.code);
  // Zurück im ersten Tagebuch ist alles wieder da, auch was nur auf diesem Handy stand: die Windel, die korrigierte Menge und
  // das Löschen, dazu die frühere Stillzeit. Was Mama inzwischen gelöscht hat, bleibt weg.
  const there = async () => { s = await A.store(); return JSON.stringify([s.bottles, s.diapers.length, s.entries]); };
  await until('nicht wie vorher', async () => (await there()) === JSON.stringify([[bottle('a1', '2026-12-19T10:05:00', 65)], 1, once]));
  await until('noch nicht abgeglichen', () => A.js(`const f = JSON.parse(localStorage.getItem('stillen.familie.v1')); return !Object.keys(f.zeit).length && !Object.keys(f.weg).length && !Object.keys(f.uhr).length;`));
  await sleep(700);
  await A.tap('#btn-settings');
  assert.equal(await A.shown('#btn-old'), false, 'nichts mehr dazuzuholen');
  await A.tap('#set-close');
  assert.equal(await A.js(`return Object.keys(localStorage).some((k) => k.includes('.allein.'));`), false, 'es bleibt keine Kopie liegen');
  // und bei Mama kommt es genauso an
  const C = await phone(OMA);
  try {
    await join(C, one.code, 'Mama');
    await until('kommt nicht an', async () => { const x = await C.store(); return JSON.stringify([x.bottles, x.diapers.length, x.entries]) === JSON.stringify([s.bottles, 1, once]); });
  } finally { await closeTab(C); }
});

test('Familie: Speicher voll beim Wechsel in ein anderes Tagebuch – es bleibt alles, wie es war; mit etwas mehr Platz klappt es', async () => {
  const one = newFamily(), two = newFamily();
  await A.fresh('2026-12-19T15:00:00', state([bottle('a1', '2026-12-19T10:05:00', 60)], [diaper('a3', '2026-12-19T09:35:00', 'NS')], { entries: [entry('a2', '2026-12-19T09:05:00', '2026-12-19T09:30:00', 'R')] }));
  await join(A, one.code, 'Oma');
  const synced = (f) => until('noch nicht abgeglichen', async () => { const st = await A.store('stillen.familie.v1'); return st.code === f.code.replace(/-/g, '') && st.familie !== '' && !Object.keys(st.zeit).length; });
  await synced(one);
  const all = () => A.js(`return JSON.stringify(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)]));`);
  // So voll wie nötig: Der Speicher nimmt nur noch „limit“ Zeichen an
  const limit = (n) => A.js(`
    window.__limit = ${n};
    if (!window.__quota) {
      window.__quota = true;
      const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        let n = k.length + v.length;
        for (let i = 0; i < this.length; i++) { const x = this.key(i); if (x !== k) n += x.length + this.getItem(x).length; }
        if (this === localStorage && n > window.__limit) throw new DOMException('voll', 'QuotaExceededError');
        return real.call(this, k, v);
      };
    }`);
  // Trennen, dann in das andere Tagebuch: immer etwas mehr Platz, bis es klappt
  const change = async (to) => {
    await A.tap('#btn-settings'); await A.tap('#btn-leave'); await sleep(650); await A.tap('#btn-leave'); await sleep(700);
    await A.tap('#btn-settings'); await A.tap('#btn-join');
    await A.fill('#join-code', to.code);
    await A.tap('#join-form [data-name="Oma"]');
    await A.tap('#join-save');
    await until('fragt nicht nach', async () => /anderes Tagebuch/.test(await A.txt('#join-note')));
    const before = await all(), shown = await A.all('.row');
    let size = JSON.parse(before).reduce((n, [k, v]) => n + k.length + v.length, 0), failed = 0;
    for (;; size += 45) {
      await limit(size);
      await A.js(`document.getElementById('join-note').textContent = '';`);
      await A.tap('#join-save');
      const end = await until('kein Ergebnis', async () => (await A.openDialog()) === '' ? 'da' : await A.txt('#join-note'));
      if (end === 'da') break;
      assert.equal(end, 'Der Speicher ist voll. Bitte auf dem Handy etwas Platz schaffen.');
      assert.equal(await all(), before, 'nach ' + ++failed + ' Versuchen');
      assert.deepEqual(await A.all('.row'), shown);
    }
    await limit(5e6);
    assert.ok(failed > 5, 'nur ' + failed + ' Mal voll');
    await synced(to);
    await sleep(700);
  };
  await change(two);
  assert.equal((await A.all('.row')).length, 0);
  await A.tap('#btn-bottle'); await A.fill('#bottle-ml', '70'); await A.tap('#bottle-save');
  await synced(two);
  await sleep(700);
  await change(one);   // hier muss am meisten zugleich Platz haben: die neue Kopie und das Zurückgeholte
  const s = await A.store();
  assert.deepEqual([s.bottles.map((x) => x.id), s.diapers.map((x) => x.id), s.entries.map((x) => x.id)], [['a1'], ['a3'], ['a2']]);
  assert.equal(await A.js(`return Object.keys(localStorage).filter((k) => k.includes('.allein.')).length;`), 1, 'nur noch die Kopie des anderen');
  await change(two);
  assert.deepEqual((await A.store()).bottles.map((b) => b.ml), [70]);
  await A.reload();   // ohne die nachgestellte Grenze weiter
});

test('Familie: Wer sich getrennt hat und den Einladungs-Link noch einmal öffnet, wird wieder gefragt; gleich nach dem Tippen gesperrt geht es noch hinaus', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00');
  const go = async (url) => { await A.js('window.__alt = true;'); await A.send('Page.navigate', { url: 'about:blank' }); await A.goto(url); };
  await go(BASE + '#mitmachen=' + f.code);
  assert.equal(await A.openDialog(), 'dlg-join');
  await sleep(660);
  await A.tap('#join-form [data-name="Papa"]');
  await A.tap('#join-save');
  await until('verbindet nicht', async () => (await A.txt('#family-line')) === 'Gemeinsames Tagebuch · Papa');
  await go(BASE + '#mitmachen=' + f.code);
  assert.equal(await A.openDialog(), '', 'schon verbunden: keine Frage');
  // Tippen und sofort sperren: Sonst käme es erst beim nächsten Öffnen bei den anderen an
  await sleep(700);
  const sent = await A.js(`
    const real = window.fetch; let n = 0;
    window.fetch = (...a) => { n++; return real(...a); };
    await new Promise((r) => setTimeout(r, 400)); n = 0;
    document.getElementById('btn-diaper').click(); document.getElementById('kind-N').click();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 90));
    delete document.hidden; window.fetch = real;
    return n;`);
  assert.equal(sent, 1);
  await sleep(700);
  await A.tap('#btn-settings');
  await A.tap('#btn-leave'); await sleep(650); await A.tap('#btn-leave');
  await sleep(700);
  await go(BASE);
  assert.equal(await A.openDialog(), '', 'ohne Link keine Frage');
  await go(BASE + '#mitmachen=' + f.code);
  assert.equal(await A.openDialog(), 'dlg-join', 'der Link wurde ja gerade geöffnet');
  assert.equal(await A.val('#join-code'), f.code);
  await A.tap('#join-cancel');
  await go(BASE);
});

test('Familie: Im Browser verbunden, dann aufs Symbol: Die neue App bekommt den Familien-Code mit', async () => {
  const f = newFamily(), B = await Tab.open();
  const go = async (url) => { await B.js('window.__alt = true;').catch(() => {}); await B.send('Page.navigate', { url: 'about:blank' }); await B.send('Page.navigate', { url }); await sleep(250); await B.ready(); };
  const lastStep = () => B.js(`const l = document.querySelectorAll('#guide li'); return l[l.length - 1].textContent.replace(/\\s+/g, ' ').trim();`);
  try {
    await B.send('Emulation.setUserAgentOverride', { userAgent: HANDYS['iPhone, Safari 27'][1], platform: 'iPhone' });
    await go(OMA);
    await B.js(`localStorage.clear(); sessionStorage.setItem('stillen.browser', '1');`);
    // über die Einladung im Browser verbunden: Der Code steht danach nicht mehr in der Adresse
    await go(OMA + 'mitmachen.html#' + f.code);
    await B.tap('#install-continue');
    await until('Verbinden öffnet nicht', async () => (await B.openDialog()) === 'dlg-join');
    await sleep(650);
    await B.tap('#join-form [data-name="Oma"]');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.txt('#family-line')) === 'Gemeinsames Tagebuch · Oma');
    assert.equal(await B.js('return location.hash;'), '');
    await until('Kurzmeldung bleibt', async () => !(await B.shown('#toast')));
    // der Hinweis oben bringt ihn wieder hinein, denn das Symbol merkt sich genau diese Adresse
    await B.tap('#install-banner');
    assert.equal(await B.js('return location.pathname + location.hash;'), '/stillen/mitmachen.html#' + f.code);
    assert.equal(await B.txt('#install-title'), 'Tagebuch auf den Home-Bildschirm');
    assert.match(await lastStep(), /tippe an, wer du bist/);
    await B.tap('#install-continue');
    assert.equal(await B.js('return location.pathname + location.hash;'), '/stillen/mitmachen.html', 'danach steht der Code nicht mehr in der Adresse');
    // dasselbe von der normalen Seite aus (dort nähme das Symbol den Code nie mit)
    await go(OMA);
    assert.equal(await B.shown('#install'), false);
    await B.js('window.__alt = true;');
    await B.tap('#install-banner');
    await B.ready();
    assert.equal(await B.js('return location.pathname + location.hash;'), '/stillen/mitmachen.html#' + f.code);
    assert.equal(await B.shown('#install'), true, 'die Anleitung ist gleich offen');
    assert.equal(await B.js(`return document.querySelectorAll('link[rel="manifest"]').length;`), 0);
    assert.equal(await B.txt('#install-title'), 'Tagebuch auf den Home-Bildschirm');
    await B.tap('#install-continue');
    assert.equal(await B.js('return location.pathname + location.hash;'), '/stillen/mitmachen.html');
    await go(OMA + 'mitmachen.html#' + f.code);
    assert.equal(await B.shown('#install'), false, 'nur dieses eine Mal');
    // Verbindung trennen nimmt den Code auch aus der Adresse
    await B.tap('#btn-settings');
    await B.tap('#btn-leave');
    await sleep(650);
    await B.tap('#btn-leave');
    assert.equal(await B.js('return location.pathname + location.hash;'), '/stillen/mitmachen.html');
    // so startet das neue Symbol: leerer Speicher, Adresse mit Code
    const { identifier } = await B.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'standalone', { get: () => true });` });
    await B.js('localStorage.clear(); sessionStorage.clear();');
    await go(OMA + 'mitmachen.html#' + f.code);
    assert.deepEqual([await B.openDialog(), await B.val('#join-code')], ['dlg-join', f.code]);
    await sleep(650);
    await B.tap('#join-form [data-name="Oma"]');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.txt('#family-line')) === 'Gemeinsames Tagebuch · Oma');
    // später gibt es einen neuen Code: Das Fenster schlägt nicht noch einmal den alten vor, den das Symbol bei jedem Start mitbringt
    await go(OMA + 'mitmachen.html#' + f.code);
    assert.equal(await B.openDialog(), '');
    const n = serverCommand('codes-neu', f.nr);
    await nudge(B);
    await until('merkt es nicht', async () => /gilt nicht mehr/.test(await B.txt('#family-line')));
    await sleep(650);
    await B.tap('#btn-settings');
    await B.tap('#btn-join');
    assert.deepEqual([await B.openDialog(), await B.val('#join-code'), await B.val('#join-name')], ['dlg-join', '', 'Oma']);
    await B.fill('#join-code', n.code);
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.txt('#family-line')) === 'Gemeinsames Tagebuch · Oma');
    // beim nächsten Start bringt das Symbol wieder den alten mit: Gefragt wird nicht mehr
    await go(OMA + 'mitmachen.html#' + f.code);
    assert.deepEqual([await B.openDialog(), await B.shown('#install'), await B.txt('#family-line')], ['', false, 'Gemeinsames Tagebuch · Oma']);
    await B.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    assert.deepEqual(B.problems.filter((p) => !/status of 401/.test(p)), []);   // 401 = der alte Code, wie gewollt
  } finally { await closeTab(B); }
});

test('Familie: Andere Einladung bei offener Seite – am iPhone gilt die neue, nicht weiter die alte', async () => {
  const one = newFamily(), two = newFamily(), B = await Tab.open();
  const go = async (url) => { await B.js('window.__alt = true;').catch(() => {}); await B.send('Page.navigate', { url: 'about:blank' }); await B.send('Page.navigate', { url }); await sleep(250); await B.ready(); };
  // Safari nimmt die offene Seite und ändert nur, was hinter # steht
  const tapLink = async (code) => { await B.js(`window.__alt = true; location.hash = '#${code}';`); await sleep(250); await B.ready(); };
  try {
    await B.send('Emulation.setUserAgentOverride', { userAgent: HANDYS['iPhone, Safari 27'][1], platform: 'iPhone' });
    await go(OMA);
    await B.js('localStorage.clear(); sessionStorage.clear();');
    await go(OMA + 'mitmachen.html#' + one.code);
    assert.equal(await B.txt('#install-title'), 'Du bist eingeladen');
    await tapLink(two.code);
    assert.equal(await B.txt('#install-title'), 'Du bist eingeladen');
    await B.tap('#install-continue');
    await until('Verbinden öffnet nicht', async () => (await B.openDialog()) === 'dlg-join');
    assert.equal(await B.val('#join-code'), two.code);
    await sleep(650);
    await B.tap('#join-form [data-name="Oma"]');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.txt('#family-line')) === 'Gemeinsames Tagebuch · Oma');
    // Schon verbunden, und ein Fenster ist offen: Die andere Einladung kommt trotzdem nach vorn
    await sleep(650);
    await B.tap('#btn-settings');
    await tapLink(one.code);
    assert.deepEqual([await B.shown('#install'), await B.txt('#install-title'), await B.openDialog()], [true, 'Du bist eingeladen', '']);
    // Die Einladung, mit der man schon verbunden ist: einfach die App
    await tapLink(two.code);
    assert.deepEqual([await B.shown('#install'), await B.openDialog(), await B.txt('#who-now')], [false, '', 'Oma']);
    assert.deepEqual(B.problems, []);
  } finally { await closeTab(B); }
});

test('Familie: „Auswertung zeigen“ gleich nach dem Verbinden ohne Netz – sagt, was fehlt, und geht danach von selbst', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00');
  await join(A, f.code, 'Mama');
  await until('noch nicht abgeglichen', async () => (await A.store('stillen.familie.v1')).ansehen !== '');
  try {
    await offline(A, true);
    await A.js(`const k = 'stillen.familie.v1', s = JSON.parse(localStorage.getItem(k)); s.ansehen = ''; localStorage.setItem(k, JSON.stringify(s));`);
    await A.tap('#btn-settings');
    await A.tap('#btn-share');
    await until('sagt nichts', async () => (await A.txt('#family-status')) === 'Dafür braucht es einmal kurz Internet. Bitte gleich noch einmal versuchen.');
    assert.equal(await A.openDialog(), 'dlg-settings');
    await offline(A, false);
    await A.js(`document.getElementById('btn-share').click();`);
    await until('geht nicht von selbst weiter', async () => (await A.openDialog()) === 'dlg-share');
    assert.equal(await A.txt('#share-code'), f.read);
    await sleep(660);
    await A.tap('#share-close');
  } finally { await offline(A, false); A.problems.length = 0; }
});

test('Familie: „Link verschicken“ gibt den richtigen Link weiter, sonst wird er kopiert oder steht da', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00');
  await join(A, f.code, 'Mama');
  await until('noch nicht abgeglichen', async () => (await A.store('stillen.familie.v1')).ansehen !== '');
  const invite = BASE + 'mitmachen.html#' + f.code, view = BASE + 'auswertung.html#' + f.read;
  const open = async (btn) => { await A.tap('#btn-settings'); await A.tap(btn); await until('Fenster fehlt', async () => (await A.openDialog()) === 'dlg-share'); await sleep(660); };
  // iPhone: Teilen-Fenster. Titel und Link sind das, was Oma in ihrer Nachricht sieht.
  await A.js(`window.__sent = []; navigator.share = (x) => { window.__sent.push(x); return Promise.reject(new DOMException('abgebrochen', 'AbortError')); };`);
  await open('#btn-invite');
  await A.tap('#share-send');
  assert.equal(await A.txt('#share-status'), '', 'abgebrochen: keine falsche Meldung');
  await A.tap('#share-close');
  await open('#btn-share');
  await A.tap('#share-send');
  assert.deepEqual(await A.js('return window.__sent;'), [{ title: 'Baby-Tagebuch – zum Mitmachen', url: invite }, { title: 'Baby-Tagebuch – Auswertung', url: view }]);
  // ohne Teilen-Fenster (Computer): kopieren; geht auch das nicht, steht der Link da
  await A.js(`navigator.share = undefined; window.__copied = ''; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } } });`);
  await A.tap('#share-send');
  assert.deepEqual([await A.txt('#share-status'), await A.js('return window.__copied;')], ['Link kopiert.', view]);
  await A.js(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });`);
  await A.tap('#share-send');
  assert.equal(await A.txt('#share-status'), view);
  assert.equal(await A.js(`const e = document.querySelector('#dlg-share .sheet-inner'); return e.scrollWidth <= e.clientWidth + 1;`), true, 'der lange Link sprengt das Fenster nicht');
  await A.tap('#share-close');
  await A.reload();
});

test('Familie: Einladung am iPhone – Anleitung, neues Symbol, Name wählen; woanders geht es direkt weiter', async () => {
  const f = newFamily();
  const B = await Tab.open();
  const invite = OMA + 'mitmachen.html#' + f.code;
  const go = async (url) => { await B.js('window.__alt = true;').catch(() => {}); await B.send('Page.navigate', { url: 'about:blank' }); await B.send('Page.navigate', { url }); await sleep(250); };
  try {
    // sauberes Handy (ein früherer Test kann unter dieser Adresse schon verbunden gewesen sein)
    await go(OMA); await B.ready();
    await B.js('localStorage.clear(); sessionStorage.clear();');
    // Android oder Computer: ohne Umweg zur Frage nach dem Namen
    await go(invite); await B.ready();
    assert.match(await B.js('return location.pathname;'), /\/stillen\/$/);
    assert.equal(await B.openDialog(), 'dlg-join');
    assert.equal(await B.val('#join-code'), f.code);
    // iPhone im Browser: Anleitung; die Seite hat kein Manifest, damit das Symbol die Adresse mit dem Code behält
    await B.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1', platform: 'iPhone' });
    await go(invite);
    await B.ready();
    assert.equal(await B.shown('#install'), true, 'zuerst die Anleitung');
    assert.equal(await B.txt('#install-title'), 'Du bist eingeladen');
    assert.match(await B.txt('#install-why'), /So geht es in Safari:$/);
    assert.equal(await B.shown('#install-code'), false, 'in Safari bringt das Symbol den Code sicher mit');
    assert.equal(await B.openDialog(), '');
    assert.equal(await B.js(`return document.querySelectorAll('link[rel="manifest"]').length;`), 0);
    assert.equal(await B.js('return location.hash;'), '#' + f.code);
    assert.equal(await B.js('return document.documentElement.scrollWidth <= innerWidth;'), true);
    assert.deepEqual(await B.js(CONTRAST), []);
    const buttonFits = await B.js(`const g = document.getElementById('install'); g.scrollTop = g.scrollHeight; return document.getElementById('install-continue').getBoundingClientRect().bottom <= innerHeight;`);
    assert.equal(buttonFits, true);
    await B.tap('#install-continue');
    await until('auch im Browser muss es gehen', async () => (await B.openDialog()) === 'dlg-join');
    assert.equal(await B.shown('#install'), false, 'keine zweite Anleitung davor');
    // im Browser verbunden: beim nächsten Öffnen steht nicht wieder die Anleitung davor, nur ein Hinweis
    await sleep(650);
    await B.tap('#join-form [data-name="Oma"]');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.txt('#family-line')) === 'Gemeinsames Tagebuch · Oma');
    await B.js('sessionStorage.clear();');
    await go(invite); await B.ready();
    assert.deepEqual([await B.shown('#install'), await B.shown('#install-banner'), await B.openDialog()], [false, true, '']);
    assert.equal(await B.js('return location.hash;'), '#' + f.code, 'am iPhone bleibt er stehen: Das neue Symbol merkt sich die Adresse');
    await B.tap('#install-banner');
    assert.deepEqual([await B.txt('#install-title'), await B.txt('#install-continue'), await B.shown('#install-note')], ['Tagebuch auf den Home-Bildschirm', 'Weiter im Browser', false]);
    await B.tap('#install-continue');
    // ein Symbol, das den Code verloren hat: Die App fragt danach, statt einfach leer zu sein
    const lost = await B.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'standalone', { get: () => true });` });
    await B.js('localStorage.clear(); sessionStorage.clear();');
    await go(OMA + 'mitmachen.html'); await B.ready();
    assert.deepEqual([await B.openDialog(), await B.val('#join-code')], ['dlg-join', '']);
    assert.match(await B.txt('#join-note'), /Familien-Code aus deiner Einladung/);
    await B.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: lost.identifier });
    // so startet das neue Symbol: gleiche Adresse, eigener leerer Speicher, als App
    const { identifier } = await B.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'standalone', { get: () => true });` });
    await B.js('localStorage.clear(); sessionStorage.clear();');
    await go(invite); await B.ready();
    assert.equal(await B.openDialog(), 'dlg-join', 'fragt gleich nach dem Namen');
    await sleep(650);
    // weggetippt: beim nächsten Start fragt es noch einmal
    await B.tap('#join-cancel');
    await go(invite); await B.ready();
    assert.equal(await B.openDialog(), 'dlg-join');
    await sleep(650);
    await B.tap('#join-form [data-name="Oma"]');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.txt('#family-line')) === 'Gemeinsames Tagebuch · Oma');
    assert.match(await B.js('return location.pathname;'), /mitmachen\.html$/, 'keine Weiterleitung – sonst zeigt das iPhone Browser-Leisten');
    // jeder weitere Start: keine Frage mehr
    await go(invite); await B.ready();
    assert.equal(await B.openDialog(), '');
    assert.equal(await B.txt('#family-line'), 'Gemeinsames Tagebuch · Oma');
    // auch nicht, wenn inzwischen ein neuer Code gilt oder die Verbindung getrennt wurde
    await B.js(`const s = JSON.parse(localStorage.getItem('stillen.familie.v1')); s.code = '1111-1111-1111-1111'; localStorage.setItem('stillen.familie.v1', JSON.stringify(s));`);
    await go(invite); await B.ready();
    assert.equal(await B.openDialog(), '');
    await B.js(`localStorage.removeItem('stillen.familie.v1');`);
    await go(invite); await B.ready();
    assert.equal(await B.openDialog(), '');
    await B.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    B.problems = B.problems.filter((x) => !/ 401 /.test(x));
    assert.deepEqual(B.problems, []);
  } finally { await closeTab(B); }
});

const HANDYS = {
  'iPhone, Safari 27': ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1', 6, 'Safari'],
  'iPhone, Safari 26': ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1', 6, 'Safari'],
  'iPhone, Safari 17': ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 4, 'Safari'],
  'iPhone, Chrome': ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1', 5, 'Chrome'],
  'iPhone, Firefox': ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/145.0 Mobile/15E148 Safari/605.1.15', 5, 'Firefox'],
  'iPhone, Instagram': ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0.0', 3, ''],
  'iPhone alt, Chrome': ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1', 3, ''],
  'iPad, Chrome': ['iPad', 'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1', 5, 'Chrome'],
  'Android, Chrome': ['Linux armv81', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 4, 'Chrome'],
  'Android, Samsung': ['Linux armv81', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36', 4, 'Samsung Internet']
};
// Der echte „Installieren“-Vorschlag von Chrome käme im Test zu zufälligen Zeiten; hier zählen nur nachgestellte
const NO_REAL_PROMPT = `window.addEventListener('beforeinstallprompt', (e) => { if (e.isTrusted) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);`;

test('Anleitung: je Handy und Browser die passenden Schritte mit Bildern, nichts abgeschnitten, gut lesbar', async () => {
  const f = newFamily(), found = [];
  const LOOK = `
    const out = [], g = document.getElementById('install');
    if (g.scrollWidth > innerWidth || document.documentElement.scrollWidth > innerWidth) out.push('breiter als der Bildschirm');
    document.querySelectorAll('.guide li').forEach((li, n) => {
      const pic = li.querySelector('.pic'), step = 'Schritt ' + (n + 1);
      if (li.querySelector('#install-now')) { const b = li.querySelector('#install-now').getBoundingClientRect(); if (b.height < 44 || b.right > innerWidth) out.push(step + ': Knopf passt nicht'); return; }
      if (!li.querySelector('.say').textContent.trim() || !pic) { out.push(step + ': Text oder Bild fehlt'); return; }
      const hits = pic.querySelectorAll('.hit'), p = pic.getBoundingClientRect(), ph = pic.querySelector('.p-phone').getBoundingClientRect();
      if (hits.length !== 1) { out.push(step + ': ' + hits.length + ' Stellen zum Tippen'); return; }
      const h = hits[0].getBoundingClientRect();
      if (h.width < 12 || h.left < p.left || h.right > p.right || h.top < p.top - 1 || h.bottom > p.bottom + 1) out.push(step + ': Ring nicht ganz im Bild');
      const finger = pic.querySelector('.hand').getBoundingClientRect();
      if (finger.right > p.right + 1 || finger.bottom > p.bottom + 1 || finger.left < h.left) out.push(step + ': Finger nicht ganz im Bild');
      for (const t of pic.querySelectorAll('.p-label, .p-cap, .p-name, .p-blue, .p-link, .p-host, .p-time')) {
        if (t.className === 'p-host' && pic.classList.contains('breit') && innerWidth < 700) continue;   // so schmal ist kein iPad
        const range = document.createRange(); range.selectNodeContents([...t.childNodes].find((x) => x.nodeType === 3)); const r = range.getBoundingClientRect(), b = t.getBoundingClientRect();
        if (r.width > b.width + 1.5 || r.left < ph.left || r.right > ph.right || r.height > parseFloat(getComputedStyle(t).fontSize) * 2.2) out.push(step + ': Beschriftung passt nicht: ' + t.textContent.trim());
      }
    });
    g.scrollTop = g.scrollHeight;
    const c = document.getElementById('install-continue').getBoundingClientRect();
    if (c.bottom > innerHeight || c.height < 44) out.push('letzter Knopf nicht erreichbar');
    g.scrollTop = 0;
    return out;`;
  const T = await Tab.open();
  await T.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_REAL_PROMPT });
  try {
    for (const [name, [platform, userAgent, steps, browser]] of Object.entries(HANDYS)) {
      const android = /^Android/.test(name);
      await T.send('Emulation.setUserAgentOverride', { userAgent, platform });
      await T.viewport(375, 812);
      await T.send('Page.navigate', { url: 'about:blank' });
      await T.send('Page.navigate', { url: android ? GAST : OMA + 'mitmachen.html#' + f.code });
      await sleep(200); await T.ready();
      if (android) { assert.equal(await T.shown('#install'), false, name); assert.match(await T.txt('#install-banner'), /Startbildschirm/); await T.tap('#install-banner'); }
      assert.equal(await T.shown('#install'), true, name);
      assert.equal((await T.all('.guide li')).length, steps, name);
      assert.equal((await T.txt('#install-why')).endsWith(browser ? `So geht es in ${browser}:` : 'nur mit Safari. So geht es dort weiter:'), true, name + ': ' + await T.txt('#install-why'));
      assert.equal(await T.shown('#install-code'), /iPhone, (Chrome|Firefox)|iPad/.test(name), name);
      for (const scheme of ['light', 'dark']) {
        await T.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        for (const [w, h] of [[320, 568], [375, 667], [390, 844], [430, 932], [667, 375], [820, 1180], ...(android ? GROSS : [])]) {
          await T.viewport(w, h);
          for (const m of await T.js(LOOK)) found.push(`${name}, ${scheme}, ${w}×${h}: ${m}`);
        }
        for (const m of await T.js(CONTRAST)) found.push(`${name}, ${scheme}: Kontrast ${m}`);
      }
    }
    assert.deepEqual(T.problems, []);
  } finally { await closeTab(T); }
  assert.deepEqual([...new Set(found)], []);
});

test('Anleitung an Android: nach dem Verbinden, mit eigenem Knopf; „Später“ gilt dauerhaft', async () => {
  const f = newFamily(), T = await Tab.open();
  const go = async (url) => { await T.js('window.__alt = true;').catch(() => {}); await T.send('Page.navigate', { url: 'about:blank' }); await T.send('Page.navigate', { url }); await sleep(250); await T.ready(); };
  const offer = (outcome) => T.js(`const e = new Event('beforeinstallprompt', { cancelable: true }); e.prompt = () => { window.__gefragt = (window.__gefragt || 0) + 1; }; e.userChoice = Promise.resolve({ outcome: '${outcome}' }); window.dispatchEvent(e); return e.defaultPrevented;`);
  const pics = () => T.js(`return [...document.querySelectorAll('.guide li')].map((li) => (li.querySelector('#install-now') ? 'Knopf' : li.querySelector('.p-label') ? li.querySelector('.hit').textContent.trim() : li.querySelector('.hit').className.split(' ')[0])).join(' | ');`);
  try {
    await T.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_REAL_PROMPT });
    await T.send('Emulation.setUserAgentOverride', { userAgent: HANDYS['Android, Chrome'][1], platform: 'Linux armv81' });
    await go(GAST); await T.js('localStorage.clear(); sessionStorage.clear();');
    await go(GAST + 'mitmachen.html#' + f.code);
    assert.deepEqual([await T.openDialog(), await T.shown('#install')], ['dlg-join', false], 'zuerst der Name');
    await sleep(650);
    await T.tap('#join-form [data-name="Opa"]');
    await T.tap('#join-save');
    await until('Anleitung fehlt', async () => T.shown('#install'));
    assert.deepEqual([await T.txt('#install-title'), await T.txt('#install-continue'), await T.shown('#install-now')], ['Fast fertig', 'Später', false]);
    assert.match(await T.txt('#install-why'), /^Du bist als Opa verbunden\./);
    assert.equal(await pics(), 'p-key | Zum Startbildschirm hinzufügen | Installieren | p-tile');
    // Bietet der Browser es selbst an, genügt ein Knopf
    assert.equal(await offer('dismissed'), true);
    assert.equal(await pics(), 'Knopf | Installieren | p-tile');
    await T.tap('#install-now');
    assert.equal(await T.js('return window.__gefragt;'), 1);
    await until('nach dem Ablehnen wieder die Schritte', async () => (await pics()).startsWith('p-key'));
    assert.equal(await T.shown('#install-now'), false);
    // „Später“: kommt nicht wieder, oben bleibt ein Hinweis
    await T.tap('#install-continue');
    assert.deepEqual([await T.shown('#install'), await T.shown('#install-banner')], [false, true]);
    await T.js('sessionStorage.clear();');
    await go(GAST);
    assert.deepEqual([await T.shown('#install'), await T.shown('#install-banner'), await T.txt('#family-line')], [false, true, 'Gemeinsames Tagebuch · Opa']);
    // doch noch hinzufügen
    await offer('accepted');
    await T.tap('#install-banner');
    assert.equal(await T.txt('#install-title'), 'Tagebuch auf den Startbildschirm');
    await T.tap('#install-now');
    await T.js(`window.dispatchEvent(new Event('appinstalled'));`);
    assert.deepEqual([await T.shown('#install'), await T.shown('#install-banner'), await T.txt('#toast-text')], [false, false, 'Das Tagebuch liegt jetzt auf deinem Startbildschirm']);
    // als App geöffnet: weder Anleitung noch Hinweis, weiter verbunden
    await T.send('Page.addScriptToEvaluateOnNewDocument', { source: `const m = window.matchMedia; window.matchMedia = (q) => (/standalone/.test(q) ? { matches: true, addEventListener() {} } : m.call(window, q));` });
    await go(GAST);
    assert.deepEqual([await T.shown('#install'), await T.shown('#install-banner'), await T.txt('#family-line')], [false, false, 'Gemeinsames Tagebuch · Opa']);
    assert.deepEqual(T.problems, []);
  } finally { await closeTab(T); }
});

test('Anleitung auf älteren iPhones in Chrome und in fremden Apps: Link mitnehmen, in Safari geht es mit dem Code weiter', async () => {
  const f = newFamily(), T = await Tab.open(), link = OMA + 'mitmachen.html#' + f.code;
  const go = async (url) => { await T.send('Page.navigate', { url: 'about:blank' }); await T.send('Page.navigate', { url }); await sleep(250); await T.ready(); };
  try {
    // einmal mit und einmal ohne die neuere Zwischenablage; was kopiert wird, fängt der Test ab
    for (const [ua, modern] of [[HANDYS['iPhone alt, Chrome'][1], true], [HANDYS['iPhone, Instagram'][1], false]]) {
      const { identifier } = await T.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => (${modern} ? { writeText: (t) => { window.__kopie = t; return Promise.resolve(); } } : undefined) });
        document.execCommand = (c) => { if (c !== 'copy') return false; window.__kopie = document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd); return true; };` });
      await T.send('Emulation.setUserAgentOverride', { userAgent: ua, platform: 'iPhone' });
      await go(link);
      assert.deepEqual([await T.txt('#install-now'), await T.shown('#install-code'), await T.txt('#install-continue')], ['Link kopieren', false, 'Lieber im Browser öffnen']);
      await T.tap('#install-now');
      await until('kopiert nicht', async () => (await T.txt('#install-now')) === 'Kopiert');
      assert.equal(await T.js('return window.__kopie;'), link, 'ganzer Link samt Code');
      assert.equal(await T.js(`return document.querySelectorAll('#install textarea').length;`), 0);
      await T.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
    // Klappt das Kopieren gar nicht, steht die Adresse da
    const { identifier } = await T.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'clipboard', { get: () => undefined }); document.execCommand = () => false;` });
    await go(link);
    await T.tap('#install-now');
    await until('Adresse fehlt', async () => (await T.shown('#install-note')) && (await T.txt('#install-note')).endsWith(link));
    await T.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    // der kopierte Link in Safari: dort kommt die richtige Anleitung
    await T.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1', platform: 'iPhone' });
    await go(link);
    assert.deepEqual([(await T.all('.guide li')).length, await T.shown('#install-now')], [4, false]);
    // Handys ganz ohne Fenster (vor iOS 15.4): klare Ansage statt einer kaputten Seite
    const old = await T.send('Page.addScriptToEvaluateOnNewDocument', { source: `delete window.HTMLDialogElement;` });
    await go(link);
    assert.match(await T.txt('#install-why'), /mindestens iOS 15\.4/);
    assert.deepEqual([(await T.all('.guide li')).length, await T.shown('#install-continue'), await T.shown('#install-now'), await T.shown('#install-code')], [0, false, false, false]);
    await T.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: old.identifier });
    assert.deepEqual(T.problems, []);
  } finally { await closeTab(T); }
});

test('Anleitung in Chrome am iPhone: Code lässt sich kopieren', async () => {
  const f = newFamily(), T = await Tab.open();
  try {
    await T.send('Emulation.setUserAgentOverride', { userAgent: HANDYS['iPhone, Chrome'][1], platform: 'iPhone' });
    // Abfangen statt wirklich kopieren: Sonst überschreibt jeder Testlauf die Zwischenablage des Computers
    await T.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => ({ writeText: (t) => { window.__kopie = t; return Promise.resolve(); } }) });` });
    await T.send('Page.navigate', { url: OMA + 'mitmachen.html#' + f.code });
    await sleep(250); await T.ready();
    assert.equal(await T.txt('#install-copy'), 'Code kopieren');
    await T.tap('#install-copy');
    await until('kopiert nicht', async () => (await T.txt('#install-copy')) === 'Kopiert');
    assert.equal(await T.js('return window.__kopie;'), f.code);
    assert.deepEqual(T.problems, []);
  } finally { await closeTab(T); }
});

test('Familie: neue Codes für dasselbe Tagebuch; Wechsel in ein anderes vermischt nichts', async () => {
  const f = newFamily();
  await A.fresh('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)], [diaper('d1', '2026-12-19T12:00:00', 'N')]));
  await join(A, f.code, 'Mama');
  await until('noch nicht abgeglichen', async () => (await A.store('stillen.familie.v1')).ansehen !== '');
  // neue Codes: der alte gilt sofort nicht mehr, die App sagt, was zu tun ist
  const n = serverCommand('codes-neu', f.nr);
  assert.notEqual(n.code, f.code);
  await nudge(A);
  await until('merkt es nicht', async () => /gilt nicht mehr/.test(await A.txt('#family-line')));
  await A.tap('#btn-settings');
  assert.deepEqual([await A.shown('#btn-join'), await A.shown('#btn-invite'), await A.shown('#btn-share'), await A.shown('#btn-leave')], [true, false, false, true]);
  assert.match(await A.txt('#family-hint'), /^Der Familien-Code gilt nicht mehr\. Verbinde dich mit dem neuen Code/);
  assert.equal(await A.shown('#family-status'), false, 'schickt niemanden in die Einstellungen, der schon dort ist');
  assert.equal(await A.txt('#backup-where'), 'Die Einträge liegen auf diesem Gerät.');
  assert.equal((await A.all('.row')).length, 1, 'die Einträge bleiben zu sehen');
  // solange der alte Code nicht mehr gilt, geht es auf dem Handy normal weiter: löschen und neu eintragen
  await A.tap('#set-close');
  await sleep(660);
  await A.tap('.dchip');
  await A.tap('#diaper-delete');
  await sleep(650);
  await A.tap('#diaper-delete');
  await A.tap('#btn-bottle');
  await A.fill('#bottle-ml', '45');
  await A.tap('#bottle-save');
  await sleep(700);
  await A.tap('#btn-settings');
  await A.tap('#btn-join');
  assert.equal(await A.val('#join-name'), 'Mama', 'der Name ist noch da');
  assert.equal(await A.shown('#join-keep'), false);
  await A.fill('#join-code', n.code);
  await A.tap('#join-save');
  await until('verbindet nicht', async () => (await A.txt('#family-line')) === 'Gemeinsames Tagebuch · Mama');
  await until('noch nicht abgeglichen', async () => (await A.store('stillen.familie.v1')).ansehen === n.read.replace(/-/g, ''));
  let s = await A.store();
  assert.deepEqual([s.bottles.map((x) => x.ml), s.diapers.length], [[45, 60], 0], 'Gelöschtes bleibt gelöscht, Neues ist da');
  const st = await A.store('stillen.familie.v1');
  assert.deepEqual([st.zeit, st.weg, st.stand.d1[1], st.stand[s.bottles[0].id][0] > 0], [{}, {}, null, true], 'und alles ist beim Server angekommen');
  assert.equal(await A.js(`return Object.keys(localStorage).some((k) => k.includes('.allein.'));`), false);
  // Noch einmal neue Codes. Das Symbol bringt in seiner Adresse den allerersten mit: Auch der wird nicht mehr vorgeschlagen
  const { identifier } = await A.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'standalone', { get: () => true });` });
  await A.js(`localStorage.setItem('stillen.einladung.v1', '${f.code.replace(/-/g, '')}');`);   // damit hat sich das Symbol beim ersten Start verbunden
  await A.goto(BASE + 'mitmachen.html#' + f.code);
  assert.deepEqual([await A.openDialog(), await A.txt('#family-line')], ['', 'Gemeinsames Tagebuch · Mama']);
  const now = serverCommand('codes-neu', f.nr);
  await nudge(A);
  await until('merkt es nicht', async () => /gilt nicht mehr/.test(await A.txt('#family-line')));
  await A.tap('#btn-settings');
  await A.tap('#btn-join');
  assert.deepEqual([await A.val('#join-code'), await A.val('#join-name')], ['', 'Mama']);
  await A.fill('#join-code', now.code);
  await A.tap('#join-save');
  await until('verbindet nicht', async () => (await A.txt('#family-line')) === 'Gemeinsames Tagebuch · Mama');
  assert.equal((await A.store()).bottles.length, 2);
  await A.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await A.js(`localStorage.removeItem('stillen.einladung.v1');`);
  await A.goto(BASE);

  // Einladung in ein ANDERES Tagebuch, am iPhone im Browser: fragt nach und nimmt von sich aus nichts mit
  const other = newFamily();
  const B = await Tab.open();
  const go = async (url) => { await B.js('window.__alt = true;').catch(() => {}); await B.send('Page.navigate', { url: 'about:blank' }); await B.send('Page.navigate', { url }); await sleep(250); await B.ready(); };
  try {
    await B.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1', platform: 'iPhone' });
    await go(OMA);
    await B.js(`localStorage.clear(); sessionStorage.setItem('stillen.browser', '1');`);
    await go(OMA + 'mitmachen.html#' + now.code);
    await B.tap('#install-continue');
    await until('Verbinden öffnet nicht', async () => (await B.openDialog()) === 'dlg-join');
    await sleep(650);
    await B.tap('#join-form [data-name="Oma"]');
    await B.tap('#join-save');
    await until('verbindet nicht', async () => (await B.all('.row')).length === 2);
    await sleep(700);
    await go(OMA + 'mitmachen.html#' + other.code);
    assert.equal(await B.shown('#install'), true);
    await B.tap('#install-continue');
    await until('schon verbunden: Verbinden öffnet trotzdem', async () => (await B.openDialog()) === 'dlg-join');
    assert.equal(await B.val('#join-name'), 'Oma');
    await sleep(650);
    await B.tap('#join-save');
    await until('fragt nicht nach', async () => B.shown('#join-keep'));
    assert.match(await B.txt('#join-note'), /anderes Tagebuch/);
    assert.deepEqual([await B.pressed('#keep-yes'), await B.pressed('#keep-no')], [false, true], 'Vorschlag: nichts mitnehmen');
    assert.equal((await B.store('stillen.familie.v1')).code, now.code.replace(/-/g, ''), 'bis dahin bleibt alles, wie es war');
    await B.tap('#join-save');
    await until('wechselt nicht', async () => (await B.all('.row')).length === 0);
    await sleep(500);
    s = await B.store();
    assert.deepEqual([s.bottles.length, s.diapers.length], [0, 0], 'das andere Tagebuch ist leer und bleibt es');
    assert.equal(await B.js(`return Object.keys(localStorage).filter((k) => k.includes('.allein.')).length;`), 1, 'der bisherige Stand liegt als Kopie daneben');
    await nudge(A); await sleep(400);
    assert.equal((await A.store()).bottles.length, 2, 'bei Mama fehlt nichts');
  } finally { await closeTab(B); A.problems = A.problems.filter((x) => !/ 401 /.test(x)); }
});

/* ---------- Auswertungsseite ---------- */

const statsReady = async (t) => until('Auswertung wird nicht fertig', async () => t.js(`return !window.__alt && document.readyState === 'complete' && (!document.getElementById('main').hidden || !document.getElementById('ask').hidden || !document.getElementById('error-bar').hidden);`).catch(() => false));

test('Auswertung aus der App heraus: Zahlen, Tage, Zeitraum', async () => {
  await A.fresh('2026-12-19T15:00:00', RICH());
  // aus der App: öffnet sich darüber, ohne die Seite zu verlassen; „Zurück“ schließt es
  await A.tap('#btn-stats');
  assert.equal(await A.openDialog(), 'dlg-stats');
  const inFrame = (body) => A.js(`const d = document.querySelector('#dlg-stats iframe').contentDocument; ${body}`);
  await until('Auswertung erscheint nicht', async () => inFrame(`return !!d && !!d.getElementById('main') && !d.getElementById('main').hidden && d.querySelectorAll('.d-row').length === 7;`));
  assert.deepEqual(await inFrame(`const r = document.querySelector('#dlg-stats iframe').getBoundingClientRect(); return [r.left, Math.round(r.width) === innerWidth, Math.round(r.bottom) === innerHeight];`), [0, true, true]);
  assert.equal(await inFrame(`return d.querySelector('.top').getBoundingClientRect().height;`), 0, 'nur ein Kopf');
  await sleep(300);
  await A.tap('#stats-close');
  await until('schließt nicht', async () => (await A.openDialog()) === '');
  assert.match(await A.js('return location.pathname;'), /\/stillen\/$/);
  assert.equal(await A.js(`return document.querySelectorAll('#dlg-stats iframe').length;`), 0);
  await sleep(700);
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  assert.equal((await A.store()).diapers.length, 10, 'die App reagiert danach normal');
  await A.fresh('2026-12-19T15:00:00', RICH());
  // die Seite für sich
  await A.js(`window.__alt = true; location.href = 'auswertung.html';`);
  await sleep(200);
  await statsReady(A);
  try {
    assert.equal(await A.shown('#back'), true);
    assert.deepEqual([await A.js('return document.title;'), await A.txt('h1')], ['Baby-Tagebuch – Auswertung', 'Auswertung']);
    assert.deepEqual(await A.all('.now dt'), ['Pre-Milch', 'Windel']);
    assert.deepEqual(await A.all('.now dd'), ['vor 40 Min14:20 · 999 ml', 'vor 10 Min14:50 · Stuhl']);
    assert.deepEqual(await A.all('.t-label'), ['Pre-Milch', 'Fläschchen', 'Nasse Windeln', 'Stuhl']);
    assert.deepEqual(await A.all('.t-value'), ['1419ml', '5Mal', '5von etwa 6', '5Mal']);
    assert.deepEqual(await A.all('.t-sub'), ['gestern 155 ml', 'gestern 2', 'gestern 1', 'gestern 1']);
    assert.equal(await A.js(`return document.querySelectorAll('.meter .on').length;`), 5);
    assert.equal((await A.all('.d-row')).length, 7);
    assert.deepEqual(await A.js(`return [...document.querySelectorAll('.d-row')].slice(0, 2).map((r) => [r.querySelectorAll('.m.pre').length, r.querySelectorAll('.m.dia').length]);`), [[5, 8], [2, 1]]);
    assert.equal(await A.txt('#list-title'), 'Heute im Einzelnen');
    const events = await A.all('.ev');
    assert.equal(events.length, 13);
    assert.deepEqual(events.slice(0, 3), ['14:50Windel · Stuhl', '14:20Pre-Milch · 999 ml', '14:10Windel · nass']);
    // Abstände heute: 640, 145, 135, 130 und 40 Minuten; gestern 665 (der davor liegt fast drei Wochen zurück und zählt nicht)
    assert.deepEqual((await A.all('#table tr')).slice(0, 3), ['Heute141953:3855', 'Gestern155211:0511', 'Do 17.12.–––00']);
    assert.doesNotMatch(await A.js('return document.body.innerText;'), /still/i, 'nichts von den früheren Stillzeiten');
    // anderer Tag, längerer Zeitraum
    await A.tap('.d-row:nth-of-type(2)');
    await sleep(600);   // rollt sanft zur Liste
    assert.equal(await A.txt('#list-title'), 'Gestern im Einzelnen');
    assert.equal((await A.all('.ev')).length, 3);
    await A.tap('.range [data-days="30"]');
    assert.equal((await A.all('.d-row')).length, 20, 'nur bis zum ersten Eintrag zurück');
    assert.equal(await A.pressed('.range [data-days="30"]'), true);
    assert.equal(await A.shown('#mean'), false, 'gestern angefangen, davor nur ein einzelner alter Eintrag: noch kein ganzer Tag');
    assert.equal(await A.txt('#list-title'), 'Gestern im Einzelnen', 'der gewählte Tag bleibt');
    assert.deepEqual(A.problems, []);
    // offline und zurück in die App
    await A.js(`document.getElementById('back').click();`);
    await sleep(200);
    await A.ready();
  } finally { await A.goto(BASE); }
});

test('Auswertung in der App: auch leer gibt es einen Weg zurück; „Stand“ ist der letzte Abgleich', async () => {
  const inFrame = (body) => A.js(`const d = document.querySelector('#dlg-stats iframe').contentDocument; ${body}`);
  const open = async () => {
    await A.tap('#btn-stats');
    await until('Auswertung erscheint nicht', async () => inFrame(`return !!d && !!d.getElementById('main') && !d.getElementById('main').hidden;`));
  };
  const close = async () => { await sleep(350); await A.tap('#stats-close'); await until('schließt nicht', async () => (await A.openDialog()) === ''); await sleep(660); };
  await A.fresh('2026-12-19T15:00:00');
  await open();
  assert.deepEqual(await inFrame(`return [d.getElementById('ask').hidden, [...d.querySelectorAll('.now dd')].map((x) => x.textContent), d.getElementById('foot').textContent];`), [true, ['noch nicht', 'noch nicht'], 'Stand 15:00']);
  await close();
  // auch wenn die Seite gar nicht lädt, bleibt „Zurück“ da
  await A.js(`document.getElementById('btn-stats').addEventListener('click', () => setTimeout(() => { document.querySelector('#dlg-stats iframe').src = 'about:blank'; }), { once: true });`);
  await A.tap('#btn-stats');
  await close();
  // im gemeinsamen Tagebuch, ohne Netz: Stand ist der letzte Abgleich, nicht die Uhrzeit von jetzt
  const f = newFamily();
  await A.reload();
  await join(A, f.code, 'Mama');
  await until('noch nicht abgeglichen', async () => (await A.store('stillen.familie.v1')).ansehen !== '');
  await offline(A, true);
  try {
    await sleep(400);
    await A.js(`const k = 'stillen.familie.v1', s = JSON.parse(localStorage.getItem(k)); s.letzter = ${ts('2026-12-18T23:10:00')}; localStorage.setItem(k, JSON.stringify(s));`);
    await open();
    assert.equal(await inFrame(`return d.getElementById('foot').textContent;`), 'Stand gestern, 23:10');
    await inFrame(`d.defaultView.__qa.add(30000); d.defaultView.dispatchEvent(new Event('online'));`);
    await until('sagt nicht, dass die Verbindung fehlt', async () => inFrame(`return !d.getElementById('error-bar').hidden && d.getElementById('error-bar').textContent === 'Gerade ohne Verbindung. Stand: gestern, 23:10.';`));
    await close();
  } finally { await offline(A, false); A.problems.length = 0; }
});

test('Auswertung: Zeitraum schnell gewechselt; neuer Code eingetippt, obwohl in der Adresse noch der alte steht', async () => {
  const f = newFamily(), now = Date.now(), DAY = 24 * HOUR;
  const wet = [0, 5, 12, 20].map((d, i) => ({ id: 'w' + i, time: now - d * DAY - 2 * HOUR, kind: 'N' }));
  await A.fresh(now, state([{ id: 'b1', time: now - 10 * DAY, ml: 60 }], wet));
  await join(A, f.code, 'Mama');
  await until('noch nicht abgeglichen', async () => (await A.store('stillen.familie.v1')).ansehen !== '');
  const V = await Tab.open();
  const rows = async () => (await V.all('.d-row')).length;
  try {
    await V.send('Page.navigate', { url: GAST + 'auswertung.html#' + f.read });
    await sleep(200);
    await statsReady(V);
    await until('zeigt nichts', async () => (await rows()) === 7);
    assert.match((await V.all('.now dd'))[0], /60 ml$/, 'das letzte Fläschchen ist länger her als der gezeigte Zeitraum');
    // langsames Netz: 14 und gleich danach 30 – am Ende stehen die 30 Tage da, dazwischen bleibt die alte Ansicht
    await V.send('Network.enable');
    await V.send('Network.emulateNetworkConditions', { offline: false, latency: 500, downloadThroughput: -1, uploadThroughput: -1 });
    await V.js(`document.querySelector('.range [data-days="14"]').click(); document.querySelector('.range [data-days="30"]').click();`);
    assert.deepEqual([await rows(), await V.pressed('.range [data-days="30"]')], [7, true]);
    await until('30 Tage kommen nicht', async () => (await rows()) === 21, 5000);
    // zurück auf 7 geht sofort; ohne Netz bleibt es bei dem, was da ist
    await V.js(`document.querySelector('.range [data-days="7"]').click();`);
    assert.equal(await rows(), 7);
    await sleep(1300);
    await V.js(`window.__alt = true; location.reload();`);
    await sleep(200);
    await statsReady(V);
    await until('zeigt nichts', async () => (await rows()) === 7);
    await offline(V, true);
    await V.js(`document.querySelector('.range [data-days="30"]').click();`);
    await until('springt nicht zurück', async () => V.pressed('.range [data-days="7"]'));
    assert.equal(await rows(), 7);
    await offline(V, false);
    // neue Codes: Das Symbol auf dem Home-Bildschirm bringt weiter den alten mit
    const n = serverCommand('codes-neu', f.nr);
    await V.js('window.__alt = true; location.reload();');
    await sleep(200);
    await until('fragt nicht nach dem Code', async () => V.shown('#ask').catch(() => false));
    await V.fill('#ask-code', n.read);
    await V.tap('#ask .primary');
    await until('neuer Code geht nicht', async () => V.shown('#main'));
    for (let i = 0; i < 2; i++) {
      V.problems.length = 0;
      await V.js('window.__alt = true; location.reload();');
      await sleep(200);
      await statsReady(V);
      await until('weiß den neuen Code nicht mehr', async () => (await rows()) === 7);
      assert.equal(await V.shown('#ask'), false);
      assert.deepEqual(V.problems, [], 'fragt gar nicht erst mit dem alten');
    }
  } finally { await offline(V, false).catch(() => {}); await closeTab(V); A.problems = A.problems.filter((x) => !/ 401 /.test(x)); }
});

test('Auswertung über den QR-Code: sieht alles, ändert nichts, aktualisiert sich', async () => {
  const f = newFamily();
  // echte Uhrzeit, weil die Seite nach dem Datum von heute fragt
  const now = Date.now();
  await A.fresh(now, state([{ id: 'b1', time: now - 2 * HOUR, ml: 60 }], [], { entries: [{ id: 'e1', start: now - 3 * HOUR, end: now - 3 * HOUR + 20 * MIN, side: 'L' }] }));
  await join(A, f.code, 'Mama');
  const V = await Tab.open();
  try {
    await V.send('Page.navigate', { url: GAST + 'auswertung.html#' + f.read });
    await sleep(200);
    await statsReady(V);
    await until('zeigt nichts', async () => (await V.all('.now dd')).length === 2);
    assert.match((await V.all('.now dd'))[0], /60 ml$/);
    assert.doesNotMatch(await V.js('return document.body.innerText;'), /still/i, 'auch hier nichts von der früheren Stillzeit');
    assert.equal(await V.shown('#back'), false, 'kein Weg in die App zum Eintragen');
    assert.equal(await V.raw(), null, 'legt keine Einträge auf dem fremden Handy ab');
    // Mama trägt ein, die Seite holt es sich
    await A.tap('#btn-bottle');
    await A.fill('#bottle-ml', '110');
    await A.tap('#bottle-save');
    await sleep(500);
    await V.send('Page.bringToFront');
    await V.js(`window.dispatchEvent(new Event('online'));`);
    await until('aktualisiert sich nicht', async () => /110 ml$/.test((await V.all('.now dd'))[0]));
    // noch einmal ohne Code in der Adresse geöffnet: weiß ihn noch
    await V.js(`window.__alt = true; location.href = 'auswertung.html';`);
    await sleep(200);
    await statsReady(V);
    await until('zeigt nichts', async () => (await V.all('.now dd')).length === 2);
    // kein Netz: letzter Stand bleibt stehen
    await offline(V, true);
    await V.js(`window.dispatchEvent(new Event('online'));`);
    await sleep(400);
    assert.equal(await V.shown('#main'), true);
    await offline(V, false);
    V.problems.length = 0;
    // falscher Code, Eingabe von Hand
    await V.js(`localStorage.clear(); window.__alt = true; location.href = 'auswertung.html?neu#0000-0000-0000-0000';`);
    await sleep(200);
    await until('fragt nicht nach dem Code', async () => V.shown('#ask').catch(() => false));
    assert.match(await V.txt('#ask-note'), /gilt nicht/);
    assert.equal(await V.shown('#main'), false);
    V.problems.length = 0;
    await V.fill('#ask-code', 'Schau mal: ' + GAST + 'auswertung.html#' + f.read);   // ganze Nachricht eingefügt
    assert.equal(await V.val('#ask-code'), f.read, 'im Feld steht nur der Code');
    await V.fill('#ask-code', f.read.toLowerCase());
    await V.tap('#ask .primary');
    await until('Code von Hand geht nicht', async () => V.shown('#main'));
    V.problems = V.problems.filter((x) => !/ 401 /.test(x));   // die Absage auf den falschen Code war gewollt
    assert.deepEqual(V.problems, []);
  } finally { await offline(V, false).catch(() => {}); await closeTab(V); }
});

test('Auswertung: „Zuletzt“ nennt jede Uhrzeit einmal; Zeiger zeigt den Eintrag; Tag antippen', async () => {
  const open = async (data) => {
    await A.goto(BASE);
    await A.fresh('2026-12-19T15:00:00', data);
    await A.js(`window.__alt = true; location.href = 'auswertung.html';`);
    await sleep(200);
    await statsReady(A);
    return A.js(`return [...document.querySelectorAll('.now dd')].map((x) => [...x.childNodes].map((n) => n.textContent.trim()).filter(Boolean));`);
  };
  try {
    // heute und gestern Abend: wie lange her, darunter die Uhrzeit
    assert.deepEqual(await open(state([bottle('b1', '2026-12-18T15:01:00', 60)], [diaper('d1', '2026-12-19T14:50:00', 'NS')])),
      [['vor 23 Std 59 Min', '15:01 · 60 ml'], ['vor 10 Min', '14:50 · beides']]);
    // länger als einen Tag her: Die Uhrzeit steht schon oben
    const old = await open(state([bottle('b1', '2026-12-10T08:15:00', 90)], [diaper('d1', '2026-12-18T14:59:00', 'N')]));
    for (const [first, second, time] of [[old[0][0], old[0][1], '8:15'], [old[1][0], old[1][1], '14:59']]) {
      assert.ok(first.includes(time), first);
      assert.ok(!second.includes(time), second);
    }
    assert.deepEqual(old.map((x) => x[1]), ['90 ml', 'nass']);
    // mit der Maus am Computer
    await open(RICH());
    for (const [mark, text] of [['.m.pre', /^\d\d?:\d\dPre-Milch · \d+ ml$/], ['.m.dia', /^\d\d?:\d\dWindel · (nass|Stuhl|beides)$/]]) {
      const at = await A.js(`const m = document.querySelector('.d-row ${mark}'); m.scrollIntoView({ block: 'center' }); const r = m.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
      await A.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
      await sleep(60);
      assert.match(await A.txt('#tip'), text);
      assert.equal(await A.js(`const r = document.getElementById('tip').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0;`), true);
    }
    await A.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await sleep(60);
    assert.equal(await A.shown('#tip'), false);
    // jeden Tag antippen: Die Liste darunter gehört zu ihm
    const names = await A.js(`return [...document.querySelectorAll('.d-row')].map((r) => r.getAttribute('aria-label').split(':')[0]);`);
    assert.equal(names.length, 7);
    for (let i = 0; i < names.length; i++) {
      await A.tap(`.d-row:nth-of-type(${i + 1})`);
      await sleep(600);   // rollt sanft zur Liste
      assert.equal(await A.txt('#list-title'), names[i] + ' im Einzelnen');
      assert.deepEqual(await A.js(`return [...document.querySelectorAll('.d-row')].map((r) => r.getAttribute('aria-pressed'));`), names.map((_, k) => String(k === i)));
    }
  } finally { await A.goto(BASE); }
});

test('Auswertung: Tag antippen – danach sind seine Einträge zu sehen, nicht nur die Überschrift', async () => {
  const data = state([], []);
  for (let d = 0; d < 32; d++) for (let i = 0; i < 6; i++) {
    const at = ts('2026-12-19T00:30:00') - d * 24 * HOUR + i * 2 * HOUR;
    data.bottles.push({ id: `b${d}-${i}`, time: at, ml: 60 });
  }
  const seen = (row) => `const w = d.defaultView, box = (e) => e.getBoundingClientRect(), inside = (e) => box(e).top >= 0 && box(e).bottom <= w.innerHeight;
    return { title: d.getElementById('list-title').textContent, shows: inside(d.getElementById('list-title')), entries: [...d.querySelectorAll('.ev')].filter(inside).length, day: inside(d.querySelectorAll('.d-row')[${row}]) };`;
  const check = async (run, tapRow, days, row, dayStays) => {
    await run(`d.querySelector('.range [data-days="${days}"]').click(); d.defaultView.scrollTo(0, 0);`);
    await sleep(80);
    await tapRow(row);
    await sleep(900);   // rollt sanft
    const x = await run(seen(row));
    assert.ok(x.shows && x.entries >= 3, `${days} Tage, Zeile ${row + 1}: ${JSON.stringify(x)}`);
    if (dayStays) assert.ok(x.day, `${days} Tage, Zeile ${row + 1}: Der angetippte Tag soll zu sehen bleiben`);
  };
  try {
    await A.viewport(402, 874, { top: 62, bottom: 34 });
    await A.fresh('2026-12-19T15:00:00', data);
    // in der App
    await A.tap('#btn-stats');
    const inFrame = (body) => A.js(`const d = document.querySelector('#dlg-stats iframe').contentDocument; ${body}`);
    await until('Auswertung erscheint nicht', async () => inFrame(`return !!d && d.querySelectorAll('.d-row').length === 7;`));
    const tapInFrame = async (row) => {
      const p = await inFrame(`const e = d.querySelectorAll('.d-row')[${row}]; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(), f = document.querySelector('#dlg-stats iframe').getBoundingClientRect(); return { x: f.left + r.left + 30, y: f.top + r.top + r.height / 2 };`);
      await sleep(60);
      await A.rawTap(p.x, p.y);
    };
    for (const [days, row, stays] of [[7, 0, true], [7, 3, true], [7, 6, true], [14, 1, false], [30, 15, false], [30, 29, true]]) await check(inFrame, tapInFrame, days, row, stays);
    await A.tap('#stats-close');
    // die Seite für sich, wie Oma sie sieht
    await A.js(`window.__alt = true; location.href = 'auswertung.html';`);
    await sleep(200);
    await statsReady(A);
    const here = (body) => A.js(`const d = document; ${body}`);
    for (const [days, row, stays] of [[7, 0, true], [7, 6, true], [30, 15, false]]) await check(here, (r) => A.tap(`.d-row:nth-of-type(${r + 1})`), days, row, stays);
    assert.ok(await here(`return d.getElementById('list-title').getBoundingClientRect().top >= 62;`), 'nicht unter der Uhr des Handys');
  } finally { await A.viewport(375, 812); await A.goto(BASE); }
});

test('Auswertung: viele Windeln, lange Namen, Durchschnitt pro Tag', async () => {
  const open = async (when, data, who) => {
    await A.goto(BASE);
    await A.fresh(when, data);
    await A.js(`${who ? `localStorage.setItem('stillen.familie.v1', JSON.stringify({ v: 1, code: '0000-0000-0000-0000', name: 'Mama', epoche: '', nr: 0, stand: ${JSON.stringify(who)}, zeit: {}, weg: {}, letzter: 1 }));` : ''}
      window.__alt = true; location.href = 'auswertung.html';`);
    await sleep(200);
    await statsReady(A);
  };
  const wet = (n) => Array.from({ length: n }, (_, i) => diaper('w' + i, `2026-12-19T0${i}:10:00`, 'N'));
  try {
    for (const [n, text] of [[0, '0von etwa 6'], [6, '6von etwa 6'], [7, '7Stück'], [9, '9Stück']]) {
      await open('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T12:05:00', 60)], wet(n)));
      assert.equal(await A.txt('#tiles .tile:nth-child(3) .t-value'), text);
      assert.equal(await A.js(`return document.querySelectorAll('.meter .on').length;`), Math.min(n, 6));
    }
    // Der Schnitt: Tage ohne Einträge zählen nicht mit, und es heißt „1 nasse Windel“
    const DAYS = ['14', '15', '16', '17', '18', '19'];
    const drinks = DAYS.flatMap((d) => ['02', '08', '13'].map((h) => bottle(d + h, `2026-12-${d}T${h}:00:00`, 50)));
    const one = ['15', '16', '17', '18'].map((d) => diaper('n' + d, `2026-12-${d}T09:00:00`, 'N'));
    const mean = async (text) => {
      for (const days of [7, 14, 30]) {
        await A.js(`document.querySelector('.range [data-days="${days}"]').click();`);
        assert.equal(await A.txt('#mean'), text, days + ' Tage');
      }
    };
    await open('2026-12-19T15:00:00', state([...drinks, bottle('probe', '2026-11-25T10:00:00', 30)], one));
    await mean('Im Schnitt pro Tag: 3 Mal Pre-Milch, zusammen 150 ml, 1 nasse Windel.');
    // Tage, an denen noch gestillt wurde, drücken den Schnitt nicht: Am 17. gab es nur ein Fläschchen, weil sie auch gestillt hat
    await open('2026-12-19T15:00:00', state(drinks.filter((x) => !['1702', '1713'].includes(x.id)), one, { entries: [entry('s1', '2026-12-17T02:00:00', '2026-12-17T02:20:00', 'L'), entry('s2', '2026-12-17T13:00:00', '2026-12-17T13:20:00', 'R')] }));
    await mean('Im Schnitt pro Tag: 3 Mal Pre-Milch, zusammen 150 ml, 1 nasse Windel.');
    assert.deepEqual((await A.all('#table tr')).slice(2, 3), ['Do 17.12.50119:0010'], 'der Tag selbst steht da, wie er war');
    await open('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T12:05:00', 60), bottle('probe', '2026-12-01T10:00:00', 30)]));
    assert.equal(await A.shown('#mean'), false, 'noch kein ganzer Tag');
    await open('2026-12-19T00:20:00', state([], [diaper('w1', '2026-12-18T20:00:00', 'N')]));
    assert.equal(await A.txt('#list'), 'Für diesen Tag ist nichts eingetragen.');
    // lange Namen lassen dem Text seinen Platz
    for (const w of [320, 375, 402, 700]) {
      await A.viewport(w, 800);
      await open('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T12:05:00', 125)], wet(2)), { b1: [1, 'x', 'Hebamme Frau Schneider'], w0: [2, 'x', 'Mama'], w1: [3, 'x', 'Babysitterin Lena'] });
      const rows = await A.js(`return [...document.querySelectorAll('.ev')].map((r) => { const t = r.querySelector('.e-text').getBoundingClientRect(), b = r.querySelector('.e-by').getBoundingClientRect(); return [Math.round(r.getBoundingClientRect().height), b.width > 20 && (b.left >= t.right || b.top >= t.bottom - 1)]; });`);
      assert.equal(rows.length, 3);
      for (const [h, apart] of rows) assert.ok(h <= 80 && apart, `${w} px: ${JSON.stringify(rows)}`);
    }
  } finally {
    await A.viewport(375, 812);
    await A.js(`localStorage.removeItem('stillen.familie.v1');`);
    await A.goto(BASE);
    // Den Code dieser Familie gibt es nicht, der Server lehnt ihn zu Recht ab
    A.problems = A.problems.filter((x) => !/status of 401 .*\/abgleich$/.test(x));
  }
});

test('Auswertung mit Code bei schlechtem Netz: sagt, dass geladen wird, und macht weiter, sobald es geht', async () => {
  const f = newFamily(), now = Date.now();
  await A.fresh(now, state([{ id: 'b1', time: now - HOUR, ml: 60 }]));
  await join(A, f.code, 'Mama');
  await until('noch nicht abgeglichen', () => A.js(`const s = JSON.parse(localStorage.getItem('stillen.familie.v1')); return s.ansehen !== '' && !Object.keys(s.zeit).length;`));
  const V = await Tab.open();
  const slow = (ms) => V.send('Network.enable').then(() => V.send('Network.emulateNetworkConditions', { offline: false, latency: ms, downloadThroughput: -1, uploadThroughput: -1 }));
  try {
    // Code eintippen ohne Netz: rote Meldung, danach kommt die Auswertung von selbst
    await V.send('Page.navigate', { url: GAST + 'auswertung.html' });
    await sleep(200);
    await V.js(`localStorage.clear(); window.__alt = true; location.reload();`);
    await sleep(200);
    await until('fragt nicht nach dem Code', async () => V.shown('#ask').catch(() => false));
    assert.equal(await V.shown('#loading'), false);
    await offline(V, true);
    await V.fill('#ask-code', f.read);
    await V.tap('#ask-go');
    await until('sagt nichts', async () => V.shown('#error-bar'));
    assert.equal(await V.txt('#ask-go'), 'Ansehen');
    await offline(V, false);
    await V.js(`window.dispatchEvent(new Event('online'));`);
    await until('kommt nicht von selbst', async () => V.shown('#main'));
    assert.deepEqual([await V.shown('#ask'), await V.shown('#error-bar')], [false, false]);
    assert.match((await V.all('.now dd'))[0], /^vor 1 Std( 1 Min)?\d\d:\d\d · 60 ml$/);
    // langsames Netz: Beim Eintippen und beim Öffnen des Links steht da, dass geladen wird
    await V.js(`localStorage.clear(); window.__alt = true; location.reload();`);
    await sleep(200);
    await until('fragt nicht nach dem Code', async () => V.shown('#ask').catch(() => false));
    await slow(1500);
    await V.fill('#ask-code', f.read);
    await V.tap('#ask-go');
    assert.equal(await V.txt('#ask-go'), 'Lädt …');
    await until('lädt nicht', async () => V.shown('#main'));
    await slow(0);
    await V.send('Network.setBlockedURLs', { urls: [] });
    await V.js(`const real = window.fetch; localStorage.clear(); window.__alt = true; location.href = 'auswertung.html?langsam#${f.read}';`);
    const { identifier } = await V.send('Page.addScriptToEvaluateOnNewDocument', { source: `const real = window.fetch; window.fetch = (...a) => new Promise((r) => setTimeout(r, 1200)).then(() => real(...a));` });
    await V.send('Page.reload');
    await sleep(700);
    assert.deepEqual([await V.shown('#loading'), await V.txt('#loading'), await V.js(`return getComputedStyle(document.getElementById('loading')).opacity;`)], [true, 'Wird geladen …', '1']);
    await until('lädt nicht', async () => V.shown('#main'));
    assert.equal(await V.shown('#loading'), false);
    await V.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  } finally { await offline(V, false).catch(() => {}); await closeTab(V); }
});

test('Auswertung: ein anderer QR-Code bei offener Seite zeigt das andere Tagebuch', async () => {
  const one = newFamily(), two = newFamily(), now = Date.now();
  for (const [f, ml] of [[one, 60], [two, 120]]) {
    await A.fresh(now, state([{ id: 'b' + ml, time: now - HOUR, ml }]));
    await join(A, f.code, 'Mama');
    await until('noch nicht abgeglichen', () => A.js(`const s = JSON.parse(localStorage.getItem('stillen.familie.v1')); return s.ansehen !== '' && !Object.keys(s.zeit).length;`));
  }
  const V = await Tab.open();
  try {
    await V.send('Page.navigate', { url: GAST + 'auswertung.html#' + one.read });
    await sleep(200);
    await statsReady(V);
    await until('zeigt das erste nicht', async () => /60 ml$/.test((await V.all('.now dd'))[0] || ''));
    await V.js(`location.hash = '#${two.read}';`);
    await until('zeigt das zweite nicht', async () => /120 ml$/.test((await V.all('.now dd'))[0] || ''));
    assert.equal(await V.txt('#tiles .tile:nth-child(1) .t-value'), '120ml', 'nichts vom ersten mitgezählt');
    assert.deepEqual(V.problems, []);
    // Ohne Netz: Das bisherige Tagebuch bleibt nicht stehen. Kommt das Netz wieder, erscheint das neue von selbst.
    await offline(V, true);
    await V.js(`location.hash = '#${one.read}';`);
    await until('sagt nichts', async () => V.shown('#error-bar'));
    assert.deepEqual([await V.shown('#main'), await V.shown('#loading'), await V.txt('#error-bar')],
      [false, false, 'Keine Verbindung. Sobald das Internet wieder da ist, erscheint hier die Auswertung.']);
    await offline(V, false);
    await V.js(`window.dispatchEvent(new Event('online'));`);
    await until('kommt nicht von selbst', async () => (await V.shown('#main')) && /60 ml$/.test((await V.all('.now dd'))[0] || ''));
    assert.equal(await V.shown('#error-bar'), false);
  } finally { await offline(V, false).catch(() => {}); await closeTab(V); }
});

test('Auswertung auf allen Bildschirmgrößen, hell und dunkel: nichts abgeschnitten, gut lesbar', async () => {
  const found = [];
  const LOOK = `
    const out = [], vw = innerWidth;
    const name = (el) => (el.id ? '#' + el.id : '.' + String(el.className).trim().split(/\\s+/).join('.')) + ' „' + el.textContent.trim().slice(0, 24) + '“';
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    if (document.documentElement.scrollWidth > vw) out.push('Seite breiter als der Bildschirm: ' + document.documentElement.scrollWidth);
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;padding:0 env(safe-area-inset-right) 0 env(safe-area-inset-left)';
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe), sl = parseFloat(cs.paddingLeft), sr = parseFloat(cs.paddingRight);
    probe.remove();
    for (const el of document.querySelectorAll('h1, h2, .t-value, .t-label, .t-sub, .d-name, .e-time, .e-text, .e-by, td, tbody th, .range button, .now dd, .legend span, .back')) {
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline') out.push('abgeschnitten: ' + name(el));
      if (r.left < sl - 0.5 || r.right > vw - sr + 0.5) out.push('ragt hinaus: ' + name(el));
    }
    for (const el of document.querySelectorAll('.ev')) {
      const t = el.querySelector('.e-time').getBoundingClientRect(), x = el.querySelector('.e-text').getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(el.querySelector('.e-time'));
      if (x.top < t.bottom - 2 && range.getBoundingClientRect().right > x.left - 2) out.push('Uhrzeit stößt an den Text: ' + name(el));
      if (t.height > 30) out.push('Uhrzeit umgebrochen: ' + name(el));
    }
    for (const el of document.querySelectorAll('button, a')) { if (!vis(el)) continue; const r = el.getBoundingClientRect(); if (r.height < 44 || r.width < 44) out.push('Tippfläche zu klein: ' + name(el)); }
    const box = document.querySelector('.table-box'); if (box.scrollWidth > box.clientWidth + 1) out.push('Tabelle muss seitlich gerollt werden: ' + box.scrollWidth + ' > ' + box.clientWidth);
    for (const lane of document.querySelectorAll('.lane')) { const l = lane.getBoundingClientRect(); for (const m of lane.querySelectorAll('.m')) { const r = m.getBoundingClientRect(); if (r.left < l.left - 7 || r.right > l.right + 7 || r.top < l.top - 1 || r.bottom > l.bottom + 1) out.push('Zeichen außerhalb des Tages'); } }
    return out;`;
  const data = RICH(), who = {};
  for (const x of [...data.diapers, ...data.bottles]) who[x.id] = [1, 'x', x.id.endsWith('1') ? 'Großmutter' : 'Mama'];
  try {
    for (const scheme of ['light', 'dark']) {
      await A.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await A.goto(BASE);
      await A.fresh('2026-12-19T15:00:00', data);
      await A.js(`localStorage.setItem('stillen.familie.v1', JSON.stringify({ v: 1, code: '0000-0000-0000-0000', name: 'Mama', epoche: '', nr: 0, stand: ${JSON.stringify(who)}, zeit: {}, weg: {}, letzter: 1 }));
        window.__alt = true; location.href = 'auswertung.html';`);
      await sleep(200);
      await statsReady(A);
      for (const [w, h, label, insets] of [...SIZES, ...GROSS, [820, 1180, 'iPad', {}], [1440, 900, 'Computer', {}]]) {
        await A.viewport(w, h, insets);
        await A.js(`document.querySelector('.range [data-days="${w % 20 ? 7 : 30}"]').click();`);
        await sleep(40);
        for (const m of await A.js(LOOK)) found.push(`${scheme}, ${label}: ${m}`);
      }
      for (const m of await A.js(CONTRAST)) found.push(`${scheme}: Kontrast ${m}`);
    }
    // Fenster zum Eintippen des Codes
    await A.js(`localStorage.clear(); window.__alt = true; location.reload();`);
    await sleep(200);
    await until('fragt nicht nach dem Code', async () => A.shown('#ask').catch(() => false));
    await A.viewport(320, 568, { top: 20 });
    await A.tap('#ask .primary');
    assert.match(await A.txt('#ask-note'), /16 Zeichen/);
    for (const m of [...await A.js(CONTRAST)]) found.push('Code eingeben: Kontrast ' + m);
    assert.equal(await A.js('return document.documentElement.scrollWidth <= innerWidth;'), true);
  } finally {
    await A.send('Emulation.setEmulatedMedia', { features: [] });
    await A.viewport(375, 812);
    await A.goto(BASE);
  }
  assert.deepEqual([...new Set(found)], []);
});

test('Bedienhilfen: Namen, Beschriftungen, keine doppelten Kennungen', async () => {
  await A.fresh('2026-12-19T15:00:00', RICH());
  const CHECK = `
    const out = [];
    if (document.documentElement.lang !== 'de') out.push('Sprache fehlt');
    const ids = {};
    for (const el of document.querySelectorAll('[id]')) { ids[el.id] = (ids[el.id] || 0) + 1; }
    for (const id in ids) if (ids[id] > 1) out.push('Kennung doppelt: ' + id);
    for (const el of document.querySelectorAll('button')) {
      const n = (el.getAttribute('aria-label') || el.textContent).trim();
      if (!n) out.push('Knopf ohne Namen: ' + (el.id || el.className));
      if (!el.getAttribute('type')) out.push('Knopf ohne type: ' + (el.id || el.className));
    }
    for (const el of document.querySelectorAll('input, select')) {
      if (!document.querySelector('label[for="' + el.id + '"]')) out.push('Feld ohne Beschriftung: ' + el.id);
      // Codes und Namen: Die Autokorrektur des iPhones ändert sie sonst heimlich beim Weitertippen
      if (el.type === 'text' && !el.inputMode && (el.getAttribute('autocorrect') !== 'off' || el.getAttribute('spellcheck') !== 'false' || !el.getAttribute('autocapitalize'))) out.push('Autokorrektur nicht aus: ' + el.id);
    }
    for (const el of document.querySelectorAll('dialog')) {
      const ref = el.getAttribute('aria-labelledby');
      if (!el.getAttribute('aria-label') && (!ref || !document.getElementById(ref))) out.push('Fenster ohne Titel: ' + el.id);
    }
    for (const el of document.querySelectorAll('img')) if (!el.hasAttribute('alt')) out.push('Bild ohne alt');
    for (const el of document.querySelectorAll('[aria-labelledby]')) if (!document.getElementById(el.getAttribute('aria-labelledby'))) out.push('aria-labelledby zeigt ins Leere: ' + (el.id || el.className));
    for (const el of document.querySelectorAll('label[for]')) if (!document.getElementById(el.getAttribute('for'))) out.push('label zeigt ins Leere: ' + el.getAttribute('for'));
    return [out, document.querySelectorAll('button').length, document.querySelectorAll('input[type=text]').length];`;
  const app = await A.js(CHECK);
  assert.deepEqual(app[0], []);
  assert.ok(app[1] >= 40 && app[2] >= 4, 'es wurde wirklich etwas geprüft: ' + app.slice(1));
  await A.js(`window.__alt = true; location.href = 'auswertung.html';`);
  await sleep(200);
  await statsReady(A);
  try {
    const stats = await A.js(CHECK);
    assert.deepEqual(stats[0], []);
    assert.ok(stats[1] >= 11 && stats[2] === 1, 'es wurde wirklich etwas geprüft: ' + stats.slice(1));
  } finally { await A.goto(BASE); }
});

test('iPhone: Überschriften halten Abstand zur Statusleiste, der Kopf der Auswertung sitzt über den Karten', async () => {
  // Das iPhone zeichnet unter der Statusleiste einen Weichzeichner, der gut 30 px in die Seite reicht
  const found = [], textBox = (sel) => `(() => { const e = document.querySelector('${sel}'), g = document.createRange(); g.selectNodeContents(e); const r = g.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left }; })()`;
  let seen = 0;
  try {
    for (const [w, h, label, insets] of SIZES) {
      await A.viewport(w, h, insets);
      await A.fresh('2026-12-19T15:00:00', RICH());
      const top = insets.top || 0, check = (what, r) => { seen++; if ((r.top + r.bottom) / 2 - top < 34) found.push(`${label}, ${what}: Mitte nur ${Math.round((r.top + r.bottom) / 2 - top)} px unter der Statusleiste`); };
      check('Startseite', await A.js(`return ${textBox('h1')};`));
      await A.tap('#btn-stats');
      const inFrame = (body) => A.js(`const f = document.querySelector('#dlg-stats iframe'), d = f.contentDocument; ${body}`);
      await until('Auswertung erscheint nicht', async () => inFrame(`return !!d && !!d.querySelector('.tile') && !d.getElementById('main').hidden;`));
      const head = await A.js(`return ${textBox('#dlg-stats h2')};`);
      check('Auswertung', head);
      const card = await inFrame(`return d.querySelector('.now').getBoundingClientRect().left + f.getBoundingClientRect().left;`);
      if (Math.abs(card - head.left) > 1.5) found.push(`${label}: Überschrift „Auswertung“ beginnt bei ${Math.round(head.left)}, die Karten bei ${Math.round(card)}`);
      await A.tap('#stats-close');
    }
  } finally { await A.viewport(375, 812); }
  assert.deepEqual(found, []);
  assert.equal(seen, 2 * SIZES.length);
});

test('iPhone: hell und dunkel wechseln, während ein Fenster offen ist – es bleibt sichtbar und an seinem Platz', async () => {
  const scheme = (value) => A.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  const { identifier } = await A.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype, 'standalone', { get() { return true; } });` });
  try {
    await A.send('Emulation.setUserAgentOverride', { userAgent: HANDYS['iPhone, Safari 27'][1], platform: 'iPhone' });
    await scheme('light');
    await A.fresh('2026-12-19T15:00:00', RICH());
    for (const [btn, dlg, close] of [['#btn-settings', 'dlg-settings', '#set-close'], ['#btn-bottle', 'dlg-bottle', '#bottle-cancel']]) {
      await A.tap(btn);
      await A.js(`const d = document.getElementById('${dlg}'); window.__log = []; new MutationObserver(() => window.__log.push(d.style.visibility)).observe(d, { attributes: true, attributeFilter: ['style'] });`);
      for (const value of ['dark', 'light']) {
        await scheme(value);
        await sleep(500);
        assert.deepEqual([await A.openDialog(), await A.js(`return document.getElementById('${dlg}').style.visibility;`), await A.shown(close)], [dlg, '', true]);
      }
      assert.deepEqual(await A.js(`return window.__log.filter((x, i, a) => x !== a[i - 1]);`), ['hidden', '', 'hidden', ''], 'kurz ausgeblendet, damit das iPhone die neue Farbe hinter der Uhr annimmt');
      await A.tap(close);
    }
    await scheme('dark');   // ohne Fenster passiert nichts
    await sleep(100);
    await A.tap('#btn-diaper');
    await A.tap('#kind-N');
    assert.equal((await A.store()).diapers.length, 10);
  } finally {
    await A.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await A.send('Emulation.setEmulatedMedia', { features: [] });
    await A.send('Emulation.setUserAgentOverride', { userAgent: '' });
    await A.reload();
  }
});


test('Hinweis zum Home-Bildschirm nur am iPhone im Browser', async () => {
  const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
  try {
    await A.send('Emulation.setUserAgentOverride', { userAgent: UA, platform: 'iPhone' });
    await A.fresh('2026-12-19T15:00:00');
    assert.equal(await A.shown('#install'), true);
    assert.equal(await A.shown('#install-banner'), false);
    const cover = await A.js(`const r = document.getElementById('install').getBoundingClientRect(); return r.top <= 0 && r.left <= 0 && r.right >= innerWidth && r.bottom >= innerHeight;`);
    assert.equal(cover, true, 'deckt die ganze Seite zu');
    const p = await A.locate('#btn-bottle');
    assert.equal(p.ok, false, 'die App darunter ist nicht versehentlich bedienbar');
    for (const m of await A.js(`const out = []; const i = document.querySelector('.install-inner'); if (document.getElementById('install').scrollWidth > innerWidth) out.push('zu breit'); return out;`)) assert.fail(m);
    await A.tap('#install-continue');
    assert.equal(await A.shown('#install'), false);
    assert.equal(await A.shown('#install-banner'), true);
    await A.reload();
    assert.equal(await A.shown('#install'), false, 'bleibt in dieser Sitzung zu');
    assert.equal(await A.shown('#install-banner'), true);
    await A.tap('#install-banner');
    assert.equal(await A.shown('#install'), true);
    await A.tap('#install-continue');
    await A.tap('#btn-diaper');
    await A.tap('#kind-N');
    assert.equal((await A.store()).diapers.length, 1, 'im Browser trotzdem benutzbar');
    // als App vom Home-Bildschirm (so meldet es das iPhone): kein Hinweis
    const { identifier } = await A.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(Navigator.prototype, 'standalone', { get() { return true; } });`
    });
    try {
      await A.fresh('2026-12-19T15:00:00');
      assert.equal(await A.shown('#install'), false);
      assert.equal(await A.shown('#install-banner'), false);
    } finally {
      await A.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
  } finally {
    await A.send('Emulation.setUserAgentOverride', { userAgent: '' });
    await A.reload();
  }
});

test('Viele Einträge: 4 Jahre Daten bleiben flott', async () => {
  const bottles = [], diapers = [], entries = [];
  const end = ts('2026-12-19T14:00:00');
  for (let i = 0; i < 12000; i++) {
    const s = end - i * 175 * MIN;
    bottles.push({ id: 'b' + i, time: s, ml: 60 + (i % 25) * 5 });
    diapers.push({ id: 'd' + i, time: s + 40 * MIN, kind: ['N', 'S', 'NS'][i % 3] });
    if (i % 10 === 0) entries.push({ id: 'e' + i, start: s, end: s + (10 + (i % 25)) * MIN, side: ['L', 'R', 'LR', ''][i % 4] });
  }
  await A.fresh('2026-12-19T15:00:00', state(bottles, diapers, { entries }));
  const size = (await A.raw()).length;
  assert.ok(size < 2.5e6, 'Speicher bleibt klein genug: ' + size);
  const t = await A.js(`const a = performance.now(); window.dispatchEvent(new Event('focus')); return performance.now() - a;`);
  assert.ok(t < 400, 'Neu zeichnen dauert ' + Math.round(t) + ' ms');
  assert.equal((await A.all('.day')).length, 7);
  assert.equal(await A.shown('#btn-more'), true);
  const t2 = await A.js(`const a = performance.now(); document.getElementById('btn-diaper').click(); document.getElementById('kind-N').click(); return performance.now() - a;`);
  assert.ok(t2 < 800, 'Speichern dauert ' + Math.round(t2) + ' ms');
  assert.equal((await A.store()).diapers.length, 12001);
  await sleep(600);
  await A.tap('#btn-more');
  assert.equal((await A.all('.day')).length, 21);
  await A.tap('#btn-settings');
  assert.match(await A.txt('#info-count'), /^12000 Mal Pre-Milch · 12001 Windeln seit /);
  const t3 = await A.js(`const a = performance.now(); document.getElementById('btn-feeds').click(); return performance.now() - a;`);
  assert.ok(t3 < 800, 'Frühere Stillzeiten ansehen dauert ' + Math.round(t3) + ' ms');
  assert.equal(await A.js(`return document.querySelectorAll('#feeds-list span').length;`), 1200);
  await A.tap('#set-close');
});

const swState = () => A.js(`
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return null;
  return { installing: reg.installing ? reg.installing.state : null, waiting: reg.waiting ? reg.waiting.state : null,
    active: reg.active ? reg.active.state : null, controlled: !!navigator.serviceWorker.controller,
    caches: (await caches.keys()).filter((k) => k.startsWith('stillen-')).sort() };`);

const waitSw = async (cond, what) => {
  let last = null;
  for (let i = 0; i < 80; i++) {
    last = await swState();
    if (last && cond(last)) return last;
    await sleep(100);
  }
  throw new Error(what + ' – Stand: ' + JSON.stringify(last));
};

const settled = (n) => (x) => x.active === 'activated' && x.controlled && x.waiting === null && x.installing === null && x.caches.length === n;
const askUpdate = () => A.js(`(await navigator.serviceWorker.getRegistration()).update().catch(() => {});`);
// So, als käme die App aus dem Hintergrund nach vorn
const show = () => A.js(`document.dispatchEvent(new Event('visibilitychange'));`);
const comeBack = async () => { await A.js(`window.__alt = true; document.dispatchEvent(new Event('visibilitychange'));`); await sleep(120); await A.ready(); };
const wipeWorker = () => A.js(`for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k);`);

// Tauscht die ausgelieferte Fassung aus und stellt am Ende alles wieder her
async function withOldSite(fn) {
  const keep = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-neu-'));
  fs.cpSync(site, keep, { recursive: true });
  const swap = (put) => { for (const n of fs.readdirSync(site)) fs.rmSync(path.join(site, n), { recursive: true, force: true }); put(); };
  const back = () => swap(() => fs.cpSync(keep, site, { recursive: true }));
  try {
    await wipeWorker();
    await fn(swap, back);
  } finally {
    back();
    fs.rmSync(keep, { recursive: true, force: true });
    await wipeWorker().catch(() => {});
    await A.reload().catch(() => {});
    A.problems.length = 0;
  }
}

test('Umstieg von der ersten Fassung (1.0): Seite und Daten bleiben heil', () => withOldSite(async (swap, back) => {
  // 1. Die alte App wie auf dem iPhone: installiert, mit Offline-Speicher und einem Eintrag
  swap(() => oldVersion(V100, site));
  await A.fresh('2026-12-19T14:00:00');
  assert.equal(await A.js(`return !!document.getElementById('btn-diaper');`), false, 'das ist wirklich die alte Fassung');
  await waitSw((x) => x.active === 'activated' && x.controlled && x.caches.length === 1 && x.caches[0].startsWith('stillen-1.0.0'), 'alte Fassung richtet sich nicht ein');
  await A.tap('#btn-main');
  await A.clock('2026-12-19T14:20:00');
  await A.tap('#btn-main');
  await A.clock('2026-12-19T16:00:00');
  await A.tap('#btn-main');
  await A.tap('#side-L');
  let s = await A.store();
  assert.equal(s.v, 1);
  assert.equal(s.entries.length, 1);
  assert.ok(s.running);

  // 2. Die neue Fassung liegt auf dem Server; die alte App merkt es beim nächsten Nachsehen
  back();
  const newBuild = stamp(site, { check: true }).build;
  await askUpdate();
  const both = await waitSw(settled(2), 'neue Fassung wird nicht geladen');
  assert.ok(both.caches.includes('stillen-' + newBuild));
  // die offene alte Seite arbeitet unverändert weiter und bekommt weiter ihre alten Dateien
  assert.equal(await A.js(`return (await (await fetch('app.js')).text()).includes("var VERSION = '1.0.0'");`), true, 'alte Seite bekommt alte Dateien');
  assert.equal(await A.js(`return !!document.getElementById('btn-diaper');`), false);
  await A.clock('2026-12-19T16:10:00');
  await A.tap('#side-R');
  s = await A.store();
  assert.equal(s.v, 1);
  assert.equal(s.running.side, 'LR', 'die alte Seite speichert weiter richtig');

  // 3. Nächstes Öffnen: neue Fassung, die Stillzeit und die Uhr sind noch gespeichert
  await A.reload();
  assert.equal(await A.shown('#error-bar'), false);
  assert.deepEqual(await A.all('.bar button'), ['Pre-Milch', 'Wickeln']);
  await waitSw((x) => settled(1)(x) && x.caches[0] === 'stillen-' + newBuild, 'alter Offline-Speicher wird nicht aufgeräumt');
  await A.tap('#btn-settings');
  assert.deepEqual([await A.txt('#info-version'), await A.txt('#feeds-count')], ['Version ' + newBuild, '1 frühere Stillzeit ist noch da.']);
  await A.tap('#set-close');
  const before = await A.store();
  assert.deepEqual(before, s, 'der Speicher ist noch unberührt');
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  s = await A.store();
  assert.deepEqual([s.v, s.entries, s.running, s.diapers.length], [3, before.entries, before.running, 1], 'der alte Eintrag und die Uhr sind unverändert');
}));

// Wartet, bis alles, was dieses Handy geändert hat, beim Familien-Server ist
const allSent = (t) => until('noch nicht abgeglichen', () => t.js(`const s = JSON.parse(localStorage.getItem('stillen.familie.v1')); return s.familie !== '' && !Object.keys(s.zeit).length && !Object.keys(s.weg).length && !Object.keys(s.uhr).length;`));

test('Umstieg von 1.3.9 mit Einträgen, die noch nicht abgeglichen sind: 2.0 schickt sie nach, auch die Stillzeit', () => withOldSite(async (swap, back) => {
  const f = newFamily();
  swap(() => { oldVersion(V139, site); useTestApi(site); });
  await A.fresh('2026-12-26T16:00:00', state([bottle('p1', '2026-12-26T12:00:00', 80)], [], { entries: [entry('s1', '2026-12-26T10:00:00', '2026-12-26T10:20:00', 'L'), entry('s2', '2026-12-25T10:00:00', '2026-12-25T10:20:00', 'R')] }));
  await waitSw((x) => settled(1)(x) && x.caches[0].startsWith('stillen-1.3.9-'), 'alte Fassung richtet sich nicht ein');
  await join(A, f.code, 'Mama');
  await A.tap('#btn-main');
  await allSent(A);
  const all = (x) => JSON.stringify([x.bottles, x.diapers, x.entries, x.running]);
  let old;
  // Der Familien-Server ist gerade nicht da: Stillen beendet, ein Fläschchen dazu, eine alte Stillzeit gelöscht – und dann kommt 2.0
  await stopApi();
  try {
    await A.advance(20 * MIN);
    await A.tap('#btn-main');
    await A.tap('#btn-bottle');
    await A.fill('#bottle-ml', '95');
    await A.tap('#bottle-save');
    await A.tap('.row[data-id="s2"]');
    await A.tap('#edit-delete'); await sleep(650); await A.tap('#edit-delete');
    old = await A.store();
    assert.deepEqual([old.bottles.length, old.entries.length, old.running], [2, 2, null]);
    assert.ok(old.entries.some((e) => /^uhr-/.test(e.id)) && !old.entries.some((e) => e.id === 's2'));
    back();
    await askUpdate();
    await waitSw(settled(2), 'neue Fassung wird nicht geladen');
    await A.reload();
    assert.deepEqual(await A.all('.bar button'), ['Pre-Milch', 'Wickeln']);
    assert.equal(all(await A.store()), all(old));
  } finally { startApi(); await waitFor(API + '/gesund', 'Familien-Server'); }
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  await allSent(A);
  const B = await phone(OMA, '2026-12-26T16:21:00');
  try {
    await join(B, f.code, 'Oma');
    const now = await A.store();
    assert.deepEqual([now.bottles, now.entries, now.diapers.length], [old.bottles, old.entries, 1]);
    await until('Oma bekommt nicht alles', async () => all(await B.store()) === all(now));
  } finally { await closeTab(B); }
}));

test('Umstieg von 1.3.9 (mit Stillen) im gemeinsamen Tagebuch: kein Eintrag fehlt, nicht auf dem Handy und nicht bei den anderen', () => withOldSite(async (swap, back) => {
  const f = newFamily(), day = (i) => '2026-12-' + (26 - Math.floor(i / 8)), at = (i, m) => `${day(i)}T${String(1 + (i % 8) * 2).padStart(2, '0')}:${m}:07`;
  const old = state(Array.from({ length: 29 }, (_, i) => bottle('p' + i, at(i, '10'), 60 + i)), Array.from({ length: 27 }, (_, i) => diaper('w' + i, at(i, '40'), ['N', 'S', 'NS'][i % 3])),
    { entries: Array.from({ length: 7 }, (_, i) => entry('s' + i, `2026-12-2${i % 3}T0${2 + i}:05:00`, `2026-12-2${i % 3}T0${2 + i}:25:30`, ['L', 'R', 'LR', ''][i % 4])), settings: { target: 180 }, lastBackup: ts('2026-12-24T09:00:00') });
  for (const kind of ['entries', 'diapers', 'bottles']) old[kind].sort((a, b) => (b.start || b.time) - (a.start || a.time));
  // 1. So sieht es heute bei ihr aus: 1.3.9 vom Home-Bildschirm, verbunden, mit Offline-Speicher; eine Uhr läuft noch
  swap(() => { oldVersion(V139, site); useTestApi(site); });
  const oldBuild = stamp(site, { check: true }).build;
  assert.match(oldBuild, /^1\.3\.9-/);
  await A.fresh('2026-12-26T16:00:00', old);
  assert.equal(await A.txt('#btn-main-label'), 'Stillen starten', 'das ist wirklich die alte Fassung');
  await waitSw((x) => settled(1)(x) && x.caches[0] === 'stillen-' + oldBuild, 'alte Fassung richtet sich nicht ein');
  await join(A, f.code, 'Mama');
  await A.tap('#btn-main');
  await allSent(A);
  const before = await A.store(), family = await A.store('stillen.familie.v1');
  assert.deepEqual([before.bottles, before.diapers, before.entries], [old.bottles, old.diapers, old.entries]);
  assert.ok(before.running);

  // 2. 2.0 liegt auf dem Server: Das offene 1.3.9 läuft unverändert weiter
  back();
  const build = stamp(site, { check: true }).build;
  await askUpdate();
  await waitSw(settled(2), 'neue Fassung wird nicht geladen');
  assert.equal(await A.txt('#btn-main-label'), 'Fertig');

  // 3. Nächstes Öffnen: 2.0 – jeder Eintrag ist noch genau so da
  await A.reload();
  assert.equal(await A.shown('#error-bar'), false);
  assert.deepEqual(await A.all('.bar button'), ['Pre-Milch', 'Wickeln']);
  assert.deepEqual(await A.store(), before);
  assert.deepEqual([await A.txt('#family-line'), await A.txt('#who-now')], ['Gemeinsames Tagebuch · Mama', 'Mama']);
  assert.deepEqual([await A.txt('#last-big'), await A.txt('#last-detail'), await A.txt('#last-next')], ['50 Min', 'Heute 15:10 · 67 ml', 'Nächste etwa um 18:10']);
  await waitSw((x) => settled(1)(x) && x.caches[0] === 'stillen-' + build, 'alter Offline-Speicher wird nicht aufgeräumt');
  await A.tap('#btn-settings');
  assert.deepEqual([await A.txt('#info-version'), await A.txt('#info-count'), await A.txt('#feeds-count'), await A.val('#set-target')],
    ['Version ' + build, '29 Mal Pre-Milch · 27 Windeln seit 23. Dez. 2026', '7 frühere Stillzeiten sind noch da.', '180']);
  // die Sicherung nimmt alles mit, auch die Stillzeiten
  await A.js(`URL.createObjectURL = (b) => { window.__blob = b; return 'blob:qa'; }; HTMLAnchorElement.prototype.click = function () {};`);
  await A.tap('#btn-export');
  const saved = JSON.parse(await A.js('return await window.__blob.text();'));
  assert.deepEqual([saved.bottles, saved.diapers, saved.entries], [old.bottles, old.diapers, old.entries]);
  await A.tap('#set-close');

  // 4. Weiter eintragen; der Abgleich schickt keine einzige Löschung, und ein neues Handy bekommt alles
  await A.tap('#btn-bottle');
  await A.tap('#bottle-save');
  await A.tap('#btn-diaper');
  await A.tap('#kind-NS');
  await allSent(A);
  const now = await A.store(), st = (await A.store('stillen.familie.v1')).stand;
  assert.deepEqual([now.bottles.slice(1), now.diapers.slice(1), now.entries, now.running], [old.bottles, old.diapers, old.entries, before.running]);
  for (const id of Object.keys(family.stand)) assert.deepEqual(st[id], family.stand[id], id + ': beim Server unverändert');
  const B = await phone(OMA, '2026-12-26T16:05:00');
  try {
    await join(B, f.code, 'Oma');
    const all = (x) => JSON.stringify([x.bottles, x.diapers, x.entries, x.running]);
    await until('Oma bekommt nicht alles', async () => all(await B.store()) === all(now));
    assert.deepEqual(B.problems, []);
  } finally { await closeTab(B); }
}));

test('Familie: Ein Handy hat noch die alte Fassung – was dort als Stillzeit eingetragen wird, stört hier nicht und geht nicht verloren', async () => {
  const f = newFamily(), folder = path.join(site, 'alt');
  fs.mkdirSync(folder);
  oldVersion(V139, folder);
  useTestApi(folder);
  await A.fresh('2026-12-26T15:00:00', state([bottle('p1', '2026-12-26T12:00:00', 80)]));
  await join(A, f.code, 'Mama');
  const B = await phone(FRUEHER + 'alt/', '2026-12-26T15:00:00');
  const screen = () => A.js(`return [document.getElementById('hero').innerText, document.getElementById('list').innerText, [...document.querySelectorAll('.bar button')].map((b) => b.textContent)].join('|').replace(/\\s+/g, ' ');`);
  try {
    assert.equal(await B.txt('#btn-main-label'), 'Stillen starten', 'das ist wirklich die alte Fassung');
    await join(B, f.code, 'Oma');
    await until('noch nicht abgeglichen', async () => (await B.store()).bottles.length === 1);
    // Oma startet dort die Uhr: Hier ändert sich auf dem Bildschirm nichts
    const before = await screen();
    await B.tap('#btn-main');
    await B.tap('#side-L');
    await handOver(B, A);
    await until('Uhr kommt nicht an', async () => ((await A.store()).running || {}).side === 'L');
    assert.equal(await screen(), before);
    // Mama trägt hier ein: Omas Uhr läuft ungestört weiter, und die alte Fassung zeigt Mamas Einträge
    await A.tap('#btn-bottle');
    await A.fill('#bottle-ml', '95');
    await A.tap('#bottle-save');
    await A.tap('#btn-diaper');
    await A.tap('#kind-N');
    await handOver(A, B);
    await until('Mamas Eintrag fehlt', async () => (await B.store()).bottles.length === 2 && (await B.store()).diapers.length === 1);
    assert.deepEqual([await B.txt('#btn-main-label'), await B.txt('#bottle-last')], ['Fertig', 'gerade eben · 95 ml']);
    await B.advance(20 * MIN);
    await B.tap('#btn-main');
    await handOver(B, A);
    await until('Stillzeit kommt nicht an', async () => (await A.store()).entries.length === 1);
    assert.equal((await A.store()).running, null);
    await A.tap('#btn-settings');
    assert.equal(await A.txt('#feeds-count'), '1 frühere Stillzeit ist noch da.');
    await A.tap('#set-close');
    // Mama ändert die Menge, Oma löscht dort die Windel: beides kommt an
    await A.tap('.row');
    await A.fill('#bottle-ml', '100');
    await A.tap('#bottle-save');
    await handOver(A, B);
    await until('Änderung kommt nicht an', async () => (await B.store()).bottles[0].ml === 100);
    await B.tap('.dchip[data-diaper]');
    await B.tap('#diaper-delete');
    await sleep(650);
    await B.tap('#diaper-delete');
    await handOver(B, A);
    await until('Löschen kommt nicht an', async () => (await A.store()).diapers.length === 0);
    // Oma bekommt die neue Fassung: gleicher Speicher, nichts fehlt
    await B.goto(FRUEHER);
    assert.deepEqual([await B.all('.bar button'), await B.txt('#who-now')], [['Pre-Milch', 'Wickeln'], 'Oma']);
    const a = await A.store(), b = await B.store();
    assert.deepEqual([b.entries, b.bottles, b.diapers], [a.entries, a.bottles, a.diapers]);
    assert.equal(b.entries.length, 1);
    assert.deepEqual([A.problems, B.problems], [[], []]);
  } finally { await closeTab(B); fs.rmSync(folder, { recursive: true, force: true }); }
});

test('Nirgends steht noch etwas vom Stillen, außer der einen Zeile zu den früheren Stillzeiten', async () => {
  // alles, was jemand lesen oder vorgelesen bekommen kann, auch was gerade verborgen ist
  const WORDS = `
    const out = [], add = (t, where) => { if (/still|gestillt|anlegen|angelegt|brust/i.test(t)) out.push(where + ': ' + t.replace(/\\s+/g, ' ').trim()); };
    add(document.title, 'Titel');
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!n.parentElement.closest('script, style')) add(n.data, n.parentElement.id || n.parentElement.className);
    for (const el of document.querySelectorAll('body *, meta[name]')) for (const a of ['aria-label', 'title', 'alt', 'placeholder', 'content']) if (el.hasAttribute(a)) add(el.getAttribute(a), a);
    return out;`;
  const LINE = ['feeds-count: 3 frühere Stillzeiten sind noch da.'];
  await A.fresh('2026-12-19T15:00:00', RICH());
  await A.tap('#btn-settings');
  assert.deepEqual(await A.js(WORDS), LINE);
  await A.tap('#btn-feeds');
  assert.deepEqual(await A.js(WORDS), LINE);
  await A.tap('#set-close');
  const manifest = await A.js(`const m = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json(); return [m.name, m.short_name, m.description];`);
  assert.deepEqual(manifest, ['Tagebuch', 'Tagebuch', 'Pre-Milch und Windeln einfach notieren']);
  assert.equal(await A.js(`return document.querySelector('meta[name="apple-mobile-web-app-title"]').content;`), 'Tagebuch', 'so heißt das Symbol, das man neu anlegt');
  await A.js(`window.__alt = true; location.href = 'auswertung.html';`);
  await sleep(200);
  await statsReady(A);
  assert.deepEqual(await A.js(WORDS), []);
  await A.goto(BASE);
  // Einladung und Anleitung auf jedem Handy
  const f = newFamily(), T = await Tab.open();
  await T.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_REAL_PROMPT });
  try {
    for (const [name, [platform, userAgent, , browser]] of Object.entries(HANDYS)) {
      await T.send('Emulation.setUserAgentOverride', { userAgent, platform });
      await T.send('Page.navigate', { url: 'about:blank' });
      await T.send('Page.navigate', { url: /^Android/.test(name) ? GAST : OMA + 'mitmachen.html#' + f.code });
      await sleep(200); await T.ready();
      if (/^Android/.test(name)) await T.tap('#install-banner');
      assert.equal(await T.shown('#install'), true, name);
      assert.deepEqual(await T.js(WORDS), ['feeds-count: 0 frühere Stillzeiten sind noch da.'].slice(await T.txt('#feeds-count') ? 0 : 1), name);
      const icon = await T.js(`return [...document.querySelectorAll('.guide img')].map((i) => i.parentElement.textContent.trim());`);
      assert.ok(icon.every((x) => x === 'Tagebuch') && (icon.length || !browser), name + ': so heißt das Symbol auch in den Bildern: ' + icon);
    }
  } finally { await closeTab(T); }
});

test('Update: neue Fassung kommt vollständig, die offene Seite bleibt heil, Einträge bleiben', async () => {
  const appJs = path.join(site, 'app.js');
  const original = fs.readFileSync(appJs, 'utf8');
  const data = state([bottle('b1', '2026-12-19T14:05:00', 60)], [diaper('d1', '2026-12-19T14:40:00', 'N')]);
  const WORD = 'Seit der letzten Pre-Milch';
  const publish = (word) => {
    assert.ok(original.includes(`'${WORD}'`));
    fs.writeFileSync(appJs, original.split(`'${WORD}'`).join(`'${word}'`));
    return stamp(site).build;
  };
  try {
    await A.fresh('2026-12-19T15:00:00', data);
    const first = await waitSw(settled(1), 'Offline-Helfer wird nicht aktiv');
    const oldBuild = stamp(site, { check: true }).build;
    assert.deepEqual(first.caches, ['stillen-' + oldBuild]);

    // neue Fassung auf dem Server: anderer Text
    const newBuild = publish('Seit der letzten Flasche');
    assert.notEqual(newBuild, oldBuild);
    await askUpdate();
    const both = await waitSw(settled(2), 'neue Fassung wird nicht geladen');
    assert.deepEqual(both.caches, ['stillen-' + newBuild, 'stillen-' + oldBuild].sort(), 'beide Fassungen liegen vollständig bereit');
    assert.equal(await A.txt('#last-label'), WORD, 'die offene App bleibt, wie sie ist');
    assert.equal(await A.js(`return (await (await fetch('app.js')).text()).includes("'${WORD}'");`), true, 'und bekommt weiter ihre eigenen Dateien');
    await A.tap('#btn-diaper');
    await A.tap('#kind-S');
    assert.equal((await A.store()).diapers.length, 2, 'sie speichert weiter');

    // mit offenem Fenster wird nicht neu geladen, und ein bloßer Fokus-Wechsel lädt auch nicht neu
    await A.js(`window.dispatchEvent(new Event('focus'));`);
    await sleep(300);
    assert.equal(await A.txt('#last-label'), WORD);
    await A.tap('#btn-settings');
    await show();
    await sleep(300);
    assert.equal(await A.openDialog(), 'dlg-settings');
    assert.equal(await A.txt('#info-version'), 'Version ' + oldBuild);
    await A.tap('#set-close');

    // App kommt das nächste Mal nach vorn: einmal neu laden, dann läuft die neue Fassung
    await comeBack();
    assert.equal(await A.txt('#last-label'), 'Seit der letzten Flasche');
    assert.equal(await A.shown('#error-bar'), false);
    assert.equal((await A.all('.row')).length, 1, 'Einträge sind noch da');
    assert.deepEqual(await A.all('.dchip'), ['15:00 Stuhl', '14:40 nass']);
    await waitSw((x) => settled(1)(x) && x.caches[0] === 'stillen-' + newBuild, 'alter Offline-Speicher bleibt liegen');
    await A.tap('#btn-settings');
    assert.equal(await A.txt('#info-version'), 'Version ' + newBuild);
    await A.tap('#set-close');
    await show();
    await sleep(300);
    assert.equal(await A.txt('#last-label'), 'Seit der letzten Flasche', 'kein zweites Neuladen');
    assert.equal(await A.js('return !!window.__alt;'), false);

    // Kaputte Lieferung: eine Datei passt nicht zu den Prüfsummen → wird nicht übernommen
    const css = path.join(site, 'app.css');
    const third = publish('Seit dem letzten Fläschchen');
    const cssGood = fs.readFileSync(css, 'utf8');
    fs.writeFileSync(css, cssGood + '\n/* unterwegs verändert */\n');
    A.problems.length = 0;
    await askUpdate();
    await sleep(1500);
    const now = await swState();
    assert.equal(now.waiting, null, 'unvollständige Fassung wird nicht übernommen');
    assert.equal(now.installing, null);
    assert.deepEqual(now.caches, ['stillen-' + newBuild]);
    await A.reload();
    assert.equal(await A.txt('#last-label'), 'Seit der letzten Flasche', 'die bisherige Fassung läuft weiter');
    assert.equal(await A.shown('#error-bar'), false);
    A.problems.length = 0;
    // Lieferung repariert: jetzt klappt es
    fs.writeFileSync(css, cssGood);
    await askUpdate();
    await waitSw((x) => settled(2)(x) && x.caches.includes('stillen-' + third), 'reparierte Fassung wird nicht geladen');
    await A.reload();
    assert.equal(await A.txt('#last-label'), 'Seit dem letzten Fläschchen');
    assert.deepEqual([(await A.store()).bottles.length, (await A.store()).diapers.length], [1, 2]);
    await waitSw((x) => settled(1)(x) && x.caches[0] === 'stillen-' + third, 'Aufräumen klappt nicht');
  } finally {
    // Ausgangszustand für die folgenden Tests
    fs.writeFileSync(appJs, original);
    stamp(site);
    await wipeWorker().catch(() => {});
    await A.reload().catch(() => {});
    A.problems.length = 0;
  }
});

test('Halb geladene App startet nicht mit einer Mischung', async () => {
  const html = path.join(site, 'index.html');
  const original = fs.readFileSync(html, 'utf8');
  try {
    await wipeWorker();
    await A.fresh('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)]));
    const before = await A.raw();
    // Seite einer anderen Fassung als die Programmteile – ohne Offline-Helfer, der das sonst abfängt
    fs.writeFileSync(html, original.replace(/data-fassung="[^"]*"/, 'data-fassung="1.0.0-altaltalt"'));
    await A.js(`for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      for (const k of await caches.keys()) await caches.delete(k);
      window.__alt = true; location.reload();`);
    let msg = '';
    for (let i = 0; i < 60; i++) {
      await sleep(100);
      msg = await A.js(`const b = document.getElementById('error-bar'); return !window.__alt && document.readyState === 'complete' && b && !b.hidden ? b.textContent : '';`).catch(() => '');
      if (msg) break;
    }
    assert.match(msg, /nicht vollständig geladen/);
    assert.equal(await A.js(`return sessionStorage.getItem('stillen.neu-laden');`), '2', 'hat es zweimal mit Neuladen versucht');
    assert.equal(await A.raw(), before, 'der Speicher bleibt unberührt');
    assert.equal(await A.js(`return (await navigator.serviceWorker.getRegistrations()).length;`), 0, 'kein Offline-Helfer aus einer Mischung');
    A.problems.length = 0;
    // wieder passend: beim nächsten Öffnen der App versucht sie es von selbst noch einmal
    fs.writeFileSync(html, original);
    await A.js(`window.__alt = true; document.dispatchEvent(new Event('visibilitychange'));`);
    await sleep(120);
    await A.ready();
    assert.equal(await A.shown('#error-bar'), false);
    assert.equal((await A.all('.row')).length, 1);
    assert.equal(await A.js(`return sessionStorage.getItem('stillen.neu-laden');`), null);
  } finally {
    fs.writeFileSync(html, original);
  }
});

test('Programm kommt nicht an: nach ein paar Sekunden steht da, was zu tun ist', async () => {
  const file = path.join(site, 'app.js'), away = file + '.weg';
  try {
    await wipeWorker();
    await A.fresh('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)]));
    assert.equal(await A.shown('#load-note'), false, 'im Normalfall nie zu sehen');
    assert.equal(await A.js(`return getComputedStyle(document.getElementById('load-note')).display;`), 'none');
    const before = await A.raw();
    // app.js fehlt (kein Netz, Offline-Speicher weg)
    fs.renameSync(file, away);
    await A.js(`for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      for (const k of await caches.keys()) await caches.delete(k);
      window.__alt = true; location.reload();`);
    await sleep(1500);
    assert.equal(await A.js(`return (window.__alt ? 'alt' : document.readyState) + '|' + getComputedStyle(document.getElementById('load-note')).visibility;`), 'complete|hidden',
      'nicht sofort – sonst blitzte der Hinweis bei jedem Start auf');
    await sleep(3200);
    assert.equal(await A.shown('#load-note'), true, 'nach 4 Sekunden sichtbar');
    assert.equal(await A.txt('#load-note'), 'Die App lädt gerade nicht. Bitte das Internet prüfen und noch einmal öffnen. Die Einträge bleiben erhalten.');
    const box = await A.js(`const r = document.getElementById('load-note').getBoundingClientRect(); const a = document.querySelector('#load-note a');
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, href: a.href, linkH: a.getBoundingClientRect().height };`);
    assert.ok(box.top >= 0 && box.left >= 0 && box.right <= box.vw && box.bottom < 300, JSON.stringify(box));
    assert.equal(box.href, BASE);
    assert.equal(await A.raw(), before, 'der Speicher bleibt unberührt');
    A.problems.length = 0;
    // Netz wieder da: der Link lädt die App neu
    fs.renameSync(away, file);
    const link = await A.locate('#load-note a');
    await A.js('window.__alt = true;');
    await A.rawTap(link.x, link.y);
    await sleep(150);
    await A.ready();
    assert.equal(await A.shown('#load-note'), false);
    assert.equal((await A.all('.row')).length, 1);
  } finally {
    if (fs.existsSync(away)) fs.renameSync(away, file);
  }
});

test('Offline: App startet ohne Netz, auch nachdem der Offline-Speicher gelöscht wurde', async () => {
  await A.fresh('2026-12-19T15:00:00', state([bottle('b1', '2026-12-19T14:05:00', 60)]));
  const controlled = await A.js(`
    await navigator.serviceWorker.ready;
    for (let i = 0; i < 60 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
    return !!navigator.serviceWorker.controller;`);
  assert.equal(controlled, true);
  // eine andere App auf derselben Adresse löscht alle Offline-Speicher
  await A.js(`for (const k of await caches.keys()) await caches.delete(k);`);
  await A.reload();
  assert.equal((await A.all('.row')).length, 1);
  const refilled = await A.js(`
    for (let i = 0; i < 50; i++) {
      const keys = await caches.keys();
      if (keys.length) { const n = (await (await caches.open(keys[0])).keys()).map((r) => new URL(r.url).pathname.split('/').pop()); if (['index.html', 'app.css', 'logic.js', 'app.js'].every((f) => n.includes(f))) return true; }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;`);
  assert.equal(refilled, true, 'füllt sich beim nächsten Öffnen von selbst wieder');
  // Server weg
  server.kill();
  await sleep(300);
  await A.reload();
  assert.equal(await A.txt('#last-detail'), 'Heute 14:05 · 60 ml');
  await A.tap('#btn-bottle');
  await A.tap('#bottle-save');
  await A.tap('#btn-diaper');
  await A.tap('#kind-N');
  const s = await A.store();
  assert.deepEqual([s.bottles.length, s.diapers.length], [2, 1]);
  const styled = await A.js(`return getComputedStyle(document.querySelector('.main-btn')).borderRadius;`);
  assert.equal(styled, '18px', 'auch das Aussehen kommt aus dem Offline-Speicher');
  A.problems = A.problems.filter((p) => !/Failed to load resource|ERR_CONNECTION_REFUSED|sw\.js/.test(p));
});

/* ---------- Start ---------- */

async function waitFor(url, what) {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(url); if (r.ok) return; } catch (e) { /* noch nicht da */ }
    await sleep(100);
  }
  throw new Error(what + ' startet nicht');
}

// Verteilt die Tests so, dass alle Teile etwa gleich lange brauchen. Grobe Dauer in Sekunden, wo sie über 10 liegt:
const DAUER = {
  'Doppeltipps': 50, 'Familie: zwei': 38, 'Lesbarkeit': 36, 'Tipp neben': 30, 'Darstellung': 28, 'Familie: Speicher voll': 27, 'Familie: Eintrag inzwischen woanders geändert': 27,
  'Familie: nicht': 24, 'Pre-Milch': 22, 'Familie: Eintrag': 21, 'iPhone: Überschriften': 20, 'Familie: neue': 19, 'Familie: Namen': 19, 'Wickeln: notieren': 17, 'Familie: Ein Handy': 17,
  'Familie: vorhandene': 16, 'Familie: ohne': 15, 'Familie: Im Browser': 14, 'Umstieg von 1.3.9': 14, 'Handy quer': 12, 'Auswertung: Tag': 11, 'Auswertung in': 11, 'Update': 10,
  'Beschädigter': 9, '„Ältere': 9, 'Zwei Fenster': 9, 'Kurz': 8, 'Umstieg': 8, 'Daten der Fassung': 8, 'Familie': 8, 'Auswertung': 6, 'Sekunden': 7, 'Große': 7, 'iPhone': 7
};
function teil(list) {
  const cost = (t) => { const k = Object.keys(DAUER).find((n) => t.name.startsWith(n)); return k ? DAUER[k] : 4; };
  const parts = Array.from({ length: TEIL[1] }, () => ({ sum: 0, set: new Set() }));
  for (const t of [...list].sort((x, y) => cost(y) - cost(x) || (x.name < y.name ? -1 : 1))) {
    const p = parts.reduce((m, q) => (q.sum < m.sum ? q : m));
    p.sum += cost(t);
    p.set.add(t);
  }
  return list.filter((t) => parts[TEIL[0] - 1].set.has(t));
}

async function main() {
  if (!fs.existsSync(CHROME)) {
    console.error('Google Chrome fehlt – ohne ihn lässt sich die App nicht prüfen.');
    process.exit(1);
  }
  // Läuft auf einem Anschluss schon etwas (zum Beispiel ein anderer Testlauf), spräche der Test mit dem falschen Programm
  for (const port of [WEB_PORT, CDP_PORT, API_PORT]) {
    const used = await new Promise((r) => { const c = net.connect(port, '127.0.0.1', () => { c.destroy(); r(true); }).on('error', () => r(false)); });
    if (used) { console.error(`Anschluss ${port} ist schon belegt – so lässt sich nichts prüfen.`); process.exit(1); }
  }
  site = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-seite-'));
  fs.cpSync(path.join(ROOT, 'docs'), site, { recursive: true });
  useTestApi(site);
  apiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-familie-'));
  startApi();
  server = spawn(process.execPath, [path.join(HERE, 'server.mjs'), site, String(WEB_PORT), '/stillen/'], { stdio: 'ignore' });
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--window-size=375,812', 'about:blank'], { stdio: 'ignore' });
  let failed = 0, ran = 0;
  try {
    await waitFor(BASE, 'Testserver');
    await waitFor(API + '/gesund', 'Familien-Server');
    await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`, 'Chrome');
    A = await Tab.open();
    await A.goto(BASE);
    for (const t of teil(tests)) {
      if (FILTER.length && !FILTER.some((f) => t.name.toLowerCase().includes(f.toLowerCase()))) continue;
      ran++;
      const started = Date.now();
      A.problems.length = 0;
      try {
        await t.fn();
        assert.deepEqual(A.problems, [], 'Fehler in der Seite');
        console.log(`ok    ${t.name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
      } catch (e) {
        failed++;
        const shot = await A.shot(t.name);
        const where = String(e.stack || '').split('\n').filter((l) => l.includes('test-e2e.mjs')).map((l) => l.trim().replace(/^.*test-e2e\.mjs:(\d+):\d+\)?$/, 'Zeile $1')).slice(0, 2).join(', ');
        console.log(`FEHLER ${t.name}\n      ${String(e.message).split('\n').join('\n      ')}\n      ${where}\n      Bild: ${shot}`);
        // sauberer Zustand für den nächsten Test
        await A.js(`document.querySelectorAll('dialog[open]').forEach((d) => d.close());`).catch(() => {});
        await A.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
        await A.send('Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => {});
        await A.viewport(375, 812).catch(() => {});
        await sleep(600);
      }
    }
  } finally {
    try { chrome.kill(); } catch (e) { /* schon zu */ }
    try { server.kill(); } catch (e) { /* schon zu */ }
    try { api.kill(); } catch (e) { /* schon zu */ }
    await sleep(300);
    try { fs.rmSync(apiDir, { recursive: true, force: true }); } catch (e) { /* egal */ }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* egal */ }
    try { fs.rmSync(site, { recursive: true, force: true }); } catch (e) { /* egal */ }
  }
  console.log(`${ran - failed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  try { chrome && chrome.kill(); } catch (x) { /* egal */ }
  try { server && server.kill(); } catch (x) { /* egal */ }
  try { api && api.kill(); } catch (x) { /* egal */ }
  process.exit(1);
});
