import { describe, expect, it } from 'vitest';
import { applySetup, buildPrompt, compactPatch, compactSetup, docToSetup, parseSetupText, type ApplyContext, type ModelInfo } from '../src/core/setup';
import { diffSetup, rebaseSetup } from '../src/core/setupMerge';
import { emptyDoc, migrateDoc } from '../src/core/docDefaults';
import type { Doc } from '../src/types';
import { defaultParams } from '../src/content/generators';
import { fontAssetIds, fontFamilyValue } from '../src/content/fonts';

function doc(): Doc {
  const d = emptyDoc();
  d.name = 'Phone';
  d.model = { kind: 'sample', id: 'handheld' };
  d.assets = [{ id: 'a1', name: 'intro.mp4', mime: 'video/mp4', size: 10 }];
  d.surfaces = migrateDoc({
    surfaces: [
      {
        id: 's1',
        name: 'Display',
        parts: [{ meshKey: 2, triangles: [0, 1] }],
        layers: [
          { id: 'l1', name: 'UI', kind: 'uimock', params: { ...defaultParams('uimock'), scale: 1.2 }, tracks: {}, span: { start: 1, end: 4, fadeIn: 0.3, fadeOut: 0.3 } },
          { id: 'l2', name: 'Clip', kind: 'video', assetId: 'a1', params: { start: 0, speed: 1, trimIn: 0, trimOut: 0, loop: true }, tracks: {} },
        ],
        tracks: { emissive: [{ id: 'k', t: 0, v: 1, ease: 'linear' }, { id: 'k2', t: 2, v: 3, ease: 'linear' }] },
      } as never,
    ],
  }).surfaces;
  d.scenes = [
    { id: 'sc1', name: 'Idle', start: 0, end: 1, loop: true, next: null },
    { id: 'sc2', name: 'Call', start: 1, end: 4, loop: false, next: 'sc1' },
  ];
  return d;
}

const ctx: ApplyContext = {
  resolveTarget: (t) => (t.mesh === 'LED' ? [{ meshKey: 4, triangles: [0, 1, 2] }] : `no mesh named "${t.mesh}"`),
};

const model: ModelInfo = {
  name: 'Handheld',
  meshes: [{ name: 'LED', triangles: 3, center: [0.3, 1.6, 0.1], size: [0.05, 0.05, 0.02], facing: { front: 0.9 } }],
  clips: [],
  assets: [{ name: 'intro.mp4', kind: 'video' }],
};

