/**
 * End-to-End 3-Preset Verification Suite
 * 1. Sharp Typography (Logo / Line Art)
 * 2. Curved Multi-Color Illustration (Flat Illustration — Stacked Gap-Free)
 * 3. Noisy JPEG Photo / Shaded Artwork (Detailed Photo)
 */

import { vectorizeImage } from '../src/engine/vectorize';
import { renderSvg } from '../src/engine/render';
import {
  DEFAULT_ILLUSTRATION_SETTINGS,
  DEFAULT_LOGO_SETTINGS,
  type Contour,
  type LogoDoc,
  type Pt
} from '../src/engine/types';

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`VERIFICATION FAILED: ${msg}`);
}

function evalCubic(t: number, p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt {
  const s = 1 - t;
  return {
    x: s * s * s * p0.x + 3 * s * s * t * p1.x + 3 * s * t * t * p2.x + t * t * t * p3.x,
    y: s * s * s * p0.y + 3 * s * s * t * p1.y + 3 * s * t * t * p2.y + t * t * t * p3.y
  };
}

function denseContour(c: Contour): Pt[] {
  const pts: Pt[] = [c.start];
  let cur = c.start;
  for (const s of c.segs) {
    if (s.t === 'C') {
      for (let k = 1; k <= 24; k++) pts.push(evalCubic(k / 24, cur, s.c1, s.c2, s.p));
    } else {
      pts.push(s.p);
    }
    cur = s.p;
  }
  return pts;
}

function rasterizeLayer(fills: Contour[], w: number, h: number): Uint8Array {
  const polys = fills.map(denseContour);
  const mask = new Uint8Array(w * h);
  const xs: number[] = [];
  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    xs.length = 0;
    for (const P of polys) {
      for (let i = 0; i < P.length; i++) {
        const a = P[i], b = P[(i + 1) % P.length];
        if ((a.y > py) !== (b.y > py)) {
          xs.push(((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x);
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
      const x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = x0; x <= x1; x++) mask[y * w + x] = 1;
    }
  }
  return mask;
}

function pip(px: number, py: number, pts: Pt[]): boolean {
  let ins = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > py) !== (b.y > py) && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) ins = !ins;
  }
  return ins;
}

// ─── CASE 1: Sharp Typography ("A" + "O" crisp monogram) ─────────
{
  const W = 400, H = 260;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const gt = new Uint8Array(W * H);

  const aOuter: Pt[] = [
    { x: 115, y: 36 }, { x: 192, y: 224 }, { x: 160, y: 224 }, { x: 143, y: 180 },
    { x: 87, y: 180 }, { x: 70, y: 224 }, { x: 38, y: 224 }
  ];
  const aHole: Pt[] = [{ x: 115, y: 82 }, { x: 134, y: 152 }, { x: 96, y: 152 }];

  const hit = (x: number, y: number) => {
    const inA = pip(x, y, aOuter) && !pip(x, y, aHole);
    const rO = Math.hypot((x - 285) / 76, (y - 130) / 94);
    const inO = rO <= 1.0 && Math.hypot((x - 285) / 46, (y - 130) / 64) >= 1.0;
    return inA || inO;
  };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      gt[y * W + x] = hit(x + 0.5, y + 0.5) ? 1 : 0;
      let s = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) if (hit(x + (i + 0.5) / 3, y + (j + 0.5) / 3)) s++;
      const v = Math.round(255 - (s / 9) * 245);
      const p = (y * W + x) * 4;
      rgba[p] = rgba[p + 1] = rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }

  const doc = vectorizeImage(rgba, W, H, { ...DEFAULT_LOGO_SETTINGS, autoIsolateSign: false });
  const mask = rasterizeLayer(doc.layers[0]?.fills ?? [], W, H);
  let inter = 0, uni = 0;
  for (let i = 0; i < gt.length; i++) if (gt[i] || mask[i]) { uni++; if (gt[i] && mask[i]) inter++; }
  const iou = inter / uni;
  const rendered = renderSvg(doc, {
    style: 'flat', colors: {}, monochrome: true, invertMono: false,
    solidBackdrop: true, strokeScale: 1, cornerRounding: 0, background: null, padding: 0.1
  });
  console.log(`Case 1 (Sharp Typography - Logo/Line Art): IoU ${(iou * 100).toFixed(2)}% | paths ${rendered.pathCount} | nodes ${rendered.nodeCount} | ${(rendered.byteSize / 1024).toFixed(2)} KB | ${doc.timeMs}ms`);
  assert(iou >= 0.985, `Expected typography IoU >= 98.5%, got ${(iou * 100).toFixed(2)}%`);
  assert(rendered.nodeCount <= 36, `Expected compact nodes <= 36, got ${rendered.nodeCount}`);
  assert(!rendered.svg.includes('NaN'), 'Typography SVG has no NaN');
}

