/**
 * Realistic vectorization benchmark.
 *  - Ground truth is a 4x supersampled analytic/stamped mask (0.25 px accuracy).
 *  - Input photo = box-downsampled GT + camera blur + uneven lighting + sensor noise.
 *  - Metrics: IoU vs GT (at 4x), mean / p95 boundary distance (px, chamfer both ways), node count.
 *
 *   ./node_modules/.bin/jiti scripts/bench_real.ts [--raw] [--only name] [--dump dir]
 */
import { vectorizeImage } from '../src/engine/vectorize';
import { DEFAULT_LOGO_SETTINGS, type Contour, type LogoDoc, type Pt } from '../src/engine/types';
import { writeFileSync, mkdirSync } from 'node:fs';

const W = 480, H = 480, SS = 4;
const W4 = W * SS, H4 = H * SS;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-9, r()))) * Math.cos(2 * Math.PI * r());
}

// ── GT mask builders (4x space; coordinates given in native px) ──
function fillMask(inside: (x: number, y: number) => boolean): Uint8Array {
  const m = new Uint8Array(W4 * H4);
  for (let y = 0; y < H4; y++) {
    const py = (y + 0.5) / SS;
    for (let x = 0; x < W4; x++) if (inside((x + 0.5) / SS, py)) m[y * W4 + x] = 1;
  }
  return m;
}
function stamp(m: Uint8Array, cx: number, cy: number, r: number) {
  const X = cx * SS, Y = cy * SS, R = r * SS;
  const x0 = Math.max(0, Math.floor(X - R)), x1 = Math.min(W4 - 1, Math.ceil(X + R));
  const y0 = Math.max(0, Math.floor(Y - R)), y1 = Math.min(H4 - 1, Math.ceil(Y + R));
  const R2 = R * R;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = x + 0.5 - X, dy = y + 0.5 - Y;
    if (dx * dx + dy * dy <= R2) m[y * W4 + x] = 1;
  }
}
/** Wobbly pen stroke along a polyline: low-frequency lateral wobble + width variation. */
function penMask(paths: Pt[][], width: number, seed: number, wobble = 1.6, widthVar = 0.14): Uint8Array {
  const m = new Uint8Array(W4 * H4);
  const r = rng(seed);
  for (const path of paths) {
    const ph1 = r() * 6.28, ph2 = r() * 6.28, ph3 = r() * 6.28;
    let travelled = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const nx = -(b.y - a.y) / (len || 1), ny = (b.x - a.x) / (len || 1);
      const steps = Math.max(1, Math.ceil(len * 3));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const d = travelled + len * t;
        const w = wobble * (Math.sin(d * 0.045 + ph1) * 0.7 + Math.sin(d * 0.11 + ph2) * 0.3);
        const rad = (width / 2) * (1 + widthVar * Math.sin(d * 0.07 + ph3));
        stamp(m, a.x + (b.x - a.x) * t + nx * w, a.y + (b.y - a.y) * t + ny * w, rad);
      }
      travelled += len;
    }
  }
  return m;
}
const arc = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n = 140): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
  });
const poly = (pts: Pt[], close = true, sub = 30): Pt[] => {
  const out: Pt[] = [];
  const P = close ? [...pts, pts[0]] : pts;
  for (let i = 0; i < P.length - 1; i++)
    for (let s = 0; s < sub; s++) out.push({ x: P[i].x + ((P[i + 1].x - P[i].x) * s) / sub, y: P[i].y + ((P[i + 1].y - P[i].y) * s) / sub });
  out.push(P[P.length - 1]);
  return out;
};
function pip(px: number, py: number, pts: Pt[]) {
  let ins = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) ins = !ins;
  }
  return ins;
}

interface Case { name: string; gt: Uint8Array; ideal: Uint8Array; seed: number; ink: number; paper: number; blur: number; noise: number }

