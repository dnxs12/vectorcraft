import type { PreprocessFilters, PreCropAdjustSettings, CropRegion } from '../types';

/**
 * Calculates Otsu's optimal threshold for a grayscale histogram.
 * Minimizes intra-class variance to find the mathematical optimal threshold.
 */
export function calculateOtsuThreshold(imageData: ImageData): number {
  const data = imageData.data;
  const histogram = new Array(256).fill(0);
  let totalPixels = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 20) continue; // ignore transparent pixels in histogram
    const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    histogram[gray]++;
    totalPixels++;
  }

  if (totalPixels === 0) return 128;

  let sum = 0;
  for (let i = 0; i < 256; i++) {
    sum += i * histogram[i];
  }

  let sumB = 0;
  let wB = 0;
  let wF = 0;
  let maxVariance = 0;
  let threshold = 128;

  for (let t = 0; t < 256; t++) {
    wB += histogram[t];
    if (wB === 0) continue;
    wF = totalPixels - wB;
    if (wF === 0) break;

    sumB += t * histogram[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;

    const betweenVariance = wB * wF * Math.pow(mB - mF, 2);
    if (betweenVariance > maxVariance) {
      maxVariance = betweenVariance;
      threshold = t;
    }
  }

  return threshold;
}

/**
 * Samples the 4 corners of an image to detect the dominant background color
 */
export function detectBackgroundColor(imageData: ImageData): { r: number; g: number; b: number } {
  const { width, height, data } = imageData;
  const sampleRadius = Math.max(2, Math.min(10, Math.floor(Math.min(width, height) / 20)));
  
  let totalR = 0, totalG = 0, totalB = 0, count = 0;

  const samplePoints = [
    { x: sampleRadius, y: sampleRadius },                         // Top-Left
    { x: width - sampleRadius - 1, y: sampleRadius },              // Top-Right
    { x: sampleRadius, y: height - sampleRadius - 1 },             // Bottom-Left
    { x: width - sampleRadius - 1, y: height - sampleRadius - 1 }  // Bottom-Right
  ];

  for (const pt of samplePoints) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const px = Math.max(0, Math.min(width - 1, pt.x + dx));
        const py = Math.max(0, Math.min(height - 1, pt.y + dy));
        const idx = (py * width + px) * 4;
        totalR += data[idx];
        totalG += data[idx + 1];
        totalB += data[idx + 2];
        count++;
      }
    }
  }

  return {
    r: Math.round(totalR / count),
    g: Math.round(totalG / count),
    b: Math.round(totalB / count)
  };
}

/**
 * Scans an image/canvas to detect the paper boundary and the actual drawing/sketch subject bounds,
 * automatically rejecting dark desk clutter, table borders, and camera shadows so only the drawing area is processed.
 */
