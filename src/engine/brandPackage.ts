// Complete Brand Logo Package (.ZIP) Exporter:
// Bundles full SVG lockup, mark-only SVG, 2048px transparent PNGs for both,
// live-fetched open-source Google Fonts files + OFL.txt license notice, and brand-guide.txt.

import { findFontInCatalog, type MarkVisualTraits } from './fontMatcher';
import {
  buildGoogleFontsPageUrl,
  fetchGoogleFontFiles,
  SIL_OFL_LICENSE_TEXT,
  type DownloadedFontFile
} from './googleFonts';
import {
  composeFullLogoSvg,
  renderComposedLogoPng,
  type ComposedLogoResult,
  type FullLogoSettings
} from './logoLockup';
import { buildZipArchive, type ZipEntryInput } from './zipWriter';

export function generateBrandGuideText(
  settings: FullLogoSettings,
  composed: ComposedLogoResult,
  traits: MarkVisualTraits,
  downloadedFonts: DownloadedFontFile[]
): string {
  const brandMeta = findFontInCatalog(settings.brandFont);
  const tagFam = composed.effectiveTaglineFont;
  const tagMeta = findFontInCatalog(tagFam);
  const uniqPalette = Array.from(
    new Set([
      settings.brandColor.toLowerCase(),
      settings.taglineColor.toLowerCase(),
      ...traits.palette.map(c => c.toLowerCase())
    ])
  );

  const fontFilesList =
    downloadedFonts.length > 0
      ? downloadedFonts.map(f => `  - fonts/${f.filename} (${f.family}, weight ${f.weight})`).join('\n')
      : '  - Fonts fetched dynamically via Google Fonts CSS2 URL above (offline mode omitted binaries).';

  return `====================================================================
VECTORCRAFT — BRAND IDENTITY PACKAGE & STYLE GUIDE
====================================================================

BRAND NAME:      ${settings.brandName || '(Mark Only)'}
TAGLINE:         ${settings.tagline || '(None)'}
MARK SOURCE:     ${settings.markSource === 'polished' ? 'Logo Polish (Regularized Geometry)' : 'Original Vector Trace'}
LOCKUP LAYOUT:   ${settings.layout}

--------------------------------------------------------------------
TYPOGRAPHY (100% Free Open-Source Google Fonts)
--------------------------------------------------------------------
Primary Brand Font:  ${brandMeta.family}
  - Weight:          ${settings.fontWeight}
  - Letter Spacing:  ${settings.letterSpacing.toFixed(2)}em
  - License:         ${brandMeta.license} (Free for commercial & personal use)
  - Specimen URL:    ${buildGoogleFontsPageUrl(brandMeta.family)}

Tagline Font:        ${tagMeta.family}
  - Weight:          ${settings.taglineWeight}
  - Letter Spacing:  ${settings.taglineSpacing.toFixed(2)}em
  - License:         ${tagMeta.license}
  - Specimen URL:    ${buildGoogleFontsPageUrl(tagMeta.family)}

Google Fonts CSS2 Embed URL:
  ${composed.cssImportUrl}

Bundled Font Files:
${fontFilesList}
  - fonts/OFL.txt (Full SIL Open Font License 1.1 text)

--------------------------------------------------------------------
BRAND COLOR PALETTE
--------------------------------------------------------------------
  Brand Name Hex:    ${settings.brandColor.toUpperCase()}
  Tagline Hex:       ${settings.taglineColor.toUpperCase()}
  Mark Palette Hex:  ${uniqPalette.map(c => c.toUpperCase()).join(', ')}

--------------------------------------------------------------------
MARK GEOMETRIC PROFILE
--------------------------------------------------------------------
  Style Classification:  ${traits.styleClass} (${Math.round(traits.geometricity * 100)}% geometric)
  Stroke Weight:         ${traits.strokeClass} (${Math.round(traits.strokeWeight * 100)}%)
  Corner Character:      ${traits.cornerClass} (${Math.round(traits.cornerSharpness * 100)}%)
  Mark Aspect Ratio:     ${traits.aspectRatio}:1

--------------------------------------------------------------------
PACKAGE CONTENTS
--------------------------------------------------------------------
  - logo-full.svg               Combined vector mark + brand typography
  - logo-mark-only.svg          Standalone transparent vector mark
  - logo-full-transparent.png   2048px transparent raster lockup
  - logo-mark-transparent.png   2048px transparent raster mark
  - fonts/                      Open-source font files & OFL.txt
  - brand-guide.txt             This specification sheet
`;
}

export interface BrandPackageExportResult {
  blob: Blob;
  filename: string;
  fileList: string[];
  downloadedFontsCount: number;
}

export async function buildBrandPackageZip(
  markSvg: string,
  settings: FullLogoSettings,
  traits: MarkVisualTraits,
  onProgress?: (stage: string) => void
): Promise<BrandPackageExportResult> {
  onProgress?.('Composing SVG lockup…');
  const composed = composeFullLogoSvg(markSvg, settings);

  onProgress?.('Fetching Google Font files…');
  const fontReqs: { family: string; weight: number }[] = [
    { family: settings.brandFont, weight: settings.fontWeight }
  ];
  if (settings.tagline.trim()) {
    fontReqs.push({
      family: composed.effectiveTaglineFont,
      weight: settings.taglineWeight
    });
  }
  const downloadedFonts = await fetchGoogleFontFiles(fontReqs);

  const entries: ZipEntryInput[] = [
    { path: 'logo-full.svg', data: composed.fullSvg },
    { path: 'logo-mark-only.svg', data: composed.markOnlySvg }
  ];

  // Render high-res 2048px transparent PNGs when running inside browser canvas environment
  if (typeof document !== 'undefined') {
    onProgress?.('Rendering 2048px transparent PNGs…');
    const [fullPng, markPng] = await Promise.all([
      renderComposedLogoPng(composed, false, 2048),
      renderComposedLogoPng(composed, true, 2048)
    ]);
    entries.push(
      { path: 'logo-full-transparent.png', data: fullPng, compress: false },
      { path: 'logo-mark-transparent.png', data: markPng, compress: false }
    );
  }

  for (const fontFile of downloadedFonts) {
    entries.push({
      path: `fonts/${fontFile.filename}`,
      data: fontFile.data,
      compress: false
    });
  }
  entries.push({ path: 'fonts/OFL.txt', data: SIL_OFL_LICENSE_TEXT });

  const guide = generateBrandGuideText(settings, composed, traits, downloadedFonts);
  entries.push({ path: 'brand-guide.txt', data: guide });

  onProgress?.('Packaging .ZIP archive…');
  const zipBytes = await buildZipArchive(entries);
  const slug =
    (settings.brandName || 'brand-logo')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'brand-logo';

  const zipBuffer = new ArrayBuffer(zipBytes.byteLength);
  new Uint8Array(zipBuffer).set(zipBytes);

  return {
    blob: new Blob([zipBuffer], { type: 'application/zip' }),
    filename: `${slug}-brand-package.zip`,
    fileList: entries.map(e => e.path),
    downloadedFontsCount: downloadedFonts.length
  };
}
