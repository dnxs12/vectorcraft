// Geometric primitive recognition for Logo Mode:
// replaces hand-drawn or raster-stepped circles, ellipses, rectangles and
// polygons with exact mathematical primitives when they fit within tolerance.

import { findCorners, rdpClosed, resample } from './curve';
import type { Contour, Primitive, Pt, Seg } from './types';

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function perimeter(pts: Pt[]): number {
  let p = 0;
  for (let i = 0; i < pts.length; i++) p += dist(pts[i], pts[(i + 1) % pts.length]);
  return p;
}

// ─── Kåsa algebraic circle fit ───────────────────────────────────

function fitCircle(pts: Pt[]): { cx: number; cy: number; r: number; rms: number; maxErr: number } | null {
  const n = pts.length;
  if (n < 6) return null;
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
  const b1 = 0.5 * (suuu + suvv);
  const b2 = 0.5 * (svvv + svuu);
  const uc = (b1 * svv - b2 * suv) / det;
  const vc = (suu * b2 - suv * b1) / det;
  const cx = mx + uc, cy = my + vc;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  if (!Number.isFinite(r) || r < 3) return null;
  let err2 = 0;
  let maxErr = 0;
  for (const p of pts) {
    const d = Math.abs(Math.hypot(p.x - cx, p.y - cy) - r);
    err2 += d * d;
    if (d > maxErr) maxErr = d;
  }
  return { cx, cy, r, rms: Math.sqrt(err2 / n), maxErr };
}

// ─── Moment-based ellipse fit ────────────────────────────────────

function fitEllipse(pts: Pt[], area: number): { cx: number; cy: number; rx: number; ry: number; rot: number; rms: number; maxErr: number } | null {
  const n = pts.length;
  if (n < 12) return null;
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p.x; cy += p.y; }
  cx /= n; cy /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    const dx = p.x - cx, dy = p.y - cy;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  sxx /= n; syy /= n; sxy /= n;
  const rot = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const c = Math.cos(rot), s = Math.sin(rot);
  // Exact sampling-invariant algebraic fit along principal axes: A*u² + B*v² = 1 (A = 1/rx², B = 1/ry²).
  let su4 = 0, su2v2 = 0, sv4 = 0, su2 = 0, sv2 = 0;
  for (const p of pts) {
    const dx = p.x - cx, dy = p.y - cy;
    const u = dx * c + dy * s;
    const v = -dx * s + dy * c;
    const u2 = u * u, v2 = v * v;
    su4 += u2 * u2;
    su2v2 += u2 * v2;
    sv4 += v2 * v2;
    su2 += u2;
    sv2 += v2;
  }
  const det = su4 * sv4 - su2v2 * su2v2;
  if (Math.abs(det) < 1e-6) return null;
  const A = (su2 * sv4 - sv2 * su2v2) / det;
  const B = (su4 * sv2 - su2v2 * su2) / det;
  if (A <= 1e-9 || B <= 1e-9) return null;
  let rx = 1 / Math.sqrt(A), ry = 1 / Math.sqrt(B);
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx < 2 || ry < 2) return null;
  // Tiny area-conservation refinement only when within 3%
  const scale = Math.sqrt(Math.abs(area) / (Math.PI * rx * ry));
  if (Number.isFinite(scale) && scale > 0.96 && scale < 1.04) { rx *= scale; ry *= scale; }
  let err2 = 0;
  let maxErr = 0;
  for (const p of pts) {
    const dx = p.x - cx, dy = p.y - cy;
    const u = (dx * c + dy * s) / rx;
    const v = (-dx * s + dy * c) / ry;
    const q = Math.hypot(u, v);
    const d = Math.abs((q - 1) * Math.sqrt(rx * ry));
    err2 += d * d;
    if (d > maxErr) maxErr = d;
  }
  return { cx, cy, rx, ry, rot: (rot * 180) / Math.PI, rms: Math.sqrt(err2 / n), maxErr };
}

// ─── Polygon regularisation ──────────────────────────────────────

function ptSegDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function polygonRms(pts: Pt[], poly: Pt[]): number {
  let err2 = 0;
  for (const p of pts) {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const d = ptSegDist(p, poly[i], poly[(i + 1) % poly.length]);
      if (d < best) best = d;
    }
    err2 += best * best;
  }
  return Math.sqrt(err2 / pts.length);
}

