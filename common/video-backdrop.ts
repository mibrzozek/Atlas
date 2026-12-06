/**
 * Procedural animated video backdrops (Spotify Wrapped–inspired):
 *  - `aurora`: deep matte charcoal + drifting ambient edge-glow + organic tapered liquid-prism
 *    light ribbons with smooth multi-stop spectral gradients that billow like northern lights,
 *    automatically softening during spotlight grid scans and blooming on hero reveals.
 *  - `topo`: animated undulating luminous topographic contour bands over deep nebula glow.
 *  - `mesh`: smoothly morphing organic multi-layered fluid gradient mesh with soft highlights.
 *
 * All procedural geometry is generated in a circumscribed square frame (`D = hypot(width, height)`)
 * around the canvas center so any `angle` (-180°..180°) rotates seamlessly with zero clipping.
 * 100% deterministic at any timestamp `time`: live 60fps preview, contact strips, and MP4 export
 * render pixel-identically.
 */
import { Motion, spotlightPhases } from './video-motion';

export type BackdropKind = 'aurora' | 'topo' | 'mesh' | 'eclipse';
export type BackdropPalette = 'wrapped' | 'emerald' | 'coral' | 'lavender' | 'holo';

export const BACKDROP_KINDS: readonly BackdropKind[] = ['aurora', 'topo', 'mesh', 'eclipse'];
export const BACKDROP_PALETTES: readonly BackdropPalette[] = [
  'wrapped',
  'emerald',
  'coral',
  'lavender',
  'holo',
];

export const BACKDROP_PALETTE_DEFAULTS: Record<
  BackdropPalette,
  { baseColor: string; colors: readonly string[] }
> = {
  wrapped: {
    baseColor: '#141214',
    colors: ['#ff3b52', '#ff9d2e', '#46f79c', '#1ee0ff', '#4b5cff'],
  },
  emerald: {
    baseColor: '#04100d',
    colors: ['#0fa878', '#22e8a4', '#8cffd8', '#1cc8e8', '#3cf598'],
  },
  coral: {
    baseColor: '#160a0d',
    colors: ['#ff384c', '#ff8c32', '#ffd166', '#ff4d8d', '#ff6e54'],
  },
  lavender: {
    baseColor: '#0d0818',
    colors: ['#ff3898', '#a84dff', '#3ae2ff', '#5cffc4', '#6b5cff'],
  },
  holo: {
    baseColor: '#0c0f18',
    colors: ['#3ef0ff', '#ff64d4', '#6effa8', '#8a78ff', '#ffd06b'],
  },
};

export interface VideoBackdrop {
  kind: BackdropKind;
  palette?: BackdropPalette;
  /** Optional custom base hex colour (defaults to palette base) */
  baseColor?: string;
  /** Optional custom hex colours for ribbons / contours / orbs (up to 6) */
  colors?: string[];
  /** Glow / brightness strength */
  intensity?: number;
  /** Animation speed multiplier */
  speed?: number;
  /** Softness / blur multiplier */
  blur?: number;
  /** Element count (ribbons / contour lines / blobs) */
  count?: number;
  /** Ribbon thickness / contour spacing / orb size multiplier */
  scale?: number;
  /** Spectral spread / wave amplitude / orbit spread */
  spread?: number;
  /** Orientation rotation in degrees */
  angle?: number;
  /** Subtle cinema grain amount */
  grain?: number;
  /** Phase seed for variations */
  seed?: number;
}

export type BackdropNumber = Exclude<
  keyof VideoBackdrop,
  'kind' | 'palette' | 'baseColor' | 'colors'
>;

/** The least and the most of each number of a backdrop, and what it is when it is not set */
export const BACKDROP_NUMBERS: Record<
  BackdropNumber,
  { min: number; max: number; usual: number; isWhole?: boolean }
> = {
  intensity: { min: 0, max: 2, usual: 1 },
  speed: { min: 0.1, max: 4, usual: 1 },
  blur: { min: 0, max: 2, usual: 1 },
  // Of an aurora: the others have their own (`usualCount`)
  count: { min: 2, max: 12, usual: 6, isWhole: true },
  scale: { min: 0.3, max: 2.5, usual: 1 },
  spread: { min: 0, max: 2, usual: 1 },
  angle: { min: -180, max: 180, usual: 0, isWhole: true },
  grain: { min: 0, max: 1, usual: 0.45 },
  seed: { min: 0, max: 999, usual: 0, isWhole: true },
};

/** How many ribbons, lines or blobs a kind has when it is not set */
export const usualCount = (kind: BackdropKind): number =>
  kind === 'topo' ? 9 : kind === 'mesh' ? 5 : BACKDROP_NUMBERS.count.usual;

/** A number of a backdrop: the one set, or else the usual one */
export const backdropNumber = (backdrop: VideoBackdrop, name: BackdropNumber): number =>
  backdrop[name] ?? (name === 'count' ? usualCount(backdrop.kind) : BACKDROP_NUMBERS[name].usual);

export const isBackdropKind = (value: unknown): value is BackdropKind =>
  typeof value === 'string' && (BACKDROP_KINDS as readonly string[]).includes(value);

export const isBackdropPalette = (value: unknown): value is BackdropPalette =>
  typeof value === 'string' && (BACKDROP_PALETTES as readonly string[]).includes(value);

export const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value);

/** `#abc` written out, as a colour field of the page needs it */
const sixDigits = (hex: string) => (hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex);

/** A backdrop as it was stored: what is not one is left out, and numbers are kept within their limits */
export function backdropFromRow(value: unknown): VideoBackdrop | undefined {
  const stored = (value ?? {}) as Partial<VideoBackdrop>;
  if (!isBackdropKind(stored.kind)) {
    return undefined;
  }
  const colors = Array.isArray(stored.colors) ? stored.colors.filter(isHexColor).slice(0, 6) : [];
  const backdrop: VideoBackdrop = {
    kind: stored.kind,
    ...(isBackdropPalette(stored.palette) ? { palette: stored.palette } : undefined),
    ...(isHexColor(stored.baseColor) ? { baseColor: stored.baseColor } : undefined),
    ...(colors.length >= 2 ? { colors } : undefined),
  };
  for (const name of Object.keys(BACKDROP_NUMBERS) as BackdropNumber[]) {
    const number = stored[name];
    if (typeof number === 'number' && Number.isFinite(number)) {
      const { min, max, isWhole } = BACKDROP_NUMBERS[name];
      const within = clamp(number, min, max);
      backdrop[name] = isWhole === true ? Math.round(within) : within;
    }
  }
  return backdrop;
}

/** The colours a backdrop is drawn in, its own or its palette's, each as `#rrggbb` */
export function resolvedBackdropColors(backdrop: VideoBackdrop): {
  baseColor: string;
  colors: string[];
} {
  const preset = BACKDROP_PALETTE_DEFAULTS[backdrop.palette ?? 'wrapped'];
  const baseColor = isHexColor(backdrop.baseColor) ? backdrop.baseColor : preset.baseColor;
  const custom = Array.isArray(backdrop.colors)
    ? backdrop.colors.filter(isHexColor).slice(0, 6)
    : [];
  return {
    baseColor: sixDigits(baseColor),
    colors: (custom.length >= 2 ? custom : [...preset.colors]).map(sixDigits),
  };
}

