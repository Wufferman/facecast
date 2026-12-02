import { describe, expect, it } from 'vitest';
import { cameraMoveKeys } from '../src/core/cameraMoves';
import { evaluateCamera } from '../src/core/timeline';

const base = { position: [0, 0.5, 4] as [number, number, number], target: [0, 0.5, 0] as [number, number, number], fov: 35 };
const dist = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/** Plays generated keys through the real camera interpolation. */
function play(keys: ReturnType<typeof cameraMoveKeys>) {
  const shots = keys.map((k, i) => ({ id: `s${i}`, name: '', ...k.pose }));
  const ck = keys.map((k, i) => ({ id: `k${i}`, t: k.t, shotId: `s${i}`, ease: k.ease }));
  return (t: number) => evaluateCamera(ck, shots, t)!;
}

describe('camera moves', () => {
  it('push in moves closer over the chosen time range', () => {
    const k = cameraMoveKeys(base, { kind: 'push', start: 2, duration: 3, amount: 0.5 });
    expect(k.map((x) => x.t)).toEqual([2, 5]);
    expect(dist(k[1].pose.position, base.target)).toBeLessThan(dist(k[0].pose.position, base.target) * 0.8);
  });

  it('a full orbit is split into short segments and really goes all the way round', () => {
    const k = cameraMoveKeys(base, { kind: 'orbit', start: 0, duration: 4, amount: 1 });
    expect(k.length).toBeGreaterThan(3);
    const cam = play(k);
    // Halfway it is behind the subject, at the end back in front.
    expect(cam(2).position[2]).toBeLessThan(-3);
    expect(cam(4).position[2]).toBeGreaterThan(3.9);
    // Distance to the subject stays constant.
    for (const t of [0.5, 1.3, 2.7, 3.6]) expect(dist(cam(t).position, base.target)).toBeCloseTo(4, 1);
  });

  it('follow keeps the same offset from a moving object', () => {
    const focus = { center: (t: number) => [t, 0.2, 0] as [number, number, number], radius: 0.3 };
    const k = cameraMoveKeys(base, { kind: 'follow', start: 1, duration: 2 }, focus);
    const cam = play(k);
    for (const t of [1, 1.6, 2.4, 3]) {
      const p = cam(t);
      expect(p.target[0]).toBeCloseTo(t, 1);
      expect(p.position[0] - p.target[0]).toBeCloseTo(k[0].pose.position[0] - k[0].pose.target[0], 2);
    }
  });

  it('close-up frames the focus object tightly', () => {
    const focus = { center: () => [1, 0.3, 0] as [number, number, number], radius: 0.2 };
    const k = cameraMoveKeys(base, { kind: 'close-up', start: 0, duration: 1 }, focus);
    expect(k[1].pose.target).toEqual([1, 0.3, 0]);
    expect(dist(k[1].pose.position, k[1].pose.target)).toBeLessThan(1);
  });
});

describe('focused moves track a moving object', () => {
  it('a push-in on a falling object keeps it centred all the way', () => {
    const focus = { center: (t: number) => [0, 2 - t, 0] as [number, number, number], radius: 0.3 };
    const k = cameraMoveKeys(base, { kind: 'push', start: 0, duration: 1.5 }, focus);
    expect(k.length).toBeGreaterThan(3);
    const cam = play(k);
    for (const t of [0, 0.4, 0.9, 1.5]) expect(cam(t).target[1]).toBeCloseTo(2 - t, 1);
  });
});
