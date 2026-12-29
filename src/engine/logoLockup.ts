// Brand Lockup SVG Composer & 2048px Transparent PNG Rasterizer.
// Combines the chosen mark SVG (Polished or Original) with smart-paired Google Fonts
// typography across 4 lockup layouts (`icon-left`, `icon-top`, `icon-right`, `emblem`),
// outputting self-contained `logo-full.svg`, `logo-mark-only.svg`, and crisp 2048px PNGs.

import { findFontInCatalog } from './fontMatcher';
import { buildGoogleFontsCssUrl, buildGoogleFontsPageUrl, loadGoogleFont } from './googleFonts';
import {
  fmtNum,
  parseSvg,
  serializeParsedSvg,
  subpathBBox,
  type ParsedSvg
} from './svgPathParser';

export type MarkSourceMode = 'polished' | 'original';
export type LockupLayout = 'icon-left' | 'icon-top' | 'icon-right' | 'emblem';

export interface FullLogoSettings {
  markSource: MarkSourceMode;
  brandName: string;
  tagline: string;
  brandFont: string;
  taglineFont: string;       // '' = match brandFont
  fontWeight: number;
  taglineWeight: number;
  letterSpacing: number;     // em (-0.06..0.35)
  taglineSpacing: number;    // em (0..0.45)
  uppercaseBrand: boolean;
  uppercaseTagline: boolean;
  brandColor: string;
  taglineColor: string;
  /** When true (default), recolors a single-colour mark to match `brandColor`. */
  syncMarkColor?: boolean;
  layout: LockupLayout;
  markScale: number;         // 0.6..1.5
  gap: number;               // 0.4..2.0
}

export const DEFAULT_FULL_LOGO_SETTINGS: FullLogoSettings = {
  markSource: 'polished',
  brandName: 'VECTORA',
  tagline: 'DESIGN STUDIO',
  brandFont: 'Space Grotesk',
  taglineFont: '',
  fontWeight: 700,
  taglineWeight: 500,
  letterSpacing: 0.02,
  taglineSpacing: 0.22,
  uppercaseBrand: false,
  uppercaseTagline: true,
  brandColor: '#111317',
  taglineColor: '#5a606d',
  syncMarkColor: true,
  layout: 'icon-left',
  markScale: 1,
  gap: 1
};

export interface LockupLayoutMetrics {
  canvasW: number;
  canvasH: number;
  markBox: { x: number; y: number; w: number; h: number };
  fgSrcBox: { x: number; y: number; w: number; h: number };
  brandText: {
    text: string;
    x: number;
    y: number;
    fontSize: number;
    fontFamily: string;
    fallbackStack: string;
    weight: number;
    trackingPx: number;
    anchor: 'start' | 'middle' | 'end';
    color: string;
  } | null;
  taglineText: {
    text: string;
    x: number;
    y: number;
    fontSize: number;
    fontFamily: string;
    fallbackStack: string;
    weight: number;
    trackingPx: number;
    anchor: 'start' | 'middle' | 'end';
    color: string;
  } | null;
  emblemFrame?: {
    x: number;
    y: number;
    w: number;
    h: number;
    rx: number;
    stroke: string;
    strokeW: number;
    divider?: { x1: number; y1: number; x2: number; y2: number };
  };
}

export interface ComposedLogoResult {
  fullSvg: string;
  markOnlySvg: string;
  viewBox: { x: number; y: number; w: number; h: number };
  markViewBox: { x: number; y: number; w: number; h: number };
  cssImportUrl: string;
  brandFontUrl: string;
  effectiveTaglineFont: string;
  metrics: LockupLayoutMetrics;
}

const escapeXml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

let measureCtx: CanvasRenderingContext2D | null = null;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!measureCtx) {
    const c = document.createElement('canvas');
    measureCtx = c.getContext('2d');
  }
  return measureCtx;
}

function measureTrackedTextWidth(
  text: string,
  fontSize: number,
  fontFamily: string,
  weight: number,
  trackingEm: number
): number {
  if (!text) return 0;
  const ctx = getMeasureCtx();
  const extra = Math.max(0, text.length - 1) * fontSize * trackingEm;
  if (ctx) {
    ctx.font = `${weight} ${fontSize}px "${fontFamily}", sans-serif`;
    const m = ctx.measureText(text).width;
    if (Number.isFinite(m) && m > 0) return m + extra;
  }
  // Deterministic fallback estimator in non-DOM/Node environments
  const avgAdvance = fontFamily.toLowerCase().includes('mono') ? 0.62 : 0.56;
  return text.length * fontSize * avgAdvance + extra;
}

