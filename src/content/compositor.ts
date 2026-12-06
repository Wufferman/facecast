import type { BlendMode, FitMode, Layer, Surface } from '../types';
import { evaluateParams, trackOr } from '../core/timeline';
import { rgba } from '../core/color';
import { GENERATORS, isGenerator } from './generators';
import type { CanvasOrient, LayerCache } from './types';
import type { MediaRegistry } from './media';
import { evaluateMotion, isIdentity, motionKey, type MotionState } from './motion';
import type { AudioFrame } from './types';
import { linkValue, type AudioReader } from '../core/audio';
import { groupTime } from './generators/basic';
import type { Params } from './types';

/** Finds the Surface a group layer plays (set by whoever holds the document). */
let groupSource: (id: string) => Surface | undefined = () => undefined;
export function setGroupSource(find: (id: string) => Surface | undefined) {
  groupSource = find;
}

/** Groups inside groups go this deep at most. */
const MAX_GROUP_DEPTH = 6;

/** Clips to a motion's reveal and applies its translation, rotation and scale. */
function applyMotion(target: CanvasRenderingContext2D, mo: MotionState, w: number, h: number) {
  if (mo.reveal < 1) {
    target.beginPath();
    const rw = w * mo.reveal;
    const rh = h * mo.reveal;
    if (mo.revealFrom === 'left') target.rect(0, 0, rw, h);
    else if (mo.revealFrom === 'right') target.rect(w - rw, 0, rw, h);
    else if (mo.revealFrom === 'top') target.rect(0, 0, w, rh);
    else target.rect(0, h - rh, w, rh);
    target.clip();
  }
  const px = mo.px * w;
  const py = mo.py * h;
  target.translate(px + mo.tx * w, py + mo.ty * h);
  if (mo.rot) target.rotate(mo.rot);
  target.scale(mo.sx, mo.sy);
  target.translate(-px, -py);
}

/** Audio frame for generators at timeline time t. */
function audioFrame(reader: AudioReader | null, t: number): AudioFrame | undefined {
  if (!reader) return undefined;
  return { spectrum: reader.spectrumAt(t), at: (band, dt) => reader.value(band, t + dt) };
}

/** Values a layer's audio links produce at time t: opacity/scale multipliers and parameter overrides. */
function audioMods(layer: Layer, reader: AudioReader | null, t: number) {
  let opacity = 1;
  let scale = 1;
  let params: Record<string, number> | null = null;
  for (const link of layer.audio ?? []) {
    const v = linkValue(link, reader, t);
    if (link.target === 'opacity') opacity *= Math.max(0, v);
    else if (link.target === 'scale') scale *= v;
    else if (link.target.startsWith('p.')) (params ??= {})[link.target.slice(2)] = v;
  }
  return { opacity, scale, params };
}

export const BLEND: Record<BlendMode, GlobalCompositeOperation> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  lighten: 'lighten',
  darken: 'darken',
  add: 'lighter',
  difference: 'difference',
};

