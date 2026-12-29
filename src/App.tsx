import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TopBar, type WorkspaceTab } from './components/TopBar';
import { Landing } from './components/Landing';
import { CanvasStage } from './components/CanvasStage';
import { Inspector } from './components/Inspector';
import { LogoPolishView } from './components/LogoPolishView';
import { FullLogoStudioView } from './components/FullLogoStudioView';
import { CameraDialog } from './components/CameraDialog';
import { CropDialog } from './components/CropDialog';
import { ApiKeyModal } from './components/ApiKeyModal';
import {
  generateAiPerfectedLogo,
  loadAiConfig,
  providerDisplayName,
  resolveAiCredentials,
  saveAiConfig,
  type AiConfig
} from './engine/aiLogoService';
import { hexToRgb, rgbToHex } from './engine/color';
import { analyzeMarkTraits, recommendFontsForMark } from './engine/fontMatcher';
import {
  DEFAULT_FULL_LOGO_SETTINGS,
  composeFullLogoSvg,
  renderComposedLogoPng,
  type FullLogoSettings
} from './engine/logoLockup';
import {
  DEFAULT_POLISH_SETTINGS,
  polishLogoSvg,
  type LogoPolishSettings
} from './engine/logoPolish';
import { autoCutToSign } from './engine/raster';
import { renderSvg, type SwatchPreset } from './engine/render';
import {
  DEFAULT_ILLUSTRATION_SETTINGS,
  DEFAULT_LOGO_SETTINGS,
  type EngineSettings,
  type LogoDoc,
  type Mode,
  type QualityPresetId,
  type RenderOptions,
  type WorkerRequest,
  type WorkerResponse
} from './engine/types';

