// Edge-preserving pre-processing, flat-interior perceptual sampling,
// anti-aliasing halo suppression, and per-layer sub-pixel coverage estimation.

import { labDist, rgbToOklab, type Cluster } from './color';
import { blurField, type Mask } from './raster';

/**
 * Estimates high-frequency noise (JPEG ringing / camera grain) via Laplacian
 * median-absolute-deviation over a stride grid. Returns 0 on clean digital art,
 * ~3..12 on compressed JPEGs and phone photos.
 */
export function estimateNoiseSigma(data: Uint8ClampedArray, w: number, h: number): number {
  const step = Math.max(2, Math.floor(Math.sqrt((w * h) / 16000)));
  const diffs: number[] = [];
  for (let y = 2; y < h - 2; y += step) {
    for (let x = 2; x < w - 2; x += step) {
      const p = (y * w + x) * 4;
      if (data[p + 3] < 200) continue;
      const c = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      const l = 0.299 * data[p - 4] + 0.587 * data[p - 3] + 0.114 * data[p - 2];
      const r = 0.299 * data[p + 4] + 0.587 * data[p + 5] + 0.114 * data[p + 6];
      const u = 0.299 * data[p - w * 4] + 0.587 * data[p - w * 4 + 1] + 0.114 * data[p - w * 4 + 2];
      const d = 0.299 * data[p + w * 4] + 0.587 * data[p + w * 4 + 1] + 0.114 * data[p + w * 4 + 2];
      // Ignore strong edges; measure noise on flat patches
      const grad = Math.abs(r - l) + Math.abs(d - u);
      if (grad > 35) continue;
      const lap = Math.abs(4 * c - l - r - u - d);
      diffs.push(lap);
    }
  }
  if (diffs.length < 32) return 0;
  diffs.sort((a, b) => a - b);
  const mad = diffs[Math.floor(diffs.length * 0.5)];
  // For Gaussian white noise sigma, median(|4c - l - r - u - d|) ≈ 0.6745 * sqrt(20) * sigma ≈ 3.016 * sigma
  return mad / 3.016;
}

/**
 * Fast edge-preserving bilateral filter on RGBA data.
 * Uses precomputed spatial and RGB-distance LUTs so flat regions (and JPEG blocks)
 * smooth cleanly while typography and crisp vector boundaries stay sharp.
 */
export function bilateralFilterRgba(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
  sigmaRange: number
): Uint8ClampedArray {
  if (radius <= 0 || sigmaRange <= 1) return new Uint8ClampedArray(src);
  const r = Math.min(3, Math.max(1, Math.round(radius)));
  const out = new Uint8ClampedArray(src.length);

  const side = r * 2 + 1;
  const spatial = new Float32Array(side * side);
  const sigmaS = Math.max(0.8, r * 0.85);
  const inv2S2 = 1 / (2 * sigmaS * sigmaS);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      spatial[(dy + r) * side + (dx + r)] = Math.exp(-(dx * dx + dy * dy) * inv2S2);
    }
  }

  // Range LUT indexed by Manhattan RGB diff (0..765) -> avoids Math.exp in inner loop
  const rangeLut = new Float32Array(766);
  const inv2R2 = 1 / (2 * (sigmaRange * 1.732) * (sigmaRange * 1.732));
  for (let d = 0; d < 766; d++) {
    rangeLut[d] = Math.exp(-(d * d) * inv2R2);
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const pi = (y * w + x) * 4;
      const a0 = src[pi + 3];
      if (a0 < 16) {
        out[pi] = src[pi]; out[pi + 1] = src[pi + 1]; out[pi + 2] = src[pi + 2]; out[pi + 3] = a0;
        continue;
      }
      const r0 = src[pi], g0 = src[pi + 1], b0 = src[pi + 2];
      let sr = 0, sg = 0, sb = 0, sw = 0;

      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy < 0 ? 0 : y + dy >= h ? h - 1 : y + dy;
        const rowOff = yy * w;
        const sRow = (dy + r) * side + r;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx < 0 ? 0 : x + dx >= w ? w - 1 : x + dx;
          const qi = (rowOff + xx) * 4;
          if (src[qi + 3] < 128) continue;
          const dr = src[qi] - r0;
          const dg = src[qi + 1] - g0;
          const db = src[qi + 2] - b0;
          const manh = (dr < 0 ? -dr : dr) + (dg < 0 ? -dg : dg) + (db < 0 ? -db : db);
          const wt = spatial[sRow + dx] * rangeLut[manh];
          sr += src[qi] * wt;
          sg += src[qi + 1] * wt;
          sb += src[qi + 2] * wt;
          sw += wt;
        }
      }

      if (sw > 1e-6) {
        out[pi] = Math.round(sr / sw);
        out[pi + 1] = Math.round(sg / sw);
        out[pi + 2] = Math.round(sb / sw);
      } else {
        out[pi] = r0; out[pi + 1] = g0; out[pi + 2] = b0;
      }
      out[pi + 3] = a0;
    }
  }
  return out;
}