export function detectPaperAndDrawingCrop(canvas: HTMLCanvasElement): CropRegion {
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { x: 0, y: 0, width, height };
  }

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  const getLum = (x: number, y: number): number => {
    const idx = (y * width + x) * 4;
    return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  };

  // 1. Detect desk clutter & camera view borders
  const sampleRadius = Math.max(2, Math.min(10, Math.floor(Math.min(width, height) / 30)));
  const cornerCoords = [
    [sampleRadius, sampleRadius],
    [width - 1 - sampleRadius, sampleRadius],
    [sampleRadius, height - 1 - sampleRadius],
    [width - 1 - sampleRadius, height - 1 - sampleRadius]
  ];
  let cornerLumSum = 0;
  for (const [cx, cy] of cornerCoords) {
    cornerLumSum += getLum(cx, cy);
  }
  const avgCornerLum = cornerLumSum / 4;

  // Center sample
  let centerLumSum = 0;
  let centerCount = 0;
  const cRadius = Math.floor(Math.min(width, height) * 0.15);
  const midX = Math.floor(width / 2);
  const midY = Math.floor(height / 2);
  for (let dy = -cRadius; dy <= cRadius; dy += 4) {
    for (let dx = -cRadius; dx <= cRadius; dx += 4) {
      centerLumSum += getLum(midX + dx, midY + dy);
      centerCount++;
    }
  }
  const avgCenterLum = centerCount > 0 ? centerLumSum / centerCount : 128;

  // If corners are significantly darker than the paper in the center, we have desk clutter or dark camera borders
  const hasDarkDeskBorder = avgCornerLum < 140 && (avgCenterLum - avgCornerLum) > 30;

  let paperX1 = 0;
  let paperY1 = 0;
  let paperX2 = width - 1;
  let paperY2 = height - 1;

  if (hasDarkDeskBorder) {
    const threshold = avgCornerLum + (avgCenterLum - avgCornerLum) * 0.40;
    const scanStep = 2;

    // Scan from Left
    for (let x = 0; x < width * 0.45; x += scanStep) {
      let colLum = 0, cnt = 0;
      for (let y = Math.floor(height * 0.25); y < height * 0.75; y += 4) {
        colLum += getLum(x, y); cnt++;
      }
      if (cnt > 0 && colLum / cnt > threshold) {
        paperX1 = x;
        break;
      }
    }

    // Scan from Right
    for (let x = width - 1; x > width * 0.55; x -= scanStep) {
      let colLum = 0, cnt = 0;
      for (let y = Math.floor(height * 0.25); y < height * 0.75; y += 4) {
        colLum += getLum(x, y); cnt++;
      }
      if (cnt > 0 && colLum / cnt > threshold) {
        paperX2 = x;
        break;
      }
    }

    // Scan from Top
    for (let y = 0; y < height * 0.45; y += scanStep) {
      let rowLum = 0, cnt = 0;
      for (let x = Math.floor(width * 0.25); x < width * 0.75; x += 4) {
        rowLum += getLum(x, y); cnt++;
      }
      if (cnt > 0 && rowLum / cnt > threshold) {
        paperY1 = y;
        break;
      }
    }

    // Scan from Bottom
    for (let y = height - 1; y > height * 0.55; y -= scanStep) {
      let rowLum = 0, cnt = 0;
      for (let x = Math.floor(width * 0.25); x < width * 0.75; x += 4) {
        rowLum += getLum(x, y); cnt++;
      }
      if (cnt > 0 && rowLum / cnt > threshold) {
        paperY2 = y;
        break;
      }
    }
  }

  // 2. Edge-detection pass (Sobel operator) inside the safe paper bounds
  const paperW = paperX2 - paperX1;
  const paperH = paperY2 - paperY1;
  const insetX = hasDarkDeskBorder ? Math.max(10, Math.round(paperW * 0.04)) : 2;
  const insetY = hasDarkDeskBorder ? Math.max(10, Math.round(paperH * 0.04)) : 2;

  const startX = Math.min(width - 4, paperX1 + insetX);
  const endX = Math.max(startX + 4, paperX2 - insetX);
  const startY = Math.min(height - 4, paperY1 + insetY);
  const endY = Math.max(startY + 4, paperY2 - insetY);

  const xHist = new Uint16Array(width);
  const yHist = new Uint16Array(height);
  let totalEdgeHits = 0;

  for (let y = startY; y < endY; y += 2) {
    for (let x = startX; x < endX; x += 2) {
      const gx = -getLum(x - 1, y - 1) + getLum(x + 1, y - 1)
               - 2 * getLum(x - 1, y)   + 2 * getLum(x + 1, y)
               - getLum(x - 1, y + 1) + getLum(x + 1, y + 1);

      const gy = -getLum(x - 1, y - 1) - 2 * getLum(x, y - 1) - getLum(x + 1, y - 1)
               + getLum(x - 1, y + 1) + 2 * getLum(x, y + 1) + getLum(x + 1, y + 1);

      const grad = Math.hypot(gx, gy);
      if (grad > 38) {
        xHist[x]++;
        yHist[y]++;
        totalEdgeHits++;
      }
    }
  }

  // If no strong internal drawing edges are found, return the paper sheet bounds
  if (totalEdgeHits < 16) {
    const pW = Math.max(20, paperX2 - paperX1 + 1);
    const pH = Math.max(20, paperY2 - paperY1 + 1);
    return {
      x: Math.max(0, paperX1),
      y: Math.max(0, paperY1),
      width: Math.min(width - paperX1, pW),
      height: Math.min(height - paperY1, pH)
    };
  }

  // Find tight bounds filtering out stray single-pixel dust/noise
  let minDrawX = startX, maxDrawX = endX;
  let minDrawY = startY, maxDrawY = endY;

  for (let x = startX; x <= endX; x++) {
    if (xHist[x] >= 2) { minDrawX = x; break; }
  }
  for (let x = endX; x >= startX; x--) {
    if (xHist[x] >= 2) { maxDrawX = x; break; }
  }
  for (let y = startY; y <= endY; y++) {
    if (yHist[y] >= 2) { minDrawY = y; break; }
  }
  for (let y = endY; y >= startY; y--) {
    if (yHist[y] >= 2) { maxDrawY = y; break; }
  }

  // Add 7% comfortable padding around drawing
  const rawW = maxDrawX - minDrawX + 1;
  const rawH = maxDrawY - minDrawY + 1;
  const padX = Math.round(rawW * 0.07);
  const padY = Math.round(rawH * 0.07);

  const finalX = Math.max(0, minDrawX - padX);
  const finalY = Math.max(0, minDrawY - padY);
  const finalW = Math.min(width - finalX, rawW + padX * 2);
  const finalH = Math.min(height - finalY, rawH + padY * 2);

  return {
    x: finalX,
    y: finalY,
    width: Math.max(20, finalW),
    height: Math.max(20, finalH)
  };
}

