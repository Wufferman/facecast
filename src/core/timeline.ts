import type { CameraKey, CameraShot, Keyframe, KeyValue, Tracks, Vec3 } from '../types';
import { ease } from './easing';
import { isHexColor, lerpColor } from './color';

export function sortKeys<T extends { t: number }>(keys: T[]): T[] {
  return [...keys].sort((a, b) => a.t - b.t);
}

export function interpolateValue(a: KeyValue, b: KeyValue, k: number): KeyValue {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * k;
  if (isHexColor(a) && isHexColor(b)) return lerpColor(a, b, k);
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
}

function toSpherical(p: Vec3, c: Vec3): [number, number, number] {
  const x = p[0] - c[0];
  const y = p[1] - c[1];
  const z = p[2] - c[2];
  const r = Math.hypot(x, y, z) || 1e-6;
  return [r, Math.atan2(x, z), Math.acos(Math.min(1, Math.max(-1, y / r)))];
}

function fromSpherical([r, theta, phi]: [number, number, number], c: Vec3): Vec3 {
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
  return { position: fromSpherical(s, target), target, fov: lerp(a.fov, b.fov, k) };
}

/** Camera pose at time t from camera keys, or null when there are none. */
export function evaluateCamera(keys: CameraKey[], shots: CameraShot[], t: number): CameraPose | null {
  const byId = new Map(shots.map((s) => [s.id, s]));
  const ks = sortKeys(keys).filter((k) => byId.has(k.shotId));
  if (ks.length === 0) return null;
  const pose = (k: CameraKey): CameraPose => {
    const s = byId.get(k.shotId)!;
    return { position: s.position, target: s.target, fov: s.fov };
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
      return interpolatePose(pose(a), pose(b), k);
    }
  }
  return pose(last);
}