/**
 * Samples opaque pixels into OKLab while suppressing high-gradient anti-aliased
 * edge transition pixels so k-means centroids land on true flat region colours
 * instead of creating muddy border-halo clusters.
 */
export function sampleInteriorLab(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  maxSamples = 28000,
  gradientCutoff = 28
): Float32Array {
  const total = w * h;
  // Uniform 2D grid stride covers top-to-bottom evenly with zero column aliasing or bottom truncation
  const gridStep = Math.max(1, Math.ceil(Math.sqrt(total / maxSamples)));
  const flat: number[] = [];
  const fallback: number[] = [];

  for (let y = 0; y < h; y += gridStep) {
    const row = y * w;
    for (let x = 0; x < w; x += gridStep) {
      const p = row + x;
      const i = p * 4;
      if (data[i + 3] < 180) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];

      let grad = 0;
      if (x > 0 && x < w - 1 && y > 0 && y < h - 1) {
        const il = i - 4, ir = i + 4, iu = i - w * 4, id = i + w * 4;
        grad =
          Math.abs(data[ir] - data[il]) +
          Math.abs(data[ir + 1] - data[il + 1]) +
          Math.abs(data[ir + 2] - data[il + 2]) +
          Math.abs(data[id] - data[iu]) +
          Math.abs(data[id + 1] - data[iu + 1]) +
          Math.abs(data[id + 2] - data[iu + 2]);
        grad /= 6;
      }

      const lab = rgbToOklab(r, g, b);
      let keepPixel = grad <= gradientCutoff;
      // Also preserve thin 1–3px dark ink outlines (local luminance troughs) and crisp highlights
      // (local luminance ridges), while continuing to skip monotonic anti-aliasing transition ramps.
      if (!keepPixel && x > 0 && x < w - 1 && y > 0 && y < h - 1) {
        const lC = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lC < 95 || lC > 210) {
          const il = i - 4, ir = i + 4, iu = i - w * 4, id = i + w * 4;
          const lL = 0.299 * data[il] + 0.587 * data[il + 1] + 0.114 * data[il + 2];
          const lR = 0.299 * data[ir] + 0.587 * data[ir + 1] + 0.114 * data[ir + 2];
          const lU = 0.299 * data[iu] + 0.587 * data[iu + 1] + 0.114 * data[iu + 2];
          const lD = 0.299 * data[id] + 0.587 * data[id + 1] + 0.114 * data[id + 2];
          let isExt =
            lC < 95
              ? (lC <= lL - 10 && lC <= lR - 10) || (lC <= lU - 10 && lC <= lD - 10)
              : (lC >= lL + 10 && lC >= lR + 10) || (lC >= lU + 10 && lC >= lD + 10);
          if (!isExt && x >= 2 && x < w - 2 && y >= 2 && y < h - 2) {
            const il2 = i - 8, ir2 = i + 8, iu2 = i - w * 8, id2 = i + w * 8;
            const lL2 = 0.299 * data[il2] + 0.587 * data[il2 + 1] + 0.114 * data[il2 + 2];
            const lR2 = 0.299 * data[ir2] + 0.587 * data[ir2 + 1] + 0.114 * data[ir2 + 2];
            const lU2 = 0.299 * data[iu2] + 0.587 * data[iu2 + 1] + 0.114 * data[iu2 + 2];
            const lD2 = 0.299 * data[id2] + 0.587 * data[id2 + 1] + 0.114 * data[id2 + 2];
            isExt =
              lC < 95
                ? (lC <= lL2 - 10 && lC <= lR2 - 10) || (lC <= lU2 - 10 && lC <= lD2 - 10)
                : (lC >= lL2 + 10 && lC >= lR2 + 10) || (lC >= lU2 + 10 && lC >= lD2 + 10);
          }
          if (isExt) keepPixel = true;
        }
      }
      if (keepPixel) {
        flat.push(lab[0], lab[1], lab[2]);
      } else {
        fallback.push(lab[0], lab[1], lab[2]);
      }
    }
  }

  // If image is dense texture with few flat regions, blend in fallback samples uniformly
  const source =
    flat.length < 600 * 3 && fallback.length > 0 ? flat.concat(fallback) : flat;
  const count = source.length / 3;
  if (count <= maxSamples) return new Float32Array(source);
  const out = new Float32Array(maxSamples * 3);
  for (let i = 0; i < maxSamples; i++) {
    const srcIdx = Math.floor((i * count) / maxSamples) * 3;
    out[i * 3] = source[srcIdx];
    out[i * 3 + 1] = source[srcIdx + 1];
    out[i * 3 + 2] = source[srcIdx + 2];
  }
  return out;
}

