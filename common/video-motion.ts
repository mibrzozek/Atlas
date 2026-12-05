/**
 * Motions: behaviours put on objects of a video for a stretch of time, as a filter is put on a photo.
 * Entrances bring an object in at the start of the stretch (it is not seen before), exits take it out at
 * the end (it is not seen after), and the others move it all through (jiggle, float...). Each has a
 * strength and a speed; several objects can be given a stagger, so they move one after another, in the
 * order they were chosen. What they do to an object at a time is `motionAt`.
 */

export type MotionKind =
  | 'pop-in'
  | 'drop-in'
  | 'slide-in'
  | 'fade-in'
  | 'jiggle'
  | 'float'
  | 'wave'
  | 'breathe'
  | 'pulse'
  | 'shake'
  | 'spin'
  | 'hide'
  | 'spotlight'
  | 'pop-out'
  | 'fly-out'
  | 'fade-out';

export type MotionGroup = 'enter' | 'during' | 'exit';

export const MOTION_KINDS: readonly {
  kind: MotionKind;
  name: string;
  group: MotionGroup;
  detail: string;
}[] = [
  { kind: 'pop-in', name: 'Pop in', group: 'enter', detail: 'Grows in with a little bounce' },
  { kind: 'drop-in', name: 'Drop in', group: 'enter', detail: 'Falls into place' },
  { kind: 'slide-in', name: 'Slide in', group: 'enter', detail: 'Slides in from the side' },
  { kind: 'fade-in', name: 'Fade in', group: 'enter', detail: 'Appears softly' },
  { kind: 'jiggle', name: 'Jiggle', group: 'during', detail: 'Wobbles from side to side' },
  { kind: 'float', name: 'Float', group: 'during', detail: 'Bobs gently up and down' },
  {
    kind: 'wave',
    name: 'Wave',
    group: 'during',
    detail: 'A swell passes under them, one after another, and they bob',
  },
  { kind: 'breathe', name: 'Breathe', group: 'during', detail: 'Grows and shrinks slowly' },
  {
    kind: 'pulse',
    name: 'Pulse on the beat',
    group: 'during',
    detail: 'Jumps a little on every beat',
  },
  { kind: 'shake', name: 'Shake', group: 'during', detail: 'Trembles' },
  { kind: 'spin', name: 'Spin', group: 'during', detail: 'Turns round' },
  { kind: 'hide', name: 'Hide', group: 'during', detail: 'Out of sight for a while' },
  {
    kind: 'spotlight',
    name: 'Spotlight grid',
    group: 'during',
    detail: 'A glowing focus sweeps across the grid, swells one hero tile, and fades the rest away',
  },
  { kind: 'pop-out', name: 'Pop out', group: 'exit', detail: 'Shrinks away' },
  { kind: 'fly-out', name: 'Fly out', group: 'exit', detail: 'Flies off upwards' },
  { kind: 'fade-out', name: 'Fade out', group: 'exit', detail: 'Disappears softly' },
];

export const isMotionKind = (kind: unknown): kind is MotionKind =>
  MOTION_KINDS.some((m) => m.kind === kind);

export const groupOf = (kind: MotionKind): MotionGroup =>
  MOTION_KINDS.find((m) => m.kind === kind)!.group;

export interface Motion {
  id: string;
  kind: MotionKind;
  /** The objects it moves, in the order they were chosen (the order of the stagger) */
  targets: string[];
  /** When it begins, and how long it lasts, in seconds of the video */
  start: number;
  length: number;
  /** How much: 1 is as designed, 0 nothing, 2 twice as much */
  strength: number;
  /** How fast: 1 is as designed */
  speed: number;
  /** How much later each next object begins, in seconds */
  stagger: number;
  /** The object a `spotlight` ends on (`heroOf`) */
  focus?: string;
  /** Optional previous hero id for chained `spotlight` sweeps: fades the grid back in from it */
  from?: string;
  /** Optional hold duration (seconds) after `spotlight` finishes zooming in, keeping hero uncropped & isolated */
  hold?: number;
  /** Optional semantic tag (e.g. "grid-entrance") for stable Director targeting */
  tag?: string;
}

/** The object a spotlight ends on: the one chosen, or else the middle one of what it moves */
export const heroOf = (motion: Pick<Motion, 'targets' | 'focus'>): string | undefined =>
  motion.focus ?? motion.targets[Math.floor(motion.targets.length / 2)];

