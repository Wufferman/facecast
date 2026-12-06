/**
 * Operations on many layers at once: moving them in time, cutting a time range out of them,
 * copying them with new ids, and moving or scaling their layout. Pure: they work on plain
 * layers, so the editor, agent commands and tests share them.
 */
import type { Keyframe, Layer, Tracks } from '../types';
import { uid } from './ids';

/** Position params: x-like and y-like, in % of the canvas width / height. */
const X_KEYS = ['x', 'toX'];
const Y_KEYS = ['y', 'toY'];
/** Sizes in % of the canvas's short side. */
const W_KEYS = ['w'];
const H_KEYS = ['h'];
const SIZE_KEYS = ['size', 'strokeWidth'];

const r4 = (v: number) => Math.round(v * 10000) / 10000;

/** Layers chosen by name: a list of names, "*" wildcards ("*[quick]*"), or a /regex/. Case is ignored. */
export function matchLayers(layers: Layer[], match: unknown): Layer[] {
  if (match === undefined || match === null || match === '*') return layers;
  const tests = (Array.isArray(match) ? match : [match]).map((m) => {
    const s = String(m);
    const re = /^\/(.+)\/([a-z]*)$/.exec(s);
    if (re) return new RegExp(re[1], re[2].includes('i') ? re[2] : `${re[2]}i`);
    if (s.includes('*')) return new RegExp(`^${s.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
    return s.toLowerCase();
  });
  return layers.filter((l) => tests.some((t) => (typeof t === 'string' ? l.name.toLowerCase() === t : t.test(l.name))));
}

/** A copy with new ids for the layer and its keyframes. */
export function cloneLayer(l: Layer): Layer {
  const c = structuredClone(l);
  c.id = uid('l');
  for (const list of Object.values(c.tracks)) for (const k of list) k.id = uid('k');
  return c;
}

function mapKeys(tracks: Tracks, fn: (track: string, k: Keyframe) => Keyframe | null): Tracks {
  const out: Tracks = {};
  for (const [track, list] of Object.entries(tracks)) {
    const next = list.map((k) => fn(track, k)).filter((k): k is Keyframe => !!k);
    if (next.length) out[track] = next;
  }
  return out;
}

/** Moves a layer in time: its span, keyframes and (media) start. Times stay ≥ 0. */
export function shiftLayer(l: Layer, dt: number): Layer {
  if (!dt) return l;
  const out: Layer = { ...l, tracks: mapKeys(l.tracks, (_, k) => ({ ...k, t: r4(Math.max(0, k.t + dt)) })) };
  if (l.span) out.span = { ...l.span, start: r4(Math.max(0, l.span.start + dt)), end: r4(Math.max(0, l.span.end + dt)) };
  if (l.assetId && typeof l.params.start === 'number') out.params = { ...l.params, start: r4(l.params.start + dt) };
  return out;
}

/**
 * Keeps the part of a layer between a and b (timeline seconds): null when it is not active
 * then. A layer without a span gets [a, b]; keyframes outside are dropped.
 */
export function clipLayer(l: Layer, a: number, b: number): Layer | null {
  const s = l.span ? { ...l.span } : { start: a, end: b, fadeIn: 0, fadeOut: 0 };
  if (s.end <= a || s.start >= b) return null;
  if (s.start < a) {
    s.start = a;
    s.fadeIn = 0;
  }
  if (s.end > b) {
    s.end = b;
    s.fadeOut = 0;
  }
  return { ...l, span: s, tracks: mapKeys(l.tracks, (_, k) => (k.t >= a - 1e-6 && k.t <= b + 1e-6 ? k : null)) };
}

export interface LayoutTransform {
  /** Added to x and y (% of the canvas), after scaling. */
  move?: [number, number];
  /** Positions scale about `origin`; w and h scale with them. */
  scale?: [number, number];
  /** Centre of the scaling, % of the canvas (default 50, 50). */
  origin?: [number, number];
  /** Multiplies size and stroke width. */
  size?: number;
}

/** Moves and scales a layer's layout: its params, their keyframes and motion pivots. */
export function transformLayer(l: Layer, tr: LayoutTransform): Layer {
  const [dx, dy] = tr.move ?? [0, 0];
  const [sx, sy] = tr.scale ?? [1, 1];
  const [ox, oy] = tr.origin ?? [50, 50];
  const k = tr.size ?? 1;
  const value = (key: string, v: number): number => {
    if (X_KEYS.includes(key)) return key === 'toX' && v < 0 ? v : r4(ox + (v - ox) * sx + dx);
    if (Y_KEYS.includes(key)) return key === 'toY' && v < 0 ? v : r4(oy + (v - oy) * sy + dy);
    if (W_KEYS.includes(key)) return r4(v * Math.abs(sx));
    if (H_KEYS.includes(key)) return r4(v * Math.abs(sy));
    if (SIZE_KEYS.includes(key)) return r4(v * k);
    return v;
  };
  const params = { ...l.params };
  for (const [key, v] of Object.entries(params)) if (typeof v === 'number') params[key] = value(key, v);
  const tracks = mapKeys(l.tracks, (track, kf) => (track.startsWith('p.') && typeof kf.v === 'number' ? { ...kf, v: value(track.slice(2), kf.v) } : kf));
  const motion = l.motion?.map((m) => ({ ...m, ...(m.x !== undefined ? { x: value('x', m.x) } : {}), ...(m.y !== undefined ? { y: value('y', m.y) } : {}) }));
  const out: Layer = { ...l, params, tracks, ...(motion ? { motion } : {}) };
  if (l.followOffset) out.followOffset = [r4(l.followOffset[0] * sx + dx), r4(l.followOffset[1] * sy + dy)];
  return out;
}

/** "Name", or "Name (2)", "Name (3)"… so it is unique among `taken` (lower case). */
export function uniqueName(name: string, taken: Set<string>): string {
  let n = name;
  for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${name} (${i})`;
  taken.add(n.toLowerCase());
  return n;
}
