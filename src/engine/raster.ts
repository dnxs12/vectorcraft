// Raster-level operations: background estimation, lighting correction,
// colour separation and binary mask morphology.

import { kmeans, rgbToOklab, labDist, type Cluster } from './color';
import { estimateCoverage } from './coverage';
import type { RGB } from './types';

export type Mask = Uint8Array; // 1 = inside, 0 = outside

// ─── Background ──────────────────────────────────────────────────

/** Dominant colour of the image border (ring of `ring` px). */
export function estimateBorderColor(data: Uint8ClampedArray, w: number, h: number): { rgb: RGB; lab: [number, number, number]; share: number } {
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.01));
  const pts: number[] = [];
  const push = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    if (data[i + 3] < 128) return;
    const lab = rgbToOklab(data[i], data[i + 1], data[i + 2]);
    pts.push(lab[0], lab[1], lab[2]);
  };
  const stepX = Math.max(1, Math.floor(w / 300));
  const stepY = Math.max(1, Math.floor(h / 300));
  for (let r = 0; r < ring; r++) {
    for (let x = 0; x < w; x += stepX) { push(x, r); push(x, h - 1 - r); }
    for (let y = 0; y < h; y += stepY) { push(r, y); push(w - 1 - r, y); }
  }
  if (pts.length === 0) return { rgb: { r: 255, g: 255, b: 255 }, lab: [1, 0, 0], share: 0 };
  const cl = kmeans(new Float32Array(pts), 3, 10);
  const total = cl.reduce((s, c) => s + c.count, 0);
  return { rgb: cl[0].rgb, lab: cl[0].lab, share: cl[0].count / total };
}

/** True when the image has meaningful transparency. */
export function hasAlpha(data: Uint8ClampedArray): boolean {
  let n = 0;
  for (let i = 3; i < data.length; i += 4 * 7) if (data[i] < 200) { if (++n > 50) return true; }
  return false;
}

// ─── Lighting correction (paper shadows / gradients) ─────────────

/**
 * Estimates the paper colour across the image on a coarse grid and divides it
 * out, so a sheet photographed under uneven light becomes evenly white while
 * ink keeps its hue. Works in-place on RGBA data.
 */
export function flattenLighting(data: Uint8ClampedArray, w: number, h: number, paperLum: number): void {
  const B = Math.max(8, Math.round(Math.min(w, h) / 20));
  const gw = Math.ceil(w / B), gh = Math.ceil(h / B);
  const pr = new Float32Array(gw * gh), pg = new Float32Array(gw * gh), pb = new Float32Array(gw * gh);
  const valid = new Uint8Array(gw * gh);
  const lumHist = new Uint32Array(256);

  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      lumHist.fill(0);
      const x0 = gx * B, y0 = gy * B, x1 = Math.min(w, x0 + B), y1 = Math.min(h, y0 + B);
      let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        lumHist[(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0]++;
        n++;
      }
      // 85th percentile luminance = "paper" in this block
      let acc = 0, p85 = 255;
      for (let l = 0; l < 256; l++) { acc += lumHist[l]; if (acc >= n * 0.85) { p85 = l; break; } }
      let sr = 0, sg = 0, sb = 0, c = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        const l = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        if (l >= p85 - 2) { sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; c++; }
      }
      const gi = gy * gw + gx;
      if (c > 0) { pr[gi] = sr / c; pg[gi] = sg / c; pb[gi] = sb / c; }
      // Blocks fully covered by ink are not paper — mark invalid and interpolate later.
      valid[gi] = c > 0 && p85 > paperLum * 0.62 ? 1 : 0;
    }
  }

  // Fill invalid cells from valid neighbours (iterative diffusion).
  let anyValid = false;
  for (let i = 0; i < valid.length; i++) if (valid[i]) { anyValid = true; break; }
  if (!anyValid) return;
  for (let pass = 0; pass < gw + gh; pass++) {
    let changed = false;
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      const gi = gy * gw + gx;
      if (valid[gi]) continue;
      let sr = 0, sg = 0, sb = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = gx + dx, ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const ni = ny * gw + nx;
        if (valid[ni] === 1) { sr += pr[ni]; sg += pg[ni]; sb += pb[ni]; c++; }
      }
      if (c > 0) { pr[gi] = sr / c; pg[gi] = sg / c; pb[gi] = sb / c; valid[gi] = 2; changed = true; }
    }
    for (let i = 0; i < valid.length; i++) if (valid[i] === 2) valid[i] = 1;
    if (!changed) break;
  }

  // Smooth the grid (two 3×3 passes).
  for (let pass = 0; pass < 2; pass++) {
    const tr = pr.slice(), tg = pg.slice(), tb = pb.slice();
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      let sr = 0, sg = 0, sb = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = gx + dx, ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const ni = ny * gw + nx;
        sr += tr[ni]; sg += tg[ni]; sb += tb[ni]; c++;
      }
      const gi = gy * gw + gx;
      pr[gi] = sr / c; pg[gi] = sg / c; pb[gi] = sb / c;
    }
  }

  // Bilinear upsample + divide.
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / B - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / B - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
      const a = y0 * gw + x0, b = y0 * gw + x1, c = y1 * gw + x0, d = y1 * gw + x1;
      const lerp = (arr: Float32Array) =>
        (arr[a] * (1 - tx) + arr[b] * tx) * (1 - ty) + (arr[c] * (1 - tx) + arr[d] * tx) * ty;
      const i = (y * w + x) * 4;
      data[i] = Math.min(255, (data[i] * 255) / Math.max(24, lerp(pr)));
      data[i + 1] = Math.min(255, (data[i + 1] * 255) / Math.max(24, lerp(pg)));
      data[i + 2] = Math.min(255, (data[i + 2] * 255) / Math.max(24, lerp(pb)));
    }
  }
}

// ─── Colour separation ───────────────────────────────────────────

/** Samples up to `max` opaque pixels into a flat OKLab array. */
export function sampleLab(data: Uint8ClampedArray, w: number, h: number, max = 24000): Float32Array {
  const total = w * h;
  const step = Math.max(1, Math.floor(total / max));
  const out: number[] = [];
  for (let p = 0; p < total; p += step) {
    const i = p * 4;
    if (data[i + 3] < 128) continue;
    const lab = rgbToOklab(data[i], data[i + 1], data[i + 2]);
    out.push(lab[0], lab[1], lab[2]);
  }
  return new Float32Array(out);
}

