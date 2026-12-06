import { describe, expect, it } from 'vitest';
import { applySetup, compactSetup, docToSetup, type ApplyContext, type Setup } from '../src/core/setup';
import { mergeNamed, preparePatch, rebaseSetup } from '../src/core/setupMerge';
import { emptyDoc, migrateDoc } from '../src/core/docDefaults';
import { MATERIAL_PRESETS, fillPartMaterial, isAnimated, materialAt, presetById } from '../src/core/materials';
import { partsTable } from '../src/core/partsTable';
import type { Doc } from '../src/types';

const MESHES = ['Case', 'Lid', 'Keys', 'Screen'];
const COLOURS = ['#808080', '#808080', '#1a1a1a', '#000000'];

const ctx: ApplyContext = {
  resolveTarget: (t) => {
    const i = MESHES.indexOf(t.mesh);
    return i < 0 ? `there is no mesh named "${t.mesh}"` : [{ meshKey: i, triangles: t.facing ? [0, 1] : [0, 1, 2, 3] }];
  },
  resolveColor: (c) => {
    const out = COLOURS.flatMap((x, i) => (x === c ? [{ meshKey: i }] : []));
    return out.length ? out : `no part has the colour ${c}`;
  },
  resolveFileMaterial: (n) => (n.toLowerCase() === 'anodised' ? [{ meshKey: 0 }, { meshKey: 1 }] : `no part uses a file material named "${n}"`),
};

function doc(): Doc {
  const d = emptyDoc();
  d.objects = migrateDoc({ model: { kind: 'sample', id: 'handheld' } }).objects;
  return d;
}

const setupWith = (d: Doc, materials: unknown): Setup => ({ ...docToSetup(d), materials: materials as Setup['materials'] });

