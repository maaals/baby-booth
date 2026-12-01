// Generates every app icon from one geometry definition, with no dependencies:
//   public/icons/icon.svg, icon-192.png, icon-512.png, icon-maskable-512.png,
//   public/icons/apple-touch-icon.png and public/favicon.ico
// and the plain dark iOS launch screens in public/splash/.
// Run with: npm run icons
//
// The mark is a crescent moon holding a three-column LED level meter.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const ICONS_DIR = join(PUBLIC_DIR, 'icons');
const SPLASH_DIR = join(PUBLIC_DIR, 'splash');

/** Same colour as the page background and the manifest's background_color. */
const SPLASH_COLOR = '#0a0a0c';

/**
 * iPhone screens that get a launch image: [width, height] in points and the pixel ratio.
 * Portrait only. Each one needs its <link rel="apple-touch-startup-image"> in index.html,
 * with a media query that matches these numbers exactly (iOS ignores the image otherwise).
 */
const SPLASH_SCREENS = [
  [375, 667, 2],
  [414, 736, 3],
  [375, 812, 3],
  [414, 896, 2],
  [414, 896, 3],
  [360, 780, 3],
  [390, 844, 3],
  [428, 926, 3],
  [393, 852, 3],
  [430, 932, 3],
  [402, 874, 3],
  [440, 956, 3],
  [420, 912, 3],
];

/** Everything is designed on a 512 × 512 canvas. */
const CANVAS = 512;

const ACCENT = '#ffb020';
const PANEL_TOP = '#1b1b21';
const PANEL_BOTTOM = '#0a0a0c';

/* ───────────────────────────── Geometry ───────────────────────────── */

/**
 * Glyph in its own coordinates (origin = centre of the moon's outer circle),
 * then scaled by `scale` and centred on the canvas.
 *
 * @param {{ scale: number, segmented: boolean }} options
 */
function buildGlyph({ scale, segmented }) {
  const c = CANVAS / 2;
  const at = (x, y) => [c + x * scale, c + y * scale];

  const [moonX, moonY] = at(0, 0);
  const [cutX, cutY] = at(68, -42);
  const moon = { cx: moonX, cy: moonY, r: 166 * scale };
  const cut = { cx: cutX, cy: cutY, r: 140 * scale };

  // Meter columns live inside the cut-out, bottoms aligned on one baseline.
  const columnWidth = 40;
  const columnGap = 20;
  const segmentHeight = 22;
  const segmentGap = 10;
  const baseline = 42;
  const firstColumnX = -12;
  const litSegments = [3, 6, 4];

  /** @type {{ x: number, y: number, w: number, h: number, r: number }[]} */
  const bars = [];
  litSegments.forEach((count, column) => {
    const x = firstColumnX + column * (columnWidth + columnGap);
    if (segmented) {
      for (let i = 0; i < count; i++) {
        const y = baseline - segmentHeight - i * (segmentHeight + segmentGap);
        const [px, py] = at(x, y);
        bars.push({ x: px, y: py, w: columnWidth * scale, h: segmentHeight * scale, r: 6 * scale });
      }
    } else {
      const height = count * (segmentHeight + segmentGap) - segmentGap;
      const [px, py] = at(x, baseline - height);
      bars.push({ x: px, y: py, w: columnWidth * scale, h: height * scale, r: 8 * scale });
    }
  });

  return { moon, cut, bars };
}

/**
 * @typedef {{ scale: number, segmented: boolean, panelRadius: number | null }} Variant
 * panelRadius: corner radius of the dark panel, or null for a full-bleed opaque square.
 */

/** Rounded panel with transparent corners: desktop / "any" purpose icons. */
const VARIANT_ANY = { scale: 1.06, segmented: true, panelRadius: 116 };
/** Full bleed; the glyph stays inside the central 80 % safe circle (radius 204). */
const VARIANT_MASKABLE = { scale: 1.04, segmented: true, panelRadius: null };
/** iOS rounds the corners itself and must not get transparency. */
const VARIANT_APPLE = { scale: 1.1, segmented: true, panelRadius: null };
/** Tiny sizes: solid bars instead of LED segments, glyph as large as possible. */
const VARIANT_TINY = { scale: 1.3, segmented: false, panelRadius: 96 };

/* ───────────────────────────── Rasteriser ───────────────────────────── */

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const srgbToLinear = (v) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const linearToSrgb = (l) => {
  const s = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, s)) * 255);
};

const inCircle = (x, y, { cx, cy, r }) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

function inRoundRect(px, py, { x, y, w, h, r }) {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  const dx = Math.max(x + r - px, px - (x + w - r), 0);
  const dy = Math.max(y + r - py, py - (y + h - r), 0);
  return dx * dx + dy * dy <= r * r;
}

/**
 * Renders a variant at `size` px. Each pixel averages SS × SS samples in linear
 * light (gamma-correct edges), with premultiplied alpha for the panel corners.
 *
 * @param {number} size
 * @param {Variant} variant
 * @returns {{ size: number, rgba: Uint8Array, opaque: boolean }}
 */
