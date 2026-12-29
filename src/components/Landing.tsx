import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Camera, Upload } from 'lucide-react';
import { SAMPLES } from '../engine/samples';

interface LandingProps {
  onSelectImage: (dataUrl: string, name: string, skipCrop?: boolean) => void;
  onOpenCamera: () => void;
}

export const Landing: React.FC<LandingProps> = ({ onSelectImage, onOpenCamera }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [diagramMode, setDiagramMode] = useState<'fitted' | 'raster'>('fitted');

  const sampleThumbs = useMemo(
    () => SAMPLES.map(s => ({ ...s, url: s.render() })),
    []
  );

  const readFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = e => {
      if (typeof e.target?.result === 'string') {
        onSelectImage(e.target.result, file.name.replace(/\.[^.]+$/, ''));
      }
    };
    reader.readAsDataURL(file);
  };

  // Global clipboard paste support (⌘V / Ctrl+V)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) { readFile(f); break; }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  return (
    <div className="flex-1 overflow-y-auto scroll-thin">
      <div className="max-w-6xl mx-auto px-4 sm:px-8 py-6 sm:py-11 grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-10 items-start">

        {/* Left column: editorial pitch + interactive geometry specimen */}
        <div className="lg:col-span-6 flex flex-col gap-5 sm:gap-6 order-2 lg:order-1">
          <div className="inline-flex items-center gap-2 self-start text-[11px] font-mono text-ink-2 border border-line/80 bg-surface/75 backdrop-blur-xl px-3 py-1.5 rounded-full shadow-sm bevel">
            <span className="w-1.5 h-1.5 rounded-full bg-accent" />
            <span>SIGN ISOLATION · B&amp;W VECTOR · GEOMETRIC PERFECTION</span>
          </div>

          <h1 className="text-[26px] sm:text-[35px] font-semibold tracking-[-0.025em] leading-[1.12] text-ink">
            Isolate hand-drawn signs and perfect them into crisp Black &amp; White SVG logos.
          </h1>

          <p className="text-[14px] sm:text-[14.5px] text-ink-2 leading-relaxed max-w-xl">
            Point your camera at a notebook sketch or drop a photo. VectorCraft automatically
            detects the hand-drawn sign, strips away paper shadows and desk clutter, traces a
            pure <code className="font-mono text-ink">#000 / #FFF</code> vector, and snaps shaky
            curves into true circles, polygons, and balanced cubic Béziers.
          </p>

          {/* Interactive specimen showing raster staircase vs fitted Bézier */}
          <div className="rounded-2xl border border-line/80 bg-surface/80 backdrop-blur-xl overflow-hidden shadow-lg bevel">
            <div className="px-3.5 py-2 border-b border-line flex items-center justify-between gap-2 text-[11.5px]">
              <span className="font-mono text-ink-2 truncate">
                {diagramMode === 'fitted'
                  ? 'logo.svg — #000/#FFF · 4 anchors · 310 B'
                  : 'raw-scan.svg — 96 jagged nodes · 4.8 KB'}
              </span>
              <div className="seg shrink-0">
                <button
                  type="button"
                  data-active={diagramMode === 'fitted'}
                  onClick={() => setDiagramMode('fitted')}
                >
                  Perfected logo
                </button>
                <button
                  type="button"
                  data-active={diagramMode === 'raster'}
                  onClick={() => setDiagramMode('raster')}
                >
                  Raw sketch
                </button>
              </div>
            </div>

            <div className="h-40 sm:h-44 bg-stage dot-grid flex items-center justify-center p-4">
              {diagramMode === 'fitted' ? (
                <svg viewBox="0 0 360 130" className="w-full h-full max-w-[360px]">
                  {/* Fitted geometry with visible tangent handles */}
                  <circle cx="95" cy="65" r="46" className="fill-ink/10 stroke-ink" strokeWidth="2.2" />
                  <line x1="95" y1="19" x2="121" y2="19" className="stroke-accent" strokeWidth="1" />
                  <line x1="95" y1="19" x2="69" y2="19" className="stroke-accent" strokeWidth="1" />
                  <circle cx="121" cy="19" r="2.5" className="fill-surface stroke-accent" strokeWidth="1.2" />
                  <circle cx="69" cy="19" r="2.5" className="fill-surface stroke-accent" strokeWidth="1.2" />
                  {[[95, 19], [141, 65], [95, 111], [49, 65]].map(([x, y], i) => (
                    <rect key={i} x={x - 3} y={y - 3} width="6" height="6" className="fill-surface stroke-accent" strokeWidth="1.5" />
                  ))}

                  {/* Fitted S-curve with orthogonal extremum handles */}
                  <path
                    d="M 190 105 C 210 20, 290 110, 315 25"
                    fill="none"
                    className="stroke-ink"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />
                  <line x1="190" y1="105" x2="210" y2="20" className="stroke-accent" strokeWidth="1" strokeDasharray="2 2" />
                  <line x1="315" y1="25" x2="290" y2="110" className="stroke-accent" strokeWidth="1" strokeDasharray="2 2" />
                  <circle cx="210" cy="20" r="2.5" className="fill-surface stroke-accent" strokeWidth="1.2" />
                  <circle cx="290" cy="110" r="2.5" className="fill-surface stroke-accent" strokeWidth="1.2" />
                  <rect x="187" y="102" width="6" height="6" className="fill-surface stroke-accent" strokeWidth="1.5" />
                  <rect x="312" y="22" width="6" height="6" className="fill-surface stroke-accent" strokeWidth="1.5" />
                </svg>
              ) : (
                <svg viewBox="0 0 360 130" className="w-full h-full max-w-[360px]">
                  {/* Jagged staircase approximation */}
                  <polygon
                    points="95,19 112,21 124,29 135,41 141,56 140,74 133,90 120,103 103,110 85,110 68,102 56,89 49,72 51,53 59,37 74,24"
                    className="fill-ink/10 stroke-ink"
                    strokeWidth="1.6"
                  />
                  {[
                    [95, 19], [112, 21], [124, 29], [135, 41], [141, 56], [140, 74],
                    [133, 90], [120, 103], [103, 110], [85, 110], [68, 102], [56, 89],
                    [49, 72], [51, 53], [59, 37], [74, 24]
                  ].map(([x, y], i) => (
                    <rect key={i} x={x - 2} y={y - 2} width="4" height="4" className="fill-danger" />
                  ))}
                  <polyline
                    points="190,105 196,84 205,66 218,57 234,58 252,65 270,71 286,69 299,56 308,40 315,25"
                    fill="none"
                    className="stroke-ink"
                    strokeWidth="1.8"
                  />
                </svg>
              )}
            </div>

            <div className="grid grid-cols-3 divide-x divide-line border-t border-line text-[11.5px] sm:text-[12px]">
              <div className="p-2.5 sm:p-3">
                <div className="font-mono text-[10.5px] text-ink-3">01 · DETECT SIGN</div>
                <div className="font-medium text-ink mt-0.5">Isolate hand sketch</div>
              </div>
              <div className="p-2.5 sm:p-3">
                <div className="font-mono text-[10.5px] text-ink-3">02 · B&amp;W TRACE</div>
                <div className="font-medium text-ink mt-0.5">Pure #000 &amp; #FFF</div>
              </div>
              <div className="p-2.5 sm:p-3">
                <div className="font-mono text-[10.5px] text-ink-3">03 · PERFECT</div>
                <div className="font-medium text-ink mt-0.5">Snap geometry</div>
              </div>
            </div>
          </div>
        </div>

        {/* Right column: dropzone + sample specimens (shown first on mobile for immediate action) */}
        <div className="lg:col-span-6 flex flex-col gap-5 order-1 lg:order-2">
          <div
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) readFile(f);
            }}
            onClick={() => inputRef.current?.click()}
            className={`rounded-[6px] border bg-surface p-6 sm:p-9 transition-colors cursor-pointer flex flex-col items-center text-center bevel ${
              dragging ? 'border-accent bg-accent-soft/30' : 'border-line hover:border-line-strong'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0];
                if (f) readFile(f);
              }}
            />

            <div className="w-11 h-11 rounded-[5px] bg-sunken border border-line flex items-center justify-center text-ink mb-3.5">
              <Upload size={18} strokeWidth={1.75} />
            </div>

            <div className="text-[15px] font-medium text-ink">
              Drop a hand-drawn sign or image, or tap to upload
            </div>
            <div className="text-[12px] text-ink-3 mt-1">
              Auto-crops desk clutter · Outputs Black &amp; White perfected SVG · <span className="kbd hidden sm:inline-flex">⌘V</span>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 mt-5 w-full sm:w-auto" onClick={e => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="btn btn-primary h-9 px-4 flex-1 sm:flex-initial"
              >
                <Upload size={14} strokeWidth={1.75} />
                <span>Choose image</span>
              </button>
              <button
                type="button"
                onClick={onOpenCamera}
                className="btn btn-outline h-9 px-4 flex-1 sm:flex-initial"
              >
                <Camera size={14} strokeWidth={1.75} />
                <span>Scan with camera</span>
              </button>
            </div>
          </div>

          {/* Sample test specimens */}
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <span className="label">Hand-drawn &amp; geometric test specimens</span>
              <span className="text-[11px] text-ink-3">Tap to vectorize &amp; perfect</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {sampleThumbs.map(s => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectImage(s.url, s.id, true)}
                  className="group rounded-[5px] border border-line hover:border-line-strong bg-surface p-2 text-left transition-colors flex flex-col bevel"
                >
                  <div className="aspect-square w-full rounded-[5px] overflow-hidden bg-sunken border border-line/60 mb-2">
                    <img src={s.url} alt={s.title} className="w-full h-full object-cover" />
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[12px] font-medium text-ink truncate">{s.title}</span>
                    <ArrowUpRight size={13} className="text-ink-3 group-hover:text-ink shrink-0" />
                  </div>
                  <span className="text-[10.5px] text-ink-3 truncate mt-0.5">{s.subtitle}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

      </div>
    </div>
  );
};
