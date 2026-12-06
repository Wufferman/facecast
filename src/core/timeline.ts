import type { CameraKey, CameraShot, Keyframe, KeyValue, Scene, Tracks, Vec3 } from '../types';
import { ease } from './easing';
import { isHexColor, lerpColor } from './color';

export function sortKeys<T extends { t: number }>(keys: T[]): T[] {
  return [...keys].sort((a, b) => a.t - b.t);
}

export function interpolateValue(a: KeyValue, b: KeyValue, k: number): KeyValue {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * k;
  // Overshooting eases go past 1: colours stay between the two keys.
  if (isHexColor(a) && isHexColor(b)) return lerpColor(a, b, Math.min(1, Math.max(0, k)));
  return k >= 1 ? b : a;
}

/** Value of a keyframe track at time t, or undefined when the track has no keys. */
export function evaluateTrack(keys: Keyframe[] | undefined, t: number): KeyValue | undefined {
  if (!keys || keys.length === 0) return undefined;
  const ks = keys.length > 1 ? sortKeys(keys) : keys;
  if (t <= ks[0].t) return ks[0].v;
  const last = ks[ks.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i];
    const b = ks[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      const k = span <= 0 ? 1 : ease(a.ease, (t - a.t) / span);
      return interpolateValue(a.v, b.v, k);
    }
  }
  return last.v;
}

/** Applies all `p.<key>` tracks over base params. */
export function evaluateParams<T extends Record<string, KeyValue>>(base: T, tracks: Tracks, t: number): T {
  const out: Record<string, KeyValue> = { ...base };
  for (const name in tracks) {
    if (!name.startsWith('p.')) continue;
    const v = evaluateTrack(tracks[name], t);
    if (v !== undefined) out[name.slice(2)] = v;
  }
  return out as T;
}

/** Value from a track or a fallback when the track is empty. */
export function trackOr<T extends KeyValue>(tracks: Tracks, name: string, t: number, fallback: T): T {
  const v = evaluateTrack(tracks[name], t);
  return (v === undefined ? fallback : v) as T;
}

/** Wraps or clamps time to the timeline. */
export function normalizeTime(t: number, duration: number, loop: boolean): number {
  if (duration <= 0) return 0;
  if (loop) return ((t % duration) + duration) % duration;
  return Math.min(Math.max(t, 0), duration);
}

/** Frame times for deterministic export: frame i is at i / fps. */
export function frameTimes(duration: number, fps: number): number[] {
  const n = Math.max(1, Math.round(duration * fps));
  return Array.from({ length: n }, (_, i) => i / fps);
}

export interface CameraPose {
  position: Vec3;
  target: Vec3;
  fov: number;
  /** Degrees, positive turns the picture clockwise. */
  roll?: number;
  /** The point in focus (depth of field); missing = the target. */
  focus?: Vec3;
}

/** The focus point between two poses, only when either sets one (a rack focus). */
function focusBetween(a: CameraPose, b: CameraPose, k: number): { focus?: Vec3 } {
  return a.focus || b.focus ? { focus: lerp3(a.focus ?? a.target, b.focus ?? b.target, k) } : {};
}

export function toSpherical(p: Vec3, c: Vec3): [number, number, number] {
  const x = p[0] - c[0];
  const y = p[1] - c[1];
  const z = p[2] - c[2];
  const r = Math.hypot(x, y, z) || 1e-6;
  return [r, Math.atan2(x, z), Math.acos(Math.min(1, Math.max(-1, y / r)))];
}

