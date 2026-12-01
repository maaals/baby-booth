// Generates a QR code (PNG + SVG) for the deployed app, with no dependencies.
// Usage: node scripts/gen-qr.mjs https://your-address/   (or: npm run qr -- https://your-address/)
// Byte mode, error correction level Q (~25 % recoverable), QR versions 1 to 6 (up to 74 bytes).
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const text = process.argv[2];
const outBase = process.argv[3] ?? 'baby-booth-qr';
if (!text) {
  console.error('Uso: node scripts/gen-qr.mjs https://tu-direccion/ [nombre-de-salida]');
  process.exit(1);
}

// Per-version tables for level Q (index = version).
const ECC_PER_BLOCK = [0, 13, 22, 18, 26, 18, 24];
const NUM_BLOCKS = [0, 1, 1, 2, 2, 4, 4];
const ALIGN_POS = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];
const FORMAT_BITS_Q = 3;

function rawDataModules(ver) {
  let n = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    n -= (25 * numAlign - 10) * numAlign - 55;
  }
  return n;
}
const totalCodewords = (ver) => Math.floor(rawDataModules(ver) / 8);
const dataCodewords = (ver) => totalCodewords(ver) - ECC_PER_BLOCK[ver] * NUM_BLOCKS[ver];

// ── Reed-Solomon over GF(256), polynomial 0x11D ─────────────────────────────
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}
function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 2);
  }
  return result;
}
function rsRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift();
    result.push(0);
    divisor.forEach((coef, i) => { result[i] ^= gfMul(coef, factor); });
  }
  return result;
}

// ── Data encoding ───────────────────────────────────────────────────────────
function encodeData(bytes, ver) {
  const capacityBits = dataCodewords(ver) * 8;
  const bits = [];
  const push = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4); // byte mode
  push(bytes.length, 8); // character count (8 bits for versions 1-9)
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacityBits - bits.length)); // terminator
  push(0, (8 - (bits.length % 8)) % 8); // byte align
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) push(pad, 8);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  return out;
}

function addEccAndInterleave(data, ver) {
  const numBlocks = NUM_BLOCKS[ver];
  const eccLen = ECC_PER_BLOCK[ver];
  const total = totalCodewords(ver);
  const numShort = numBlocks - (total % numBlocks);
  const shortLen = Math.floor(total / numBlocks);
  const divisor = rsDivisor(eccLen);
  const blocks = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, divisor);
    if (i < numShort) dat.push(0); // placeholder so all blocks have equal length
    blocks.push(dat.concat(ecc));
  }
  const result = [];
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortLen - eccLen || j >= numShort) result.push(block[i]);
    });
  }
  return result;
}

// ── Matrix construction ─────────────────────────────────────────────────────
function buildMatrix(codewords, ver, mask) {
  const size = ver * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFn = (x, y, dark) => { modules[y][x] = dark; isFunction[y][x] = true; };

  for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx, y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) setFn(x, y, dist !== 2 && dist !== 4);
      }
    }
  }
  const pos = ALIGN_POS[ver];
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      const corner = (i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0);
      if (corner) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) setFn(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  // Format information (two copies) and the fixed dark module.
  const fdata = (FORMAT_BITS_Q << 3) | mask;
  let rem = fdata;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const fbits = ((fdata << 10) | rem) ^ 0x5412;
  const bit = (i) => ((fbits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i++) setFn(8, i, bit(i));
  setFn(8, 7, bit(6));
  setFn(8, 8, bit(7));
  setFn(7, 8, bit(8));
  for (let i = 9; i < 15; i++) setFn(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, bit(i));
  setFn(8, size - 8, true);

  // Codewords in the zigzag pattern, then the mask.
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x] && i < codewords.length * 8) {
          modules[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          i++;
        }
      }
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunction[y][x] && maskAt(mask, x, y)) modules[y][x] = !modules[y][x];
    }
  }
  return { modules, isFunction, size };
}

function maskAt(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function penalty({ modules, size }) {
  let score = 0;
  const lines = [];
  for (let y = 0; y < size; y++) lines.push(modules[y]);
  for (let x = 0; x < size; x++) lines.push(modules.map((row) => row[x]));
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) run++;
      else { if (run >= 5) score += run - 2; run = 1; }
    }
    const s = line.map((d) => (d ? '1' : '0')).join('');
    for (const pat of ['10111010000', '00001011101']) {
      for (let at = s.indexOf(pat); at !== -1; at = s.indexOf(pat, at + 1)) score += 40;
    }
  }
  let dark = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y][x]) dark++;
      if (x + 1 < size && y + 1 < size) {
        const c = modules[y][x];
        if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
      }
    }
  }
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