/** Spatial bounds of an object needed by spatial motions like `spotlight` */
export interface MotionBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What motions do to an object: moved by a part of its size, scaled and turned around its middle, faded */
export interface MotionTransform {
  /** Moved across and down, in widths and heights of the object */
  dx: number;
  dy: number;
  scale: number;
  /** Turned, in degrees */
  rotation: number;
  /** How much it is seen: 0 to 1 */
  opacity: number;
  /** Optional 0..1 uncrop progress (expands a cropped image symmetrically around its center to full frame) */
  uncrop?: number;
}

export const STILL: MotionTransform = { dx: 0, dy: 0, scale: 1, rotation: 0, opacity: 1 };

/** How long an entrance or an exit takes, at speed 1 */
const ENTRANCE_TIME = 0.6;
/** How long everything takes to come back after a spotlight */
const RETURN_TIME = 0.6;
/** How long a motion that lasts takes to come and to go: it never starts or stops with a jolt */
const RAMP_TIME = 0.15;
/** When the crest of a wave is under an object, after its part of the wave began, at speed 1 */
const WAVE_CREST = 0.6;
/** How wide a wave's crest is, in seconds */
const WAVE_WIDTH = 0.35;
/** How long an object is moved by one wave: lifted, then bobbing until it rests */
const WAVE_TIME = 4;
/** How long the crest takes to cross everything a wave moves */
const WAVE_CROSSING = 2.4;

/** When a wave's crest is under the middle one of what it moves, in seconds of the video */
export function crestOf(
  wave: Pick<Motion, 'start' | 'speed' | 'stagger'> & { targets: readonly string[] },
): number {
  return (
    wave.start +
    WAVE_CREST / Math.max(0.1, wave.speed) +
    (wave.stagger * (wave.targets.length - 1)) / 2
  );
}

/**
 * Waves through objects, `targets` in the order the crest reaches them: one a swell, its crest under the
 * middle one at that time (in seconds of the video)
 */
export function wavesAt(
  swells: readonly number[],
  targets: readonly string[],
  newId: () => string,
  strength = 1,
): Motion[] {
  const stagger = targets.length > 1 ? WAVE_CROSSING / (targets.length - 1) : 0;
  const toMiddle = crestOf({ start: 0, speed: 1, stagger, targets });
  return swells
    .filter((swell) => swell >= toMiddle)
    .map((swell) => ({
      id: newId(),
      kind: 'wave',
      targets: [...targets],
      start: swell - toMiddle,
      length: WAVE_CROSSING + WAVE_TIME,
      strength,
      speed: 1,
      stagger,
    }));
}

/** Where the middles of everything a spotlight moves are */
export interface SpotlightBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * What all the motions of an object do to it at a time, combined: moves added, scales and opacities
 * multiplied. `beats` are the beats of the music, in seconds of the video. `poses` supplies spatial
 * positions for grid-aware motions like `spotlight`.
 */
export function motionAt(
  motions: readonly Motion[],
  id: string,
  time: number,
  beats: readonly number[] = [],
  poses?: ReadonlyMap<string, MotionBox>,
  spotlightBoundsCache?: Map<string, SpotlightBounds>,
): MotionTransform {
  const result = { ...STILL };
  for (const motion of motions) {
    const place = motion.targets.indexOf(id);
    if (place === -1) {
      continue;
    }
    if (motion.kind === 'spotlight') {
      if (isTakenOver(motion, motions, time)) {
        continue;
      }
      const one = spotlightAt(motion, id, time - motion.start, poses, spotlightBoundsCache);
      result.dx += one.dx;
      result.dy += one.dy;
      result.scale *= one.scale;
      result.rotation += one.rotation;
      result.opacity *= one.opacity;
      if (one.uncrop !== undefined && one.uncrop > (result.uncrop ?? 0)) {
        result.uncrop = one.uncrop;
      }
      continue;
    }
    const start = motion.start + place * motion.stagger;
    const end = motion.start + motion.length;
    const one = motionOf(motion, time - start, Math.max(0, end - start), time, beats);
    result.dx += one.dx;
    result.dy += one.dy;
    result.scale *= one.scale;
    result.rotation += one.rotation;
    result.opacity *= one.opacity;
  }
  return result;
}

/** Whether the spotlight that goes on from a spotlight's hero has begun: from then on it is that one's */
const isTakenOver = (motion: Motion, motions: readonly Motion[], time: number): boolean =>
  motions.some(
    (next) =>
      next.kind === 'spotlight' &&
      next.from !== undefined &&
      next.from === heroOf(motion) &&
      next.start > motion.start &&
      next.start <= time,
  );

