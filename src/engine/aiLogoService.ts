// AI Logo Studio Service: connects to external AI vision/vector providers
// using a user-supplied API key (stored locally in localStorage or Vite env)
// to redesign rough hand-drawn sketches into crisp Black & White pro logos,
// then feeds the output into the local Potrace + Primitive vectorizer.

export type AiProvider = 'auto' | 'gemini' | 'openai' | 'recraft' | 'vectorizer_ai';
export type ResolvedAiProvider = Exclude<AiProvider, 'auto'>;

export interface AiConfig {
  apiKey: string;
  provider: AiProvider;
  model: string;
  autoRunOnPerfect: boolean;
  customPrompt: string;
}

export interface AiLogoResult {
  rasterDataUrl: string;
  svgText?: string;
  providerUsed: ResolvedAiProvider;
  modelUsed: string;
}

const STORAGE_KEY = 'vc_ai_config_v1';

export const DEFAULT_AI_CONFIG: AiConfig = {
  apiKey: '',
  provider: 'auto',
  model: '',
  autoRunOnPerfect: true,
  customPrompt: ''
};

export function loadAiConfig(): AiConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AiConfig>;
      return {
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
        provider: parsed.provider ?? 'auto',
        model: typeof parsed.model === 'string' ? parsed.model : '',
        autoRunOnPerfect: parsed.autoRunOnPerfect ?? true,
        customPrompt: typeof parsed.customPrompt === 'string' ? parsed.customPrompt : ''
      };
    }
  } catch {
    // Ignore storage parse failures
  }
  return { ...DEFAULT_AI_CONFIG };
}

export function saveAiConfig(cfg: AiConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore quota errors
  }
}

export function getEnvApiKey(provider?: AiProvider): { apiKey: string; provider: ResolvedAiProvider } | null {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  if ((!provider || provider === 'auto' || provider === 'gemini') && env.VITE_GEMINI_API_KEY) {
    return { apiKey: env.VITE_GEMINI_API_KEY, provider: 'gemini' };
  }
  if ((!provider || provider === 'auto' || provider === 'openai') && env.VITE_OPENAI_API_KEY) {
    return { apiKey: env.VITE_OPENAI_API_KEY, provider: 'openai' };
  }
  if ((!provider || provider === 'auto' || provider === 'recraft') && env.VITE_RECRAFT_API_KEY) {
    return { apiKey: env.VITE_RECRAFT_API_KEY, provider: 'recraft' };
  }
  if ((!provider || provider === 'auto' || provider === 'vectorizer_ai') && env.VITE_VECTORIZER_AI_KEY) {
    return { apiKey: env.VITE_VECTORIZER_AI_KEY, provider: 'vectorizer_ai' };
  }
  return null;
}

export function resolveAiCredentials(config: AiConfig): {
  apiKey: string;
  provider: ResolvedAiProvider;
  fromEnv: boolean;
} | null {
  const trimmed = config.apiKey.trim();
  if (trimmed) {
    const provider = detectProviderFromKey(trimmed, config.provider);
    return { apiKey: trimmed, provider, fromEnv: false };
  }
  const envCred = getEnvApiKey(config.provider);
  if (envCred) {
    return { apiKey: envCred.apiKey, provider: envCred.provider, fromEnv: true };
  }
  return null;
}

export function detectProviderFromKey(apiKey: string, selected: AiProvider): ResolvedAiProvider {
  if (selected !== 'auto') return selected;
  const k = apiKey.trim();
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('sk-')) return 'openai';
  if (k.includes(':')) return 'vectorizer_ai';
  return 'gemini';
}

export function providerDisplayName(p: ResolvedAiProvider): string {
  switch (p) {
    case 'gemini': return 'Google Gemini';
    case 'openai': return 'OpenAI';
    case 'recraft': return 'Recraft V3';
    case 'vectorizer_ai': return 'Vectorizer.AI';
  }
}

// ─── Image & SVG Helpers ─────────────────────────────────────────

