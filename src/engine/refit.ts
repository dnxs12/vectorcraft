// Tolerance-guaranteed contour refitter used by "Perfect into Logo".
//
// Input : an accurate dense closed outline (≈1 px spacing) of the ink boundary.
// Output: a minimal chain of straight lines + cubic Béziers whose deviation from the input is
//         bounded by `eps`, with
//          - hand-tremor removed (lines stay straight, curves stay fair),
//          - sharp corners detected by two-sided line fits and restored to their exact apex
//            (undoes blur / anti-aliasing corner rounding),
//          - straight walls peeled off curved spans (pill / D / shield shapes) with G1 joins,
//          - tangents snapped to exact horizontal / vertical at curve extrema.

import type { Contour, Pt, Seg } from './types';

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface LineFit { c: Pt; d: Pt; max: number; rms: number }

/** Total-least-squares line through pts[a..b] (inclusive, non-cyclic array). d is oriented a→b. */
function fitLine(pts: Pt[], a: number, b: number): LineFit {
  const n = b - a + 1;
  let mx = 0, my = 0;
  for (let i = a; i <= b; i++) { mx += pts[i].x; my += pts[i].y; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = a; i <= b; i++) {
    const dx = pts[i].x - mx, dy = pts[i].y - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let dxv = Math.cos(th), dyv = Math.sin(th);
  if (dxv * (pts[b].x - pts[a].x) + dyv * (pts[b].y - pts[a].y) < 0) { dxv = -dxv; dyv = -dyv; }
  let max = 0, sq = 0;
  for (let i = a; i <= b; i++) {
    const e = Math.abs((pts[i].x - mx) * dyv - (pts[i].y - my) * dxv);
    if (e > max) max = e;
    sq += e * e;
  }
  return { c: { x: mx, y: my }, d: { x: dxv, y: dyv }, max, rms: Math.sqrt(sq / n) };
}

function intersectLines(l1: LineFit, l2: LineFit): Pt | null {
  const den = l1.d.x * l2.d.y - l1.d.y * l2.d.x;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((l2.c.x - l1.c.x) * l2.d.y - (l2.c.y - l1.c.y) * l2.d.x) / den;
  return { x: l1.c.x + t * l1.d.x, y: l1.c.y + t * l1.d.y };
}

// ─── Corner detection ────────────────────────────────────────────

interface Corner { idx: number; apex: Pt }

function detectCorners(P: Pt[], eps: number, cornerSensitivity = 58): Corner[] {
  const n = P.length;
  const w = clamp(Math.round(5 + 2.2 * eps), 7, 16);
  const gaps = [3, 6, 10, 15];
  const resTol = 0.28 * eps + 0.38;
  const minTurnDeg = clamp(50 - (cornerSensitivity / 100) * 28, 22, 52);
  const minTurn = (minTurnDeg * Math.PI) / 180;
  const rhoMax = Math.max(2.6, eps + 1.5);
  if (n < 2 * (gaps[0] + w) + 8) return [];

  const at = (i: number) => P[((i % n) + n) % n];
  // Unrolled window helper (cyclic): copy points into a small array
  const win = (from: number, len: number): Pt[] => Array.from({ length: len }, (_, k) => at(from + k));

  const bestApex: (Pt | null)[] = new Array(n).fill(null);
  const bestRho = new Float32Array(n).fill(Infinity);
  const flagged = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    for (const g of gaps) {
      if (2 * (g + w) >= n) break;
      const L = win(i - g - w, w + 1);
      const fl = fitLine(L, 0, w);
      if (fl.max > resTol) continue;
      const R = win(i + g, w + 1);
      const fr = fitLine(R, 0, w);
      if (fr.max > resTol) continue;
      const cos = clamp(fl.d.x * fr.d.x + fl.d.y * fr.d.y, -1, 1);
      const turn = Math.acos(cos);
      if (turn < minTurn) continue;
      const apex = intersectLines(fl, fr);
      if (!apex) continue;
      // apex must be close to the data (a real corner, possibly blunted) and ahead of both windows
      let dmin = Infinity;
      for (let k = -(g + 2); k <= g + 2; k++) {
        const q = at(i + k);
        const d = Math.hypot(q.x - apex.x, q.y - apex.y);
        if (d < dmin) dmin = d;
      }
      const sec = 1 / Math.cos(turn / 2) - 1;
      if (sec < 1e-6) continue;
      const rho = dmin / sec; // equivalent fillet radius of the rounding
      if (rho > rhoMax) continue;
      if (dmin > 3 * eps + 6) continue;
      // forward test: apex lies beyond the left window end and before the right window start
      const fwdL = (apex.x - L[w].x) * fl.d.x + (apex.y - L[w].y) * fl.d.y;
      const fwdR = (R[0].x - apex.x) * fr.d.x + (R[0].y - apex.y) * fr.d.y;
      if (fwdL < -1.5 || fwdR < -1.5) continue;
      flagged[i] = 1;
      if (rho < bestRho[i]) { bestRho[i] = rho; bestApex[i] = apex; }
    }
  }

  // Also detect sharp acute tips / curved cusps (e.g. crescent/swoosh tips) when no straight-flank corner was flagged nearby
  const wCusp = 5;
  const cuspTurn = (98 * Math.PI) / 180;
  for (let i = 0; i < n; i++) {
    let nearFlagged = false;
    for (let k = -14; k <= 14; k++) {
      if (flagged[((i + k) % n + n) % n]) { nearFlagged = true; break; }
    }
    if (nearFlagged) continue;
    const L = win(i - 2 - wCusp, wCusp + 1);
    const R = win(i + 2, wCusp + 1);
    const fl = fitLine(L, 0, wCusp);
    const fr = fitLine(R, 0, wCusp);
    if (fl.max > resTol * 1.35 || fr.max > resTol * 1.35) continue;
    const cos = clamp(fl.d.x * fr.d.x + fl.d.y * fr.d.y, -1, 1);
    const turn = Math.acos(cos);
    if (turn < cuspTurn) continue;
    const mid = { x: 0.5 * (L[0].x + R[wCusp].x), y: 0.5 * (L[0].y + R[wCusp].y) };
    let bestK = i, maxD = -1;
    for (let k = -2; k <= 2; k++) {
      const q = at(i + k);
      const d = Math.hypot(q.x - mid.x, q.y - mid.y);
      if (d > maxD) { maxD = d; bestK = ((i + k) % n + n) % n; }
    }
    const tip = at(bestK);
    flagged[bestK] = 1;
    const rho = (fl.rms + fr.rms) * 0.5;
    if (rho < bestRho[bestK]) { bestRho[bestK] = rho; bestApex[bestK] = { ...tip }; }
  }

  // group flagged runs (cyclic), keep the most corner-like index per run
  const corners: Corner[] = [];
  let start = -1;
  for (let i = 0; i < n; i++) if (!flagged[i]) { start = i; break; }
  if (start === -1) return []; // everything flagged: degenerate
  let runBest = -1;
  const flushRun = () => {
    if (runBest < 0) return;
    const apex = bestApex[runBest]!;
    // snap index to the data point nearest the apex around the run's best index
    let bi = runBest, bd = Infinity;
    for (let k = -8; k <= 8; k++) {
      const q = at(runBest + k);
      const d = Math.hypot(q.x - apex.x, q.y - apex.y);
      if (d < bd) { bd = d; bi = ((runBest + k) % n + n) % n; }
    }
    corners.push({ idx: bi, apex });
    runBest = -1;
  };
  for (let s = 1; s <= n; s++) {
    const i = (start + s) % n;
    if (flagged[i]) {
      if (runBest < 0 || bestRho[i] < bestRho[runBest]) runBest = i;
    } else flushRun();
  }
  flushRun();

  // enforce minimum separation between corners
  corners.sort((a, b) => a.idx - b.idx);
  const minSep = Math.max(5, Math.round(eps * 2 + 3));
  const out: Corner[] = [];
  for (const c of corners) {
    const last = out[out.length - 1];
    if (last && c.idx - last.idx < minSep) continue;
    out.push(c);
  }
  if (out.length > 1 && n - out[out.length - 1].idx + out[0].idx < minSep) out.pop();
  return out;
}

