import { describe, expect, it } from 'vitest';
import { setupReference, setupReferenceFor } from '../src/core/setup';
import { partsTable } from '../src/core/partsTable';

describe('reference on demand', () => {
  it('core: the format and a one-line index, about a third of the whole', () => {
    const core = setupReferenceFor().text;
    expect(core).toContain('**Layer**');
    expect(core).toContain('- **label** — One piece of positioned text');
    expect(core).not.toContain('`text` string');
    expect(core).toContain('More with topics');
    expect(core.length).toBeLessThan(setupReference().length * 0.45);
  });
  it('topics add generator parameters and sections', () => {
    const r = setupReferenceFor(['Label', 'composing', 'nope']);
    expect(r.text).toMatch(/- \*\*label\*\* — .*\n {2}- `text`/);
    expect(r.text).toContain('### Composing with basic layers');
    expect(r.text).not.toContain('### Touches on screens');
    expect(r.unknown).toEqual(['nope']);
    expect(setupReferenceFor(['all']).text).toBe(setupReference());
  });
});

describe('parts table', () => {
  it('one line per part under a header', () => {
    const t = partsTable([
      { name: 'Body', triangles: 120, center: [0, 0.5, 0], size: [1, 1, 0.2], facing: { front: 0.5, back: 0.5 } },
      { name: 'Board', triangles: 40, center: [0, 0.4, 0], size: [0.8, 0.8, 0.01], facing: { top: 1 }, internal: true },
    ]);
    expect(t.split('\n')).toEqual([
      'name | triangles | center x y z | size x y z | facing (% of area)',
      'Body | 120 | 0 0.5 0 | 1 1 0.2 | front 50 back 50',
      'Board | 40 | 0 0.4 0 | 0.8 0.8 0.01 | top 100 | internal (hidden inside)',
    ]);
  });
});