/**
 * Computes how intensely foreground aurora/wave ribbons should bloom at `time` (0..1):
 * recedes to a moody ambient wash during spotlight grid scans so dim tiles stay clean, then
 * surges dramatically as each hero swells, zooms in, and holds.
 */
export function backdropBloomAt(time: number, motions: readonly Motion[] = []): number {
  let bloom = 1;
  for (const m of motions) {
    if (m.kind !== 'spotlight' || m.length <= 0) {
      continue;
    }
    const into = time - m.start;
    if (into < 0 || into > m.length) {
      continue;
    }
    const u = into / m.length;
    const isChained = m.from !== undefined;
    const { emergeEnd, sweepEnd, swellEnd } = spotlightPhases(isChained);
    // Comes back as the hero swells
    const riseFrom = (sweepEnd + swellEnd) / 2;
    let level = 0;
    if (isChained && u < emergeEnd) {
      level = 1 - smoothstep(u / emergeEnd);
    } else if (u > riseFrom) {
      level = smoothstep((u - riseFrom) / (1 - riseFrom));
    }
    if (level < bloom) {
      bloom = level;
    }
  }
  return bloom;
}

/** Beat kick in [0, 1] decaying quickly after each music beat */
function beatKick(time: number, beats: readonly number[]): number {
  if (beats.length === 0) {
    return 0;
  }
  let last: number | undefined;
  for (const b of beats) {
    if (b > time) {
      break;
    }
    last = b;
  }
  if (last === undefined) {
    return 0;
  }
  const dt = time - last;
  return dt >= 0 && dt < 0.5 ? Math.exp(-dt * 8) : 0;
}

type BackdropContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface DrawParams {
  baseColor: string;
  colors: string[];
  t: number;
  intensity: number;
  blur: number;
  count: number;
  scale: number;
  spread: number;
  angle: number;
  seed: number;
  kick: number;
  bloom: number;
}

/**
 * Draws the procedural animated backdrop onto `context` covering `(0, 0, width, height)`.
 * Pass `bloomOverride` (0..1) to preview a specific bloom state (e.g. grid-dim vs hero-bloom).
 */
export function drawVideoBackdrop(
  context: BackdropContext,
  width: number,
  height: number,
  backdrop: VideoBackdrop,
  time: number,
  beats: readonly number[] = [],
  motions: readonly Motion[] = [],
  bloomOverride?: number,
  playheadTime: number = time,
): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return;
  }
  const safeTime = Number.isFinite(time) ? time : 0;
  const safePlayheadTime = Number.isFinite(playheadTime) ? playheadTime : safeTime;
  const number = (name: BackdropNumber) => {
    const val = backdropNumber(backdrop, name);
    const fallback = name === 'count' ? usualCount(backdrop.kind) : BACKDROP_NUMBERS[name].usual;
    return Number.isFinite(val) ? val : fallback;
  };
  const seed = number('seed');
  const grain = clamp(number('grain'), 0, 1);
  const rawScale = number('scale');
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  const { baseColor, colors } = resolvedBackdropColors(backdrop);

  const params: DrawParams = {
    baseColor,
    colors,
    t: safeTime * number('speed') + seed * 1.37,
    intensity: Math.max(0, number('intensity')),
    blur: Math.max(0, number('blur')),
    count: Math.max(0, Math.round(number('count'))),
    scale,
    spread: Math.max(0, number('spread')),
    angle: number('angle'),
    seed,
    kick: beatKick(safePlayheadTime, beats),
    bloom:
      bloomOverride !== undefined && Number.isFinite(bloomOverride)
        ? clamp(bloomOverride, 0, 1)
        : backdropBloomAt(safePlayheadTime, motions),
  };

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';

  // Each turns the canvas around its middle (`enterRotatedSquare`): turned back for the grain over it
  context.save();
  switch (backdrop.kind) {
    case 'topo':
      drawTopo(context, width, height, params);
      break;
    case 'mesh':
      drawMesh(context, width, height, params);
      break;
    case 'eclipse':
      drawEclipse(context, width, height, params);
      break;
    case 'aurora':
    default:
      drawAurora(context, width, height, params);
      break;
  }
  context.restore();

  if (grain > 0.01) {
    drawGrain(context, width, height, safeTime, grain);
  }
  context.restore();
}

/**
 * Sets up a centered, rotated square coordinate space of side `D = hypot(width, height)`
 * covering the entire viewport at any `angle` (-180..180°). Returns `D` and half-diagonal `R`.
 */
function enterRotatedSquare(
  context: BackdropContext,
  width: number,
  height: number,
  angle: number,
): { D: number; R: number } {
  const D = Math.hypot(width, height);
  const R = D * 0.5;
  context.translate(width * 0.5, height * 0.5);
  if (angle !== 0) {
    context.rotate((angle * Math.PI) / 180);
  }
  return { D, R };
}

/**
 * Spotify Wrapped–style liquid-prism chromatic aurora:
 *  - Matte dark base + warm drifting ambient edge-glow pools (always present, subtle during grid scans)
 *  - Tapered organic S-curve light petals filled with continuous multi-stop spectral gradients
 *    (coral -> amber -> mint -> cyan -> cobalt) and soft chromatic halo, billowing across the
 *    circumscribed rotated frame so any angle looks seamless.
 */
let auroraScratch: OffscreenCanvas | undefined;

