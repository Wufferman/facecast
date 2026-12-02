import { describe, expect, it } from 'vitest';
import { blinkIntensity } from '../src/content/generators/light';
import { resolveValue } from '../src/content/generators/uimock';
import { series } from '../src/content/generators/data';
import { mediaTime } from '../src/content/media';
import { fitRect, layerState } from '../src/content/compositor';
import { hash, noise1 } from '../src/content/random';
import { defaultParams, GENERATOR_LIST } from '../src/content/generators';
import { upsertKey, keyAt } from '../src/state/store';
import type { Layer } from '../src/types';

describe('blinkIntensity', () => {
  it('is on during the on time and off afterwards', () => {
    expect(blinkIntensity(0.25, 0.5, 0.5, 0)).toBe(1);
    expect(blinkIntensity(0.75, 0.5, 0.5, 0)).toBe(0);
    expect(blinkIntensity(1.25, 0.5, 0.5, 0)).toBe(1);
  });
  it('fades in and out', () => {
    const k = blinkIntensity(0.05, 0.5, 0.5, 0.1);
    expect(k).toBeGreaterThan(0);
    expect(k).toBeLessThan(1);
  });
  it('honours the phase', () => {
    expect(blinkIntensity(0, 0.5, 0.5, 0, 0.6)).toBe(0);
  });
});

describe('deterministic noise', () => {
  it('returns the same values for the same input', () => {
    expect(hash(42, 1)).toBe(hash(42, 1));
    expect(noise1(3.3, 2)).toBe(noise1(3.3, 2));
    expect(hash(1)).not.toBe(hash(2));
  });
  it('stays within 0..1', () => {
    for (let i = 0; i < 100; i++) {
      const v = noise1(i * 0.37, 5);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('UI mock values', () => {
  it('ramps from → to over the timeline', () => {
    expect(resolveValue({ from: 0, to: 100 }, 0, 10, 0)).toBe(0);
    expect(resolveValue({ from: 0, to: 100 }, 10, 10, 0)).toBe(100);
    expect(resolveValue({ from: 0, to: 10, decimals: 1 }, 5, 10, 0)).toBe(7.5);
  });
  it('passes plain values through', () => {
    expect(resolveValue('OK', 1, 2, 0)).toBe('OK');
    expect(resolveValue(5, 1, 2, 0)).toBe(5);
  });
});

describe('chart series', () => {
  it('normalises custom values', () => {
    expect(series('csv', 0, 0, 0, [0, 10])).toBeCloseTo(0.1);
    expect(series('csv', 1, 0, 0, [0, 10])).toBeCloseTo(0.9);
  });
});

describe('mediaTime', () => {
  const layer = (params: Layer['params']): Layer => ({ id: 'l', name: 'v', kind: 'video', visible: true, opacity: 1, blend: 'normal', fit: 'fill', params, tracks: {} });
  it('loops inside the trim window', () => {
    const l = layer({ start: 0, speed: 1, trimIn: 1, trimOut: 3, loop: true });
    expect(mediaTime(0, 10, l)).toBeCloseTo(1);
    expect(mediaTime(2.5, 10, l)).toBeCloseTo(1.5);
  });
  it('holds the last frame when not looping', () => {
    const l = layer({ start: 0, speed: 1, trimIn: 0, trimOut: 0, loop: false });
    expect(mediaTime(20, 4, l)).toBeCloseTo(3.999);
  });
  it('applies start offset and speed', () => {
    const l = layer({ start: 1, speed: 2, trimIn: 0, trimOut: 0, loop: true });
    expect(mediaTime(0.5, 10, l)).toBe(0);
    expect(mediaTime(2, 10, l)).toBeCloseTo(2);
  });
});

describe('fitRect', () => {
  it('letterboxes with fit and crops with fill', () => {
    expect(fitRect(200, 100, 100, 100, 'fit')).toEqual({ x: 0, y: 25, w: 100, h: 50 });
    expect(fitRect(200, 100, 100, 100, 'fill')).toEqual({ x: -50, y: 0, w: 200, h: 100 });
    expect(fitRect(200, 100, 100, 100, 'stretch')).toEqual({ x: 0, y: 0, w: 100, h: 100 });
  });
});

describe('generator registry', () => {
  it('provides defaults for every parameter', () => {
    for (const g of GENERATOR_LIST) {
      const p = defaultParams(g.kind);
      for (const def of g.params) expect(p[def.key]).toBe(def.default);
    }
  });
});

describe('keyframe editing', () => {
  it('inserts sorted keys and replaces keys within half a frame', () => {
    let keys = upsertKey([], 1, 5);
    keys = upsertKey(keys, 0, 1);
    expect(keys.map((k) => k.t)).toEqual([0, 1]);
    keys = upsertKey(keys, 1.01, 9, 30);
    expect(keys).toHaveLength(2);
    expect(keyAt(keys, 1, 30)!.v).toBe(9);
  });
});

describe('layer spans', () => {
  const base = { id: 'l', name: 'x', kind: 'blink' as const, visible: true, opacity: 1, blend: 'normal' as const, fit: 'fill' as const, params: {}, tracks: {} };
  it('runs for the whole timeline without a span', () => {
    const s = layerState(base, 3, 6);
    expect(s).toEqual({ visible: true, opacity: 1, localT: 3, localDuration: 6 });
  });
  it('is only visible inside the span and has its own clock', () => {
    const l = { ...base, span: { start: 2, end: 4, fadeIn: 0, fadeOut: 0 } };
    expect(layerState(l, 1, 6).visible).toBe(false);
    expect(layerState(l, 4, 6).visible).toBe(false);
    const s = layerState(l, 2.5, 6);
    expect(s.visible).toBe(true);
    expect(s.localT).toBeCloseTo(0.5);
    expect(s.localDuration).toBe(2);
  });
  it('fades in and out', () => {
    const l = { ...base, span: { start: 0, end: 4, fadeIn: 1, fadeOut: 1 } };
    expect(layerState(l, 0.5, 6).opacity).toBeCloseTo(0.5);
    expect(layerState(l, 2, 6).opacity).toBe(1);
    expect(layerState(l, 3.75, 6).opacity).toBeCloseTo(0.25);
  });
  it('clamps the end to the timeline duration', () => {
    const l = { ...base, span: { start: 1, end: 99, fadeIn: 0, fadeOut: 0 } };
    expect(layerState(l, 5, 6).localDuration).toBe(5);
  });
});
