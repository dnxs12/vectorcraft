// Deterministic computer-vision image analyzer & smart preset mapper.
// Extracts downsampled (nearest-neighbor) perceptual OKLab colour distributions,
// edge-excluded gradient / texture / noise metrics, JPEG blockiness, and
// backdrop characteristics in <15ms to classify the image archetype and compute
// optimal vectorization parameters.

import { labDist, rgbToOklab } from './color';
import { estimateNoiseSigma } from './preprocess';
import { components, estimateBorderColor } from './raster';
import {
  DEFAULT_ILLUSTRATION_SETTINGS,
  DEFAULT_LOGO_SETTINGS,
  type EngineSettings,
  type QualityPresetId,
  type RenderOptions
} from './types';

export type ImageArchetype = 'monochrome' | 'flat-logo' | 'illustration' | 'photo';

export interface ImageMetrics {
  width: number;
  height: number;
  alphaRatio: number;
  semiAlphaRatio: number;
  hasTransparency: boolean;
  borderDominantShare: number;
  borderLumaStd: number;
  borderChromaMean: number;
  bgUniform: boolean;
  isDarkBackdrop: boolean;
  hasPaperGradient: boolean;
  hasDeskBorder: boolean;
  noiseSigma: number;
  jpegBlockiness: number;
  flatRatio: number;
  edgeDensity: number;
  edgeSharpness: number;
  trueSmoothGradientRatio: number;
  chromaticGradientRatio: number;
  textureRatio: number;
  uniqueQuantizedColors: number;
  colorEntropy: number;
  peakCount: number;
  fgPeakCount: number;
  chromaPeakCount: number;
  topPeakCoverage: number;
  saturatedPixelRatio: number;
  fgChromaMean: number;
  fgHueDiversity: number;
  photoScore: number;
  shouldIsolateSign: boolean;
}

export interface AutoDetectResult {
  archetype: ImageArchetype;
  nothingDetected: boolean;
  label: string;
  preset: QualityPresetId;
  confidence: number;
  metrics: ImageMetrics;
  settings: EngineSettings;
  renderOpts: Partial<RenderOptions>;
  timeMs: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// Precomputed sRGB -> linear LUT for zero-allocation OKLab conversion
const SRGB_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const labDistSq = (a0: number, a1: number, a2: number, b0: number, b1: number, b2: number) => {
  const d0 = a0 - b0, d1 = a1 - b1, d2 = a2 - b2;
  return d0 * d0 + d1 * d1 + d2 * d2;
};

/** Measures 8×8 JPEG DCT block-boundary discontinuity relative to block interiors on native resolution. */
function measureJpegBlockiness(data: Uint8ClampedArray, w: number, h: number): number {
  if (w < 32 || h < 32) return 0;
  const lumAt = (x: number, y: number): number => {
    const i = (y * w + x) * 4;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };
  const stepY = Math.max(2, Math.floor(h / 96));
  const stepX = Math.max(2, Math.floor(w / 96));

  let bndSum = 0, bndCnt = 0;
  let midSum = 0, midCnt = 0;

  for (let y = 4; y < h - 4; y += stepY) {
    for (let x = 8; x < w - 4; x += 8) {
      const i0 = (y * w + x - 1) * 4;
      const i1 = (y * w + x) * 4;
      if (data[i0 + 3] < 220 || data[i1 + 3] < 220) continue;
      const diffBnd = Math.abs(lumAt(x, y) - lumAt(x - 1, y));
      // Check adjacent local span so real object borders don't pollute block metric
      const spanBnd = Math.abs(lumAt(x + 2, y) - lumAt(x - 3, y));
      if (diffBnd < 26 && spanBnd < 32) {
        bndSum += diffBnd;
        bndCnt++;
      }

      const mx = x + 4;
      if (mx < w - 2) {
        const m0 = (y * w + mx - 1) * 4;
        const m1 = (y * w + mx) * 4;
        if (data[m0 + 3] >= 220 && data[m1 + 3] >= 220) {
          const diffMid = Math.abs(lumAt(mx, y) - lumAt(mx - 1, y));
          const spanMid = Math.abs(lumAt(mx + 2, y) - lumAt(mx - 3, y));
          if (diffMid < 26 && spanMid < 32) {
            midSum += diffMid;
            midCnt++;
          }
        }
      }
      if (bndCnt >= 4000) break;
    }
    if (bndCnt >= 4000) break;
  }

  for (let x = 4; x < w - 4; x += stepX) {
    for (let y = 8; y < h - 4; y += 8) {
      const i0 = ((y - 1) * w + x) * 4;
      const i1 = (y * w + x) * 4;
      if (data[i0 + 3] < 220 || data[i1 + 3] < 220) continue;
      const diffBnd = Math.abs(lumAt(x, y) - lumAt(x, y - 1));
      const spanBnd = Math.abs(lumAt(x, y + 2) - lumAt(x, y - 3));
      if (diffBnd < 26 && spanBnd < 32) {
        bndSum += diffBnd;
        bndCnt++;
      }

      const my = y + 4;
      if (my < h - 2) {
        const m0 = ((my - 1) * w + x) * 4;
        const m1 = (my * w + x) * 4;
        if (data[m0 + 3] >= 220 && data[m1 + 3] >= 220) {
          const diffMid = Math.abs(lumAt(x, my) - lumAt(x, my - 1));
          const spanMid = Math.abs(lumAt(x, my + 2) - lumAt(x, my - 3));
          if (diffMid < 26 && spanMid < 32) {
            midSum += diffMid;
            midCnt++;
          }
        }
      }
      if (bndCnt >= 8000) break;
    }
    if (bndCnt >= 8000) break;
  }

  if (bndCnt < 32 || midCnt < 32) return 0;
  const bndMean = bndSum / bndCnt;
  const midMean = midSum / midCnt;
  if (bndMean <= midMean + 0.25) return 0;
  return (bndMean - midMean) / Math.max(1.2, midMean);
}

/** Nearest-neighbor downsample to keep exact unblended colors (prevents bilinear AA halo artifacts). */
function downsampleNearest(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  maxDim = 256
): { buf: Uint8ClampedArray; dw: number; dh: number } {
  const top = Math.max(w, h);
  if (top <= maxDim) return { buf: data, dw: w, dh: h };
  const scale = maxDim / top;
  const dw = Math.max(16, Math.round(w * scale));
  const dh = Math.max(16, Math.round(h * scale));
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / dh));
    const sRow = sy * w;
    const dRow = y * dw;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(w - 1, Math.floor(((x + 0.5) * w) / dw));
      const si = (sRow + sx) * 4;
      const di = (dRow + x) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = data[si + 3];
    }
  }
  return { buf: out, dw, dh };
}