function spotlightHalo(
  cx: number,
  cy: number,
  px: number,
  py: number,
  radius: number,
  pitch: number,
  strength: number,
): MotionTransform {
  const dist = Math.hypot(cx - px, cy - py);
  const g = Math.exp(-((dist / radius) ** 2));
  const scale = lerp(0.62, 1 + 0.35 * strength, g);
  const opacity = lerp(0.12, 1, Math.pow(g, 0.85));
  const rep = dist > 1e-3 ? 0.14 * strength * g * Math.min(1, dist / pitch) : 0;
  return {
    ...STILL,
    dx: dist > 1e-3 ? (rep * (cx - px)) / dist : 0,
    dy: dist > 1e-3 ? (rep * (cy - py)) / dist : 0,
    scale,
    opacity,
  };
}

/**
 * When the parts of a spotlight end, as parts of its length: the grid back from the hero before (only of
 * one that comes after another), the sweep across it, and the hero swelling; then it is alone
 */
export const spotlightPhases = (isChained: boolean) =>
  isChained
    ? { emergeEnd: 0.24, sweepEnd: 0.66, swellEnd: 0.84 }
    : { emergeEnd: 0, sweepEnd: 0.56, swellEnd: 0.8 };

/**
 * Spatial "Spotify Wrapped" spotlight wave across a grid of tiles:
 *  - When `from` is set, starts with Phase 0 (0..0.24): re-emerges the dim grid around `from` in
 *    lockstep with the camera zooming back out from the previous hero.
 *  1. Sweep: a circular magnification + brightness halo glides across the grid toward `focus`.
 *  2. Lock & Swell: `focus` balloons large (~2.15x) while immediate neighbors part gently.
 *  3. Solo Isolation: non-focus tiles fade cleanly to 0 while `focus` settles into the camera zoom.
 *  4. Hold: it stays so for `hold` seconds, then everything comes back to how it was (`RETURN_TIME`), unless
 *     another spotlight goes on from this hero (`isTakenOver`).
 */