describe('facecast-setup', () => {
  it('sets the floor: merged, checked, null removes', () => {
    const d = doc();
    const v = { format: 'facecast-setup', version: 1, surfaces: docToSetup(d).surfaces } as const;
    let r = applySetup(d, { ...v, scene: { floor: { type: 'cyclorama', color: '#FF6347', contact: 3 } } } as never, ctx);
    expect(r.errors).toEqual([]);
    expect(r.doc.scene.floor).toEqual({ type: 'cyclorama', color: '#ff6347', contact: 1 });
    r = applySetup(r.doc, { ...v, scene: { floor: { color: null, shadow: 0.5, type: 'rug' } } } as never, ctx);
    expect(r.doc.scene.floor).toEqual({ type: 'cyclorama', shadow: 0.5, contact: 1 });
    expect(r.warnings.join(' ')).toContain('scene.floor.type "rug"');
    expect((docToSetup(r.doc).scene as { floor?: unknown }).floor).toEqual({ type: 'cyclorama', shadow: 0.5, contact: 1 });
    r = applySetup(r.doc, { ...v, scene: { floor: null } } as never, ctx);
    expect(r.doc.scene.floor).toBeUndefined();
  });

  it('round-trips the current project without changes', () => {
    const d = doc();
    const r = applySetup(d, docToSetup(d), ctx);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const s = r.doc.surfaces[0];
    expect(s.id).toBe('s1');
    expect(s.parts).toEqual(d.surfaces[0].parts);
    expect(s.layers.map((l) => [l.name, l.kind, l.span, l.params])).toEqual(d.surfaces[0].layers.map((l) => [l.name, l.kind, l.span, l.params]));
    expect(s.layers[1].assetId).toBe('a1');
    expect(s.tracks.emissive.map((k) => [k.t, k.v])).toEqual([[0, 1], [2, 3]]);
    expect(r.doc.scenes).toEqual(d.scenes);
  });

  it('extracts JSON from a typical AI reply', () => {
    const reply = 'Here you go:\n```json\n{"format":"facecast-setup","version":1,"surfaces":[]}\n```\n- removed everything';
    expect(parseSetupText(reply).setup?.surfaces).toEqual([]);
    expect(parseSetupText('{"surfaces": []}').setup?.format).toBe('facecast-setup');
    expect(parseSetupText('no json here').error).toMatch(/No JSON/);
    expect(parseSetupText('```json\n{"broken": \n```').error).toMatch(/could not be read/);
  });

  it('adds a Surface on a mesh, validates params and reports changes', () => {
    const d = doc();
    const setup = docToSetup(d);
    setup.surfaces.push({
      name: 'Status LED',
      target: { mesh: 'LED' },
      material: { emissive: 4, glass: false },
      layers: [
        { name: 'Blink', kind: 'blink', params: { color: '#ff3b30', on: 0.2, off: 99, mode: 'nope', bogus: 1 } as never, keyframes: { 'p.color': [{ t: 0, v: '#ff0000' }, { t: 9999, v: 'red' }, { t: 1, v: 'not a colour' }] } },
      ],
    });
    const r = applySetup(d, setup, ctx);
    expect(r.errors).toEqual([]);
    const led = r.doc.surfaces.find((s) => s.name === 'Status LED')!;
    expect(led.parts).toEqual([{ meshKey: 4, triangles: [0, 1, 2] }]);
    const p = led.layers[0].params;
    expect(p.color).toBe('#ff3b30');
    expect(p.off).toBe(10); // clamped to the generator's max
    expect(p.mode).toBe('blink'); // invalid option → default
    expect(led.layers[0].tracks['p.color']).toHaveLength(2); // "red" is read as #ff0000; "not a colour" is skipped
    expect(led.layers[0].tracks['p.color'][1].v).toBe('#ff0000');
    expect(r.warnings.join('\n')).toMatch(/bogus/);
    expect(r.warnings.join('\n')).toMatch(/mode/);
    expect(r.summary.join('\n')).toMatch(/New Surface "Status LED"/);
  });

  it('refuses unknown kinds, unknown meshes and duplicate names without changing the project', () => {
    const d = doc();
    const r = applySetup(d, { format: 'facecast-setup', version: 1, surfaces: [
      { name: 'A', target: { mesh: 'Nope' }, layers: [] },
      { name: 'Display', target: 'existing', layers: [{ name: 'x', kind: 'sparkles' as never }] },
      { name: 'Display', target: 'existing', layers: [] },
    ] }, ctx);
    expect(r.errors.length).toBe(3);
    expect(r.doc).toBe(d);
  });

  it('builds a prompt with instructions, reference, model and current setup', () => {
    const p = buildPrompt(doc(), model, 'Make the LED blink red');
    expect(p).toMatch(/## Instructions/);
    expect(p).toMatch(/\*\*blink\*\*/);
    expect(p).toMatch(/\| LED \| 3 \|/);
    expect(p).toMatch(/"format": "facecast-setup"/);
    expect(p).toMatch(/Make the LED blink red/);
  });
});

describe('change summary', () => {
  it('stays quiet about unchanged surfaces', () => {
    const d = doc();
    expect(applySetup(d, docToSetup(d), ctx).summary).toEqual(['No visible changes.']);
  });
});

describe('basic layers in the prompt and setups', () => {
  it('documents the building blocks and canvas aspects', () => {
    const p = buildPrompt(doc(), { ...model, surfaces: [{ name: 'Display', aspect: 0.62 }] }, 'x');
    expect(p).toContain('### Composing with basic layers');
    expect(p).toContain('```json\n[\n  { "name": "Bg"');
    expect(p).toContain('"Display" 0.62 (portrait)');
    for (const k of ['**shape**', '**label**', '**icon**', '**path**', '**pattern**']) expect(p).toContain(k);
  });
  it('applies a composition of basic layers with keyframes', () => {
    const d = doc();
    const s = docToSetup(d);
    s.surfaces[0].layers = [
      { name: 'Ring', kind: 'shape', params: { shape: 'arc', sweep: 0, fill: '#22c55e' }, keyframes: { 'p.sweep': [{ t: 0, v: 0 }, { t: 3, v: 360 }] } },
      { name: 'Value', kind: 'label', params: { text: '42%', size: 14 } },
      { name: 'Icon', kind: 'icon', params: { icon: 'bolt', color: '#ffd166' } },
      { name: 'Logo', kind: 'path', params: { d: 'M2 2L22 22', draw: 0 }, keyframes: { 'p.draw': [{ t: 0, v: 0 }, { t: 1, v: 100 }] } },
      { name: 'Scan', kind: 'pattern', blend: 'multiply', params: { pattern: 'scanlines', cells: 80 } },
    ];
    const r = applySetup(d, s, ctx);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.doc.surfaces[0].layers.map((l) => l.kind)).toEqual(['shape', 'label', 'icon', 'path', 'pattern']);
    expect(r.doc.surfaces[0].layers[0].tracks['p.sweep']).toHaveLength(2);
  });
});