async function preparePngInput(dataUrl: string, maxDim = 1024): Promise<{
  base64: string;
  mimeType: string;
  blob: Blob;
  width: number;
  height: number;
}> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load source image for AI processing'));
    img.src = dataUrl;
  });

  let w = img.naturalWidth || img.width || 512;
  let h = img.naturalHeight || img.height || 512;
  if (w > maxDim || h > maxDim) {
    if (w >= h) { h = Math.max(64, Math.round((h * maxDim) / w)); w = maxDim; }
    else { w = Math.max(64, Math.round((w * maxDim) / h)); h = maxDim; }
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire 2D canvas context');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const outUrl = canvas.toDataURL('image/png');
  const base64 = outUrl.split(',')[1] ?? '';
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Canvas PNG export failed'))), 'image/png');
  });

  return { base64, mimeType: 'image/png', blob, width: w, height: h };
}

function sanitizeSvg(raw: string): string | null {
  const match = raw.match(/<svg[\s\S]*?<\/svg>/i);
  if (!match) return null;
  let svg = match[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  if (!/xmlns=/.test(svg)) {
    svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svg;
}

async function svgTextToPngDataUrl(svgText: string, size = 1536): Promise<string> {
  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Generated SVG could not be rendered'));
      img.src = url;
    });

    const natW = img.naturalWidth || size;
    const natH = img.naturalHeight || size;
    const scale = Math.min(size / natW, size / natH);
    const w = Math.max(64, Math.round(natW * scale));
    const h = Math.max(64, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not create canvas context');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function buildLogoImagePrompt(customPrompt: string, monochrome: boolean): string {
  const palette = monochrome
    ? 'Strictly pure flat #000000 black vector-style ink on a pure #FFFFFF white background. Absolutely no grey tones, no anti-aliased gradients, no drop shadows, no 3D mockups, no textures, no paper grain.'
    : 'Flat, solid high-contrast brand colours on a clean #FFFFFF white background. Zero gradients, zero textures, zero photorealism or mockups.';
  const extra = customPrompt.trim() ? ` Design direction: ${customPrompt.trim()}.` : '';
  return (
    'You are an Adobe Illustrator principal brand identity designer. Study the uploaded hand-drawn logo sketch carefully and recreate that EXACT symbol and concept as a finished, Swiss-precision vector logo mark. ' +
    'Convert wobbly freehand curves into smooth minimal Béziers and true geometric arcs/lines, lock implied vertical/horizontal/45° axes and bilateral or rotational symmetry, keep stroke and shape thicknesses optically uniform, center the mark with ~12% clean margin, remove all paper texture, sketch construction lines, smudges, and background clutter, and NEVER add extra text or letters unless present in the sketch. ' +
    palette +
    extra
  );
}

function buildLogoSvgPrompt(customPrompt: string, monochrome: boolean): string {
  const palette = monochrome
    ? 'Use ONLY pure #000000 black paths on a transparent or #FFFFFF white background.'
    : 'Use clean flat solid hex fills on a clean white background.';
  const extra = customPrompt.trim() ? ` Style preference: ${customPrompt.trim()}.` : '';
  return (
    'Trace and elevate the uploaded hand-drawn logo sketch into a clean, production-grade SVG logo mark (viewBox="0 0 1000 1000", centered with ~12% margin). ' +
    'Preserve the exact visual silhouette, metaphor, and proportions of the sketch while reconstructing wobbly hand strokes into crisp primitives (<circle>, <rect>, <polygon>, smooth minimal cubic <path> Béziers with G1 tangency), aligned axes, uniform stroke weight, and exact symmetry where implied. Do NOT invent unrequested words or mockups. ' +
    palette +
    extra +
    ' Return ONLY the raw <svg>...</svg> markup with zero markdown backticks or commentary.'
  );
}

// ─── Provider Implementations ────────────────────────────────────

async function runGeminiLogo(
  base64: string,
  mimeType: string,
  apiKey: string,
  config: AiConfig,
  monochrome: boolean,
  onStage?: (msg: string) => void
): Promise<AiLogoResult> {
  // Prefer user-specified image model or try Gemini native multimodal image generation first
  const imageModels = config.model.trim().includes('image')
    ? [config.model.trim()]
    : ['gemini-3-pro-image-preview', 'gemini-2.5-flash-image'];

  const prompt = buildLogoImagePrompt(config.customPrompt, monochrome);

  for (const model of imageModels) {
    onStage?.(`AI Logo Studio (${model})…`);
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: prompt },
                  { inlineData: { mimeType, data: base64 } }
                ]
              }
            ],
            generationConfig: {
              responseModalities: ['TEXT', 'IMAGE']
            }
          })
        }
      );

      if (!resp.ok) continue;
      const json = await resp.json() as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              inlineData?: { mimeType?: string; data?: string };
            }>;
          };
        }>;
      };
      const parts = json.candidates?.[0]?.content?.parts ?? [];
      const imgPart = parts.find(p => p.inlineData?.data);
      if (imgPart?.inlineData?.data) {
        const outMime = imgPart.inlineData.mimeType ?? 'image/png';
        return {
          rasterDataUrl: `data:${outMime};base64,${imgPart.inlineData.data}`,
          providerUsed: 'gemini',
          modelUsed: model
        };
      }
    } catch {
      // Try next Gemini model
    }
  }

  // Fallback: Gemini Vision-to-SVG synthesis
  const svgModels =
    config.model.trim() && !config.model.includes('image')
      ? [config.model.trim()]
      : ['gemini-2.5-pro', 'gemini-2.5-flash'];

  let lastErr = '';
  for (const svgModel of svgModels) {
    onStage?.(`AI SVG Architect (${svgModel})…`);
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(svgModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: buildLogoSvgPrompt(config.customPrompt, monochrome) },
                { inlineData: { mimeType, data: base64 } }
              ]
            }
          ],
          generationConfig: {
            temperature: 0.15
          }
        })
      }
    );

    if (!resp.ok) {
      lastErr = `Gemini API error (${resp.status}): ${(await resp.text()).slice(0, 220)}`;
      continue;
    }

    const data = await resp.json() as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const rawText = (data.candidates?.[0]?.content?.parts ?? []).map(p => p.text ?? '').join('\n');
    const svgText = sanitizeSvg(rawText);
    if (!svgText) {
      lastErr = `Gemini (${svgModel}) did not return valid <svg> logo markup.`;
      continue;
    }

    onStage?.('Vectorising AI logo with Potrace…');
    const rasterDataUrl = await svgTextToPngDataUrl(svgText, 1536);
    return {
      rasterDataUrl,
      svgText,
      providerUsed: 'gemini',
      modelUsed: svgModel
    };
  }

  throw new Error(lastErr || 'Gemini did not return an image or valid <svg> logo markup.');
}

