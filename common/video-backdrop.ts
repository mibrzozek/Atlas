/**
 * Procedural animated video backdrops (Spotify Wrapped–inspired):
 *  - `aurora`: deep matte charcoal + drifting ambient edge-glow + billowing chromatic light ribbons
 *    that automatically soften during spotlight grid scans and bloom on hero reveals.
 *  - `topo`: animated undulating topographic contour waves over deep nebula glow.
 *  - `mesh`: smoothly morphing organic fluid gradient mesh.
 *
 * 100% deterministic at any timestamp `time`: live 60fps preview, contact strips, and MP4 export
 * render pixel-identically.
 */
import { Motion } from './video-motion';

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
    colors: ['#ff344c', '#ffa826', '#60ff8a', '#24d6ff', '#3e4eff'],
  },
  emerald: {
    baseColor: '#05110e',
    colors: ['#26e8a8', '#18c698', '#6effc6', '#169eba', '#0e6c58'],
  },
  coral: {
    baseColor: '#16090b',
    colors: ['#ff4a3e', '#ff9238', '#c42a60', '#ffcc70', '#ff5c8a'],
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
  /** Glow / brightness strength, 0 to 2 (default 1) */
  intensity?: number;
  /** Animation speed multiplier, 0.1 to 4 (default 1) */
  speed?: number;
  /** Softness / blur multiplier, 0 to 2 (default 1) */
  blur?: number;
  /** Element count (ribbons / contour lines / blobs), 2 to 12 */
  count?: number;
  /** Stroke thickness / orb size multiplier, 0.3 to 2.5 (default 1) */
  scale?: number;
  /** Prism separation / wave amplitude / orbit spread, 0 to 2 (default 1) */
  spread?: number;
  /** Orientation rotation in degrees, -180 to 180 (default 0) */
  angle?: number;
  /** Subtle cinema grain amount, 0 to 1 (default 0.45) */
  grain?: number;
  /** Phase seed for variations, 0 to 999 (default 0) */
  seed?: number;
}

export const isBackdropKind = (value: unknown): value is BackdropKind =>
  typeof value === 'string' && (BACKDROP_KINDS as readonly string[]).includes(value);

export const isBackdropPalette = (value: unknown): value is BackdropPalette =>
  typeof value === 'string' && (BACKDROP_PALETTES as readonly string[]).includes(value);

export const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value);

/** Resolves effective base colour and palette colours for a `VideoBackdrop` */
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
    baseColor,
    colors: custom.length >= 2 ? custom : [...preset.colors],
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
    const hasFrom = typeof m.from === 'string' && m.from.length > 0;
    let level: number;
    if (hasFrom) {
      if (u < 0.22) {
        level = lerp(1, 0.0, smoothstep(u / 0.22));
      } else if (u < 0.72) {
        level = 0.0;
      } else {
        level = lerp(0.0, 1, smoothstep((u - 0.72) / 0.28));
      }
    } else if (u < 0.68) {
      level = 0.0;
    } else {
      level = lerp(0.0, 1, smoothstep((u - 0.68) / 0.32));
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
): void {
  if (width <= 0 || height <= 0) {
    return;
  }
  const intensity = clamp(backdrop.intensity ?? 1, 0, 2);
  const speed = clamp(backdrop.speed ?? 1, 0.1, 4);
  const blur = clamp(backdrop.blur ?? 1, 0, 2);
  const defaultCount = backdrop.kind === 'topo' ? 9 : backdrop.kind === 'mesh' ? 4 : 5;
  const count = Math.round(clamp(backdrop.count ?? defaultCount, 2, 12));
  const scale = clamp(backdrop.scale ?? 1, 0.3, 2.5);
  const spread = clamp(backdrop.spread ?? 1, 0, 2);
  const angle = clamp(backdrop.angle ?? 0, -180, 180);
  const grain = clamp(backdrop.grain ?? 0.45, 0, 1);
  const seed = clamp(backdrop.seed ?? 0, 0, 999);
  const { baseColor, colors } = resolvedBackdropColors(backdrop);

  const params: DrawParams = {
    baseColor,
    colors,
    t: time * speed + seed * 1.37,
    intensity,
    blur,
    count,
    scale,
    spread,
    angle,
    seed,
    kick: beatKick(time, beats),
    bloom:
      bloomOverride !== undefined ? clamp(bloomOverride, 0, 1) : backdropBloomAt(time, motions),
  };

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';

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

  if (grain > 0.01) {
    drawGrain(context, width, height, time, grain);
  }
  context.restore();
}

/**
 * Spotify Wrapped–style chromatic aurora:
 *  - Matte dark base + drifting warm ambient edge-glow pools
 *  - Multi-band chromatic light ribbons rendered with separated prism offsets and soft blur
 */
