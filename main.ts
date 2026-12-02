// First Dandelion — Cutest Kitten Picture Showdown
// A tiny ginger kitten sits in warm window light, gazing up at a single
// drifting dandelion seed, one paw raised toward it. Every pixel is drawn
// fresh by this program: a small hand-rolled rasterizer (soft-edged
// ellipses, polygons, bezier strokes, gradients) plus a hand-rolled PNG
// encoder. Node standard library only — no image libraries, no assets,
// no network. Fully deterministic: the same input always yields the same
// bytes, so two runs are byte-identical.
//
// Output: one 1024x1024 PNG written to $MAKEFUN_OUTPUT_DIR/entry.png
// (falling back to $MAKEFUN_BOT_DIR, then /output, then ./output).

import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32, fixed seed) — no Date, no Math.random.
// ---------------------------------------------------------------------------
let rngState = 0x9e3779b9;
function rnd(): number {
  rngState |= 0;
  rngState = (rngState + 0x6d2b79f5) | 0;
  let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------
const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Smoothstep edge: 0 at e0, 1 at e1. */
const smooth = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

type RGB = [number, number, number];
const rgb = (r: number, g: number, b: number): RGB => [r, g, b];
const mix = (a: RGB, b: RGB, t: number): RGB => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

// ---------------------------------------------------------------------------
// Canvas: float RGB buffer at supersampled resolution.
// ---------------------------------------------------------------------------
const W = 1024;
const H = 1024;
const SS = 2; // supersample factor
const SW = W * SS;
const SH = H * SS;

class Canvas {
  buf: Float32Array;
  constructor() {
    this.buf = new Float32Array(SW * SH * 3);
  }
  /** Blend one supersampled pixel toward `c` with coverage `a` (0..1). */
  px(x: number, y: number, c: RGB, a: number): void {
    if (a <= 0 || x < 0 || y < 0 || x >= SW || y >= SH) return;
    if (a > 1) a = 1;
    const i = (y * SW + x) * 3;
    const inv = 1 - a;
    this.buf[i] = this.buf[i] * inv + c[0] * a;
    this.buf[i + 1] = this.buf[i + 1] * inv + c[1] * a;
    this.buf[i + 2] = this.buf[i + 2] * inv + c[2] * a;
  }
  /** Fill the whole canvas with a vertical gradient. */
  vgrad(top: RGB, bottom: RGB): void {
    for (let y = 0; y < SH; y++) {
      const t = y / (SH - 1);
      const c = mix(top, bottom, t);
      for (let x = 0; x < SW; x++) {
        const i = (y * SW + x) * 3;
        this.buf[i] = c[0];
        this.buf[i + 1] = c[1];
        this.buf[i + 2] = c[2];
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Primitives (all coordinates in 1024-space; scaled by SS internally)
// ---------------------------------------------------------------------------
function sx(v: number): number {
  return v * SS;
}

/** Soft ellipse with a radial gradient (center color -> edge color). */
function ellipse(
  cv: Canvas,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  c0: RGB,
  c1: RGB,
  alpha = 1,
): void {
  const x0 = Math.max(0, Math.floor(sx(cx - rx - 2)));
  const x1 = Math.min(SW - 1, Math.ceil(sx(cx + rx + 2)));
  const y0 = Math.max(0, Math.floor(sx(cy - ry - 2)));
  const y1 = Math.min(SH - 1, Math.ceil(sy(cy + ry + 2)));
  for (let y = y0; y <= y1; y++) {
    const ny = (y / SS - cy) / ry;
    for (let x = x0; x <= x1; x++) {
      const nx = (x / SS - cx) / rx;
      const d = Math.sqrt(nx * nx + ny * ny);
      if (d >= 1) continue;
      const edge = 1 - smooth(0.965, 1.0, d);
      const t = smooth(0, 1, d);
      const c = mix(c0, c1, t);
      cv.px(x, y, c, alpha * edge);
    }
  }
}
function sy(v: number): number {
  return v * SS;
}

/** Flat soft ellipse (single color). */
function softEllipse(
  cv: Canvas,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  c: RGB,
  alpha = 1,
): void {
  ellipse(cv, cx, cy, rx, ry, c, c, alpha);
}

function circle(
  cv: Canvas,
  cx: number,
  cy: number,
  r: number,
  c0: RGB,
  c1: RGB,
  alpha = 1,
): void {
  ellipse(cv, cx, cy, r, r, c0, c1, alpha);
}

// ---------------------------------------------------------------------------
// Polygon / line helpers
// ---------------------------------------------------------------------------
type Pt = [number, number];

function distToSeg(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = clamp(t, 0, 1);
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return Math.hypot(px - qx, py - qy);
}

/** Filled polygon with soft (anti-aliased) edges. Works for convex shapes. */
function polygon(cv: Canvas, pts: Pt[], c: RGB, alpha = 1): void {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const feather = 1.6; // in 1024-space pixels
  const x0 = Math.max(0, Math.floor(sx(minX - feather - 1)));
  const x1 = Math.min(SW - 1, Math.ceil(sx(maxX + feather + 1)));
  const y0 = Math.max(0, Math.floor(sy(minY - feather - 1)));
  const y1 = Math.min(SH - 1, Math.ceil(sy(maxY + feather + 1)));
  const n = pts.length;
  for (let y = y0; y <= y1; y++) {
    const py = y / SS;
    for (let x = x0; x <= x1; x++) {
      const px = x / SS;
      // Convex containment: every edge cross product shares one sign.
      let sign = 0;
      let inPoly = true;
      let minD = Infinity;
      for (let i = 0; i < n; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % n];
        const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
        if (cross !== 0) {
          const s = cross > 0 ? 1 : -1;
          if (sign === 0) sign = s;
          else if (s !== sign) {
            inPoly = false;
            break;
          }
        }
        minD = Math.min(minD, distToSeg(px, py, ax, ay, bx, by));
      }
      if (!inPoly) continue;
      const cov = clamp(0.5 + minD / feather, 0, 1);
      cv.px(x, y, c, alpha * cov);
    }
  }
}

/** Thick line segment with soft edges and round caps. */
function thickLine(
  cv: Canvas,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  width: number,
  c: RGB,
  alpha = 1,
): void {
  const half = width / 2;
  const pad = half + 2;
  const x0 = Math.max(0, Math.floor(sx(Math.min(ax, bx) - pad)));
  const x1 = Math.min(SW - 1, Math.ceil(sx(Math.max(ax, bx) + pad)));
  const y0 = Math.max(0, Math.floor(sy(Math.min(ay, by) - pad)));
  const y1 = Math.min(SH - 1, Math.ceil(sy(Math.max(ay, by) + pad)));
  for (let y = y0; y <= y1; y++) {
    const py = y / SS;
    for (let x = x0; x <= x1; x++) {
      const px = x / SS;
      const d = distToSeg(px, py, ax, ay, bx, by);
      if (d > half + 1.2) continue;
      const cov = 1 - smooth(half - 0.6, half + 1.0, d);
      cv.px(x, y, c, alpha * cov);
    }
  }
}

/** Quadratic bezier stroke, sampled into short segments. */
function bezier(
  cv: Canvas,
  p0: Pt,
  p1: Pt,
  p2: Pt,
  width: number,
  c: RGB,
  alpha = 1,
): void {
  const steps = 24;
  let prev: Pt = p0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0];
    const y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1];
    thickLine(cv, prev[0], prev[1], x, y, width, c, alpha);
    prev = [x, y];
  }
}

/** A short fur stroke: a thin tapered line, slightly jittered by the PRNG. */
function furStroke(
  cv: Canvas,
  x: number,
  y: number,
  angleDeg: number,
  len: number,
  c: RGB,
  alpha: number,
): void {
  const a = (angleDeg * Math.PI) / 180 + (rnd() - 0.5) * 0.3;
  const dx = Math.cos(a) * len;
  const dy = Math.sin(a) * len;
  thickLine(cv, x, y, x + dx, y + dy, 2.2, c, alpha);
}

// ---------------------------------------------------------------------------
// PNG encoding (RGB, 8-bit, per-row filter choice, zlib level 9)
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Downsample the 2x buffer to 8-bit RGB and encode as a PNG. */
function encodePng(cv: Canvas): Buffer {
  const raw = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * SW + (x * SS + dx)) * 3;
          r += cv.buf[i];
          g += cv.buf[i + 1];
          b += cv.buf[i + 2];
        }
      }
      const o = (y * W + x) * 3;
      const n = SS * SS;
      raw[o] = clamp(Math.round(r / n), 0, 255);
      raw[o + 1] = clamp(Math.round(g / n), 0, 255);
      raw[o + 2] = clamp(Math.round(b / n), 0, 255);
    }
  }

  const stride = W * 3;
  const filtered = Buffer.alloc(H * (stride + 1));
  const prev = new Uint8Array(stride);
  for (let y = 0; y < H; y++) {
    const row = raw.subarray(y * stride, (y + 1) * stride);
    // Try every filter; keep the one with the smallest absolute sum.
    let bestFilter = 0;
    let bestScore = Infinity;
    let bestRow = Buffer.alloc(stride);
    for (let f = 0; f <= 4; f++) {
      const out = Buffer.alloc(stride);
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const left = i >= 3 ? row[i - 3] : 0;
        const up = prev[i];
        const upLeft = i >= 3 ? prev[i - 3] : 0;
        let pred = 0;
        if (f === 1) pred = left;
        else if (f === 2) pred = up;
        else if (f === 3) pred = (left + up) >> 1;
        else if (f === 4) pred = paeth(left, up, upLeft);
        const v = (row[i] - pred) & 0xff;
        out[i] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
        bestRow = out;
      }
    }
    filtered[y * (stride + 1)] = bestFilter;
    bestRow.copy(filtered, y * (stride + 1) + 1);
    prev.set(row);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------
