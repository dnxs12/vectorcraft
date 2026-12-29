// Deterministic SVG post-processing engine ("Logo Polish"):
// Takes raw or already-vectorized SVG markup and applies geometric regularization:
//   1. Corner-pinned Taubin smoothing + crisp multi-scale corner recovery
//   2. Opposing-edge medial-axis thickness normalization
//   3. Straight-line classification, wall peeling & ±0°/45°/90°/135° axis snapping
//   4. Circular arc (SVG `A`) & Schneider cubic Bézier (`C`) fitting with G1/G2 continuity
//   5. Bilateral / rotational symmetry enforcement & anchor/grid alignment

import { rdpClosed } from './curve';
import type { Contour, Pt, Seg } from './types';
import {
  arcToCubics,
  countSubpathNodes,
  fmtNum,
  parseSvg,
  pointInPolygon,
  sampleSubpath,
  serializeParsedSvg,
  type PathSeg,
  type Subpath
} from './svgPathParser';

export type PolishSymmetryMode = 'auto' | 'off' | 'vertical' | 'horizontal' | 'rotational';

export interface LogoPolishSettings {
  curveSmoothness: number;     // 0..100
  straightLineSnap: number;    // 0..100
  thicknessUniformity: number; // 0..100
  cornerSharpness: number;     // 0..100
  axisSnap: boolean;
  fitArcs: boolean;
  symmetryMode: PolishSymmetryMode;
  gridSnap: number;            // 0 | 0.5 | 1 | 2
}

export const DEFAULT_POLISH_SETTINGS: LogoPolishSettings = {
  curveSmoothness: 65,
  straightLineSnap: 62,
  thicknessUniformity: 58,
  cornerSharpness: 75,
  axisSnap: true,
  fitArcs: true,
  symmetryMode: 'auto',
  gridSnap: 0
};

export const POLISH_PRESETS: Record<'subtle' | 'balanced' | 'geometric', LogoPolishSettings> = {
  subtle: {
    curveSmoothness: 38,
    straightLineSnap: 28,
    thicknessUniformity: 22,
    cornerSharpness: 68,
    axisSnap: true,
    fitArcs: false,
    symmetryMode: 'off',
    gridSnap: 0
  },
  balanced: { ...DEFAULT_POLISH_SETTINGS },
  geometric: {
    curveSmoothness: 78,
    straightLineSnap: 82,
    thicknessUniformity: 68,
    cornerSharpness: 86,
    axisSnap: true,
    fitArcs: true,
    symmetryMode: 'auto',
    gridSnap: 1
  }
};

export interface PolishStats {
  beforeNodes: number;
  afterNodes: number;
  nodeReductionPct: number;
  linesSnapped: number;
  axesSnapped: number;
  arcsFitted: number;
  cubicsFitted: number;
  thicknessCorrections: number;
  detectedSymmetry: 'none' | 'vertical' | 'horizontal' | 'rotational';
  timeMs: number;
}

