// Renders a LogoDoc into a clean, self-contained SVG string.
// Runs on the main thread in <1 ms so colour, style, stroke weight and corner
// rounding sliders update at 60 fps without re-tracing.

import { luminance, rgbToHex, shiftLightness, hexToRgb } from './color';
import type { Contour, LogoDoc, Pt, RenderOptions } from './types';

const fmt = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? '0' : String(r);
};

/** Converts a polygon's vertices into a path `d` with rounded corners of radius `rad`. */
function roundedPolygonD(pts: Pt[], rad: number): string {
  const m = pts.length;
  if (m < 3) return '';
  if (rad <= 0.25) {
    const clean: Pt[] = [pts[0]];
    for (let i = 1; i < m; i++) {
      const prev = clean[clean.length - 1];
      if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) >= 0.02) clean.push(pts[i]);
    }
    if (clean.length > 3 && Math.hypot(clean[clean.length - 1].x - clean[0].x, clean[clean.length - 1].y - clean[0].y) < 0.02) {
      clean.pop();
    }
    return (
      `M${fmt(clean[0].x)} ${fmt(clean[0].y)}` +
      clean.slice(1).map(p => `L${fmt(p.x)} ${fmt(p.y)}`).join('') +
      'Z'
    );
  }
  const cmds: string[] = [];
  for (let i = 0; i < m; i++) {
    const prev = pts[(i - 1 + m) % m];
    const cur = pts[i];
    const next = pts[(i + 1) % m];
    const v1 = { x: prev.x - cur.x, y: prev.y - cur.y };
    const v2 = { x: next.x - cur.x, y: next.y - cur.y };
    const l1 = Math.hypot(v1.x, v1.y), l2 = Math.hypot(v2.x, v2.y);
    const r = Math.min(rad, l1 * 0.45, l2 * 0.45);
    const p1 = { x: cur.x + (v1.x / l1) * r, y: cur.y + (v1.y / l1) * r };
    const p2 = { x: cur.x + (v2.x / l2) * r, y: cur.y + (v2.y / l2) * r };
    cmds.push(`${i === 0 ? 'M' : 'L'} ${fmt(p1.x)} ${fmt(p1.y)}`);
    cmds.push(`Q ${fmt(cur.x)} ${fmt(cur.y)} ${fmt(p2.x)} ${fmt(p2.y)}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

/** Rounds sharp L→L corners along an arbitrary contour when `roundPx > 0`, pruning redundant micro-segments. */
function contourToD(c: Contour, roundPx: number): string {
  if (c.prim?.type === 'polygon') {
    return roundedPolygonD(c.prim.pts, roundPx);
  }
  if (c.segs.length === 0) return '';

  if (c.closed && roundPx > 0.25 && c.segs.every(s => s.t === 'L')) {
    const pts: Pt[] = [c.start, ...c.segs.slice(0, -1).map(s => s.p)];
    if (pts.length >= 3) return roundedPolygonD(pts, roundPx);
  }

  const parts: string[] = [`M${fmt(c.start.x)} ${fmt(c.start.y)}`];
  let cur = c.start;
  for (let i = 0; i < c.segs.length; i++) {
    const s = c.segs[i];
    if (s.t === 'L') {
      // Skip degenerate zero-length line segments and redundant closing L back to start
      const d = Math.hypot(s.p.x - cur.x, s.p.y - cur.y);
      if (d < 0.02) continue;
      if (c.closed && i === c.segs.length - 1 && Math.hypot(s.p.x - c.start.x, s.p.y - c.start.y) < 0.05) {
        continue;
      }
      parts.push(`L${fmt(s.p.x)} ${fmt(s.p.y)}`);
    } else if (s.t === 'C') {
      parts.push(`C${fmt(s.c1.x)} ${fmt(s.c1.y)} ${fmt(s.c2.x)} ${fmt(s.c2.y)} ${fmt(s.p.x)} ${fmt(s.p.y)}`);
    } else if (s.t === 'A') {
      parts.push(`A${fmt(s.r)} ${fmt(s.r)} 0 ${s.large} ${s.sweep} ${fmt(s.p.x)} ${fmt(s.p.y)}`);
    }
    cur = s.p;
  }
  if (c.closed) parts.push('Z');
  return parts.join('');
}

function countSegs(c: Contour): number {
  if (c.prim?.type === 'circle' || c.prim?.type === 'ellipse') return 4;
  if (c.prim?.type === 'polygon') return c.prim.pts.length;
  return c.segs.length;
}

export interface RenderedSvg {
  svg: string;
  viewBox: { x: number; y: number; w: number; h: number };
  pathCount: number;
  nodeCount: number;
  byteSize: number;
}

export function renderSvg(doc: LogoDoc, opts: RenderOptions): RenderedSvg {
  const { bbox } = doc;
  const minDim = Math.min(bbox.w, bbox.h);
  const roundPx = (opts.cornerRounding / 100) * Math.max(4, minDim * 0.08);
  const isMono = opts.monochrome;
  const monoFg = opts.invertMono ? '#ffffff' : '#000000';
  const monoBg = opts.invertMono ? '#000000' : '#ffffff';

  // Compute viewBox (cropped to artwork with padding, or full source frame).
  let vx = 0, vy = 0, vw = doc.width, vh = doc.height;
  if (opts.style === 'emblem') {
    const cx = bbox.x + bbox.w / 2, cy = bbox.y + bbox.h / 2;
    const r = Math.max(bbox.w, bbox.h) * 0.78;
    vx = cx - r; vy = cy - r; vw = r * 2; vh = r * 2;
  } else if (opts.padding !== null) {
    // Square-ish balanced logo artboard when padding is enabled
    const pad = Math.max(bbox.w, bbox.h) * opts.padding;
    const side = Math.max(bbox.w, bbox.h) + pad * 2;
    const cx = bbox.x + bbox.w / 2;
    const cy = bbox.y + bbox.h / 2;
    vx = cx - side / 2;
    vy = cy - side / 2;
    vw = side;
    vh = side;
  }

  const defs: string[] = [];
  const body: string[] = [];
  let pathCount = 0;
  let nodeCount = 0;

  // Optional background rect
  const bg = isMono
    ? (opts.solidBackdrop ? monoBg : null)
    : (opts.background ?? (doc.background ? rgbToHex(doc.background) : null));

  if (bg && opts.style !== 'emblem') {
    body.push(`  <rect x="${fmt(vx)}" y="${fmt(vy)}" width="${fmt(vw)}" height="${fmt(vh)}" fill="${bg}"/>`);
  }

  // Emblem backdrop badge
  let emblemFgOverride: string | null = null;
  if (opts.style === 'emblem') {
    const firstLayer = doc.layers[0];
    const badgeCol = isMono
      ? monoFg
      : (opts.emblemColor ?? (firstLayer ? (opts.colors[firstLayer.id] ?? rgbToHex(firstLayer.color)) : '#000000'));
    const badgeLum = luminance(hexToRgb(badgeCol));
    emblemFgOverride = isMono ? monoBg : (badgeLum < 0.35 ? '#ffffff' : '#000000');
    const cx = vx + vw / 2, cy = vy + vh / 2, r = vw * 0.45;
    const shape = opts.emblemShape ?? 'circle';
    if (opts.solidBackdrop) {
      body.push(`  <rect x="${fmt(vx)}" y="${fmt(vy)}" width="${fmt(vw)}" height="${fmt(vh)}" fill="${emblemFgOverride}"/>`);
    }
    if (shape === 'circle') {
      body.push(`  <circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r)}" fill="${badgeCol}"/>`);
      body.push(`  <circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r * 0.91)}" fill="none" stroke="${emblemFgOverride}" stroke-width="${fmt(vw * 0.008)}"/>`);
    } else if (shape === 'rounded') {
      const s = r * 1.82, rx = s * 0.22;
      body.push(`  <rect x="${fmt(cx - s / 2)}" y="${fmt(cy - s / 2)}" width="${fmt(s)}" height="${fmt(s)}" rx="${fmt(rx)}" fill="${badgeCol}"/>`);
      const si = s * 0.9;
      body.push(`  <rect x="${fmt(cx - si / 2)}" y="${fmt(cy - si / 2)}" width="${fmt(si)}" height="${fmt(si)}" rx="${fmt(rx * 0.85)}" fill="none" stroke="${emblemFgOverride}" stroke-width="${fmt(vw * 0.008)}"/>`);
    } else {
      const top = cy - r * 0.92, bot = cy + r * 0.98, w2 = r * 0.86;
      const d = `M ${fmt(cx - w2)} ${fmt(top)} L ${fmt(cx + w2)} ${fmt(top)} L ${fmt(cx + w2)} ${fmt(cy + r * 0.05)} C ${fmt(cx + w2)} ${fmt(cy + r * 0.58)} ${fmt(cx + r * 0.35)} ${fmt(bot - r * 0.15)} ${fmt(cx)} ${fmt(bot)} C ${fmt(cx - r * 0.35)} ${fmt(bot - r * 0.15)} ${fmt(cx - w2)} ${fmt(cy + r * 0.58)} ${fmt(cx - w2)} ${fmt(cy + r * 0.05)} Z`;
      body.push(`  <path d="${d}" fill="${badgeCol}"/>`);
    }
    pathCount += 2;
    nodeCount += 8;
  }

  const baseOutlineW = Math.max(1.6, Math.min(bbox.w, bbox.h) * 0.018) * opts.strokeScale;

  // Buffer consecutive same-paint filled paths to minimize SVG DOM nodes while preserving painter's z-order
  let pendingFillPaint: string | null = null;
  let pendingFillAttr = '';
  let pendingFillRule = '';
  let pendingFillDs: string[] = [];

  const flushPendingFill = () => {
    if (pendingFillPaint && pendingFillDs.length > 0) {
      body.push(`  <path d="${pendingFillDs.join('')}" ${pendingFillAttr}${pendingFillRule}/>`);
      pathCount++;
    }
    pendingFillPaint = null;
    pendingFillAttr = '';
    pendingFillRule = '';
    pendingFillDs = [];
  };

  doc.layers.forEach((layer, idx) => {
    const rawHex = opts.colors[layer.id] ?? rgbToHex(layer.color);
    let hex: string;
    if (isMono) {
      hex = opts.style === 'emblem' && emblemFgOverride ? emblemFgOverride : monoFg;
    } else if (opts.style === 'silhouette') {
      hex = opts.colors[doc.layers[0].id] ?? '#000000';
    } else if (opts.style === 'emblem' && doc.layers.length === 1 && emblemFgOverride) {
      hex = emblemFgOverride;
    } else if (opts.style === 'emblem' && idx === 0 && doc.layers.length > 1 && emblemFgOverride) {
      hex = emblemFgOverride;
    } else {
      hex = rawHex;
    }

    let paint = hex;
    if (!isMono && opts.style === 'gradient') {
      const gid = `grad-${layer.id}`;
      const hi = shiftLightness(hex, 0.12);
      const lo = shiftLightness(hex, -0.1);
      defs.push(
        `    <linearGradient id="${gid}" x1="0%" y1="0%" x2="100%" y2="100%">` +
        `<stop offset="0%" stop-color="${hi}"/>` +
        `<stop offset="100%" stop-color="${lo}"/>` +
        `</linearGradient>`
      );
      paint = `url(#${gid})`;
    }

    // 1. Filled contours
    if (layer.fills.length > 0) {
      const single = layer.fills.length === 1 && !layer.fills[0].hole ? layer.fills[0].prim : undefined;
      const isOutline = opts.style === 'outline';
      const fillAttr = isOutline
        ? `fill="none" stroke="${paint}" stroke-width="${fmt(baseOutlineW)}" stroke-linejoin="round" stroke-linecap="round"`
        : `fill="${paint}"`;

      if (single?.type === 'circle') {
        flushPendingFill();
        body.push(`  <circle cx="${fmt(single.cx)}" cy="${fmt(single.cy)}" r="${fmt(single.r)}" ${fillAttr}/>`);
        pathCount++;
        nodeCount += 4;
      } else if (single?.type === 'ellipse') {
        flushPendingFill();
        const tr = Math.abs(single.rot) > 0.2 ? ` transform="rotate(${fmt(single.rot)} ${fmt(single.cx)} ${fmt(single.cy)})"` : '';
        body.push(`  <ellipse cx="${fmt(single.cx)}" cy="${fmt(single.cy)}" rx="${fmt(single.rx)}" ry="${fmt(single.ry)}"${tr} ${fillAttr}/>`);
        pathCount++;
        nodeCount += 4;
      } else {
        const ds: string[] = [];
        for (const c of layer.fills) {
          const d = contourToD(c, roundPx);
          if (d) { ds.push(d); nodeCount += countSegs(c); }
        }
        if (ds.length) {
          const rule = isOutline ? '' : ' fill-rule="evenodd"';
          if (pendingFillPaint === paint && pendingFillAttr === fillAttr && pendingFillRule === rule) {
            pendingFillDs.push(...ds);
          } else {
            flushPendingFill();
            pendingFillPaint = paint;
            pendingFillAttr = fillAttr;
            pendingFillRule = rule;
            pendingFillDs = ds;
          }
        }
      }
    }

    // 2. Centre-line strokes
    if (layer.strokes.length > 0) {
      flushPendingFill();
      const sw = Math.max(1.2, layer.strokeWidth * opts.strokeScale);
      const ds: string[] = [];
      for (const s of layer.strokes) {
        const d = contourToD(s, roundPx);
        if (d) { ds.push(d); nodeCount += countSegs(s); }
      }
      if (ds.length) {
        body.push(
          `  <path d="${ds.join('')}" fill="none" stroke="${paint}" stroke-width="${fmt(sw)}" stroke-linecap="round" stroke-linejoin="round"/>`
        );
        pathCount++;
      }
    }
  });
  flushPendingFill();

  const vb = `${fmt(vx)} ${fmt(vy)} ${fmt(vw)} ${fmt(vh)}`;
  const defsBlock = defs.length ? `  <defs>\n${defs.join('\n')}\n  </defs>\n` : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${Math.round(vw)}" height="${Math.round(vh)}">\n` +
    defsBlock +
    body.join('\n') +
    `\n</svg>`;

  return {
    svg,
    viewBox: { x: vx, y: vy, w: vw, h: vh },
    pathCount,
    nodeCount,
    byteSize: new Blob([svg]).size
  };
}

// ─── Curated colour palettes (available when B&W lock is turned off) ───

export interface SwatchPreset {
  id: string;
  name: string;
  colors: string[];
}

export const SWATCH_PRESETS: SwatchPreset[] = [
  { id: 'ink', name: 'Black & White', colors: ['#000000', '#ffffff'] },
  { id: 'bauhaus', name: 'Bauhaus', colors: ['#181818', '#d9381e', '#1d4ed8', '#eab308'] },
  { id: 'swiss', name: 'Swiss Int.', colors: ['#111111', '#ff3b00', '#dedad2', '#75726b'] },
  { id: 'atelier', name: 'Atelier', colors: ['#1f2421', '#c8553d', '#588b8b', '#f2d0a9'] },
  { id: 'nordic', name: 'Nordic Pine', colors: ['#132a13', '#31572c', '#90a955', '#ecf39e'] },
  { id: 'cobalt', name: 'Cobalt', colors: ['#0b1d51', '#2541b2', '#6495ed', '#f3f1eb'] }
];
