// Prüft, ob die Adresse genau die Dateien ausliefert, deren Prüfsummen in docs/sw.js stehen.
// Nur dann übernimmt die App auf dem iPhone die neue Fassung.
// Aufruf: node werkzeuge/lieferung-pruefen.mjs https://korchester.github.io/stillen docs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const base = (process.argv[2] || '').replace(/\/$/, '');
const dir = path.resolve(process.argv[3] || 'docs');
const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
const block = /var FILES = (\{[\s\S]*?\n\});/.exec(sw);
if (!base || !block) { console.error('Adresse oder FILES fehlt'); process.exit(2); }
const files = JSON.parse(block[1]);
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

let bad = 0;
const liveSw = await fetch(`${base}/sw.js?t=${Date.now()}`, { cache: 'no-store' }).then((r) => r.text());
if (liveSw !== sw) { console.error('sw.js online weicht ab'); bad++; }
for (const [name, sum] of Object.entries(files)) {
  const res = await fetch(`${base}/${name.replace(/^\.\//, '')}?t=${Date.now()}`, { cache: 'no-store' });
  const data = Buffer.from(await res.arrayBuffer());
  if (!res.ok || sha(data) !== sum) { console.error(`passt nicht: ${name} (${res.status})`); bad++; }
}
if (bad) process.exit(1);
console.log(`${Object.keys(files).length} Dateien stimmen mit den Prüfsummen überein.`);