describe('objects in setups', () => {
  it('moves, animates and parents existing objects, but cannot add new ones', () => {
    const d = doc();
    d.objects = [
      { id: 'main', name: 'Phone', source: { kind: 'sample', id: 'handheld' }, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, parent: null, visible: true, upAxis: 'y', tracks: {} },
      { id: 'o2', name: 'Charger', source: { kind: 'sample', id: 'speaker' }, position: [2, 0, 0], rotation: [0, 0, 0], scale: 1, parent: null, visible: true, upAxis: 'y', tracks: {} },
    ];
    const s = docToSetup(d);
    expect(s.objects!.map((o) => o.name)).toEqual(['Phone', 'Charger']);
    s.objects![0].keyframes = { px: [{ t: 0, v: -2, ease: 'easeOut' }, { t: 2, v: 2 }], bogus: [{ t: 0, v: 1 }] };
    s.objects![0].parent = 'Charger';
    s.objects!.push({ name: 'Tablet', position: [5, 0, 0] });
    const r = applySetup(d, s, ctx);
    expect(r.errors).toEqual([]);
    const phone = r.doc.objects[0];
    expect(phone.tracks.px.map((k) => k.v)).toEqual([-2, 2]);
    expect(phone.parent).toBe('o2');
    expect(r.doc.objects).toHaveLength(2);
    expect(r.warnings.join('\n')).toMatch(/Tablet/);
    expect(r.warnings.join('\n')).toMatch(/bogus/);
    expect(r.summary.join('\n')).toMatch(/Object "Phone": animated/);
  });
  it('refuses parent loops', () => {
    const d = doc();
    d.objects = [
      { id: 'a', name: 'A', source: { kind: 'sample', id: 'handheld' }, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, parent: 'b', visible: true, upAxis: 'y', tracks: {} },
      { id: 'b', name: 'B', source: { kind: 'sample', id: 'watch' }, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, parent: null, visible: true, upAxis: 'y', tracks: {} },
    ];
    const s = docToSetup(d);
    s.objects![1].parent = 'A';
    const r = applySetup(d, s, ctx);
    expect(r.doc.objects[1].parent).toBe(null);
    expect(r.warnings.join('\n')).toMatch(/loop/);
  });
});

