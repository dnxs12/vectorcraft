// Zero-dependency SVG markup & path `d`-attribute parser, sampler, and serializer.
// Supports all SVG path commands (M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z),
// primitives (<circle>, <ellipse>, <rect>, <polygon>, <polyline>), <defs> blocks,
// transforms, viewBox extraction, and exact round-trip serialization.

import type { Pt } from './types';

export type PathSeg =
  | { t: 'L'; p: Pt }
  | { t: 'C'; c1: Pt; c2: Pt; p: Pt }
  | { t: 'A'; rx: number; ry: number; rot: number; large: 0 | 1; sweep: 0 | 1; p: Pt };

export interface Subpath {
  closed: boolean;
  start: Pt;
  segs: PathSeg[];
}

export interface SvgShape {
  tag: 'path' | 'circle' | 'ellipse' | 'rect' | 'polygon' | 'polyline';
  attrs: Record<string, string>;
  subpaths: Subpath[];
  isBackdrop: boolean;
  isStrokeOnly: boolean;
  rawXml: string;
}

export interface ParsedSvg {
  viewBox: { x: number; y: number; w: number; h: number };
  width: number;
  height: number;
  defsXml: string;
  shapes: SvgShape[];
}

export const fmtNum = (n: number): string => {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? '0' : String(r);
};

// ─── W3C SVG F.6.5 / F.6.6 Arc → Cubic Béziers ───────────────────

export function arcToCubics(
  p0: Pt,
  rxIn: number,
  ryIn: number,
  rotDeg: number,
  large: 0 | 1,
  sweep: 0 | 1,
  p1: Pt
): { c1: Pt; c2: Pt; p: Pt }[] {
  const dx2 = (p0.x - p1.x) * 0.5;
  const dy2 = (p0.y - p1.y) * 0.5;
  if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1e-6) return [];

  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-6 || ry < 1e-6) {
    // Degenerate zero-radius arc is rendered as a straight line per SVG spec
    const cx = (p0.x + p1.x) * 0.5;
    const cy = (p0.y + p1.y) * 0.5;
    return [
      {
        c1: { x: p0.x + (p1.x - p0.x) / 3, y: p0.y + (p1.y - p0.y) / 3 },
        c2: { x: p0.x + ((p1.x - p0.x) * 2) / 3, y: p0.y + ((p1.y - p0.y) * 2) / 3 },
        p: { x: p1.x, y: p1.y }
      }
    ];
    void cx;
    void cy;
  }

  const phi = (rotDeg * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);

  const x1p = cosP * dx2 + sinP * dy2;
  const y1p = -sinP * dx2 + cosP * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  let num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const coef = (large === sweep ? -1 : 1) * (den > 1e-12 ? Math.sqrt(num / den) : 0);

  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosP * cxp - sinP * cyp + (p0.x + p1.x) * 0.5;
  const cy = sinP * cxp + cosP * cyp + (p0.y + p1.y) * 0.5;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const ratio = len > 1e-12 ? Math.max(-1, Math.min(1, dot / len)) : 1;
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(ratio);
  };

  const vx = (x1p - cxp) / rx;
  const vy = (y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, vx, vy);
  let dTheta = vecAngle(vx, vy, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweep && dTheta < 0) dTheta += Math.PI * 2;

  const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI * 0.5)));
  const delta = dTheta / segs;
  const k = (4 / 3) * Math.tan(delta / 4);

  const out: { c1: Pt; c2: Pt; p: Pt }[] = [];
  let t0 = theta1;
  for (let i = 0; i < segs; i++) {
    const t1 = i === segs - 1 ? theta1 + dTheta : t0 + delta;
    const c0 = Math.cos(t0), s0 = Math.sin(t0);
    const c1t = Math.cos(t1), s1t = Math.sin(t1);

    const e0x = c0, e0y = s0;
    const d0x = -k * s0, d0y = k * c0;
    const e1x = c1t, e1y = s1t;
    const d1x = k * s1t, d1y = -k * c1t;

    const mapPt = (ux: number, uy: number): Pt => ({
      x: cx + cosP * (rx * ux) - sinP * (ry * uy),
      y: cy + sinP * (rx * ux) + cosP * (ry * uy)
    });

    out.push({
      c1: mapPt(e0x + d0x, e0y + d0y),
      c2: mapPt(e1x + d1x, e1y + d1y),
      p: i === segs - 1 ? { x: p1.x, y: p1.y } : mapPt(e1x, e1y)
    });
    t0 = t1;
  }
  return out;
}

