/**
 * Exploded views: several parts move apart along one axis (explode) or come together
 * (assemble), one after another. Plans the moves; actions.animateExplode writes the keys.
 */
import { DIRECTION_VECTORS, type InsertDirection, type Vec3 } from './insertion';

export type ExplodeMode = 'explode' | 'assemble';

export interface ExplodeMove {
  t0: number;
  t1: number;
  from: Vec3;
  to: Vec3;
}

const AXES: Record<string, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], up: [0, 1, 0], down: [0, -1, 0] };

/** An axis from "x", "-z", "up", a direction ("front", "left"…) or [x, y, z]; null when unknown. */
export function explodeAxis(a: unknown): Vec3 | null {
  let v: Vec3 | undefined;
  if (Array.isArray(a) && a.length === 3 && a.every((x) => Number.isFinite(Number(x)))) v = a.map(Number) as Vec3;
  else if (typeof a === 'string') {
    const s = a.trim().toLowerCase();
    const neg = s.startsWith('-');
    const base = AXES[neg ? s.slice(1) : s] ?? DIRECTION_VECTORS[(neg ? s.slice(1) : s) as InsertDirection];
    if (base) v = (neg ? base.map((x) => -x) : [...base]) as Vec3;
  }
  if (!v) return null;
  const len = Math.hypot(...v);
  return len > 1e-9 ? (v.map((x) => x / len + 0) as Vec3) : null;
}

/**
 * Distance per part: a list as given (the last repeats), or one number d for steps of d
 * (line: d, 2d, 3d… so parts fan out in order; center: around the middle part, which stays).
 */
export function explodeDistances(count: number, d: number | number[], spread: 'line' | 'center' = 'line'): number[] {
  if (Array.isArray(d)) return Array.from({ length: count }, (_, i) => Number(d[Math.min(i, d.length - 1)]) || 0);
  return Array.from({ length: count }, (_, i) => (spread === 'center' ? (i - (count - 1) / 2) * d : (i + 1) * d));
}

/** The moves of each part: assembled pose `bases[i]`, apart by distances[i] along axis. */
export function explodeMoves(bases: Vec3[], o: { axis: Vec3; distances: number[]; start: number; duration: number; stagger: number; mode: ExplodeMode }): ExplodeMove[] {
  return bases.map((b, i) => {
    const t0 = Math.round((o.start + i * o.stagger) * 1000) / 1000;
    const t1 = Math.round((t0 + o.duration) * 1000) / 1000;
    const apart = b.map((v, k) => Math.round((v + o.axis[k] * o.distances[i]) * 10000) / 10000) as Vec3;
    return o.mode === 'explode' ? { t0, t1, from: [...b] as Vec3, to: apart } : { t0, t1, from: apart, to: [...b] as Vec3 };
  });
}
