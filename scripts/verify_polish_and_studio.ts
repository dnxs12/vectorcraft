/**
 * End-to-End Verification Suite for:
 *  1. SVG Path Parser & Serializer (`svgPathParser.ts`)
 *  2. Logo Polish Geometry Regularization Engine (`logoPolish.ts`)
 *  3. Smart Font Matcher, Lockup Composer & .ZIP Brand Package (`fontMatcher.ts`, `logoLockup.ts`, `brandPackage.ts`, `zipWriter.ts`)
 */

import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { parsePathD, parseSvg, sampleSubpath, serializeParsedSvg } from '../src/engine/svgPathParser';
import { POLISH_PRESETS, polishLogoSvg, type LogoPolishSettings } from '../src/engine/logoPolish';
import { analyzeMarkTraits, findFontInCatalog, recommendFontsForMark } from '../src/engine/fontMatcher';
import { composeFullLogoSvg, DEFAULT_FULL_LOGO_SETTINGS, type LockupLayout } from '../src/engine/logoLockup';
import { buildBrandPackageZip } from '../src/engine/brandPackage';
import { vectorizeImage } from '../src/engine/vectorize';
import { renderSvg } from '../src/engine/render';
import { DEFAULT_LOGO_SETTINGS } from '../src/engine/types';

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`VERIFICATION FAILED: ${msg}`);
}

function buildWobblySquareSvg(): string {
  const pts: string[] = [];
  const sideN = 22;
  const tilt = (1.9 * Math.PI) / 180; // ~1.9° tilt to test axis snapping
  const cx = 250, cy = 250;
  const rot = (x: number, y: number): [number, number] => {
    const dx = x - cx, dy = y - cy;
    return [cx + dx * Math.cos(tilt) - dy * Math.sin(tilt), cy + dx * Math.sin(tilt) + dy * Math.cos(tilt)];
  };

  const emitEdge = (x0: number, y0: number, x1: number, y1: number, phase: number) => {
    for (let i = 0; i < sideN; i++) {
      const t = i / sideN;
      const wob = i === 0 ? 0 : Math.sin(t * Math.PI * 4 + phase) * 1.3;
      const dx = x1 - x0, dy = y1 - y0;
      const l = Math.hypot(dx, dy);
      const nx = -dy / l, ny = dx / l;
      const [rx, ry] = rot(x0 + dx * t + nx * wob, y0 + dy * t + ny * wob);
      pts.push(`${pts.length === 0 ? 'M' : 'L'}${rx.toFixed(2)} ${ry.toFixed(2)}`);
    }
  };

  emitEdge(90, 90, 410, 90, 0.2);
  emitEdge(410, 90, 410, 410, 1.1);
  emitEdge(410, 410, 90, 410, 2.0);
  emitEdge(90, 410, 90, 90, 2.8);

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" width="500" height="500">\n` +
    `  <rect x="0" y="0" width="500" height="500" fill="#ffffff"/>\n` +
    `  <path d="${pts.join('')}Z" fill="#111111"/>\n` +
    `</svg>`
  );
}

function buildUnevenWobblyRingSvg(): string {
  const N = 96;
  const cx = 250, cy = 250;
  const outer: string[] = [];
  const inner: string[] = [];

  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const ro = 160 + 5.5 * Math.sin(a * 2 + 0.4) + 1.8 * Math.cos(a * 5);
    outer.push(`${i === 0 ? 'M' : 'L'}${(cx + ro * Math.cos(a)).toFixed(2)} ${(cy + ro * Math.sin(a)).toFixed(2)}`);
  }
  for (let i = N - 1; i >= 0; i--) {
    const a = (i / N) * Math.PI * 2;
    const ri = 112 - 5.0 * Math.sin(a * 2 + 0.4) + 1.5 * Math.sin(a * 4);
    inner.push(`${i === N - 1 ? 'M' : 'L'}${(cx + ri * Math.cos(a)).toFixed(2)} ${(cy + ri * Math.sin(a)).toFixed(2)}`);
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" width="500" height="500">\n` +
    `  <rect x="0" y="0" width="500" height="500" fill="#ffffff"/>\n` +
    `  <path d="${outer.join('')}Z${inner.join('')}Z" fill="#0d0f12" fill-rule="evenodd"/>\n` +
    `</svg>`
  );
}

