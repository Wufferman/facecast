/**
 * Camera moves: turn the current view into a timed, cinematic camera move — an orbit, a push
 * in, a crane, a reveal, a close-up or a shot that follows a moving object — as camera keys.
 * Pure math; the caller supplies the starting view and (optionally) what to focus on.
 */
import type { CameraPose } from './timeline';
import { fromSpherical, toSpherical } from './timeline';
import { ease } from './easing';
import type { EaseName } from '../types';

type Vec3 = [number, number, number];

export type CameraMoveKind = 'orbit' | 'push' | 'pull' | 'crane-up' | 'crane-down' | 'truck' | 'reveal' | 'close-up' | 'follow' | 'hold';

export const CAMERA_MOVES: { value: CameraMoveKind; label: string; hint: string }[] = [
  { value: 'orbit', label: 'Orbit', hint: 'Circles around the subject' },
  { value: 'push', label: 'Push in', hint: 'Moves closer — builds attention' },
  { value: 'pull', label: 'Pull out', hint: 'Backs away to show the whole scene' },
  { value: 'crane-up', label: 'Crane up', hint: 'Rises and looks down on the subject' },
  { value: 'crane-down', label: 'Crane down', hint: 'Sinks to a low, heroic angle' },
  { value: 'truck', label: 'Slide sideways', hint: 'Glides past the subject, keeping it in view' },
  { value: 'reveal', label: 'Reveal', hint: 'Starts close at an angle, swings round and back to the full view' },
  { value: 'close-up', label: 'Close-up', hint: 'Moves in to frame the focus object tightly' },
  { value: 'follow', label: 'Follow object', hint: 'Keeps the focus object in frame while it moves' },
  { value: 'hold', label: 'Hold', hint: 'A still shot of the current view' },
];

export interface Focus {
  /** World-space centre of what to look at, at time t. */
  center(t: number): Vec3;
  /** Rough radius of it. */
  radius: number;
}

export interface CameraMoveOptions {
  kind: CameraMoveKind;
  start: number;
  duration: number;
  /** 0–1: how strong the move is (degrees of orbit, how far it pushes…). Default 0.5. */
  amount?: number;
  /** Orbit / truck / reveal direction: 1 = to the right (counter-clockwise from above), -1 = left. */
  direction?: 1 | -1;
  ease?: EaseName;
}

export interface CameraMoveKey {
  t: number;
  pose: CameraPose;
  ease: EaseName;
}

const D2R = Math.PI / 180;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Camera distance that fits a sphere of `radius` in the view (with some margin). */
export function fitDistance(radius: number, fov: number, margin = 1.35) {
  return (radius * margin) / Math.sin((fov * D2R) / 2);
}

/** Spherical offset [r, theta, phi] from target → pose. */
function poseAt(target: Vec3, r: number, theta: number, phi: number, fov: number): CameraPose {
  const p = Math.min(Math.PI - 0.05, Math.max(0.05, phi));
  return { position: fromSpherical([Math.max(0.05, r), theta, p], target), target, fov };
}

/**
 * Keys for a camera move. Long sweeps are split into segments under 180° (camera keys
 * interpolate the short way round); their times follow the chosen easing so the whole move
 * accelerates and settles once, not per segment.
 */
