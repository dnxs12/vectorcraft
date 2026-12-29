// Sub-pixel ink-coverage estimation (illumination-normalised, Adobe "Image Trace"-style).
//
// Instead of a binary threshold we estimate per-pixel ink *coverage* c in [0,1]:
//   1. Estimate the paper illumination map P(x,y) with a masked-normalised Gaussian
//      (ink pixels are excluded and inpainted from their paper neighbours, at two scales so
//      large solid marks still get a valid background).
//   2. Divide it out (n = v / P) -> paper == 1 regardless of shadows / vignette / gradients.
//   3. Map n to coverage using the measured ink core level k:  c = (1 - n) / (1 - k).
// The 0.5 iso-line of c is the true edge position independent of camera blur and
// anti-aliasing, so thresholding / up-sampling it gives sub-pixel accurate outlines.

import { blurField } from './raster';
import { estimateNoiseSigma } from './preprocess';

export interface CoverageResult {
  /** Ink coverage 0..1 (0 = paper, 1 = solid ink). */
  cov: Float32Array;
  /** Estimated paper illumination (same units as the luminance field, 0..255). */
  paper: Float32Array;
  /** Measured relative ink core level (0 = black ink on paper, 1 = no contrast). */
  inkLevel: number;
  /** Robust contrast between paper and ink core (0..1). Low => faint / blank input. */
  contrast: number;
  /** True when ink is lighter than the background (field was inverted). */
  inverted: boolean;
}

function otsuOf(f: Float32Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < f.length; i++) hist[Math.max(0, Math.min(255, Math.round(f[i])))]++;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = -1, thr = 128;
  const total = f.length;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  values.sort((a, b) => a - b);
  return values[Math.min(values.length - 1, Math.max(0, Math.floor(values.length * q)))];
}

/** Luminance-ish field where 0 = strongest ink, 255 = paper. Colour ink gets a saturation boost. */
export function inkField(data: Uint8ClampedArray, w: number, h: number): { f: Float32Array; inverted: boolean } {
  const n = w * h;
  const lumArr = new Float32Array(n);
  const satArr = new Float32Array(n);
  // Border luminance decides polarity (dark ink on light paper vs light ink on dark board).
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    lumArr[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    satArr[p] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  // Polarity: majority tone of the image (paper is the dominant tone).
  const sorted = Array.from({ length: Math.min(n, 4000) }, (_, k) => lumArr[Math.floor((k / 4000) * n)]).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 200;
  const inverted = median < 105;
  const f = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    f[p] = inverted
      ? Math.min(255, Math.max(0, 255 - lumArr[p] - satArr[p] * 0.45))
      : Math.max(0, lumArr[p] - satArr[p] * 0.45);
  }
  return { f, inverted };
}

/**
 * Builds an S-times up-sampled binary mask whose edges follow the 0.5 iso-line of the
 * (bilinearly interpolated) coverage field => sub-pixel accurate outlines for Potrace.
 * The cleaned 1x mask is authoritative for topology: 1px-eroded core is forced solid,
 * and nothing outside its 1px dilation may be ink.
 */
export function buildHiResMask(
  mask: Uint8Array,
  cov: Float32Array,
  w: number,
  h: number,
  S: number,
  thr = 0.5
): Uint8Array {
  const W = w * S, H = h * S;
  const hi = new Uint8Array(W * H);

  // 3x3 dilation / erosion of the clean mask
  const allowed = new Uint8Array(w * h);
  const core = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let any = 0, all = 1;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          if (mask[yy * w + xx]) any = 1; else all = 0;
        }
      }
      allowed[y * w + x] = any;
      core[y * w + x] = all;
    }
  }

  for (let Y = 0; Y < H; Y++) {
    const fy = (Y + 0.5) / S - 0.5;
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(fy)));
    const y1 = Math.min(h - 1, y0 + 1);
    const ty = Math.min(1, Math.max(0, fy - y0));
    const py = Math.min(h - 1, Math.floor(Y / S));
    for (let X = 0; X < W; X++) {
      const px = Math.min(w - 1, Math.floor(X / S));
      const pi = py * w + px;
      if (!allowed[pi]) continue;
      if (core[pi]) { hi[Y * W + X] = 1; continue; }
      const fx = (X + 0.5) / S - 0.5;
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(fx)));
      const x1 = Math.min(w - 1, x0 + 1);
      const tx = Math.min(1, Math.max(0, fx - x0));
      const v =
        (cov[y0 * w + x0] * (1 - tx) + cov[y0 * w + x1] * tx) * (1 - ty) +
        (cov[y1 * w + x0] * (1 - tx) + cov[y1 * w + x1] * tx) * ty;
      if (v >= thr) hi[Y * W + X] = 1;
    }
  }
  return hi;
}

