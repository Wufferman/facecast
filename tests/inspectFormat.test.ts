import { describe, expect, it } from 'vitest';
import { formatInspection, type Moment } from '../src/agent/inspectFormat';

const moment = (t: number, frame: string, opacity: string | null, warnings: string[] = []): Moment => ({
  t,
  warnings,
  lines: [
    { key: 'cam', head: 'camera', fields: [['pos', '(1, 2, 3)']] },
    { key: 'S:a', head: 'surface "Screen"', fields: [['frame', frame], ['angle', '10°']] },
    { key: 'L:a:1', head: '"Clock" label', fields: [['box', 'x 40–60% y 10–20%'], ...(opacity ? [['opacity', opacity] as [string, string]] : [])], indent: true, parent: 'S:a' },
  ],
});

describe('inspection report', () => {
  it('prints the first moment whole and later ones as changed fields only', () => {
    const text = formatInspection([moment(0, 'x 10–50% y 10–50%', 'opacity 0.5'), moment(1, 'x 10–50% y 10–50%', null), moment(2, 'x 20–60% y 10–50%', null)], 16 / 9);
    const lines = text.split('\n');
    expect(lines).toContain('surface "Screen": x 10–50% y 10–50% · 10°');
    // t = 1: only the layer's opacity changed; its Surface heading is repeated bare for context.
    const t1 = lines.slice(lines.indexOf('t = 1 s (changes only)') + 1, lines.indexOf('t = 2 s (changes only)'));
    expect(t1).toEqual(['surface "Screen"', '    "Clock" label: opacity 1']);
    // t = 2: the Surface moved; unchanged fields (the angle) are left out.
    const t2 = lines.slice(lines.indexOf('t = 2 s (changes only)') + 1);
    expect(t2[0]).toBe('surface "Screen": x 20–60% y 10–50%');
    expect(text).toContain('No problems found.');
  });

  it('lists each problem once with the times it applies to', () => {
    const text = formatInspection([moment(0, 'a', null, ['text cut off']), moment(1, 'a', null, ['text cut off']), moment(2, 'a', null)], 1);
    expect(text).toContain('nothing changed');
    expect(text).toContain('- text cut off (at 0 s, 1 s)');
  });

  it('reports lines that disappear', () => {
    const a = moment(0, 'a', null);
    const b: Moment = { ...moment(1, 'a', null), lines: a.lines.slice(0, 2) };
    expect(formatInspection([a, b], 1)).toContain('surface "Screen"\n    gone: "Clock" label');
  });
});