/** Assigns every pixel to its nearest cluster in exact OKLab space (no 5-bit RGB banding). */
export function labelPixels(data: Uint8ClampedArray, w: number, h: number, clusters: Cluster[], bgIndex: number): Int16Array {
  const n = w * h;
  const k = clusters.length;
  const labels = new Int16Array(n);
  const cL = new Float32Array(k);
  const cA = new Float32Array(k);
  const cB = new Float32Array(k);
  for (let c = 0; c < k; c++) {
    cL[c] = clusters[c].lab[0];
    cA[c] = clusters[c].lab[1];
    cB[c] = clusters[c].lab[2];
  }
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (data[i + 3] < 128) { labels[p] = bgIndex; continue; }
    const lab = rgbToOklab(data[i], data[i + 1], data[i + 2]);
    const L = lab[0], A = lab[1], B = lab[2];
    let best = 0, bestD = Infinity;
    for (let c = 0; c < k; c++) {
      const dL = L - cL[c], da = A - cA[c], db = B - cB[c];
      const d = dL * dL + da * da + db * db;
      if (d < bestD) { bestD = d; best = c; }
    }
    labels[p] = best;
  }
  return labels;
}

/** 3×3 majority filter on a label map — removes anti-aliasing speckle. */
export function majorityFilter(labels: Int16Array, w: number, h: number, k: number): Int16Array {
  const out = new Int16Array(labels.length);
  const votes = new Int32Array(k);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      votes.fill(0);
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          votes[labels[yy * w + xx]]++;
        }
      }
      const self = labels[y * w + x];
      let best = self, bestV = votes[self];
      for (let c = 0; c < k; c++) if (votes[c] > bestV) { bestV = votes[c]; best = c; }
      out[y * w + x] = bestV >= 5 ? best : self;
    }
  }
  return out;
}

// ─── Connected components ────────────────────────────────────────

export interface ComponentInfo {
  area: number;
  x0: number; y0: number; x1: number; y1: number;
  touchesBorder: boolean;
}

/** Labels connected regions where mask === value. 8-connected for value 1, 4-connected for value 0. */
export function components(mask: Mask, w: number, h: number, value: 0 | 1): { ids: Int32Array; info: ComponentInfo[] } {
  const ids = new Int32Array(w * h).fill(-1);
  const info: ComponentInfo[] = [];
  const stack = new Int32Array(w * h);
  const eight = value === 1;
  for (let start = 0; start < w * h; start++) {
    if (mask[start] !== value || ids[start] !== -1) continue;
    const id = info.length;
    const ci: ComponentInfo = { area: 0, x0: w, y0: h, x1: 0, y1: 0, touchesBorder: false };
    let sp = 0;
    stack[sp++] = start;
    ids[start] = id;
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % w, y = (p / w) | 0;
      ci.area++;
      if (x < ci.x0) ci.x0 = x; if (x > ci.x1) ci.x1 = x;
      if (y < ci.y0) ci.y0 = y; if (y > ci.y1) ci.y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) ci.touchesBorder = true;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (!eight && dx !== 0 && dy !== 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const np = ny * w + nx;
          if (mask[np] === value && ids[np] === -1) { ids[np] = id; stack[sp++] = np; }
        }
      }
    }
    info.push(ci);
  }
  return { ids, info };
}

/** Removes foreground specks smaller than `minArea` and fills holes smaller than `maxHole`. */
export function cleanMask(mask: Mask, w: number, h: number, minArea: number, maxHole: number): void {
  if (minArea > 1) {
    const { ids, info } = components(mask, w, h, 1);
    for (let p = 0; p < mask.length; p++) if (mask[p] && info[ids[p]].area < minArea) mask[p] = 0;
  }
  if (maxHole > 0) {
    const { ids, info } = components(mask, w, h, 0);
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) {
        const c = info[ids[p]];
        if (!c.touchesBorder && c.area <= maxHole) mask[p] = 1;
      }
    }
  }
}

// ─── Blur-based smoothing ────────────────────────────────────────

function boxBlurH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      dst[row + x] = acc * norm;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
}
function boxBlurV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const norm = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += src[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc * norm;
      acc += src[Math.min(h - 1, y + r + 1) * w + x] - src[Math.max(0, y - r) * w + x];
    }
  }
}

/** Approximate Gaussian blur (3 box passes) of a float field. */
export function blurField(field: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.3) return field.slice();
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2));
  let a = field.slice();
  let b = new Float32Array(field.length);
  for (let i = 0; i < 3; i++) {
    boxBlurH(a, b, w, h, r);
    boxBlurV(b, a, w, h, r);
  }
  return a;
}

/** Smooth a binary mask by blurring and re-thresholding — removes jaggies and wobble. */
export function smoothMask(mask: Mask, w: number, h: number, sigma: number): Mask {
  if (sigma < 0.3) return mask;
  const f = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) f[i] = mask[i];
  const b = blurField(f, w, h, sigma);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = b[i] >= 0.5 ? 1 : 0;
  return out;
}

export function dilate(mask: Mask, w: number, h: number, r: number): Mask {
  const f = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) f[i] = mask[i];
  const a = new Float32Array(mask.length);
  boxBlurH(f, a, w, h, r);
  boxBlurV(a, f, w, h, r);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = f[i] > 1e-6 ? 1 : 0;
  return out;
}

// ─── Symmetry ────────────────────────────────────────────────────

export interface SymmetryResult {
  vertical: number | null;   // x of mirror axis
  horizontal: number | null; // y of mirror axis
  vScore: number;
  hScore: number;
  rawVScore: number;
  rawHScore: number;
}

function mirrorIoU(mask: Mask, w: number, h: number, axis: number, vertical: boolean, bb: { x0: number; y0: number; x1: number; y1: number }): number {
  let inter = 0, uni = 0;
  const step = Math.max(1, Math.floor(Math.sqrt(((bb.x1 - bb.x0) * (bb.y1 - bb.y0)) / 40000)));
  for (let y = bb.y0; y <= bb.y1; y += step) {
    for (let x = bb.x0; x <= bb.x1; x += step) {
      const a = mask[y * w + x];
      let mx = x, my = y;
      if (vertical) mx = Math.round(2 * axis - x); else my = Math.round(2 * axis - y);
      const b = mx >= 0 && my >= 0 && mx < w && my < h ? mask[my * w + mx] : 0;
      if (a || b) { uni++; if (a && b) inter++; }
    }
  }
  return uni === 0 ? 0 : inter / uni;
}