export interface PolishedLogoResult {
  svg: string;
  transparentSvg: string;
  viewBox: { x: number; y: number; w: number; h: number };
  pathCount: number;
  nodeCount: number;
  byteSize: number;
  stats: PolishStats;
  subpaths: Subpath[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x;
const dir = (a: Pt, b: Pt): Pt => {
  const l = Math.hypot(b.x - a.x, b.y - a.y);
  return l < 1e-9 ? { x: 1, y: 0 } : { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
};
const norm = (v: Pt): Pt => {
  const l = Math.hypot(v.x, v.y);
  return l < 1e-9 ? { x: 1, y: 0 } : { x: v.x / l, y: v.y / l };
};

function resamplePolylineUniform(pts: Pt[], closed: boolean, count: number): Pt[] {
  const n = pts.length;
  if (n < 2 || count < 2) return pts.map(p => ({ ...p }));
  const segCount = closed ? n : n - 1;
  const cum = new Float64Array(segCount + 1);
  for (let i = 0; i < segCount; i++) {
    cum[i + 1] = cum[i] + dist(pts[i], pts[(i + 1) % n]);
  }
  const total = cum[segCount];
  if (total < 1e-6) return Array.from({ length: count }, () => ({ ...pts[0] }));

  const out: Pt[] = new Array(count);
  let si = 0;
  const denom = closed ? count : count - 1;
  for (let k = 0; k < count; k++) {
    const targetD = (k / denom) * total;
    while (si < segCount - 1 && cum[si + 1] < targetD) si++;
    const segLen = cum[si + 1] - cum[si];
    const t = segLen > 1e-9 ? (targetD - cum[si]) / segLen : 0;
    const a = pts[si];
    const b = pts[(si + 1) % n];
    out[k] = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }
  return out;
}

/** Multi-scale corner-pinned Taubin smoothing used both to measure hand-tremor roughness and guide coarse corner scoring. */
function smoothMacroRef(pts: Pt[], closed: boolean, passes: number, cornerDeg = 45): Pt[] {
  const n = pts.length;
  if (n < 6 || passes <= 0) return pts.map(p => ({ ...p }));
  const kCorner = Math.min(7, Math.floor((n - 2) / 3));
  const pins = new Set<number>();
  const cosCut = Math.cos((cornerDeg * Math.PI) / 180);
  if (kCorner >= 2) {
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) { pins.add(i); continue; }
      const p0 = pts[(i - kCorner + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + kCorner) % n];
      if (dot(dir(p0, p1), dir(p1, p2)) < cosCut) pins.add(i);
    }
  }
  let cur = pts.map(p => ({ ...p }));
  const stepPass = (src: Pt[], w: number, stride: number): Pt[] => {
    const dst = new Array<Pt>(n);
    for (let i = 0; i < n; i++) {
      if (pins.has(i) || (!closed && (i < stride || i >= n - stride))) {
        dst[i] = src[i];
        continue;
      }
      const a = src[(i - stride + n) % n];
      const b = src[(i + stride) % n];
      dst[i] = {
        x: src[i].x + w * (0.5 * (a.x + b.x) - src[i].x),
        y: src[i].y + w * (0.5 * (a.y + b.y) - src[i].y)
      };
    }
    return dst;
  };
  for (let p = 0; p < passes; p++) {
    cur = stepPass(cur, 0.46, 1);
    cur = stepPass(cur, -0.48, 1);
    if (n > 20) {
      cur = stepPass(cur, 0.42, 3);
      cur = stepPass(cur, -0.44, 3);
    }
  }
  return cur;
}

/**
 * Measures contour roughness / hand-drawn tremor directly on sampled geometry in [0, 1].
 * Works identically on raw polylines AND Potrace Opticurve cubics, without distorting clean digital logos.
 */
function measureContourRoughness(
  rawPts: Pt[],
  closed: boolean,
  segCount: number,
  isDensePolyline: boolean
): number {
  const n = rawPts.length;
  if (n < 12) return isDensePolyline ? 0.92 : 0;

  const ref = smoothMacroRef(rawPts, closed, 10, 45);
  const devs = new Float64Array(n);
  for (let i = 0; i < n; i++) devs[i] = dist(rawPts[i], ref[i]);
  devs.sort();
  const p90Dev = devs[Math.min(n - 1, Math.floor(n * 0.9))];

  let flips = 0;
  let lastSign = 0;
  let flips2 = 0;
  let lastSign2 = 0;
  let perim = 0;
  const kF = Math.min(5, Math.floor(n / 6));
  const kC = Math.min(9, Math.floor(n / 4));
  const kF2 = Math.min(12, Math.floor(n / 9));
  const kC2 = Math.min(18, Math.floor(n / 6));
  const cosCornerBreak = Math.cos((32 * Math.PI) / 180);
  const cosCornerBreak2 = Math.cos((36 * Math.PI) / 180);

  for (let i = 0; i < n; i++) {
    const nxt = rawPts[(i + 1) % n];
    if (closed || i + 1 < n) perim += dist(rawPts[i], nxt);
    if (kF >= 2 && kC >= 3 && (closed || (i >= kC && i < n - kC))) {
      const uc = dir(rawPts[(i - kC + n) % n], rawPts[i]);
      const vc = dir(rawPts[i], rawPts[(i + kC) % n]);
      if (dot(uc, vc) < cosCornerBreak) {
        lastSign = 0;
      } else {
        const u = dir(rawPts[(i - kF + n) % n], rawPts[i]);
        const v = dir(rawPts[i], rawPts[(i + kF) % n]);
        const c = cross(u, v);
        if (Math.abs(c) > 0.04) {
          const s = c > 0 ? 1 : -1;
          if (lastSign !== 0 && s !== lastSign) flips++;
          lastSign = s;
        }
      }
    }

    if (kF2 >= 3 && kC2 >= 4 && (closed || (i >= kC2 && i < n - kC2))) {
      const uc2 = dir(rawPts[(i - kC2 + n) % n], rawPts[i]);
      const vc2 = dir(rawPts[i], rawPts[(i + kC2) % n]);
      if (dot(uc2, vc2) < cosCornerBreak2) {
        lastSign2 = 0;
      } else {
        const u2 = dir(rawPts[(i - kF2 + n) % n], rawPts[i]);
        const v2 = dir(rawPts[i], rawPts[(i + kF2) % n]);
        const c2 = cross(u2, v2);
        if (Math.abs(c2) > 0.055) {
          const s2 = c2 > 0 ? 1 : -1;
          if (lastSign2 !== 0 && s2 !== lastSign2) flips2++;
          lastSign2 = s2;
        }
      }
    }
  }

  const flipRate = perim > 20 ? (flips * 100) / perim : 0;
  const flipRate2 = perim > 20 ? (flips2 * 100) / perim : 0;
  const devScore = clamp((p90Dev - 0.21) / 0.55, 0, 1);
  const flipScore = clamp((flipRate - 0.72) / 1.85, 0, 1);
  const macroFlipScore = clamp((flipRate2 - 0.55) / 1.4, 0, 1);
  const fragBoost =
    segCount >= 26 && (p90Dev > 0.19 || flipRate > 0.72 || flipRate2 > 0.55)
      ? clamp((segCount - 20) / 55, 0, 0.85)
      : 0;

  return clamp(
    Math.max(devScore, flipScore * 0.92, macroFlipScore * 0.92, isDensePolyline ? 0.92 : 0, fragBoost),
    0,
    1
  );
}

interface LineFit { c: Pt; d: Pt; max: number; rms: number }

function fitLinePts(pts: Pt[]): LineFit {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    const dx = p.x - mx, dy = p.y - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let dx = Math.cos(th), dy = Math.sin(th);
  if (dx * (pts[n - 1].x - pts[0].x) + dy * (pts[n - 1].y - pts[0].y) < 0) {
    dx = -dx; dy = -dy;
  }
  let max = 0, sq = 0;
  for (const p of pts) {
    const e = Math.abs((p.x - mx) * dy - (p.y - my) * dx);
    if (e > max) max = e;
    sq += e * e;
  }
  return { c: { x: mx, y: my }, d: { x: dx, y: dy }, max, rms: Math.sqrt(sq / n) };
}

function intersectLines(l1: { c: Pt; d: Pt }, l2: { c: Pt; d: Pt }): Pt | null {
  const den = l1.d.x * l2.d.y - l1.d.y * l2.d.x;
  if (Math.abs(den) < 1e-5) return null;
  const t = ((l2.c.x - l1.c.x) * l2.d.y - (l2.c.y - l1.c.y) * l2.d.x) / den;
  return { x: l1.c.x + t * l1.d.x, y: l1.c.y + t * l1.d.y };
}

function ptSegDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return dist(p, a);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// ─── Stage 1: Corner Detection & Corner-Pinned Taubin Fairing ────

interface DetectedCorners {
  indices: number[];
  apexes: Map<number, Pt>;
}

function detectSharpCorners(
  pts: Pt[],
  closed: boolean,
  step: number,
  cornerSharpness: number,
  seedIndices: number[],
  roughness01 = 0
): DetectedCorners {
  const n = pts.length;
  const apexes = new Map<number, Pt>();
  if (n < 8) return { indices: [], apexes };

  const s = clamp(cornerSharpness, 0, 100) / 100;
  // Minimum turning angle: sharp=100 -> 20°, balanced -> 33°, soft=0 -> 58°
  const minTurnRad = ((58 - s * 38) * Math.PI) / 180;
  const roughGuide = roughness01 >= 0.30 && n >= 24;
  const effMinTurn = roughGuide ? Math.max(minTurnRad, (34 * Math.PI) / 180) : minTurnRad;
  const evalPts = roughGuide
    ? taubinSmoothPinned(pts, closed, new Set(), Math.round(3 + roughness01 * 4))
    : pts;
  const ks = roughGuide ? [4, 7, 10] : [3, 5, 7];
  const macroK = roughGuide ? 10 : 7;
  const shortK = roughGuide ? 4 : 3;
  const w = clamp(Math.round((roughGuide ? 5 : 4) + 3 / Math.max(0.6, step)), 4, 12);
  const gaps = roughGuide ? [2, 3, 5] : [1, 2, 4, 6];
  const resTol = Math.max(roughGuide ? 1.15 : 0.75, step * ((roughGuide ? 1.45 : 1.1) - s * 0.45));

  const at = (idx: number) => evalPts[((idx % n) + n) % n];
  const win = (start: number, len: number) =>
    Array.from({ length: len }, (_, k) => at(start + k));

  const score = new Float32Array(n);
  const candidateApex = new Array<Pt | null>(n).fill(null);

  // Boost explicit SVG vertices that already have a genuine turn
  const seedSet = new Set(seedIndices.filter(i => i >= 0 && i < n));
  const minSep = roughGuide
    ? Math.max(4, Math.round((6 + roughness01 * 4) / Math.max(0.6, step)))
    : Math.max(3, Math.round(5 / Math.max(0.6, step)));

  for (let i = 0; i < n; i++) {
    if (!closed && (i < 2 || i > n - 3)) continue;

    // Multi-scale local turning check: requires macro-scale agreement to reject hand tremor
    let maxLocalTurn = 0;
    for (const k of ks) {
      if (!closed && (i - k < 0 || i + k >= n)) continue;
      if (2 * k >= n - 2) continue;
      const u = dir(at(i - k), at(i));
      const v = dir(at(i), at(i + k));
      const turn = Math.acos(clamp(dot(u, v), -1, 1));
      if (turn > maxLocalTurn) maxLocalTurn = turn;
    }

    let macroAgreement = true;
    const effMacro = Math.min(macroK, Math.floor((n - 3) / 2));
    const effShort = Math.min(shortK, Math.max(2, Math.floor(effMacro * 0.5)));
    if (n >= 20 && effMacro >= 4 && (closed || (i - effMacro >= 0 && i + effMacro < n))) {
      const u3 = dir(at(i - effShort), at(i));
      const v3 = dir(at(i), at(i + effShort));
      const u7 = dir(at(i - effMacro), at(i));
      const v7 = dir(at(i), at(i + effMacro));
      const turn7 = Math.acos(clamp(dot(u7, v7), -1, 1));
      const s3 = cross(u3, v3);
      const s7 = cross(u7, v7);
      if (turn7 < effMinTurn * (roughGuide ? 0.78 : 0.65) || s3 * s7 <= 0) macroAgreement = false;
    }

    const isSeed = seedSet.has(i);
    // When seedIndices are provided (clean fitted SVG contours), only allow non-seed corners if far from any seed
    if (seedSet.size > 0 && !isSeed) {
      let nearSeed = false;
      for (let k = -minSep * 2; k <= minSep * 2; k++) {
        if (seedSet.has(((i + k) % n + n) % n)) { nearSeed = true; break; }
      }
      if (nearSeed) continue;
    }
    if (maxLocalTurn < effMinTurn * (isSeed ? 0.65 : 1.0)) continue;

    // Explicit SVG segment corners (isSeed) keep their exact vertex position; apex intersection recovers rounded pen corners
    let bestScore = (macroAgreement || isSeed) ? maxLocalTurn * (isSeed ? 2.0 : 1.0) : 0;
    if (!isSeed && (!roughGuide || macroAgreement)) {
      for (const g of gaps) {
        if (!closed && (i - g - w < 0 || i + g + w >= n)) continue;
        if (2 * (g + w) >= n) break;
        const fl = fitLinePts(win(i - g - w, w + 1));
        const fr = fitLinePts(win(i + g, w + 1));
        const turn = Math.acos(clamp(dot(fl.d, fr.d), -1, 1));
        if (turn < effMinTurn * 0.85) continue;
        if (fl.max <= resTol && fr.max <= resTol) {
          const apex = intersectLines(fl, fr);
          const preRef = at(i - Math.min(4, Math.floor((n - 2) / 4)));
          const postRef = at(i + Math.min(4, Math.floor((n - 2) / 4)));
          // Monotone apex guard: never place an apex behind neighbor spans (prevents self-intersecting loops)
          if (
            apex &&
            dist(apex, evalPts[i]) <= step * 4.5 + 4.5 &&
            dot(dir(preRef, apex), fl.d) > 0.5 &&
            dot(dir(apex, postRef), fr.d) > 0.5
          ) {
            const sVal = turn * 1.4 - (fl.rms + fr.rms) * 0.25;
            if (sVal > bestScore) {
              bestScore = sVal;
              candidateApex[i] = apex;
            }
          }
        }
      }
    }
    if (bestScore > 0) score[i] = bestScore;
  }

  // Non-maximum suppression within minSep window
  const candidates: number[] = [];
  for (let i = 0; i < n; i++) {
    if (score[i] <= 0) continue;
    const isSeed = seedSet.has(i);
    const localSep = isSeed ? 2 : minSep;
    let isPeak = true;
    for (let k = -localSep; k <= localSep; k++) {
      if (k === 0) continue;
      if (!closed && (i + k < 0 || i + k >= n)) continue;
      const j = ((i + k) % n + n) % n;
      if (isSeed && seedSet.has(j) && Math.abs(k) >= 2) continue;
      if (score[j] > score[i] || (score[j] === score[i] && j < i)) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) candidates.push(i);
  }

  candidates.sort((a, b) => a - b);
  if (s >= 0.4) {
    for (const idx of candidates) {
      const ap = candidateApex[idx];
      if (ap && dist(ap, evalPts[idx]) <= step * 3.8 + 2.5) {
        apexes.set(idx, ap);
      }
    }
  }
  return { indices: candidates, apexes };
}

function taubinSmoothPinned(
  pts: Pt[],
  closed: boolean,
  pinnedSet: Set<number>,
  passes: number,
  strideLevel: 0 | 1 | 2 = 0
): Pt[] {
  const n = pts.length;
  if (n < 5 || passes <= 0) return pts.map(p => ({ ...p }));
  let cur = pts.map(p => ({ ...p }));

  const stepPass = (src: Pt[], w: number, stride = 1): Pt[] => {
    const dst = new Array<Pt>(n);
    for (let i = 0; i < n; i++) {
      if (!closed && (i < stride || i >= n - stride)) {
        dst[i] = src[i];
        continue;
      }
      let nearPin = pinnedSet.has(i);
      if (!nearPin && stride > 1) {
        for (let k = -stride + 1; k <= stride - 1; k++) {
          if (pinnedSet.has(((i + k) % n + n) % n)) { nearPin = true; break; }
        }
      }
      if (nearPin) {
        dst[i] = src[i];
        continue;
      }
      const prev = src[(i - stride + n) % n];
      const next = src[(i + stride) % n];
      dst[i] = {
        x: src[i].x + w * (0.5 * (prev.x + next.x) - src[i].x),
        y: src[i].y + w * (0.5 * (prev.y + next.y) - src[i].y)
      };
    }
    return dst;
  };

  for (let p = 0; p < passes; p++) {
    cur = stepPass(cur, 0.46, 1);
    cur = stepPass(cur, -0.48, 1);
    if (strideLevel >= 1 && n >= 24) {
      cur = stepPass(cur, 0.42, 2);
      cur = stepPass(cur, -0.44, 2);
    }
    if (strideLevel >= 2 && n >= 64) {
      cur = stepPass(cur, 0.38, 4);
      cur = stepPass(cur, -0.40, 4);
    }
  }
  return cur;
}

// ─── Stage 2: Medial-Axis Centerline & Opposing-Edge Thickness Normalization ──

interface SymHalfInfo {
  axis: 'vertical' | 'horizontal';
  center: number;
  halfPts: Pt[];
  sharp0: boolean;
  sharp1: boolean;
}

type LockedPrim =
  | PolyFitResult
  | { kind: 'circle'; sp: Subpath; cx: number; cy: number; r: number; hole: boolean };

interface SampledSpData {
  closed: boolean;
  pts: Pt[];
  corners: DetectedCorners;
  isDensePolyline: boolean;
  isCleanPolygon: boolean;
  roughness01: number;
  symHalf?: SymHalfInfo | null;
  lockedPrim?: LockedPrim | null;
}

function normalizeShapeThickness(
  shapeSubpaths: SampledSpData[],
  diag: number,
  step: number,
  uniformity01: number,
  smooth01: number
): { corrections: number; medianStrokeW: number } {
  const maxRough = shapeSubpaths.reduce((m, s) => Math.max(m, s.roughness01), 0);
  if (uniformity01 <= 0.04 && maxRough < 0.22) return { corrections: 0, medianStrokeW: 0 };
  if (shapeSubpaths.length === 0) return { corrections: 0, medianStrokeW: 0 };

  interface BoundPt {
    spIdx: number;
    ptIdx: number;
    x: number;
    y: number;
    nx: number; // verified inward unit normal into filled region
    ny: number;
    isCorner: boolean;
  }

  const allPts: BoundPt[] = [];
  const polys = shapeSubpaths.map(s => s.pts);

  const isInsideEvenOdd = (p: Pt): boolean => {
    let inside = false;
    for (const poly of polys) {
      if (poly.length >= 3 && pointInPolygon(p, poly)) inside = !inside;
    }
    return inside;
  };

  for (let si = 0; si < shapeSubpaths.length; si++) {
    const sp = shapeSubpaths[si];
    const pts = sp.pts;
    const n = pts.length;
    if (!sp.closed || n < 6) continue;

    const cornerZone = new Set<number>();
    for (const ci of sp.corners.indices) {
      for (let d = -2; d <= 2; d++) cornerZone.add(((ci + d) % n + n) % n);
    }

    let posVotes = 0;
    let negVotes = 0;
    const tangents: Pt[] = new Array(n);
    const probeStep = Math.max(0.8, step * 0.75);
    const probeStride = Math.max(1, Math.floor(n / 36));

    for (let i = 0; i < n; i++) {
      const a = pts[(i - 2 + n) % n];
      const b = pts[(i + 2) % n];
      tangents[i] = dir(a, b);
      if (i % probeStride === 0) {
        const t = tangents[i];
        const leftN = { x: -t.y, y: t.x };
        const pIn = { x: pts[i].x + leftN.x * probeStep, y: pts[i].y + leftN.y * probeStep };
        const pOut = { x: pts[i].x - leftN.x * probeStep, y: pts[i].y - leftN.y * probeStep };
        const lIn = isInsideEvenOdd(pIn);
        const rIn = isInsideEvenOdd(pOut);
        if (lIn && !rIn) posVotes++;
        else if (rIn && !lIn) negVotes++;
      }
    }

    const flipSign = negVotes > posVotes ? -1 : 1;

    for (let i = 0; i < n; i++) {
      const t = tangents[i];
      allPts.push({
        spIdx: si,
        ptIdx: i,
        x: pts[i].x,
        y: pts[i].y,
        nx: -t.y * flipSign,
        ny: t.x * flipSign,
        isCorner: cornerZone.has(i)
      });
    }
  }

  if (allPts.length < 16) return { corrections: 0, medianStrokeW: 0 };

  const maxW = Math.max(18, diag * 0.36);
  const minW = Math.max(2.0, step * 1.4);
  const cellSize = Math.max(6, Math.min(28, diag / 28));
  const grid = new Map<number, number[]>();
  const key = (cx: number, cy: number) => ((cx + 16384) << 16) | ((cy + 16384) & 0xffff);

  for (let i = 0; i < allPts.length; i++) {
    const cx = Math.floor(allPts[i].x / cellSize);
    const cy = Math.floor(allPts[i].y / cellSize);
    const k = key(cx, cy);
    let bucket = grid.get(k);
    if (!bucket) { bucket = []; grid.set(k, bucket); }
    bucket.push(i);
  }

  const measuredW = new Float32Array(allPts.length).fill(-1);
  const oppIdx = new Int32Array(allPts.length).fill(-1);
  const searchCells = Math.ceil(maxW / cellSize);
  const latTol = Math.max(2.6, step * 2.2);

  for (let i = 0; i < allPts.length; i++) {
    const p = allPts[i];
    if (p.isCorner) continue;
    const minOppCos = shapeSubpaths[p.spIdx].roughness01 >= 0.22 ? -0.74 : -0.82;

    const cx0 = Math.floor((p.x + p.nx * maxW * 0.45) / cellSize);
    const cy0 = Math.floor((p.y + p.ny * maxW * 0.45) / cellSize);
    const rCells = Math.max(1, Math.ceil(searchCells * 0.65) + 1);

    let bestAlong = Infinity;
    let bestJ = -1;
    for (let dy = -rCells; dy <= rCells; dy++) {
      for (let dx = -rCells; dx <= rCells; dx++) {
        const bucket = grid.get(key(cx0 + dx, cy0 + dy));
        if (!bucket) continue;
        for (const j of bucket) {
          if (i === j) continue;
          const q = allPts[j];
          if (p.nx * q.nx + p.ny * q.ny > minOppCos) continue;

          const vx = q.x - p.x;
          const vy = q.y - p.y;
          const along = vx * p.nx + vy * p.ny;
          if (along < minW || along > maxW) continue;
          const lat = Math.abs(-vx * p.ny + vy * p.nx);
          if (lat > latTol) continue;

          if (along < bestAlong) {
            bestAlong = along;
            bestJ = j;
          }
        }
      }
    }

    if (Number.isFinite(bestAlong) && bestJ >= 0) {
      measuredW[i] = bestAlong;
      oppIdx[i] = bestJ;
    }
  }

  const perSpIndices = shapeSubpaths.map(() => [] as number[]);
  for (let i = 0; i < allPts.length; i++) perSpIndices[allPts[i].spIdx].push(i);

  const filteredW = new Float32Array(measuredW);
  const filteredOpp = new Int32Array(oppIdx);
  for (let si = 0; si < shapeSubpaths.length; si++) {
    if (shapeSubpaths[si].isCleanPolygon) continue;
    const maxGrad = shapeSubpaths[si].roughness01 >= 0.22 ? 0.52 : 0.42;
    const idxs = perSpIndices[si];
    const m = idxs.length;
    if (m < 8) continue;
    for (let k = 0; k < m; k++) {
      const bi = idxs[k];
      const wc = measuredW[bi];
      if (wc <= 0) continue;
      const wPrev = measuredW[idxs[(k - 1 + m) % m]];
      const wNext = measuredW[idxs[(k + 1) % m]];
      let drop = false;
      if (wPrev > 0 && wNext > 0) {
        if (Math.abs(wNext - wPrev) / (2 * Math.max(0.5, step)) > maxGrad) drop = true;
      } else if (wPrev > 0) {
        if (Math.abs(wc - wPrev) / Math.max(0.5, step) > maxGrad) drop = true;
      } else if (wNext > 0) {
        if (Math.abs(wNext - wc) / Math.max(0.5, step) > maxGrad) drop = true;
      }
      if (drop) {
        filteredW[bi] = -1;
        filteredOpp[bi] = -1;
      }
    }
  }

  // Decide per-subpath eligibility & extract contiguous paired stroke runs
  const eligibleSp = new Uint8Array(shapeSubpaths.length);
  const spRuns = shapeSubpaths.map(() => [] as number[][]);
  const validWidths: number[] = [];
  const medianOf = (arr: number[]) => arr[Math.floor(arr.length * 0.5)];
  const maxOppJump = Math.max(8, step * 5.2);

  for (let si = 0; si < shapeSubpaths.length; si++) {
    const sData = shapeSubpaths[si];
    if (sData.isCleanPolygon) continue;
    const idxs = perSpIndices[si];
    const m = idxs.length;
    if (m < 8) continue;

    let nonCorner = 0;
    const spWidths: number[] = [];
    for (const bi of idxs) {
      if (allPts[bi].isCorner) continue;
      nonCorner++;
      if (filteredW[bi] > 0) spWidths.push(filteredW[bi]);
    }
    if (nonCorner < 8 || spWidths.length < 8) continue;

    // Extract contiguous paired runs without corner/junction breaks or opposing-wall jumps
    const isHit = (k: number) => {
      const bi = idxs[k];
      return !allPts[bi].isCorner && filteredW[bi] > 0 && filteredOpp[bi] >= 0;
    };

    // Start scan right after an invalid slot when possible so linear runs don't split unnecessarily
    let offset = 0;
    for (let k = 0; k < m; k++) {
      if (!isHit(k)) { offset = (k + 1) % m; break; }
    }

    const runs: number[][] = [];
    let curRun: number[] = [];
    for (let stepIdx = 0; stepIdx < m; stepIdx++) {
      const k = (offset + stepIdx) % m;
      if (!isHit(k)) {
        if (curRun.length >= 7) runs.push(curRun);
        curRun = [];
        continue;
      }
      if (curRun.length > 0) {
        const prevOpp = allPts[filteredOpp[idxs[curRun[curRun.length - 1]]]];
        const curOpp = allPts[filteredOpp[idxs[k]]];
        if (Math.hypot(curOpp.x - prevOpp.x, curOpp.y - prevOpp.y) > maxOppJump) {
          if (curRun.length >= 7) runs.push(curRun);
          curRun = [];
        }
      }
      curRun.push(k);
    }
    if (curRun.length >= 7) runs.push(curRun);

    const runValidCount = runs.reduce((acc, r) => acc + r.length, 0);
    const hitRatio = spWidths.length / nonCorner;
    const spSorted = spWidths.slice().sort((a, b) => a - b);
    const spMed = medianOf(spSorted);
    const mean = spWidths.reduce((s, v) => s + v, 0) / spWidths.length;
    const variance = spWidths.reduce((s, v) => s + (v - mean) ** 2, 0) / spWidths.length;
    const cv = Math.sqrt(variance) / Math.max(1e-3, spMed);

    const isRough = sData.roughness01 >= 0.22;
    const passesClean = !isRough && hitRatio >= 0.52 && cv >= 0.03 && cv <= 0.38;
    const passesRough = isRough && spMed <= diag * 0.11 && hitRatio >= 0.34 && runValidCount >= 14 && cv <= 0.52;
    if (!passesClean && !passesRough) continue;

    eligibleSp[si] = 1;
    spRuns[si] = runs;
    validWidths.push(...spWidths);
  }

  if (validWidths.length < 10) return { corrections: 0, medianStrokeW: 0 };

  const sorted = validWidths.slice().sort((a, b) => a - b);
  const pctIdx = maxRough >= 0.22 ? Math.floor(sorted.length * 0.55) : Math.floor(sorted.length * 0.5);
  const globalMedian = sorted[Math.min(sorted.length - 1, pctIdx)];

  let splitIdx = -1;
  let maxGapRatio = 1;
  for (let k = Math.floor(sorted.length * 0.15); k < Math.floor(sorted.length * 0.85); k++) {
    const ratio = sorted[k + 1] / Math.max(1e-3, sorted[k]);
    if (ratio > maxGapRatio) {
      maxGapRatio = ratio;
      splitIdx = k;
    }
  }
  const hasBimodal = maxGapRatio > 1.8 && splitIdx > 4 && sorted.length - splitIdx > 4;
  const bandLowMed = hasBimodal ? medianOf(sorted.slice(0, splitIdx + 1)) : globalMedian;
  const bandHighMed = hasBimodal ? medianOf(sorted.slice(splitIdx + 1)) : globalMedian;
  const splitThreshold = hasBimodal ? (sorted[splitIdx] + sorted[splitIdx + 1]) * 0.5 : Infinity;

  let corrections = 0;
  for (let si = 0; si < shapeSubpaths.length; si++) {
    if (!eligibleSp[si]) continue;
    const sp = shapeSubpaths[si];
    const idxs = perSpIndices[si];
    const m = idxs.length;
    if (m < 8) continue;

    const totalDelta = new Float32Array(m);
    const ramp = 4;

    for (const run of spRuns[si]) {
      const L = run.length;
      if (L < 7) continue;

      // 1. Optional medial-axis centerline smoothing on rough hand-drawn strokes
      let runAvgW = 0;
      for (let r = 0; r < L; r++) runAvgW += filteredW[idxs[run[r]]];
      runAvgW /= L;

      const centerShifts = new Float32Array(L);
      if (sp.roughness01 >= 0.20 && L >= 9 && runAvgW >= 10.5) {
        const midsOrig: Pt[] = new Array(L);
        for (let r = 0; r < L; r++) {
          const bp = allPts[idxs[run[r]]];
          const opp = allPts[filteredOpp[idxs[run[r]]]];
          midsOrig[r] = { x: (bp.x + opp.x) * 0.5, y: (bp.y + opp.y) * 0.5 };
        }
        let midsSmooth = midsOrig.map(p => ({ ...p }));
        const centerPasses = Math.round(2 + smooth01 * sp.roughness01 * 5);
        const stepMid = (src: Pt[], w: number, stride: number): Pt[] => {
          const dst = new Array<Pt>(L);
          for (let r = 0; r < L; r++) {
            if (r < stride || r >= L - stride) { dst[r] = src[r]; continue; }
            dst[r] = {
              x: src[r].x + w * (0.5 * (src[r - stride].x + src[r + stride].x) - src[r].x),
              y: src[r].y + w * (0.5 * (src[r - stride].y + src[r + stride].y) - src[r].y)
            };
          }
          return dst;
        };
        for (let p = 0; p < centerPasses; p++) {
          midsSmooth = stepMid(midsSmooth, 0.46, 1);
          midsSmooth = stepMid(midsSmooth, -0.48, 1);
          if (L >= 20 && runAvgW >= 14) {
            midsSmooth = stepMid(midsSmooth, 0.42, 2);
            midsSmooth = stepMid(midsSmooth, -0.44, 2);
          }
        }
        const widthWeight = clamp((runAvgW - 10) / 6, 0, 1);
        const centerBlend = clamp(sp.roughness01 * (0.45 + smooth01 * 0.55) * widthWeight, 0, 1);
        const maxShift = diag * 0.024;
        for (let r = 0; r < L; r++) {
          const bp = allPts[idxs[run[r]]];
          const dx = midsSmooth[r].x - midsOrig[r].x;
          const dy = midsSmooth[r].y - midsOrig[r].y;
          // Negative inward projection because application subtracts `n * delta`
          centerShifts[r] = clamp(-(dx * bp.nx + dy * bp.ny) * centerBlend, -maxShift, maxShift);
        }
      }

      // 2. Thickness normalization + combined feathered shift along this contiguous run
      const rawRunDelta = new Float32Array(L);
      let avgTarget = globalMedian;
      for (let r = 0; r < L; r++) {
        const bi = idxs[run[r]];
        const wMeasured = filteredW[bi];
        const target = hasBimodal ? (wMeasured <= splitThreshold ? bandLowMed : bandHighMed) : globalMedian;
        avgTarget = target;
        let thickDelta = 0;
        if (uniformity01 > 0.04 && Math.abs(target - wMeasured) / Math.max(1, target) >= 0.025) {
          thickDelta = clamp((target - wMeasured) * 0.48 * uniformity01, -0.32 * wMeasured, 0.32 * target);
        }
        const edgeDist = Math.min(r + 1, L - r);
        const wRamp = edgeDist <= ramp ? 0.5 * (1 - Math.cos((Math.PI * edgeDist) / ramp)) : 1;
        rawRunDelta[r] = (thickDelta + centerShifts[r]) * wRamp;
      }

      let smoothRun = rawRunDelta;
      for (let pass = 0; pass < 4; pass++) {
        const next = new Float32Array(L);
        for (let r = 1; r < L - 1; r++) {
          next[r] = 0.25 * smoothRun[r - 1] + 0.5 * smoothRun[r] + 0.25 * smoothRun[r + 1];
        }
        smoothRun = next;
      }

      const maxTotal = Math.max(2, avgTarget * 0.42);
      for (let r = 0; r < L; r++) {
        totalDelta[run[r]] = clamp(smoothRun[r], -maxTotal, maxTotal);
      }
    }

    for (let k = 0; k < m; k++) {
      const d = totalDelta[k];
      if (Math.abs(d) < 0.06) continue;
      const bp = allPts[idxs[k]];
      if (bp.isCorner) continue;
      sp.pts[bp.ptIdx].x -= bp.nx * d;
      sp.pts[bp.ptIdx].y -= bp.ny * d;
      corrections++;
    }
  }

  return { corrections, medianStrokeW: globalMedian };
}

// ─── Stage 3 & 4: Span Fitting, Arc Fitting, Schneider Cubics & G1/G2 ──

const bezEval = (t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt => {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
  };
};

const bezD1 = (t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt => {
  const u = 1 - t;
  return {
    x: 3 * (u * u * (p1.x - p0.x) + 2 * u * t * (p2.x - p1.x) + t * t * (p3.x - p2.x)),
    y: 3 * (u * u * (p1.y - p0.y) + 2 * u * t * (p2.y - p1.y) + t * t * (p3.y - p2.y))
  };
};

const bezD2 = (t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt => {
  const u = 1 - t;
  return {
    x: 6 * (u * (p2.x - 2 * p1.x + p0.x) + t * (p3.x - 2 * p2.x + p1.x)),
    y: 6 * (u * (p2.y - 2 * p1.y + p0.y) + t * (p3.y - 2 * p2.y + p1.y))
  };
};

function tangentAtRange(pts: Pt[], k: number, halfWin: number): Pt {
  const a = Math.max(0, k - halfWin);
  const b = Math.min(pts.length - 1, k + halfWin);
  if (b - a < 1) return dir(pts[Math.max(0, k - 1)], pts[Math.min(pts.length - 1, k + 1)]);
  return fitLinePts(pts.slice(a, b + 1)).d;
}

function fitCubicSpan(pts: Pt[], t0: Pt, t1: Pt): { c1: Pt; c2: Pt; err: number; worst: number } {
  const N = pts.length;
  const p0 = pts[0], p3 = pts[N - 1];
  const chord = dist(p0, p3);
  const u = new Float64Array(N);
  for (let i = 1; i < N; i++) u[i] = u[i - 1] + dist(pts[i], pts[i - 1]);
  const total = u[N - 1] || 1;
  for (let i = 1; i < N; i++) u[i] /= total;

  let a1 = chord / 3, a2 = chord / 3;
  const solve = () => {
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    for (let i = 0; i < N; i++) {
      const t = u[i], s = 1 - t;
      const b1 = 3 * s * s * t, b2 = 3 * s * t * t;
      const A1x = t0.x * b1, A1y = t0.y * b1;
      const A2x = -t1.x * b2, A2y = -t1.y * b2;
      c00 += A1x * A1x + A1y * A1y;
      c01 += A1x * A2x + A1y * A2y;
      c11 += A2x * A2x + A2y * A2y;
      const base = bezEval(t, p0, p0, p3, p3);
      const rx = pts[i].x - base.x, ry = pts[i].y - base.y;
      x0 += A1x * rx + A1y * ry;
      x1 += A2x * rx + A2y * ry;
    }
    const det = c00 * c11 - c01 * c01;
    if (Math.abs(det) > 1e-9) {
      const n1 = (x0 * c11 - x1 * c01) / det;
      const n2 = (c00 * x1 - c01 * x0) / det;
      if (n1 > 0.02 * chord && n2 > 0.02 * chord && n1 < 2.2 * chord && n2 < 2.2 * chord) {
        a1 = n1; a2 = n2; return;
      }
    }
    a1 = chord / 3; a2 = chord / 3;
  };

  const ctrl = (): [Pt, Pt] => [
    { x: p0.x + t0.x * a1, y: p0.y + t0.y * a1 },
    { x: p3.x - t1.x * a2, y: p3.y - t1.y * a2 }
  ];

  solve();
  for (let it = 0; it < 5; it++) {
    const [c1, c2] = ctrl();
    for (let i = 1; i < N - 1; i++) {
      const t = u[i];
      const q = bezEval(t, p0, c1, c2, p3);
      const d1 = bezD1(t, p0, c1, c2, p3);
      const d2 = bezD2(t, p0, c1, c2, p3);
      const dx = q.x - pts[i].x, dy = q.y - pts[i].y;
      const den = d1.x * d1.x + d1.y * d1.y + dx * d2.x + dy * d2.y;
      if (Math.abs(den) > 1e-9) {
        u[i] = clamp(t - (dx * d1.x + dy * d1.y) / den, 0, 1);
      }
    }
    solve();
  }

  const [c1, c2] = ctrl();
  let err = 0, worst = 1;
  for (let i = 1; i < N - 1; i++) {
    const q = bezEval(u[i], p0, c1, c2, p3);
    const d = Math.hypot(q.x - pts[i].x, q.y - pts[i].y);
    if (d > err) { err = d; worst = i; }
  }
  return { c1, c2, err, worst };
}

function tryFitExactCircle(pts: Pt[], eps: number): { cx: number; cy: number; r: number } | null {
  const n = pts.length;
  if (n < 10) return null;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const p of pts) {
    const u = p.x - mx, v = p.y - my;
    suu += u * u; suv += u * v; svv += v * v;
    suuu += u * u * u; svvv += v * v * v;
    suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-6) return null;
  const b1 = 0.5 * (suuu + suvv), b2 = 0.5 * (svvv + svuu);
  const uc = (b1 * svv - b2 * suv) / det;
  const vc = (suu * b2 - suv * b1) / det;
  const cx = mx + uc, cy = my + vc;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  if (!Number.isFinite(r) || r < 3) return null;
  let err2 = 0, maxErr = 0;
  for (const p of pts) {
    const d = Math.abs(Math.hypot(p.x - cx, p.y - cy) - r);
    err2 += d * d;
    if (d > maxErr) maxErr = d;
  }
  const rms = Math.sqrt(err2 / n);
  if (rms <= Math.max(0.65, eps * 0.72) && maxErr <= Math.max(1.5, eps * 1.45)) {
    return { cx, cy, r };
  }
  return null;
}

/** Tests if open curve slice `pts` fits a genuine circular SVG `A` arc within tight radial tolerance. */
function tryFitCircularArcSeg(pts: Pt[], tol: number, cubicErr = Infinity): PathSeg | null {
  const n = pts.length;
  if (n < 10) return null;
  const a = pts[0], b = pts[n - 1];
  const chord = dist(a, b);
  if (chord < 24) return null;

  const mx = (a.x + b.x) * 0.5, my = (a.y + b.y) * 0.5;
  const ux = (b.x - a.x) / chord, uy = (b.y - a.y) / chord;
  const nx = -uy, ny = ux;

  let maxPerp = 0, bestMidIdx = Math.floor(n / 2), signSum = 0;
  for (let i = 1; i < n - 1; i++) {
    const perp = (pts[i].x - mx) * nx + (pts[i].y - my) * ny;
    signSum += perp;
    if (Math.abs(perp) > Math.abs(maxPerp)) {
      maxPerp = perp;
      bestMidIdx = i;
    }
  }
  const sag = Math.abs(maxPerp);
  if (sag < Math.max(2.2, chord * 0.065) || sag > chord * 1.15) return null;

  const sideSign = signSum >= 0 ? 1 : -1;
  for (let i = 2; i < n - 2; i++) {
    const perp = (pts[i].x - mx) * nx + (pts[i].y - my) * ny;
    if (perp * sideSign < -Math.max(0.5, tol * 0.45)) return null;
  }

  const R = (chord * chord * 0.25 + sag * sag) / (2 * sag);
  if (!Number.isFinite(R) || R > chord * 6) return null;
  const dCenter = -sideSign * (R - sag);
  const cx = mx + nx * dCenter;
  const cy = my + ny * dCenter;

  let err2 = 0, maxErr = 0;
  for (let i = 1; i < n - 1; i++) {
    const dr = Math.abs(Math.hypot(pts[i].x - cx, pts[i].y - cy) - R);
    err2 += dr * dr;
    if (dr > maxErr) maxErr = dr;
  }
  const rms = Math.sqrt(err2 / (n - 2));
  const maxRms = Math.min(0.6, tol * 0.52);
  const maxPeak = Math.min(1.2, tol * 0.95);
  if (rms > maxRms || maxErr > maxPeak || maxErr > cubicErr * 0.92) return null;

  const angA = Math.atan2(a.y - cy, a.x - cx);
  const angB = Math.atan2(b.y - cy, b.x - cx);
  const angMid = Math.atan2(pts[bestMidIdx].y - cy, pts[bestMidIdx].x - cx);

  let dTheta = Math.atan2(Math.sin(angB - angA), Math.cos(angB - angA));
  const midDelta = Math.atan2(Math.sin(angMid - angA), Math.cos(angMid - angA));
  if (dTheta * midDelta < 0 || Math.abs(midDelta) > Math.abs(dTheta)) {
    dTheta = dTheta > 0 ? dTheta - Math.PI * 2 : dTheta + Math.PI * 2;
  }
  if (Math.abs(dTheta) < (34 * Math.PI) / 180 || Math.abs(dTheta) > Math.PI * 1.35) return null;

  const large: 0 | 1 = Math.abs(dTheta) > Math.PI ? 1 : 0;
  const sweep: 0 | 1 = dTheta >= 0 ? 1 : 0;
  return { t: 'A', rx: R, ry: R, rot: 0, large, sweep, p: { ...b } };
}

function straightPrefixLen(pts: Pt[], tol: number, minPts: number): number {
  const N = pts.length;
  if (N < minPts + 2) return 0;
  let good = 0;
  for (let k = minPts; k < N; k++) {
    if (fitLinePts(pts.slice(0, k + 1)).max <= tol) good = k;
    else break;
  }
  return good >= minPts ? good : 0;
}

function fitPolishSpan(
  pts: Pt[],
  t0: Pt,
  t1: Pt,
  lineTol: number,
  curveEps: number,
  fitArcs: boolean,
  out: PathSeg[],
  depth = 0,
  canPeelStart = true,
  canPeelEnd = true,
  roughness01 = 0,
  lineFits?: Map<PathSeg, { c: Pt; d: Pt }>
): void {
  const N = pts.length;
  const p0 = pts[0], pN = pts[N - 1];
  const emitLine = (endPt: Pt, srcPts: Pt[]) => {
    const seg: PathSeg = { t: 'L', p: { ...endPt } };
    if (lineFits && srcPts.length >= 6 && dist(srcPts[0], srcPts[srcPts.length - 1]) >= 24) {
      const trim = srcPts.length >= 10 ? Math.min(8, Math.floor(srcPts.length * 0.16)) : 1;
      const interior = srcPts.slice(trim, srcPts.length - trim);
      if (interior.length >= 3) {
        const fl = fitLinePts(interior);
        lineFits.set(seg, { c: fl.c, d: fl.d });
      }
    }
    out.push(seg);
  };
  if (N <= 2) { out.push({ t: 'L', p: { ...pN } }); return; }

  // 1. Straight-line classification across entire span (protect one-sided curved arches from flattening)
  const dx = pN.x - p0.x, dy = pN.y - p0.y;
  const chord = Math.hypot(dx, dy) || 1;
  let maxDev = 0;
  let signedSum = 0;
  let absSum = 0;
  let sqSum = 0;
  for (let i = 1; i < N - 1; i++) {
    const s = ((pts[i].x - p0.x) * dy - (pts[i].y - p0.y) * dx) / chord;
    const d = Math.abs(s);
    if (d > maxDev) maxDev = d;
    signedSum += s;
    absSum += d;
    sqSum += d * d;
  }
  const rmsDev = Math.sqrt(sqSum / Math.max(1, N - 2));
  const isOneSidedArch = chord > 18 && absSum > 1e-3 && Math.abs(signedSum) / absSum > 0.74;
  const effectiveLineTol =
    depth === 0 ? (isOneSidedArch ? Math.min(0.45, lineTol * 0.48) : lineTol) : Math.min(0.32, lineTol * 0.35);
  if (maxDev <= effectiveLineTol) {
    emitLine(pN, pts);
    return;
  }
  if (
    depth === 0 &&
    !isOneSidedArch &&
    roughness01 >= 0.25 &&
    chord >= 26 &&
    absSum > 1e-3 &&
    Math.abs(signedSum) / absSum < 0.58 &&
    rmsDev <= Math.max(lineTol * 1.1, chord * 0.022)
  ) {
    const oscTol = Math.max(lineTol, Math.min(chord * 0.044, lineTol * 2.25));
    if (maxDev <= oscTol) {
      emitLine(pN, pts);
      return;
    }
  }
  if (
    depth === 0 &&
    roughness01 >= 0.30 &&
    chord >= 64 &&
    maxDev <= Math.max(lineTol * 1.45, Math.min(4.2, chord * 0.032)) &&
    rmsDev <= Math.max(lineTol * 0.85, Math.min(2.4, chord * 0.019)) &&
    dot(t0, t1) > Math.cos((12 * Math.PI) / 180)
  ) {
    emitLine(pN, pts);
    return;
  }

  // Evaluate single cubic fit early so we never peel chord facets off a smooth curve
  const fit = fitCubicSpan(pts, t0, t1);

  // 2. Peel at most ONE true straight wall from start and/or end
  const minWallPts = 10;
  const minWallPx = Math.max(16, chord * 0.28);
  if (depth <= 1 && N > minWallPts * 2) {
    const wallTol = Math.min(0.42, lineTol * 0.38);
    if (canPeelStart) {
      const pre = straightPrefixLen(pts, wallTol, minWallPts);
      const isLongFlatWall = pre >= Math.max(16, N * 0.34) && fitLinePts(pts.slice(0, pre + 1)).max <= wallTol * 0.75;
      if (pre > 0 && pre < N - 4 && dist(p0, pts[pre]) >= minWallPx && (fit.err > curveEps * 0.85 || isLongFlatWall)) {
        const fl = fitLinePts(pts.slice(0, pre + 1));
        const s = (pts[pre].x - fl.c.x) * fl.d.x + (pts[pre].y - fl.c.y) * fl.d.y;
        const brk = { x: fl.c.x + fl.d.x * s, y: fl.c.y + fl.d.y * s };
        const rest = pts.slice(pre);
        rest[0] = brk;
        emitLine(brk, pts.slice(0, pre + 1));
        fitPolishSpan(rest, dir(p0, brk), t1, lineTol, curveEps, fitArcs, out, depth + 1, false, canPeelEnd, roughness01, lineFits);
        return;
      }
    }

    if (canPeelEnd) {
      const rev = pts.slice().reverse();
      const suf = straightPrefixLen(rev, wallTol, minWallPts);
      const isLongFlatWall = suf >= Math.max(16, N * 0.34) && fitLinePts(rev.slice(0, suf + 1)).max <= wallTol * 0.75;
      if (suf > 0 && suf < N - 4 && dist(pts[N - 1 - suf], pN) >= minWallPx && (fit.err > curveEps * 0.85 || isLongFlatWall)) {
        const fr = fitLinePts(rev.slice(0, suf + 1));
        const endR = rev[suf];
        const s = (endR.x - fr.c.x) * fr.d.x + (endR.y - fr.c.y) * fr.d.y;
        const brk = { x: fr.c.x + fr.d.x * s, y: fr.c.y + fr.d.y * s };
        const head = pts.slice(0, N - suf);
        head[head.length - 1] = brk;
        fitPolishSpan(head, t0, dir(brk, pN), lineTol, curveEps, fitArcs, out, depth + 1, false, false, roughness01, lineFits);
        emitLine(pN, pts.slice(N - 1 - suf));
        return;
      }
    }
  }

  // 3. True Circular Arc (`A`) fit (only on full corner-to-corner spans where an arc beats or equals a cubic)
  if (fitArcs && depth === 0) {
    const arcSeg = tryFitCircularArcSeg(pts, curveEps, fit.err);
    if (arcSeg) {
      out.push(arcSeg);
      return;
    }
  }

  // 4. Single Schneider cubic fit
  if (fit.err <= curveEps || N <= 5 || depth >= 10) {
    out.push({ t: 'C', c1: fit.c1, c2: fit.c2, p: { ...pN } });
    return;
  }

  // 5. Split at worst deviation point with shared smooth tangent
  let k = clamp(fit.worst, 3, N - 4);
  if (Math.abs(k - (N - 1) * 0.5) > N * 0.32) k = Math.round((N - 1) * 0.5);
  const m = clamp(Math.floor(N / 7), 3, 9);
  let tk = tangentAtRange(pts, k, m);
  // Snap extremum tangents near H/V within 3.5°
  const s3 = Math.sin((3.5 * Math.PI) / 180);
  if (Math.abs(tk.y) <= s3) tk = { x: Math.sign(tk.x) || 1, y: 0 };
  else if (Math.abs(tk.x) <= s3) tk = { x: 0, y: Math.sign(tk.y) || 1 };

  fitPolishSpan(pts.slice(0, k + 1), t0, tk, lineTol, curveEps, fitArcs, out, depth + 1, false, false, roughness01, lineFits);
  fitPolishSpan(pts.slice(k), tk, t1, lineTol, curveEps, fitArcs, out, depth + 1, false, false, roughness01, lineFits);
}

/** Snaps nearly-0°/45°/90°/135° `L` edges cleanly and re-intersects adjacent `L→L` corners with fold protection. */
function snapLinesToAxes(
  sp: Subpath,
  axisTolDeg: number,
  pinOpenEndpoints = false,
  lineFits?: Map<PathSeg, { c: Pt; d: Pt }>,
  axisLock?: { axis: 'vertical' | 'horizontal'; center: number } | null
): { sp: Subpath; snappedCount: number } {
  const m = sp.segs.length;
  if (m === 0) return { sp, snappedCount: 0 };

  const start = { ...sp.start };
  const segs: PathSeg[] = sp.segs.map(s =>
    s.t === 'C'
      ? { t: 'C', c1: { ...s.c1 }, c2: { ...s.c2 }, p: { ...s.p } }
      : s.t === 'A'
      ? { ...s, p: { ...s.p } }
      : { t: 'L', p: { ...s.p } }
  );

  const tolRad = (axisTolDeg * Math.PI) / 180;
  const lineTargetDir: (Pt | null)[] = new Array(m).fill(null);
  const lineOrigDir: (Pt | null)[] = new Array(m).fill(null);
  const lineCenter: (Pt | null)[] = new Array(m).fill(null);
  let snappedCount = 0;
  let hasWallFit = false;

  let cur = start;
  for (let i = 0; i < m; i++) {
    const s = segs[i];
    if (s.t === 'L') {
      const dx = s.p.x - cur.x;
      const dy = s.p.y - cur.y;
      const len = Math.hypot(dx, dy);
      if (len >= 5) {
        const od = { x: dx / len, y: dy / len };
        lineOrigDir[i] = od;
        const lf = lineFits?.get(sp.segs[i]);
        const baseDir = lf
          ? dot(lf.d, od) >= 0
            ? lf.d
            : { x: -lf.d.x, y: -lf.d.y }
          : od;
        const baseCenter = lf ? lf.c : { x: (cur.x + s.p.x) * 0.5, y: (cur.y + s.p.y) * 0.5 };
        if (lf) hasWallFit = true;

        const origAng = Math.atan2(dy, dx);
        const ang = Math.atan2(baseDir.y, baseDir.x);
        const stepAng = Math.PI / 4; // 0°, ±45°, ±90°, ±135°, 180°
        const nearest = Math.round(ang / stepAng) * stepAng;
        if (tolRad > 0 && Math.abs(ang - nearest) <= tolRad && (Math.abs(ang - nearest) > 1e-4 || Boolean(lf))) {
          lineTargetDir[i] = { x: Math.cos(nearest), y: Math.sin(nearest) };
          lineCenter[i] = baseCenter;
          if (Math.abs(origAng - nearest) > 1e-4) snappedCount++;
        } else {
          lineTargetDir[i] = baseDir;
          lineCenter[i] = baseCenter;
        }
      }
    }
    cur = s.p;
  }

  if (snappedCount === 0 && !hasWallFit) return { sp, snappedCount: 0 };

  const segOkAfter = (idx: number, pA: Pt, pB: Pt): boolean => {
    if (segs[idx].t !== 'L') return true;
    const od = lineOrigDir[idx];
    if (!od) return true;
    const len = dist(pA, pB);
    if (len < 1.5) return false;
    return dot(dir(pA, pB), od) >= 0.72;
  };

  const tryMoveAnchor = (segEndingAtAnchor: number, nx: number, ny: number): boolean => {
    if (pinOpenEndpoints && !sp.closed && (segEndingAtAnchor < 0 || segEndingAtAnchor === m - 1)) {
      if (!axisLock) return false;
      if (axisLock.axis === 'vertical') nx = axisLock.center;
      else ny = axisLock.center;
    }
    const prevPt = segEndingAtAnchor < 0 ? start : segs[segEndingAtAnchor].p;
    const candidate = { x: nx, y: ny };
    if (dist(candidate, prevPt) > 10) return false;
    // Check incident L segments will not invert or collapse
    if (segEndingAtAnchor < 0 || (sp.closed && segEndingAtAnchor === m - 1)) {
      if (!segOkAfter(0, candidate, segs[0].p)) return false;
      if (sp.closed) {
        const prevP = m >= 2 ? segs[m - 2].p : candidate;
        if (!segOkAfter(m - 1, prevP, candidate)) return false;
      }
    } else {
      const prevP = segEndingAtAnchor === 0 ? start : segs[segEndingAtAnchor - 1].p;
      if (!segOkAfter(segEndingAtAnchor, prevP, candidate)) return false;
      if (segEndingAtAnchor + 1 < m) {
        if (!segOkAfter(segEndingAtAnchor + 1, candidate, segs[segEndingAtAnchor + 1].p)) return false;
      }
    }

    const dx = nx - prevPt.x;
    const dy = ny - prevPt.y;
    if (segEndingAtAnchor < 0 || (sp.closed && segEndingAtAnchor === m - 1)) {
      start.x = nx; start.y = ny;
      if (segs[0]?.t === 'C') { segs[0].c1.x += dx; segs[0].c1.y += dy; }
      if (sp.closed) {
        segs[m - 1].p.x = nx; segs[m - 1].p.y = ny;
        if (segs[m - 1].t === 'C') {
          const last = segs[m - 1] as { t: 'C'; c1: Pt; c2: Pt; p: Pt };
          last.c2.x += dx; last.c2.y += dy;
        }
      }
    } else {
      const seg = segs[segEndingAtAnchor];
      seg.p.x = nx; seg.p.y = ny;
      if (seg.t === 'C') { seg.c2.x += dx; seg.c2.y += dy; }
      const nxt = segs[segEndingAtAnchor + 1];
      if (nxt?.t === 'C') { nxt.c1.x += dx; nxt.c1.y += dy; }
    }
    return true;
  };

  // First project endpoints orthogonally onto snapped line axes
  for (let i = 0; i < m; i++) {
    const td = lineTargetDir[i];
    const tc = lineCenter[i];
    if (!td || !tc || segs[i].t !== 'L') continue;
    const pStart = i === 0 ? start : segs[i - 1].p;
    const pEnd = segs[i].p;
    const s0 = (pStart.x - tc.x) * td.x + (pStart.y - tc.y) * td.y;
    const s1 = (pEnd.x - tc.x) * td.x + (pEnd.y - tc.y) * td.y;
    tryMoveAnchor(i - 1, tc.x + td.x * s0, tc.y + td.y * s0);
    tryMoveAnchor(i, tc.x + td.x * s1, tc.y + td.y * s1);
  }

  // Re-intersect adjacent L→L snapped pairs so corners stay exact
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    if (!sp.closed && j === 0) break;
    if (segs[i].t !== 'L' || segs[j].t !== 'L') continue;
    const d1 = lineTargetDir[i], c1 = lineCenter[i];
    const d2 = lineTargetDir[j], c2 = lineCenter[j];
    if (!d1 || !c1 || !d2 || !c2) continue;
    if (Math.abs(cross(d1, d2)) < 0.15) continue;
    const ix = intersectLines({ c: c1, d: d1 }, { c: c2, d: d2 });
    if (ix && dist(ix, segs[i].p) <= 12) {
      tryMoveAnchor(i, ix.x, ix.y);
    }
  }

  if (sp.closed && m > 0) segs[m - 1].p = { ...start };
  return { sp: { closed: sp.closed, start, segs }, snappedCount };
}

/** Removes sub-pixel segments and collapses acute backtracking corner spikes (< 4.5px). */
function cleanDegenerateSegs(sp: Subpath): Subpath {
  if (sp.segs.length < 2) return sp;
  let start = { ...sp.start };
  let segs = sp.segs.map(s =>
    s.t === 'C'
      ? { t: 'C' as const, c1: { ...s.c1 }, c2: { ...s.c2 }, p: { ...s.p } }
      : s.t === 'A'
      ? { ...s, p: { ...s.p } }
      : { t: 'L' as const, p: { ...s.p } }
  );

  // Drop tiny <0.6px segments that only add micro-jags
  const filtered: PathSeg[] = [];
  let cur = start;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const chord = dist(cur, s.p);
    const tinyCubic =
      s.t === 'C' && chord < 0.6 && dist(cur, s.c1) < 0.8 && dist(s.c2, s.p) < 0.8;
    const tinyLine = s.t === 'L' && chord < 0.5;
    if ((tinyLine || tinyCubic) && (filtered.length > 0 || i < segs.length - 1)) {
      if (filtered.length > 0) filtered[filtered.length - 1].p = { ...s.p };
      else start = { ...s.p };
      cur = s.p;
      continue;
    }
    filtered.push(s);
    cur = s.p;
  }
  segs = filtered;

