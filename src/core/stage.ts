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
};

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
  };
}

/** A short signature of the animated values, to apply them only when they change. */
export function stageKey(s: SceneSettings): string {
  return `${s.exposure.toFixed(4)}|${s.envIntensity.toFixed(4)}|${s.color}|${s.color2}|${s.bloom.strength.toFixed(4)}`;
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
  };
}

/** Default darkness of the soft ground shadow. */
export const SHADOW_OPACITY = 0.32;