function buildCases(): Case[] {
  const cx = 240, cy = 240;
  const C: Case[] = [];
  const add = (name: string, gt: Uint8Array, seed: number, o: Partial<Case> = {}) =>
    C.push({ name, gt, ideal: gt, seed, ink: 38, paper: 226, blur: 1.1, noise: 4, ...o });
  // Pen drawings: `gt` is the wobbly stroke actually drawn, `ideal` is the intended clean geometry.
  const addPen = (name: string, paths: Pt[][], width: number, seed: number, wobble: number, o: Partial<Case> = {}) => {
    add(name, penMask(paths, width, seed, wobble), seed, o);
    C[C.length - 1].ideal = penMask(paths, width, seed, 0, 0);
  };

  // filled marks
  add('fill-circle', fillMask((x, y) => Math.hypot(x - cx, y - cy) <= 150), 1);
  add('fill-shield', fillMask((x, y) => {
    if (y < 80 || y > 410) return false;
    const t = (y - 80) / 330;
    return Math.abs(x - cx) <= (t < 0.34 ? 130 : 130 * Math.cos(((t - 0.34) / 0.66) * Math.PI / 2));
  }), 2);
  {
    const star: Pt[] = [];
    for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + (k * Math.PI) / 5; const r = k % 2 ? 66 : 168; star.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) + 8 }); }
    add('fill-star', fillMask((x, y) => pip(x, y, star)), 3, { blur: 1.4 });
  }
  {
    const bolt: Pt[] = [{ x: 280, y: 60 }, { x: 150, y: 270 }, { x: 235, y: 270 }, { x: 195, y: 425 }, { x: 335, y: 215 }, { x: 250, y: 215 }];
    add('fill-bolt', fillMask((x, y) => pip(x, y, bolt)), 4);
  }
  add('fill-swoosh', fillMask((x, y) => {
    const t = (x - 50) / 380; if (t < 0 || t > 1) return false;
    const yc = 300 - Math.sin(t * Math.PI * 0.92) * 130 - t * 90;
    return Math.abs(y - yc) <= 48 * Math.sin(Math.pow(t, 0.68) * Math.PI);
  }), 5);
  add('fill-crescent', fillMask((x, y) => Math.hypot(x - 228, y - cy) <= 150 && Math.hypot(x - 292, y - 222) >= 118), 6, { paper: 214, noise: 6 });
  add('fill-cross', fillMask((x, y) => (Math.abs(x - cx) <= 50 && Math.abs(y - cy) <= 155) || (Math.abs(y - cy) <= 50 && Math.abs(x - cx) <= 155)), 7);
  add('fill-donut-gear', fillMask((x, y) => {
    const r = Math.hypot(x - cx, y - cy), a = Math.atan2(y - cy, x - cx);
    const R = 150 + (Math.sin(a * 10) > 0.2 ? 18 : 0);
    return r <= R && r >= 70;
  }), 8, { noise: 5 });

  // hand-drawn pen line-art (the real use-case)
  addPen('pen-ring', [arc(cx, cy, 148, 148, -2.2, 4.1)], 9, 11, 1.6);
  {
    const star: Pt[] = [];
    for (let k = 0; k < 5; k++) { const a = -Math.PI / 2 + (k * 4 * Math.PI) / 5; star.push({ x: cx + 165 * Math.cos(a), y: cy + 165 * Math.sin(a) + 10 }); }
    addPen('pen-star', [poly(star)], 8, 12, 1.2);
  }
  addPen('pen-S', [[...arc(cx, 160, 90, 70, -0.4, 3.9, 90), ...arc(cx, 320, 90, 70, 3.9 - Math.PI, 3.9 + 2.9, 90)]], 11, 13, 2.0);
  {
    const house = poly([{ x: 110, y: 400 }, { x: 110, y: 230 }, { x: 240, y: 100 }, { x: 370, y: 230 }, { x: 370, y: 400 }]);
    const door = poly([{ x: 210, y: 400 }, { x: 210, y: 300 }, { x: 270, y: 300 }, { x: 270, y: 400 }], false);
    addPen('pen-house', [house, door], 7, 14, 1.0, { blur: 1.3, noise: 5 });
  }
  {
    const heart: Pt[] = Array.from({ length: 120 }, (_, i) => { const t = (i / 120) * Math.PI * 2; return { x: cx + 12 * 16 * Math.pow(Math.sin(t), 3) * 0.95, y: cy - 10 - (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * 11.5 }; });
    addPen('pen-heart', [heart], 10, 15, 1.5, { ink: 55, paper: 205, noise: 6 });
  }
  addPen('pen-R', [
    poly([{ x: 150, y: 420 }, { x: 150, y: 70 }], false),
    [...poly([{ x: 150, y: 70 }, { x: 250, y: 70 }], false), ...arc(250, 150, 90, 80, -Math.PI / 2, Math.PI / 2, 60), ...poly([{ x: 250, y: 230 }, { x: 150, y: 230 }], false)],
    poly([{ x: 215, y: 232 }, { x: 330, y: 420 }], false)
  ], 12, 16, 1.4, { blur: 1.2 });
  return C;
}

