export type TracingPreset = 
  | 'line-art'
  | 'detailed'
  | 'multi-color'
  | 'silhouette'
  | 'custom';

export interface TracingOptions {
  preset: TracingPreset;
  numberOfColors: number;       // 2 to 16 color layers
  ltres: number;                // Detail threshold (straight lines)
  qtres: number;                // Curve / quadratic error threshold
  pathomit: number;             // Speckle noise reduction (paths smaller than N px)
  rightangleenhance: boolean;   // Corner smoothing / right-angle preservation
  strokewidth: number;          // Stroke outline width
  linefilter: boolean;          // Path simplification filter
  roundcoords: number;          // Coordinate precision rounding (1-3)
  blurradius: number;           // Preprocessing blur (0-5)
  blurdelta: number;            // Blur threshold
  colorsampling: number;        // 0: disabled, 1: random, 2: deterministic
  colorquantcycles: number;     // Cycles for quantization
}

export interface PreprocessFilters {
  autoEnhance: boolean;
  contrast: number;             // -100 to 100
  brightness: number;           // -100 to 100
  sharpness: number;            // 0 to 100
  removeBackground: boolean;
  bgThreshold: number;          // 0 to 100
  bgMode: 'white-paper' | 'dark-bg' | 'corner-auto';
  binarize: boolean;
  binarizeThreshold: number;    // 0 to 255
  invert: boolean;
}

export interface VectorColor {
  id: string;
  hex: string;
  r: number;
  g: number;
  b: number;
  a: number;
  originalHex: string;
  percentage: number;
  count: number;
  isLocked?: boolean;
}

export interface VectorStats {
  pathCount: number;
  nodeCount: number;
  colorCount: number;
  fileSizeKB: number;
  originalSizeKB: number;
  traceTimeMs: number;
}

export type ViewMode = 'split' | 'side-by-side' | 'vector' | 'original' | 'wireframe';
export type CanvasBg = 'checkerboard-dark' | 'checkerboard-light' | 'dark' | 'light' | 'transparent';

export interface SampleImage {
  id: string;
  name: string;
  category: string;
  description: string;
  url: string;
}

export interface DetectedObject {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  area: number;
  centrality?: number;
  label: string;
  isPrimary: boolean;
}

export interface CropRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PreCropAdjustSettings {
  crop: CropRegion;
  rotation: number;     // 0, 90, 180, 270 or fine degrees
  flipH: boolean;
  flipV: boolean;
  brightness: number;   // -50 to 50
  contrast: number;     // -50 to 50
}
