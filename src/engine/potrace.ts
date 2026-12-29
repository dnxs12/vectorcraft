// Peter Selinger's Potrace algorithm + Opticurve cubic Bézier solver:
// Decomposes a binary Mask into unit-step lattice loops, computes O(1) prefix
// sums & longest straight subpaths, solves the dynamic-programming optimal
// polygon, adjusts sub-pixel vertices via 3×3 quadratic forms, classifies
// corners via α_max (Adobe Illustrator Image Trace style), and merges smooth
// sequences using exact Green's-theorem area-matched cubic Bézier optimization.

import type { Mask } from './raster';
import type { Contour, Pt, Seg } from './types';

export interface TrainedPotraceWeights {
  /** Trigger straight-edge collar pinning when max(L1, L2) / min(L1, L2) exceeds this ratio. */
  collarMaxRatio: number;
  /** Minimum longer edge length (px) to enable collar pinning. */
  collarMinLongEdge: number;
  /** Transition collar arm multiplier relative to shorter adjacent edge. */
  collarArmScale: number;
  /** Minimum collar arm length (px) when pinning long edges. */
  collarMinPx: number;
  /** Maximum 1-2px raster chamfer edge length to consolidate into a sharp apex. */
  chamferMaxPx: number;
  /** Minimum ratio of adjacent edge arms to chamfer length. */
  chamferArmRatio: number;
  /** Preserve geometric corners whose deflection angle exceeds this (degrees). */
  sharpAngleDeg: number;
  /** Multiplier applied to Opticurve tolerance during initial pass. */
  optTolScale: number;
  /** Perceptual loop RMS error limit (px) that triggers automatic local refit. */
  rmsRefitLimit: number;
  /** Max perpendicular deviation (px) when collapsing near-collinear polygon vertices. */
  simplifyDev: number;
}

export const TRAINED_POTRACE_WEIGHTS: TrainedPotraceWeights = {
  collarMaxRatio: 2.8,
  collarMinLongEdge: 26,
  collarArmScale: 0.95,
  collarMinPx: 9,
  chamferMaxPx: 3.8,
  chamferArmRatio: 2,
  sharpAngleDeg: 62,
  optTolScale: 0.65,
  rmsRefitLimit: 0.85,
  simplifyDev: 0.3
};

export interface PotraceOptions {
  /** Drop speckle loops whose enclosed area is strictly smaller than `turdsize`. */
  turdsize: number;
  /** Corner threshold (0..1.334). Smaller = sharper corners; default ~1.0 (Illustrator standard). */
  alphamax: number;
  /** Max error tolerance (in px) when Opticurve merges adjacent Bézier segments. */
  opttolerance: number;
  /** Whether to run the Opticurve merging pass. */
  opticurve: boolean;
  /** Optional trained parameter overrides (used during offline weight calibration). */
  weights?: Partial<TrainedPotraceWeights>;
  /** The input lattice is `scale`x up-sampled relative to real pixels (default 1). */
  scale?: number;
}

export interface PotraceLoopResult {
  /** Sub-pixel adjusted polygon / outline points (for geometric primitive recognition). */
  pts: Pt[];
  /** Signed enclosed area (> 0 outer contour, < 0 hole). */
  area: number;
  /** Optimal Potrace Opticurve contour ready for rendering / perfection. */
  contour: Contour;
}

// Directions along unit pixel boundaries (screen coordinates, y down):
// 0 = +x, 1 = +y, 2 = -x, 3 = -y
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

const xprod = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x;
const dpara = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const cyclic = (a: number, b: number, c: number) => (a <= c ? a <= b && b < c : a <= b || b < c);
const sign = (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const interval = (t: number, a: Pt, b: Pt): Pt => ({
  x: a.x + t * (b.x - a.x),
  y: a.y + t * (b.y - a.y)
});

function ptCubicBezier(t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt {
  const s = 1 - t;
  const s2 = s * s, t2 = t * t;
  const c0 = s2 * s, c1 = 3 * s2 * t, c2 = 3 * s * t2, c3 = t2 * t;
  return {
    x: c0 * p0.x + c1 * p1.x + c2 * p2.x + c3 * p3.x,
    y: c0 * p0.y + c1 * p1.y + c2 * p2.y + c3 * p3.y
  };
}

function distPtToLineSq(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  const c = (p.x - a.x) * dy - (p.y - a.y) * dx;
  return (c * c) / len2;
}

// ─── Stage 1: Unit-step lattice boundary decomposition ───────────

interface RawPath {
  pts: Pt[];
  area: number;
}

function traceLatticePaths(mask: Mask, w: number, h: number, turdsize: number): RawPath[] {
  const W1 = w + 1;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;

  const out0 = new Int8Array(W1 * (h + 1)).fill(-1);
  const out1 = new Int8Array(W1 * (h + 1)).fill(-1);
  const addEdge = (vx: number, vy: number, dir: number) => {
    const v = vy * W1 + vx;
    if (out0[v] === -1) out0[v] = dir;
    else out1[v] = dir;
  };

  let edgeCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] !== 1) continue;
      if (!inside(x, y - 1)) { addEdge(x, y, 0); edgeCount++; }
      if (!inside(x + 1, y)) { addEdge(x + 1, y, 1); edgeCount++; }
      if (!inside(x, y + 1)) { addEdge(x + 1, y + 1, 2); edgeCount++; }
      if (!inside(x - 1, y)) { addEdge(x, y + 1, 3); edgeCount++; }
    }
  }
  if (edgeCount === 0) return [];

  const take = (v: number, preferred: number[]): number => {
    for (const d of preferred) {
      if (out0[v] === d) { out0[v] = out1[v]; out1[v] = -1; return d; }
      if (out1[v] === d) { out1[v] = -1; return d; }
    }
    return -1;
  };

  const paths: RawPath[] = [];
  for (let sy = 0; sy <= h; sy++) {
    for (let sx = 0; sx <= w; sx++) {
      const sv = sy * W1 + sx;
      while (out0[sv] !== -1) {
        let dir = out0[sv];
        out0[sv] = out1[sv];
        out1[sv] = -1;
        let x = sx, y = sy;
        const pts: Pt[] = [];
        let area = 0;
        let guard = edgeCount + 4;
        while (guard-- > 0) {
          pts.push({ x, y });
          const nx = x + DX[dir], ny = y + DY[dir];
          area += x * ny - nx * y;
          x = nx; y = ny;
          if (x === sx && y === sy) break;
          const v = y * W1 + x;
          // Turn right preference (keep inside pixel on right-hand side)
          const next = take(v, [(dir + 1) & 3, dir, (dir + 3) & 3]);
          if (next === -1) break;
          dir = next;
        }
        const signedA = area / 2;
        if (pts.length >= 4 && Math.abs(signedA) >= turdsize) {
          paths.push({ pts, area: signedA });
        }
      }
    }
  }
  return paths;
}

