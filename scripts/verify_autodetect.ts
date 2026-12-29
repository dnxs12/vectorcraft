/**
 * Comprehensive 10-Case Auto-Detect & Vectorizer Integration Verification
 * Tests archetype classification, edge-case safeguards, parameter mapping,
 * execution speed (< 30ms), and end-to-end vectorizeImage quality.
 */

import { analyzeImageBuffer } from '../src/engine/autoDetect';
import { vectorizeImage } from '../src/engine/vectorize';
import { renderSvg } from '../src/engine/render';
import type { Contour, Pt } from '../src/engine/types';

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`AUTODETECT VERIFICATION FAILED: ${msg}`);
}

function pip(px: number, py: number, pts: Pt[]): boolean {
  let ins = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > py) !== (b.y > py) && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) ins = !ins;
  }
  return ins;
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

function logCase(name: string, res: ReturnType<typeof analyzeImageBuffer>) {
  const m = res.metrics;
  console.log(
    `${name}: arch=${res.archetype} ("${res.label}") colors=${res.settings.colors} denoise=${res.settings.denoise} isolate=${res.settings.autoIsolateSign} | ` +
      `noise=${m.noiseSigma.toFixed(2)} blk=${m.jpegBlockiness.toFixed(2)} ent=${m.colorEntropy.toFixed(2)} ` +
      `grad=${m.trueSmoothGradientRatio.toFixed(2)} cov=${m.topPeakCoverage.toFixed(2)} fgPeaks=${m.fgPeakCount} uniq=${m.uniqueQuantizedColors} ${res.timeMs}ms`
  );
  assert(res.timeMs < 50, `${name}: expected fast analysis < 50ms, got ${res.timeMs}ms`);
}

// ─── CASE 1: Sharp B&W Typography ("AO") ──────────────────────────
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
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 01 (Sharp Typography)', det);
  assert(det.archetype === 'monochrome', `Case 01: expected monochrome, got ${det.archetype}`);
  assert(det.settings.autoIsolateSign === false, 'Case 01: clean typography should not isolate');
  assert((det.settings.denoise ?? -1) === 0, `Case 01: expected denoise 0, got ${det.settings.denoise}`);

  const doc = vectorizeImage(rgba, W, H, det.settings);
  const mask = rasterizeLayer(doc.layers[0]?.fills ?? [], W, H);
  let inter = 0, uni = 0;
  for (let i = 0; i < gt.length; i++) if (gt[i] || mask[i]) { uni++; if (gt[i] && mask[i]) inter++; }
  const iou = inter / uni;
  assert(iou >= 0.985, `Case 01: end-to-end IoU expected >= 98.5%, got ${(iou * 100).toFixed(2)}%`);
}

// ─── CASE 2: Hand-drawn cobalt compass on uneven warm gradient paper ─
{
  const W = 400, H = 400;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const starPts: Pt[] = [
    [200, 84], [223, 177], [316, 201], [222, 224],
    [199, 316], [176, 223], [84, 199], [178, 177]
  ].map(([x, y]) => ({ x, y }));

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = (x + y) / (W + H);
      // Warm paper gradient from #f4f0e4 to #b8b09c + subtle grain
      const grain = ((((x * 73856093) ^ (y * 19349663)) & 7) - 3) * 1.1;
      const pr = Math.round(244 * (1 - t) + 184 * t + grain);
      const pg = Math.round(240 * (1 - t) + 176 * t + grain);
      const pb = Math.round(228 * (1 - t) + 156 * t + grain);

      const dx = x - 200, dy = y - 200;
      const ang = Math.atan2(dy, dx);
      const rOuter = 138 + 2.2 * Math.sin(ang * 6 + 0.3);
      const rInner = 119 + 1.9 * Math.sin(ang * 5 - 0.5);
      const r = Math.hypot(dx, dy);
      const inRing = r <= rOuter && r >= rInner;
      const inStar = pip(x, y, starPts) && r >= 23;
      const ink = inRing || inStar;

      const p = (y * W + x) * 4;
      rgba[p] = ink ? 24 : clampByte(pr);
      rgba[p + 1] = ink ? 36 : clampByte(pg);
      rgba[p + 2] = ink ? 71 : clampByte(pb);
      rgba[p + 3] = 255;
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 02 (Gradient Paper Sketch)', det);
  assert(det.archetype === 'monochrome', `Case 02: expected monochrome, got ${det.archetype}`);
  assert(det.settings.autoIsolateSign === true, 'Case 02: expected autoIsolateSign === true');
  assert(det.settings.flattenLighting === true, 'Case 02: expected flattenLighting === true');
}

