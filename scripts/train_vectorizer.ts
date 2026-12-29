/**
 * Adobe-Level Vectorizer Training & Benchmark Suite
 * --------------------------------------------------
 * Evaluates VectorCraft's Potrace + Primitive + Curve engine end-to-end across
 * 16 diverse ground-truth logo archetypes (clean geometric, organic curves,
 * monograms, mixed corners/curves, counter-holes, and noisy uneven paper).
 * Runs coordinate-descent optimization over `TRAINED_POTRACE_WEIGHTS` to
 * maximize Mask IoU and minimize sub-pixel boundary error & segment overhead.
 *
 * Usage:
 *   ./node_modules/.bin/jiti scripts/train_vectorizer.ts
 */

import { TRAINED_POTRACE_WEIGHTS, type TrainedPotraceWeights } from '../src/engine/potrace';
import { vectorizeImage } from '../src/engine/vectorize';
import { DEFAULT_LOGO_SETTINGS, type Contour, type LogoDoc, type Pt } from '../src/engine/types';

interface SampleCase {
  name: string;
  w: number;
  h: number;
  rgba: Uint8ClampedArray;
  gtMask: Uint8Array;
  gtBnd: Pt[];
}

function evalCubic(t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt {
  const s = 1 - t;
  const s2 = s * s, t2 = t * t;
  const c0 = s2 * s, c1 = 3 * s2 * t, c2 = 3 * s * t2, c3 = t2 * t;
  return {
    x: c0 * p0.x + c1 * p1.x + c2 * p2.x + c3 * p3.x,
    y: c0 * p0.y + c1 * p1.y + c2 * p2.y + c3 * p3.y
  };
}

function makeLogoSample(
  name: string,
  w: number,
  h: number,
  insideFn: (x: number, y: number) => boolean,
  opts?: { noisyPaper?: boolean }
): SampleCase {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const gtMask = new Uint8Array(w * h);

  // 3×3 supersampled anti-aliased RGBA generation + exact center gtMask
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const centerHit = insideFn(x + 0.5, y + 0.5);
      gtMask[y * w + x] = centerHit ? 1 : 0;

      let hits = 0;
      for (let sy = 0; sy < 3; sy++) {
        const py = y + (sy + 0.5) / 3;
        for (let sx = 0; sx < 3; sx++) {
          const px = x + (sx + 0.5) / 3;
          if (insideFn(px, py)) hits++;
        }
      }
      const cov = hits / 9;

      let bg = 255;
      let ink = 10;
      if (opts?.noisyPaper) {
        const shade = Math.sin((x / w) * Math.PI) * 10 - (y / h) * 14;
        const grain = (((x * 73856093) ^ (y * 19349663)) & 7) - 3;
        bg = Math.min(252, Math.max(198, Math.round(238 + shade - grain)));
        ink = 24 + (((x * 31 + y * 17) & 3) * 3);
      }

      const v = Math.round(bg * (1 - cov) + ink * cov);
      const i = (y * w + x) * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = opts?.noisyPaper ? Math.max(0, v - 3) : v;
      rgba[i + 3] = 255;
    }
  }

  // Extract boundary pixel midpoints of ground-truth mask
  const gtBnd: Pt[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (!gtMask[p]) continue;
      if (!gtMask[p - 1] || !gtMask[p + 1] || !gtMask[p - w] || !gtMask[p + w]) {
        gtBnd.push({ x: x + 0.5, y: y + 0.5 });
      }
    }
  }

  return { name, w, h, rgba, gtMask, gtBnd };
}