/**
 * Composites alpha transparency onto a solid clean canvas (e.g. pure white #ffffff).
 * Fixes solid blob bug by preventing transparent black pixels (0,0,0,0) from collapsing
 * into large opaque dark vector layers.
 */
export function compositeAlphaOnCleanCanvas(
  sourceImageData: ImageData,
  bg: { r: number; g: number; b: number } = { r: 255, g: 255, b: 255 }
): ImageData {
  const { width, height, data } = sourceImageData;
  const output = new ImageData(new Uint8ClampedArray(data), width, height);
  const outData = output.data;

  for (let i = 0; i < outData.length; i += 4) {
    const a = outData[i + 3] / 255;
    if (a < 1.0) {
      outData[i] = Math.round(outData[i] * a + bg.r * (1 - a));
      outData[i + 1] = Math.round(outData[i + 1] * a + bg.g * (1 - a));
      outData[i + 2] = Math.round(outData[i + 2] * a + bg.b * (1 - a));
      outData[i + 3] = 255; // fully opaque
    }
  }

  return output;
}

/**
 * Multi-layer quantization support (prevents solid 1-color blob outputs
 * by creating discrete 4–16 vector color layers using Median-Cut color quantization).
 */
export function extractDiscretePalette(
  imageData: ImageData,
  k: number,
  bg: { r: number; g: number; b: number } = { r: 255, g: 255, b: 255 }
): Array<{ r: number; g: number; b: number; a: number }> {
  const data = imageData.data;
  const pixels: Array<{ r: number; g: number; b: number }> = [];
  const step = Math.max(1, Math.floor(data.length / (4 * 4000))); // sample up to 4,000 pixels

  for (let i = 0; i < data.length; i += 4 * step) {
    if (data[i + 3] >= 20) {
      pixels.push({ r: data[i], g: data[i + 1], b: data[i + 2] });
    }
  }

  if (pixels.length === 0) {
    return [
      { r: bg.r, g: bg.g, b: bg.b, a: 255 },
      { r: 0, g: 0, b: 0, a: 255 }
    ];
  }

  // Median-cut box subdivision
  interface ColorBox {
    pixels: Array<{ r: number; g: number; b: number }>;
  }
  const boxes: ColorBox[] = [{ pixels }];

  while (boxes.length < k) {
    let bestIdx = -1;
    let bestRange = -1;
    let bestChannel: 'r' | 'g' | 'b' = 'r';

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.pixels.length <= 1) continue;

      let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
      for (const p of box.pixels) {
        if (p.r < minR) minR = p.r; if (p.r > maxR) maxR = p.r;
        if (p.g < minG) minG = p.g; if (p.g > maxG) maxG = p.g;
        if (p.b < minB) minB = p.b; if (p.b > maxB) maxB = p.b;
      }

      const rRange = maxR - minR;
      const gRange = maxG - minG;
      const bRange = maxB - minB;
      const maxRng = Math.max(rRange, gRange, bRange);

      if (maxRng > bestRange) {
        bestRange = maxRng;
        bestIdx = i;
        bestChannel = rRange >= gRange && rRange >= bRange ? 'r' : (gRange >= bRange ? 'g' : 'b');
      }
    }

    if (bestIdx === -1 || bestRange < 8) break;

    const toSplit = boxes.splice(bestIdx, 1)[0];
    toSplit.pixels.sort((a, b) => a[bestChannel] - b[bestChannel]);
    const mid = Math.floor(toSplit.pixels.length / 2);

    boxes.push({ pixels: toSplit.pixels.slice(0, mid) });
    boxes.push({ pixels: toSplit.pixels.slice(mid) });
  }

  // Calculate average color for each box
  const palette = boxes.map(box => {
    let sumR = 0, sumG = 0, sumB = 0;
    for (const p of box.pixels) {
      sumR += p.r;
      sumG += p.g;
      sumB += p.b;
    }
    const len = box.pixels.length || 1;
    return {
      r: Math.round(sumR / len),
      g: Math.round(sumG / len),
      b: Math.round(sumB / len),
      a: 255
    };
  });

  // Ensure background color is included to prevent background from usurping foreground layers
  const hasBg = palette.some(c => {
    const d = Math.hypot(c.r - bg.r, c.g - bg.g, c.b - bg.b);
    return d < 20;
  });

  if (!hasBg) {
    palette.unshift({ r: bg.r, g: bg.g, b: bg.b, a: 255 });
  }

  // Deduplicate very close colors
  const deduped: Array<{ r: number; g: number; b: number; a: number }> = [];
  for (const col of palette) {
    const isClose = deduped.some(d => Math.hypot(d.r - col.r, d.g - col.g, d.b - col.b) < 14);
    if (!isClose) {
      deduped.push(col);
    }
  }

  return deduped;
}

