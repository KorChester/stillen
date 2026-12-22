// Stempelt die Fassung in alle App-Dateien und schreibt die Prüfsummen in sw.js.
//  - Fassung = Versionsnummer aus app.js + Kurz-Prüfsumme über den Inhalt aller Dateien.
//  - Alle Seiten, Aussehen- und Programmdateien tragen dieselbe Fassung. App und Auswertung starten nur,
//    wenn ihre Teile zusammenpassen (sonst laden sie neu).
//  - sw.js kennt von jeder Datei die Prüfsumme und übernimmt eine neue Fassung nur vollständig.
// Aufruf: node werkzeuge/version.mjs docs            (stempeln)
//         node werkzeuge/version.mjs docs --pruefen  (nur prüfen, ob schon gestempelt ist)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(process.argv[2] || 'docs');
const checkOnly = process.argv.includes('--pruefen');

// Stelle in jeder Datei, an der die Fassung steht
const STAMPS = {
  'index.html': /(<html lang="de" data-fassung=")[^"]*(")/,
  'app.css': /(--fassung: ")[^"]*(";)/,
  'logic.js': /(var BUILD = ')[^']*(';)/,
  'app.js': /(var BUILD = ')[^']*(';)/,
  'abgleich.js': /(var BUILD = ')[^']*(';)/,
  'qr.js': /(var BUILD = ')[^']*(';)/,
  'anleitung.js': /(var BUILD = ')[^']*(';)/,
  'mitmachen.html': /(<html lang="de" data-fassung=")[^"]*(")/,
  'auswertung.html': /(<html lang="de" data-fassung=")[^"]*(")/,
  'auswertung.css': /(--fassung-auswertung: ")[^"]*(";)/,
  'auswertung.js': /(var BUILD = ')[^']*(';)/
};
const SW_VERSION = /(var VERSION = ')[^']*(';)/;
const SW_FILES = /(var FILES = )\{[\s\S]*?\n\};/;

// mitmachen.html (Ziel der Einladung) ist die App selbst, nur ohne Manifest: Dann merkt sich das iPhone beim Anlegen
// des Symbols die ganze Adresse samt Code. Die Datei entsteht hier aus index.html und wird nie von Hand geändert.
const MANIFEST = /<link rel="manifest"[^>]*>\n/;
const invitePage = (index) => {
  if (!MANIFEST.test(index)) throw new Error('index.html: Zeile mit dem Manifest nicht gefunden');
  return index.replace(MANIFEST, '<!-- Automatisch aus index.html erzeugt (werkzeuge/version.mjs), mit Absicht ohne Manifest -->\n');
};

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

export function stamp(folder = dir, { check = false } = {}) {
  const at = (name) => path.join(folder, name);
  const derived = Buffer.from(invitePage(fs.readFileSync(at('index.html'), 'utf8')), 'utf8');
  const missing = !fs.existsSync(at('mitmachen.html'));
  if (missing && !check) fs.writeFileSync(at('mitmachen.html'), derived);
  const read = (n) => (n === 'mitmachen.html' ? derived : fs.readFileSync(at(n)));
  const names = fs.readdirSync(folder).filter((n) => !n.startsWith('.') && n !== 'sw.js' && fs.statSync(at(n)).isFile()).sort();
  for (const n of Object.keys(STAMPS)) if (!names.includes(n)) throw new Error('Datei fehlt: ' + n);

  // 1. Fassung berechnen – über den Inhalt ohne die Stempel, damit das Ergebnis stabil ist
  const content = {};
  const total = crypto.createHash('sha256');
  for (const n of names) {
    let data = read(n);
    if (STAMPS[n]) {
      const text = data.toString('utf8');
      if (!STAMPS[n].test(text)) throw new Error('Stelle für die Fassung fehlt in ' + n);
      content[n] = text;
      data = Buffer.from(text.replace(STAMPS[n], '$1@$2'), 'utf8');
    }
    total.update(n).update('\0').update(data).update('\0');
  }
  let sw = fs.readFileSync(at('sw.js'), 'utf8');
  if (!SW_VERSION.test(sw) || !SW_FILES.test(sw)) throw new Error('sw.js: VERSION oder FILES nicht gefunden');
  total.update(sw.replace(SW_VERSION, '$1@$2').replace(SW_FILES, '$1{};'));
  const base = /var VERSION = '([^']+)'/.exec(content['app.js']);
  if (!base) throw new Error("app.js: var VERSION = '…' fehlt");
  const build = `${base[1]}-${total.digest('hex').slice(0, 8)}`;

  // 2. Stempel setzen und Prüfsummen der fertigen Dateien sammeln
  const sums = {};
  const writes = [];
  for (const n of names) {
    let data = read(n);
    if (STAMPS[n]) {
      const next = content[n].replace(STAMPS[n], `$1${build}$2`);
      if (next !== fs.readFileSync(at(n), 'utf8')) writes.push([n, next]);
      data = Buffer.from(next, 'utf8');
    }
    sums['./' + n] = sha(data);
  }
  const block = '{\n' + Object.keys(sums).map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(sums[k])}`).join(',\n') + '\n};';
  const nextSw = sw.replace(SW_VERSION, `$1${build}$2`).replace(SW_FILES, `$1${block}`);
  if (nextSw !== sw) writes.push(['sw.js', nextSw]);

  if (check) return { build, upToDate: writes.length === 0, changed: writes.map((w) => w[0]) };
  for (const [n, text] of writes) fs.writeFileSync(at(n), text);
  return { build, upToDate: writes.length === 0, changed: writes.map((w) => w[0]) };
}

const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const r = stamp(dir, { check: checkOnly });
  if (checkOnly) {
    if (!r.upToDate) {
      console.error('Nicht gestempelt (' + r.changed.join(', ') + '). Bitte „node werkzeuge/version.mjs docs“ ausführen.');
      process.exit(1);
    }
    console.log('Fassung stimmt:', r.build);
  } else {
    console.log(r.upToDate ? 'Fassung unverändert:' : 'Neue Fassung:', r.build);
  }
}
