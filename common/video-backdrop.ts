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

export type BackdropKind = 'aurora' | 'topo' | 'mesh';
export type BackdropPalette = 'wrapped' | 'emerald' | 'coral' | 'lavender' | 'holo';

export const BACKDROP_KINDS: readonly BackdropKind[] = ['aurora', 'topo', 'mesh'];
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
    baseColor: '#111012',
    colors: ['#ff344c', '#ff9e2c', '#68ff96', '#24d8ff', '#3a4dff'],
  },
  emerald: {
    baseColor: '#05110e',
    colors: ['#26e8a8', '#18c698', '#78ffd0', '#18a6c4', '#0e6c58'],
  },
  coral: {
    baseColor: '#16090b',
    colors: ['#ff4a3e', '#ff9238', '#d42c66', '#ffd078', '#ff5c8a'],
  },
  lavender: {
    baseColor: '#0e0918',
    colors: ['#ff3a8a', '#b04eff', '#40e0ff', '#62ffb6', '#7460ff'],
  },
  holo: {
    baseColor: '#0e1018',
    colors: ['#5ef2ff', '#ff70d8', '#94ffa8', '#8e7eff', '#ffd278'],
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
  if (width <= 0 || height <= 0) {
    return;
  }
  const number = (name: BackdropNumber) => backdropNumber(backdrop, name);
  const seed = number('seed');
  const grain = number('grain');
  const { baseColor, colors } = resolvedBackdropColors(backdrop);

  const params: DrawParams = {
    baseColor,
    colors,
    t: time * number('speed') + seed * 1.37,
    intensity: number('intensity'),
    blur: number('blur'),
    count: number('count'),
    scale: number('scale'),
    spread: number('spread'),
    angle: number('angle'),
    seed,
    kick: beatKick(playheadTime, beats),
    bloom:
      bloomOverride !== undefined
        ? clamp(bloomOverride, 0, 1)
        : backdropBloomAt(playheadTime, motions),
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
    case 'aurora':
    default:
      drawAurora(context, width, height, params);
      break;
  }
  context.restore();

  if (grain > 0.01) {
    drawGrain(context, width, height, time, grain);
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

/**
 * Animated luminous topographic contour bands in a full circumscribed rotated square:
 * layered soft glowing terrain bands + crisp harmonic elevation lines spanning edge-to-edge
 * at any angle (-180..180°).
 */
function drawTopo(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick, bloom } =
    p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  const minSide = Math.min(width, height);
  const { D, R } = enterRotatedSquare(context, width, height, angle);

  context.save();
  context.globalCompositeOperation = 'screen';

  // Nebula glow pools
  const g1 = context.createRadialGradient(
    -R * (0.28 + 0.14 * Math.sin(t * 0.35 + seed)),
    -R * (0.45 + 0.08 * Math.cos(t * 0.27 + seed)),
    0,
    -R * 0.28,
    -R * 0.45,
    D * 0.65,
  );
  g1.addColorStop(0, hexToRgba(colors[0], 0.34 * intensity * (0.55 + 0.45 * bloom)));
  g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = g1;
  context.fillRect(-R, -R, D, D);

  const g2 = context.createRadialGradient(
    R * (0.34 + 0.12 * Math.cos(t * 0.31 + seed)),
    R * (0.46 + 0.08 * Math.sin(t * 0.29 + seed)),
    0,
    R * 0.34,
    R * 0.46,
    D * 0.62,
  );
  g2.addColorStop(0, hexToRgba(colors[1 % colors.length], 0.3 * intensity));
  g2.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = g2;
  context.fillRect(-R, -R, D, D);

  const blurPx = Math.round(minSide * 0.006 * Math.max(0, blur - 0.5));
  if (blurPx > 0) {
    context.filter = `blur(${blurPx}px)`;
  }

  const lineAlpha = clamp((0.35 + 0.48 * bloom) * intensity * (1 + 0.15 * kick), 0, 1);
  const steps = 40;
  const lineColor = colors[2 % colors.length] ?? colors[0];
  const fillColor = colors[0];

  const drawFamily = (anchorY: number, dir: number, familyCount: number) => {
    for (let i = 0; i < familyCount; i++) {
      const f = i / Math.max(1, familyCount - 1);
      const pts: Array<{ x: number; y: number }> = [];
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = -R * 1.05 + u * D * 1.05;
        const wave =
          (Math.sin(u * Math.PI * 2.4 + t * 0.62 + i * 0.3 + seed) * D * 0.036 +
            Math.cos(u * Math.PI * 4.1 - t * 0.44 + i * 0.21 + seed) * D * 0.017 +
            Math.sin(u * Math.PI * 6.3 + t * 0.28 - i * 0.15) * D * 0.007) *
          spread;
        const y = anchorY + dir * (i * D * 0.026 * scale) + wave;
        pts.push({ x, y });
      }

      // Soft translucent elevation fill under the outermost contours for dimensional depth
      if (i % 2 === 0) {
        context.fillStyle = hexToRgba(fillColor, lineAlpha * 0.065 * (1 - f * 0.6));
        context.beginPath();
        context.moveTo(pts[0].x, anchorY - dir * D * 0.15);
        for (const pt of pts) {
          context.lineTo(pt.x, pt.y);
        }
        context.lineTo(pts[pts.length - 1].x, anchorY - dir * D * 0.15);
        context.closePath();
        context.fill();
      }

      // Crisp glowing contour ridge
      context.strokeStyle = hexToRgba(
        i % 3 === 0 ? colors[0] : lineColor,
        lineAlpha * (1 - f * 0.58),
      );
      context.lineWidth = Math.max(1, minSide * (0.0032 - f * 0.001) * scale);
      context.beginPath();
      for (let s = 0; s < pts.length; s++) {
        if (s === 0) {
          context.moveTo(pts[s].x, pts[s].y);
        } else {
          context.lineTo(pts[s].x, pts[s].y);
        }
      }
      context.stroke();
    }
  };
  drawFamily(-R * 0.58, 1, count);
  drawFamily(R * 0.58, -1, Math.max(2, count - 1));
  context.filter = 'none';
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
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};