interface ColorPeak {
  lab: [number, number, number];
  count: number;
  chroma: number;
}

interface PeakStats {
  uniqueQuantizedColors: number;
  colorEntropy: number;
  peaks: ColorPeak[];
  topPeakCoverage: number;
}

/** Builds fine (24³) entropy/unique histograms and coarse (16³) mode-seeking OKLab color peaks. */
function analyzeOklabHistogram(
  labL: Float32Array,
  labA: Float32Array,
  labB: Float32Array,
  indices: number[],
  noiseSigma: number,
  hasPaperGradient: boolean
): PeakStats {
  const total = indices.length;
  if (total === 0) {
    return { uniqueQuantizedColors: 0, colorEntropy: 0, peaks: [], topPeakCoverage: 1 };
  }

  // Fine 24×24×24 OKLab bins for Shannon entropy and unique color count
  const fineSize = 24;
  const fineCounts = new Int32Array(fineSize * fineSize * fineSize);
  const clampBin = (v: number, lo: number, hi: number, bins: number) =>
    Math.max(0, Math.min(bins - 1, Math.floor(((v - lo) / (hi - lo)) * bins)));

  // Coarse 16×16×16 OKLab bins accumulating exact sums for centroid accuracy
  const cSize = 16;
  const cCounts = new Int32Array(cSize * cSize * cSize);
  const cSumL = new Float64Array(cSize * cSize * cSize);
  const cSumA = new Float64Array(cSize * cSize * cSize);
  const cSumB = new Float64Array(cSize * cSize * cSize);

  for (let k = 0; k < total; k++) {
    const p = indices[k];
    const L = labL[p];
    const A = labA[p];
    const B = labB[p];

    const fL = clampBin(L, 0, 1, fineSize);
    const fA = clampBin(A, -0.36, 0.36, fineSize);
    const fB = clampBin(B, -0.36, 0.36, fineSize);
    fineCounts[(fL * fineSize + fA) * fineSize + fB]++;

    const bL = clampBin(L, 0, 1, cSize);
    const bA = clampBin(A, -0.36, 0.36, cSize);
    const bB = clampBin(B, -0.36, 0.36, cSize);
    const ci = (bL * cSize + bA) * cSize + bB;
    cCounts[ci]++;
    cSumL[ci] += L;
    cSumA[ci] += A;
    cSumB[ci] += B;
  }

  let colorEntropy = 0;
  let uniqueQuantizedColors = 0;
  const uniqCutoff = Math.max(2, total * 0.0015);
  for (let i = 0; i < fineCounts.length; i++) {
    const cnt = fineCounts[i];
    if (cnt <= 0) continue;
    const prob = cnt / total;
    colorEntropy -= prob * Math.log2(prob);
    if (cnt >= uniqCutoff) uniqueQuantizedColors++;
  }

  interface BinEntry {
    lab: [number, number, number];
    count: number;
    chroma: number;
  }
  const bins: BinEntry[] = [];
  for (let i = 0; i < cCounts.length; i++) {
    const cnt = cCounts[i];
    if (cnt <= 0) continue;
    const mL = cSumL[i] / cnt;
    const mA = cSumA[i] / cnt;
    const mB = cSumB[i] / cnt;
    bins.push({ lab: [mL, mA, mB], count: cnt, chroma: Math.hypot(mA, mB) });
  }
  bins.sort((a, b) => b.count - a.count);

  const mergeRadius = noiseSigma >= 2.2 || hasPaperGradient ? 0.088 : 0.068;
  const peaks: ColorPeak[] = [];

  for (const bin of bins) {
    const share = bin.count / total;
    let nearestIdx = -1;
    let nearestDist = Infinity;
    for (let i = 0; i < peaks.length; i++) {
      const d = labDist(bin.lab, peaks[i].lab);
      if (d < nearestDist) {
        nearestDist = d;
        nearestIdx = i;
      }
    }

    if (nearestIdx !== -1 && nearestDist < mergeRadius) {
      // Absorb tight neighbors so cluster center locks onto mode without shifting across gradients
      if (nearestDist < mergeRadius * 0.72) {
        const pk = peaks[nearestIdx];
        const nextCount = pk.count + bin.count;
        pk.lab = [
          (pk.lab[0] * pk.count + bin.lab[0] * bin.count) / nextCount,
          (pk.lab[1] * pk.count + bin.lab[1] * bin.count) / nextCount,
          (pk.lab[2] * pk.count + bin.lab[2] * bin.count) / nextCount
        ];
        pk.count = nextCount;
        pk.chroma = Math.hypot(pk.lab[1], pk.lab[2]);
      }
      continue;
    }

    const minShare = bin.chroma >= 0.075 ? 0.0008 : 0.0022;
    if ((share >= minShare && bin.count >= 2) || peaks.length === 0) {
      if (peaks.length < 28) {
        peaks.push({ lab: bin.lab, count: bin.count, chroma: bin.chroma });
      }
    }
  }

  // Compute how much of the interior image is concentrated in tight flat modes (small spheres around top modes)
  const covRad = noiseSigma >= 2.2 ? 0.062 : 0.048;
  const topCount = Math.min(8, peaks.length);
  let covered = 0;
  for (const bin of bins) {
    for (let i = 0; i < topCount; i++) {
      if (labDist(bin.lab, peaks[i].lab) <= covRad) {
        covered += bin.count;
        break;
      }
    }
  }

  return {
    uniqueQuantizedColors,
    colorEntropy,
    peaks,
    topPeakCoverage: clamp(covered / total, 0, 1)
  };
}

/**
 * Pure, deterministic pixel-level analyzer (runs in ms on CPU without DOM dependencies).
 */
