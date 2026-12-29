import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, ScanSearch, X } from 'lucide-react';
import { detectObjectsInImage } from '../utils/objectDetection';
import type { CropRegion, DetectedObject } from '../types';

/**
 * CropDialog
 * ───────────
 * Prepares an image before vectorizing: subject auto-detection, interactive
 * crop, 90° rotation, flips and brightness/contrast.
 *
 * Rotation and flips are baked into an offscreen "work" canvas, which is both
 * the preview and the coordinate space of the crop box. Brightness/contrast
 * are previewed with a CSS filter and applied per-pixel on export using the
 * same formulas as CSS `brightness()` and `contrast()`, so preview == output.
 */

const ICON = { size: 16, strokeWidth: 1.75 } as const;
const MIN_SIZE = 16;
const STAGE_PAD = 24;
/** Detection runs on a downscaled copy above this size, results are scaled back. */
const DETECT_MAX = 1600;

type Aspect = 'free' | '1:1' | '4:3' | '16:9';
type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type DragMode = 'move' | Handle;

const ASPECTS: { id: Aspect; label: string; ratio: number | null }[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
];

const HANDLES: { id: Handle; cursor: string; x: number; y: number }[] = [
  { id: 'nw', cursor: 'nwse-resize', x: 0, y: 0 },
  { id: 'n', cursor: 'ns-resize', x: 0.5, y: 0 },
  { id: 'ne', cursor: 'nesw-resize', x: 1, y: 0 },
  { id: 'e', cursor: 'ew-resize', x: 1, y: 0.5 },
  { id: 'se', cursor: 'nwse-resize', x: 1, y: 1 },
  { id: 's', cursor: 'ns-resize', x: 0.5, y: 1 },
  { id: 'sw', cursor: 'nesw-resize', x: 0, y: 1 },
  { id: 'w', cursor: 'ew-resize', x: 0, y: 0.5 },
];

interface Detection {
  objects: DetectedObject[];
  tightestCrop: CropRegion;
  primaryCrop: CropRegion;
}

// ─── Pure helpers ───────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function fullRegion(w: number, h: number): CropRegion {
  return { x: 0, y: 0, width: w, height: h };
}

