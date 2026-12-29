# VectorCraft — Precision Interactive Image Vectorizer & Color Studio

VectorCraft is a modern, high-performance, local-first web application designed for interactive image auto-perfecting, SVG vectorization, and real-time color editing. It offloads all mathematical vector path generation to dedicated browser Web Workers, ensuring 60 FPS smooth UI performance and 100% privacy with zero cloud uploads.

---

## Key Features

### 1. Brand Identity & Aesthetic
- **Minimalist Geometric Icon**: Custom SVG combining a camera lens aperture seamlessly morphing into vector path nodes with tangent handles.
- **Glassmorphism Design**: High-contrast typography, frosted glass panels, subtle drop shadows, and glowing progress indicators.
- **Theme Switcher**: Smooth toggle between obsidian Dark Mode and crisp clean Light Mode.

### 2. Dual Input Engine
- **Live Camera Capture**: Real-time camera scanner with framing grid overlay, scanner reticle brackets, rule-of-thirds guide, front/rear camera flip, aspect ratio framing (1:1, 4:3, 16:9), and countdown snapshot timer.
- **Drag & Drop Upload**: High-speed dropzone supporting PNG, JPG, WEBP, and SVG inputs, plus clipboard paste (`Cmd+V`).
- **Curated Samples**: 5 built-in artworks for instant 1-click testing (Falcon Crest, Artisan Coffee Badge, Cyberpunk Skull, Botanical Ink Sketch on Paper, VectorCraft Emblem).

### 3. Auto-Perfecting Pipeline
- **1-Click Auto-Perfect**: Automatically assesses dynamic range, boosts contrast, and keys out paper background.
- **Background Cleaner**: Isolates foreground artwork from paper/white backgrounds, dark backgrounds, or auto-detected corner tones with adjustable tolerance.
- **Edge Sharpener**: 3x3 unsharp convolution kernel for crisp line detection.
- **Logo Binarization**: Pure black-and-white thresholding with Otsu's optimal threshold algorithm.
- **Tone Adjustments**: Manual contrast booster, brightness offset, and color inversion.

### 4. Interactive Vector Canvas & Comparison View
- **Split Slider**: Draggable interactive wipe between original raster and crisp scalable vector paths.
- **Side-by-Side Dual View**: Direct parallel comparison of source vs vector.
- **Wireframe / Node Inspect Mode**: Renders transparent vector fills with neon path outlines and interactive anchor node diamonds.
- **Pan & Zoom**: Mouse wheel zoom, click-and-drag pan, 100% fit reset.
- **Canvas Backdrops**: Dark checkerboard, light checkerboard, solid dark, and solid white.

### 5. Dynamic Color Palette Swap & Generator
- **Visual Distribution Bar**: Proportional color bar reflecting path layer weights.
- **Instant Live Swapping**: Hex color picker updates vector fills/strokes in <5ms without re-tracing paths.
- **Color Locking**: Lock specific swatches from theme changes.
- **Quick Palette Themes**: Cyberpunk, Modern Brand, Monochrome, Pastel Dream, Retro Sunset, Forest Minimal, Duotone Neon, Imperial Gold.
- **Palette Operations**: Invert palette, Randomize/Shuffle, Reset to original.

### 6. Export Suite
- **Download SVG**: Scalable vector with responsive `viewBox`.
- **Download HD PNG**: 2x HD Transparent, 4x Ultra HD Print, or 1x Standard.
- **Copy Raw SVG Code**: 1-click clipboard copy with celebratory confetti.
- **Vector Metrics**: Real-time path count, anchor node count, active color count, file size, and trace time.

---

## Tech Stack
- **Framework**: React 19 + TypeScript
- **Styling**: Tailwind CSS v4 + Custom Glassmorphism
- **Vector Engine**: ImageTracerJS running in a dedicated Web Worker
- **Icons**: Lucide React
- **Micro-Interactions**: Canvas Confetti
- **Build Tool**: Vite 8

---

## Local Development

```bash
# Install dependencies
npm install

# Start local development server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview
```
