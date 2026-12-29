// Full Logo Studio Tab: Combines the chosen mark (Polished OR Original Trace)
// with Smart Google Fonts typography pairing, live lockup composition,
// and full .ZIP brand package export (SVGs, 2048px PNGs, font binaries & guide).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Maximize2,
  Minus,
  Package,
  Plus,
  Sparkles,
  Wand2
} from 'lucide-react';
import {
  FONT_CATEGORIES,
  GOOGLE_FONT_CATALOG,
  analyzeMarkTraits,
  findFontInCatalog,
  recommendFontsForMark,
  type FontCategoryId
} from '../engine/fontMatcher';
import { buildGoogleFontsPageUrl, loadGoogleFont } from '../engine/googleFonts';
import {
  composeFullLogoSvg,
  type FullLogoSettings,
  type LockupLayout
} from '../engine/logoLockup';
import { buildBrandPackageZip } from '../engine/brandPackage';
import type { StageBackdrop } from './CanvasStage';

interface FullLogoStudioViewProps {
  originalMarkSvg: string | null;
  polishedMarkSvg: string | null;
  originalNodes: number;
  polishedNodes: number;
  settings: FullLogoSettings;
  onChangeSettings: (patch: Partial<FullLogoSettings>) => void;
  onAutoMatchFont: () => void;
}

const SliderRow: React.FC<{
  label: string;
  value: number;
  displayValue: string;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}> = ({ label, value, displayValue, min, max, step = 1, onChange }) => {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[12px]">
        <span className="text-ink-2">{label}</span>
        <span className="font-mono text-[11px] text-ink">{displayValue}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--fill': `${pct}%` } as React.CSSProperties}
        onChange={e => onChange(Number(e.target.value))}
        className="range"
      />
    </div>
  );
};