export function cameraMoveKeys(base: CameraPose, o: CameraMoveOptions, focus?: Focus): CameraMoveKey[] {
  const amount = clamp01(o.amount ?? 0.5);
  const dir = o.direction ?? 1;
  const dur = Math.max(0.1, o.duration);
  const easeName = o.ease ?? 'easeInOut';
  const fov = base.fov;
  // Look at the focus — tracking it through the move if it moves — or at the current view's target.
  const target: Vec3 = focus ? focus.center(o.start) : [...base.target];
  // Keys of eased multi-segment moves sit at progress u but at time fraction `timeFrac`.
  let timeFrac: number | null = null;
  const tgt = (u: number): Vec3 => (focus ? focus.center(o.start + dur * (timeFrac ?? u)) : target);
  const [r0, theta0, phi0] = toSpherical(base.position, base.target);
  const r = focus && o.kind !== 'hold' ? Math.max(r0 * 0.5, Math.min(r0, fitDistance(focus.radius, fov, 2.4))) : r0;

  // A move described as a function of progress u ∈ [0, 1] → pose.
  let at: (u: number) => CameraPose;
  let sweep = 0; // radians of orbit, to decide how many keys are needed
  switch (o.kind) {
    case 'orbit': {
      sweep = (30 + amount * 330) * D2R * dir;
      at = (u) => poseAt(tgt(u), r, theta0 + sweep * u, phi0, fov);
      break;
    }
    case 'push':
      at = (u) => poseAt(tgt(u), r * (1 - 0.6 * amount * u), theta0, phi0, fov);
      break;
    case 'pull':
      at = (u) => poseAt(tgt(u), r * (1 + 1.2 * amount * u), theta0, phi0, fov);
      break;
    case 'crane-up':
      at = (u) => poseAt(tgt(u), r, theta0, phi0 - (10 + 50 * amount) * D2R * u, fov);
      break;
    case 'crane-down':
      at = (u) => poseAt(tgt(u), r, theta0, Math.min(phi0 + (10 + 40 * amount) * D2R * u, 100 * D2R), fov);
      break;
    case 'truck': {
      // Slide the camera and its target sideways, keeping the subject near the middle.
      const right: Vec3 = [Math.cos(theta0), 0, -Math.sin(theta0)];
      const span = r * (0.2 + 0.8 * amount) * dir;
      at = (u) => {
        const from = sub(tgt(u), right.map((v) => (v * span) / 2) as Vec3);
        const shift = right.map((v) => v * span * u) as Vec3;
        const look = add(from, shift.map((v) => v * 0.35) as Vec3);
        const cam = add(fromSpherical([r, theta0, phi0], from), shift);
        return { position: cam, target: look, fov };
      };
      break;
    }
    case 'reveal': {
      sweep = (40 + 80 * amount) * D2R * dir;
      at = (u) => poseAt(tgt(u), r * (0.45 + 0.55 * u), theta0 - sweep * (1 - u), phi0 - 15 * D2R * (1 - u), fov);
      break;
    }
    case 'close-up': {
      const near = focus ? fitDistance(focus.radius, fov, 1.25) : r * 0.4;
      at = (u) => poseAt(tgt(u), r + (near - r) * u, theta0 + 15 * D2R * dir * u * amount, phi0 - 5 * D2R * u, fov);
      break;
    }
    case 'follow': {
      // Keep the starting offset from the focus while it moves; dense keys follow its path.
      const off = sub(fromSpherical([r, theta0, phi0], target), target);
      const keys: CameraMoveKey[] = [];
      const step = Math.min(0.25, dur / 4);
      for (let t = 0; t <= dur + 1e-6; t += step) {
        const c = focus ? focus.center(o.start + t) : target;
        keys.push({ t: o.start + t, pose: { position: add(c, off), target: c, fov }, ease: 'linear' });
      }
      if (keys[keys.length - 1].t < o.start + dur - 1e-6) {
        const c = focus ? focus.center(o.start + dur) : target;
        keys.push({ t: o.start + dur, pose: { position: add(c, off), target: c, fov }, ease: 'linear' });
      }
      return keys;
    }
    case 'hold':
    default:
      at = () => ({ position: [...base.position], target: [...base.target], fov });
  }

  // Enough keys for long sweeps, and for following a focus object that moves during the move.
  let segments = Math.max(1, Math.ceil(Math.abs(sweep) / (100 * D2R)));
  if (focus && o.kind !== 'hold') {
    let travel = 0;
    for (let i = 1; i <= 8; i++) {
      const a = tgt((i - 1) / 8);
      const b = tgt(i / 8);
      travel += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    if (travel > focus.radius * 0.1) segments = Math.max(segments, Math.min(24, Math.ceil(dur / 0.25)));
  }
  if (segments === 1) {
    return [
      { t: o.start, pose: at(0), ease: easeName },
      { t: o.start + dur, pose: at(1), ease: easeName },
    ];
  }
  // Key i sits at progress i/n; its time is where the eased curve reaches that progress.
  const timeFor = (p: number) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (ease(easeName, mid) < p) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const keys: CameraMoveKey[] = [];
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    timeFrac = i === 0 ? 0 : i === segments ? 1 : timeFor(u);
    keys.push({ t: o.start + dur * timeFrac, pose: at(u), ease: 'linear' });
  }
  return keys;
}
