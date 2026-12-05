import { describe, expect, it } from 'vitest';
import { closest, didYouMean } from '../src/core/suggest';
import { cssToHex } from '../src/core/color';
import { preparePatch } from '../src/core/setupMerge';

describe('suggestions', () => {
  it('finds typos, other cases and common synonyms', () => {
    expect(closest('fontSize', ['text', 'size', 'color'])).toBe('size');
    expect(closest('colour', ['text', 'size', 'color'])).toBe('color');
    expect(closest('Main Displa', ['Main display', 'Power LED'])).toBe('Main display');
    expect(closest('slide-up', ['slide-in', 'slide-out', 'pop-in'])).toBe('slide-in');
    expect(closest('tracks', ['keyframes', 'motion'])).toBe('keyframes');
    expect(didYouMean('zzzz', ['size', 'color'])).toBe('');
  });
});

describe('CSS colours', () => {
  it('reads names, rgb() and hsl() as hex', () => {
    expect(cssToHex('red')).toBe('#ff0000');
    expect(cssToHex('rgb(255, 128, 0)')).toBe('#ff8000');
    expect(cssToHex('rgba(0,0,0,0.5)')).toBe('#00000080');
    expect(cssToHex('hsl(120, 100%, 50%)')).toBe('#00ff00');
    expect(cssToHex('#ABC')).toBe('#abc');
    expect(cssToHex('ff0000')).toBe('#ff0000');
    expect(cssToHex('nope')).toBeNull();
  });
});

describe('patches', () => {
  const current = { surfaces: [{ name: 'Screen', layers: [{ name: 'Clock' }, { name: 'Glow' }] }, { name: 'LED', layers: [] }] };
  it('names a misspelled Surface or layer instead of creating one', () => {
    expect(preparePatch(current, { surfaces: { Scren: { layers: {} } } }).errors[0]).toMatch(/No Surface named "Scren" \(did you mean "Screen"\?\)\. Surfaces: Screen, LED/);
    expect(preparePatch(current, { surfaces: { Screen: { layers: { Clok: { opacity: 0.5 } } } } }).errors[0]).toMatch(/No layer named "Clok" on "Screen" \(did you mean "Clock"\?\)/);
    // With a kind it is a new layer; with a target a new Surface.
    expect(preparePatch(current, { surfaces: { Screen: { layers: { Title: { kind: 'label' } } }, New: { target: { mesh: 'x' } } } }).errors).toEqual([]);
  });
  it('merges lists given as arrays by name instead of replacing them', () => {
    const r = preparePatch(current, { surfaces: [{ name: 'Screen', layers: [{ name: 'Title', kind: 'label' }] }] });
    expect(r.patch).toEqual({ surfaces: { Screen: { name: 'Screen', layers: { Title: { name: 'Title', kind: 'label' } } } } });
    expect(r.notes.length).toBe(2);
  });
});
