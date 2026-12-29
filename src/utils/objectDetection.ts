import type { DetectedObject, CropRegion } from '../types';
import { detectBackgroundColor, detectPaperAndDrawingCrop } from './imageProcessing';

/**
 * Scans an image to detect distinct artwork/logo objects, sketches, or drawings
 * on noisy or paper backgrounds, and calculates the tightest bounding box.
 */
export function detectObjectsInImage(
  canvas: HTMLCanvasElement,
  options?: { paddingPercent?: number; minAreaPercent?: number }
): {
  objects: DetectedObject[];
  tightestCrop: CropRegion;
  primaryCrop: CropRegion;
} {
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    const defaultCrop: CropRegion = { x: 0, y: 0, width, height };
    return { objects: [], tightestCrop: defaultCrop, primaryCrop: defaultCrop };
  }

  // Pre-pass: Detect desk clutter & drawing content bounds using edge detection
  const paperDrawingCrop = detectPaperAndDrawingCrop(canvas);
  const isSubjectTighter =
    paperDrawingCrop.width < width * 0.95 || paperDrawingCrop.height < height * 0.95;

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  // 1. Detect background color
  const bg = detectBackgroundColor(imgData);

  // 2. Build low-resolution grid for fast, robust connected component detection
  const blockSize = Math.max(4, Math.min(16, Math.floor(Math.min(width, height) / 60)));
  const gridW = Math.ceil(width / blockSize);
  const gridH = Math.ceil(height / blockSize);
  const densityGrid = new Uint8Array(gridW * gridH);

  // Threshold distance squared for foreground vs background
  const fgThresholdSq = 35 * 35;

  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      let fgPixels = 0;
      const startX = gx * blockSize;
      const startY = gy * blockSize;
      const endX = Math.min(width, startX + blockSize);
      const endY = Math.min(height, startY + blockSize);
      const blockPixels = (endX - startX) * (endY - startY);

      for (let y = startY; y < endY; y += 2) {
        for (let x = startX; x < endX; x += 2) {
          const idx = (y * width + x) * 4;
          const a = data[idx + 3];
          if (a < 20) continue; // transparent pixel

          const dr = data[idx] - bg.r;
          const dg = data[idx + 1] - bg.g;
          const db = data[idx + 2] - bg.b;
          const distSq = dr * dr + dg * dg + db * db;

          if (distSq > fgThresholdSq) {
            fgPixels++;
          }
        }
      }

      if (fgPixels >= 2) {
        densityGrid[gy * gridW + gx] = 1;
      }
    }
  }

  // 3. Flood-fill Connected Component Analysis on density grid
  const visited = new Uint8Array(gridW * gridH);
  interface Component {
    minGX: number;
    maxGX: number;
    minGY: number;
    maxGY: number;
    count: number;
  }
  const components: Component[] = [];

  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      const idx = gy * gridW + gx;
      if (densityGrid[idx] === 1 && visited[idx] === 0) {
        // BFS flood fill
        let minGX = gx, maxGX = gx;
        let minGY = gy, maxGY = gy;
        let count = 0;

        const queue: number[] = [idx];
        visited[idx] = 1;

        while (queue.length > 0) {
          const curr = queue.shift()!;
          const cy = Math.floor(curr / gridW);
          const cx = curr % gridW;
          count++;

          if (cx < minGX) minGX = cx;
          if (cx > maxGX) maxGX = cx;
          if (cy < minGY) minGY = cy;
          if (cy > maxGY) maxGY = cy;

          // 4-neighborhood
          const neighbors = [
            cy > 0 ? (cy - 1) * gridW + cx : -1,
            cy < gridH - 1 ? (cy + 1) * gridW + cx : -1,
            cx > 0 ? cy * gridW + (cx - 1) : -1,
            cx < gridW - 1 ? cy * gridW + (cx + 1) : -1
          ];

          for (const n of neighbors) {
            if (n >= 0 && densityGrid[n] === 1 && visited[n] === 0) {
              visited[n] = 1;
              queue.push(n);
            }
          }
        }

        // Only keep components with sufficient density
        if (count >= 3) {
          components.push({ minGX, maxGX, minGY, maxGY, count });
        }
      }
    }
  }

  // 4. Merge nearby components (within 2 grid blocks)
  const merged: Component[] = [];
  for (const comp of components) {
    let mergedWithExisting = false;
    for (const m of merged) {
      const xOverlap = Math.max(0, Math.min(comp.maxGX, m.maxGX) - Math.max(comp.minGX, m.minGX));
      const yOverlap = Math.max(0, Math.min(comp.maxGY, m.maxGY) - Math.max(comp.minGY, m.minGY));
      const xDist = Math.max(0, Math.max(comp.minGX, m.minGX) - Math.min(comp.maxGX, m.maxGX));
      const yDist = Math.max(0, Math.max(comp.minGY, m.minGY) - Math.min(comp.maxGY, m.maxGY));

      // Close proximity merge
      if (xDist <= 2 && yDist <= 2) {
        m.minGX = Math.min(m.minGX, comp.minGX);
        m.maxGX = Math.max(m.maxGX, comp.maxGX);
        m.minGY = Math.min(m.minGY, comp.minGY);
        m.maxGY = Math.max(m.maxGY, comp.maxGY);
        m.count += comp.count;
        mergedWithExisting = true;
        break;
      }
    }
    if (!mergedWithExisting) {
      merged.push({ ...comp });
    }
  }

  // 5. Convert to pixel bounding boxes and filter out margin bleed/noise
  const minPixels = (width * height) * (options?.minAreaPercent || 0.005);
  const padPercent = options?.paddingPercent ?? 0.06;

  let rawObjects: DetectedObject[] = merged
    .map((c, index) => {
      const rawX = c.minGX * blockSize;
      const rawY = c.minGY * blockSize;
      const rawW = (c.maxGX - c.minGX + 1) * blockSize;
      const rawH = (c.maxGY - c.minGY + 1) * blockSize;

      // Add padding
      const padX = Math.round(rawW * padPercent);
      const padY = Math.round(rawH * padPercent);

      const x = Math.max(0, rawX - padX);
      const y = Math.max(0, rawY - padY);
      const w = Math.min(width - x, rawW + padX * 2);
      const h = Math.min(height - y, rawH + padY * 2);
      const area = w * h;

      // Centrality score (distance from center of image)
      const centerX = x + w / 2;
      const centerY = y + h / 2;
      const distFromCenter = Math.hypot(centerX - width / 2, centerY - height / 2);
      const maxCenterDist = Math.hypot(width / 2, height / 2) || 1;
      const centrality = 1 - distFromCenter / maxCenterDist;

      return {
        id: `obj-${index + 1}`,
        x,
        y,
        width: w,
        height: h,
        area,
        centrality,
        label: `Object ${index + 1}`,
        isPrimary: false
      };
    })
    .filter(obj => obj.area >= minPixels);

  // If desk clutter or drawing content was detected by edge pass, add/promote it
  if (isSubjectTighter) {
    const drawingObj: DetectedObject = {
      id: 'obj-drawing-subject',
      x: paperDrawingCrop.x,
      y: paperDrawingCrop.y,
      width: paperDrawingCrop.width,
      height: paperDrawingCrop.height,
      area: paperDrawingCrop.width * paperDrawingCrop.height,
      label: 'Drawing Subject (Desk & margins cropped)',
      isPrimary: true
    };
    rawObjects = [drawingObj, ...rawObjects.map(o => ({ ...o, isPrimary: false }))];
  }

  // If no objects detected, fall back to paper drawing crop or center 80%
  if (rawObjects.length === 0) {
    const fallbackCrop: CropRegion = isSubjectTighter ? paperDrawingCrop : {
      x: Math.round(width * 0.1),
      y: Math.round(height * 0.1),
      width: Math.round(width * 0.8),
      height: Math.round(height * 0.8)
    };
    return {
      objects: [],
      tightestCrop: fallbackCrop,
      primaryCrop: fallbackCrop
    };
  }

  // Score objects by weighted area and centrality to pick primary
  rawObjects.sort((a, b) => {
    const scoreA = Math.sqrt(a.area) * 0.6 + (a.centrality ?? 0.5) * 1000 * 0.4;
    const scoreB = Math.sqrt(b.area) * 0.6 + (b.centrality ?? 0.5) * 1000 * 0.4;
    return scoreB - scoreA;
  });

  rawObjects[0].isPrimary = true;
  rawObjects[0].label = 'Primary Logo / Subject';

  // Overall tightest bounding box encompassing all detected foreground
  const minAllX = Math.min(...rawObjects.map(o => o.x));
  const minAllY = Math.min(...rawObjects.map(o => o.y));
  const maxAllX = Math.max(...rawObjects.map(o => o.x + o.width));
  const maxAllY = Math.max(...rawObjects.map(o => o.y + o.height));

  const tightestCrop: CropRegion = {
    x: minAllX,
    y: minAllY,
    width: Math.min(width - minAllX, maxAllX - minAllX),
    height: Math.min(height - minAllY, maxAllY - minAllY)
  };

  const primaryCrop: CropRegion = {
    x: rawObjects[0].x,
    y: rawObjects[0].y,
    width: rawObjects[0].width,
    height: rawObjects[0].height
  };

  return {
    objects: rawObjects,
    tightestCrop,
    primaryCrop
  };
}