// ─── CASE 3: Scrambled notebook page with dark vignette & scribbles ─
{
  const W = 400, H = 340;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const grad = Math.sin((x / W) * Math.PI) * 12 - (y / H) * 14;
      const v = clampByte(Math.round(240 + grad));
      let r = v, g = v, b = Math.max(0, v - 4);
      // Dark desk border top-left
      if (x < 45 && y < 32) { r = g = b = 55; }
      // Ruled lines
      if (y % 48 === 0 && x > 15 && x < W - 15) { r = g = b = 212; }
      // Left corner scribble + right bottom scribble
      if (Math.hypot(x - 62, y - 95) < 28 && Math.abs(Math.sin(x * 0.25) * 12 - (y - 95)) < 3) { r = g = b = 34; }
      if (x > 310 && y > 260 && Math.abs((x - 310) - (y - 260)) < 3) { r = g = b = 36; }
      // Main centered logo ring
      const dist = Math.hypot(x - 220, y - 165);
      if (dist >= 34 && dist <= 54) { r = g = b = 18; }
      const p = (y * W + x) * 4;
      rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b; rgba[p + 3] = 255;
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 03 (Scrambled Paper)', det);
  assert(det.archetype === 'monochrome', `Case 03: expected monochrome, got ${det.archetype}`);
  assert(det.settings.autoIsolateSign === true, 'Case 03: expected autoIsolateSign === true');
}

// ─── CASE 4: Inverted white emblem on dark background ───────────────
{
  const W = 320, H = 320;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const hit = (x: number, y: number) => {
    const r = Math.hypot(x - 160, y - 160);
    const outer = r <= 96;
    const bite = Math.hypot(x - 196, y - 144) <= 68;
    return outer && !bite;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) if (hit(x + (i + 0.5) / 3, y + (j + 0.5) / 3)) s++;
      const cov = s / 9;
      const p = (y * W + x) * 4;
      rgba[p] = Math.round(13 * (1 - cov) + 250 * cov);
      rgba[p + 1] = Math.round(15 * (1 - cov) + 250 * cov);
      rgba[p + 2] = Math.round(20 * (1 - cov) + 252 * cov);
      rgba[p + 3] = 255;
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 04 (Inverted White Emblem)', det);
  assert(det.archetype === 'monochrome', `Case 04: expected monochrome, got ${det.archetype}`);
  assert(det.settings.invertMono === true, 'Case 04: expected invertMono === true');
}

