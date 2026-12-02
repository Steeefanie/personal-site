/**
 * Hyalite-matched squircle Snell refraction displacement map generator for WebKit WebGL glass.
 * Keeps WebKit's convex edge profile mathematically aligned with Chromium's Hyalite 0.5.0
 * without modifying upstream simple-liquid-glass-5.6.0.js.
 */

export const GLASS_REFRACTION = {
  bevel: 37,
  thickness: 59,
  slope: 2.7,
  dispersion: 1.6,
  nGlass: 1.5,
  neutralByte: 128,
  neutralPoint: 128 / 255,
  maxMapPixels: 131072,
} as const;

const STEP = 0.25;
const MAX_CACHE = 64;
const NEUTRAL_RGBA32 = (() => {
  const bytes = new Uint8ClampedArray([
    GLASS_REFRACTION.neutralByte,
    GLASS_REFRACTION.neutralByte,
    GLASS_REFRACTION.neutralByte,
    255,
  ]);
  return new Uint32Array(bytes.buffer)[0];
})();
// simple-liquid-glass runs 6 half-res 9-tap Gaussian passes with stride = 1.0 * blur physical px:
// sigma_phys = sqrt(6) * sqrt(2 * (1*0.194594 + 4*0.121622 + 9*0.054054 + 16*0.016216)) * blur ≈ 4.138129 * blur,
// plus ~0.85 physical px^2 variance from the 0.5x FBO downsample + bilinear upsample.
const WEBGL_BLUR_SIGMA_PER_UNIT = 4.138129;
const WEBGL_HALF_RES_VARIANCE = 0.85;

export function webglBlur(cssBlur: number, devicePixelRatio = 1): number {
  if (!Number.isFinite(cssBlur) || cssBlur <= 0) return 0;
  const k = Math.min(Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1, 3);
  const targetPhys = cssBlur * k;
  const passesPhys = Math.sqrt(Math.max(0, targetPhys * targetPhys - WEBGL_HALF_RES_VARIANCE));
  return Math.round((passesPhys / WEBGL_BLUR_SIGMA_PER_UNIT) * 1000) / 1000;
}

const quarterCircle = (t: number) => Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
const squircleHeight = (t: number) => Math.pow(Math.max(0, 1 - Math.pow(1 - t, 4)), 0.25);

function snellDisplacement(depth: number, bevel: number, thickness: number, nGlass: number): number {
  const x = Math.min(1, Math.max(0, depth / bevel));
  const eps = 1e-3;
  const x1 = Math.min(1, x + eps);
  const x0 = Math.max(0, x - eps);
  const alpha = Math.atan((squircleHeight(x1) - squircleHeight(x0)) / (x1 - x0));
  const beta = Math.sign(alpha) * Math.asin(Math.min(1, Math.sin(Math.abs(alpha)) / nGlass));
  return (thickness + bevel * quarterCircle(x)) * Math.tan(alpha - beta);
}

export interface RefractionProfile {
  bevel: number;
  step: number;
  table: Float64Array;
  maxDisplacement: number;
}

export function buildRefractionProfile(
  width: number,
  height: number,
  bevelCap = GLASS_REFRACTION.bevel,
  thickness = GLASS_REFRACTION.thickness,
  slopeCap = GLASS_REFRACTION.slope,
  nGlass = GLASS_REFRACTION.nGlass,
): RefractionProfile {
  const bevel = Math.max(1, Math.min(bevelCap, Math.floor(Math.min(width, height) / 2) - 1));
  const count = Math.ceil(bevel / STEP);
  const table = new Float64Array(count + 1);
  table[count] = 0;
  for (let i = count - 1; i >= 0; i -= 1) {
    const raw = snellDisplacement(i * STEP, bevel, thickness, nGlass);
    table[i] = Math.min(raw, table[i + 1] + slopeCap * STEP);
  }
  let maxDisplacement = 1e-6;
  for (let i = 0; i <= count; i += 1) {
    const abs = Math.abs(table[i]);
    if (abs > maxDisplacement) maxDisplacement = abs;
  }
  return { bevel, step: STEP, table, maxDisplacement };
}

function roundedRectSdf(px: number, py: number, halfW: number, halfH: number, radius: number): number {
  const qx = Math.abs(px - halfW) - (halfW - radius);
  const qy = Math.abs(py - halfH) - (halfH - radius);
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - radius;
}

export interface SquircleMapData {
  mapWidth: number;
  mapHeight: number;
  data: Uint8ClampedArray;
  bevel: number;
  maxDisplacement: number;
  scale: number;
  neutralPoint: number;
}

