/**
 * Materials for the model's own parts: a small library of real-world finishes and the
 * defaults and evaluation shared by the editor, the setup format and the players.
 */
import type { MaterialPart, MaterialValueKey, PartMaterial, Tracks } from '../types';
import { trackOr } from './timeline';

export type MaterialValues = Pick<PartMaterial, 'color' | 'metalness' | 'roughness' | 'clearcoat' | 'transmission' | 'opacity'>;

export interface MaterialPreset extends MaterialValues {
  id: string;
  label: string;
  group: 'Metal' | 'Plastic & rubber' | 'Glass' | 'Other';
}

const p = (id: string, label: string, group: MaterialPreset['group'], color: string, metalness: number, roughness: number, extra: Partial<MaterialValues> = {}): MaterialPreset => ({
  id,
  label,
  group,
  color,
  metalness,
  roughness,
  clearcoat: 0,
  transmission: 0,
  opacity: 1,
  ...extra,
});

/** Finishes product shots usually need. Colours are sRGB. */
export const MATERIAL_PRESETS: MaterialPreset[] = [
  p('aluminium', 'Aluminium', 'Metal', '#c4c7cc', 1, 0.35),
  p('space-grey', 'Space grey aluminium', 'Metal', '#5c5f65', 1, 0.38),
  p('anodised-black', 'Anodised black', 'Metal', '#202125', 1, 0.42),
  p('anodised-blue', 'Anodised blue', 'Metal', '#2d4b7c', 1, 0.38),
  p('steel', 'Brushed steel', 'Metal', '#a8aaad', 1, 0.3),
  p('chrome', 'Chrome', 'Metal', '#e9e9eb', 1, 0.06),
  p('titanium', 'Titanium', 'Metal', '#8e8b86', 1, 0.32),
  p('gold', 'Gold', 'Metal', '#e6c27a', 1, 0.25),
  p('copper', 'Copper', 'Metal', '#d58b5b', 1, 0.3),
  p('brass', 'Brass', 'Metal', '#c9a65a', 1, 0.33),
  p('plastic-black', 'Black plastic', 'Plastic & rubber', '#131416', 0, 0.55),
  p('plastic-white', 'White plastic', 'Plastic & rubber', '#e9eaec', 0, 0.4),
  p('plastic-gloss', 'Glossy plastic', 'Plastic & rubber', '#d8dadd', 0, 0.25, { clearcoat: 0.8 }),
  p('soft-touch', 'Soft-touch', 'Plastic & rubber', '#2a2b2e', 0, 0.8),
  p('rubber', 'Rubber', 'Plastic & rubber', '#161617', 0, 0.9),
  p('glass', 'Clear glass', 'Glass', '#ffffff', 0, 0.03, { transmission: 1 }),
  p('glass-smoked', 'Smoked glass', 'Glass', '#30343b', 0, 0.05, { transmission: 0.75 }),
  p('glass-frosted', 'Frosted glass', 'Glass', '#eef1f4', 0, 0.45, { transmission: 0.9 }),
  p('acrylic', 'Clear plastic', 'Glass', '#f4f6f8', 0, 0.12, { transmission: 0.85 }),
  p('ceramic', 'Ceramic', 'Other', '#f2f1ee', 0, 0.15, { clearcoat: 1 }),
  p('paint', 'Car paint', 'Other', '#b0202a', 0.4, 0.35, { clearcoat: 1 }),
  p('fabric', 'Fabric', 'Other', '#3b3d42', 0, 1),
  p('pcb', 'Circuit board', 'Other', '#1f5a33', 0, 0.55),
];

export const presetById = (id: string | undefined) => MATERIAL_PRESETS.find((x) => x.id === id);

/** A new material looks like brushed aluminium until told otherwise. */
export const DEFAULT_PART_MATERIAL: MaterialValues = { color: '#c4c7cc', metalness: 1, roughness: 0.35, clearcoat: 0, transmission: 0, opacity: 1 };

/** Animatable values; colour keys are hex. */
export const MATERIAL_TRACKS = ['color', 'metalness', 'roughness', 'opacity'] as const;

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

function fillPart(x: Partial<MaterialPart>): MaterialPart | null {
  if (!x || typeof x.meshKey !== 'number' || x.meshKey < 0) return null;
  return {
    ...(x.object ? { object: x.object } : {}),
    meshKey: x.meshKey,
    ...(Array.isArray(x.triangles) ? { triangles: x.triangles } : {}),
  };
}

/** Fills defaults for fields older or hand-written documents may lack. */
export function fillPartMaterial(m: Partial<PartMaterial>): PartMaterial {
  const d = DEFAULT_PART_MATERIAL;
  return {
    id: m.id ?? 'material',
    name: m.name ?? 'Material',
    parts: (m.parts ?? []).map(fillPart).filter((x): x is MaterialPart => !!x),
    color: typeof m.color === 'string' ? m.color : d.color,
    metalness: num(m.metalness, 0, 1, d.metalness),
    roughness: num(m.roughness, 0, 1, d.roughness),
    clearcoat: num(m.clearcoat, 0, 1, d.clearcoat),
    transmission: num(m.transmission, 0, 1, d.transmission),
    opacity: num(m.opacity, 0, 1, d.opacity),
    ...(m.preset ? { preset: m.preset } : {}),
    ...(m.fromFile ? { fromFile: true, changes: (m.changes ?? []).filter((k) => VALUE_KEYS.includes(k)) } : {}),
    ...(typeof m.emissive === 'string' ? { emissive: m.emissive, emissiveIntensity: num(m.emissiveIntensity, 0, 20, 1) } : {}),
    tracks: m.tracks ?? {},
  };
}

export const VALUE_KEYS: MaterialValueKey[] = ['color', 'metalness', 'roughness', 'clearcoat', 'transmission', 'opacity'];

/** The values a material sets: all of them, or with fromFile only its changes (and keyed ones). */
export function setValues(m: PartMaterial): Set<MaterialValueKey> {
  if (!m.fromFile) return new Set(VALUE_KEYS);
  return new Set([...(m.changes ?? []), ...VALUE_KEYS.filter((k) => (m.tracks[k]?.length ?? 0) > 0)]);
}

/** True when any value of the material is keyframed. */
export const isAnimated = (m: { tracks: Tracks }) => MATERIAL_TRACKS.some((k) => (m.tracks[k]?.length ?? 0) > 0);

/** The animatable values at time t. */
export function materialAt(m: PartMaterial, t: number): Pick<MaterialValues, 'color' | 'metalness' | 'roughness' | 'opacity'> {
  return {
    color: trackOr(m.tracks, 'color', t, m.color),
    metalness: trackOr(m.tracks, 'metalness', t, m.metalness),
    roughness: trackOr(m.tracks, 'roughness', t, m.roughness),
    opacity: trackOr(m.tracks, 'opacity', t, m.opacity),
  };
}

/** Unique "Material N" name. */
export function nextMaterialName(materials: { name: string }[], base = 'Material'): string {
  if (!materials.some((m) => m.name === base) && base !== 'Material') return base;
  let i = materials.length + 1;
  while (materials.some((m) => m.name === `${base} ${i}`)) i++;
  return `${base} ${i}`;
}