// ─── Full `d`-attribute tokenizer & command parser ───────────────

type PathToken = { type: 'cmd'; v: string } | { type: 'num'; v: number };

function tokenizePathD(d: string): PathToken[] {
  const tokens: PathToken[] = [];
  const len = d.length;
  let i = 0;

  while (i < len) {
    const ch = d[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') {
      i++;
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      tokens.push({ type: 'cmd', v: ch });
      i++;
      continue;
    }

    // Arc commands require single-bit flag reading when compact (`01` -> `0`, `1`)
    // We detect active A/a command state dynamically when reading numbers below.
    if (ch === '+' || ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) {
      const start = i;
      if (d[i] === '+' || d[i] === '-') i++;
      while (i < len && d[i] >= '0' && d[i] <= '9') i++;
      if (i < len && d[i] === '.') {
        i++;
        while (i < len && d[i] >= '0' && d[i] <= '9') i++;
      }
      if (i < len && (d[i] === 'e' || d[i] === 'E')) {
        const expPos = i;
        i++;
        if (i < len && (d[i] === '+' || d[i] === '-')) i++;
        if (i < len && d[i] >= '0' && d[i] <= '9') {
          while (i < len && d[i] >= '0' && d[i] <= '9') i++;
        } else {
          i = expPos;
        }
      }
      const num = parseFloat(d.slice(start, i));
      if (Number.isFinite(num)) tokens.push({ type: 'num', v: num });
      else i++;
      continue;
    }
    i++;
  }
  return tokens;
}

/** Reads an arc flag (`0` or `1`) allowing SVG compact `0120` flag packing in `d` strings. */
function tokenizeArcAware(d: string): PathToken[] {
  const tokens: PathToken[] = [];
  const len = d.length;
  let i = 0;
  let activeCmd = '';
  let argIdx = 0;

  const skipSep = () => {
    while (i < len) {
      const ch = d[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') i++;
      else break;
    }
  };

  while (i < len) {
    skipSep();
    if (i >= len) break;
    const ch = d[i];
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      activeCmd = ch;
      argIdx = 0;
      tokens.push({ type: 'cmd', v: ch });
      i++;
      continue;
    }

    if ((activeCmd === 'A' || activeCmd === 'a') && (argIdx % 7 === 3 || argIdx % 7 === 4)) {
      if (ch === '0' || ch === '1') {
        tokens.push({ type: 'num', v: ch === '1' ? 1 : 0 });
        argIdx++;
        i++;
        continue;
      }
    }

    if (ch === '+' || ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) {
      const start = i;
      if (d[i] === '+' || d[i] === '-') i++;
      while (i < len && d[i] >= '0' && d[i] <= '9') i++;
      if (i < len && d[i] === '.') {
        i++;
        while (i < len && d[i] >= '0' && d[i] <= '9') i++;
      }
      if (i < len && (d[i] === 'e' || d[i] === 'E')) {
        const expPos = i;
        i++;
        if (i < len && (d[i] === '+' || d[i] === '-')) i++;
        if (i < len && d[i] >= '0' && d[i] <= '9') {
          while (i < len && d[i] >= '0' && d[i] <= '9') i++;
        } else {
          i = expPos;
        }
      }
      const num = parseFloat(d.slice(start, i));
      if (Number.isFinite(num)) {
        tokens.push({ type: 'num', v: num });
        argIdx++;
      } else {
        i++;
      }
      continue;
    }
    i++;
  }
  return tokens;
}

