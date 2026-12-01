import type { Layer, LayerKind, SurfaceMaterial } from './types';
import { defaultParams, isGenerator } from './content/generators';
import { DEFAULT_MATERIAL } from './core/docDefaults';
import { uid } from './core/ids';
import { DEFAULT_UI_TEMPLATE } from './content/generators/uimock';

export interface Preset {
  id: string;
  label: string;
  description: string;
  material: Partial<SurfaceMaterial>;
  layers: () => Layer[];
}

export function makeLayer(kind: LayerKind, params: Record<string, unknown> = {}, extra: Partial<Layer> = {}): Layer {
  return {
    id: uid('l'),
    name: extra.name ?? kind,
    kind,
    visible: true,
    opacity: 1,
    blend: 'normal',
    fit: 'fill',
    params: { ...(isGenerator(kind) ? defaultParams(kind) : {}), ...(params as Layer['params']) },
    tracks: {},
    ...extra,
  };
}

export const PRESETS: Preset[] = [
  {
    id: 'phone-screen',
    label: 'Phone screen',
    description: 'Glossy display running a fitness-app style UI mock.',
    material: { glass: true, emissive: 1.6, baseColor: '#030405', baseOpacity: 1, look: 'none' },
    layers: () => [makeLayer('uimock', {}, { name: 'App UI' })],
  },
  {
    id: 'status-led',
    label: 'Status LED blink',
    description: 'Green LED blinking once per second with a soft glow.',
    material: { glass: false, emissive: 4, baseColor: '#0d1a10', baseOpacity: 1, roughness: 0.3 },
    layers: () => [makeLayer('blink', { color: '#3dff7a', on: 0.25, off: 0.75, fade: 0.06 }, { name: 'Blink' })],
  },
  {
    id: 'charging',
    label: 'Charging pulse',
    description: 'Amber breathing light, like a device charging.',
    material: { glass: false, emissive: 3, baseColor: '#1a1206', baseOpacity: 1 },
    layers: () => [makeLayer('breathing', { color: '#ffa31a', period: 2.4 }, { name: 'Breathing' })],
  },
  {
    id: 'notification',
    label: 'Notification',
    description: 'Dark screen with a typed message and a pulsing accent dot.',
    material: { glass: true, emissive: 1.6, baseColor: '#05070c', baseOpacity: 1 },
    layers: () => [
      makeLayer('gradient', { color1: '#0e1630', color2: '#04060c', spin: 6 }, { name: 'Backdrop' }),
      makeLayer('text', { text: 'New message\nfrom Alex', mode: 'typed', size: 13, speed: 1.6, color: '#e8eeff' }, { name: 'Message' }),
      makeLayer('blink', { color: '#4c8dff', mode: 'pulse', on: 0.6, off: 0.6, shape: 'dot', glow: 1.2 }, { name: 'Dot', opacity: 0.9, blend: 'add' }),
    ],
  },
  {
    id: 'ticker',
    label: 'Scrolling ticker',
    description: 'LED-matrix style scrolling text.',
    material: { glass: false, emissive: 2.4, baseColor: '#050200', look: 'oled', pixelDensity: 96 },
    layers: () => [makeLayer('text', { text: 'facecast  ★  live visuals on any surface  ★  ', mode: 'scroll', color: '#ffb000', size: 62, speed: 0.35, font: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }, { name: 'Ticker' })],
  },
  {
    id: 'equalizer',
    label: 'Equalizer',
    description: 'Animated bar graph for speakers and audio gear.',
    material: { glass: true, emissive: 2, baseColor: '#020204' },
    layers: () => [makeLayer('bars', { count: 16, speed: 1.6 }, { name: 'Bars' })],
  },
  {
    id: 'shader',
    label: 'Shader art',
    description: 'Custom GLSL plasma — edit the code in the layer.',
    material: { glass: true, emissive: 1.8, baseColor: '#000000' },
    layers: () => [makeLayer('shader', {}, { name: 'Shader' })],
  },
];

export function presetMaterial(p: Preset, current: SurfaceMaterial): SurfaceMaterial {
  return { ...DEFAULT_MATERIAL, ...current, ...p.material };
}

export { DEFAULT_UI_TEMPLATE };