/**
 * Snaps nearly-horizontal/vertical/45° edges, aligns opposite edges of rectangles
 * (and snaps near-squares to exact squares), snaps near-regular N-gons, snaps
 * alternating-radius 2N-gon stars (compasses, 4/5/6-point stars), and enforces
 * bilateral vertex symmetry on symmetric polygons (shields, chevrons, triangles).
 */
function regularizePolygon(poly: Pt[], strength: number): Pt[] {
  const m = poly.length;
  const out = poly.map(p => ({ ...p }));
  const tolRad = ((1.8 + strength * 2.0) * Math.PI) / 180;

  // 1. Exact rectangle & square regularization (axis-aligned if within ~1.6°, or rotated at exact mean angle).
  if (m === 4) {
    // Check if opposite sides are roughly parallel and adjacent corners are ~90°
    let rightAngled = true;
    const edgeAngles: number[] = [];
    for (let i = 0; i < 4; i++) {
      const a = out[i], b = out[(i + 1) % 4];
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      edgeAngles.push(ang);
      const c = out[(i + 2) % 4];
      const ux = b.x - a.x, uy = b.y - a.y;
      const vx = c.x - b.x, vy = c.y - b.y;
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu < 1e-3 || lv < 1e-3) { rightAngled = false; break; }
      const dotCos = Math.abs((ux * vx + uy * vy) / (lu * lv));
      if (dotCos > Math.sin((8.5 * Math.PI) / 180)) { rightAngled = false; break; }
    }
    if (rightAngled) {
      // Average edge orientation modulo 90°
      let sx = 0, sy = 0;
      for (const a of edgeAngles) {
        const mod4 = a * 4;
        sx += Math.cos(mod4);
        sy += Math.sin(mod4);
      }
      let baseAng = Math.atan2(sy, sx) / 4; // in [-pi/4, pi/4]
      // Snap only near-axis rectangles (<= 1.6 deg) to exact 0/45 deg
      const snapStep = Math.PI / 4;
      const snapped = Math.round(baseAng / snapStep) * snapStep;
      if (Math.abs(baseAng - snapped) <= ((1.6 * Math.PI) / 180)) {
        baseAng = snapped;
      }

      const cos = Math.cos(baseAng), sin = Math.sin(baseAng);
      const us = out.map(p => p.x * cos + p.y * sin).sort((a, b) => a - b);
      const vs = out.map(p => -p.x * sin + p.y * cos).sort((a, b) => a - b);
      let u0 = (us[0] + us[1]) / 2, u1 = (us[2] + us[3]) / 2;
      let v0 = (vs[0] + vs[1]) / 2, v1 = (vs[2] + vs[3]) / 2;
      const rw = u1 - u0, rh = v1 - v0;
      if (Math.abs(rw - rh) / Math.max(rw, rh) < 0.06 * (0.5 + strength * 0.6)) {
        const half = (rw + rh) / 4;
        const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
        u0 = cu - half; u1 = cu + half;
        v0 = cv - half; v1 = cv + half;
      }
      const unrot = (u: number, v: number): Pt => ({ x: u * cos - v * sin, y: u * sin + v * cos });
      const rect: Pt[] = [unrot(u0, v0), unrot(u1, v0), unrot(u1, v1), unrot(u0, v1)];
      if ((signedArea(rect) >= 0) !== (signedArea(out) >= 0)) rect.reverse();
      return rect;
    }
  }

  // 2. Regular N-gon (equal radii + equal angle spacing, e.g. equilateral triangle, diamond, pentagon, hexagon, octagon).
  if (m >= 3 && m <= 8) {
    let cx = 0, cy = 0;
    for (const p of out) { cx += p.x; cy += p.y; }
    cx /= m; cy /= m;
    const radii = out.map(p => Math.hypot(p.x - cx, p.y - cy));
    const meanR = radii.reduce((s, r) => s + r, 0) / m;
    const maxRDev = Math.max(...radii.map(r => Math.abs(r - meanR) / meanR));
    if (maxRDev < 0.1 * (0.55 + strength * 0.65)) {
      const sign = signedArea(out) >= 0 ? 1 : -1;
      const step = (sign * 2 * Math.PI) / m;
      let sx = 0, sy = 0;
      for (let i = 0; i < m; i++) {
        const a = Math.atan2(out[i].y - cy, out[i].x - cx) - i * step;
        sx += Math.cos(a); sy += Math.sin(a);
      }
      let base = Math.atan2(sy, sx);
      const snapStep = Math.PI / (2 * m);
      const snappedBase = Math.round(base / snapStep) * snapStep;
      if (Math.abs(base - snappedBase) < tolRad * 1.25) base = snappedBase;
      let ok = true;
      for (let i = 0; i < m; i++) {
        const target = base + i * step;
        const actual = Math.atan2(out[i].y - cy, out[i].x - cx);
        const diff = Math.atan2(Math.sin(actual - target), Math.cos(actual - target));
        if (Math.abs(diff) > 0.17) { ok = false; break; }
      }
      if (ok) {
        return Array.from({ length: m }, (_, i) => ({
          x: cx + meanR * Math.cos(base + i * step),
          y: cy + meanR * Math.sin(base + i * step)
        }));
      }
    }
  }

  // 3. Alternating-radius 2N-gon Star / Compass Rose (6, 8, 10, 12, 16 vertices).
  if (m >= 6 && m <= 16 && m % 2 === 0) {
    let cx = 0, cy = 0;
    for (const p of out) { cx += p.x; cy += p.y; }
    cx /= m; cy /= m;
    const radii = out.map(p => Math.hypot(p.x - cx, p.y - cy));
    const evenR = radii.filter((_, i) => i % 2 === 0);
    const oddR = radii.filter((_, i) => i % 2 === 1);
    const meanEven = evenR.reduce((s, r) => s + r, 0) / evenR.length;
    const meanOdd = oddR.reduce((s, r) => s + r, 0) / oddR.length;
    const devEven = Math.max(...evenR.map(r => Math.abs(r - meanEven) / Math.max(1, meanEven)));
    const devOdd = Math.max(...oddR.map(r => Math.abs(r - meanOdd) / Math.max(1, meanOdd)));
    const ratio = Math.max(meanEven, meanOdd) / Math.max(1, Math.min(meanEven, meanOdd));

    if (ratio > 1.18 && devEven < 0.14 * (0.6 + strength) && devOdd < 0.16 * (0.6 + strength)) {
      const sign = signedArea(out) >= 0 ? 1 : -1;
      const step = (sign * 2 * Math.PI) / m;
      let sx = 0, sy = 0;
      for (let i = 0; i < m; i++) {
        const a = Math.atan2(out[i].y - cy, out[i].x - cx) - i * step;
        sx += Math.cos(a); sy += Math.sin(a);
      }
      let base = Math.atan2(sy, sx);
      const snapStep = Math.PI / m;
      const snappedBase = Math.round(base / snapStep) * snapStep;
      if (Math.abs(base - snappedBase) < tolRad * 1.35) base = snappedBase;
      let ok = true;
      for (let i = 0; i < m; i++) {
        const target = base + i * step;
        const actual = Math.atan2(out[i].y - cy, out[i].x - cx);
        const diff = Math.atan2(Math.sin(actual - target), Math.cos(actual - target));
        if (Math.abs(diff) > 0.2) { ok = false; break; }
      }
      if (ok) {
        return Array.from({ length: m }, (_, i) => {
          const r = i % 2 === 0 ? meanEven : meanOdd;
          return {
            x: cx + r * Math.cos(base + i * step),
            y: cy + r * Math.sin(base + i * step)
          };
        });
      }
    }
  }

  // 4. Bilateral symmetry & clean edge angle snapping (0°, 45°, 90°, 135°) for general polygons.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of out) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(16, Math.hypot(maxX - minX, maxY - minY));
  const midX = (minX + maxX) / 2;
  const symTol = span * (0.03 + strength * 0.035);

  // Check if every vertex has a mirror partner across midX
  const partners = new Int32Array(m).fill(-1);
  let allSymmetric = true;
  for (let i = 0; i < m; i++) {
    const mx = 2 * midX - out[i].x, my = out[i].y;
    let bestJ = -1, bestD = symTol;
    for (let j = 0; j < m; j++) {
      const d = Math.hypot(out[j].x - mx, out[j].y - my);
      if (d <= bestD) { bestD = d; bestJ = j; }
    }
    if (bestJ === -1) { allSymmetric = false; break; }
    partners[i] = bestJ;
  }
  if (allSymmetric) {
    for (let i = 0; i < m; i++) {
      const j = partners[i];
      if (i === j) {
        out[i].x = midX;
      } else if (i < j && partners[j] === i) {
        const dx = (Math.abs(out[i].x - midX) + Math.abs(out[j].x - midX)) / 2;
        const yAvg = (out[i].y + out[j].y) / 2;
        out[i].x = out[i].x < midX ? midX - dx : midX + dx;
        out[j].x = out[j].x < midX ? midX - dx : midX + dx;
        out[i].y = yAvg;
        out[j].y = yAvg;
      }
    }
  }

  // Snap near-horizontal or near-vertical edges individually.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < m; i++) {
      const a = out[i], b = out[(i + 1) % m];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 6) continue;
      if (Math.abs(dy) / len < Math.sin(tolRad)) {
        const y = (a.y + b.y) / 2;
        a.y = y; b.y = y;
      } else if (Math.abs(dx) / len < Math.sin(tolRad)) {
        const x = (a.x + b.x) / 2;
        a.x = x; b.x = x;
      }
    }
  }
  return out;
}

