// Curated 100% Free & Open-Source Google Fonts catalog, SVG visual trait extractor,
// and Smart Font Matcher for pairing marks with harmonizing typography.

import { parseSvg, sampleSubpath, subpathBBox, subpathPerimeter, subpathSignedArea } from './svgPathParser';

export type FontCategoryId =
  | 'geometric-sans'
  | 'modern-serif'
  | 'display'
  | 'handwritten-organic';

export interface FontCatalogEntry {
  family: string;
  category: FontCategoryId;
  weights: number[];
  defaultWeight: number;
  license: 'SIL Open Font License 1.1' | 'Apache License 2.0';
  fallbackStack: string;
  tag: string;
  /** Target visual profile matching mark traits (all normalized 0..1). */
  traits: {
    weight: number;      // 0 = hairline/light, 0.5 = medium, 1 = heavy/bold
    sharpness: number;   // 0 = soft/rounded, 1 = angular/sharp
    geometric: number;   // 0 = handwritten/organic, 1 = strict geometric
    preferredTracking: number; // recommended letter-spacing in em
  };
}

export const FONT_CATEGORIES: { id: FontCategoryId; label: string }[] = [
  { id: 'geometric-sans', label: 'Geo Sans' },
  { id: 'modern-serif', label: 'Modern Serif' },
  { id: 'display', label: 'Display' },
  { id: 'handwritten-organic', label: 'Organic' }
];