/** Computes exact mask IoU + boundary-pixel mirror agreement within a ±2px window. */
function rawAndBoundaryMirrorScore(
  mask: Mask,
  w: number,
  h: number,
  axis: number,
  vertical: boolean,
  bb: { x0: number; y0: number; x1: number; y1: number }
): number {
  let inter = 0, uni = 0;
  let bndTotal = 0, bndMatched = 0;
  const step = Math.max(1, Math.floor(Math.sqrt(((bb.x1 - bb.x0) * (bb.y1 - bb.y0)) / 40000)));
  for (let y = bb.y0; y <= bb.y1; y += step) {
    for (let x = bb.x0; x <= bb.x1; x += step) {
      const a = mask[y * w + x];
      const mx = vertical ? Math.round(2 * axis - x) : x;
      const my = vertical ? y : Math.round(2 * axis - y);
      const b = mx >= 0 && my >= 0 && mx < w && my < h ? mask[my * w + mx] : 0;
      if (a || b) { uni++; if (a && b) inter++; }

      if (a) {
        const isBnd =
          x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          !mask[y * w + x - 1] || !mask[y * w + x + 1] ||
          !mask[(y - 1) * w + x] || !mask[(y + 1) * w + x];
        if (isBnd) {
          bndTotal++;
          let ok = false;
          for (let dy = -2; dy <= 2 && !ok; dy++) {
            const yy = my + dy;
            if (yy < 0 || yy >= h) continue;
            for (let dx = -2; dx <= 2; dx++) {
              const xx = mx + dx;
              if (xx >= 0 && xx < w && mask[yy * w + xx]) { ok = true; break; }
            }
          }
          if (ok) bndMatched++;
        }
      }
    }
  }
  const iou = uni === 0 ? 0 : inter / uni;
  const bnd = bndTotal === 0 ? iou : bndMatched / bndTotal;
  return Math.min(iou, bnd);
}

export function detectSymmetry(mask: Mask, w: number, h: number, bb: { x0: number; y0: number; x1: number; y1: number }): SymmetryResult {
  // Dilate by 2px when scoring symmetry so hand-drawn sketches with slight
  // 2–4px stroke wobble across halves still register their true symmetry axis.
  const tolMask = dilate(mask, w, h, 2);
  const search = (vertical: boolean) => {
    const lo = vertical ? bb.x0 : bb.y0, hi = vertical ? bb.x1 : bb.y1;
    const centre = (lo + hi) / 2, range = Math.max(3, (hi - lo) * 0.065);
    let best = centre, bestS = -1;
    for (let a = centre - range; a <= centre + range; a += 0.5) {
      const s = mirrorIoU(tolMask, w, h, a, vertical, bb);
      if (s > bestS) { bestS = s; best = a; }
    }
    return { axis: best, score: bestS };
  };
  const v = search(true), hz = search(false);
  const rawVScore = rawAndBoundaryMirrorScore(mask, w, h, v.axis, true, bb);
  const rawHScore = rawAndBoundaryMirrorScore(mask, w, h, hz.axis, false, bb);
  return {
    vertical: v.axis,
    horizontal: hz.axis,
    vScore: v.score,
    hScore: hz.score,
    rawVScore,
    rawHScore
  };
}

/**
 * Makes a mask perfectly mirror-symmetric around `axis` by averaging its
 * Euclidean Signed Distance Field (SDF) with its mirror image.
 * Unlike binary mask averaging (which thins or erases offset hand-drawn strokes),
 * SDF averaging interpolates the boundary position halfway between the left and
 * right strokes while preserving full stroke thickness.
 */
export function symmetrize(mask: Mask, w: number, h: number, axis: number, vertical: boolean): Mask {
  const dtIn = distanceTransform(mask, w, h);
  const inv: Mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
  const dtOut = distanceTransform(inv, w, h);
  const sdf = new Float32Array(w * h);
  for (let i = 0; i < sdf.length; i++) {
    sdf[i] = mask[i] ? dtIn[i] - 0.5 : -(dtOut[i] - 0.5);
  }

  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const mx = vertical ? Math.round(2 * axis - x) : x;
      const my = vertical ? y : Math.round(2 * axis - y);
      const dSelf = sdf[y * w + x];
      const dMir = mx >= 0 && my >= 0 && mx < w && my < h ? sdf[my * w + mx] : -10;
      // If either side is strongly inside (or their average SDF is inside), keep solid
      const avg = 0.5 * (dSelf + dMir);
      out[y * w + x] = avg >= -0.15 ? 1 : 0;
    }
  }
  return out;
}

// ─── Distance transform (exact Euclidean, Felzenszwalb) ──────────

function edt1d(f: Float32Array, n: number, d: Float32Array, v: Int32Array, z: Float32Array) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** Distance (px) from each inside pixel to the nearest outside pixel. */
export function distanceTransform(mask: Mask, w: number, h: number): Float32Array {
  const INF = 1e10;
  const grid = new Float32Array(w * h);
  for (let i = 0; i < grid.length; i++) grid[i] = mask[i] ? INF : 0;
  const n = Math.max(w, h);
  const f = new Float32Array(n), d = new Float32Array(n), z = new Float32Array(n + 1);
  const v = new Int32Array(n);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = Math.sqrt(d[x]);
  }
  return grid;
}

// ─── Thinning (Zhang–Suen) ───────────────────────────────────────

export function thin(mask: Mask, w: number, h: number): Mask {
  const img = new Uint8Array(mask);
  const del: number[] = [];
  let changed = true;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : img[y * w + x]);
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!img[y * w + x]) continue;
          const p2 = at(x, y - 1), p3 = at(x + 1, y - 1), p4 = at(x + 1, y), p5 = at(x + 1, y + 1);
          const p6 = at(x, y + 1), p7 = at(x - 1, y + 1), p8 = at(x - 1, y), p9 = at(x - 1, y - 1);
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          const A =
            (p2 === 0 && p3 === 1 ? 1 : 0) + (p3 === 0 && p4 === 1 ? 1 : 0) +
            (p4 === 0 && p5 === 1 ? 1 : 0) + (p5 === 0 && p6 === 1 ? 1 : 0) +
            (p6 === 0 && p7 === 1 ? 1 : 0) + (p7 === 0 && p8 === 1 ? 1 : 0) +
            (p8 === 0 && p9 === 1 ? 1 : 0) + (p9 === 0 && p2 === 1 ? 1 : 0);
          if (A !== 1) continue;
          if (pass === 0) {
            if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
          }
          del.push(y * w + x);
        }
      }
      if (del.length) {
        changed = true;
        for (const p of del) img[p] = 0;
      }
    }
  }
  return img;
}

export function maskBBox(mask: Mask, w: number, h: number) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (mask[y * w + x]) {
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return { x0, y0, x1, y1, area };
}

// ─── Sign & Hand-Drawn Logo Detector / Isolator ──────────────────

