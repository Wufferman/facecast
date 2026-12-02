/**
 * Insertion / removal moves: from an object's final ("seated") pose, builds the keyframes
 * that bring it in along an axis — a card into a slot, a plug into a socket, a phone into a
 * dock — or take it back out. Pure: positions and rotations in the object's parent space.
 */
import type { EaseName } from '../types';

export type Vec3 = [number, number, number];
export type InsertDirection = 'above' | 'below' | 'front' | 'back' | 'left' | 'right';
export type InsertStyle = 'straight' | 'approach';

export const INSERT_DIRECTIONS: { value: InsertDirection; label: string }[] = [
  { value: 'above', label: 'From above' },
  { value: 'front', label: 'From the front' },
  { value: 'back', label: 'From behind' },
  { value: 'left', label: 'From the left' },
  { value: 'right', label: 'From the right' },
  { value: 'below', label: 'From below' },
];

export const DIRECTION_VECTORS: Record<InsertDirection, Vec3> = {
  above: [0, 1, 0],
  below: [0, -1, 0],
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
};

export interface InsertOptions {
  direction: InsertDirection;
  /** How far outside the object starts (scene units). */
  distance: number;
  start: number;
  duration: number;
  style: InsertStyle;
  /** 'insert' ends at the pose, 'remove' starts at it. */
  mode: 'insert' | 'remove';
}

export interface PoseKey {
  t: number;
  position: Vec3;
  rotation: Vec3;
  /** Easing towards the next key. */
  ease: EaseName;
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** Tilt for the angled approach, applied to the Euler angle of the axis perpendicular to both directions. */
const TILT = 20;

export function insertionKeys(pose: { position: Vec3; rotation: Vec3 }, o: InsertOptions): PoseKey[] {
  const dir = DIRECTION_VECTORS[o.direction];
  const d = Math.max(0, o.distance);
  const dur = Math.max(0.05, o.duration);
  const P = pose.position;
  const R = pose.rotation;
  let keys: PoseKey[];
  if (o.style === 'straight') {
    keys = [
      { t: 0, position: add(P, dir, d), rotation: [...R], ease: 'easeInOut' },
      { t: dur, position: [...P], rotation: [...R], ease: 'easeInOut' },
    ];
  } else {
    // Comes in at an angle, lines up just outside the opening, pauses, then pushes straight in.
    const vertical = dir[1] !== 0;
    const side: Vec3 = vertical ? [0, 0, 1] : [0, 1, 0];
    // Tilt around the axis perpendicular to both the insertion direction and the side offset.
    const tiltAxis = vertical ? 0 : dir[0] !== 0 ? 2 : 0;
    const sign = vertical ? dir[1] : dir[0] !== 0 ? -dir[0] : dir[2];
    const tilted: Vec3 = [...R];
    tilted[tiltAxis] += TILT * sign;
    const aligned = add(P, dir, d);
    keys = [
      { t: 0, position: add(add(P, dir, d * 1.8), side, d * 0.8), rotation: tilted, ease: 'easeInOut' },
      { t: dur * 0.5, position: aligned, rotation: [...R], ease: 'linear' },
      { t: dur * 0.6, position: aligned, rotation: [...R], ease: 'easeInOut' },
      { t: dur, position: [...P], rotation: [...R], ease: 'easeInOut' },
    ];
  }
  if (o.mode === 'remove') {
    // Play it backwards: the segment easings swap direction.
    const flip = (e: EaseName): EaseName => (e === 'easeIn' ? 'easeOut' : e === 'easeOut' ? 'easeIn' : e);
    const rev = [...keys].reverse();
    keys = rev.map((k, i) => ({ ...k, t: dur - k.t, ease: i < rev.length - 1 ? flip(rev[i + 1].ease) : 'easeInOut' }));
  }
  return keys.map((k) => ({ ...k, t: o.start + k.t }));
}