  // Collapse acute L->L backtracking spikes (dot < -0.75 and short leg <= 4.5px)
  let changed = true;
  let guard = 0;
  while (changed && segs.length >= 3 && guard++ < 8) {
    changed = false;
    for (let i = 0; i < segs.length - 1; i++) {
      const a = segs[i];
      const b = segs[i + 1];
      if (a.t !== 'L' || b.t !== 'L') continue;
      const pPrev = i === 0 ? start : segs[i - 1].p;
      const l1 = dist(pPrev, a.p);
      const l2 = dist(a.p, b.p);
      if (Math.min(l1, l2) <= 4.5 && dot(dir(pPrev, a.p), dir(a.p, b.p)) < -0.75) {
        a.p = { ...b.p };
        segs.splice(i + 1, 1);
        changed = true;
        break;
      }
    }
  }

  if (sp.closed && segs.length > 0) segs[segs.length - 1].p = { ...start };
  return { closed: sp.closed, start, segs };
}

/** Merges collinear adjacent `L→L` segments and enforces G1 / G2 continuity on C joins. */
function enforceG1G2AndMerge(
  spIn: Subpath,
  sharpAnchorPts: Pt[],
  curveSmoothness01: number,
  cornerSharpness: number
): Subpath {
  const sp = cleanDegenerateSegs(spIn);
  let start = { ...sp.start };
  const merged: PathSeg[] = [];
  const cosCollinear = Math.cos((2.0 * Math.PI) / 180);

  // 1. Merge consecutive collinear L→L
  for (let i = 0; i < sp.segs.length; i++) {
    const s = sp.segs[i];
    if (s.t === 'L') {
      const last = merged[merged.length - 1];
      const prevPt = last ? last.p : start;
      if (dist(prevPt, s.p) < 0.03) continue;
      if (last && last.t === 'L') {
        const prevPrev = merged.length >= 2 ? merged[merged.length - 2].p : start;
        if (dot(dir(prevPrev, last.p), dir(last.p, s.p)) >= cosCollinear) {
          last.p = { ...s.p };
          continue;
        }
      }
    }
    merged.push(
      s.t === 'C'
        ? { t: 'C', c1: { ...s.c1 }, c2: { ...s.c2 }, p: { ...s.p } }
        : s.t === 'A'
        ? { ...s, p: { ...s.p } }
        : { t: 'L', p: { ...s.p } }
    );
  }

  if (
    sp.closed &&
    merged.length >= 3 &&
    merged[0].t === 'L' &&
    merged[merged.length - 1].t === 'L'
  ) {
    const a = merged[merged.length - 2].p;
    const b = merged[merged.length - 1].p;
    const c = merged[0].p;
    if (dot(dir(a, b), dir(b, c)) >= cosCollinear) {
      start = { ...c };
      merged.shift();
      merged[merged.length - 1].p = { ...start };
    }
  }

  const isSharpVertex = (p: Pt): boolean =>
    sharpAnchorPts.some(spPt => dist(spPt, p) < 4.0);

  // 2. G1 tangent alignment & G2 handle-length balancing across smooth C joins
  const m = merged.length;
  const cosG1 = Math.cos((24 * Math.PI) / 180);
  const s35 = Math.sin((3.5 * Math.PI) / 180);

  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    if (!sp.closed && j === 0) break;
    const a = merged[i], b = merged[j];
    const anchor = a.p;
    if (isSharpVertex(anchor)) continue;

    if (a.t === 'C' && b.t === 'C') {
      const inVec = sub(anchor, a.c2);
      const outVec = sub(b.c1, anchor);
      const lIn = Math.hypot(inVec.x, inVec.y);
      const lOut = Math.hypot(outVec.x, outVec.y);
      if (lIn < 0.8 || lOut < 0.8) continue;

      const uIn = { x: inVec.x / lIn, y: inVec.y / lIn };
      const uOut = { x: outVec.x / lOut, y: outVec.y / lOut };
      if (dot(uIn, uOut) < cosG1) continue;

      let avg = norm({ x: uIn.x * lIn + uOut.x * lOut, y: uIn.y * lIn + uOut.y * lOut });
      if (Math.abs(avg.y) <= s35) avg = { x: Math.sign(avg.x) || 1, y: 0 };
      else if (Math.abs(avg.x) <= s35) avg = { x: 0, y: Math.sign(avg.y) || 1 };

      // Preserve least-squares solved handle lengths so spans of unequal chord length never collapse
      a.c2 = { x: anchor.x - avg.x * lIn, y: anchor.y - avg.y * lIn };
      b.c1 = { x: anchor.x + avg.x * lOut, y: anchor.y + avg.y * lOut };
    } else if (a.t === 'L' && b.t === 'C') {
      const aPrev = i === 0 ? start : merged[i - 1].p;
      const uLine = dir(aPrev, anchor);
      const lOut = dist(anchor, b.c1);
      if (lOut > 0.8 && dot(uLine, dir(anchor, b.c1)) >= cosG1) {
        b.c1 = { x: anchor.x + uLine.x * lOut, y: anchor.y + uLine.y * lOut };
      }
    } else if (a.t === 'C' && b.t === 'L') {
      const uLine = dir(anchor, b.p);
      const lIn = dist(a.c2, anchor);
      if (lIn > 0.8 && dot(dir(a.c2, anchor), uLine) >= cosG1) {
        a.c2 = { x: anchor.x - uLine.x * lIn, y: anchor.y - uLine.y * lIn };
      }
    }
  }

  // 3. Optional subtle corner rounding when user lowers cornerSharpness below 35
  if (cornerSharpness < 35 && merged.length >= 3) {
    const radius = ((35 - cornerSharpness) / 35) * 4.2;
    const rounded: PathSeg[] = [];
    const kKappa = 0.5522847;
    for (let i = 0; i < merged.length; i++) {
      const curSeg = merged[i];
      const nextSeg = merged[(i + 1) % merged.length];
      if (curSeg.t === 'L' && nextSeg.t === 'L' && (sp.closed || i + 1 < merged.length)) {
        const pPrev = i === 0 ? start : merged[i - 1].p;
        const corner = curSeg.p;
        const pNext = nextSeg.p;
        const l1 = dist(pPrev, corner), l2 = dist(corner, pNext);
        const r = Math.min(radius, l1 * 0.32, l2 * 0.32);
        if (r >= 0.4) {
          const u1 = dir(corner, pPrev);
          const u2 = dir(corner, pNext);
          const pA = { x: corner.x + u1.x * r, y: corner.y + u1.y * r };
          const pB = { x: corner.x + u2.x * r, y: corner.y + u2.y * r };
          rounded.push({ t: 'L', p: pA });
          rounded.push({
            t: 'C',
            c1: { x: pA.x + (corner.x - pA.x) * kKappa, y: pA.y + (corner.y - pA.y) * kKappa },
            c2: { x: pB.x + (corner.x - pB.x) * kKappa, y: pB.y + (corner.y - pB.y) * kKappa },
            p: pB
          });
          if (i === merged.length - 1 && sp.closed) start = { ...pB };
          continue;
        }
      }
      rounded.push(curSeg);
    }
    if (sp.closed && rounded.length > 0) rounded[rounded.length - 1].p = { ...start };
    return { closed: sp.closed, start, segs: rounded };
  }

  if (sp.closed && merged.length > 0) merged[merged.length - 1].p = { ...start };
  return { closed: sp.closed, start, segs: merged };
}