// ─── CASE 5: Anti-aliased 3-color flat geometric emblem ────────────
{
  const W = 360, H = 360;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const hexPts: Pt[] = Array.from({ length: 6 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    return { x: 180 + 132 * Math.cos(a), y: 180 + 132 * Math.sin(a) };
  });
  const chevPts: Pt[] = [
    { x: 96, y: 210 }, { x: 180, y: 168 }, { x: 264, y: 210 },
    { x: 264, y: 245 }, { x: 180, y: 203 }, { x: 96, y: 245 }
  ];
  const colorAt = (x: number, y: number): [number, number, number] => {
    if (pip(x, y, chevPts)) return [200, 85, 61];
    if (Math.hypot(x - 180, y - 142) <= 50) return [224, 159, 62];
    if (pip(x, y, hexPts)) return [21, 38, 32];
    return [243, 241, 234];
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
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
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 05 (3-Color Flat Emblem)', det);
  assert(det.archetype === 'flat-logo', `Case 05: expected flat-logo, got ${det.archetype}`);
  assert(det.settings.colors === 3, `Case 05: expected colors === 3, got ${det.settings.colors}`);
  assert(det.settings.monochrome === false, 'Case 05: expected monochrome === false');
  assert(det.settings.autoIsolateSign === false, 'Case 05: expected autoIsolateSign === false');

  const doc = vectorizeImage(rgba, W, H, det.settings);
  assert(doc.layers.length === 3, `Case 05: expected 3 traced layers, got ${doc.layers.length}`);
  const expectedCols: [number, number, number][] = [
    [21, 38, 32],
    [200, 85, 61],
    [224, 159, 62]
  ];
  for (const exp of expectedCols) {
    const matched = doc.layers.some(
      l => Math.abs(l.color.r - exp[0]) <= 3 && Math.abs(l.color.g - exp[1]) <= 3 && Math.abs(l.color.b - exp[2]) <= 3
    );
    assert(matched, `Case 05: expected exact unblurred color (${exp.join(',')})`);
  }
}

// ─── CASE 6: Transparent PNG 4-color icon with AA alpha fringe ─────
{
  const W = 320, H = 320;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let cov = 0;
      let sr = 0, sg = 0, sb = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
        const px = x + (i + 0.5) / 3, py = y + (j + 0.5) / 3;
        const ax = Math.max(0, Math.abs(px - 160) - 92);
        const ay = Math.max(0, Math.abs(py - 160) - 92);
        if (Math.hypot(ax, ay) <= 28) {
          cov++;
          if (Math.hypot(px - 160, py - 196) <= 32) { sr += 239; sg += 68; sb += 68; }
          else if (py > 152 && Math.abs(px - 160) <= 68) { sr += 16; sg += 185; sb += 129; }
          else if (Math.hypot(px - 160, py - 118) <= 40) { sr += 245; sg += 158; sb += 11; }
          else { sr += 29; sg += 78; sb += 216; }
        }
      }
      const p = (y * W + x) * 4;
      if (cov > 0) {
        rgba[p] = Math.round(sr / cov);
        rgba[p + 1] = Math.round(sg / cov);
        rgba[p + 2] = Math.round(sb / cov);
        rgba[p + 3] = Math.round((cov / 9) * 255);
      } else {
        rgba[p + 3] = 0;
      }
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 06 (Transparent 4-Color Icon)', det);
  assert(det.archetype === 'flat-logo', `Case 06: expected flat-logo, got ${det.archetype}`);
  assert(det.metrics.hasTransparency === true, 'Case 06: expected hasTransparency === true');
  assert(det.settings.colors === 4, `Case 06: expected colors === 4, got ${det.settings.colors}`);
  assert(det.settings.removeBackground === true, 'Case 06: expected removeBackground === true');
  assert(det.renderOpts.solidBackdrop === false, 'Case 06: expected solidBackdrop === false');

  const doc = vectorizeImage(rgba, W, H, det.settings);
  assert(doc.layers.length === 4, `Case 06: expected 4 traced layers, got ${doc.layers.length}`);
}

// ─── CASE 7: Heavily compressed noisy 8×8 JPEG of a 4-color flat logo ─
{
  const W = 360, H = 360;
  const rgba = new Uint8ClampedArray(W * H * 4);
  let seed = 99;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const colorAt = (x: number, y: number): [number, number, number] => {
    const r = Math.hypot(x - 180, y - 180);
    if (r > 134) return [252, 252, 252];
    if (Math.hypot(x - 180, y - 150) <= 32) return [24, 30, 44];
    if (Math.hypot(x - 180, y - 150) <= 66) return [242, 184, 48];
    if (y >= 200) return [224, 78, 62];
    return [34, 88, 198];
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sr = 0, sg = 0, sb = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
        const [r, g, b] = colorAt(x + (i + 0.5) / 3, y + (j + 0.5) / 3);
        sr += r; sg += g; sb += b;
      }
      const bx = (x >> 3) * 29 + (y >> 3) * 19;
      const blockBias = ((bx % 9) - 4) * 1.3;
      const grain = (rand() + rand() - 1) * 10;
      const p = (y * W + x) * 4;
      rgba[p] = clampByte(Math.round(sr / 9 + blockBias + grain));
      rgba[p + 1] = clampByte(Math.round(sg / 9 + blockBias + grain));
      rgba[p + 2] = clampByte(Math.round(sb / 9 + blockBias + grain));
      rgba[p + 3] = 255;
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 07 (Noisy 8x8 JPEG 4-Color Logo)', det);
  assert(det.archetype === 'flat-logo', `Case 07: noisy JPEG flat logo must NOT misclassify as photo (got ${det.archetype})`);
  assert(det.settings.colors === 4, `Case 07: expected colors === 4, got ${det.settings.colors}`);
  assert((det.settings.denoise ?? 0) >= 38, `Case 07: expected elevated denoise >= 38, got ${det.settings.denoise}`);
}