function getAuroraScratch(size: number): {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
} | null {
  if (typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  const s = Math.max(16, Math.ceil(size));
  if (auroraScratch === undefined) {
    auroraScratch = new OffscreenCanvas(s, s);
  } else if (auroraScratch.width !== s || auroraScratch.height !== s) {
    auroraScratch.width = s;
    auroraScratch.height = s;
  }
  const ctx = auroraScratch.getContext('2d');
  return ctx !== null ? { canvas: auroraScratch, ctx } : null;
}

function drawAurora(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick, bloom } =
    p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  const minSide = Math.min(width, height);
  const { D, R } = enterRotatedSquare(context, width, height, angle);

  // 1. Soft ambient edge-glow pools in rotated circumscribed space
  const edgeWash = clamp(0.68 + 0.32 * (1 - bloom), 0.4, 1) * intensity;
  const c0 = colors[0];
  const cMid = colors[Math.floor(colors.length / 2)];
  const cLast = colors[colors.length - 1];
  const pools = [
    {
      cx: -R * (0.48 + 0.1 * Math.sin(t * 0.27 + seed)),
      cy: -R * (0.18 + 0.12 * Math.cos(t * 0.21 + seed)),
      r: D * 0.58,
      color: hexToRgba(c0, 0.24 * edgeWash),
    },
    {
      cx: R * (0.46 + 0.09 * Math.cos(t * 0.24 + seed * 0.7)),
      cy: R * (0.22 + 0.11 * Math.sin(t * 0.26 + seed * 0.7)),
      r: D * 0.6,
      color: hexToRgba(c0, 0.21 * edgeWash),
    },
    {
      cx: R * (0.12 * Math.sin(t * 0.19 + 1.4 + seed)),
      cy: R * (0.58 + 0.06 * Math.cos(t * 0.23 + seed)),
      r: D * 0.52,
      color: hexToRgba(cLast, 0.18 * edgeWash),
    },
    {
      cx: R * (0.16 * Math.cos(t * 0.22 + seed)),
      cy: -R * (0.48 + 0.06 * Math.sin(t * 0.3 + seed)),
      r: D * 0.46,
      color: hexToRgba(cMid, 0.16 * edgeWash * bloom),
    },
  ];

  context.save();
  context.globalCompositeOperation = 'screen';
  for (const pool of pools) {
    const grad = context.createRadialGradient(pool.cx, pool.cy, 0, pool.cx, pool.cy, pool.r);
    grad.addColorStop(0, pool.color);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = grad;
    context.fillRect(-R, -R, D, D);
  }
  context.restore();

  // 2. Tapered organic liquid-prism aurora petals (upper sweeping fan, clean lower caption zone)
  const ribbonAlpha = clamp(bloom * intensity * (1 + 0.16 * kick), 0, 1.35);
  if (ribbonAlpha <= 0.02) {
    return;
  }

  // Render blurred aurora ribbons at quarter resolution into a cached OffscreenCanvas (~16× faster
  // blur on 1080p/60fps exports), then upscale smoothly onto the rotated square.
  const blurPx = Math.round(minSide * 0.026 * blur);
  const scratch = blurPx > 0 ? getAuroraScratch(D * 0.25) : null;
  const target: BackdropContext = scratch !== null ? scratch.ctx : context;
  if (scratch !== null) {
    scratch.ctx.save();
    scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
    scratch.ctx.clearRect(0, 0, scratch.canvas.width, scratch.canvas.height);
    scratch.ctx.translate(scratch.canvas.width / 2, scratch.canvas.height / 2);
    scratch.ctx.scale(scratch.canvas.width / D, scratch.canvas.height / D);
    scratch.ctx.filter = `blur(${Math.max(0.5, blurPx * 0.25).toFixed(1)}px)`;
    scratch.ctx.globalCompositeOperation = 'screen';
  } else {
    context.save();
    context.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
    context.globalCompositeOperation = 'screen';
  }

  // Draw `count` organic billowing tapered ribbons fanning across the upper hemisphere of the square
  const segs = 22;
  for (let i = 0; i < count; i++) {
    const frac = count > 1 ? i / (count - 1) : 0.5;
    const phase = i * 1.18 + 0.35 + seed * 0.71;

    // Sweeping diagonal-curved spine covering both 9:16 and rotated square frames cleanly
    const x0 = -R * 0.68 + frac * R * 1.18 + R * 0.08 * Math.sin(t * 0.46 + phase);
    const y0 = -R * 0.96 + R * 0.05 * Math.cos(t * 0.39 + phase);
    const x1 = -R * 0.34 + frac * R * 1.16 + R * 0.1 * Math.sin(t * 0.54 + phase + 1.2);
    const y1 =
      -R * (0.06 + 0.14 * Math.abs(frac - 0.5)) +
      R * 0.09 * Math.sin(t * 0.62 + phase) * (0.65 + 0.35 * spread);

    // S-curve cubic control points for graceful organic cloth-like drape
    const c1x = lerp(x0, x1, 0.33) + R * 0.18 * spread * Math.sin(t * 0.68 + phase + 0.5);
    const c1y = lerp(y0, y1, 0.33) + R * 0.07 * Math.cos(t * 0.52 + phase);
    const c2x = lerp(x0, x1, 0.68) - R * 0.16 * spread * Math.cos(t * 0.61 + phase + 1.1);
    const c2y = lerp(y0, y1, 0.68) + R * 0.08 * Math.sin(t * 0.57 + phase + 0.8);

    const maxHalfW = minSide * (0.105 + 0.028 * Math.sin(t * 0.75 + phase)) * scale;

    // Sample the spine and build left/right tapered ribbon contours
    const leftX: number[] = [];
    const leftY: number[] = [];
    const rightX: number[] = [];
    const rightY: number[] = [];
    let midX = 0;
    let midY = 0;
    let midNx = 1;
    let midNy = 0;

    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const pt = cubicPoint(x0, y0, c1x, c1y, c2x, c2y, x1, y1, u);
      const tan = cubicTangent(x0, y0, c1x, c1y, c2x, c2y, x1, y1, u);
      const tLen = Math.hypot(tan.x, tan.y) || 1;
      const nx = -tan.y / tLen;
      const ny = tan.x / tLen;
      // Traveling ripple wave along the ribbon spine
      const ripple = Math.sin(u * Math.PI * 2.4 - t * 1.15 + phase) * minSide * 0.018 * spread;
      const px = pt.x + nx * ripple;
      const py = pt.y + ny * ripple;
      // Smooth organic petal taper: fuller near upper-mid, tapering softly to glowing tips
      const env = Math.sin(u * Math.PI) * (0.65 + 0.35 * Math.sin(u * Math.PI * 0.7 + 0.3));
      const hw = maxHalfW * env;
      leftX.push(px + nx * hw);
      leftY.push(py + ny * hw);
      rightX.push(px - nx * hw);
      rightY.push(py - ny * hw);
      if (s === Math.floor(segs / 2)) {
        midX = px;
        midY = py;
        midNx = nx;
        midNy = ny;
      }
    }

    // Continuous spectral gradient across the ribbon width (transparent -> coral -> amber -> mint -> cyan -> cobalt -> transparent)
    const gradSpan = maxHalfW * (1.1 + 0.45 * spread);
    const grad = target.createLinearGradient(
      midX - midNx * gradSpan,
      midY - midNy * gradSpan,
      midX + midNx * gradSpan,
      midY + midNy * gradSpan,
    );
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    const nColors = colors.length;
    for (let c = 0; c < nColors; c++) {
      const stop = 0.08 + (c / Math.max(1, nColors - 1)) * 0.84;
      const edgeBoost = c === 0 || c === nColors - 1 ? 0.92 : 0.78;
      grad.addColorStop(stop, hexToRgba(colors[c], edgeBoost));
    }
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

    target.globalAlpha = clamp(ribbonAlpha * (0.68 + 0.28 * Math.sin(t * 0.6 + phase)), 0, 1);
    target.fillStyle = grad;
    target.beginPath();
    target.moveTo(leftX[0], leftY[0]);
    for (let s = 1; s <= segs; s++) {
      target.lineTo(leftX[s], leftY[s]);
    }
    for (let s = segs; s >= 0; s--) {
      target.lineTo(rightX[s], rightY[s]);
    }
    target.closePath();
    target.fill();
  }
  if (scratch !== null) {
    scratch.ctx.filter = 'none';
    scratch.ctx.restore();
    context.save();
    context.globalCompositeOperation = 'screen';
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(scratch.canvas, -R, -R, D, D);
    context.restore();
  } else {
    context.filter = 'none';
    context.restore();
  }
}

