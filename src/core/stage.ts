import type { ParamDef } from '../content/types';
import type { SceneSettings } from '../types';
import { evaluateTrack } from './timeline';
import { lerpColor } from './color';

/** Stage values that can be keyframed: name → how a key is read. */
export const STAGE_TRACKS: Record<string, ParamDef> = {
  exposure: { key: 'exposure', label: 'Exposure', type: 'number', default: 1, min: 0, max: 3 },
  envIntensity: { key: 'envIntensity', label: 'Light', type: 'number', default: 1, min: 0, max: 3 },
  color: { key: 'color', label: 'Background', type: 'color', default: '#ffffff' },
  color2: { key: 'color2', label: 'Background 2', type: 'color', default: '#ffffff' },
  bloom: { key: 'bloom', label: 'Bloom', type: 'number', default: 1, min: 0, max: 4 },
  key: { key: 'key', label: 'Key light', type: 'number', default: 1, min: 0, max: 10 },
  keyColor: { key: 'keyColor', label: 'Key light colour', type: 'color', default: '#ffffff' },
};

const LIGHT_TRACK = /^light\.(.+)\.(intensity|color)$/;

/** How a stage track is read: the fixed ones, and "light.<name>.intensity" / ".color" for the scene's lights. */
export function stageTrack(track: string, s: Pick<SceneSettings, 'lights'>): ParamDef | null {
  if (STAGE_TRACKS[track]) return STAGE_TRACKS[track];
  const m = LIGHT_TRACK.exec(track);
  if (!m || !s.lights?.some((l) => l.name === m[1])) return null;
  return m[2] === 'color'
    ? { key: track, label: `${m[1]} colour`, type: 'color', default: '#ffffff' }
    : { key: track, label: `${m[1]} intensity`, type: 'number', default: 1, min: 0, max: 50 };
}

/** Track names a scene offers (for messages). */
export function stageTrackNames(s: Pick<SceneSettings, 'lights'>): string[] {
  return [...Object.keys(STAGE_TRACKS), ...(s.lights ?? []).flatMap((l) => [`light.${l.name}.intensity`, `light.${l.name}.color`])];
}

/** The stage at time t: the keyed values over the fixed ones (the same object when nothing is keyed). */
export function stageAt(s: SceneSettings, t: number): SceneSettings {
  const tr = s.tracks;
  if (!tr || !Object.keys(tr).length) return s;
  const num = (k: string, v: number) => {
    const x = evaluateTrack(tr[k], t);
    return typeof x === 'number' ? x : v;
  };
  const col = (k: string, v: string) => {
    const x = evaluateTrack(tr[k], t);
    return typeof x === 'string' ? x : v;
  };
  return {
    ...s,
    exposure: num('exposure', s.exposure),
    envIntensity: num('envIntensity', s.envIntensity),
    color: col('color', s.color),
    color2: col('color2', s.color2),
    bloom: { ...s.bloom, strength: num('bloom', s.bloom.strength) },
    ...(tr.key || tr.keyColor ? { key: { ...s.key, intensity: num('key', s.key?.intensity ?? 1), color: col('keyColor', s.key?.color ?? '#ffffff') } } : {}),
    ...(s.lights?.length
      ? { lights: s.lights.map((l) => ({ ...l, intensity: num(`light.${l.name}.intensity`, l.intensity), color: col(`light.${l.name}.color`, l.color) })) }
      : {}),
  };
}

/** A short signature of the animated values, to apply them only when they change. */
export function stageKey(s: SceneSettings): string {
  const lights = (s.lights ?? []).map((l) => `${l.intensity.toFixed(4)}${l.color}`).join(',');
  return `${s.exposure.toFixed(4)}|${s.envIntensity.toFixed(4)}|${s.color}|${s.color2}|${s.bloom.strength.toFixed(4)}|${(s.key?.intensity ?? 1).toFixed(4)}${s.key?.color ?? ''}|${lights}`;
}