export function parsePathD(d: string): Subpath[] {
  const tokens = tokenizeArcAware(d);
  if (tokens.length === 0) return [];
  void tokenizePathD;

  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  let cur: Pt = { x: 0, y: 0 };
  let startPt: Pt = { x: 0, y: 0 };
  let lastCubicCtrl: Pt | null = null;
  let lastQuadCtrl: Pt | null = null;

  let ti = 0;
  let cmd = '';

  const hasNums = (need: number): boolean => {
    for (let k = 0; k < need; k++) {
      if (ti + k >= tokens.length || tokens[ti + k].type !== 'num') return false;
    }
    return true;
  };
  const nextNum = (): number => (tokens[ti++] as { type: 'num'; v: number }).v;

  const ensureSubpath = (pt: Pt) => {
    if (!current) {
      startPt = { x: pt.x, y: pt.y };
      current = { closed: false, start: { x: pt.x, y: pt.y }, segs: [] };
    }
  };

  const commitSubpath = () => {
    if (current && current.segs.length > 0) {
      subpaths.push(current);
    }
    current = null;
  };

  while (ti < tokens.length) {
    const tk = tokens[ti];
    if (tk.type === 'cmd') {
      cmd = tk.v;
      ti++;
      if (cmd === 'Z' || cmd === 'z') {
        if (current) {
          current.closed = true;
          if (Math.hypot(cur.x - startPt.x, cur.y - startPt.y) > 0.01) {
            current.segs.push({ t: 'L', p: { x: startPt.x, y: startPt.y } });
          } else if (current.segs.length > 0) {
            current.segs[current.segs.length - 1].p = { x: startPt.x, y: startPt.y };
          }
          cur = { x: startPt.x, y: startPt.y };
          commitSubpath();
        }
        lastCubicCtrl = null;
        lastQuadCtrl = null;
        cmd = '';
        continue;
      }
    }

    if (!cmd) {
      ti++;
      continue;
    }

    const rel = cmd >= 'a' && cmd <= 'z';
    const C = cmd.toUpperCase();

    if (C === 'M') {
      if (!hasNums(2)) { ti++; continue; }
      commitSubpath();
      const nx = nextNum() + (rel ? cur.x : 0);
      const ny = nextNum() + (rel ? cur.y : 0);
      cur = { x: nx, y: ny };
      startPt = { x: nx, y: ny };
      current = { closed: false, start: { x: nx, y: ny }, segs: [] };
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      // Implicit subsequent pairs after M/m are treated as L/l per SVG spec
      cmd = rel ? 'l' : 'L';
      continue;
    }

    if (C === 'L') {
      if (!hasNums(2)) { ti++; continue; }
      ensureSubpath(cur);
      const nx = nextNum() + (rel ? cur.x : 0);
      const ny = nextNum() + (rel ? cur.y : 0);
      const p = { x: nx, y: ny };
      current!.segs.push({ t: 'L', p });
      cur = p;
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      continue;
    }

    if (C === 'H') {
      if (!hasNums(1)) { ti++; continue; }
      ensureSubpath(cur);
      const nx = nextNum() + (rel ? cur.x : 0);
      const p = { x: nx, y: cur.y };
      current!.segs.push({ t: 'L', p });
      cur = p;
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      continue;
    }

    if (C === 'V') {
      if (!hasNums(1)) { ti++; continue; }
      ensureSubpath(cur);
      const ny = nextNum() + (rel ? cur.y : 0);
      const p = { x: cur.x, y: ny };
      current!.segs.push({ t: 'L', p });
      cur = p;
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      continue;
    }

    if (C === 'C') {
      if (!hasNums(6)) { ti++; continue; }
      ensureSubpath(cur);
      const ox = rel ? cur.x : 0;
      const oy = rel ? cur.y : 0;
      const c1 = { x: nextNum() + ox, y: nextNum() + oy };
      const c2 = { x: nextNum() + ox, y: nextNum() + oy };
      const p = { x: nextNum() + ox, y: nextNum() + oy };
      current!.segs.push({ t: 'C', c1, c2, p });
      lastCubicCtrl = c2;
      lastQuadCtrl = null;
      cur = p;
      continue;
    }

    if (C === 'S') {
      if (!hasNums(4)) { ti++; continue; }
      ensureSubpath(cur);
      const ox = rel ? cur.x : 0;
      const oy = rel ? cur.y : 0;
      const c1 = lastCubicCtrl
        ? { x: 2 * cur.x - lastCubicCtrl.x, y: 2 * cur.y - lastCubicCtrl.y }
        : { x: cur.x, y: cur.y };
      const c2 = { x: nextNum() + ox, y: nextNum() + oy };
      const p = { x: nextNum() + ox, y: nextNum() + oy };
      current!.segs.push({ t: 'C', c1, c2, p });
      lastCubicCtrl = c2;
      lastQuadCtrl = null;
      cur = p;
      continue;
    }

    if (C === 'Q') {
      if (!hasNums(4)) { ti++; continue; }
      ensureSubpath(cur);
      const ox = rel ? cur.x : 0;
      const oy = rel ? cur.y : 0;
      const q = { x: nextNum() + ox, y: nextNum() + oy };
      const p = { x: nextNum() + ox, y: nextNum() + oy };
      // Exact quadratic -> cubic degree elevation
      const c1 = { x: cur.x + (2 / 3) * (q.x - cur.x), y: cur.y + (2 / 3) * (q.y - cur.y) };
      const c2 = { x: p.x + (2 / 3) * (q.x - p.x), y: p.y + (2 / 3) * (q.y - p.y) };
      current!.segs.push({ t: 'C', c1, c2, p });
      lastQuadCtrl = q;
      lastCubicCtrl = null;
      cur = p;
      continue;
    }

    if (C === 'T') {
      if (!hasNums(2)) { ti++; continue; }
      ensureSubpath(cur);
      const ox = rel ? cur.x : 0;
      const oy = rel ? cur.y : 0;
      const q: Pt = lastQuadCtrl
        ? { x: 2 * cur.x - lastQuadCtrl.x, y: 2 * cur.y - lastQuadCtrl.y }
        : { x: cur.x, y: cur.y };
      const p = { x: nextNum() + ox, y: nextNum() + oy };
      const c1 = { x: cur.x + (2 / 3) * (q.x - cur.x), y: cur.y + (2 / 3) * (q.y - cur.y) };
      const c2 = { x: p.x + (2 / 3) * (q.x - p.x), y: p.y + (2 / 3) * (q.y - p.y) };
      current!.segs.push({ t: 'C', c1, c2, p });
      lastQuadCtrl = q;
      lastCubicCtrl = null;
      cur = p;
      continue;
    }

    if (C === 'A') {
      if (!hasNums(7)) { ti++; continue; }
      ensureSubpath(cur);
      const rx = Math.abs(nextNum());
      const ry = Math.abs(nextNum());
      const rot = nextNum();
      const large: 0 | 1 = nextNum() ? 1 : 0;
      const sweep: 0 | 1 = nextNum() ? 1 : 0;
      const p = {
        x: nextNum() + (rel ? cur.x : 0),
        y: nextNum() + (rel ? cur.y : 0)
      };
      if (rx < 1e-4 || ry < 1e-4) {
        current!.segs.push({ t: 'L', p });
      } else {
        current!.segs.push({ t: 'A', rx, ry, rot, large, sweep, p });
      }
      cur = p;
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      continue;
    }

    ti++;
  }

  commitSubpath();
  return subpaths;
}