function drawAurora(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick, bloom } =
    p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  // Soft ambient edge-glow pools derived from palette colors
  const edgeWash = clamp(0.65 + 0.35 * (1 - bloom), 0.4, 1) * intensity;
  const c0 = colors[0];
  const cLast = colors[colors.length - 1];
  const cMid = colors[Math.floor(colors.length / 2)];
  const pools = [
    {
      cx: width * (0.04 + 0.08 * Math.sin(t * 0.29 + seed)),
      cy: height * (0.24 + 0.1 * Math.cos(t * 0.21 + seed)),
      r: width * 0.95,
      color: hexToRgba(c0, 0.22 * edgeWash),
    },
    {
      cx: width * (0.96 + 0.07 * Math.cos(t * 0.25 + seed * 0.7)),
      cy: height * (0.68 + 0.09 * Math.sin(t * 0.27 + seed * 0.7)),
      r: width * 1.05,
      color: hexToRgba(c0, 0.19 * edgeWash),
    },
    {
      cx: width * (0.5 + 0.14 * Math.sin(t * 0.19 + 1.2 + seed)),
      cy: height * (0.96 + 0.05 * Math.cos(t * 0.23 + seed)),
      r: width * 0.85,
      color: hexToRgba(cLast, 0.16 * edgeWash),
    },
    {
      cx: width * (0.5 + 0.12 * Math.cos(t * 0.22 + seed)),
      cy: height * (0.1 + 0.05 * Math.sin(t * 0.31 + seed)),
      r: width * 0.75,
      color: hexToRgba(cMid, 0.1 * edgeWash * bloom),
    },
  ];

  context.save();
  context.globalCompositeOperation = 'screen';
  for (const pool of pools) {
    const grad = context.createRadialGradient(pool.cx, pool.cy, 0, pool.cx, pool.cy, pool.r);
    grad.addColorStop(0, pool.color);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = grad;
    context.fillRect(0, 0, width, height);
  }

  // Undulating chromatic aurora ribbons across upper third
  const ribbonAlpha = clamp(bloom * intensity * (1 + 0.16 * kick), 0, 1.35);
  if (ribbonAlpha > 0.02) {
    if (angle !== 0) {
      context.translate(width / 2, height / 2);
      context.rotate((angle * Math.PI) / 180);
      context.translate(-width / 2, -height / 2);
    }
    const blurPx = Math.round(width * 0.028 * blur);
    context.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.globalCompositeOperation = 'source-over';

    const bandCount = colors.length;
    for (let i = 0; i < count; i++) {
      const frac = count > 1 ? i / (count - 1) : 0.5;
      const phase = i * 1.25 + 0.3 + seed * 0.73;
      const baseX0 = width * (-0.18 + frac * 0.96 + 0.06 * Math.sin(t * 0.52 + phase));
      const baseY0 = height * (-0.06 + 0.03 * Math.cos(t * 0.44 + phase));
      const baseX1 = width * (0.24 + frac * 0.92 + 0.08 * Math.sin(t * 0.58 + phase + 1.1));
      const baseY1 =
        height * (0.27 + 0.06 * Math.sin(t * 0.64 + phase) - Math.abs(frac - 0.5) * 0.06);
      const cx1 = (baseX0 + baseX1) * 0.5 + width * 0.16 * Math.sin(t * 0.76 + phase + 0.6);
      const cy1 = (baseY0 + baseY1) * 0.5 + height * 0.05 * Math.cos(t * 0.62 + phase);
      const baseWidth = width * (0.048 + 0.014 * Math.sin(t * 0.85 + phase)) * scale;

      for (let b = 0; b < bandCount; b++) {
        const bf = bandCount > 1 ? (b / (bandCount - 1)) * 2 - 1 : 0; // -1 .. +1
        const ox = width * 0.054 * bf * spread;
        const oy = height * 0.017 * bf * spread;
        const wMult = 1.06 - (b / Math.max(1, bandCount)) * 0.3;
        context.globalAlpha = clamp(ribbonAlpha * (0.72 + 0.24 * Math.sin(t * 0.65 + phase)), 0, 1);
        context.strokeStyle = hexToRgba(colors[b], 0.78);
        context.lineWidth = Math.max(2, baseWidth * wMult);
        context.beginPath();
        context.moveTo(baseX0 + ox, baseY0 + oy);
        context.quadraticCurveTo(cx1 + ox, cy1 + oy, baseX1 + ox, baseY1 + oy);
        context.stroke();
      }
    }
    context.filter = 'none';
  }
  context.restore();
}

/**
 * Animated topographic contour waves over deep nebula glow.
 */