export function computeSquircleMapData(width: number, height: number, radius: number): SquircleMapData {
  const safeW = Math.max(2, width);
  const safeH = Math.max(2, height);
  const halfW = safeW / 2;
  const halfH = safeH / 2;
  const clampedRadius = Math.max(0, Math.min(radius, halfW, halfH));
  const profile = buildRefractionProfile(safeW, safeH);
  const { bevel, step, table, maxDisplacement } = profile;
  const count = table.length - 1;
  const sampleMagnitude = (depth: number) => {
    const f = Math.min(count - 1e-6, Math.max(0, depth) / step);
    const i = Math.floor(f);
    const u = f - i;
    return table[i] * (1 - u) + table[i + 1] * u;
  };

  // Match Hyalite's widened direction-SDF radius so rounded corners turn smoothly without ridges.
  const dirRadius = Math.min(clampedRadius + bevel, Math.min(halfW, halfH) - 0.5);
  const ratio = Math.min(1, Math.sqrt(GLASS_REFRACTION.maxMapPixels / (safeW * safeH)));
  const mapWidth = Math.max(2, Math.round(safeW * ratio));
  const mapHeight = Math.max(2, Math.round(safeH * ratio));
  const data = new Uint8ClampedArray(mapWidth * mapHeight * 4);
  // Prefill the flat neutral interior once so pixels with depth >= bevel can be skipped.
  new Uint32Array(data.buffer).fill(NEUTRAL_RGBA32);
  const halfCols = Math.ceil(mapWidth / 2);
  const halfRows = Math.ceil(mapHeight / 2);
  const neutral = GLASS_REFRACTION.neutralByte;
  const eps = 0.5;
  const invMaxDisp = 127 / maxDisplacement;
  const flatThreshold = Math.max(bevel, clampedRadius);

  const put = (x: number, y: number, ux: number, uy: number, scaledMag: number) => {
    const idx = (y * mapWidth + x) * 4;
    data[idx] = Math.round(neutral + ux * scaledMag);
    data[idx + 1] = Math.round(neutral + uy * scaledMag);
  };

  for (let y = 0; y < halfRows; y += 1) {
    const py = ((y + 0.5) / mapHeight) * safeH;
    const my = mapHeight - 1 - y;
    const pastFlatY = py >= flatThreshold;
    const pastBevelY = py >= bevel;
    for (let x = 0; x < halfCols; x += 1) {
      const px = ((x + 0.5) / mapWidth) * safeW;
      if (pastFlatY ? px >= bevel : (pastBevelY && px >= flatThreshold)) break;
      const depth = -roundedRectSdf(px, py, halfW, halfH, clampedRadius);
      if (depth >= bevel) continue;
      const scaledMag = sampleMagnitude(Math.max(0, depth)) * invMaxDisp;
      let gx = (roundedRectSdf(px + eps, py, halfW, halfH, dirRadius) - roundedRectSdf(px - eps, py, halfW, halfH, dirRadius)) / (2 * eps);
      let gy = (roundedRectSdf(px, py + eps, halfW, halfH, dirRadius) - roundedRectSdf(px, py - eps, halfW, halfH, dirRadius)) / (2 * eps);
      const len = Math.hypot(gx, gy) || 1;
      gx /= len;
      gy /= len;
      const mx = mapWidth - 1 - x;
      // Sample inward (-gx, -gy) so the bevel pulls the backdrop inward like a convex lens.
      put(x, y, -gx, -gy, scaledMag);
      if (mx !== x) put(mx, y, gx, -gy, scaledMag);
      if (my !== y) put(x, my, -gx, gy, scaledMag);
      if (mx !== x && my !== y) put(mx, my, gx, gy, scaledMag);
    }
  }

  return {
    mapWidth,
    mapHeight,
    data,
    bevel,
    maxDisplacement,
    scale: maxDisplacement * (255 / 127),
    neutralPoint: GLASS_REFRACTION.neutralPoint,
  };
}

export interface SquircleLensMap {
  map: string;
  scale: number;
  maxDisplacement: number;
  neutralPoint: number;
}

const mapCache = new Map<string, SquircleLensMap>();

export function buildSquircleLensMap(width: number, height: number, radius: number): SquircleLensMap {
  const key = `${width}:${height}:${radius}`;
  const cached = mapCache.get(key);
  if (cached) {
    mapCache.delete(key);
    mapCache.set(key, cached);
    return cached;
  }
  const computed = computeSquircleMapData(width, height, radius);
  const canvas = document.createElement('canvas');
  canvas.width = computed.mapWidth;
  canvas.height = computed.mapHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable for glass displacement map');
  const imageData = typeof ImageData === 'function'
    ? new ImageData(computed.data as Uint8ClampedArray<ArrayBuffer>, computed.mapWidth, computed.mapHeight)
    : (() => {
      const fallback = ctx.createImageData(computed.mapWidth, computed.mapHeight);
      fallback.data.set(computed.data);
      return fallback;
    })();
  ctx.putImageData(imageData, 0, 0);
  const map = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0;

  const entry: SquircleLensMap = {
    map,
    scale: computed.scale,
    maxDisplacement: computed.maxDisplacement,
    neutralPoint: computed.neutralPoint,
  };
  if (mapCache.size >= MAX_CACHE) {
    const oldest = mapCache.keys().next().value;
    if (oldest !== undefined) mapCache.delete(oldest);
  }
  mapCache.set(key, entry);
  return entry;
}
