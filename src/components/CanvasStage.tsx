import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Contrast,
  Crop,
  Download,
  KeyRound,
  Maximize2,
  Minus,
  Pipette,
  Plus,
  RotateCcw,
  Sparkles,
  Undo2,
  Wand2,
  X
} from 'lucide-react';
import type { EngineSettings, LogoDoc, RenderOptions } from '../engine/types';
import type { RenderedSvg } from '../engine/render';
import { rgbToHex } from '../engine/color';

export type StageView = 'vector' | 'original' | 'split' | 'nodes' | 'source';
export type StageBackdrop = 'checker' | 'paper' | 'dark';

interface CanvasStageProps {
  sourceUrl: string;
  rawUploadUrl: string | null;
  autoCutInfo: { width: number; height: number; isolated: boolean } | null;
  doc: LogoDoc | null;
  rendered: RenderedSvg | null;
  settings: EngineSettings;
  renderOpts: RenderOptions;
  busy: boolean;
  stageText: string;
  hasAiKey: boolean;
  aiActive: boolean;
  aiError: string | null;
  onDismissAiError: () => void;
  onRunAiLogo: () => void;
  onRevertAiLogo: () => void;
  onOpenApiKey: () => void;
  eyedropper: boolean;
  onToggleEyedropper: () => void;
  onPickColor: (hex: string) => void;
  onToggleInvertMono: () => void;
  onPerfectLogo: () => void;
  onRevertRawVector: () => void;
  onOpenCrop: () => void;
  onDownloadSvg: () => void;
}

