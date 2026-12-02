import type { Doc, SampleId, Surface, SurfacePart } from './types';
import { emptyDoc, DEFAULT_MATERIAL, setMainSource } from './core/docDefaults';
import { DEFAULT_UV } from './core/uv';
import { floodFill } from './core/meshGraph';
import { uid } from './core/ids';
import { PRESETS, makeLayer } from './presets';
import type { Engine } from './three/engine';

export function sampleDoc(id: SampleId): Doc {
  const doc = emptyDoc();
  doc.name = { handheld: 'Handheld demo', watch: 'Watch demo', speaker: 'Speaker demo', dock: 'Dock demo' }[id];
  setMainSource(doc, { kind: 'sample', id });
  return doc;
}

function partsByName(engine: Engine, name: string, seed = 0, tolerance = 5, mode: 'seed' | 'smooth' = 'seed'): SurfacePart[] {
  const meshKey = engine.main?.meshes.findIndex((m) => m.name === name) ?? -1;
  if (meshKey < 0) return [];
  const g = engine.graph({ meshKey });
  if (!g) return [];
  return [{ meshKey, triangles: floodFill(g, seed, tolerance, mode) }];
}

function surface(name: string, parts: SurfacePart[], presetId: string, extra: Partial<Surface> = {}): Surface {
  const preset = PRESETS.find((p) => p.id === presetId)!;
  return {
    id: uid('s'),
    name,
    visible: true,
    parts,
    uv: { ...DEFAULT_UV },
    material: { ...DEFAULT_MATERIAL, ...preset.material },
    resolution: 1024,
    layers: preset.layers(),
    tracks: {},
    ...extra,
  };
}

/**
 * Pre-made surfaces for the samples so the app demos well on first load.
 * Needs the sample model loaded in the engine to resolve triangles.
 */
export function demoSurfaces(engine: Engine, id: SampleId): Surface[] {
  if (id === 'handheld') {
    // Cylinder top cap starts after the 48×2 side triangles.
    return [
      surface('Main display', partsByName(engine, 'Display'), 'phone-screen'),
      surface('Power LED', partsByName(engine, 'LED', 0, 80, 'smooth'), 'status-led'),
      surface('Home button', partsByName(engine, 'Button', 96, 5), 'charging', {
        material: { ...DEFAULT_MATERIAL, ...PRESETS[2].material, emissive: 2.4 },
      }),
    ];
  }
  if (id === 'dock') {
    return [
      surface('Charge light', partsByName(engine, 'Charge light'), 'charging', {
        material: { ...DEFAULT_MATERIAL, emissive: 3, glass: false, baseColor: '#0d1016', roughness: 0.4 },
      }),
    ];
  }
  if (id === 'watch') {
    const face = surface('Watch face', partsByName(engine, 'Face'), 'phone-screen', {
      material: { ...DEFAULT_MATERIAL, glass: true, emissive: 2, baseColor: '#000000' },
      layers: [
        makeLayer('progress', { style: 'ring', color: '#ff375f', track: '#ff375f33', background: '#000000', label: false }, { name: 'Activity ring' }),
        makeLayer('text', { text: '10:09', mode: 'static', size: 19, color: '#ffffff', weight: '600' }, { name: 'Time' }),
      ],
    });
    return [face];
  }
  return [
    surface('Light ring', partsByName(engine, 'Light ring', 0, 30, 'smooth'), 'charging', {
      material: { ...DEFAULT_MATERIAL, emissive: 3.5, glass: false, baseColor: '#05070d', roughness: 0.4 },
      layers: [
        makeLayer('gradient', { color1: '#0b2a4a', color2: '#071022', spin: 0 }, { name: 'Glow' }),
        makeLayer('text', { text: '\u2588\u2588\u2588\u2588\u2588\u2588                    ', mode: 'scroll', size: 140, speed: 0.25, color: '#35d6ff', font: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }, { name: 'Chaser', blend: 'add' }),
      ],
    }),
    surface('Top display', partsByName(engine, 'Top display'), 'equalizer'),
  ];
}