/** The keyed stage values mixed from `from` (w = 0) to `to` (w = 1): a scene transition. */
export function blendStage(from: SceneSettings, to: SceneSettings, w: number): SceneSettings {
  const mix = (a: number, b: number) => a + (b - a) * w;
  return {
    ...to,
    exposure: mix(from.exposure, to.exposure),
    envIntensity: mix(from.envIntensity, to.envIntensity),
    color: lerpColor(from.color, to.color, w),
    color2: lerpColor(from.color2, to.color2, w),
    bloom: { ...to.bloom, strength: mix(from.bloom.strength, to.bloom.strength) },
    ...(from.key || to.key ? { key: { ...to.key, intensity: mix(from.key?.intensity ?? 1, to.key?.intensity ?? 1), color: lerpColor(from.key?.color ?? '#ffffff', to.key?.color ?? '#ffffff', w) } } : {}),
    // Lights fade in and out by name: a light only one side has comes from (or goes to) dark.
    ...(from.lights?.length || to.lights?.length ? { lights: [
      ...(to.lights ?? []).map((l) => {
        const f = from.lights?.find((x) => x.name === l.name);
        return { ...l, intensity: mix(f?.intensity ?? 0, l.intensity), color: f ? lerpColor(f.color, l.color, w) : l.color };
      }),
      ...(from.lights ?? []).filter((f) => !to.lights?.some((l) => l.name === f.name)).map((f) => ({ ...f, intensity: f.intensity * (1 - w) })),
    ] } : {}),
  };
}

/** Default darkness of the soft ground shadow. */
export const SHADOW_OPACITY = 0.32;

/**
 * Lighting presets: a whole stage in one word (setups expand them into scene values, so the
 * project keeps the values, not the name). Values a setup gives next to the preset win.
 */
export const LIGHTING_PRESETS: Record<string, Partial<SceneSettings> & { bloom?: Partial<SceneSettings['bloom']> }> = {
  'product white': {
    background: 'solid',
    color: '#ffffff',
    color2: '#ffffff',
    // Exact colours: the background stays pure white.
    toneMapping: 'none',
    exposure: 1,
    envIntensity: 1.2,
    shadow: true,
    floor: { type: 'shadow', shadow: 0.22, contact: 0.5 },
    key: { intensity: 0.8, direction: [1.5, 6, 2.5] },
    lights: [{ name: 'Softbox', type: 'area', color: '#ffffff', intensity: 1.2, position: [0, 4, 1.5], target: [0, 0.5, 0], size: [3, 2] }],
  },
  'studio dark': {
    background: 'gradient',
    color: '#2a303c',
    color2: '#0b0d12',
    toneMapping: 'aces',
    exposure: 1,
    envIntensity: 0.55,
    shadow: true,
    floor: { type: 'shadow', shadow: 0.45, contact: 0.6 },
    key: { intensity: 1.3, direction: [2, 5, 2.5] },
    lights: [
      { name: 'Rim', type: 'spot', color: '#cfe0ff', intensity: 2.5, position: [-2.5, 2.5, -3], target: [0, 0.8, 0], angle: 35 },
      { name: 'Fill', type: 'area', color: '#ffffff', intensity: 0.4, position: [-3, 1.5, 2], target: [0, 0.6, 0], size: [2, 2] },
    ],
  },
  dramatic: {
    background: 'solid',
    color: '#050608',
    color2: '#050608',
    toneMapping: 'aces',
    exposure: 1,
    envIntensity: 0.2,
    shadow: true,
    floor: { type: 'shadow', shadow: 0.6, contact: 0.7 },
    key: { intensity: 1.8, direction: [4, 3, 0.5] },
    lights: [
      { name: 'Rim left', type: 'spot', color: '#ffffff', intensity: 4, position: [-2.5, 2, -2.5], target: [0, 0.8, 0], angle: 30 },
      { name: 'Rim right', type: 'spot', color: '#ffd9b0', intensity: 3, position: [2.5, 2, -2.5], target: [0, 0.8, 0], angle: 30 },
    ],
  },
  soft: {
    background: 'gradient',
    color: '#f4f5f7',
    color2: '#dfe3ea',
    toneMapping: 'neutral',
    exposure: 1,
    envIntensity: 1.3,
    shadow: true,
    floor: { type: 'shadow', shadow: 0.18, contact: 0.45 },
    key: { intensity: 0.5, direction: [1, 6, 2] },
    lights: [],
  },
};
