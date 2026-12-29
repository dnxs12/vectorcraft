// Main vectorisation pipeline — runs inside the Web Worker.
// Three-stage flow in Logo mode:
//   1. Detect & isolate the hand-drawn sign / logo from background & lighting
//   2. Vectorize contours / centre-line strokes
//   3. Perfect into a professional logo (primitive snapping, symmetry, SDF
//      stroke regularization & horizontal/vertical tangent handle alignment)

import { extractModeSeeds, kmeans, labDist, mergeClusters, type Cluster } from './color';
import { traceSkeleton } from './contour';
import { fitContour, flattenContour, perfectContour } from './curve';
import { tracePotraceContours, type TrainedPotraceWeights } from './potrace';
import { buildHiResMask, hasSubpixelEdge, pickUpscale } from './coverage';
import {
  bilateralFilterRgba,
  buildLayerCoverage,
  cleanLabelSpikes,
  estimateNoiseSigma,
  isFrameBackdrop,
  sampleInteriorLab,
  suppressHaloLabels
} from './preprocess';
import { detectPrimitive, primitiveToContour } from './primitives';
import { contourMaxDeviation, refitClosed } from './refit';
import {
  cleanMask,
  components,
  detectSymmetry,
  distanceTransform,
  estimateBorderColor,
  extractSignLayers,
  extractSignMask,
  flattenLighting,
  hasAlpha,
  labelPixels,
  majorityFilter,
  maskBBox,
  regularizeLogoMask,
  smoothMask,
  symmetrize,
  thin,
  type Mask
} from './raster';
import type {
  Analysis,
  ArtworkKind,
  Contour,
  EngineSettings,
  Layer,
  LogoDoc,
  RGB
} from './types';

export type ProgressFn = (stage: string, pct: number) => void;

/** Chooses natural mode-seeded OKLab colour clusters when `settings.colors === 0` (Auto). */
function autoClusters(samples: Float32Array, isLogo: boolean, noiseSigma = 0): Cluster[] {
  const modeDist = isLogo ? 0.075 : noiseSigma >= 2.2 ? 0.082 : 0.064;
  const seeds = extractModeSeeds(samples, isLogo ? 8 : 16, modeDist, 0.0018);
  const raw = kmeans(samples, Math.max(2, seeds.length), 12, seeds);
  const total = raw.reduce((s, c) => s + c.count, 0) || 1;
  const minDist = isLogo ? 0.065 : 0.048;
  const list = raw.filter(c => {
    const ch = Math.hypot(c.lab[1], c.lab[2]);
    const isDarkOrVivid = c.lab[0] < 0.28 || ch >= 0.08;
    return c.count > total * (isDarkOrVivid ? 0.001 : 0.0025);
  });
  if (list.length === 0) return raw.slice(0, 1);
  let merged = true;
  while (merged && list.length > 2) {
    merged = false;
    let bi = -1, bj = -1, bd = minDist;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const d = labDist(list[i].lab, list[j].lab);
        if (d < bd) { bd = d; bi = i; bj = j; }
      }
    }
    if (bi !== -1) {
      list[bi] = mergeClusters(list[bi], list[bj]);
      list.splice(bj, 1);
      merged = true;
    }
  }
  list.sort((a, b) => b.count - a.count);
  return list;
}

/** Recovers exact unblurred RGB centroid over strictly interior pixels (avoids bilateral drift). */
function refineLayerColor(
  origData: Uint8ClampedArray,
  labels: Int16Array,
  fgMask: Mask,
  w: number,
  h: number,
  ci: number,
  fallback: RGB
): RGB {
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 60000)));
  for (let y = 1; y < h - 1; y += step) {
    const row = y * w;
    for (let x = 1; x < w - 1; x += step) {
      const p = row + x;
      if (!fgMask[p] || labels[p] !== ci) continue;
      if (
        labels[p - 1] !== ci ||
        labels[p + 1] !== ci ||
        labels[p - w] !== ci ||
        labels[p + w] !== ci
      ) continue;
      const i = p * 4;
      if (origData[i + 3] < 230) continue;
      sr += origData[i];
      sg += origData[i + 1];
      sb += origData[i + 2];
      cnt++;
      if (cnt >= 4000) break;
    }
    if (cnt >= 4000) break;
  }
  if (cnt < 16) return fallback;
  return {
    r: Math.round(sr / cnt),
    g: Math.round(sg / cnt),
    b: Math.round(sb / cnt)
  };
}