describe('uploaded fonts', () => {
  it('are referred to by file name in setups and resolved back to the asset', () => {
    const d = doc();
    d.assets.push({ id: 'f1', name: 'Brand.woff2', mime: 'font/woff2', size: 10 });
    const s = docToSetup(d);
    s.surfaces[0].layers = [{ name: 'Title', kind: 'label', params: { text: 'Hi', font: 'brand.woff2' } }];
    const r = applySetup(d, s, ctx);
    expect(r.warnings).toEqual([]);
    expect(r.doc.surfaces[0].layers[0].params.font).toBe(fontFamilyValue('f1'));
    expect(fontAssetIds(r.doc.surfaces)).toEqual(['f1']);
    // And back out by name.
    expect(docToSetup(r.doc).surfaces[0].layers[0].params?.font).toBe('Brand.woff2');
  });
});

describe('masks', () => {
  it('apply a track matte from a setup and round-trip it', () => {
    const d = doc();
    const s = docToSetup(d);
    s.surfaces[0].layers = [
      { name: 'Circle', kind: 'shape', params: { shape: 'ellipse', w: 0 }, keyframes: { 'p.w': [{ t: 0, v: 0 }, { t: 1, v: 250 }] } },
      { name: 'Content', kind: 'gradient', matte: 'alpha' },
      // The first layer has nothing below it: a matte there is dropped.
    ];
    const r = applySetup(d, s, ctx);
    expect(r.errors).toEqual([]);
    expect(r.doc.surfaces[0].layers.map((l) => l.matte ?? null)).toEqual([null, 'alpha']);
    expect(docToSetup(r.doc).surfaces[0].layers[1].matte).toBe('alpha');
    const bad = docToSetup(d);
    bad.surfaces[0].layers = [{ name: 'Only', kind: 'gradient', matte: 'invert' }];
    expect(applySetup(d, bad, ctx).doc.surfaces[0].layers[0].matte).toBeUndefined();
  });
});

describe('audio links', () => {
  it('apply valid sound reactions, skip invalid ones and round-trip them', () => {
    const d = doc();
    const s = docToSetup(d);
    s.surfaces[0].layers = [
      {
        name: 'Dot',
        kind: 'shape',
        audio: [
          { band: 'bass', target: 'scale', min: 1, max: 1.3 },
          { band: 'level', target: 'p.w', min: 10, max: 40 },
          // Unknown band and non-numeric parameter: skipped with warnings.
          { band: 'sub' as never, target: 'opacity', min: 0, max: 1 },
          { band: 'mid', target: 'p.color' as never, min: 0, max: 1 },
        ],
      },
    ];
    const r = applySetup(d, s, ctx);
    expect(r.errors).toEqual([]);
    const audio = r.doc.surfaces[0].layers[0].audio;
    expect(audio).toEqual([
      { band: 'bass', target: 'scale', min: 1, max: 1.3 },
      { band: 'level', target: 'p.w', min: 10, max: 40 },
    ]);
    expect(r.warnings.filter((w) => w.includes('audio link')).length).toBe(2);
    expect(docToSetup(r.doc).surfaces[0].layers[0].audio).toEqual(audio);
  });
});