/** Cached heightfield buffer for Marching Squares topographic contours (zero GC per frame) */
const TOPO_CELLS = 112;
const TOPO_STRIDE = TOPO_CELLS + 1;
const topoField = new Float32Array(TOPO_STRIDE * TOPO_STRIDE);
let topoCacheKey = '';

/** Deterministic 2D gradient noise (Perlin-style with C2 quintic fade) for genuine topographic fBm */
function gradNoise2D(x: number, y: number, seedInt: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  // C2 quintic fade: 6t^5 - 15t^4 + 10t^3 (zero second-derivative discontinuities at grid lines)
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);

  const dotGrid = (gx: number, gy: number, dx: number, dy: number): number => {
    let h = Math.imul(gx, 374761393) + Math.imul(gy, 668265263) + Math.imul(seedInt, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    const angle = ((h & 255) / 256) * Math.PI * 2;
    return Math.cos(angle) * dx + Math.sin(angle) * dy;
  };

  const n00 = dotGrid(xi, yi, xf, yf);
  const n10 = dotGrid(xi + 1, yi, xf - 1, yf);
  const n01 = dotGrid(xi, yi + 1, xf, yf - 1);
  const n11 = dotGrid(xi + 1, yi + 1, xf - 1, yf - 1);

  return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v);
}

/** 3-octave fractal Brownian motion (fBm) in ~[-0.85, 0.85] for natural cartographic ridges & saddles */
function fbmTopo(x: number, y: number, seedInt: number, detail: number): number {
  const o1 = gradNoise2D(x, y, seedInt);
  const o2 = gradNoise2D(x * 2.03 + 5.2, y * 2.03 + 1.3, seedInt + 17) * 0.46;
  const o3 = gradNoise2D(x * 4.07 + 9.7, y * 4.07 + 4.1, seedInt + 41) * (0.16 * detail);
  return o1 * 0.62 + o2 * 0.38 + o3;
}

/** Smoothly samples a hex colour at `u` (0..1) across a multi-stop palette */
function samplePaletteRgba(colors: readonly string[], u: number, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 0;
  const n = colors.length;
  if (n === 0) {
    return `rgba(255, 255, 255, ${safeAlpha.toFixed(3)})`;
  }
  if (n === 1) {
    return hexToRgba(colors[0], safeAlpha);
  }
  const safeU = Number.isFinite(u) ? u : 0;
  const scaled = clamp(safeU, 0, 1) * (n - 1);
  const i0 = Math.floor(scaled);
  const i1 = Math.min(n - 1, i0 + 1);
  const f = scaled - i0;
  const c0 = parseInt(colors[i0].slice(1), 16);
  const c1 = parseInt(colors[i1].slice(1), 16);
  const r = Math.round(lerp((c0 >> 16) & 255, (c1 >> 16) & 255, f));
  const g = Math.round(lerp((c0 >> 8) & 255, (c1 >> 8) & 255, f));
  const b = Math.round(lerp(c0 & 255, c1 & 255, f));
  return `rgba(${r}, ${g}, ${b}, ${safeAlpha.toFixed(3)})`;
}

/**
 * Traces all Marching Squares contours for a single iso-level `level`, stitches adjacent cell
 * crossings by exact integer grid-edge ID into continuous polylines, applies one gentle midpoint
 * relaxation pass, and emits C1-smooth quadratic Bézier splines into `ctx` (zero faceting or kinks).
 */