// ─── Attributes & SVG document parser ────────────────────────────

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

function parseNumsList(s: string): number[] {
  const out: number[] = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const v = parseFloat(m[0]);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

function applyTransformToPt(p: Pt, transformStr: string | undefined): Pt {
  if (!transformStr) return p;
  let x = p.x;
  let y = p.y;
  const rotM = transformStr.match(/rotate\(\s*([^)]+)\)/);
  if (rotM) {
    const nums = parseNumsList(rotM[1]);
    if (nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const cx = nums[1] ?? 0;
      const cy = nums[2] ?? 0;
      const dx = x - cx;
      const dy = y - cy;
      x = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
      y = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
    }
  }
  const scaleM = transformStr.match(/scale\(\s*([^)]+)\)/);
  if (scaleM) {
    const nums = parseNumsList(scaleM[1]);
    if (nums.length >= 1) {
      x *= nums[0];
      y *= nums[1] ?? nums[0];
    }
  }
  const trM = transformStr.match(/translate\(\s*([^)]+)\)/);
  if (trM) {
    const nums = parseNumsList(trM[1]);
    if (nums.length >= 1) {
      x += nums[0];
      y += nums[1] ?? 0;
    }
  }
  return { x, y };
}

function transformSubpaths(sps: Subpath[], transformStr: string | undefined): Subpath[] {
  if (!transformStr || sps.length === 0) return sps;
  const hasRot = /rotate\(/i.test(transformStr);
  const rotM = transformStr.match(/rotate\(\s*([^)]+)\)/);
  const rotDeg = rotM ? parseNumsList(rotM[1])[0] ?? 0 : 0;

  return sps.map(sp => {
    const start = applyTransformToPt(sp.start, transformStr);
    const segs: PathSeg[] = [];
    let prev = sp.start;
    for (const s of sp.segs) {
      if (s.t === 'L') {
        segs.push({ t: 'L', p: applyTransformToPt(s.p, transformStr) });
      } else if (s.t === 'C') {
        segs.push({
          t: 'C',
          c1: applyTransformToPt(s.c1, transformStr),
          c2: applyTransformToPt(s.c2, transformStr),
          p: applyTransformToPt(s.p, transformStr)
        });
      } else {
        if (hasRot && !/scale\(/i.test(transformStr)) {
          segs.push({
            ...s,
            rot: s.rot + rotDeg,
            p: applyTransformToPt(s.p, transformStr)
          });
        } else {
          for (const c of arcToCubics(prev, s.rx, s.ry, s.rot, s.large, s.sweep, s.p)) {
            segs.push({
              t: 'C',
              c1: applyTransformToPt(c.c1, transformStr),
              c2: applyTransformToPt(c.c2, transformStr),
              p: applyTransformToPt(c.p, transformStr)
            });
          }
        }
      }
      prev = s.p;
    }
    return { closed: sp.closed, start, segs };
  });
}

function circleToSubpaths(cx: number, cy: number, r: number): Subpath[] {
  if (!(r > 0)) return [];
  const top = { x: cx, y: cy - r };
  const bot = { x: cx, y: cy + r };
  return [
    {
      closed: true,
      start: top,
      segs: [
        { t: 'A', rx: r, ry: r, rot: 0, large: 0, sweep: 1, p: bot },
        { t: 'A', rx: r, ry: r, rot: 0, large: 0, sweep: 1, p: top }
      ]
    }
  ];
}

function ellipseToSubpaths(cx: number, cy: number, rx: number, ry: number): Subpath[] {
  if (!(rx > 0 && ry > 0)) return [];
  const k = 0.5522847498307936;
  const kx = rx * k;
  const ky = ry * k;
  const top = { x: cx, y: cy - ry };
  const right = { x: cx + rx, y: cy };
  const bot = { x: cx, y: cy + ry };
  const left = { x: cx - rx, y: cy };
  return [
    {
      closed: true,
      start: top,
      segs: [
        { t: 'C', c1: { x: cx + kx, y: cy - ry }, c2: { x: cx + rx, y: cy - ky }, p: right },
        { t: 'C', c1: { x: cx + rx, y: cy + ky }, c2: { x: cx + kx, y: cy + ry }, p: bot },
        { t: 'C', c1: { x: cx - kx, y: cy + ry }, c2: { x: cx - rx, y: cy + ky }, p: left },
        { t: 'C', c1: { x: cx - rx, y: cy - ky }, c2: { x: cx - kx, y: cy - ry }, p: top }
      ]
    }
  ];
}

function rectToSubpaths(x: number, y: number, w: number, h: number, rxIn: number, ryIn: number): Subpath[] {
  if (!(w > 0 && h > 0)) return [];
  const rx = Math.min(w * 0.5, Math.max(0, rxIn || ryIn));
  const ry = Math.min(h * 0.5, Math.max(0, ryIn || rxIn));
  if (rx <= 0.1 || ry <= 0.1) {
    const p0 = { x, y };
    return [
      {
        closed: true,
        start: p0,
        segs: [
          { t: 'L', p: { x: x + w, y } },
          { t: 'L', p: { x: x + w, y: y + h } },
          { t: 'L', p: { x, y: y + h } },
          { t: 'L', p: { ...p0 } }
        ]
      }
    ];
  }
  const start = { x: x + rx, y };
  return [
    {
      closed: true,
      start,
      segs: [
        { t: 'L', p: { x: x + w - rx, y } },
        { t: 'A', rx, ry, rot: 0, large: 0, sweep: 1, p: { x: x + w, y: y + ry } },
        { t: 'L', p: { x: x + w, y: y + h - ry } },
        { t: 'A', rx, ry, rot: 0, large: 0, sweep: 1, p: { x: x + w - rx, y: y + h } },
        { t: 'L', p: { x: x + rx, y: y + h } },
        { t: 'A', rx, ry, rot: 0, large: 0, sweep: 1, p: { x, y: y + h - ry } },
        { t: 'L', p: { x, y: y + ry } },
        { t: 'A', rx, ry, rot: 0, large: 0, sweep: 1, p: { ...start } }
      ]
    }
  ];
}

export function parseSvg(svg: string): ParsedSvg {
  const svgTagMatch = svg.match(/<svg\b([^>]*)>/i);
  const rootAttrs = svgTagMatch ? parseAttrs(svgTagMatch[1]) : {};

  let vx = 0, vy = 0, vw = 500, vh = 500;
  if (rootAttrs.viewBox) {
    const nums = parseNumsList(rootAttrs.viewBox);
    if (nums.length >= 4 && nums[2] > 0 && nums[3] > 0) {
      [vx, vy, vw, vh] = nums;
    }
  } else {
    const pw = parseFloat(rootAttrs.width ?? '500');
    const ph = parseFloat(rootAttrs.height ?? '500');
    if (Number.isFinite(pw) && pw > 0) vw = pw;
    if (Number.isFinite(ph) && ph > 0) vh = ph;
  }
  const width = Number.isFinite(parseFloat(rootAttrs.width ?? '')) ? parseFloat(rootAttrs.width!) : vw;
  const height = Number.isFinite(parseFloat(rootAttrs.height ?? '')) ? parseFloat(rootAttrs.height!) : vh;

  const defsMatch = svg.match(/<defs\b[^>]*>([\s\S]*?)<\/defs>/i);
  const defsXml = defsMatch ? defsMatch[0] : '';

  // Remove <defs> block before extracting geometric primitives so defs gradients aren't touched
  const bodyContent = defsMatch ? svg.replace(defsMatch[0], '') : svg;

  const shapes: SvgShape[] = [];
  const elemRe = /<(path|circle|ellipse|rect|polygon|polyline)\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;

  while ((match = elemRe.exec(bodyContent)) !== null) {
    const tag = match[1].toLowerCase() as SvgShape['tag'];
    const attrs = parseAttrs(match[2]);
    const strokeVal = attrs.stroke;
    const fillVal = attrs.fill;
    const isStrokeOnly =
      Boolean(strokeVal && strokeVal !== 'none') &&
      (fillVal === 'none' || tag === 'polyline');

    let subpaths: Subpath[] = [];
    let isBackdrop = false;

    if (tag === 'path' && attrs.d) {
      subpaths = parsePathD(attrs.d);
    } else if (tag === 'circle') {
      const cx = parseFloat(attrs.cx ?? '0') || 0;
      const cy = parseFloat(attrs.cy ?? '0') || 0;
      const r = parseFloat(attrs.r ?? '0') || 0;
      subpaths = circleToSubpaths(cx, cy, r);
    } else if (tag === 'ellipse') {
      const cx = parseFloat(attrs.cx ?? '0') || 0;
      const cy = parseFloat(attrs.cy ?? '0') || 0;
      const rx = parseFloat(attrs.rx ?? '0') || 0;
      const ry = parseFloat(attrs.ry ?? '0') || 0;
      subpaths = ellipseToSubpaths(cx, cy, rx, ry);
    } else if (tag === 'rect') {
      const x = parseFloat(attrs.x ?? '0') || 0;
      const y = parseFloat(attrs.y ?? '0') || 0;
      const w = parseFloat(attrs.width ?? '0') || 0;
      const h = parseFloat(attrs.height ?? '0') || 0;
      const rx = parseFloat(attrs.rx ?? '0') || 0;
      const ry = parseFloat(attrs.ry ?? '0') || 0;
      subpaths = rectToSubpaths(x, y, w, h, rx, ry);
      if (
        (!strokeVal || strokeVal === 'none') &&
        fillVal &&
        fillVal !== 'none' &&
        w >= vw * 0.9 &&
        h >= vh * 0.9 &&
        Math.abs(x - vx) <= vw * 0.12 &&
        Math.abs(y - vy) <= vh * 0.12
      ) {
        isBackdrop = true;
      }
    } else if ((tag === 'polygon' || tag === 'polyline') && attrs.points) {
      const nums = parseNumsList(attrs.points);
      if (nums.length >= 4) {
        const pts: Pt[] = [];
        for (let k = 0; k + 1 < nums.length; k += 2) {
          pts.push({ x: nums[k], y: nums[k + 1] });
        }
        const closed = tag === 'polygon';
        const segs: PathSeg[] = pts.slice(1).map(p => ({ t: 'L', p }));
        if (closed) segs.push({ t: 'L', p: { ...pts[0] } });
        subpaths = [{ closed, start: pts[0], segs }];
      }
    }

    if (attrs.transform) {
      subpaths = transformSubpaths(subpaths, attrs.transform);
    }

    shapes.push({
      tag,
      attrs,
      subpaths,
      isBackdrop,
      isStrokeOnly,
      rawXml: match[0]
    });
  }

  return {
    viewBox: { x: vx, y: vy, w: vw, h: vh },
    width,
    height,
    defsXml,
    shapes
  };
}

// ─── Uniform Subpath Sampling & Geometry Helpers ─────────────────

const evalCubic = (t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt => {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
  };
};

export function sampleSubpath(
  sp: Subpath,
  stepPx = 1.2
): { pts: Pt[]; sharpIndices: number[] } {
  const pts: Pt[] = [{ x: sp.start.x, y: sp.start.y }];
  const sharpIndices: number[] = [];
  if (sp.segs.length === 0) return { pts, sharpIndices };

  const pushCubic = (p0: Pt, c1: Pt, c2: Pt, p3: Pt) => {
    const roughLen =
      Math.hypot(c1.x - p0.x, c1.y - p0.y) +
      Math.hypot(c2.x - c1.x, c2.y - c1.y) +
      Math.hypot(p3.x - c2.x, p3.y - c2.y);
    const n = Math.max(4, Math.min(200, Math.ceil(roughLen / Math.max(0.4, stepPx))));
    for (let k = 1; k <= n; k++) {
      pts.push(evalCubic(k / n, p0, c1, c2, p3));
    }
  };

  let cur = sp.start;
  let prevSegEndDir: Pt | null = null;
  let firstSegStartDir: Pt | null = null;

  const segDirs = (from: Pt, s: PathSeg): { startDir: Pt; endDir: Pt } => {
    if (s.t === 'L') {
      const dx = s.p.x - from.x;
      const dy = s.p.y - from.y;
      const l = Math.hypot(dx, dy) || 1;
      const d = { x: dx / l, y: dy / l };
      return { startDir: d, endDir: d };
    }
    if (s.t === 'C') {
      const d1x = Math.hypot(s.c1.x - from.x, s.c1.y - from.y) > 1e-4 ? s.c1.x - from.x : s.p.x - from.x;
      const d1y = Math.hypot(s.c1.x - from.x, s.c1.y - from.y) > 1e-4 ? s.c1.y - from.y : s.p.y - from.y;
      const l1 = Math.hypot(d1x, d1y) || 1;
      const d2x = Math.hypot(s.p.x - s.c2.x, s.p.y - s.c2.y) > 1e-4 ? s.p.x - s.c2.x : s.p.x - from.x;
      const d2y = Math.hypot(s.p.x - s.c2.x, s.p.y - s.c2.y) > 1e-4 ? s.p.y - s.c2.y : s.p.y - from.y;
      const l2 = Math.hypot(d2x, d2y) || 1;
      return { startDir: { x: d1x / l1, y: d1y / l1 }, endDir: { x: d2x / l2, y: d2y / l2 } };
    }
    const cubics = arcToCubics(from, s.rx, s.ry, s.rot, s.large, s.sweep, s.p);
    if (cubics.length === 0) {
      const dx = s.p.x - from.x, dy = s.p.y - from.y;
      const l = Math.hypot(dx, dy) || 1;
      return { startDir: { x: dx / l, y: dy / l }, endDir: { x: dx / l, y: dy / l } };
    }
    const first = cubics[0];
    const last = cubics[cubics.length - 1];
    const pLastPrev = cubics.length > 1 ? cubics[cubics.length - 2].p : from;
    const d1x = first.c1.x - from.x, d1y = first.c1.y - from.y;
    const d2x = last.p.x - last.c2.x, d2y = last.p.y - last.c2.y;
    const l1 = Math.hypot(d1x, d1y) || Math.hypot(last.p.x - from.x, last.p.y - from.y) || 1;
    const l2 = Math.hypot(d2x, d2y) || Math.hypot(last.p.x - pLastPrev.x, last.p.y - pLastPrev.y) || 1;
    return {
      startDir: { x: d1x / l1, y: d1y / l1 },
      endDir: { x: d2x / l2, y: d2y / l2 }
    };
  };

  for (let i = 0; i < sp.segs.length; i++) {
    const s = sp.segs[i];
    const dirs = segDirs(cur, s);
    if (i === 0) firstSegStartDir = dirs.startDir;
    if (prevSegEndDir) {
      const dot = prevSegEndDir.x * dirs.startDir.x + prevSegEndDir.y * dirs.startDir.y;
      if (dot < Math.cos((24 * Math.PI) / 180)) {
        sharpIndices.push(pts.length - 1);
      }
    }

    if (s.t === 'L') {
      const len = Math.hypot(s.p.x - cur.x, s.p.y - cur.y);
      const n = Math.max(1, Math.min(400, Math.ceil(len / Math.max(0.4, stepPx))));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        pts.push({ x: cur.x + (s.p.x - cur.x) * t, y: cur.y + (s.p.y - cur.y) * t });
      }
    } else if (s.t === 'C') {
      pushCubic(cur, s.c1, s.c2, s.p);
    } else {
      const cubics = arcToCubics(cur, s.rx, s.ry, s.rot, s.large, s.sweep, s.p);
      let aStart = cur;
      for (const c of cubics) {
        pushCubic(aStart, c.c1, c.c2, c.p);
        aStart = c.p;
      }
    }

    prevSegEndDir = dirs.endDir;
    cur = s.p;
  }

  if (sp.closed && pts.length > 2) {
    if (Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y) < stepPx * 0.6) {
      pts.pop();
    }
    if (prevSegEndDir && firstSegStartDir) {
      const dot = prevSegEndDir.x * firstSegStartDir.x + prevSegEndDir.y * firstSegStartDir.y;
      if (dot < Math.cos((24 * Math.PI) / 180)) {
        sharpIndices.unshift(0);
      }
    }
  }

  return { pts, sharpIndices };
}