// ─── Span fitting ────────────────────────────────────────────────

const bez = (t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt => {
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

function dirOf(a: Pt, b: Pt): Pt {
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
}

/** Local tangent at index k using a line fit over ±m samples (oriented along traversal). */
function tangentAt(pts: Pt[], k: number, m: number): Pt {
  const a = Math.max(0, k - m), b = Math.min(pts.length - 1, k + m);
  if (b - a < 1) return dirOf(pts[Math.max(0, k - 1)], pts[Math.min(pts.length - 1, k + 1)]);
  return fitLine(pts, a, b).d;
}

function snapAxis(t: Pt, tolDeg = 4): Pt {
  const s = Math.sin((tolDeg * Math.PI) / 180);
  if (Math.abs(t.y) <= s) return { x: Math.sign(t.x) || 1, y: 0 };
  if (Math.abs(t.x) <= s) return { x: 0, y: Math.sign(t.y) || 1 };
  return t;
}

interface CubicFit { c1: Pt; c2: Pt; err: number; worst: number }

function fitCubic(pts: Pt[], t0: Pt, t1: Pt): CubicFit {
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
      c00 += A1x * A1x + A1y * A1y; c01 += A1x * A2x + A1y * A2y; c11 += A2x * A2x + A2y * A2y;
      const base = bez(t, p0, p0, p3, p3);
      const rx = pts[i].x - base.x, ry = pts[i].y - base.y;
      x0 += A1x * rx + A1y * ry; x1 += A2x * rx + A2y * ry;
    }
    const det = c00 * c11 - c01 * c01;
    if (Math.abs(det) > 1e-9) {
      const n1 = (x0 * c11 - x1 * c01) / det, n2 = (c00 * x1 - c01 * x0) / det;
      if (n1 > 0.02 * chord && n2 > 0.02 * chord && n1 < 2.2 * chord && n2 < 2.2 * chord) { a1 = n1; a2 = n2; return; }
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
      const q = bez(t, p0, c1, c2, p3), d1 = bezD1(t, p0, c1, c2, p3), d2 = bezD2(t, p0, c1, c2, p3);
      const dx = q.x - pts[i].x, dy = q.y - pts[i].y;
      const den = d1.x * d1.x + d1.y * d1.y + dx * d2.x + dy * d2.y;
      if (Math.abs(den) > 1e-9) u[i] = clamp(t - (dx * d1.x + dy * d1.y) / den, 0, 1);
    }
    solve();
  }
  const [c1, c2] = ctrl();
  let err = 0, worst = 1;
  for (let i = 1; i < N - 1; i++) {
    const q = bez(u[i], p0, c1, c2, p3);
    const d = Math.hypot(q.x - pts[i].x, q.y - pts[i].y);
    if (d > err) { err = d; worst = i; }
  }
  return { c1, c2, err, worst };
}