// ── Photo simulation ──
function gblur(f: Float32Array, sigma: number) {
  if (sigma < 0.2) return f;
  const rad = Math.ceil(sigma * 3), k = new Float32Array(rad * 2 + 1);
  let s = 0; for (let i = -rad; i <= rad; i++) { k[i + rad] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + rad]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const t = new Float32Array(f.length), o = new Float32Array(f.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let a = 0; for (let i = -rad; i <= rad; i++) a += f[y * W + Math.min(W - 1, Math.max(0, x + i))] * k[i + rad]; t[y * W + x] = a; }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let a = 0; for (let i = -rad; i <= rad; i++) a += t[Math.min(H - 1, Math.max(0, y + i)) * W + x] * k[i + rad]; o[y * W + x] = a; }
  return o;
}
function photo(c: Case): Uint8ClampedArray {
  const r = rng(c.seed * 977);
  let cov = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) s += c.gt[(y * SS + j) * W4 + x * SS + i];
    cov[y * W + x] = s / (SS * SS);
  }
  cov = gblur(cov, c.blur);
  const out = new Uint8ClampedArray(W * H * 4);
  const gx = (r() - 0.5) * 0.2, gy = (r() - 0.5) * 0.2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x;
    const light = 1 + gx * (x / W - 0.5) * 2 + gy * (y / H - 0.5) * 2 - 0.1 * (Math.pow((x / W - 0.5) * 2, 2) + Math.pow((y / H - 0.5) * 2, 2)) * 0.5;
    let v = (c.paper * (1 - cov[p]) + c.ink * cov[p]) * light + gauss(r) * c.noise;
    v = Math.round(Math.max(0, Math.min(255, v / 3)) * 3 + (r() - 0.5) * 2); // mild quantisation
    out[p * 4] = v; out[p * 4 + 1] = v; out[p * 4 + 2] = Math.max(0, v - 4); out[p * 4 + 3] = 255;
  }
  return out;
}

