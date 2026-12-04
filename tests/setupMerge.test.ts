import { describe, expect, it } from 'vitest';
import { changedPaths, diffSetup, mergeNamed, rebaseSetup, summarizePaths } from '../src/core/setupMerge';

const layer = (name: string, extra: Record<string, unknown> = {}) => ({ name, kind: 'text', opacity: 1, params: { text: name }, ...extra });
const setup = (layers: unknown[], extra: Record<string, unknown> = {}) => ({
  format: 'facecast-setup',
  version: 1,
  timeline: { duration: 6, fps: 30, loop: true },
  surfaces: [{ name: 'Screen', material: { emissive: 1 }, layers }],
  scenes: [],
  ...extra,
});

describe('setup merging', () => {
  it('diffs by name and patches back to the same result', () => {
    const a = setup([layer('Title'), layer('Glow')]);
    const b = setup([layer('Glow', { opacity: 0.4 }), layer('Title'), layer('Ring')]);
    const patch = diffSetup(a, b)!;
    expect(patch).toEqual({ surfaces: { Screen: { layers: { Glow: { opacity: 0.4 }, Ring: layer('Ring'), $order: ['Glow', 'Title', 'Ring'] } } } });
    expect(mergeNamed(a, patch)).toEqual(b);
    expect(diffSetup(a, structuredClone(a))).toBeNull();
    expect(changedPaths({ surfaces: { Screen: { layers: { Old: null } } } })).toEqual(['surfaces › Screen › layers › Old (removed)']);
  });

  it("keeps the user's edits made while the assistant was working", () => {
    const seen = setup([layer('Title'), layer('Glow')]);
    // Meanwhile in the editor: new text, a new layer, a longer timeline.
    const current = setup([layer('Title', { params: { text: 'Mine' } }), layer('Glow'), layer('Badge')], { timeline: { duration: 9, fps: 30, loop: true } });
    // The assistant answers with a whole setup: it dimmed the glow and added a scene.
    const theirs = setup([layer('Title'), layer('Glow', { opacity: 0.3 })], { scenes: [{ name: 'Intro', start: 0, end: 2 }] });
    const r = rebaseSetup(seen, theirs, current);
    const layers = (r.setup.surfaces as any)[0].layers;
    expect(layers.map((l: any) => l.name)).toEqual(['Title', 'Glow', 'Badge']);
    expect(layers[0].params.text).toBe('Mine');
    expect(layers[1].opacity).toBe(0.3);
    expect((r.setup.timeline as any).duration).toBe(9);
    expect((r.setup.scenes as any)[0].name).toBe('Intro');
    expect(r.userChanges.length).toBeGreaterThan(0);
    expect(r.conflicts).toEqual([]);
  });

  it('reports conflicts and skips edits to items the user removed', () => {
    const seen = setup([layer('Title'), layer('Glow')]);
    const current = setup([layer('Title', { opacity: 0.8 })]);
    const theirs = setup([layer('Title', { opacity: 0.2 }), layer('Glow', { opacity: 0.5 })]);
    const r = rebaseSetup(seen, theirs, current);
    const layers = (r.setup.surfaces as any)[0].layers;
    expect(layers).toHaveLength(1);
    expect(layers[0].opacity).toBe(0.2);
    expect(r.conflicts.some((c) => c.includes('opacity'))).toBe(true);
    expect(r.conflicts.some((c) => c.includes('Glow'))).toBe(true);
  });
});

describe('summarizePaths', () => {
  it('keeps short lists as they are', () => {
    expect(summarizePaths(['scene › color', 'timeline › duration'])).toEqual(['scene › color', 'timeline › duration']);
  });
  it('groups long lists by where the changes are, with counts', () => {
    const paths = [
      ...Array.from({ length: 10 }, (_, i) => `surfaces › Screen › layers › Clock › params › p${i}`),
      ...Array.from({ length: 5 }, (_, i) => `objects › Card ${i} › position`),
    ];
    const out = summarizePaths(paths);
    expect(out.length).toBeLessThanOrEqual(12);
    expect(out).toContain('surfaces › Screen › layers › Clock (10 changes)');
    expect(out.filter((p) => p.startsWith('objects'))).toHaveLength(5);
  });
});