export function fitRect(sw: number, sh: number, dw: number, dh: number, fit: FitMode) {
  if (fit === 'stretch' || sw <= 0 || sh <= 0) return { x: 0, y: 0, w: dw, h: dh };
  const s = fit === 'fit' ? Math.min(dw / sw, dh / sh) : Math.max(dw / sw, dh / sh);
  const w = sw * s;
  const h = sh * s;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

/** Layer visibility and opacity at time t. */
/**
 * Layer visibility and opacity at time t, including its active span and fades.
 * `localT` is the layer's own clock: time since its span started (or t without a span),
 * so effects like typewriter text or progress start from the beginning when the clip starts.
 */
export function layerState(layer: Layer, t: number, duration = Infinity) {
  let visible = trackOr(layer.tracks, 'visible', t, layer.visible);
  let opacity = Math.min(1, Math.max(0, trackOr(layer.tracks, 'opacity', t, layer.opacity)));
  let localT = t;
  let localDuration = duration;
  const s = layer.span;
  if (s) {
    const start = Math.max(0, s.start);
    const end = Math.max(start, Math.min(s.end, duration));
    if (t < start || t >= end) visible = false;
    localT = t - start;
    localDuration = end - start;
    if (s.fadeIn > 0 && localT < s.fadeIn) opacity *= Math.max(0, localT / s.fadeIn);
    if (s.fadeOut > 0 && end - t < s.fadeOut) opacity *= Math.max(0, (end - t) / s.fadeOut);
  }
  return { visible, opacity, localT, localDuration };
}

/**
 * Renders a Surface's layer stack into a canvas, bottom layer first. The canvas
 * is used as both the color map and the emissive map of the Surface material.
 */
export class SurfaceCompositor {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scratch: HTMLCanvasElement;
  private sctx: CanvasRenderingContext2D;
  private caches = new Map<string, LayerCache>();
  /** Compositors that draw the contents of this stack's group layers, by layer id. */
  private children = new Map<string, SurfaceCompositor>();
  /** Groups being drawn around this one (to stop a group playing itself). */
  private within: string[] = [];
  /** Timeline time minus this compositor's time (inside a group), for the soundtrack. */
  private shift = 0;
  /** The timeline length of the stack being drawn (a group's contents run on it too). */
  private length = Infinity;

  /** Draw layers straight onto the surface where that gives the same pixels. Off only to compare in tests. */
  static direct = true;

  constructor(private media: MediaRegistry) {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d')!;
    this.scratch = document.createElement('canvas');
    this.sctx = this.scratch.getContext('2d')!;
  }

  resize(w: number, h: number) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.scratch.width = w;
      this.scratch.height = h;
    }
  }

  cache(layerId: string): LayerCache {
    let c = this.caches.get(layerId);
    if (!c) this.caches.set(layerId, (c = {}));
    return c;
  }

  /** Waits for media to be decoded and seeked exactly — used for offline rendering. */
  async prepare(surface: Surface, t: number) {
    await this.prepareLayers(surface.layers, t, [surface.id]);
  }

  private async prepareLayers(layers: Layer[], t: number, within: string[]): Promise<void> {
    await Promise.all(
      layers.map(async (layer) => {
        if (layer.kind === 'group') {
          const comp = this.groupOf(layer, within);
          const st = layerState(layer, t);
          if (comp && st.visible) await this.prepareLayers(comp.layers, groupTime(evaluateParams(layer.params, layer.tracks, t), st.localT), [...within, comp.id]);
          return;
        }
        const src = this.media.get(layer);
        if (src) await src.seek(layerState(layer, t).localT, layer);
      }),
    );
  }

  /** The contents a group layer plays, unless that would loop back into itself or nest too deep. */
  private groupOf(layer: Layer, within = this.within): Surface | null {
    const comp = layer.group ? groupSource(layer.group) : undefined;
    if (!comp || within.includes(comp.id) || within.length > MAX_GROUP_DEPTH) return null;
    return comp;
  }

  /** The compositor that draws a group layer's contents at this canvas size. */
  private child(layer: Layer, comp: Surface, t: number, tc: number): SurfaceCompositor {
    let c = this.children.get(layer.id);
    if (!c) this.children.set(layer.id, (c = new SurfaceCompositor(this.media)));
    c.resize(this.canvas.width, this.canvas.height);
    c.within = [...this.within, comp.id];
    c.orient = this.orient;
    c.shift = this.shift + t - tc;
    return c;
  }

  /**
   * Draws a group layer into ctx: its contents at their own time, placed, scaled and turned
   * as a whole around the layer's centre.
   */
  private drawGroup(ctx: CanvasRenderingContext2D, layer: Layer, t: number, localT: number, duration: number, playing: boolean, params: Params): boolean {
    const comp = this.groupOf(layer);
    if (!comp) return false;
    const tc = groupTime(params, localT);
    const c = this.child(layer, comp, t, tc);
    c.renderStack(comp.layers, tc, duration, playing);
    const w = this.canvas.width;
    const h = this.canvas.height;
    const sc = (Number(params.scale ?? 100) || 100) / 100;
    const rot = Number(params.rotation ?? 0) || 0;
    ctx.save();
    ctx.translate((Number(params.x ?? 50) / 100) * w, (Number(params.y ?? 50) / 100) * h);
    if (rot) ctx.rotate((rot * Math.PI) / 180);
    ctx.scale(sc, sc);
    ctx.drawImage(c.canvas, -w / 2, -h / 2);
    ctx.restore();
    return true;
  }

  /** Clears the canvas and draws a stack of layers on it, bottom first (a group's contents). */
  private renderStack(layers: Layer[], t: number, duration: number, playing: boolean) {
    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.length = duration;
    layers.forEach((_, i) => this.drawLayer(ctx, layers, i, t, duration, playing));
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Extra canvases for track mattes, created on first use. */
  private matteA: CanvasRenderingContext2D | null = null;
  private matteB: CanvasRenderingContext2D | null = null;

  private matteCtx(which: 'A' | 'B'): CanvasRenderingContext2D {
    const key = which === 'A' ? 'matteA' : 'matteB';
    let c = this[key];
    if (!c) {
      c = document.createElement('canvas').getContext('2d')!;
      this[key] = c;
    }
    if (c.canvas.width !== this.canvas.width || c.canvas.height !== this.canvas.height) {
      c.canvas.width = this.canvas.width;
      c.canvas.height = this.canvas.height;
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    return c;
  }

  /** Draws a layer's content into the scratch canvas. Returns false when there is nothing to draw. */
  private renderContent(layer: Layer, t: number, localT: number, localDuration: number, playing: boolean, paramMods: Record<string, number> | null = null): boolean {
    const { sctx } = this;
    const w = this.canvas.width;
    const h = this.canvas.height;
    sctx.globalCompositeOperation = 'source-over';
    sctx.globalAlpha = 1;
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(0, 0, w, h);
    if (layer.kind === 'group') {
      const params = evaluateParams(layer.params, layer.tracks, t);
      if (paramMods) Object.assign(params, paramMods);
      return this.drawGroup(sctx, layer, t, localT, this.length, playing, params);
    }
    if (isGenerator(layer.kind)) {
      const params = evaluateParams(layer.params, layer.tracks, t);
      if (paramMods) Object.assign(params, paramMods);
      sctx.save();
      try {
        GENERATORS[layer.kind].draw(sctx, w, h, { t: localT, duration: localDuration, audio: audioFrame(this.media.audio, t + this.shift), ...(this.orient ? { orient: this.orient } : {}) }, params, this.cache(layer.id));
      } catch (e) {
        console.warn('Generator failed', layer.kind, e);
      }
      sctx.restore();
      return true;
    }
    const src = this.media.get(layer);
    if (!src) return false;
    src.update(localT, playing, layer);
    const d = src.drawable;
    if (!d) return false;
    const r = fitRect(src.width, src.height, w, h, layer.fit);
    try {
      sctx.drawImage(d, r.x, r.y, r.w, r.h);
    } catch {
      // Video frames can be unavailable briefly while seeking.
    }
    return true;
  }

  /**
   * Fast path: draws a layer straight onto target, skipping the scratch canvas and its
   * full-surface clear and copy. Only where the pixels come out the same: single-image layers
   * (media, shaders) always; other generators when fully opaque, normal blend, and moved by at
   * most a wipe or a shift (group opacity, and shadows under scaling, need the scratch copy).
   * Returns false when the layer needs the scratch route.
   */
  private drawDirect(target: CanvasRenderingContext2D, layer: Layer, t: number, localT: number, localDuration: number, playing: boolean, paramMods: Record<string, number> | null, opacity: number, op: GlobalCompositeOperation, scale: number): boolean {
    if (layer.kind === 'group') return false;
    let mo = evaluateMotion(layer.motion, localT, localDuration);
    if (scale !== 1) mo = { ...mo, sx: mo.sx * scale, sy: mo.sy * scale };
    const alpha = opacity * mo.alpha;
    const def = isGenerator(layer.kind) ? GENERATORS[layer.kind] : null;
    if (def && !def.single && (alpha < 1 || op !== 'source-over' || mo.sx !== 1 || mo.sy !== 1 || mo.rot)) return false;
    if (alpha <= 0 || mo.reveal <= 0) return true;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const src = def ? null : this.media.get(layer);
    if (!def) {
      if (!src) return true;
      src.update(localT, playing, layer);
      if (!src.drawable) return true;
    }
    target.save();
    target.globalCompositeOperation = op;
    target.globalAlpha = alpha;
    if (!isIdentity(mo)) {
      applyMotion(target, mo, w, h);
      // The scratch canvas cut the layer at the surface edges before moving it.
      target.beginPath();
      target.rect(0, 0, w, h);
      target.clip();
    }
    if (def) {
      const params = evaluateParams(layer.params, layer.tracks, t);
      if (paramMods) Object.assign(params, paramMods);
      try {
        def.draw(target, w, h, { t: localT, duration: localDuration, audio: audioFrame(this.media.audio, t + this.shift), ...(this.orient ? { orient: this.orient } : {}) }, params, this.cache(layer.id));
      } catch (e) {
        console.warn('Generator failed', layer.kind, e);
      }
    } else {
      const r = fitRect(src!.width, src!.height, w, h, layer.fit);
      try {
        target.drawImage(src!.drawable!, r.x, r.y, r.w, r.h);
      } catch {
        // Video frames can be unavailable briefly while seeking.
      }
    }
    target.restore();
    return true;
  }

  /** Draws the scratch canvas onto target with the layer's opacity and motion. */
  private stamp(target: CanvasRenderingContext2D, layer: Layer, opacity: number, localT: number, localDuration: number, op: GlobalCompositeOperation, scale = 1) {
    const w = this.canvas.width;
    const h = this.canvas.height;
    let mo = evaluateMotion(layer.motion, localT, localDuration);
    if (scale !== 1) mo = { ...mo, sx: mo.sx * scale, sy: mo.sy * scale };
    target.globalCompositeOperation = op;
    if (isIdentity(mo)) {
      target.globalAlpha = opacity;
      target.drawImage(this.scratch, 0, 0);
    } else if (mo.alpha > 0 && mo.reveal > 0) {
      target.save();
      target.globalAlpha = opacity * mo.alpha;
      applyMotion(target, mo, w, h);
      target.drawImage(this.scratch, 0, 0);
      target.restore();
    }
    target.globalAlpha = 1;
  }

  /** How the Surface being drawn has its canvas turned on its faces (none over the frame). */
  private orient: CanvasOrient | null = null;

  render(surface: Surface, t: number, duration: number, playing: boolean) {
    const { ctx } = this;
    const uv = surface.uv;
    this.orient = !surface.screen && uv && (uv.rotation || uv.flipU || uv.flipV) ? { rotation: uv.rotation, flipX: uv.flipU, flipY: uv.flipV } : null;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    const m = surface.material;
    if (m.baseOpacity > 0) {
      ctx.fillStyle = rgba(m.baseColor, m.baseOpacity);
      ctx.fillRect(0, 0, w, h);
    }
    this.within = [surface.id];
    this.shift = 0;
    this.length = duration;
    surface.layers.forEach((_, i) => this.drawLayer(ctx, surface.layers, i, t, duration, playing));
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /**
   * Draws layer i of a stack onto ctx as the Surface render does (span, fades, audio, motion,
   * blend, track matte). Returns false when it draws nothing. Also used by agent inspection.
   */
  drawLayer(ctx: CanvasRenderingContext2D, layers: Layer[], i: number, t: number, duration: number, playing: boolean): boolean {
    const layer = layers[i];
    this.length = duration;
    // A layer used as the matte of the one above is not drawn by itself.
    if (layers[i + 1]?.matte) return false;
    const state = layerState(layer, t, duration);
    const { visible, localT, localDuration } = state;
    const mods = audioMods(layer, this.media.audio, t + this.shift);
    const opacity = state.opacity * Math.min(1, mods.opacity);
    if (!visible || opacity <= 0) return false;
    const matte = i > 0 ? layer.matte : null;
    if (!matte) {
      const op = BLEND[layer.blend] ?? 'source-over';
      if (SurfaceCompositor.direct && this.drawDirect(ctx, layer, t, localT, localDuration, playing, mods.params, opacity, op, mods.scale)) return true;
      if (!this.renderContent(layer, t, localT, localDuration, playing, mods.params)) return false;
      this.stamp(ctx, layer, opacity, localT, localDuration, op, mods.scale);
      return true;
    }
    // Track matte: layer → A, matte → B, then keep A where B is (or isn't) opaque.
    if (!this.renderContent(layer, t, localT, localDuration, playing, mods.params)) return false;
    const a = this.matteCtx('A');
    this.stamp(a, layer, opacity, localT, localDuration, 'source-over', mods.scale);
    const b = this.matteCtx('B');
    const ml = layers[i - 1];
    const ms = layerState(ml, t, duration);
    const mm = audioMods(ml, this.media.audio, t + this.shift);
    const mOpacity = ms.opacity * Math.min(1, mm.opacity);
    if (ms.visible && mOpacity > 0 && this.renderContent(ml, t, ms.localT, ms.localDuration, playing, mm.params)) this.stamp(b, ml, mOpacity, ms.localT, ms.localDuration, 'source-over', mm.scale);
    a.globalCompositeOperation = matte === 'invert' ? 'destination-out' : 'destination-in';
    a.drawImage(b.canvas, 0, 0);
    ctx.globalCompositeOperation = BLEND[layer.blend] ?? 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(a.canvas, 0, 0);
    return true;
  }

  /**
   * A key describing everything visible at time t, or null when some layer can't describe
   * itself (continuously animated generators). Equal keys mean identical pixels, so the
   * Surface can skip redrawing and re-uploading its texture.
   */
  frameKey(surface: Surface, t: number, duration: number, playing: boolean): string | null {
    this.within = [surface.id];
    this.shift = 0;
    return this.stackKey(surface.layers, t, duration, playing);
  }

  private stackKey(layers: Layer[], t: number, duration: number, playing: boolean): string | null {
    const w = this.canvas.width;
    const h = this.canvas.height;
    let key = `${w}x${h}`;
    for (const layer of layers) {
      const { visible, opacity, localT, localDuration } = layerState(layer, t, duration);
      if (!visible || opacity <= 0) {
        key += '|-';
        continue;
      }
      let k: string | number;
      if (layer.kind === 'group') {
        const comp = this.groupOf(layer);
        const params = evaluateParams(layer.params, layer.tracks, t);
        const tc = groupTime(params, localT);
        const inner = comp ? this.child(layer, comp, t, tc).stackKey(comp.layers, tc, duration, playing) : '';
        if (inner === null) return null;
        k = `${JSON.stringify(params)}{${inner}}`;
      } else if (isGenerator(layer.kind)) {
        const def = GENERATORS[layer.kind];
        if (!def.key) return null;
        const params = evaluateParams(layer.params, layer.tracks, t);
        k = `${JSON.stringify(params)}#${def.key({ t: localT, duration: localDuration, ...(this.orient ? { orient: this.orient } : {}) }, params, w, h)}${this.orient ? `#${this.orient.rotation}${+this.orient.flipX}${+this.orient.flipY}` : ''}`;
      } else {
        const src = this.media.get(layer);
        if (!src) {
          key += '|0';
          continue;
        }
        src.update(localT, playing, layer);
        k = `${layer.assetId}:${src.frameKey()}`;
      }
      // Audio-reactive layers change whenever the soundtrack does.
      const audioKey = layer.audio?.length || (isGenerator(layer.kind) && layer.params.source === 'audio') ? (this.media.audio?.key(t) ?? 0) : '';
      key += `|${layer.id}:${Math.round(opacity * 1000)}:${layer.blend}:${layer.fit}:${layer.matte ?? ''}:${k}:${motionKey(evaluateMotion(layer.motion, localT, localDuration))}:${audioKey}`;
    }
    return key;
  }

  /** Shader compile errors etc. for the UI. */
  layerError(layerId: string): string | null {
    return (this.caches.get(layerId)?.error as string | null) ?? null;
  }

  dispose() {
    this.caches.clear();
    for (const c of this.children.values()) c.dispose();
    this.children.clear();
    this.canvas.width = this.canvas.height = 0;
    this.scratch.width = this.scratch.height = 0;
    for (const c of [this.matteA, this.matteB]) if (c) c.canvas.width = c.canvas.height = 0;
  }
}