// ─── CASE 2: Curved 4-Color Illustration (Flat Illustration, Stacked Gap-Free) ───
{
  const W = 360, H = 360;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const fgGt = new Uint8Array(W * H);

  const colorAt = (x: number, y: number): [number, number, number] => {
    const dx = x - 180, dy = y - 180;
    const r = Math.hypot(dx, dy);
    if (r > 138) return [255, 255, 255]; // white background
    // Inner dark emblem center
    if (Math.hypot(x - 180, y - 150) <= 34) return [24, 30, 44];
    // Gold sun circle
    if (Math.hypot(x - 180, y - 150) <= 68) return [242, 184, 48];
    // Lower coral wave overlapping cobalt disc
    const waveY = 205 + Math.sin((x - 42) / 48) * 26;
    if (y >= waveY) return [224, 78, 62];
    // Cobalt disc
    return [34, 88, 198];
  };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      fgGt[y * W + x] = Math.hypot(x + 0.5 - 180, y + 0.5 - 180) <= 138 ? 1 : 0;
      let sr = 0, sg = 0, sb = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
        const [r, g, b] = colorAt(x + (i + 0.5) / 3, y + (j + 0.5) / 3);
        sr += r; sg += g; sb += b;
      }
      const p = (y * W + x) * 4;
      rgba[p] = Math.round(sr / 9);
      rgba[p + 1] = Math.round(sg / 9);
      rgba[p + 2] = Math.round(sb / 9);
      rgba[p + 3] = 255;
    }
  }

  const doc = vectorizeImage(rgba, W, H, {
    ...DEFAULT_ILLUSTRATION_SETTINGS,
    colors: 4,
    removeBackground: true,
    topology: 'stacked'
  });

  // Paint all stacked layers back-to-front and verify ZERO hairline gaps inside the disc interior!
  const covered = new Uint8Array(W * H);
  for (const layer of doc.layers) {
    const lm = rasterizeLayer(layer.fills, W, H);
    for (let i = 0; i < lm.length; i++) if (lm[i]) covered[i] = 1;
  }
  let interiorGaps = 0;
  let inter = 0, uni = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (fgGt[p] || covered[p]) { uni++; if (fgGt[p] && covered[p]) inter++; }
      // Check strictly inside radius <= 134 for any uncovered hairline cracks between touching colour regions
      if (Math.hypot(x + 0.5 - 180, y + 0.5 - 180) <= 134 && !covered[p]) interiorGaps++;
    }
  }
  const iou = inter / uni;
  const rendered = renderSvg(doc, {
    style: 'flat', colors: {}, monochrome: false, invertMono: false,
    solidBackdrop: false, strokeScale: 1, cornerRounding: 0, background: null, padding: null
  });
  console.log(`Case 2 (4-Color Illustration - Stacked): IoU ${(iou * 100).toFixed(2)}% | interior hairline gaps: ${interiorGaps} | layers ${doc.layers.length} | nodes ${rendered.nodeCount} | ${doc.timeMs}ms`);
  assert(interiorGaps === 0, `Expected 0 interior hairline gaps in stacked mode, got ${interiorGaps}`);
  assert(iou >= 0.985, `Expected multi-color illustration IoU >= 98.5%, got ${(iou * 100).toFixed(2)}%`);
  assert(doc.layers.length === 4, `Expected 4 colour layers (no AA halo clusters), got ${doc.layers.length}`);
}