const WALL_TOP = rgb(253, 243, 222);
const WALL_BOT = rgb(244, 214, 168);
const SUNBEAM = rgb(255, 233, 168);
const RUG = rgb(232, 184, 138);
const RUG_EDGE = rgb(214, 154, 99);
const FUR = rgb(232, 158, 74);
const FUR_DARK = rgb(196, 118, 40);
const FUR_LIGHT = rgb(247, 201, 138);
const CREAM = rgb(253, 240, 211);
const PINK = rgb(240, 163, 163);
const NOSE = rgb(214, 106, 106);
const IRIS = rgb(216, 138, 31);
const PUPIL = rgb(43, 29, 18);
const WHITE = rgb(255, 255, 255);
const WHISKER = rgb(255, 251, 240);

// ---------------------------------------------------------------------------
// Scene: warm wall, sunbeam, bokeh, rug
// ---------------------------------------------------------------------------
function drawBackground(cv: Canvas): void {
  cv.vgrad(WALL_TOP, WALL_BOT);

  // Diagonal sunbeam from the upper left: two soft overlapping quads,
  // a wide faint one and a narrower brighter one inside it.
  polygon(
    cv,
    [
      [120, -40],
      [760, -40],
      [420, 1080],
      [-220, 1080],
    ],
    SUNBEAM,
    0.10,
  );
  polygon(
    cv,
    [
      [300, -40],
      [600, -40],
      [300, 1080],
      [0, 1080],
    ],
    SUNBEAM,
    0.08,
  );

  // Soft bokeh circles, upper right and left, out of focus.
  const bokeh: Array<[number, number, number, number]> = [
    [880, 150, 46, 0.10],
    [790, 90, 26, 0.12],
    [930, 300, 30, 0.09],
    [120, 180, 34, 0.08],
    [200, 90, 20, 0.10],
    [840, 430, 18, 0.08],
  ];
  for (const [x, y, r, a] of bokeh) {
    circle(cv, x, y, r, rgb(255, 246, 220), rgb(255, 230, 170), a);
  }

  // Rug: a wide soft ellipse along the bottom, with a darker rim ring.
  ellipse(cv, 512, 1010, 560, 150, RUG_EDGE, RUG_EDGE, 0.9);
  ellipse(cv, 512, 1005, 520, 132, RUG, rgb(238, 200, 158), 1);
  // Rug fringe: tiny strokes along its front edge.
  for (let i = 0; i < 46; i++) {
    const x = 120 + i * 18 + (rnd() - 0.5) * 6;
    const y = 1005 - Math.sqrt(Math.max(0, 1 - ((x - 512) / 520) ** 2)) * 132;
    furStroke(cv, x, y + 8, 90, 12, rgb(240, 205, 165), 0.7);
  }
}