// ─── Stage 5: Symmetry Enforcement & Coordinate/Grid Alignment ──

function meanMirrorError(pts: Pt[], mapPt: (p: Pt) => Pt): number {
  if (pts.length === 0) return Infinity;
  let total = 0;
  for (const p of pts) {
    const mp = mapPt(p);
    let best = Infinity;
    for (const q of pts) {
      const d = (mp.x - q.x) ** 2 + (mp.y - q.y) ** 2;
      if (d < best) best = d;
    }
    total += Math.sqrt(best);
  }
  return total / pts.length;
}

function getAllAnchors(sp: Subpath): Pt[] {
  if (!sp.closed) return [sp.start, ...sp.segs.map(s => s.p)];
  return sp.segs.length > 0 ? sp.segs.map(s => s.p) : [sp.start];
}

function trySymmetrizeBilateral(
  subpaths: Subpath[],
  axis: 'vertical' | 'horizontal',
  centerVal: number,
  symTol: number
): boolean {
  const mirror = (p: Pt): Pt =>
    axis === 'vertical'
      ? { x: 2 * centerVal - p.x, y: p.y }
      : { x: p.x, y: 2 * centerVal - p.y };

  // Snapshot original for safe rollback if any subpath fails verification
  const backups = subpaths.map(sp => JSON.stringify(sp));
  let matchedAny = false;

  // Helper: symmetrize self-symmetric closed subpath
  const symmetrizeSelf = (sp: Subpath): boolean => {
    if (!sp.closed || sp.segs.length < 2) return false;
    const m = sp.segs.length;

    // 2-arc exact circle: keep radius & diameter 100% invariant while centering onto axis
    if (m === 2 && sp.segs[0].t === 'A' && sp.segs[1].t === 'A') {
      const p0 = sp.segs[0].p;
      const p1 = sp.segs[1].p;
      const cxC = (p0.x + p1.x) * 0.5;
      const cyC = (p0.y + p1.y) * 0.5;
      if (axis === 'vertical' && Math.abs(cxC - centerVal) <= symTol) {
        const dx = centerVal - cxC;
        p0.x += dx; p1.x += dx;
        sp.start = { ...p1 };
        return true;
      }
      if (axis === 'horizontal' && Math.abs(cyC - centerVal) <= symTol) {
        const dy = centerVal - cyC;
        p0.y += dy; p1.y += dy;
        sp.start = { ...p1 };
        return true;
      }
      return false;
    }

    if (m < 3 || sp.segs.some(s => s.t === 'A')) return false;
    const anchors = sp.segs.map(s => s.p); // anchors[i] = segs[i].p; segs[i] goes from anchors[(i-1+m)%m] -> anchors[i]
    const partner = new Int32Array(m).fill(-1);

    for (let i = 0; i < m; i++) {
      const mp = mirror(anchors[i]);
      let bestJ = -1, bestD = symTol * 1.4;
      for (let j = 0; j < m; j++) {
        const d = dist(mp, anchors[j]);
        if (d <= bestD) { bestD = d; bestJ = j; }
      }
      if (bestJ === -1) return false;
      partner[i] = bestJ;
    }

    // Verify involutive pairing
    for (let i = 0; i < m; i++) {
      if (partner[partner[i]] !== i) return false;
    }

    const snapAxisPt = (p: Pt) =>
      axis === 'vertical'
        ? { x: centerVal, y: p.y }
        : { x: p.x, y: centerVal };

    const origAnchors = anchors.map(a => ({ ...a }));
    for (let i = 0; i < m; i++) {
      const j = partner[i];
      if (i === j) {
        const sPt = snapAxisPt(anchors[i]);
        anchors[i].x = sPt.x;
        anchors[i].y = sPt.y;
      } else if (i < j) {
        const mi = mirror(anchors[j]);
        const ax = (anchors[i].x + mi.x) * 0.5;
        const ay = (anchors[i].y + mi.y) * 0.5;
        anchors[i].x = ax; anchors[i].y = ay;
        const mj = mirror(anchors[i]);
        anchors[j].x = mj.x; anchors[j].y = mj.y;
      }
    }

    // Shift cubic handles along with their anchor displacements first, then average mirrored pairs
    for (let i = 0; i < m; i++) {
      const seg = sp.segs[i];
      if (seg.t === 'C') {
        const prevIdx = (i - 1 + m) % m;
        const dx0 = anchors[prevIdx].x - origAnchors[prevIdx].x;
        const dy0 = anchors[prevIdx].y - origAnchors[prevIdx].y;
        const dx1 = anchors[i].x - origAnchors[i].x;
        const dy1 = anchors[i].y - origAnchors[i].y;
        seg.c1.x += dx0; seg.c1.y += dy0;
        seg.c2.x += dx1; seg.c2.y += dy1;
      }
    }

    for (let i = 0; i < m; i++) {
      const candIdx = partner[(i - 1 + m) % m];
      const segA = sp.segs[i];
      const segB = sp.segs[candIdx];
      if (segA.t === 'C' && segB.t === 'C' && i < candIdx) {
        if (dist(mirror(anchors[i]), anchors[candIdx]) < symTol * 1.5 && dist(mirror(anchors[(i - 1 + m) % m]), anchors[(candIdx - 1 + m) % m]) > symTol * 1.5) {
          const mc2 = mirror(segB.c2);
          const mc1 = mirror(segB.c1);
          const avg1 = { x: (segA.c1.x + mc2.x) * 0.5, y: (segA.c1.y + mc2.y) * 0.5 };
          const avg2 = { x: (segA.c2.x + mc1.x) * 0.5, y: (segA.c2.y + mc1.y) * 0.5 };
          segA.c1 = avg1; segA.c2 = avg2;
          segB.c2 = mirror(avg1); segB.c1 = mirror(avg2);
        }
      }
    }

    sp.start = { ...sp.segs[m - 1].p };
    return true;
  };

  // Helper: symmetrize paired distinct subpaths A & B (must lie on opposite sides of axis with matching size)
  const subpathBox = (sp: Subpath) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of sp.segs) {
      if (s.p.x < minX) minX = s.p.x;
      if (s.p.x > maxX) maxX = s.p.x;
      if (s.p.y < minY) minY = s.p.y;
      if (s.p.y > maxY) maxY = s.p.y;
    }
    const w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
    return { cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5, area: w * h };
  };

  const symmetrizePair = (a: Subpath, b: Subpath): boolean => {
    if (a.segs.length !== b.segs.length || a.segs.length === 0) return false;
    if (a.segs.some(s => s.t === 'A') || b.segs.some(s => s.t === 'A')) return false;
    const boxA = subpathBox(a), boxB = subpathBox(b);
    if (Math.abs(boxA.area - boxB.area) / Math.max(boxA.area, boxB.area) > 0.2) return false;
    const offA = axis === 'vertical' ? boxA.cx - centerVal : boxA.cy - centerVal;
    const offB = axis === 'vertical' ? boxB.cx - centerVal : boxB.cy - centerVal;
    // Never pair concentric contours centered on the axis; must lie on opposite sides
    if (Math.abs(offA) < symTol * 0.8 || Math.abs(offB) < symTol * 0.8 || offA * offB >= 0) return false;

    const m = a.segs.length;
    const matchIdx = new Int32Array(m).fill(-1);
    const used = new Uint8Array(m);
    for (let i = 0; i < m; i++) {
      const mp = mirror(a.segs[i].p);
      let bestJ = -1;
      let bestD = symTol * 1.4;
      for (let j = 0; j < m; j++) {
        if (used[j]) continue;
        const d = dist(mp, b.segs[j].p);
        if (d <= bestD) { bestD = d; bestJ = j; }
      }
      if (bestJ === -1) return false;
      matchIdx[i] = bestJ;
      used[bestJ] = 1;
    }

    for (let i = 0; i < m; i++) {
      const src = a.segs[i].p;
      const dst = b.segs[matchIdx[i]].p;
      const mp = mirror(dst);
      const avg = { x: (src.x + mp.x) * 0.5, y: (src.y + mp.y) * 0.5 };
      src.x = avg.x; src.y = avg.y;
      const mAvg = mirror(avg);
      dst.x = mAvg.x; dst.y = mAvg.y;
    }
    if (a.closed) a.start = { ...a.segs[m - 1].p };
    if (b.closed) b.start = { ...b.segs[m - 1].p };
    return true;
  };

  for (let i = 0; i < subpaths.length; i++) {
    if (symmetrizeSelf(subpaths[i])) {
      matchedAny = true;
    } else {
      // Try finding a mirror partner subpath
      const ptsA = getAllAnchors(subpaths[i]);
      for (let j = i + 1; j < subpaths.length; j++) {
        const ptsB = getAllAnchors(subpaths[j]);
        if (ptsA.length !== ptsB.length) continue;
        const ok = ptsA.every(pa => ptsB.some(pb => dist(mirror(pa), pb) <= symTol * 1.6));
        if (ok && symmetrizePair(subpaths[i], subpaths[j])) {
          matchedAny = true;
          break;
        }
      }
    }
  }

  if (!matchedAny) {
    backups.forEach((raw, idx) => { subpaths[idx] = JSON.parse(raw) as Subpath; });
  }
  return matchedAny;
}

function trySymmetrizeRotational(
  subpaths: Subpath[],
  cx: number,
  cy: number,
  symTol: number,
  folds: number[] = [4, 3, 2]
): boolean {
  const rotPt = (p: Pt, rad: number): Pt => {
    const dx = p.x - cx, dy = p.y - cy;
    const c = Math.cos(rad), s = Math.sin(rad);
    return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
  };

  for (const fold of folds) {
    const angle = (Math.PI * 2) / fold;
    const backups = subpaths.map(sp => JSON.stringify(sp));
    let anySnapped = false;

    for (const sp of subpaths) {
      if (!sp.closed || sp.segs.length < fold || sp.segs.some(s => s.t === 'A')) continue;
      const m = sp.segs.length;
      const anchors = sp.segs.map(s => s.p);
      const origAnchors = anchors.map(a => ({ ...a }));
      const nextMap = new Int32Array(m).fill(-1);
      let ok = true;

      const cA = Math.cos(angle);
      const sA = Math.sin(angle);
      for (let i = 0; i < m; i++) {
        const rp = rotPt(anchors[i], angle);
        const vi = dir(anchors[(i - 1 + m) % m], anchors[i]);
        const rvi = { x: vi.x * cA - vi.y * sA, y: vi.x * sA + vi.y * cA };
        let bestJ = -1, bestD = symTol * 0.85;
        for (let j = 0; j < m; j++) {
          if (sp.segs[i].t !== sp.segs[j].t) continue;
          const d = dist(rp, anchors[j]);
          if (d > bestD) continue;
          const vj = dir(anchors[(j - 1 + m) % m], anchors[j]);
          if (dot(rvi, vj) < 0.72) continue;
          bestD = d;
          bestJ = j;
        }
        if (bestJ === -1) { ok = false; break; }
        nextMap[i] = bestJ;
      }
      if (!ok) continue;

      const visited = new Uint8Array(m);
      let cycleValid = true;
      for (let i = 0; i < m; i++) {
        if (visited[i]) continue;
        const cycle: number[] = [];
        let cur = i;
        while (!visited[cur] && cycle.length <= fold + 1) {
          visited[cur] = 1;
          cycle.push(cur);
          cur = nextMap[cur];
        }
        if (cur !== i || (cycle.length !== fold && cycle.length !== 1)) {
          cycleValid = false;
          break;
        }
        if (cycle.length === 1) {
          anchors[i].x = cx;
          anchors[i].y = cy;
        } else {
          let avgX = 0, avgY = 0;
          for (let k = 0; k < fold; k++) {
            const pBack = rotPt(anchors[cycle[k]], -k * angle);
            avgX += pBack.x;
            avgY += pBack.y;
          }
          const base = { x: avgX / fold, y: avgY / fold };
          for (let k = 0; k < fold; k++) {
            const snapped = rotPt(base, k * angle);
            anchors[cycle[k]].x = snapped.x;
            anchors[cycle[k]].y = snapped.y;
          }
        }
      }

      if (cycleValid) {
        for (let i = 0; i < m; i++) {
          const seg = sp.segs[i];
          if (seg.t === 'C') {
            const prevIdx = (i - 1 + m) % m;
            seg.c1.x += anchors[prevIdx].x - origAnchors[prevIdx].x;
            seg.c1.y += anchors[prevIdx].y - origAnchors[prevIdx].y;
            seg.c2.x += anchors[i].x - origAnchors[i].x;
            seg.c2.y += anchors[i].y - origAnchors[i].y;
          }
        }
        sp.start = { ...sp.segs[m - 1].p };
        anySnapped = true;
      }
    }

    if (anySnapped) return true;
    backups.forEach((raw, idx) => { subpaths[idx] = JSON.parse(raw) as Subpath; });
  }
  return false;
}

