import type { AudioBand, GeneratorKind, ParamValue } from '../types';

export type Params = Record<string, ParamValue>;

export interface ParamDef {
  key: string;
  label: string;
  type: 'number' | 'color' | 'text' | 'textarea' | 'select' | 'bool' | 'code';
  default: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label: string }[];
  /** Defaults to true for numbers, colors and booleans. */
  animatable?: boolean;
  hint?: string;
}

export interface FrameInfo {
  /** Timeline time in seconds. */
  t: number;
  /** Timeline duration in seconds. */
  duration: number;
  /** Soundtrack analysis at this moment, when the project has a soundtrack. */
  audio?: AudioFrame;
  /**
   * How the canvas is turned on its faces (uv rotation, clockwise as seen, and flips), so
   * a layer can draw or move things the way they look on the device.
   */
  orient?: CanvasOrient;
}

export interface CanvasOrient {
  rotation: number;
  flipX: boolean;
  flipY: boolean;
}

/**
 * A direction as seen on the device (x right, y down) in canvas coordinates. The canvas is
 * turned clockwise by `rotation` on its faces, so directions turn back by it, then flip.
 */
export function deviceToCanvas(o: CanvasOrient | undefined, dx: number, dy: number): [number, number] {
  if (!o) return [dx, dy];
  const a = (-o.rotation * Math.PI) / 180;
  let x = dx * Math.cos(a) - dy * Math.sin(a);
  let y = dx * Math.sin(a) + dy * Math.cos(a);
  if (o.flipX) x = -x;
  if (o.flipY) y = -y;
  return [x, y];
}

export interface AudioFrame {
  /** Log-spaced spectrum bands (low → high), 0–1. */
  spectrum: Float32Array;
  /** Loudness of a band dt seconds from now (negative = the past), 0–1. */
  at(band: AudioBand, dt: number): number;
}

/** Per-layer scratch space a generator may use to cache parsed data. */
export type LayerCache = Record<string, unknown>;

export interface GeneratorDef {
  kind: GeneratorKind;
  label: string;
  category: 'Basic' | 'Light' | 'Color' | 'Text' | 'Data' | 'UI' | 'Code';
  description: string;
  params: ParamDef[];
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, f: FrameInfo, p: Params, cache: LayerCache): void;
  /**
   * Optional cheap description of what draw() would show at this frame. When it is
   * unchanged (with unchanged params) the Surface skips the redraw and the texture upload.
   * Generators without it are redrawn every frame.
   */
  key?(f: FrameInfo, p: Params, w: number, h: number): string | number;
  /**
   * draw() paints a single image (no overlapping strokes), so the compositor may draw it
   * straight onto the surface with the layer's opacity and blend mode, skipping a scratch copy.
   */
  single?: boolean;
}

export function isAnimatable(def: ParamDef): boolean {
  if (def.animatable !== undefined) return def.animatable;
  return def.type === 'number' || def.type === 'color' || def.type === 'bool';
}

export const num = (p: Params, k: string, d = 0): number => (typeof p[k] === 'number' ? (p[k] as number) : Number(p[k] ?? d) || d);
export const str = (p: Params, k: string, d = ''): string => (p[k] === undefined ? d : String(p[k]));
export const bool = (p: Params, k: string, d = false): boolean => (typeof p[k] === 'boolean' ? (p[k] as boolean) : d);