export const GOOGLE_FONT_CATALOG: FontCatalogEntry[] = [
  // Geometric & Modern Sans
  {
    family: 'Inter',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
    tag: 'Swiss precision sans',
    traits: { weight: 0.5, sharpness: 0.68, geometric: 0.78, preferredTracking: -0.02 }
  },
  {
    family: 'Plus Jakarta Sans',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Warm modern identity',
    traits: { weight: 0.62, sharpness: 0.52, geometric: 0.72, preferredTracking: -0.015 }
  },
  {
    family: 'Space Grotesk',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Technical angular geometry',
    traits: { weight: 0.6, sharpness: 0.85, geometric: 0.9, preferredTracking: -0.02 }
  },
  {
    family: 'Montserrat',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700, 800, 900],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Classic bold geometric',
    traits: { weight: 0.74, sharpness: 0.72, geometric: 0.92, preferredTracking: 0.04 }
  },
  {
    family: 'DM Sans',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Crisp minimalist grotesk',
    traits: { weight: 0.45, sharpness: 0.58, geometric: 0.82, preferredTracking: -0.01 }
  },
  {
    family: 'Outfit',
    category: 'geometric-sans',
    weights: [300, 400, 500, 600, 700, 800],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Clean circular geometry',
    traits: { weight: 0.56, sharpness: 0.42, geometric: 0.94, preferredTracking: 0.01 }
  },
  {
    family: 'Sora',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Architectural grid sans',
    traits: { weight: 0.54, sharpness: 0.78, geometric: 0.88, preferredTracking: 0.0 }
  },
  {
    family: 'Manrope',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Balanced humanist geo',
    traits: { weight: 0.5, sharpness: 0.48, geometric: 0.65, preferredTracking: -0.01 }
  },
  {
    family: 'Poppins',
    category: 'geometric-sans',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Friendly circular bowls',
    traits: { weight: 0.58, sharpness: 0.35, geometric: 0.86, preferredTracking: 0.0 }
  },

  // Modern Serif
  {
    family: 'Playfair Display',
    category: 'modern-serif',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'Georgia, Cambria, "Times New Roman", serif',
    tag: 'High-contrast editorial luxury',
    traits: { weight: 0.64, sharpness: 0.78, geometric: 0.52, preferredTracking: -0.01 }
  },
  {
    family: 'Lora',
    category: 'modern-serif',
    weights: [400, 500, 600, 700],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'Georgia, "Times New Roman", serif',
    tag: 'Brushed contemporary serif',
    traits: { weight: 0.46, sharpness: 0.44, geometric: 0.36, preferredTracking: 0.0 }
  },
  {
    family: 'Fraunces',
    category: 'modern-serif',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'Georgia, serif',
    tag: 'Soft curved sculpted serif',
    traits: { weight: 0.72, sharpness: 0.24, geometric: 0.28, preferredTracking: -0.02 }
  },
  {
    family: 'Cormorant Garamond',
    category: 'modern-serif',
    weights: [400, 500, 600, 700],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'Georgia, serif',
    tag: 'Refined fine-line serif',
    traits: { weight: 0.24, sharpness: 0.76, geometric: 0.48, preferredTracking: 0.03 }
  },
  {
    family: 'Instrument Serif',
    category: 'modern-serif',
    weights: [400],
    defaultWeight: 400,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'Georgia, serif',
    tag: 'Condensed modern fashion serif',
    traits: { weight: 0.32, sharpness: 0.68, geometric: 0.55, preferredTracking: 0.01 }
  },
  {
    family: 'Libre Baskerville',
    category: 'modern-serif',
    weights: [400, 700],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'Georgia, serif',
    tag: 'Classic emblem serif',
    traits: { weight: 0.62, sharpness: 0.66, geometric: 0.5, preferredTracking: 0.01 }
  },

  // Display
  {
    family: 'Syne',
    category: 'display',
    weights: [500, 600, 700, 800],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Sculptural studio wide',
    traits: { weight: 0.78, sharpness: 0.66, geometric: 0.72, preferredTracking: -0.02 }
  },
  {
    family: 'Bricolage Grotesque',
    category: 'display',
    weights: [400, 500, 600, 700, 800],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Expressive craft grotesk',
    traits: { weight: 0.68, sharpness: 0.56, geometric: 0.48, preferredTracking: -0.02 }
  },
  {
    family: 'Unbounded',
    category: 'display',
    weights: [400, 500, 600, 700, 800, 900],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Extended futuristic mark',
    traits: { weight: 0.82, sharpness: 0.72, geometric: 0.88, preferredTracking: 0.02 }
  },
  {
    family: 'Bebas Neue',
    category: 'display',
    weights: [400],
    defaultWeight: 400,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'Impact, ui-sans-serif, sans-serif',
    tag: 'Tall architectural poster caps',
    traits: { weight: 0.76, sharpness: 0.92, geometric: 0.9, preferredTracking: 0.06 }
  },
  {
    family: 'Archivo Black',
    category: 'display',
    weights: [400],
    defaultWeight: 400,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-sans-serif, system-ui, sans-serif',
    tag: 'Heavy Swiss block wordmark',
    traits: { weight: 0.96, sharpness: 0.8, geometric: 0.86, preferredTracking: -0.01 }
  },
  {
    family: 'Space Mono',
    category: 'display',
    weights: [400, 700],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-monospace, monospace',
    tag: 'Engineering mono stamp',
    traits: { weight: 0.56, sharpness: 0.86, geometric: 0.92, preferredTracking: 0.04 }
  },

  // Handwritten / Organic
  {
    family: 'Fredoka',
    category: 'handwritten-organic',
    weights: [400, 500, 600, 700],
    defaultWeight: 600,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'ui-rounded, ui-sans-serif, sans-serif',
    tag: 'Rounded tactile curves',
    traits: { weight: 0.66, sharpness: 0.14, geometric: 0.45, preferredTracking: 0.01 }
  },
  {
    family: 'Caveat',
    category: 'handwritten-organic',
    weights: [400, 500, 600, 700],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'cursive, sans-serif',
    tag: 'Spontaneous brush script',
    traits: { weight: 0.42, sharpness: 0.2, geometric: 0.12, preferredTracking: 0.01 }
  },
  {
    family: 'Kalam',
    category: 'handwritten-organic',
    weights: [400, 700],
    defaultWeight: 700,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'cursive, sans-serif',
    tag: 'Natural felt-pen stroke',
    traits: { weight: 0.58, sharpness: 0.25, geometric: 0.16, preferredTracking: 0.01 }
  },
  {
    family: 'Pacifico',
    category: 'handwritten-organic',
    weights: [400],
    defaultWeight: 400,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'cursive, sans-serif',
    tag: 'Fluid connected script',
    traits: { weight: 0.68, sharpness: 0.12, geometric: 0.18, preferredTracking: 0.0 }
  },
  {
    family: 'Architects Daughter',
    category: 'handwritten-organic',
    weights: [400],
    defaultWeight: 400,
    license: 'SIL Open Font License 1.1',
    fallbackStack: 'cursive, sans-serif',
    tag: 'Drafting table hand-lettering',
    traits: { weight: 0.34, sharpness: 0.54, geometric: 0.28, preferredTracking: 0.02 }
  }
];