describe('part materials', () => {
  it('fromFile keeps the file material and changes only the values given; parts by file material name', () => {
    const r = applySetup(doc(), setupWith(doc(), [
      { name: 'Glow', fromFile: true, parts: [{ material: 'Anodised' }], emissive: '#ff3300' },
      { name: 'Tint', fromFile: true, parts: ['anodised'], color: '#112233', roughness: 0.4 },
    ]), ctx);
    expect(r.errors).toEqual([]);
    const [glow, tint] = r.doc.materials!;
    expect(glow.parts).toEqual([{ meshKey: 0 }, { meshKey: 1 }]);
    expect(glow.fromFile).toBe(true);
    expect(glow.emissive).toBe('#ff3300');
    expect(glow.changes ?? []).toEqual([]);
    expect(tint.parts).toEqual([{ meshKey: 0 }, { meshKey: 1 }]);
    expect(tint.changes!.slice().sort()).toEqual(['color', 'roughness']);
    const back = docToSetup(r.doc).materials!;
    expect(back[0]).toMatchObject({ name: 'Glow', fromFile: true, emissive: '#ff3300' });
    expect(back[0]).not.toHaveProperty('metalness');
    expect(back[1]).toMatchObject({ name: 'Tint', fromFile: true, color: '#112233', roughness: 0.4 });
    expect(back[1]).not.toHaveProperty('metalness');
  });

  it('old projects get an empty list, partial entries get defaults', () => {
    expect(migrateDoc({}).materials).toEqual([]);
    const m = fillPartMaterial({ id: 'm', name: 'Body', parts: [{ meshKey: 1 }, { meshKey: -1 } as never], metalness: 7 });
    expect(m.parts).toEqual([{ meshKey: 1 }]);
    expect(m.metalness).toBe(1);
    expect(m.opacity).toBe(1);
  });

  it('applies presets to parts by name, by colour and by faces', () => {
    const r = applySetup(
      doc(),
      setupWith(doc(), [
        { name: 'Body', preset: 'space-grey', parts: ['Case', 'Lid'] },
        { name: 'Keys', preset: 'plastic-black', parts: [{ color: '#1a1a1a' }], roughness: 0.7 },
        { name: 'Glass', preset: 'glass', parts: [{ mesh: 'Screen', facing: 'front' }] },
      ]),
      ctx,
    );
    expect(r.errors).toEqual([]);
    const [body, keys, glass] = r.doc.materials!;
    expect(body.parts).toEqual([{ meshKey: 0 }, { meshKey: 1 }]);
    expect(body.color).toBe(presetById('space-grey')!.color);
    expect(body.metalness).toBe(1);
    expect(keys.parts).toEqual([{ meshKey: 2 }]);
    expect(keys.roughness).toBe(0.7);
    expect(glass.parts).toEqual([{ meshKey: 3, triangles: [0, 1] }]);
    expect(glass.transmission).toBe(1);
    expect(r.summary.join(' ')).toContain('New material "Body"');
  });

  it('reports unknown meshes, colours and presets', () => {
    const r = applySetup(doc(), setupWith(doc(), [{ name: 'A', parts: ['Cse'] }]), ctx);
    expect(r.errors[0]).toContain('no mesh named "Cse"');
    const c = applySetup(doc(), setupWith(doc(), [{ name: 'A', parts: [{ color: '#123456' }] }]), ctx);
    expect(c.errors[0]).toContain('#123456');
    const p = applySetup(doc(), setupWith(doc(), [{ name: 'A', preset: 'chrom', parts: ['Case'] }]), ctx);
    expect(p.errors).toEqual([]);
    expect(p.warnings.join(' ')).toContain('did you mean "chrome"');
  });

  it('round-trips through the setup and its compact form without changes', () => {
    const first = applySetup(doc(), setupWith(doc(), [{ name: 'Body', preset: 'aluminium', parts: ['Case'], keyframes: { color: [{ t: 0, v: '#ff0000' }, { t: 2, v: 'blue' }] } }]), ctx).doc;
    const compact = compactSetup(docToSetup(first));
    expect(compact.materials![0]).toEqual({ name: 'Body', preset: 'aluminium', keyframes: { color: [{ t: 0, v: '#ff0000' }, { t: 2, v: '#0000ff' }] } });
    const again = applySetup(first, compact, ctx);
    const noIds = (d: Doc) => JSON.parse(JSON.stringify(d.materials).replace(/"id":"k[^"]*",/g, ''));
    expect(noIds(again.doc)).toEqual(noIds(first));
    expect(again.summary).toEqual(['No visible changes.']);
  });

  it('a new preset in a patch replaces the values the sender left alone', () => {
    const first = applySetup(doc(), setupWith(doc(), [{ name: 'Body', preset: 'aluminium', parts: ['Case'] }]), ctx).doc;
    const full = docToSetup(first) as unknown as Record<string, unknown>;
    const next = mergeNamed(full, { materials: { Body: { preset: 'gold' } } }) as unknown as Setup;
    const r = applySetup(first, next, ctx);
    expect(r.doc.materials![0].color).toBe(presetById('gold')!.color);
    expect(r.doc.materials![0].parts).toEqual([{ meshKey: 0 }]);
    // An explicit value next to the preset wins.
    const tinted = applySetup(first, mergeNamed(full, { materials: { Body: { preset: 'gold', roughness: 0.9 } } }) as unknown as Setup, ctx);
    expect(tinted.doc.materials![0].roughness).toBe(0.9);
    expect(tinted.doc.materials![0].metalness).toBe(1);
  });

  it('"existing" keeps the parts and adds more', () => {
    const first = applySetup(doc(), setupWith(doc(), [{ name: 'Body', parts: ['Case'] }]), ctx).doc;
    const r = applySetup(first, setupWith(first, [{ name: 'Body', parts: ['existing', 'Lid', 'Case'] }]), ctx);
    expect(r.doc.materials![0].parts).toEqual([{ meshKey: 0 }, { meshKey: 1 }]);
  });

  it('a setup without materials keeps them (older AI answers)', () => {
    const first = applySetup(doc(), setupWith(doc(), [{ name: 'Body', parts: ['Case'] }]), ctx).doc;
    const { materials: _m, ...rest } = docToSetup(first);
    void _m;
    expect(applySetup(first, rest as Setup, ctx).doc.materials).toEqual(first.materials);
  });

  it('patches: misspelled names are errors, lists merge by name', () => {
    const first = applySetup(doc(), setupWith(doc(), [{ name: 'Body', parts: ['Case'] }]), ctx).doc;
    const current = compactSetup(docToSetup(first)) as unknown as Record<string, unknown>;
    const bad = preparePatch(current, { materials: { Bdy: { roughness: 0.2 } } });
    expect(bad.errors[0]).toContain('did you mean "Body"');
    const ok = preparePatch(current, { materials: [{ name: 'Keys', parts: ['Keys'] }] });
    expect(ok.errors).toEqual([]);
    const merged = mergeNamed(current, ok.patch) as unknown as Setup;
    expect(merged.materials!.map((m) => m.name)).toEqual(['Body', 'Keys']);
  });

  it("keeps the user's material edits when an agent sends a whole setup", () => {
    const base = applySetup(doc(), setupWith(doc(), [{ name: 'Body', parts: ['Case'] }]), ctx).doc;
    const seen = compactSetup(docToSetup(base)) as unknown as Record<string, unknown>;
    const user = structuredClone(base);
    user.materials![0].roughness = 0.8;
    const theirs = mergeNamed(seen, { materials: { Keys: { preset: 'rubber', parts: ['Keys'] } } });
    const r = rebaseSetup(seen, theirs, compactSetup(docToSetup(user)) as unknown as Record<string, unknown>);
    const out = applySetup(user, r.setup as unknown as Setup, ctx).doc;
    expect(out.materials!.map((m) => [m.name, m.roughness])).toEqual([
      ['Body', 0.8],
      ['Keys', presetById('rubber')!.roughness],
    ]);
  });

  it('evaluates keyframes only where there are any', () => {
    const m = fillPartMaterial({ id: 'm', name: 'M', color: '#000000', tracks: { roughness: [{ id: 'a', t: 0, v: 0, ease: 'linear' }, { id: 'b', t: 1, v: 1, ease: 'linear' }] } });
    expect(isAnimated(m)).toBe(true);
    expect(isAnimated(fillPartMaterial({}))).toBe(false);
    expect(materialAt(m, 0.5)).toEqual({ color: '#000000', metalness: 1, roughness: 0.5, opacity: 1 });
  });

  it('every preset is a valid material', () => {
    for (const p of MATERIAL_PRESETS) {
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/);
      for (const k of ['metalness', 'roughness', 'clearcoat', 'transmission', 'opacity'] as const) expect(p[k]).toBeGreaterThanOrEqual(0);
    }
    expect(new Set(MATERIAL_PRESETS.map((p) => p.id)).size).toBe(MATERIAL_PRESETS.length);
  });

  it('the parts table shows file material and material columns only when used', () => {
    const base = { triangles: 2, center: [0, 0, 0] as [number, number, number], size: [1, 1, 1] as [number, number, number], facing: { front: 1 } };
    expect(partsTable([{ name: 'A', ...base }])).not.toContain('material');
    const t = partsTable([{ name: 'A', ...base, fileMaterial: 'grey #808080', material: 'Body' }, { name: 'B', ...base, fileMaterial: 'black #000000' }]);
    expect(t.split('\n')[0]).toContain('| file material | material');
    expect(t.split('\n')[1]).toMatch(/grey #808080 \| Body$/);
  });
});