export function fromSpherical([r, theta, phi]: [number, number, number], c: Vec3): Vec3 {
  return [
    c[0] + r * Math.sin(phi) * Math.sin(theta),
    c[1] + r * Math.cos(phi),
    c[2] + r * Math.sin(phi) * Math.cos(theta),
  ];
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const lerp3 = (a: Vec3, b: Vec3, k: number): Vec3 => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

/** Interpolates between two shots by orbiting around the (interpolated) target. */
export function interpolatePose(a: CameraPose, b: CameraPose, k: number): CameraPose {
  const target = lerp3(a.target, b.target, k);
  const sa = toSpherical(a.position, a.target);
  const sb = toSpherical(b.position, b.target);
  let dTheta = sb[1] - sa[1];
  if (dTheta > Math.PI) dTheta -= 2 * Math.PI;
  if (dTheta < -Math.PI) dTheta += 2 * Math.PI;
  const s: [number, number, number] = [
    Math.exp(lerp(Math.log(sa[0]), Math.log(sb[0]), k)),
    sa[1] + dTheta * k,
    lerp(sa[2], sb[2], k),
  ];
  const roll = lerp(a.roll ?? 0, b.roll ?? 0, k);
  return { position: fromSpherical(s, target), target, fov: lerp(a.fov, b.fov, k), ...(roll ? { roll } : {}), ...focusBetween(a, b, k) };
}

/** Straight-line move: position and target move in a line (a dolly; pushes don't curve). */
export function linearPose(a: CameraPose, b: CameraPose, k: number): CameraPose {
  const roll = lerp(a.roll ?? 0, b.roll ?? 0, k);
  return { position: lerp3(a.position, b.position, k), target: lerp3(a.target, b.target, k), fov: lerp(a.fov, b.fov, k), ...(roll ? { roll } : {}), ...focusBetween(a, b, k) };
}

/**
 * Hermite segment from p0 (time t0) to p1 (t1) with Catmull-Rom tangents taken from the
 * neighbours over time, so the speed carries on through a key (with linear ease on it).
 * Without a neighbour the tangent is the segment's own direction.
 */
function hermite3(p0: Vec3, p1: Vec3, t0: number, t1: number, prev: { t: number; p: Vec3 } | null, next: { t: number; p: Vec3 } | null, s: number): Vec3 {
  const dt = t1 - t0;
  if (dt <= 0) return p1;
  const tangent = (a: Vec3, b: Vec3, span: number): Vec3 => (span > 1e-9 ? [(b[0] - a[0]) / span, (b[1] - a[1]) / span, (b[2] - a[2]) / span] : [0, 0, 0]);
  const own = tangent(p0, p1, dt);
  const m0 = prev ? tangent(prev.p, p1, t1 - prev.t) : own;
  const m1 = next ? tangent(p0, next.p, next.t - t0) : own;
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
  return [0, 1, 2].map((i) => h00 * p0[i] + h10 * dt * m0[i] + h01 * p1[i] + h11 * dt * m1[i]) as Vec3;
}

/** Camera pose at time t from camera keys, or null when there are none. */
export function evaluateCamera(keys: CameraKey[], shots: CameraShot[], t: number): CameraPose | null {
  const byId = new Map(shots.map((s) => [s.id, s]));
  const ks = sortKeys(keys).filter((k) => byId.has(k.shotId));
  if (ks.length === 0) return null;
  const pose = (k: CameraKey): CameraPose => {
    const s = byId.get(k.shotId)!;
    return { position: s.position, target: s.target, fov: s.fov, ...(s.roll ? { roll: s.roll } : {}), ...(s.focus ? { focus: s.focus } : {}) };
  };
  if (t <= ks[0].t) return pose(ks[0]);
  const last = ks[ks.length - 1];
  if (t >= last.t) return pose(last);
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i];
    const b = ks[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      const k = span <= 0 ? 1 : ease(a.ease, (t - a.t) / span);
      if (a.path === 'linear') return linearPose(pose(a), pose(b), k);
      if (a.path === 'spline') {
        // Neighbours across a cut (a step key) don't bend the curve.
        const p = i > 0 && ks[i - 1].ease !== 'step' ? ks[i - 1] : null;
        const n = i + 2 < ks.length && b.ease !== 'step' ? ks[i + 2] : null;
        const pa = pose(a), pb = pose(b);
        const along = (get: (q: CameraPose) => Vec3) =>
          hermite3(get(pa), get(pb), a.t, b.t, p ? { t: p.t, p: get(pose(p)) } : null, n ? { t: n.t, p: get(pose(n)) } : null, k);
        const flat = linearPose(pa, pb, k);
        return { ...flat, position: along((q) => q.position), target: along((q) => q.target) };
      }
      return interpolatePose(pose(a), pose(b), k);
    }
  }
  return pose(last);
}

export interface PlaybackState {
  t: number;
  playing: boolean;
  /** Active scene id, or null when the whole timeline plays. */
  scene: string | null;
}

/** Finds a scene by id or (case-insensitive) name. */
export function findScene(scenes: Scene[], idOrName: string | null | undefined): Scene | undefined {
  if (!idOrName) return undefined;
  const key = idOrName.trim().toLowerCase();
  return scenes.find((s) => s.id === idOrName) ?? scenes.find((s) => s.name.trim().toLowerCase() === key);
}

/**
 * Advances playback by dt. Inside a scene, time loops within it, hands over to the
 * scene's `next`, or stops at its end. Without a scene the whole timeline plays
 * (looping or stopping per the timeline setting).
 */
export function advancePlayback(
  state: PlaybackState,
  dt: number,
  timeline: { duration: number; loop: boolean },
  scenes: Scene[],
): PlaybackState & { ended: boolean; sceneChanged: boolean } {
  if (!state.playing) return { ...state, ended: false, sceneChanged: false };
  const scene = findScene(scenes, state.scene);
  let t = state.t + dt;
  if (!scene) {
    const { duration, loop } = timeline;
    if (t < duration) return { t, playing: true, scene: null, ended: false, sceneChanged: false };
    if (loop) return { t: normalizeTime(t, duration, true), playing: true, scene: null, ended: false, sceneChanged: false };
    return { t: duration, playing: false, scene: null, ended: true, sceneChanged: false };
  }
  const start = Math.max(0, scene.start);
  const end = Math.max(start + 1e-3, Math.min(scene.end, timeline.duration));
  if (t < start) t = start;
  if (t < end) return { t, playing: true, scene: scene.id, ended: false, sceneChanged: false };
  if (scene.loop) return { t: start + ((t - start) % (end - start)), playing: true, scene: scene.id, ended: false, sceneChanged: false };
  const next = findScene(scenes, scene.next);
  if (next && next.id !== scene.id) {
    const over = Math.min(t - end, Math.max(0, next.end - next.start));
    return { t: Math.max(0, next.start) + over, playing: true, scene: next.id, ended: false, sceneChanged: true };
  }
  return { t: end, playing: false, scene: scene.id, ended: true, sceneChanged: false };
}

/**
 * Keys for one physical press starting at t: quick press down (70 ms), hold, release
 * (100 ms). Existing keys inside that window are replaced.
 */
export function addPressKeys(keys: Keyframe[], t: number, hold = 0.15, makeId: () => string = () => Math.random().toString(36).slice(2)): Keyframe[] {
  const down = 0.07;
  const up = 0.1;
  const start = Math.max(0, t);
  const end = start + down + hold + up;
  const kept = keys.filter((k) => k.t < start - 1e-6 || k.t > end + 1e-6);
  return [
    ...kept,
    { id: makeId(), t: start, v: 0, ease: 'easeIn' as const },
    { id: makeId(), t: start + down, v: 1, ease: 'linear' as const },
    { id: makeId(), t: start + down + hold, v: 1, ease: 'easeOut' as const },
    { id: makeId(), t: end, v: 0, ease: 'linear' as const },
  ].sort((a, b) => a.t - b.t);
}