function roundRegion(r: CropRegion): CropRegion {
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

function sanitizeRegion(r: CropRegion, W: number, H: number): CropRegion {
  const minW = Math.min(MIN_SIZE, W);
  const minH = Math.min(MIN_SIZE, H);
  const x = clamp(r.x, 0, W - minW);
  const y = clamp(r.y, 0, H - minH);
  return {
    x,
    y,
    width: clamp(r.width, minW, W - x),
    height: clamp(r.height, minH, H - y),
  };
}

/** Largest box of the given ratio that fits inside `r`, centred on it. */
function fitAspect(r: CropRegion, ratio: number, W: number, H: number): CropRegion {
  let w = r.width;
  let h = r.height;
  if (w / h > ratio) w = h * ratio;
  else h = w / ratio;
  const minW = Math.max(MIN_SIZE, MIN_SIZE * ratio);
  if (w < minW) {
    w = Math.min(minW, W, H * ratio);
    h = w / ratio;
  }
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  return {
    x: clamp(cx - w / 2, 0, W - w),
    y: clamp(cy - h / 2, 0, H - h),
    width: w,
    height: h,
  };
}

function padRegion(r: CropRegion, pct: number, W: number, H: number): CropRegion {
  const p = Math.round(Math.max(r.width, r.height) * pct);
  const x = Math.max(0, r.x - p);
  const y = Math.max(0, r.y - p);
  return {
    x,
    y,
    width: Math.min(W, r.x + r.width + p) - x,
    height: Math.min(H, r.y + r.height + p) - y,
  };
}

function resizeRegion(
  s: CropRegion,
  handle: Handle,
  dx: number,
  dy: number,
  W: number,
  H: number,
  ratio: number | null,
): CropRegion {
  const l = s.x;
  const t = s.y;
  const r = s.x + s.width;
  const b = s.y + s.height;
  const hasW = handle.includes('w');
  const hasE = handle.includes('e');
  const hasN = handle.includes('n');
  const hasS = handle.includes('s');

  if (!ratio) {
    let nl = l;
    let nt = t;
    let nr = r;
    let nb = b;
    if (hasW) nl = clamp(l + dx, 0, r - MIN_SIZE);
    if (hasE) nr = clamp(r + dx, l + MIN_SIZE, W);
    if (hasN) nt = clamp(t + dy, 0, b - MIN_SIZE);
    if (hasS) nb = clamp(b + dy, t + MIN_SIZE, H);
    return { x: nl, y: nt, width: nr - nl, height: nb - nt };
  }

  const minW = Math.max(MIN_SIZE, MIN_SIZE * ratio);
  const hasX = hasW || hasE;
  const hasY = hasN || hasS;

  if (hasX && hasY) {
    const ax = hasW ? r : l;
    const ay = hasN ? b : t;
    const propW = hasW ? r - (l + dx) : r + dx - l;
    const propH = hasN ? b - (t + dy) : b + dy - t;
    const maxW = Math.min(hasW ? ax : W - ax, (hasN ? ay : H - ay) * ratio);
    const w = clamp(Math.max(propW, propH * ratio), Math.min(minW, maxW), maxW);
    const h = w / ratio;
    return { x: hasW ? ax - w : ax, y: hasN ? ay - h : ay, width: w, height: h };
  }

  if (hasX) {
    const ax = hasW ? r : l;
    const propW = hasW ? r - (l + dx) : r + dx - l;
    const maxW = Math.min(hasW ? ax : W - ax, H * ratio);
    const w = clamp(propW, Math.min(minW, maxW), maxW);
    const h = w / ratio;
    const cy = t + s.height / 2;
    return { x: hasW ? ax - w : ax, y: clamp(cy - h / 2, 0, H - h), width: w, height: h };
  }

  const ay = hasN ? b : t;
  const propH = hasN ? b - (t + dy) : b + dy - t;
  const maxH = Math.min(hasN ? ay : H - ay, W / ratio);
  const h = clamp(propH, Math.min(minW / ratio, maxH), maxH);
  const w = h * ratio;
  const cx = l + s.width / 2;
  return { x: clamp(cx - w / 2, 0, W - w), y: hasN ? ay - h : ay, width: w, height: h };
}

function imageToCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth || img.width;
  c.height = img.naturalHeight || img.height;
  c.getContext('2d')?.drawImage(img, 0, 0);
  return c;
}

function rotateCanvas(src: HTMLCanvasElement, dir: 1 | -1): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.height;
  c.height = src.width;
  const ctx = c.getContext('2d');
  if (!ctx) return src;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((dir * Math.PI) / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

function flipCanvas(src: HTMLCanvasElement, axis: 'h' | 'v'): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d');
  if (!ctx) return src;
  if (axis === 'h') {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(0, c.height);
    ctx.scale(1, -1);
  }
  ctx.drawImage(src, 0, 0);
  return c;
}

function runDetection(src: HTMLCanvasElement): Detection {
  const W = src.width;
  const H = src.height;
  const s = Math.min(1, DETECT_MAX / Math.max(W, H));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(W * s));
  c.height = Math.max(1, Math.round(H * s));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { objects: [], tightestCrop: fullRegion(W, H), primaryCrop: fullRegion(W, H) };
  ctx.drawImage(src, 0, 0, c.width, c.height);

  const res = detectObjectsInImage(c, { paddingPercent: 0.05, minAreaPercent: 0.005 });
  const k = 1 / s;
  const scale = (r: CropRegion): CropRegion =>
    sanitizeRegion(
      roundRegion({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k }),
      W,
      H,
    );
  return {
    objects: res.objects.map((o) => ({
      ...o,
      ...scale(o),
      area: Math.round(o.area * k * k),
    })),
    tightestCrop: scale(res.tightestCrop),
    primaryCrop: scale(res.primaryCrop),
  };
}