async function runOpenAiLogo(
  blob: Blob,
  base64: string,
  apiKey: string,
  config: AiConfig,
  monochrome: boolean,
  onStage?: (msg: string) => void
): Promise<AiLogoResult> {
  // 1. Try OpenAI gpt-image-1 image-to-image edit at high quality for faithful sketch cleanup
  if (!config.model.trim() || config.model.includes('image') || config.model.includes('dall')) {
    onStage?.('OpenAI gpt-image-1 Logo Studio…');
    try {
      const fd = new FormData();
      fd.append('model', config.model.trim() || 'gpt-image-1');
      fd.append('image', blob, 'sketch.png');
      fd.append('prompt', buildLogoImagePrompt(config.customPrompt, monochrome));
      fd.append('size', '1024x1024');
      fd.append('quality', 'high');

      const resp = await fetch('https://api.openai.com/v1/images/edits', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: fd
      });

      if (resp.ok) {
        const json = await resp.json() as {
          data?: Array<{ b64_json?: string; url?: string }>;
        };
        const item = json.data?.[0];
        if (item?.b64_json) {
          return {
            rasterDataUrl: `data:image/png;base64,${item.b64_json}`,
            providerUsed: 'openai',
            modelUsed: config.model.trim() || 'gpt-image-1'
          };
        }
        if (item?.url) {
          const imgRes = await fetch(item.url);
          const outBlob = await imgRes.blob();
          const dataUrl = await blobToDataUrl(outBlob);
          return {
            rasterDataUrl: dataUrl,
            providerUsed: 'openai',
            modelUsed: config.model.trim() || 'gpt-image-1'
          };
        }
      }
    } catch {
      // Fallback to vision-to-SVG
    }
  }

  // 2. GPT-4.1 / GPT-4o Vision-to-SVG reconstruction
  const chatModels =
    config.model.trim() && !config.model.includes('image')
      ? [config.model.trim()]
      : ['gpt-4.1', 'gpt-4o'];

  let lastErr = '';
  for (const chatModel of chatModels) {
    onStage?.(`OpenAI ${chatModel} SVG Architect…`);

    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: chatModel,
        temperature: 0.15,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: buildLogoSvgPrompt(config.customPrompt, monochrome) },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${base64}` } }
            ]
          }
        ]
      })
    });

    if (!resp.ok) {
      lastErr = `OpenAI API error (${resp.status}): ${(await resp.text()).slice(0, 220)}`;
      continue;
    }

    const data = await resp.json() as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? '';
    const svgText = sanitizeSvg(content);
    if (!svgText) {
      lastErr = `OpenAI (${chatModel}) did not return valid <svg> logo markup.`;
      continue;
    }

    onStage?.('Vectorising AI logo with Potrace…');
    const rasterDataUrl = await svgTextToPngDataUrl(svgText, 1536);
    return {
      rasterDataUrl,
      svgText,
      providerUsed: 'openai',
      modelUsed: chatModel
    };
  }

  throw new Error(lastErr || 'OpenAI did not return valid <svg> logo markup.');
}

async function runRecraftLogo(
  blob: Blob,
  apiKey: string,
  config: AiConfig,
  monochrome: boolean,
  onStage?: (msg: string) => void
): Promise<AiLogoResult> {
  onStage?.('Recraft V3 Vector Logo…');
  const fd = new FormData();
  fd.append('image', blob, 'sketch.png');
  fd.append('prompt', buildLogoImagePrompt(config.customPrompt, monochrome));
  fd.append('strength', '0.62');
  fd.append('style', 'vector_illustration');
  fd.append('substyle', monochrome ? 'line_art' : 'emblem_graffiti');
  fd.append('model', config.model.trim() || 'recraftv3');
  fd.append('response_format', 'b64_json');

  const resp = await fetch('https://external.api.recraft.ai/v1/images/imageToImage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: fd
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Recraft API error (${resp.status}): ${errText.slice(0, 220)}`);
  }

  const json = await resp.json() as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const first = json.data?.[0];
  if (first?.b64_json) {
    // Check if Recraft returned SVG or PNG
    const decoded = safeAtob(first.b64_json);
    if (decoded && decoded.trimStart().startsWith('<svg')) {
      const svgText = sanitizeSvg(decoded);
      if (svgText) {
        return {
          rasterDataUrl: await svgTextToPngDataUrl(svgText, 1024),
          svgText,
          providerUsed: 'recraft',
          modelUsed: config.model.trim() || 'recraftv3'
        };
      }
    }
    return {
      rasterDataUrl: `data:image/png;base64,${first.b64_json}`,
      providerUsed: 'recraft',
      modelUsed: config.model.trim() || 'recraftv3'
    };
  }
  if (first?.url) {
    const imgRes = await fetch(first.url);
    const text = await imgRes.clone().text();
    const svgText = sanitizeSvg(text);
    if (svgText) {
      return {
        rasterDataUrl: await svgTextToPngDataUrl(svgText, 1024),
        svgText,
        providerUsed: 'recraft',
        modelUsed: config.model.trim() || 'recraftv3'
      };
    }
    const outBlob = await imgRes.blob();
    return {
      rasterDataUrl: await blobToDataUrl(outBlob),
      providerUsed: 'recraft',
      modelUsed: config.model.trim() || 'recraftv3'
    };
  }

  throw new Error('Recraft returned an empty response.');
}