function render(size, variant) {
  const SS = size >= 256 ? 4 : 8;
  const glyph = buildGlyph(variant);
  const panel =
    variant.panelRadius === null
      ? null
      : { x: 0, y: 0, w: CANVAS, h: CANVAS, r: variant.panelRadius };

  const accent = hexToRgb(ACCENT).map(srgbToLinear);
  const top = hexToRgb(PANEL_TOP).map(srgbToLinear);
  const bottom = hexToRgb(PANEL_BOTTOM).map(srgbToLinear);

  const rgba = new Uint8Array(size * size * 4);
  const unit = CANVAS / size;
  const samples = SS * SS;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        const y = (py + (sy + 0.5) / SS) * unit;
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) * unit;
          if (panel && !inRoundRect(x, y, panel)) continue;
          const lit =
            (inCircle(x, y, glyph.moon) && !inCircle(x, y, glyph.cut)) ||
            glyph.bars.some((bar) => inRoundRect(x, y, bar));
          if (lit) {
            r += accent[0];
            g += accent[1];
            b += accent[2];
          } else {
            const t = y / CANVAS;
            r += top[0] + (bottom[0] - top[0]) * t;
            g += top[1] + (bottom[1] - top[1]) * t;
            b += top[2] + (bottom[2] - top[2]) * t;
          }
          a += 1;
        }
      }
      const o = (py * size + px) * 4;
      if (a > 0) {
        rgba[o] = linearToSrgb(r / a);
        rgba[o + 1] = linearToSrgb(g / a);
        rgba[o + 2] = linearToSrgb(b / a);
      }
      rgba[o + 3] = Math.round((a / samples) * 255);
    }
  }
  return { size, rgba, opaque: panel === null };
}

/* ───────────────────────────── PNG / ICO encoders ───────────────────────────── */

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Opaque images are written as RGB (colour type 2) so they carry no alpha channel at all. */
function encodePng({ size, rgba, opaque }) {
  const channels = opaque ? 3 : 4;
  const stride = size * channels + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4;
      const dst = y * stride + 1 + x * channels;
      raw[dst] = rgba[src];
      raw[dst + 1] = rgba[src + 1];
      raw[dst + 2] = rgba[src + 2];
      if (!opaque) raw[dst + 3] = rgba[src + 3];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = opaque ? 2 : 6; // colour type
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A single flat colour as a 1-bit indexed PNG (a palette of one entry): a full-screen
 * launch image in a few hundred bytes.
 */
function encodeSolidPng(width, height, hex) {
  const stride = Math.ceil(width / 8) + 1; // filter byte + 1 bit per pixel, all zero
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1; // bit depth
  header[9] = 3; // colour type: indexed
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from(hexToRgb(hex))),
    chunk('IDAT', deflateSync(Buffer.alloc(stride * height), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** ICO container holding PNG-encoded images. */
function encodeIco(images) {
  const pngs = images.map(encodePng);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map((image, i) => {
    const entry = Buffer.alloc(16);
    entry[0] = image.size % 256;
    entry[1] = image.size % 256;
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(pngs[i].length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += pngs[i].length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...pngs]);
}

/* ───────────────────────────── SVG ───────────────────────────── */

function buildSvg(variant) {
  const n = (value) => String(Math.round(value * 100) / 100);
  const { moon, cut, bars } = buildGlyph(variant);
  const rects = bars
    .map((b) => `    <rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w)}" height="${n(b.h)}" rx="${n(b.r)}"/>`)
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <title>Baby Booth</title>
  <defs>
    <linearGradient id="panel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${PANEL_TOP}"/>
      <stop offset="1" stop-color="${PANEL_BOTTOM}"/>
    </linearGradient>
    <mask id="crescent">
      <rect width="${CANVAS}" height="${CANVAS}" fill="#fff"/>
      <circle cx="${n(cut.cx)}" cy="${n(cut.cy)}" r="${n(cut.r)}" fill="#000"/>
    </mask>
  </defs>
  <rect width="${CANVAS}" height="${CANVAS}" rx="${n(variant.panelRadius ?? 0)}" fill="url(#panel)"/>
  <g fill="${ACCENT}">
    <circle cx="${n(moon.cx)}" cy="${n(moon.cy)}" r="${n(moon.r)}" mask="url(#crescent)"/>
${rects}
  </g>
</svg>
`;
}

/* ───────────────────────────── Output ───────────────────────────── */

mkdirSync(ICONS_DIR, { recursive: true });
mkdirSync(SPLASH_DIR, { recursive: true });

const outputs = [
  [join(ICONS_DIR, 'icon.svg'), buildSvg(VARIANT_ANY)],
  [join(ICONS_DIR, 'icon-192.png'), encodePng(render(192, VARIANT_ANY))],
  [join(ICONS_DIR, 'icon-512.png'), encodePng(render(512, VARIANT_ANY))],
  [join(ICONS_DIR, 'icon-maskable-512.png'), encodePng(render(512, VARIANT_MASKABLE))],
  [join(ICONS_DIR, 'apple-touch-icon.png'), encodePng(render(180, VARIANT_APPLE))],
  [
    join(PUBLIC_DIR, 'favicon.ico'),
    encodeIco([16, 32, 48].map((size) => render(size, VARIANT_TINY))),
  ],
  ...SPLASH_SCREENS.map(([width, height, ratio]) => [
    join(SPLASH_DIR, `splash-${width * ratio}x${height * ratio}.png`),
    encodeSolidPng(width * ratio, height * ratio, SPLASH_COLOR),
  ]),
];

for (const [file, data] of outputs) {
  writeFileSync(file, data);
  console.log(`${file.slice(ROOT.length + 1).replaceAll('\\', '/')}  ${data.length} bytes`);
}