// ─── Stage 2: O(1) prefix sums & longest straight subpaths ───────

interface PrefixSums {
  x0: number;
  y0: number;
  sx: Float64Array;
  sy: Float64Array;
  sxy: Float64Array;
  sx2: Float64Array;
  sy2: Float64Array;
}

function buildSums(pts: Pt[]): PrefixSums {
  const n = pts.length;
  const x0 = pts[0].x, y0 = pts[0].y;
  const N2 = 2 * n;
  const sx = new Float64Array(N2 + 1);
  const sy = new Float64Array(N2 + 1);
  const sxy = new Float64Array(N2 + 1);
  const sx2 = new Float64Array(N2 + 1);
  const sy2 = new Float64Array(N2 + 1);

  for (let k = 0; k < N2; k++) {
    const p = pts[k % n];
    const x = p.x - x0;
    const y = p.y - y0;
    sx[k + 1] = sx[k] + x;
    sy[k + 1] = sy[k] + y;
    sxy[k + 1] = sxy[k] + x * y;
    sx2[k + 1] = sx2[k] + x * x;
    sy2[k + 1] = sy2[k] + y * y;
  }

  return { x0, y0, sx, sy, sxy, sx2, sy2 };
}

/** Evaluates Potrace chord penalty for vertices i..j (0 <= i < n, i < j <= i + n). */
function penalty3(pts: Pt[], sums: PrefixSums, i: number, j: number): number {
  const n = pts.length;
  const k = j - i + 1;
  if (k <= 2) return 0;

  const { x0, y0, sx, sy, sxy, sx2, sy2 } = sums;
  const sumX = sx[j + 1] - sx[i];
  const sumY = sy[j + 1] - sy[i];
  const sumXY = sxy[j + 1] - sxy[i];
  const sumX2 = sx2[j + 1] - sx2[i];
  const sumY2 = sy2[j + 1] - sy2[i];

  const pi = pts[i % n];
  const pj = pts[j % n];
  const cx = (pi.x + pj.x) * 0.5 - x0;
  const cy = (pi.y + pj.y) * 0.5 - y0;
  const ey = pj.x - pi.x;
  const ex = -(pj.y - pi.y);

  const a = (sumX2 - 2 * sumX * cx) / k + cx * cx;
  const b = (sumXY - sumX * cy - sumY * cx) / k + cx * cy;
  const c = (sumY2 - 2 * sumY * cy) / k + cy * cy;

  const s = ex * ex * a + 2 * ex * ey * b + ey * ey * c;
  return Math.sqrt(Math.max(0, s));
}

/** Computes lon[i]: farthest index j from i along the cycle such that i..j is a valid straight subpath. */
function calcLon(pts: Pt[]): Int32Array {
  const n = pts.length;
  const nc = new Int32Array(n);
  const lon = new Int32Array(n);

  // Mark direction-change corners along the 4-connected cycle
  const isCorner = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const prv = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const nxt = pts[(i + 1) % n];
    if (cur.x - prv.x !== nxt.x - cur.x || cur.y - prv.y !== nxt.y - cur.y) {
      isCorner[i] = 1;
    }
  }

  // nc[i] = index of the next corner strictly after i along the cycle
  let nextC = 0;
  for (let t = 2 * n - 1; t >= 0; t--) {
    const idx = t % n;
    if (t < n) nc[idx] = nextC;
    if (isCorner[idx]) nextC = idx;
  }

  const pivk = new Int32Array(n);
  const dirCount = new Int32Array(4);

  for (let i = n - 1; i >= 0; i--) {
    dirCount.fill(0);
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const d0 = (3 + 3 * sign(p1.x - p0.x) + sign(p1.y - p0.y)) >> 1;
    dirCount[d0]++;

    const c0: Pt = { x: 0, y: 0 };
    const c1: Pt = { x: 0, y: 0 };
    let distWalked = 0;
    let kMod = i;
    let nextMod = nc[i];
    distWalked = nextMod > kMod ? nextMod - kMod : n - kMod + nextMod;

    while (true) {
      const pPrev = pts[kMod];
      const pCur = pts[nextMod];
      const dk = (3 + 3 * sign(pCur.x - pPrev.x) + sign(pCur.y - pPrev.y)) >> 1;
      dirCount[dk]++;

      // Straight path cannot span all 4 cardinal directions
      if (dirCount[0] && dirCount[1] && dirCount[2] && dirCount[3]) {
        pivk[i] = kMod;
        break;
      }

      const cur: Pt = { x: pCur.x - p0.x, y: pCur.y - p0.y };
      if (xprod(c0, cur) < 0 || xprod(c1, cur) > 0) {
        // Refine exact step along straight segment kMod -> nextMod where cone exits
        const dx = sign(pCur.x - pPrev.x);
        const dy = sign(pCur.y - pPrev.y);
        const stepN = Math.max(Math.abs(pCur.x - pPrev.x), Math.abs(pCur.y - pPrev.y));
        let bestM = 0;
        if (stepN > 1) {
          let lo = 0, hi = stepN - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            const ptM: Pt = {
              x: pPrev.x + dx * mid - p0.x,
              y: pPrev.y + dy * mid - p0.y
            };
            if (xprod(c0, ptM) >= 0 && xprod(c1, ptM) <= 0) lo = mid;
            else hi = mid - 1;
          }
          bestM = lo;
        }
        pivk[i] = (kMod + bestM) % n;
        break;
      }

      // Update cone constraints when outside L_inf radius 1
      if (Math.abs(cur.x) > 1 || Math.abs(cur.y) > 1) {
        const off0: Pt = {
          x: cur.y >= 0 && (cur.y > 0 || cur.x < 0) ? 1 : -1,
          y: cur.x <= 0 && (cur.x < 0 || cur.y < 0) ? 1 : -1
        };
        const cand0: Pt = { x: cur.x + off0.x, y: cur.y + off0.y };
        if (xprod(c0, cand0) >= 0) {
          c0.x = cand0.x;
          c0.y = cand0.y;
        }

        const off1: Pt = {
          x: cur.y <= 0 && (cur.y < 0 || cur.x < 0) ? 1 : -1,
          y: cur.x >= 0 && (cur.x > 0 || cur.y < 0) ? 1 : -1
        };
        const cand1: Pt = { x: cur.x + off1.x, y: cur.y + off1.y };
        if (xprod(c1, cand1) <= 0) {
          c1.x = cand1.x;
          c1.y = cand1.y;
        }
      }

      if (distWalked >= n - 1) {
        pivk[i] = (i + n - 1) % n;
        break;
      }

      kMod = nextMod;
      nextMod = nc[kMod];
      const step = nextMod > kMod ? nextMod - kMod : n - kMod + nextMod;
      distWalked += step;
      if (distWalked >= n) {
        pivk[i] = kMod;
        break;
      }
    }
  }

  // Enforce monotonicity of forward reach: lon[i] = furthest valid point forward
  let j = pivk[n - 1];
  lon[n - 1] = j;
  for (let i = n - 2; i >= 0; i--) {
    if (cyclic(i + 1, pivk[i], j)) {
      j = pivk[i];
    }
    lon[i] = j;
  }
  for (let i = n - 1; i >= 0 && cyclic((i + 1) % n, j, lon[i]); i--) {
    lon[i] = j;
  }

  return lon;
}