/** Longest prefix of pts that stays within `tol` of a single line (returns last index). */
function straightPrefix(pts: Pt[], tol: number, minLen: number): number {
  const N = pts.length;
  if (N < minLen + 2) return 0;
  // exponential then linear search on prefix length
  let good = 0;
  let k = Math.max(3, Math.floor(minLen));
  while (k < N) {
    const f = fitLine(pts, 0, k);
    if (f.max > tol) break;
    good = k;
    k += Math.max(1, Math.floor(k * 0.12));
  }
  // refine upward by single steps after last good
  for (let j = good + 1; j < Math.min(N, good + Math.max(2, Math.floor(good * 0.12)) + 1); j++) {
    if (fitLine(pts, 0, j).max <= tol) good = j; else break;
  }
  return good >= minLen ? good : 0;
}

function fitSpan(
  pts: Pt[],
  t0: Pt,
  t1: Pt,
  eps: number,
  out: Seg[],
  depth = 0,
  canPeelStart = true,
  canPeelEnd = true
): void {
  const N = pts.length;
  const p0 = pts[0], pN = pts[N - 1];
  if (N <= 2) { out.push({ t: 'L', p: { ...pN } }); return; }

  // 1. whole span straight?
  let lineMax = 0;
  let signedSum = 0;
  let absSum = 0;
  const dx = pN.x - p0.x, dy = pN.y - p0.y;
  const L = Math.hypot(dx, dy) || 1;
  for (let i = 1; i < N - 1; i++) {
    const s = ((pts[i].x - p0.x) * dy - (pts[i].y - p0.y) * dx) / L;
    const e = Math.abs(s);
    if (e > lineMax) lineMax = e;
    signedSum += s;
    absSum += e;
  }
  const isOneSidedArch = L > 20 && absSum > 1e-3 && Math.abs(signedSum) / absSum > 0.78;
  const straightLim = depth === 0 ? (isOneSidedArch ? 0.48 * eps : 0.85 * eps) : 0.42 * eps;
  if (lineMax <= straightLim) { out.push({ t: 'L', p: { ...pN } }); return; }

  // Evaluate single cubic fit early so we don't peel fake chord facets off a clean curve
  const fit = fitCubic(pts, t0, t1);

  // 2. peel at most ONE true straight wall from start and/or end (keeps G1 joins to the curved remainder)
  const minWall = Math.max(12, Math.round(7 * eps));
  if (depth <= 1 && N > minWall * 1.6) {
    const wallTol = 0.34 * eps;
    if (canPeelStart) {
      const pre = straightPrefix(pts, wallTol, minWall);
      const isLongFlatWall = pre >= Math.max(18, N * 0.34) && fitLine(pts, 0, pre).max <= 0.24 * eps;
      if (pre > 0 && pre < N - 4 && (fit.err > 0.78 * eps || isLongFlatWall)) {
        const f = fitLine(pts, 0, pre);
        const end = pts[pre];
        const s = (end.x - f.c.x) * f.d.x + (end.y - f.c.y) * f.d.y;
        const brk = { x: f.c.x + f.d.x * s, y: f.c.y + f.d.y * s };
        const rest = pts.slice(pre);
        rest[0] = brk;
        out.push({ t: 'L', p: brk });
        fitSpan(rest, dirOf(p0, brk), t1, eps, out, depth + 1, false, canPeelEnd);
        return;
      }
    }
    if (canPeelEnd) {
      const rev = pts.slice().reverse();
      const suf = straightPrefix(rev, wallTol, minWall);
      const isLongFlatWall = suf >= Math.max(18, N * 0.34) && fitLine(rev, 0, suf).max <= 0.24 * eps;
      if (suf > 0 && suf < N - 4 && (fit.err > 0.78 * eps || isLongFlatWall)) {
        const f = fitLine(rev, 0, suf);
        const endR = rev[suf];
        const s = (endR.x - f.c.x) * f.d.x + (endR.y - f.c.y) * f.d.y;
        const brk = { x: f.c.x + f.d.x * s, y: f.c.y + f.d.y * s };
        const head = pts.slice(0, N - suf);
        head[head.length - 1] = brk;
        fitSpan(head, t0, dirOf(brk, pN), eps, out, depth + 1, false, false);
        out.push({ t: 'L', p: { ...pN } });
        return;
      }
    }
  }

  // 3. single cubic within tolerance?
  if (fit.err <= eps || N <= 5 || depth >= 12) {
    out.push({ t: 'C', c1: fit.c1, c2: fit.c2, p: { ...pN } });
    return;
  }

  // 4. split at worst point with a shared (axis-snapped) tangent
  let k = clamp(fit.worst, 3, N - 4);
  if (Math.abs(k - (N - 1) / 2) > N * 0.3) k = Math.round((N - 1) / 2);
  const m = Math.max(3, Math.min(10, Math.floor(N / 8)));
  const tk = snapAxis(tangentAt(pts, k, m), 3.5);
  fitSpan(pts.slice(0, k + 1), t0, tk, eps, out, depth + 1, false, false);
  fitSpan(pts.slice(k), tk, t1, eps, out, depth + 1, false, false);
}