async function runVectorizerAi(
  blob: Blob,
  apiKey: string,
  onStage?: (msg: string) => void
): Promise<AiLogoResult> {
  onStage?.('Vectorizer.AI precision trace…');
  const fd = new FormData();
  fd.append('image', blob, 'sketch.png');
  fd.append('output.file_format', 'svg');

  const resp = await fetch('https://vectorizer.ai/api/v1/vectorize', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(apiKey)}`
    },
    body: fd
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Vectorizer.AI error (${resp.status}): ${errText.slice(0, 220)}`);
  }

  const rawSvg = await resp.text();
  const svgText = sanitizeSvg(rawSvg);
  if (!svgText) {
    throw new Error('Vectorizer.AI did not return valid SVG markup.');
  }

  onStage?.('Syncing nodes to studio…');
  const rasterDataUrl = await svgTextToPngDataUrl(svgText, 1024);
  return {
    rasterDataUrl,
    svgText,
    providerUsed: 'vectorizer_ai',
    modelUsed: 'vectorizer-v1'
  };
}

function safeAtob(b64: string): string | null {
  try {
    return atob(b64);
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image response blob'));
    reader.readAsDataURL(blob);
  });
}

// ─── Public Entry Points ─────────────────────────────────────────

export async function generateAiPerfectedLogo(
  sourceDataUrl: string,
  config: AiConfig,
  monochrome: boolean,
  onStage?: (msg: string) => void
): Promise<AiLogoResult> {
  const creds = resolveAiCredentials(config);
  if (!creds) {
    throw new Error('No API key configured. Open AI Key settings to add a Gemini, OpenAI, or Recraft key.');
  }

  onStage?.('Preparing sketch for AI…');
  const { base64, mimeType, blob } = await preparePngInput(sourceDataUrl, 1024);

  switch (creds.provider) {
    case 'gemini':
      return runGeminiLogo(base64, mimeType, creds.apiKey, config, monochrome, onStage);
    case 'openai':
      return runOpenAiLogo(blob, base64, creds.apiKey, config, monochrome, onStage);
    case 'recraft':
      return runRecraftLogo(blob, creds.apiKey, config, monochrome, onStage);
    case 'vectorizer_ai':
      return runVectorizerAi(blob, creds.apiKey, onStage);
  }
}