// ─── CASE 8: Detailed 10-color clip-art illustration ───────────────
{
  const W = 360, H = 360;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const palette: [number, number, number][] = [
    [248, 250, 252], // 0: bg
    [30, 58, 138],   // 1: deep blue sky oval
    [249, 115, 22],  // 2: sunset band orange
    [250, 204, 21],  // 3: yellow sun
    [20, 184, 166],  // 4: teal lake
    [15, 118, 110],  // 5: mid pine hill
    [22, 101, 52],   // 6: forest hill
    [120, 53, 15],   // 7: brown cabin/trunk
    [225, 29, 72],   // 8: crimson roof / sail
    [168, 85, 247],  // 9: violet cloud accent
    [132, 204, 22]   // 10: lime meadow highlight
  ];
  const tri1: Pt[] = [{ x: 40, y: 270 }, { x: 145, y: 175 }, { x: 250, y: 270 }];
  const tri2: Pt[] = [{ x: 145, y: 270 }, { x: 240, y: 190 }, { x: 325, y: 270 }];
  const roof: Pt[] = [{ x: 155, y: 215 }, { x: 205, y: 215 }, { x: 180, y: 192 }];
  const pick = (x: number, y: number): [number, number, number] => {
    if (Math.hypot((x - 180) / 145, (y - 180) / 145) > 1) return palette[0];
    if (pip(x, y, roof)) return palette[8];
    if (x >= 162 && x <= 198 && y >= 215 && y <= 248) return palette[7];
    if (y > 272) return palette[4];
    if (pip(x, y, tri2)) return palette[10];
    if (pip(x, y, tri1)) return palette[6];
    if (y > 238) return palette[5];
    if (Math.hypot(x - 125, y - 110) <= 28) return palette[3];
    if (Math.hypot(x - 235, y - 112) <= 24) return palette[9];
    if (y > 160 && y <= 238) return palette[2];
    return palette[1];
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sr = 0, sg = 0, sb = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const [r, g, b] = pick(x + (i + 0.5) / 2, y + (j + 0.5) / 2);
        sr += r; sg += g; sb += b;
      }
      const p = (y * W + x) * 4;
      rgba[p] = Math.round(sr / 4);
      rgba[p + 1] = Math.round(sg / 4);
      rgba[p + 2] = Math.round(sb / 4);
      rgba[p + 3] = 255;
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 08 (10-Color Illustration)', det);
  assert(det.archetype === 'illustration', `Case 08: expected illustration, got ${det.archetype}`);
  assert(det.settings.colors >= 8 && det.settings.colors <= 14, `Case 08: expected 8..14 colors, got ${det.settings.colors}`);
  assert(det.settings.monochrome === false, 'Case 08: expected monochrome === false');
}