export function analyzeImageBuffer(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  overrides?: { noiseSigma?: number; jpegBlockiness?: number; origW?: number; origH?: number }
): AutoDetectResult {
  const t0 = performance.now();

  // 1. Native-resolution strided noise & 8×8 JPEG blockiness
  const noiseSigma = overrides?.noiseSigma ?? estimateNoiseSigma(data, w, h);
  const jpegBlockiness = overrides?.jpegBlockiness ?? measureJpegBlockiness(data, w, h);

  // 2. Nearest-neighbor downsampling to <=160px max side (~25k px -> ~5ms analysis without AA blending)
  const { buf, dw, dh } = downsampleNearest(data, w, h, 160);
  const N = dw * dh;

  // 3. Alpha channel analysis & per-pixel OKLab / luma caches (zero-allocation inline conversion)
  const isOpq = new Uint8Array(N);
  const lum = new Float32Array(N);
  const labL = new Float32Array(N);
  const labA = new Float32Array(N);
  const labB = new Float32Array(N);
  const chroma = new Float32Array(N);

  let transparentCount = 0;
  let semiAlphaCount = 0;
  let opaqueCount = 0;
  let saturatedCount = 0;

  for (let p = 0; p < N; p++) {
    const i = p * 4;
    const a = buf[i + 3];
    if (a < 200) transparentCount++;
    if (a >= 16 && a <= 239) semiAlphaCount++;
    if (a >= 220) {
      isOpq[p] = 1;
      opaqueCount++;
      const r = buf[i], g = buf[i + 1], b = buf[i + 2];
      lum[p] = 0.299 * r + 0.587 * g + 0.114 * b;
      const lr = SRGB_LIN[r], lg = SRGB_LIN[g], lb = SRGB_LIN[b];
      const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
      const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
      const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
      const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
      const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
      const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
      labL[p] = L;
      labA[p] = A;
      labB[p] = B;
      const ch = Math.hypot(A, B);
      chroma[p] = ch;
      if (ch >= 0.055) saturatedCount++;
    }
  }

  const alphaRatio = transparentCount / N;
  const semiAlphaRatio = semiAlphaCount / N;
  const hasTransparency = alphaRatio >= 0.03;

  // Fallback for near-empty / fully transparent canvas
  if (opaqueCount < 16) {
    const metrics: ImageMetrics = {
      width: overrides?.origW ?? w, height: overrides?.origH ?? h, alphaRatio, semiAlphaRatio, hasTransparency,
      borderDominantShare: 0, borderLumaStd: 0, borderChromaMean: 0,
      bgUniform: true, isDarkBackdrop: false, hasPaperGradient: false, hasDeskBorder: false,
      noiseSigma, jpegBlockiness, flatRatio: 1, edgeDensity: 0, edgeSharpness: 1,
      trueSmoothGradientRatio: 0, chromaticGradientRatio: 0, textureRatio: 0,
      uniqueQuantizedColors: 1, colorEntropy: 0, peakCount: 1, fgPeakCount: 1,
      chromaPeakCount: 0, topPeakCoverage: 1, saturatedPixelRatio: 0,
      fgChromaMean: 0, fgHueDiversity: 0, photoScore: 0, shouldIsolateSign: false
    };
    return {
      archetype: 'monochrome',
      nothingDetected: true,
      label: 'Original image',
      preset: 'logo',
      confidence: 1,
      metrics,
      settings: { ...DEFAULT_LOGO_SETTINGS, autoIsolateSign: false, removeBackground: false },
      renderOpts: { monochrome: false, invertMono: false, solidBackdrop: false, padding: null },
      timeMs: Math.round(performance.now() - t0)
    };
  }

  const saturatedPixelRatio = saturatedCount / opaqueCount;

  // 4. Border, backdrop, desk frame & paper gradient analysis
  const borderEst = estimateBorderColor(buf, dw, dh);
  let borderLab: [number, number, number] = borderEst.lab;
  let borderDominantShare = borderEst.share;

  const borderIdx: number[] = [];
  let borderChromaSum = 0;
  const ring = Math.max(2, Math.round(Math.min(dw, dh) * 0.015));
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      if (x >= ring && x < dw - ring && y >= ring && y < dh - ring) continue;
      const p = y * dw + x;
      if (!isOpq[p]) continue;
      borderIdx.push(p);
      borderChromaSum += chroma[p];
    }
  }
  let borderLumaStd = 0;
  let borderMedianLum = 255;
  let borderChromaMean = 0;
  if (borderIdx.length > 0) {
    let mean = 0;
    for (const p of borderIdx) mean += lum[p];
    mean /= borderIdx.length;
    let varSum = 0;
    for (const p of borderIdx) { const d = lum[p] - mean; varSum += d * d; }
    borderLumaStd = Math.sqrt(varSum / borderIdx.length);
    borderChromaMean = borderChromaSum / borderIdx.length;

    const sortedIdx = [...borderIdx].sort((a, b) => lum[a] - lum[b]);
    const midP = sortedIdx[sortedIdx.length >> 1];
    borderMedianLum = lum[midP];

    // Robust border median OKLab (immune to k-means over-splitting noisy white borders)
    const medLab: [number, number, number] = [labL[midP], labA[midP], labB[midP]];
    const bTol = 0.075 + Math.min(0.04, noiseSigma * 0.008);
    const bTolSq = bTol * bTol;
    let matchCnt = 0;
    let sL = 0, sA = 0, sB = 0;
    for (const p of borderIdx) {
      if (labDistSq(labL[p], labA[p], labB[p], medLab[0], medLab[1], medLab[2]) <= bTolSq) {
        matchCnt++;
        sL += labL[p];
        sA += labA[p];
        sB += labB[p];
      }
    }
    const robustShare = matchCnt / borderIdx.length;
    if (robustShare >= borderDominantShare) {
      borderDominantShare = robustShare;
      if (matchCnt > 0) borderLab = [sL / matchCnt, sA / matchCnt, sB / matchCnt];
    }
  }

  const isDarkBackdrop = !hasTransparency && borderMedianLum < 105;
  const bgUniform =
    hasTransparency ||
    (borderDominantShare >= 0.65 && borderLumaStd <= Math.max(15, 4 + noiseSigma * 2.8));

  // Detect dark desk margins around a lighter paper interior (using median interior luma so white-on-black logos never false-trigger)
  let hasDeskBorder = false;
  if (!hasTransparency) {
    const pad = Math.max(2, Math.floor(Math.min(dw, dh) * 0.02));
    const samplePatch = (x0: number, y0: number) => {
      let s = 0, c = 0;
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          const px = clamp(x0 + dx, 0, dw - 1);
          const py = clamp(y0 + dy, 0, dh - 1);
          const p = py * dw + px;
          if (isOpq[p]) { s += lum[p]; c++; }
        }
      }
      return c > 0 ? s / c : 255;
    };
    const cTL = samplePatch(pad, pad);
    const cTR = samplePatch(dw - 3 - pad, pad);
    const cBL = samplePatch(pad, dh - 3 - pad);
    const cBR = samplePatch(dw - 3 - pad, dh - 3 - pad);
    const cornerMax = Math.max(cTL, cTR, cBL, cBR);
    const cornerLum = (cTL + cTR + cBL + cBR) * 0.25;

    const rx = Math.floor(dw * 0.18), ry = Math.floor(dh * 0.18);
    const cx = dw >> 1, cy = dh >> 1;
    const cenHist = new Uint32Array(256);
    let cenCnt = 0;
    for (let y = cy - ry; y <= cy + ry; y += 2) {
      for (let x = cx - rx; x <= cx + rx; x += 2) {
        const p = y * dw + x;
        if (isOpq[p]) {
          cenHist[Math.max(0, Math.min(255, Math.round(lum[p])))]++;
          cenCnt++;
        }
      }
    }
    let centerMedianLum = 200;
    if (cenCnt > 0) {
      let acc = 0;
      const target = cenCnt >> 1;
      for (let b = 0; b < 256; b++) {
        acc += cenHist[b];
        if (acc >= target) { centerMedianLum = b; break; }
      }
    }
    hasDeskBorder =
      cornerMax < 142 &&
      centerMedianLum >= 155 &&
      centerMedianLum - cornerLum > 35;
  }

  // Detect uneven lighting/shadow across warm/neutral paper quadrants via O(256) luma histograms
  const qHists = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const qCounts = [0, 0, 0, 0];
  let paperCount = 0;
  const halfW = dw >> 1, halfH = dh >> 1;
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const p = y * dw + x;
      if (buf[p * 4 + 3] < 220) continue;
      if (labL[p] > 0.56 && chroma[p] < 0.075) {
        paperCount++;
        const qi = (y >= halfH ? 2 : 0) + (x >= halfW ? 1 : 0);
        const lb = Math.max(0, Math.min(255, Math.round(lum[p])));
        qHists[qi][lb]++;
        qCounts[qi]++;
      }
    }
  }
  const paperShare = paperCount / opaqueCount;
  const qMeds: number[] = [];
  for (let qi = 0; qi < 4; qi++) {
    const cnt = qCounts[qi];
    if (cnt < 20) continue;
    const target = cnt >> 1;
    let acc = 0;
    const hq = qHists[qi];
    for (let b = 0; b < 256; b++) {
      acc += hq[b];
      if (acc >= target) { qMeds.push(b); break; }
    }
  }
  const quadrantLumaSpan = qMeds.length >= 2 ? Math.max(...qMeds) - Math.min(...qMeds) : 0;
  const hasPaperGradient =
    !hasTransparency &&
    paperShare >= 0.40 &&
    (quadrantLumaSpan >= 9 ||
      (borderLumaStd >= Math.max(5.5, noiseSigma * 2.2 + 2.5) && borderChromaMean < 0.068));

  // 5. Sobel & multi-scale gradient analysis with strict 2px AA edge exclusion
  const G = new Float32Array(N);
  const gxL = new Float32Array(N);
  const gyL = new Float32Array(N);
  const magL = new Float32Array(N);
  const validPx = new Uint8Array(N);

  for (let y = 1; y < dh - 1; y++) {
    const row = y * dw;
    for (let x = 1; x < dw - 1; x++) {
      const p = row + x;
      const tl = p - dw - 1, tc = p - dw, tr = p - dw + 1;
      const ml = p - 1, mr = p + 1;
      const bl = p + dw - 1, bc = p + dw, br = p + dw + 1;
      if (
        hasTransparency &&
        !(isOpq[p] && isOpq[tl] && isOpq[tc] && isOpq[tr] && isOpq[ml] && isOpq[mr] && isOpq[bl] && isOpq[bc] && isOpq[br])
      ) {
        continue;
      }
      if (!hasTransparency && !isOpq[p]) continue;
      validPx[p] = 1;

      const tl4 = tl * 4, tc4 = tc * 4, tr4 = tr * 4;
      const ml4 = ml * 4, mr4 = mr * 4;
      const bl4 = bl * 4, bc4 = bc * 4, br4 = br * 4;

      const rx = (buf[tr4] + 2 * buf[mr4] + buf[br4] - buf[tl4] - 2 * buf[ml4] - buf[bl4]) * 0.25;
      const ry = (buf[bl4] + 2 * buf[bc4] + buf[br4] - buf[tl4] - 2 * buf[tc4] - buf[tr4]) * 0.25;
      const gx = (buf[tr4 + 1] + 2 * buf[mr4 + 1] + buf[br4 + 1] - buf[tl4 + 1] - 2 * buf[ml4 + 1] - buf[bl4 + 1]) * 0.25;
      const gy = (buf[bl4 + 1] + 2 * buf[bc4 + 1] + buf[br4 + 1] - buf[tl4 + 1] - 2 * buf[tc4 + 1] - buf[tr4 + 1]) * 0.25;
      const bx = (buf[tr4 + 2] + 2 * buf[mr4 + 2] + buf[br4 + 2] - buf[tl4 + 2] - 2 * buf[ml4 + 2] - buf[bl4 + 2]) * 0.25;
      const by = (buf[bl4 + 2] + 2 * buf[bc4 + 2] + buf[br4 + 2] - buf[tl4 + 2] - 2 * buf[tc4 + 2] - buf[tr4 + 2]) * 0.25;
      G[p] = Math.sqrt(Math.max(rx * rx + ry * ry, gx * gx + gy * gy, bx * bx + by * by));

      const ldx = (lum[tr] + 2 * lum[mr] + lum[br] - lum[tl] - 2 * lum[ml] - lum[bl]) * 0.25;
      const ldy = (lum[bl] + 2 * lum[bc] + lum[br] - lum[tl] - 2 * lum[tc] - lum[tr]) * 0.25;
      gxL[p] = ldx;
      gyL[p] = ldy;
      magL[p] = Math.hypot(ldx, ldy);
    }
  }

  const effNoise = Math.max(noiseSigma, jpegBlockiness * 8);
  const flatThr = Math.max(5.5, 4.5 + effNoise * 1.45);
  const edgeThr = Math.max(24, 22 + effNoise * 2.2);
  const sharpMask = new Uint8Array(N);
  for (let p = 0; p < N; p++) if (validPx[p] && G[p] >= edgeThr) sharpMask[p] = 1;

  // Separable 2px dilation of sharpMask so anti-aliased fringe transitions around crisp shapes are excluded
  const dilH = new Uint8Array(N);
  for (let y = 0; y < dh; y++) {
    const row = y * dw;
    for (let x = 0; x < dw; x++) {
      if (
        sharpMask[row + x] ||
        (x >= 1 && sharpMask[row + x - 1]) ||
        (x >= 2 && sharpMask[row + x - 2]) ||
        (x + 1 < dw && sharpMask[row + x + 1]) ||
        (x + 2 < dw && sharpMask[row + x + 2])
      ) {
        dilH[row + x] = 1;
      }
    }
  }
  const nearSharpEdge = new Uint8Array(N);
  for (let y = 0; y < dh; y++) {
    const row = y * dw;
    for (let x = 0; x < dw; x++) {
      const p = row + x;
      if (
        dilH[p] ||
        (y >= 1 && dilH[p - dw]) ||
        (y >= 2 && dilH[p - 2 * dw]) ||
        (y + 1 < dh && dilH[p + dw]) ||
        (y + 2 < dh && dilH[p + 2 * dw])
      ) {
        nearSharpEdge[p] = 1;
      }
    }
  }

  // 3×3 smoothed RGB averages to measure broad coherent gradients without noise inflation
  const boxR = new Float32Array(N);
  const boxG = new Float32Array(N);
  const boxB = new Float32Array(N);
  const boxValid = new Uint8Array(N);
  for (let y = 1; y < dh - 1; y++) {
    const row = y * dw;
    for (let x = 1; x < dw - 1; x++) {
      const p = row + x;
      if (!validPx[p]) continue;
      const tl = p - dw - 1, tc = p - dw, tr = p - dw + 1;
      const ml = p - 1, mr = p + 1;
      const bl = p + dw - 1, bc = p + dw, br = p + dw + 1;
      if (
        nearSharpEdge[p] || nearSharpEdge[tl] || nearSharpEdge[tc] || nearSharpEdge[tr] ||
        nearSharpEdge[ml] || nearSharpEdge[mr] || nearSharpEdge[bl] || nearSharpEdge[bc] || nearSharpEdge[br] ||
        !isOpq[p] || !isOpq[tl] || !isOpq[tc] || !isOpq[tr] || !isOpq[ml] || !isOpq[mr] || !isOpq[bl] || !isOpq[bc] || !isOpq[br]
      ) {
        continue;
      }
      const p4 = p * 4, tl4 = tl * 4, tc4 = tc * 4, tr4 = tr * 4;
      const ml4 = ml * 4, mr4 = mr * 4, bl4 = bl * 4, bc4 = bc * 4, br4 = br * 4;
      boxR[p] = (buf[tl4] + buf[tc4] + buf[tr4] + buf[ml4] + buf[p4] + buf[mr4] + buf[bl4] + buf[bc4] + buf[br4]) / 9;
      boxG[p] = (buf[tl4 + 1] + buf[tc4 + 1] + buf[tr4 + 1] + buf[ml4 + 1] + buf[p4 + 1] + buf[mr4 + 1] + buf[bl4 + 1] + buf[bc4 + 1] + buf[br4 + 1]) / 9;
      boxB[p] = (buf[tl4 + 2] + buf[tc4 + 2] + buf[tr4 + 2] + buf[ml4 + 2] + buf[p4 + 2] + buf[mr4 + 2] + buf[bl4 + 2] + buf[bc4 + 2] + buf[br4 + 2]) / 9;
      boxValid[p] = 1;
    }
  }

  let flatCount = 0;
  let sharpCount = 0;
  let nearEdgeSoftCount = 0;
  let smoothGradCount = 0;
  let chromaGradCount = 0;
  let textureCount = 0;

  for (let y = 1; y < dh - 1; y++) {
    for (let x = 1; x < dw - 1; x++) {
      const p = y * dw + x;
      if (!validPx[p]) continue;
      if (sharpMask[p]) {
        sharpCount++;
        continue;
      }
      if (nearSharpEdge[p]) {
        if (G[p] >= flatThr) nearEdgeSoftCount++;
        continue;
      }

      // Compute multi-scale monotonic wide gradient across ±6px of edge-free 3×3 box averages
      // (sustained monotonic slope distinguishes true smooth gradients from 8×8 JPEG block oscillation)
      let wideGrad = false;
      if (boxValid[p] && x >= 7 && x < dw - 7 && y >= 7 && y < dh - 7) {
        const pL = y * dw + (x - 6), pR = y * dw + (x + 6);
        const pU = (y - 6) * dw + x, pD = (y + 6) * dw + x;
        if (boxValid[pL] && boxValid[pR] && boxValid[pU] && boxValid[pD]) {
          const slopeThr = Math.max(2.0, 1.3 + effNoise * 0.36);
          const spanThr = slopeThr * 2.2;
          const mono = (a: number, m: number, b: number) => {
            const d1 = m - a, d2 = b - m;
            return (
              Math.abs(b - a) >= spanThr &&
              d1 * d2 > 0 &&
              Math.abs(d1) >= slopeThr * 0.7 &&
              Math.abs(d2) >= slopeThr * 0.7
            );
          };
          wideGrad =
            mono(boxR[pL], boxR[p], boxR[pR]) ||
            mono(boxG[pL], boxG[p], boxG[pR]) ||
            mono(boxB[pL], boxB[p], boxB[pR]) ||
            mono(boxR[pU], boxR[p], boxR[pD]) ||
            mono(boxG[pU], boxG[p], boxG[pD]) ||
            mono(boxB[pU], boxB[p], boxB[pD]);
        }
      }

      if (G[p] >= flatThr) {
        let sx = 0, sy = 0, sm = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const rOff = (y + dy) * dw;
          for (let dx = -1; dx <= 1; dx++) {
            const np = rOff + x + dx;
            sx += gxL[np];
            sy += gyL[np];
            sm += magL[np];
          }
        }
        const coh = Math.hypot(sx, sy) / (sm + 1e-6);
        if (coh >= 0.55) {
          smoothGradCount++;
          const isPaper = labL[p] > 0.56 && chroma[p] < 0.075;
          if (chroma[p] > 0.048 || !isPaper) chromaGradCount++;
        } else if (coh < 0.45) {
          textureCount++;
        }
      } else if (wideGrad) {
        // Gentle slow-varying monotonic gradient (sky / sunset) missed by 3×3 Sobel
        smoothGradCount++;
        const isPaper = labL[p] > 0.56 && chroma[p] < 0.075;
        if (chroma[p] > 0.048 || !isPaper) chromaGradCount++;
      } else {
        flatCount++;
      }
    }
  }

  const flatRatio = flatCount / opaqueCount;
  const edgeDensity = sharpCount / opaqueCount;
  const edgeSharpness =
    sharpCount + nearEdgeSoftCount > 0 ? sharpCount / (sharpCount + nearEdgeSoftCount) : 1;
  const trueSmoothGradientRatio = smoothGradCount / opaqueCount;
  const chromaticGradientRatio = chromaGradCount / opaqueCount;
  const textureRatio = textureCount / opaqueCount;

  // 6. Perceptual OKLab interior histogram & mode-seeking peaks
  const interiorIdx: number[] = [];
  for (let p = 0; p < N; p++) {
    if (buf[p * 4 + 3] >= 220 && !nearSharpEdge[p] && G[p] < edgeThr) {
      interiorIdx.push(p);
    }
  }
  if (interiorIdx.length < opaqueCount * 0.15) {
    interiorIdx.length = 0;
    for (let p = 0; p < N; p++) if (buf[p * 4 + 3] >= 220) interiorIdx.push(p);
  }

  const hist = analyzeOklabHistogram(labL, labA, labB, interiorIdx, noiseSigma, hasPaperGradient);
  const peaks = hist.peaks;

  // Separate background / paper-shadow peaks from foreground subject peaks
  const isBgPeak = new Uint8Array(peaks.length);
  for (let i = 0; i < peaks.length; i++) {
    const pk = peaks[i];
    if (!hasTransparency && (bgUniform || hasPaperGradient)) {
      const dBorder = labDist(pk.lab, borderLab);
      if (dBorder <= 0.105) {
        isBgPeak[i] = 1;
        continue;
      }
      if (hasPaperGradient) {
        // Collapse shaded/uneven warm/neutral paper gradient peaks into background
        const isPaperBand = pk.lab[0] > 0.56 && pk.chroma < 0.075;
        const closeHue = Math.hypot(pk.lab[1] - borderLab[1], pk.lab[2] - borderLab[2]) <= 0.06;
        if (isPaperBand && Math.abs(pk.lab[0] - borderLab[0]) <= 0.24 && closeHue) {
          isBgPeak[i] = 1;
        }
      }
    }
  }

  const fgPeaks = peaks.filter((_, i) => !isBgPeak[i]);
  const fgPeakCount = Math.max(1, fgPeaks.length);
  let chromaPeakCount = 0;
  let fgWeightSum = 0;
  let fgChromaWeighted = 0;
  for (const pk of fgPeaks) {
    if (pk.chroma >= 0.052) chromaPeakCount++;
    fgChromaWeighted += pk.chroma * pk.count;
    fgWeightSum += pk.count;
  }
  const fgChromaMean = fgWeightSum > 0 ? fgChromaWeighted / fgWeightSum : 0;

  // Foreground hue diversity across 12 (30°) hue sectors
  const hueBins = new Int32Array(12);
  let fgPixelTotal = 0;
  const bL = borderLab[0], bA = borderLab[1], bB = borderLab[2];
  for (let k = 0; k < interiorIdx.length; k++) {
    const p = interiorIdx[k];
    if (!hasTransparency && (bgUniform || hasPaperGradient)) {
      if (labDistSq(labL[p], labA[p], labB[p], bL, bA, bB) <= 0.11 * 0.11) continue;
    }
    fgPixelTotal++;
    if (chroma[p] >= 0.055) {
      const ang = Math.atan2(labB[p], labA[p]);
      const bin = clamp(Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 12), 0, 11);
      hueBins[bin]++;
    }
  }
  let fgHueDiversity = 0;
  const hueMin = Math.max(2, fgPixelTotal * 0.003);
  for (let b = 0; b < 12; b++) if (hueBins[b] >= hueMin) fgHueDiversity++;

  // 7. Continuous photo likelihood score + archetype classification
  const photoScore =
    0.28 * clamp((hist.colorEntropy - 2.6) / 2.0, 0, 1) +
    0.26 * clamp((trueSmoothGradientRatio - 0.08) / 0.28, 0, 1) +
    0.20 * clamp((0.88 - hist.topPeakCoverage) / 0.35, 0, 1) +
    0.14 * clamp((hist.uniqueQuantizedColors - 14) / 24, 0, 1) +
    0.12 * clamp((textureRatio + (bgUniform ? 0 : 0.25)) / 0.45, 0, 1);

  let archetype: ImageArchetype;
  const isPureAchromatic =
    chromaPeakCount === 0 &&
    saturatedPixelRatio < 0.018 &&
    fgPeakCount <= 2 &&
    trueSmoothGradientRatio < 0.25 &&
    hist.colorEntropy < 2.6;
  const isSingleInkPaperSketch =
    fgPeakCount <= 1 &&
    chromaticGradientRatio < 0.08 &&
    (hasPaperGradient || hasDeskBorder || noiseSigma >= 0.9 || fgChromaMean < 0.135);

  const isNoisyFlatLogo =
    bgUniform &&
    fgPeakCount <= 6 &&
    hist.topPeakCoverage >= 0.85 &&
    hist.colorEntropy < 2.6 &&
    hist.uniqueQuantizedColors <= 16 &&
    trueSmoothGradientRatio < 0.12 &&
    chromaticGradientRatio < 0.08;

  if (isPureAchromatic || isSingleInkPaperSketch) {
    archetype = 'monochrome';
  } else if (
    !isNoisyFlatLogo &&
    ((trueSmoothGradientRatio >= 0.16 && hist.colorEntropy >= 2.8 && (chromaticGradientRatio >= 0.12 || !bgUniform)) ||
      (hist.colorEntropy >= 3.5 && hist.uniqueQuantizedColors >= 18) ||
      photoScore >= 0.52)
  ) {
    archetype = 'photo';
  } else if (
    fgPeakCount <= 6 &&
    peaks.length <= 8 &&
    hist.topPeakCoverage >= 0.85 &&
    trueSmoothGradientRatio < 0.12 &&
    hist.colorEntropy < 3.1 &&
    hist.uniqueQuantizedColors <= 20
  ) {
    archetype = 'flat-logo';
  } else {
    archetype = 'illustration';
  }

  // 8. Check whether monochrome artwork has peripheral scribbles/clutter needing isolation
  let shouldIsolateSign = false;
  if (archetype === 'monochrome') {
    if (hasPaperGradient || hasDeskBorder || noiseSigma >= 1.2 || !bgUniform) {
      shouldIsolateSign = true;
    } else if (!hasTransparency) {
      const inkMask = new Uint8Array(N);
      const bSq = 0.14 * 0.14;
      for (let p = 0; p < N; p++) {
        if (buf[p * 4 + 3] < 200) continue;
        if (labDistSq(labL[p], labA[p], labB[p], bL, bA, bB) > bSq) inkMask[p] = 1;
      }
      const { info } = components(inkMask, dw, dh, 1);
      const hasBorderClutter = info.some(c => c.touchesBorder && c.area >= 4 && c.area < N * 0.12);
      if (hasBorderClutter) {
        shouldIsolateSign = true;
      } else if (info.length >= 4) {
        const sorted = [...info].sort((a, b) => b.area - a.area);
        const main = sorted[0];
        const mCx = (main.x0 + main.x1) * 0.5;
        const mCy = (main.y0 + main.y1) * 0.5;
        const mainSpan = Math.max(24, Math.hypot(main.x1 - main.x0 + 1, main.y1 - main.y0 + 1));
        const hasFarClutter = sorted.slice(1).some(c => {
          if (c.area < 4) return false;
          const cx = (c.x0 + c.x1) * 0.5;
          const cy = (c.y0 + c.y1) * 0.5;
          return Math.hypot(cx - mCx, cy - mCy) > mainSpan * 1.15 && c.area < main.area * 0.45;
        });
        if (hasFarClutter) shouldIsolateSign = true;
      }
    }
  }

  const metrics: ImageMetrics = {
    width: overrides?.origW ?? w,
    height: overrides?.origH ?? h,
    alphaRatio,
    semiAlphaRatio,
    hasTransparency,
    borderDominantShare,
    borderLumaStd,
    borderChromaMean,
    bgUniform,
    isDarkBackdrop,
    hasPaperGradient,
    hasDeskBorder,
    noiseSigma,
    jpegBlockiness,
    flatRatio,
    edgeDensity,
    edgeSharpness,
    trueSmoothGradientRatio,
    chromaticGradientRatio,
    textureRatio,
    uniqueQuantizedColors: hist.uniqueQuantizedColors,
    colorEntropy: hist.colorEntropy,
    peakCount: peaks.length,
    fgPeakCount,
    chromaPeakCount,
    topPeakCoverage: hist.topPeakCoverage,
    saturatedPixelRatio,
    fgChromaMean,
    fgHueDiversity,
    photoScore,
    shouldIsolateSign
  };

  // If no distinct foreground region, edge structure, or continuous gradient exists, keep the normal image as-is
  const nothingDetected =
    fgPeaks.length === 0 && edgeDensity < 0.002 && trueSmoothGradientRatio < 0.04;
  if (nothingDetected) {
    return {
      archetype: 'monochrome',
      nothingDetected: true,
      label: 'Original image',
      preset: 'logo',
      confidence: 1,
      metrics,
      settings: { ...DEFAULT_LOGO_SETTINGS, autoIsolateSign: false, removeBackground: false },
      renderOpts: { monochrome: false, invertMono: false, solidBackdrop: false, padding: null },
      timeMs: Math.round(performance.now() - t0)
    };
  }

  return mapMetricsToSettings(archetype, metrics, Math.round(performance.now() - t0));
}