function drawTopo(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick, bloom } =
    p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  context.save();
  context.globalCompositeOperation = 'screen';
  const g1 = context.createRadialGradient(
    width * (0.25 + 0.12 * Math.sin(t * 0.35 + seed)),
    height * (0.14 + 0.06 * Math.cos(t * 0.27 + seed)),
    0,
    width * 0.25,
    height * 0.14,
    width * 0.9,
  );
  g1.addColorStop(0, hexToRgba(colors[0], 0.32 * intensity * (0.5 + 0.5 * bloom)));
  g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = g1;
  context.fillRect(0, 0, width, height);

  const g2 = context.createRadialGradient(
    width * (0.82 + 0.1 * Math.cos(t * 0.31 + seed)),
    height * (0.88 + 0.05 * Math.sin(t * 0.29 + seed)),
    0,
    width * 0.82,
    height * 0.88,
    width * 0.85,
  );
  g2.addColorStop(0, hexToRgba(colors[1 % colors.length], 0.28 * intensity));
  g2.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = g2;
  context.fillRect(0, 0, width, height);

  if (angle !== 0) {
    context.translate(width / 2, height / 2);
    context.rotate((angle * Math.PI) / 180);
    context.translate(-width / 2, -height / 2);
  }
  const blurPx = Math.round(width * 0.004 * Math.max(0, blur - 0.5));
  if (blurPx > 0) {
    context.filter = `blur(${blurPx}px)`;
  }

  const lineAlpha = clamp((0.35 + 0.45 * bloom) * intensity * (1 + 0.15 * kick), 0, 1);
  const steps = 28;
  const lineColor = colors[2 % colors.length] ?? colors[0];
  const drawFamily = (anchorY: number, dir: number, familyCount: number) => {
    for (let i = 0; i < familyCount; i++) {
      const f = i / Math.max(1, familyCount - 1);
      context.strokeStyle = hexToRgba(lineColor, lineAlpha * (1 - f * 0.62));
      context.lineWidth = Math.max(1, width * (0.0028 - f * 0.0009) * scale);
      context.beginPath();
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = u * width;
        const wave =
          (Math.sin(u * Math.PI * 2.1 + t * 0.65 + i * 0.28 + seed) * height * 0.032 +
            Math.cos(u * Math.PI * 3.7 - t * 0.45 + i * 0.19 + seed) * height * 0.015) *
          spread;
        const y = anchorY + dir * (i * height * 0.022 * scale) + wave;
        if (s === 0) {
          context.moveTo(x, y);
        } else {
          context.lineTo(x, y);
        }
      }
      context.stroke();
    }
  };
  drawFamily(height * 0.04, 1, count);
  drawFamily(height * 0.96, -1, Math.max(2, count - 1));
  context.filter = 'none';
  context.restore();
}

/**
 * Smoothly morphing multi-orb fluid gradient mesh.
 */
function drawMesh(context: BackdropContext, width: number, height: number, p: DrawParams): void {
  const { baseColor, colors, t, intensity, blur, count, scale, spread, angle, seed, kick } = p;
  context.fillStyle = baseColor;
  context.fillRect(0, 0, width, height);

  context.save();
  if (angle !== 0) {
    context.translate(width / 2, height / 2);
    context.rotate((angle * Math.PI) / 180);
    context.translate(-width / 2, -height / 2);
  }
  const blurPx = Math.round(width * 0.025 * Math.max(0, blur - 0.4));
  if (blurPx > 0) {
    context.filter = `blur(${blurPx}px)`;
  }
  context.globalCompositeOperation = 'screen';
  context.globalAlpha = clamp(intensity * (0.85 + 0.15 * kick), 0, 1);
  for (let i = 0; i < count; i++) {
    const color = colors[i % colors.length];
    const phase = i * 1.67 + 0.5 + seed * 0.91;
    const cx = width * (0.5 + 0.36 * spread * Math.sin(t * (0.34 + i * 0.07) + phase));
    const cy = height * (0.5 + 0.34 * spread * Math.cos(t * (0.29 + i * 0.06) + phase * 1.3));
    const r = Math.max(width, height) * (0.46 + 0.08 * Math.sin(t * 0.5 + phase)) * scale;
    const grad = context.createRadialGradient(cx, cy, 0, cx, cy, Math.max(10, r));
    grad.addColorStop(0, hexToRgba(color, 0.62));
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = grad;
    context.fillRect(0, 0, width, height);
  }
  context.filter = 'none';
  context.restore();
}

let grainTile: HTMLCanvasElement | undefined;

/** Deterministic subtle film grain stamped from a tiny cached 128×128 tile */
function drawGrain(
  context: BackdropContext,
  width: number,
  height: number,
  time: number,
  amount: number,
): void {
  if (typeof document === 'undefined') {
    return;
  }
  if (grainTile === undefined) {
    const tile = document.createElement('canvas');
    tile.width = 128;
    tile.height = 128;
    const gctx = tile.getContext('2d');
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
  const pattern = context.createPattern(grainTile, 'repeat');
  if (pattern === null) {
    return;
  }
  const frame = Math.floor(time * 24);
  const ox = (frame * 37) % 128;
  const oy = (frame * 61) % 128;
  context.save();
  context.globalCompositeOperation = 'overlay';
  context.globalAlpha = amount * 0.085;
  context.translate(-ox, -oy);
  context.fillStyle = pattern;
  context.fillRect(ox, oy, width + 128, height + 128);
  context.restore();
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3 ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] : clean;
  const n = parseInt(full, 16);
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
