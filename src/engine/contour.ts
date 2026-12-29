// Converts binary masks into geometry: closed boundary loops (for fills)
// and centre-line polylines (for strokes).

import type { Mask } from './raster';
import type { Pt } from './types';

export interface Loop {
  pts: Pt[];      // corner vertices of the pixel boundary (collinear points removed)
  area: number;   // signed area; > 0 = outer boundary, < 0 = hole
}

// Directions: 0 = +x, 1 = +y, 2 = -x, 3 = -y  (screen coordinates, y down)
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/**
 * Traces every boundary of the mask as a closed loop along pixel edges.
 * Inside is always on the right-hand side, so outer boundaries run clockwise
 * (positive area) and holes counter-clockwise. Diagonal pixel contacts are
 * treated as connected (8-connectivity for the foreground).
 */
export function traceLoops(mask: Mask, w: number, h: number): Loop[] {
  const W1 = w + 1;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;

  // Each vertex can have at most two outgoing boundary edges (at saddles).
  const out0 = new Int8Array(W1 * (h + 1)).fill(-1);
  const out1 = new Int8Array(W1 * (h + 1)).fill(-1);
  const addEdge = (vx: number, vy: number, dir: number) => {
    const v = vy * W1 + vx;
    if (out0[v] === -1) out0[v] = dir; else out1[v] = dir;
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

  const loops: Loop[] = [];
  const take = (v: number, preferred: number[]): number => {
    for (const d of preferred) {
      if (out0[v] === d) { out0[v] = out1[v]; out1[v] = -1; return d; }
      if (out1[v] === d) { out1[v] = -1; return d; }
    }
    return -1;
  };

  for (let sy = 0; sy <= h; sy++) {
    for (let sx = 0; sx <= w; sx++) {
      const sv = sy * W1 + sx;
      while (out0[sv] !== -1) {
        let dir = out0[sv];
        out0[sv] = out1[sv]; out1[sv] = -1;
        let x = sx, y = sy;
        const pts: Pt[] = [{ x, y }];
        let area = 0;
        let lastDir = dir;
        let guard = edgeCount + 4;
        while (guard-- > 0) {
          const nx = x + DX[dir], ny = y + DY[dir];
          area += x * ny - nx * y;
          x = nx; y = ny;
          if (x === sx && y === sy) break;
          // Prefer turning right (toward the inside) → joins diagonal pixels.
          const v = y * W1 + x;
          const next = take(v, [(dir + 1) & 3, dir, (dir + 3) & 3]);
          if (next === -1) break;
          if (next !== lastDir) pts.push({ x, y });
          lastDir = next;
          dir = next;
        }
        if (pts.length >= 3) loops.push({ pts, area: area / 2 });
      }
    }
  }
  return loops;
}

// ─── Sub-pixel iso-contours (marching squares) ───────────────────

/**
 * Extracts closed iso-contours of a smooth scalar field at level `iso`
 * (inside = field > iso) with linear sub-pixel interpolation. Unlike
 * pixel-edge tracing this yields smooth, staircase-free boundaries that fit
 * into very few Bézier segments. Loops follow the same sign convention as
 * `traceLoops`: outer boundaries have positive area, holes negative.
 * Coordinates are in pixel space (pixel i spans [i, i+1]).
 */
export function marchingSquares(field: Float32Array, w: number, h: number, iso: number): Loop[] {
  const W = w + 2, H = h + 2;
  const OUT = iso - 1e4;
  const f = new Float32Array(W * H).fill(OUT);
  for (let y = 0; y < h; y++) {
    f.set(field.subarray(y * w, y * w + w), (y + 1) * W + 1);
  }

  const nb1 = new Map<number, number>();
  const nb2 = new Map<number, number>();
  const pos = new Map<number, Pt>();

  const point = (id: number): void => {
    if (pos.has(id)) return;
    const cell = id >> 1;
    const x = cell % W, y = (cell / W) | 0;
    const v0 = f[cell];
    if ((id & 1) === 0) {
      const v1 = f[cell + 1];
      const t = Math.min(1, Math.max(0, (iso - v0) / (v1 - v0 || 1e-9)));
      pos.set(id, { x: x + t - 0.5, y: y - 0.5 });
    } else {
      const v1 = f[cell + W];
      const t = Math.min(1, Math.max(0, (iso - v0) / (v1 - v0 || 1e-9)));
      pos.set(id, { x: x - 0.5, y: y + t - 0.5 });
    }
  };
  const link = (a: number, b: number) => {
    point(a); point(b);
    if (!nb1.has(a)) nb1.set(a, b); else nb2.set(a, b);
    if (!nb1.has(b)) nb1.set(b, a); else nb2.set(b, a);
  };

  for (let cy = 0; cy < H - 1; cy++) {
    for (let cx = 0; cx < W - 1; cx++) {
      const i = cy * W + cx;
      const tl = f[i] > iso, tr = f[i + 1] > iso, br = f[i + W + 1] > iso, bl = f[i + W] > iso;
      const c = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const T = i * 2, B = (i + W) * 2, L = i * 2 + 1, R = (i + 1) * 2 + 1;
      switch (c) {
        case 1: case 14: link(L, B); break;
        case 2: case 13: link(B, R); break;
        case 3: case 12: link(L, R); break;
        case 4: case 11: link(T, R); break;
        case 6: case 9: link(T, B); break;
        case 7: case 8: link(L, T); break;
        case 5: case 10: {
          const centre = (f[i] + f[i + 1] + f[i + W] + f[i + W + 1]) / 4 > iso;
          // Join the two inside corners through the centre when the centre is inside.
          if ((c === 5) === centre) { link(L, T); link(B, R); }
          else { link(T, R); link(L, B); }
          break;
        }
      }
    }
  }

  // Chain linked crossings into closed loops.
  const visited = new Set<number>();
  const raw: Pt[][] = [];
  for (const start of nb1.keys()) {
    if (visited.has(start)) continue;
    const pts: Pt[] = [];
    let prev = -1, cur = start, guard = nb1.size + 4;
    while (guard-- > 0) {
      visited.add(cur);
      pts.push(pos.get(cur)!);
      const a = nb1.get(cur)!, b = nb2.get(cur);
      const next = a !== prev ? a : (b ?? a);
      if (next === start || next === undefined || visited.has(next)) break;
      prev = cur;
      cur = next;
    }
    if (pts.length >= 4) raw.push(pts);
  }

  // Orientation by nesting depth: even depth = outer (positive), odd = hole (negative).
  const areaOf = (pts: Pt[]) => {
    let a = 0;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k], q = pts[(k + 1) % pts.length];
      a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
  };
  const boxes = raw.map(pts => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
      if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
    }
    return { x0, y0, x1, y1 };
  });
  const contains = (pts: Pt[], px: number, py: number) => {
    let inside = false;
    for (let k = 0, j = pts.length - 1; k < pts.length; j = k++) {
      const a = pts[k], b = pts[j];
      if ((a.y > py) !== (b.y > py) && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  };

  const loops: Loop[] = [];
  for (let k = 0; k < raw.length; k++) {
    const pts = raw[k];
    const probe = pts[0];
    let depth = 0;
    for (let j = 0; j < raw.length; j++) {
      if (j === k) continue;
      const bb = boxes[j];
      if (probe.x < bb.x0 || probe.x > bb.x1 || probe.y < bb.y0 || probe.y > bb.y1) continue;
      if (contains(raw[j], probe.x, probe.y)) depth++;
    }
    let area = areaOf(pts);
    const wantPositive = depth % 2 === 0;
    if ((area > 0) !== wantPositive) { pts.reverse(); area = -area; }
    loops.push({ pts, area });
  }
  return loops;
}

// ─── Skeleton → polylines ────────────────────────────────────────

const N8X = [1, 1, 0, -1, -1, -1, 0, 1];
const N8Y = [0, 1, 1, 1, 0, -1, -1, -1];
// Order neighbours 4-connected first so walks prefer straight steps.
const ORDER = [0, 2, 4, 6, 1, 3, 5, 7];

export interface Polyline {
  pts: Pt[];
  closed: boolean;
}

/**
 * Walks a one-pixel-wide skeleton and returns its branches as polylines.
 * Spurs shorter than `minSpur` px that end in a free endpoint are dropped.
 */
export function traceSkeleton(skel: Mask, w: number, h: number, minSpur: number): Polyline[] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && skel[y * w + x] === 1;
  const degree = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!skel[y * w + x]) continue;
    let d = 0;
    for (let k = 0; k < 8; k++) if (at(x + N8X[k], y + N8Y[k])) d++;
    degree[y * w + x] = d;
  }
  const isNode = (p: number) => degree[p] !== 2;
  const visited = new Uint8Array(w * h);
  const lines: Polyline[] = [];
  const seenPairs = new Set<string>();

  const walk = (startP: number, firstP: number): number[] => {
    const path = [startP, firstP];
    let prev = startP, cur = firstP;
    while (!isNode(cur)) {
      visited[cur] = 1;
      const cx = cur % w, cy = (cur / w) | 0;
      let next = -1;
      for (const k of ORDER) {
        const nx = cx + N8X[k], ny = cy + N8Y[k];
        if (!at(nx, ny)) continue;
        const np = ny * w + nx;
        if (np === prev || (visited[np] && !isNode(np))) continue;
        if (np === startP && path.length < 3) continue;
        next = np;
        break;
      }
      if (next === -1) break;
      path.push(next);
      prev = cur;
      cur = next;
      if (cur === startP) break;
    }
    return path;
  };

  // Branches between nodes (endpoints / junctions)
  for (let p = 0; p < w * h; p++) {
    if (!skel[p] || !isNode(p) || degree[p] === 0) continue;
    const x = p % w, y = (p / w) | 0;
    for (const k of ORDER) {
      const nx = x + N8X[k], ny = y + N8Y[k];
      if (!at(nx, ny)) continue;
      const np = ny * w + nx;
      if (visited[np] && !isNode(np)) continue;
      if (isNode(np)) {
        const key = p < np ? `${p}-${np}` : `${np}-${p}`;
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
      }
      const path = walk(p, np);
      if (path.length < 2) continue;
      const end = path[path.length - 1];
      const freeEnd = degree[p] === 1 || degree[end] === 1;
      const bothFree = degree[p] === 1 && degree[end] === 1;
      if (freeEnd && !bothFree && path.length < minSpur) continue;
      lines.push({ pts: path.map(q => ({ x: (q % w) + 0.5, y: ((q / w) | 0) + 0.5 })), closed: false });
    }
  }

  // Isolated cycles (no nodes at all)
  for (let p = 0; p < w * h; p++) {
    if (!skel[p] || visited[p] || isNode(p)) continue;
    const x = p % w, y = (p / w) | 0;
    let first = -1;
    for (const k of ORDER) {
      const nx = x + N8X[k], ny = y + N8Y[k];
      if (at(nx, ny)) { first = ny * w + nx; break; }
    }
    if (first === -1) continue;
    visited[p] = 1;
    const path = walk(p, first);
    if (path.length >= 6) {
      if (path[path.length - 1] === p) path.pop();
      lines.push({ pts: path.map(q => ({ x: (q % w) + 0.5, y: ((q / w) | 0) + 0.5 })), closed: true });
    }
  }

  return regularizeSkeletonLines(lines, Math.max(3.5, minSpur * 0.65));
}