// ─── Public entry point ──────────────────────────────────────────

function signedArea(P: Pt[]): number {
  let a = 0;
  for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p.x * q.y - q.x * p.y; }
  return a / 2;
}

/** Re-fits a dense closed outline into lines + cubics with deviation bounded by ~eps. */
export function refitClosed(P: Pt[], eps: number, cornerSensitivity = 58): Contour {
  const n = P.length;
  if (n < 6) return { closed: true, start: P[0] ?? { x: 0, y: 0 }, segs: P.slice(1).map(p => ({ t: 'L', p }) as Seg) };

  const corners = detectCorners(P, eps, cornerSensitivity);
  const tanM = clamp(Math.round(3 + eps * 1.5), 4, 10);

  let start: Pt;
  const segs: Seg[] = [];
  const cornerSegEnd: number[] = []; // index into segs of the seg that ENDS at each corner (in order)
  let cornerPts: Pt[] = [];

  const cyc = (from: number, to: number): Pt[] => {
    const arr: Pt[] = [];
    const len = ((to - from) % n + n) % n;
    for (let k = 0; k <= len; k++) arr.push(P[(from + k) % n]);
    return arr;
  };

  if (corners.length >= 1) {
    const cs = corners.length === 1 ? [corners[0]] : corners;
    start = { ...cs[0].apex };
    for (let c = 0; c < cs.length; c++) {
      const a = cs[c], b = cs[(c + 1) % cs.length];
      const span = cs.length === 1 ? cyc(a.idx, a.idx + n - 1).concat([P[a.idx]]) : cyc(a.idx, b.idx);
      span[0] = c === 0 ? start : { ...a.apex };
      span[span.length - 1] = c === cs.length - 1 ? start : { ...b.apex };
      // data tangents taken from the span interior (skips the rounded corner zone)
      const skip = Math.min(Math.floor(span.length / 4), 3);
      const m = Math.max(3, Math.min(tanM, Math.floor(span.length / 4)));
      const t0 = tangentAt(span, Math.min(span.length - 2, skip + m), m);
      const t1 = tangentAt(span, Math.max(1, span.length - 1 - skip - m), m);
      fitSpan(span, t0, t1, eps, segs);
      cornerSegEnd.push(segs.length - 1);
      cornerPts.push(span[span.length - 1]);
    }
  } else {
    // smooth closed outline: split at the four axis extrema so tangents are exactly H / V
    let iTop = 0, iBot = 0, iL = 0, iR = 0;
    for (let i = 1; i < n; i++) {
      if (P[i].y < P[iTop].y) iTop = i;
      if (P[i].y > P[iBot].y) iBot = i;
      if (P[i].x < P[iL].x) iL = i;
      if (P[i].x > P[iR].x) iR = i;
    }
    const orient = signedArea(P) >= 0 ? 1 : -1;
    const ext = [iTop, iR, iBot, iL].sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const e of ext) if (!uniq.length || (e - uniq[uniq.length - 1]) > Math.max(6, n * 0.03)) uniq.push(e);
    if (uniq.length > 1 && uniq[0] + n - uniq[uniq.length - 1] <= Math.max(6, n * 0.03)) uniq.pop();
    const tang = (i: number): Pt => snapAxis(tangentAt(Array.from({ length: 2 * tanM + 1 }, (_, k) => P[((i - tanM + k) % n + n) % n]), tanM, tanM), 5);
    void orient;
    start = { ...P[uniq[0]] };
    for (let c = 0; c < uniq.length; c++) {
      const a = uniq[c], b = uniq[(c + 1) % uniq.length];
      const span = uniq.length === 1 ? cyc(a, a + n - 1).concat([P[a]]) : cyc(a, b);
      fitSpan(span, tang(a), tang(b), eps, segs);
    }
    return { closed: true, start, segs: finalize(enforceSmoothG1(segs, [], start), start) };
  }

  // sharpen corners where adjacent segments are lines / have straight tangents
  sharpen(segs, cornerSegEnd, start);
  enforceSmoothG1(segs, cornerSegEnd, start);
  return { closed: true, start, segs: finalize(segs, start) };
}

