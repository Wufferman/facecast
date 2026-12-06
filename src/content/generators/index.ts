import type { GeneratorKind } from '../../types';
import type { GeneratorDef, Params } from '../types';
import { blink, breathing, gradient, solid } from './light';
import { text } from './text';
import { bars, linechart, progress, spinner, waveform } from './data';
import { uimock } from './uimock';
import { shader } from './shader';
import { callout, group, icon, label, path, pattern, shape, subtitle, touch } from './basic';

export const GENERATORS: Record<GeneratorKind, GeneratorDef> = {
  shape,
  label,
  icon,
  path,
  pattern,
  touch,
  callout,
  subtitle,
  group,
  blink,
  breathing,
  solid,
  gradient,
  text,
  progress,
  spinner,
  waveform,
  bars,
  linechart,
  uimock,
  shader,
};

export const GENERATOR_LIST: GeneratorDef[] = Object.values(GENERATORS);

export function isGenerator(kind: string): kind is GeneratorKind {
  return kind in GENERATORS;
}

export function defaultParams(kind: GeneratorKind): Params {
  const out: Params = {};
  for (const p of GENERATORS[kind].params) out[p.key] = p.default;
  return out;
}