/**
 * Tests if an open contour slice between two corners `pts[0]` and `pts[n-1]`
 * forms a clean circular arc. Because the fitted circle is constrained to pass
 * through both endpoints, it joins adjacent segments with zero position error.
 */
export function fitCircularArcSegs(pts: Pt[], strength: number): Seg[] | null {
  const n = pts.length;
  if (n < 7 || strength <= 0.05) return null;
  const a = pts[0], b = pts[n - 1];
  const chord = dist(a, b);
  if (chord < 10) return null;

  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const ux = (b.x - a.x) / chord, uy = (b.y - a.y) / chord;
  // Unit normal to chord AB
  const nx = -uy, ny = ux;

  // Estimate signed sagitta h at the midpoint of the curve
  let bestMidIdx = Math.floor(n / 2);
  let maxPerp = 0;
  let signSum = 0;
  for (let i = 1; i < n - 1; i++) {
    const px = pts[i].x - mx, py = pts[i].y - my;
    const perp = px * nx + py * ny;
    signSum += perp;
    if (Math.abs(perp) > Math.abs(maxPerp)) {
      maxPerp = perp;
      bestMidIdx = i;
    }
  }
  const sag = Math.abs(maxPerp);
  // Must have meaningful curvature (sagitta > 4% of chord) and be single-sided (no inflection)
  if (sag < chord * 0.045 || sag > chord * 1.1) return null;
  const sideSign = signSum >= 0 ? 1 : -1;
  for (let i = 2; i < n - 2; i++) {
    const perp = (pts[i].x - mx) * nx + (pts[i].y - my) * ny;
    if (perp * sideSign < -1.2) return null; // S-curve inflection -> not a single circular arc
  }

  // Radius R from chord c and sagitta s: R = (c² / 4 + s²) / (2s)
  const R = (chord * chord * 0.25 + sag * sag) / (2 * sag);
  // Distance from chord midpoint to circle center along normal: d = R - s (on opposite side of sagitta)
  const dCenter = -sideSign * (R - sag);
  const cx = mx + nx * dCenter;
  const cy = my + ny * dCenter;

  // Check radial RMS error of all interior points to this exact endpoint-pinned circle
  let err2 = 0;
  for (let i = 1; i < n - 1; i++) {
    const dr = Math.hypot(pts[i].x - cx, pts[i].y - cy) - R;
    err2 += dr * dr;
    // Also reject if any point deviates wildly
    if (Math.abs(dr) > Math.max(2.4, R * (0.03 + strength * 0.045))) return null;
  }
  const rms = Math.sqrt(err2 / (n - 2));
  const tol = Math.max(1.2, Math.min(R, chord) * (0.015 + strength * 0.03));
  if (rms > tol) return null;

  // Convert circular arc from A to B around (cx, cy) into 1 or 2 exact cubic Bézier segments
  const angA = Math.atan2(a.y - cy, a.x - cx);
  const angB = Math.atan2(b.y - cy, b.x - cx);
  const angMid = Math.atan2(pts[bestMidIdx].y - cy, pts[bestMidIdx].x - cx);

  // Unwrap sweep angle delta so it passes through angMid
  let sweep = Math.atan2(Math.sin(angB - angA), Math.cos(angB - angA));
  const midCheck = Math.atan2(Math.sin(angMid - angA), Math.cos(angMid - angA));
  if (sweep * midCheck < 0 || Math.abs(midCheck) > Math.abs(sweep)) {
    sweep = sweep > 0 ? sweep - 2 * Math.PI : sweep + 2 * Math.PI;
  }
  if (Math.abs(sweep) > Math.PI * 1.35) return null;

  const arcCubic = (theta0: number, dTheta: number, endPt?: Pt): Seg => {
    const k = (4 / 3) * Math.tan(dTheta / 4);
    const x0 = cx + R * Math.cos(theta0), y0 = cy + R * Math.sin(theta0);
    const theta1 = theta0 + dTheta;
    const x1 = endPt ? endPt.x : cx + R * Math.cos(theta1);
    const y1 = endPt ? endPt.y : cy + R * Math.sin(theta1);
    return {
      t: 'C',
      c1: { x: x0 - k * R * Math.sin(theta0), y: y0 + k * R * Math.cos(theta0) },
      c2: { x: x1 + k * R * Math.sin(theta1), y: y1 - k * R * Math.cos(theta1) },
      p: { x: x1, y: y1 }
    };
  };

  if (Math.abs(sweep) <= Math.PI * 0.62) {
    return [arcCubic(angA, sweep, b)];
  }
  const half = sweep / 2;
  return [arcCubic(angA, half), arcCubic(angA + half, half, b)];
}

