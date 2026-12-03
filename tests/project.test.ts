import { describe, expect, it } from 'vitest';
import { deserializeProject, serializeProject } from '../src/core/project';
import { emptyDoc, migrateDoc, setMainSource } from '../src/core/docDefaults';
import type { Doc } from '../src/types';

function sampleDoc(): Doc {
  const doc = emptyDoc();
  doc.name = 'Test';
  setMainSource(doc, { kind: 'file', assetId: 'm1', name: 'thing.stl', format: 'stl' });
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

describe('multiple objects', () => {
  it('migrates single-model projects into one object called main', () => {
    const doc = migrateDoc({ model: { kind: 'sample', id: 'watch' }, scene: { upAxis: 'z' } as never });
    expect(doc.objects).toHaveLength(1);
    expect(doc.objects[0]).toMatchObject({ id: 'main', name: 'Watch', upAxis: 'z', position: [0, 0, 0], scale: 1, parent: null });
    expect(doc.model).toEqual({ kind: 'sample', id: 'watch' });
  });
  it('keeps several objects with transforms and tracks', () => {
    const doc = emptyDoc();
    setMainSource(doc, { kind: 'sample', id: 'handheld' });
    doc.objects.push({ ...doc.objects[0], id: 'o2', name: 'Speaker', source: { kind: 'sample', id: 'speaker' }, position: [2.4, 0, 0], parent: 'main', tracks: { px: [{ id: 'k', t: 0, v: 3, ease: 'easeOut' }] } });
    const out = deserializeProject(serializeProject(doc, []));
    expect(out.doc.objects.map((o) => [o.id, o.position[0], o.parent, o.tracks.px?.length ?? 0])).toEqual([['main', 0, null, 0], ['o2', 2.4, 'main', 1]]);
  });
});

describe('embedded poster', () => {
  it('is the first, stored entry and can be read from a partial download', async () => {
    const { serializeProject, deserializeProject, readLeadingPoster } = await import('../src/core/project');
    const { emptyDoc } = await import('../src/core/docDefaults');
    const poster = new Uint8Array(5000).map((_, i) => i % 251);
    const bytes = serializeProject(emptyDoc(), [], { data: poster, ext: 'webp' });
    // Not enough bytes yet.
    expect(readLeadingPoster(bytes.subarray(0, 1000))).toBeNull();
    const head = readLeadingPoster(bytes.subarray(0, 5200));
    expect(head?.mime).toBe('image/webp');
    expect(head?.data).toEqual(poster);
    // The project itself still loads.
    expect(deserializeProject(bytes).doc.version).toBeGreaterThan(0);
    // Files without a poster are simply not matched.
    expect(readLeadingPoster(serializeProject(emptyDoc(), []))).toBeNull();
  });
});

describe('streaming', () => {
  it('reports poster, project and assets as the bytes arrive, soundtrack last', async () => {
    const { serializeProject, createProjectStream } = await import('../src/core/project');
    const { emptyDoc, migrateDoc } = await import('../src/core/docDefaults');
    const doc = migrateDoc({
      ...emptyDoc(),
      assets: [
        { id: 'song', name: 'song.m4a', mime: 'audio/mp4', size: 4000, kind: 'audio' },
        { id: 'img', name: 'a.png', mime: 'image/png', size: 3000, kind: 'image' },
      ] as never,
      audio: { assetId: 'song', name: 'song.m4a', duration: 1, offset: 0, volume: 1, delivery: 'embed', url: '', envelope: null },
    });
    const bytes = serializeProject(doc, [
      { id: 'song', data: new Uint8Array(4000).fill(7) },
      { id: 'img', data: new Uint8Array(3000).fill(3) },
    ], { data: new Uint8Array(500).fill(1), ext: 'webp' });
    const events: string[] = [];
    const stream = createProjectStream({
      onPoster: (d) => events.push(`poster:${d.length}`),
      onProject: (d) => events.push(`project:${d.assets.length}`),
      onAsset: (id, d) => events.push(`${id}:${d.length}:${d[0]}`),
    });
    // Feed in small chunks, like a network download.
    for (let i = 0; i < bytes.length; i += 700) stream.push(bytes.subarray(i, i + 700), i + 700 >= bytes.length);
    await stream.settled();
    expect(events).toEqual(['poster:500', 'project:2', 'img:3000:3', 'song:4000:7']);
  });
});

describe('view-only (locked) projects', () => {
  async function sample() {
    const { serializeProject } = await import('../src/core/project');
    const { emptyDoc, migrateDoc } = await import('../src/core/docDefaults');
    const doc = migrateDoc({
      ...emptyDoc(),
      name: 'Secret sauce',
      assets: [
        { id: 'img', name: 'a.png', mime: 'image/png', size: 3000, kind: 'image' },
        { id: 'song', name: 'song.m4a', mime: 'audio/mp4', size: 4000, kind: 'audio' },
      ] as never,
      audio: { assetId: 'song', name: 'song.m4a', duration: 1, offset: 0, volume: 1, delivery: 'embed', url: '', envelope: null },
    });
    return serializeProject(doc, [
      { id: 'img', data: new Uint8Array(3000).fill(3) },
      { id: 'song', data: new Uint8Array(4000).fill(7) },
    ], { data: new Uint8Array(500).fill(1), ext: 'webp' });
  }

  it('cannot be opened for editing, has nothing readable but the poster, and plays in viewers', async () => {
    const { deserializeProject, readProjectForViewing, VIEW_ONLY_MESSAGE } = await import('../src/core/project');
    const { lockProject } = await import('../src/core/locked');
    const { unzipSync, strFromU8 } = await import('fflate');
    const locked = await lockProject(await sample());
    expect(() => deserializeProject(locked)).toThrow(VIEW_ONLY_MESSAGE);
    const files = unzipSync(locked);
    expect(Object.keys(files)).toEqual(['poster.webp', 'locked.json', 'project.json', 'assets/img', 'assets/song']);
    expect(strFromU8(files['project.json'], true)).not.toContain('Secret sauce');
    expect(files['assets/img'].every((b) => b === 3)).toBe(false);
    const { doc, assets } = await readProjectForViewing(locked, 'anywhere.example');
    expect(doc.name).toBe('Secret sauce');
    expect(assets.map((a) => [a.id, a.data.length, a.data[0]])).toEqual([['img', 3000, 3], ['song', 4000, 7]]);
  });

  it('streams in order, and a site lock is enforced and tamper-evident', async () => {
    const { createProjectStream, readProjectForViewing } = await import('../src/core/project');
    const { lockProject, hostAllowed, normalizeDomains, LOCK_FILE } = await import('../src/core/locked');
    const { unzipSync, zipSync, strFromU8, strToU8 } = await import('fflate');
    const locked = await lockProject(await sample(), ['https://www.Example.com/shop', 'shop.test', 'not a domain']);
    const events: string[] = [];
    const stream = createProjectStream({
      onPoster: (d) => events.push(`poster:${d.length}`),
      onProject: (d) => events.push(`project:${d.name}`),
      onAsset: (id, d) => events.push(`${id}:${d.length}:${d[0]}`),
    }, 'cdn.shop.test');
    for (let i = 0; i < locked.length; i += 900) stream.push(locked.subarray(i, i + 900), i + 900 >= locked.length);
    await stream.settled();
    expect(events).toEqual(['poster:500', 'project:Secret sauce', 'img:3000:3', 'song:4000:7']);

    expect(normalizeDomains(['https://www.Example.com/shop', 'shop.test', 'not a domain'])).toEqual(['shop.test', 'www.example.com']);
    expect(hostAllowed(['example.com'], 'www.example.com')).toBe(true);
    expect(hostAllowed(['example.com'], 'badexample.com')).toBe(false);
    expect(hostAllowed(['example.com'], 'localhost')).toBe(true);
    await expect(readProjectForViewing(locked, 'other.site')).rejects.toThrow(/locked to shop\.test, www\.example\.com/);

    // Adding a site to locked.json doesn't help: the key depends on the list.
    const files = unzipSync(locked);
    const info = JSON.parse(strFromU8(files[LOCK_FILE]));
    info.domains = [];
    files[LOCK_FILE] = strToU8(JSON.stringify(info));
    await expect(readProjectForViewing(zipSync(files), 'other.site')).rejects.toThrow(/damaged or was changed/);
    const errors: string[] = [];
    const s2 = createProjectStream({ onError: (e) => errors.push(e.message) }, 'other.site');
    s2.push(locked, true);
    await s2.settled();
    expect(errors[0]).toMatch(/locked to/);
  });
});
