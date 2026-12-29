// Logo Polish Tab: Deterministic SVG Post-Processing Workspace
// Combines interactive Before/After Split & Nodes inspection on the left
// with geometric regularization controls on the right.

import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  Sparkles
} from 'lucide-react';
import type { RenderedSvg } from '../engine/render';
import {
  DEFAULT_POLISH_SETTINGS,
  POLISH_PRESETS,
  type LogoPolishSettings,
  type PolishSymmetryMode,
  type PolishedLogoResult
} from '../engine/logoPolish';
import type { StageBackdrop } from './CanvasStage';

type PolishViewMode = 'split' | 'after' | 'before' | 'side' | 'nodes';

interface LogoPolishViewProps {
  rawRendered: RenderedSvg | null;
  polished: PolishedLogoResult | null;
  settings: LogoPolishSettings;
  onChangeSettings: (patch: Partial<LogoPolishSettings>) => void;
  onResetSettings: () => void;
  onExportSvg: () => void;
  onCopySvg: () => Promise<void>;
  onOpenStudio: () => void;
}

const SliderRow: React.FC<{
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (v: number) => void;
}> = ({ label, hint, value, min, max, step = 1, suffix = '', onChange }) => {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[12.5px]">
        <span className="text-ink-2">{label}</span>
        <span className="font-mono text-[11.5px] text-ink">
          {value}
          {suffix}
        </span>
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
      {hint && <span className="text-[10.5px] text-ink-3 leading-tight">{hint}</span>}
    </div>
  );
};