function mapMetricsToSettings(
  archetype: ImageArchetype,
  m: ImageMetrics,
  timeMs: number
): AutoDetectResult {
  const hasCompressionOrGrain = m.noiseSigma >= 0.8 || m.jpegBlockiness >= 0.08;
  const computeDenoise = (arch: ImageArchetype): number => {
    if (!hasCompressionOrGrain) {
      if (arch === 'monochrome') return 0;
      if (arch === 'flat-logo') return 12;
      if (arch === 'illustration') return 18;
      return 28;
    }
    const base = clamp(Math.round(18 + m.noiseSigma * 7.5 + m.jpegBlockiness * 60), 20, 82);
    return arch === 'photo' ? clamp(base + 6, 28, 84) : base;
  };

  if (archetype === 'monochrome') {
    const isSketch = m.hasPaperGradient || m.hasDeskBorder || m.noiseSigma >= 1.2;
    const denoise = computeDenoise('monochrome');
    const settings: EngineSettings = {
      ...DEFAULT_LOGO_SETTINGS,
      mode: 'logo',
      preset: 'logo',
      monochrome: true,
      invertMono: m.isDarkBackdrop,
      autoIsolateSign: m.shouldIsolateSign,
      perfectLogo: true,
      flattenLighting: m.hasPaperGradient || m.hasDeskBorder || !m.bgUniform,
      colors: 0,
      detail: isSketch ? clamp(Math.round(64 - m.noiseSigma * 2), 48, 66) : 74,
      smoothness: isSketch ? 66 : 50,
      corners: isSketch ? 56 : clamp(Math.round(64 + m.edgeSharpness * 16), 64, 80),
      geometry: isSketch ? 76 : 70,
      symmetry: 'auto',
      lineMode: 'fill',
      removeBackground: true,
      denoise,
      topology: 'stacked'
    };
    const label = isSketch
      ? 'Hand-drawn sketch'
      : m.edgeDensity > 0.12
      ? 'Monochrome line art'
      : 'Monochrome logo';
    const confidence = clamp(0.85 + (1 - m.saturatedPixelRatio) * 0.13, 0.72, 0.99);

    return {
      archetype,
      nothingDetected: false,
      label,
      preset: 'logo',
      confidence,
      metrics: m,
      settings,
      renderOpts: {
        monochrome: true,
        invertMono: m.isDarkBackdrop,
        solidBackdrop: !m.hasTransparency,
        padding: 0.1
      },
      timeMs
    };
  }

  if (archetype === 'flat-logo') {
    const fgColors = clamp(m.fgPeakCount, 1, 7);
    const denoise = computeDenoise('flat-logo');
    const settings: EngineSettings = {
      ...DEFAULT_ILLUSTRATION_SETTINGS,
      mode: fgColors <= 3 ? 'logo' : 'trace',
      preset: 'logo',
      monochrome: false,
      invertMono: false,
      autoIsolateSign: false,
      perfectLogo: false,
      geometry: fgColors <= 3 ? 52 : 0,
      symmetry: 'off',
      colors: fgColors,
      detail: clamp(Math.round(76 - m.noiseSigma * 3.5), 56, 80),
      smoothness: clamp(Math.round(48 + m.noiseSigma * 2), 44, 60),
      corners: clamp(Math.round(62 + m.edgeSharpness * 14), 60, 76),
      lineMode: 'fill',
      removeBackground: m.hasTransparency || m.bgUniform,
      flattenLighting: false,
      denoise,
      topology: 'stacked'
    };
    const confidence = clamp(0.72 + m.topPeakCoverage * 0.25, 0.7, 0.98);

    return {
      archetype,
      nothingDetected: false,
      label: `${fgColors}-colour flat logo`,
      preset: 'logo',
      confidence,
      metrics: m,
      settings,
      renderOpts: {
        monochrome: false,
        invertMono: false,
        solidBackdrop: false,
        padding: 0.08
      },
      timeMs
    };
  }

  if (archetype === 'illustration') {
    const fgColors = clamp(Math.round(m.fgPeakCount + Math.min(3, m.trueSmoothGradientRatio * 14)), 6, 14);
    const denoise = computeDenoise('illustration');
    const settings: EngineSettings = {
      ...DEFAULT_ILLUSTRATION_SETTINGS,
      mode: 'trace',
      preset: 'illustration',
      monochrome: false,
      invertMono: false,
      autoIsolateSign: false,
      perfectLogo: false,
      geometry: 0,
      symmetry: 'off',
      colors: fgColors,
      detail: clamp(Math.round(74 - m.noiseSigma * 2.5), 58, 82),
      smoothness: clamp(Math.round(46 + m.noiseSigma * 2), 42, 58),
      corners: clamp(Math.round(54 + m.edgeSharpness * 12), 52, 68),
      lineMode: 'fill',
      removeBackground: m.hasTransparency || (m.bgUniform && m.borderDominantShare >= 0.72),
      flattenLighting: false,
      denoise,
      topology: 'stacked'
    };
    const confidence = clamp(0.75 + (1 - Math.abs(m.photoScore - 0.35)) * 0.2, 0.68, 0.95);

    return {
      archetype,
      nothingDetected: false,
      label: `${fgColors}-colour illustration`,
      preset: 'illustration',
      confidence,
      metrics: m,
      settings,
      renderOpts: {
        monochrome: false,
        invertMono: false,
        solidBackdrop: false,
        padding: null
      },
      timeMs
    };
  }

  // Rich multi-tone illustration / shaded scene
  const photoColors = clamp(
    Math.round(10 + m.colorEntropy * 1.4 + Math.min(4, m.uniqueQuantizedColors / 20)),
    10,
    20
  );
  const denoise = computeDenoise('photo');
  const settings: EngineSettings = {
    ...DEFAULT_ILLUSTRATION_SETTINGS,
    mode: 'trace',
    preset: 'illustration',
    monochrome: false,
    invertMono: false,
    autoIsolateSign: false,
    perfectLogo: false,
    geometry: 0,
    symmetry: 'off',
    colors: photoColors,
    detail: clamp(Math.round(76 - m.noiseSigma * 2), 62, 82),
    smoothness: clamp(Math.round(42 + m.noiseSigma * 2), 38, 56),
    corners: clamp(Math.round(46 + m.edgeSharpness * 10), 44, 58),
    lineMode: 'fill',
    removeBackground: m.hasTransparency,
    flattenLighting: false,
    denoise,
    topology: 'stacked'
  };
  const confidence = clamp(0.7 + m.photoScore * 0.28, 0.7, 0.98);

  return {
    archetype: 'photo',
    nothingDetected: false,
    label: `${photoColors}-colour photo`,
    preset: 'illustration',
    confidence,
    metrics: m,
    settings,
    renderOpts: {
      monochrome: false,
      invertMono: false,
      solidBackdrop: false,
      padding: null
    },
    timeMs
  };
}