/**
 * Suppresses 1–2px anti-aliasing fringe labels at region boundaries:
 * 1. Cleans semi-transparent alpha edge matte fringes against the dominant interior cluster.
 * 2. If a boundary pixel's assigned cluster `c` lies approximately on the linear OKLab
 *    segment between two neighbouring clusters `A` and `B` (probing up to a 5×5 outer ring
 *    across 2px transitions), reassigns it to whichever of `A` or `B` is perceptually closer.
 */
export function suppressHaloLabels(
  data: Uint8ClampedArray,
  labels: Int16Array,
  w: number,
  h: number,
  clusters: Cluster[],
  bgIndex: number
): Int16Array {
  const k = clusters.length;
  if (k <= 1) return labels;
  const out = labels.slice();
  const counts = new Int32Array(k + 1);
  const counts5 = new Int32Array(k + 1);
  const hasTransparentBg = bgIndex === k;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      const self = labels[p];
      if (self === bgIndex || self < 0 || self >= k) continue;

      // Count 3×3 neighbourhood labels
      counts.fill(0);
      let sameCnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const rOff = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const nl = labels[rOff + x + dx];
          if (nl === self) sameCnt++;
          if (nl >= 0 && nl <= k) counts[nl]++;
        }
      }
      // Interior pixels with >= 5 same-label neighbours are real shapes, not 1–2px AA halos
      if (sameCnt >= 5) continue;

      // Find top two distinct neighbour labels different from self
      let n1 = -1, c1 = 0, n2 = -1, c2 = 0;
      for (let c = 0; c <= k; c++) {
        if (c === self || counts[c] === 0) continue;
        if (counts[c] > c1) { n2 = n1; c2 = c1; n1 = c; c1 = counts[c]; }
        else if (counts[c] > c2) { n2 = c; c2 = counts[c]; }
      }

      const pi = p * 4;
      // 1. Clean semi-transparent anti-aliased edge matte fringes on transparent assets
      if (hasTransparentBg && data[pi + 3] < 235 && n1 >= 0 && n1 < k && c1 >= 3) {
        out[p] = n1;
        continue;
      }

      if (k <= 2) continue;

      // 2. If 3×3 only caught one neighbour across a 2px AA transition, probe the 5×5 outer ring
      if ((n2 < 0 || c1 + c2 < 4) && x >= 2 && x < w - 2 && y >= 2 && y < h - 2) {
        counts5.fill(0);
        for (let c = 0; c <= k; c++) counts5[c] = counts[c];
        for (let dy = -2; dy <= 2; dy++) {
          const rOff = (y + dy) * w;
          for (let dx = -2; dx <= 2; dx++) {
            if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
            const nl = labels[rOff + x + dx];
            if (nl >= 0 && nl <= k) counts5[nl]++;
          }
        }
        n1 = -1; c1 = 0; n2 = -1; c2 = 0;
        for (let c = 0; c <= k; c++) {
          if (c === self || counts5[c] === 0) continue;
          if (counts5[c] > c1) { n2 = n1; c2 = c1; n1 = c; c1 = counts5[c]; }
          else if (counts5[c] > c2) { n2 = c; c2 = counts5[c]; }
        }
      }

      if (n1 < 0 || n2 < 0 || c1 + c2 < 4) continue;
      if (n1 >= k || n2 >= k) continue; // skip transparent sentinel

      // Test whether self cluster lies near the segment between clusters[n1] and clusters[n2] in OKLab
      const a = clusters[n1].lab;
      const b = clusters[n2].lab;
      const s = clusters[self].lab;
      const abL = b[0] - a[0], abA = b[1] - a[1], abB = b[2] - a[2];
      const ab2 = abL * abL + abA * abA + abB * abB;
      if (ab2 < 0.008) continue;

      const t = ((s[0] - a[0]) * abL + (s[1] - a[1]) * abA + (s[2] - a[2]) * abB) / ab2;
      if (t <= 0.08 || t >= 0.92) continue;

      const projL = a[0] + t * abL;
      const projA = a[1] + t * abA;
      const projB = a[2] + t * abB;
      const offDist = Math.hypot(s[0] - projL, s[1] - projA, s[2] - projB);
      const abLen = Math.sqrt(ab2);
      if (offDist > Math.max(0.032, abLen * 0.22)) continue;

      // Pixel is an anti-aliased transition halo: assign to whichever neighbour is closer to raw pixel OKLab
      const pixLab = rgbToOklab(data[pi], data[pi + 1], data[pi + 2]);
      const d1 = labDist(pixLab, a);
      const d2 = labDist(pixLab, b);
      out[p] = d1 <= d2 ? n1 : n2;
    }
  }
  return out;
}