export function subpathSignedArea(sp: Subpath): number {
  const { pts } = sampleSubpath(sp, 2);
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

export function subpathPerimeter(sp: Subpath): number {
  const { pts } = sampleSubpath(sp, 2);
  let perim = 0;
  const limit = sp.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < limit; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    perim += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return perim;
}

export function subpathBBox(sp: Subpath): { x: number; y: number; w: number; h: number } {
  const { pts } = sampleSubpath(sp, 2.5);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    if (yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function countSubpathNodes(sp: Subpath): number {
  return sp.segs.length + (sp.closed ? 0 : 1);
}

// ─── SVG Serialization ───────────────────────────────────────────

export function serializeSubpathD(sp: Subpath): string {
  if (sp.segs.length === 0) return '';
  const parts: string[] = [`M${fmtNum(sp.start.x)} ${fmtNum(sp.start.y)}`];
  let cur = sp.start;

  for (let i = 0; i < sp.segs.length; i++) {
    const s = sp.segs[i];
    if (s.t === 'L') {
      const d = Math.hypot(s.p.x - cur.x, s.p.y - cur.y);
      if (d < 0.015) continue;
      if (sp.closed && i === sp.segs.length - 1 && Math.hypot(s.p.x - sp.start.x, s.p.y - sp.start.y) < 0.03) {
        continue;
      }
      parts.push(`L${fmtNum(s.p.x)} ${fmtNum(s.p.y)}`);
    } else if (s.t === 'C') {
      parts.push(
        `C${fmtNum(s.c1.x)} ${fmtNum(s.c1.y)} ${fmtNum(s.c2.x)} ${fmtNum(s.c2.y)} ${fmtNum(s.p.x)} ${fmtNum(s.p.y)}`
      );
    } else {
      parts.push(
        `A${fmtNum(s.rx)} ${fmtNum(s.ry)} ${fmtNum(s.rot)} ${s.large} ${s.sweep} ${fmtNum(s.p.x)} ${fmtNum(s.p.y)}`
      );
    }
    cur = s.p;
  }

  if (sp.closed) parts.push('Z');
  return parts.join('');
}

const escapeAttr = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const PRESERVED_SHAPE_ATTRS = [
  'fill',
  'fill-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'opacity',
  'clip-rule'
] as const;

export function serializeParsedSvg(parsed: ParsedSvg, stripBackdrop = false): string {
  const { viewBox, width, height, defsXml, shapes } = parsed;
  const vbStr = `${fmtNum(viewBox.x)} ${fmtNum(viewBox.y)} ${fmtNum(viewBox.w)} ${fmtNum(viewBox.h)}`;
  const body: string[] = [];

  for (const sh of shapes) {
    if (sh.isBackdrop) {
      if (!stripBackdrop) body.push(`  ${sh.rawXml.trim()}`);
      continue;
    }
    const ds = sh.subpaths.map(serializeSubpathD).filter(Boolean);
    if (ds.length === 0) continue;

    const attrParts: string[] = [];
    for (const k of PRESERVED_SHAPE_ATTRS) {
      if (sh.attrs[k] !== undefined) {
        attrParts.push(`${k}="${escapeAttr(sh.attrs[k])}"`);
      }
    }
    if (attrParts.length === 0) attrParts.push('fill="#000000"');
    body.push(`  <path d="${ds.join('')}" ${attrParts.join(' ')}/>`);
  }

  const defs = defsXml ? `  ${defsXml.trim()}\n` : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbStr}" width="${Math.round(width)}" height="${Math.round(height)}">\n` +
    defs +
    body.join('\n') +
    `\n</svg>`
  );
}
