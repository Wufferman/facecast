import { describe, expect, it } from 'vitest';
import { clipLayer, cloneLayer, matchLayers, shiftLayer, transformLayer, uniqueName } from '../src/core/layerOps';
import type { Layer } from '../src/types';

const layer = (name: string, extra: Partial<Layer> = {}): Layer => ({
  id: `l-${name}`,
  name,
  kind: 'label',
  visible: true,
  opacity: 1,
  blend: 'normal',
  fit: 'fill',
  params: { x: 60, y: 80, w: 20, h: 10, size: 8, text: 'Hi' },
  tracks: { 'p.y': [{ id: 'k1', t: 1, v: 80, ease: 'easeInOut' }, { id: 'k2', t: 3, v: 20, ease: 'easeInOut' }], opacity: [{ id: 'k3', t: 2, v: 0.5, ease: 'linear' }] },
  span: { start: 1, end: 4, fadeIn: 0.2, fadeOut: 0.2 },
  motion: [{ type: 'pop', x: 60, y: 80 } as never],
  ...extra,
});

describe('layer operations', () => {
  it('pick layers by name, wildcard or regex, ignoring case', () => {
    const ls = ['Title', 'Row 1 [quick]', 'Row 2 [quick]', 'Row 3'].map((n) => layer(n));
    expect(matchLayers(ls, '*[QUICK]').map((l) => l.name)).toEqual(['Row 1 [quick]', 'Row 2 [quick]']);
    expect(matchLayers(ls, '/^row \\d$/').map((l) => l.name)).toEqual(['Row 3']);
    expect(matchLayers(ls, ['title', 'Row 3']).map((l) => l.name)).toEqual(['Title', 'Row 3']);
    expect(matchLayers(ls, undefined)).toHaveLength(4);
  });

  it('scale positions about an origin, keyframes and motion pivots too; w/h follow, size on request', () => {
    const t = transformLayer(layer('A'), { scale: [1, 0.5], origin: [50, 0], move: [0, 10], size: 2 });
    expect(t.params).toMatchObject({ x: 60, y: 50, w: 20, h: 5, size: 16, text: 'Hi' });
    expect(t.tracks['p.y'].map((k) => k.v)).toEqual([50, 20]);
    expect(t.tracks.opacity[0].v).toBe(0.5);
    expect([t.motion![0].x, t.motion![0].y]).toEqual([60, 50]);
  });

  it('shift in time; clip to a range; copies get new ids; names stay unique', () => {
    const s = shiftLayer(layer('A'), 2);
    expect(s.span).toMatchObject({ start: 3, end: 6 });
    expect(s.tracks['p.y'].map((k) => k.t)).toEqual([3, 5]);
    const media = shiftLayer(layer('V', { kind: 'video', assetId: 'a1', params: { start: 1 } }), 2);
    expect(media.params.start).toBe(3);
    const c = clipLayer(layer('A'), 2, 3.5)!;
    expect(c.span).toMatchObject({ start: 2, end: 3.5, fadeIn: 0, fadeOut: 0 });
    expect(c.tracks['p.y'].map((k) => k.t)).toEqual([3]);
    expect(clipLayer(layer('A'), 5, 6)).toBeNull();
    expect(clipLayer(layer('A', { span: null }), 5, 6)!.span).toMatchObject({ start: 5, end: 6 });
    const copy = cloneLayer(layer('A'));
    expect(copy.id).not.toBe('l-A');
    expect(copy.tracks['p.y'][0].id).not.toBe('k1');
    const taken = new Set(['a']);
    expect([uniqueName('A', taken), uniqueName('A', taken)]).toEqual(['A (2)', 'A (3)']);
  });
});