export function App() {
  // Default to Dark Mode studio palette; persist user preference.
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('vc_theme_v2');
    return saved ? saved === 'dark' : true;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('vc_theme_v2', dark ? 'dark' : 'light');
  }, [dark]);

  // Active image & dialogs
  const [rawUpload, setRawUpload] = useState<string | null>(null);
  const [isolatedUrl, setIsolatedUrl] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [autoCutInfo, setAutoCutInfo] = useState<{ width: number; height: number; isolated: boolean } | null>(null);
  const [fileName, setFileName] = useState<string>('logo');
  const [cropOpen, setCropOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [apiKeyOpen, setApiKeyOpen] = useState(false);
  const filePickerRef = useRef<HTMLInputElement>(null);

  // AI Logo Studio config & generation state
  const [aiConfig, setAiConfig] = useState<AiConfig>(() => loadAiConfig());
  const [aiPerfectedUrl, setAiPerfectedUrl] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const resolvedAi = useMemo(() => resolveAiCredentials(aiConfig), [aiConfig]);
  const aiProviderLabel = resolvedAi ? providerDisplayName(resolvedAi.provider) : null;
  const aiActive = Boolean(aiPerfectedUrl && sourceUrl === aiPerfectedUrl);

  // Vectorisation engine state
  const [settings, setSettings] = useState<EngineSettings>(DEFAULT_LOGO_SETTINGS);
  const [doc, setDoc] = useState<LogoDoc | null>(null);
  const [busy, setBusy] = useState(false);
  const [stageText, setStageText] = useState('');

  // Instant render options (default: strict Black & White logo on crisp white card backdrop)
  const [renderOpts, setRenderOpts] = useState<RenderOptions>({
    style: 'flat',
    colors: {},
    monochrome: true,
    invertMono: false,
    solidBackdrop: true,
    strokeScale: 1,
    cornerRounding: 0,
    background: null,
    padding: 0.1,
    emblemShape: 'circle'
  });

  const [eyedropper, setEyedropper] = useState(false);

  // Workspace tabs: Vectorize | Logo Polish | Full Logo Studio
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('vectorize');
  const [polishSettings, setPolishSettings] = useState<LogoPolishSettings>(DEFAULT_POLISH_SETTINGS);
  const [studioSettings, setStudioSettings] = useState<FullLogoSettings>(DEFAULT_FULL_LOGO_SETTINGS);
  const studioAutoMatchPendingRef = useRef(true);

  // Worker setup
  const workerRef = useRef<Worker | null>(null);
  const jobIdRef = useRef(0);

  useEffect(() => {
    const w = new Worker(new URL('./engine/worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg.id !== jobIdRef.current) return;
      if (msg.type === 'progress') {
        setStageText(msg.stage);
      } else if (msg.type === 'done') {
        setDoc(msg.doc);
        // Initialise colour map from traced layers
        const map: Record<string, string> = {};
        for (const l of msg.doc.layers) map[l.id] = rgbToHex(l.color);
        setRenderOpts(prev => ({
          ...prev,
          colors: map,
          padding: msg.doc.mode === 'logo' ? 0.1 : null
        }));
        setBusy(false);
        setStageText('');
      } else if (msg.type === 'error') {
        console.error(msg.message);
        setBusy(false);
        setStageText('');
      }
    };
    w.onerror = err => {
      console.error('Worker error:', err);
      setBusy(false);
      setStageText('');
    };
    w.onmessageerror = err => {
      console.error('Worker message error:', err);
      setBusy(false);
      setStageText('');
    };
    workerRef.current = w;
    return () => w.terminate();
  }, []);

  // Run vectorisation whenever sourceUrl or engine settings change.
  const runVectorize = useCallback((url: string, cfg: EngineSettings) => {
    if (!workerRef.current) {
      setBusy(false);
      setStageText('');
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const maxDim = 1024;
        let w = img.naturalWidth || img.width || 512;
        let h = img.naturalHeight || img.height || 512;
        if (w > maxDim || h > maxDim) {
          if (w >= h) { h = Math.max(16, Math.round((h * maxDim) / w)); w = maxDim; }
          else { w = Math.max(16, Math.round((w * maxDim) / h)); h = maxDim; }
        }
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) {
          setBusy(false);
          setStageText('');
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);

        const id = ++jobIdRef.current;
        setBusy(true);
        setStageText(cfg.perfectLogo ? 'Vectorising & perfecting logo…' : 'Vectorising isolated sign…');
        const req: WorkerRequest = {
          type: 'vectorize',
          id,
          width: w,
          height: h,
          data: imgData.data.buffer,
          settings: cfg
        };
        workerRef.current?.postMessage(req, [imgData.data.buffer]);
      } catch (err) {
        console.error('Vectorize dispatch failed:', err);
        setBusy(false);
        setStageText('');
      }
    };
    img.onerror = () => {
      setBusy(false);
      setStageText('');
    };
    img.src = url;
  }, []);

  useEffect(() => {
    if (!sourceUrl) return;
    const t = setTimeout(() => runVectorize(sourceUrl, settings), 65);
    return () => clearTimeout(t);
  }, [sourceUrl, settings, runVectorize]);

  // Instant SVG rendering on main thread
  const rendered = useMemo(
    () => (doc ? renderSvg(doc, renderOpts) : null),
    [doc, renderOpts]
  );

  // Deterministic Logo Polish post-processing engine (runs on the rendered SVG)
  const polished = useMemo(
    () => (rendered ? polishLogoSvg(rendered.svg, polishSettings) : null),
    [rendered, polishSettings]
  );

  // Transparent standalone raw trace SVG for Full Logo Studio ("Keep Original Vector")
  const transparentRawRendered = useMemo(
    () => (doc ? renderSvg(doc, { ...renderOpts, solidBackdrop: false, background: null }) : null),
    [doc, renderOpts]
  );

  const originalStudioMarkSvg = transparentRawRendered?.svg ?? rendered?.svg ?? null;
  const polishedStudioMarkSvg = polished?.transparentSvg ?? polished?.svg ?? null;
  const activeStudioMarkSvg =
    studioSettings.markSource === 'polished'
      ? polishedStudioMarkSvg ?? originalStudioMarkSvg
      : originalStudioMarkSvg ?? polishedStudioMarkSvg;

  const studioComposed = useMemo(
    () => (activeStudioMarkSvg ? composeFullLogoSvg(activeStudioMarkSvg, studioSettings) : null),
    [activeStudioMarkSvg, studioSettings]
  );

  const applySmartFontMatch = useCallback((markSvg: string | null) => {
    if (!markSvg) return;
    const traits = analyzeMarkTraits(markSvg);
    const topRec = recommendFontsForMark(traits, 1)[0];
    const primaryBrandColor =
      traits.palette.find(c => c !== '#ffffff') ?? '#111317';
    if (topRec) {
      setStudioSettings(prev => ({
        ...prev,
        brandFont: topRec.font.family,
        fontWeight: topRec.suggestedWeight,
        letterSpacing: topRec.suggestedTracking,
        brandColor: primaryBrandColor
      }));
    }
  }, []);

  useEffect(() => {
    if (!studioAutoMatchPendingRef.current) return;
    const targetSvg = polishedStudioMarkSvg ?? originalStudioMarkSvg;
    if (!targetSvg) return;
    studioAutoMatchPendingRef.current = false;
    applySmartFontMatch(targetSvg);
  }, [polishedStudioMarkSvg, originalStudioMarkSvg, applySmartFontMatch]);

  /** Lazily runs sign isolation & crop when toggling Isolate Logo on an image uploaded as Whole Image. */
  const activateIsolatedSource = useCallback(() => {
    if (isolatedUrl) {
      setSourceUrl(isolatedUrl);
      return;
    }
    if (!rawUpload) return;
    setBusy(true);
    setStageText('Auto-detecting & cutting to sign…');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        const maxD = 1400;
        let w = img.naturalWidth || img.width || 512;
        let h = img.naturalHeight || img.height || 512;
        if (w > maxD || h > maxD) {
          if (w >= h) { h = Math.max(16, Math.round((h * maxD) / w)); w = maxD; }
          else { w = Math.max(16, Math.round((w * maxD) / h)); h = maxD; }
        }
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) {
          setBusy(false);
          setStageText('');
          setSourceUrl(rawUpload);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const cut = autoCutToSign(c);
        if (!cut.isolated) {
          setAutoCutInfo(null);
          setSettings(prev => ({ ...prev, autoIsolateSign: false }));
          setBusy(false);
          setStageText('');
          setSourceUrl(rawUpload);
          return;
        }
        setAutoCutInfo({
          width: cut.cropBox.width,
          height: cut.cropBox.height,
          isolated: cut.isolated
        });
        setIsolatedUrl(cut.croppedDataUrl);
        setSourceUrl(cut.croppedDataUrl);
      } catch (err) {
        console.error('Isolate sign failed:', err);
        setAutoCutInfo(null);
        setSettings(prev => ({ ...prev, autoIsolateSign: false }));
        setBusy(false);
        setStageText('');
        setSourceUrl(rawUpload);
      }
    };
    img.onerror = () => {
      setBusy(false);
      setStageText('');
      setSourceUrl(rawUpload);
    };
    img.src = rawUpload;
  }, [isolatedUrl, rawUpload]);

  /**
   * Step 1 → Step 2 → Step 3 pipeline when an image is uploaded or captured:
   * 1. Automatically detects the hand-drawn sign/logo and cuts ONLY to that object.
   * 2. If nothing is found to auto-detect, falls back cleanly to the normal image.
   * 3. Opens the Vector Studio in crisp B&W Logo mode with `Isolate Logo` / `Whole Image` and `B&W` / `Color` controls.
   */
  const handleSelectImage = (dataUrl: string, name: string) => {
    ++jobIdRef.current;
    studioAutoMatchPendingRef.current = true;
    setFileName(name || 'logo');
    setRawUpload(dataUrl);
    setAiPerfectedUrl(null);
    setAiError(null);
    setBusy(true);
    setStageText('Auto-detecting & cutting to sign…');

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        const maxAnalysisDim = 1400;
        let w = img.naturalWidth || img.width || 512;
        let h = img.naturalHeight || img.height || 512;
        if (w > maxAnalysisDim || h > maxAnalysisDim) {
          if (w >= h) { h = Math.max(16, Math.round((h * maxAnalysisDim) / w)); w = maxAnalysisDim; }
          else { w = Math.max(16, Math.round((w * maxAnalysisDim) / h)); h = maxAnalysisDim; }
        }
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) {
          setAutoCutInfo(null);
          setIsolatedUrl(null);
          setSourceUrl(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const cut = autoCutToSign(c);
        if (!cut.isolated) {
          setAutoCutInfo(null);
          setIsolatedUrl(null);
          setSettings(prev => ({
            ...DEFAULT_LOGO_SETTINGS,
            monochrome: prev.monochrome,
            invertMono: prev.invertMono,
            autoIsolateSign: false,
            perfectLogo: true
          }));
          setSourceUrl(dataUrl);
          return;
        }
        setAutoCutInfo({
          width: cut.cropBox.width,
          height: cut.cropBox.height,
          isolated: true
        });
        setIsolatedUrl(cut.croppedDataUrl);
        setSettings(prev => ({
          ...DEFAULT_LOGO_SETTINGS,
          monochrome: prev.monochrome,
          invertMono: prev.invertMono,
          autoIsolateSign: true,
          perfectLogo: true
        }));
        setSourceUrl(cut.croppedDataUrl);
      } catch (err) {
        console.error('Sign isolation failed, falling back to original image:', err);
        setDoc(null);
        setAutoCutInfo(null);
        setIsolatedUrl(null);
        setSourceUrl(dataUrl);
        setBusy(false);
        setStageText('');
      }
    };
    img.onerror = () => {
      setDoc(null);
      setAutoCutInfo(null);
      setIsolatedUrl(null);
      setSourceUrl(dataUrl);
      setBusy(false);
      setStageText('');
    };
    img.src = dataUrl;
  };

  // One-click "Perfect into Logo" action on the stage
  const handlePerfectLogo = () => {
    setSettings(prev => ({
      ...prev,
      mode: 'logo',
      perfectLogo: true,
      flattenLighting: true,
      geometry: Math.max(DEFAULT_LOGO_SETTINGS.geometry, prev.geometry || DEFAULT_LOGO_SETTINGS.geometry),
      smoothness: Math.max(DEFAULT_LOGO_SETTINGS.smoothness, prev.smoothness),
      corners: Math.max(40, prev.corners),
      symmetry: prev.symmetry === 'off' ? 'auto' : prev.symmetry
    }));
  };

  // Switch back to raw vector trace
  const handleRevertRawVector = () => {
    setSettings(prev => ({
      ...prev,
      perfectLogo: false,
      geometry: 0,
      smoothness: 38
    }));
  };

  const handleSaveAiConfig = (next: AiConfig) => {
    saveAiConfig(next);
    setAiConfig(next);
    setAiError(null);
  };

  const handleChangeAiConfig = (patch: Partial<AiConfig>) => {
    setAiConfig(prev => {
      const next = { ...prev, ...patch };
      saveAiConfig(next);
      return next;
    });
  };

  const handleRunAiLogo = async () => {
    const sketchInput = (settings.autoIsolateSign ? isolatedUrl : rawUpload) ?? sourceUrl;
    if (!sketchInput) return;
    if (!resolvedAi) {
      setApiKeyOpen(true);
      return;
    }
    setAiBusy(true);
    setAiError(null);
    setStageText(`Connecting to ${providerDisplayName(resolvedAi.provider)}…`);
    try {
      const res = await generateAiPerfectedLogo(sketchInput, aiConfig, settings.monochrome, msg => {
        setStageText(msg);
      });
      setAiPerfectedUrl(res.rasterDataUrl);
      setSettings(prev => ({
        ...prev,
        mode: 'logo',
        perfectLogo: true,
        flattenLighting: false,
        geometry: Math.max(DEFAULT_LOGO_SETTINGS.geometry, prev.geometry),
        smoothness: Math.max(DEFAULT_LOGO_SETTINGS.smoothness, prev.smoothness)
      }));
      setSourceUrl(res.rasterDataUrl);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI logo generation failed.');
      setStageText('');
    } finally {
      setAiBusy(false);
    }
  };

  const handleRevertAiLogo = () => {
    setAiPerfectedUrl(null);
    setAiError(null);
    const base = settings.autoIsolateSign ? (isolatedUrl ?? rawUpload) : (rawUpload ?? isolatedUrl);
    setSettings(prev => ({ ...prev, flattenLighting: true }));
    if (base) setSourceUrl(base);
  };

  const handleSelectPreset = (preset: QualityPresetId) => {
    const nextSettings: EngineSettings =
      preset === 'logo'
        ? { ...DEFAULT_LOGO_SETTINGS }
        : { ...DEFAULT_ILLUSTRATION_SETTINGS };
    setAiPerfectedUrl(null);
    setAiError(null);
    setSettings(nextSettings);
    if (nextSettings.autoIsolateSign) {
      activateIsolatedSource();
    } else if (rawUpload) {
      setSourceUrl(rawUpload);
    }
    setRenderOpts(prev => ({
      ...prev,
      monochrome: nextSettings.monochrome,
      invertMono: nextSettings.invertMono,
      solidBackdrop: preset === 'logo',
      padding: preset === 'logo' ? 0.1 : null
    }));
  };

  const handleChangeMode = (mode: Mode) => {
    handleSelectPreset(mode === 'logo' ? 'logo' : 'illustration');
  };

  const handleChangeSettings = (patch: Partial<EngineSettings>) => {
    setSettings(prev => ({ ...prev, ...patch }));
    if (patch.autoIsolateSign !== undefined) {
      setAiPerfectedUrl(null);
      setAiError(null);
      if (patch.autoIsolateSign) {
        activateIsolatedSource();
      } else if (rawUpload) {
        setSourceUrl(rawUpload);
      }
    }
  };

  const handleResetSettings = () => {
    const preset = settings.preset ?? (settings.mode === 'logo' ? 'logo' : 'illustration');
    const defaults =
      preset === 'logo'
        ? { ...DEFAULT_LOGO_SETTINGS }
        : { ...DEFAULT_ILLUSTRATION_SETTINGS };
    setAiPerfectedUrl(null);
    setAiError(null);
    setSettings(defaults);
    if (defaults.autoIsolateSign) {
      activateIsolatedSource();
    } else if (rawUpload) {
      setSourceUrl(rawUpload);
    }
    setRenderOpts(prev => ({
      ...prev,
      style: 'flat',
      monochrome: defaults.monochrome,
      invertMono: defaults.invertMono,
      solidBackdrop: defaults.mode === 'logo',
      cornerRounding: 0,
      strokeScale: 1,
      background: null,
      padding: defaults.mode === 'logo' ? 0.1 : null
    }));
  };

  const handleChangeLayerColor = (layerId: string, hex: string) => {
    setRenderOpts(prev => ({
      ...prev,
      colors: { ...prev.colors, [layerId]: hex }
    }));
  };

  const handlePickCanvasColor = (hex: string) => {
    setEyedropper(false);
    if (!doc || doc.layers.length === 0) return;
    const sampleRgb = hexToRgb(hex);
    let bestId = doc.layers[0].id;
    let bestD = Infinity;
    for (const l of doc.layers) {
      const cur = hexToRgb(renderOpts.colors[l.id] ?? rgbToHex(l.color));
      const d = Math.hypot(cur.r - sampleRgb.r, cur.g - sampleRgb.g, cur.b - sampleRgb.b);
      if (d < bestD) { bestD = d; bestId = l.id; }
    }
    handleChangeLayerColor(bestId, hex);
  };

  const handleApplyPresetPalette = (preset: SwatchPreset) => {
    if (!doc) return;
    const next: Record<string, string> = {};
    doc.layers.forEach((l, i) => {
      next[l.id] = preset.colors[i % preset.colors.length];
    });
    setRenderOpts(prev => ({ ...prev, colors: next }));
  };

  const handleInvertColors = () => {
    if (renderOpts.monochrome) {
      const nextInv = !renderOpts.invertMono;
      setRenderOpts(prev => ({ ...prev, invertMono: nextInv }));
      setSettings(prev => ({ ...prev, invertMono: nextInv }));
      return;
    }
    if (!doc) return;
    const next: Record<string, string> = {};
    for (const l of doc.layers) {
      const { r, g, b } = hexToRgb(renderOpts.colors[l.id] ?? rgbToHex(l.color));
      next[l.id] = rgbToHex({ r: 255 - r, g: 255 - g, b: 255 - b });
    }
    setRenderOpts(prev => ({ ...prev, colors: next }));
  };

  const handleResetColors = () => {
    if (!doc) return;
    const next: Record<string, string> = {};
    for (const l of doc.layers) next[l.id] = rgbToHex(l.color);
    setRenderOpts(prev => ({ ...prev, colors: next, invertMono: false }));
    setSettings(prev => ({ ...prev, invertMono: false }));
  };

  // Exports (contextual to active workspace tab: Vectorize | Logo Polish | Full Logo Studio)
  const getActiveExportSvg = (): {
    svg: string;
    viewBox: { x: number; y: number; w: number; h: number };
    suffix: string;
  } | null => {
    if (activeTab === 'polish' && polished) {
      return { svg: polished.svg, viewBox: polished.viewBox, suffix: '-polished' };
    }
    if (activeTab === 'studio' && studioComposed) {
      return { svg: studioComposed.fullSvg, viewBox: studioComposed.viewBox, suffix: '-full' };
    }
    if (rendered) {
      return { svg: rendered.svg, viewBox: rendered.viewBox, suffix: '' };
    }
    return null;
  };

  const handleDownloadSvg = () => {
    const active = getActiveExportSvg();
    if (!active) return;
    const blob = new Blob([active.svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileName}${active.suffix}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPng = async (scale: 2 | 4, transparent: boolean) => {
    if (activeTab === 'studio' && studioComposed) {
      try {
        const pngBytes = await renderComposedLogoPng(
          studioComposed,
          false,
          scale === 4 ? 2048 : 1200
        );
        const ab = new ArrayBuffer(pngBytes.byteLength);
        new Uint8Array(ab).set(pngBytes);
        const url = URL.createObjectURL(new Blob([ab], { type: 'image/png' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${fileName}-full@${scale}x.png`;
        a.click();
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error('Studio PNG export failed:', err);
      }
      return;
    }

    const active = getActiveExportSvg();
    if (!active) return;
    let svgText = active.svg;
    if (transparent) {
      if (activeTab === 'polish' && polished) {
        svgText = polished.transparentSvg;
      } else if (renderOpts.solidBackdrop && doc) {
        svgText = renderSvg(doc, { ...renderOpts, solidBackdrop: false, background: null }).svg;
      }
    }
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const w = Math.round(active.viewBox.w * scale);
      const h = Math.round(active.viewBox.h * scale);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      if (!transparent) {
        ctx.fillStyle = renderOpts.monochrome && renderOpts.invertMono ? '#000000' : '#ffffff';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      const a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = `${fileName}${active.suffix}@${scale}x.png`;
      a.click();
    };
    img.src = url;
  };

  const handleCopySvg = async () => {
    const active = getActiveExportSvg();
    if (!active) return;
    await navigator.clipboard.writeText(active.svg);
  };

  const activeSvgMetrics = useMemo(() => {
    if (activeTab === 'polish' && polished) {
      return {
        label: 'Logo Polish',
        pathCount: polished.pathCount,
        nodeCount: polished.nodeCount,
        byteSize: polished.byteSize,
        timeMs: polished.stats.timeMs
      };
    }
    if (activeTab === 'studio' && studioComposed) {
      return {
        label: `Full Lockup · ${studioSettings.brandFont}`,
        pathCount: studioSettings.markSource === 'polished' && polished ? polished.pathCount : rendered?.pathCount ?? 1,
        nodeCount: studioSettings.markSource === 'polished' && polished ? polished.nodeCount : rendered?.nodeCount ?? 0,
        byteSize: new Blob([studioComposed.fullSvg]).size
      };
    }
    return null;
  }, [activeTab, polished, studioComposed, studioSettings.brandFont, studioSettings.markSource, rendered]);

  return (
    <div className="h-full flex flex-col bg-canvas text-ink overflow-hidden">
      <input
        ref={filePickerRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        className="hidden"
        onChange={e => {
          const f = e.target.files?.[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = ev => {
            if (typeof ev.target?.result === 'string') {
              handleSelectImage(ev.target.result, f.name.replace(/\.[^.]+$/, ''));
            }
          };
          reader.readAsDataURL(f);
          e.target.value = '';
        }}
      />

      <TopBar
        dark={dark}
        onToggleDark={() => setDark(d => !d)}
        hasImage={Boolean(sourceUrl)}
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        mode={settings.mode}
        preset={settings.preset ?? (settings.mode === 'logo' ? 'logo' : 'illustration')}
        onChangeMode={handleChangeMode}
        onSelectPreset={handleSelectPreset}
        doc={doc}
        rendered={rendered}
        activeSvgMetrics={activeSvgMetrics}
        busy={busy || aiBusy}
        stageText={stageText}
        aiProviderLabel={aiProviderLabel}
        onOpenApiKey={() => setApiKeyOpen(true)}
        onOpenFile={() => filePickerRef.current?.click()}
        onOpenCamera={() => setCameraOpen(true)}
        onOpenCrop={() => setCropOpen(true)}
        onResetToHome={() => {
          setActiveTab('vectorize');
          setSourceUrl(null);
          setRawUpload(null);
          setIsolatedUrl(null);
          setAiPerfectedUrl(null);
          setAiError(null);
          setAutoCutInfo(null);
          setDoc(null);
        }}
        onDownloadSvg={handleDownloadSvg}
        onDownloadPng={handleDownloadPng}
        onCopySvg={handleCopySvg}
      />

      {!sourceUrl ? (
        <Landing
          onSelectImage={handleSelectImage}
          onOpenCamera={() => setCameraOpen(true)}
        />
      ) : activeTab === 'polish' ? (
        <LogoPolishView
          rawRendered={rendered}
          polished={polished}
          settings={polishSettings}
          onChangeSettings={patch => setPolishSettings(prev => ({ ...prev, ...patch }))}
          onResetSettings={() => setPolishSettings(DEFAULT_POLISH_SETTINGS)}
          onExportSvg={handleDownloadSvg}
          onCopySvg={handleCopySvg}
          onOpenStudio={() => setActiveTab('studio')}
        />
      ) : activeTab === 'studio' ? (
        <FullLogoStudioView
          originalMarkSvg={originalStudioMarkSvg}
          polishedMarkSvg={polishedStudioMarkSvg}
          originalNodes={rendered?.nodeCount ?? 0}
          polishedNodes={polished?.nodeCount ?? rendered?.nodeCount ?? 0}
          settings={studioSettings}
          onChangeSettings={patch => setStudioSettings(prev => ({ ...prev, ...patch }))}
          onAutoMatchFont={() => applySmartFontMatch(activeStudioMarkSvg)}
        />
      ) : (
        <main className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          <CanvasStage
            sourceUrl={sourceUrl}
            rawUploadUrl={rawUpload}
            autoCutInfo={autoCutInfo}
            doc={doc}
            rendered={rendered}
            settings={settings}
            renderOpts={renderOpts}
            busy={busy || aiBusy}
            stageText={stageText}
            hasAiKey={Boolean(resolvedAi)}
            aiActive={aiActive}
            aiError={aiError}
            onDismissAiError={() => setAiError(null)}
            onRunAiLogo={handleRunAiLogo}
            onRevertAiLogo={handleRevertAiLogo}
            onOpenApiKey={() => setApiKeyOpen(true)}
            eyedropper={eyedropper}
            onToggleEyedropper={() => setEyedropper(v => !v)}
            onPickColor={handlePickCanvasColor}
            onToggleInvertMono={handleInvertColors}
            onPerfectLogo={handlePerfectLogo}
            onRevertRawVector={handleRevertRawVector}
            onOpenCrop={() => setCropOpen(true)}
            onDownloadSvg={handleDownloadSvg}
          />
          <Inspector
            doc={doc}
            settings={settings}
            onChangeSettings={handleChangeSettings}
            onSelectPreset={handleSelectPreset}
            onResetSettings={handleResetSettings}
            renderOpts={renderOpts}
            onChangeRender={patch => setRenderOpts(prev => ({ ...prev, ...patch }))}
            onChangeLayerColor={handleChangeLayerColor}
            onApplyPresetPalette={handleApplyPresetPalette}
            onInvertColors={handleInvertColors}
            onResetColors={handleResetColors}
            eyedropper={eyedropper}
            onToggleEyedropper={() => setEyedropper(v => !v)}
            aiConfig={aiConfig}
            aiProviderLabel={aiProviderLabel}
            aiActive={aiActive}
            busy={busy || aiBusy}
            onChangeAiConfig={handleChangeAiConfig}
            onOpenApiKey={() => setApiKeyOpen(true)}
            onRunAiLogo={handleRunAiLogo}
            onRevertAiLogo={handleRevertAiLogo}
          />
        </main>
      )}

      <CameraDialog
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={dataUrl => {
          setCameraOpen(false);
          handleSelectImage(dataUrl, 'camera-scan');
        }}
      />

      <CropDialog
        open={cropOpen}
        src={rawUpload ?? sourceUrl}
        onCancel={() => {
          setCropOpen(false);
        }}
        onConfirm={croppedUrl => {
          setCropOpen(false);
          setAiPerfectedUrl(null);
          setIsolatedUrl(croppedUrl);
          setSettings(prev => ({ ...prev, autoIsolateSign: true }));
          setSourceUrl(croppedUrl);
        }}
      />

      <ApiKeyModal
        open={apiKeyOpen}
        config={aiConfig}
        onClose={() => setApiKeyOpen(false)}
        onSave={handleSaveAiConfig}
      />
    </div>
  );
}