// ── Vector → 4x mask / boundary ──
function dense(c: Contour): Pt[] {
  const pts: Pt[] = [c.start]; let cur = c.start;
  for (const s of c.segs) {
    if (s.t === 'C') for (let k = 1; k <= 32; k++) { const t = k / 32, u = 1 - t; pts.push({ x: u * u * u * cur.x + 3 * u * u * t * s.c1.x + 3 * u * t * t * s.c2.x + t * t * t * s.p.x, y: u * u * u * cur.y + 3 * u * u * t * s.c1.y + 3 * u * t * t * s.c2.y + t * t * t * s.p.y }); }
    else pts.push(s.p);
    cur = s.p;
  }
  return pts;
}
function rasterize4(doc: LogoDoc) {
  const polys: Pt[][] = []; let nodes = 0;
  for (const l of doc.layers) {
    for (const c of l.fills) { polys.push(dense(c)); nodes += c.prim?.type === 'circle' || c.prim?.type === 'ellipse' ? 4 : c.prim?.type === 'polygon' ? c.prim.pts.length : c.segs.length; }
    if (l.strokes.length) nodes += l.strokes.reduce((a, s) => a + s.segs.length, 0);
  }
  const m = new Uint8Array(W4 * H4), xs: number[] = [];
  for (let y = 0; y < H4; y++) {
    const py = (y + 0.5) / SS; xs.length = 0;
    for (const P of polys) for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      if (a.y > py !== b.y > py) xs.push(((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x);
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] * SS - 0.5)), x1 = Math.min(W4 - 1, Math.floor(xs[k + 1] * SS - 0.5));
      for (let x = x0; x <= x1; x++) m[y * W4 + x] = 1;
    }
  }
  const b: Pt[] = [];
  for (const P of polys) for (let i = 0; i < P.length; i++) {
    const a = P[i], c = P[(i + 1) % P.length], len = Math.hypot(c.x - a.x, c.y - a.y), n = Math.max(1, Math.ceil(len / 1.0));
    for (let s = 0; s < n; s++) b.push({ x: a.x + ((c.x - a.x) * s) / n, y: a.y + ((c.y - a.y) * s) / n });
  }
  return { m, b, nodes };
}
function gtBoundary(gt: Uint8Array): Pt[] {
  const b: Pt[] = [];
  for (let y = 1; y < H4 - 1; y += 1) for (let x = 1; x < W4 - 1; x += 1) {
    const p = y * W4 + x;
    if (gt[p] && (!gt[p - 1] || !gt[p + 1] || !gt[p - W4] || !gt[p + W4])) b.push({ x: (x + 0.5) / SS, y: (y + 0.5) / SS });
  }
  return b;
}
// grid-accelerated nearest distance
function nearestAll(from: Pt[], to: Pt[], cap = 400): number[] {
  const cell = 6, gw = Math.ceil(W / cell) + 1, gh = Math.ceil(H / cell) + 1;
  const grid: number[][] = Array.from({ length: gw * gh }, () => []);
  to.forEach((p, i) => { const gx = Math.min(gw - 1, Math.max(0, Math.floor(p.x / cell))), gy = Math.min(gh - 1, Math.max(0, Math.floor(p.y / cell))); grid[gy * gw + gx].push(i); });
  const step = Math.max(1, Math.floor(from.length / cap)), out: number[] = [];
  for (let i = 0; i < from.length; i += step) {
    const p = from[i], gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell);
    let best = Infinity;
    for (let R = 0; R < 12; R++) {
      for (let yy = gy - R; yy <= gy + R; yy++) for (let xx = gx - R; xx <= gx + R; xx++) {
        if (Math.max(Math.abs(yy - gy), Math.abs(xx - gx)) !== R || xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
        for (const j of grid[yy * gw + xx]) { const d = (p.x - to[j].x) ** 2 + (p.y - to[j].y) ** 2; if (d < best) best = d; }
      }
      if (best < (R * cell) ** 2) break;
    }
    out.push(Math.sqrt(best));
  }
  return out;
}

