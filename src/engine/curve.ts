// Curve fitting & corner detection: turns a dense pixel polyline into a compact
// sequence of straight lines and least-squares cubic Bézier curves (Schneider's
// algorithm), with optional axis snapping for logo geometry.

import type { Contour, Pt, Seg } from './types';
import { fitCircularArcSegs } from './primitives';

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (v: Pt, s: number): Pt => ({ x: v.x * s, y: v.y * s });
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
const norm = (v: Pt): Pt => {
  const l = Math.hypot(v.x, v.y);
  return l < 1e-9 ? { x: 1, y: 0 } : { x: v.x / l, y: v.y / l };
};

// ─── Resampling & Laplacian smoothing along a polyline ───────────

/** Resamples a polyline at uniform arc-length spacing `step`. */
export function resample(pts: Pt[], closed: boolean, step = 1.5): Pt[] {
  if (pts.length < 2) return pts.slice();
  const src = closed ? [...pts, pts[0]] : pts;
  const out: Pt[] = [src[0]];
  let acc = 0;
  for (let i = 1; i < src.length; i++) {
    let a = src[i - 1], b = src[i];
    let seg = dist(a, b);
    while (acc + seg >= step) {
      const t = (step - acc) / seg;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      out.push(p);
      a = p;
      seg = dist(a, b);
      acc = 0;
    }
    acc += seg;
  }
  if (!closed && dist(out[out.length - 1], pts[pts.length - 1]) > 1e-3) {
    out.push(pts[pts.length - 1]);
  }
  return out;
}

/**
 * Taubin λ/μ smoothing: removes pixel staircase noise without shrinking closed
 * shapes. Corners whose turning angle exceeds `preserveCos` are pinned.
 */
export function smoothPoints(
  pts: Pt[],
  closed: boolean,
  passes: number,
  preserveCos = Math.cos((28 * Math.PI) / 180)
): Pt[] {
  const n = pts.length;
  if (n < 4 || passes <= 0) return pts.slice();
  let cur = pts.map(p => ({ ...p }));
  const pinned = new Uint8Array(n);
  const span = Math.max(2, Math.min(5, Math.floor(n / 8)));
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) { pinned[i] = 1; continue; }
    const a = cur[(i - span + n) % n], b = cur[i], c = cur[(i + span) % n];
    const u = norm(sub(b, a)), v = norm(sub(c, b));
    if (dot(u, v) < preserveCos) pinned[i] = 1;
  }
  const step = (src: Pt[], w: number): Pt[] => {
    const dst = new Array<Pt>(n);
    for (let i = 0; i < n; i++) {
      if (pinned[i]) { dst[i] = src[i]; continue; }
      const prev = src[(i - 1 + n) % n], next = src[(i + 1) % n];
      dst[i] = {
        x: src[i].x + w * (0.5 * (prev.x + next.x) - src[i].x),
        y: src[i].y + w * (0.5 * (prev.y + next.y) - src[i].y)
      };
    }
    return dst;
  };
  for (let p = 0; p < passes; p++) {
    cur = step(cur, 0.5);
    cur = step(cur, -0.52);
  }
  return cur;
}

// ─── Ramer–Douglas–Peucker simplification ────────────────────────

function ptSegDistSq(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const qx = a.x + t * dx, qy = a.y + t * dy;
  return (p.x - qx) ** 2 + (p.y - qy) ** 2;
}

