import type { Doc, Surface, SurfacePart } from './types';
import { emptyDoc, DEFAULT_MATERIAL } from './core/docDefaults';
import { DEFAULT_UV } from './core/uv';
import { floodFill } from './core/meshGraph';
import { uid } from './core/ids';
import { PRESETS } from './presets';
import type { Engine } from './three/engine';

export function sampleDoc(id: 'handheld' | 'watch' | 'speaker'): Doc {
  const doc = emptyDoc();
  doc.name = id === 'handheld' ? 'Handheld demo' : id === 'watch' ? 'Watch demo' : 'Speaker demo';
  doc.model = { kind: 'sample', id };
  return doc;
}

function partsByName(engine: Engine, name: string, seed = 0, tolerance = 5, mode: 'seed' | 'smooth' = 'seed'): SurfacePart[] {
  const meshKey = engine.meshes.findIndex((m) => m.name === name);
  if (meshKey < 0) return [];
  const g = engine.graph(meshKey);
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
export function demoSurfaces(engine: Engine, id: 'handheld' | 'watch' | 'speaker'): Surface[] {
  if (id === 'handheld') {
    // Cylinder top cap starts after the 48×2 side triangles.
    return [
      surface('Main display', partsByName(engine, 'Display'), 'phone-screen'),
      surface('Power LED', partsByName(engine, 'LED', 0, 80, 'smooth'), 'status-led'),
      surface('Home button', partsByName(engine, 'Button', 96, 5), 'charging', {
        material: { ...DEFAULT_MATERIAL, ...PRESETS[2].material, emissive: 1.2 },
      }),
    ];
  }
  if (id === 'watch') {
    const s = surface('Watch face', partsByName(engine, 'Face'), 'phone-screen');
    s.layers[0].params.template = JSON.stringify({
      theme: { background: '#000000', foreground: '#ffffff', accent: '#ff375f', muted: '#9a9aa5' },
      rows: [
        { type: 'spacer', weight: 0.6 },
        { type: 'title', text: '{time}' },
        { type: 'value', label: 'Heart rate', value: { from: 64, to: 92, mode: 'noise' }, unit: 'bpm' },
        { type: 'spacer', weight: 0.6 },
      ],
    });
    return [s];
  }
  return [
    surface('Light ring', partsByName(engine, 'Light ring', 0, 30, 'smooth'), 'charging', {
      material: { ...DEFAULT_MATERIAL, emissive: 3, glass: false, baseColor: '#060814' },
      layers: PRESETS.find((p) => p.id === 'ticker')!.layers().map((l) => ({ ...l, params: { ...l.params, text: '•  •  •  ', color: '#4cc9f0' } })),
    }),
    surface('Top display', partsByName(engine, 'Top display'), 'equalizer'),
  ];
}