// ─── Stage 3: Dynamic Programming Optimal Polygon ────────────────

function bestPolygon(pts: Pt[], sums: PrefixSums, lon: Int32Array): number[] {
  const n = pts.length;
  const clip0 = new Int32Array(n);
  const clip1 = new Int32Array(n + 1);
  const seg0 = new Int32Array(n + 1);
  const seg1 = new Int32Array(n + 1);
  const pen = new Float64Array(n + 1);
  const prev = new Int32Array(n + 1);

  for (let i = 0; i < n; i++) {
    let c = (lon[(i - 1 + n) % n] - 1 + n) % n;
    if (c === i) c = (i + 1) % n;
    clip0[i] = c < i ? n : c;
  }

  // Forward pass: minimum segment upper bound seg0
  let j = 1;
  for (let i = 0; i < n; i++) {
    while (j <= clip0[i]) {
      clip1[j] = i;
      j++;
    }
  }

  let i = 0;
  for (j = 0; i < n; j++) {
    seg0[j] = i;
    i = clip0[i];
  }
  seg0[j] = n;
  const m = j;

  // Backward pass: segment lower bound seg1
  i = n;
  for (j = m; j > 0; j--) {
    seg1[j] = i;
    i = clip1[i];
  }
  seg1[0] = 0;

  // Dynamic programming over segment index j and valid split vertex i in [seg1[j], seg0[j]]
  pen[0] = 0;
  for (j = 1; j <= m; j++) {
    for (i = seg1[j]; i <= seg0[j]; i++) {
      let best = -1;
      for (let k = seg0[j - 1]; k >= clip1[i]; k--) {
        if (k < seg1[j - 1]) break;
        const p = penalty3(pts, sums, k, i) + pen[k];
        if (best < 0 || p < best) {
          best = p;
          prev[i] = k;
        }
      }
      pen[i] = best >= 0 ? best : 0;
    }
  }

  const po = new Array<number>(m);
  let cur = n;
  for (let idx = m - 1; idx >= 0; idx--) {
    cur = prev[cur];
    po[idx] = cur % n;
  }
  return po;
}

// ─── Stage 4: Sub-pixel vertex adjustment ────────────────────────

/** Weighted least-squares line fit (point + unit direction) for subpath i..j. */
function pointSlope(pts: Pt[], sums: PrefixSums, i: number, j: number): { ctr: Pt; dir: Pt } {
  const n = pts.length;
  const i0 = ((i % n) + n) % n;
  const span = j > i ? j - i : n - i0 + (j % n);
  const j0 = i0 + span;
  const k = Math.max(2, j0 - i0 + 1);

  const { x0, y0, sx, sy, sxy, sx2, sy2 } = sums;
  const sumX = sx[j0 + 1] - sx[i0];
  const sumY = sy[j0 + 1] - sy[i0];
  const sumXY = sxy[j0 + 1] - sxy[i0];
  const sumX2 = sx2[j0 + 1] - sx2[i0];
  const sumY2 = sy2[j0 + 1] - sy2[i0];

  const ctr: Pt = { x: sumX / k + x0, y: sumY / k + y0 };
  const xx = (sumX2 - (sumX * sumX) / k) / k;
  const xy = (sumXY - (sumX * sumY) / k) / k;
  const yy = (sumY2 - (sumY * sumY) / k) / k;

  const a = (xx - yy) * 0.5;
  const b = Math.hypot(a, xy);
  const lam1 = (xx + yy) * 0.5 + b;

  let dx = 0, dy = 0;
  if (Math.abs(lam1 - xx) >= Math.abs(lam1 - yy)) {
    dx = xy;
    dy = lam1 - xx;
  } else {
    dx = lam1 - yy;
    dy = xy;
  }
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) {
    const pStart = pts[i0];
    const pEnd = pts[j % n];
    const fx = pEnd.x - pStart.x;
    const fy = pEnd.y - pStart.y;
    const fl = Math.hypot(fx, fy) || 1;
    return { ctr, dir: { x: fx / fl, y: fy / fl } };
  }
  const ux = dx / len, uy = dy / len;
  const pStart = pts[i0];
  const pEnd = pts[j % n];
  const signAlign = ux * (pEnd.x - pStart.x) + uy * (pEnd.y - pStart.y) < 0 ? -1 : 1;
  return { ctr, dir: { x: ux * signAlign, y: uy * signAlign } };
}

function quadEval(Q: Float64Array, x: number, y: number): number {
  return (
    Q[0] * x * x +
    2 * Q[1] * x * y +
    2 * Q[2] * x +
    Q[4] * y * y +
    2 * Q[5] * y +
    Q[8]
  );
}

function makeEdgeQuad(ctr: Pt, dir: Pt, origin: Pt): Float64Array {
  // Normal line equation n·(p - origin) + c = 0 where n = (-dir.y, dir.x)
  const nx = -dir.y;
  const ny = dir.x;
  const c = -(nx * (ctr.x - origin.x) + ny * (ctr.y - origin.y));
  // 3×3 symmetric matrix [nx; ny; c] * [nx, ny, c]
  return new Float64Array([
    nx * nx, nx * ny, nx * c,
    nx * ny, ny * ny, ny * c,
    nx * c, ny * c, c * c
  ]);
}