/**
 * Finds the interior paper bounds when a sheet of paper is photographed on a
 * darker desk or inside a camera frame.
 */
function findPaperBounds(data: Uint8ClampedArray, w: number, h: number): { x0: number; y0: number; x1: number; y1: number } {
  const lumAt = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };
  const pad = Math.max(2, Math.floor(Math.min(w, h) * 0.02));
  const corners = [
    lumAt(pad, pad),
    lumAt(w - 1 - pad, pad),
    lumAt(pad, h - 1 - pad),
    lumAt(w - 1 - pad, h - 1 - pad)
  ];
  const cornerLum = corners.reduce((a, b) => a + b, 0) / 4;

  let centreSum = 0, centreCnt = 0;
  const rx = Math.floor(w * 0.18), ry = Math.floor(h * 0.18);
  const cx = w >> 1, cy = h >> 1;
  for (let y = cy - ry; y <= cy + ry; y += 3) {
    for (let x = cx - rx; x <= cx + rx; x += 3) {
      centreSum += lumAt(x, y);
      centreCnt++;
    }
  }
  const centreLum = centreCnt ? centreSum / centreCnt : 180;

  if (!(cornerLum < 140 && centreLum - cornerLum > 32)) {
    return { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
  }

  const thresh = cornerLum + (centreLum - cornerLum) * 0.42;
  let x0 = 0, x1 = w - 1, y0 = 0, y1 = h - 1;
  for (let x = 0; x < w * 0.42; x += 2) {
    let s = 0, n = 0;
    for (let y = Math.floor(h * 0.25); y < h * 0.75; y += 4) { s += lumAt(x, y); n++; }
    if (n && s / n > thresh) { x0 = x; break; }
  }
  for (let x = w - 1; x > w * 0.58; x -= 2) {
    let s = 0, n = 0;
    for (let y = Math.floor(h * 0.25); y < h * 0.75; y += 4) { s += lumAt(x, y); n++; }
    if (n && s / n > thresh) { x1 = x; break; }
  }
  for (let y = 0; y < h * 0.42; y += 2) {
    let s = 0, n = 0;
    for (let x = Math.floor(w * 0.25); x < w * 0.75; x += 4) { s += lumAt(x, y); n++; }
    if (n && s / n > thresh) { y0 = y; break; }
  }
  for (let y = h - 1; y > h * 0.58; y -= 2) {
    let s = 0, n = 0;
    for (let x = Math.floor(w * 0.25); x < w * 0.75; x += 4) { s += lumAt(x, y); n++; }
    if (n && s / n > thresh) { y1 = y; break; }
  }
  const inset = Math.max(4, Math.round(Math.min(x1 - x0, y1 - y0) * 0.025));
  return {
    x0: Math.min(w - 4, x0 + inset),
    y0: Math.min(h - 4, y0 + inset),
    x1: Math.max(4, x1 - inset),
    y1: Math.max(4, y1 - inset)
  };
}

/**
 * Isolates a hand-drawn sign, sketch, or symbol into a clean binary mask.
 * Uses an integral-image local adaptive threshold + Sobel gradient boost +
 * connected-component subject isolation so desk edges, shadows, notebooks
 * and background clutter are completely stripped away.
 */
export function extractSignMask(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  detail: number,
  autoIsolate: boolean
): Mask {
  return extractSignLayers(data, w, h, detail, autoIsolate).mask;
}

/**
 * Coverage-based sign extraction. Returns the binary mask plus the (gated) ink-coverage
 * field so downstream tracing can place outlines with sub-pixel accuracy.
 */