/** Measures stroke thickness statistics of a mask using the distance transform. */
function measureThickness(mask: Mask, w: number, h: number): { medianR: number; p90R: number; isThinStroke: boolean } {
  const dt = distanceTransform(mask, w, h);
  let maxR = 0;
  for (let i = 0; i < dt.length; i++) if (dt[i] > maxR) maxR = dt[i];
  // Solid filled shapes (half-width > 12px) cannot be thin strokes; skip expensive Zhang-Suen thinning
  if (maxR > 12) return { medianR: maxR * 0.5, p90R: maxR * 0.9, isThinStroke: false };
  const skel = thin(mask, w, h);
  const radii: number[] = [];
  for (let i = 0; i < skel.length; i++) {
    if (skel[i] && dt[i] > 0) radii.push(dt[i]);
  }
  if (radii.length < 12) return { medianR: 1, p90R: 1, isThinStroke: false };
  radii.sort((a, b) => a - b);
  const medianR = radii[Math.floor(radii.length * 0.5)];
  const p90R = radii[Math.floor(radii.length * 0.9)];
  const isThinStroke = medianR <= 2.2 && p90R <= 4.0;
  return { medianR, p90R, isThinStroke };
}

/**
 * Global Logo Perfection Pass:
 * 1. Finds coaxial / concentric primitives (circles, ellipses, stars, regular polygons)
 *    whose centres are within 4.5% of the canvas dimension and locks them onto a single
 *    exact shared centre `(cx, cy)`.
 * 2. Aligns polygon vertices across separate shapes that share nearly identical X or Y
 *    coordinates (within 1.8% of canvas dimension) so bars, bases, and stems line up.
 */
function alignCoaxialPrimitives(fills: Contour[], w: number, h: number): void {
  if (fills.length < 2) return;
  const maxDim = Math.max(w, h);
  const centerTol = maxDim * 0.048;

  interface CentroidItem {
    idx: number;
    cx: number;
    cy: number;
    weight: number;
  }

  const items: CentroidItem[] = [];
  fills.forEach((c, idx) => {
    if (!c.prim) return;
    if (c.prim.type === 'circle') {
      items.push({ idx, cx: c.prim.cx, cy: c.prim.cy, weight: c.prim.r * c.prim.r });
    } else if (c.prim.type === 'ellipse') {
      items.push({ idx, cx: c.prim.cx, cy: c.prim.cy, weight: c.prim.rx * c.prim.ry });
    } else if (c.prim.type === 'polygon' && c.prim.pts.length >= 4) {
      const pts = c.prim.pts;
      let cx = 0, cy = 0;
      for (const p of pts) { cx += p.x; cy += p.y; }
      cx /= pts.length; cy /= pts.length;
      items.push({ idx, cx, cy, weight: pts.length * 100 });
    }
  });

  // Cluster coaxial centers
  const used = new Uint8Array(items.length);
  for (let i = 0; i < items.length; i++) {
    if (used[i]) continue;
    const group = [items[i]];
    used[i] = 1;
    for (let j = i + 1; j < items.length; j++) {
      if (used[j]) continue;
      if (Math.hypot(items[j].cx - items[i].cx, items[j].cy - items[i].cy) <= centerTol) {
        group.push(items[j]);
        used[j] = 1;
      }
    }
    if (group.length < 2) continue;

    let sumX = 0, sumY = 0, sumW = 0;
    for (const g of group) {
      sumX += g.cx * g.weight;
      sumY += g.cy * g.weight;
      sumW += g.weight;
    }
    const sharedCx = sumW > 0 ? sumX / sumW : group[0].cx;
    const sharedCy = sumW > 0 ? sumY / sumW : group[0].cy;

    for (const g of group) {
      const orig = fills[g.idx];
      const prim = orig.prim;
      if (!prim) continue;
      if (prim.type === 'circle') {
        fills[g.idx] = primitiveToContour({ type: 'circle', cx: sharedCx, cy: sharedCy, r: prim.r }, Boolean(orig.hole));
      } else if (prim.type === 'ellipse') {
        fills[g.idx] = primitiveToContour({ type: 'ellipse', cx: sharedCx, cy: sharedCy, rx: prim.rx, ry: prim.ry, rot: prim.rot }, Boolean(orig.hole));
      } else if (prim.type === 'polygon') {
        const dx = sharedCx - g.cx;
        const dy = sharedCy - g.cy;
        const shifted = prim.pts.map(p => ({ x: p.x + dx, y: p.y + dy }));
        fills[g.idx] = primitiveToContour({ type: 'polygon', pts: shifted }, Boolean(orig.hole));
      }
    }
  }

  // Cross-polygon coordinate alignment (e.g. aligning a baseline bar's left/right edges to a triangle above it)
  const coordTol = maxDim * 0.016;
  const polyContours = fills.filter(c => c.prim?.type === 'polygon');
  if (polyContours.length >= 2) {
    for (let a = 0; a < polyContours.length; a++) {
      const primA = polyContours[a].prim;
      const ptsA = primA?.type === 'polygon' ? primA.pts : [];
      for (let b = a + 1; b < polyContours.length; b++) {
        const primB = polyContours[b].prim;
        const ptsB = primB?.type === 'polygon' ? primB.pts : [];
        for (const pa of ptsA) {
          for (const pb of ptsB) {
            if (Math.abs(pa.x - pb.x) > 0 && Math.abs(pa.x - pb.x) <= coordTol) {
              const avgX = (pa.x + pb.x) / 2;
              pa.x = avgX; pb.x = avgX;
            }
            if (Math.abs(pa.y - pb.y) > 0 && Math.abs(pa.y - pb.y) <= coordTol) {
              const avgY = (pa.y + pb.y) / 2;
              pa.y = avgY; pb.y = avgY;
            }
          }
        }
      }
    }
    for (let i = 0; i < fills.length; i++) {
      const p = fills[i].prim;
      if (p?.type === 'polygon') {
        fills[i] = primitiveToContour({ type: 'polygon', pts: p.pts }, Boolean(fills[i].hole));
      }
    }
  }
}

