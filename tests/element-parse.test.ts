import { describe, expect, it } from 'vitest';
import { parseAngle, parseDuration, parseFov, parseLength, parseNumber, parseOrbit, parseVector } from '../src/element/parse';

describe('element attribute parsing', () => {
  it('parses angles with units, radians by default', () => {
    expect(parseAngle('90deg')).toBeCloseTo(Math.PI / 2);
    expect(parseAngle('0.5turn')).toBeCloseTo(Math.PI);
    expect(parseAngle('1')).toBe(1);
    expect(parseAngle('auto')).toBe('auto');
    expect(parseAngle('nope')).toBeNull();
  });
  it('parses lengths in m, cm, mm and %', () => {
    expect(parseLength('2m')).toEqual({ value: 2, unit: 'm' });
    expect(parseLength('25cm')).toEqual({ value: 0.25, unit: 'm' });
    expect(parseLength('5mm')).toEqual({ value: 0.005, unit: 'm' });
    expect(parseLength('105%')).toEqual({ value: 105, unit: '%' });
  });
  it('parses partial camera orbits', () => {
    const o = parseOrbit('0deg 75deg 105%');
    expect(o.theta).toBe(0);
    expect(o.phi).toBeCloseTo((75 * Math.PI) / 180);
    expect(o.radius).toEqual({ value: 105, unit: '%' });
    expect(parseOrbit('auto 45deg')).toEqual({ theta: 'auto', phi: Math.PI / 4, radius: null });
  });
  it('parses vectors, durations, fov and numbers', () => {
    expect(parseVector('0m 10cm 5mm')).toEqual([0, 0.1, 0.005]);
    expect(parseVector('auto')).toBeNull();
    expect(parseVector('1 2')).toBeNull();
    expect(parseDuration('3s', 0)).toBe(3000);
    expect(parseDuration('250ms', 0)).toBe(250);
    expect(parseDuration('x', 7)).toBe(7);
    expect(parseFov('30deg')).toBeCloseTo(30);
    expect(parseFov('45')).toBe(45);
    expect(parseNumber('1.5', 1)).toBe(1.5);
    expect(parseNumber(null, 1)).toBe(1);
  });
});