export function extractSignLayers(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  detail: number,
  autoIsolate: boolean
): { mask: Mask; cov: Float32Array } {
  const n = w * h;
  const mask: Mask = new Uint8Array(n);
  let cov: Float32Array = new Float32Array(n);

  if (hasAlpha(data)) {
    // Alpha channel is a perfect, already-anti-aliased coverage map.
    for (let p = 0; p < n; p++) {
      cov[p] = data[p * 4 + 3] / 255;
      if (data[p * 4 + 3] >= 115) mask[p] = 1;
    }
  } else {
    const bounds = autoIsolate ? findPaperBounds(data, w, h) : { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
    const bw = bounds.x1 - bounds.x0 + 1, bh = bounds.y1 - bounds.y0 + 1;
    let src = data, sw = w, sh = h;
    const cropped = bw < w || bh < h;
    if (cropped) {
      src = new Uint8ClampedArray(bw * bh * 4);
      for (let y = 0; y < bh; y++) {
        const from = ((y + bounds.y0) * w + bounds.x0) * 4;
        src.set(data.subarray(from, from + bw * 4), y * bw * 4);
      }
      sw = bw; sh = bh;
    }
    const res = estimateCoverage(src, sw, sh);
    if (cropped) {
      for (let y = 0; y < bh; y++) {
        cov.set(res.cov.subarray(y * bw, y * bw + bw), (y + bounds.y0) * w + bounds.x0);
      }
    } else {
      cov = res.cov;
    }
    // `detail` (10..95, default 60) shifts the iso level: higher detail keeps fainter ink.
    const thr = Math.max(0.3, Math.min(0.68, 0.5 + (60 - detail) * 0.003));
    for (let p = 0; p < n; p++) if (cov[p] >= thr) mask[p] = 1;
  }

  const final = autoIsolate ? isolatePrimaryCluster(mask, w, h, detail) : mask;

  // Gate coverage to the (possibly isolated) mask neighbourhood so removed clutter never re-enters.
  const near = dilate(final, w, h, 2);
  for (let p = 0; p < n; p++) if (!near[p]) cov[p] = 0;
  return { mask: final, cov };
}

/** Legacy hysteresis/adaptive-threshold extractor (kept for reference & experiments). */
export function extractSignMaskLegacy(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  detail: number,
  autoIsolate: boolean
): Mask {
  const mask: Mask = new Uint8Array(w * h);

  // 1. Handle images that already carry an alpha channel.
  if (hasAlpha(data)) {
    for (let p = 0; p < w * h; p++) {
      if (data[p * 4 + 3] >= 115) mask[p] = 1;
    }
    if (!autoIsolate) return mask;
    return isolatePrimaryCluster(mask, w, h, detail);
  }

  // 2. Restrict to paper interior if dark desk borders exist.
  const bounds = autoIsolate ? findPaperBounds(data, w, h) : { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };

  // 3. Determine whether background inside bounds is light paper or dark board.
  let bgSampleSum = 0, bgSampleCnt = 0;
  const stepX = Math.max(1, Math.floor((bounds.x1 - bounds.x0) / 40));
  const stepY = Math.max(1, Math.floor((bounds.y1 - bounds.y0) / 40));
  for (let x = bounds.x0; x <= bounds.x1; x += stepX) {
    const iTop = (bounds.y0 * w + x) * 4;
    const iBot = (bounds.y1 * w + x) * 4;
    bgSampleSum += 0.299 * data[iTop] + 0.587 * data[iTop + 1] + 0.114 * data[iTop + 2];
    bgSampleSum += 0.299 * data[iBot] + 0.587 * data[iBot + 1] + 0.114 * data[iBot + 2];
    bgSampleCnt += 2;
  }
  for (let y = bounds.y0; y <= bounds.y1; y += stepY) {
    const iLeft = (y * w + bounds.x0) * 4;
    const iRight = (y * w + bounds.x1) * 4;
    bgSampleSum += 0.299 * data[iLeft] + 0.587 * data[iLeft + 1] + 0.114 * data[iLeft + 2];
    bgSampleSum += 0.299 * data[iRight] + 0.587 * data[iRight + 1] + 0.114 * data[iRight + 2];
    bgSampleCnt += 2;
  }
  const bgLum = bgSampleCnt > 0 ? bgSampleSum / bgSampleCnt : 180;
  const darkOnLight = bgLum >= 105;

  // Build effective intensity field (0 = strongest ink, 255 = pure background).
  const field = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Chromatic saturation boosts colored pen/marker ink (blue/red ballpoint on paper).
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    const val = darkOnLight ? Math.max(0, lum - sat * 0.45) : Math.min(255, 255 - lum - sat * 0.45);
    field[p] = val;
  }

  // Light 3×3 median/box pre-smoothing to suppress camera sensor grain before thresholding
  const smoothField = blurField(field, w, h, 0.55);

  // 4. 2D Integral image for O(1) local mean lookup.
  const W1 = w + 1;
  const integ = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += smoothField[y * w + x];
      integ[(y + 1) * W1 + (x + 1)] = integ[y * W1 + (x + 1)] + row;
    }
  }

  // Large window radius so thick filled logo shapes stay solid inside, plus fine window for thin pen lines.
  const radLarge = Math.max(22, Math.round(Math.min(w, h) * 0.095));
  const radFine = Math.max(6, Math.round(Math.min(w, h) * 0.022));
  const relDrop = 0.915 + ((detail - 50) / 100) * 0.055; // ~0.885..0.96
  const minDelta = Math.max(6.5, 16.5 - (detail / 100) * 9.5);

  const meanBox = (x: number, y: number, r: number) => {
    const x0 = Math.max(bounds.x0, x - r);
    const x1 = Math.min(bounds.x1 + 1, x + r + 1);
    const y0 = Math.max(bounds.y0, y - r);
    const y1 = Math.min(bounds.y1 + 1, y + r + 1);
    const cnt = (x1 - x0) * (y1 - y0);
    const sum =
      integ[y1 * W1 + x1] -
      integ[y0 * W1 + x1] -
      integ[y1 * W1 + x0] +
      integ[y0 * W1 + x0];
    return sum / cnt;
  };

  // Global Otsu threshold on `smoothField` + noise-floor histogram of local ink drop inside bounds.
  const hist = new Uint32Array(256);
  const dropHist = new Uint32Array(256);
  const localMeans = new Float32Array(w * h);
  const fineMeans = new Float32Array(w * h);
  let totalPx = 0;
  let strongInkCount = 0;

  for (let y = bounds.y0; y <= bounds.y1; y++) {
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      const p = y * w + x;
      const v = smoothField[p];
      const lm = meanBox(x, y, radLarge);
      const fm = meanBox(x, y, radFine);
      localMeans[p] = lm;
      fineMeans[p] = fm;
      hist[Math.min(255, Math.max(0, Math.round(v)))]++;
      const drop = Math.max(0, lm - v);
      const dBin = Math.min(255, Math.round(drop));
      dropHist[dBin]++;
      if (dBin >= 10) strongInkCount++;
      totalPx++;
    }
  }

  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let sumB = 0, wB = 0, bestVar = -1, otsu = 160;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = totalPx - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) { bestVar = v; otsu = t; }
  }
  const globalCap = Math.min(212, Math.max(90, otsu));

  // Estimate 80th percentile paper/board background intensity so large solid interiors stay filled.
  let bgPaperLevel = 235;
  if (totalPx > 0) {
    let hAcc = 0;
    const t80 = totalPx * 0.8;
    for (let t = 0; t < 256; t++) {
      hAcc += hist[t];
      if (hAcc >= t80) { bgPaperLevel = t; break; }
    }
  }

  // Estimate paper noise floor (70th percentile of local drop) & 98.5th percentile ink contrast.
  let p70Drop = 2;
  let inkPeak = 60;
  if (totalPx > 0) {
    let acc = 0;
    const t70 = totalPx * 0.7;
    const t985 = totalPx * 0.985;
    let got70 = false;
    for (let d = 0; d < 256; d++) {
      acc += dropHist[d];
      if (!got70 && acc >= t70) { p70Drop = d; got70 = true; }
      if (acc >= t985) { inkPeak = d; break; }
    }
    // For sparse/thin ink drawings (<1.5% area), measure inkPeak among true ink pixels (drop >= 10).
    if (strongInkCount >= 16 && inkPeak < 28) {
      let sAcc = 0;
      const sTarget = strongInkCount * 0.75;
      for (let d = 10; d < 256; d++) {
        sAcc += dropHist[d];
        if (sAcc >= sTarget) { inkPeak = Math.max(inkPeak, d); break; }
      }
    }
  }

  const isCleanDigital = p70Drop <= 3 && inkPeak >= 110;
  const highDrop = Math.max(minDelta, p70Drop * 3.2 + 4, Math.min(28, inkPeak * 0.25));
  const lowDrop = Math.max(minDelta * 0.65, p70Drop * 2.1 + 2.5, Math.min(18, inkPeak * 0.14));

  // Two-level hysteresis thresholding: use unblurred crisp `field` on clean digital graphics
  // so acute V-corners & tight counters never blur; use `smoothField` on noisy paper photos.
  const evalField = isCleanDigital ? field : smoothField;
  const strongMask = new Uint8Array(w * h);
  const weakMask = new Uint8Array(w * h);

  for (let y = bounds.y0; y <= bounds.y1; y++) {
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      const p = y * w + x;
      const localMean = localMeans[p];
      const fineMean = fineMeans[p];
      const v = evalField[p];
      const drop = localMean - v;
      const fineDrop = fineMean - v;

      const isWeakLocal = drop >= lowDrop && v < localMean * Math.min(0.97, relDrop + 0.02);
      const isWeakFine = v < fineMean * (relDrop - 0.005) && fineDrop > lowDrop * 0.85 && drop >= lowDrop * 0.7;
      const isWeakGlobal = v < globalCap * 0.86 && drop >= lowDrop * 0.55;
      const paperDrop = bgPaperLevel - v;
      const isSolidInterior = v < globalCap * 0.82 && paperDrop >= Math.max(22, highDrop * 1.35);

      if (isWeakLocal || isWeakFine || isWeakGlobal || isSolidInterior) {
        weakMask[p] = 1;
        const isStrongLocal = drop >= highDrop && v < localMean * relDrop;
        const isStrongFine = fineDrop >= highDrop * 0.9 && drop >= lowDrop;
        const isStrongGlobal = v < globalCap * 0.72 && drop >= lowDrop;
        if (isStrongLocal || isStrongFine || isStrongGlobal || isSolidInterior) {
          strongMask[p] = 1;
        }
      }
    }
  }

  const { ids: wIds, info: wInfo } = components(weakMask, w, h, 1);
  if (wInfo.length > 0) {
    const keepWeak = new Uint8Array(wInfo.length);
    for (let p = 0; p < weakMask.length; p++) {
      if (strongMask[p] && wIds[p] >= 0) keepWeak[wIds[p]] = 1;
    }
    for (let p = 0; p < weakMask.length; p++) {
      if (weakMask[p] && keepWeak[wIds[p]]) mask[p] = 1;
    }
  }

  // On noisy photos, run topology-preserving 1px stroke gap healing without blunting corners;
  // skip entirely on clean digital artwork so corners & counters stay exact.
  const prepared = isCleanDigital ? mask : healMicroGaps1px(mask, w, h);
  if (!autoIsolate) return prepared;

  return isolatePrimaryCluster(prepared, w, h, detail);
}