export function rdp(pts: Pt[], eps: number): Pt[] {
  if (pts.length <= 2) return pts.slice();
  const eps2 = eps * eps;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1; keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    let maxD = -1, idx = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = ptSegDistSq(pts[i], pts[i0], pts[i1]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps2 && idx !== -1) {
      keep[idx] = 1;
      stack.push([i0, idx], [idx, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

export function rdpClosed(pts: Pt[], eps: number): Pt[] {
  const n = pts.length;
  if (n <= 4) return pts.slice();
  // Split at the two mutually farthest points so start/end choice isn't arbitrary.
  let a = 0, b = 0, best = -1;
  const step = Math.max(1, Math.floor(n / 60));
  for (let i = 0; i < n; i += step) {
    for (let j = i + 1; j < n; j += step) {
      const d = (pts[i].x - pts[j].x) ** 2 + (pts[i].y - pts[j].y) ** 2;
      if (d > best) { best = d; a = i; b = j; }
    }
  }
  const p1 = [...pts.slice(a, b + 1)];
  const p2 = [...pts.slice(b), ...pts.slice(0, a + 1)];
  const r1 = rdp(p1, eps);
  const r2 = rdp(p2, eps);
  return [...r1.slice(0, -1), ...r2.slice(0, -1)];
}

// ─── Corner detection & apex restoration ────────────────────────

const angleBetween = (u: Pt, v: Pt) => Math.acos(Math.max(-1, Math.min(1, dot(u, v))));

/**
 * Returns sorted indices of genuine corners in `pts`.
 * Uses multi-scale deflection angles (`thetaWide`, `thetaNarrow`) minus incident
 * arm curvature (`thetaPeak`) so smooth circles/curves stay unbroken while sharp
 * geometric vertices (>= 22°..56° depending on sensitivity) are reliably found.
 */
export function findCorners(pts: Pt[], closed: boolean, cornerSensitivity: number): number[] {
  const n = pts.length;
  if (n < 6) return closed ? [0] : [0, n - 1];
  const win = Math.max(2, Math.min(5, Math.round(n / 32)));
  const maxArm = Math.max(3, Math.floor((n - 1) / 3));
  const winWide = Math.min(maxArm, Math.max(win + 2, Math.min(12, Math.round(n / 15))));
  const midOff = Math.max(1, Math.floor(winWide / 2));

  // Minimum deflection angle: ~56° (low sensitivity) .. ~22° (high sensitivity); default ~36°
  const degThresh = 56 - (cornerSensitivity / 100) * 34;
  const threshRad = (degThresh * Math.PI) / 180;

  const peakScore = new Float32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!closed && (i < winWide || i >= n - winWide)) continue;
    const pInWide = pts[(i - winWide + n) % n];
    const pInMid = pts[(i - midOff + n) % n];
    const pInNear = pts[(i - win + n) % n];
    const cur = pts[i];
    const pOutNear = pts[(i + win) % n];
    const pOutMid = pts[(i + midOff) % n];
    const pOutWide = pts[(i + winWide) % n];

    const thetaWide = angleBetween(norm(sub(cur, pInWide)), norm(sub(pOutWide, cur)));
    if (thetaWide < threshRad) continue;

    const thetaNarrow = angleBetween(norm(sub(cur, pInNear)), norm(sub(pOutNear, cur)));
    if (thetaNarrow < 0.48 * threshRad) continue;

    const thetaArmIn = angleBetween(norm(sub(pInMid, pInWide)), norm(sub(cur, pInMid)));
    const thetaArmOut = angleBetween(norm(sub(pOutMid, cur)), norm(sub(pOutWide, pOutMid)));
    const thetaPeak = thetaWide - 0.72 * (thetaArmIn + thetaArmOut);

    if (thetaPeak >= 0.52 * threshRad) {
      peakScore[i] = thetaPeak;
    }
  }

  const corners: number[] = [];
  if (!closed) corners.push(0);
  const suppressWin = Math.max(win + 2, Math.min(10, Math.round(n / 20)));
  for (let i = 0; i < n; i++) {
    if (!closed && (i < winWide || i >= n - winWide)) continue;
    if (peakScore[i] < 0) continue;
    let isMax = true;
    for (let k = -suppressWin; k <= suppressWin; k++) {
      if (k === 0) continue;
      const j = (i + k + n) % n;
      if (!closed && (j < 0 || j >= n)) continue;
      if (peakScore[j] > peakScore[i] || (peakScore[j] === peakScore[i] && j < i && Math.abs(k) <= suppressWin)) {
        isMax = false;
        break;
      }
    }
    if (isMax) corners.push(i);
  }
  if (!closed) corners.push(n - 1);
  return corners;
}

/**
 * Undoes SDF/raster corner rounding: when incoming & outgoing arms beside a
 * detected corner are locally straight, intersects those lines and snaps the
 * corner vertex to their exact apex (when within 2.0px).
 */
function restoreCornerApexes(pts: Pt[], closed: boolean, corners: number[]): void {
  const n = pts.length;
  if (n < 10 || corners.length === 0) return;
  const skip = 2;
  const look = 8;
  const patches: { idx: number; pt: Pt }[] = [];

  for (let c = 0; c < corners.length; c++) {
    if (!closed && (c === 0 || c === corners.length - 1)) continue;
    const idx = corners[c];
    const prevIdx = closed ? corners[(c - 1 + corners.length) % corners.length] : corners[c - 1];
    const nextIdx = closed ? corners[(c + 1) % corners.length] : corners[c + 1];
    const armIn = closed ? (idx - prevIdx + n) % n : idx - prevIdx;
    const armOut = closed ? (nextIdx - idx + n) % n : nextIdx - idx;
    const spanIn = Math.min(look, armIn - 1);
    const spanOut = Math.min(look, armOut - 1);
    if (spanIn < skip + 2 || spanOut < skip + 2) continue;

    const a1 = pts[(idx - spanIn + n) % n];
    const a2 = pts[(idx - skip + n) % n];
    const b1 = pts[(idx + skip) % n];
    const b2 = pts[(idx + spanOut) % n];
    const da = sub(a2, a1), db = sub(b2, b1);
    const la = Math.hypot(da.x, da.y), lb = Math.hypot(db.x, db.y);
    if (la < 3 || lb < 3) continue;

    // Verify both incoming and outgoing samples are locally straight
    let maxDevIn = 0;
    for (let k = spanIn - 1; k > skip; k--) {
      maxDevIn = Math.max(maxDevIn, Math.sqrt(ptSegDistSq(pts[(idx - k + n) % n], a1, a2)));
    }
    let maxDevOut = 0;
    for (let k = skip + 1; k < spanOut; k++) {
      maxDevOut = Math.max(maxDevOut, Math.sqrt(ptSegDistSq(pts[(idx + k) % n], b1, b2)));
    }
    if (maxDevIn > 0.55 || maxDevOut > 0.55) continue;

    const denom = da.x * db.y - da.y * db.x;
    if (Math.abs(denom) / (la * lb) < 0.25) continue; // nearly parallel -> no stable intersection
    const t = ((b1.x - a1.x) * db.y - (b1.y - a1.y) * db.x) / denom;
    const apex = { x: a1.x + t * da.x, y: a1.y + t * da.y };
    if (dist(apex, pts[idx]) <= 2.0) {
      patches.push({ idx, pt: apex });
    }
  }

  for (const p of patches) pts[p.idx] = p.pt;
}

// ─── Schneider cubic Bézier fitting ──────────────────────────────

function bezierEval(b0: Pt, b1: Pt, b2: Pt, b3: Pt, t: number): Pt {
  const u = 1 - t;
  const c0 = u * u * u, c1 = 3 * u * u * t, c2 = 3 * u * t * t, c3 = t * t * t;
  return {
    x: c0 * b0.x + c1 * b1.x + c2 * b2.x + c3 * b3.x,
    y: c0 * b0.y + c1 * b1.y + c2 * b2.y + c3 * b3.y
  };
}

function bezierPrime(b0: Pt, b1: Pt, b2: Pt, b3: Pt, t: number): Pt {
  const u = 1 - t;
  return {
    x: 3 * (u * u * (b1.x - b0.x) + 2 * u * t * (b2.x - b1.x) + t * t * (b3.x - b2.x)),
    y: 3 * (u * u * (b1.y - b0.y) + 2 * u * t * (b2.y - b1.y) + t * t * (b3.y - b2.y))
  };
}

function bezierPrime2(b0: Pt, b1: Pt, b2: Pt, b3: Pt, t: number): Pt {
  const u = 1 - t;
  return {
    x: 6 * (u * (b2.x - 2 * b1.x + b0.x) + t * (b3.x - 2 * b2.x + b1.x)),
    y: 6 * (u * (b2.y - 2 * b1.y + b0.y) + t * (b3.y - 2 * b2.y + b1.y))
  };
}

function chordParameterize(pts: Pt[]): Float64Array {
  const u = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) u[i] = u[i - 1] + dist(pts[i], pts[i - 1]);
  const total = u[pts.length - 1];
  if (total > 1e-9) for (let i = 1; i < pts.length; i++) u[i] /= total;
  return u;
}

function reparameterize(pts: Pt[], u: Float64Array, b0: Pt, b1: Pt, b2: Pt, b3: Pt): Float64Array {
  const out = new Float64Array(u.length);
  for (let i = 0; i < pts.length; i++) {
    const t = u[i];
    const q = bezierEval(b0, b1, b2, b3, t);
    const q1 = bezierPrime(b0, b1, b2, b3, t);
    const q2 = bezierPrime2(b0, b1, b2, b3, t);
    const d = sub(q, pts[i]);
    const num = dot(d, q1);
    const den = dot(q1, q1) + dot(d, q2);
    out[i] = den === 0 ? t : Math.max(0, Math.min(1, t - num / den));
  }
  return out;
}

function generateBezier(pts: Pt[], u: Float64Array, tHat1: Pt, tHat2: Pt): [Pt, Pt, Pt, Pt] {
  const n = pts.length;
  const b0 = pts[0], b3 = pts[n - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < n; i++) {
    const t = u[i], v = 1 - t;
    const b1 = 3 * v * v * t, b2 = 3 * v * t * t;
    const a1 = scale(tHat1, b1), a2 = scale(tHat2, b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);
    const tmp = sub(pts[i], bezierEval(b0, b0, b3, b3, t));
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let alpha1 = 0, alpha2 = 0;
  if (Math.abs(det) > 1e-6) {
    alpha1 = (x0 * c11 - x1 * c01) / det;
    alpha2 = (c00 * x1 - c01 * x0) / det;
  }
  const segLen = dist(b0, b3);
  const eps = 1e-4 * segLen;
  if (alpha1 < eps || alpha2 < eps) {
    const d = segLen / 3;
    return [b0, add(b0, scale(tHat1, d)), add(b3, scale(tHat2, d)), b3];
  }
  // Clamp wild handles to at most the chord length.
  alpha1 = Math.min(alpha1, segLen);
  alpha2 = Math.min(alpha2, segLen);
  return [b0, add(b0, scale(tHat1, alpha1)), add(b3, scale(tHat2, alpha2)), b3];
}

function maxError(pts: Pt[], u: Float64Array, b: [Pt, Pt, Pt, Pt]): { err: number; split: number } {
  let maxD = 0, split = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const q = bezierEval(b[0], b[1], b[2], b[3], u[i]);
    const d = (q.x - pts[i].x) ** 2 + (q.y - pts[i].y) ** 2;
    if (d >= maxD) { maxD = d; split = i; }
  }
  return { err: maxD, split };
}

function fitCubicSegment(pts: Pt[], tHat1: Pt, tHat2: Pt, errorSq: number, out: Seg[], depth = 0): void {
  const n = pts.length;
  const p0 = pts[0], pN = pts[n - 1];

  // Check if a straight line is already accurate enough.
  let maxLine = 0;
  for (let i = 1; i < n - 1; i++) {
    const d = ptSegDistSq(pts[i], p0, pN);
    if (d > maxLine) maxLine = d;
  }
  if (maxLine <= errorSq * 0.7 || n <= 2) {
    out.push({ t: 'L', p: pN });
    return;
  }

  let u = chordParameterize(pts);
  let bez = generateBezier(pts, u, tHat1, tHat2);
  let { err, split } = maxError(pts, u, bez);

  if (err <= errorSq) {
    out.push({ t: 'C', c1: bez[1], c2: bez[2], p: bez[3] });
    return;
  }
  if (err <= errorSq * 9) {
    for (let it = 0; it < 4; it++) {
      u = reparameterize(pts, u, bez[0], bez[1], bez[2], bez[3]);
      bez = generateBezier(pts, u, tHat1, tHat2);
      ({ err, split } = maxError(pts, u, bez));
      if (err <= errorSq) {
        out.push({ t: 'C', c1: bez[1], c2: bez[2], p: bez[3] });
        return;
      }
    }
  }
  if (depth >= 6 || n <= 4) {
    out.push({ t: 'C', c1: bez[1], c2: bez[2], p: bez[3] });
    return;
  }

  split = Math.max(1, Math.min(n - 2, split));
  const wSpan = Math.min(4, split, n - 1 - split);
  const tCenter = norm(sub(pts[Math.max(0, split - Math.max(1, wSpan))], pts[Math.min(n - 1, split + Math.max(1, wSpan))]));
  fitCubicSegment(pts.slice(0, split + 1), tHat1, tCenter, errorSq, out, depth + 1);
  fitCubicSegment(pts.slice(split), scale(tCenter, -1), tHat2, errorSq, out, depth + 1);
}

// ─── Full contour fitting ────────────────────────────────────────

/**
 * Estimates endpoint tangent direction along a corner-to-corner slice.
 * Skips the 1–2px corner-rounding zone when the slice is long enough so
 * rounded raster corners don't skew the cubic Bézier handles ("dog-ears").
 */
function endTangent(pts: Pt[], fromStart: boolean): Pt {
  const n = pts.length;
  if (n <= 4) {
    const k = Math.max(1, n - 1);
    return fromStart ? norm(sub(pts[k], pts[0])) : norm(sub(pts[n - 1 - k], pts[n - 1]));
  }
  const offset = n >= 9 ? 2 : 1;
  const look = Math.min(8, Math.max(3, Math.floor(n * 0.32)));
  if (fromStart) {
    const vNear = norm(sub(pts[Math.min(n - 1, 4)], pts[0]));
    const vFar = norm(sub(pts[Math.min(n - 1, offset + look)], pts[offset]));
    return norm({ x: vNear.x * 0.35 + vFar.x * 0.65, y: vNear.y * 0.35 + vFar.y * 0.65 });
  } else {
    const vNear = norm(sub(pts[Math.max(0, n - 1 - 4)], pts[n - 1]));
    const vFar = norm(sub(pts[Math.max(0, n - 1 - offset - look)], pts[n - 1 - offset]));
    return norm({ x: vNear.x * 0.35 + vFar.x * 0.65, y: vNear.y * 0.35 + vFar.y * 0.65 });
  }
}

/**
 * Fits a smooth span between two corners:
 * 1. Straight line test (turns shaky hand-drawn lines into crisp `L` segments).
 * 2. Exact circular arc test (turns curved shield/leaf/badge edges into true arcs).
 * 3. Least-squares Schneider cubic Bézier fit.
 */
function fitCornerSpan(slice: Pt[], errorSq: number, geomStrength: number, out: Seg[]): void {
  const n = slice.length;
  if (n < 2) return;
  const p0 = slice[0], pN = slice[n - 1];
  const chord = dist(p0, pN);

  // 1. Straight line test
  let maxLineSq = 0;
  for (let i = 1; i < n - 1; i++) {
    const d2 = ptSegDistSq(slice[i], p0, pN);
    if (d2 > maxLineSq) maxLineSq = d2;
  }
  const maxLineDev = Math.sqrt(maxLineSq);
  const lineTol = Math.max(
    Math.sqrt(errorSq) * 0.85,
    geomStrength > 0.05 ? chord * (0.015 + geomStrength * 0.032) : 0
  );
  if (maxLineDev <= lineTol || n <= 2) {
    out.push({ t: 'L', p: pN });
    return;
  }

  // 2. Exact circular arc test (when geometry snapping is active)
  if (geomStrength > 0.15 && n >= 7) {
    const arcSegs = fitCircularArcSegs(slice, geomStrength);
    if (arcSegs) {
      out.push(...arcSegs);
      return;
    }
  }

  // 3. Least-squares cubic Bézier fit
  fitCubicSegment(slice, endTangent(slice, true), endTangent(slice, false), errorSq, out);
}

/** Snap an angle that's within `tolDeg` of 0/30/45/60/90/120/135/150/180° to that exact angle. */
function snapSegmentIfClose(a: Pt, b: Pt, tolDeg: number): Pt {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 4) return b;
  const ang = Math.atan2(dy, dx);
  // Priority 1: 0°, 45°, 90°, 135°, 180°
  const step45 = Math.PI / 4;
  const snap45 = Math.round(ang / step45) * step45;
  if (Math.abs(ang - snap45) <= (tolDeg * Math.PI) / 180) {
    return { x: a.x + Math.cos(snap45) * len, y: a.y + Math.sin(snap45) * len };
  }
  // Priority 2: 30°, 60°, 120°, 150° (hexagonal / isometric logo angles)
  const step30 = Math.PI / 6;
  const snap30 = Math.round(ang / step30) * step30;
  if (Math.abs(ang - snap30) <= (tolDeg * 0.65 * Math.PI) / 180) {
    return { x: a.x + Math.cos(snap30) * len, y: a.y + Math.sin(snap30) * len };
  }
  return b;
}

