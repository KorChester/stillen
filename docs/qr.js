/* Stillen – zeichnet QR-Codes (ohne fremdes Paket, damit es auch ohne Netz geht).
   Nur was gebraucht wird: beliebiger Text bis 106 Zeichen, Fehlerkorrektur „M“ (verträgt etwa 15 % verdeckte Fläche). */
(function (root) {
  'use strict';

  var BUILD = '1.3.6-64fac88b';   // setzt werkzeuge/version.mjs

  // Größe → [Prüfzeichen je Block, Anzahl Blöcke, Datenzeichen je Block]
  var SIZES = [null, [10, 1, 16], [16, 1, 28], [26, 1, 44], [18, 2, 32], [24, 2, 43], [16, 4, 27]];

  var EXP = [], LOG = [];
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 285; }
    for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();
  function mul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }

  function remainder(data, count) {
    var gen = [1], i, j;
    for (i = 0; i < count; i++) {
      var next = gen.concat([0]);
      for (j = 0; j < gen.length; j++) next[j + 1] ^= mul(gen[j], EXP[i]);
      gen = next;
    }
    var rest = data.concat(new Array(count).fill(0));
    for (i = 0; i < data.length; i++) {
      var f = rest[i];
      if (f) for (j = 0; j < gen.length; j++) rest[i + j] ^= mul(gen[j], f);
    }
    return rest.slice(data.length);
  }

  function codewords(bytes, version) {
    var s = SIZES[version], ec = s[0], blocks = s[1], per = s[2], total = blocks * per;
    var bits = [];
    function push(value, n) { for (var i = n - 1; i >= 0; i--) bits.push((value >> i) & 1); }
    push(4, 4);
    push(bytes.length, 8);
    bytes.forEach(function (b) { push(b, 8); });
    push(0, Math.min(4, total * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (var pad = 236; data.length < total; pad ^= 236 ^ 17) data.push(pad);
    var parts = [], checks = [], out = [], b, k;
    for (b = 0; b < blocks; b++) { parts.push(data.slice(b * per, (b + 1) * per)); checks.push(remainder(parts[b], ec)); }
    for (k = 0; k < per; k++) for (b = 0; b < blocks; b++) out.push(parts[b][k]);
    for (k = 0; k < ec; k++) for (b = 0; b < blocks; b++) out.push(checks[b][k]);
    return out;
  }

  var MASKS = [
    function (r, c) { return (r + c) % 2 === 0; }, function (r) { return r % 2 === 0; }, function (r, c) { return c % 3 === 0; },
    function (r, c) { return (r + c) % 3 === 0; }, function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; },
    function (r, c) { return (r * c) % 2 + (r * c) % 3 === 0; }, function (r, c) { return ((r * c) % 2 + (r * c) % 3) % 2 === 0; },
    function (r, c) { return ((r + c) % 2 + (r * c) % 3) % 2 === 0; }
  ];

  function build(version, words, mask) {
    var n = 17 + 4 * version, m = [], fixed = [], r, c, i;
    for (r = 0; r < n; r++) { m.push(new Array(n).fill(0)); fixed.push(new Array(n).fill(false)); }
    function set(row, col, on) { if (row >= 0 && col >= 0 && row < n && col < n) { m[row][col] = on ? 1 : 0; fixed[row][col] = true; } }
    [[0, 0], [0, n - 7], [n - 7, 0]].forEach(function (p) {
      for (r = -1; r <= 7; r++) for (c = -1; c <= 7; c++) {
        var ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(p[0] + r, p[1] + c, ring !== 2 && ring !== 4);
      }
    });
    for (i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    if (version > 1) {
      var a = n - 7;
      for (r = -2; r <= 2; r++) for (c = -2; c <= 2; c++) set(a + r, a + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
    // Format: Fehlerkorrektur M = 00, dann die Maske, abgesichert mit 10 Prüfbits
    var fmt = mask << 10;
    for (i = 14; i >= 10; i--) if ((fmt >> i) & 1) fmt ^= 0x537 << (i - 10);
    fmt = ((mask << 10) | fmt) ^ 0x5412;
    for (i = 0; i < 15; i++) {
      var on = (fmt >> i) & 1;
      if (i < 6) set(i, 8, on); else if (i < 8) set(i + 1, 8, on); else set(n - 15 + i, 8, on);
      if (i < 8) set(8, n - 1 - i, on); else if (i < 9) set(8, 7, on); else set(8, 14 - i, on);
    }
    set(n - 8, 8, true);
    var k = 0, up = true;
    for (c = n - 1; c > 0; c -= 2) {
      if (c === 6) c--;
      for (i = 0; i < n; i++) {
        r = up ? n - 1 - i : i;
        for (var d = 0; d < 2; d++) {
          if (fixed[r][c - d]) continue;
          var bit = k < words.length * 8 ? (words[k >> 3] >> (7 - (k & 7))) & 1 : 0;
          k++;
          m[r][c - d] = bit ^ (MASKS[mask](r, c - d) ? 1 : 0);
        }
      }
      up = !up;
    }
    return m;
  }

  // Wie unruhig ist das Muster? (Regeln der Norm; die Maske mit der kleinsten Zahl gewinnt.)
  function penalty(m) {
    var n = m.length, p = 0, dark = 0, r, c;
    function line(get) {
      var run = 1, s = '';
      for (var i = 0; i < n; i++) {
        s += get(i);
        if (i && get(i) === get(i - 1)) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
      }
      for (i = 0; i + 11 <= n; i++) { var w = s.substr(i, 11); if (w === '10111010000' || w === '00001011101') p += 40; }
    }
    for (r = 0; r < n; r++) {
      line(function (i) { return m[r][i]; });
      line(function (i) { return m[i][r]; });
      for (c = 0; c < n; c++) {
        dark += m[r][c];
        if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) p += 3;
      }
    }
    return p + 10 * Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n));
  }

  function matrix(text) {
    var bytes = Array.from(new TextEncoder().encode(text));
    var version = 1;
    while (version < SIZES.length && bytes.length > SIZES[version][1] * SIZES[version][2] - 2) version++;
    if (version >= SIZES.length) throw new Error('Text zu lang für den QR-Code');
    var words = codewords(bytes, version), best = null, low = Infinity;
    for (var k = 0; k < 8; k++) {
      var m = build(version, words, k), p = penalty(m);
      if (p < low) { low = p; best = m; }
    }
    return best;
  }

  // Fertiges Bild als SVG-Element: dunkel auf hell, mit dem vorgeschriebenen Rand
  function svg(text, label) {
    var m = matrix(text), n = m.length, d = '', NS = 'http://www.w3.org/2000/svg';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) {
      if (!m[r][c]) continue;
      var w = 1;
      while (c + w < n && m[r][c + w]) w++;
      d += 'M' + (c + 4) + ' ' + (r + 4) + 'h' + w + 'v1h-' + w + 'z';
      c += w;
    }
    var el = document.createElementNS(NS, 'svg');
    el.setAttribute('viewBox', '0 0 ' + (n + 8) + ' ' + (n + 8));
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', label || 'QR-Code');
    el.setAttribute('shape-rendering', 'crispEdges');
    var bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', '#ffffff');
    bg.setAttribute('stroke', 'none');   // sonst erbt der Code die Linien der Symbole aus app.css und wird unlesbar
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d); path.setAttribute('fill', '#1b1412');
    path.setAttribute('stroke', 'none');
    el.appendChild(bg);
    el.appendChild(path);
    return el;
  }

  var api = { BUILD: BUILD, matrix: matrix, svg: svg };
  root.StillenQR = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