// ─── CASE 9: Noisy 8×8 JPEG Landscape Photo ────────────────────────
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
      const t = y / H;
      let r = 40 + t * 140;
      let g = 85 + t * 110;
      let b = 175 + t * 45;
      if (Math.hypot(x - 225, y - 82) <= 36) { r = 248; g = 212; b = 104; }
      const mtnY = 195 - Math.max(0, 75 - Math.abs(x - 115) * 0.85) - Math.max(0, 55 - Math.abs(x - 235) * 0.7);
      if (y >= mtnY) { r = 34; g = 48; b = 66; }
      const bx = (x >> 3) * 31 + (y >> 3) * 17;
      const blockBias = ((bx % 9) - 4) * 1.4;
      const grain = (rand() + rand() - 1) * 12;
      const p = (y * W + x) * 4;
      rgba[p] = clampByte(Math.round(r + blockBias + grain));
      rgba[p + 1] = clampByte(Math.round(g + blockBias + grain));
      rgba[p + 2] = clampByte(Math.round(b + blockBias + grain));
      rgba[p + 3] = 255;
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 09 (Noisy JPEG Landscape Photo)', det);
  assert(det.archetype === 'photo', `Case 09: expected photo, got ${det.archetype}`);
  assert(det.settings.colors >= 10, `Case 09: expected colors >= 10, got ${det.settings.colors}`);
  assert((det.settings.denoise ?? 0) >= 48, `Case 09: expected denoise >= 48, got ${det.settings.denoise}`);
  assert(det.settings.removeBackground === false, 'Case 09: expected removeBackground === false');

  const doc = vectorizeImage(rgba, W, H, det.settings);
  const covered = new Uint8Array(W * H);
  for (const layer of doc.layers) {
    const lm = rasterizeLayer(layer.fills, W, H);
    for (let i = 0; i < lm.length; i++) if (lm[i]) covered[i] = 1;
  }
  let uncovered = 0;
  for (let y = 4; y < H - 4; y++) for (let x = 4; x < W - 4; x++) if (!covered[y * W + x]) uncovered++;
  assert(uncovered === 0, `Case 09: expected 0 interior cracks, got ${uncovered}`);
  const svg = renderSvg(doc, {
    style: 'flat', colors: {}, monochrome: false, invertMono: false,
    solidBackdrop: false, strokeScale: 1, cornerRounding: 0, background: null, padding: null
  });
  assert(!svg.svg.includes('NaN'), 'Case 09: no NaN in rendered SVG');
}

// ─── CASE 10: Clean smooth multi-color gradient poster ──────────────
{
  const W = 320, H = 320;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tx = x / W, ty = y / H;
      const radial = Math.max(0, 1 - Math.hypot(x - 160, y - 140) / 170);
      let r = Math.round(35 + ty * 170 + radial * 45);
      let g = Math.round(45 + Math.sin(ty * Math.PI) * 135 + radial * 25);
      let b = Math.round(165 - ty * 95 + tx * 45);
      if (y > 220 + Math.sin(tx * Math.PI * 2) * 14) {
        r = Math.round(20 + tx * 35);
        g = Math.round(40 + ty * 35);
        b = Math.round(75 + radial * 45);
      }
      const p = (y * W + x) * 4;
      rgba[p] = clampByte(r);
      rgba[p + 1] = clampByte(g);
      rgba[p + 2] = clampByte(b);
      rgba[p + 3] = 255;
    }
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 10 (Clean Smooth Gradient)', det);
  assert(det.archetype === 'photo', `Case 10: expected photo, got ${det.archetype}`);
  assert(det.settings.colors >= 12, `Case 10: expected colors >= 12, got ${det.settings.colors}`);
  assert((det.settings.denoise ?? 99) <= 38, `Case 10: expected low denoise <= 38 on clean gradient, got ${det.settings.denoise}`);
  assert(det.settings.removeBackground === false, 'Case 10: expected removeBackground === false');
  assert(det.nothingDetected === false, 'Case 10: expected nothingDetected === false');
}

// ─── CASE 11: Blank uniform paper (nothing to auto-detect) ─────────
{
  const W = 280, H = 240;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < W * H; p++) {
    const i = p * 4;
    rgba[i] = 248; rgba[i + 1] = 248; rgba[i + 2] = 246; rgba[i + 3] = 255;
  }
  const det = analyzeImageBuffer(rgba, W, H);
  logCase('Case 11 (Blank Canvas)', det);
  assert(det.nothingDetected === true, 'Case 11: expected nothingDetected === true on blank canvas');
  assert(det.settings.autoIsolateSign === false, 'Case 11: expected autoIsolateSign === false');
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

console.log('\nALL 11 AUTO-DETECT VERIFICATION CHECKS PASSED');
