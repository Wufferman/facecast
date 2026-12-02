import type { BlendMode, FitMode, Layer, Surface } from '../types';
import { evaluateParams, trackOr } from '../core/timeline';
import { rgba } from '../core/color';
import { GENERATORS, isGenerator } from './generators';
import type { LayerCache } from './types';
import type { MediaRegistry } from './media';
import { evaluateMotion, isIdentity, motionKey } from './motion';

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

  render(surface: Surface, t: number, duration: number, playing: boolean) {
    const { ctx, sctx, scratch } = this;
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
    for (const layer of surface.layers) {
      const { visible, opacity, localT, localDuration } = layerState(layer, t, duration);
      if (!visible || opacity <= 0) continue;
      sctx.globalCompositeOperation = 'source-over';
      sctx.globalAlpha = 1;
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.clearRect(0, 0, w, h);
      if (isGenerator(layer.kind)) {
        const params = evaluateParams(layer.params, layer.tracks, t);
        sctx.save();
        try {
          GENERATORS[layer.kind].draw(sctx, w, h, { t: localT, duration: localDuration }, params, this.cache(layer.id));
        } catch (e) {
          console.warn('Generator failed', layer.kind, e);
        }
        sctx.restore();
      } else {
        const src = this.media.get(layer);
        if (!src) continue;
        src.update(localT, playing, layer);
        const d = src.drawable;
        if (!d) continue;
        const r = fitRect(src.width, src.height, w, h, layer.fit);
        try {
          sctx.drawImage(d, r.x, r.y, r.w, r.h);
        } catch {
          // Video frames can be unavailable briefly while seeking.
        }
      }
      const mo = evaluateMotion(layer.motion, localT, localDuration);
      ctx.globalCompositeOperation = BLEND[layer.blend] ?? 'source-over';
      if (isIdentity(mo)) {
        ctx.globalAlpha = opacity;
        ctx.drawImage(scratch, 0, 0);
      } else if (mo.alpha > 0 && mo.reveal > 0) {
        ctx.save();
        ctx.globalAlpha = opacity * mo.alpha;
        if (mo.reveal < 1) {
          ctx.beginPath();
          const rw = w * mo.reveal;
          const rh = h * mo.reveal;
          if (mo.revealFrom === 'left') ctx.rect(0, 0, rw, h);
          else if (mo.revealFrom === 'right') ctx.rect(w - rw, 0, rw, h);
          else if (mo.revealFrom === 'top') ctx.rect(0, 0, w, rh);
          else ctx.rect(0, h - rh, w, rh);
          ctx.clip();
        }
        const px = mo.px * w;
        const py = mo.py * h;
        ctx.translate(px + mo.tx * w, py + mo.ty * h);
        if (mo.rot) ctx.rotate(mo.rot);
        ctx.scale(mo.sx, mo.sy);
        ctx.translate(-px, -py);
        ctx.drawImage(scratch, 0, 0);
        ctx.restore();
      }
    }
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
      key += `|${layer.id}:${Math.round(opacity * 1000)}:${layer.blend}:${layer.fit}:${k}:${motionKey(evaluateMotion(layer.motion, localT, localDuration))}`;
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
  }
}
