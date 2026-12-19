// Zeichnet die App-Symbole (Tropfen auf Terrakotta) als PNG – ohne Zusatzprogramme.
// Aufruf: node werkzeuge/symbole.mjs docs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const out = path.resolve(process.argv[2] || 'docs');
const BG = [0xb8, 0x56, 0x40];
const FG = [0xff, 0xf6, 0xf0];

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // Bit je Kanal
  ihdr[9] = 2; // RGB, ohne Transparenz (iOS mag keine)
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    rgb.copy(raw, y * (size * 3 + 1) + 1, y * size * 3, (y + 1) * size * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// Tropfen in Einheitskoordinaten: Spitze oben, runder Bauch unten
const T = [0.5, 0.19], C = [0.5, 0.6], R = 0.215;
const AX = C[0] - T[0], AY = C[1] - T[1], D = Math.hypot(AX, AY);
const UX = AX / D, UY = AY / D;
const TL = Math.sqrt(D * D - R * R);
const TAN = R / TL;
const ALONG_MAX = TL * (TL / D);

function inDrop(x, y) {
  const dx = x - C[0], dy = y - C[1];
  if (dx * dx + dy * dy <= R * R) return true;
  const vx = x - T[0], vy = y - T[1];
  const along = vx * UX + vy * UY;
  if (along <= 0 || along > ALONG_MAX) return false;
  return Math.abs(vx * UY - vy * UX) <= along * TAN;
}

// kleiner Glanz links im Bauch
function inShine(x, y) {
  const a = (x - 0.418) / 0.04, b = (y - 0.585) / 0.085;
  return a * a + b * b <= 1;
}

function render(size, scale) {
  const N = 5;
  const buf = Buffer.alloc(size * size * 3);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let drop = 0, shine = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const u = (px + (sx + 0.5) / N) / size, v = (py + (sy + 0.5) / N) / size;
          const x = 0.5 + (u - 0.5) / scale, y = 0.5 + (v - 0.5) / scale;
          if (inDrop(x, y)) {
            drop++;
            if (inShine(x, y)) shine++;
          }
        }
      }
      const cov = drop / (N * N), sh = (shine / (N * N)) * 0.22;
      const i = (py * size + px) * 3;
      for (let k = 0; k < 3; k++) {
        const fg = FG[k] * (1 - sh) + BG[k] * sh;
        buf[i + k] = Math.round(BG[k] * (1 - cov) + fg * cov);
      }
    }
  }
  return png(size, buf);
}

fs.mkdirSync(out, { recursive: true });
const jobs = [
  ['icon-180.png', 180, 1],
  ['icon-192.png', 192, 1],
  ['icon-512.png', 512, 1],
  ['icon-maskable-512.png', 512, 0.82]
];
for (const [name, size, scale] of jobs) {
  fs.writeFileSync(path.join(out, name), render(size, scale));
  console.log('geschrieben', name);
}