// ─── CASE 3: Noisy JPEG Photo / Shaded Poster (Detailed Photo preset) ───
{
  const W = 320, H = 320;
  const rgba = new Uint8ClampedArray(W * H * 4);
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Smooth sky gradient + mountain silhouette + sun + simulated 8x8 JPEG block ringing + noise
      const t = y / H;
      let r = 40 + t * 140;
      let g = 85 + t * 110;
      let b = 175 + t * 45;
      if (Math.hypot(x - 225, y - 82) <= 36) { r = 248; g = 212; b = 104; }
      const mtnY = 195 - Math.max(0, 75 - Math.abs(x - 115) * 0.85) - Math.max(0, 55 - Math.abs(x - 235) * 0.7);
      if (y >= mtnY) { r = 34; g = 48; b = 66; }

      // Add synthetic 8×8 JPEG block offset + Gaussian sensor grain
      const bx = (x >> 3) * 31 + (y >> 3) * 17;
      const blockBias = ((bx % 9) - 4) * 1.4;
      const grain = (rand() + rand() - 1) * 12;
      const p = (y * W + x) * 4;
      rgba[p] = Math.max(0, Math.min(255, Math.round(r + blockBias + grain)));
      rgba[p + 1] = Math.max(0, Math.min(255, Math.round(g + blockBias + grain)));
      rgba[p + 2] = Math.max(0, Math.min(255, Math.round(b + blockBias + grain)));
      rgba[p + 3] = 255;
    }
  }

  const doc: LogoDoc = vectorizeImage(rgba, W, H, {
    ...DEFAULT_ILLUSTRATION_SETTINGS,
    colors: 10,
    removeBackground: false,
    denoise: 62
  });
  const covered = new Uint8Array(W * H);
  for (const layer of doc.layers) {
    const lm = rasterizeLayer(layer.fills, W, H);
    for (let i = 0; i < lm.length; i++) if (lm[i]) covered[i] = 1;
  }
  let uncovered = 0;
  for (let y = 4; y < H - 4; y++) for (let x = 4; x < W - 4; x++) if (!covered[y * W + x]) uncovered++;

  const rendered = renderSvg(doc, {
    style: 'flat', colors: {}, monochrome: false, invertMono: false,
    solidBackdrop: false, strokeScale: 1, cornerRounding: 0, background: null, padding: null
  });
  console.log(`Case 3 (Noisy JPEG Scene - Illustration Mode): layers ${doc.layers.length} | uncovered interior cracks: ${uncovered} | paths ${rendered.pathCount} | nodes ${rendered.nodeCount} | ${(rendered.byteSize / 1024).toFixed(1)} KB | ${doc.timeMs}ms`);
  assert(uncovered === 0, `Expected 0 uncovered cracks in stacked noisy trace, got ${uncovered}`);
  assert(doc.layers.length >= 4 && doc.layers.length <= 10, `Expected 4..10 denoised colour layers, got ${doc.layers.length}`);
  assert(rendered.nodeCount <= 900, `Expected denoised node budget <= 900 across 10 layers, got ${rendered.nodeCount}`);
  assert(rendered.byteSize <= 25 * 1024, `Expected compact SVG <= 25 KB, got ${(rendered.byteSize / 1024).toFixed(1)} KB`);
  assert(doc.timeMs < 2000, `Expected fast execution < 2000ms, got ${doc.timeMs}ms`);
}

