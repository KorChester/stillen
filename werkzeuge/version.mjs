// Schreibt eine neue Versionsnummer in sw.js, sobald sich eine App-Datei ändert.
// Nur so holt sich die App auf dem iPhone die neue Fassung.
// Aufruf: node werkzeuge/version.mjs docs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = path.resolve(process.argv[2] || 'docs');
const swPath = path.join(dir, 'sw.js');
let sw = fs.readFileSync(swPath, 'utf8');
const list = /var FILES = \[([\s\S]*?)\];/.exec(sw);
if (!list) throw new Error('FILES-Liste in sw.js nicht gefunden');
const files = [...list[1].matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
const hash = crypto.createHash('sha256');
for (const f of files) hash.update(f).update(fs.readFileSync(path.join(dir, f)));
const appJs = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
const base = /var VERSION = '([^']+)'/.exec(appJs)[1];
const version = `${base}-${hash.digest('hex').slice(0, 8)}`;
const next = sw.replace(/var VERSION = '[^']*';/, `var VERSION = '${version}';`);
if (next === sw) {
  console.log('Version unverändert:', version);
} else {
  fs.writeFileSync(swPath, next);
  console.log('Neue Version:', version);
}