/**
 * Topology-preserving 1-pixel gap healer: bridges 1px pen skips across opposite
 * 4-neighbors without filling concave corner tips or bridging parallel edges.
 */
function healMicroGaps1px(mask: Mask, w: number, h: number): Mask {
  const out = mask.slice();
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      if (mask[p]) continue;
      const l = mask[p - 1];
      const r = mask[p + 1];
      const u = mask[p - w];
      const d = mask[p + w];
      if ((l && r && (!u || !d || (u && d))) || (u && d && (!l || !r))) {
        out[p] = 1;
      }
    }
  }
  return out;
}

/** Scores a candidate cluster box + members by visual logo salience & structural intentionality. */
function scoreLogoCluster(
  mask: Mask,
  ids: Int32Array,
  w: number,
  h: number,
  keep: Uint8Array,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
  clusterArea: number,
  clusterTouchesBorder: boolean
): number {
  const bw = bx1 - bx0 + 1;
  const bh = by1 - by0 + 1;
  const minDim = Math.min(w, h) || 1;
  const maxSpan = Math.max(bw, bh);
  const r = maxSpan / minDim;

  // 1. Size salience: peak for marks spanning 8%..68% of canvas short side
  let sizeScore: number;
  if (r < 0.03) sizeScore = 0.05 + (r / 0.03) * 0.2;
  else if (r < 0.08) sizeScore = 0.25 + ((r - 0.03) / 0.05) * 0.65;
  else if (r <= 0.68) sizeScore = 0.92 + 0.1 * (1 - Math.abs(r - 0.34) / 0.34);
  else if (r <= 0.88) sizeScore = 0.92 * (1 - ((r - 0.68) / 0.2) * 0.55);
  else sizeScore = 0.24;

  // 2. Aspect ratio balance: penalize thin ruled lines/streaks, reward cohesive marks
  const aspect = Math.min(bw, bh) / Math.max(1, maxSpan);
  const aspectScore =
    aspect < 0.18
      ? 0.22 + aspect
      : aspect < 0.35
      ? 0.4 + ((aspect - 0.18) / 0.17) * 0.45
      : 0.85 + Math.min(0.25, (aspect - 0.35) * 0.38);

  // 3. Fill & stroke solidity inside the cluster's bounding box
  const rho = clusterArea / Math.max(1, bw * bh);
  const solidityScore =
    rho < 0.025
      ? 0.18
      : rho < 0.04
      ? 0.35 + ((rho - 0.025) / 0.015) * 0.45
      : rho <= 0.78
      ? 1.0
      : Math.max(0.45, 1.0 - (rho - 0.78) * 1.8);

  // 4. Structural intentionality: enclosed interior counter-holes & mirror symmetry
  const pad = 2;
  const lw = bw + pad * 2;
  const lh = bh + pad * 2;
  const localMask = new Uint8Array(lw * lh);
  for (let y = by0; y <= by1; y++) {
    const rowOff = y * w;
    const dstOff = (y - by0 + pad) * lw + pad - bx0;
    for (let x = bx0; x <= bx1; x++) {
      const p = rowOff + x;
      if (mask[p] && keep[ids[p]]) localMask[dstOff + x] = 1;
    }
  }

  const holeComps = components(localMask, lw, lh, 0).info;
  const minHoleArea = Math.max(6, Math.round(clusterArea * 0.006));
  let holeCount = 0;
  for (const hc of holeComps) {
    if (!hc.touchesBorder && hc.area >= minHoleArea) holeCount++;
  }
  const holeBonus = 1 + Math.min(3, holeCount) * 0.18;

  const sym = detectSymmetry(localMask, lw, lh, { x0: pad, y0: pad, x1: lw - pad - 1, y1: lh - pad - 1 });
  const bestSym = Math.max(sym.vScore, sym.hScore);
  const symBonus = 1 + Math.max(0, bestSym - 0.35) * 0.85;

  // 5. Soft centrality prior & border penalty
  const mcx = (bx0 + bx1) / 2, mcy = (by0 + by1) / 2;
  const maxDist = Math.hypot(w / 2, h / 2) || 1;
  const centrality = Math.max(0, 1 - Math.hypot(mcx - w / 2, mcy - h / 2) / maxDist);
  const centPrior = 0.58 + 0.42 * centrality;
  const borderPenalty = clusterTouchesBorder && clusterArea < w * h * 0.25 ? 0.45 : 1.0;
  const areaFactor = Math.pow(clusterArea / Math.max(1, w * h), 0.18);

  return sizeScore * aspectScore * solidityScore * holeBonus * symBonus * centPrior * borderPenalty * areaFactor;
}

/**
 * Finds the primary sign/logo component cluster on a clean or scrambled page
 * and zeroes out all unrelated scribbles, ruled lines, desk edges, and noise.
 */