function computeForegroundBox(parsed: ParsedSvg): { x: number; y: number; w: number; h: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const sh of parsed.shapes) {
    if (sh.isBackdrop) continue;
    for (const sp of sh.subpaths) {
      const bb = subpathBBox(sp);
      if (bb.w <= 0 && bb.h <= 0) continue;
      if (bb.x < minX) minX = bb.x;
      if (bb.y < minY) minY = bb.y;
      if (bb.x + bb.w > maxX) maxX = bb.x + bb.w;
      if (bb.y + bb.h > maxY) maxY = bb.y + bb.h;
    }
  }
  if (!Number.isFinite(minX) || maxX - minX < 2 || maxY - minY < 2) {
    return { ...parsed.viewBox };
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function extractInnerSvgContent(transparentSvg: string): { defsInner: string; bodyInner: string } {
  let inner = transparentSvg
    .replace(/^[\s\S]*?<svg\b[^>]*>/i, '')
    .replace(/<\/svg>\s*$/i, '')
    .trim();

  // Namespace any gradient IDs so fullSvg never collides with page SVG DOM
  const ids: string[] = [];
  const idRe = /\bid="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = idRe.exec(inner)) !== null) ids.push(m[1]);
  for (const id of ids) {
    const nextId = `vc-mark-${id}`;
    inner = inner.split(`id="${id}"`).join(`id="${nextId}"`);
    inner = inner.split(`url(#${id})`).join(`url(#${nextId})`);
  }

  let defsInner = '';
  const defsMatch = inner.match(/<defs\b[^>]*>([\s\S]*?)<\/defs>/i);
  if (defsMatch) {
    defsInner = defsMatch[1].trim();
    inner = inner.replace(defsMatch[0], '').trim();
  }
  return { defsInner, bodyInner: inner };
}

export function composeFullLogoSvg(
  rawOrPolishedMarkSvg: string,
  settings: FullLogoSettings
): ComposedLogoResult {
  const parsed = parseSvg(rawOrPolishedMarkSvg);

  // When syncMarkColor is enabled and the mark is single-colour, tint foreground shapes to brandColor
  const fgColors = new Set<string>();
  for (const sh of parsed.shapes) {
    if (sh.isBackdrop) continue;
    const c = (sh.attrs.fill && sh.attrs.fill !== 'none' ? sh.attrs.fill : sh.attrs.stroke) ?? '#000000';
    if (!c.startsWith('url(')) fgColors.add(c.toLowerCase());
  }
  if ((settings.syncMarkColor ?? true) && fgColors.size <= 1 && settings.brandColor) {
    for (const sh of parsed.shapes) {
      if (sh.isBackdrop) continue;
      if (sh.isStrokeOnly || sh.attrs.fill === 'none') {
        sh.attrs.stroke = settings.brandColor;
      } else {
        sh.attrs.fill = settings.brandColor;
        if (sh.attrs.stroke && sh.attrs.stroke !== 'none') {
          sh.attrs.stroke = settings.brandColor;
        }
      }
    }
  }

  const transparentMarkSvg = serializeParsedSvg(parsed, true);
  const fgSrc = computeForegroundBox(parsed);

  // Build crisp standalone transparent `logo-mark-only.svg` tightly framed around foreground
  const markPad = Math.max(fgSrc.w, fgSrc.h) * 0.08;
  const markVb = {
    x: fgSrc.x - markPad,
    y: fgSrc.y - markPad,
    w: fgSrc.w + markPad * 2,
    h: fgSrc.h + markPad * 2
  };
  const { defsInner: markDefsRaw, bodyInner: markBodyRaw } = extractInnerSvgContent(transparentMarkSvg);
  // Also produce un-namespaced clean mark-only SVG
  const cleanMarkOnlySvg = serializeParsedSvg(
    {
      ...parsed,
      viewBox: markVb,
      width: Math.round(markVb.w),
      height: Math.round(markVb.h)
    },
    true
  );

  // Typography setup
  const brandMeta = findFontInCatalog(settings.brandFont);
  const tagFontFamily = settings.taglineFont.trim() || settings.brandFont;
  const tagMeta = findFontInCatalog(tagFontFamily);

  const brandRaw = settings.uppercaseBrand
    ? settings.brandName.toUpperCase()
    : settings.brandName;
  const tagRaw = settings.uppercaseTagline
    ? settings.tagline.toUpperCase()
    : settings.tagline;
  const brandStr = brandRaw.trim();
  const tagStr = tagRaw.trim();

  // Normalized composition coordinate frame (brand font size = 76px baseline)
  const baseBrandSize = 76;
  const baseTagSize = 21;
  const brandW = measureTrackedTextWidth(
    brandStr,
    baseBrandSize,
    brandMeta.family,
    settings.fontWeight,
    settings.letterSpacing
  );
  const tagW = measureTrackedTextWidth(
    tagStr,
    baseTagSize,
    tagMeta.family,
    settings.taglineWeight,
    settings.taglineSpacing
  );
  const textBlockW = Math.max(brandW, tagW, brandStr || tagStr ? 40 : 0);

  const brandBlockH = brandStr ? baseBrandSize * 0.92 : 0;
  const tagTopGap = brandStr && tagStr ? baseTagSize * 0.85 : 0;
  const tagBlockH = tagStr ? baseTagSize * 0.92 : 0;
  const textBlockH = brandBlockH + tagTopGap + tagBlockH;

  // Target mark size in normalized lockup coordinates
  const markAsp = fgSrc.w / Math.max(1, fgSrc.h);
  const baseMarkTarget =
    settings.layout === 'icon-top' || settings.layout === 'emblem'
      ? 124 * settings.markScale
      : 108 * settings.markScale;

  let drawMarkW: number;
  let drawMarkH: number;
  if (markAsp >= 1) {
    drawMarkW = baseMarkTarget * Math.min(1.45, Math.sqrt(markAsp));
    drawMarkH = drawMarkW / markAsp;
  } else {
    drawMarkH = baseMarkTarget * Math.min(1.45, Math.sqrt(1 / markAsp));
    drawMarkW = drawMarkH * markAsp;
  }

  const gapPx = 34 * settings.gap;
  const outerPadX = 56;
  const outerPadY = 48;

  let canvasW: number;
  let canvasH: number;
  let markX = 0;
  let markY = 0;
  let textCenterX = 0;
  let brandY = 0;
  let tagY = 0;
  let anchor: 'start' | 'middle' | 'end' = 'start';
  let emblemFrame: LockupLayoutMetrics['emblemFrame'];

  const hasText = Boolean(brandStr || tagStr);

  if (!hasText) {
    canvasW = drawMarkW + outerPadX * 2;
    canvasH = drawMarkH + outerPadY * 2;
    markX = outerPadX;
    markY = outerPadY;
  } else if (settings.layout === 'icon-left') {
    const contentW = drawMarkW + gapPx + textBlockW;
    const contentH = Math.max(drawMarkH, textBlockH);
    canvasW = contentW + outerPadX * 2;
    canvasH = contentH + outerPadY * 2;
    markX = outerPadX;
    markY = outerPadY + (contentH - drawMarkH) * 0.5;
    textCenterX = outerPadX + drawMarkW + gapPx;
    const textTop = outerPadY + (contentH - textBlockH) * 0.5;
    brandY = textTop + baseBrandSize * 0.78;
    tagY = textTop + brandBlockH + tagTopGap + baseTagSize * 0.78;
    anchor = 'start';
  } else if (settings.layout === 'icon-right') {
    const contentW = textBlockW + gapPx + drawMarkW;
    const contentH = Math.max(drawMarkH, textBlockH);
    canvasW = contentW + outerPadX * 2;
    canvasH = contentH + outerPadY * 2;
    textCenterX = outerPadX + textBlockW;
    const textTop = outerPadY + (contentH - textBlockH) * 0.5;
    brandY = textTop + baseBrandSize * 0.78;
    tagY = textTop + brandBlockH + tagTopGap + baseTagSize * 0.78;
    markX = outerPadX + textBlockW + gapPx;
    markY = outerPadY + (contentH - drawMarkH) * 0.5;
    anchor = 'end';
  } else if (settings.layout === 'icon-top') {
    const contentW = Math.max(drawMarkW, textBlockW);
    const contentH = drawMarkH + gapPx * 0.9 + textBlockH;
    canvasW = contentW + outerPadX * 2;
    canvasH = contentH + outerPadY * 2;
    const cx = canvasW * 0.5;
    markX = cx - drawMarkW * 0.5;
    markY = outerPadY;
    textCenterX = cx;
    const textTop = outerPadY + drawMarkH + gapPx * 0.9;
    brandY = textTop + baseBrandSize * 0.78;
    tagY = textTop + brandBlockH + tagTopGap + baseTagSize * 0.78;
    anchor = 'middle';
  } else {
    // Emblem / Stacked badge lockup with fine typographic divider & crisp hairline border
    const innerPadX = 48;
    const innerPadY = 42;
    const dividerGap = 24 * settings.gap;
    const contentW = Math.max(drawMarkW + 44, textBlockW + 32, 240);
    const contentH = drawMarkH + dividerGap + textBlockH;
    const badgeW = contentW + innerPadX * 2;
    const badgeH = contentH + innerPadY * 2;
    canvasW = badgeW + 36 * 2;
    canvasH = badgeH + 36 * 2;
    const cx = canvasW * 0.5;
    markX = cx - drawMarkW * 0.5;
    markY = 36 + innerPadY;
    const divY = markY + drawMarkH + dividerGap * 0.48;
    textCenterX = cx;
    const textTop = markY + drawMarkH + dividerGap;
    brandY = textTop + baseBrandSize * 0.78;
    tagY = textTop + brandBlockH + tagTopGap + baseTagSize * 0.78;
    anchor = 'middle';
    emblemFrame = {
      x: 36,
      y: 36,
      w: badgeW,
      h: badgeH,
      rx: 18,
      stroke: settings.brandColor,
      strokeW: 2.5,
      divider: {
        x1: cx - Math.min(contentW * 0.38, 120),
        y1: divY,
        x2: cx + Math.min(contentW * 0.38, 120),
        y2: divY
      }
    };
  }

  // Google Fonts CSS2 URL covering both brand and tagline fonts & weights
  const familyWeightMap = new Map<string, Set<number>>();
  const addFamWeight = (fam: string, w: number) => {
    if (!familyWeightMap.has(fam)) familyWeightMap.set(fam, new Set());
    familyWeightMap.get(fam)!.add(w);
  };
  addFamWeight(brandMeta.family, settings.fontWeight);
  if (tagStr) addFamWeight(tagMeta.family, settings.taglineWeight);

  const familyQueryParts = Array.from(familyWeightMap.entries()).map(([fam, ws]) => {
    const enc = encodeURIComponent(fam).replace(/%20/g, '+');
    const sorted = Array.from(ws).sort((a, b) => a - b);
    return `family=${enc}:wght@${sorted.join(';')}`;
  });
  const cssImportUrl = `https://fonts.googleapis.com/css2?${familyQueryParts.join('&')}&display=swap`;
  const brandFontUrl = buildGoogleFontsPageUrl(brandMeta.family);

  const scaleM = drawMarkW / Math.max(1e-3, fgSrc.w);
  const trStr = `translate(${fmtNum(markX - fgSrc.x * scaleM)} ${fmtNum(markY - fgSrc.y * scaleM)}) scale(${fmtNum(scaleM * 1000) === '1000' ? '1' : scaleM.toFixed(4)})`;

  const svgDefsParts: string[] = [
    `<style type="text/css">@import url('${escapeXml(cssImportUrl)}');</style>`
  ];
  if (markDefsRaw) svgDefsParts.push(markDefsRaw);

  const bodyLines: string[] = [];

  if (emblemFrame) {
    bodyLines.push(
      `  <rect x="${fmtNum(emblemFrame.x)}" y="${fmtNum(emblemFrame.y)}" width="${fmtNum(emblemFrame.w)}" height="${fmtNum(emblemFrame.h)}" rx="${fmtNum(emblemFrame.rx)}" fill="none" stroke="${escapeXml(emblemFrame.stroke)}" stroke-width="${fmtNum(emblemFrame.strokeW)}" stroke-opacity="0.88"/>`
    );
    if (emblemFrame.divider) {
      bodyLines.push(
        `  <line x1="${fmtNum(emblemFrame.divider.x1)}" y1="${fmtNum(emblemFrame.divider.y1)}" x2="${fmtNum(emblemFrame.divider.x2)}" y2="${fmtNum(emblemFrame.divider.y2)}" stroke="${escapeXml(emblemFrame.stroke)}" stroke-width="1.6" stroke-opacity="0.35"/>`
      );
    }
  }

  bodyLines.push(`  <g id="brand-mark" transform="${trStr}">`);
  bodyLines.push(markBodyRaw);
  bodyLines.push(`  </g>`);

  if (brandStr) {
    const familyAttr = `'${brandMeta.family}', ${brandMeta.fallbackStack}`;
    const trackPx = baseBrandSize * settings.letterSpacing;
    const optX =
      anchor === 'middle' ? textCenterX + trackPx * 0.5 : anchor === 'end' ? textCenterX + trackPx : textCenterX;
    bodyLines.push(
      `  <text id="brand-name" x="${fmtNum(optX)}" y="${fmtNum(brandY)}" text-anchor="${anchor}" fill="${escapeXml(settings.brandColor)}" font-family="${escapeXml(familyAttr)}" font-size="${fmtNum(baseBrandSize)}" font-weight="${settings.fontWeight}" letter-spacing="${fmtNum(trackPx)}">${escapeXml(brandStr)}</text>`
    );
  }

  if (tagStr) {
    const familyAttr = `'${tagMeta.family}', ${tagMeta.fallbackStack}`;
    const trackPx = baseTagSize * settings.taglineSpacing;
    const optX =
      anchor === 'middle' ? textCenterX + trackPx * 0.5 : anchor === 'end' ? textCenterX + trackPx : textCenterX;
    bodyLines.push(
      `  <text id="brand-tagline" x="${fmtNum(optX)}" y="${fmtNum(tagY)}" text-anchor="${anchor}" fill="${escapeXml(settings.taglineColor)}" font-family="${escapeXml(familyAttr)}" font-size="${fmtNum(baseTagSize)}" font-weight="${settings.taglineWeight}" letter-spacing="${fmtNum(trackPx)}">${escapeXml(tagStr)}</text>`
    );
  }

  const fullSvg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmtNum(canvasW)} ${fmtNum(canvasH)}" width="${Math.round(canvasW)}" height="${Math.round(canvasH)}" data-google-font="${escapeXml(brandMeta.family)}" data-font-weight="${settings.fontWeight}">\n` +
    `  <metadata>VectorCraft Brand Lockup | Brand Font: ${escapeXml(brandMeta.family)} (${settings.fontWeight}) | Tagline Font: ${escapeXml(tagMeta.family)} (${settings.taglineWeight}) | License: ${escapeXml(brandMeta.license)} | ${escapeXml(brandFontUrl)}</metadata>\n` +
    `  <defs>\n    ${svgDefsParts.join('\n    ')}\n  </defs>\n` +
    bodyLines.join('\n') +
    `\n</svg>`;

  // Keep unused import check clean when called without buildGoogleFontsCssUrl
  void buildGoogleFontsCssUrl;

  return {
    fullSvg,
    markOnlySvg: cleanMarkOnlySvg,
    viewBox: { x: 0, y: 0, w: canvasW, h: canvasH },
    markViewBox: markVb,
    cssImportUrl,
    brandFontUrl,
    effectiveTaglineFont: tagMeta.family,
    metrics: {
      canvasW,
      canvasH,
      markBox: { x: markX, y: markY, w: drawMarkW, h: drawMarkH },
      fgSrcBox: fgSrc,
      brandText: brandStr
        ? {
            text: brandStr,
            x: textCenterX,
            y: brandY,
            fontSize: baseBrandSize,
            fontFamily: brandMeta.family,
            fallbackStack: brandMeta.fallbackStack,
            weight: settings.fontWeight,
            trackingPx: baseBrandSize * settings.letterSpacing,
            anchor,
            color: settings.brandColor
          }
        : null,
      taglineText: tagStr
        ? {
            text: tagStr,
            x: textCenterX,
            y: tagY,
            fontSize: baseTagSize,
            fontFamily: tagMeta.family,
            fallbackStack: tagMeta.fallbackStack,
            weight: settings.taglineWeight,
            trackingPx: baseTagSize * settings.taglineSpacing,
            anchor,
            color: settings.taglineColor
          }
        : null,
      emblemFrame
    }
  };
}