function alignCoordinatesAndGrid(subpaths: Subpath[], diag: number, gridSnap: number): void {
  const clusterTol = Math.max(0.5, Math.min(1.2, diag * 0.002));

  interface AnchorRef {
    pt: Pt;
    inCtrl?: Pt;
    outCtrl?: Pt;
    hasLineNeighbor: boolean;
  }

  const refs: AnchorRef[] = [];
  for (const sp of subpaths) {
    const m = sp.segs.length;
    if (m === 0) continue;
    // Never grid-warp 2-arc exact circles
    if (m === 2 && sp.segs[0].t === 'A' && sp.segs[1].t === 'A') continue;
    for (let i = 0; i < m; i++) {
      const seg = sp.segs[i];
      const next = sp.segs[(i + 1) % m];
      const ref: AnchorRef = {
        pt: seg.p,
        inCtrl: seg.t === 'C' ? seg.c2 : undefined,
        outCtrl: (sp.closed || i + 1 < m) && next?.t === 'C' ? next.c1 : undefined,
        hasLineNeighbor: seg.t === 'L' || Boolean((sp.closed || i + 1 < m) && next?.t === 'L')
      };
      refs.push(ref);
    }
    if (!sp.closed) {
      refs.push({
        pt: sp.start,
        outCtrl: sp.segs[0]?.t === 'C' ? sp.segs[0].c1 : undefined,
        hasLineNeighbor: sp.segs[0]?.t === 'L'
      });
    }
  }

  if (refs.length === 0) return;

  // 1. Cluster near-aligned X and Y coordinates ONLY on straight-line corner anchors to align stems & baselines
  const lineRefs = refs.filter(r => r.hasLineNeighbor);
  const snapCoordAxis = (axis: 'x' | 'y') => {
    const sorted = lineRefs.slice().sort((a, b) => a.pt[axis] - b.pt[axis]);
    let startIdx = 0;
    while (startIdx < sorted.length) {
      let endIdx = startIdx;
      while (
        endIdx + 1 < sorted.length &&
        sorted[endIdx + 1].pt[axis] - sorted[startIdx].pt[axis] <= clusterTol
      ) {
        endIdx++;
      }
      if (endIdx > startIdx) {
        let avg = 0;
        for (let k = startIdx; k <= endIdx; k++) avg += sorted[k].pt[axis];
        avg /= endIdx - startIdx + 1;
        for (let k = startIdx; k <= endIdx; k++) {
          const r = sorted[k];
          const delta = avg - r.pt[axis];
          r.pt[axis] = avg;
          if (r.inCtrl) r.inCtrl[axis] += delta;
          if (r.outCtrl) r.outCtrl[axis] += delta;
        }
      }
      startIdx = endIdx + 1;
    }
  };

  if (lineRefs.length >= 2) {
    snapCoordAxis('x');
    snapCoordAxis('y');
  }

  // 2. Grid snap anchors rigidly with their attached cubic handles
  if (gridSnap > 0) {
    const snapV = (v: number) => Math.round(v / gridSnap) * gridSnap;
    for (const r of refs) {
      const nx = snapV(r.pt.x);
      const ny = snapV(r.pt.y);
      const dx = nx - r.pt.x;
      const dy = ny - r.pt.y;
      r.pt.x = nx;
      r.pt.y = ny;
      if (r.inCtrl) { r.inCtrl.x += dx; r.inCtrl.y += dy; }
      if (r.outCtrl) { r.outCtrl.x += dx; r.outCtrl.y += dy; }
    }
  }

  for (const sp of subpaths) {
    if (sp.closed && sp.segs.length > 0) {
      sp.start = { ...sp.segs[sp.segs.length - 1].p };
    }
  }
}

// ─── Exact Circle / Rectangle / Regular N-gon / Star Fitters ─────

function signedAreaPts(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

function subpathSignedAreaPts(sp: Subpath): number {
  if (sp.segs.length < 2) return 0;
  const pts: Pt[] = [sp.start, ...sp.segs.map(s => s.p)];
  return signedAreaPts(pts);
}

function buildCircleSubpath(cx: number, cy: number, r: number, fitArcs: boolean, hole = false): Subpath {
  if (fitArcs) {
    const top = { x: cx, y: cy - r };
    const bot = { x: cx, y: cy + r };
    const sweep: 0 | 1 = hole ? 0 : 1;
    return {
      closed: true,
      start: top,
      segs: [
        { t: 'A', rx: r, ry: r, rot: 0, large: 0, sweep, p: bot },
        { t: 'A', rx: r, ry: r, rot: 0, large: 0, sweep, p: top }
      ]
    };
  }
  const KAPPA = 0.5522847498307936;
  const s = hole ? -1 : 1;
  const k = r * KAPPA;
  const top: Pt = { x: cx, y: cy - r };
  const right: Pt = { x: cx + s * r, y: cy };
  const bot: Pt = { x: cx, y: cy + r };
  const left: Pt = { x: cx - s * r, y: cy };
  return {
    closed: true,
    start: top,
    segs: [
      { t: 'C', c1: { x: cx + s * k, y: cy - r }, c2: { x: cx + s * r, y: cy - k }, p: right },
      { t: 'C', c1: { x: cx + s * r, y: cy + k }, c2: { x: cx + s * k, y: cy + r }, p: bot },
      { t: 'C', c1: { x: cx - s * k, y: cy + r }, c2: { x: cx - s * r, y: cy + k }, p: left },
      { t: 'C', c1: { x: cx - s * r, y: cy - k }, c2: { x: cx - s * k, y: cy - r }, p: top }
    ]
  };
}

function polyDistanceStats(pts: Pt[], poly: Pt[]): { rms: number; p95Err: number; maxErr: number } {
  const n = pts.length;
  if (n === 0) return { rms: 0, p95Err: 0, maxErr: 0 };
  const dists = new Float64Array(n);
  let err2 = 0;
  let maxErr = 0;
  for (let k = 0; k < n; k++) {
    const p = pts[k];
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const d = ptSegDist(p, poly[i], poly[(i + 1) % poly.length]);
      if (d < best) best = d;
    }
    dists[k] = best;
    err2 += best * best;
    if (best > maxErr) maxErr = best;
  }
  dists.sort();
  const p95Err = dists[Math.min(n - 1, Math.floor(n * 0.95))];
  return { rms: Math.sqrt(err2 / n), p95Err, maxErr };
}

function edgesStraightForPoly(
  pts: Pt[],
  poly: Pt[],
  maxSag: number,
  guardArches = true,
  isRough = false
): boolean {
  const n = pts.length;
  const m = poly.length;
  if (n < 6 || m < 3) return false;

  const idxs: number[] = [];
  for (let k = 0; k < m; k++) {
    const pk = poly[k];
    let bestI = 0, bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (pts[i].x - pk.x) ** 2 + (pts[i].y - pk.y) ** 2;
      if (d < bestD) { bestD = d; bestI = i; }
    }
    idxs.push(bestI);
  }

  for (let k = 0; k < m; k++) {
    const i0 = idxs[k];
    const i1 = idxs[(k + 1) % m];
    const span = (i1 - i0 + n) % n;
    if (span < 2) continue;
    const trim = span >= 10 ? Math.min(3, Math.floor(span * 0.14)) : 0;
    const spanPts: Pt[] = [];
    for (let s = trim; s <= span - trim; s++) {
      spanPts.push(pts[(i0 + s) % n]);
    }
    if (spanPts.length < 4) continue;

    const fl = fitLinePts(spanPts);
    const L = dist(spanPts[0], spanPts[spanPts.length - 1]) || 1;
    const maxLimit = isRough ? Math.max(maxSag, L * 0.052) : Math.max(maxSag, L * 0.022);
    if (fl.max > maxLimit) return false;
    if (isRough && fl.rms > Math.max(maxSag * 0.62, L * 0.028)) return false;

    if (guardArches) {
      const len = spanPts.length;
      const sd = new Float64Array(len);
      for (let j = 0; j < len; j++) {
        sd[j] = (spanPts[j].x - fl.c.x) * fl.d.y - (spanPts[j].y - fl.c.y) * fl.d.x;
      }
      const kEnd = Math.max(1, Math.floor(len * 0.2));
      let endA = 0, endB = 0;
      for (let j = 0; j < kEnd; j++) endA += sd[j];
      for (let j = len - kEnd; j < len; j++) endB += sd[j];
      endA /= kEnd;
      endB /= kEnd;

      const midStart = Math.floor(len * 0.3);
      const midEnd = Math.max(midStart + 1, Math.ceil(len * 0.7));
      let mid = 0;
      for (let j = midStart; j < midEnd; j++) mid += sd[j];
      mid /= midEnd - midStart;

      if (endA * endB > 0 && mid * endA < 0) {
        const quadSag = Math.abs(mid - 0.5 * (endA + endB));
        if (!isRough) {
          if (quadSag > Math.max(1.8, L * 0.024)) return false;
        } else {
          const midSign = mid >= 0 ? 1 : -1;
          const qStart = Math.floor(len * 0.25);
          const qEnd = Math.max(qStart + 1, Math.ceil(len * 0.75));
          let pureMonotonicMid = true;
          for (let j = qStart; j < qEnd; j++) {
            if (sd[j] * midSign <= 0) { pureMonotonicMid = false; break; }
          }
          if (pureMonotonicMid && quadSag > Math.max(3.6, L * 0.042)) return false;
        }
      }
    }
  }
  return true;
}

interface PolyFitResult {
  kind: 'rect' | 'ngon' | 'star';
  sp: Subpath;
  axesSnapped: number;
  cx: number;
  cy: number;
  rotRad: number;
  w?: number;
  h?: number;
  evenR?: number;
  oddR?: number;
  stepAng?: number;
  ptsCount: number;
}

/** Recognizes exact rectangles, squares, regular N-gons (3..8), and 2N-stars (6..16) with tight verification. */
function tryFitExactRectOrPoly(
  pts: Pt[],
  lineTol: number,
  axisSnap: boolean,
  axisTolDeg: number,
  roughness01: number
): PolyFitResult | null {
  const n = pts.length;
  if (n < 12) return null;
  const absArea = Math.abs(signedAreaPts(pts));
  if (absArea < 64) return null;
  const scale = Math.sqrt(absArea);
  const isRough = roughness01 >= 0.22;
  const origAreaSign = signedAreaPts(pts) >= 0;

  const mergeCollinear = (src: Pt[], degTol: number): Pt[] => {
    if (src.length < 4) return src;
    const cosStraight = Math.cos((degTol * Math.PI) / 180);
    const out: Pt[] = [];
    const m = src.length;
    for (let i = 0; i < m; i++) {
      const prv = src[(i - 1 + m) % m];
      const cur = src[i];
      const nxt = src[(i + 1) % m];
      const u = sub(cur, prv), v = sub(nxt, cur);
      const lu = Math.hypot(u.x, u.y), lv = Math.hypot(v.x, v.y);
      if (lu > 1e-3 && lv > 1e-3 && (u.x * v.x + u.y * v.y) / (lu * lv) >= cosStraight) continue;
      out.push(cur);
    }
    return out;
  };

  const maxSag = isRough
    ? Math.max(2.4, Math.min(scale * 0.055, lineTol * 2.15))
    : Math.max(1.05, lineTol * 1.02);
  const maxRms = isRough
    ? Math.max(1.5, Math.min(scale * 0.028, lineTol * 1.65))
    : Math.max(0.75, lineTol * 0.72);
  const maxErrLim = isRough
    ? Math.max(3.5, Math.min(scale * 0.062, lineTol * 2.95))
    : Math.max(1.8, lineTol * 1.6);

  const epsList = isRough
    ? [
        Math.max(1.2, Math.min(scale * 0.030, lineTol * 1.15)),
        Math.max(4.0, scale * 0.038),
        Math.max(7.5, scale * 0.062),
        Math.max(12.5, scale * 0.098)
      ]
    : [Math.max(1.2, Math.min(scale * 0.030, lineTol * 1.05))];

  for (const rdpEps of epsList) {
    let poly = rdpClosed(pts, rdpEps);
    poly = mergeCollinear(poly, 10 + roughness01 * 8);

    // Merge short rounded pen-cap corner chamfers into sharp intersections
    if (poly.length >= 5 && poly.length <= 18) {
      const maxCham = isRough ? Math.max(9.5, scale * 0.085) : Math.max(7.5, scale * 0.068);
      const fixed: Pt[] = [];
      let skipFirst = false;
      const m0 = poly.length;
      for (let i = 0; i < m0; i++) {
        if (i === 0 && skipFirst) continue;
        const prv = poly[(i - 1 + m0) % m0];
        const b = poly[i];
        const c = poly[(i + 1) % m0];
        const nxt = poly[(i + 2) % m0];
        const cham = dist(b, c);
        const a1 = dist(prv, b), a2 = dist(c, nxt);
        if (cham <= maxCham && a1 >= cham * 2.0 && a2 >= cham * 2.0) {
          const ix = intersectLines({ c: b, d: dir(prv, b) }, { c, d: dir(c, nxt) });
          const mid = { x: 0.5 * (b.x + c.x), y: 0.5 * (b.y + c.y) };
          if (ix && dist(ix, mid) <= maxCham * 1.15) {
            fixed.push(ix);
            if ((i + 1) % m0 === 0) skipFirst = true;
            else i++;
            continue;
          }
        }
        fixed.push(b);
      }
      if (skipFirst && fixed.length > 3) fixed.shift();
      if (fixed.length >= 3) poly = mergeCollinear(fixed, 10 + roughness01 * 6);
    }

    const m = poly.length;
    if (m < 3 || m > 16) continue;
    if (!edgesStraightForPoly(pts, poly, maxSag, true, isRough)) continue;

    // 1. Rectangle / Square (m === 4)
    if (m === 4) {
      let rightAngled = true;
      const edgeAngles: number[] = [];
      for (let i = 0; i < 4; i++) {
        const a = poly[i], b = poly[(i + 1) % 4], c = poly[(i + 2) % 4];
        const u = sub(b, a), v = sub(c, b);
        const lu = Math.hypot(u.x, u.y), lv = Math.hypot(v.x, v.y);
        if (lu < 4 || lv < 4) { rightAngled = false; break; }
        if (Math.abs((u.x * v.x + u.y * v.y) / (lu * lv)) > Math.sin((12 * Math.PI) / 180)) {
          rightAngled = false;
          break;
        }
        edgeAngles.push(Math.atan2(u.y, u.x));
      }
      if (rightAngled) {
        let sx = 0, sy = 0;
        for (const a of edgeAngles) {
          sx += Math.cos(a * 4);
          sy += Math.sin(a * 4);
        }
        let baseAng = Math.atan2(sy, sx) / 4;
        let snappedAxes = 0;
        if (axisSnap) {
          const snapStep = Math.PI / 4;
          const snapped = Math.round(baseAng / snapStep) * snapStep;
          if (Math.abs(baseAng - snapped) <= ((axisTolDeg * 1.65 * Math.PI) / 180)) {
            baseAng = snapped;
            snappedAxes = 4;
          }
        }
        const cos = Math.cos(baseAng), sin = Math.sin(baseAng);
        const us = poly.map(p => p.x * cos + p.y * sin).sort((a, b) => a - b);
        const vs = poly.map(p => -p.x * sin + p.y * cos).sort((a, b) => a - b);
        let u0 = (us[0] + us[1]) * 0.5, u1 = (us[2] + us[3]) * 0.5;
        let v0 = (vs[0] + vs[1]) * 0.5, v1 = (vs[2] + vs[3]) * 0.5;

        // Refine each wall from trimmed interior contour points to remove outward RDP corner-peak bias
        const rectIdxs: number[] = [];
        for (let k = 0; k < 4; k++) {
          const pk = poly[k];
          let bestI = 0, bestD = Infinity;
          for (let i = 0; i < n; i++) {
            const d = (pts[i].x - pk.x) ** 2 + (pts[i].y - pk.y) ** 2;
            if (d < bestD) { bestD = d; bestI = i; }
          }
          rectIdxs.push(bestI);
        }
        const uMinWalls: number[] = [], uMaxWalls: number[] = [];
        const vMinWalls: number[] = [], vMaxWalls: number[] = [];
        for (let k = 0; k < 4; k++) {
          const i0 = rectIdxs[k], i1 = rectIdxs[(k + 1) % 4];
          const span = (i1 - i0 + n) % n;
          if (span < 6) continue;
          const trim = Math.min(6, Math.floor(span * 0.16));
          const duEdge = (poly[(k + 1) % 4].x - poly[k].x) * cos + (poly[(k + 1) % 4].y - poly[k].y) * sin;
          const dvEdge = -(poly[(k + 1) % 4].x - poly[k].x) * sin + (poly[(k + 1) % 4].y - poly[k].y) * cos;
          const isVerticalInUV = Math.abs(duEdge) < Math.abs(dvEdge);
          let sumCoord = 0, cnt = 0;
          for (let s = trim; s <= span - trim; s++) {
            const pt = pts[(i0 + s) % n];
            sumCoord += isVerticalInUV ? pt.x * cos + pt.y * sin : -pt.x * sin + pt.y * cos;
            cnt++;
          }
          if (cnt >= 3) {
            const meanC = sumCoord / cnt;
            if (isVerticalInUV) {
              if (Math.abs(meanC - u0) <= Math.abs(meanC - u1)) uMinWalls.push(meanC);
              else uMaxWalls.push(meanC);
            } else {
              if (Math.abs(meanC - v0) <= Math.abs(meanC - v1)) vMinWalls.push(meanC);
              else vMaxWalls.push(meanC);
            }
          }
        }
        const nu0 = uMinWalls.length ? uMinWalls.reduce((s, x) => s + x, 0) / uMinWalls.length : u0;
        const nu1 = uMaxWalls.length ? uMaxWalls.reduce((s, x) => s + x, 0) / uMaxWalls.length : u1;
        const nv0 = vMinWalls.length ? vMinWalls.reduce((s, x) => s + x, 0) / vMinWalls.length : v0;
        const nv1 = vMaxWalls.length ? vMaxWalls.reduce((s, x) => s + x, 0) / vMaxWalls.length : v1;
        if (nu1 - nu0 > 4 && nv1 - nv0 > 4) {
          u0 = nu0; u1 = nu1; v0 = nv0; v1 = nv1;
        }

        let rw = u1 - u0, rh = v1 - v0;
        const cu = (u0 + u1) * 0.5, cv = (v0 + v1) * 0.5;
        if (Math.abs(rw - rh) / Math.max(1, rw, rh) < 0.055) {
          const side = (rw + rh) * 0.5;
          rw = rh = side;
          u0 = cu - side * 0.5; u1 = cu + side * 0.5;
          v0 = cv - side * 0.5; v1 = cv + side * 0.5;
        }
        const unrot = (u: number, v: number): Pt => ({ x: u * cos - v * sin, y: u * sin + v * cos });
        const rect: Pt[] = [unrot(u0, v0), unrot(u1, v0), unrot(u1, v1), unrot(u0, v1)];
        if ((signedAreaPts(rect) >= 0) !== origAreaSign) rect.reverse();
        const st = polyDistanceStats(pts, rect);
        const rectFits = isRough
          ? st.rms <= maxRms && st.p95Err <= maxErrLim * 0.85 && st.maxErr <= maxErrLim * 1.55
          : st.rms <= maxRms && st.maxErr <= maxErrLim;
        if (rectFits) {
          const center = unrot(cu, cv);
          return {
            kind: 'rect',
            sp: { closed: true, start: rect[0], segs: [...rect.slice(1), rect[0]].map(p => ({ t: 'L', p })) },
            axesSnapped: snappedAxes,
            cx: center.x,
            cy: center.y,
            rotRad: baseAng,
            w: rw,
            h: rh,
            ptsCount: 4
          };
        }
      }
    }

    // 2. Regular N-gon (m = 3..8, excluding 4 which step 1 handles as rectangle/square)
    if (m >= 3 && m <= 8 && m !== 4) {
      let cx = 0, cy = 0;
      for (const p of poly) { cx += p.x; cy += p.y; }
      cx /= m; cy /= m;
      const radii = poly.map(p => Math.hypot(p.x - cx, p.y - cy));
      const meanR = radii.reduce((s, r) => s + r, 0) / m;
      const maxRDev = Math.max(...radii.map(r => Math.abs(r - meanR) / Math.max(1, meanR)));
      if (maxRDev < (isRough ? 0.14 : 0.08)) {
        const sign = origAreaSign ? 1 : -1;
        const stepAng = (sign * Math.PI * 2) / m;
        let sx = 0, sy = 0;
        for (let i = 0; i < m; i++) {
          const a = Math.atan2(poly[i].y - cy, poly[i].x - cx) - i * stepAng;
          sx += Math.cos(a); sy += Math.sin(a);
        }
        let base = Math.atan2(sy, sx);
        if (axisSnap) {
          const snapStep = Math.PI / (2 * m);
          const snappedBase = Math.round(base / snapStep) * snapStep;
          if (Math.abs(base - snappedBase) <= ((axisTolDeg * 1.4 * Math.PI) / 180)) base = snappedBase;
        }
        const ngon: Pt[] = Array.from({ length: m }, (_, i) => ({
          x: cx + meanR * Math.cos(base + i * stepAng),
          y: cy + meanR * Math.sin(base + i * stepAng)
        }));
        const st = polyDistanceStats(pts, ngon);
        if (st.rms <= maxRms && st.maxErr <= maxErrLim) {
          return {
            kind: 'ngon',
            sp: { closed: true, start: ngon[0], segs: [...ngon.slice(1), ngon[0]].map(p => ({ t: 'L', p })) },
            axesSnapped: 0,
            cx,
            cy,
            rotRad: base,
            ptsCount: m
          };
        }
      }
    }

    // 3. Alternating-radius 2N-gon Star (m = 6..16 even)
    if (m >= 6 && m <= 16 && m % 2 === 0) {
      let cx = 0, cy = 0, wSum = 0;
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        const l = dist(a, b);
        cx += 0.5 * (a.x + b.x) * l;
        cy += 0.5 * (a.y + b.y) * l;
        wSum += l;
      }
      if (wSum > 1e-6) {
        cx /= wSum;
        cy /= wSum;
      } else {
        for (const p of poly) { cx += p.x; cy += p.y; }
        cx /= m; cy /= m;
      }
      const radii = poly.map(p => Math.hypot(p.x - cx, p.y - cy));
      const evenR = radii.filter((_, i) => i % 2 === 0);
      const oddR = radii.filter((_, i) => i % 2 === 1);
      const med = (arr: number[]) => {
        const s = arr.slice().sort((a, b) => a - b);
        return s.length % 2 ? s[(s.length - 1) >> 1] : 0.5 * (s[(s.length >> 1) - 1] + s[s.length >> 1]);
      };
      const medEven = med(evenR);
      const medOdd = med(oddR);
      const devEven = Math.max(...evenR.map(r => Math.abs(r - medEven) / Math.max(1, medEven)));
      const devOdd = Math.max(...oddR.map(r => Math.abs(r - medOdd) / Math.max(1, medOdd)));
      const ratio = Math.max(medEven, medOdd) / Math.max(1, Math.min(medEven, medOdd));
      const outerIsEven = medEven >= medOdd;
      const devOuter = outerIsEven ? devEven : devOdd;
      const devInner = outerIsEven ? devOdd : devEven;

      if (ratio > 1.18 && devOuter < (isRough ? 0.16 : 0.10) && devInner < (isRough ? 0.22 : 0.11)) {
        const sign = origAreaSign ? 1 : -1;
        const stepAng = (sign * Math.PI * 2) / m;
        let sx = 0, sy = 0;
        for (let i = 0; i < m; i++) {
          const a = Math.atan2(poly[i].y - cy, poly[i].x - cx) - i * stepAng;
          sx += Math.cos(a); sy += Math.sin(a);
        }
        let base = Math.atan2(sy, sx);
        if (axisSnap) {
          const snapStep = Math.PI / m;
          const snappedBase = Math.round(base / snapStep) * snapStep;
          if (Math.abs(base - snappedBase) <= ((axisTolDeg * 1.5 * Math.PI) / 180)) base = snappedBase;
        }
        const star: Pt[] = Array.from({ length: m }, (_, i) => {
          const r = i % 2 === 0 ? medEven : medOdd;
          return {
            x: cx + r * Math.cos(base + i * stepAng),
            y: cy + r * Math.sin(base + i * stepAng)
          };
        });
        const st = polyDistanceStats(pts, star);
        const starFits = isRough
          ? st.rms <= maxRms * 1.15 && st.p95Err <= maxErrLim && st.maxErr <= maxErrLim * 1.65
          : st.rms <= maxRms * 1.15 && st.maxErr <= maxErrLim * 1.15;
        if (starFits) {
          return {
            kind: 'star',
            sp: { closed: true, start: star[0], segs: [...star.slice(1), star[0]].map(p => ({ t: 'L', p })) },
            axesSnapped: 0,
            cx,
            cy,
            rotRad: base,
            evenR: medEven,
            oddR: medOdd,
            stepAng,
            ptsCount: m
          };
        }
      }
    }
  }

  return null;
}