function loopBounds(pts: { x: number; y: number }[]): { w: number; h: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
  }
  return { w: x1 - x0, h: y1 - y0 };
}

/** Traces and perfects a single binary mask into fills + strokes. */
function traceAndPerfectLayer(
  rawMask: Mask,
  w: number,
  h: number,
  settings: EngineSettings,
  allowAutoStroke: boolean,
  primCounts: Analysis['primitives'],
  potraceWeights?: Partial<TrainedPotraceWeights>,
  cov?: Float32Array | null,
  maxScale = 4,
  noiseSigma = 0
): { fills: Contour[]; strokes: Contour[]; strokeWidth: number } {
  const isLogo = settings.mode === 'logo';
  const doPerfect = isLogo && settings.perfectLogo;
  const geomStrength = doPerfect ? Math.max(76, settings.geometry) : isLogo ? settings.geometry : 0;
  let mask = rawMask;

  const needThickness =
    settings.lineMode === 'stroke' || (settings.lineMode === 'auto' && allowAutoStroke);
  const thick = needThickness
    ? measureThickness(mask, w, h)
    : { medianR: 1.5, p90R: 3, isThinStroke: false };
  const asStroke =
    settings.lineMode === 'stroke' ||
    (settings.lineMode === 'auto' && allowAutoStroke && thick.isThinStroke);

  const fills: Contour[] = [];
  const strokes: Contour[] = [];
  const minSpeck = Math.max(2, Math.round(Math.pow(1 - settings.detail / 100, 2) * (w * h * 0.0014)));
  const maxHole = isLogo ? Math.max(4, Math.round(minSpeck * 0.65)) : 2;

  if (asStroke) {
    // Lightly regularize line drawings so pen skips heal and edges are clean
    mask = regularizeLogoMask(mask, w, h, doPerfect ? Math.max(68, settings.smoothness) : Math.min(45, settings.smoothness));
    cleanMask(mask, w, h, minSpeck, maxHole);
    const skel = thin(mask, w, h);
    const spurLen = Math.max(3, Math.round(thick.medianR * 2.6));
    const polylines = traceSkeleton(skel, w, h, spurLen);
    for (const pl of polylines) {
      if (pl.pts.length < 2) continue;
      if (pl.closed && geomStrength > 5 && pl.pts.length >= 8) {
        let signedA = 0;
        for (let i = 0; i < pl.pts.length; i++) {
          const p = pl.pts[i], q = pl.pts[(i + 1) % pl.pts.length];
          signedA += p.x * q.y - q.x * p.y;
        }
        const prim = detectPrimitive(pl.pts, signedA / 2, geomStrength);
        if (prim) {
          strokes.push(prim);
          primCounts.strokes++;
          continue;
        }
      }
      let c = fitContour(pl.pts, pl.closed, {
        smoothness: doPerfect ? Math.max(74, settings.smoothness) : Math.max(52, settings.smoothness),
        corners: settings.corners,
        geometry: geomStrength
      });
      c = perfectContour(c, doPerfect ? geomStrength / 100 : 0.35);
      strokes.push(c);
      primCounts.strokes++;
    }
  } else {
    // Adobe Illustrator Image Trace–style pipeline:
    // Potrace optimal polygon DP + sub-pixel vertex adjustment + α_max Opticurve Béziers,
    // preceded by analytical primitive recognition (circles, ellipses, regular polygons, stars).
    cleanMask(mask, w, h, minSpeck, maxHole);

    const effCorners = !isLogo && noiseSigma >= 2.2 ? Math.min(settings.corners, 46) : settings.corners;
    const alphamax = Math.max(
      0.45,
      Math.min(1.334, 1.32 - (effCorners / 100) * 0.65 + (settings.smoothness - 50) * 0.002)
    );
    const opttolerance = isLogo
      ? 0.12 + (settings.smoothness / 100) * 0.55
      : noiseSigma >= 2.0
      ? 0.24 + (settings.smoothness / 100) * 0.72
      : 0.16 + (settings.smoothness / 100) * 0.48;
    const turdsize = Math.max(2, Math.round(minSpeck * 0.65));

    // Sub-pixel path: trace the 0.5 iso-line of the coverage field on an up-sampled lattice
    // only when the coverage field actually has fractional anti-aliased boundary transitions.
    // On 1-bit aliased rasters, S=1 keeps Potrace's ±0.5px corridor intact so stair-steps collapse cleanly.
    const S = cov && hasSubpixelEdge(mask, cov, w, h) ? Math.min(maxScale, pickUpscale(w, h)) : 1;
    const traceMask = cov && S > 1 ? buildHiResMask(mask, cov, w, h, S, 0.5) : mask;
    const loops = tracePotraceContours(traceMask, w * S, h * S, {
      turdsize,
      alphamax,
      opttolerance,
      opticurve: true,
      weights: potraceWeights,
      scale: S
    });

    for (const loop of loops) {
      if (Math.abs(loop.area) < Math.max(4, minSpeck * 0.65)) continue;

      // 1. Try mathematical primitive recognition (circles, ellipses, rectangles, squares, regular polygons, stars).
      const prim = geomStrength > 5 ? detectPrimitive(loop.pts, loop.area, geomStrength) : null;
      if (prim) {
        fills.push(prim);
        if (prim.prim?.type === 'circle') primCounts.circles++;
        else if (prim.prim?.type === 'ellipse') primCounts.ellipses++;
        else if (prim.prim?.type === 'polygon') primCounts.polygons++;
        continue;
      }

      // 2. Potrace Opticurve cubic Bézier contour (faithful), or — in Perfect mode — a tolerance-guaranteed
      //    refit (`refitClosed`) with sharp corner apex restoration & straight-wall peeling, strictly
      //    guarded by `contourMaxDeviation` so fidelity never degrades.
      let c = loop.contour;
      if (doPerfect) {
        const bb = loopBounds(loop.pts);
        const size = Math.max(bb.w, bb.h);
        const dense = flattenContour(c, 1);
        const eps = Math.max(0.42, Math.min(1.1, 0.3 + (settings.smoothness / 100) * 0.38 + size * 0.0004));
        if (dense.length >= 24) {
          const refit = refitClosed(dense, eps, effCorners);
          refit.hole = c.hole;
          const dev = contourMaxDeviation(dense, refit);
          if (
            refit.segs.length <= c.segs.length &&
            dev.p98 <= eps * 1.45 &&
            dev.max <= Math.max(eps * 2.8, 3.2)
          ) {
            c = perfectContour(refit, geomStrength / 100);
          } else {
            c = perfectContour(c, 0.45);
          }
        } else {
          c = perfectContour(c, 0.45);
        }
      } else if (isLogo) {
        c = perfectContour(c, 0.35);
      } else {
        // Multi-colour illustrations: keep tight sub-pixel curves on clean art, relax gently on noisy JPEGs
        const dense = flattenContour(c, 1);
        const isCleanIllus = noiseSigma < 2.0;
        const noiseBoost = noiseSigma >= 2.0 ? Math.min(1.8, (noiseSigma - 1.5) * 0.45) : 0;
        const eps = isCleanIllus
          ? Math.max(0.42, 0.28 + (settings.smoothness / 100) * 0.72)
          : Math.max(0.65, 0.4 + (settings.smoothness / 100) * 1.15 + noiseBoost);
        const p98Lim = isCleanIllus ? eps * 1.35 : eps * 1.65;
        const maxLim = isCleanIllus ? Math.max(eps * 2.4, 2.5) : Math.max(eps * 3.2, 4.0);
        if (dense.length >= 24) {
          const refit = refitClosed(dense, eps, effCorners);
          refit.hole = c.hole;
          const dev = contourMaxDeviation(dense, refit);
          if (refit.segs.length < c.segs.length && dev.p98 <= p98Lim && dev.max <= maxLim) {
            c = perfectContour(refit, 0.35);
          } else {
            c = perfectContour(c, 0.25);
          }
        } else {
          c = perfectContour(c, 0.25);
        }
      }
      fills.push(c);
      primCounts.curves++;
    }

    if (doPerfect && fills.length >= 2) {
      alignCoaxialPrimitives(fills, w, h);
    }
  }

  return {
    fills,
    strokes,
    strokeWidth: Math.max(1.8, Math.round(thick.medianR * 2 * 10) / 10)
  };
}

