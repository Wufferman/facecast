import { describe, expect, it } from 'vitest';
import { evaluateMotion, IDENTITY, isIdentity, motionKey, MOTION_TYPES } from '../src/content/motion';

describe('motion presets', () => {
  it('is the identity without motions', () => {
    expect(evaluateMotion(undefined, 1, 5)).toBe(IDENTITY);
    expect(motionKey(IDENTITY)).toBe('');
  });
  it('fades and slides in from the clip start', () => {
    expect(evaluateMotion([{ type: 'fade-in', duration: 1, ease: 'linear' }], 0.5, 5).alpha).toBeCloseTo(0.5);
    const s = evaluateMotion([{ type: 'slide-in', direction: 'up', amount: 40, ease: 'linear', duration: 1 }], 0.5, 5);
    expect(s.ty).toBeCloseTo(0.2); // still 20% below its place, moving up
    expect(isIdentity(evaluateMotion([{ type: 'slide-in' }], 2, 5))).toBe(true);
  });
  it('pops in from zero with overshoot and is hidden before its delay', () => {
    expect(evaluateMotion([{ type: 'pop-in', delay: 1 }], 0.5, 5).alpha).toBe(0);
    const mid = evaluateMotion([{ type: 'pop-in', duration: 1 }], 0.8, 5);
    expect(mid.sx).toBeGreaterThan(1); // overshoot
  });
  it('exits at the end of the clip', () => {
    expect(evaluateMotion([{ type: 'fade-out', duration: 1, ease: 'linear' }], 4.5, 5).alpha).toBeCloseTo(0.5);
    expect(evaluateMotion([{ type: 'fade-out', duration: 1 }], 2, 5).alpha).toBe(1);
    expect(evaluateMotion([{ type: 'shrink-out', duration: 1 }], 5, 5).sx).toBe(0);
  });
  it('loops: pulse, spin, blink, wiggle', () => {
    expect(evaluateMotion([{ type: 'pulse', amount: 10 }], 0.5, 5).sx).toBeCloseTo(1.1);
    expect(evaluateMotion([{ type: 'spin', speed: 0.25 }], 1, 5).rot).toBeCloseTo(Math.PI / 2);
    expect(evaluateMotion([{ type: 'spin', speed: 0.25, direction: 'left' }], 1, 5).rot).toBeCloseTo(-Math.PI / 2);
    expect(evaluateMotion([{ type: 'blink' }], 0.75, 5).alpha).toBe(0);
    expect(evaluateMotion([{ type: 'wiggle', amount: 10 }], 0.25, 5).rot).toBeCloseTo((10 * Math.PI) / 180);
  });
  it('combines motions and uses the first pivot', () => {
    const s = evaluateMotion([{ type: 'fade-in', duration: 1, ease: 'linear' }, { type: 'pulse', amount: 10, x: 70, y: 20 }], 0.5, 5);
    expect(s.alpha).toBeCloseTo(0.5);
    expect(s.sx).toBeCloseTo(1.1);
    expect([s.px, s.py]).toEqual([0.7, 0.2]);
  });
  it('wipes from the side opposite to the direction', () => {
    const s = evaluateMotion([{ type: 'wipe-in', direction: 'up', duration: 1, ease: 'linear' }], 0.25, 5);
    expect(s.reveal).toBeCloseTo(0.25);
    expect(s.revealFrom).toBe('bottom');
  });
  it('every type evaluates without errors', () => {
    for (const type of MOTION_TYPES) {
      const s = evaluateMotion([{ type }], 0.3, 2);
      for (const v of [s.tx, s.ty, s.sx, s.sy, s.rot, s.alpha, s.reveal]) expect(Number.isFinite(v)).toBe(true);
    }
  });
});
