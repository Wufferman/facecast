import type { EaseName } from '../types';

export const EASES: EaseName[] = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step'];

export function ease(name: EaseName, x: number): number {
  const t = Math.min(1, Math.max(0, x));
  switch (name) {
    case 'linear':
      return t;
    case 'easeIn':
      return t * t * t;
    case 'easeOut':
      return 1 - Math.pow(1 - t, 3);
    case 'easeInOut':
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'step':
      return t >= 1 ? 1 : 0;
    default:
      return t;
  }
}

/** Smooth 0..1 sine pulse helper for generators. */
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
