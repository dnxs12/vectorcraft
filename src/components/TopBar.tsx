import React, { useState, useRef, useEffect } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  Copy,
  Crop,
  Download,
  FolderOpen,
  Moon,
  Sun
} from 'lucide-react';
import type { LogoDoc, Mode, QualityPresetId } from '../engine/types';
import type { RenderedSvg } from '../engine/render';

export type WorkspaceTab = 'vectorize' | 'polish' | 'studio';

interface TopBarProps {
  dark: boolean;
  onToggleDark: () => void;
  hasImage: boolean;
  activeTab: WorkspaceTab;
  onChangeTab: (tab: WorkspaceTab) => void;
  mode: Mode;
  preset: QualityPresetId;
  onChangeMode: (m: Mode) => void;
  onSelectPreset: (p: QualityPresetId) => void;
  doc: LogoDoc | null;
  rendered: RenderedSvg | null;
  activeSvgMetrics?: {
    label: string;
    pathCount: number;
    nodeCount: number;
    byteSize: number;
    timeMs?: number;
  } | null;
  busy: boolean;
  stageText: string;
  aiProviderLabel: string | null;
  onOpenApiKey: () => void;
  onOpenFile: () => void;
  onOpenCamera: () => void;
  onOpenCrop: () => void;
  onResetToHome: () => void;
  onDownloadSvg: () => void;
  onDownloadPng: (scale: 2 | 4, transparent: boolean) => void;
  onCopySvg: () => Promise<void>;
}

export const TopBar: React.FC<TopBarProps> = ({
  dark,
  onToggleDark,
  hasImage,
  activeTab,
  onChangeTab,
  rendered,
  busy,
  onOpenFile,
  onOpenCamera,
  onOpenCrop,
  onResetToHome,
  onDownloadSvg,
  onDownloadPng,
  onCopySvg
}) => {
  const [copied, setCopied] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [exportOpen]);

  const handleCopy = async () => {
    await onCopySvg();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <header className="h-12 shrink-0 bg-surface/75 backdrop-blur-xl backdrop-saturate-150 border-b border-line/80 shadow-[inset_0_-1px_0_var(--bevel)] px-2.5 sm:px-4 flex sm:grid sm:grid-cols-[1fr_auto_1fr] items-center justify-between gap-2 select-none z-30">
      {/* Left: brand + document actions */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
        <button
          type="button"
          onClick={onResetToHome}
          className="flex items-center gap-2 text-ink hover:opacity-80 transition-opacity shrink-0"
          title="Back to start"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <rect x="1" y="1" width="18" height="18" rx="4" className="fill-ink" />
            <path d="M5.5 14.5 C 5.5 8.5, 10.5 5.5, 14.5 5.5" className="stroke-canvas" strokeWidth="1.6" strokeLinecap="round" />
            <rect x="4" y="13" width="3" height="3" className="fill-canvas" />
            <rect x="13" y="4" width="3" height="3" className="fill-accent" />
          </svg>
          <span className="font-semibold text-[13.5px] sm:text-[14px] tracking-tight hidden sm:inline">
            VectorCraft
          </span>
        </button>

        {hasImage && (
          <>
            <span className="text-line-strong hidden sm:inline">/</span>
            <button
              type="button"
              onClick={onOpenFile}
              className="btn btn-ghost px-2"
              title="Upload another image"
            >
              <FolderOpen size={14} strokeWidth={1.75} />
              <span className="hidden md:inline">Replace</span>
            </button>
            <button
              type="button"
              onClick={onOpenCrop}
              className="btn btn-ghost px-2 hidden sm:inline-flex"
              title="Crop or rotate source image"
            >
              <Crop size={14} strokeWidth={1.75} />
              <span className="hidden md:inline">Crop</span>
            </button>
            <button
              type="button"
              onClick={onOpenCamera}
              className="btn btn-ghost px-2 sm:hidden"
              title="Scan sign with camera"
            >
              <Camera size={14} strokeWidth={1.75} />
            </button>
          </>
        )}
      </div>

      {/* Center: clean workspace stage switcher */}
      <div className="flex items-center justify-center min-w-0">
        {hasImage && (
          <div className="seg shrink-0" role="tablist" aria-label="Workspace stage">
            <button
              type="button"
              role="tab"
              data-active={activeTab === 'vectorize'}
              onClick={() => onChangeTab('vectorize')}
              title="Auto-Detect & Vectorize raster sketch or image"
            >
              Vectorize
            </button>
            <button
              type="button"
              role="tab"
              data-active={activeTab === 'polish'}
              onClick={() => onChangeTab('polish')}
              title="Logo Polish: Straighten lines, fit G1/G2 Béziers & arcs, normalize thickness & symmetry"
            >
              Polish
            </button>
            <button
              type="button"
              role="tab"
              data-active={activeTab === 'studio'}
              onClick={() => onChangeTab('studio')}
              title="Full Logo Studio: Pair Smart Google Fonts & export complete Brand Package (.ZIP)"
            >
              Studio
            </button>
          </div>
        )}
      </div>

      {/* Right: unified export + theme */}
      <div className="flex items-center justify-end gap-1.5 shrink-0">
        {hasImage && rendered && (
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setExportOpen(o => !o)}
              disabled={busy}
              className="btn btn-accent px-2.5 sm:px-3"
              title="Export SVG, clipboard markup, or high-res PNG"
            >
              <Download size={14} strokeWidth={1.75} />
              <span>Export</span>
              <ChevronDown size={13} strokeWidth={1.75} />
            </button>
            {exportOpen && (
              <div className="origin-top-right absolute right-0 mt-1.5 w-52 rounded-lg bg-surface/85 backdrop-blur-xl backdrop-saturate-150 border border-line/80 shadow-xl py-1 z-50 text-[12.5px] transition-all duration-150 ease-out">
                <button
                  type="button"
                  onClick={() => { setExportOpen(false); onDownloadSvg(); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sunken flex items-center justify-between font-medium text-ink"
                >
                  <span className="flex items-center gap-2">
                    <Download size={13} className="text-accent" />
                    <span>Download SVG</span>
                  </span>
                  <span className="font-mono text-[11px] text-ink-3">vector</span>
                </button>
                <button
                  type="button"
                  onClick={() => { void handleCopy(); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sunken flex items-center justify-between"
                >
                  <span className="flex items-center gap-2">
                    {copied ? <Check size={13} className="text-ok" /> : <Copy size={13} className="text-ink-2" />}
                    <span>{copied ? 'Copied SVG!' : 'Copy SVG markup'}</span>
                  </span>
                </button>
                <div className="my-1 border-t border-line" />
                <button
                  type="button"
                  onClick={() => { setExportOpen(false); onDownloadPng(2, true); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sunken flex items-center justify-between"
                >
                  <span>PNG 2× transparent</span>
                  <span className="font-mono text-[11px] text-ink-3">alpha</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setExportOpen(false); onDownloadPng(4, true); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sunken flex items-center justify-between"
                >
                  <span>PNG 4× transparent</span>
                  <span className="font-mono text-[11px] text-ink-3">print</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setExportOpen(false); onDownloadPng(2, false); }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sunken flex items-center justify-between"
                >
                  <span>PNG 2× on card</span>
                  <span className="font-mono text-[11px] text-ink-3">#fff/#000</span>
                </button>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onToggleDark}
          className="icon-btn"
          title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label="Toggle colour theme"
        >
          {dark ? <Sun size={15} strokeWidth={1.75} /> : <Moon size={15} strokeWidth={1.75} />}
        </button>
      </div>
    </header>
  );
};
