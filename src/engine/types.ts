// Shared types for the VectorCraft engine (used by both the worker and the UI).

export type RGB = { r: number; g: number; b: number };
export type Pt = { x: number; y: number };

/** `trace` = faithful tracer, `logo` = sign detection + vectorize + logo perfection. */
export type Mode = 'trace' | 'logo';

export type QualityPresetId = 'logo' | 'illustration';
export type TopologyMode = 'stacked' | 'cutout';

export type LineMode = 'auto' | 'fill' | 'stroke';
export type SymmetryMode = 'auto' | 'off' | 'vertical' | 'horizontal' | 'both';

export interface EngineSettings {
  mode: Mode;
  /** High-level quality preset identifier. */
  preset?: QualityPresetId;
  /** Strictly Black & White logo output (default true in Logo mode; can be turned off in editor). */
  monochrome: boolean;
  /** Invert black & white polarity in monochrome mode (white mark on black vs black mark on white). */
  invertMono: boolean;
  /** Automatically detect & isolate the hand-drawn sign/logo from background clutter & paper (default true). */
  autoIsolateSign: boolean;
  /** Post-vectorization logo perfection pass: stroke weight normalization, tangent alignment & fairing (default true). */
  perfectLogo: boolean;
  /** Number of foreground colours when monochrome is off. 0 = automatic. */
  colors: number;
  /** 0..100 — higher keeps smaller details (lower speckle filter). */
  detail: number;
  /** 0..100 — higher = fewer nodes, smoother curves. */
  smoothness: number;
  /** 0..100 — higher = more corners preserved (sharper). */
  corners: number;
  /** 0..100 — logo mode: how aggressively shapes snap to circles / lines / polygons. */
  geometry: number;
  symmetry: SymmetryMode;
  lineMode: LineMode;
  removeBackground: boolean;
  /** Flatten uneven lighting / paper shadows before sign extraction. */
  flattenLighting: boolean;
  /** 0..100 — edge-preserving bilateral denoise strength (suppresses JPEG ringing & grain). */
  denoise?: number;
  /** Multi-colour layer topology: `stacked` eliminates hairline gaps; `cutout` emits non-overlapping paths. */
  topology?: TopologyMode;
}

export const DEFAULT_LOGO_SETTINGS: EngineSettings = {
  mode: 'logo',
  preset: 'logo',
  monochrome: true,
  invertMono: false,
  autoIsolateSign: true,
  perfectLogo: true,
  colors: 0,
  detail: 60,
  smoothness: 64,
  corners: 58,
  geometry: 74,
  symmetry: 'auto',
  lineMode: 'fill',
  removeBackground: true,
  flattenLighting: true,
  denoise: 25,
  topology: 'stacked'
};

export const DEFAULT_ILLUSTRATION_SETTINGS: EngineSettings = {
  mode: 'trace',
  preset: 'illustration',
  monochrome: false,
  invertMono: false,
  autoIsolateSign: false,
  perfectLogo: false,
  colors: 0,
  detail: 76,
  smoothness: 46,
  corners: 66,
  geometry: 0,
  symmetry: 'off',
  lineMode: 'fill',
  removeBackground: true,
  flattenLighting: false,
  denoise: 25,
  topology: 'stacked'
};

export const DEFAULT_TRACE_SETTINGS: EngineSettings = { ...DEFAULT_ILLUSTRATION_SETTINGS };

export interface QualityPreset {
  id: QualityPresetId;
  name: string;
  description: string;
  settings: EngineSettings;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  {
    id: 'logo',
    name: 'Logo / Line Art',
    description: 'B&W sub-pixel coverage trace, sharp corner recovery & primitive snapping',
    settings: DEFAULT_LOGO_SETTINGS
  },
  {
    id: 'illustration',
    name: 'Illustration',
    description: 'Adaptive OKLab colours, crisp outline preservation, halo cleanup & gap-free stacked splines',
    settings: DEFAULT_ILLUSTRATION_SETTINGS
  }
];

// ─── Geometry ────────────────────────────────────────────────────

export type Seg =
  | { t: 'L'; p: Pt }
  | { t: 'C'; c1: Pt; c2: Pt; p: Pt }
  | { t: 'A'; r: number; large: 0 | 1; sweep: 0 | 1; p: Pt };

export type Primitive =
  | { type: 'circle'; cx: number; cy: number; r: number }
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rot: number }
  | { type: 'polygon'; pts: Pt[] };

export interface Contour {
  closed: boolean;
  start: Pt;
  segs: Seg[];
  /** Set when the contour was replaced by a perfect primitive. */
  prim?: Primitive;
  /** Clockwise orientation flag (outer boundary vs hole). */
  hole?: boolean;
}

export interface Layer {
  id: string;
  color: RGB;
  /** Pixel area covered by this colour (for ordering / stats). */
  area: number;
  /** Filled regions (evenodd). */
  fills: Contour[];
  /** Centre-line strokes (for line drawings). */
  strokes: Contour[];
  strokeWidth: number;
}

export type ArtworkKind =
  | 'line-drawing'
  | 'solid-mark'
  | 'geometric'
  | 'lettering'
  | 'badge'
  | 'multicolor'
  | 'photo';

export interface Analysis {
  kind: ArtworkKind;
  label: string;
  notes: string[];
  symmetry: 'none' | 'vertical' | 'horizontal' | 'both';
  components: number;
  colorCount: number;
  isolatedSign: boolean;
  perfected: boolean;
  primitives: { circles: number; ellipses: number; polygons: number; curves: number; strokes: number };
}

export interface LogoDoc {
  width: number;
  height: number;
  /** Bounding box of all foreground content. */
  bbox: { x: number; y: number; w: number; h: number };
  background: RGB | null;
  layers: Layer[];
  analysis: Analysis;
  mode: Mode;
  monochrome: boolean;
  timeMs: number;
}

// ─── Rendering / styling (applied on the main thread, instant) ───

export type LogoStyle = 'flat' | 'gradient' | 'outline' | 'silhouette' | 'emblem';

export interface RenderOptions {
  style: LogoStyle;
  /** Hex colour per layer id. Missing entries fall back to the traced colour. */
  colors: Record<string, string>;
  /** Strictly black & white rendering override (black mark + white background or inverted). */
  monochrome: boolean;
  /** Swap black & white in monochrome mode (white mark on black vs black mark on white). */
  invertMono: boolean;
  /** Show solid paper/ink card backdrop behind the logo (white or black) vs transparent. */
  solidBackdrop: boolean;
  /** Multiplier on detected stroke width (stroke & outline styles). */
  strokeScale: number;
  /** 0..100 — rounding of polygon corners. */
  cornerRounding: number;
  /** Fill behind the artwork, or null for transparent. */
  background: string | null;
  /** Crop the viewBox to the artwork with this much padding (fraction of size). Null = full frame. */
  padding: number | null;
  /** Emblem style: badge colour + shape. */
  emblemColor?: string;
  emblemShape?: 'circle' | 'rounded' | 'shield';
}

// ─── Worker protocol ─────────────────────────────────────────────

export interface WorkerRequest {
  type: 'vectorize';
  id: number;
  width: number;
  height: number;
  data: ArrayBuffer;
  settings: EngineSettings;
}

export type WorkerResponse =
  | { type: 'progress'; id: number; stage: string; pct: number }
  | { type: 'done'; id: number; doc: LogoDoc }
  | { type: 'error'; id: number; message: string };