function isolatePrimaryCluster(mask: Mask, w: number, h: number, detail: number): Mask {
  const { ids, info } = components(mask, w, h, 1);
  if (info.length === 0) return mask;

  const minDim = Math.min(w, h);
  const minCandArea = Math.max(5, Math.round(w * h * 0.00012));
  const candidates: number[] = [];

  for (let id = 0; id < info.length; id++) {
    const c = info[id];
    if (c.area < minCandArea) continue;
    const bw = c.x1 - c.x0 + 1;
    const bh = c.y1 - c.y0 + 1;
    const fillRatio = c.area / Math.max(1, bw * bh);
    // Reject full-bleed notebook frames & page-border boxes
    if (bw > w * 0.85 && bh > h * 0.85 && fillRatio < 0.08) continue;
    if (c.touchesBorder && (bw > w * 0.88 || bh > h * 0.88) && fillRatio < 0.12) continue;
    // Reject frame-hugging strips or full-border shadows (camera vignette, desk edge, page edge)
    const touchesMultipleBorders =
      (c.x0 <= 1 ? 1 : 0) + (c.y0 <= 1 ? 1 : 0) + (c.x1 >= w - 2 ? 1 : 0) + (c.y1 >= h - 2 ? 1 : 0);
    if (touchesMultipleBorders >= 2 && fillRatio < 0.25 && c.area < w * h * 0.35) continue;
    if (touchesMultipleBorders >= 2 && c.area < w * h * 0.35) continue;
    if (c.touchesBorder && ((bw > w * 0.6 && bh < h * 0.14) || (bh > h * 0.6 && bw < w * 0.14))) continue;
    // Reject components whose centre of mass sits right on the outer 4% margin
    const mcx = (c.x0 + c.x1) / 2, mcy = (c.y0 + c.y1) / 2;
    if (c.touchesBorder && (mcx < w * 0.04 || mcx > w * 0.96 || mcy < h * 0.04 || mcy > h * 0.96)) continue;
    candidates.push(id);
  }

  if (candidates.length === 0) return mask;

  // Evaluate up to top 18 components by area as bounded, non-chaining logo cluster seeds
  const byArea = [...candidates].sort((a, b) => info[b].area - info[a].area);
  const seeds = byArea.slice(0, 18);
  const seenClusterSigs = new Set<string>();
  let bestKeep: Uint8Array | null = null;
  let bestClusterScore = -1;

  for (const seedId of seeds) {
    const seed = info[seedId];
    const seedSpan = Math.max(24, Math.hypot(seed.x1 - seed.x0 + 1, seed.y1 - seed.y0 + 1));
    const partReach = Math.min(minDim * 0.055, Math.max(8, seedSpan * 0.15));
    const maxClusterSpan = Math.max(seedSpan, minDim * 0.72);
    const minPartArea = Math.max(4, Math.round(seed.area * 0.003 * (1.15 - detail / 100)));

    const keep = new Uint8Array(info.length);
    keep[seedId] = 1;
    let bx0 = seed.x0, by0 = seed.y0, bx1 = seed.x1, by1 = seed.y1;
    let clusterArea = seed.area;
    let touchesBorder = seed.touchesBorder;
    const members: number[] = [seedId];

    // Bounded non-chaining attachment: only check gap directly against `seed`
    for (const id of byArea) {
      if (id === seedId) continue;
      const c = info[id];
      const nested =
        c.x0 >= seed.x0 - 4 && c.x1 <= seed.x1 + 4 && c.y0 >= seed.y0 - 4 && c.y1 <= seed.y1 + 4;
      const overlaps =
        !(c.x1 < seed.x0 - 4 || c.x0 > seed.x1 + 4 || c.y1 < seed.y0 - 4 || c.y0 > seed.y1 + 4);
      if (!nested && c.area < minPartArea) continue;
      if (c.touchesBorder && c.area < seed.area * 0.25) continue;

      const gapX = Math.max(0, Math.max(c.x0 - seed.x1, seed.x0 - c.x1));
      const gapY = Math.max(0, Math.max(c.y0 - seed.y1, seed.y0 - c.y1));
      const gap = Math.hypot(gapX, gapY);

      if (nested || overlaps || (gap <= partReach && c.area <= seed.area * 2.5)) {
        const nx0 = Math.min(bx0, c.x0), ny0 = Math.min(by0, c.y0);
        const nx1 = Math.max(bx1, c.x1), ny1 = Math.max(by1, c.y1);
        const newSpan = Math.max(nx1 - nx0 + 1, ny1 - ny0 + 1);
        if (!nested && newSpan > maxClusterSpan) continue;
        keep[id] = 1;
        bx0 = nx0; by0 = ny0; bx1 = nx1; by1 = ny1;
        clusterArea += c.area;
        if (c.touchesBorder) touchesBorder = true;
        members.push(id);
      }
    }

    members.sort((a, b) => a - b);
    const sig = members.join(',');
    if (seenClusterSigs.has(sig)) continue;
    seenClusterSigs.add(sig);

    const score = scoreLogoCluster(mask, ids, w, h, keep, bx0, by0, bx1, by1, clusterArea, touchesBorder);
    if (score > bestClusterScore) {
      bestClusterScore = score;
      bestKeep = keep;
    }
  }

  if (!bestKeep) return mask;
  const out = new Uint8Array(w * h);
  for (let p = 0; p < mask.length; p++) {
    if (mask[p] && bestKeep[ids[p]]) out[p] = 1;
  }
  return out;
}

/**
 * Automatically detects the hand-drawn logo / sign in an image, isolates ONLY
 * that logo onto a clean transparent/paper canvas (wiping all surrounding
 * background noise, desk edges, and unrelated objects), and crops tightly to it.
 */