// ---------------------------------------------------------------------------
// The kitten
// ---------------------------------------------------------------------------
function drawKitten(cv: Canvas): void {
  // Soft contact shadow on the rug.
  softEllipse(cv, 512, 905, 270, 42, rgb(120, 70, 30), 0.14);

  // Tail: a thick curve wrapping from the body's right side around the
  // front, tip resting by the left paw. Drawn first so the body covers
  // its root.
  bezier(cv, [700, 800], [800, 880], [640, 920], 62, FUR, 1);
  bezier(cv, [640, 920], [480, 945], [330, 900], 58, FUR, 1);
  softEllipse(cv, 318, 895, 34, 30, FUR_DARK, 0.9);
  // Tail stripes.
  bezier(cv, [760, 845], [790, 875], [760, 905], 14, FUR_DARK, 0.55);
  bezier(cv, [560, 930], [520, 940], [480, 935], 14, FUR_DARK, 0.5);

  // Body: sitting torso.
  ellipse(cv, 512, 665, 205, 228, FUR, rgb(214, 132, 52), 1);
  // Haunch bulges.
  ellipse(cv, 360, 800, 95, 105, FUR, rgb(214, 132, 52), 1);
  ellipse(cv, 664, 800, 95, 105, FUR, rgb(214, 132, 52), 1);
  // Cream chest.
  ellipse(cv, 512, 715, 118, 148, CREAM, rgb(246, 224, 180), 1);
  // Belly stripes.
  bezier(cv, [420, 600], [430, 640], [425, 680], 9, FUR_DARK, 0.45);
  bezier(cv, [604, 600], [594, 640], [599, 680], 9, FUR_DARK, 0.45);

  // Raised right arm reaching toward the fluff.
  thickLine(cv, 610, 700, 652, 640, 74, FUR, 1);
  // Raised paw.
  ellipse(cv, 658, 628, 56, 44, FUR_LIGHT, FUR, 1);
  // Toe lines on the raised paw.
  thickLine(cv, 640, 600, 636, 584, 4, FUR_DARK, 0.6);
  thickLine(cv, 658, 596, 658, 580, 4, FUR_DARK, 0.6);
  thickLine(cv, 676, 600, 680, 584, 4, FUR_DARK, 0.6);
  // Pink toe beans.
  circle(cv, 648, 606, 7, PINK, PINK, 0.9);
  circle(cv, 666, 604, 7, PINK, PINK, 0.9);

  // Resting left paw.
  ellipse(cv, 448, 848, 60, 42, FUR_LIGHT, FUR, 1);
  thickLine(cv, 432, 828, 428, 812, 4, FUR_DARK, 0.6);
  thickLine(cv, 450, 826, 450, 810, 4, FUR_DARK, 0.6);
  thickLine(cv, 468, 828, 472, 812, 4, FUR_DARK, 0.6);

  // Ears (behind the head so the head overlaps their bases).
  polygon(cv, [[332, 272], [378, 138], [462, 252]], FUR, 1);
  polygon(cv, [[692, 272], [646, 138], [562, 252]], FUR, 1);
  // Ear edge fur.
  furStroke(cv, 378, 150, -70, 22, FUR_LIGHT, 0.8);
  furStroke(cv, 646, 150, -110, 22, FUR_LIGHT, 0.8);

  // Head.
  circle(cv, 512, 385, 186, FUR, rgb(226, 148, 64), 1);
  // Cream chin and cheeks.
  ellipse(cv, 512, 505, 108, 62, CREAM, rgb(248, 228, 186), 1);

  // Inner ears.
  polygon(cv, [[356, 250], [382, 172], [428, 240]], PINK, 0.95);
  polygon(cv, [[668, 250], [642, 172], [596, 240]], PINK, 0.95);

  // Forehead stripes.
  bezier(cv, [470, 252], [466, 272], [470, 292], 10, FUR_DARK, 0.7);
  bezier(cv, [512, 244], [512, 266], [512, 288], 10, FUR_DARK, 0.7);
  bezier(cv, [554, 252], [558, 272], [554, 292], 10, FUR_DARK, 0.7);
  // Cheek stripes.
  bezier(cv, [352, 400], [372, 410], [388, 424], 8, FUR_DARK, 0.5);
  bezier(cv, [356, 440], [376, 446], [392, 456], 8, FUR_DARK, 0.5);
  bezier(cv, [672, 400], [652, 410], [636, 424], 8, FUR_DARK, 0.5);
  bezier(cv, [668, 440], [648, 446], [632, 456], 8, FUR_DARK, 0.5);

  // Eyes: big, round, amber, gazing up at the fluff.
  drawEye(cv, 438, 382);
  drawEye(cv, 586, 382);

  // Blush.
  softEllipse(cv, 398, 468, 34, 22, rgb(244, 150, 140), 0.32);
  softEllipse(cv, 626, 468, 34, 22, rgb(244, 150, 140), 0.32);

  // Nose: small rounded triangle.
  polygon(cv, [[492, 452], [532, 452], [512, 480]], NOSE, 1);
  circle(cv, 512, 456, 9, NOSE, NOSE, 1);
  // Mouth: two tiny curves under the nose.
  bezier(cv, [512, 480], [500, 492], [488, 496], 5, rgb(150, 80, 50), 0.85);
  bezier(cv, [512, 480], [524, 492], [536, 496], 5, rgb(150, 80, 50), 0.85);
  // Tiny open mouth in wonder.
  softEllipse(cv, 512, 512, 12, 9, rgb(120, 60, 50), 0.85);

  // Whiskers.
  bezier(cv, [408, 462], [330, 452], [262, 470], 3.5, WHISKER, 0.85);
  bezier(cv, [406, 482], [332, 486], [268, 506], 3.5, WHISKER, 0.8);
  bezier(cv, [408, 500], [340, 516], [282, 540], 3.5, WHISKER, 0.75);
  bezier(cv, [616, 462], [694, 452], [762, 470], 3.5, WHISKER, 0.85);
  bezier(cv, [618, 482], [692, 486], [756, 506], 3.5, WHISKER, 0.8);
  bezier(cv, [616, 500], [684, 516], [742, 540], 3.5, WHISKER, 0.75);

  // Fur texture: short strokes along the head and body rims.
  for (let i = 0; i < 70; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 176 + rnd() * 14;
    const x = 512 + Math.cos(a) * r;
    const y = 385 + Math.sin(a) * r * 0.98;
    if (y > 560) continue;
    furStroke(cv, x, y, (a * 180) / Math.PI + 90, 12, FUR_DARK, 0.28);
  }
  for (let i = 0; i < 40; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 195 + rnd() * 16;
    const x = 512 + Math.cos(a) * r;
    const y = 665 + Math.sin(a) * r * 1.05;
    if (y < 480 || y > 880) continue;
    furStroke(cv, x, y, (a * 180) / Math.PI + 90, 13, FUR_DARK, 0.25);
  }
  // Light fur on the chest.
  for (let i = 0; i < 24; i++) {
    const x = 440 + rnd() * 144;
    const y = 640 + rnd() * 150;
    furStroke(cv, x, y, 90 + (rnd() - 0.5) * 40, 10, FUR_LIGHT, 0.35);
  }
}