/**
 * Enforces gentle G1 tangent continuity at non-corner cubic-to-cubic junctions
 * whose tangents already agree within 14°, preserving original handle lengths.
 */
function enforceSmoothG1(segs: Seg[], cornerEnds: number[], start: Pt): Seg[] {
  const m = segs.length;
  if (m < 2) return segs;
  const cornerSet = new Set<number>();
  for (const ei of cornerEnds) cornerSet.add(((ei % m) + m) % m);
  const cosMax = Math.cos((14 * Math.PI) / 180);

  for (let ei = 0; ei < m; ei++) {
    if (cornerSet.has(ei)) continue;
    const next = (ei + 1) % m;
    const prevSeg = segs[ei];
    const nextSeg = segs[next];
    if (prevSeg.t !== 'C' || nextSeg.t !== 'C') continue;

    const junction = prevSeg.p;
    const lenIn = dist(prevSeg.c2, junction);
    const lenOut = dist(junction, nextSeg.c1);
    if (lenIn < 0.25 || lenOut < 0.25) continue;

    const tin = dirOf(prevSeg.c2, junction);
    const tout = dirOf(junction, nextSeg.c1);
    const cos = tin.x * tout.x + tin.y * tout.y;
    if (cos < cosMax || cos >= 0.99999) continue;

    const vx = tin.x * lenIn + tout.x * lenOut;
    const vy = tin.y * lenIn + tout.y * lenOut;
    const vLen = Math.hypot(vx, vy);
    if (vLen < 1e-6) continue;
    const ux = vx / vLen;
    const uy = vy / vLen;

    prevSeg.c2 = { x: junction.x - ux * lenIn, y: junction.y - uy * lenIn };
    nextSeg.c1 = { x: junction.x + ux * lenOut, y: junction.y + uy * lenOut };
  }
  void start;
  return segs;
}