export function findFontInCatalog(family: string): FontCatalogEntry {
  return (
    GOOGLE_FONT_CATALOG.find(f => f.family.toLowerCase() === family.toLowerCase()) ??
    GOOGLE_FONT_CATALOG[0]
  );
}

// ─── Mark Visual Trait Extraction ────────────────────────────────

export interface MarkVisualTraits {
  strokeWeight: number;   // 0..1
  strokeClass: 'light' | 'medium' | 'bold';
  cornerSharpness: number; // 0..1
  cornerClass: 'soft' | 'balanced' | 'sharp';
  geometricity: number;   // 0..1
  styleClass: 'organic' | 'balanced' | 'geometric';
  aspectRatio: number;    // width / height
  palette: string[];      // extracted foreground hex colors sorted by salience
}

function normalizeHexColor(c: string | undefined): string | null {
  if (!c) return null;
  const s = c.trim();
  if (!s || s === 'none' || s.startsWith('url(')) return null;
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  const rgbM = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbM) {
    const h = (v: number) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
    return `#${h(Number(rgbM[1]))}${h(Number(rgbM[2]))}${h(Number(rgbM[3]))}`;
  }
  return null;
}

export function analyzeMarkTraits(svg: string): MarkVisualTraits {
  const parsed = parseSvg(svg);
  let totalArea = 0;
  let totalPerim = 0;
  let lineArcCount = 0;
  let cubicCount = 0;
  let totalSegs = 0;
  let axisAlignedLines = 0;
  let sharpJunctions = 0;
  let smoothJunctions = 0;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const colorWeights = new Map<string, number>();

  const diag = Math.hypot(parsed.viewBox.w, parsed.viewBox.h) || 500;
  const strokeWidths: number[] = [];

  for (const sh of parsed.shapes) {
    if (sh.isBackdrop || sh.subpaths.length === 0) continue;

    let shapeArea = 0;
    for (const sp of sh.subpaths) {
      const a = Math.abs(subpathSignedArea(sp));
      const p = subpathPerimeter(sp);
      totalArea += a;
      totalPerim += p;
      shapeArea += Math.max(10, a + p * 2);

      const bb = subpathBBox(sp);
      if (bb.w > 0 || bb.h > 0) {
        if (bb.x < minX) minX = bb.x;
        if (bb.y < minY) minY = bb.y;
        if (bb.x + bb.w > maxX) maxX = bb.x + bb.w;
        if (bb.y + bb.h > maxY) maxY = bb.y + bb.h;
      }

      let cur = sp.start;
      for (let i = 0; i < sp.segs.length; i++) {
        const s = sp.segs[i];
        totalSegs++;
        if (s.t === 'L' || s.t === 'A') {
          lineArcCount++;
          if (s.t === 'L') {
            const dx = s.p.x - cur.x;
            const dy = s.p.y - cur.y;
            const len = Math.hypot(dx, dy);
            if (len > 4) {
              const ang = Math.atan2(dy, dx);
              const snap45 = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
              if (Math.abs(ang - snap45) < (6 * Math.PI) / 180) axisAlignedLines++;
            }
          }
        } else {
          cubicCount++;
        }

        // Check junction corner sharpness between consecutive segments
        const next = sp.segs[(i + 1) % sp.segs.length];
        if (sp.closed || i + 1 < sp.segs.length) {
          const vIn = s.t === 'C'
            ? { x: s.p.x - s.c2.x, y: s.p.y - s.c2.y }
            : { x: s.p.x - cur.x, y: s.p.y - cur.y };
          const vOut = next.t === 'C'
            ? { x: next.c1.x - s.p.x, y: next.c1.y - s.p.y }
            : { x: next.p.x - s.p.x, y: next.p.y - s.p.y };
          const li = Math.hypot(vIn.x, vIn.y);
          const lo = Math.hypot(vOut.x, vOut.y);
          if (li > 0.5 && lo > 0.5) {
            const c = (vIn.x * vOut.x + vIn.y * vOut.y) / (li * lo);
            if (c < Math.cos((28 * Math.PI) / 180)) sharpJunctions++;
            else smoothJunctions++;
          }
        }
        cur = s.p;
      }

      if (sharpJunctions + smoothJunctions === 0) {
        const samp = sampleSubpath(sp, Math.max(2, diag / 200));
        if (samp.sharpIndices.length > 0) sharpJunctions += samp.sharpIndices.length;
      }
    }

    if (sh.isStrokeOnly && sh.attrs['stroke-width']) {
      const sw = parseFloat(sh.attrs['stroke-width']);
      if (Number.isFinite(sw) && sw > 0) strokeWidths.push(sw);
    }

    const col =
      normalizeHexColor(sh.attrs.fill) ?? normalizeHexColor(sh.attrs.stroke);
    if (col) {
      colorWeights.set(col, (colorWeights.get(col) ?? 0) + shapeArea);
    }
  }

  const fgW = Number.isFinite(minX) ? Math.max(1, maxX - minX) : parsed.viewBox.w;
  const fgH = Number.isFinite(minY) ? Math.max(1, maxY - minY) : parsed.viewBox.h;
  const fgDiag = Math.hypot(fgW, fgH) || diag;

  // Hydraulic stroke thickness proxy = 2 * Area / Perimeter (equals exact thickness for uniform bands)
  let strokeRatio = 0.08;
  if (strokeWidths.length > 0 && totalArea < 1) {
    const meanSw = strokeWidths.reduce((s, w) => s + w, 0) / strokeWidths.length;
    strokeRatio = meanSw / fgDiag;
  } else if (totalPerim > 10) {
    const hydraulicThickness = (2 * totalArea) / totalPerim;
    strokeRatio = hydraulicThickness / fgDiag;
  }
  const strokeWeight = Math.max(0.12, Math.min(0.95, (strokeRatio - 0.015) / 0.14));

  const jTotal = sharpJunctions + smoothJunctions;
  const sharpRatio = jTotal > 0 ? sharpJunctions / jTotal : (lineArcCount > cubicCount ? 0.65 : 0.35);
  const cornerSharpness = Math.max(0.1, Math.min(0.95, sharpRatio * 0.9 + (axisAlignedLines > 0 ? 0.12 : 0)));

  const segGeoFrac = totalSegs > 0 ? (lineArcCount + axisAlignedLines * 0.5) / (totalSegs * 1.15) : 0.6;
  const nodeCompactness = totalSegs > 0 ? Math.max(0, 1 - Math.max(0, totalSegs - 28) / 140) : 0.6;
  const geometricity = Math.max(0.1, Math.min(0.96, segGeoFrac * 0.62 + nodeCompactness * 0.38));

  const strokeClass = strokeWeight < 0.36 ? 'light' : strokeWeight > 0.64 ? 'bold' : 'medium';
  const cornerClass = cornerSharpness < 0.38 ? 'soft' : cornerSharpness > 0.64 ? 'sharp' : 'balanced';
  const styleClass = geometricity < 0.4 ? 'organic' : geometricity > 0.66 ? 'geometric' : 'balanced';

  const palette = Array.from(colorWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([hex]) => hex);
  if (palette.length === 0) palette.push('#000000');

  return {
    strokeWeight,
    strokeClass,
    cornerSharpness,
    cornerClass,
    geometricity,
    styleClass,
    aspectRatio: Math.round((fgW / fgH) * 100) / 100,
    palette
  };
}