export function autoCutToSign(
  srcCanvas: HTMLCanvasElement
): {
  croppedDataUrl: string;
  isolatedMaskUrl: string;
  cropBox: { x: number; y: number; width: number; height: number };
  isolated: boolean;
} {
  const W = srcCanvas.width;
  const H = srcCanvas.height;
  const maxD = 720;
  const scale = Math.min(1, maxD / Math.max(W, H));
  const dw = Math.max(16, Math.round(W * scale));
  const dh = Math.max(16, Math.round(H * scale));

  const work = document.createElement('canvas');
  work.width = dw;
  work.height = dh;
  const wctx = work.getContext('2d', { willReadFrequently: true });
  if (!wctx) {
    const fallback = srcCanvas.toDataURL('image/png');
    return {
      croppedDataUrl: fallback,
      isolatedMaskUrl: fallback,
      cropBox: { x: 0, y: 0, width: W, height: H },
      isolated: false
    };
  }
  wctx.drawImage(srcCanvas, 0, 0, dw, dh);
  const imgData = wctx.getImageData(0, 0, dw, dh);
  const data = new Uint8ClampedArray(imgData.data);

  const alphaBg = hasAlpha(data);
  const border = estimateBorderColor(data, dw, dh);
  const borderLum = border.rgb.r * 0.299 + border.rgb.g * 0.587 + border.rgb.b * 0.114;

  // `extractSignMask` uses dual-scale illumination-normalised coverage directly (no pre-flatten needed).
  const mask = extractSignMask(data, dw, dh, 62, true);
  cleanMask(mask, dw, dh, Math.max(3, Math.round(dw * dh * 0.00035)), 6);

  const bb = maskBBox(mask, dw, dh);
  if (bb.area <= 0) {
    const fallback = srcCanvas.toDataURL('image/png');
    return {
      croppedDataUrl: fallback,
      isolatedMaskUrl: fallback,
      cropBox: { x: 0, y: 0, width: W, height: H },
      isolated: false
    };
  }

  // Map bounding box back to source coordinates with an 8% breathing margin
  const inv = 1 / scale;
  const rawX0 = bb.x0 * inv;
  const rawY0 = bb.y0 * inv;
  const rawW = Math.max(16, (bb.x1 - bb.x0 + 1) * inv);
  const rawH = Math.max(16, (bb.y1 - bb.y0 + 1) * inv);
  const pad = Math.round(Math.max(rawW, rawH) * 0.08);

  const cx = Math.max(0, Math.floor(rawX0 - pad));
  const cy = Math.max(0, Math.floor(rawY0 - pad));
  const cw = Math.min(W - cx, Math.ceil(rawW + pad * 2));
  const ch = Math.min(H - cy, Math.ceil(rawH + pad * 2));

  // Build isolated canvas containing ONLY the detected sign on a clean studio canvas
  // without creating any artificial paper-halo around the strokes.
  const outCanvas = document.createElement('canvas');
  outCanvas.width = cw;
  outCanvas.height = ch;
  const octx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!octx) {
    const fallback = srcCanvas.toDataURL('image/png');
    return {
      croppedDataUrl: fallback,
      isolatedMaskUrl: fallback,
      cropBox: { x: 0, y: 0, width: W, height: H },
      isolated: false
    };
  }
  octx.drawImage(srcCanvas, cx, cy, cw, ch, 0, 0, cw, ch);

  if (!alphaBg) {
    const cropImg = octx.getImageData(0, 0, cw, ch);
    const cd = cropImg.data;
    if (borderLum > 105) {
      flattenLighting(cd, cw, ch, borderLum);
    }
    // Distance transform from the isolated sign mask in downscaled space so we
    // keep the sign's natural anti-aliased edge (within 1.5px) and smoothly
    // fade out any unrelated background/clutter outside the sign to pure paper.
    const invMask = new Uint8Array(dw * dh);
    for (let i = 0; i < mask.length; i++) invMask[i] = mask[i] ? 0 : 1;
    const distFromSign = distanceTransform(invMask, dw, dh);
    const bgTarget = borderLum >= 105 ? 255 : 0;

    for (let y = 0; y < ch; y++) {
      const sy = Math.min(dh - 1, Math.max(0, Math.floor((cy + y) * scale)));
      for (let x = 0; x < cw; x++) {
        const sx = Math.min(dw - 1, Math.max(0, Math.floor((cx + x) * scale)));
        const d = distFromSign[sy * dw + sx];
        const idx = (y * cw + x) * 4;
        if (d > 2.2) {
          cd[idx] = bgTarget;
          cd[idx + 1] = bgTarget;
          cd[idx + 2] = bgTarget;
          cd[idx + 3] = 255;
        } else if (d > 0) {
          // Smoothly push paper pixels in the 2px transition zone to bgTarget
          // so there is never a dark paper halo around the ink.
          const t = Math.min(1, d / 2.2);
          cd[idx] = Math.round(cd[idx] * (1 - t) + bgTarget * t);
          cd[idx + 1] = Math.round(cd[idx + 1] * (1 - t) + bgTarget * t);
          cd[idx + 2] = Math.round(cd[idx + 2] * (1 - t) + bgTarget * t);
          cd[idx + 3] = 255;
        }
      }
    }
    octx.putImageData(cropImg, 0, 0);
  }
  const isolatedUrl = outCanvas.toDataURL('image/png');

  return {
    croppedDataUrl: isolatedUrl,
    isolatedMaskUrl: isolatedUrl,
    cropBox: { x: cx, y: cy, width: cw, height: ch },
    isolated: true
  };
}

/**
 * Smooth signed-distance field of a mask (positive inside, negative outside),
 * Gaussian-faired with `sigma`. Its zero iso-contour is a smooth, sub-pixel
 * version of the mask boundary with hand tremor and pixel stairs removed.
 */
export function sdfField(mask: Mask, w: number, h: number, sigma: number): Float32Array {
  const dtIn = distanceTransform(mask, w, h);
  const inv: Mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
  const dtOut = distanceTransform(inv, w, h);
  const sdf = new Float32Array(w * h);
  for (let i = 0; i < sdf.length; i++) {
    sdf[i] = mask[i] ? dtIn[i] - 0.5 : -(dtOut[i] - 0.5);
  }
  return blurField(sdf, w, h, sigma);
}

/**
 * Post-extraction morphological perfection pass for hand-drawn signs:
 * bridges tiny pen gaps (closing) and regularizes stroke edges via signed
 * distance fairing so shaky hand lines become bold, cohesive studio shapes.
 */
export function regularizeLogoMask(mask: Mask, w: number, h: number, smoothness: number): Mask {
  // 1. Morphological closing by 1px via distance field to heal micro-gaps in pen strokes.
  const dtIn = distanceTransform(mask, w, h);
  const inv: Mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
  const dtOut = distanceTransform(inv, w, h);

  // Signed distance field: positive inside, negative outside.
  const sdf = new Float32Array(w * h);
  for (let i = 0; i < sdf.length; i++) {
    sdf[i] = mask[i] ? dtIn[i] - 0.5 : -(dtOut[i] - 0.5);
  }

  const sigma = 0.65 + (smoothness / 100) * 1.45;
  const blurred = blurField(sdf, w, h, sigma);

  const out: Mask = new Uint8Array(w * h);
  // Slight negative bias (-0.12) gently thickens thin shaky pen strokes into confident logo strokes.
  for (let i = 0; i < out.length; i++) {
    out[i] = blurred[i] >= -0.12 ? 1 : 0;
  }
  return out;
}