// ─── Public entry point ──────────────────────────────────────────

const KAPPA = 0.5522847498307936; // 4/3 * (√2 - 1) for cubic circle approximation

export function primitiveToContour(prim: Primitive, hole: boolean): Contour {
  if (prim.type === 'circle') {
    const { cx, cy, r } = prim;
    const s = hole ? -1 : 1;
    const k = r * KAPPA;
    const top: Pt = { x: cx, y: cy - r };
    const right: Pt = { x: cx + s * r, y: cy };
    const bot: Pt = { x: cx, y: cy + r };
    const left: Pt = { x: cx - s * r, y: cy };
    const segs: Seg[] = [
      { t: 'C', c1: { x: cx + s * k, y: cy - r }, c2: { x: cx + s * r, y: cy - k }, p: right },
      { t: 'C', c1: { x: cx + s * r, y: cy + k }, c2: { x: cx + s * k, y: cy + r }, p: bot },
      { t: 'C', c1: { x: cx - s * k, y: cy + r }, c2: { x: cx - s * r, y: cy + k }, p: left },
      { t: 'C', c1: { x: cx - s * r, y: cy - k }, c2: { x: cx - s * k, y: cy - r }, p: top }
    ];
    return { closed: true, start: top, segs, prim, hole };
  }
  if (prim.type === 'ellipse') {
    const { cx, cy, rx, ry, rot } = prim;
    const rad = (rot * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const xf = (u: number, v: number): Pt => ({ x: cx + u * cos - v * sin, y: cy + u * sin + v * cos });
    const s = hole ? -1 : 1;
    const kx = rx * KAPPA, ky = ry * KAPPA;
    const top = xf(0, -ry), right = xf(s * rx, 0), bot = xf(0, ry), left = xf(-s * rx, 0);
    const segs: Seg[] = [
      { t: 'C', c1: xf(s * kx, -ry), c2: xf(s * rx, -ky), p: right },
      { t: 'C', c1: xf(s * rx, ky), c2: xf(s * kx, ry), p: bot },
      { t: 'C', c1: xf(-s * kx, ry), c2: xf(-s * rx, ky), p: left },
      { t: 'C', c1: xf(-s * rx, -ky), c2: xf(-s * kx, -ry), p: top }
    ];
    return { closed: true, start: top, segs, prim, hole };
  }
  // Polygon
  const pts = prim.pts;
  const segs: Seg[] = pts.slice(1).map(p => ({ t: 'L', p }));
  segs.push({ t: 'L', p: pts[0] });
  return { closed: true, start: pts[0], segs, prim, hole };
}

/** Returns true if a 3..6-vertex simplified straight polygon fits `pts` substantially better than `primRms`. */
function betterAsRegularPoly(pts: Pt[], absArea: number, strength: number, primRms: number): boolean {
  const scale = Math.sqrt(absArea);
  const eps = Math.max(1.8, scale * 0.025);
  let poly = rdpClosed(pts, eps);
  if (poly.length >= 3 && poly.length <= 8) {
    const cleaned: Pt[] = [];
    const cosStraight = Math.cos(((10 + strength * 10) * Math.PI) / 180);
    for (let i = 0; i < poly.length; i++) {
      const prev = poly[(i - 1 + poly.length) % poly.length];
      const cur = poly[i];
      const next = poly[(i + 1) % poly.length];
      const u = { x: cur.x - prev.x, y: cur.y - prev.y };
      const v = { x: next.x - cur.x, y: next.y - cur.y };
      const lu = Math.hypot(u.x, u.y), lv = Math.hypot(v.x, v.y);
      if (lu > 1e-3 && lv > 1e-3 && (u.x * v.x + u.y * v.y) / (lu * lv) > cosStraight) continue;
      cleaned.push(cur);
    }
    poly = cleaned;
  }
  if (poly.length < 3 || poly.length > 6) return false;
  if (!edgesAreStraight(pts, poly, strength)) return false;
  return polygonRms(pts, poly) < primRms * 0.78;
}

/** Verifies every span between consecutive polygon vertices actually traces a straight section of `pts`. */
function edgesAreStraight(pts: Pt[], poly: Pt[], strength: number): boolean {
  const n = pts.length;
  const m = poly.length;
  if (n < 3 || m < 3) return false;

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
    // Skip the 1–3 sample SDF corner-rounding zone near sharp vertices
    const trim = span >= 10 ? Math.min(3, Math.floor(span * 0.16)) : span >= 6 ? 1 : 0;
    const a = pts[(i0 + trim) % n];
    const b = pts[(i1 - trim + n) % n];
    const L = dist(a, b);
    let maxSag = 0;
    for (let s = trim + 1; s < span - trim; s++) {
      const d = ptSegDist(pts[(i0 + s) % n], a, b);
      if (d > maxSag) maxSag = d;
    }
    const tol = Math.max(1.2, L * (0.015 + strength * 0.01));
    if (maxSag > tol) return false;
  }
  return true;
}