function adjustVertices(pts: Pt[], sums: PrefixSums, po: number[]): Pt[] {
  const n = pts.length;
  const m = po.length;
  const ctr = new Array<Pt>(m);
  const dir = new Array<Pt>(m);

  for (let i = 0; i < m; i++) {
    const i0 = po[i];
    const i1 = po[(i + 1) % m];
    const j = i1 > i0 ? i1 : i1 + n;
    const ps = pointSlope(pts, sums, i0, j);
    ctr[i] = ps.ctr;
    dir[i] = ps.dir;
  }

  // Optimal corner vertex position on or inside [-0.5, 0.5]^2 around lattice point po[i]
  const verts = new Array<Pt>(m);
  for (let i = 0; i < m; i++) {
    const prev = (i + m - 1) % m;
    const orig = pts[po[i]];
    const Qp = makeEdgeQuad(ctr[prev], dir[prev], orig);
    const Qc = makeEdgeQuad(ctr[i], dir[i], orig);
    const Q = new Float64Array(9);
    for (let k = 0; k < 9; k++) Q[k] = Qp[k] + Qc[k];

    let minW: Pt = { x: 0, y: 0 };
    let minVal = Infinity;

    // 1. Unconstrained minimum if determinant is well-conditioned
    const det = Q[0] * Q[4] - Q[1] * Q[1];
    if (det > 1e-8) {
      const wx = (-Q[2] * Q[4] + Q[5] * Q[1]) / det;
      const wy = (Q[2] * Q[1] - Q[5] * Q[0]) / det;
      if (Math.abs(wx) <= 0.5 && Math.abs(wy) <= 0.5) {
        verts[i] = { x: orig.x + wx, y: orig.y + wy };
        continue;
      }
    }

    // 2. Check the 4 boundary edges (x = ±0.5, y = ±0.5) and 4 box corners
    for (const bx of [-0.5, 0.5]) {
      // Minimize over y at x = bx: Q[4]*y + (Q[1]*bx + Q[5]) = 0
      if (Q[4] > 1e-9) {
        const y = Math.max(-0.5, Math.min(0.5, -(Q[1] * bx + Q[5]) / Q[4]));
        const val = quadEval(Q, bx, y);
        if (val < minVal) { minVal = val; minW = { x: bx, y }; }
      }
    }
    for (const by of [-0.5, 0.5]) {
      if (Q[0] > 1e-9) {
        const x = Math.max(-0.5, Math.min(0.5, -(Q[1] * by + Q[2]) / Q[0]));
        const val = quadEval(Q, x, by);
        if (val < minVal) { minVal = val; minW = { x, y: by }; }
      }
    }
    for (const bx of [-0.5, 0.5]) {
      for (const by of [-0.5, 0.5]) {
        const val = quadEval(Q, bx, by);
        if (val < minVal) { minVal = val; minW = { x: bx, y: by }; }
      }
    }
    verts[i] = { x: orig.x + minW.x, y: orig.y + minW.y };
  }

  return verts;
}

// ─── Stage 5: Smooth α-curves & 2-Param Least-Squares Opticurve ─

/**
 * Restores crisp single apex corners from 1–2 px raster/blur chamfers:
 * when a short chamfer edge sits between two longer arms meeting at >= 32°,
 * replaces both chamfer endpoints with the exact line intersection apex.
 */
function consolidateChamferCorners(verts: Pt[], weights: TrainedPotraceWeights): Pt[] {
  const m = verts.length;
  if (m < 4) return verts;
  const out: Pt[] = [];
  const cosMax = Math.cos((32 * Math.PI) / 180);
  let skipFirst = false;

  for (let i = 0; i < m; i++) {
    if (i === 0 && skipFirst) continue;
    const next = (i + 1) % m;
    const prev = (i - 1 + m) % m;
    const next2 = (i + 2) % m;
    if (prev === next2) { out.push(verts[i]); continue; }

    const a = verts[prev], b = verts[i], c = verts[next], d = verts[next2];
    const chamLen = Math.hypot(c.x - b.x, c.y - b.y);
    const arm1 = Math.hypot(b.x - a.x, b.y - a.y);
    const arm2 = Math.hypot(d.x - c.x, d.y - c.y);

    if (
      chamLen <= weights.chamferMaxPx &&
      arm1 >= 6 &&
      arm2 >= 6 &&
      arm1 >= chamLen * weights.chamferArmRatio &&
      arm2 >= chamLen * weights.chamferArmRatio
    ) {
      const dx1 = b.x - a.x, dy1 = b.y - a.y;
      const dx2 = d.x - c.x, dy2 = d.y - c.y;
      const dotCos = (dx1 * dx2 + dy1 * dy2) / (arm1 * arm2);
      if (dotCos <= cosMax) {
        const denom = dx1 * dy2 - dy1 * dx2;
        if (Math.abs(denom) > 1e-6) {
          const t = ((c.x - a.x) * dy2 - (c.y - a.y) * dx2) / denom;
          const apex: Pt = { x: a.x + t * dx1, y: a.y + t * dy1 };
          const mid: Pt = { x: 0.5 * (b.x + c.x), y: 0.5 * (b.y + c.y) };
          if (Math.hypot(apex.x - mid.x, apex.y - mid.y) <= 3.5) {
            out.push(apex);
            if (next === 0) skipFirst = true;
            else i++;
            continue;
          }
        }
      }
    }
    out.push(verts[i]);
  }
  if (skipFirst && out.length > 3) out.shift();
  return out.length >= 3 ? out : verts;
}

/**
 * Collapses sub-pixel staircase wobbles along straight tilted/diagonal edges:
 * drops intermediate vertices when all skipped vertices lie within `maxDev` px
 * of the straight chord between anchors and advance monotonically along it.
 */
function simplifyStraightVerts(verts: Pt[], maxDev = 0.42): Pt[] {
  const m = verts.length;
  if (m <= 4) return verts;

  // Start at the sharpest corner vertex if one exists so polygon corners are never skipped
  let startIdx = 0;
  let minCos = 1;
  for (let i = 0; i < m; i++) {
    const a = verts[(i - 1 + m) % m];
    const b = verts[i];
    const c = verts[(i + 1) % m];
    const u = { x: b.x - a.x, y: b.y - a.y };
    const v = { x: c.x - b.x, y: c.y - b.y };
    const lu = Math.hypot(u.x, u.y), lv = Math.hypot(v.x, v.y);
    if (lu > 1e-4 && lv > 1e-4) {
      const cos = (u.x * v.x + u.y * v.y) / (lu * lv);
      if (cos < minCos) { minCos = cos; startIdx = i; }
    }
  }

  const ordered: Pt[] = [];
  for (let k = 0; k < m; k++) ordered.push(verts[(startIdx + k) % m]);

  const out: Pt[] = [ordered[0]];
  let i = 0;
  while (i < m) {
    let bestJ = i + 1;
    for (let j = i + 2; j <= m; j++) {
      const A = ordered[i];
      const B = ordered[j % m];
      const dx = B.x - A.x, dy = B.y - A.y;
      const chord2 = dx * dx + dy * dy;
      if (chord2 < 1e-4) break;
      const chord = Math.sqrt(chord2);
      let ok = true;
      let prevT = 0;
      for (let k = i + 1; k < j; k++) {
        const P = ordered[k];
        const t = ((P.x - A.x) * dx + (P.y - A.y) * dy) / chord2;
        if (t <= prevT || t >= 1.0) { ok = false; break; }
        prevT = t;
        const perp = Math.abs((P.x - A.x) * dy - (P.y - A.y) * dx) / chord;
        if (perp > maxDev) { ok = false; break; }
      }
      if (ok) bestJ = j;
      else break;
    }
    if (bestJ >= m) break;
    out.push(ordered[bestJ]);
    i = bestJ;
  }

  return out.length >= 3 ? out : verts;
}

