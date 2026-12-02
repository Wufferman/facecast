import { describe, expect, it } from 'vitest';
import { advancePlayback, evaluateCamera, evaluateParams, evaluateTrack, findScene, frameTimes, interpolatePose, normalizeTime } from '../src/core/timeline';
import { ease } from '../src/core/easing';
import type { CameraKey, CameraShot, Keyframe } from '../src/types';

const k = (t: number, v: Keyframe['v'], e: Keyframe['ease'] = 'linear'): Keyframe => ({ id: `${t}`, t, v, ease: e });

describe('easing', () => {
  it('hits the endpoints', () => {
    for (const n of ['linear', 'easeIn', 'easeOut', 'easeInOut'] as const) {
      expect(ease(n, 0)).toBeCloseTo(0);
      expect(ease(n, 1)).toBeCloseTo(1);
    }
    expect(ease('easeInOut', 0.5)).toBeCloseTo(0.5);
    expect(ease('step', 0.99)).toBe(0);
  });
});

describe('evaluateTrack', () => {
  it('returns undefined for empty tracks', () => {
    expect(evaluateTrack([], 1)).toBeUndefined();
    expect(evaluateTrack(undefined, 1)).toBeUndefined();
  });
  it('holds before the first and after the last key', () => {
    const keys = [k(1, 10), k(2, 20)];
    expect(evaluateTrack(keys, 0)).toBe(10);
    expect(evaluateTrack(keys, 5)).toBe(20);
  });
  it('interpolates numbers linearly and with easing', () => {
    expect(evaluateTrack([k(0, 0), k(2, 10)], 1)).toBeCloseTo(5);
    expect(evaluateTrack([k(0, 0, 'easeIn'), k(2, 10)], 1)).toBeCloseTo(1.25);
  });
  it('is order independent', () => {
    expect(evaluateTrack([k(2, 10), k(0, 0)], 1)).toBeCloseTo(5);
  });
  it('interpolates hex colours', () => {
    expect(evaluateTrack([k(0, '#000000'), k(1, '#ffffff')], 0.5)).toBe('#808080');
  });
  it('steps booleans and strings', () => {
    expect(evaluateTrack([k(0, true), k(1, false)], 0.5)).toBe(true);
    expect(evaluateTrack([k(0, 'a'), k(1, 'b')], 1)).toBe('b');
  });
  it('step ease holds until the next key', () => {
    expect(evaluateTrack([k(0, 0, 'step'), k(1, 1)], 0.9)).toBe(0);
  });
});

describe('evaluateParams', () => {
  it('overrides animated params only', () => {
    const out = evaluateParams({ a: 1, b: 'x' }, { 'p.a': [k(0, 0), k(1, 10)], opacity: [k(0, 1)] }, 0.5);
    expect(out).toEqual({ a: 5, b: 'x' });
  });
});

describe('time helpers', () => {
  it('wraps or clamps', () => {
    expect(normalizeTime(7, 5, true)).toBeCloseTo(2);
    expect(normalizeTime(-1, 5, true)).toBeCloseTo(4);
    expect(normalizeTime(7, 5, false)).toBe(5);
  });
  it('produces deterministic frame times', () => {
    const f = frameTimes(1, 30);
    expect(f).toHaveLength(30);
    expect(f[15]).toBeCloseTo(0.5);
  });
});

describe('camera interpolation', () => {
  const shots: CameraShot[] = [
    { id: 'a', name: 'A', position: [0, 0, 5], target: [0, 0, 0], fov: 40 },
    { id: 'b', name: 'B', position: [5, 0, 0], target: [0, 0, 0], fov: 30 },
  ];
  const keys: CameraKey[] = [
    { id: '1', t: 0, shotId: 'a', ease: 'linear' },
    { id: '2', t: 2, shotId: 'b', ease: 'linear' },
  ];
  it('orbits around the target keeping the distance', () => {
    const p = evaluateCamera(keys, shots, 1)!;
    expect(Math.hypot(...p.position)).toBeCloseTo(5);
    expect(p.position[0]).toBeCloseTo(p.position[2]);
    expect(p.fov).toBeCloseTo(35);
  });
  it('returns null without keys and holds at the ends', () => {
    expect(evaluateCamera([], shots, 1)).toBeNull();
    expect(evaluateCamera(keys, shots, 10)!.position).toEqual([5, 0, 0]);
  });
  it('takes the short way round', () => {
    const p = interpolatePose(
      { position: [-1, 0, -5], target: [0, 0, 0], fov: 40 },
      { position: [1, 0, -5], target: [0, 0, 0], fov: 40 },
      0.5,
    );
    expect(p.position[2]).toBeLessThan(0);
  });
});

describe('scenes', () => {
  const tl = { duration: 6, loop: true };
  const scenes = [
    { id: 'a', name: 'Idle', start: 0, end: 2, loop: true, next: null },
    { id: 'b', name: 'Call', start: 2, end: 4, loop: false, next: 'c' },
    { id: 'c', name: 'Charging', start: 4, end: 6, loop: false, next: null },
  ];
  it('finds scenes by id or name', () => {
    expect(findScene(scenes, 'call')?.id).toBe('b');
    expect(findScene(scenes, 'c')?.name).toBe('Charging');
    expect(findScene(scenes, 'nope')).toBeUndefined();
  });
  it('loops inside a looping scene', () => {
    const r = advancePlayback({ t: 1.9, playing: true, scene: 'a' }, 0.3, tl, scenes);
    expect(r.t).toBeCloseTo(0.2);
    expect(r.scene).toBe('a');
  });
  it('hands over to the next scene', () => {
    const r = advancePlayback({ t: 3.9, playing: true, scene: 'b' }, 0.2, tl, scenes);
    expect(r.scene).toBe('c');
    expect(r.t).toBeCloseTo(4.1);
    expect(r.sceneChanged).toBe(true);
  });
  it('stops at the end of a final scene', () => {
    const r = advancePlayback({ t: 5.95, playing: true, scene: 'c' }, 0.2, tl, scenes);
    expect(r).toMatchObject({ t: 6, playing: false, ended: true });
  });
  it('jumps into the scene when outside of it', () => {
    expect(advancePlayback({ t: 0.5, playing: true, scene: 'c' }, 0.1, tl, scenes).t).toBe(4);
  });
  it('plays the whole timeline without a scene', () => {
    expect(advancePlayback({ t: 5.9, playing: true, scene: null }, 0.2, tl, scenes).t).toBeCloseTo(0.1);
    expect(advancePlayback({ t: 5.9, playing: true, scene: null }, 0.2, { duration: 6, loop: false }, scenes)).toMatchObject({ t: 6, playing: false, ended: true });
  });
});

describe('physical press keys', () => {
  it('presses down, holds and releases', async () => {
    const { addPressKeys, evaluateTrack } = await import('../src/core/timeline');
    const keys = addPressKeys([], 1, 0.2);
    expect(keys.map((k) => k.v)).toEqual([0, 1, 1, 0]);
    expect(evaluateTrack(keys, 0.5)).toBe(0);
    expect(evaluateTrack(keys, 1.15)).toBe(1);
    expect(evaluateTrack(keys, 2)).toBe(0);
  });
  it('replaces keys inside the press window and keeps others', async () => {
    const { addPressKeys } = await import('../src/core/timeline');
    const first = addPressKeys([], 1, 0.2);
    const again = addPressKeys(first, 1, 0.2);
    expect(again).toHaveLength(4);
    expect(addPressKeys(first, 3, 0.2)).toHaveLength(8);
  });
});