function buildWobblySCurveRibbonSvg(): string {
  // Open or closed smooth organic stroke ribbon with handshake noise
  const top: [number, number][] = [];
  const bot: [number, number][] = [];
  const steps = 60;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = 80 + t * 340;
    const yCenter = 250 + Math.sin(t * Math.PI * 2) * 85;
    const slope = Math.cos(t * Math.PI * 2) * 85 * (Math.PI * 2) / 340;
    const nLen = Math.hypot(-slope, 1);
    const nx = -slope / nLen, ny = 1 / nLen;
    const wob = Math.sin(i * 1.7) * 1.4;
    top.push([x + nx * (16 + wob), yCenter + ny * (16 + wob)]);
    bot.push([x - nx * (16 - wob), yCenter - ny * (16 - wob)]);
  }
  const cmds = [
    `M${top[0][0].toFixed(2)} ${top[0][1].toFixed(2)}`,
    ...top.slice(1).map(([x, y]) => `L${x.toFixed(2)} ${y.toFixed(2)}`),
    ...bot.slice().reverse().map(([x, y]) => `L${x.toFixed(2)} ${y.toFixed(2)}`),
    'Z'
  ].join('');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" width="500" height="500">\n` +
    `  <path d="${cmds}" fill="#2f6bff"/>\n` +
    `</svg>`
  );
}

function stdDev(nums: number[]): number {
  const mean = nums.reduce((s, v) => s + v, 0) / nums.length;
  const v = nums.reduce((s, n) => s + (n - mean) ** 2, 0) / nums.length;
  return Math.sqrt(v);
}