// ─── Smart Font Matcher ──────────────────────────────────────────

export interface FontRecommendation {
  font: FontCatalogEntry;
  score: number;            // 0..100
  suggestedWeight: number;
  suggestedTracking: number;
  reason: string;
}

function closestWeight(target01: number, available: number[]): number {
  const targetWeight = 300 + target01 * 550;
  let best = available[0];
  let bestD = Infinity;
  for (const w of available) {
    const d = Math.abs(w - targetWeight);
    if (d < bestD) { bestD = d; best = w; }
  }
  return best;
}

export function recommendFontsForMark(
  traits: MarkVisualTraits,
  count = 7
): FontRecommendation[] {
  const scored = GOOGLE_FONT_CATALOG.map(font => {
    const dw = font.traits.weight - traits.strokeWeight;
    const ds = font.traits.sharpness - traits.cornerSharpness;
    const dg = font.traits.geometric - traits.geometricity;

    // Weighted trait distance in [0..~1.5]
    let dist = Math.sqrt(dw * dw * 1.15 + ds * ds * 1.25 + dg * dg * 1.6);

    // Subtle harmony bias by mark archetype
    if (traits.styleClass === 'geometric' && font.category === 'geometric-sans') dist -= 0.08;
    if (traits.styleClass === 'organic' && font.category === 'handwritten-organic') dist -= 0.14;
    if (traits.strokeClass === 'light' && traits.cornerClass === 'sharp' && font.category === 'modern-serif') dist -= 0.06;
    if (traits.aspectRatio > 1.8 && font.category === 'display' && font.traits.preferredTracking > 0) dist -= 0.04;

    const score = Math.round(Math.max(48, Math.min(99, 100 - dist * 52)));
    const suggestedWeight = closestWeight(traits.strokeWeight, font.weights);

    const reasons: string[] = [];
    if (traits.styleClass === 'geometric' && font.traits.geometric >= 0.7) {
      reasons.push('mirrors geometric precision');
    } else if (traits.styleClass === 'organic' && font.traits.geometric <= 0.4) {
      reasons.push('complements organic hand-drawn rhythm');
    } else if (font.category === 'modern-serif') {
      reasons.push('adds editorial serif contrast');
    }

    if (traits.cornerClass === 'sharp' && font.traits.sharpness >= 0.65) {
      reasons.push('crisp terminals match sharp vertices');
    } else if (traits.cornerClass === 'soft' && font.traits.sharpness <= 0.45) {
      reasons.push('smooth bowls echo rounded curves');
    }

    reasons.push(`${suggestedWeight} weight balances ${traits.strokeClass} strokes`);

    return {
      font,
      score,
      suggestedWeight,
      suggestedTracking: font.traits.preferredTracking,
      reason: reasons.slice(0, 2).join(' · ')
    };
  });

  scored.sort((a, b) => b.score - a.score);

  // Pick top matches while ensuring category variety in the top 7 list
  const picked: FontRecommendation[] = [];
  const catCounts = new Map<FontCategoryId, number>();

  for (const item of scored) {
    if (picked.length >= count) break;
    const cCount = catCounts.get(item.font.category) ?? 0;
    if (cCount >= 4 && scored.length > count + 2) continue;
    picked.push(item);
    catCounts.set(item.font.category, cCount + 1);
  }

  for (const item of scored) {
    if (picked.length >= count) break;
    if (!picked.includes(item)) picked.push(item);
  }

  return picked;
}