/** Moves each corner to the intersection of its adjacent tangent lines when that is close by. */
function sharpen(segs: Seg[], cornerEnds: number[], start: Pt): void {
  const startOf = (idx: number): Pt => (idx === 0 ? start : segs[idx - 1].p);
  const dirOut = (s: Seg, from: Pt): Pt => (s.t === 'C' ? dirOf(from, s.c1) : dirOf(from, s.p));
  const dirIn = (s: Seg, from: Pt): Pt => (s.t === 'C' ? dirOf(s.c2, s.p) : dirOf(from, s.p));
  const m = segs.length;
  for (const ei of cornerEnds) {
    if (ei < 0 || ei >= m) continue;
    const next = (ei + 1) % m;
    const prevSeg = segs[ei], nextSeg = segs[next];
    const corner = prevSeg.p;
    const tin = dirIn(prevSeg, startOf(ei));
    const tout = dirOut(nextSeg, corner);
    const cross = tin.x * tout.y - tin.y * tout.x;
    if (Math.abs(cross) < 0.25) continue; // nearly parallel
    // apex = corner + a*tin = corner + b*tout  (solve a: tin*a - tout*b = 0 would be trivial) — use neighbouring lines
    const aStart = startOf(ei);
    const nextEnd = nextSeg.p;
    const l1: LineFit = { c: aStart, d: tin, max: 0, rms: 0 };
    const l2: LineFit = { c: nextEnd, d: tout, max: 0, rms: 0 };
    // Only trust line-based apex when both neighbours are straight lines
    if (prevSeg.t === 'L' && nextSeg.t === 'L') {
      const apex = intersectLines(l1, l2);
      if (apex && dist(apex, corner) < 8) {
        prevSeg.p = { ...apex };
        if (next === 0) { /* closing: start moves too */ start.x = apex.x; start.y = apex.y; }
      }
    }
  }
}