/** Chooses an up-sampling factor that keeps the hi-res lattice under ~12M pixels. */
export function pickUpscale(w: number, h: number): number {
  const px = w * h;
  if (px <= 160_000) return 4;
  if (px <= 1_300_000) return 3;
  if (px <= 3_000_000) return 2;
  return 1;
}

/**
 * Checks whether the coverage field carries genuine fractional anti-aliasing / blur
 * along the mask's boundary. On 1-bit aliased rasters (hard 0/1 edges), upsampling
 * a step function by S× splits every 1px stair-step into S×S corners and defeats
 * Potrace's ±0.5px optimal-polygon corridor, so S=1 should be used instead.
 */
export function hasSubpixelEdge(
  mask: Uint8Array,
  cov: Float32Array,
  w: number,
  h: number
): boolean {
  let bnd = 0;
  let frac = 0;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      const m = mask[p];
      if (
        m !== mask[p - 1] ||
        m !== mask[p + 1] ||
        m !== mask[p - w] ||
        m !== mask[p + w]
      ) {
        bnd++;
        const c = cov[p];
        if (c > 0.06 && c < 0.94) frac++;
      }
    }
  }
  return bnd > 0 && frac / bnd >= 0.22;
}

export function estimateCoverage(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  opts?: { prefilterSigma?: number }
): CoverageResult {
  const n = w * h;
  const { f: raw, inverted } = inkField(data, w, h);
  const noise = opts?.prefilterSigma !== undefined ? 0 : estimateNoiseSigma(data, w, h);
  const sigma = opts?.prefilterSigma ?? (noise < 1.2 ? 0 : Math.min(0.6, 0.28 + noise * 0.04));
  const f = sigma >= 0.3 ? blurField(raw, w, h, sigma) : raw;

  const T = otsuOf(f);
  // Strict paper weights: only clearly-paper pixels contribute to the illumination estimate.
  const paperCut = T + (255 - T) * 0.32;
  const wgt = new Float32Array(n);
  const fw = new Float32Array(n);
  let paperCount = 0;
  for (let p = 0; p < n; p++) {
    if (f[p] >= paperCut) { wgt[p] = 1; fw[p] = f[p]; paperCount++; }
  }
  const globalPaper = (() => {
    if (!paperCount) return Math.max(200, T + 30);
    const vals: number[] = [];
    const step = Math.max(1, Math.floor(paperCount / 5000));
    let c = 0;
    for (let p = 0; p < n; p++) if (wgt[p]) { if (c++ % step === 0) vals.push(f[p]); }
    return quantile(vals, 0.5);
  })();

  const minDim = Math.min(w, h);
  const s1 = Math.max(6, minDim * 0.03);
  const s2 = s1 * 3.2;
  const num1 = blurField(fw, w, h, s1), den1 = blurField(wgt, w, h, s1);
  const num2 = blurField(fw, w, h, s2), den2 = blurField(wgt, w, h, s2);
  const paper = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const d1 = den1[p], d2 = den2[p];
    let v: number;
    if (d1 > 0.12) v = num1[p] / d1;
    else if (d2 > 0.03) v = num2[p] / d2;
    else v = globalPaper;
    // blend toward coarse estimate when the fine one is poorly supported
    if (d1 > 0.02 && d1 <= 0.12 && d2 > 0.03) {
      const t = (d1 - 0.02) / 0.1;
      v = (num1[p] / d1) * t + (num2[p] / d2) * (1 - t);
    }
    paper[p] = Math.max(60, v);
  }

  // Normalise: paper -> 1.0
  const norm = new Float32Array(n);
  for (let p = 0; p < n; p++) norm[p] = f[p] / paper[p];

  // Ink core level: dark-tail of pixels that are clearly ink (below the Otsu threshold).
  const inkVals: number[] = [];
  let inkCount = 0;
  for (let p = 0; p < n; p++) if (f[p] < T) inkCount++;
  const step = Math.max(1, Math.floor(inkCount / 8000));
  let c = 0;
  for (let p = 0; p < n; p++) if (f[p] < T && c++ % step === 0) inkVals.push(norm[p]);
  let k = inkVals.length ? quantile(inkVals, 0.12) : 0.5;
  k = Math.max(0, Math.min(0.78, k));
  const contrast = 1 - k;

  const cov = new Float32Array(n);
  if (contrast < 0.06) return { cov, paper, inkLevel: k, contrast, inverted };
  const inv = 1 / (1 - k);
  for (let p = 0; p < n; p++) {
    const v = (1 - norm[p]) * inv;
    cov[p] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return { cov, paper, inkLevel: k, contrast, inverted };
}