function traceContourLevel(
  ctx: BackdropContext,
  field: Float32Array,
  cells: number,
  R: number,
  level: number,
): void {
  const stride = cells + 1;
  const step = (R * 2) / cells;
  const vertOffset = cells * stride;
  const interp = (a: number, b: number) => {
    const denom = b - a;
    return Math.abs(denom) < 1e-6 ? 0.5 : clamp((level - a) / denom, 0, 1);
  };

  // Adjacency map from exact integer edge ID -> connected neighbor edge IDs (at most 2)
  const edgeX = new Map<number, number>();
  const edgeY = new Map<number, number>();
  const adj = new Map<number, number[]>();

  const addSeg = (eA: number, ax: number, ay: number, eB: number, bx: number, by: number) => {
    if (eA === eB) {
      return;
    }
    edgeX.set(eA, ax);
    edgeY.set(eA, ay);
    edgeX.set(eB, bx);
    edgeY.set(eB, by);
    let listA = adj.get(eA);
    if (listA === undefined) {
      listA = [eB];
      adj.set(eA, listA);
    } else {
      listA.push(eB);
    }
    let listB = adj.get(eB);
    if (listB === undefined) {
      listB = [eA];
      adj.set(eB, listB);
    } else {
      listB.push(eA);
    }
  };

  for (let j = 0; j < cells; j++) {
    const y0 = -R + j * step;
    const y1 = y0 + step;
    const row0 = j * stride;
    const row1 = row0 + stride;
    const hRow0 = j * cells;
    const hRow1 = (j + 1) * cells;
    const vRow = vertOffset + j * stride;

    for (let i = 0; i < cells; i++) {
      const v0 = field[row0 + i]; // top-left
      const v1 = field[row0 + i + 1]; // top-right
      const v2 = field[row1 + i + 1]; // bottom-right
      const v3 = field[row1 + i]; // bottom-left

      const idx =
        (v0 >= level ? 8 : 0) |
        (v1 >= level ? 4 : 0) |
        (v2 >= level ? 2 : 0) |
        (v3 >= level ? 1 : 0);
      if (idx === 0 || idx === 15) {
        continue;
      }

      const x0 = -R + i * step;
      const x1 = x0 + step;
      // Unique integer IDs for the 4 cell edges: top, right, bottom, left
      const eT = hRow0 + i;
      const eB = hRow1 + i;
      const eL = vRow + i;
      const eR = vRow + i + 1;

      const tx = x0 + interp(v0, v1) * step;
      const ry = y0 + interp(v1, v2) * step;
      const bx = x0 + interp(v3, v2) * step;
      const ly = y0 + interp(v0, v3) * step;

      switch (idx) {
        case 1:
        case 14:
          addSeg(eL, x0, ly, eB, bx, y1);
          break;
        case 2:
        case 13:
          addSeg(eB, bx, y1, eR, x1, ry);
          break;
        case 3:
        case 12:
          addSeg(eL, x0, ly, eR, x1, ry);
          break;
        case 4:
        case 11:
          addSeg(eT, tx, y0, eR, x1, ry);
          break;
        case 5: {
          const avg = 0.25 * (v0 + v1 + v2 + v3);
          if (avg >= level) {
            addSeg(eL, x0, ly, eT, tx, y0);
            addSeg(eB, bx, y1, eR, x1, ry);
          } else {
            addSeg(eL, x0, ly, eB, bx, y1);
            addSeg(eT, tx, y0, eR, x1, ry);
          }
          break;
        }
        case 6:
        case 9:
          addSeg(eT, tx, y0, eB, bx, y1);
          break;
        case 7:
        case 8:
          addSeg(eL, x0, ly, eT, tx, y0);
          break;
        case 10: {
          const avg = 0.25 * (v0 + v1 + v2 + v3);
          if (avg >= level) {
            addSeg(eL, x0, ly, eB, bx, y1);
            addSeg(eT, tx, y0, eR, x1, ry);
          } else {
            addSeg(eL, x0, ly, eT, tx, y0);
            addSeg(eB, bx, y1, eR, x1, ry);
          }
          break;
        }
      }
    }
  }

  // Stitch edge graph into ordered polylines (open chains first, then closed loops)
  const visited = new Set<number>();
  const drawChain = (chain: number[], closed: boolean) => {
    const n = chain.length;
    if (n < 2 || (closed && n < 3)) {
      return;
    }
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      xs[k] = edgeX.get(chain[k]) ?? 0;
      ys[k] = edgeY.get(chain[k]) ?? 0;
    }
    // 3 gentle [0.25, 0.5, 0.25] relaxation passes remove any sub-cell grid aliasing
    if (n >= 3) {
      const rx = new Float64Array(n);
      const ry = new Float64Array(n);
      for (let pass = 0; pass < 3; pass++) {
        for (let k = 0; k < n; k++) {
          if (!closed && (k === 0 || k === n - 1)) {
            rx[k] = xs[k];
            ry[k] = ys[k];
          } else {
            const prev = (k - 1 + n) % n;
            const next = (k + 1) % n;
            rx[k] = 0.25 * xs[prev] + 0.5 * xs[k] + 0.25 * xs[next];
            ry[k] = 0.25 * ys[prev] + 0.5 * ys[k] + 0.25 * ys[next];
          }
        }
        xs.set(rx);
        ys.set(ry);
      }
    }
    // Emit C1-smooth continuous quadratic Bézier spline through segment midpoints
    if (closed && n >= 3) {
      const startX = 0.5 * (xs[n - 1] + xs[0]);
      const startY = 0.5 * (ys[n - 1] + ys[0]);
      ctx.moveTo(startX, startY);
      for (let k = 0; k < n; k++) {
        const next = (k + 1) % n;
        ctx.quadraticCurveTo(xs[k], ys[k], 0.5 * (xs[k] + xs[next]), 0.5 * (ys[k] + ys[next]));
      }
      ctx.closePath();
    } else if (n >= 3) {
      ctx.moveTo(xs[0], ys[0]);
      for (let k = 1; k < n - 1; k++) {
        ctx.quadraticCurveTo(xs[k], ys[k], 0.5 * (xs[k] + xs[k + 1]), 0.5 * (ys[k] + ys[k + 1]));
      }
      ctx.lineTo(xs[n - 1], ys[n - 1]);
    } else {
      ctx.moveTo(xs[0], ys[0]);
      ctx.lineTo(xs[1], ys[1]);
    }
  };

  const walk = (start: number) => {
    const chain: number[] = [start];
    visited.add(start);
    let prev = -1;
    let curr: number | undefined = start;
    let closed = false;
    while (curr !== undefined) {
      const neighbors = adj.get(curr);
      if (neighbors === undefined) {
        break;
      }
      let next: number | undefined;
      for (let m = 0; m < neighbors.length; m++) {
        const cand = neighbors[m];
        if (cand === prev) {
          continue;
        }
        if (cand === start && chain.length >= 3) {
          closed = true;
          next = undefined;
          break;
        }
        if (!visited.has(cand)) {
          next = cand;
          break;
        }
      }
      if (next === undefined) {
        break;
      }
      visited.add(next);
      chain.push(next);
      prev = curr;
      curr = next;
    }
    drawChain(chain, closed);
  };

  // Start open boundary chains from degree-1 endpoints first
  for (const [edgeId, neighbors] of adj) {
    if (!visited.has(edgeId) && neighbors.length === 1) {
      walk(edgeId);
    }
  }
  // Then walk all remaining closed contour loops
  for (const edgeId of adj.keys()) {
    if (!visited.has(edgeId)) {
      walk(edgeId);
    }
  }
}

/**
 * Animated true topographic contour map in a full circumscribed rotated square:
 * 3-octave domain-warped C2 Perlin fBm terrain (real peaks, saddle passes, ridges, and meandering
 * valleys), iridescent Spotify Wrapped–grade spectral ridge lighting, and optical two-pass
 * anti-aliased C1 quadratic Bézier contour isolines.
 */