// ── Self-check: read the matrix back and decode it ──────────────────────────
function decodeMatrix({ modules, isFunction, size }, ver) {
  let fbits = 0;
  const coords = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  coords.forEach(([x, y], i) => { if (modules[y][x]) fbits |= 1 << i; });
  fbits ^= 0x5412;
  const mask = (fbits >>> 10) & 7;
  const level = fbits >>> 13;
  const bitsRead = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!isFunction[y][x]) bitsRead.push(modules[y][x] !== maskAt(mask, x, y) ? 1 : 0);
      }
    }
  }
  const total = totalCodewords(ver);
  const cw = [];
  for (let i = 0; i < total; i++) cw.push(bitsRead.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));
  const numBlocks = NUM_BLOCKS[ver], eccLen = ECC_PER_BLOCK[ver];
  const numShort = numBlocks - (total % numBlocks), shortLen = Math.floor(total / numBlocks);
  const blocks = Array.from({ length: numBlocks }, () => ({ data: [], ecc: [] }));
  let k = 0;
  for (let i = 0; i < shortLen - eccLen + 1; i++) {
    for (let j = 0; j < numBlocks; j++) {
      if (i === shortLen - eccLen && j < numShort) continue;
      blocks[j].data.push(cw[k++]);
    }
  }
  for (let i = 0; i < eccLen; i++) for (let j = 0; j < numBlocks; j++) blocks[j].ecc.push(cw[k++]);
  const divisor = rsDivisor(eccLen);
  const eccOk = blocks.every((b) => rsRemainder(b.data, divisor).every((v, i) => v === b.ecc[i]));
  const data = blocks.flatMap((b) => b.data);
  const dbits = data.flatMap((b) => Array.from({ length: 8 }, (_, i) => (b >>> (7 - i)) & 1));
  const num = (from, len) => dbits.slice(from, from + len).reduce((a, b) => (a << 1) | b, 0);
  const mode = num(0, 4), count = num(4, 8);
  const payload = Buffer.from(Array.from({ length: count }, (_, i) => num(12 + i * 8, 8))).toString('utf8');
  return { level, mask, eccOk, mode, payload };
}

// ── Output ──────────────────────────────────────────────────────────────────
function toPng({ modules, size }, scale, quiet) {
  const dim = (size + quiet * 2) * scale;
  const rowLen = Math.ceil(dim / 8);
  const raw = Buffer.alloc((rowLen + 1) * dim, 0xff);
  for (let py = 0; py < dim; py++) {
    raw[py * (rowLen + 1)] = 0; // filter: none
    const my = Math.floor(py / scale) - quiet;
    for (let px = 0; px < dim; px++) {
      const mx = Math.floor(px / scale) - quiet;
      if (mx >= 0 && mx < size && my >= 0 && my < size && modules[my][mx]) {
        raw[py * (rowLen + 1) + 1 + (px >> 3)] &= ~(0x80 >> (px & 7)); // 1-bit greyscale: 0 = black
      }
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(dim, 0); ihdr.writeUInt32BE(dim, 4);
  ihdr[8] = 1; ihdr[9] = 0; // bit depth 1, colour type 0 (greyscale)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function toSvg({ modules, size }, quiet) {
  const dim = size + quiet * 2;
  let path = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (modules[y][x]) path += `M${x + quiet},${y + quiet}h1v1h-1z`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges">` +
    `<rect width="${dim}" height="${dim}" fill="#fff"/><path d="${path}" fill="#000"/></svg>\n`;
}

const bytes = [...Buffer.from(text, 'utf8')];
let version = 0;
for (let v = 1; v <= 6; v++) {
  if (12 + bytes.length * 8 <= dataCodewords(v) * 8) { version = v; break; }
}
if (!version) {
  console.error(`La dirección es demasiado larga (${bytes.length} bytes; máximo 74).`);
  process.exit(1);
}

const codewords = addEccAndInterleave(encodeData(bytes, version), version);
let best = null;
for (let mask = 0; mask < 8; mask++) {
  const qr = buildMatrix(codewords, version, mask);
  const score = penalty(qr);
  if (!best || score < best.score) best = { qr, score, mask };
}

const check = decodeMatrix(best.qr, version);
if (check.payload !== text || !check.eccOk || check.level !== FORMAT_BITS_Q || check.mask !== best.mask || check.mode !== 4) {
  console.error('La comprobación interna del QR ha fallado:', check);
  process.exit(1);
}

writeFileSync(`${outBase}.png`, toPng(best.qr, 24, 4));
writeFileSync(`${outBase}.svg`, toSvg(best.qr, 4));
console.log(`QR versión ${version}-Q (${best.qr.size}×${best.qr.size} módulos, máscara ${best.mask}) para: ${text}`);
console.log(`Guardado en ${outBase}.png y ${outBase}.svg`);