/** Crop the work canvas and bake brightness/contrast (CSS filter semantics). */
function exportCanvas(
  src: HTMLCanvasElement,
  crop: CropRegion,
  brightness: number,
  contrast: number,
): string {
  const r = roundRegion(sanitizeRegion(crop, src.width, src.height));
  const c = document.createElement('canvas');
  c.width = r.width;
  c.height = r.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return src.toDataURL('image/png');
  ctx.drawImage(src, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);

  if (brightness !== 0 || contrast !== 0) {
    const bf = 1 + brightness / 100;
    const cf = 1 + contrast / 100;
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) lut[i] = Math.round((i * bf - 128) * cf + 128);
    const img = ctx.getImageData(0, 0, r.width, r.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lut[d[i]];
      d[i + 1] = lut[d[i + 1]];
      d[i + 2] = lut[d[i + 2]];
    }
    ctx.putImageData(img, 0, 0);
  }
  return c.toDataURL('image/png');
}

// ─── Component ──────────────────────────────────────────────────

export function CropDialog(props: {
  open: boolean;
  src: string | null;
  onCancel: () => void;
  onConfirm: (dataUrl: string) => void;
}): JSX.Element | null {
  const { open, src, onCancel, onConfirm } = props;

  const [work, setWork] = useState<HTMLCanvasElement | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [crop, setCrop] = useState<CropRegion>({ x: 0, y: 0, width: 0, height: 0 });
  const [detection, setDetection] = useState<Detection | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [aspect, setAspect] = useState<Aspect>('free');
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [stage, setStage] = useState({ w: 0, h: 0 });

  const stageRef = useRef<HTMLDivElement>(null);
  const displayRef = useRef<HTMLCanvasElement>(null);
  const detectToken = useRef(0);
  const drag = useRef<{
    mode: DragMode;
    px: number;
    py: number;
    start: CropRegion;
    id: number;
  } | null>(null);

  const W = work?.width ?? 0;
  const H = work?.height ?? 0;
  const ratio = ASPECTS.find((a) => a.id === aspect)?.ratio ?? null;

  /** Detect on `canvas` and initialise the crop to the primary subject. */
  const detect = useCallback((canvas: HTMLCanvasElement, currentRatio: number | null) => {
    const token = ++detectToken.current;
    setDetecting(true);
    // Yield a frame so the "Detecting…" state paints before the blocking scan.
    window.setTimeout(() => {
      if (token !== detectToken.current) return;
      let res: Detection;
      try {
        res = runDetection(canvas);
      } catch {
        res = {
          objects: [],
          tightestCrop: fullRegion(canvas.width, canvas.height),
          primaryCrop: fullRegion(canvas.width, canvas.height),
        };
      }
      if (token !== detectToken.current) return;
      setDetection(res);
      const primary = res.objects.find((o) => o.isPrimary);
      setSelected(res.objects.length > 1 ? (primary?.id ?? null) : null);
      const base = res.primaryCrop;
      setCrop(
        currentRatio ? fitAspect(base, currentRatio, canvas.width, canvas.height) : base,
      );
      setDetecting(false);
    }, 30);
  }, []);

  // Load the source image whenever the dialog opens with a new src.
  useEffect(() => {
    if (!open || !src) return;
    let cancelled = false;
    setWork(null);
    setDetection(null);
    setSelected(null);
    setLoadError(false);
    setAspect('free');
    setBrightness(0);
    setContrast(0);

    const img = new Image();
    if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      const canvas = imageToCanvas(img);
      setWork(canvas);
      setCrop(fullRegion(canvas.width, canvas.height));
      detect(canvas, null);
    };
    img.onerror = () => {
      if (!cancelled) setLoadError(true);
    };
    img.src = src;
    return () => {
      cancelled = true;
      detectToken.current++;
    };
  }, [open, src, detect]);

  // Paint the work canvas into the visible canvas.
  useLayoutEffect(() => {
    const el = displayRef.current;
    if (!el || !work) return;
    el.width = work.width;
    el.height = work.height;
    el.getContext('2d')?.drawImage(work, 0, 0);
  }, [work]);

  // Observe the stage size.
  useLayoutEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    if (!el) return;
    const update = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  // Image → screen mapping.
  const view = useMemo(() => {
    if (!W || !H || !stage.w || !stage.h) return null;
    const pad = stage.w < 480 ? 16 : STAGE_PAD;
    const s = Math.min((stage.w - pad * 2) / W, (stage.h - pad * 2) / H, 8);
    if (s <= 0) return null;
    const w = W * s;
    const h = H * s;
    return { s, left: (stage.w - w) / 2, top: (stage.h - h) / 2, w, h };
  }, [W, H, stage.w, stage.h]);

  // ─── Actions ───

  const applyTransform = useCallback(
    (fn: (c: HTMLCanvasElement) => HTMLCanvasElement) => {
      if (!work) return;
      const next = fn(work);
      setWork(next);
      setDetection(null);
      setSelected(null);
      setCrop(
        ratio
          ? fitAspect(fullRegion(next.width, next.height), ratio, next.width, next.height)
          : fullRegion(next.width, next.height),
      );
      detect(next, ratio);
    },
    [work, ratio, detect],
  );

  const chooseAspect = (id: Aspect) => {
    setAspect(id);
    const r = ASPECTS.find((a) => a.id === id)?.ratio ?? null;
    if (r && W && H) setCrop((c) => fitAspect(c, r, W, H));
  };

  const selectRegion = (id: string, region: CropRegion) => {
    setSelected(id);
    setAspect('free');
    setCrop(region);
  };

  const confirm = useCallback(() => {
    if (!work) return;
    onConfirm(exportCanvas(work, crop, brightness, contrast));
  }, [work, crop, brightness, contrast, onConfirm]);

  const useFull = useCallback(() => {
    if (!work) return;
    onConfirm(exportCanvas(work, fullRegion(work.width, work.height), brightness, contrast));
  }, [work, brightness, contrast, onConfirm]);

  // Keyboard: Escape cancels, Enter continues.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter' && !e.repeat) {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        confirm();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel, confirm]);

  // ─── Pointer interaction ───

  const onPointerDown = (mode: DragMode) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !view) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, px: e.clientX, py: e.clientY, start: crop, id: e.pointerId };
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !view) return;
    const dx = (e.clientX - d.px) / view.s;
    const dy = (e.clientY - d.py) / view.s;
    if (d.mode === 'move') {
      setCrop({
        ...d.start,
        x: clamp(d.start.x + dx, 0, W - d.start.width),
        y: clamp(d.start.y + dy, 0, H - d.start.height),
      });
    } else {
      setCrop(resizeRegion(d.start, d.mode, dx, dy, W, H, ratio));
    }
    setSelected(null);
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    setCrop((c) => roundRegion(c));
  };

  if (!open) return null;

  const objects = detection?.objects ?? [];
  const box = view
    ? {
        left: view.left + crop.x * view.s,
        top: view.top + crop.y * view.s,
        width: crop.width * view.s,
        height: crop.height * view.s,
      }
    : null;
  const filter =
    brightness !== 0 || contrast !== 0
      ? `brightness(${1 + brightness / 100}) contrast(${1 + contrast / 100})`
      : undefined;
  const cw = Math.round(crop.width);
  const ch = Math.round(crop.height);

  let detectStatus = '';
  if (detecting) detectStatus = 'Detecting…';
  else if (detection) {
    detectStatus =
      objects.length === 0
        ? 'No subject found'
        : objects.length === 1
          ? '1 subject found'
          : `${objects.length} subjects found`;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/45 sm:items-center sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="crop-dialog-title"
        className="fade-in flex h-full w-full flex-col overflow-hidden bg-surface text-[13px] text-ink sm:h-[min(760px,calc(100vh-48px))] sm:max-w-[1080px] sm:rounded-[6px] sm:border sm:border-line sm:shadow-[0_20px_60px_-20px_rgba(0,0,0,0.35)]"
      >
        {/* Header */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-4 pr-2">
          <h2 id="crop-dialog-title" className="text-[15px] font-semibold">
            Prepare image
          </h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close">
            <X {...ICON} />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Stage */}
          <div
            ref={stageRef}
            className="dot-grid relative min-h-[260px] flex-1 select-none overflow-hidden bg-stage"
          >
            {!work && (
              <div className="absolute inset-0 flex items-center justify-center text-ink-3">
                {loadError ? 'The image could not be loaded.' : 'Loading…'}
              </div>
            )}

            {work && view && (
              <canvas
                ref={displayRef}
                className="checker absolute"
                style={{
                  left: view.left,
                  top: view.top,
                  width: view.w,
                  height: view.h,
                  filter,
                  imageRendering: view.s > 2 ? 'pixelated' : 'auto',
                }}
              />
            )}

            {work && view && box && (
              <>
                {/* Mask outside the crop */}
                <div
                  className="pointer-events-none absolute bg-black/50"
                  style={{ left: view.left, top: view.top, width: view.w, height: box.top - view.top }}
                />
                <div
                  className="pointer-events-none absolute bg-black/50"
                  style={{
                    left: view.left,
                    top: box.top + box.height,
                    width: view.w,
                    height: view.top + view.h - (box.top + box.height),
                  }}
                />
                <div
                  className="pointer-events-none absolute bg-black/50"
                  style={{ left: view.left, top: box.top, width: box.left - view.left, height: box.height }}
                />
                <div
                  className="pointer-events-none absolute bg-black/50"
                  style={{
                    left: box.left + box.width,
                    top: box.top,
                    width: view.left + view.w - (box.left + box.width),
                    height: box.height,
                  }}
                />

                {/* Crop box */}
                <div
                  className="absolute cursor-move border border-white shadow-[0_0_0_1px_rgba(0,0,0,0.35)]"
                  style={{ ...box, touchAction: 'none' }}
                  onPointerDown={onPointerDown('move')}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerUp}
                >
                  {dragging && (
                    <div className="pointer-events-none absolute inset-0">
                      <div className="absolute inset-y-0 left-1/3 w-px bg-white/50" />
                      <div className="absolute inset-y-0 left-2/3 w-px bg-white/50" />
                      <div className="absolute inset-x-0 top-1/3 h-px bg-white/50" />
                      <div className="absolute inset-x-0 top-2/3 h-px bg-white/50" />
                    </div>
                  )}

                  {HANDLES.map((h) => (
                    <div
                      key={h.id}
                      className="absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                      style={{
                        left: `${h.x * 100}%`,
                        top: `${h.y * 100}%`,
                        cursor: h.cursor,
                        touchAction: 'none',
                      }}
                      onPointerDown={onPointerDown(h.id)}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      onPointerCancel={onPointerUp}
                    >
                      <span className="block h-[9px] w-[9px] rounded-[2px] border border-black/40 bg-white" />
                    </div>
                  ))}

                  {/* Size readout */}
                  <div
                    className="pointer-events-none absolute left-0 whitespace-nowrap rounded-[4px] bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white"
                    style={box.top - view.top > 24 ? { bottom: '100%', marginBottom: 6 } : { top: 6, left: 6 }}
                  >
                    {cw} × {ch}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Controls */}
          <div className="scroll-thin max-h-[42vh] shrink-0 space-y-5 overflow-y-auto border-t border-line p-4 md:max-h-none md:w-[260px] md:border-l md:border-t-0">
            {/* Subject */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="label">Subject</span>
                <span className="text-[12px] text-ink-3">{detectStatus}</span>
              </div>
              <button
                type="button"
                className="btn btn-outline w-full"
                disabled={!work || detecting}
                onClick={() => work && detect(work, ratio)}
              >
                <ScanSearch {...ICON} />
                Auto-detect
              </button>
              {objects.length > 1 && detection && (
                <div className="space-y-0.5 pt-1" role="listbox" aria-label="Detected subjects">
                  <SubjectRow
                    label="All subjects"
                    region={detection.tightestCrop}
                    active={selected === '__all'}
                    onClick={() => selectRegion('__all', detection.tightestCrop)}
                  />
                  {objects.map((o, i) => (
                    <SubjectRow
                      key={o.id}
                      label={`Subject ${i + 1}`}
                      region={o}
                      active={selected === o.id}
                      onClick={() => selectRegion(o.id, padRegion(o, 0.05, W, H))}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Crop */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="label">Crop</span>
                <span className="font-mono text-[12px] text-ink-2">
                  {work ? `${cw} × ${ch}` : '—'}
                </span>
              </div>
              <div className="seg w-full" role="group" aria-label="Aspect ratio">
                {ASPECTS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    data-active={aspect === a.id}
                    aria-pressed={aspect === a.id}
                    onClick={() => chooseAspect(a.id)}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-ghost h-7 w-full justify-start px-2"
                disabled={!work}
                onClick={() => {
                  setSelected(null);
                  setCrop(
                    ratio ? fitAspect(fullRegion(W, H), ratio, W, H) : fullRegion(W, H),
                  );
                }}
              >
                Reset crop
              </button>
            </section>

            {/* Transform */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="label">Transform</span>
                <span className="font-mono text-[12px] text-ink-3">{work ? `${W} × ${H}` : ''}</span>
              </div>
              <div className="flex gap-1">
                <button
                  type="button"
                  className="icon-btn"
                  title="Rotate left"
                  aria-label="Rotate left"
                  disabled={!work}
                  onClick={() => applyTransform((c) => rotateCanvas(c, -1))}
                >
                  <RotateCcw {...ICON} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Rotate right"
                  aria-label="Rotate right"
                  disabled={!work}
                  onClick={() => applyTransform((c) => rotateCanvas(c, 1))}
                >
                  <RotateCw {...ICON} />
                </button>
                <div className="mx-1 w-px self-stretch bg-line" />
                <button
                  type="button"
                  className="icon-btn"
                  title="Flip horizontal"
                  aria-label="Flip horizontal"
                  disabled={!work}
                  onClick={() => applyTransform((c) => flipCanvas(c, 'h'))}
                >
                  <FlipHorizontal2 {...ICON} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Flip vertical"
                  aria-label="Flip vertical"
                  disabled={!work}
                  onClick={() => applyTransform((c) => flipCanvas(c, 'v'))}
                >
                  <FlipVertical2 {...ICON} />
                </button>
              </div>
            </section>

            {/* Adjust */}
            <section className="space-y-3">
              <span className="label">Adjust</span>
              <Slider label="Brightness" value={brightness} onChange={setBrightness} />
              <Slider label="Contrast" value={contrast} onChange={setContrast} />
            </section>
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-4 py-3">
          <button type="button" className="btn btn-ghost -ml-2" disabled={!work} onClick={useFull}>
            Use full image
          </button>
          <div className="flex gap-2">
            <button type="button" className="btn btn-outline" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={!work} onClick={confirm}>
              Continue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Small pieces ───────────────────────────────────────────────

function SubjectRow(props: {
  label: string;
  region: CropRegion;
  active: boolean;
  onClick: () => void;
}) {
  const { label, region, active, onClick } = props;
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      onClick={onClick}
      className={`flex h-8 w-full items-center justify-between rounded-[4px] px-2 text-left transition-colors ${
        active ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink'
      }`}
    >
      <span className="flex items-center gap-2">
        <span
          className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-ink' : 'bg-line-strong'}`}
          aria-hidden="true"
        />
        {label}
      </span>
      <span className="font-mono text-[11.5px] text-ink-3">
        {Math.round(region.width)}×{Math.round(region.height)}
      </span>
    </button>
  );
}

function Slider(props: { label: string; value: number; onChange: (v: number) => void }) {
  const { label, value, onChange } = props;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-ink-2">{label}</span>
        <button
          type="button"
          className="font-mono text-[12px] text-ink-3 hover:text-ink"
          title="Reset"
          onClick={() => onChange(0)}
        >
          {value > 0 ? `+${value}` : value}
        </button>
      </div>
      <input
        type="range"
        className="range"
        min={-50}
        max={50}
        step={1}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(0)}
        style={{ '--fill': `${value + 50}%` } as React.CSSProperties}
      />
    </div>
  );
}