/**
 * Computes a smooth 0..1 sub-pixel boundary coverage field for a multi-color stacked layer.
 * Interior pixels = 1.0, exterior pixels = 0.0, and 1px transition pixels are projected
 * in OKLab between the local foreground and background cluster colours so Potrace can
 * extract sub-pixel smooth curves on coloured illustrations as well as monochrome logos.
 */
export function buildLayerCoverage(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  layerMask: Mask,
  labels: Int16Array,
  clusters: Cluster[],
  bgIndex: number,
  smoothSigma = 0.45
): Float32Array {
  const n = w * h;
  const cov = new Float32Array(n);
  const k = clusters.length;
  let insideCnt = 0;
  let borderInsideCnt = 0;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      const inside = layerMask[p] === 1;
      if (inside) insideCnt++;

      // Fast interior / exterior check (4-neighbours)
      const isBorder =
        (x > 0 && (layerMask[p - 1] === 1) !== inside) ||
        (x < w - 1 && (layerMask[p + 1] === 1) !== inside) ||
        (y > 0 && (layerMask[p - w] === 1) !== inside) ||
        (y < h - 1 && (layerMask[p + w] === 1) !== inside);

      if (!isBorder) {
        cov[p] = inside ? 1 : 0;
        continue;
      }
      if (inside) borderInsideCnt++;

      // Find representative inside and outside cluster labels in 3×3 neighbourhood
      let inLbl = inside ? labels[p] : -1;
      let outLbl = !inside ? labels[p] : -1;
      if (inLbl < 0 || inLbl >= k || outLbl < 0 || outLbl >= k) {
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const np = yy * w + xx;
            const nl = labels[np];
            if (nl < 0 || nl >= k) continue;
            if (layerMask[np] === 1 && inLbl < 0) inLbl = nl;
            if (layerMask[np] === 0 && outLbl < 0) outLbl = nl;
          }
        }
      }

      // Handle transparent boundary cleanly via alpha channel
      const pi = p * 4;
      if (outLbl === bgIndex && data[pi + 3] < 250) {
        cov[p] = data[pi + 3] / 255;
        continue;
      }

      if (inLbl >= 0 && inLbl < k && outLbl >= 0 && outLbl < k && inLbl !== outLbl) {
        const cIn = clusters[inLbl].lab;
        const cOut = clusters[outLbl].lab;
        const pix = rgbToOklab(data[pi], data[pi + 1], data[pi + 2]);
        const dL = cIn[0] - cOut[0], dA = cIn[1] - cOut[1], dB = cIn[2] - cOut[2];
        const denom = dL * dL + dA * dA + dB * dB;
        if (denom > 1e-4) {
          const proj = ((pix[0] - cOut[0]) * dL + (pix[1] - cOut[1]) * dA + (pix[2] - cOut[2]) * dB) / denom;
          cov[p] = Math.max(0, Math.min(1, proj));
          continue;
        }
      }
      cov[p] = inside ? 1 : 0;
    }
  }
  // Skip Gaussian blur on thin 1–3px outline/stroke layers so thin ink ridges never pinch below 0.5
  const isThinLayer = insideCnt > 0 && borderInsideCnt / insideCnt >= 0.45;
  return smoothSigma >= 0.3 && !isThinLayer ? blurField(cov, w, h, smoothSigma) : cov;
}

