// Kleiner Testserver für die App-Dateien. Wohin die Seite Verbindungen aufbauen darf, steht in den Seiten selbst.
// Aufruf: node werkzeuge/server.mjs docs 3021
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'docs');
const port = Number(process.argv[3] || 3021);
const prefix = process.argv[4] || '/'; // z. B. /stillen/ wie bei GitHub Pages
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json'
};
const HEADERS = {
  'Cache-Control': 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; connect-src 'self' http: https:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; object-src 'none'"
};

http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (prefix !== '/') {
    if (p === prefix.slice(0, -1) || p === '/') { res.writeHead(302, { Location: prefix }); return res.end(); }
    if (!p.startsWith(prefix)) { res.writeHead(404, HEADERS); return res.end('Nicht gefunden'); }
    p = '/' + p.slice(prefix.length);
  }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(root, p);
  if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Nicht gefunden'); }
    res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(port, '127.0.0.1', () => console.log(`Stillen läuft auf http://localhost:${port}${prefix}`));