// ─── CASE 4: Thin-Outline Cartoon Illustration (Auto colors: 0) ──
{
  const W = 360, H = 360;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const fgGt = new Uint8Array(W * H);
  const outlineGt = new Uint8Array(W * H);

  const colorAt = (x: number, y: number): [number, number, number] => {
    const dOuter = Math.hypot(x - 180, y - 180);
    if (dOuter > 128) return [255, 255, 255]; // white backdrop
    // 2.2px dark ink outer border & internal divider lines
    if (dOuter >= 125.6) return [20, 20, 20];
    const dHeart = Math.hypot(x - 180, y - 142);
    if (dHeart >= 41.8 && dHeart <= 44.2) return [20, 20, 20];
    if (Math.abs(y - 208) <= 1.2 && dOuter <= 126) return [20, 20, 20];
    // Crimson inner badge
    if (dHeart < 41.8) return [220, 48, 64];
    // Warm gold upper fill vs cobalt lower fill
    if (y < 208) return [246, 198, 72];
    return [36, 98, 214];
  };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [cr, cg, cb] = colorAt(x + 0.5, y + 0.5);
      fgGt[y * W + x] = cr === 255 && cg === 255 && cb === 255 ? 0 : 1;
      outlineGt[y * W + x] = cr === 20 && cg === 20 && cb === 20 ? 1 : 0;
      let sr = 0, sg = 0, sb = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const [r, g, b] = colorAt(x + (i + 0.5) / 2, y + (j + 0.5) / 2);
        sr += r; sg += g; sb += b;
      }
      const p = (y * W + x) * 4;
      rgba[p] = Math.round(sr / 4);
      rgba[p + 1] = Math.round(sg / 4);
      rgba[p + 2] = Math.round(sb / 4);
      rgba[p + 3] = 255;
    }
  }

  const doc = vectorizeImage(rgba, W, H, {
    ...DEFAULT_ILLUSTRATION_SETTINGS,
    colors: 0
  });
  const covered = new Uint8Array(W * H);
  for (const layer of doc.layers) {
    const lm = rasterizeLayer(layer.fills, W, H);
    for (let i = 0; i < lm.length; i++) if (lm[i]) covered[i] = 1;
  }
  const darkLayer = [...doc.layers].sort((a, b) => (a.color.r + a.color.g + a.color.b) - (b.color.r + b.color.g + b.color.b))[0];
  const darkMask = darkLayer ? rasterizeLayer(darkLayer.fills, W, H) : new Uint8Array(W * H);

  let inter = 0, uni = 0, interiorGaps = 0, outTotal = 0, outHit = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (fgGt[p] || covered[p]) { uni++; if (fgGt[p] && covered[p]) inter++; }
      if (Math.hypot(x + 0.5 - 180, y + 0.5 - 180) <= 124 && !covered[p]) interiorGaps++;
      if (outlineGt[p]) {
        outTotal++;
        // Check 1px tolerance around thin 2px ink line
        let hit = false;
        for (let dy = -1; dy <= 1 && !hit; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = y + dy, xx = x + dx;
            if (yy >= 0 && yy < H && xx >= 0 && xx < W && darkMask[yy * W + xx]) { hit = true; break; }
          }
        }
        if (hit) outHit++;
      }
    }
  }
  const iou = inter / uni;
  const outlineRecall = outHit / Math.max(1, outTotal);
  console.log(
    `Case 4 (Thin-Outline Illustration - Auto Colors): IoU ${(iou * 100).toFixed(2)}% | ` +
    `layers ${doc.layers.length} | outline recall ${(outlineRecall * 100).toFixed(1)}% | gaps ${interiorGaps} | ${doc.timeMs}ms`
  );
  assert(doc.layers.length === 4, `Case 4: expected 4 foreground colours (including thin dark outline), got ${doc.layers.length}`);
  assert(interiorGaps === 0, `Case 4: expected 0 hairline gaps, got ${interiorGaps}`);
  assert(iou >= 0.985, `Case 4: expected IoU >= 98.5%, got ${(iou * 100).toFixed(2)}%`);
  assert(outlineRecall >= 0.88, `Case 4: expected thin 2px outline recall >= 88%, got ${(outlineRecall * 100).toFixed(1)}%`);
}

// ─── CASE 5: Full-Bleed Landscape Illustration (removeBackground: true guard) ───
{
  const W = 320, H = 320;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 82, g = 166, b = 238; // sky across top
      if (Math.hypot(x - 240, y - 76) <= 34) { r = 250; g = 210; b = 64; } // sun
      const mtn1 = 200 - Math.max(0, 90 - Math.abs(x - 105) * 0.9);
      const mtn2 = 215 - Math.max(0, 75 - Math.abs(x - 235) * 0.8);
      if (y >= Math.min(mtn1, mtn2)) { r = 38; g = 64; b = 92; } // mountains
      if (y >= 248 + Math.sin(x * 0.04) * 10) { r = 46; g = 148; b = 86; } // green grass bottom
      const p = (y * W + x) * 4;
      rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b; rgba[p + 3] = 255;
    }
  }
  const doc = vectorizeImage(rgba, W, H, {
    ...DEFAULT_ILLUSTRATION_SETTINGS,
    removeBackground: true
  });
  const covered = new Uint8Array(W * H);
  for (const layer of doc.layers) {
    const lm = rasterizeLayer(layer.fills, W, H);
    for (let i = 0; i < lm.length; i++) if (lm[i]) covered[i] = 1;
  }
  let uncovered = 0;
  for (let y = 4; y < H - 4; y++) for (let x = 4; x < W - 4; x++) if (!covered[y * W + x]) uncovered++;
  console.log(`Case 5 (Full-Bleed Landscape - Frame Guard): layers ${doc.layers.length} | uncovered interior pixels: ${uncovered} | ${doc.timeMs}ms`);
  assert(uncovered === 0, `Case 5: full-bleed sky must NOT be deleted when removeBackground=true (uncovered=${uncovered})`);
  assert(doc.layers.length >= 4, `Case 5: expected >= 4 layers preserved, got ${doc.layers.length}`);
}

console.log('\nALL 5 ILLUSTRATION & PRESET VERIFICATION CHECKS PASSED');
