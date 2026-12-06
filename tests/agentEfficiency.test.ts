import { describe, expect, it } from 'vitest';
import { applySetup, docToSetup, type ApplyContext } from '../src/core/setup';
import { mergeNamed, preparePatch } from '../src/core/setupMerge';
import { emptyDoc } from '../src/core/docDefaults';
import { EASES, ease } from '../src/core/easing';
import { evaluateCamera, evaluateTrack, interpolatePose } from '../src/core/timeline';
import type { Doc } from '../src/types';
import { blendStage, stageAt } from '../src/core/stage';
import { spinAt } from '../src/three/sceneObject';

const ctx: ApplyContext = {
  resolveTarget: (t) => (t.mesh === 'Logo' ? [{ meshKey: 4, triangles: [0, 1] }] : `no mesh named "${t.mesh}"`),
};

function doc(): Doc {
  const d = emptyDoc();
  d.model = { kind: 'sample', id: 'handheld' };
  d.objects = [{ id: 'main', name: 'Phone', source: { kind: 'sample', id: 'handheld' }, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, parent: null, visible: true, upAxis: 'y', tracks: {} }];
  d.shots = [
    { id: 'c1', name: 'Wide', position: [0, 1, 4], target: [0, 0.5, 0], fov: 30 },
    { id: 'c2', name: 'Close', position: [0, 0.6, 1.5], target: [0, 0.5, 0], fov: 25 },
  ];
  d.cameraKeys = [
    { id: 'k1', t: 0, shotId: 'c1', ease: 'easeInOut' },
    { id: 'k2', t: 2, shotId: 'c2', ease: 'easeInOut' },
    { id: 'k3', t: 4, shotId: 'c1', ease: 'easeInOut' },
  ];
  return d;
}

/** A patch applied the way the apply_setup command does it. */
function applyPatch(d: Doc, patch: Record<string, unknown>) {
  const current = docToSetup(d) as unknown as Record<string, unknown>;
  const prep = preparePatch(current, patch);
  expect(prep.errors).toEqual([]);
  return applySetup(d, mergeNamed(current, prep.patch) as never, ctx);
}

describe('patches', () => {
  it('creates a new Surface with the layers given in the same patch, keyed by name or as a list', () => {
    for (const layers of [{ Mark: { kind: 'text', params: { text: 'A' } } }, [{ name: 'Mark', kind: 'text', params: { text: 'A' } }]]) {
      const r = applyPatch(doc(), { surfaces: { Badge: { target: { mesh: 'Logo' }, layers } } });
      expect(r.errors).toEqual([]);
      expect(r.doc.surfaces.find((s) => s.name === 'Badge')?.layers.map((l) => l.name)).toEqual(['Mark']);
      expect(r.summary).toContain('New Surface "Badge" with 1 layer');
    }
  });

  it('edits one camera key by its time and keeps the others', () => {
    const r = applyPatch(doc(), { camera: { keys: { '2': { shot: 'Wide' }, '4': null, '5': { shot: 'Close' } } } });
    expect(r.errors).toEqual([]);
    const name = (id: string) => r.doc.shots.find((s) => s.id === id)?.name;
    expect(r.doc.cameraKeys.map((k) => [k.t, name(k.shotId)])).toEqual([
      [0, 'Wide'],
      [2, 'Wide'],
      [5, 'Close'],
    ]);
  });

  it('merges camera shots given as a list by name instead of replacing them all', () => {
    const r = applyPatch(doc(), { camera: { shots: [{ name: 'Top', position: [0, 4, 0.1], target: [0, 0, 0], fov: 40 }] } });
    expect(r.doc.shots.map((s) => s.name)).toEqual(['Wide', 'Close', 'Top']);
    expect(r.doc.cameraKeys).toHaveLength(3);
  });

  it('refuses a new camera key without a shot, and a key that is not a time', () => {
    const current = docToSetup(doc()) as unknown as Record<string, unknown>;
    expect(preparePatch(current, { camera: { keys: { '3': { ease: 'linear' } } } }).errors[0]).toMatch(/needs a "shot"/);
    expect(preparePatch(current, { camera: { keys: { soon: { shot: 'Wide' } } } }).errors[0]).toMatch(/not a time/);
  });

  it('reports objects only when they really change', () => {
    const d = doc();
    d.objects[0].tracks = { px: [{ id: 'a', t: 0, v: 0, ease: 'easeInOut' }, { id: 'b', t: 1, v: 1, ease: 'easeInOut' }] };
    const same = applySetup(d, docToSetup(d), ctx);
    expect(same.summary.some((s) => s.startsWith('Object'))).toBe(false);
    const moved = applyPatch(d, { objects: { Phone: { position: [1, 0, 0] } } });
    expect(moved.summary.some((s) => s.startsWith('Object "Phone"'))).toBe(true);
  });
});

