// Probiert eine veröffentlichte Adresse in einem echten (unsichtbaren) Chrome aus:
//  1. App laden, Fassung vergleichen, auf den Offline-Speicher warten, eine Windel notieren.
//  2. Chrome beenden und OHNE Netz neu starten: Die App muss trotzdem starten und die Windel noch zeigen.
// Die Probe läuft in einem eigenen Wegwerf-Profil – echte Einträge berührt sie nicht.
// Aufruf: node werkzeuge/online-pruefen.mjs https://korchester.github.io/stillen/ docs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.ONLINE_CDP_PORT || 9588);
const KEY = 'stillen.daten.v1';
const url = (process.argv[2] || '').replace(/\/?$/, '/');
const dir = path.resolve(process.argv[3] || 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!/^https?:\/\//.test(url)) { console.error('Adresse fehlt'); process.exit(2); }
if (!fs.existsSync(CHROME)) { console.error('Google Chrome fehlt – ohne ihn lässt sich die Adresse nicht prüfen.'); process.exit(1); }
const expected = (/var VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(dir, 'sw.js'), 'utf8')) || [])[1];
if (!expected) { console.error('Fassung in sw.js nicht gefunden'); process.exit(2); }

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stillen-online-'));

async function browser(extra = []) {
  const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--window-size=390,844', ...extra, 'about:blank'], { stdio: 'ignore' });
  const gone = new Promise((r) => proc.once('exit', r));
  let info = null;
  for (let i = 0; i < 100 && !info; i++) {
    await sleep(150);
    try { info = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json(); } catch (e) { info = null; }
  }
  if (!info) { proc.kill(); throw new Error('Chrome startet nicht'); }
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('keine Verbindung zu Chrome')), { once: true }); });
  let seq = 0;
  const waiting = new Map();
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(msg.error.message)); else w.resolve(msg.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  // Code aus dieser Datei in der Seite ausführen
  const js = async (body) => {
    const r = await send('Runtime.evaluate', { expression: `(async () => { ${body}\n})()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('In der Seite: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  };
  const until = async (what, body, tries = 120) => {
    let last = null;
    for (let i = 0; i < tries; i++) {
      last = await js(body).catch((e) => ({ fehler: e.message }));
      if (last && last.ok) return last;
      await sleep(250);
    }
    throw new Error(`${what} – zuletzt: ${JSON.stringify(last)}`);
  };
  const tap = async (id) => {
    const p = await js(`const el = document.getElementById(${JSON.stringify(id)}); if (!el) return null; const r = el.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;`);
    if (!p) throw new Error(`#${id} ist nicht zu sehen`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(120);
  };
  const close = async () => {
    await send('Browser.close').catch(() => {});
    await Promise.race([gone, sleep(5000)]);
    if (proc.exitCode === null) proc.kill();
    await sleep(200);
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  return { send, js, until, tap, close };
}

// Läuft die App (Programm gestartet, keine Fehlermeldung)?
const STARTED = `const d = document, g = (i) => d.getElementById(i);
  const started = d.readyState === 'complete' && !!g('btn-main') && (g('idle-label').textContent !== '' || !g('running').hidden);
  const note = g('load-note'), bar = g('error-bar');
  return { ok: started, fassung: d.documentElement.getAttribute('data-fassung'),
    hinweis: note ? !note.hidden : null, fehler: bar && !bar.hidden ? bar.textContent : '',
    wickeln: !!g('btn-diaper'), letzte: g('diaper-last') ? g('diaper-last').textContent : '' };`;

let step = 'Start';
let b = null;
try {
  // --- 1. mit Netz ---
  step = 'Seite laden';
  b = await browser();
  await b.send('Page.navigate', { url });
  let s = await b.until('App startet nicht', STARTED);
  if (s.fassung !== expected) throw new Error(`online ist Fassung ${s.fassung}, hier liegt ${expected}`);
  if (s.fehler) throw new Error('Fehlermeldung in der App: ' + s.fehler);
  if (s.hinweis) throw new Error('Hinweis „lädt gerade nicht“ ist zu sehen');

  step = 'Offline-Speicher';
  const cache = await b.until('Offline-Speicher wird nicht gefüllt', `
    const reg = await navigator.serviceWorker.getRegistration();
    const names = await caches.keys();
    const own = names.includes('stillen-${expected}') ? (await (await caches.open('stillen-${expected}')).keys()).length : 0;
    return { ok: !!(reg && reg.active) && !!navigator.serviceWorker.controller && own >= 9, aktiv: !!(reg && reg.active), speicher: names, dateien: own, bereich: reg ? reg.scope : null };`);
  if (cache.bereich !== url) throw new Error(`Offline-Helfer gilt für ${cache.bereich} statt ${url}`);

  step = 'Windel notieren';
  await b.tap('btn-diaper');
  await b.tap('kind-N');
  await sleep(300);
  const saved = await b.js(`const raw = localStorage.getItem(${JSON.stringify(KEY)}); const db = raw ? JSON.parse(raw) : null;
    return { windeln: db ? db.diapers.length : -1, stand: db ? db.v : null, meldung: document.getElementById('toast-text').textContent, fenster: !!document.querySelector('dialog[open]') };`);
  if (saved.windeln !== 1 || saved.meldung !== 'Windel notiert · nass' || saved.fenster) throw new Error('Windel wurde nicht gespeichert: ' + JSON.stringify(saved));
  await b.close();
  b = null;

  // --- 2. ohne Netz: kein Rechnername lässt sich mehr auflösen ---
  step = 'Neustart ohne Netz';
  b = await browser(['--host-resolver-rules=MAP * ~NOTFOUND']);
  await b.send('Page.navigate', { url });
  s = await b.until('App startet ohne Netz nicht', STARTED);
  if (s.fassung !== expected) throw new Error(`ohne Netz läuft Fassung ${s.fassung} statt ${expected}`);
  if (s.fehler || s.hinweis) throw new Error('Meldung beim Start ohne Netz: ' + (s.fehler || 'lädt gerade nicht'));
  if (!/nass/.test(s.letzte)) throw new Error('Die Windel von eben fehlt nach dem Neustart: „' + s.letzte + '“');
  const net = await b.js(`try { await fetch(${JSON.stringify(url)} + 'sw.js?probe=' + Date.now(), { cache: 'no-store' }); return 'erreichbar'; } catch (e) { return 'kein Netz'; }`);
  if (net !== 'kein Netz') throw new Error('Die Probe war nicht wirklich ohne Netz');
  await b.close();
  b = null;
  console.log(`Im Browser geprüft: ${url} läuft mit Fassung ${expected}, speichert und startet auch ohne Netz.`);
} catch (e) {
  console.error(`Probe im Browser fehlgeschlagen (${step}) für ${url}: ${e.message}`);
  process.exitCode = 1;
} finally {
  if (b) await b.close().catch(() => {});
  fs.rmSync(profile, { recursive: true, force: true });
}