function pointInPoly(px: number, py: number, pts: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > py) !== (b.y > py) && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function buildDataset(): SampleCase[] {
  const W = 280, H = 280;
  const cx = 140, cy = 140;
  const cases: SampleCase[] = [];

  // 1. Precision Circle
  cases.push(makeLogoSample('01-circle', W, H, (x, y) => Math.hypot(x - cx, y - cy) <= 84));

  // 2. Concentric Donut Ring (outer + inner hole)
  cases.push(makeLogoSample('02-donut', W, H, (x, y) => {
    const r = Math.hypot(x - cx, y - cy);
    return r <= 90 && r >= 48;
  }));

  // 3. Tilted Sharp Square (2.2 deg)
  {
    const cos = Math.cos(0.038), sin = Math.sin(0.038);
    cases.push(makeLogoSample('03-square-tilted', W, H, (x, y) => {
      const u = (x - cx) * cos + (y - cy) * sin;
      const v = -(x - cx) * sin + (y - cy) * cos;
      return Math.abs(u) <= 72 && Math.abs(v) <= 72;
    }));
  }

  // 4. 45-deg Rotated Diamond
  cases.push(makeLogoSample('04-diamond', W, H, (x, y) => Math.abs(x - cx) + Math.abs(y - cy) <= 98));

  // 5. Crisp 5-Point Star
  {
    const pts: Pt[] = [];
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5;
      const r = k % 2 === 0 ? 94 : 38;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    cases.push(makeLogoSample('05-star5', W, H, (x, y) => pointInPoly(x, y, pts)));
  }

  // 6. Curved Shield (Flat top + vertical upper sides + smooth curved lower sides to sharp apex)
  cases.push(makeLogoSample('06-shield', W, H, (x, y) => {
    if (y < 46 || y > 238) return false;
    const t = (y - 46) / 192;
    const hw = t < 0.34 ? 76 : 76 * Math.cos(((t - 0.34) / 0.66) * (Math.PI / 2));
    return Math.abs(x - cx) <= hw;
  }));

  // 7. Pointed Organic Leaf / Teardrop
  cases.push(makeLogoSample('07-leaf', W, H, (x, y) => {
    if (y < 42 || y > 238) return false;
    const t = (y - 42) / 196;
    const hw = 78 * Math.sin(Math.pow(t, 0.85) * Math.PI);
    return Math.abs(x - cx) <= hw;
  }));

  // 8. Asymmetric Swoosh / Curved Blade
  cases.push(makeLogoSample('08-swoosh', W, H, (x, y) => {
    const t = (x - 36) / 208;
    if (t < 0 || t > 1) return false;
    const yc = 178 - Math.sin(t * Math.PI * 0.92) * 76 - t * 52;
    const half = 28 * Math.sin(Math.pow(t, 0.68) * Math.PI);
    return Math.abs(y - yc) <= half;
  }));

  // 9. Arch / U-Monogram (long straight vertical legs + smooth semicircular bowl)
  cases.push(makeLogoSample('09-u-arch', W, H, (x, y) => {
    if (y < 44) return false;
    if (y <= 150) {
      const ax = Math.abs(x - cx);
      return ax <= 78 && ax >= 44;
    }
    const r = Math.hypot(x - cx, y - 150);
    return r <= 78 && r >= 44;
  }));

  // 10. Bold D-Monogram (vertical left spine + horizontal bars + circular right bowl + counter)
  cases.push(makeLogoSample('10-d-monogram', W, H, (x, y) => {
    if (y < 52 || y > 228 || x < 64) return false;
    const outerIn = x <= 144 ? true : Math.hypot(x - 144, y - cy) <= 88;
    if (!outerIn) return false;
    // Inner D counter
    if (y >= 84 && y <= 196 && x >= 98) {
      const innerIn = x <= 144 ? true : Math.hypot(x - 144, y - cy) <= 56;
      if (innerIn) return false;
    }
    return true;
  }));

  // 11. Sharp Crescent Moon
  cases.push(makeLogoSample('11-crescent', W, H, (x, y) => {
    return Math.hypot(x - 134, y - cy) <= 86 && Math.hypot(x - 172, y - 132) >= 68;
  }));

  // 12. Sharp Diagonal Lightning Bolt (acute & reflex corners)
  {
    const bolt: Pt[] = [
      { x: 162, y: 36 },
      { x: 86, y: 148 },
      { x: 138, y: 148 },
      { x: 112, y: 244 },
      { x: 196, y: 128 },
      { x: 144, y: 128 }
    ];
    cases.push(makeLogoSample('12-bolt', W, H, (x, y) => pointInPoly(x, y, bolt)));
  }

  // 13. Regular Hexagon Nut (hexagonal outer + circular inner counter)
  {
    const hex: Pt[] = [];
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      hex.push({ x: cx + 92 * Math.cos(a), y: cy + 92 * Math.sin(a) });
    }
    cases.push(makeLogoSample('13-hex-nut', W, H, (x, y) => {
      return pointInPoly(x, y, hex) && Math.hypot(x - cx, y - cy) >= 40;
    }));
  }

  // 14. Swiss Cross (12 crisp 90° corners: both outer convex and inner concave)
  cases.push(makeLogoSample('14-swiss-cross', W, H, (x, y) => {
    const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
    return (dx <= 28 && dy <= 88) || (dy <= 28 && dx <= 88);
  }));

  // 15. Stadium / Pill Capsule (long flat bars + exact circular caps)
  cases.push(makeLogoSample('15-pill', W, H, (x, y) => {
    if (Math.abs(x - cx) <= 50) return Math.abs(y - cy) <= 44;
    if (x < cx - 50) return Math.hypot(x - (cx - 50), y - cy) <= 44;
    return Math.hypot(x - (cx + 50), y - cy) <= 44;
  }));

  // 16. Hand-Drawn Emblem on Noisy Uneven Paper (rotated octagon + circular counter)
  {
    const oct: Pt[] = [];
    for (let k = 0; k < 8; k++) {
      const a = Math.PI / 8 + (k * Math.PI) / 4;
      const wob = Math.sin(k * 2.1) * 1.3;
      oct.push({ x: cx + (88 + wob) * Math.cos(a), y: cy + (88 + wob) * Math.sin(a) });
    }
    cases.push(
      makeLogoSample(
        '16-paper-emblem',
        W,
        H,
        (x, y) => pointInPoly(x, y, oct) && Math.hypot(x - cx, y - cy) >= 42,
        { noisyPaper: true }
      )
    );
  }

  return cases;
}