export const CanvasStage: React.FC<CanvasStageProps> = ({
  sourceUrl,
  rawUploadUrl,
  autoCutInfo,
  doc,
  rendered,
  settings,
  renderOpts,
  busy,
  stageText,
  hasAiKey,
  aiActive,
  aiError,
  onDismissAiError,
  onRunAiLogo,
  onRevertAiLogo,
  onOpenApiKey,
  eyedropper,
  onToggleEyedropper,
  onPickColor,
  onToggleInvertMono,
  onPerfectLogo,
  onRevertRawVector,
  onOpenCrop,
  onDownloadSvg
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<StageView>('vector');
  const [backdrop, setBackdrop] = useState<StageBackdrop>('checker');
  const [splitPct, setSplitPct] = useState(50);
  const [draggingSplit, setDraggingSplit] = useState(false);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const panOrigin = useRef({ x: 0, y: 0 });

  // Reset pan/zoom when a new image is loaded.
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [sourceUrl]);

  // Split curtain pointer tracking
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const el = stageRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const pct = ((e.clientX - r.left) / r.width) * 100;
      setSplitPct(Math.max(4, Math.min(96, pct)));
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingSplit]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.9;
    setZoom(z => Math.max(0.25, Math.min(8, Math.round(z * factor * 100) / 100)));
  };

  const handleStageClick = (e: React.MouseEvent) => {
    if (!eyedropper) return;
    const el = stageRef.current;
    if (!el) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const rect = el.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const px = ctx.getImageData(Math.floor(nx * img.width), Math.floor(ny * img.height), 1, 1).data;
      onPickColor(rgbToHex({ r: px[0], g: px[1], b: px[2] }));
    };
    img.src = sourceUrl;
  };

  const backdropClass =
    backdrop === 'checker'
      ? 'checker'
      : backdrop === 'paper'
      ? 'bg-[#f4f5f7]'
      : 'bg-[#08090b]';

  const vb = rendered?.viewBox ?? { x: 0, y: 0, w: doc?.width ?? 500, h: doc?.height ?? 500 };
  const handleUnit = Math.max(vb.w, vb.h) / 520;
  const isPerfected = settings.perfectLogo && settings.mode === 'logo';
  const hasVector = Boolean(rendered && doc && doc.layers.length > 0 && rendered.pathCount > 0);
  const originalUrl = rawUploadUrl ?? sourceUrl;

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-stage relative select-none">
      {/* Top progress line while worker is running */}
      {busy && <div className="progress-indeterminate absolute top-0 inset-x-0 z-30" />}

      {/* Top toolbar inside stage */}
      <div className="h-10 px-2.5 sm:px-3 border-b border-line bg-surface/95 flex items-center justify-between gap-2 text-[12px] shrink-0 overflow-x-auto no-scrollbar">
        <div className="seg shrink-0" role="tablist" aria-label="Canvas view">
          {(
            [
              ['vector', 'Vector', 'Vectorized SVG result'],
              ['original', 'Original', 'Compare the untouched original image alongside the vectorized result'],
              ['split', 'Split', 'Drag divider to compare traced source against vectorized result'],
              ['nodes', 'Nodes', 'Inspect vector anchor points and Bézier handles']
            ] as const
          ).map(([id, label, tooltip]) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-active={view === id}
              title={tooltip}
              onClick={() => setView(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="seg hidden sm:inline-flex" aria-label="Backdrop">
            {(
              [
                ['checker', 'Grid'],
                ['paper', 'Light'],
                ['dark', 'Dark']
              ] as const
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
      </div>

      {/* Main artboard area */}
      <div
        ref={stageRef}
        onWheel={handleWheel}
        onClick={handleStageClick}
        onPointerDown={e => {
          if (eyedropper || draggingSplit || e.button !== 0) return;
          setPanning(true);
          panOrigin.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
        }}
        onPointerMove={e => {
          if (!panning) return;
          setPan({ x: e.clientX - panOrigin.current.x, y: e.clientY - panOrigin.current.y });
        }}
        onPointerUp={() => setPanning(false)}
        onPointerLeave={() => setPanning(false)}
        className={`flex-1 relative overflow-hidden flex items-center justify-center p-3 sm:p-8 pb-16 sm:pb-20 touch-none ${
          eyedropper ? 'cursor-crosshair' : panning ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: 'center center'
          }}
          className="w-full h-full flex items-center justify-center"
        >
          {/* VIEW: ORIGINAL + RESULT SIDE-BY-SIDE */}
          {view === 'original' ? (
            <div className="w-full h-full grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4 items-center justify-items-center">
              <div className={`w-full h-full rounded-[5px] border border-line overflow-hidden relative flex items-center justify-center p-3 sm:p-4 ${backdropClass}`}>
                <img src={originalUrl} alt="Original image" className="max-w-full max-h-full object-contain" draggable={false} />
                <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[11px] font-mono text-ink-2">
                  ORIGINAL IMAGE
                </span>
              </div>
              <div className={`w-full h-full rounded-[5px] border border-line overflow-hidden relative flex items-center justify-center p-3 sm:p-4 ${backdropClass}`}>
                {hasVector && rendered ? (
                  <div
                    className="w-full h-full svg-fit flex items-center justify-center"
                    dangerouslySetInnerHTML={{ __html: rendered.svg }}
                  />
                ) : (
                  <img
                    src={sourceUrl}
                    alt="Original"
                    className={`max-w-full max-h-full object-contain ${busy ? 'opacity-65' : ''}`}
                    draggable={false}
                  />
                )}
                <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[11px] font-mono text-ink">
                  {hasVector
                    ? aiActive
                      ? 'AI LOGO RESULT'
                      : isPerfected
                      ? 'PERFECTED LOGO RESULT'
                      : 'VECTORIZED RESULT'
                    : busy
                    ? 'VECTORISING…'
                    : 'ORIGINAL IMAGE'}
                </span>
              </div>
            </div>
          ) : (
            /* SINGLE ARTBOARD (Vector / Split / Nodes / Source) */
            <div
              style={{ aspectRatio: `${vb.w} / ${vb.h}` }}
              className={`max-w-full max-h-full h-full rounded-[5px] border border-line shadow-sm overflow-hidden relative flex items-center justify-center ${backdropClass}`}
            >
              {/* Vector layer (shows original image while tracing or when nothing was detected) */}
              {view !== 'source' && (
                hasVector && rendered ? (
                  <div
                    className="w-full h-full svg-fit flex items-center justify-center"
                    dangerouslySetInnerHTML={{ __html: rendered.svg }}
                  />
                ) : (
                  <img
                    src={sourceUrl}
                    alt="Original"
                    className={`w-full h-full object-contain ${busy ? 'opacity-65' : ''}`}
                    draggable={false}
                  />
                )
              )}

              {/* Source layer (full in 'source', clipped in 'split') */}
              {(view === 'source' || view === 'split') && (
                <div
                  style={
                    view === 'split'
                      ? { clipPath: `inset(0 ${100 - splitPct}% 0 0)` }
                      : undefined
                  }
                  className={`absolute inset-0 flex items-center justify-center ${backdropClass}`}
                >
                  <img
                    src={sourceUrl}
                    alt="Source"
                    className="w-full h-full object-contain"
                    draggable={false}
                  />
                </div>
              )}

              {/* Split divider handle */}
              {view === 'split' && (
                <div
                  style={{ left: `${splitPct}%` }}
                  onPointerDown={e => {
                    e.stopPropagation();
                    setDraggingSplit(true);
                  }}
                  className="absolute inset-y-0 -ml-px w-0.5 bg-ink cursor-ew-resize z-20 flex items-center justify-center touch-none"
                >
                  <div className="w-6 h-8 rounded-[5px] bg-surface border border-ink shadow flex items-center justify-center gap-0.5">
                    <span className="w-px h-3.5 bg-ink-2" />
                    <span className="w-px h-3.5 bg-ink-2" />
                  </div>
                </div>
              )}

              {/* Split corner labels */}
              {view === 'split' && (
                <>
                  <span className="absolute top-2 left-2 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[10.5px] font-mono text-ink-2 pointer-events-none">
                    {settings.autoIsolateSign ? 'CUT LOGO' : 'WHOLE IMAGE'}
                  </span>
                  <span className="absolute top-2 right-2 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[10.5px] font-mono text-ink pointer-events-none">
                    {isPerfected ? 'PERFECTED LOGO' : 'VECTORIZED'}
                  </span>
                </>
              )}

              {/* NODES INSPECTOR OVERLAY: shows anchors, primitive centres & Bézier handles */}
              {view === 'nodes' && doc && (
                <svg
                  viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
                  className="absolute inset-0 w-full h-full pointer-events-none"
                >
                  {doc.layers.map(layer =>
                    [...layer.fills, ...layer.strokes].map((c, ci) => {
                      const anchors: { x: number; y: number }[] = [c.start];
                      const handles: { ax: number; ay: number; hx: number; hy: number }[] = [];
                      let prev = c.start;
                      for (const s of c.segs) {
                        if (s.t === 'C') {
                          handles.push({ ax: prev.x, ay: prev.y, hx: s.c1.x, hy: s.c1.y });
                          handles.push({ ax: s.p.x, ay: s.p.y, hx: s.c2.x, hy: s.c2.y });
                        }
                        anchors.push(s.p);
                        prev = s.p;
                      }
                      const u = handleUnit;
                      return (
                        <g key={`${layer.id}-${ci}`}>
                          {handles.map((h, hi) => (
                            <g key={hi}>
                              <line
                                x1={h.ax}
                                y1={h.ay}
                                x2={h.hx}
                                y2={h.hy}
                                stroke="#2f6bff"
                                strokeWidth={u * 1.1}
                              />
                              <circle
                                cx={h.hx}
                                cy={h.hy}
                                r={u * 2.4}
                                fill="#ffffff"
                                stroke="#2f6bff"
                                strokeWidth={u * 1.2}
                              />
                            </g>
                          ))}
                          {anchors.map((a, ai) => (
                            <rect
                              key={ai}
                              x={a.x - u * 2.7}
                              y={a.y - u * 2.7}
                              width={u * 5.4}
                              height={u * 5.4}
                              fill="#ffffff"
                              stroke="#0d0f12"
                              strokeWidth={u * 1.3}
                            />
                          ))}
                          {c.prim && (c.prim.type === 'circle' || c.prim.type === 'ellipse') && (
                            <g stroke="#2f6bff" strokeWidth={u * 1.2}>
                              <line x1={c.prim.cx - u * 5} y1={c.prim.cy} x2={c.prim.cx + u * 5} y2={c.prim.cy} />
                              <line x1={c.prim.cx} y1={c.prim.cy - u * 5} x2={c.prim.cx} y2={c.prim.cy + u * 5} />
                            </g>
                          )}
                        </g>
                      );
                    })
                  )}
                </svg>
              )}
            </div>
          )}
        </div>

        {/* AI error banner */}
        {aiError && (
          <div
            onPointerDown={e => e.stopPropagation()}
            className="absolute bottom-16 left-1/2 -translate-x-1/2 z-30 max-w-[92vw] px-3 py-2 rounded-[5px] bg-surface border border-danger/50 text-[12px] text-danger shadow-lg flex items-center gap-2"
          >
            <span className="truncate">{aiError}</span>
            <button type="button" onClick={onDismissAiError} className="text-ink-2 hover:text-ink shrink-0">
              <X size={13} />
            </button>
          </div>
        )}

        {/* ─── PRIMARY FLOATING ACTION DOCK: Local Potrace / AI Pro Logo + Export ─── */}
        <div
          onPointerDown={e => e.stopPropagation()}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 sm:gap-2 p-1.5 rounded-[6px] bg-surface/95 border border-line-strong shadow-[0_12px_32px_rgba(0,0,0,0.45)] bevel max-w-[95vw] overflow-x-auto no-scrollbar"
        >
          {aiActive ? (
            <>
              <div className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1 text-[11.5px] font-mono text-ok whitespace-nowrap">
                <CheckCircle2 size={13.5} className="text-ok shrink-0" />
                <span>AI + Potrace Logo</span>
              </div>
              <button
                type="button"
                onClick={onRevertAiLogo}
                disabled={busy}
                className="btn btn-outline h-8 sm:h-9 px-2.5 sm:px-3 text-[12px] whitespace-nowrap"
                title="Revert back to your original hand-drawn trace"
              >
                <RotateCcw size={13} strokeWidth={1.75} />
                <span>Original</span>
              </button>
              <button
                type="button"
                onClick={onRunAiLogo}
                disabled={busy}
                className="btn btn-outline h-8 sm:h-9 px-2.5 sm:px-3 text-[12px] whitespace-nowrap"
                title="Generate another AI Pro Logo pass from the sketch"
              >
                <Wand2 size={13} strokeWidth={1.75} />
                <span>Regenerate</span>
              </button>
              <button
                type="button"
                onClick={onDownloadSvg}
                disabled={busy}
                className="btn btn-accent h-8 sm:h-9 px-3 sm:px-4 text-[12.5px] font-medium whitespace-nowrap"
                title="Download production-ready SVG logo"
              >
                <Download size={14} strokeWidth={1.85} />
                <span>Export Logo SVG</span>
              </button>
            </>
          ) : !isPerfected ? (
            <>
              <div className="hidden sm:flex items-center gap-1.5 px-2 py-1 text-[11.5px] font-mono text-ink-2">
                <span className="w-1.5 h-1.5 rounded-full bg-ink-2" />
                <span>Stage 2 · Potrace Vector</span>
              </div>
              <button
                type="button"
                onClick={onPerfectLogo}
                disabled={busy}
                className="btn btn-accent h-8 sm:h-9 px-3 sm:px-3.5 text-[12px] font-medium whitespace-nowrap"
                title="Regularize strokes, snap circles/polygons, enforce symmetry & Opticurve Béziers"
              >
                <Sparkles size={13.5} strokeWidth={1.85} />
                <span>Perfect into Logo</span>
              </button>
              <button
                type="button"
                onClick={hasAiKey ? onRunAiLogo : onOpenApiKey}
                disabled={busy}
                className="btn btn-outline h-8 sm:h-9 px-2.5 sm:px-3 text-[12px] whitespace-nowrap"
                title={hasAiKey ? 'Redesign sketch into a studio logo via your AI API key' : 'Connect Gemini / OpenAI / Recraft API key for AI Logo Redesign'}
              >
                {hasAiKey ? <Wand2 size={13.5} strokeWidth={1.75} /> : <KeyRound size={13.5} strokeWidth={1.75} />}
                <span>{hasAiKey ? 'AI Pro Logo' : 'AI Redesign'}</span>
              </button>
              <button
                type="button"
                onClick={onDownloadSvg}
                disabled={busy}
                className="btn btn-outline h-8 sm:h-9 px-2.5 sm:px-3 text-[12px] whitespace-nowrap"
                title="Export current SVG"
              >
                <Download size={13.5} strokeWidth={1.75} />
                <span>SVG</span>
              </button>
            </>
          ) : (
            <>
              <div className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1 text-[11.5px] font-mono text-ok whitespace-nowrap">
                <CheckCircle2 size={13.5} className="text-ok shrink-0" />
                <span>Potrace Perfected</span>
                {doc && doc.analysis.notes.length > 0 && (
                  <span className="hidden xl:inline text-ink-3">
                    · {doc.analysis.notes.slice(0, 2).join(' · ')}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={onRevertRawVector}
                disabled={busy}
                className="btn btn-outline h-8 sm:h-9 px-2 sm:px-2.5 text-[12px] whitespace-nowrap"
                title="Switch back to un-snapped raw vector trace"
              >
                <Undo2 size={13} strokeWidth={1.75} />
                <span className="hidden sm:inline">Raw Trace</span>
              </button>
              <button
                type="button"
                onClick={hasAiKey ? onRunAiLogo : onOpenApiKey}
                disabled={busy}
                className="btn btn-outline h-8 sm:h-9 px-2.5 sm:px-3 text-[12px] whitespace-nowrap border-accent/45"
                title={hasAiKey ? 'Redesign sketch into a studio logo using your connected AI API key' : 'Connect Gemini / OpenAI / Recraft API key for AI Logo Redesign'}
              >
                {hasAiKey ? <Wand2 size={13.5} strokeWidth={1.75} className="text-accent" /> : <KeyRound size={13.5} strokeWidth={1.75} className="text-accent" />}
                <span>{hasAiKey ? 'AI Pro Logo' : 'AI API Key'}</span>
              </button>
              <button
                type="button"
                onClick={onDownloadSvg}
                disabled={busy}
                className="btn btn-accent h-8 sm:h-9 px-3 sm:px-4 text-[12.5px] font-medium whitespace-nowrap"
                title="Download production-ready SVG logo"
              >
                <Download size={14} strokeWidth={1.85} />
                <span>Export Logo SVG</span>
              </button>
            </>
          )}
        </div>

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
            onClick={() => setZoom(z => Math.min(8, Math.round((z + 0.25) * 100) / 100))}
            className="icon-btn w-7 h-7"
            title="Zoom in"
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
            className="icon-btn w-7 h-7"
            title="Fit to stage"
          >
            <Maximize2 size={13} />
          </button>
        </div>

        {/* Busy overlay badge */}
        {busy && (
          <div className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-[4px] bg-surface border border-line text-[11.5px] font-mono text-ink-2">
            {stageText || 'Vectorising…'}
          </div>
        )}
      </div>
    </div>
  );
};