describe('camera', () => {
  it('cuts: cut on a key holds the key before it, then jumps', () => {
    const r = applyPatch(doc(), { camera: { keys: { '2': { cut: true } } } });
    expect(r.doc.cameraKeys.map((k) => k.ease)).toEqual(['step', 'easeInOut', 'easeInOut']);
    const at = (t: number) => evaluateCamera(r.doc.cameraKeys, r.doc.shots, t)!.position;
    at(1.99).forEach((v, i) => expect(v).toBeCloseTo([0, 1, 4][i]));
    at(2).forEach((v, i) => expect(v).toBeCloseTo([0, 0.6, 1.5][i]));
  });

  it('paths: linear moves straight, spline flows through the keys, orbit stays the default', () => {
    const shots = [
      { id: 'a', name: 'A', position: [-2, 1, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 30 },
      { id: 'b', name: 'B', position: [0, 1, 1] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 30 },
      { id: 'c', name: 'C', position: [2, 1, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 30 },
    ];
    const keys = (path?: 'linear' | 'spline' | 'orbit') => [
      { id: '1', t: 0, shotId: 'a', ease: 'linear' as const, ...(path ? { path } : {}) },
      { id: '2', t: 1, shotId: 'b', ease: 'linear' as const, ...(path ? { path } : {}) },
      { id: '3', t: 2, shotId: 'c', ease: 'linear' as const },
    ];
    // Linear: the midpoint of the chord; orbit keeps the log-mean distance instead.
    const lin = evaluateCamera(keys('linear'), shots, 0.5)!.position;
    lin.forEach((v, i) => expect(v).toBeCloseTo([-1, 1, 2][i]));
    const orb = evaluateCamera(keys(), shots, 0.5)!.position;
    expect(Math.abs(orb[0] + 1) + Math.abs(orb[2] - 2)).toBeGreaterThan(0.05);
    // Spline: passes through the keys, and at B moves sideways (no corner), unlike linear.
    const sp = (t: number) => evaluateCamera(keys('spline'), shots, t)!.position;
    sp(1).forEach((v, i) => expect(v).toBeCloseTo([0, 1, 1][i]));
    const before = sp(0.99), after = sp(1.01);
    expect(Math.abs(after[2] - before[2])).toBeLessThan(0.01);
    expect(after[0] - before[0]).toBeGreaterThan(0.03);
    // Through setups: kept, default left out, unknown warned.
    const r = applyPatch(doc(), { camera: { keys: { '2': { path: 'linear' }, '0': { path: 'zigzag' } } } });
    expect(r.doc.cameraKeys.map((k) => k.path)).toEqual([undefined, 'linear', undefined]);
    expect(r.warnings.join(' ')).toContain('path "zigzag"');
    expect(docToSetup(r.doc).camera!.keys!.map((k) => k.path)).toEqual([undefined, 'linear', undefined]);
  });

  it('focus: shots keep a focus point, keys blend it (rack focus), dof settings round-trip', () => {
    const r = applyPatch(doc(), { scene: { dof: { strength: 20 } }, camera: { shots: { Close: { focus: [0, 0, -2] } } } });
    expect(r.doc.scene.dof).toEqual({ enabled: true, strength: 10, range: 0.4 });
    expect(docToSetup(r.doc).camera!.shots!.find((s) => s.name === 'Close')?.focus).toEqual([0, 0, -2]);
    const wide = r.doc.shots.find((s) => s.name !== 'Close')!;
    const t0 = r.doc.cameraKeys.find((k) => k.shotId === wide.id)!.t;
    const t1 = r.doc.cameraKeys.find((k) => k.shotId !== wide.id)!.t;
    expect(evaluateCamera(r.doc.cameraKeys, r.doc.shots, t0)!.focus).toBeUndefined();
    expect(evaluateCamera(r.doc.cameraKeys, r.doc.shots, t1)!.focus).toEqual([0, 0, -2]);
    const mid = evaluateCamera(r.doc.cameraKeys, r.doc.shots, (t0 + t1) / 2)!.focus!;
    expect(mid[2]).toBeLessThan(wide.target[2]);
    expect(mid[2]).toBeGreaterThan(-2);
    expect(applyPatch(r.doc, { scene: { dof: null } }).doc.scene.dof).toBeUndefined();
  });

  it('rolls: shots keep their roll through setups and blend it between keys', () => {
    const r = applyPatch(doc(), { camera: { shots: { Close: { roll: 90 } } } });
    expect(r.doc.shots.find((s) => s.name === 'Close')?.roll).toBe(90);
    expect(docToSetup(r.doc).camera!.shots!.find((s) => s.name === 'Close')?.roll).toBe(90);
    expect(docToSetup(r.doc).camera!.shots!.find((s) => s.name === 'Wide')?.roll).toBeUndefined();
    expect(evaluateCamera(r.doc.cameraKeys, r.doc.shots, 2)!.roll).toBe(90);
    const a = { position: [0, 0, 2] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 30 };
    expect(interpolatePose(a, { ...a, roll: 90 }, 0.5).roll).toBeCloseTo(45);
    expect(interpolatePose(a, a, 0.5).roll).toBeUndefined();
  });
});

describe('eases and stage', () => {
  it('overshooting eases start at 0, end at 1, and colours stay between their keys', () => {
    for (const e of EASES) {
      expect(ease(e, 0)).toBeCloseTo(0);
      expect(ease(e, 1)).toBeCloseTo(1);
    }
    expect(Math.max(...[0.3, 0.5, 0.7].map((x) => ease('backOut', x)))).toBeGreaterThan(1);
    expect(Math.max(...Array.from({ length: 50 }, (_, i) => ease('bounceOut', i / 49)))).toBeLessThanOrEqual(1);
    const keys = [
      { id: 'a', t: 0, v: '#000000', ease: 'backOut' as const },
      { id: 'b', t: 1, v: '#808080', ease: 'linear' as const },
    ];
    expect(evaluateTrack(keys, 0.5)).toBe('#808080');
  });

  it('takes a tone mapping, and refuses unknown ones', () => {
    const r = applyPatch(doc(), { scene: { toneMapping: 'none' } });
    expect(r.doc.scene.toneMapping).toBe('none');
    const bad = applyPatch(doc(), { scene: { toneMapping: 'filmic' } });
    expect(bad.doc.scene.toneMapping).toBe('aces');
    expect(bad.warnings[0]).toMatch(/not one of aces, agx, neutral, none/);
  });
});

describe('the Guide', () => {
  it('lists what is missing until the brief is complete', async () => {
    const { briefGaps, emptyBrief } = await import('../src/core/brief');
    const all = briefGaps(undefined, { objects: [] });
    expect(all).toEqual(['Describe what to make: the story or what the film should show.', 'Set the length.', 'Pick at least one format (16:9, 9:16…).', 'Add the 3D model(s).']);
    const b = {
      ...emptyBrief(),
      story: 'A 30 second teaser for the probe: it assembles, then measures an ear, for audiologists at a trade fair.',
      duration: 30,
      formats: ['16:9'],
      files: [
        { id: 'f1', assetId: 'a1', name: 'probe.glb', kind: 'model' as const, note: 'The probe, 9 parts' },
        { id: 'f2', assetId: 'a2', name: 'ui.png', kind: 'image' as const, note: '' },
      ],
      questions: [{ id: 'q1', question: 'Which red?' }],
    };
    expect(briefGaps(b, { objects: [] })).toEqual(['Say what "ui.png" is and what to take from it (look, layout, colours…).', "Answer the agent's question."]);
    b.files[1].note = 'The device screen in its result state';
    b.questions[0] = { ...b.questions[0], answer: '#8c0101' } as never;
    expect(briefGaps(b, { objects: [] })).toEqual([]);
    expect(briefGaps({ ...b, story: 'A teaser' }, { objects: [] })[0]).toMatch(/say a little more/i);
  });
});

describe('quick batch', () => {
  it('visible_range writes the visible keys; ground is kept and reported', () => {
    const r = applyPatch(doc(), { objects: { Phone: { visible_range: [1, 2.5], ground: true } } });
    expect(r.errors).toEqual([]);
    const o = r.doc.objects[0];
    expect(o.tracks.visible.map((k) => [k.t, k.v])).toEqual([
      [0, false],
      [1, true],
      [2.5, false],
    ]);
    expect(o.ground).toBe(true);
    expect(docToSetup(r.doc).objects![0].ground).toBe(true);
    expect(evaluateTrack(o.tracks.visible, 1.5)).toBe(true);
    expect(evaluateTrack(o.tracks.visible, 3)).toBe(false);
    const bad = applyPatch(doc(), { objects: { Phone: { visible_range: [3, 1] } } });
    expect(bad.warnings[0]).toMatch(/visible_range needs/);
  });

  it('uv: + offset moves content right/up, + rotation turns it clockwise and makes a wide canvas tall', async () => {
    const { planarUV, DEFAULT_UV } = await import('../src/core/uv');
    // A 2 × 1 rectangle facing the camera (+z): left-bottom, right-bottom, right-top, left-top.
    const quad = [-1, -0.5, 0, 1, -0.5, 0, 1, 0.5, 0, -1, 0.5, 0];
    expect(planarUV(quad, DEFAULT_UV).aspect).toBeCloseTo(2);
    // Offset +0.1 in u: the right edge now shows canvas u 0.9, i.e. the content moved right.
    expect(planarUV(quad, { ...DEFAULT_UV, offset: [0.1, 0] }).uvs[2]).toBeCloseTo(0.9);
    const rot = planarUV(quad, { ...DEFAULT_UV, rotation: 90 });
    expect(rot.aspect).toBeCloseTo(0.5);
    // The top edge of the faces shows the canvas's left edge: content turned clockwise.
    expect(rot.uvs[6]).toBeCloseTo(0);
    expect(rot.uvs[4]).toBeCloseTo(0);
  });

  it('the parts table lists materials only when the file has them', async () => {
    const { partsTable } = await import('../src/core/partsTable');
    const m = { name: 'Board', triangles: 10, center: [0, 0, 0] as [number, number, number], size: [1, 1, 1] as [number, number, number], facing: { top: 1 } };
    expect(partsTable([m])).not.toContain('material');
    const t = partsTable([{ ...m, fileMaterial: 'pcb_green #2e7d32' }, { ...m, name: 'Bare' }]);
    expect(t.split('\n')[0]).toMatch(/\| file material$/);
    expect(t).toContain('| pcb_green #2e7d32');
    expect(t.split('\n')[2]).toMatch(/\| —$/);
  });
});

describe('screen surfaces', () => {
  it('target "screen" makes a surface without faces that keeps its layer options through setups', () => {
    const r = applyPatch(doc(), {
      surfaces: {
        HUD: {
          target: 'screen',
          layers: [
            { name: 'Caption', kind: 'label', params: { text: 'Hi', x: 50, y: 90 }, sizePx: 54, aspects: ['landscape'] },
            { name: 'Tag', kind: 'label', params: { text: 'Phone' }, follow: 'Phone', followOffset: [0, -8] },
          ],
        },
      },
    });
    expect(r.errors).toEqual([]);
    const hud = r.doc.surfaces.find((s) => s.name === 'HUD')!;
    expect(hud.screen).toBe(true);
    expect(hud.parts).toEqual([]);
    expect(hud.layers[0].params.size).toBeCloseTo(5);
    expect(hud.layers[0].aspects).toEqual(['landscape']);
    expect(hud.layers[1].follow).toBe('Phone');
    const out = docToSetup(r.doc).surfaces.find((s) => s.name === 'HUD')!;
    expect(out.target).toBe('screen');
    expect(out.layers[1].followOffset).toEqual([0, -8]);
    // Patched again by name, it stays a screen surface.
    const again = applyPatch(r.doc, { surfaces: { HUD: { visible: false } } });
    expect(again.doc.surfaces.find((s) => s.name === 'HUD')!.screen).toBe(true);
  });

  it('follow, aspects and sizePx only work on screen surfaces', () => {
    const r = applyPatch(doc(), { surfaces: { Badge: { target: { mesh: 'Logo' }, layers: [{ name: 'A', kind: 'label', follow: 'Phone', sizePx: 20 }] } } });
    expect(r.warnings.join('\n')).toMatch(/follow, anchor and aspects only work on screen/);
    expect(r.warnings.join('\n')).toMatch(/sizePx only works on screen/);
    expect(r.doc.surfaces.find((s) => s.name === 'Badge')!.layers[0].follow).toBeUndefined();
  });

  it('the stack keeps layers for the frame shape and moves followers', async () => {
    const { screenStack } = await import('../src/three/screenOverlay');
    const r = applyPatch(doc(), {
      surfaces: {
        HUD: {
          target: 'screen',
          layers: [
            { name: 'Wide', kind: 'label', aspects: ['landscape'] },
            { name: 'Tall', kind: 'label', aspects: ['portrait'] },
            { name: 'Tag', kind: 'label', follow: 'Phone', followOffset: [2, -8] },
          ],
        },
      },
    });
    const at = (aspect: number) => screenStack(r.doc.surfaces, aspect, (n) => (n === 'Phone' ? [40, 60] : null))!.layers;
    expect(at(16 / 9).map((l) => l.name)).toEqual(['Wide', 'Tag']);
    expect(at(9 / 16).map((l) => l.name)).toEqual(['Tall', 'Tag']);
    expect([at(1)[0].params.x, at(1)[0].params.y]).toEqual([42, 52]);
  });

});

describe('material overrides on objects', () => {
  it('are refused with the part-material form to use instead', () => {
    const r = applyPatch(doc(), { objects: { Phone: { materials: { Body: { color: '#ff0000' } } } } });
    expect(r.doc.objects[0]).not.toHaveProperty('materials');
    expect(r.warnings.join('\n')).toMatch(/"fromFile": true/);
    expect(r.warnings.join('\n')).toContain('"name":"Body","fromFile":true,"parts":["Body"],"color":"#ff0000"');
  });
});

describe('canvas window', () => {
  it('crops a region of the canvas to the whole canvas and changes the aspect with it', async () => {
    const { projectUV, DEFAULT_UV } = await import('../src/core/uv');
    // A 2 × 1 rectangle facing the camera: left-bottom, right-bottom, right-top, left-top as two triangles.
    const quad = [-1, -0.5, 0, 1, -0.5, 0, 1, 0.5, 0, -1, -0.5, 0, 1, 0.5, 0, -1, 0.5, 0];
    // Keep the lower 70% (the top 30% is under a bezel).
    const r = projectUV(quad, { ...DEFAULT_UV, window: [0, 30, 100, 100] });
    expect(r.aspect).toBeCloseTo(2 / 0.7);
    // The bottom edge stays v 0; the top edge (canvas y 0%) is now above the canvas.
    expect(r.uvs[1]).toBeCloseTo(0);
    expect(r.uvs[5]).toBeCloseTo(1 / 0.7);
  });

  it('is kept through setups, removed with null, and checked', () => {
    const r = applyPatch(doc(), { surfaces: { Badge: { target: { mesh: 'Logo' }, uv: { window: [0, 30, 100, 100] }, layers: [] } } });
    expect(r.doc.surfaces.find((s) => s.name === 'Badge')!.uv.window).toEqual([0, 30, 100, 100]);
    const kept = applyPatch(r.doc, { surfaces: { Badge: { uv: { rotation: 0 } } } });
    expect(kept.doc.surfaces.find((s) => s.name === 'Badge')!.uv.window).toEqual([0, 30, 100, 100]);
    const gone = applyPatch(r.doc, { surfaces: { Badge: { uv: { window: null } } } });
    expect(gone.doc.surfaces.find((s) => s.name === 'Badge')!.uv.window).toBeUndefined();
    const bad = applyPatch(doc(), { surfaces: { Badge: { target: { mesh: 'Logo' }, uv: { window: [50, 0, 40, 100] }, layers: [] } } });
    expect(bad.warnings.join('\n')).toMatch(/uv.window needs/);
  });
});

describe('groups', () => {
  const three = () => {
    const d = doc();
    const add = (id: string, name: string, x: number, z: number) =>
      d.objects.push({ id, name, source: { kind: 'sample', id: 'watch' }, position: [x, 0, z], rotation: [0, 0, 0], scale: 1, parent: null, visible: true, upAxis: 'y', tracks: {} });
    add('a', 'Tip', 2, 0);
    add('b', 'Body', 4, 2);
    d.objects[2].tracks = { px: [{ id: 'k', t: 1, v: 6, ease: 'easeInOut' }] };
    return d;
  };

  it('a new group sits at the middle of its members, which keep their place', () => {
    const r = applyPatch(three(), { objects: { Probe: { group: ['Tip', 'Body'] } } });
    expect(r.errors).toEqual([]);
    const g = r.doc.objects.find((o) => o.name === 'Probe')!;
    expect(g.source.kind).toBe('group');
    expect(g.position).toEqual([3, 0, 1]);
    const tip = r.doc.objects.find((o) => o.name === 'Tip')!;
    const body = r.doc.objects.find((o) => o.name === 'Body')!;
    expect([tip.parent, body.parent]).toEqual([g.id, g.id]);
    expect(tip.position).toEqual([-1, 0, -1]);
    expect(body.tracks.px[0].v).toBe(3);
    expect(r.summary).toContain('New group "Probe"');
    expect(docToSetup(r.doc).objects!.find((o) => o.name === 'Probe')!.group).toEqual(['Tip', 'Body']);
    // Applying the setup it reads back changes nothing.
    expect(applySetup(r.doc, docToSetup(r.doc), ctx).summary).toEqual(['No visible changes.']);
  });

  it('members leave in place when the list drops them; a file is never made a group', () => {
    const r = applyPatch(three(), { objects: { Probe: { group: ['Tip', 'Body'] } } });
    const out = applyPatch(r.doc, { objects: { Probe: { group: ['Tip'] } } });
    const body = out.doc.objects.find((o) => o.name === 'Body')!;
    expect(body.parent).toBeNull();
    expect(body.position).toEqual([4, 0, 2]);
    expect(out.summary).toContain('Group "Probe": − Body');
    const bad = applyPatch(three(), { objects: { Tip: { group: ['Body'] } } });
    expect(bad.warnings[0]).toMatch(/is a 3D file, not a group/);
  });
});

describe('explode', () => {
  it('plans staggered moves along an axis, out or back in', async () => {
    const { explodeAxis, explodeDistances, explodeMoves } = await import('../src/core/explode');
    expect(explodeAxis('-x')).toEqual([-1, 0, 0]);
    expect(explodeAxis('front')).toEqual([0, 0, 1]);
    expect(explodeAxis([0, 3, 4])).toEqual([0, 0.6, 0.8]);
    expect(explodeAxis('sideways')).toBeNull();
    expect(explodeDistances(3, 0.2)).toEqual([0.2, 0.4, 0.6000000000000001]);
    expect(explodeDistances(3, 0.2, 'center')).toEqual([-0.2, 0, 0.2]);
    expect(explodeDistances(3, [0.1, 0.5])).toEqual([0.1, 0.5, 0.5]);
    const m = explodeMoves([[0, 0, 0], [0, 1, 0]], { axis: [0, 1, 0], distances: [0.5, 1], start: 1, duration: 2, stagger: 0.25, mode: 'assemble' });
    expect(m).toEqual([
      { t0: 1, t1: 3, from: [0, 0.5, 0], to: [0, 0, 0] },
      { t0: 1.25, t1: 3.25, from: [0, 2, 0], to: [0, 1, 0] },
    ]);
  });
});

describe('stage keyframes', () => {
  it('animate exposure, background and bloom; read back the same; checked', async () => {
    const { stageAt } = await import('../src/core/stage');
    const r = applyPatch(doc(), { scene: { keyframes: { exposure: [{ t: 0, v: 1 }, { t: 2, v: 0, ease: 'linear' }], color: [{ t: 0, v: '#000000', ease: 'linear' }, { t: 2, v: 'white' }], glow: [{ t: 0, v: 1 }] } } });
    expect(r.summary).toContain('Stage: animated (exposure, color)');
    expect(r.warnings.join('\n')).toMatch(/unknown keyframe track "glow"/);
    const at = stageAt(r.doc.scene, 1);
    expect(at.exposure).toBeCloseTo(0.5);
    expect(at.color).toBe('#808080');
    expect(at.color2).toBe(r.doc.scene.color2);
    expect(stageAt(r.doc.scene, 3).exposure).toBe(0);
    expect(docToSetup(r.doc).scene!.keyframes!.color[1].v).toBe('#ffffff');
    expect(applySetup(r.doc, docToSetup(r.doc), ctx).summary).toEqual(['No visible changes.']);
    expect(applyPatch(r.doc, { scene: { keyframes: null } }).doc.scene.tracks).toBeUndefined();
  });
});

describe('stage in scene transitions', () => {
  it('mixes exposure, light, background and bloom from what was on screen', async () => {
    const { blendStage } = await import('../src/core/stage');
    const a = doc().scene;
    const b = { ...a, exposure: 0, envIntensity: 2, color: '#ffffff', color2: '#000000', bloom: { ...a.bloom, strength: 3 } };
    const from = { ...a, exposure: 1, envIntensity: 1, color: '#000000', color2: '#000000', bloom: { ...a.bloom, strength: 1 } };
    const m = blendStage(from, b, 0.5);
    expect([m.exposure, m.envIntensity, m.bloom.strength]).toEqual([0.5, 1.5, 2]);
    expect(m.color).toBe('#808080');
    expect(blendStage(from, b, 1)).toEqual(b);
  });
});

describe('lights', () => {
  it('presets expand, given values win, lights patch by name, keys animate them, transitions fade them', () => {
    let r = applyPatch(doc(), { scene: { preset: 'Studio-Dark', exposure: 1.4 } });
    expect(r.summary).toContain('Lighting preset "studio dark"');
    expect(r.doc.scene.exposure).toBe(1.4);
    expect(r.doc.scene.lights!.map((l) => l.name)).toEqual(['Rim', 'Fill']);
    r = applyPatch(r.doc, { scene: { lights: { Rim: { intensity: 5 }, Fill: null }, keyframes: { 'light.Rim.intensity': [{ t: 0, v: 0 }, { t: 1, v: 4 }], key: [{ t: 0, v: 2 }] } } });
    expect(r.doc.scene.lights!.map((l) => [l.name, l.intensity])).toEqual([['Rim', 5]]);
    expect(stageAt(r.doc.scene, 1).lights![0].intensity).toBe(4);
    expect(stageAt(r.doc.scene, 0).key!.intensity).toBe(2);
    expect(applyPatch(r.doc, { scene: { keyframes: { 'light.Nope.intensity': [{ t: 0, v: 1 }] } } }).warnings.join(' ')).toContain('light.Nope.intensity');
    const from = { ...r.doc.scene, lights: [] };
    const half = blendStage(from, r.doc.scene, 0.5);
    expect(half.lights![0].intensity).toBeCloseTo(2.5);
  });
});

describe('object spin', () => {
  it('turns one object between start and end, holds after, round-trips and stops with null', () => {
    const d = doc();
    d.timeline.duration = 8;
    let r = applyPatch(d, { objects: { Phone: { spin: { revolutions: 2, start: 2 } } } });
    const o = r.doc.objects[0];
    expect(o.spin).toEqual({ revolutions: 2, start: 2, end: 8 });
    expect(r.summary.join(' ')).toContain('spinning 2 turns 2–8s');
    expect(spinAt(o, 1)).toBe(0);
    expect(spinAt(o, 5)).toBeCloseTo(360);
    expect(spinAt(o, 9)).toBeCloseTo(720);
    expect(docToSetup(r.doc).objects![0].spin).toEqual({ revolutions: 2, start: 2, end: 8 });
    expect(applyPatch(r.doc, { objects: { Phone: { spin: { start: 5, end: 3 } } } }).warnings.join(' ')).toContain('spin needs end after start');
    r = applyPatch(r.doc, { objects: { Phone: { spin: null } } });
    expect(r.doc.objects[0].spin).toBeUndefined();
  });
});


describe('edit lists', () => {
  it('pick scenes and ranges into cut-downs, trimmed, checked against their name, by name in patches', async () => {
    const { editPieces, editLength, editFrames, editToTimeline } = await import('../src/core/edits');
    const d = doc();
    d.timeline.duration = 30;
    let r = applyPatch(d, {
      scenes: [
        { name: 'Intro', start: 0, end: 5 },
        { name: 'Hero', start: 5, end: 15 },
        { name: 'Outro', start: 25, end: 30 },
      ],
      edits: [
        { name: '15s', cuts: ['Intro', { scene: 'hero', from: 2, to: 7 }, 'Outro'], size: [1080, 1920], reframe: 'fit' },
        { name: '6 s', cuts: [{ start: 10, end: 13 }, 'Outro', 'Nope'] },
      ],
    });
    expect(r.warnings.join(' ')).toContain('Edit "6 s": no scene named "Nope"');
    expect(r.warnings.join(' ')).toContain('Edit "6 s" runs 8.00 s, not 6 s.');
    expect(r.summary).toContain('Edit "15s": Intro → Hero → Outro (15.00 s, 1080×1920 fit)');
    const e = r.doc.edits![0];
    const pieces = editPieces(r.doc, e);
    expect(pieces.map((p) => [p.label, p.start, p.end])).toEqual([['Intro', 0, 5], ['Hero', 7, 12], ['Outro', 25, 30]]);
    expect(editLength(pieces)).toBe(15);
    // 5.5 s into the edit is 0.5 s into the trimmed Hero.
    expect(editToTimeline(pieces, 5.5)).toEqual({ t: 7.5, piece: 1 });
    const f = editFrames(pieces, 10);
    expect(f.times.length).toBe(150);
    expect(f.times[50]).toBe(7);
    expect(f.segments).toEqual([{ start: 0, frames: 50 }, { start: 7, frames: 50 }, { start: 25, frames: 50 }]);
    // Round trip: scenes by name, trims kept.
    const out = docToSetup(r.doc).edits!;
    expect(out[0]).toEqual({ name: '15s', cuts: ['Intro', { scene: 'Hero', from: 2, to: 7 }, 'Outro'], size: [1080, 1920], reframe: 'fit' });
    expect(out[1].cuts).toEqual([{ start: 10, end: 13 }, 'Outro']);
    // A renamed scene keeps its cuts; patches address edits by name; null removes one.
    r = applyPatch(r.doc, { scenes: { Hero: { name: 'Product' } }, edits: { '6 s': null, '15s': { reframe: 'crop' } } });
    expect(r.doc.edits!.map((x) => x.name)).toEqual(['15s']);
    expect(r.doc.edits![0].reframe).toBe('crop');
    expect(editPieces(r.doc, r.doc.edits![0]).map((p) => p.label)).toEqual(['Intro', 'Product', 'Outro']);
  });
});

describe('captions', () => {
  it('read SRT and WebVTT, write them back, follow an edit, and are checked in the setup', async () => {
    const { parseCaptions, toSrt, toVtt, cuesForEdit, captionSurface } = await import('../src/core/captions');
    const srt = '1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>Meet</i> Aster One\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nTwo lines\r\nof text\r\n';
    const cues = parseCaptions(srt);
    expect(cues).toEqual([
      { start: 1, end: 3.5, text: 'Meet Aster One' },
      { start: 4, end: 6, text: 'Two lines\nof text' },
    ]);
    expect(parseCaptions(toVtt(cues))).toEqual(cues);
    expect(toSrt(cues)).toBe('1\n00:00:01,000 --> 00:00:03,500\nMeet Aster One\n\n2\n00:00:04,000 --> 00:00:06,000\nTwo lines\nof text\n');
    expect(toVtt(cues).startsWith('WEBVTT\n\n00:00:01.000 --> 00:00:03.500\n')).toBe(true);
    expect(parseCaptions('WEBVTT\n\n01:02.5 --> 01:04.250 align:center\n<v Ann>Hi')).toEqual([{ start: 62.5, end: 64.25, text: 'Hi' }]);
    // In an edit that plays 4–6 s first, then 0–3 s: cues move with their pieces, slivers drop.
    expect(cuesForEdit(cues, [{ label: 'B', start: 4, end: 6 }, { label: 'A', start: 0, end: 3 }])).toEqual([
      { start: 0, end: 2, text: 'Two lines\nof text' },
      { start: 3, end: 5, text: 'Meet Aster One' },
    ]);

    const d = doc();
    d.timeline.duration = 10;
    let r = applyPatch(d, { captions: { srt, burnIn: true, style: { position: 'top', background: null } } });
    expect(r.summary).toContain('Captions: 2 cues, burned in');
    expect(r.doc.captions!.cues.length).toBe(2);
    const surface = captionSurface(r.doc)!;
    expect(surface.screen).toBe(true);
    expect(surface.layers.map((l) => [l.kind, l.span?.start, l.params.anchor, l.params.backgroundOpacity])).toEqual([
      ['subtitle', 1, 'top', 0],
      ['subtitle', 4, 'top', 0],
    ]);
    // Patches keep the cues; a fast or overlapping cue is flagged.
    r = applyPatch(r.doc, { captions: { burnIn: false } });
    expect(r.doc.captions!.cues.length).toBe(2);
    expect(captionSurface(r.doc)).toBeNull();
    r = applyPatch(r.doc, { captions: { cues: [{ start: 0, end: 0.5, text: 'Far too many words for half a second' }, { start: 0.4, end: 2, text: 'Next' }] } });
    expect(r.warnings.join(' ')).toContain('too briefly to read');
    expect(r.warnings.join(' ')).toContain('starts before');
    expect(docToSetup(r.doc).captions).toEqual({ cues: [{ start: 0, end: 0.5, text: 'Far too many words for half a second' }, { start: 0.4, end: 2, text: 'Next' }], style: { position: 'top', background: null } });
    r = applyPatch(r.doc, { captions: null });
    expect(r.doc.captions).toBeUndefined();
    expect(r.summary).toContain('Captions removed');
  });
});

describe('screen states', () => {
  it('a state is designed once and played on Surfaces over time, with transitions', async () => {
    const { expandStates, stateAt } = await import('../src/core/states');
    const d = doc();
    d.timeline.duration = 10;
    let r = applyPatch(d, {
      surfaces: [
        { name: 'Boot', target: 'state', layers: [{ name: 'Logo', kind: 'label', params: { text: 'Aster' }, motion: [{ type: 'pop-in', duration: 0.3 }] }] },
        { name: 'Ready', target: 'state', layers: [{ name: 'Bg', kind: 'solid', params: { color: '#102030' } }, { name: 'Hint', kind: 'label', params: { text: 'Ready' }, span: { start: 0.5, end: 2, fadeIn: 0, fadeOut: 0 }, keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } }] },
        { name: 'Display', target: { mesh: 'Logo' }, layers: [{ name: 'Status bar', kind: 'label', params: { text: '9:41' } }], plays: [{ state: 'Boot', at: 0 }, { state: 'ready', at: 3, transition: 'push-left' }, { state: 'Nope', at: 5 }] },
      ],
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(' ')).toContain('plays[2]: no screen state named "Nope". States: Boot, Ready');
    expect(r.summary).toContain('New screen state "Boot" with 1 layer');
    expect(r.summary.join(' ')).toContain('"Display" plays Boot at 0 s, Ready at 3 s (push left)');
    const display = r.doc.surfaces.find((s) => s.name === 'Display')!;
    // States below, own layers on top; copies shifted to the play and given the transition.
    expect(display.layers.map((l) => [l.name, l.fromState ? 'state' : 'own', l.span && [l.span.start, l.span.end]])).toEqual([
      ['Logo', 'state', [0, 3.4]],
      ['Bg', 'state', [3, 10]],
      ['Hint', 'state', [3.5, 5]],
      ['Status bar', 'own', null],
    ]);
    const [logo, bg, hint] = display.layers;
    expect(logo.motion!.map((m) => [m.type, m.direction])).toEqual([['pop-in', undefined], ['slide-out', 'left']]);
    expect(bg.motion!.map((m) => [m.type, m.direction, m.amount])).toEqual([['slide-in', 'left', 100]]);
    // A layer that starts later in the state isn't moved by the entrance; its keys follow the play.
    expect(hint.motion).toEqual([]);
    expect(hint.tracks.opacity.map((k) => k.t)).toEqual([3, 4]);
    expect(stateAt(r.doc, display, 3.2)!.name).toBe('Ready');
    // The setup lists only the Surface's own layers and the plays.
    const out = docToSetup(r.doc).surfaces.find((s) => s.name === 'Display')!;
    expect(out.layers.map((l) => l.name)).toEqual(['Status bar']);
    expect(out.plays).toEqual([{ state: 'Boot', at: 0 }, { state: 'Ready', at: 3, transition: { type: 'push', duration: 0.4, direction: 'left' } }]);
    expect(docToSetup(r.doc).surfaces.find((s) => s.name === 'Boot')!.target).toBe('state');
    // Editing a state updates every Surface that plays it; a patch without plays keeps them.
    r = applyPatch(r.doc, { surfaces: { Boot: { layers: { Logo: { params: { text: 'Aster One' } } } } } });
    expect(r.doc.surfaces.find((s) => s.name === 'Display')!.layers[0].params.text).toBe('Aster One');
    // The same through a plain document edit (the editor's store runs expandStates after each change).
    const edited = structuredClone(r.doc);
    edited.surfaces.find((s) => s.name === 'Boot')!.layers[0].params.text = 'Hello';
    expandStates(edited);
    expect(edited.surfaces.find((s) => s.name === 'Display')!.layers[0].params.text).toBe('Hello');
    // Removing the state stops the play and its layers.
    r = applyPatch(r.doc, { surfaces: { Boot: null } });
    expect(r.doc.surfaces.find((s) => s.name === 'Display')!.layers.map((l) => l.name)).toEqual(['Bg', 'Hint', 'Status bar']);
    // With the first state gone, Ready is first: no transition into it from nothing is needed, but it keeps its own.
    expect(r.doc.surfaces.find((s) => s.name === 'Display')!.plays!.length).toBe(1);
  });
});

describe('touch on a turned canvas', () => {
  it('maps directions seen on the device into the canvas (turned clockwise, then flipped)', async () => {
    const { deviceToCanvas } = await import('../src/content/types');
    const r = (v: [number, number]) => v.map((x) => Math.round(x * 1000) / 1000 + 0);
    expect(r(deviceToCanvas(undefined, 1, 0))).toEqual([1, 0]);
    // Turned 90° clockwise, the canvas top is on the device's right: device right = canvas up.
    expect(r(deviceToCanvas({ rotation: 90, flipX: false, flipY: false }, 1, 0))).toEqual([0, -1]);
    expect(r(deviceToCanvas({ rotation: 90, flipX: false, flipY: false }, 0, -1))).toEqual([-1, 0]);
    expect(r(deviceToCanvas({ rotation: 180, flipX: false, flipY: false }, 1, 0))).toEqual([-1, 0]);
    expect(r(deviceToCanvas({ rotation: 0, flipX: true, flipY: false }, 1, 0))).toEqual([-1, 0]);
  });
});

describe('layer groups (precomps)', () => {
  it('gathers flat layers into a group in one patch, keeping their order and place in the stack', () => {
    const d = doc();
    let r = applyPatch(d, {
      surfaces: {
        Display: {
          target: { mesh: 'Logo' },
          layers: [
            { name: 'Bg', kind: 'solid', params: { color: '#102030' } },
            { name: 'Title [1]', kind: 'label', params: { text: 'Hi' } },
            { name: 'Logo [1]', kind: 'icon' },
            { name: 'Badge', kind: 'shape' },
          ],
        },
      },
    });
    expect(r.errors).toEqual([]);
    r = applyPatch(r.doc, { surfaces: { Display: { layers: { Intro: { kind: 'group', gather: ['Title [1]', 'Logo [1]', 'Nope'], span: { start: 1, end: 3 }, params: { scale: 80 } } } } } });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(' ')).toContain('gather: no layer named "Nope"');
    expect(r.summary.join(' ')).toContain('"Display": 2 layers (Title [1], Logo [1]) gathered into group "Intro", played by layer "Intro"');
    const display = r.doc.surfaces.find((s) => s.name === 'Display')!;
    const intro = r.doc.surfaces.find((s) => s.name === 'Intro')!;
    expect(intro.state).toBe(true);
    expect(intro.layers.map((l) => l.name)).toEqual(['Title [1]', 'Logo [1]']);
    // The group takes the topmost gathered layer's place: below Badge.
    expect(display.layers.map((l) => l.name)).toEqual(['Bg', 'Intro', 'Badge']);
    const g = display.layers[1];
    expect(g.group).toBe(intro.id);
    expect(g.params.scale).toBe(80);

    // A copy ("final screen") is one more layer playing the same contents.
    r = applyPatch(r.doc, { surfaces: { Display: { layers: { Final: { kind: 'group', group: 'intro', span: { start: 4, end: 6 }, params: { offset: 1.5 } } } } } });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const d2 = r.doc.surfaces.find((s) => s.name === 'Display')!;
    expect(d2.layers.find((l) => l.name === 'Final')!.group).toBe(intro.id);
    // It round-trips by name.
    const out = docToSetup(r.doc).surfaces.find((s) => s.name === 'Display')!.layers;
    expect(out.find((l) => l.name === 'Final')!.group).toBe('Intro');

    // Mistakes are explained.
    r = applyPatch(r.doc, { surfaces: { Display: { layers: { Bad: { kind: 'group', group: 'Display' }, Worse: { kind: 'group', group: 'Intr' }, Empty: { kind: 'group' } } } } });
    const w = r.warnings.join(' ');
    expect(w).toContain('"Display" is not a state Surface');
    expect(w).toContain('no state Surface named "Intr" (did you mean "Intro"?)');
    expect(w).toContain('needs "group"');
  });

  it('a group runs on its own clock: from its span start, plus offset, at its speed, looping', async () => {
    const { groupTime } = await import('../src/content/generators/basic');
    expect(groupTime({}, 2)).toBe(2);
    expect(groupTime({ offset: 1.5 }, 2)).toBe(3.5);
    expect(groupTime({ speed: 2 }, 2)).toBe(4);
    expect(groupTime({ loop: 1.5 }, 2)).toBeCloseTo(0.5);
    expect(groupTime({}, -1)).toBe(0);
  });
});

describe('surfaces sharing faces', () => {
  it('says which of two Surfaces on the same faces draws on top, and again when they swap', () => {
    let r = applyPatch(doc(), {
      surfaces: [
        { name: 'Paint', target: { mesh: 'Logo' }, layers: [{ name: 'Red', kind: 'solid' }] },
        { name: 'Mark', target: { mesh: 'Logo' }, material: { baseOpacity: 0 }, layers: [{ name: 'Dot', kind: 'shape' }] },
      ],
    });
    expect(r.errors).toEqual([]);
    expect(r.summary.join(' ')).toContain('"Mark" shares faces with "Paint" and draws over it');
    // Unchanged: nothing to say.
    r = applyPatch(r.doc, { surfaces: { Mark: { layers: { Dot: { params: { x: 40 } } } } } });
    expect(r.summary.join(' ')).not.toContain('shares faces');
    // Swapped in the list: the other one is on top now.
    const s = docToSetup(r.doc);
    r = applySetup(r.doc, { ...s, surfaces: [s.surfaces[1], s.surfaces[0]] } as never, ctx);
    expect(r.summary.join(' ')).toContain('"Paint" shares faces with "Mark" and draws over it');
  });
});

describe('file units (real sizes)', () => {
  it('picks a round number of mm per scene unit near the largest real radius', async () => {
    const { autoUnitMm } = await import('../src/types');
    const o = (units?: 'mm' | 'cm') => ({ ...doc().objects[0], units });
    expect(autoUnitMm([o('mm')], () => 11)).toBe(10);
    expect(autoUnitMm([o('mm'), o('mm')], (x) => (x === undefined ? null : 18))).toBe(20);
    expect(autoUnitMm([o()], () => 11)).toBeNull();
    expect(autoUnitMm([o('cm')], () => 380)).toBe(500);
  });

  it('keeps an object at its file size, sets scene.unitMm from it and reports both', () => {
    const r = applySetup(doc(), { ...docToSetup(doc()), objects: [{ name: 'Phone', units: 'millimetres' }] } as never, { ...ctx, fileRadius: () => 11 });
    expect(r.errors).toEqual([]);
    expect(r.doc.objects[0].units).toBe('mm');
    expect(r.doc.scene.unitMm).toBe(10);
    expect(r.summary.join('\n')).toContain('Object "Phone": real size (file in mm)');
    expect(r.summary.join('\n')).toContain('1 scene unit = 10 mm');
    expect(docToSetup(r.doc).objects![0].units).toBe('mm');
    expect(docToSetup(r.doc).scene?.unitMm).toBe(10);
    const bad = applyPatch(r.doc, { objects: { Phone: { units: 'furlongs' } } });
    expect(bad.warnings.join('\n')).toContain('unknown (mm, cm, m, in)');
    expect(bad.doc.objects[0].units).toBe('mm');
    const fitted = applyPatch(r.doc, { objects: { Phone: { units: null } } });
    expect(fitted.doc.objects[0].units).toBeUndefined();
    expect(fitted.summary.join('\n')).toContain('fitted to radius 1 again');
  });
});