function drawTopo(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick, bloom } =
    p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  const minSide = Math.min(width, height);
  const { D, R } = enterRotatedSquare(context, width, height, angle);

  // 1. Evaluate fixed 3-octave domain-warped Perlin fBm geography (cached when scale/spread/seed match)
  const seedInt = Math.round(seed) * 13 + 7;
  const cacheKey = `${seedInt}|${scale.toFixed(4)}|${spread.toFixed(4)}`;
  if (topoCacheKey !== cacheKey) {
    topoCacheKey = cacheKey;
    const freq = 1.42 / Math.pow(scale, 0.45);
    const warpStrength = (0.48 * spread) / Math.pow(Math.max(0.5, freq / 1.42), 0.35);
    const nyquistDamp = clamp(1 - (freq - 1.55) * 0.68, 0, 1);
    const detail = clamp((0.4 + 0.55 * spread) * nyquistDamp, 0, 1.4);

    for (let j = 0; j <= TOPO_CELLS; j++) {
      const ny = -1 + (2 * j) / TOPO_CELLS;
      const rowOffset = j * TOPO_STRIDE;
      for (let i = 0; i <= TOPO_CELLS; i++) {
        const nx = -1 + (2 * i) / TOPO_CELLS;
        const sx = nx * freq;
        const sy = ny * freq;
        const qx = gradNoise2D(sx * 0.72 + 3.1, sy * 0.72 + 7.4, seedInt + 101) * warpStrength;
        const qy = gradNoise2D(sx * 0.72 + 11.8, sy * 0.72 + 2.6, seedInt + 211) * warpStrength;
        const rx =
          gradNoise2D((sx + qx) * 1.15 + 5.7, (sy + qy) * 1.15 + 1.9, seedInt + 307) *
          (warpStrength * 0.35);
        const ry =
          gradNoise2D((sx + qx) * 1.15 + 2.3, (sy + qy) * 1.15 + 8.4, seedInt + 401) *
          (warpStrength * 0.35);
        let h = fbmTopo(sx + qx + rx, sy + qy + ry, seedInt, detail);
        // Gentle center valley depression for clean foreground readability
        const centerDistSq = nx * nx * 1.15 + ny * ny * 1.85;
        h -= 0.12 * Math.exp(-centerDistSq * 2.2);
        topoField[rowOffset + i] = clamp(h * 0.74 + 0.54, 0, 1);
      }
    }
  }

  const glowStrength = clamp((0.55 + 0.45 * bloom) * intensity * (1 + 0.15 * kick), 0, 1.45);
  // Smooth Z-altitude LIDAR scanner oscillating up & down the real geography (0.29..0.77)
  const scanZ = 0.53 + 0.24 * Math.sin(t * 0.45);
  // Continuous Z-level contour scrolling phase in [0, 1) (elevation slices glide smoothly through Z)
  const zPhase = (((t * 0.28) % 1) + 1) % 1;

  // Build an iridescent full-palette spectral gradient across the rotated square (Spotify Wrapped feel)
  const makeSpectralGradient = (ctx: BackdropContext, alpha: number) => {
    const grad = ctx.createLinearGradient(-R * 0.75, -R * 0.85, R * 0.75, R * 0.85);
    const stops = Math.max(2, colors.length);
    for (let s = 0; s < stops; s++) {
      const u = s / (stops - 1);
      grad.addColorStop(u, samplePaletteRgba(colors, u, alpha));
    }
    return grad;
  };

  // 2. Iridescent ridge-light & ambient wash pass on quarter-res cached OffscreenCanvas
  const glowBlurPx = Math.round(minSide * 0.032 * Math.max(0.25, blur));
  const scratch = getAuroraScratch(D * 0.25);
  const glowCtx: BackdropContext = scratch !== null ? scratch.ctx : context;
  if (scratch !== null) {
    scratch.ctx.save();
    scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
    scratch.ctx.clearRect(0, 0, scratch.canvas.width, scratch.canvas.height);
    scratch.ctx.translate(scratch.canvas.width / 2, scratch.canvas.height / 2);
    scratch.ctx.scale(scratch.canvas.width / D, scratch.canvas.height / D);
    scratch.ctx.filter = `blur(${Math.max(1.5, glowBlurPx * 0.25).toFixed(1)}px)`;
    scratch.ctx.globalCompositeOperation = 'screen';
  } else {
    context.save();
    context.globalCompositeOperation = 'screen';
  }

  // Luminous altitude scanner bands riding `scanZ` smoothly up and down the mountain slopes
  glowCtx.lineCap = 'round';
  glowCtx.lineJoin = 'round';
  const scanBands: Array<{ level: number; width: number; alpha: number }> = [
    { level: clamp(scanZ - 0.075, 0.16, 0.92), width: minSide * 0.056, alpha: 0.36 },
    { level: clamp(scanZ, 0.16, 0.92), width: minSide * 0.048, alpha: 0.74 },
    { level: clamp(scanZ + 0.075, 0.16, 0.92), width: minSide * 0.028, alpha: 0.44 },
  ];
  for (const band of scanBands) {
    glowCtx.beginPath();
    traceContourLevel(glowCtx, topoField, TOPO_CELLS, R, band.level);
    glowCtx.strokeStyle = makeSpectralGradient(glowCtx, clamp(band.alpha * glowStrength, 0, 0.96));
    glowCtx.lineWidth = band.width;
    glowCtx.stroke();
  }

  // Subtle warm-to-cool ambient edge pools framing the outer corners (like Spotify Wrapped)
  const drawEdgePool = (px: number, py: number, colorU: number, alpha: number) => {
    const cx = px * R;
    const cy = py * R;
    const rad = D * 0.42;
    const g = glowCtx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, samplePaletteRgba(colors, colorU, alpha));
    g.addColorStop(0.55, samplePaletteRgba(colors, (colorU + 0.25) % 1, alpha * 0.3));
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    glowCtx.fillStyle = g;
    glowCtx.fillRect(-R, -R, D, D);
  };
  drawEdgePool(-0.34, -0.58, 0.08, clamp(0.28 * glowStrength, 0, 0.8));
  drawEdgePool(0.36, 0.56, 0.72, clamp(0.26 * glowStrength, 0, 0.8));

  if (scratch !== null) {
    scratch.ctx.filter = 'none';
    scratch.ctx.restore();
    context.save();
    context.globalCompositeOperation = 'screen';
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(scratch.canvas, -R, -R, D, D);
    context.restore();
  } else {
    context.restore();
  }

  // 3. Optical two-pass anti-aliased C1 quadratic Bézier contour isolines
  // A soft 2.2× halo underneath a crisp 1.25× core eliminates sub-pixel diagonal stair-stepping
  context.save();
  context.globalCompositeOperation = 'screen';
  context.lineCap = 'round';
  context.lineJoin = 'round';

  const lineCount = Math.round(count) + 5; // count 2..12 -> 7..17 topographic elevation slices
  const minLevel = 0.18;
  const maxLevel = 0.92;
  const levelSpan = maxLevel - minLevel;
  const baseLineAlpha = clamp((0.46 + 0.46 * bloom) * intensity * (1 + 0.12 * kick), 0, 1);
  const coreWidth = Math.max(1.25, minSide * 0.00145);

  for (let l = 0; l < lineCount; l++) {
    // Scroll elevation slices continuously through Z; fade smoothly at minLevel/maxLevel (zero popping)
    const frac = (l + zPhase) / lineCount;
    const level = minLevel + frac * levelSpan;
    const edgeFade = smoothstep(Math.min(frac * 6, (1 - frac) * 6));
    // Contours nearest the moving Z-altitude scanner `scanZ` glow brightest
    const scanFocus = Math.exp(-Math.pow((level - scanZ) / 0.16, 2));
    const alpha = clamp(baseLineAlpha * edgeFade * (0.24 + 0.74 * scanFocus), 0, 0.96);
    if (alpha <= 0.015) {
      continue;
    }
    const widthMult = 0.85 + 0.55 * scanFocus;

    context.beginPath();
    traceContourLevel(context, topoField, TOPO_CELLS, R, level);

    // Pass 3a: Soft optical anti-aliasing halo (eliminates sub-pixel shimmer/aliasing on curves)
    context.strokeStyle = makeSpectralGradient(context, alpha * 0.24);
    context.lineWidth = coreWidth * widthMult * 2.3;
    context.stroke();

    // Pass 3b: Crisp luminous vector core tinted smoothly across the full palette
    context.strokeStyle =
      colors.length >= 3
        ? makeSpectralGradient(context, alpha * 0.9)
        : samplePaletteRgba(colors, frac, alpha * 0.9);
    context.lineWidth = coreWidth * widthMult;
    context.stroke();
  }

  context.restore();
}

/**
 * Rich organic multi-layer fluid gradient mesh in a full circumscribed rotated square:
 * deep ambient base blobs + luminous orbiting liquid-glass highlights.
 * `blur` is how early a blob begins to fade on the way to its edge: a blur filter at full size was too
 * slow for playing and saving.
 */