/**
 * Applies Integral Image Adaptive Local Ink Extraction for hand-drawn sketches,
 * pen/pencil lines, and logos on paper.
 * Preserves the true ink color (e.g. blue pen ink, pencil graphite) and edge anti-aliasing
 * while cleaning shaded/shadowed paper to clean pure white, completely preventing solid blob blowout.
 */
export function applyAdaptiveInkExtraction(
  imageData: ImageData,
  sensitivity: number = 0.88,
  minDiff: number = 10
): {
  imageData: ImageData;
  dominantInkColor: { r: number; g: number; b: number };
  inkPixels: Array<{ r: number; g: number; b: number }>;
} {
  const { width, height, data } = imageData;
  const output = new ImageData(new Uint8ClampedArray(data), width, height);
  const outData = output.data;

  // 1. Calculate luminance map
  const lumMap = new Float32Array(width * height);
  for (let i = 0; i < data.length; i += 4) {
    lumMap[i / 4] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  // 2. Build 2D Integral Image
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      rowSum += lumMap[y * width + x];
      integral[(y + 1) * (width + 1) + (x + 1)] =
        integral[y * (width + 1) + (x + 1)] + rowSum;
    }
  }

  // Window radius for local paper background estimation
  const radius = Math.max(8, Math.min(32, Math.round(Math.min(width, height) / 25)));
  const inkPixels: Array<{ r: number; g: number; b: number }> = [];
  let inkR = 0, inkG = 0, inkB = 0;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const count = (x1 - x0) * (y1 - y0);
      const sum =
        integral[y1 * (width + 1) + x1] -
        integral[y0 * (width + 1) + x1] -
        integral[y1 * (width + 1) + x0] +
        integral[y0 * (width + 1) + x0];
      const localMean = sum / count;

      const idx = (y * width + x) * 4;
      const lum = lumMap[y * width + x];
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      // Detect ink: pixel is darker than local paper background
      const isCoreInk = lum < localMean * sensitivity && (localMean - lum) > minDiff;
      const isEdgeFringe = !isCoreInk && lum < localMean * 0.96 && (localMean - lum) > 4;

      if (isCoreInk) {
        // Retain original ink color!
        outData[idx] = r;
        outData[idx + 1] = g;
        outData[idx + 2] = b;
        outData[idx + 3] = 255;
        inkPixels.push({ r, g, b });
        inkR += r;
        inkG += g;
        inkB += b;
      } else if (isEdgeFringe) {
        // Anti-aliased stroke edge: blend slightly towards paper white
        outData[idx] = Math.round(r * 0.7 + 255 * 0.3);
        outData[idx + 1] = Math.round(g * 0.7 + 255 * 0.3);
        outData[idx + 2] = Math.round(b * 0.7 + 255 * 0.3);
        outData[idx + 3] = 255;
      } else {
        // Clean paper white
        outData[idx] = 255;
        outData[idx + 1] = 255;
        outData[idx + 2] = 255;
        outData[idx + 3] = 255;
      }
    }
  }

  const dominantInkColor =
    inkPixels.length > 0
      ? {
          r: Math.round(inkR / inkPixels.length),
          g: Math.round(inkG / inkPixels.length),
          b: Math.round(inkB / inkPixels.length)
        }
      : { r: 0, g: 0, b: 0 };

  return {
    imageData: output,
    dominantInkColor,
    inkPixels
  };
}