/**
 * Topology-preserving 1px label spike cleaner for crisp illustrations:
 * strips isolated single-pixel AA specks without breaking 1–2px ink lines or blunting corners.
 */
export function cleanLabelSpikes(labels: Int16Array, w: number, h: number, k: number): Int16Array {
  const out = labels.slice();
  const votes = new Int32Array(k);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      const self = labels[p];
      if (self < 0 || self >= k) continue;
      let same4 = 0;
      if (labels[p - 1] === self) same4++;
      if (labels[p + 1] === self) same4++;
      if (labels[p - w] === self) same4++;
      if (labels[p + w] === self) same4++;

      votes.fill(0);
      let same8 = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const rOff = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nl = labels[rOff + x + dx];
          if (nl === self) same8++;
          else if (nl >= 0 && nl < k) votes[nl]++;
        }
      }
      let bestC = -1, bestCnt = 0;
      for (let c = 0; c < k; c++) {
        if (votes[c] > bestCnt) { bestCnt = votes[c]; bestC = c; }
      }
      if (bestC >= 0 && (same4 === 0 || (same8 <= 2 && bestCnt >= 5))) {
        out[p] = bestC;
      }
    }
  }
  return out;
}

/**
 * Returns true when `bgLab` surrounds the artwork like a true studio backdrop
 * (either >=45% on all 4 frame sides, or >=78% on at least 3 sides), so full-bleed
 * illustrations (e.g. top sky + bottom ground) never lose their sky.
 */
export function isFrameBackdrop(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  bgLab: [number, number, number]
): boolean {
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.015));
  const stepX = Math.max(1, Math.floor(w / 200));
  const stepY = Math.max(1, Math.floor(h / 200));
  const tol = 0.1;

  const evalSide = (x0: number, x1: number, sx: number, y0: number, y1: number, sy: number) => {
    let match = 0, total = 0;
    for (let y = y0; y <= y1; y += sy) {
      for (let x = x0; x <= x1; x += sx) {
        const i = (y * w + x) * 4;
        if (data[i + 3] < 128) continue;
        total++;
        const lab = rgbToOklab(data[i], data[i + 1], data[i + 2]);
        if (labDist(lab, bgLab) <= tol) match++;
      }
    }
    return total > 0 ? match / total : 0;
  };

  const top = evalSide(0, w - 1, stepX, 0, Math.min(h - 1, ring - 1), 1);
  const bot = evalSide(0, w - 1, stepX, Math.max(0, h - ring), h - 1, 1);
  const left = evalSide(0, Math.min(w - 1, ring - 1), 1, 0, h - 1, stepY);
  const right = evalSide(Math.max(0, w - ring), w - 1, 1, 0, h - 1, stepY);
  const sides = [top, bot, left, right];
  const midSides = sides.filter(s => s >= 0.45).length;
  const highSides = sides.filter(s => s >= 0.78).length;
  return midSides === 4 || highSides >= 3;
}