/** Browser canvas wrapper running `analyzeImageBuffer` on an HTMLCanvasElement. */
export function autoDetectFromCanvas(srcCanvas: HTMLCanvasElement): AutoDetectResult {
  const W = srcCanvas.width || 256;
  const H = srcCanvas.height || 256;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });

  // Measure native noise & 8×8 JPEG blockiness on an 8px-aligned native tile (avoids scaling misalignment)
  let nativeNoise: number | undefined;
  let nativeBlockiness: number | undefined;
  if (srcCtx && W >= 16 && H >= 16) {
    if (Math.max(W, H) <= 512) {
      const nativeImg = srcCtx.getImageData(0, 0, W, H);
      return analyzeImageBuffer(nativeImg.data, W, H);
    }
    const tw = Math.min(W, 384);
    const th = Math.min(H, 384);
    const ox = Math.floor(Math.max(0, (W - tw) / 2) / 8) * 8;
    const oy = Math.floor(Math.max(0, (H - th) / 2) / 8) * 8;
    const tile = srcCtx.getImageData(ox, oy, tw, th);
    nativeNoise = estimateNoiseSigma(tile.data, tw, th);
    nativeBlockiness = measureJpegBlockiness(tile.data, tw, th);
  }

  const maxD = 256;
  const scale = Math.min(1, maxD / Math.max(W, H));
  const dw = Math.max(16, Math.round(W * scale));
  const dh = Math.max(16, Math.round(H * scale));
  const work = document.createElement('canvas');
  work.width = dw;
  work.height = dh;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    const empty = new Uint8ClampedArray(16 * 16 * 4);
    return analyzeImageBuffer(empty, 16, 16);
  }
  // Nearest-neighbor scaling avoids synthesizing blended border colors before analysis
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(srcCanvas, 0, 0, dw, dh);
  const imgData = ctx.getImageData(0, 0, dw, dh);
  return analyzeImageBuffer(imgData.data, dw, dh, {
    noiseSigma: nativeNoise,
    jpegBlockiness: nativeBlockiness,
    origW: W,
    origH: H
  });
}

/**
 * Estimates the natural foreground cluster count for Path B when `settings.colors === 0` (Auto).
 */
export function estimateOptimalColorCount(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  removeBackground: boolean,
  hasAlphaBg: boolean
): number {
  const res = analyzeImageBuffer(data, w, h);
  const m = res.metrics;
  let k = m.fgPeakCount;
  if (m.trueSmoothGradientRatio >= 0.14 || m.colorEntropy >= 3.2) {
    k = Math.round(k + Math.min(6, m.colorEntropy * 1.1));
  }
  const totalK = removeBackground && !hasAlphaBg && m.bgUniform ? k + 1 : k;
  return clamp(totalK, 2, 20);
}
