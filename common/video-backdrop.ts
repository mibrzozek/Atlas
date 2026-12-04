/**
 * Procedural animated video backdrops (Spotify Wrapped–inspired):
 *  - `aurora`: deep matte charcoal + drifting ambient edge-glow + billowing chromatic light ribbons
 *    that automatically soften during spotlight grid scans and bloom on hero reveals.
 *  - `topo`: animated undulating emerald topographic contour waves over obsidian-green glow.
 *  - `mesh`: smoothly morphing organic fluid gradient mesh (coral, lavender, holo, emerald).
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

export interface VideoBackdrop {
  kind: BackdropKind;
  palette?: BackdropPalette;
  /** 0 to 2 (default 1) */
  intensity?: number;
  /** 0.1 to 4 (default 1) */
  speed?: number;
  /** Subtle cinema grain amount, 0 to 1 (default 0.45) */
  grain?: number;
}

export const isBackdropKind = (value: unknown): value is BackdropKind =>
  typeof value === 'string' && (BACKDROP_KINDS as readonly string[]).includes(value);

export const isBackdropPalette = (value: unknown): value is BackdropPalette =>
  typeof value === 'string' && (BACKDROP_PALETTES as readonly string[]).includes(value);

/**
 * Computes how intensely foreground aurora/wave ribbons should bloom at `time` (0.1..1):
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
        // Recede smoothly as camera zooms back out to the grid
        level = lerp(1, 0.0, smoothstep(u / 0.22));
      } else if (u < 0.72) {
        // Stay completely quiet and atmospheric while scanning the grid
        level = 0.0;
      } else {
        // Surge and bloom as the new hero locks, swells, and zooms in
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

/**
 * Draws the procedural animated backdrop onto `context` covering `(0, 0, width, height)`.
 */
export function drawVideoBackdrop(
  context: BackdropContext,
  width: number,
  height: number,
  backdrop: VideoBackdrop,
  time: number,
  beats: readonly number[] = [],
  motions: readonly Motion[] = [],
): void {
  if (width <= 0 || height <= 0) {
    return;
  }
  const intensity = clamp(backdrop.intensity ?? 1, 0, 2);
  const speed = clamp(backdrop.speed ?? 1, 0.1, 4);
  const grain = clamp(backdrop.grain ?? 0.45, 0, 1);
  const t = time * speed;
  const kick = beatKick(time, beats);
  const bloom = backdropBloomAt(time, motions);

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';

  switch (backdrop.kind) {
    case 'topo':
      drawTopo(context, width, height, t, intensity, kick, bloom);
      break;
    case 'mesh':
      drawMesh(context, width, height, backdrop.palette ?? 'coral', t, intensity, kick);
      break;
    case 'aurora':
    default:
      drawAurora(context, width, height, backdrop.palette ?? 'wrapped', t, intensity, kick, bloom);
      break;
  }

  if (grain > 0.01) {
    drawGrain(context, width, height, time, grain);
  }
  context.restore();
}

/**
 * Spotify Wrapped–style chromatic aurora:
 *  - Deep matte charcoal canvas (`#111012`)
 *  - Soft drifting warm ambient edge-glow pools (always present, subtle during grid scans)
 *  - Multi-band chromatic light ribbons (coral -> amber -> mint -> cyan -> violet) rendered with
 *    additive `screen` blending and soft blur, billowing across top & bottom edges and surging on
 *    hero reveals.
 */