export function vectorizeImage(
  rawRgba: Uint8ClampedArray,
  w: number,
  h: number,
  settings: EngineSettings,
  onProgress?: ProgressFn,
  potraceWeights?: Partial<TrainedPotraceWeights>
): LogoDoc {
  const t0 = performance.now();
  const isLogo = settings.mode === 'logo';
  const data = new Uint8ClampedArray(rawRgba);

  onProgress?.('Detecting sign & paper', 12);

  // 1. Background & noise analysis
  const alphaBg = hasAlpha(data);
  const border = estimateBorderColor(data, w, h);
  const borderLum = border.rgb.r * 0.299 + border.rgb.g * 0.587 + border.rgb.b * 0.114;
  const noiseSigma = estimateNoiseSigma(data, w, h);

  const minSpeck = Math.max(2, Math.round(Math.pow(1 - settings.detail / 100, 2) * (w * h * 0.0014)));
  const maxHole = isLogo ? Math.max(4, Math.round(minSpeck * 0.65)) : 2;
  const primCounts = { circles: 0, ellipses: 0, polygons: 0, curves: 0, strokes: 0 };

  // ─── PATH A: STRICT BLACK & WHITE SIGN / LOGO PIPELINE (Default) ───
  if (settings.monochrome) {
    // Only apply edge-preserving bilateral denoise on noisy photos / JPEGs so crisp digital typography stays sharp.
    const denoiseAmt = settings.denoise ?? 25;
    const workData =
      denoiseAmt > 0 && noiseSigma >= 2.2
        ? bilateralFilterRgba(data, w, h, 1, 12 + denoiseAmt * 0.28)
        : data;

    onProgress?.('Isolating hand-drawn sign', 32);
    // `extractSignLayers` estimates dual-scale masked paper illumination directly (superior to coarse block flattening).
    const layers0 = extractSignLayers(workData, w, h, settings.detail, settings.autoIsolateSign);
    let signMask = layers0.mask;
    let signCov: Float32Array | null = layers0.cov;
    cleanMask(signMask, w, h, minSpeck, maxHole);

    const fgBox = maskBBox(signMask, w, h);
    const compInfo = components(signMask, w, h, 1).info;

    // Symmetry detection & enforcement on the isolated sign (require >= 0.93 raw IoU in 'auto' mode)
    const sym = fgBox.area > 0
      ? detectSymmetry(signMask, w, h, fgBox)
      : { vertical: null, horizontal: null, vScore: 0, hScore: 0, rawVScore: 0, rawHScore: 0 };
    const useV =
      settings.symmetry === 'vertical' ||
      settings.symmetry === 'both' ||
      (settings.symmetry === 'auto' && isLogo && settings.perfectLogo && sym.rawVScore >= 0.93);
    const useH =
      settings.symmetry === 'horizontal' ||
      settings.symmetry === 'both' ||
      (settings.symmetry === 'auto' && isLogo && settings.perfectLogo && sym.rawHScore >= 0.93);

    if (useV && sym.vertical !== null) { signMask = symmetrize(signMask, w, h, sym.vertical, true); signCov = null; }
    if (useH && sym.horizontal !== null) { signMask = symmetrize(signMask, w, h, sym.horizontal, false); signCov = null; }

    onProgress?.('Vectorising & perfecting logo', 68);
    const traced = traceAndPerfectLayer(signMask, w, h, settings, true, primCounts, potraceWeights, signCov);

    const fgColor: RGB = settings.invertMono ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 };
    const bgColor: RGB = settings.invertMono ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };

    const layers: Layer[] =
      traced.fills.length > 0 || traced.strokes.length > 0
        ? [
            {
              id: 'layer-1',
              color: fgColor,
              area: Math.max(1, fgBox.area),
              fills: traced.fills,
              strokes: traced.strokes,
              strokeWidth: traced.strokeWidth
            }
          ]
        : [];

    const bbox =
      fgBox.area > 0
        ? { x: fgBox.x0, y: fgBox.y0, w: Math.max(1, fgBox.x1 - fgBox.x0 + 1), h: Math.max(1, fgBox.y1 - fgBox.y0 + 1) }
        : { x: 0, y: 0, w, h };

    const analysis = buildAnalysis(layers, compInfo.length, useV, useH, primCounts, settings.autoIsolateSign, settings.perfectLogo, settings.preset);

    return {
      width: w,
      height: h,
      bbox,
      background: settings.removeBackground ? null : bgColor,
      layers,
      analysis,
      mode: settings.mode,
      monochrome: true,
      timeMs: Math.round(performance.now() - t0)
    };
  }

  // ─── PATH B: MULTI-COLOUR ILLUSTRATION PIPELINE ───
  if (settings.flattenLighting && !alphaBg && borderLum > 130 && border.share > 0.25) {
    flattenLighting(data, w, h, borderLum);
  }

  // Noise-adaptive edge-preserving bilateral denoise: skip on clean crisp illustrations unless user pushes >= 50
  const denoiseAmt = settings.denoise ?? (isLogo ? 35 : 25);
  let workData: Uint8ClampedArray = data;
  if (denoiseAmt > 0 && (noiseSigma >= 1.0 || (!isLogo && denoiseAmt >= 50) || (isLogo && denoiseAmt >= 45))) {
    if (noiseSigma < 1.0) {
      const sigR = 10 + Math.max(0, denoiseAmt - 40) * 0.35;
      workData = bilateralFilterRgba(workData, w, h, 1, sigR);
    } else {
      const rad = denoiseAmt >= 45 || noiseSigma >= 2.5 ? 2 : 1;
      const sigR = 14 + denoiseAmt * 0.42 + Math.min(18, noiseSigma * 2.2);
      workData = bilateralFilterRgba(workData, w, h, rad, sigR);
      if (noiseSigma >= 2.5 && denoiseAmt >= 50) {
        workData = bilateralFilterRgba(workData, w, h, 2, sigR * 0.9);
      }
    }
  }

  onProgress?.('Separating perceptual colours (OKLab)', 28);
  const bgEst = estimateBorderColor(workData, w, h);
  const gradCutoff = noiseSigma >= 2.0 ? 40 : 26;
  const samples = sampleInteriorLab(workData, w, h, 28000, gradCutoff);
  let clusters: Cluster[];
  if (settings.colors <= 0) {
    clusters = autoClusters(samples, isLogo, noiseSigma);
  } else {
    const want = settings.removeBackground && !alphaBg ? settings.colors + 1 : settings.colors;
    const clampedWant = Math.max(2, Math.min(24, want));
    const seedDist = noiseSigma >= 2.2 ? 0.045 : 0.035;
    const seeds = extractModeSeeds(samples, clampedWant, seedDist, 0.0012);
    clusters = kmeans(samples, clampedWant, 12, seeds);
    // On noisy JPEGs, collapse clusters closer than the noise spread so solid regions don't fracture into grain checkerboards
    if (noiseSigma >= 2.2 && clusters.length > 2) {
      const noiseMergeDist = Math.min(0.042, 0.014 + noiseSigma * 0.0052);
      let merged = true;
      while (merged && clusters.length > 2) {
        merged = false;
        let bi = -1, bj = -1, bd = noiseMergeDist;
        for (let i = 0; i < clusters.length; i++) {
          for (let j = i + 1; j < clusters.length; j++) {
            const d = labDist(clusters[i].lab, clusters[j].lab);
            if (d < bd) { bd = d; bi = i; bj = j; }
          }
        }
        if (bi !== -1) {
          clusters[bi] = mergeClusters(clusters[bi], clusters[bj]);
          clusters.splice(bj, 1);
          merged = true;
        }
      }
    }
  }
  if (clusters.length === 0) {
    clusters = [{ lab: [0, 0, 0], rgb: { r: 0, g: 0, b: 0 }, count: 1 }];
  }

  let bgIndex = -1;
  if (alphaBg) {
    bgIndex = clusters.length;
  } else if (
    settings.removeBackground &&
    bgEst.share > 0.35 &&
    isFrameBackdrop(workData, w, h, bgEst.lab) &&
    clusters.length > 1
  ) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < clusters.length; i++) {
      const d = labDist(clusters[i].lab, bgEst.lab);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (bestD < 0.12) bgIndex = best;
  }

  const backgroundRgb: RGB | null =
    bgIndex >= 0 && bgIndex < clusters.length ? clusters[bgIndex].rgb : alphaBg ? null : bgEst.rgb;

  let labels = labelPixels(workData, w, h, clusters, bgIndex);
  // Suppress 1–2px anti-aliasing colour transition halos before outline-preserving cleanup
  labels = suppressHaloLabels(workData, labels, w, h, clusters, bgIndex);
  if (noiseSigma < 1.8) {
    labels = cleanLabelSpikes(labels, w, h, clusters.length + 1);
  } else if (isLogo || settings.detail < 88 || noiseSigma >= 2.0) {
    labels = majorityFilter(labels, w, h, clusters.length + 1);
    if (noiseSigma >= 2.5) {
      labels = majorityFilter(labels, w, h, clusters.length + 1);
    }
  }

  onProgress?.('Isolating subject', 46);

  const fgMask: Mask = new Uint8Array(w * h);
  for (let p = 0; p < labels.length; p++) {
    if (labels[p] !== bgIndex) fgMask[p] = 1;
  }
  if (settings.autoIsolateSign) {
    const signGate = extractSignMask(workData, w, h, settings.detail, true);
    let gatedArea = 0;
    for (let p = 0; p < fgMask.length; p++) if (fgMask[p] && signGate[p]) gatedArea++;
    if (gatedArea > w * h * 0.002) {
      for (let p = 0; p < fgMask.length; p++) fgMask[p] = fgMask[p] && signGate[p] ? 1 : 0;
    }
  }
  cleanMask(fgMask, w, h, minSpeck, maxHole);

  const fgBox = maskBBox(fgMask, w, h);
  const compInfo = components(fgMask, w, h, 1).info;

  const sym = fgBox.area > 0
    ? detectSymmetry(fgMask, w, h, fgBox)
    : { vertical: null, horizontal: null, vScore: 0, hScore: 0, rawVScore: 0, rawHScore: 0 };
  const fgClusters = clusters.filter((_, idx) => idx !== bgIndex);
  const useV =
    settings.symmetry === 'vertical' ||
    settings.symmetry === 'both' ||
    (settings.symmetry === 'auto' && isLogo && sym.rawVScore >= (fgClusters.length === 1 ? 0.93 : 0.95));
  const useH =
    settings.symmetry === 'horizontal' ||
    settings.symmetry === 'both' ||
    (settings.symmetry === 'auto' && isLogo && sym.rawHScore >= (fgClusters.length === 1 ? 0.93 : 0.95));

  onProgress?.('Tracing stacked gap-free splines', 68);

  // Compute exact area per foreground cluster and order largest (backdrop) → smallest (top detail)
  const clusterAreas = new Int32Array(clusters.length);
  for (let p = 0; p < labels.length; p++) {
    const c = labels[p];
    if (fgMask[p] && c >= 0 && c < clusters.length && c !== bgIndex) {
      clusterAreas[c]++;
    }
  }
  const fgOrder: number[] = [];
  for (let ci = 0; ci < clusters.length; ci++) {
    if (ci !== bgIndex && clusterAreas[ci] >= Math.max(4, minSpeck)) fgOrder.push(ci);
  }
  fgOrder.sort((a, b) => clusterAreas[b] - clusterAreas[a]);

  const useStacked = (settings.topology ?? 'stacked') === 'stacked' && fgOrder.length >= 2;
  const rankOf = new Int32Array(clusters.length).fill(-1);
  fgOrder.forEach((ci, rank) => { rankOf[ci] = rank; });

  // Cap sub-pixel lattice scale on high-res high-color photos so Web Worker stays fast
  const layerMaxScale =
    fgOrder.length >= 10 && w * h > 300_000 ? 1 : fgOrder.length >= 10 ? 2 : 3;

  const layers: Layer[] = [];
  for (let rank = 0; rank < fgOrder.length; rank++) {
    const ci = fgOrder[rank];
    onProgress?.(
      `Tracing colour layer ${rank + 1}/${fgOrder.length}`,
      65 + Math.round((rank / fgOrder.length) * 32)
    );
    let mask: Mask = new Uint8Array(w * h);
    let area = 0;
    if (useStacked) {
      // VTracer-style cumulative union mask: rank `r` covers all foreground layers >= r.
      // Upper layers paint cleanly over lower layers => mathematically zero hairline cracks.
      for (let p = 0; p < labels.length; p++) {
        if (!fgMask[p]) continue;
        const c = labels[p];
        if (c >= 0 && c < clusters.length && rankOf[c] >= rank) {
          mask[p] = 1;
          if (c === ci) area++;
        }
      }
    } else {
      for (let p = 0; p < labels.length; p++) {
        if (labels[p] === ci && fgMask[p]) { mask[p] = 1; area++; }
      }
    }
    if (area < Math.max(4, minSpeck)) continue;

    const layerSpeck = Math.max(minSpeck, noiseSigma >= 2.2 ? Math.round(w * h * 0.00065) : minSpeck);
    if (!isLogo && noiseSigma >= 2.2) {
      // Smooth 8×8 JPEG block ripples on noisy regions before tracing
      mask = smoothMask(mask, w, h, Math.min(1.5, 0.65 + noiseSigma * 0.15));
    }
    const layerHoleTol =
      noiseSigma < 2.0 ? Math.max(2, Math.round(minSpeck * 0.35)) : Math.max(maxHole, layerSpeck);
    cleanMask(mask, w, h, layerSpeck, layerHoleTol);
    let layerCov: Float32Array | null =
      !isLogo && noiseSigma >= 2.2
        ? null
        : buildLayerCoverage(workData, w, h, mask, labels, clusters, bgIndex, 0.45);
    if (useV && sym.vertical !== null) { mask = symmetrize(mask, w, h, sym.vertical, true); layerCov = null; }
    if (useH && sym.horizontal !== null) { mask = symmetrize(mask, w, h, sym.horizontal, false); layerCov = null; }

    const traced = traceAndPerfectLayer(
      mask,
      w,
      h,
      settings,
      fgOrder.length <= 2,
      primCounts,
      potraceWeights,
      layerCov,
      layerMaxScale,
      noiseSigma
    );
    if (traced.fills.length === 0 && traced.strokes.length === 0) continue;

    layers.push({
      id: `layer-${layers.length + 1}`,
      color: refineLayerColor(data, labels, fgMask, w, h, ci, clusters[ci].rgb),
      area,
      fills: traced.fills,
      strokes: traced.strokes,
      strokeWidth: traced.strokeWidth
    });
  }

  // Preserve stacked paint order (largest backdrop first, detail layers on top)
  if (!useStacked) {
    layers.sort((a, b) => b.area - a.area);
  }
  layers.forEach((l, i) => { l.id = `layer-${i + 1}`; });

  const bbox =
    fgBox.area > 0
      ? { x: fgBox.x0, y: fgBox.y0, w: Math.max(1, fgBox.x1 - fgBox.x0 + 1), h: Math.max(1, fgBox.y1 - fgBox.y0 + 1) }
      : { x: 0, y: 0, w, h };

  const analysis = buildAnalysis(layers, compInfo.length, useV, useH, primCounts, settings.autoIsolateSign, settings.perfectLogo, settings.preset);

  return {
    width: w,
    height: h,
    bbox,
    background: settings.removeBackground ? null : backgroundRgb,
    layers,
    analysis,
    mode: settings.mode,
    monochrome: false,
    timeMs: Math.round(performance.now() - t0)
  };
}