/**
 * Applies full auto-perfecting image processing pipeline
 */
export function applyImageFilters(
  sourceCanvas: HTMLCanvasElement,
  filters: PreprocessFilters
): ImageData {
  // Step 0: Mandatory Auto-Crop & Subject Bounding Box pass before binarization
  // Automatically crop out desk clutter, camera view borders, and shadows if present
  const crop = detectPaperAndDrawingCrop(sourceCanvas);
  if (crop.width < sourceCanvas.width * 0.96 || crop.height < sourceCanvas.height * 0.96) {
    const croppedCanvas = document.createElement('canvas');
    croppedCanvas.width = crop.width;
    croppedCanvas.height = crop.height;
    const cCtx = croppedCanvas.getContext('2d');
    if (cCtx) {
      cCtx.drawImage(
        sourceCanvas,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
        0,
        0,
        crop.width,
        crop.height
      );
      sourceCanvas.width = crop.width;
      sourceCanvas.height = crop.height;
      const sCtx = sourceCanvas.getContext('2d');
      sCtx?.drawImage(croppedCanvas, 0, 0);
    }
  }

  const width = sourceCanvas.width;
  const height = sourceCanvas.height;

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = width;
  tempCanvas.height = height;
  const ctx = tempCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not get 2D context');

  ctx.drawImage(sourceCanvas, 0, 0);
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  // 1. Detect background color for keying
  let targetBg = { r: 255, g: 255, b: 255 };
  if (filters.bgMode === 'dark-bg') {
    targetBg = { r: 0, g: 0, b: 0 };
  } else if (filters.bgMode === 'corner-auto') {
    targetBg = detectBackgroundColor(imgData);
  }

  // 2. Dynamic Otsu Auto-Thresholding if binarize is requested
  const dynamicOtsu = calculateOtsuThreshold(imgData);
  const binarizeCutoff = filters.binarizeThreshold > 0 ? filters.binarizeThreshold : dynamicOtsu;

  // 3. Brightness & Contrast factors
  let contrastFactor = 1;
  let brightnessOffset = 0;

  if (filters.autoEnhance) {
    // Dynamic contrast stretching
    let minLum = 255;
    let maxLum = 0;
    for (let i = 0; i < data.length; i += 16) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
    const range = maxLum - minLum;
    if (range > 20 && range < 230) {
      contrastFactor = 255 / range;
      brightnessOffset = -minLum * contrastFactor;
    }
  }

  // User manual brightness & contrast
  const c = filters.contrast;
  const manualContrast = c >= 0 ? (100 + c) / 100 : 100 / (100 - c);
  const manualBrightness = (filters.brightness / 100) * 128;

  contrastFactor = contrastFactor * manualContrast;
  brightnessOffset = brightnessOffset + manualBrightness;

  // Max color distance for background removal (normalized 0..441)
  const bgThresholdSq = Math.pow((filters.bgThreshold / 100) * 200, 2);

  // 4. Pixel Manipulation Loop
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    let a = data[i + 3];

    // Skip already transparent pixels
    if (a < 10) continue;

    // Apply Brightness & Contrast
    r = Math.min(255, Math.max(0, (r - 128) * contrastFactor + 128 + brightnessOffset));
    g = Math.min(255, Math.max(0, (g - 128) * contrastFactor + 128 + brightnessOffset));
    b = Math.min(255, Math.max(0, (b - 128) * contrastFactor + 128 + brightnessOffset));

    // Background Removal / Cleaner
    if (filters.removeBackground) {
      const dr = r - targetBg.r;
      const dg = g - targetBg.g;
      const db = b - targetBg.b;
      const distSq = dr * dr + dg * dg + db * db;

      if (distSq < bgThresholdSq) {
        // Soft alpha feathering near boundary
        const ratio = distSq / bgThresholdSq;
        if (ratio < 0.7) {
          a = 0;
        } else {
          a = Math.round(a * ((ratio - 0.7) / 0.3));
        }
      }
    }

    // Dynamic Otsu Binarization
    if (filters.binarize) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const val = lum >= binarizeCutoff ? 255 : 0;
      r = val;
      g = val;
      b = val;
    }

    // Color Inversion
    if (filters.invert) {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    }

    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }

  // 5. Edge Sharpener (3x3 Unsharp Mask Convolution)
  if (filters.sharpness > 0) {
    const sharpnessRatio = filters.sharpness / 100;
    const outputData = new Uint8ClampedArray(data);

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const centerIdx = (y * width + x) * 4;
        const topIdx = ((y - 1) * width + x) * 4;
        const bottomIdx = ((y + 1) * width + x) * 4;
        const leftIdx = (y * width + (x - 1)) * 4;
        const rightIdx = (y * width + (x + 1)) * 4;

        for (let ch = 0; ch < 3; ch++) {
          const center = data[centerIdx + ch];
          const laplacian =
            5 * center -
            data[topIdx + ch] -
            data[bottomIdx + ch] -
            data[leftIdx + ch] -
            data[rightIdx + ch];

          const sharpened = Math.min(255, Math.max(0, laplacian));
          outputData[centerIdx + ch] = Math.round(
            center * (1 - sharpnessRatio) + sharpened * sharpnessRatio
          );
        }
      }
    }

    for (let i = 0; i < data.length; i++) {
      data[i] = outputData[i];
    }
  }

  ctx.putImageData(imgData, 0, 0);

  // 6. Clean white canvas conversion for transparent areas prior to vector tracing
  return compositeAlphaOnCleanCanvas(imgData, { r: 255, g: 255, b: 255 });
}