const SwitchRow: React.FC<{
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}> = ({ label, hint, checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="w-full flex items-center justify-between gap-3 py-1 text-left group"
  >
    <div className="min-w-0">
      <div className="text-[12.5px] text-ink">{label}</div>
      {hint && <div className="text-[11px] text-ink-3 leading-tight mt-0.5">{hint}</div>}
    </div>
    <span className="switch" data-checked={checked}>
      <span className="switch-thumb" />
    </span>
  </button>
);

export const LogoPolishView: React.FC<LogoPolishViewProps> = ({
  rawRendered,
  polished,
  settings,
  onChangeSettings,
  onResetSettings,
  onExportSvg,
  onCopySvg,
  onOpenStudio
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PolishViewMode>('split');
  const [backdrop, setBackdrop] = useState<StageBackdrop>('checker');
  const [splitPct, setSplitPct] = useState(50);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(true);
  const panOrigin = useRef({ x: 0, y: 0 });

  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const el = stageRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setSplitPct(Math.max(4, Math.min(96, ((e.clientX - r.left) / r.width) * 100)));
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

  const backdropClass =
    backdrop === 'checker'
      ? 'checker'
      : backdrop === 'paper'
      ? 'bg-[#f4f5f7]'
      : 'bg-[#08090b]';

  const vb = polished?.viewBox ?? rawRendered?.viewBox ?? { x: 0, y: 0, w: 500, h: 500 };
  const handleUnit = Math.max(vb.w, vb.h) / 520;

  const isPresetActive = (p: LogoPolishSettings) =>
    p.curveSmoothness === settings.curveSmoothness &&
    p.straightLineSnap === settings.straightLineSnap &&
    p.thicknessUniformity === settings.thicknessUniformity &&
    p.cornerSharpness === settings.cornerSharpness &&
    p.axisSnap === settings.axisSnap &&
    p.fitArcs === settings.fitArcs &&
    p.symmetryMode === settings.symmetryMode &&
    p.gridSnap === settings.gridSnap;

  const stats = polished?.stats;

  const handleCopy = async () => {
    await onCopySvg();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <main className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
      {/* ─── LEFT STAGE ─────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-stage relative select-none">
        {/* Top stage toolbar */}
        <div className="h-10 px-2.5 sm:px-3 border-b border-line bg-surface/95 flex items-center justify-between gap-2 text-[12px] shrink-0 overflow-x-auto no-scrollbar">
          <div className="seg shrink-0" role="tablist" aria-label="Polish comparison view">
            {(
              [
                ['split', 'Split'],
                ['after', 'Polished'],
                ['before', 'Raw'],
                ['nodes', 'Nodes']
              ] as [PolishViewMode, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-active={view === id}
                onClick={() => setView(id)}
              >
                {label}
              </button>
            ))}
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

        {/* Interactive Stage Canvas */}
        <div
          ref={stageRef}
          onWheel={handleWheel}
          onPointerDown={e => {
            if (draggingSplit || e.button !== 0) return;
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
            {!rawRendered || !polished ? (
              <div className="text-[13px] text-ink-2 font-mono">
                Vectorise an image first to unlock Logo Polish.
              </div>
            ) : view === 'side' ? (
              <div className="w-full h-full grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4 items-center justify-items-center">
                <div className={`w-full h-full rounded-[5px] border border-line overflow-hidden relative flex items-center justify-center p-3 sm:p-4 ${backdropClass}`}>
                  <div
                    className="w-full h-full svg-fit flex items-center justify-center"
                    dangerouslySetInnerHTML={{ __html: rawRendered.svg }}
                  />
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[11px] font-mono text-ink-2">
                    BEFORE · {stats?.beforeNodes ?? rawRendered.nodeCount} NODES
                  </span>
                </div>
                <div className={`w-full h-full rounded-[5px] border border-line overflow-hidden relative flex items-center justify-center p-3 sm:p-4 ${backdropClass}`}>
                  <div
                    className="w-full h-full svg-fit flex items-center justify-center"
                    dangerouslySetInnerHTML={{ __html: polished.svg }}
                  />
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[11px] font-mono text-ink">
                    POLISHED · {polished.nodeCount} NODES
                  </span>
                </div>
              </div>
            ) : (
              <div
                style={{ aspectRatio: `${vb.w} / ${vb.h}` }}
                className={`max-w-full max-h-full h-full rounded-[5px] border border-line shadow-sm overflow-hidden relative flex items-center justify-center ${backdropClass}`}
              >
                {/* Polished output (shown in split, after, nodes) */}
                {view !== 'before' && (
                  <div
                    className="w-full h-full svg-fit flex items-center justify-center"
                    dangerouslySetInnerHTML={{ __html: polished.svg }}
                  />
                )}

                {/* Raw unpolished SVG (full in 'before', left-clipped in 'split') */}
                {(view === 'before' || view === 'split') && (
                  <div
                    style={
                      view === 'split'
                        ? { clipPath: `inset(0 ${100 - splitPct}% 0 0)` }
                        : undefined
                    }
                    className={`absolute inset-0 flex items-center justify-center ${backdropClass}`}
                  >
                    <div
                      className="w-full h-full svg-fit flex items-center justify-center"
                      dangerouslySetInnerHTML={{ __html: rawRendered.svg }}
                    />
                  </div>
                )}

                {/* Draggable split divider */}
                {view === 'split' && (
                  <>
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
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[10.5px] font-mono text-ink-2 pointer-events-none">
                      RAW ({stats?.beforeNodes ?? rawRendered.nodeCount} pts)
                    </span>
                    <span className="absolute top-2 right-2 px-2 py-0.5 rounded-[4px] bg-surface/90 border border-line text-[10.5px] font-mono text-ink pointer-events-none">
                      POLISHED ({polished.nodeCount} pts)
                    </span>
                  </>
                )}

                {/* Nodes inspector overlay for polished curves, lines & arcs */}
                {view === 'nodes' && (
                  <svg
                    viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    {polished.subpaths.map((sp, si) => {
                      const anchors = [sp.start];
                      const handles: { ax: number; ay: number; hx: number; hy: number }[] = [];
                      let prev = sp.start;
                      for (const seg of sp.segs) {
                        if (seg.t === 'C') {
                          handles.push({ ax: prev.x, ay: prev.y, hx: seg.c1.x, hy: seg.c1.y });
                          handles.push({ ax: seg.p.x, ay: seg.p.y, hx: seg.c2.x, hy: seg.c2.y });
                        }
                        anchors.push(seg.p);
                        prev = seg.p;
                      }
                      const u = handleUnit;
                      return (
                        <g key={si}>
                          {handles.map((h, hi) => (
                            <g key={hi}>
                              <line x1={h.ax} y1={h.ay} x2={h.hx} y2={h.hy} stroke="#2f6bff" strokeWidth={u * 1.1} />
                              <circle cx={h.hx} cy={h.hy} r={u * 2.3} fill="#ffffff" stroke="#2f6bff" strokeWidth={u * 1.2} />
                            </g>
                          ))}
                          {anchors.map((a, ai) => (
                            <rect
                              key={ai}
                              x={a.x - u * 2.6}
                              y={a.y - u * 2.6}
                              width={u * 5.2}
                              height={u * 5.2}
                              fill="#ffffff"
                              stroke="#0d0f12"
                              strokeWidth={u * 1.3}
                            />
                          ))}
                        </g>
                      );
                    })}
                  </svg>
                )}
              </div>
            )}
          </div>

          {/* Floating bottom dock */}
          {polished && (
            <div
              onPointerDown={e => e.stopPropagation()}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 sm:gap-2 p-1.5 rounded-[6px] bg-surface/95 border border-line-strong shadow-[0_12px_32px_rgba(0,0,0,0.45)] bevel max-w-[95vw] overflow-x-auto no-scrollbar"
            >
              <button
                type="button"
                onClick={onResetSettings}
                className="btn btn-outline h-8 sm:h-9 px-2.5 text-[12px] whitespace-nowrap"
                title="Reset polish geometry controls to balanced defaults"
              >
                <RotateCcw size={13} strokeWidth={1.75} />
                <span>Reset Polish</span>
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="btn btn-outline h-8 sm:h-9 px-2.5 text-[12px] whitespace-nowrap"
              >
                <Copy size={13} strokeWidth={1.75} />
                <span>{copied ? 'Copied' : 'Copy SVG'}</span>
              </button>
              <button
                type="button"
                onClick={onExportSvg}
                className="btn btn-outline h-8 sm:h-9 px-2.5 text-[12px] whitespace-nowrap"
              >
                <Download size={13.5} strokeWidth={1.75} />
                <span>Polished SVG</span>
              </button>
              <button
                type="button"
                onClick={onOpenStudio}
                className="btn btn-accent h-8 sm:h-9 px-3 sm:px-3.5 text-[12px] font-medium whitespace-nowrap"
              >
                <Sparkles size={13.5} strokeWidth={1.85} />
                <span>Pair Typography in Logo Studio</span>
                <ArrowRight size={13.5} strokeWidth={1.85} />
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
        </div>
      </div>

      {/* ─── RIGHT INSPECTOR SIDEBAR ────────────────────────────── */}
      <aside className="w-full lg:w-[332px] shrink-0 bg-surface border-t lg:border-t-0 lg:border-l border-line flex flex-col max-h-[54vh] lg:max-h-none lg:h-full select-none">
        <div className="lg:hidden flex items-center justify-between px-3 py-2 border-b border-line bg-surface shrink-0">
          <span className="label text-ink">Geometry Polish</span>
          <button
            type="button"
            onClick={() => setMobileOpen(o => !o)}
            className="icon-btn w-8 h-8"
          >
            {mobileOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>

        <div className={`${mobileOpen ? 'flex' : 'hidden'} lg:flex flex-col flex-1 overflow-y-auto scroll-thin divide-y divide-line`}>
          {/* 1. Diagnostics + Quick Strength Presets */}
          <section className="p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="label">Logo Polish Engine</span>
              <button
                type="button"
                onClick={onResetSettings}
                className="text-[11.5px] text-ink-2 hover:text-ink"
              >
                Reset
              </button>
            </div>

            {stats && (
              <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                <div className="p-2 rounded-[4px] bg-sunken border border-line">
                  <div className="text-ink-3 text-[10px]">NODES</div>
                  <div className="text-ink font-medium mt-0.5">
                    {stats.beforeNodes} → {stats.afterNodes}
                  </div>
                </div>
                <div className="p-2 rounded-[4px] bg-sunken border border-line">
                  <div className="text-ink-3 text-[10px]">AXES / ARCS</div>
                  <div className="text-ink font-medium mt-0.5">
                    {stats.axesSnapped}ax · {stats.arcsFitted}arc
                  </div>
                </div>
                <div className="p-2 rounded-[4px] bg-sunken border border-line">
                  <div className="text-ink-3 text-[10px]">SYMMETRY</div>
                  <div className="text-ok font-medium mt-0.5 capitalize">
                    {stats.detectedSymmetry}
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] text-ink-2">Polish intensity</span>
              <div className="seg">
                {(
                  [
                    ['subtle', 'Subtle'],
                    ['balanced', 'Balanced'],
                    ['geometric', 'Geometric']
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    data-active={isPresetActive(POLISH_PRESETS[id])}
                    onClick={() => onChangeSettings(POLISH_PRESETS[id])}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* 2. Core Regularization Sliders */}
          <section className="p-4 flex flex-col gap-3.5">
            <span className="label">Curve &amp; Stroke Regularization</span>

            <SliderRow
              label="Curve smoothness"
              hint="Removes wobbly anchors & balances G1/G2 Bézier handles"
              value={settings.curveSmoothness}
              min={0}
              max={100}
              suffix="%"
              onChange={v => onChangeSettings({ curveSmoothness: v })}
            />

            <SliderRow
              label="Straight-line snap threshold"
              hint="Converts low-deviation wobbly edges into crisp L segments"
              value={settings.straightLineSnap}
              min={0}
              max={100}
              suffix="%"
              onChange={v => onChangeSettings({ straightLineSnap: v })}
            />

            <SliderRow
              label="Thickness uniformity"
              hint="Normalizes uneven stroke, stem & outline widths across shapes"
              value={settings.thicknessUniformity}
              min={0}
              max={100}
              suffix="%"
              onChange={v => onChangeSettings({ thicknessUniformity: v })}
            />

            <SliderRow
              label="Corner sharpness"
              hint="High preserves crisp vertices; low gently rounds sharp corners"
              value={settings.cornerSharpness}
              min={0}
              max={100}
              suffix="%"
              onChange={v => onChangeSettings({ cornerSharpness: v })}
            />
          </section>

          {/* 3. Precision Snapping & Alignment */}
          <section className="p-4 flex flex-col gap-3">
            <span className="label">Precision Snapping &amp; Symmetry</span>

            <SwitchRow
              label="Snap ±0° / 45° / 90° axes"
              hint="Lock near-axis lines to exact architectural angles"
              checked={settings.axisSnap}
              onChange={v => onChangeSettings({ axisSnap: v })}
            />

            <SwitchRow
              label="Fit true circular SVG arcs"
              hint="Replace smooth arc spans with exact SVG A segments"
              checked={settings.fitArcs}
              onChange={v => onChangeSettings({ fitArcs: v })}
            />

            <div className="flex flex-col gap-1.5 pt-0.5">
              <span className="text-[12.5px] text-ink-2">Symmetry alignment</span>
              <div className="seg">
                {(
                  [
                    ['auto', 'Auto'],
                    ['off', 'Off'],
                    ['vertical', 'Vert'],
                    ['horizontal', 'Horiz'],
                    ['rotational', 'Rot']
                  ] as [PolishSymmetryMode, string][]
                ).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    data-active={settings.symmetryMode === id}
                    onClick={() => onChangeSettings({ symmetryMode: id })}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12.5px] text-ink-2">Anchor coordinate grid</span>
              <div className="seg">
                {[0, 0.5, 1, 2].map(g => (
                  <button
                    key={g}
                    type="button"
                    data-active={settings.gridSnap === g}
                    onClick={() => onChangeSettings({ gridSnap: g })}
                  >
                    {g === 0 ? 'Off' : `${g}px`}
                  </button>
                ))}
              </div>
            </div>
          </section>
        </div>
      </aside>
    </main>
  );
};

// Keep DEFAULT_POLISH_SETTINGS imported/used consistently
void DEFAULT_POLISH_SETTINGS;
