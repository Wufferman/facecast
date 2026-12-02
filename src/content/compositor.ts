import type { BlendMode, FitMode, Layer, Surface } from '../types';
import { evaluateParams, trackOr } from '../core/timeline';
import { rgba } from '../core/color';
import { GENERATORS, isGenerator } from './generators';
import type { LayerCache } from './types';
import type { MediaRegistry } from './media';
import { evaluateMotion, isIdentity, motionKey } from './motion';
import type { AudioFrame } from './types';
import { linkValue, type AudioReader } from '../core/audio';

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

const BLEND: Record<BlendMode, GlobalCompositeOperation> = {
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
    await Promise.all(
      surface.layers.map(async (layer) => {
        const src = this.media.get(layer);
        if (src) await src.seek(layerState(layer, t).localT, layer);
      }),
    );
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
    if (isGenerator(layer.kind)) {
      const params = evaluateParams(layer.params, layer.tracks, t);
      if (paramMods) Object.assign(params, paramMods);
      sctx.save();
      try {
        GENERATORS[layer.kind].draw(sctx, w, h, { t: localT, duration: localDuration, audio: audioFrame(this.media.audio, t) }, params, this.cache(layer.id));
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
      target.drawImage(this.scratch, 0, 0);
      target.restore();
    }
    target.globalAlpha = 1;
  }

  render(surface: Surface, t: number, duration: number, playing: boolean) {
    const { ctx } = this;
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
    const layers = surface.layers;
    layers.forEach((layer, i) => {
      // A layer used as the matte of the one above is not drawn by itself.
      if (layers[i + 1]?.matte) return;
      const state = layerState(layer, t, duration);
      const { visible, localT, localDuration } = state;
      const mods = audioMods(layer, this.media.audio, t);
      const opacity = state.opacity * Math.min(1, mods.opacity);
      if (!visible || opacity <= 0) return;
      const matte = i > 0 ? layer.matte : null;
      if (!matte) {
        if (this.renderContent(layer, t, localT, localDuration, playing, mods.params)) this.stamp(ctx, layer, opacity, localT, localDuration, BLEND[layer.blend] ?? 'source-over', mods.scale);
        return;
      }
      // Track matte: layer → A, matte → B, then keep A where B is (or isn't) opaque.
      if (!this.renderContent(layer, t, localT, localDuration, playing, mods.params)) return;
      const a = this.matteCtx('A');
      this.stamp(a, layer, opacity, localT, localDuration, 'source-over', mods.scale);
      const b = this.matteCtx('B');
      const ml = layers[i - 1];
      const ms = layerState(ml, t, duration);
      const mm = audioMods(ml, this.media.audio, t);
      const mOpacity = ms.opacity * Math.min(1, mm.opacity);
      if (ms.visible && mOpacity > 0 && this.renderContent(ml, t, ms.localT, ms.localDuration, playing, mm.params)) this.stamp(b, ml, mOpacity, ms.localT, ms.localDuration, 'source-over', mm.scale);
      a.globalCompositeOperation = matte === 'invert' ? 'destination-out' : 'destination-in';
      a.drawImage(b.canvas, 0, 0);
      ctx.globalCompositeOperation = BLEND[layer.blend] ?? 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(a.canvas, 0, 0);
    });
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /**
   * A key describing everything visible at time t, or null when some layer can't describe
   * itself (continuously animated generators). Equal keys mean identical pixels, so the
   * Surface can skip redrawing and re-uploading its texture.
   */
  frameKey(surface: Surface, t: number, duration: number, playing: boolean): string | null {
    const w = this.canvas.width;
    const h = this.canvas.height;
    let key = `${w}x${h}`;
    for (const layer of surface.layers) {
      const { visible, opacity, localT, localDuration } = layerState(layer, t, duration);
      if (!visible || opacity <= 0) {
        key += '|-';
        continue;
      }
      let k: string | number;
      if (isGenerator(layer.kind)) {
        const def = GENERATORS[layer.kind];
        if (!def.key) return null;
        const params = evaluateParams(layer.params, layer.tracks, t);
        k = `${JSON.stringify(params)}#${def.key({ t: localT, duration: localDuration }, params, w, h)}`;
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
    this.canvas.width = this.canvas.height = 0;
    this.scratch.width = this.scratch.height = 0;
    for (const c of [this.matteA, this.matteB]) if (c) c.canvas.width = c.canvas.height = 0;
  }
}