function spotlightAt(
  motion: Motion,
  id: string,
  into: number,
  poses?: ReadonlyMap<string, MotionBox>,
  boundsCache?: Map<string, SpotlightBounds>,
): MotionTransform {
  const { length, strength, targets } = motion;
  if (into < 0 || length <= 0 || poses === undefined) {
    return STILL;
  }
  const focusId = heroOf(motion);
  const heroBox = focusId !== undefined ? poses.get(focusId) : undefined;
  const myBox = poses.get(id);
  if (heroBox === undefined || myBox === undefined) {
    return STILL;
  }
  const isHero = id === focusId;
  // Alone and whole while it is held, then the others come back as it takes its shape again
  if (into > length) {
    const back = smoothstep(
      Math.min(1, Math.max(0, (into - length - (motion.hold ?? 0)) / RETURN_TIME)),
    );
    return isHero ? { ...STILL, uncrop: 1 - back } : { ...STILL, opacity: back };
  }
  const fromId = motion.from;
  const fromBox = fromId !== undefined ? poses.get(fromId) : undefined;

  let bounds = boundsCache?.get(motion.id);
  if (bounds === undefined) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const tid of targets) {
      const b = poses.get(tid);
      if (b === undefined) {
        continue;
      }
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      if (cx < minX) {
        minX = cx;
      }
      if (cx > maxX) {
        maxX = cx;
      }
      if (cy < minY) {
        minY = cy;
      }
      if (cy > maxY) {
        maxY = cy;
      }
    }
    bounds = { minX, minY, maxX, maxY };
    boundsCache?.set(motion.id, bounds);
  }
  const { minX, minY, maxX, maxY } = bounds;
  const gridW = Math.max(1, maxX - minX);
  const gridH = Math.max(1, maxY - minY);
  const hx = heroBox.x + heroBox.width / 2;
  const hy = heroBox.y + heroBox.height / 2;
  const cx = myBox.x + myBox.width / 2;
  const cy = myBox.y + myBox.height / 2;
  const pitch = Math.max(heroBox.width, heroBox.height) * 1.35;
  const radius = pitch * 1.65;

  const u = Math.min(1, Math.max(0, into / length));

  const hasFrom = fromBox !== undefined;
  const { emergeEnd, sweepEnd, swellEnd } = spotlightPhases(hasFrom);

  // Phase 0 (chained only): Re-emerge grid around previous hero as camera zooms back out & re-crops it
  if (hasFrom && u <= emergeEnd) {
    const fx = fromBox.x + fromBox.width / 2;
    const fy = fromBox.y + fromBox.height / 2;
    const target = spotlightHalo(cx, cy, fx, fy, radius, pitch, strength);
    const r = smoothstep(u / emergeEnd);
    const wasFrom = id === fromId;
    return {
      ...STILL,
      dx: lerp(0, target.dx, r),
      dy: lerp(0, target.dy, r),
      scale: lerp(wasFrom ? 1 : 0.45, target.scale, r),
      opacity: lerp(wasFrom ? 1 : 0, target.opacity, r),
      ...(wasFrom ? { uncrop: 1 - r } : undefined),
    };
  }

  // Phase 1: Curved spotlight sweep across the grid
  if (u <= sweepEnd) {
    const s = smoothstep((u - emergeEnd) / (sweepEnd - emergeEnd));
    let p0x: number;
    let p0y: number;
    let p1x: number;
    let p1y: number;
    if (hasFrom) {
      p0x = fromBox.x + fromBox.width / 2;
      p0y = fromBox.y + fromBox.height / 2;
      const midX = (p0x + hx) / 2;
      const midY = (p0y + hy) / 2;
      const dx = hx - p0x;
      const dy = hy - p0y;
      const chord = Math.hypot(dx, dy);
      const gridCx = (minX + maxX) / 2;
      const gridCy = (minY + maxY) / 2;
      // Bow perpendicular to the chord, nudged toward the grid interior so the halo scans across tiles
      const nx = chord > 1e-3 ? -dy / chord : 0;
      const ny = chord > 1e-3 ? dx / chord : -1;
      const toCenter = (gridCx - midX) * nx + (gridCy - midY) * ny;
      const sign = toCenter >= 0 ? 1 : -1;
      const bow = Math.max(pitch * 1.1, chord * 0.28) * sign;
      p1x = Math.min(maxX, Math.max(minX, midX + nx * bow));
      p1y = Math.min(maxY, Math.max(minY, midY + ny * bow));
    } else {
      p0x = minX + 0.52 * gridW;
      p0y = minY + 0.84 * gridH;
      p1x = minX + 0.24 * gridW;
      p1y = minY + 0.42 * gridH;
    }
    const inv = 1 - s;
    const px = inv * inv * p0x + 2 * inv * s * p1x + s * s * hx;
    const py = inv * inv * p0y + 2 * inv * s * p1y + s * s * hy;
    return spotlightHalo(cx, cy, px, py, radius, pitch, strength);
  }

  const dist = Math.hypot(cx - hx, cy - hy);
  const g = Math.exp(-((dist / radius) ** 2));
  const dirX = dist > 1e-3 ? (cx - hx) / dist : 0;
  const dirY = dist > 1e-3 ? (cy - hy) / dist : 0;
  const haloScale = lerp(0.62, 1 + 0.35 * strength, g);
  const haloOpacity = lerp(0.12, 1, Math.pow(g, 0.85));
  const swellPeak = 1 + 1.15 * strength;

  // Phase 2: Lock-on & hero swell
  if (u <= swellEnd) {
    const p = smoothstep((u - sweepEnd) / (swellEnd - sweepEnd));
    if (isHero) {
      return { ...STILL, scale: lerp(1 + 0.35 * strength, swellPeak, cubicOut(p)), opacity: 1 };
    }
    const rep = lerp(0.14, 0.45, p) * strength * g * Math.min(1, dist / pitch);
    return {
      ...STILL,
      dx: rep * dirX,
      dy: rep * dirY,
      scale: lerp(haloScale, 0.72 * g + 0.55 * (1 - g), p),
      opacity: lerp(haloOpacity, lerp(0.08, 0.55, g), p),
    };
  }

  // Phase 3: Solo isolation, settle into camera zoom, and smoothly uncrop hero to full frame
  const q = cubicOut((u - swellEnd) / (1 - swellEnd));
  if (isHero) {
    return { ...STILL, scale: lerp(swellPeak, 1, q), opacity: 1, uncrop: q };
  }
  const rep = lerp(0.45, 0.65, q) * strength * g * Math.min(1, dist / pitch);
  return {
    ...STILL,
    dx: rep * dirX,
    dy: rep * dirY,
    scale: lerp(0.72 * g + 0.55 * (1 - g), 0.45, q),
    opacity: lerp(lerp(0.08, 0.55, g), 0, q),
  };
}

const smoothstep = (t: number) => t * t * (3 - 2 * t);