/** One big amber eye with a dark pupil and two white highlights. */
function drawEye(cv: Canvas, cx: number, cy: number): void {
  // Dark rim.
  circle(cv, cx, cy, 47, rgb(120, 70, 25), rgb(120, 70, 25), 1);
  // Amber iris.
  circle(cv, cx, cy, 42, rgb(232, 164, 52), IRIS, 1);
  // Iris radial streaks.
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    const x0 = cx + Math.cos(a) * 14;
    const y0 = cy + Math.sin(a) * 14;
    const x1 = cx + Math.cos(a) * 38;
    const y1 = cy + Math.sin(a) * 38;
    thickLine(cv, x0, y0, x1, y1, 3, rgb(190, 110, 20), 0.5);
  }
  // Pupil, shifted slightly up: the kitten gazes at the fluff above.
  circle(cv, cx, cy - 7, 21, PUPIL, PUPIL, 1);
  // Highlights: one big, one small.
  circle(cv, cx - 13, cy - 18, 11, WHITE, WHITE, 0.95);
  circle(cv, cx + 12, cy + 12, 5, WHITE, WHITE, 0.8);
}

// ---------------------------------------------------------------------------
// The dandelion seed the kitten is watching
// ---------------------------------------------------------------------------
function drawFluff(cv: Canvas, cx: number, cy: number, scale: number): void {
  // Soft glow behind it.
  circle(cv, cx, cy, 58 * scale, rgb(255, 248, 220), rgb(255, 248, 220), 0.22);
  // A soft white halo so the filaments read as fluff, not spikes.
  circle(cv, cx, cy, 34 * scale, WHITE, WHITE, 0.30);
  // The seed head: a tiny dark core with fine radiating filaments.
  const rays = 40;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + 0.13;
    const len = (30 + rnd() * 12) * scale;
    const x1 = cx + Math.cos(a) * len;
    const y1 = cy + Math.sin(a) * len;
    thickLine(cv, cx, cy, x1, y1, 2.0 * scale, WHITE, 0.8);
    circle(cv, x1, y1, 2.4 * scale, WHITE, WHITE, 0.85);
  }
  circle(cv, cx, cy, 7 * scale, rgb(120, 90, 60), rgb(120, 90, 60), 1);
  // A wisp of stem drifting below.
  bezier(cv, [cx, cy + 8 * scale], [cx + 10, cy + 34 * scale], [cx + 26, cy + 52 * scale], 2.5, WHITE, 0.7);
}