export async function testAiConnection(
  apiKey: string,
  selectedProvider: AiProvider
): Promise<{ ok: boolean; provider: ResolvedAiProvider; message: string }> {
  const trimmed = apiKey.trim();
  const provider = detectProviderFromKey(trimmed, selectedProvider);

  if (!trimmed) {
    return { ok: false, provider, message: 'Enter an API key first.' };
  }

  try {
    if (provider === 'gemini') {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(trimmed)}`
      );
      if (r.ok) return { ok: true, provider, message: 'Gemini API key verified.' };
      return { ok: false, provider, message: `Gemini rejected key (HTTP ${r.status}).` };
    }
    if (provider === 'openai') {
      const r = await fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${trimmed}` }
      });
      if (r.ok) return { ok: true, provider, message: 'OpenAI API key verified.' };
      return { ok: false, provider, message: `OpenAI rejected key (HTTP ${r.status}).` };
    }
    if (provider === 'recraft') {
      const r = await fetch('https://external.api.recraft.ai/v1/users/me', {
        headers: { Authorization: `Bearer ${trimmed}` }
      });
      if (r.ok) return { ok: true, provider, message: 'Recraft V3 API key verified.' };
      return { ok: false, provider, message: `Recraft rejected key (HTTP ${r.status}).` };
    }
    if (provider === 'vectorizer_ai') {
      const parts = trimmed.split(':');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { ok: false, provider, message: 'Vectorizer.AI keys use the format api_id:api_secret.' };
      }
      return { ok: true, provider, message: 'Vectorizer.AI credentials saved.' };
    }
  } catch (err) {
    return {
      ok: false,
      provider,
      message: err instanceof Error ? err.message : 'Network error verifying API key.'
    };
  }

  return { ok: true, provider, message: 'Key saved.' };
}
