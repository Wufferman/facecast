/**
 * Rigs: parts of a model that move or stretch over time (see Rig in types.ts). The evaluation
 * here is pure, shared by the editor, exports and players.
 */
import type { Axis, Rig, RigMotion, RigMotionType, Vec3 } from '../types';
import { trackOr } from './timeline';

export const RIG_TRACKS = ['px', 'py', 'pz', 'rx', 'ry', 'rz', 'stretch'] as const;
export const AXES: Axis[] = ['x', 'y', 'z'];
export const axisIndex = (a: Axis) => (a === 'x' ? 0 : a === 'y' ? 1 : 2);

export const RIG_MOTIONS: Record<RigMotionType, { label: string; hint: string; amount: { label: string; default: number; min: number; max: number }; speed: number }> = {
  breathe: { label: 'Breathe', hint: 'Stretches out and back along the axis, like bellows or lungs.', amount: { label: 'extra stretch (0.3 = 30 %)', default: 0.3, min: 0, max: 3 }, speed: 0.5 },
  float: { label: 'Float', hint: 'Drifts gently back and forth along the axis.', amount: { label: 'distance (scene units)', default: 0.02, min: 0, max: 1 }, speed: 0.4 },
  bounce: { label: 'Bounce', hint: 'Hops along the axis and lands, again and again.', amount: { label: 'height (scene units)', default: 0.04, min: 0, max: 1 }, speed: 1 },
  wiggle: { label: 'Wiggle', hint: 'Rocks around the axis.', amount: { label: 'degrees', default: 8, min: 0, max: 90 }, speed: 1.5 },
  spin: { label: 'Spin', hint: 'Turns around the axis (speed = turns per second).', amount: { label: 'unused', default: 0, min: 0, max: 0 }, speed: 0.25 },
  shake: { label: 'Shake', hint: 'Small fast jitter along the axis (vibration, a phone ringing).', amount: { label: 'distance (scene units)', default: 0.006, min: 0, max: 0.2 }, speed: 12 },
};
export const RIG_MOTION_TYPES = Object.keys(RIG_MOTIONS) as RigMotionType[];

const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const vec = (v: unknown, d: Vec3): Vec3 => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as Vec3) : d);

export function fillMotion(m: Partial<RigMotion>): RigMotion {
  const type = (RIG_MOTION_TYPES as string[]).includes(m.type as string) ? (m.type as RigMotionType) : 'float';
  const info = RIG_MOTIONS[type];
  return { type, amount: clamp(m.amount, info.amount.min, info.amount.max, info.amount.default), speed: clamp(m.speed, 0, 60, info.speed), delay: clamp(m.delay, 0, 600, 0) };
}

/** Fills defaults for fields older or hand-written documents may lack. */
export function fillRig(r: Partial<Rig>): Rig {
  const zone: [number, number] = Array.isArray(r.zone) && r.zone.length === 2 ? [Math.min(r.zone[0], r.zone[1]), Math.max(r.zone[0], r.zone[1])] : [0, 0];
  return {
    id: r.id ?? 'rig',
    name: r.name ?? 'Motion',
    kind: r.kind === 'stretch' ? 'stretch' : 'move',
    parts: (r.parts ?? []).filter((p) => p && typeof p.meshKey === 'number'),
    ...(r.object ? { object: r.object } : {}),
    axis: AXES.includes(r.axis as Axis) ? (r.axis as Axis) : 'y',
    pivot: vec(r.pivot, [0, 0, 0]),
    zone,
    anchor: r.anchor === 'center' || r.anchor === 'end' ? r.anchor : 'start',
    offset: vec(r.offset, [0, 0, 0]),
    rotation: vec(r.rotation, [0, 0, 0]),
    stretch: clamp(r.stretch, 0.01, 20, 1),
    motion: (r.motion ?? []).map(fillMotion),
    tracks: r.tracks ?? {},
  };
}

export interface RigPose {
  offset: Vec3;
  /** Degrees. */
  rotation: Vec3;
  stretch: number;
}

/** Keyframes and looping motions at time t. */
export function rigAt(r: Rig, t: number): RigPose {
  const tr = r.tracks;
  const offset: Vec3 = [trackOr(tr, 'px', t, r.offset[0]), trackOr(tr, 'py', t, r.offset[1]), trackOr(tr, 'pz', t, r.offset[2])];
  const rotation: Vec3 = [trackOr(tr, 'rx', t, r.rotation[0]), trackOr(tr, 'ry', t, r.rotation[1]), trackOr(tr, 'rz', t, r.rotation[2])];
  let stretch = trackOr(tr, 'stretch', t, r.stretch);
  const k = axisIndex(r.axis);
  for (const m of r.motion) {
    const tt = t - m.delay;
    if (tt < 0) continue;
    const phase = 2 * Math.PI * m.speed * tt;
    switch (m.type) {
      case 'breathe':
        // Starts at rest, eases out to full and back.
        stretch *= 1 + m.amount * (0.5 - 0.5 * Math.cos(phase));
        break;
      case 'float':
        offset[k] += m.amount * Math.sin(phase);
        break;
      case 'bounce':
        offset[k] += m.amount * Math.abs(Math.sin(phase / 2));
        break;
      case 'wiggle':
        rotation[k] += m.amount * Math.sin(phase);
        break;
      case 'spin':
        rotation[k] += 360 * m.speed * tt;
        break;
      case 'shake':
        // Two frequencies so it doesn't read as a plain sine.
        offset[k] += m.amount * (0.7 * Math.sin(phase) + 0.3 * Math.sin(phase * 2.37 + 1));
        break;
    }
  }
  return { offset, rotation, stretch: Math.max(0.01, stretch) };
}

/** True when the rig changes over time (otherwise it is applied once). */
export const rigAnimated = (r: Rig) => r.motion.length > 0 || RIG_TRACKS.some((k) => (r.tracks[k]?.length ?? 0) > 0);

/**
 * Where a coordinate along the axis ends up when the zone [a, b] stretches by s, with the given
 * end staying put. Linear inside the zone, a shift beyond it.
 */
export function stretchCoord(c: number, a: number, b: number, s: number, anchor: Rig['anchor']): number {
  if (anchor === 'start') return c < a ? c : c > b ? c + (b - a) * (s - 1) : a + (c - a) * s;
  if (anchor === 'end') return c > b ? c : c < a ? c - (b - a) * (s - 1) : b - (b - c) * s;
  const m = (a + b) / 2;
  return c < a ? c - (m - a) * (s - 1) : c > b ? c + (b - m) * (s - 1) : m + (c - m) * s;
}

/** Unique name. */
export function nextRigName(rigs: { name: string }[], base: string): string {
  if (!rigs.some((r) => r.name === base)) return base;
  let i = 2;
  while (rigs.some((r) => r.name === `${base} ${i}`)) i++;
  return `${base} ${i}`;
}