/**
 * Cleans up Zhang–Suen skeletonization artifacts at junctions:
 * 1. Clusters nearby junction endpoints within `jRad` into a single exact junction point.
 * 2. Drops micro-bridges inside the same junction cluster.
 * 3. Joins degree-2 pass-throughs AND merges collinear branches that cross straight
 *    through a multi-way junction (e.g. a central stem crossed by veins or crossbars).
 */
function regularizeSkeletonLines(lines: Polyline[], jRad: number): Polyline[] {
  const open = lines.filter(l => !l.closed && l.pts.length >= 2);
  const closed = lines.filter(l => l.closed);
  if (open.length === 0) return closed;

  // 1. Collect all open endpoints and cluster those within `jRad` of another endpoint
  const endPts: Pt[] = [];
  for (const l of open) {
    endPts.push(l.pts[0], l.pts[l.pts.length - 1]);
  }
  const clusterId = new Int32Array(endPts.length).fill(-1);
  const clusters: Pt[] = [];
  for (let i = 0; i < endPts.length; i++) {
    if (clusterId[i] !== -1) continue;
    const members = [i];
    clusterId[i] = clusters.length;
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (let j = 0; j < endPts.length; j++) {
        if (clusterId[j] !== -1) continue;
        for (const m of members) {
          if (Math.hypot(endPts[j].x - endPts[m].x, endPts[j].y - endPts[m].y) <= jRad) {
            clusterId[j] = clusters.length;
            members.push(j);
            expanded = true;
            break;
          }
        }
      }
    }
    let sx = 0, sy = 0;
    for (const m of members) { sx += endPts[m].x; sy += endPts[m].y; }
    clusters.push({
      x: Math.round((sx / members.length) * 2) / 2,
      y: Math.round((sy / members.length) * 2) / 2
    });
  }

  // Snap branch endpoints to their cluster centroid and drop tiny intra-cluster bridges
  const snappedOpen: Polyline[] = [];
  for (let i = 0; i < open.length; i++) {
    const cStart = clusterId[i * 2];
    const cEnd = clusterId[i * 2 + 1];
    const pts = open[i].pts.slice();
    if (cStart === cEnd && pts.length <= Math.ceil(jRad * 1.6)) {
      continue; // tiny internal junction split bridge
    }
    pts[0] = { ...clusters[cStart] };
    pts[pts.length - 1] = { ...clusters[cEnd] };
    snappedOpen.push({ pts, closed: false });
  }

  // 2. Join degree-2 pass-throughs and collinear branches across junctions
  const key = (p: Pt) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  const endDir = (pts: Pt[], atStart: boolean): Pt => {
    const k = Math.min(pts.length - 1, Math.max(1, Math.min(6, Math.floor(pts.length * 0.45))));
    const a = atStart ? pts[0] : pts[pts.length - 1];
    const b = atStart ? pts[k] : pts[pts.length - 1 - k];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  };

  let merged = true;
  const cosCollinear = Math.cos((24 * Math.PI) / 180); // ~156°..180° opposite outgoing rays
  while (merged) {
    merged = false;
    const ends = new Map<string, number[]>();
    snappedOpen.forEach((l, i) => {
      for (const e of [key(l.pts[0]), key(l.pts[l.pts.length - 1])]) {
        const arr = ends.get(e) ?? [];
        arr.push(i);
        ends.set(e, arr);
      }
    });

    for (const [k, idx] of ends) {
      if (idx.length < 2) continue;
      let pairA = -1, pairB = -1;

      if (idx.length === 2 && idx[0] !== idx[1]) {
        pairA = idx[0];
        pairB = idx[1];
      } else if (idx.length >= 3) {
        // Find the two most collinear branches meeting at this junction
        let bestDot = -cosCollinear;
        for (let u = 0; u < idx.length; u++) {
          for (let v = u + 1; v < idx.length; v++) {
            const ia = idx[u], ib = idx[v];
            if (ia === ib) continue;
            const la = snappedOpen[ia], lb = snappedOpen[ib];
            const da = endDir(la.pts, key(la.pts[0]) === k);
            const db = endDir(lb.pts, key(lb.pts[0]) === k);
            const d = da.x * db.x + da.y * db.y; // -1 when rays point in exact opposite directions
            if (d < bestDot) {
              bestDot = d;
              pairA = ia;
              pairB = ib;
            }
          }
        }
      }

      if (pairA === -1 || pairB === -1) continue;
      const a = snappedOpen[pairA], b = snappedOpen[pairB];
      const aPts = key(a.pts[a.pts.length - 1]) === k ? a.pts : [...a.pts].reverse();
      const bPts = key(b.pts[0]) === k ? b.pts : [...b.pts].reverse();
      const joined: Polyline = { pts: [...aPts, ...bPts.slice(1)], closed: false };

      const hi = Math.max(pairA, pairB), lo = Math.min(pairA, pairB);
      if (key(joined.pts[0]) === key(joined.pts[joined.pts.length - 1]) && joined.pts.length > 6) {
        joined.pts.pop();
        joined.closed = true;
        closed.push(joined);
        snappedOpen.splice(hi, 1);
        snappedOpen.splice(lo, 1);
      } else {
        snappedOpen.splice(hi, 1);
        snappedOpen.splice(lo, 1, joined);
      }
      merged = true;
      break;
    }
  }
  return [...snappedOpen, ...closed];
}