/**
 * Attempts to recognise `rawPts` as a circle, ellipse, or clean polygon.
 * `geometry` in 0..100 controls how forgiving the match is (0 = disabled).
 */
export function detectPrimitive(rawPts: Pt[], area: number, geometry: number): Contour | null {
  if (geometry <= 5 || Math.abs(area) < 48) return null;
  const strength = geometry / 100;
  const pts = resample(rawPts, true, 2);
  if (pts.length < 8) return null;
  const hole = area < 0;
  const absArea = Math.abs(area);
  const perim = perimeter(pts);
  const circularity = (4 * Math.PI * absArea) / (perim * perim); // 1 for a circle
  const sharpCorners = circularity > 0.64 ? findCorners(pts, true, 52) : [];

  // 1. Circle (strict fit so ovals/squircles/organic shapes are never flattened into circles)
  if (circularity > 0.84 && sharpCorners.length === 0) {
    const c = fitCircle(pts);
    if (
      c &&
      c.rms <= Math.max(0.85, c.r * (0.01 + strength * 0.016)) &&
      c.maxErr <= Math.max(1.8, c.r * (0.024 + strength * 0.025))
    ) {
      if (!betterAsRegularPoly(pts, absArea, strength, c.rms)) {
        return primitiveToContour({ type: 'circle', cx: c.cx, cy: c.cy, r: c.r }, hole);
      }
    }
  }

  // 2. Ellipse (strict fit requiring smooth contour and bounded peak deviation)
  if (circularity > 0.74 && sharpCorners.length === 0) {
    const e = fitEllipse(pts, absArea);
    if (e) {
      const meanR = Math.sqrt(e.rx * e.ry);
      if (
        e.rms <= Math.max(0.9, meanR * (0.01 + strength * 0.015)) &&
        e.maxErr <= Math.max(1.9, meanR * (0.024 + strength * 0.025))
      ) {
        if (!betterAsRegularPoly(pts, absArea, strength, e.rms)) {
          if (Math.abs(e.rx - e.ry) / Math.max(e.rx, e.ry) < 0.065) {
            return primitiveToContour({ type: 'circle', cx: e.cx, cy: e.cy, r: (e.rx + e.ry) / 2 }, hole);
          }
          let rot = e.rot;
          const snapRot = Math.round(rot / 45) * 45;
          if (Math.abs(rot - snapRot) <= 6) rot = snapRot;
          return primitiveToContour({ type: 'ellipse', cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry, rot }, hole);
        }
      }
    }
  }

  // 3. Clean polygon or star (3..12 vertices, with every span verified straight)
  const scale = Math.sqrt(absArea);
  const eps = Math.max(1.2, scale * (0.01 + strength * 0.016));
  let poly = rdpClosed(pts, eps);
  // Merge collinear adjacent edges.
  if (poly.length >= 3 && poly.length <= 16) {
    const cleaned: Pt[] = [];
    const cosStraight = Math.cos(((6 + strength * 8) * Math.PI) / 180);
    for (let i = 0; i < poly.length; i++) {
      const prev = poly[(i - 1 + poly.length) % poly.length];
      const cur = poly[i];
      const next = poly[(i + 1) % poly.length];
      const u = { x: cur.x - prev.x, y: cur.y - prev.y };
      const v = { x: next.x - cur.x, y: next.y - cur.y };
      const lu = Math.hypot(u.x, u.y), lv = Math.hypot(v.x, v.y);
      if (lu > 1e-3 && lv > 1e-3 && (u.x * v.x + u.y * v.y) / (lu * lv) > cosStraight) continue;
      cleaned.push(cur);
    }
    poly = cleaned;
  }
  // Merge short raster-chamfer corner clips (between two long straight edges) into their sharp apex
  if (poly.length >= 5 && poly.length <= 14) {
    const maxCham = Math.max(6.5, scale * 0.045);
    const fixed: Pt[] = [];
    let skipFirst = false;
    const m = poly.length;
    for (let i = 0; i < m; i++) {
      if (i === 0 && skipFirst) continue;
      const prv = poly[(i - 1 + m) % m];
      const b = poly[i];
      const c = poly[(i + 1) % m];
      const nxt = poly[(i + 2) % m];
      const cham = dist(b, c);
      const a1 = dist(prv, b), a2 = dist(c, nxt);
      if (cham <= maxCham && a1 >= cham * 2.5 && a2 >= cham * 2.5) {
        const dx1 = b.x - prv.x, dy1 = b.y - prv.y;
        const dx2 = nxt.x - c.x, dy2 = nxt.y - c.y;
        const denom = dx1 * dy2 - dy1 * dx2;
        if (Math.abs(denom) > 0.25 * a1 * a2) {
          const t = ((c.x - prv.x) * dy2 - (c.y - prv.y) * dx2) / denom;
          const apex = { x: prv.x + t * dx1, y: prv.y + t * dy1 };
          const mid = { x: 0.5 * (b.x + c.x), y: 0.5 * (b.y + c.y) };
          if (dist(apex, mid) <= maxCham) {
            fixed.push(apex);
            if ((i + 1) % m === 0) skipFirst = true;
            else i++;
            continue;
          }
        }
      }
      fixed.push(b);
    }
    if (skipFirst && fixed.length > 3) fixed.shift();
    if (fixed.length >= 3) poly = fixed;
  }
  if (poly.length >= 3 && poly.length <= 12) {
    if (!edgesAreStraight(pts, poly, strength)) return null;
    const rms = polygonRms(pts, poly);
    const maxRms = Math.max(0.95, scale * (0.008 + strength * 0.014));
    if (rms <= maxRms) {
      const reg = regularizePolygon(poly, strength);
      // Verify regularization did not distort the polygon far from the actual traced outline
      const regRms = polygonRms(pts, reg);
      const chosen = regRms <= Math.min(maxRms, rms + 0.25) ? reg : poly;
      if ((signedArea(chosen) < 0) !== hole) chosen.reverse();
      return primitiveToContour({ type: 'polygon', pts: chosen }, hole);
    }
  }

  return null;
}