// ─── Scanline Even-Odd Rasterizer & Metric Evaluator ─────────────

function contourToDensePolys(contour: Contour): Pt[] {
  const pts: Pt[] = [contour.start];
  let cur = contour.start;
  for (const s of contour.segs) {
    if (s.t === 'L') {
      pts.push(s.p);
    } else if (s.t === 'C') {
      for (let k = 1; k <= 24; k++) {
        pts.push(evalCubic(k / 24, cur, s.c1, s.c2, s.p));
      }
    } else if (s.t === 'A') {
      pts.push(s.p);
    }
    cur = s.p;
  }
  return pts;
}

function rasterizeDocMask(doc: LogoDoc, w: number, h: number): { mask: Uint8Array; bndPts: Pt[]; segCount: number } {
  const polys: Pt[][] = [];
  let segCount = 0;
  for (const layer of doc.layers) {
    for (const c of layer.fills) {
      polys.push(contourToDensePolys(c));
      segCount += c.segs.length;
    }
  }

  const mask = new Uint8Array(w * h);
  const xs: number[] = [];

  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    xs.length = 0;
    for (const poly of polys) {
      for (let i = 0; i < poly.length - 1; i++) {
        const a = poly[i], b = poly[i + 1];
        if ((a.y > py) !== (b.y > py)) {
          xs.push(((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x);
        }
      }
      // Ensure loop closes cleanly
      if (poly.length >= 2) {
        const a = poly[poly.length - 1], b = poly[0];
        if ((a.y > py) !== (b.y > py)) {
          xs.push(((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x);
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil(xs[k] - 0.5));
      const xEnd = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      const rowOff = y * w;
      for (let x = xStart; x <= xEnd; x++) mask[rowOff + x] = 1;
    }
  }

  // Dense samples along traced vector curves for continuous sub-pixel boundary error measurement
  const bndPts: Pt[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.min(64, Math.ceil(len / 1.5)));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        bndPts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
  }

  return { mask, bndPts, segCount };
}

interface CaseScore {
  name: string;
  iou: number;
  meanBndErr: number;
  maxBndErr: number;
  segs: number;
  prims: string;
}

function evaluateSuite(
  dataset: SampleCase[],
  weights: TrainedPotraceWeights,
  perfectLogo: boolean
): { loss: number; meanIoU: number; meanBndErr: number; maxWorstErr: number; meanSegs: number; perCase: CaseScore[] } {
  const perCase: CaseScore[] = [];
  let sumIoU = 0;
  let sumErr = 0;
  let maxWorstErr = 0;
  let sumSegs = 0;

  for (const sc of dataset) {
    const doc = vectorizeImage(
      sc.rgba,
      sc.w,
      sc.h,
      {
        ...DEFAULT_LOGO_SETTINGS,
        autoIsolateSign: false,
        perfectLogo,
        geometry: perfectLogo ? DEFAULT_LOGO_SETTINGS.geometry : 0
      },
      undefined,
      weights
    );

    const { mask, bndPts, segCount } = rasterizeDocMask(doc, sc.w, sc.h);

    let inter = 0, uni = 0;
    for (let p = 0; p < mask.length; p++) {
      const a = sc.gtMask[p], b = mask[p];
      if (a || b) { uni++; if (a && b) inter++; }
    }
    const iou = uni > 0 ? inter / uni : 0;

    // Mean & 95th percentile boundary error from gtBnd to vector bndPts (and reverse chamfer)
    let errSum = 0;
    let caseMax = 0;
    const bndStep = Math.max(1, Math.floor(sc.gtBnd.length / 240));
    let cnt = 0;
    for (let i = 0; i < sc.gtBnd.length; i += bndStep) {
      const gp = sc.gtBnd[i];
      let bestSq = Infinity;
      for (let j = 0; j < bndPts.length; j++) {
        const d2 = (gp.x - bndPts[j].x) ** 2 + (gp.y - bndPts[j].y) ** 2;
        if (d2 < bestSq) bestSq = d2;
      }
      const d = Math.sqrt(bestSq);
      errSum += d;
      if (d > caseMax) caseMax = d;
      cnt++;
    }
    const vecStep = Math.max(1, Math.floor(bndPts.length / 240));
    for (let i = 0; i < bndPts.length; i += vecStep) {
      const vp = bndPts[i];
      let bestSq = Infinity;
      for (let j = 0; j < sc.gtBnd.length; j++) {
        const d2 = (vp.x - sc.gtBnd[j].x) ** 2 + (vp.y - sc.gtBnd[j].y) ** 2;
        if (d2 < bestSq) bestSq = d2;
      }
      const d = Math.sqrt(bestSq);
      errSum += d;
      if (d > caseMax) caseMax = d;
      cnt++;
    }
    const meanBndErr = cnt > 0 ? errSum / cnt : 99;
    const p = doc.analysis.primitives;
    const primStr =
      p.circles + p.ellipses + p.polygons > 0
        ? `C${p.circles}/E${p.ellipses}/P${p.polygons}/B${p.curves}`
        : `B${p.curves}`;

    perCase.push({
      name: sc.name,
      iou,
      meanBndErr,
      maxBndErr: caseMax,
      segs: segCount,
      prims: primStr
    });
    sumIoU += iou;
    sumErr += meanBndErr;
    if (caseMax > maxWorstErr) maxWorstErr = caseMax;
    sumSegs += segCount;
  }

  const n = dataset.length;
  const meanIoU = sumIoU / n;
  const meanBndErr = sumErr / n;
  const meanSegs = sumSegs / n;
  const loss = (1 - meanIoU) * 140 + meanBndErr * 1.5 + maxWorstErr * 0.15 + (meanSegs / 40) * 0.25;

  return { loss, meanIoU, meanBndErr, maxWorstErr, meanSegs, perCase };
}

function printReport(title: string, res: ReturnType<typeof evaluateSuite>) {
  console.log(`\n=== ${title} ===`);
  console.log(
    `Mean IoU: ${(res.meanIoU * 100).toFixed(2)}% | Mean Bnd Err: ${res.meanBndErr.toFixed(3)} px | Max Err: ${res.maxWorstErr.toFixed(2)} px | Mean Segs: ${res.meanSegs.toFixed(1)} | Loss: ${res.loss.toFixed(4)}`
  );
  for (const c of res.perCase) {
    console.log(
      `  ${c.name.padEnd(18)} | IoU ${(c.iou * 100).toFixed(2)}% | Err ${c.meanBndErr.toFixed(3)} px (max ${c.maxBndErr.toFixed(2)}) | Segs ${String(c.segs).padStart(2)} | ${c.prims}`
    );
  }
}

// ─── Training Entry Point ────────────────────────────────────────

const dataset = buildDataset();
const initial: TrainedPotraceWeights = { ...TRAINED_POTRACE_WEIGHTS };
const evalOnly = process.argv.includes('--eval-only');

const basePerf = evaluateSuite(dataset, initial, true);
const baseRaw = evaluateSuite(dataset, initial, false);
printReport(evalOnly ? 'EVALUATION (Perfect Logo Mode)' : 'BASELINE (Perfect Logo Mode)', basePerf);
printReport(evalOnly ? 'EVALUATION (Pure Potrace Raw Mode)' : 'BASELINE (Pure Potrace Raw Mode)', baseRaw);

if (evalOnly) {
  if (basePerf.meanIoU < 0.97 || baseRaw.meanIoU < 0.97 || basePerf.meanBndErr >= 0.65 || baseRaw.meanBndErr >= 0.65) {
    throw new Error(`Evaluation failed target metrics (perf IoU=${basePerf.meanIoU}, raw IoU=${baseRaw.meanIoU})`);
  }
  console.log('\nEVALUATION BENCHMARK PASSED');
  process.exit(0);
}

// Coordinate-descent parameter search optimizing combined Perfected + Raw Potrace loss
const specs: {
  key: keyof TrainedPotraceWeights;
  candidates: number[];
}[] = [
  { key: 'collarMaxRatio', candidates: [1.6, 1.85, 2.1, 2.4, 2.8] },
  { key: 'collarMinLongEdge', candidates: [12, 16, 20, 26] },
  { key: 'collarArmScale', candidates: [0.95, 1.15, 1.35, 1.65] },
  { key: 'collarMinPx', candidates: [4, 5.5, 7, 9] },
  { key: 'chamferMaxPx', candidates: [3.8, 4.8, 5.8, 6.8] },
  { key: 'chamferArmRatio', candidates: [1.6, 2.0, 2.5, 3.0] },
  { key: 'sharpAngleDeg', candidates: [52, 58, 62, 68, 74] },
  { key: 'optTolScale', candidates: [0.65, 0.8, 1.0, 1.25] },
  { key: 'rmsRefitLimit', candidates: [0.45, 0.65, 0.85, 1.15] }
];

let bestW: TrainedPotraceWeights = { ...initial };
const scoreBoth = (w: TrainedPotraceWeights) => {
  const p = evaluateSuite(dataset, w, true);
  const r = evaluateSuite(dataset, w, false);
  return 0.55 * p.loss + 0.45 * r.loss;
};
let bestLoss = scoreBoth(bestW);
console.log(`\nStarting coordinate-descent training (initial combined loss: ${bestLoss.toFixed(4)})…`);

for (let round = 0; round < 2; round++) {
  let improved = false;
  for (const sp of specs) {
    let localBestVal = bestW[sp.key];
    for (const val of sp.candidates) {
      if (Math.abs(val - bestW[sp.key]) < 1e-6) continue;
      const cand: TrainedPotraceWeights = { ...bestW, [sp.key]: val };
      const l = scoreBoth(cand);
      if (l < bestLoss - 1e-4) {
        bestLoss = l;
        localBestVal = val;
        bestW = cand;
        improved = true;
      }
    }
    bestW = { ...bestW, [sp.key]: localBestVal };
  }
  console.log(`  Round ${round + 1}: combined loss = ${bestLoss.toFixed(4)}`);
  if (!improved) break;
}

const tunedPerf = evaluateSuite(dataset, bestW, true);
const tunedRaw = evaluateSuite(dataset, bestW, false);
printReport('TRAINED (Perfect Logo Mode)', tunedPerf);
printReport('TRAINED (Pure Potrace Raw Mode)', tunedRaw);

console.log('\n=== OPTIMAL TRAINED_POTRACE_WEIGHTS ===');
console.log(JSON.stringify(bestW, null, 2));

if (tunedPerf.meanIoU < 0.965 || tunedRaw.meanIoU < 0.96) {
  throw new Error(`Trained accuracy below target threshold (perf IoU=${tunedPerf.meanIoU}, raw IoU=${tunedRaw.meanIoU})`);
}
console.log('\nTRAINING & BENCHMARK COMPLETE');