/** Locks concentric circles/rectangles/stars in a shape to exact shared centers, angles & equalized wall widths. */
function lockConcentricPrimitives(
  subpaths: Subpath[],
  primMeta: (PolyFitResult | { kind: 'circle'; cx: number; cy: number; r: number; hole: boolean } | null)[],
  fitArcs: boolean
): void {
  // 1. Concentric rectangles: shared center & equalized wall thickness
  const rects = primMeta
    .map((m, idx) => ({ m, idx }))
    .filter((x): x is { m: PolyFitResult; idx: number } => Boolean(x.m && x.m.kind === 'rect'));
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i].m, b = rects[j].m;
      if (!a.w || !a.h || !b.w || !b.h) continue;
      const rotDiff = Math.abs(Math.sin(2 * (a.rotRad - b.rotRad)));
      if (rotDiff > 0.08) continue;
      const outerW = Math.max(a.w, b.w), outerH = Math.max(a.h, b.h);
      const innerW = Math.min(a.w, b.w), innerH = Math.min(a.h, b.h);
      if (dist({ x: a.cx, y: a.cy }, { x: b.cx, y: b.cy }) > Math.max(outerW, outerH) * 0.1) continue;
      if (innerW >= outerW * 0.96 || innerH >= outerH * 0.96) continue;

      const avgCx = (a.cx + b.cx) * 0.5;
      const avgCy = (a.cy + b.cy) * 0.5;
      const wallT = clamp(((outerW - innerW) + (outerH - innerH)) * 0.25, 2, Math.min(outerW, outerH) * 0.42);
      const newInnerW = Math.max(4, outerW - 2 * wallT);
      const newInnerH = Math.max(4, outerH - 2 * wallT);
      const rot = Math.abs(Math.sin(2 * a.rotRad)) < 0.02 ? Math.round(a.rotRad / (Math.PI / 4)) * (Math.PI / 4) : a.rotRad;
      const cos = Math.cos(rot), sin = Math.sin(rot);

      const buildRectSp = (rw: number, rh: number, origSign: boolean): Subpath => {
        const hw = rw * 0.5, hh = rh * 0.5;
        const mapPt = (u: number, v: number): Pt => ({ x: avgCx + u * cos - v * sin, y: avgCy + u * sin + v * cos });
        const pts: Pt[] = [mapPt(-hw, -hh), mapPt(hw, -hh), mapPt(hw, hh), mapPt(-hw, hh)];
        if ((signedAreaPts(pts) >= 0) !== origSign) pts.reverse();
        return { closed: true, start: pts[0], segs: [...pts.slice(1), pts[0]].map(p => ({ t: 'L', p })) };
      };

      const aIsOuter = a.w >= b.w;
      const signA = subpathSignedAreaPts(subpaths[rects[i].idx]) >= 0;
      const signB = subpathSignedAreaPts(subpaths[rects[j].idx]) >= 0;
      subpaths[rects[i].idx] = buildRectSp(aIsOuter ? outerW : newInnerW, aIsOuter ? outerH : newInnerH, signA);
      subpaths[rects[j].idx] = buildRectSp(aIsOuter ? newInnerW : outerW, aIsOuter ? newInnerH : outerH, signB);
    }
  }

  // 2. Concentric circles: snap centers together
  const circles = primMeta
    .map((m, idx) => ({ m, idx }))
    .filter((x): x is { m: { kind: 'circle'; cx: number; cy: number; r: number; hole: boolean }; idx: number } => Boolean(x.m && x.m.kind === 'circle'));
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const a = circles[i].m, b = circles[j].m;
      const maxR = Math.max(a.r, b.r);
      if (dist({ x: a.cx, y: a.cy }, { x: b.cx, y: b.cy }) <= Math.max(4, maxR * 0.08)) {
        const cx = (a.cx + b.cx) * 0.5, cy = (a.cy + b.cy) * 0.5;
        a.cx = cx; a.cy = cy;
        b.cx = cx; b.cy = cy;
        subpaths[circles[i].idx] = buildCircleSubpath(cx, cy, a.r, fitArcs, a.hole);
        subpaths[circles[j].idx] = buildCircleSubpath(cx, cy, b.r, fitArcs, b.hole);
      }
    }
  }

  // 3. Concentric stars/ngons: snap shared center AND rotation angle
  const stars = primMeta
    .map((m, idx) => ({ m, idx }))
    .filter((x): x is { m: PolyFitResult; idx: number } => Boolean(x.m && (x.m.kind === 'star' || x.m.kind === 'ngon')));
  for (let i = 0; i < stars.length; i++) {
    for (let j = i + 1; j < stars.length; j++) {
      const a = stars[i].m, b = stars[j].m;
      const outerR = Math.max(a.evenR ?? 0, a.oddR ?? 0, b.evenR ?? 0, b.oddR ?? 0);
      if (dist({ x: a.cx, y: a.cy }, { x: b.cx, y: b.cy }) > Math.max(8, outerR * 0.1)) continue;
      const avgCx = (a.cx + b.cx) * 0.5;
      const avgCy = (a.cy + b.cy) * 0.5;
      if (
        a.kind === 'star' &&
        b.kind === 'star' &&
        a.ptsCount === b.ptsCount &&
        a.evenR && a.oddR && a.stepAng &&
        b.evenR && b.oddR && b.stepAng
      ) {
        const tips = a.ptsCount / 2;
        // Wrap angle delta across rotational fold of the star
        const bAligned = (a.oddR > a.evenR) === (b.oddR > b.evenR) ? b.rotRad : b.rotRad + Math.abs(b.stepAng);
        const diff = Math.atan2(Math.sin((bAligned - a.rotRad) * tips), Math.cos((bAligned - a.rotRad) * tips)) / tips;
        const avgRot = a.rotRad + diff * 0.5;
        const buildStarSp = (r0: number, r1: number, stepA: number, rot0: number): Subpath => {
          const pts: Pt[] = Array.from({ length: a.ptsCount }, (_, k) => {
            const rad = k % 2 === 0 ? r0 : r1;
            return { x: avgCx + rad * Math.cos(rot0 + k * stepA), y: avgCy + rad * Math.sin(rot0 + k * stepA) };
          });
          return { closed: true, start: pts[0], segs: [...pts.slice(1), pts[0]].map(p => ({ t: 'L', p })) };
        };
        const aDirSame = (a.stepAng >= 0) === (b.stepAng >= 0);
        const bRot0 = (a.oddR > a.evenR) === (b.oddR > b.evenR) ? avgRot : avgRot + Math.abs(b.stepAng);
        subpaths[stars[i].idx] = buildStarSp(a.evenR, a.oddR, a.stepAng, avgRot);
        subpaths[stars[j].idx] = buildStarSp(b.evenR, b.oddR, aDirSame ? a.stepAng : -a.stepAng, bRot0);
      } else {
        const shiftSp = (sp: Subpath, ox: number, oy: number) => {
          sp.start = { x: sp.start.x + ox, y: sp.start.y + oy };
          for (const sg of sp.segs) sg.p = { x: sg.p.x + ox, y: sg.p.y + oy };
        };
        shiftSp(subpaths[stars[i].idx], avgCx - a.cx, avgCy - a.cy);
        shiftSp(subpaths[stars[j].idx], avgCx - b.cx, avgCy - b.cy);
      }
    }
  }
}

// ─── Stage 2.5: Contour-Level Half-Mirror Bilateral Symmetry ─────

function mirrorErrorStats(pts: Pt[], mapPt: (p: Pt) => Pt): { mean: number; p90: number; max: number } {
  if (pts.length === 0) return { mean: Infinity, p90: Infinity, max: Infinity };
  const errs = new Float64Array(pts.length);
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const mp = mapPt(pts[i]);
    let best = Infinity;
    for (const q of pts) {
      const d = (mp.x - q.x) ** 2 + (mp.y - q.y) ** 2;
      if (d < best) best = d;
    }
    const e = Math.sqrt(best);
    errs[i] = e;
    sum += e;
  }
  errs.sort();
  return {
    mean: sum / pts.length,
    p90: errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.9))],
    max: errs[errs.length - 1]
  };
}