interface SmoothNode {
  isCorner: boolean;
  /** Transition anchor on incoming edge (start of this corner span). */
  pStart: Pt;
  /** Polygon vertex at this corner. */
  v: Pt;
  /** Cubic handles when `!isCorner`. */
  c1: Pt;
  c2: Pt;
  /** Transition anchor on outgoing edge. */
  pEnd: Pt;
  /** Signed area enclosed between this curve piece and chord pStart -> pEnd. */
  area: number;
}

function cubicAreaRelativeToChord(p0: Pt, p1: Pt, p2: Pt, p3: Pt): number {
  const u = { x: p1.x - p0.x, y: p1.y - p0.y };
  const v = { x: p2.x - p1.x, y: p2.y - p1.y };
  const w = { x: p3.x - p2.x, y: p3.y - p2.y };
  return (3 / 20) * (2 * xprod(u, v) + 3 * xprod(u, w) + 2 * xprod(v, w));
}

function smoothNodes(verts: Pt[], alphamax: number, weights: TrainedPotraceWeights): SmoothNode[] {
  const m = verts.length;
  const nodes: SmoothNode[] = [];
  const cosSharp = Math.cos((weights.sharpAngleDeg * Math.PI) / 180);

  for (let i = 0; i < m; i++) {
    const a = verts[(i - 1 + m) % m];
    const b = verts[i];
    const c = verts[(i + 1) % m];

    const L1 = Math.hypot(b.x - a.x, b.y - a.y);
    const L2 = Math.hypot(c.x - b.x, c.y - b.y);
    let r1 = 0.5 * L1;
    let r2 = 0.5 * L2;

    // Straight-edge collar pinning: prevent long flat edges from bowing when meeting a short curve edge
    if (
      Math.max(L1, L2) >= weights.collarMinLongEdge &&
      (L1 > weights.collarMaxRatio * Math.max(0.5, L2) || L2 > weights.collarMaxRatio * Math.max(0.5, L1))
    ) {
      const cap = Math.max(weights.collarMinPx, weights.collarArmScale * Math.min(L1, L2));
      r1 = Math.min(r1, cap);
      r2 = Math.min(r2, cap);
    }

    const p0: Pt = L1 > 1e-6
      ? { x: b.x + (a.x - b.x) * (r1 / L1), y: b.y + (a.y - b.y) * (r1 / L1) }
      : { ...b };
    const p3: Pt = L2 > 1e-6
      ? { x: b.x + (c.x - b.x) * (r2 / L2), y: b.y + (c.y - b.y) * (r2 / L2) }
      : { ...b };

    const denom = 0.5 * (Math.abs(p3.x - p0.x) + Math.abs(p3.y - p0.y));
    const dd = denom > 1e-6 ? Math.abs(dpara(p0, b, p3)) / denom : 0;
    const alpha = dd > 1.0 ? (4 / 3) * ((dd - 1) / dd) : 0;

    let sharpTurn = false;
    const u = { x: b.x - a.x, y: b.y - a.y };
    const v = { x: c.x - b.x, y: c.y - b.y };
    if (L1 >= 6 && L2 >= 6 && alphamax < 1.25) {
      const dotUV = (u.x * v.x + u.y * v.y) / (L1 * L2);
      if (dotUV <= cosSharp) sharpTurn = true;
    }

    if (alpha >= alphamax || sharpTurn) {
      nodes.push({
        isCorner: true,
        pStart: p0,
        v: b,
        c1: b,
        c2: b,
        pEnd: p3,
        area: 0.5 * xprod({ x: b.x - p0.x, y: b.y - p0.y }, { x: p3.x - p0.x, y: p3.y - p0.y })
      });
    } else {
      const clamped = Math.max(0.55, Math.min(1.0, alpha));
      const c1 = interval(clamped, p0, b);
      const c2 = interval(clamped, p3, b);
      nodes.push({
        isCorner: false,
        pStart: p0,
        v: b,
        c1,
        c2,
        pEnd: p3,
        area: cubicAreaRelativeToChord(p0, c1, c2, p3)
      });
    }
  }

  return nodes;
}

interface OptiCand {
  c1: Pt;
  c2: Pt;
  pen: number;
}