export interface FitOptions {
  /** 0..100 — higher = fewer control points, smoother curves. */
  smoothness: number;
  /** 0..100 — higher = preserve gentler corners. */
  corners: number;
  /** 0..100 — snap near-axis straight lines & circular arcs. */
  geometry: number;
  /** Explicit max fitting deviation in px (overrides the smoothness-derived tolerance). */
  tolPx?: number;
}

export function fitContour(rawPts: Pt[], closed: boolean, opts: FitOptions): Contour {
  // 1. Uniform resampling + corner-preserving Taubin smoothing (1..4 passes) to remove pixel noise without rounding sharp corners.
  const smoothPasses = opts.tolPx !== undefined
    ? Math.max(1, Math.min(6, Math.round(1 + opts.tolPx * 1.4)))
    : Math.round(1 + (opts.smoothness / 100) * 2.5);
  const preserveCos = Math.cos(((38 - (opts.corners / 100) * 18) * Math.PI) / 180);
  let pts = resample(rawPts, closed, 1.35);
  pts = smoothPoints(pts, closed, smoothPasses, preserveCos);
  if (pts.length < 3) {
    return {
      closed,
      start: pts[0] ?? { x: 0, y: 0 },
      segs: pts.slice(1).map(p => ({ t: 'L', p }))
    };
  }

  // 2. Detect multi-scale corners, restore rounded apexes, and fit smooth pieces between corners.
  const corners = findCorners(pts, closed, opts.corners);
  restoreCornerApexes(pts, closed, corners);

  // Fitting error tolerance (in px²): ~0.85 (tight) .. 5.2 (clean minimalist Bézier curves)
  const tol = opts.tolPx ?? 0.85 + Math.pow(opts.smoothness / 100, 1.5) * 4.4;
  const errorSq = tol * tol;
  const geomStrength = opts.geometry / 100;
  const snapDeg = geomStrength * 8; // up to 8° axis snap

  const segs: Seg[] = [];
  let start: Pt;

  if (!closed) {
    start = pts[0];
    for (let c = 0; c < corners.length - 1; c++) {
      const slice = pts.slice(corners[c], corners[c + 1] + 1);
      if (slice.length < 2) continue;
      fitCornerSpan(slice, errorSq, geomStrength, segs);
    }
  } else if (corners.length === 0) {
    // Seamless closed curve with no corners: start at top-most point with smooth tangent.
    let top = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i].y < pts[top].y) top = i;
    const ordered = [...pts.slice(top), ...pts.slice(0, top), pts[top]];
    start = ordered[0];
    const t = norm(sub(pts[(top + 4) % pts.length], pts[(top - 4 + pts.length) % pts.length]));
    fitCubicSegment(ordered, t, scale(t, -1), errorSq, segs);
  } else {
    start = pts[corners[0]];
    for (let c = 0; c < corners.length; c++) {
      const i0 = corners[c], i1 = corners[(c + 1) % corners.length];
      const slice = i1 > i0 ? pts.slice(i0, i1 + 1) : [...pts.slice(i0), ...pts.slice(0, i1 + 1)];
      if (slice.length < 2) continue;
      fitCornerSpan(slice, errorSq, geomStrength, segs);
    }
  }

  // 3. Optional axis snapping for straight line segments (closed-loop safe).
  if (snapDeg > 0.5 && segs.length > 0) {
    let cur = start;
    const limit = closed ? segs.length - 1 : segs.length;
    for (let i = 0; i < limit; i++) {
      const s = segs[i];
      if (s.t === 'L') {
        const snapped = snapSegmentIfClose(cur, s.p, snapDeg);
        const dx = snapped.x - s.p.x, dy = snapped.y - s.p.y;
        if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) {
          s.p = snapped;
          const next = segs[i + 1];
          if (next?.t === 'C') {
            next.c1 = { x: next.c1.x + dx, y: next.c1.y + dy };
          }
        }
      }
      cur = s.p;
    }
    if (closed) {
      segs[segs.length - 1].p = { ...start };
    }
  }

  return { closed, start, segs };
}

