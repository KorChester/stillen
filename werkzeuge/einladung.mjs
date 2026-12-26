// Baut ein Blatt mit den beiden QR-Codes einer Familie (zum Zeigen, Verschicken oder Ausdrucken).
// Die Codes sind geheim: Das Blatt landet in vorschau/ und wird nie hochgeladen.
// Aufruf: node werkzeuge/einladung.mjs <Mitmach-Code> <Ansehen-Code> [Adresse]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const Q = createRequire(import.meta.url)(path.join(ROOT, 'docs', 'qr.js'));
const [join, view, address = 'https://stillen-mu.vercel.app/'] = process.argv.slice(2);
const OK = /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/;
if (!OK.test(join || '') || !OK.test(view || '')) { console.error('Aufruf: node werkzeuge/einladung.mjs XXXX-XXXX-XXXX-XXXX YYYY-YYYY-YYYY-YYYY'); process.exit(2); }

const svg = (text) => {
  const m = Q.matrix(text), n = m.length;
  let d = '';
  m.forEach((row, r) => row.forEach((on, c) => { if (on) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
  return `<svg viewBox="0 0 ${n + 8} ${n + 8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#1b1412"/></svg>`;
};
const card = (title, text, url, code) => `<section><h2>${title}</h2><p>${text}</p>${svg(url)}<b>${code}</b></section>`;
const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Baby-Tagebuch – QR-Codes für die Familie</title>
<style>
:root { color-scheme: light; }
body { margin: 0; padding: 36px 24px; background: #f6f1ed; color: #221b18; font: 17px/1.45 Inter, system-ui, -apple-system, sans-serif; }
main { max-width: 860px; margin: 0 auto; }
h1 { margin: 0 0 22px; font-size: 30px; letter-spacing: -0.01em; }
.two { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 18px; }
section { display: flex; flex-direction: column; align-items: center; padding: 26px 24px; border: 1px solid #e9e0da; border-radius: 22px; background: #fff; text-align: center; }
h2 { margin: 0 0 6px; font-size: 22px; }
p { margin: 0; color: #6f645e; }
svg { width: 260px; height: 260px; margin: 14px 0 8px; }
b { font-size: 18px; letter-spacing: 0.05em; }
.note { margin-top: 20px; font-size: 15px; }
@media print { body { padding: 0; background: #fff; } section { break-inside: avoid; } }
</style></head><body><main><h1>Unser Baby-Tagebuch</h1><div class="two">
${card('Mitmachen', 'Sehen und selbst eintragen: mit der Handy-Kamera scannen und der Anleitung folgen.', address + 'mitmachen.html#' + join, join)}
${card('Nur ansehen', 'Zeigt die Auswertung, ändert nichts: mit der Handy-Kamera scannen, fertig.', address + 'auswertung.html#' + view, view)}
</div><p class="note">Bitte nur in der Familie weitergeben: Wer den linken Code hat, kann alles sehen und ändern.</p></main></body></html>
`;
const dir = path.join(ROOT, 'vorschau');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'qr-codes-familie.html'), html, { mode: 0o600 });
console.log(path.join(dir, 'qr-codes-familie.html'));