function cubicPrimeAt(t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt {
  const u = 1 - t;
  return {
    x: 3 * (u * u * (p1.x - p0.x) + 2 * u * t * (p2.x - p1.x) + t * t * (p3.x - p2.x)),
    y: 3 * (u * u * (p1.y - p0.y) + 2 * u * t * (p2.y - p1.y) + t * t * (p3.y - p2.y))
  };
}

function cubicPrime2At(t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt {
  const u = 1 - t;
  return {
    x: 6 * (u * (p2.x - 2 * p1.x + p0.x) + t * (p3.x - 2 * p2.x + p1.x)),
    y: 6 * (u * (p2.y - 2 * p1.y + p0.y) + t * (p3.y - 2 * p2.y + p1.y))
  };
}

/**
 * Fits an independent 2-parameter (alpha1, alpha2) tangent-constrained cubic Bézier
 * across smooth nodes `i..j` using least-squares + Newton reparameterization, falling
 * back to Green's-theorem area matching when needed. Rejects if peak deviation > `opttolerance`.
 */
function optiPenalty(
  nodes: SmoothNode[],
  i: number,
  j: number,
  opttolerance: number
): OptiCand | null {
  const m = nodes.length;
  if (i === j) return null;

  const conv0 = sign(dpara(nodes[i].pStart, nodes[i].v, nodes[i].pEnd));
  if (conv0 === 0) return null;

  let len = 1;
  let k = i;
  let totalTurn = 0;
  while (k !== j) {
    if (nodes[k].isCorner) return null;
    const prevNd = nodes[k];
    const nextIdx = (k + 1) % m;
    const nextNd = nodes[nextIdx];
    if (nextNd.isCorner) return null;
    // Do not merge across a collar straight-edge gap
    if (Math.hypot(nextNd.pStart.x - prevNd.pEnd.x, nextNd.pStart.y - prevNd.pEnd.y) > 0.25) return null;
    const cv = sign(dpara(nextNd.pStart, nextNd.v, nextNd.pEnd));
    if (cv !== conv0) return null;

    // Accumulate turn angle to forbid merging > 165 deg arcs into one cubic
    const dx1 = prevNd.v.x - prevNd.pStart.x, dy1 = prevNd.v.y - prevNd.pStart.y;
    const dx2 = nextNd.pEnd.x - nextNd.v.x, dy2 = nextNd.pEnd.y - nextNd.v.y;
    const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
    if (l1 > 1e-6 && l2 > 1e-6) {
      const cosA = Math.max(-1, Math.min(1, (dx1 * dx2 + dy1 * dy2) / (l1 * l2)));
      totalTurn += Math.acos(cosA);
      if (totalTurn > 2.88) return null; // > 165°
    }
    k = nextIdx;
    len++;
    if (len > m) return null;
  }

  const A = nodes[i].pStart;
  const D = nodes[j].pEnd;
  const chord = Math.hypot(D.x - A.x, D.y - A.y);
  if (chord < 1.5) return null;

  const t0 = { x: nodes[i].v.x - A.x, y: nodes[i].v.y - A.y };
  const t1 = { x: nodes[j].v.x - D.x, y: nodes[j].v.y - D.y };
  const l0 = Math.hypot(t0.x, t0.y), l1 = Math.hypot(t1.x, t1.y);
  if (l0 < 1e-6 || l1 < 1e-6) return null;
  const tHat1 = { x: t0.x / l0, y: t0.y / l0 };
  const tHat2 = { x: t1.x / l1, y: t1.y / l1 };

  // Check tangent ray intersection ahead of A and behind D
  const detRay = xprod(t0, t1);
  let maxA1 = chord * 0.95;
  let maxA2 = chord * 0.95;
  if (Math.abs(detRay) > 1e-8) {
    const dx = D.x - A.x, dy = D.y - A.y;
    const u = (dx * t1.y - dy * t1.x) / detRay;
    const v = (dx * t0.y - dy * t0.x) / detRay;
    if (u <= 0.05 || v <= 0.05) return null;
    maxA1 = u * l0 * 1.15;
    maxA2 = v * l1 * 1.15;
  } else {
    return null;
  }

  // Dense ground-truth curve samples along piecewise smooth nodes i..j
  const pts: Pt[] = [A];
  let cur = i;
  while (true) {
    const nd = nodes[cur];
    for (let sStep = 1; sStep <= 6; sStep++) {
      pts.push(ptCubicBezier(sStep / 6, nd.pStart, nd.c1, nd.c2, nd.pEnd));
    }
    if (cur === j) break;
    cur = (cur + 1) % m;
  }

  const N = pts.length;
  const uParam = new Float64Array(N);
  for (let p = 1; p < N; p++) {
    uParam[p] = uParam[p - 1] + Math.hypot(pts[p].x - pts[p - 1].x, pts[p].y - pts[p - 1].y);
  }
  const totalLen = uParam[N - 1];
  if (totalLen > 1e-9) for (let p = 1; p < N; p++) uParam[p] /= totalLen;

  const solveAlpha = (uArr: Float64Array): [number, number] | null => {
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    for (let p = 0; p < N; p++) {
      const t = uArr[p], s = 1 - t;
      const b1 = 3 * s * s * t, b2 = 3 * s * t * t;
      const a1x = tHat1.x * b1, a1y = tHat1.y * b1;
      const a2x = tHat2.x * b2, a2y = tHat2.y * b2;
      c00 += a1x * a1x + a1y * a1y;
      c01 += a1x * a2x + a1y * a2y;
      c11 += a2x * a2x + a2y * a2y;
      const base = ptCubicBezier(t, A, A, D, D);
      const rx = pts[p].x - base.x, ry = pts[p].y - base.y;
      x0 += a1x * rx + a1y * ry;
      x1 += a2x * rx + a2y * ry;
    }
    const det = c00 * c11 - c01 * c01;
    if (Math.abs(det) < 1e-9) return null;
    return [(x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det];
  };

  let alphas = solveAlpha(uParam);
  if (!alphas || alphas[0] <= 0.1 * chord || alphas[1] <= 0.1 * chord || alphas[0] > maxA1 || alphas[1] > maxA2) {
    return null;
  }

  let c1: Pt = { x: A.x + alphas[0] * tHat1.x, y: A.y + alphas[0] * tHat1.y };
  let c2: Pt = { x: D.x + alphas[1] * tHat2.x, y: D.y + alphas[1] * tHat2.y };

  // Two Newton-Raphson parameter refinement passes for tightest Hausdorff alignment
  for (let iter = 0; iter < 2; iter++) {
    for (let p = 1; p < N - 1; p++) {
      const t = uParam[p];
      const q = ptCubicBezier(t, A, c1, c2, D);
      const q1 = cubicPrimeAt(t, A, c1, c2, D);
      const q2 = cubicPrime2At(t, A, c1, c2, D);
      const dx = q.x - pts[p].x, dy = q.y - pts[p].y;
      const num = dx * q1.x + dy * q1.y;
      const den = q1.x * q1.x + q1.y * q1.y + dx * q2.x + dy * q2.y;
      if (Math.abs(den) > 1e-9) {
        uParam[p] = Math.max(0, Math.min(1, t - num / den));
      }
    }
    const nextAlphas = solveAlpha(uParam);
    if (
      nextAlphas &&
      nextAlphas[0] >= 0.1 * chord &&
      nextAlphas[1] >= 0.1 * chord &&
      nextAlphas[0] <= maxA1 &&
      nextAlphas[1] <= maxA2
    ) {
      alphas = nextAlphas;
      c1 = { x: A.x + alphas[0] * tHat1.x, y: A.y + alphas[0] * tHat1.y };
      c2 = { x: D.x + alphas[1] * tHat2.x, y: D.y + alphas[1] * tHat2.y };
    }
  }

  // Evaluate worst-case geometric distance across candidate cubic B(t)
  const dense: Pt[] = [];
  const curveSamples = 24;
  for (let q = 0; q <= curveSamples; q++) {
    dense.push(ptCubicBezier(q / curveSamples, A, c1, c2, D));
  }

  let totalErr = 0;
  for (let p = 1; p < N - 1; p++) {
    const sp = pts[p];
    let bestSq = Infinity;
    for (let q = 0; q < dense.length - 1; q++) {
      const sx = dense[q + 1].x - dense[q].x;
      const sy = dense[q + 1].y - dense[q].y;
      const sl2 = sx * sx + sy * sy || 1;
      const tProj = ((sp.x - dense[q].x) * sx + (sp.y - dense[q].y) * sy) / sl2;
      const ptSq = tProj >= -0.15 && tProj <= 1.15
        ? distPtToLineSq(sp, dense[q], dense[q + 1])
        : Math.min((sp.x - dense[q].x) ** 2 + (sp.y - dense[q].y) ** 2, (sp.x - dense[q + 1].x) ** 2 + (sp.y - dense[q + 1].y) ** 2);
      if (ptSq < bestSq) bestSq = ptSq;
    }
    const err = Math.sqrt(bestSq);
    if (err > opttolerance) return null;
    totalErr += err;
  }

  return { c1, c2, pen: totalErr };
}

function buildContourFromNodes(nodes: SmoothNode[], hole: boolean, opts: PotraceOptions): Contour {
  const m = nodes.length;
  const segs: Seg[] = [];

  const emitGapLine = (from: Pt, to: Pt) => {
    if (Math.hypot(to.x - from.x, to.y - from.y) > 0.25) {
      segs.push({ t: 'L', p: { ...to } });
      return to;
    }
    return from;
  };

  if (!opts.opticurve || m < 4) {
    const firstCorner = nodes.findIndex(n => n.isCorner);
    const startIdx = firstCorner >= 0 ? firstCorner : 0;
    const start = nodes[startIdx].isCorner ? { ...nodes[startIdx].v } : { ...nodes[startIdx].pStart };
    let curPt = start;

    for (let k = 0; k < m; k++) {
      const i = (startIdx + k) % m;
      const nd = nodes[i];
      if (nd.isCorner) {
        if (k > 0) curPt = emitGapLine(curPt, nd.v);
      } else {
        curPt = emitGapLine(curPt, nd.pStart);
        segs.push({
          t: 'C',
          c1: { ...nd.c1 },
          c2: { ...nd.c2 },
          p: { ...nd.pEnd }
        });
        curPt = nd.pEnd;
      }
    }
    if (segs.length > 0 && Math.hypot(start.x - curPt.x, start.y - curPt.y) > 0.25) {
      segs.push({ t: 'L', p: { ...start } });
    } else if (segs.length > 0) {
      segs[segs.length - 1].p = { ...start };
    }
    return collapseCollinearLines({ closed: true, start, segs, hole });
  }

  const cornerIdx: number[] = [];
  for (let i = 0; i < m; i++) if (nodes[i].isCorner) cornerIdx.push(i);

  const emitSmoothRun = (indices: number[], fromPt: Pt): Pt => {
    const len = indices.length;
    if (len === 0) return fromPt;
    let curPt = emitGapLine(fromPt, nodes[indices[0]].pStart);

    if (len === 1) {
      const nd = nodes[indices[0]];
      segs.push({ t: 'C', c1: { ...nd.c1 }, c2: { ...nd.c2 }, p: { ...nd.pEnd } });
      return nd.pEnd;
    }

    const minSegs = new Int32Array(len + 1).fill(1e9);
    const minPen = new Float64Array(len + 1).fill(1e9);
    const prevIdx = new Int32Array(len + 1).fill(-1);
    const edgeCand = new Array<OptiCand | null>(len + 1).fill(null);

    minSegs[0] = 0;
    minPen[0] = 0;

    for (let a = 0; a < len; a++) {
      if (minSegs[a] + 1 < minSegs[a + 1] || (minSegs[a] + 1 === minSegs[a + 1] && minPen[a] < minPen[a + 1])) {
        minSegs[a + 1] = minSegs[a] + 1;
        minPen[a + 1] = minPen[a];
        prevIdx[a + 1] = a;
        edgeCand[a + 1] = null;
      }
      const maxEnd = Math.min(len - 1, a + 10);
      let failStreak = 0;
      for (let b = a + 1; b <= maxEnd; b++) {
        const cand = optiPenalty(nodes, indices[a], indices[b], opts.opttolerance);
        if (!cand) {
          failStreak++;
          if (failStreak >= 2) break;
          continue;
        }
        failStreak = 0;
        const sc = minSegs[a] + 1;
        const pc = minPen[a] + cand.pen;
        if (sc < minSegs[b + 1] || (sc === minSegs[b + 1] && pc < minPen[b + 1])) {
          minSegs[b + 1] = sc;
          minPen[b + 1] = pc;
          prevIdx[b + 1] = a;
          edgeCand[b + 1] = cand;
        }
      }
    }

    const steps: { a: number; b: number; cand: OptiCand | null }[] = [];
    let cur = len;
    while (cur > 0) {
      const p = prevIdx[cur];
      steps.push({ a: p, b: cur - 1, cand: edgeCand[cur] });
      cur = p;
    }
    steps.reverse();
    for (const st of steps) {
      if (st.cand) {
        const endPt = nodes[indices[st.b]].pEnd;
        segs.push({
          t: 'C',
          c1: { ...st.cand.c1 },
          c2: { ...st.cand.c2 },
          p: { ...endPt }
        });
        curPt = endPt;
      } else {
        const nd = nodes[indices[st.a]];
        segs.push({
          t: 'C',
          c1: { ...nd.c1 },
          c2: { ...nd.c2 },
          p: { ...nd.pEnd }
        });
        curPt = nd.pEnd;
      }
    }
    return curPt;
  };

  if (cornerIdx.length === 0) {
    // Prefer starting immediately after a straight-edge gap if any, otherwise at top-most point
    let bestStart = -1;
    for (let i = 0; i < m; i++) {
      const prevNd = nodes[(i - 1 + m) % m];
      const curNd = nodes[i];
      if (Math.hypot(curNd.pStart.x - prevNd.pEnd.x, curNd.pStart.y - prevNd.pEnd.y) > 0.25) {
        bestStart = i;
        break;
      }
    }
    if (bestStart === -1) {
      bestStart = 0;
      for (let i = 1; i < m; i++) {
        if (nodes[i].pStart.y < nodes[bestStart].pStart.y) bestStart = i;
      }
    }

    const start = { ...nodes[bestStart].pStart };
    let curPt = start;
    let smoothRun: number[] = [];

    for (let k = 0; k < m; k++) {
      const idx = (bestStart + k) % m;
      if (smoothRun.length > 0) {
        const prevNd = nodes[smoothRun[smoothRun.length - 1]];
        const curNd = nodes[idx];
        if (Math.hypot(curNd.pStart.x - prevNd.pEnd.x, curNd.pStart.y - prevNd.pEnd.y) > 0.25) {
          curPt = emitSmoothRun(smoothRun, curPt);
          smoothRun = [];
        }
      }
      smoothRun.push(idx);
    }
    if (smoothRun.length > 0) {
      curPt = emitSmoothRun(smoothRun, curPt);
    }
    if (segs.length > 0 && Math.hypot(start.x - curPt.x, start.y - curPt.y) > 0.25) {
      segs.push({ t: 'L', p: { ...start } });
    } else if (segs.length > 0) {
      segs[segs.length - 1].p = { ...start };
    }
    return collapseCollinearLines({ closed: true, start, segs, hole });
  }

  // Start directly at the first sharp corner vertex
  const firstCorner = cornerIdx[0];
  const start = { ...nodes[firstCorner].v };
  let curPt = start;
  let smoothRun: number[] = [];

  for (let k = 1; k <= m; k++) {
    const idx = (firstCorner + k) % m;
    const nd = nodes[idx];
    if (nd.isCorner) {
      if (smoothRun.length > 0) {
        curPt = emitSmoothRun(smoothRun, curPt);
        smoothRun = [];
      }
      curPt = emitGapLine(curPt, nd.v);
    } else {
      if (smoothRun.length > 0) {
        const prevNd = nodes[smoothRun[smoothRun.length - 1]];
        if (Math.hypot(nd.pStart.x - prevNd.pEnd.x, nd.pStart.y - prevNd.pEnd.y) > 0.25) {
          curPt = emitSmoothRun(smoothRun, curPt);
          smoothRun = [];
        }
      }
      smoothRun.push(idx);
    }
  }
  if (segs.length > 0 && Math.hypot(start.x - curPt.x, start.y - curPt.y) > 0.25) {
    segs.push({ t: 'L', p: { ...start } });
  } else if (segs.length > 0) {
    segs[segs.length - 1].p = { ...start };
  }

  return collapseCollinearLines({ closed: true, start, segs, hole });
}

function collapseCollinearLines(contour: Contour): Contour {
  const { start, segs, hole } = contour;
  const simplified: Seg[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const prevSeg = simplified[simplified.length - 1];
    if (s.t === 'L' && prevSeg?.t === 'L') {
      const a = simplified.length >= 2 ? simplified[simplified.length - 2].p : start;
      const dx1 = prevSeg.p.x - a.x, dy1 = prevSeg.p.y - a.y;
      const dx2 = s.p.x - prevSeg.p.x, dy2 = s.p.y - prevSeg.p.y;
      const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
      if (l1 < 1e-4 || l2 < 1e-4 || (Math.abs(dx1 * dy2 - dy1 * dx2) <= 1e-4 * l1 * l2 && dx1 * dx2 + dy1 * dy2 >= 0)) {
        prevSeg.p = { ...s.p };
        continue;
      }
    }
    simplified.push(s);
  }
  if (simplified.length >= 3 && simplified[0].t === 'L' && simplified[simplified.length - 1].t === 'L') {
    const a = simplified[simplified.length - 2].p;
    const b = simplified[simplified.length - 1].p;
    const c = simplified[0].p;
    const dx1 = b.x - a.x, dy1 = b.y - a.y;
    const dx2 = c.x - b.x, dy2 = c.y - b.y;
    const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
    if (l1 > 1e-4 && l2 > 1e-4 && Math.abs(dx1 * dy2 - dy1 * dx2) <= 1e-4 * l1 * l2 && dx1 * dx2 + dy1 * dy2 >= 0) {
      const nextStart = { ...c };
      simplified.shift();
      simplified[simplified.length - 1].p = { ...nextStart };
      return { closed: true, start: nextStart, segs: simplified, hole };
    }
  }
  return { closed: true, start, segs: simplified, hole };
}

/** Measures RMS reconstruction deviation between fitted contour and optimal polygon vertices. */
function evaluateContourVertRms(contour: Contour, verts: Pt[]): number {
  if (verts.length < 3 || contour.segs.length === 0) return 0;
  const poly: Pt[] = [];
  let cur = contour.start;
  poly.push(cur);
  for (const s of contour.segs) {
    if (s.t === 'L') {
      poly.push(s.p);
    } else if (s.t === 'C') {
      for (let q = 1; q <= 10; q++) {
        poly.push(ptCubicBezier(q / 10, cur, s.c1, s.c2, s.p));
      }
    }
    cur = s.p;
  }

  let err2 = 0;
  let cnt = 0;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i], b = verts[(i + 1) % verts.length];
    const probe = { x: 0.5 * (a.x + b.x), y: 0.5 * (a.y + b.y) };
    let bestSq = Infinity;
    for (let k = 0; k < poly.length - 1; k++) {
      const d2 = distPtToLineSq(probe, poly[k], poly[k + 1]);
      const sx = poly[k + 1].x - poly[k].x, sy = poly[k + 1].y - poly[k].y;
      const sl2 = sx * sx + sy * sy || 1;
      const t = ((probe.x - poly[k].x) * sx + (probe.y - poly[k].y) * sy) / sl2;
      const q2 = t >= 0 && t <= 1
        ? d2
        : Math.min((probe.x - poly[k].x) ** 2 + (probe.y - poly[k].y) ** 2, (probe.x - poly[k + 1].x) ** 2 + (probe.y - poly[k + 1].y) ** 2);
      if (q2 < bestSq) bestSq = q2;
    }
    err2 += bestSq;
    cnt++;
  }
  return cnt > 0 ? Math.sqrt(err2 / cnt) : 0;
}

/**
 * Full Adobe Image Trace / Potrace vectorisation pass on a binary Mask.
 * Returns sub-pixel adjusted vertex polylines + optimal 2-parameter Opticurve Bézier contours.
 */
export function tracePotraceContours(
  mask: Mask,
  w: number,
  h: number,
  options?: Partial<PotraceOptions>
): PotraceLoopResult[] {
  const weights: TrainedPotraceWeights = {
    ...TRAINED_POTRACE_WEIGHTS,
    ...options?.weights
  };
  const S = Math.max(1, options?.scale ?? 1);
  const opts: PotraceOptions = {
    turdsize: options?.turdsize ?? 2,
    alphamax: options?.alphamax ?? 1.0,
    opttolerance: (options?.opttolerance ?? 0.32) * weights.optTolScale,
    opticurve: options?.opticurve ?? true,
    weights
  };

  // `mask` may be an S-times up-sampled lattice; turdsize is given in real (1x) px².
  const rawPaths = traceLatticePaths(mask, w, h, opts.turdsize * S * S);
  const results: PotraceLoopResult[] = [];

  for (const path of rawPaths) {
    const hole = path.area < 0;
    const sums = buildSums(path.pts);
    const lon = calcLon(path.pts);
    const po = bestPolygon(path.pts, sums, lon);
    if (po.length < 3) continue;

    const latticeVerts = adjustVertices(path.pts, sums, po);
    // Back to real-pixel units: every later stage keeps its tuned px thresholds.
    const rawVerts = S === 1 ? latticeVerts : latticeVerts.map(p => ({ x: p.x / S, y: p.y / S }));
    const verts = simplifyStraightVerts(consolidateChamferCorners(rawVerts, weights), weights.simplifyDev);
    const nodes = smoothNodes(verts, opts.alphamax, weights);
    let contour = buildContourFromNodes(nodes, hole, opts);

    // Perceptual quality check: tighten Opticurve tolerance once if RMS deviation exceeds limit
    if (opts.opticurve && opts.opttolerance > 0.14) {
      const rms = evaluateContourVertRms(contour, verts);
      if (rms > weights.rmsRefitLimit) {
        contour = buildContourFromNodes(nodes, hole, {
          ...opts,
          opttolerance: Math.max(0.1, opts.opttolerance * 0.58)
        });
      }
    }

    results.push({
      pts: verts,
      area: path.area / (S * S),
      contour
    });
  }

  return results;
}