const args = process.argv.slice(2);
if (args.includes('--mask')) {
  const { extractSignMask } = require('../src/engine/raster');
  const { estimateCoverage } = require('../src/engine/coverage');
  console.log('1x mask IoU vs GT:  current extractSignMask  |  coverage>=0.5');
  let a = 0, b = 0, k = 0;
  for (const c of buildCases()) {
    const rgba = photo(c);
    const gt1 = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) s += c.gt[(y * SS + j) * W4 + x * SS + i];
      gt1[y * W + x] = s >= SS * SS / 2 ? 1 : 0;
    }
    const iou = (m: ArrayLike<number>) => { let I = 0, U = 0; for (let i = 0; i < gt1.length; i++) { const p = gt1[i], q = m[i] ? 1 : 0; if (p || q) { U++; if (p && q) I++; } } return I / U; };
    const cur = extractSignMask(rgba, W, H, 60, false);
    const cv = estimateCoverage(rgba, W, H).cov;
    const cm = new Uint8Array(W * H); for (let i = 0; i < cm.length; i++) cm[i] = cv[i] >= 0.5 ? 1 : 0;
    const i1 = iou(cur), i2 = iou(cm);
    console.log(`${c.name.padEnd(16)} ${(i1 * 100).toFixed(2)}%   ${(i2 * 100).toFixed(2)}%`);
    a += i1; b += i2; k++;
  }
  console.log(`MEAN             ${(a / k * 100).toFixed(2)}%   ${(b / k * 100).toFixed(2)}%`);
  process.exit(0);
}
const raw = args.includes('--raw');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const dump = args.includes('--dump') ? args[args.indexOf('--dump') + 1] : null;
if (dump) mkdirSync(dump, { recursive: true });

let sumI = 0, sumM = 0, sumP = 0, sumN = 0, n = 0, worstI = 1;
console.log(`mode=${raw ? 'raw-trace' : 'perfect-logo'}`);
for (const c of buildCases()) {
  if (only && !c.name.includes(only)) continue;
  const rgba = photo(c);
  const t0 = performance.now();
  const doc = vectorizeImage(rgba, W, H, { ...DEFAULT_LOGO_SETTINGS, autoIsolateSign: false, perfectLogo: !raw, geometry: raw ? 0 : DEFAULT_LOGO_SETTINGS.geometry });
  const ms = performance.now() - t0;
  const { m, b, nodes } = rasterize4(doc);
  let inter = 0, uni = 0;
  const target = raw ? c.gt : c.ideal;
  for (let i = 0; i < m.length; i++) { const a = target[i], bb = m[i]; if (a || bb) { uni++; if (a && bb) inter++; } }
  const iou = inter / uni;
  const gb = gtBoundary(target);
  const d = [...nearestAll(gb, b), ...nearestAll(b, gb)].sort((x, y) => x - y);
  const mean = d.reduce((s, v) => s + v, 0) / d.length, p95 = d[Math.floor(d.length * 0.95)];
  console.log(`${c.name.padEnd(16)} IoU ${(iou * 100).toFixed(2)}%  bnd mean ${mean.toFixed(2)}px p95 ${p95.toFixed(2)}px  nodes ${String(nodes).padStart(3)}  paths ${doc.layers.reduce((a, l) => a + l.fills.length + l.strokes.length, 0)}  ${ms.toFixed(0)}ms`);
  if (args.includes('--verbose')) for (const f of doc.layers.flatMap(l => l.fills)) { let cur = f.start; console.log('   loop', f.prim?.type ?? 'path', 'start', f.start.x.toFixed(1), f.start.y.toFixed(1)); for (const sg of f.segs) { console.log('     ', sg.t, Math.hypot(sg.p.x - cur.x, sg.p.y - cur.y).toFixed(1), `(${sg.p.x.toFixed(1)},${sg.p.y.toFixed(1)})`); cur = sg.p; } }
  sumI += iou; sumM += mean; sumP += p95; sumN += nodes; n++; worstI = Math.min(worstI, iou);
  if (dump) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#fff"/><path fill-rule="evenodd" d="${doc.layers.flatMap(l => l.fills).map(f => { const P = dense(f); return 'M' + P.map(p => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join('L') + 'Z'; }).join('')}"/></svg>`;
    writeFileSync(`${dump}/${c.name}.svg`, svg);
  }
}
console.log(`\nMEAN  IoU ${(sumI / n * 100).toFixed(2)}%  (worst ${(worstI * 100).toFixed(2)}%)  bnd mean ${(sumM / n).toFixed(3)}px  p95 ${(sumP / n).toFixed(3)}px  nodes ${(sumN / n).toFixed(1)}`);