function drawMesh(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick, bloom } =
    p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  const { D, R } = enterRotatedSquare(context, width, height, angle);
  const fadesFrom = 0.85 - 0.3 * blur;

  context.save();
  context.globalCompositeOperation = 'screen';
  context.globalAlpha = clamp(intensity * (0.5 + 0.5 * bloom) * (0.88 + 0.14 * kick), 0, 1);

  for (let i = 0; i < count; i++) {
    const color = colors[i % colors.length];
    const nextColor = colors[(i + 1) % colors.length];
    const phase = i * 1.67 + 0.5 + seed * 0.91;
    const cx = R * 0.52 * spread * Math.sin(t * (0.32 + i * 0.065) + phase);
    const cy = R * 0.52 * spread * Math.cos(t * (0.27 + i * 0.055) + phase * 1.3);
    const r = D * (0.36 + 0.07 * Math.sin(t * 0.48 + phase)) * scale;
    const grad = context.createRadialGradient(
      cx - r * 0.14,
      cy - r * 0.14,
      0,
      cx,
      cy,
      Math.max(12, r),
    );
    grad.addColorStop(0, hexToRgba(color, 0.72));
    grad.addColorStop(fadesFrom, hexToRgba(nextColor, 0.32));
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = grad;
    context.fillRect(-R, -R, D, D);
  }
  context.restore();
}

/**
 * Dramatic luminous planetary eclipse with prismatic corona flares, chromatic ring dispersion,
 * a velvet-dark occulting core (framing centered titles & hero photos cleanly), and an orbiting
 * diamond-ring specular highlight.
 */
function drawEclipse(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick, bloom } =
    p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  const minSide = Math.min(width, height);
  const { D, R } = enterRotatedSquare(context, width, height, angle);

  // Eclipse geometry: slightly elliptical organic breathing, centered cleanly in the frame
  const breathe = 1 + 0.022 * Math.sin(t * 0.55 + seed) + 0.028 * kick;
  const ringR = minSide * 0.34 * Math.pow(scale, 0.72) * breathe;
  const glowStrength = clamp((0.46 + 0.54 * bloom) * intensity * (1 + 0.18 * kick), 0, 1.5);
  const hotAngle = t * 0.28 + seed * 1.13 - Math.PI * 0.32;
  const prismShift = ringR * 0.045 * spread;

  // 1. Quarter-res cached OffscreenCanvas for atmospheric corona, prismatic halo, & flares
  const blurPx = Math.round(minSide * 0.036 * Math.max(0.25, blur));
  const scratch = getAuroraScratch(D * 0.25);
  const gctx: BackdropContext = scratch !== null ? scratch.ctx : context;
  if (scratch !== null) {
    scratch.ctx.save();
    scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
    scratch.ctx.clearRect(0, 0, scratch.canvas.width, scratch.canvas.height);
    scratch.ctx.translate(scratch.canvas.width / 2, scratch.canvas.height / 2);
    scratch.ctx.scale(scratch.canvas.width / D, scratch.canvas.height / D);
    scratch.ctx.filter = `blur(${Math.max(1.8, blurPx * 0.25).toFixed(1)}px)`;
    scratch.ctx.globalCompositeOperation = 'screen';
  } else {
    context.save();
    context.globalCompositeOperation = 'screen';
  }

  // 1a. Outer atmospheric corona haze (shifted slightly toward the orbiting diamond-ring hot spot)
  const hx = Math.cos(hotAngle) * ringR;
  const hy = Math.sin(hotAngle) * ringR;
  const outerRad = ringR * (2.35 + 0.35 * blur);
  const haloGrad = gctx.createRadialGradient(
    hx * 0.22,
    hy * 0.22,
    ringR * 0.78,
    0,
    0,
    Math.max(20, outerRad),
  );
  haloGrad.addColorStop(0, samplePaletteRgba(colors, 0.15, clamp(0.42 * glowStrength, 0, 0.92)));
  haloGrad.addColorStop(0.32, samplePaletteRgba(colors, 0.48, clamp(0.28 * glowStrength, 0, 0.85)));
  haloGrad.addColorStop(0.68, samplePaletteRgba(colors, 0.82, clamp(0.12 * glowStrength, 0, 0.7)));
  haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  gctx.fillStyle = haloGrad;
  gctx.fillRect(-R, -R, D, D);

  // 1b. Chromatically dispersed prismatic rings (each palette colour slightly offset around the limb)
  const nColors = Math.max(2, colors.length);
  for (let c = 0; c < nColors; c++) {
    const u = c / (nColors - 1);
    const offsetAngle = hotAngle + (u - 0.5) * 1.4;
    const ox = Math.cos(offsetAngle) * prismShift * (u - 0.5) * 2.1;
    const oy = Math.sin(offsetAngle) * prismShift * (u - 0.5) * 2.1;
    const r = ringR * (1 + (u - 0.5) * 0.075 * spread);
    const alpha = clamp((0.36 + 0.26 * Math.sin(u * Math.PI)) * glowStrength, 0, 0.95);
    gctx.beginPath();
    gctx.arc(ox, oy, Math.max(8, r), 0, Math.PI * 2);
    gctx.strokeStyle = samplePaletteRgba(colors, u, alpha);
    gctx.lineWidth = ringR * (0.14 + 0.06 * blur);
    gctx.stroke();
  }

  // 1c. Sculpted organic corona flares erupting tangentially around the eclipse limb
  for (let i = 0; i < count; i++) {
    const frac = i / Math.max(1, count);
    const phase = i * 1.73 + seed * 0.87;
    const baseAngle =
      frac * Math.PI * 2 + t * (0.14 + (i % 3) * 0.04) + Math.sin(t * 0.4 + phase) * 0.18;
    // Flares near the diamond-ring hot spot surge brighter & longer
    const align = 0.5 + 0.5 * Math.cos(baseAngle - hotAngle);
    const flareLen = ringR * (0.45 + 0.65 * align) * (0.75 + 0.35 * spread);
    const arcSpan = 0.32 + 0.22 * align;
    const fx = Math.cos(baseAngle) * (ringR + flareLen * 0.28);
    const fy = Math.sin(baseAngle) * (ringR + flareLen * 0.28);
    const flareR = Math.max(10, flareLen * (0.7 + arcSpan * 0.4));
    const colU = (frac + 0.15 * Math.sin(t * 0.3 + phase)) % 1;
    const flareAlpha = clamp((0.28 + 0.52 * align) * glowStrength, 0, 0.96);

    gctx.save();
    gctx.translate(fx, fy);
    gctx.rotate(baseAngle + Math.PI / 2);
    gctx.scale(1.65 + 0.4 * spread, 0.55 + 0.2 * blur);
    // Gradient in local flare coordinates around (0, 0) so Canvas 2D does not double-transform it
    const fGrad = gctx.createRadialGradient(0, flareR * 0.28, flareR * 0.05, 0, 0, flareR);
    fGrad.addColorStop(0, samplePaletteRgba(colors, colU < 0 ? colU + 1 : colU, flareAlpha));
    fGrad.addColorStop(0.5, samplePaletteRgba(colors, (colU + 0.25 + 1) % 1, flareAlpha * 0.36));
    fGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    gctx.fillStyle = fGrad;
    gctx.beginPath();
    gctx.arc(0, 0, flareR, 0, Math.PI * 2);
    gctx.fill();
    gctx.restore();
  }

  // 1d. Diamond-ring intense bloom right at `hotAngle` on the limb
  const dRad = ringR * (0.62 + 0.22 * kick);
  const dGrad = gctx.createRadialGradient(hx, hy, 0, hx, hy, Math.max(10, dRad));
  dGrad.addColorStop(0, `rgba(255, 250, 245, ${clamp(0.75 * glowStrength, 0, 0.95).toFixed(3)})`);
  dGrad.addColorStop(0.28, samplePaletteRgba(colors, 0.12, clamp(0.62 * glowStrength, 0, 0.92)));
  dGrad.addColorStop(0.65, samplePaletteRgba(colors, 0.55, clamp(0.24 * glowStrength, 0, 0.8)));
  dGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  gctx.fillStyle = dGrad;
  gctx.fillRect(-R, -R, D, D);

  if (scratch !== null) {
    scratch.ctx.filter = 'none';
    scratch.ctx.restore();
    context.save();
    context.globalCompositeOperation = 'screen';
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(scratch.canvas, -R, -R, D, D);
    context.restore();
  } else {
    context.restore();
  }

  // 2. Velvet dark occulting core (keeps the center clean & dramatic for titles and hero photos)
  context.save();
  const coreGrad = context.createRadialGradient(0, 0, ringR * 0.72, 0, 0, ringR * 1.015);
  coreGrad.addColorStop(0, baseColor);
  coreGrad.addColorStop(0.86, baseColor);
  coreGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = coreGrad;
  context.beginPath();
  context.arc(0, 0, ringR * 1.02, 0, Math.PI * 2);
  context.fill();

  // 3. Razor-sharp optically anti-aliased eclipse limb & diamond-ring arc
  context.globalCompositeOperation = 'screen';
  context.lineCap = 'round';
  const rimGrad = context.createLinearGradient(hx * 1.05, hy * 1.05, -hx * 1.05, -hy * 1.05);
  rimGrad.addColorStop(0, `rgba(255, 252, 246, ${clamp(0.92 * glowStrength, 0, 1).toFixed(3)})`);
  rimGrad.addColorStop(0.22, samplePaletteRgba(colors, 0.15, clamp(0.76 * glowStrength, 0, 0.96)));
  rimGrad.addColorStop(0.55, samplePaletteRgba(colors, 0.55, clamp(0.36 * glowStrength, 0, 0.85)));
  rimGrad.addColorStop(1, samplePaletteRgba(colors, 0.88, clamp(0.14 * glowStrength, 0, 0.6)));

  const rimWidth = Math.max(1.2, minSide * 0.0022);
  // Soft optical AA cushion
  context.beginPath();
  context.arc(0, 0, ringR, 0, Math.PI * 2);
  context.strokeStyle = rimGrad;
  context.globalAlpha = 0.32;
  context.lineWidth = rimWidth * 3.2;
  context.stroke();

  // Crisp luminous rim core
  context.globalAlpha = 1;
  context.lineWidth = rimWidth;
  context.stroke();

  // 4. Subtle anamorphic lens flare streak kissing the diamond-ring hot spot
  const streakLen = ringR * (1.1 + 0.55 * spread) * (0.85 + 0.25 * kick);
  const streakW = Math.max(1.5, minSide * 0.0045);
  context.save();
  context.translate(hx, hy);
  context.rotate(hotAngle + Math.PI / 2);
  const sGrad = context.createLinearGradient(-streakLen, 0, streakLen, 0);
  sGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  sGrad.addColorStop(0.35, samplePaletteRgba(colors, 0.35, clamp(0.22 * glowStrength, 0, 0.7)));
  sGrad.addColorStop(0.5, `rgba(255, 250, 245, ${clamp(0.72 * glowStrength, 0, 0.95).toFixed(3)})`);
  sGrad.addColorStop(0.65, samplePaletteRgba(colors, 0.72, clamp(0.22 * glowStrength, 0, 0.7)));
  sGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = sGrad;
  context.beginPath();
  context.ellipse(0, 0, streakLen, streakW, 0, 0, Math.PI * 2);
  context.fill();
  context.restore();

  context.restore();
}