/** One motion, `into` seconds after it began for this object, lasting `length` for it */
function motionOf(
  motion: Motion,
  into: number,
  length: number,
  time: number,
  beats: readonly number[],
): MotionTransform {
  const { kind, strength } = motion;
  const speed = Math.max(0.1, motion.speed);
  const group = groupOf(kind);
  const duration = Math.min(ENTRANCE_TIME / speed, Math.max(length, 1e-6));

  if (group === 'enter') {
    if (into < 0) {
      return { ...STILL, opacity: 0 };
    }
    const t = Math.min(1, into / duration);
    switch (kind) {
      case 'pop-in':
        return {
          ...STILL,
          scale: lerp(1 - 0.85 * strength, 1, backOut(t)),
          opacity: Math.min(1, t * 3),
        };
      case 'drop-in':
        return { ...STILL, dy: -1.2 * strength * (1 - bounceOut(t)), opacity: Math.min(1, t * 4) };
      case 'slide-in':
        return { ...STILL, dx: -1.2 * strength * (1 - cubicOut(t)), opacity: Math.min(1, t * 2) };
      default:
        return { ...STILL, opacity: cubicOut(t) };
    }
  }

  if (group === 'exit') {
    const left = length - into;
    if (into < 0 || left > duration) {
      return STILL;
    }
    if (left <= 0) {
      return { ...STILL, opacity: 0 };
    }
    const t = 1 - left / duration;
    switch (kind) {
      case 'pop-out':
        return {
          ...STILL,
          scale: lerp(1, 1 - 0.9 * strength, cubicIn(t)),
          opacity: 1 - cubicIn(t),
        };
      case 'fly-out':
        return { ...STILL, dy: -2 * strength * cubicIn(t), opacity: 1 - t * t };
      default:
        return { ...STILL, opacity: 1 - cubicOut(t) };
    }
  }

  // Lasting motions, eased in and out at their ends
  if (into < 0 || into > length) {
    return STILL;
  }
  const ramp = Math.min(1, into / RAMP_TIME, (length - into) / RAMP_TIME);
  const s = strength * ramp;
  const phase = into * speed;
  switch (kind) {
    case 'jiggle':
      return {
        ...STILL,
        rotation: 4 * s * Math.sin(phase * Math.PI * 2 * 3),
        scale: 1 + 0.015 * s * Math.sin(phase * Math.PI * 2 * 6),
      };
    case 'float':
      return { ...STILL, dy: 0.04 * s * Math.sin(phase * Math.PI * 2 * 0.5) };
    case 'wave': {
      // Lifted and tipped forwards as the crest passes under it, into the trough behind it, then bobbing
      // as the water settles
      const t = phase - WAVE_CREST;
      const crest = Math.exp(-((t / WAVE_WIDTH) ** 2));
      const bob = t > 0 ? -Math.exp(-t / 1.4) * Math.sin((t * Math.PI * 2) / 1.3) * 0.3 : 0;
      return {
        ...STILL,
        dy: -0.12 * s * (crest + bob),
        rotation: -6 * s * (t / WAVE_WIDTH) * crest,
      };
    }
    case 'breathe':
      return { ...STILL, scale: 1 + 0.04 * s * Math.sin(phase * Math.PI * 2 * 0.35) };
    case 'shake':
      return {
        ...STILL,
        dx: 0.015 * s * (Math.sin(phase * 71) * 0.6 + Math.sin(phase * 113) * 0.4),
        dy: 0.015 * s * (Math.sin(phase * 89 + 1) * 0.6 + Math.sin(phase * 131 + 2) * 0.4),
      };
    case 'spin':
      return { ...STILL, rotation: 360 * phase * 0.25 * Math.min(1, s) };
    case 'hide':
      return { ...STILL, opacity: 1 - Math.min(1, s) };
    case 'pulse': {
      // A jump on the last beat that has sounded, fading before the next; without music, twice a second
      const last = lastBeat(time, beats) ?? Math.floor(time * 2) / 2;
      const since = time - last;
      return { ...STILL, scale: 1 + 0.08 * s * Math.exp(-since * 9 * speed) };
    }
    default:
      return STILL;
  }
}

function lastBeat(time: number, beats: readonly number[]): number | undefined {
  let last: number | undefined;
  for (const beat of beats) {
    if (beat > time) {
      break;
    }
    last = beat;
  }
  return last;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const cubicOut = (t: number) => 1 - Math.pow(1 - t, 3);
const cubicIn = (t: number) => t * t * t;

/** Past the end a little, and back: the bounce of a pop */
function backOut(t: number): number {
  const c = 1.70158;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
}

/** A ball dropped on the floor */
function bounceOut(t: number): number {
  const n = 7.5625;
  const d = 2.75;
  if (t < 1 / d) {
    return n * t * t;
  }
  if (t < 2 / d) {
    const u = t - 1.5 / d;
    return n * u * u + 0.75;
  }
  if (t < 2.5 / d) {
    const u = t - 2.25 / d;
    return n * u * u + 0.9375;
  }
  const u = t - 2.625 / d;
  return n * u * u + 0.984375;
}