function symmetrizeSampledContours(
  allShapesData: SampledSpData[][],
  symMode: PolishSymmetryMode,
  sampleStep: number,
  sharp: number
): { symmetry: 'none' | 'vertical' | 'horizontal'; axisCenter: number } {
  if (symMode === 'off' || symMode === 'rotational') return { symmetry: 'none', axisCenter: 0 };

  const fgPts: Pt[] = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const list of allShapesData) {
    for (const sData of list) {
      const pts = sData.lockedPrim
        ? sampleSubpath(sData.lockedPrim.sp, Math.max(2, sampleStep * 2)).pts
        : sData.pts;
      const stride = Math.max(1, Math.floor(pts.length / 96));
      for (let i = 0; i < pts.length; i += stride) {
        const p = pts[i];
        fgPts.push(p);
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }
  if (fgPts.length < 12 || !Number.isFinite(minX)) return { symmetry: 'none', axisCenter: 0 };

  const spanW = Math.max(1, maxX - minX);
  const spanH = Math.max(1, maxY - minY);
  const fgDiag = Math.hypot(spanW, spanH) || 100;
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;

  const findBestAxis = (axis: 'vertical' | 'horizontal', center0: number, span: number) => {
    let bestC = center0, bestMean = Infinity;
    const rad = span * 0.022;
    for (let s = -6; s <= 6; s++) {
      const c = center0 + (s / 6) * rad;
      const mapFn = axis === 'vertical' ? (p: Pt) => ({ x: 2 * c - p.x, y: p.y }) : (p: Pt) => ({ x: p.x, y: 2 * c - p.y });
      const err = meanMirrorError(fgPts, mapFn);
      if (err < bestMean) { bestMean = err; bestC = c; }
    }
    const mapBest = axis === 'vertical' ? (p: Pt) => ({ x: 2 * bestC - p.x, y: p.y }) : (p: Pt) => ({ x: p.x, y: 2 * bestC - p.y });
    const st = mirrorErrorStats(fgPts, mapBest);
    return { center: bestC, meanErr: st.mean, p90Err: st.p90, maxErr: st.max };
  };

  const vRes = symMode === 'auto' || symMode === 'vertical' ? findBestAxis('vertical', midX, spanW) : null;
  const hRes = symMode === 'auto' || symMode === 'horizontal' ? findBestAxis('horizontal', midY, spanH) : null;

  const autoMeanLim = Math.max(2.0, fgDiag * 0.021);
  const autoP90Lim = Math.max(4.5, fgDiag * 0.044);
  const autoMaxLim = Math.max(9.0, fgDiag * 0.075);
  const explicitLim = Math.max(4.0, fgDiag * 0.095);

  const vValid = Boolean(
    vRes &&
    (symMode === 'vertical'
      ? vRes.meanErr <= explicitLim
      : vRes.meanErr <= autoMeanLim && vRes.p90Err <= autoP90Lim && vRes.maxErr <= autoMaxLim)
  );
  const hValid = Boolean(
    hRes &&
    (symMode === 'horizontal'
      ? hRes.meanErr <= explicitLim
      : hRes.meanErr <= autoMeanLim && hRes.p90Err <= autoP90Lim && hRes.maxErr <= autoMaxLim)
  );
  if (!vValid && !hValid) return { symmetry: 'none', axisCenter: 0 };

  const applyAxisPass = (axis: 'vertical' | 'horizontal', center: number, recordHalf: boolean): boolean => {
    const mirror = (p: Pt): Pt =>
      axis === 'vertical' ? { x: 2 * center - p.x, y: p.y } : { x: p.x, y: 2 * center - p.y };
    const coord = (p: Pt) => (axis === 'vertical' ? p.x - center : p.y - center);
    const snapOn = (p: Pt): Pt =>
      axis === 'vertical' ? { x: center, y: p.y } : { x: p.x, y: center };

    let appliedAny = false;
    for (const list of allShapesData) {
      const done = new Uint8Array(list.length);

      // 1. Self-symmetric closed contours
      for (let si = 0; si < list.length; si++) {
        const sData = list[si];
        if (!sData.closed || sData.lockedPrim || sData.pts.length < 12) continue;
        // Preserve already-exact clean polygons unless rough/polyline
        if (sData.isCleanPolygon && sData.roughness01 < 0.15) continue;

        const pts = sData.pts;
        const n = pts.length;
        let bMin = Infinity, bMax = -Infinity, oMin = Infinity, oMax = -Infinity;
        for (const p of pts) {
          const v = axis === 'vertical' ? p.x : p.y;
          const o = axis === 'vertical' ? p.y : p.x;
          if (v < bMin) bMin = v; if (v > bMax) bMax = v;
          if (o < oMin) oMin = o; if (o > oMax) oMax = o;
        }
        const spCenter = (bMin + bMax) * 0.5;
        const spDiag = Math.hypot(bMax - bMin, oMax - oMin);
        if (Math.abs(spCenter - center) > Math.max(4, spDiag * 0.055)) continue;

        const subSample = resamplePolylineUniform(pts, true, Math.min(72, n));
        if (meanMirrorError(subSample, mirror) > Math.max(3.5, spDiag * 0.045)) continue;

        // Locate axis crossings along cyclic contour
        interface Crossing { afterIdx: number; pt: Pt; s: number }
        const crossings: Crossing[] = [];
        let cumS = 0;
        for (let i = 0; i < n; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % n];
          const ca = coord(a);
          const cb = coord(b);
          const segL = dist(a, b);
          if ((ca < 0 && cb >= 0) || (ca > 0 && cb <= 0) || (ca === 0 && cb !== 0)) {
            const t = ca === cb ? 0 : clamp(-ca / (cb - ca), 0, 1);
            const crossPt = snapOn({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
            crossings.push({ afterIdx: i, pt: crossPt, s: cumS + t * segL });
          }
          cumS += segL;
        }

        const cleanCross: Crossing[] = [];
        for (const cr of crossings) {
          const prev = cleanCross[cleanCross.length - 1];
          if (prev && Math.abs(cr.s - prev.s) < Math.max(6, cumS * 0.03)) {
            cleanCross.pop();
            continue;
          }
          cleanCross.push(cr);
        }
        if (cleanCross.length >= 2 && cumS - cleanCross[cleanCross.length - 1].s + cleanCross[0].s < Math.max(6, cumS * 0.03)) {
          cleanCross.pop();
          cleanCross.shift();
        }
        if (cleanCross.length !== 2) continue;

        const cA = cleanCross[0], cB = cleanCross[1];
        const buildArc = (fromC: Crossing, toC: Crossing): Pt[] => {
          const out: Pt[] = [{ ...fromC.pt }];
          let idx = (fromC.afterIdx + 1) % n;
          const endStop = (toC.afterIdx + 1) % n;
          let guard = 0;
          while (idx !== endStop && guard++ <= n) {
            out.push({ ...pts[idx] });
            idx = (idx + 1) % n;
          }
          out.push({ ...toC.pt });
          return out;
        };

        const arc1 = buildArc(cA, cB);
        const arc2 = buildArc(cB, cA).reverse();
        if (arc1.length < 4 || arc2.length < 4) continue;

        const meanC1 = arc1.reduce((s, p) => s + coord(p), 0) / arc1.length;
        const meanC2 = arc2.reduce((s, p) => s + coord(p), 0) / arc2.length;
        if (meanC1 * meanC2 >= 0) continue;

        const lenArc = (arr: Pt[]) => arr.slice(1).reduce((s, p, idx) => s + dist(arr[idx], p), 0);
        const avgHalfLen = (lenArc(arc1) + lenArc(arc2)) * 0.5;
        if (avgHalfLen < 6) continue;
        const M = clamp(Math.round(avgHalfLen / sampleStep) + 1, 12, 480);

        const r1 = resamplePolylineUniform(arc1, false, M);
        const r2 = resamplePolylineUniform(arc2, false, M);

        // Per-subpath paired-half error gate: rejects shapes like gear teeth that are out of phase
        const pairErrs = new Float64Array(M);
        let pairSum = 0;
        for (let k = 0; k < M; k++) {
          const d = dist(r1[k], mirror(r2[k]));
          pairErrs[k] = d;
          pairSum += d;
        }
        pairErrs.sort();
        const pairMean = pairSum / M;
        const pairP90 = pairErrs[Math.min(M - 1, Math.floor(M * 0.9))];
        if (pairMean > Math.max(3.0, spDiag * 0.028) || pairP90 > Math.max(6.5, spDiag * 0.058)) {
          continue;
        }

        const half: Pt[] = new Array(M);
        for (let k = 0; k < M; k++) {
          const mr2 = mirror(r2[k]);
          half[k] = { x: (r1[k].x + mr2.x) * 0.5, y: (r1[k].y + mr2.y) * 0.5 };
        }
        half[0] = snapOn(half[0]);
        half[M - 1] = snapOn(half[M - 1]);

        const origArea = signedAreaPts(pts);
        let fullPts: Pt[] = [...half];
        for (let k = M - 2; k >= 1; k--) fullPts.push(mirror(half[k]));
        if (fullPts.length < 6) continue;

        if ((signedAreaPts(fullPts) >= 0) !== (origArea >= 0)) {
          fullPts = fullPts.reverse();
        }

        const tangSpan = Math.min(5, Math.max(2, Math.floor((M - 1) * 0.15)));
        const d0 = dir(half[tangSpan], half[0]);
        const d1 = dir(half[M - 1 - tangSpan], half[M - 1]);
        const perpDev0 = axis === 'vertical' ? Math.abs(d0.y) : Math.abs(d0.x);
        const perpDev1 = axis === 'vertical' ? Math.abs(d1.y) : Math.abs(d1.x);
        const sharp0 = perpDev0 > Math.sin((13 * Math.PI) / 180);
        const sharp1 = perpDev1 > Math.sin((13 * Math.PI) / 180);

        sData.pts = fullPts;
        sData.corners = detectSharpCorners(
          fullPts,
          true,
          sampleStep,
          sharp,
          [],
          sData.roughness01
        );
        sData.symHalf = recordHalf
          ? { axis, center, halfPts: half, sharp0, sharp1 }
          : null;
        done[si] = 1;
        appliedAny = true;
      }

      // 2. Pair off-center mirror-partner subpaths
      for (let i = 0; i < list.length; i++) {
        if (done[i] || list[i].lockedPrim || !list[i].closed || list[i].pts.length < 8) continue;
        const ptsA = list[i].pts;
        const cxA = ptsA.reduce((s, p) => s + p.x, 0) / ptsA.length;
        const cyA = ptsA.reduce((s, p) => s + p.y, 0) / ptsA.length;
        const offA = axis === 'vertical' ? cxA - center : cyA - center;
        if (Math.abs(offA) < Math.max(6, sampleStep * 4)) continue;

        for (let j = i + 1; j < list.length; j++) {
          if (done[j] || list[j].lockedPrim || !list[j].closed || list[j].pts.length < 8) continue;
          const ptsB = list[j].pts;
          const cxB = ptsB.reduce((s, p) => s + p.x, 0) / ptsB.length;
          const cyB = ptsB.reduce((s, p) => s + p.y, 0) / ptsB.length;
          const offB = axis === 'vertical' ? cxB - center : cyB - center;
          if (offA * offB >= 0) continue;
          const mC = mirror({ x: cxB, y: cyB });
          if (dist({ x: cxA, y: cyA }, mC) > Math.max(8, fgDiag * 0.045)) continue;

          const M = clamp(Math.round((ptsA.length + ptsB.length) * 0.5), 16, 480);
          const uA = resamplePolylineUniform(ptsA, true, M);
          let uB = resamplePolylineUniform(ptsB, true, M).map(mirror);
          if ((signedAreaPts(uA) >= 0) !== (signedAreaPts(uB) >= 0)) uB.reverse();
          let bestShift = 0, bestDist = Infinity;
          for (let sh = 0; sh < M; sh++) {
            let d = 0;
            for (let k = 0; k < M; k += Math.max(1, Math.floor(M / 20))) {
              d += dist(uA[k], uB[(k + sh) % M]);
            }
            if (d < bestDist) { bestDist = d; bestShift = sh; }
          }
          if (bestDist / 20 > Math.max(4, fgDiag * 0.04)) continue;

          const avgNewA: Pt[] = Array.from({ length: M }, (_, k) => ({
            x: (uA[k].x + uB[(k + bestShift) % M].x) * 0.5,
            y: (uA[k].y + uB[(k + bestShift) % M].y) * 0.5
          }));
          let avgNewB: Pt[] = avgNewA.map(mirror);
          if ((signedAreaPts(avgNewB) >= 0) !== (signedAreaPts(ptsB) >= 0)) avgNewB.reverse();

          list[i].pts = avgNewA;
          list[j].pts = avgNewB;
          list[i].corners = detectSharpCorners(avgNewA, true, sampleStep, sharp, [], list[i].roughness01);
          list[j].corners = detectSharpCorners(avgNewB, true, sampleStep, sharp, [], list[j].roughness01);
          list[i].symHalf = null;
          list[j].symHalf = null;
          done[i] = 1;
          done[j] = 1;
          appliedAny = true;
          break;
        }
      }
    }
    return appliedAny;
  };

  const primary: 'vertical' | 'horizontal' =
    symMode === 'vertical'
      ? 'vertical'
      : symMode === 'horizontal'
      ? 'horizontal'
      : vValid && (!hValid || vRes!.meanErr <= hRes!.meanErr)
      ? 'vertical'
      : 'horizontal';
  const primaryCenter = primary === 'vertical' ? vRes!.center : hRes!.center;

  const secondary: 'vertical' | 'horizontal' | null =
    symMode === 'auto' && vValid && hValid
      ? (primary === 'vertical' ? 'horizontal' : 'vertical')
      : null;
  const secRes = secondary === 'horizontal' ? hRes : secondary === 'vertical' ? vRes : null;
  const useSecondary = Boolean(
    secondary &&
    secRes &&
    secRes.meanErr <= Math.max(2.0, fgDiag * 0.021) &&
    secRes.p90Err <= Math.max(4.5, fgDiag * 0.044)
  );

  const okPrimary = applyAxisPass(primary, primaryCenter, !useSecondary);
  if (useSecondary && secRes) {
    applyAxisPass(secondary!, secRes.center, false);
  }
  const allLockedPrim =
    allShapesData.some(list => list.length > 0) &&
    allShapesData.every(list => list.every(sData => !sData.closed || Boolean(sData.lockedPrim)));
  return okPrimary || allLockedPrim
    ? { symmetry: primary, axisCenter: primaryCenter }
    : { symmetry: 'none', axisCenter: 0 };
}

/** Fits ONE bilateral half of a symmetric contour cleanly, then mirrors exact SVG segments across `symHalf`. */
function fitMirroredHalf(
  symHalf: SymHalfInfo,
  origAreaSign: boolean,
  spLineTol: number,
  spCurveEps: number,
  settings: LogoPolishSettings,
  axisTolDeg: number,
  smooth01: number,
  sharp: number,
  roughness01 = 0,
  sampleStep = 1.0
): { sp: Subpath; axesSnapped: number } {
  const { axis, center, halfPts, sharp0, sharp1 } = symHalf;
  const M = halfPts.length;
  const mirror = (p: Pt): Pt =>
    axis === 'vertical' ? { x: 2 * center - p.x, y: p.y } : { x: p.x, y: 2 * center - p.y };
  const snapOn = (p: Pt): Pt =>
    axis === 'vertical' ? { x: center, y: p.y } : { x: p.x, y: center };

  const halfCorners = detectSharpCorners(halfPts, false, sampleStep, sharp, [], roughness01);
  const splitIdx = [0, ...halfCorners.indices.filter(i => i > 2 && i < M - 3), M - 1];
  const cornerPts: Pt[] = [
    ...(sharp0 ? [halfPts[0]] : []),
    ...halfCorners.indices.map(i => halfPts[i]),
    ...(sharp1 ? [halfPts[M - 1]] : [])
  ];

  const tanWin = clamp(Math.round(3 + smooth01 * 5), 3, 9);
  const perpTan = (intoX: number, intoY: number): Pt =>
    axis === 'vertical'
      ? { x: intoX >= 0 ? 1 : -1, y: 0 }
      : { x: 0, y: intoY >= 0 ? 1 : -1 };

  let halfSegs: PathSeg[] = [];
  const lineFits = roughness01 >= 0.22 ? new Map<PathSeg, { c: Pt; d: Pt }>() : undefined;
  for (let c = 0; c < splitIdx.length - 1; c++) {
    const span = halfPts.slice(splitIdx[c], splitIdx[c + 1] + 1);
    const m = clamp(Math.floor(span.length / 4), 2, tanWin);
    const isStartAxis = c === 0;
    const isEndAxis = c === splitIdx.length - 2;
    const t0Dir = isStartAxis && !sharp0
      ? perpTan(span[Math.min(span.length - 1, m)].x - span[0].x, span[Math.min(span.length - 1, m)].y - span[0].y)
      : tangentAtRange(span, Math.min(span.length - 2, m), m);
    const t1Dir = isEndAxis && !sharp1
      ? perpTan(span[span.length - 1].x - span[Math.max(0, span.length - 1 - m)].x, span[span.length - 1].y - span[Math.max(0, span.length - 1 - m)].y)
      : tangentAtRange(span, Math.max(1, span.length - 1 - m), m);
    fitPolishSpan(span, t0Dir, t1Dir, spLineTol, spCurveEps, settings.fitArcs, halfSegs, 0, true, true, roughness01, lineFits);
  }

  let halfSp: Subpath = { closed: false, start: { ...halfPts[0] }, segs: halfSegs };
  let snappedAxes = 0;
  if (settings.axisSnap || (lineFits && lineFits.size > 0)) {
    const snapRes = snapLinesToAxes(halfSp, settings.axisSnap ? axisTolDeg : 0, true, lineFits, { axis, center });
    halfSp = snapRes.sp;
    snappedAxes = settings.axisSnap ? snapRes.snappedCount * 2 : 0;
  }
  halfSp = enforceG1G2AndMerge(halfSp, cornerPts, smooth01, sharp);
  // Enforce exact axis tangency at smooth axis crossings after G1/G2
  halfSegs = halfSp.segs;
  if (halfSegs.length > 0) {
    halfSp.start = snapOn(halfSp.start);
    halfSegs[halfSegs.length - 1].p = snapOn(halfSegs[halfSegs.length - 1].p);
    if (!sharp0 && halfSegs[0].t === 'C') {
      const len0 = dist(halfSp.start, halfSegs[0].c1);
      if (len0 > 0.5) {
        const pt = perpTan(halfSegs[0].p.x - halfSp.start.x, halfSegs[0].p.y - halfSp.start.y);
        halfSegs[0].c1 = { x: halfSp.start.x + pt.x * len0, y: halfSp.start.y + pt.y * len0 };
      }
    }
    const lastSeg = halfSegs[halfSegs.length - 1];
    if (!sharp1 && lastSeg.t === 'C') {
      const pPrev = halfSegs.length >= 2 ? halfSegs[halfSegs.length - 2].p : halfSp.start;
      const len1 = dist(lastSeg.p, lastSeg.c2);
      if (len1 > 0.5) {
        const pt = perpTan(lastSeg.p.x - pPrev.x, lastSeg.p.y - pPrev.y);
        lastSeg.c2 = { x: lastSeg.p.x - pt.x * len1, y: lastSeg.p.y - pt.y * len1 };
      }
    }
  }

  // Mirror segments back B -> A to construct a mathematically exact symmetric loop
  const starts: Pt[] = [halfSp.start];
  for (let i = 0; i < halfSegs.length - 1; i++) starts.push(halfSegs[i].p);

  const fullSegs: PathSeg[] = [
    ...halfSegs.map(s =>
      s.t === 'C'
        ? { t: 'C' as const, c1: { ...s.c1 }, c2: { ...s.c2 }, p: { ...s.p } }
        : s.t === 'A'
        ? { ...s, p: { ...s.p } }
        : { t: 'L' as const, p: { ...s.p } }
    )
  ];

  for (let k = halfSegs.length - 1; k >= 0; k--) {
    const seg = halfSegs[k];
    const targetEnd = mirror(starts[k]);
    if (seg.t === 'L') {
      fullSegs.push({ t: 'L', p: targetEnd });
    } else if (seg.t === 'C') {
      fullSegs.push({ t: 'C', c1: mirror(seg.c2), c2: mirror(seg.c1), p: targetEnd });
    } else {
      fullSegs.push({
        t: 'A',
        rx: seg.rx,
        ry: seg.ry,
        rot: -seg.rot,
        large: seg.large,
        sweep: seg.sweep ? 0 : 1,
        p: targetEnd
      });
    }
  }

  const mergeCollinearLoop = (spIn: Subpath): Subpath => {
    if (!spIn.closed || spIn.segs.length < 3) return spIn;
    const cosTol = Math.cos((1.5 * Math.PI) / 180);
    let sStart = { ...spIn.start };
    const out: PathSeg[] = [];
    for (let i = 0; i < spIn.segs.length; i++) {
      const seg = spIn.segs[i];
      const last = out[out.length - 1];
      if (seg.t === 'L' && last && last.t === 'L') {
        const pPrev = out.length >= 2 ? out[out.length - 2].p : sStart;
        if (dot(dir(pPrev, last.p), dir(last.p, seg.p)) >= cosTol) {
          last.p = { ...seg.p };
          continue;
        }
      }
      out.push(seg);
    }
    if (out.length >= 3 && out[0].t === 'L' && out[out.length - 1].t === 'L') {
      const a = out[out.length - 2].p;
      const b = out[out.length - 1].p;
      const c = out[0].p;
      if (dot(dir(a, b), dir(b, c)) >= cosTol) {
        sStart = { ...c };
        out.shift();
        out[out.length - 1].p = { ...sStart };
      }
    }
    if (out.length > 0) out[out.length - 1].p = { ...sStart };
    return { closed: true, start: sStart, segs: out };
  };

  if (fullSegs.length > 0) fullSegs[fullSegs.length - 1].p = { ...halfSp.start };
  const rebuilt: Subpath = { closed: true, start: { ...halfSp.start }, segs: fullSegs };
  if ((subpathSignedAreaPts(rebuilt) >= 0) !== origAreaSign) {
    // Flip direction cleanly by walking backwards around fullSegs
    const revStarts = [rebuilt.start, ...rebuilt.segs.slice(0, -1).map(s => s.p)];
    const revSegs: PathSeg[] = [];
    for (let k = rebuilt.segs.length - 1; k >= 0; k--) {
      const sg = rebuilt.segs[k];
      const ep = { ...revStarts[k] };
      if (sg.t === 'L') revSegs.push({ t: 'L', p: ep });
      else if (sg.t === 'C') revSegs.push({ t: 'C', c1: { ...sg.c2 }, c2: { ...sg.c1 }, p: ep });
      else revSegs.push({ t: 'A', rx: sg.rx, ry: sg.ry, rot: sg.rot, large: sg.large, sweep: sg.sweep ? 0 : 1, p: ep });
    }
    return { sp: mergeCollinearLoop({ closed: true, start: { ...rebuilt.start }, segs: revSegs }), axesSnapped: snappedAxes };
  }
  return { sp: mergeCollinearLoop(rebuilt), axesSnapped: snappedAxes };
}

// ─── Main Public Engine Entry Point ──────────────────────────────

function polishParsedShapes(
  shapesData: { isBackdrop: boolean; isStrokeOnly: boolean; subpaths: Subpath[] }[],
  diag: number,
  settings: LogoPolishSettings,
  preserveThinFidelity = false
): {
  linesSnapped: number;
  axesSnapped: number;
  arcsFitted: number;
  cubicsFitted: number;
  thicknessCorrections: number;
  detectedSymmetry: PolishStats['detectedSymmetry'];
  fgDiag: number;
} {
  const smooth01 = clamp(settings.curveSmoothness, 0, 100) / 100;
  const line01 = clamp(settings.straightLineSnap, 0, 100) / 100;
  const thick01 = clamp(settings.thicknessUniformity, 0, 100) / 100;
  const sharp = clamp(settings.cornerSharpness, 0, 100);

  const sampleStep = clamp(diag / 420, 0.75, 1.85);
  const lineTol = 0.25 + line01 * Math.max(1.5, diag * 0.0055);
  const curveEps = 0.45 + smooth01 * Math.max(2.4, diag * 0.0085);
  const axisTolDeg = 1.1 + line01 * 4.4;

  let linesSnapped = 0;
  let axesSnapped = 0;
  let arcsFitted = 0;
  let cubicsFitted = 0;
  let thicknessCorrections = 0;

  // Stage 1: Sample, score contour wobble roughness, detect sharp corners & run Taubin fairing
  const perShapeSampled: (SampledSpData[] | null)[] = shapesData.map(sh => {
    if (sh.isBackdrop || sh.subpaths.length === 0) return null;

    const rawList = sh.subpaths.map(sp => {
      const { pts: rawPts, sharpIndices } = sampleSubpath(sp, sampleStep);
      const isDensePolyline =
        sp.segs.length >= 22 &&
        sp.segs.every(s => s.t === 'L') &&
        (rawPts.length * sampleStep) / Math.max(1, sp.segs.length) < 16;
      const isCleanPolygon = !isDensePolyline && sp.segs.every(s => s.t === 'L');
      const rough0 = isCleanPolygon && sp.segs.length <= 24
        ? 0
        : measureContourRoughness(rawPts, sp.closed, sp.segs.length, isDensePolyline);
      return { sp, rawPts, sharpIndices, isDensePolyline, isCleanPolygon, rough0 };
    });

    const shapeMaxRough = rawList.reduce((m, r) => Math.max(m, r.rough0), 0);

    return rawList.map(r => {
      const effRough =
        r.isCleanPolygon && r.sp.segs.length <= 24
          ? r.rough0
          : Math.max(r.rough0, shapeMaxRough * 0.85);
      const useRough = effRough >= 0.22;
      const corners = detectSharpCorners(
        r.rawPts,
        r.sp.closed,
        sampleStep,
        sharp,
        useRough ? [] : r.sharpIndices,
        effRough
      );
      const pinned = new Set(corners.indices);
      const spTaubin =
        r.isCleanPolygon || effRough < 0.14
          ? (smooth01 >= 0.85 && !r.isCleanPolygon && effRough > 0.05 ? 1 : 0)
          : Math.round(smooth01 * (3 + effRough * 5));
      const strideLevel: 0 | 1 | 2 =
        effRough >= 0.35 && spTaubin >= 3 && corners.indices.length < 16
          ? !preserveThinFidelity && smooth01 >= 0.60 && effRough >= 0.42
            ? 2
            : 1
          : 0;
      const pts = taubinSmoothPinned(r.rawPts, r.sp.closed, pinned, spTaubin, strideLevel);
      for (const [idx, ap] of corners.apexes.entries()) {
        pts[idx] = { ...ap };
      }
      return {
        closed: r.sp.closed,
        pts,
        corners,
        isDensePolyline: r.isDensePolyline,
        isCleanPolygon: r.isCleanPolygon,
        roughness01: effRough,
        symHalf: null,
        lockedPrim: null
      };
    });
  });

  // Stage 2: Paired medial-axis centerline fairing + thickness uniformity per shape
  const shapeMedianStrokeW: number[] = new Array(shapesData.length).fill(0);
  for (let i = 0; i < shapesData.length; i++) {
    const sList = perShapeSampled[i];
    if (!sList || shapesData[i].isStrokeOnly) continue;
    const tr = normalizeShapeThickness(sList, diag, sampleStep, thick01, smooth01);
    thicknessCorrections += tr.corrections;
    shapeMedianStrokeW[i] = tr.medianStrokeW;
  }

  // Stage 2.2: Exact Primitive Recognition (before symmetry half-mirroring so tilted rects don't bow into arches)
  const roughLineMax = clamp(diag * 0.0068, 2.2, 4.2);
  const roughCurveMax = clamp(diag * 0.0052, 1.8, 3.2);
  const primLineMax = clamp(diag * 0.008, 2.5, 4.8);

  for (let shi = 0; shi < shapesData.length; shi++) {
    const sampledList = perShapeSampled[shi];
    if (!sampledList) continue;
    const medStrokeW = shapeMedianStrokeW[shi];

    for (const sData of sampledList) {
      const { pts, closed, corners, isCleanPolygon, roughness01 } = sData;
      if (!closed || pts.length < 3) continue;

      const primLineTol = lerp(0.18 + line01 * 0.65, 0.55 + line01 * primLineMax, roughness01);
      let spCurveEps = lerp(0.25 + smooth01 * 0.60, 0.50 + smooth01 * roughCurveMax, roughness01);
      if (medStrokeW > 0) {
        spCurveEps = Math.min(spCurveEps, Math.max(1.1, medStrokeW * 0.22));
      }
      const isHole = signedAreaPts(pts) < 0;

      const allowRoughCircle = roughness01 >= 0.45 && corners.indices.length <= 2;
      const circle =
        corners.indices.length === 0 || allowRoughCircle
          ? tryFitExactCircle(pts, roughness01 >= 0.22 ? spCurveEps : Math.min(1.1, spCurveEps * 1.15))
          : null;

      if (circle) {
        sData.lockedPrim = {
          kind: 'circle',
          sp: buildCircleSubpath(circle.cx, circle.cy, circle.r, settings.fitArcs, isHole),
          cx: circle.cx,
          cy: circle.cy,
          r: circle.r,
          hole: isHole
        };
        continue;
      }

      if (settings.straightLineSnap >= 25 && (!isCleanPolygon || roughness01 >= 0.15)) {
        const polyFit = tryFitExactRectOrPoly(pts, primLineTol, settings.axisSnap, axisTolDeg, roughness01);
        if (polyFit) {
          sData.lockedPrim = polyFit;
        }
      }
    }
  }

  // Stage 2.5: Global Contour-Level Bilateral Symmetry (before span fitting)
  const validSampledLists = perShapeSampled.filter((x): x is SampledSpData[] => Boolean(x));
  const symResGlobal =
    validSampledLists.length > 0
      ? symmetrizeSampledContours(validSampledLists, settings.symmetryMode, sampleStep, sharp)
      : { symmetry: 'none' as const, axisCenter: 0 };
  let detectedSymmetry: PolishStats['detectedSymmetry'] = symResGlobal.symmetry;

  // Stage 3 & 4: Circle / Rect / Ngon / Star Primitives, Half-Mirror & Span Fitting
  const fgPointsForSym: Pt[] = [];
  let fgMinX = Infinity, fgMaxX = -Infinity, fgMinY = Infinity, fgMaxY = -Infinity;
  const updateBBoxPt = (p: Pt) => {
    if (p.x < fgMinX) fgMinX = p.x;
    if (p.x > fgMaxX) fgMaxX = p.x;
    if (p.y < fgMinY) fgMinY = p.y;
    if (p.y > fgMaxY) fgMaxY = p.y;
  };

  for (let shi = 0; shi < shapesData.length; shi++) {
    const sh = shapesData[shi];
    const sampledList = perShapeSampled[shi];
    if (!sampledList) continue;
    const medStrokeW = shapeMedianStrokeW[shi];

    const rebuiltSubpaths: Subpath[] = [];
    const primMeta: (PolyFitResult | { kind: 'circle'; cx: number; cy: number; r: number; hole: boolean } | null)[] = [];

    for (const sData of sampledList) {
      const { pts, closed, corners, isCleanPolygon, roughness01 } = sData;
      const n = pts.length;
      if (n < 3) continue;
      for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 60))) {
        fgPointsForSym.push(pts[i]);
        updateBBoxPt(pts[i]);
      }

      const primLineTol = lerp(0.18 + line01 * 0.65, 0.55 + line01 * primLineMax, roughness01);
      let spLineTol = lerp(0.18 + line01 * 0.65, 0.45 + line01 * roughLineMax, roughness01);
      let spCurveEps = lerp(0.25 + smooth01 * 0.60, 0.50 + smooth01 * roughCurveMax, roughness01);
      if (medStrokeW > 0) {
        spCurveEps = Math.min(spCurveEps, Math.max(1.1, medStrokeW * 0.22));
        spLineTol = Math.min(spLineTol, Math.max(1.2, medStrokeW * 0.28));
      }
      const origArea = signedAreaPts(pts);
      const isHole = origArea < 0;

      // 0. Previously locked exact primitive (circle / rect / ngon / star)
      if (sData.lockedPrim) {
        rebuiltSubpaths.push(sData.lockedPrim.sp);
        if (sData.lockedPrim.kind === 'circle') {
          const { cx: ccx, cy: ccy, r, hole } = sData.lockedPrim;
          primMeta.push({ kind: 'circle', cx: ccx, cy: ccy, r, hole });
        } else {
          primMeta.push(sData.lockedPrim);
          axesSnapped += sData.lockedPrim.axesSnapped;
        }
        continue;
      }

      // 1. Exact circle shortcut
      const allowRoughCircle = roughness01 >= 0.45 && corners.indices.length <= 2;
      const circle =
        closed && (corners.indices.length === 0 || allowRoughCircle)
          ? tryFitExactCircle(pts, roughness01 >= 0.22 ? spCurveEps : Math.min(1.1, spCurveEps * 1.15))
          : null;

      if (circle) {
        rebuiltSubpaths.push(buildCircleSubpath(circle.cx, circle.cy, circle.r, settings.fitArcs, isHole));
        primMeta.push({ kind: 'circle', cx: circle.cx, cy: circle.cy, r: circle.r, hole: isHole });
        continue;
      }

      // 2. Exact rectangle / square / regular N-gon / star
      if (
        closed &&
        settings.straightLineSnap >= 25 &&
        (!isCleanPolygon || roughness01 >= 0.15)
      ) {
        const polyFit = tryFitExactRectOrPoly(pts, primLineTol, settings.axisSnap, axisTolDeg, roughness01);
        if (polyFit) {
          rebuiltSubpaths.push(polyFit.sp);
          primMeta.push(polyFit);
          axesSnapped += polyFit.axesSnapped;
          continue;
        }
      }

      // 3. Exact half-mirror curve+line reconstruction for bilaterally symmetric shapes
      if (closed && sData.symHalf) {
        const symRes = fitMirroredHalf(
          sData.symHalf,
          origArea >= 0,
          spLineTol,
          spCurveEps,
          settings,
          axisTolDeg,
          smooth01,
          sharp,
          roughness01,
          sampleStep
        );
        rebuiltSubpaths.push(symRes.sp);
        primMeta.push(null);
        axesSnapped += symRes.axesSnapped;
        continue;
      }

      // 4. General corner-to-corner span fitting (lines, arcs, Schneider cubics + G1/G2)
      let spOut: Subpath;
      const segs: PathSeg[] = [];
      const lineFits = roughness01 >= 0.22 ? new Map<PathSeg, { c: Pt; d: Pt }>() : undefined;
      const tanWin = clamp(Math.round(3 + smooth01 * 5), 3, 9);
      const cornerPts = corners.indices.map(idx => pts[idx]);
      let startPt: Pt = { ...pts[0] };

      if (closed && corners.indices.length >= 1) {
        const cs = corners.indices;
        startPt = { ...pts[cs[0]] };
        const cycSlice = (from: number, to: number): Pt[] => {
          const out: Pt[] = [];
          const len = ((to - from) % n + n) % n;
          for (let k = 0; k <= len; k++) out.push(pts[(from + k) % n]);
          return out;
        };

        for (let c = 0; c < cs.length; c++) {
          const a = cs[c];
          const b = cs[(c + 1) % cs.length];
          const span =
            cs.length === 1
              ? cycSlice(a, a + n - 1).concat([{ ...pts[a] }])
              : cycSlice(a, b);
          const skip = Math.min(Math.floor(span.length / 4), 2);
          const m = clamp(Math.floor(span.length / 4), 2, tanWin);
          const t0Dir = tangentAtRange(span, Math.min(span.length - 2, skip + m), m);
          const t1Dir = tangentAtRange(span, Math.max(1, span.length - 1 - skip - m), m);
          fitPolishSpan(span, t0Dir, t1Dir, spLineTol, spCurveEps, settings.fitArcs, segs, 0, true, true, roughness01, lineFits);
        }
      } else if (closed) {
        let iTop = 0, iBot = 0, iL = 0, iR = 0;
        for (let i = 1; i < n; i++) {
          if (pts[i].y < pts[iTop].y) iTop = i;
          if (pts[i].y > pts[iBot].y) iBot = i;
          if (pts[i].x < pts[iL].x) iL = i;
          if (pts[i].x > pts[iR].x) iR = i;
        }
        const rawExt = [iTop, iR, iBot, iL].sort((a, b) => a - b);
        const uniq: number[] = [];
        const minExGap = Math.max(4, Math.floor(n * 0.04));
        for (const e of rawExt) {
          if (!uniq.length || e - uniq[uniq.length - 1] > minExGap) uniq.push(e);
        }
        if (uniq.length > 1 && uniq[0] + n - uniq[uniq.length - 1] <= minExGap) uniq.pop();

        startPt = { ...pts[uniq[0]] };
        const cycSlice = (from: number, to: number): Pt[] => {
          const out: Pt[] = [];
          const len = ((to - from) % n + n) % n;
          for (let k = 0; k <= len; k++) out.push(pts[(from + k) % n]);
          return out;
        };
        const extTang = (idx: number): Pt => {
          const winPts = Array.from({ length: 2 * tanWin + 1 }, (_, k) =>
            pts[((idx - tanWin + k) % n + n) % n]
          );
          let tg = fitLinePts(winPts).d;
          const s4 = Math.sin((5 * Math.PI) / 180);
          if (Math.abs(tg.y) <= s4) tg = { x: Math.sign(tg.x) || 1, y: 0 };
          else if (Math.abs(tg.x) <= s4) tg = { x: 0, y: Math.sign(tg.y) || 1 };
          return tg;
        };

        for (let c = 0; c < uniq.length; c++) {
          const a = uniq[c];
          const b = uniq[(c + 1) % uniq.length];
          const span =
            uniq.length === 1
              ? cycSlice(a, a + n - 1).concat([{ ...pts[a] }])
              : cycSlice(a, b);
          fitPolishSpan(span, extTang(a), extTang(b), spLineTol, spCurveEps, settings.fitArcs, segs, 0, true, true, roughness01, lineFits);
        }
      } else {
        const splitPts = [0, ...corners.indices.filter(idx => idx > 1 && idx < n - 2), n - 1];
        startPt = { ...pts[0] };
        for (let c = 0; c < splitPts.length - 1; c++) {
          const span = pts.slice(splitPts[c], splitPts[c + 1] + 1);
          const m = clamp(Math.floor(span.length / 4), 2, tanWin);
          fitPolishSpan(
            span,
            tangentAtRange(span, Math.min(span.length - 2, m), m),
            tangentAtRange(span, Math.max(1, span.length - 1 - m), m),
            spLineTol,
            spCurveEps,
            settings.fitArcs,
            segs,
            0,
            true,
            true,
            roughness01,
            lineFits
          );
        }
      }

      spOut = { closed, start: startPt, segs };
      if (settings.axisSnap || (lineFits && lineFits.size > 0)) {
        const snapRes = snapLinesToAxes(spOut, settings.axisSnap ? axisTolDeg : 0, false, lineFits);
        spOut = snapRes.sp;
        if (settings.axisSnap) axesSnapped += snapRes.snappedCount;
      }
      spOut = enforceG1G2AndMerge(spOut, cornerPts, smooth01, sharp);
      rebuiltSubpaths.push(spOut);
      primMeta.push(null);
    }

    if (rebuiltSubpaths.length >= 2) {
      lockConcentricPrimitives(rebuiltSubpaths, primMeta, settings.fitArcs);
    }
    sh.subpaths = rebuiltSubpaths;
  }

  // Stage 5: Post-fit Symmetry Pass (handles 2-arc circles & rotational symmetry) & Grid Alignment
  const fgSpanW = Number.isFinite(fgMinX) ? fgMaxX - fgMinX : diag * 0.7;
  const fgSpanH = Number.isFinite(fgMinY) ? fgMaxY - fgMinY : diag * 0.7;
  const fgDiag = Math.hypot(fgSpanW, fgSpanH) || diag;
  const cx = Number.isFinite(fgMinX) ? (fgMinX + fgMaxX) * 0.5 : diag * 0.35;
  const cy = Number.isFinite(fgMinY) ? (fgMinY + fgMaxY) * 0.5 : diag * 0.35;
  const symTol = Math.max(2.5, fgDiag * 0.036);

  const allFgSubpaths: Subpath[] = [];
  for (const sh of shapesData) {
    if (!sh.isBackdrop) allFgSubpaths.push(...sh.subpaths);
  }

  if (settings.symmetryMode !== 'off' && fgPointsForSym.length >= 8 && allFgSubpaths.length > 0) {
    const mode = settings.symmetryMode;
    if (detectedSymmetry !== 'none') {
      // Snap remaining 2-arc circles / paired contours to the exact detected bilateral axis
      const exactCenter =
        symResGlobal.axisCenter !== 0
          ? symResGlobal.axisCenter
          : detectedSymmetry === 'vertical'
          ? cx
          : cy;
      trySymmetrizeBilateral(allFgSubpaths, detectedSymmetry, exactCenter, symTol * 1.4);
    } else if (mode === 'rotational' || mode === 'auto') {
      const r90 = mirrorErrorStats(fgPointsForSym, p => ({ x: cx - (p.y - cy), y: cy + (p.x - cx) }));
      const r180 = mirrorErrorStats(fgPointsForSym, p => ({ x: 2 * cx - p.x, y: 2 * cy - p.y }));
      const allowedFolds: number[] = [];
      const ok90 =
        mode === 'rotational'
          ? r90.mean <= symTol * 1.2
          : r90.mean <= Math.min(3.5, fgDiag * 0.012) &&
            r90.p90 <= Math.min(7.0, fgDiag * 0.024) &&
            r90.max <= Math.min(12.0, fgDiag * 0.042);
      if (ok90) allowedFolds.push(4);
      if (mode === 'rotational') {
        allowedFolds.push(3);
        if (r180.mean <= symTol * 1.35) allowedFolds.push(2);
      }
      if (allowedFolds.length > 0 && trySymmetrizeRotational(allFgSubpaths, cx, cy, symTol, allowedFolds)) {
        detectedSymmetry = 'rotational';
      }
    } else {
      const targetAxis = mode;
      const cVal = targetAxis === 'vertical' ? cx : cy;
      if (trySymmetrizeBilateral(allFgSubpaths, targetAxis, cVal, symTol * 1.4)) {
        detectedSymmetry = targetAxis;
      }
    }
  }

  if (allFgSubpaths.length > 0) {
    alignCoordinatesAndGrid(allFgSubpaths, fgDiag, settings.gridSnap);
  }

  for (const sh of shapesData) {
    if (sh.isBackdrop) continue;
    for (const sp of sh.subpaths) {
      for (const seg of sp.segs) {
        if (seg.t === 'L') linesSnapped++;
        else if (seg.t === 'A') arcsFitted++;
        else cubicsFitted++;
      }
    }
  }

  return {
    linesSnapped,
    axesSnapped,
    arcsFitted,
    cubicsFitted,
    thicknessCorrections,
    detectedSymmetry,
    fgDiag
  };
}