/**
 * Post-vectorization logo perfection pass on a fitted Contour:
 * - Aligns nearly horizontal/vertical `L` segments (within 1.8°) cleanly onto
 *   their shared axis line while shifting connected handles symmetrically so
 *   zero tears or endpoint drift occur.
 * - Enforces G1 collinearity across smooth C→C joins, and snaps a joint's shared
 *   tangent pair rigidly to exact 0°/90° ONLY when within 3.5° of horizontal or
 *   vertical (preserving extremum handles without ever breaking G1 smoothness).
 * - Merges consecutive collinear `L` segments and keeps closed contours sealed.
 */
export function perfectContour(contour: Contour, strength = 0.7): Contour {
  if (contour.prim || contour.segs.length === 0) return contour;

  // Deep-clone segments so edits never mutate caller objects
  let start: Pt = { ...contour.start };
  const segs: Seg[] = contour.segs.map(s =>
    s.t === 'C'
      ? { t: 'C', c1: { ...s.c1 }, c2: { ...s.c2 }, p: { ...s.p } }
      : s.t === 'A'
      ? { ...s, p: { ...s.p } }
      : { t: 'L', p: { ...s.p } }
  );

  // 1. Axis-align nearly horizontal/vertical straight `L` edges (<= 1.8°) cleanly
  const axisSin = Math.sin((1.8 * Math.PI) / 180);
  const mOrig = segs.length;
  const shiftAnchor = (idxAfterPrev: number, dx: number, dy: number) => {
    // idxAfterPrev is index of segment ending at this anchor (-1 means start)
    if (idxAfterPrev === -1 || (contour.closed && idxAfterPrev === mOrig - 1)) {
      start.x += dx; start.y += dy;
      if (segs[0]?.t === 'C') { segs[0].c1.x += dx; segs[0].c1.y += dy; }
      if (contour.closed && mOrig > 0) {
        const last = segs[mOrig - 1];
        last.p.x = start.x; last.p.y = start.y;
        if (last.t === 'C') { last.c2.x += dx; last.c2.y += dy; }
      }
    } else {
      const s = segs[idxAfterPrev];
      s.p.x += dx; s.p.y += dy;
      if (s.t === 'C') { s.c2.x += dx; s.c2.y += dy; }
      const nxt = segs[idxAfterPrev + 1];
      if (nxt?.t === 'C') { nxt.c1.x += dx; nxt.c1.y += dy; }
    }
  };

  if (strength > 0.1) {
    let cur = start;
    for (let i = 0; i < mOrig; i++) {
      const s = segs[i];
      if (s.t === 'L') {
        const dx = s.p.x - cur.x, dy = s.p.y - cur.y;
        const len = Math.hypot(dx, dy);
        if (len >= 8) {
          const prevIdx = i === 0 ? -1 : i - 1;
          const endIdx = contour.closed && i === mOrig - 1 ? -1 : i;
          if (Math.abs(dy) / len <= axisSin && Math.abs(dy) <= 1.2) {
            const half = (s.p.y - cur.y) * 0.5;
            shiftAnchor(prevIdx, 0, half);
            shiftAnchor(endIdx, 0, -half);
          } else if (Math.abs(dx) / len <= axisSin && Math.abs(dx) <= 1.2) {
            const half = (s.p.x - cur.x) * 0.5;
            shiftAnchor(prevIdx, half, 0);
            shiftAnchor(endIdx, -half, 0);
          }
        }
      }
      cur = s.p;
    }
  }

  // 2. Merge consecutive collinear `L` segments (<= 2°)
  const merged: Seg[] = [];
  const cosMerge = Math.cos((2.0 * Math.PI) / 180);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const isClosing = contour.closed && i === segs.length - 1;
    if (isClosing) s.p = { ...start };
    if (s.t === 'L') {
      const last = merged[merged.length - 1];
      if (last && last.t === 'L') {
        const prevPrev = merged.length >= 2 ? merged[merged.length - 2].p : start;
        const u = norm(sub(last.p, prevPrev));
        const v = norm(sub(s.p, last.p));
        if (dot(u, v) >= cosMerge) {
          last.p = { ...s.p };
          continue;
        }
      }
    }
    merged.push(s);
  }

  // Also merge wrap-around collinear L between last and first segment on closed contours
  if (contour.closed && merged.length >= 3 && merged[0].t === 'L' && merged[merged.length - 1].t === 'L') {
    const a = merged[merged.length - 2].p;
    const b = merged[merged.length - 1].p;
    const c = merged[0].p;
    if (dot(norm(sub(b, a)), norm(sub(c, b))) >= cosMerge) {
      start = { ...c };
      merged.shift();
      merged[merged.length - 1].p = { ...start };
    }
  }

  // 3. Rigidly enforce G1 smooth tangents at C→C joins, snapping pair to H/V only within 3.5°
  const m = merged.length;
  const cosG1 = Math.cos((24 * Math.PI) / 180);
  const extSin = Math.sin((3.5 * Math.PI) / 180);

  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    if (!contour.closed && j === 0) break;
    const a = merged[i], b = merged[j];
    if (a.t === 'C' && b.t === 'C') {
      const anchor = a.p;
      const inVec = sub(anchor, a.c2);
      const outVec = sub(b.c1, anchor);
      const lIn = Math.hypot(inVec.x, inVec.y);
      const lOut = Math.hypot(outVec.x, outVec.y);
      if (lIn > 1.2 && lOut > 1.2) {
        const uIn = { x: inVec.x / lIn, y: inVec.y / lIn };
        const uOut = { x: outVec.x / lOut, y: outVec.y / lOut };
        if (dot(uIn, uOut) >= cosG1) {
          let avg = norm({ x: uIn.x + uOut.x, y: uIn.y + uOut.y });
          if (strength > 0.15) {
            if (Math.abs(avg.y) <= extSin) {
              avg = { x: Math.sign(avg.x) || 1, y: 0 };
            } else if (Math.abs(avg.x) <= extSin) {
              avg = { x: 0, y: Math.sign(avg.y) || 1 };
            }
          }
          a.c2 = { x: anchor.x - avg.x * lIn, y: anchor.y - avg.y * lIn };
          b.c1 = { x: anchor.x + avg.x * lOut, y: anchor.y + avg.y * lOut };
        }
      }
    }
  }

  if (contour.closed && merged.length > 0) {
    merged[merged.length - 1].p = { ...start };
  }
  return { ...contour, start, segs: merged };
}


/** Samples a contour (lines + cubic Béziers) into a dense closed polyline with ~`step` px spacing. */
export function flattenContour(c: Contour, step = 1): Pt[] {
  const out: Pt[] = [];
  let cur = c.start;
  out.push(cur);
  for (const s of c.segs) {
    if (s.t === 'L') {
      const len = dist(cur, s.p);
      const n = Math.max(1, Math.ceil(len / step));
      for (let k = 1; k <= n; k++) out.push({ x: cur.x + ((s.p.x - cur.x) * k) / n, y: cur.y + ((s.p.y - cur.y) * k) / n });
    } else if (s.t === 'C') {
      const approx = dist(cur, s.c1) + dist(s.c1, s.c2) + dist(s.c2, s.p);
      const n = Math.max(4, Math.ceil(approx / step));
      for (let k = 1; k <= n; k++) out.push(bezierEval(cur, s.c1, s.c2, s.p, k / n));
    } else {
      out.push(s.p);
    }
    cur = s.p;
  }
  // drop duplicated closing point
  if (c.closed && out.length > 1 && dist(out[0], out[out.length - 1]) < 1e-6) out.pop();
  return out;
}
