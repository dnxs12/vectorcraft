// Dynamic Google Fonts CSS2 loader & font binary downloader for brand package ZIPs.
// All fonts in the catalog use SIL Open Font License 1.1 or Apache License 2.0
// (100% free for commercial and personal brand identity work).

export interface DownloadedFontFile {
  filename: string;
  family: string;
  weight: number;
  format: 'woff2' | 'ttf' | 'otf';
  data: Uint8Array;
  cssUrl: string;
}

const loadedFontKeys = new Set<string>();

export function buildGoogleFontsCssUrl(family: string, weights: number[]): string {
  const uniq = Array.from(new Set(weights.length ? weights : [400])).sort((a, b) => a - b);
  const encodedFamily = encodeURIComponent(family).replace(/%20/g, '+');
  return `https://fonts.googleapis.com/css2?family=${encodedFamily}:wght@${uniq.join(';')}&display=swap`;
}

export function buildGoogleFontsPageUrl(family: string): string {
  return `https://fonts.google.com/specimen/${encodeURIComponent(family).replace(/%20/g, '+')}`;
}

export async function loadGoogleFont(
  family: string,
  weights: number[] = [400, 600, 700]
): Promise<void> {
  if (typeof document === 'undefined' || !document.head) return;
  const uniq = Array.from(new Set(weights)).sort((a, b) => a - b);
  const key = `${family}:${uniq.join(',')}`;
  const url = buildGoogleFontsCssUrl(family, uniq);

  if (!loadedFontKeys.has(key)) {
    loadedFontKeys.add(key);
    const existing = document.head.querySelector(`link[data-gc-font="${key}"]`);
    if (!existing) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = url;
      link.setAttribute('data-gc-font', key);
      document.head.appendChild(link);
    }
  }

  if (typeof document.fonts?.load === 'function') {
    const loads = uniq.map(w =>
      Promise.race([
        document.fonts.load(`${w} 24px "${family}"`).catch(() => []),
        new Promise<void>(r => setTimeout(r, 3200))
      ])
    );
    await Promise.all(loads);
  }
}

interface ParsedFontFaceBlock {
  comment: string;
  weight: number;
  url: string;
  ext: 'woff2' | 'ttf' | 'otf';
}

function parseFontFaceBlocks(cssText: string): ParsedFontFaceBlock[] {
  const out: ParsedFontFaceBlock[] = [];
  const re = /(?:\/\*\s*([^*]+?)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cssText)) !== null) {
    const comment = (m[1] ?? '').trim().toLowerCase();
    const body = m[2];
    const weightM = body.match(/font-weight:\s*(\d+)/i);
    const urlM = body.match(/url\(([^)]+)\)/i);
    if (!urlM) continue;
    const rawUrl = urlM[1].replace(/['"]/g, '').trim();
    const w = weightM ? parseInt(weightM[1], 10) : 400;
    const ext: 'woff2' | 'ttf' | 'otf' = rawUrl.includes('.ttf')
      ? 'ttf'
      : rawUrl.includes('.otf')
      ? 'otf'
      : 'woff2';
    out.push({ comment, weight: Number.isFinite(w) ? w : 400, url: rawUrl, ext });
  }
  return out;
}

async function fetchWithTimeout(url: string, timeoutMs = 6500): Promise<Response> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchGoogleFontFiles(
  entries: { family: string; weight: number }[]
): Promise<DownloadedFontFile[]> {
  if (typeof fetch !== 'function') return [];

  const deduped: { family: string; weight: number }[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.family) continue;
    const k = `${e.family}:${e.weight}`;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(e);
  }

  const results: DownloadedFontFile[] = [];

  for (const item of deduped) {
    const cssUrl = buildGoogleFontsCssUrl(item.family, [item.weight]);
    try {
      const cssResp = await fetchWithTimeout(cssUrl, 6000);
      if (!cssResp.ok) continue;
      const cssText = await cssResp.text();
      const blocks = parseFontFaceBlocks(cssText).filter(b => b.weight === item.weight);
      if (blocks.length === 0) continue;

      // Prefer the primary `latin` subset (not latin-ext)
      const chosen =
        blocks.find(b => b.comment === 'latin') ??
        blocks.find(b => b.comment.includes('latin') && !b.comment.includes('ext')) ??
        blocks[blocks.length - 1];

      const binResp = await fetchWithTimeout(chosen.url, 8000);
      if (!binResp.ok) continue;
      const buf = new Uint8Array(await binResp.arrayBuffer());
      if (buf.byteLength === 0) continue;

      const safeName = item.family.replace(/[^a-zA-Z0-9]+/g, '');
      results.push({
        filename: `${safeName}-${item.weight}.${chosen.ext}`,
        family: item.family,
        weight: item.weight,
        format: chosen.ext,
        data: buf,
        cssUrl
      });
    } catch {
      // Offline / blocked environments gracefully omit font binaries while still emitting brand-guide URLs
    }
  }

  return results;
}

export const SIL_OFL_LICENSE_TEXT = `SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license.

Full license text: https://scripts.sil.org/OFL
All selected Google Fonts paired in VectorCraft are 100% free for commercial & personal brand logos.
`;