/** Merge near-collinear consecutive lines (including across the cyclic seam) and seal the closed path. */
function finalize(segs: Seg[], start: Pt): Seg[] {
  const out: Seg[] = [];
  const cosTol = Math.cos((2.2 * Math.PI) / 180);
  let prevPt = start;
  for (const s of segs) {
    const last = out[out.length - 1];
    if (s.t === 'L' && last?.t === 'L') {
      const a = out.length >= 2 ? out[out.length - 2].p : start;
      const d1 = dirOf(a, last.p), d2 = dirOf(last.p, s.p);
      const cos = d1.x * d2.x + d1.y * d2.y;
      if (cos > cosTol) { last.p = { ...s.p }; prevPt = s.p; continue; }
    }
    if (s.t === 'L' && dist(prevPt, s.p) < 0.05) { continue; }
    out.push(s);
    prevPt = s.p;
  }
  if (out.length) out[out.length - 1].p = { ...start };
  if (out.length >= 3 && out[0].t === 'L' && out[out.length - 1].t === 'L') {
    const a = out[out.length - 2].p;
    const b = out[out.length - 1].p;
    const c = out[0].p;
    if (dist(a, b) > 1e-4 && dist(b, c) > 1e-4) {
      const d1 = dirOf(a, b);
      const d2 = dirOf(b, c);
      if (d1.x * d2.x + d1.y * d2.y > cosTol) {
        const first = out.shift()!;
        start.x = first.p.x;
        start.y = first.p.y;
        out[out.length - 1].p = { ...start };
      }
    }
  }
  return out;
}

/**
 * Evaluates 98th-percentile and peak deviation (px) between original dense outline
 * points `orig` and a candidate fitted `Contour` so downstream stages can strictly
 * reject any over-smoothed or collapsed refit.
 */
export function contourMaxDeviation(orig: Pt[], fitted: Contour): { p98: number; max: number } {
  if (orig.length < 3 || fitted.segs.length === 0) return { p98: Infinity, max: Infinity };
  const dense: Pt[] = [fitted.start];
  let cur = fitted.start;
  for (const s of fitted.segs) {
    if (s.t === 'C') {
      const steps = Math.max(8, Math.min(32, Math.ceil((dist(cur, s.c1) + dist(s.c1, s.c2) + dist(s.c2, s.p)) / 3)));
      for (let k = 1; k <= steps; k++) dense.push(bez(k / steps, cur, s.c1, s.c2, s.p));
    } else if (s.t === 'L') {
      const steps = Math.max(1, Math.min(24, Math.ceil(dist(cur, s.p) / 4)));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        dense.push({ x: cur.x + (s.p.x - cur.x) * t, y: cur.y + (s.p.y - cur.y) * t });
      }
    } else {
      dense.push(s.p);
    }
    cur = s.p;
  }

  const step = Math.max(1, Math.floor(orig.length / 180));
  const errs: number[] = [];
  let max = 0;
  for (let i = 0; i < orig.length; i += step) {
    const p = orig[i];
    let bestSq = Infinity;
    for (let j = 0; j < dense.length - 1; j++) {
      const a = dense[j], b = dense[j + 1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 < 1e-9 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
      const d2 = (p.x - (a.x + t * dx)) ** 2 + (p.y - (a.y + t * dy)) ** 2;
      if (d2 < bestSq) bestSq = d2;
    }
    const d = Math.sqrt(bestSq);
    errs.push(d);
    if (d > max) max = d;
  }
  errs.sort((a, b) => a - b);
  return { p98: errs[Math.floor(errs.length * 0.98)] ?? 0, max };
}