function buildAnalysis(
  layers: Layer[],
  componentCount: number,
  useV: boolean,
  useH: boolean,
  prims: Analysis['primitives'],
  isolatedSign: boolean,
  perfected: boolean,
  preset?: EngineSettings['preset']
): Analysis {
  const totalPrims = prims.circles + prims.ellipses + prims.polygons;
  const hasStrokes = prims.strokes > 0;
  const colorCount = layers.length;
  const symmetry: Analysis['symmetry'] =
    useV && useH ? 'both' : useV ? 'vertical' : useH ? 'horizontal' : 'none';

  let kind: ArtworkKind;
  let label: string;
  if (hasStrokes && colorCount <= 2) {
    kind = 'line-drawing';
    label = 'Monoline sign';
  } else if (totalPrims >= 2 && totalPrims >= prims.curves) {
    kind = prims.circles > 0 && symmetry !== 'none' ? 'badge' : 'geometric';
    label = kind === 'badge' ? 'Geometric emblem' : 'Geometric logo';
  } else if (colorCount === 1 && componentCount >= 3 && componentCount <= 12) {
    kind = 'lettering';
    label = 'Sign / wordmark';
  } else if (colorCount === 1) {
    kind = 'solid-mark';
    label = 'B&W logo mark';
  } else if (colorCount <= 6) {
    kind = 'multicolor';
    label = preset === 'illustration' ? `${colorCount}-colour illustration` : `${colorCount}-colour mark`;
  } else {
    kind = 'multicolor';
    label = preset === 'illustration' ? `${colorCount}-colour illustration` : `${colorCount}-colour vector`;
  }

  const notes: string[] = [];
  if (isolatedSign) notes.push('sign isolated');
  if (perfected) notes.push('curves perfected');
  if (prims.circles) notes.push(`${prims.circles} circle${prims.circles > 1 ? 's' : ''}`);
  if (prims.ellipses) notes.push(`${prims.ellipses} ellipse${prims.ellipses > 1 ? 's' : ''}`);
  if (prims.polygons) notes.push(`${prims.polygons} polygon${prims.polygons > 1 ? 's' : ''}`);
  if (prims.curves) notes.push(`${prims.curves} Bézier path${prims.curves > 1 ? 's' : ''}`);
  if (prims.strokes) notes.push(`${prims.strokes} stroke${prims.strokes > 1 ? 's' : ''}`);
  if (symmetry === 'both') notes.push('4-way symmetric');
  else if (symmetry === 'vertical') notes.push('symmetric');
  else if (symmetry === 'horizontal') notes.push('h-symmetric');

  return {
    kind,
    label,
    notes,
    symmetry,
    components: componentCount,
    colorCount,
    isolatedSign,
    perfected,
    primitives: prims
  };
}