export function polishLogoSvg(
  rawSvg: string,
  settings: LogoPolishSettings = DEFAULT_POLISH_SETTINGS
): PolishedLogoResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const parsed = parseSvg(rawSvg);

  const thick01 = clamp(settings.thicknessUniformity, 0, 100) / 100;

  let beforeNodes = 0;
  for (const sh of parsed.shapes) {
    if (sh.isBackdrop) continue;
    for (const sp of sh.subpaths) beforeNodes += countSubpathNodes(sp);
  }

  const diag = Math.hypot(parsed.viewBox.w, parsed.viewBox.h) || 500;

  // Collect stroke widths across stroke-only paths for stroke-width modal normalization
  const strokeWidths: number[] = [];
  for (const sh of parsed.shapes) {
    if (!sh.isBackdrop && sh.isStrokeOnly && sh.attrs['stroke-width']) {
      const sw = parseFloat(sh.attrs['stroke-width']);
      if (Number.isFinite(sw) && sw > 0) strokeWidths.push(sw);
    }
  }
  const modalStroke =
    strokeWidths.length > 0
      ? strokeWidths.slice().sort((a, b) => a - b)[Math.floor(strokeWidths.length * 0.5)]
      : 0;

  let strokeWidthFixes = 0;
  for (const sh of parsed.shapes) {
    if (!sh.isBackdrop && sh.isStrokeOnly && modalStroke > 0 && thick01 > 0.05 && sh.attrs['stroke-width']) {
      const curSw = parseFloat(sh.attrs['stroke-width']);
      if (Number.isFinite(curSw) && curSw > 0) {
        const nextSw = curSw + (modalStroke - curSw) * thick01;
        if (Math.abs(nextSw - curSw) > 0.05) {
          sh.attrs['stroke-width'] = fmtNum(nextSw);
          strokeWidthFixes++;
        }
      }
    }
  }

  const res = polishParsedShapes(parsed.shapes, diag, settings);

  const allFgSubpaths: Subpath[] = [];
  let afterNodes = 0;
  let pathCount = 0;
  for (const sh of parsed.shapes) {
    if (sh.isBackdrop) continue;
    if (sh.subpaths.length > 0) pathCount++;
    allFgSubpaths.push(...sh.subpaths);
    for (const sp of sh.subpaths) {
      afterNodes += countSubpathNodes(sp);
    }
  }

  const svg = serializeParsedSvg(parsed, false);
  const transparentSvg = serializeParsedSvg(parsed, true);
  const nodeReductionPct =
    beforeNodes > 0 ? Math.round(((beforeNodes - afterNodes) / beforeNodes) * 100) : 0;
  const elapsed = Math.max(
    1,
    Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
  );

  return {
    svg,
    transparentSvg,
    viewBox: parsed.viewBox,
    pathCount,
    nodeCount: afterNodes,
    byteSize: new Blob([svg]).size,
    stats: {
      beforeNodes,
      afterNodes,
      nodeReductionPct,
      linesSnapped: res.linesSnapped,
      axesSnapped: res.axesSnapped,
      arcsFitted: res.arcsFitted,
      cubicsFitted: res.cubicsFitted,
      thicknessCorrections: res.thicknessCorrections + strokeWidthFixes,
      detectedSymmetry: res.detectedSymmetry,
      timeMs: elapsed
    },
    subpaths: allFgSubpaths
  };
}

/**
 * Applies designer-grade geometric cleanup to Logo-mode `Contour[]` ONLY when the contours
 * contain hand-drawn tremor/roughness (`roughness01 >= 0.22`). Returns `null` on clean digital logos.
 */
export function polishContoursForLogoMode(
  fills: Contour[],
  w: number,
  h: number,
  settings: {
    smoothness: number;
    corners: number;
    geometry: number;
    symmetry: 'auto' | 'off' | 'vertical' | 'horizontal' | 'both';
  }
): { fills: Contour[]; detectedSymmetry: PolishStats['detectedSymmetry'] } | null {
  if (fills.length === 0) return null;

  const diag = Math.hypot(w, h) || 500;
  const sampleStep = clamp(diag / 420, 0.75, 1.85);

  const holeFlags: boolean[] = [];
  const subpaths: Subpath[] = [];
  let maxRoughness = 0;

  for (const c of fills) {
    if (!c.closed || c.segs.length === 0) continue;
    const sp: Subpath = {
      closed: true,
      start: { ...c.start },
      segs: c.segs.map(s =>
        s.t === 'C'
          ? { t: 'C' as const, c1: { ...s.c1 }, c2: { ...s.c2 }, p: { ...s.p } }
          : { t: 'L' as const, p: { ...s.p } }
      )
    };
    subpaths.push(sp);
    holeFlags.push(Boolean(c.hole));
    if (!c.prim) {
      const { pts } = sampleSubpath(sp, sampleStep);
      const isDense =
        sp.segs.length >= 22 &&
        sp.segs.every(s => s.t === 'L') &&
        (pts.length * sampleStep) / Math.max(1, sp.segs.length) < 16;
      const rough = measureContourRoughness(pts, true, sp.segs.length, isDense);
      if (rough > maxRoughness) maxRoughness = rough;
    }
  }

  // Never alter clean digital logos; engage only on genuine rough/hand-drawn sketches
  if (maxRoughness < 0.30 || subpaths.length === 0) return null;

  const polishCfg: LogoPolishSettings = {
    curveSmoothness: clamp(settings.smoothness, 0, 100),
    straightLineSnap: clamp(Math.max(55, settings.geometry * 0.85), 0, 100),
    thicknessUniformity: clamp(Math.max(30, settings.geometry * 0.5), 0, 100),
    cornerSharpness: clamp(settings.corners + 14, 0, 100),
    axisSnap: settings.geometry >= 30,
    fitArcs: false,
    symmetryMode: settings.symmetry === 'both' ? 'auto' : settings.symmetry,
    gridSnap: 0
  };

  const shape = { isBackdrop: false, isStrokeOnly: false, subpaths };
  const res = polishParsedShapes([shape], diag, polishCfg, true);

  const outFills: Contour[] = shape.subpaths.map((sp, idx) => {
    const hole = idx < holeFlags.length ? holeFlags[idx] : subpathSignedAreaPts(sp) < 0;
    const outSegs: Seg[] = sp.segs
      .filter((s): s is Exclude<PathSeg, { t: 'A' }> => s.t !== 'A')
      .map(s =>
        s.t === 'C'
          ? { t: 'C', c1: { ...s.c1 }, c2: { ...s.c2 }, p: { ...s.p } }
          : { t: 'L', p: { ...s.p } }
      );
    return {
      closed: true,
      start: { ...sp.start },
      segs: outSegs,
      hole
    };
  });

  if (outFills.length === 0) return null;
  return { fills: outFills, detectedSymmetry: res.detectedSymmetry };
}
