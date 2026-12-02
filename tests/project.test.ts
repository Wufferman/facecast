import { describe, expect, it } from 'vitest';
import { deserializeProject, serializeProject } from '../src/core/project';
import { emptyDoc, migrateDoc } from '../src/core/docDefaults';
import type { Doc } from '../src/types';

function sampleDoc(): Doc {
  const doc = emptyDoc();
  doc.name = 'Test';
  doc.model = { kind: 'file', assetId: 'm1', name: 'thing.stl', format: 'stl' };
  doc.assets = [
    { id: 'm1', name: 'thing.stl', mime: 'model/stl', size: 4 },
    { id: 'img', name: 'a.png', mime: 'image/png', size: 3 },
  ];
  doc.surfaces = migrateDoc({
    surfaces: [
      {
        id: 's1',
        name: 'Screen',
        parts: [{ meshKey: 0, triangles: [1, 2, 3] }],
        layers: [{ id: 'l1', name: 'Blink', kind: 'blink', params: { color: '#00ff00' }, tracks: {} } as never],
      } as never,
    ],
  }).surfaces;
  return doc;
}

describe('project serialization', () => {
  it('round-trips the document and assets', () => {
    const doc = sampleDoc();
    const bytes = serializeProject(doc, [
      { id: 'm1', data: new Uint8Array([1, 2, 3, 4]) },
      { id: 'img', data: new Uint8Array([9, 8, 7]) },
      { id: 'unused', data: new Uint8Array([0]) },
    ]);
    const out = deserializeProject(bytes);
    expect(out.doc).toEqual(doc);
    expect(out.assets.map((a) => a.id).sort()).toEqual(['img', 'm1']);
    expect(Array.from(out.assets.find((a) => a.id === 'm1')!.data)).toEqual([1, 2, 3, 4]);
  });

  it('rejects other zips', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    expect(() => deserializeProject(zipSync({ 'x.txt': strToU8('hi') }))).toThrow();
  });

  it('fills defaults when migrating partial documents', () => {
    const doc = migrateDoc({ name: 'Old', surfaces: [{ id: 'x' } as never] });
    expect(doc.surfaces[0].uv.projection).toBe('planar');
    expect(doc.scene.bloom.enabled).toBe(true);
    expect(doc.timeline.fps).toBe(30);
  });
});

describe('project round trip keeps newer fields', () => {
  it('preserves layer clips and scenes', () => {
    const doc = sampleDoc();
    doc.surfaces[0].layers[0].span = { start: 1, end: 3, fadeIn: 0.2, fadeOut: 0.4 };
    doc.scenes = [{ id: 'x', name: 'Call', start: 1, end: 3, loop: false, next: null }];
    const out = deserializeProject(serializeProject(doc, [{ id: 'm1', data: new Uint8Array([1]) }]));
    expect(out.doc.surfaces[0].layers[0].span).toEqual({ start: 1, end: 3, fadeIn: 0.2, fadeOut: 0.4 });
    expect(out.doc.scenes).toEqual(doc.scenes);
  });
});