// ─── High-Res 2048px Transparent PNG Renderer (Browser) ──────────

function drawTrackedTextCanvas(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  trackingPx: number,
  anchor: 'start' | 'middle' | 'end'
) {
  const chars = Array.from(text);
  const widths = chars.map(ch => ctx.measureText(ch).width);
  const totalW =
    widths.reduce((s, w) => s + w, 0) + Math.max(0, chars.length - 1) * trackingPx;
  let curX = anchor === 'middle' ? x - totalW * 0.5 : anchor === 'end' ? x - totalW : x;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], curX, y);
    curX += widths[i] + trackingPx;
  }
}

export async function renderComposedLogoPng(
  composed: ComposedLogoResult,
  markOnly: boolean,
  maxDim = 2048
): Promise<Uint8Array> {
  if (typeof document === 'undefined') {
    throw new Error('PNG rendering requires a browser canvas environment.');
  }

  const m = composed.metrics;
  const srcW = markOnly ? composed.markViewBox.w : m.canvasW;
  const srcH = markOnly ? composed.markViewBox.h : m.canvasH;
  const scale = maxDim / Math.max(1, srcW, srcH);
  const outW = Math.max(16, Math.round(srcW * scale));
  const outH = Math.max(16, Math.round(srcH * scale));

  // Ensure Google Fonts are loaded onto the page so canvas draws crisp webfont glyphs
  if (!markOnly) {
    const loads: Promise<void>[] = [];
    if (m.brandText) loads.push(loadGoogleFont(m.brandText.fontFamily, [m.brandText.weight]));
    if (m.taglineText) loads.push(loadGoogleFont(m.taglineText.fontFamily, [m.taglineText.weight]));
    await Promise.all(loads);
    if (document.fonts?.ready) {
      await Promise.race([document.fonts.ready, new Promise<void>(r => setTimeout(r, 1500))]);
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not initialize 2D canvas for PNG export.');

  // Load mark SVG image cleanly (mark SVG contains pure vectors — zero external @import risk)
  const loadMarkImg = (svgStr: string): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
      const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Failed to rasterize mark SVG.')); };
      img.src = url;
    });

  if (markOnly) {
    const img = await loadMarkImg(composed.markOnlySvg);
    ctx.drawImage(img, 0, 0, outW, outH);
  } else {
    ctx.save();
    ctx.scale(scale, scale);

    // 1. Emblem border + divider
    if (m.emblemFrame) {
      const f = m.emblemFrame;
      ctx.save();
      ctx.strokeStyle = f.stroke;
      ctx.globalAlpha = 0.88;
      ctx.lineWidth = f.strokeW;
      ctx.beginPath();
      ctx.roundRect(f.x, f.y, f.w, f.h, f.rx);
      ctx.stroke();
      if (f.divider) {
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(f.divider.x1, f.divider.y1);
        ctx.lineTo(f.divider.x2, f.divider.y2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Vector Mark drawn into exact lockup bounding rectangle
    // Map tight fgSrcBox directly onto markBox inside markOnlySvg (or use full markOnlySvg scaled appropriately)
    const img = await loadMarkImg(composed.markOnlySvg);
    const vb = composed.markViewBox;
    const padRatioL = (m.fgSrcBox.x - vb.x) / vb.w;
    const padRatioT = (m.fgSrcBox.y - vb.y) / vb.h;
    const padRatioW = m.fgSrcBox.w / vb.w;
    const padRatioH = m.fgSrcBox.h / vb.h;
    const dstFullW = m.markBox.w / Math.max(1e-3, padRatioW);
    const dstFullH = m.markBox.h / Math.max(1e-3, padRatioH);
    const dstX = m.markBox.x - padRatioL * dstFullW;
    const dstY = m.markBox.y - padRatioT * dstFullH;
    ctx.drawImage(img, dstX, dstY, dstFullW, dstFullH);

    // 3. Brand Name & Tagline rendered in exact loaded Google Font
    if (m.brandText) {
      const bt = m.brandText;
      ctx.fillStyle = bt.color;
      ctx.font = `${bt.weight} ${bt.fontSize}px "${bt.fontFamily}", ${bt.fallbackStack}`;
      drawTrackedTextCanvas(ctx, bt.text, bt.x, bt.y, bt.trackingPx, bt.anchor);
    }

    if (m.taglineText) {
      const tt = m.taglineText;
      ctx.fillStyle = tt.color;
      ctx.font = `${tt.weight} ${tt.fontSize}px "${tt.fontFamily}", ${tt.fallbackStack}`;
      drawTrackedTextCanvas(ctx, tt.text, tt.x, tt.y, tt.trackingPx, tt.anchor);
    }

    ctx.restore();
  }

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Canvas PNG export failed.'))), 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}