function drawAurora(
  context: BackdropContext,
  width: number,
  height: number,
  palette: BackdropPalette,
  t: number,
  intensity: number,
  kick: number,
  bloom: number,
): void {
  // 1. Matte dark base
  context.fillStyle = '#111012';
  context.fillRect(0, 0, width, height);

  // 2. Soft ambient edge-glow pools (warm dusty-rose / magenta / indigo wash)
  const edgeWash = clamp(0.65 + 0.35 * (1 - bloom), 0.4, 1) * intensity;
  const pools: Array<{
    cx: number;
    cy: number;
    r: number;
    color: string;
  }> =
    palette === 'emerald'
      ? [
          {
            cx: width * (0.1 + 0.08 * Math.sin(t * 0.31)),
            cy: height * (0.28 + 0.09 * Math.cos(t * 0.23)),
            r: width * 0.95,
            color: `rgba(18, 125, 92, ${(0.28 * edgeWash).toFixed(3)})`,
          },
          {
            cx: width * (0.92 + 0.07 * Math.cos(t * 0.27)),
            cy: height * (0.72 + 0.08 * Math.sin(t * 0.29)),
            r: width * 1.0,
            color: `rgba(24, 96, 118, ${(0.24 * edgeWash).toFixed(3)})`,
          },
        ]
      : [
          {
            cx: width * (0.04 + 0.08 * Math.sin(t * 0.29)),
            cy: height * (0.24 + 0.1 * Math.cos(t * 0.21)),
            r: width * 0.95,
            color: `rgba(165, 58, 76, ${(0.28 * edgeWash).toFixed(3)})`,
          },
          {
            cx: width * (0.96 + 0.07 * Math.cos(t * 0.25)),
            cy: height * (0.68 + 0.09 * Math.sin(t * 0.27)),
            r: width * 1.05,
            color: `rgba(142, 48, 72, ${(0.26 * edgeWash).toFixed(3)})`,
          },
          {
            cx: width * (0.5 + 0.14 * Math.sin(t * 0.19 + 1.2)),
            cy: height * (0.96 + 0.05 * Math.cos(t * 0.23)),
            r: width * 0.85,
            color: `rgba(74, 44, 110, ${(0.2 * edgeWash).toFixed(3)})`,
          },
        ];

  context.save();
  context.globalCompositeOperation = 'screen';
  for (const p of pools) {
    const grad = context.createRadialGradient(p.cx, p.cy, 0, p.cx, p.cy, p.r);
    grad.addColorStop(0, p.color);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = grad;
    context.fillRect(0, 0, width, height);
  }

  // 3. Undulating chromatic aurora ribbons (vivid separated prism bands across the upper third,
  //    keeping the lower caption zone clean dark matte charcoal like Spotify Wrapped)
  const ribbonAlpha = clamp(bloom * intensity * (1 + 0.16 * kick), 0, 1.35);
  if (ribbonAlpha > 0.02) {
    const blurPx = Math.max(5, Math.round(width * 0.028));
    context.filter = `blur(${blurPx}px)`;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.globalCompositeOperation = 'source-over';

    const prism =
      palette === 'lavender'
        ? [
            { color: 'rgba(255, 58, 138, 0.78)', ox: -0.052, oy: -0.018, w: 1.05 },
            { color: 'rgba(176, 78, 255, 0.80)', ox: -0.018, oy: -0.006, w: 0.95 },
            { color: 'rgba(64, 224, 255, 0.80)', ox: 0.018, oy: 0.008, w: 0.85 },
            { color: 'rgba(98, 255, 182, 0.70)', ox: 0.048, oy: 0.018, w: 0.72 },
          ]
        : [
            { color: 'rgba(255, 52, 76, 0.78)', ox: -0.056, oy: -0.016, w: 1.08 },
            { color: 'rgba(255, 168, 38, 0.74)', ox: -0.028, oy: -0.008, w: 0.92 },
            { color: 'rgba(96, 255, 138, 0.78)', ox: 0.0, oy: 0.0, w: 0.86 },
            { color: 'rgba(36, 214, 255, 0.80)', ox: 0.028, oy: 0.01, w: 0.82 },
            { color: 'rgba(62, 78, 255, 0.78)', ox: 0.052, oy: 0.018, w: 0.74 },
          ];

    // 5 lush sweeping aurora petals arcing diagonally across the upper third behind the hero card
    const upperRibbons = 5;
    for (let i = 0; i < upperRibbons; i++) {
      const frac = i / (upperRibbons - 1);
      const phase = i * 1.25 + 0.3;
      const baseX0 = width * (-0.18 + frac * 0.96 + 0.06 * Math.sin(t * 0.52 + phase));
      const baseY0 = height * (-0.06 + 0.03 * Math.cos(t * 0.44 + phase));
      const baseX1 = width * (0.24 + frac * 0.92 + 0.08 * Math.sin(t * 0.58 + phase + 1.1));
      const baseY1 =
        height * (0.27 + 0.06 * Math.sin(t * 0.64 + phase) - Math.abs(frac - 0.5) * 0.06);
      const cx1 = (baseX0 + baseX1) * 0.5 + width * 0.16 * Math.sin(t * 0.76 + phase + 0.6);
      const cy1 = (baseY0 + baseY1) * 0.5 + height * 0.05 * Math.cos(t * 0.62 + phase);
      const baseWidth = width * (0.048 + 0.014 * Math.sin(t * 0.85 + phase));

      for (const band of prism) {
        const ox = width * band.ox;
        const oy = height * band.oy;
        context.globalAlpha = clamp(ribbonAlpha * (0.72 + 0.24 * Math.sin(t * 0.65 + phase)), 0, 1);
        context.strokeStyle = band.color;
        context.lineWidth = Math.max(2, baseWidth * band.w);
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
 * Animated Spotify Wrapped 2026 topographic contour waves over obsidian-emerald glow.
 */
function drawTopo(
  context: BackdropContext,
  width: number,
  height: number,
  t: number,
  intensity: number,
  kick: number,
  bloom: number,
): void {
  context.fillStyle = '#05110e';
  context.fillRect(0, 0, width, height);

  // Soft emerald nebula glow
  context.save();
  context.globalCompositeOperation = 'screen';
  const g1 = context.createRadialGradient(
    width * (0.25 + 0.12 * Math.sin(t * 0.35)),
    height * (0.14 + 0.06 * Math.cos(t * 0.27)),
    0,
    width * 0.25,
    height * 0.14,
    width * 0.9,
  );
  g1.addColorStop(0, `rgba(38, 232, 168, ${(0.32 * intensity * (0.5 + 0.5 * bloom)).toFixed(3)})`);
  g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = g1;
  context.fillRect(0, 0, width, height);

  const g2 = context.createRadialGradient(
    width * (0.82 + 0.1 * Math.cos(t * 0.31)),
    height * (0.88 + 0.05 * Math.sin(t * 0.29)),
    0,
    width * 0.82,
    height * 0.88,
    width * 0.85,
  );
  g2.addColorStop(0, `rgba(24, 198, 152, ${(0.28 * intensity).toFixed(3)})`);
  g2.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = g2;
  context.fillRect(0, 0, width, height);

  // Undulating topographic contour lines (top & bottom families)
  const lineAlpha = clamp((0.32 + 0.45 * bloom) * intensity * (1 + 0.15 * kick), 0, 1);
  const steps = 28;
  const drawFamily = (anchorY: number, dir: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const f = i / Math.max(1, count - 1);
      context.strokeStyle = `rgba(110, 255, 198, ${(lineAlpha * (1 - f * 0.65)).toFixed(3)})`;
      context.lineWidth = Math.max(1, width * (0.0028 - f * 0.001));
      context.beginPath();
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = u * width;
        const wave =
          Math.sin(u * Math.PI * 2.1 + t * 0.65 + i * 0.28) * height * 0.032 +
          Math.cos(u * Math.PI * 3.7 - t * 0.45 + i * 0.19) * height * 0.015;
        const y = anchorY + dir * (i * height * 0.022) + wave;
        if (s === 0) {
          context.moveTo(x, y);
        } else {
          context.lineTo(x, y);
        }
      }
      context.stroke();
    }
  };
  drawFamily(height * 0.04, 1, 9);
  drawFamily(height * 0.96, -1, 8);
  context.restore();
}

/**
 * Smoothly morphing multi-orb fluid gradient mesh.
 */
function drawMesh(
  context: BackdropContext,
  width: number,
  height: number,
  palette: BackdropPalette,
  t: number,
  intensity: number,
  kick: number,
): void {
  const palettes: Record<BackdropPalette, { bg: string; orbs: string[] }> = {
    wrapped: {
      bg: '#110d14',
      orbs: [
        'rgba(255,68,92,0.55)',
        'rgba(82,235,168,0.48)',
        'rgba(72,118,255,0.52)',
        'rgba(255,186,66,0.42)',
      ],
    },
    coral: {
      bg: '#16090b',
      orbs: [
        'rgba(255,74,62,0.62)',
        'rgba(255,146,56,0.52)',
        'rgba(196,42,96,0.55)',
        'rgba(255,204,112,0.36)',
      ],
    },
    lavender: {
      bg: '#0e0918',
      orbs: [
        'rgba(168,86,255,0.60)',
        'rgba(78,196,255,0.52)',
        'rgba(244,82,172,0.48)',
        'rgba(116,96,255,0.48)',
      ],
    },
    holo: {
      bg: '#0e1018',
      orbs: [
        'rgba(94,242,255,0.52)',
        'rgba(255,112,216,0.52)',
        'rgba(148,255,168,0.48)',
        'rgba(142,126,255,0.50)',
      ],
    },
    emerald: {
      bg: '#05120e',
      orbs: [
        'rgba(28,224,148,0.56)',
        'rgba(22,158,186,0.48)',
        'rgba(128,255,168,0.38)',
        'rgba(14,108,88,0.52)',
      ],
    },
  };
  const chosen = palettes[palette];
  context.fillStyle = chosen.bg;
  context.fillRect(0, 0, width, height);

  context.save();
  context.globalCompositeOperation = 'screen';
  context.globalAlpha = clamp(intensity * (0.85 + 0.15 * kick), 0, 1);
  chosen.orbs.forEach((color, i) => {
    const p = i * 1.67 + 0.5;
    const cx = width * (0.5 + 0.38 * Math.sin(t * (0.34 + i * 0.07) + p));
    const cy = height * (0.5 + 0.36 * Math.cos(t * (0.29 + i * 0.06) + p * 1.3));
    const r = Math.max(width, height) * (0.48 + 0.08 * Math.sin(t * 0.5 + p));
    const grad = context.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, color);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = grad;
    context.fillRect(0, 0, width, height);
  });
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

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};