/**
 * Transforms, crops, rotates, and flips an image based on pre-crop adjustments
 */
export function transformAndCropImage(
  sourceImage: HTMLImageElement,
  settings: PreCropAdjustSettings
): string {
  const { crop, rotation, flipH, flipV, brightness, contrast } = settings;

  // 1. First canvas: rotate and flip original
  const srcW = sourceImage.naturalWidth || sourceImage.width;
  const srcH = sourceImage.naturalHeight || sourceImage.height;

  const is90or270 = Math.abs(rotation % 180) === 90;
  const transCanvas = document.createElement('canvas');
  transCanvas.width = is90or270 ? srcH : srcW;
  transCanvas.height = is90or270 ? srcW : srcH;

  const tCtx = transCanvas.getContext('2d');
  if (!tCtx) return sourceImage.src;

  tCtx.save();
  tCtx.translate(transCanvas.width / 2, transCanvas.height / 2);
  tCtx.rotate((rotation * Math.PI) / 180);
  tCtx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  tCtx.drawImage(sourceImage, -srcW / 2, -srcH / 2);
  tCtx.restore();

  // 2. Second canvas: crop region
  const cropCanvas = document.createElement('canvas');
  const cropX = Math.max(0, Math.min(transCanvas.width, crop.x));
  const cropY = Math.max(0, Math.min(transCanvas.height, crop.y));
  const cropW = Math.max(10, Math.min(transCanvas.width - cropX, crop.width));
  const cropH = Math.max(10, Math.min(transCanvas.height - cropY, crop.height));

  cropCanvas.width = cropW;
  cropCanvas.height = cropH;
  const cCtx = cropCanvas.getContext('2d');
  if (!cCtx) return sourceImage.src;

  // Draw cropped section
  cCtx.drawImage(transCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

  // 3. Apply brightness & contrast if adjusted in pre-crop
  if (brightness !== 0 || contrast !== 0) {
    const cImgData = cCtx.getImageData(0, 0, cropW, cropH);
    const d = cImgData.data;
    const factor = contrast >= 0 ? (100 + contrast) / 100 : 100 / (100 - contrast);
    const bOffset = (brightness / 100) * 128;

    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.min(255, Math.max(0, (d[i] - 128) * factor + 128 + bOffset));
      d[i + 1] = Math.min(255, Math.max(0, (d[i + 1] - 128) * factor + 128 + bOffset));
      d[i + 2] = Math.min(255, Math.max(0, (d[i + 2] - 128) * factor + 128 + bOffset));
    }
    cCtx.putImageData(cImgData, 0, 0);
  }

  return cropCanvas.toDataURL('image/png', 1.0);
}