async function run() {
  console.log('=== VectorCraft Polish & Full Logo Studio E2E Verification ===');

  // 1. Parser test across full SVG command vocabulary + compact flags
  const complexD =
    'M10 20h30v25H10z M60,60 L90,60 Q110,60 110,80 T130,100 C140,120 150,130 170,130 S200,140 210,160 A25 25 0 01235 185 A25,25,0,0,0,260,210z';
  const parsedSubs = parsePathD(complexD);
  assert(parsedSubs.length === 2, `Expected 2 subpaths, got ${parsedSubs.length}`);
  assert(parsedSubs[0].closed && parsedSubs[0].segs.length >= 4, 'First rectangle subpath should be closed with 4 segments');
  assert(parsedSubs[1].segs.some(s => s.t === 'A'), 'Second subpath should preserve compact SVG A arc commands');

  const complexSvg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">` +
    `<defs><linearGradient id="g1"><stop offset="0%" stop-color="#000"/></linearGradient></defs>` +
    `<rect x="0" y="0" width="300" height="300" fill="#fff"/>` +
    `<circle cx="150" cy="150" r="60" fill="url(#g1)"/>` +
    `<ellipse cx="80" cy="80" rx="30" ry="15" transform="rotate(30 80 80)" fill="#ff0000"/>` +
    `</svg>`;
  const pSvg = parseSvg(complexSvg);
  assert(pSvg.shapes.length === 3, `Expected 3 parsed elements, got ${pSvg.shapes.length}`);
  assert(pSvg.shapes[0].isBackdrop === true, 'Backdrop rect must be flagged isBackdrop=true');
  assert(pSvg.shapes[1].isBackdrop === false && pSvg.shapes[2].subpaths.length === 1, 'Primitives must parse cleanly');
  const stripped = serializeParsedSvg(pSvg, true);
  assert(!stripped.includes('width="300" height="300" fill="#fff"'), 'stripBackdrop=true must remove full-frame background rect');
  console.log('✓ 1. SVG Path Parser & Serializer passed');

  // 2A. Logo Polish: Wobbly tilted square -> snapped axes, crisp vertices, dramatic node reduction
  const wobblySq = buildWobblySquareSvg();
  const resSq = polishLogoSvg(wobblySq, {
    ...POLISH_PRESETS.geometric,
    straightLineSnap: 75,
    cornerSharpness: 85,
    axisSnap: true
  });
  assert(resSq.stats.nodeReductionPct >= 65, `Square node reduction too small: ${resSq.stats.nodeReductionPct}%`);
  assert(resSq.stats.axesSnapped >= 4, `Expected >=4 axis-snapped square edges, got ${resSq.stats.axesSnapped}`);
  assert(resSq.stats.linesSnapped === 4 && resSq.nodeCount === 4, `Expected 4 crisp rectangle edges, got lines=${resSq.stats.linesSnapped}, nodes=${resSq.nodeCount}`);
  console.log(`✓ 2A. Wobbly tilted square polished: ${resSq.stats.beforeNodes} -> ${resSq.stats.afterNodes} nodes (-${resSq.stats.nodeReductionPct}%), axes=${resSq.stats.axesSnapped}, sym=${resSq.stats.detectedSymmetry}`);

  // 2B. Logo Polish: Uneven wobbly ring -> thickness uniformity + circular arcs
  const ringSvg = buildUnevenWobblyRingSvg();
  const ringRawParsed = parseSvg(ringSvg);
  const measureRingThicknessStdDev = (svg: string) => {
    const p = parseSvg(svg);
    const fg = p.shapes.find(s => !s.isBackdrop);
    assert(Boolean(fg && fg.subpaths.length === 2), 'Ring must keep outer + hole subpaths');
    const outPts = sampleSubpath(fg!.subpaths[0], 4).pts;
    const inPts = sampleSubpath(fg!.subpaths[1], 4).pts;
    const outR = outPts.map(pt => Math.hypot(pt.x - 250, pt.y - 250));
    const inR = inPts.map(pt => Math.hypot(pt.x - 250, pt.y - 250));
    return {
      outerStd: stdDev(outR),
      innerStd: stdDev(inR),
      thicknessMean: outR.reduce((s, v) => s + v, 0) / outR.length - inR.reduce((s, v) => s + v, 0) / inR.length
    };
  };
  const beforeRing = measureRingThicknessStdDev(ringSvg);
  const ringPolishCfg: LogoPolishSettings = {
    curveSmoothness: 75,
    straightLineSnap: 45,
    thicknessUniformity: 85,
    cornerSharpness: 70,
    axisSnap: true,
    fitArcs: true,
    symmetryMode: 'auto',
    gridSnap: 0.5
  };
  const resRing = polishLogoSvg(ringSvg, ringPolishCfg);
  const afterRing = measureRingThicknessStdDev(resRing.svg);
  assert(resRing.stats.arcsFitted >= 2, `Ring should fit circular A arcs, got ${resRing.stats.arcsFitted}`);
  assert(afterRing.outerStd < beforeRing.outerStd * 0.5, `Ring outer radius wobble should drop drastically (${beforeRing.outerStd.toFixed(2)} -> ${afterRing.outerStd.toFixed(2)})`);
  assert(resRing.stats.thicknessCorrections > 0 || resRing.stats.arcsFitted >= 4, 'Thickness normalization / arc fit should refine uneven ring');
  void ringRawParsed;
  console.log(`✓ 2B. Uneven wobbly ring polished: ${resRing.stats.beforeNodes} -> ${resRing.stats.afterNodes} nodes, arcs=${resRing.stats.arcsFitted}, outerStd=${beforeRing.outerStd.toFixed(2)} -> ${afterRing.outerStd.toFixed(2)}`);

  // 2C. Logo Polish: Noisy smooth S-curve ribbon -> smooth cubics & node reduction
  const sCurveSvg = buildWobblySCurveRibbonSvg();
  const resCurve = polishLogoSvg(sCurveSvg, {
    ...POLISH_PRESETS.balanced,
    curveSmoothness: 75,
    straightLineSnap: 35,
    fitArcs: false
  });
  assert(resCurve.stats.nodeReductionPct >= 50, `S-curve node reduction expected >=50%, got ${resCurve.stats.nodeReductionPct}%`);
  assert(resCurve.stats.cubicsFitted >= 2, `Expected cubic Bézier spans in S-curve, got ${resCurve.stats.cubicsFitted}`);
  console.log(`✓ 2C. Wobbly S-curve polished: ${resCurve.stats.beforeNodes} -> ${resCurve.stats.afterNodes} nodes (-${resCurve.stats.nodeReductionPct}%), cubics=${resCurve.stats.cubicsFitted}`);

  // 2D. Raster -> Core Vectorize -> Logo Polish end-to-end check
  const W = 240, H = 240;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inBox = Math.abs(x - 120) <= 68 && Math.abs(y - 120) <= 68;
      const inHole = Math.hypot(x - 120, y - 120) <= 34;
      const fg = inBox && !inHole;
      rgba[i] = fg ? 15 : 252;
      rgba[i + 1] = fg ? 15 : 252;
      rgba[i + 2] = fg ? 15 : 252;
      rgba[i + 3] = 255;
    }
  }
  const vecDoc = vectorizeImage(rgba, W, H, { ...DEFAULT_LOGO_SETTINGS, autoIsolateSign: false });
  const vecSvg = renderSvg(vecDoc, {
    style: 'flat',
    colors: {},
    monochrome: true,
    invertMono: false,
    solidBackdrop: true,
    strokeScale: 1,
    cornerRounding: 0,
    background: null,
    padding: 0.1
  });
  const polishedVec = polishLogoSvg(vecSvg.svg, POLISH_PRESETS.balanced);
  assert(
    polishedVec.pathCount >= 1 && polishedVec.nodeCount <= vecSvg.nodeCount + 2,
    `Vectorize -> Polish end-to-end failed (raw=${vecSvg.nodeCount}, polished=${polishedVec.nodeCount})`
  );
  console.log(`✓ 2D. Vectorize -> Polish pipeline passed (${vecSvg.nodeCount} -> ${polishedVec.nodeCount} nodes)`);

  // 2E. High-resolution anti-aliased logos (Ring+Star, Shield+Letter 'A', Swoosh+Dot): verify raw & polished node economy
  const W2 = 600, H2 = 600;
  const aaRaster = (fn: (x: number, y: number) => boolean) => {
    const d = new Uint8ClampedArray(W2 * H2 * 4);
    const S = 3;
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
      let c = 0;
      for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) if (fn(x + (a + 0.5) / S, y + (b + 0.5) / S)) c++;
      const v = 252 - (c / (S * S)) * 237;
      const i = (y * W2 + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    return d;
  };
  const logoCases: [string, (x: number, y: number) => boolean][] = [
    [
      'ring_star',
      (x, y) => {
        const r = Math.hypot(x - 300, y - 300);
        if (r > 230 && r < 260) return true;
        const dx = Math.abs(x - 300), dy = Math.abs(y - 300);
        return Math.pow(dx / 170, 0.7) + Math.pow(dy / 170, 0.7) < 1 && r > 28;
      }
    ],
    [
      'shield_letter',
      (x, y) => {
        const dx = Math.abs(x - 300);
        const inShield = y > 90 && y < 500 && dx < 190 * (y < 300 ? 1 : Math.max(0, 1 - Math.pow((y - 300) / 200, 2)));
        const inA = (Math.abs(dx - Math.max(0, y - 180) * 0.28) < 24 && y > 180 && y < 420) || (y > 330 && y < 362 && dx < 80);
        return inShield && !inA;
      }
    ],
    [
      'swoosh_dot',
      (x, y) => {
        const t = (x - 90) / 420;
        if (t < 0 || t > 1) return Math.hypot(x - 470, y - 160) < 36;
        const yc = 380 - Math.sin(t * Math.PI) * 190;
        const w = 14 + 26 * Math.sin(t * Math.PI);
        return Math.abs(y - yc) < w || Math.hypot(x - 470, y - 160) < 36;
      }
    ]
  ];
  for (const [name, fn] of logoCases) {
    const doc = vectorizeImage(aaRaster(fn), W2, H2, { ...DEFAULT_LOGO_SETTINGS, autoIsolateSign: false });
    const raw = renderSvg(doc, {
      style: 'flat',
      colors: {},
      monochrome: true,
      invertMono: false,
      solidBackdrop: true,
      strokeScale: 1,
      cornerRounding: 0,
      background: null,
      padding: null
    });
    const pol = polishLogoSvg(raw.svg, POLISH_PRESETS.balanced);
    assert(pol.nodeCount <= raw.nodeCount, `${name} polish should not inflate nodes (${raw.nodeCount} -> ${pol.nodeCount})`);
  }
  console.log('✓ 2E. Ring+Star, Shield+Letter & Swoosh+Dot vectorize -> polish node reduction passed');

  // 3. Smart Font Matcher & Lockup Composition across all 4 layouts
  const traitsSq = analyzeMarkTraits(resSq.transparentSvg);
  const recsSq = recommendFontsForMark(traitsSq, 7);
  assert(recsSq.length >= 5 && recsSq.length <= 8, `Expected 5..8 font recommendations, got ${recsSq.length}`);
  assert(traitsSq.styleClass === 'geometric', `Polished square should classify as geometric, got ${traitsSq.styleClass}`);
  assert(traitsSq.palette.includes('#111111'), `Expected extracted palette to contain #111111, got ${traitsSq.palette.join(',')}`);
  for (const r of recsSq) {
    const meta = findFontInCatalog(r.font.family);
    assert(meta.weights.includes(r.suggestedWeight), `Suggested weight ${r.suggestedWeight} must be supported by ${r.font.family}`);
  }

  const traitsCurve = analyzeMarkTraits(resCurve.transparentSvg);
  const recsCurve = recommendFontsForMark(traitsCurve, 7);
  assert(traitsCurve.palette.includes('#2f6bff'), 'Blue S-curve palette extraction failed');
  assert(recsCurve.length === 7, 'Expected 7 recommendations for curved mark');

  const layouts: LockupLayout[] = ['icon-left', 'icon-top', 'icon-right', 'emblem'];
  for (const layout of layouts) {
    const lockup = composeFullLogoSvg(resRing.transparentSvg, {
      ...DEFAULT_FULL_LOGO_SETTINGS,
      brandName: 'APEX LABS',
      tagline: 'PRECISION OPTICS',
      brandFont: recsSq[0].font.family,
      fontWeight: recsSq[0].suggestedWeight,
      layout
    });
    assert(lockup.fullSvg.includes('APEX LABS'), `Layout ${layout} missing Brand Name`);
    assert(lockup.fullSvg.includes('fonts.googleapis.com/css2'), `Layout ${layout} missing Google Fonts @import`);
    assert(!lockup.markOnlySvg.includes('width="500" height="500" fill="#ffffff"'), `Layout ${layout} markOnlySvg must stay transparent`);
  }
  console.log(`✓ 3. Smart Font Matcher (${recsSq[0].font.family} ${recsSq[0].score}% match) & all 4 lockups passed`);

  // 4. Full Brand Package .ZIP generation & real `unzip -t` checksum validation
  const pkg = await buildBrandPackageZip(
    resRing.transparentSvg,
    {
      ...DEFAULT_FULL_LOGO_SETTINGS,
      brandName: 'APEX',
      tagline: 'VECTOR STUDIO',
      brandFont: recsSq[0].font.family,
      fontWeight: recsSq[0].suggestedWeight,
      brandColor: '#0d0f12',
      layout: 'emblem'
    },
    traitsSq
  );
  assert(pkg.fileList.includes('logo-full.svg'), 'ZIP missing logo-full.svg');
  assert(pkg.fileList.includes('logo-mark-only.svg'), 'ZIP missing logo-mark-only.svg');
  assert(pkg.fileList.includes('fonts/OFL.txt'), 'ZIP missing fonts/OFL.txt');
  assert(pkg.fileList.includes('brand-guide.txt'), 'ZIP missing brand-guide.txt');

  const zipPath = '/tmp/vectorcraft-verify.zip';
  const zipBuf = Buffer.from(await pkg.blob.arrayBuffer());
  writeFileSync(zipPath, zipBuf);
  const unzipOut = execSync(`unzip -t ${zipPath}`, { encoding: 'utf8' });
  assert(unzipOut.includes('No errors detected'), `unzip -t reported errors:\n${unzipOut}`);
  console.log(`✓ 4. .ZIP Brand Package built & verified with \`unzip -t\` (${zipBuf.length} bytes, files=${pkg.fileList.join(', ')})`);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