export const FullLogoStudioView: React.FC<FullLogoStudioViewProps> = ({
  originalMarkSvg,
  polishedMarkSvg,
  originalNodes,
  polishedNodes,
  settings,
  onChangeSettings,
  onAutoMatchFont
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageMode, setStageMode] = useState<'lockup' | 'sheet'>('lockup');
  const [backdrop, setBackdrop] = useState<StageBackdrop>('paper');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fontTab, setFontTab] = useState<'recommended' | FontCategoryId>('recommended');
  const [mobileOpen, setMobileOpen] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const [exportError, setExportError] = useState<string | null>(null);
  const panOrigin = useRef({ x: 0, y: 0 });

  const activeMarkSvg =
    settings.markSource === 'polished'
      ? polishedMarkSvg ?? originalMarkSvg
      : originalMarkSvg ?? polishedMarkSvg;

  const traits = useMemo(
    () => (activeMarkSvg ? analyzeMarkTraits(activeMarkSvg) : null),
    [activeMarkSvg]
  );

  const recommendations = useMemo(
    () => (traits ? recommendFontsForMark(traits, 7) : []),
    [traits]
  );

  const composed = useMemo(
    () => (activeMarkSvg ? composeFullLogoSvg(activeMarkSvg, settings) : null),
    [activeMarkSvg, settings]
  );

  // Dynamically load active brand + tagline Google Fonts
  useEffect(() => {
    const brandMeta = findFontInCatalog(settings.brandFont);
    void loadGoogleFont(brandMeta.family, [settings.fontWeight, ...brandMeta.weights]);
    if (settings.taglineFont.trim()) {
      const tagMeta = findFontInCatalog(settings.taglineFont);
      void loadGoogleFont(tagMeta.family, [settings.taglineWeight]);
    }
  }, [settings.brandFont, settings.fontWeight, settings.taglineFont, settings.taglineWeight]);

  // Preload visible font options in the active font picker tab so every preview uses the real font
  useEffect(() => {
    if (fontTab === 'recommended') {
      recommendations.forEach(r => {
        void loadGoogleFont(r.font.family, [r.suggestedWeight]);
      });
    } else {
      GOOGLE_FONT_CATALOG.filter(f => f.category === fontTab).forEach(f => {
        void loadGoogleFont(f.family, [f.defaultWeight]);
      });
    }
  }, [fontTab, recommendations]);

  const activeBrandMeta = findFontInCatalog(settings.brandFont);

  const handleSelectFont = (
    family: string,
    suggestedWeight?: number,
    suggestedTracking?: number
  ) => {
    const meta = findFontInCatalog(family);
    const weight =
      suggestedWeight && meta.weights.includes(suggestedWeight)
        ? suggestedWeight
        : meta.weights.includes(settings.fontWeight)
        ? settings.fontWeight
        : meta.defaultWeight;
    onChangeSettings({
      brandFont: meta.family,
      fontWeight: weight,
      letterSpacing: suggestedTracking ?? meta.traits.preferredTracking
    });
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.9;
    setZoom(z => Math.max(0.25, Math.min(6, Math.round(z * factor * 100) / 100)));
  };

  const handleCopyFullSvg = async () => {
    if (!composed) return;
    await navigator.clipboard.writeText(composed.fullSvg);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadFullSvg = () => {
    if (!composed) return;
    const blob = new Blob([composed.fullSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(settings.brandName || 'logo').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-full.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPackage = async () => {
    if (!activeMarkSvg || !traits || exporting) return;
    setExporting(true);
    setExportError(null);
    setExportStatus('Preparing brand package…');
    try {
      const res = await buildBrandPackageZip(activeMarkSvg, settings, traits, msg =>
        setExportStatus(msg)
      );
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      setExportStatus(`Packaged ${res.fileList.length} files`);
      setTimeout(() => setExportStatus(''), 2500);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Package export failed.');
      setExportStatus('');
    } finally {
      setExporting(false);
    }
  };

  const backdropClass =
    backdrop === 'checker'
      ? 'checker'
      : backdrop === 'paper'
      ? 'bg-[#f4f5f7]'
      : 'bg-[#08090b]';

  // Quick contrasting preview SVG for Dark Brand Card in Brand Sheet mode
  const darkPreviewSvg = useMemo(() => {
    if (!composed) return '';
    return composed.fullSvg
      .split(settings.brandColor).join('#f4f6fa')
      .split(settings.taglineColor).join('#a1a8b5')
      .split('fill="#000000"').join('fill="#f4f6fa"')
      .split('fill="#0d0f12"').join('fill="#f4f6fa"')
      .split('fill="#111317"').join('fill="#f4f6fa"')
      .split('stroke="#000000"').join('stroke="#f4f6fa"');
  }, [composed, settings.brandColor, settings.taglineColor]);

  const suggestedPalette = useMemo(() => {
    const base = [
      ...(traits?.palette ?? ['#111317']),
      '#111317',
      '#2541b2',
      '#e0393e',
      '#12a26b',
      '#7c3aed',
      '#d97706'
    ];
    return Array.from(new Set(base.map(c => c.toLowerCase()))).slice(0, 7);
  }, [traits]);

  return (
    <main className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
      {/* ─── LEFT STAGE ─────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-stage relative select-none">
        {/* Top stage bar */}
        <div className="h-10 px-2.5 sm:px-3 border-b border-line bg-surface/95 flex items-center justify-between gap-2 text-[12px] shrink-0 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-2 shrink-0">
            <div className="seg shrink-0" role="group" aria-label="Mark source">
              <button
                type="button"
                data-active={settings.markSource === 'polished'}
                onClick={() => onChangeSettings({ markSource: 'polished' })}
                title="Use regularized geometric output from Logo Polish"
              >
                Polished
              </button>
              <button
                type="button"
                data-active={settings.markSource === 'original'}
                onClick={() => onChangeSettings({ markSource: 'original' })}
                title="Keep raw vector / organic sketch outline without smoothing"
              >
                Original
              </button>
            </div>

            <div className="seg shrink-0" role="tablist" aria-label="Studio preview mode">
              <button
                type="button"
                role="tab"
                data-active={stageMode === 'lockup'}
                onClick={() => setStageMode('lockup')}
              >
                Lockup
              </button>
              <button
                type="button"
                role="tab"
                data-active={stageMode === 'sheet'}
                onClick={() => setStageMode('sheet')}
              >
                Sheet
              </button>
            </div>
          </div>

          <div className="seg hidden sm:inline-flex shrink-0" aria-label="Backdrop">
            {(
              [
                ['checker', 'Grid'],
                ['paper', 'Light'],
                ['dark', 'Dark']
              ] as [StageBackdrop, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-active={backdrop === id}
                onClick={() => setBackdrop(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Artboard Stage */}
        <div
          ref={stageRef}
          onWheel={handleWheel}
          onPointerDown={e => {
            if (e.button !== 0) return;
            setPanning(true);
            panOrigin.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
          }}
          onPointerMove={e => {
            if (!panning) return;
            setPan({ x: e.clientX - panOrigin.current.x, y: e.clientY - panOrigin.current.y });
          }}
          onPointerUp={() => setPanning(false)}
          onPointerLeave={() => setPanning(false)}
          className={`flex-1 relative overflow-hidden flex items-center justify-center p-4 sm:p-8 pb-20 touch-none ${
            panning ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center'
            }}
            className="w-full h-full flex items-center justify-center"
          >
            {!composed ? (
              <div className="text-[13px] text-ink-2 font-mono">
                Vectorise an image first to open Full Logo Studio.
              </div>
            ) : stageMode === 'lockup' ? (
              <div
                style={{
                  aspectRatio: `${composed.viewBox.w} / ${composed.viewBox.h}`
                }}
                className={`max-w-full max-h-full w-auto h-auto min-w-[260px] rounded-[6px] border border-line shadow-sm overflow-hidden flex items-center justify-center p-4 sm:p-6 ${backdropClass}`}
              >
                <div
                  className="w-full h-full svg-fit flex items-center justify-center"
                  dangerouslySetInnerHTML={{ __html: composed.fullSvg }}
                />
              </div>
            ) : (
              /* Brand Sheet Multi-Context Presentation */
              <div className="w-full max-w-[920px] grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
                <div className="md:col-span-2 rounded-[6px] border border-line bg-[#f7f8fa] p-6 flex flex-col justify-between min-h-[220px] relative">
                  <span className="text-[10.5px] font-mono text-[#6a707b] uppercase">
                    Primary Light Lockup · {settings.brandFont} ({settings.fontWeight})
                  </span>
                  <div
                    className="w-full max-h-[180px] svg-fit flex items-center justify-center my-2"
                    dangerouslySetInnerHTML={{ __html: composed.fullSvg }}
                  />
                </div>

                <div className="rounded-[6px] border border-line bg-[#0b0d11] p-5 flex flex-col justify-between min-h-[180px]">
                  <span className="text-[10.5px] font-mono text-[#868c97] uppercase">
                    Dark Surface Preview
                  </span>
                  <div
                    className="w-full max-h-[130px] svg-fit flex items-center justify-center my-2"
                    dangerouslySetInnerHTML={{ __html: darkPreviewSvg }}
                  />
                </div>

                <div className="rounded-[6px] border border-line bg-surface p-5 flex items-center justify-around gap-4 min-h-[180px]">
                  <div className="flex flex-col items-center gap-2">
                    <div className="w-20 h-20 rounded-[18px] bg-[#f4f5f7] border border-line shadow-sm p-3 flex items-center justify-center svg-fit">
                      <div
                        className="w-full h-full svg-fit flex items-center justify-center"
                        dangerouslySetInnerHTML={{ __html: composed.markOnlySvg }}
                      />
                    </div>
                    <span className="text-[10.5px] font-mono text-ink-3">App Icon</span>
                  </div>

                  <div className="flex flex-col gap-1.5 text-[11px] font-mono">
                    <span className="label">Palette</span>
                    <div className="flex items-center gap-1.5 flex-wrap max-w-[140px]">
                      {suggestedPalette.slice(0, 4).map(c => (
                        <span key={c} className="inline-flex items-center gap-1 text-ink-2">
                          <span
                            className="w-3 h-3 rounded-full border border-line"
                            style={{ backgroundColor: c }}
                          />
                          <span>{c.toUpperCase()}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {exportError && (
            <div
              onPointerDown={e => e.stopPropagation()}
              className="absolute bottom-16 left-1/2 -translate-x-1/2 z-30 px-3 py-2 rounded-[5px] bg-surface border border-danger/50 text-[12px] text-danger shadow-lg"
            >
              {exportError}
            </div>
          )}

          {/* Bottom Floating Export Dock */}
          {composed && (
            <div
              onPointerDown={e => e.stopPropagation()}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 sm:gap-2 p-1.5 rounded-[6px] bg-surface/95 border border-line-strong shadow-[0_12px_32px_rgba(0,0,0,0.45)] bevel max-w-[95vw] overflow-x-auto no-scrollbar"
            >
              <button
                type="button"
                onClick={handleCopyFullSvg}
                disabled={exporting}
                className="btn btn-outline h-8 sm:h-9 px-2.5 text-[12px] whitespace-nowrap"
              >
                {copied ? <Check size={13.5} className="text-ok" /> : <Copy size={13.5} />}
                <span>{copied ? 'Copied' : 'Copy Full SVG'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadFullSvg}
                disabled={exporting}
                className="btn btn-outline h-8 sm:h-9 px-2.5 text-[12px] whitespace-nowrap"
              >
                <Download size={13.5} />
                <span>Full SVG</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadPackage}
                disabled={exporting}
                className="btn btn-accent h-8 sm:h-9 px-3 sm:px-4 text-[12.5px] font-medium whitespace-nowrap"
                title="Download complete .ZIP bundle: SVGs, 2048px transparent PNGs, Google Fonts files & Brand Guide"
              >
                <Package size={14} strokeWidth={1.85} />
                <span>{exporting ? (exportStatus || 'Building .ZIP…') : 'Download Logo Package (.ZIP)'}</span>
              </button>
            </div>
          )}

          {/* Bottom-right zoom bar */}
          <div
            onPointerDown={e => e.stopPropagation()}
            className="hidden sm:flex absolute bottom-3 right-3 items-center bg-surface/95 border border-line rounded-[4px] p-0.5 text-[11.5px] font-mono"
          >
            <button
              type="button"
              onClick={() => setZoom(z => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))}
              className="icon-btn w-7 h-7"
              title="Zoom out"
            >
              <Minus size={13} />
            </button>
            <span className="px-1.5 sm:px-2 text-ink-2 min-w-[2.9rem] text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom(z => Math.min(6, Math.round((z + 0.25) * 100) / 100))}
              className="icon-btn w-7 h-7"
              title="Zoom in"
            >
              <Plus size={13} />
            </button>
            <button
              type="button"
              onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
              className="icon-btn w-7 h-7"
              title="Reset zoom"
            >
              <Maximize2 size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* ─── RIGHT INSPECTOR SIDEBAR ────────────────────────────── */}
      <aside className="w-full lg:w-[348px] shrink-0 bg-surface border-t lg:border-t-0 lg:border-l border-line flex flex-col max-h-[54vh] lg:max-h-none lg:h-full select-none">
        <div className="lg:hidden flex items-center justify-between px-3 py-2 border-b border-line bg-surface shrink-0">
          <span className="label text-ink">Full Logo Studio</span>
          <button
            type="button"
            onClick={() => setMobileOpen(o => !o)}
            className="icon-btn w-8 h-8"
          >
            {mobileOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>

        <div className={`${mobileOpen ? 'flex' : 'hidden'} lg:flex flex-col flex-1 overflow-y-auto scroll-thin divide-y divide-line`}>
          {/* 1. Mark Source Selection */}
          <section className="p-4 flex flex-col gap-2.5">
            <span className="label">1. Mark Source</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onChangeSettings({ markSource: 'polished' })}
                className={`p-2 rounded-[5px] border text-left transition-colors ${
                  settings.markSource === 'polished'
                    ? 'border-accent bg-accent-soft/45 text-ink'
                    : 'border-line bg-sunken text-ink-2 hover:text-ink'
                }`}
              >
                <div className="text-[12px] font-medium flex items-center justify-between">
                  <span>Use Polished</span>
                  <Sparkles size={11.5} className="text-accent" />
                </div>
                <div className="text-[10.5px] font-mono text-ink-3 mt-0.5">
                  Clean curves · {polishedNodes} pts
                </div>
              </button>

              <button
                type="button"
                onClick={() => onChangeSettings({ markSource: 'original' })}
                className={`p-2 rounded-[5px] border text-left transition-colors ${
                  settings.markSource === 'original'
                    ? 'border-accent bg-accent-soft/45 text-ink'
                    : 'border-line bg-sunken text-ink-2 hover:text-ink'
                }`}
              >
                <div className="text-[12px] font-medium">Keep Original</div>
                <div className="text-[10.5px] font-mono text-ink-3 mt-0.5">
                  Raw trace · {originalNodes} pts
                </div>
              </button>
            </div>
          </section>

          {/* 2. Brand Name & Tagline */}
          <section className="p-4 flex flex-col gap-2.5">
            <span className="label">2. Brand Name &amp; Lockup</span>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={settings.brandName}
                onChange={e => onChangeSettings({ brandName: e.target.value })}
                placeholder="Brand Name"
                className="field flex-1"
              />
              <button
                type="button"
                onClick={() => onChangeSettings({ uppercaseBrand: !settings.uppercaseBrand })}
                data-active={settings.uppercaseBrand}
                className={`h-8 px-2 rounded-[4px] border font-mono text-[11px] ${
                  settings.uppercaseBrand
                    ? 'border-ink bg-ink text-canvas'
                    : 'border-line bg-sunken text-ink-2 hover:text-ink'
                }`}
                title="Uppercase Brand Name"
              >
                AA
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={settings.tagline}
                onChange={e => onChangeSettings({ tagline: e.target.value })}
                placeholder="Optional Tagline (e.g. EST. 2026)"
                className="field flex-1"
              />
              <button
                type="button"
                onClick={() => onChangeSettings({ uppercaseTagline: !settings.uppercaseTagline })}
                className={`h-8 px-2 rounded-[4px] border font-mono text-[11px] ${
                  settings.uppercaseTagline
                    ? 'border-ink bg-ink text-canvas'
                    : 'border-line bg-sunken text-ink-2 hover:text-ink'
                }`}
                title="Uppercase Tagline"
              >
                AA
              </button>
            </div>

            {/* Lockup layout */}
            <div className="seg pt-0.5" role="group" aria-label="Lockup layout">
              {(
                [
                  ['icon-left', 'Left'],
                  ['icon-top', 'Top'],
                  ['icon-right', 'Right'],
                  ['emblem', 'Emblem']
                ] as [LockupLayout, string][]
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  data-active={settings.layout === id}
                  onClick={() => onChangeSettings({ layout: id })}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <SliderRow
                label="Mark scale"
                value={Math.round(settings.markScale * 100)}
                displayValue={`${Math.round(settings.markScale * 100)}%`}
                min={60}
                max={150}
                step={5}
                onChange={v => onChangeSettings({ markScale: v / 100 })}
              />
              <SliderRow
                label="Lockup gap"
                value={Math.round(settings.gap * 100)}
                displayValue={`${Math.round(settings.gap * 100)}%`}
                min={40}
                max={200}
                step={5}
                onChange={v => onChangeSettings({ gap: v / 100 })}
              />
            </div>
          </section>

          {/* 3. Smart Google Fonts Matcher */}
          <section className="p-4 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="label">3. Smart Google Fonts</span>
              <button
                type="button"
                onClick={onAutoMatchFont}
                className="text-[11px] font-mono text-accent hover:underline flex items-center gap-1"
                title="Pick the #1 visually harmonizing open-source Google Font for this mark"
              >
                <Wand2 size={11} />
                <span>Best Match</span>
              </button>
            </div>

            {traits && (
              <div className="flex flex-wrap gap-1 text-[10.5px] font-mono">
                <span className="px-1.5 py-0.5 rounded bg-sunken border border-line text-ink-2 capitalize">
                  {traits.styleClass} mark
                </span>
                <span className="px-1.5 py-0.5 rounded bg-sunken border border-line text-ink-2 capitalize">
                  {traits.strokeClass} weight
                </span>
                <span className="px-1.5 py-0.5 rounded bg-sunken border border-line text-ink-2 capitalize">
                  {traits.cornerClass} corners
                </span>
              </div>
            )}

            <div className="seg overflow-x-auto no-scrollbar" role="tablist">
              <button
                type="button"
                role="tab"
                data-active={fontTab === 'recommended'}
                onClick={() => setFontTab('recommended')}
              >
                Matched
              </button>
              {FONT_CATEGORIES.map(c => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  data-active={fontTab === c.id}
                  onClick={() => setFontTab(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-1.5 max-h-[210px] overflow-y-auto scroll-thin pr-0.5">
              {fontTab === 'recommended'
                ? recommendations.map(rec => {
                    const active = settings.brandFont === rec.font.family;
                    return (
                      <button
                        key={rec.font.family}
                        type="button"
                        onClick={() =>
                          handleSelectFont(
                            rec.font.family,
                            rec.suggestedWeight,
                            rec.suggestedTracking
                          )
                        }
                        className={`p-2 rounded-[4px] border text-left transition-colors ${
                          active
                            ? 'border-accent bg-accent-soft/45'
                            : 'border-line bg-sunken/70 hover:border-line-strong'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            style={{
                              fontFamily: `'${rec.font.family}', ${rec.font.fallbackStack}`,
                              fontWeight: rec.suggestedWeight
                            }}
                            className="text-[14px] text-ink truncate"
                          >
                            {rec.font.family}
                          </span>
                          <span className="text-[10.5px] font-mono text-ok shrink-0">
                            {rec.score}% match
                          </span>
                        </div>
                        <div className="text-[10.5px] text-ink-3 truncate mt-0.5">
                          {rec.reason}
                        </div>
                      </button>
                    );
                  })
                : GOOGLE_FONT_CATALOG.filter(f => f.category === fontTab).map(font => {
                    const active = settings.brandFont === font.family;
                    return (
                      <button
                        key={font.family}
                        type="button"
                        onClick={() => handleSelectFont(font.family)}
                        className={`p-2 rounded-[4px] border text-left transition-colors ${
                          active
                            ? 'border-accent bg-accent-soft/45'
                            : 'border-line bg-sunken/70 hover:border-line-strong'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            style={{
                              fontFamily: `'${font.family}', ${font.fallbackStack}`,
                              fontWeight: font.defaultWeight
                            }}
                            className="text-[14px] text-ink truncate"
                          >
                            {font.family}
                          </span>
                          <span className="text-[10px] font-mono text-ink-3 shrink-0">
                            OFL Free
                          </span>
                        </div>
                        <div className="text-[10.5px] text-ink-3 truncate mt-0.5">
                          {font.tag}
                        </div>
                      </button>
                    );
                  })}
            </div>

            <div className="flex items-center justify-between text-[11px] font-mono text-ink-3 pt-0.5">
              <span>{activeBrandMeta.license}</span>
              <a
                href={buildGoogleFontsPageUrl(activeBrandMeta.family)}
                target="_blank"
                rel="noreferrer"
                className="text-ink-2 hover:text-ink inline-flex items-center gap-1"
              >
                <span>Google Fonts</span>
                <ExternalLink size={10.5} />
              </a>
            </div>
          </section>

          {/* 4. Typography Controls & Palette */}
          <section className="p-4 flex flex-col gap-3">
            <span className="label">4. Weight, Tracking &amp; Colors</span>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] text-ink-2">Font weight</span>
              <div className="flex flex-wrap gap-1">
                {activeBrandMeta.weights.map(w => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => onChangeSettings({ fontWeight: w })}
                    className={`h-7 px-2 rounded-[4px] font-mono text-[11px] border transition-colors ${
                      settings.fontWeight === w
                        ? 'bg-ink text-canvas border-ink font-medium'
                        : 'bg-sunken text-ink-2 border-line hover:text-ink'
                    }`}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>

            <SliderRow
              label="Letter spacing (Tracking)"
              value={Math.round(settings.letterSpacing * 100)}
              displayValue={`${settings.letterSpacing >= 0 ? '+' : ''}${settings.letterSpacing.toFixed(2)}em`}
              min={-6}
              max={35}
              step={1}
              onChange={v => onChangeSettings({ letterSpacing: v / 100 })}
            />

            {settings.tagline.trim() && (
              <SliderRow
                label="Tagline tracking"
                value={Math.round(settings.taglineSpacing * 100)}
                displayValue={`+${settings.taglineSpacing.toFixed(2)}em`}
                min={0}
                max={45}
                step={1}
                onChange={v => onChangeSettings({ taglineSpacing: v / 100 })}
              />
            )}

            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="text-ink-2">Tagline font</span>
              <div className="seg">
                <button
                  type="button"
                  data-active={!settings.taglineFont}
                  onClick={() => onChangeSettings({ taglineFont: '' })}
                >
                  Match Brand
                </button>
                <button
                  type="button"
                  data-active={settings.taglineFont === 'Inter'}
                  onClick={() => onChangeSettings({ taglineFont: 'Inter', taglineWeight: 500 })}
                >
                  Inter Sans
                </button>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={settings.syncMarkColor ?? true}
              onClick={() => onChangeSettings({ syncMarkColor: !(settings.syncMarkColor ?? true) })}
              className="w-full flex items-center justify-between gap-3 py-0.5 text-left"
            >
              <span className="text-[12px] text-ink-2">Sync 1-colour mark to brand colour</span>
              <span className="switch" data-checked={settings.syncMarkColor ?? true}>
                <span className="switch-thumb" />
              </span>
            </button>

            {/* Color pickers + Auto-Sampled Palette */}
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <div className="flex items-center gap-2 px-2 py-1.5 rounded-[4px] bg-sunken border border-line">
                <label
                  className="relative w-5 h-5 rounded-[3px] border border-line-strong overflow-hidden shrink-0 cursor-pointer"
                  style={{ backgroundColor: settings.brandColor }}
                >
                  <input
                    type="color"
                    value={settings.brandColor}
                    onChange={e => onChangeSettings({ brandColor: e.target.value })}
                    className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                  />
                </label>
                <div className="min-w-0">
                  <div className="text-[10px] font-mono text-ink-3">BRAND</div>
                  <div className="text-[11px] font-mono text-ink truncate">
                    {settings.brandColor.toUpperCase()}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 px-2 py-1.5 rounded-[4px] bg-sunken border border-line">
                <label
                  className="relative w-5 h-5 rounded-[3px] border border-line-strong overflow-hidden shrink-0 cursor-pointer"
                  style={{ backgroundColor: settings.taglineColor }}
                >
                  <input
                    type="color"
                    value={settings.taglineColor}
                    onChange={e => onChangeSettings({ taglineColor: e.target.value })}
                    className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                  />
                </label>
                <div className="min-w-0">
                  <div className="text-[10px] font-mono text-ink-3">TAGLINE</div>
                  <div className="text-[11px] font-mono text-ink truncate">
                    {settings.taglineColor.toUpperCase()}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-ink-3">Sampled mark swatches:</span>
              <div className="flex items-center gap-1">
                {suggestedPalette.map(hex => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => onChangeSettings({ brandColor: hex })}
                    className="w-5 h-5 rounded-full border border-line-strong transition-transform hover:scale-110"
                    style={{ backgroundColor: hex }}
                    title={`Set Brand Name color to ${hex.toUpperCase()}`}
                  />
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleDownloadPackage}
              disabled={!composed || exporting}
              className="btn btn-accent h-9 w-full mt-1 text-[12.5px]"
            >
              <Package size={14} />
              <span>{exporting ? (exportStatus || 'Building .ZIP…') : 'Download Brand Package (.ZIP)'}</span>
            </button>
          </section>
        </div>
      </aside>
    </main>
  );
};