function cubicPoint(
  x0: number,
  y0: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x1: number,
  y1: number,
  u: number,
): { x: number; y: number } {
  const m = 1 - u;
  const m2 = m * m;
  const u2 = u * u;
  return {
    x: m2 * m * x0 + 3 * m2 * u * c1x + 3 * m * u2 * c2x + u2 * u * x1,
    y: m2 * m * y0 + 3 * m2 * u * c1y + 3 * m * u2 * c2y + u2 * u * y1,
  };
}

function cubicTangent(
  x0: number,
  y0: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x1: number,
  y1: number,
  u: number,
): { x: number; y: number } {
  const m = 1 - u;
  return {
    x: 3 * m * m * (c1x - x0) + 6 * m * u * (c2x - c1x) + 3 * u * u * (x1 - c2x),
    y: 3 * m * m * (c1y - y0) + 6 * m * u * (c2y - c1y) + 3 * u * u * (y1 - c2y),
  };
}

/** The shorter side of the video at which a grain is a pixel */
const GRAIN_MADE_FOR = 1080;
let grainTile: HTMLCanvasElement | OffscreenCanvas | undefined;
const grainPatterns = new WeakMap<BackdropContext, CanvasPattern>();

/**
 * Film grain over all of it, the same at a time however large it is drawn (the preview, a phone, full size).
 * Stamped from a tile made once, its pattern kept for each canvas
 */
function drawGrain(
  context: BackdropContext,
  width: number,
  height: number,
  time: number,
  amount: number,
): void {
  if (grainTile === undefined) {
    const tile =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(128, 128)
        : typeof document !== 'undefined'
        ? Object.assign(document.createElement('canvas'), { width: 128, height: 128 })
        : undefined;
    if (tile === undefined) {
      return;
    }
    const gctx = tile.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (gctx === null) {
      return;
    }
    const img = gctx.createImageData(128, 128);
    let seed = 0x9e3779b9;
    for (let i = 0; i < img.data.length; i += 4) {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x85ebca6b) + 0x27d4eb2d) | 0;
      const v = (seed >>> 24) & 255;
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    gctx.putImageData(img, 0, 0);
    grainTile = tile;
  }
  let pattern = grainPatterns.get(context);
  if (pattern === undefined) {
    const created = context.createPattern(grainTile, 'repeat');
    if (created === null) {
      return;
    }
    grainPatterns.set(context, created);
    pattern = created;
  }
  const frame = Math.floor(time * 24);
  const ox = (frame * 37) % 128;
  const oy = (frame * 61) % 128;
  context.save();
  context.globalCompositeOperation = 'overlay';
  context.globalAlpha = amount * 0.085;
  const size = Math.min(width, height) / GRAIN_MADE_FOR;
  context.scale(size, size);
  context.translate(-ox, -oy);
  context.fillStyle = pattern;
  context.fillRect(ox, oy, width / size, height / size);
  context.restore();
}

function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 0;
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${safeAlpha.toFixed(3)})`;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};