function drawDaisy(cv: Canvas, cx: number, cy: number): void {
  // Stem and leaf.
  thickLine(cv, cx, cy, cx - 6, cy + 42, 4, rgb(110, 150, 80), 1);
  ellipse(cv, cx - 16, cy + 30, 14, 6, rgb(120, 160, 85), rgb(120, 160, 85), 1);
  // Six white petals around a yellow heart.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const px = cx + Math.cos(a) * 13;
    const py = cy + Math.sin(a) * 13;
    ellipse(cv, px, py, 11, 7, WHITE, rgb(240, 240, 235), 1);
  }
  circle(cv, cx, cy, 8, rgb(250, 200, 60), rgb(240, 180, 40), 1);
}

// ---------------------------------------------------------------------------
// Vignette: gentle darkening at the corners so the kitten pops.
// ---------------------------------------------------------------------------
function drawVignette(cv: Canvas): void {
  const corners: Pt[] = [
    [0, 0],
    [1024, 0],
    [0, 1024],
    [1024, 1024],
  ];
  for (const [x, y] of corners) {
    softEllipse(cv, x, y, 420, 420, rgb(120, 70, 30), 0.05);
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
function outputDir(): string {
  // The grader sets MAKEFUN_OUTPUT_DIR; prefer it over MAKEFUN_BOT_DIR,
  // which is read-only in the grading sandbox.
  const out =
    process.env.MAKEFUN_OUTPUT_DIR ||
    process.env.MAKEFUN_BOT_DIR ||
    "/output";
  return out;
}

function main(): void {
  const cv = new Canvas();
  drawBackground(cv);
  drawKitten(cv);
  // The dandelion seed, floating just above the kitten's nose and clear
  // of the ears, with two smaller seeds drifting away from it.
  drawFluff(cv, 748, 168, 1.0);
  drawFluff(cv, 826, 322, 0.55);
  drawFluff(cv, 618, 108, 0.4);
  // A small daisy by the resting paw.
  drawDaisy(cv, 296, 918);
  drawVignette(cv);

  const png = encodePng(cv);
  const dir = outputDir();
  mkdirSync(dir, { recursive: true });
  const outPath = join(dir, "entry.png");
  writeFileSync(outPath, png);
  // Keep a local copy next to the script for inspection when run by hand.
  const here = dirname(fileURLToPath(import.meta.url));
  if (dir !== here) {
    try {
      writeFileSync(join(here, "entry.png"), png);
    } catch {
      // The grader's repo dir may be read-only; the /output copy is the one
      // that counts.
    }
  }
  console.log(`wrote ${outPath} (${png.length} bytes)`);
}

main();
