import type { RGB } from './types';

// ─── Hex helpers ─────────────────────────────────────────────────

export function rgbToHex({ r, g, b }: RGB): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function hexToRgb(hex: string): RGB {
  let s = hex.replace('#', '').trim();
  if (s.length === 3) s = s.split('').map(c => c + c).join('');
  const n = parseInt(s, 16);
  if (Number.isNaN(n)) return { r: 0, g: 0, b: 0 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

// ─── OKLab (perceptual colour space) ─────────────────────────────

const toLinear = (c: number) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const fromLinear = (c: number) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
};

// Lookup table for sRGB → linear.
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) LIN[i] = toLinear(i);

export function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = LIN[r | 0], lg = LIN[g | 0], lb = LIN[b | 0];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

export function oklabToRgb(L: number, a: number, b: number): RGB {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return {
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  };
}

export function labDist(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const dL = a[0] - b[0], da = a[1] - b[1], db = a[2] - b[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function luminance({ r, g, b }: RGB): number {
  return 0.2126 * LIN[r | 0] + 0.7152 * LIN[g | 0] + 0.0722 * LIN[b | 0];
}

/** Shift OKLab lightness by `amount` (-1..1). */
export function shiftLightness(hex: string, amount: number): string {
  const { r, g, b } = hexToRgb(hex);
  const [L, A, B] = rgbToOklab(r, g, b);
  return rgbToHex(oklabToRgb(Math.max(0, Math.min(1, L + amount)), A, B));
}

// ─── K-means in OKLab with k-means++ seeding ─────────────────────

export interface Cluster {
  lab: [number, number, number];
  rgb: RGB;
  count: number;
}

/** Deterministic PRNG so results are stable between runs. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Extracts dominant perceptual OKLab mode seeds using a 16×16×16 mode-seeking histogram.
 * Preserves small dark ink outlines and vivid accent fills even when low area.
 */
export function extractModeSeeds(
  samples: Float32Array,
  maxModes: number,
  minDist = 0.068,
  minShare = 0.0018
): [number, number, number][] {
  const n = Math.floor(samples.length / 3);
  if (n === 0 || maxModes <= 0) return [];
  const B = 16;
  const counts = new Int32Array(B * B * B);
  const sumL = new Float64Array(B * B * B);
  const sumA = new Float64Array(B * B * B);
  const sumB = new Float64Array(B * B * B);
  const binOf = (v: number, lo: number, hi: number) =>
    Math.max(0, Math.min(B - 1, Math.floor(((v - lo) / (hi - lo)) * B)));

  for (let i = 0; i < n; i++) {
    const L = samples[i * 3], A = samples[i * 3 + 1], Bv = samples[i * 3 + 2];
    const idx = (binOf(L, 0, 1) * B + binOf(A, -0.36, 0.36)) * B + binOf(Bv, -0.36, 0.36);
    counts[idx]++;
    sumL[idx] += L;
    sumA[idx] += A;
    sumB[idx] += Bv;
  }

  const occupied: { lab: [number, number, number]; count: number }[] = [];
  for (let i = 0; i < counts.length; i++) {
    const c = counts[i];
    if (c > 0) {
      occupied.push({
        lab: [sumL[i] / c, sumA[i] / c, sumB[i] / c],
        count: c
      });
    }
  }
  occupied.sort((a, b) => b.count - a.count);

  const modes: [number, number, number][] = [];
  for (const bin of occupied) {
    const ch = Math.hypot(bin.lab[1], bin.lab[2]);
    const isImportantAccent = bin.lab[0] < 0.28 || ch >= 0.08;
    const minCnt = Math.max(2, n * minShare * (isImportantAccent ? 0.4 : 1));
    if (bin.count < minCnt && modes.length > 0) continue;
    let far = true;
    for (const m of modes) {
      if (labDist(bin.lab, m) < minDist) { far = false; break; }
    }
    if (far) {
      modes.push(bin.lab);
      if (modes.length >= maxModes) break;
    }
  }
  return modes;
}

/**
 * Clusters `samples` (flat OKLab triples) into k colours.
 * Accepts optional deterministic mode seeds (`seedLabs`) before k-means++ fallback.
 * Returns cluster centres sorted by population (desc).
 */
export function kmeans(
  samples: Float32Array,
  k: number,
  iterations = 12,
  seedLabs?: [number, number, number][]
): Cluster[] {
  const n = samples.length / 3;
  if (n === 0) return [];
  k = Math.max(1, Math.min(k, n));
  const rand = mulberry32(1337);
  const centres = new Float32Array(k * 3);
  const d2 = new Float32Array(n).fill(Infinity);

  let seeded = 0;
  if (seedLabs && seedLabs.length > 0) {
    const take = Math.min(k, seedLabs.length);
    for (let c = 0; c < take; c++) {
      const s = seedLabs[c];
      centres[c * 3] = s[0];
      centres[c * 3 + 1] = s[1];
      centres[c * 3 + 2] = s[2];
    }
    for (let i = 0; i < n; i++) {
      const sL = samples[i * 3], sA = samples[i * 3 + 1], sB = samples[i * 3 + 2];
      let best = Infinity;
      for (let c = 0; c < take; c++) {
        const dL = sL - centres[c * 3], da = sA - centres[c * 3 + 1], db = sB - centres[c * 3 + 2];
        const d = dL * dL + da * da + db * db;
        if (d < best) best = d;
      }
      d2[i] = best;
    }
    seeded = take;
  } else {
    const first = Math.floor(rand() * n);
    centres.set(samples.subarray(first * 3, first * 3 + 3), 0);
    seeded = 1;
  }

  // k-means++ seeding for any remaining centres
  for (let c = seeded; c < k; c++) {
    let sum = 0;
    const pc = (c - 1) * 3;
    for (let i = 0; i < n; i++) {
      const dL = samples[i * 3] - centres[pc];
      const da = samples[i * 3 + 1] - centres[pc + 1];
      const db = samples[i * 3 + 2] - centres[pc + 2];
      const d = dL * dL + da * da + db * db;
      if (d < d2[i]) d2[i] = d;
      sum += d2[i];
    }
    let pick = n - 1;
    if (sum > 1e-12) {
      let target = rand() * sum;
      for (let i = 0; i < n; i++) {
        target -= d2[i];
        if (target <= 0) { pick = i; break; }
      }
    } else {
      pick = Math.min(n - 1, Math.floor(rand() * n));
    }
    centres.set(samples.subarray(pick * 3, pick * 3 + 3), c * 3);
  }

  const assign = new Int32Array(n);
  const sums = new Float64Array(k * 3);
  const counts = new Int32Array(k);

  for (let it = 0; it < iterations; it++) {
    sums.fill(0);
    counts.fill(0);
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const L = samples[i * 3], A = samples[i * 3 + 1], B = samples[i * 3 + 2];
      let best = 0, bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const dL = L - centres[c * 3], da = A - centres[c * 3 + 1], db = B - centres[c * 3 + 2];
        const d = dL * dL + da * da + db * db;
        if (d < bestD) { bestD = d; best = c; }
      }
      if (assign[i] !== best) moved++;
      assign[i] = best;
      sums[best * 3] += L; sums[best * 3 + 1] += A; sums[best * 3 + 2] += B;
      counts[best]++;
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;
      centres[c * 3] = sums[c * 3] / counts[c];
      centres[c * 3 + 1] = sums[c * 3 + 1] / counts[c];
      centres[c * 3 + 2] = sums[c * 3 + 2] / counts[c];
    }
    if (it > 2 && moved < n * 0.002) break;
  }

  const out: Cluster[] = [];
  for (let c = 0; c < k; c++) {
    if (counts[c] === 0) continue;
    const lab: [number, number, number] = [centres[c * 3], centres[c * 3 + 1], centres[c * 3 + 2]];
    out.push({ lab, rgb: oklabToRgb(lab[0], lab[1], lab[2]), count: counts[c] });
  }
  out.sort((a, b) => b.count - a.count);
  return out;
}

/** Merge two clusters, weighting by population. */
export function mergeClusters(a: Cluster, b: Cluster): Cluster {
  const n = a.count + b.count;
  const lab: [number, number, number] = [
    (a.lab[0] * a.count + b.lab[0] * b.count) / n,
    (a.lab[1] * a.count + b.lab[1] * b.count) / n,
    (a.lab[2] * a.count + b.lab[2] * b.count) / n
  ];
  return { lab, rgb: oklabToRgb(lab[0], lab[1], lab[2]), count: n };
}