describe('compact setup (what agents read)', () => {
  // Layer and key ids are made fresh on every apply: compare everything else.
  const noIds = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(noIds) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'id').map(([k, x]) => [k, noIds(x)])) : v;
  function rich(): Doc {
    const d = doc();
    d.surfaces[0].layers.push(
      { id: 'l3', name: 'Clock', kind: 'label', visible: true, opacity: 0.8, blend: 'screen', fit: 'fill', params: { ...defaultParams('label'), text: '9:41', size: 20 }, tracks: { opacity: [{ id: 'k3', t: 1, v: 0, ease: 'easeInOut' }, { id: 'k4', t: 2, v: 1, ease: 'easeOut' }] }, span: null, motion: [{ type: 'fade-in', duration: 0.4 }] } as never,
      { id: 'l4', name: 'Dot', kind: 'shape', visible: false, opacity: 1, blend: 'normal', fit: 'fill', params: defaultParams('shape'), tracks: {}, span: null, motion: [] } as never,
    );
    d.surfaces[0].material = { ...d.surfaces[0].material, emissive: 2.5 };
    return d;
  }

  it('applies to exactly the same project as the full setup, in far fewer characters', () => {
    const d = rich();
    const full = docToSetup(d);
    const compact = compactSetup(full);
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(full).length * 0.75);
    const a = applySetup(d, full, ctx);
    const b = applySetup(d, compact, ctx);
    expect(b.errors).toEqual([]);
    expect(noIds(b.doc)).toEqual(noIds(a.doc));
    // Defaults are left out; values that differ stay.
    const layers = compact.surfaces[0].layers as unknown as Record<string, unknown>[];
    const clock = layers.find((l) => l.name === 'Clock')!;
    expect(clock).toMatchObject({ opacity: 0.8, blend: 'screen', params: { text: '9:41', size: 20 } });
    expect(clock).not.toHaveProperty('visible');
    expect(clock.params).not.toHaveProperty('color');
    expect((clock.keyframes as Record<string, unknown[]>).opacity).toEqual([{ t: 1, v: 0 }, { t: 2, v: 1, ease: 'easeOut' }]);
    expect(layers.find((l) => l.name === 'Dot')).toMatchObject({ visible: false });
  });

  it("rebasing an agent's whole setup on the compact view keeps the user's edits and the agent's", () => {
    const d = rich();
    const seen = compactSetup(docToSetup(d)) as unknown as Record<string, unknown>;
    // The agent changes the clock text in what it read...
    const theirs = structuredClone(seen) as never as { surfaces: { layers: { name: string; params: Record<string, unknown> }[] }[] };
    theirs.surfaces[0].layers.find((l) => l.name === 'Clock')!.params.text = '10:00';
    // ...while the user dims the UI layer in the editor.
    const edited = structuredClone(d);
    edited.surfaces[0].layers[0].opacity = 0.5;
    const r = rebaseSetup(seen, theirs, compactSetup(docToSetup(edited)) as unknown as Record<string, unknown>);
    expect(r.conflicts).toEqual([]);
    expect(r.userChanges).toEqual(['surfaces › Display › layers › UI › opacity']);
    const out = applySetup(edited, r.setup as never, ctx);
    expect(out.errors).toEqual([]);
    const layers = out.doc.surfaces[0].layers;
    expect(layers.find((l) => l.name === 'Clock')!.params.text).toBe('10:00');
    expect(layers.find((l) => l.name === 'UI')!.opacity).toBe(0.5);
    expect(noIds(layers.find((l) => l.name === 'Dot'))).toEqual(noIds(applySetup(d, docToSetup(d), ctx).doc.surfaces[0].layers.find((l) => l.name === 'Dot')));
  });
});

describe('changes since the last read', () => {
  it('lists new items compactly and keeps changed values, defaults included', () => {
    const d = doc();
    const after = structuredClone(d);
    after.surfaces[0].layers[0].opacity = 1;
    after.surfaces[0].layers.push({ id: 'l9', name: 'Badge', kind: 'label', visible: true, opacity: 1, blend: 'normal', fit: 'fill', params: { ...defaultParams('label'), text: 'New' }, tracks: {}, span: null, motion: [] } as never);
    d.surfaces[0].layers[0].opacity = 0.5;
    const base = docToSetup(d);
    const patch = compactPatch(diffSetup(base, docToSetup(after))!, base);
    expect(patch).toEqual({ surfaces: { Display: { layers: { UI: { opacity: 1 }, Badge: { name: 'Badge', kind: 'label', params: { text: 'New' } } } } } });
  });
});

