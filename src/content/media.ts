import type { AudioReader } from '../core/audio';
import type { Layer } from '../types';
import { num, bool } from './types';

/** Resolves asset ids to URLs. The editor uses object URLs; the HTML viewer uses data URLs. */
export interface AssetResolver {
  url(id: string): string | undefined;
}

export interface MediaSource {
  /** Called when new pixels become available without the timeline moving (load, seek). */
  onUpdate?: () => void;
  readonly ready: boolean;
  readonly width: number;
  readonly height: number;
  readonly drawable: CanvasImageSource | null;
  /** Identifies the currently shown frame, so unchanged frames can skip redraws. */
  frameKey(): string | number;
  /** Live update; may be approximate. */
  update(t: number, playing: boolean, layer: Layer): void;
  /** Exact frame for offline rendering. */
  seek(t: number, layer: Layer): Promise<void>;
  dispose(): void;
}

/** Maps timeline time to media time honouring start offset, trim, speed and loop. */
export function mediaTime(t: number, mediaDuration: number, layer: Layer): number {
  const p = layer.params;
  const start = num(p, 'start', 0);
  const speed = num(p, 'speed', 1) || 1;
  const trimIn = Math.max(0, num(p, 'trimIn', 0));
  const trimOutRaw = num(p, 'trimOut', 0);
  const end = trimOutRaw > trimIn && trimOutRaw <= mediaDuration ? trimOutRaw : mediaDuration;
  const len = Math.max(0.001, end - trimIn);
  const local = Math.max(0, (t - start) * speed);
  if (bool(p, 'loop', true)) return trimIn + (local % len);
  return Math.min(end - 0.001, trimIn + local);
}

class ImageSource implements MediaSource {
  img = new Image();
  ready = false;
  onUpdate?: () => void;
  constructor(url: string) {
    this.img.crossOrigin = 'anonymous';
    this.img.onload = () => {
      this.ready = true;
      this.onUpdate?.();
    };
    this.img.src = url;
  }
  get width() {
    return this.img.naturalWidth || 1024;
  }
  get height() {
    return this.img.naturalHeight || 1024;
  }
  get drawable() {
    return this.ready ? this.img : null;
  }
  frameKey() {
    return this.ready ? 1 : 0;
  }
  update() {}
  async seek() {
    if (!this.ready) await this.img.decode().then(() => (this.ready = true)).catch(() => undefined);
  }
  dispose() {
    this.img.src = '';
  }
}

class VideoSource implements MediaSource {
  video = document.createElement('video');
  ready = false;
  onUpdate?: () => void;
  constructor(url: string) {
    const v = this.video;
    v.muted = true;
    v.playsInline = true;
    v.crossOrigin = 'anonymous';
    v.preload = 'auto';
    v.loop = false;
    v.addEventListener('loadeddata', () => {
      this.ready = true;
      this.onUpdate?.();
    });
    v.addEventListener('seeked', () => this.onUpdate?.());
    v.src = url;
    v.load();
  }
  get width() {
    return this.video.videoWidth || 16;
  }
  get height() {
    return this.video.videoHeight || 9;
  }
  get drawable() {
    return this.ready ? this.video : null;
  }
  frameKey() {
    return this.ready ? this.video.currentTime : -1;
  }
  update(t: number, playing: boolean, layer: Layer) {
    const v = this.video;
    if (!this.ready || !Number.isFinite(v.duration)) return;
    const target = mediaTime(t, v.duration, layer);
    const speed = num(layer.params, 'speed', 1) || 1;
    if (playing) {
      if (v.playbackRate !== speed) v.playbackRate = Math.min(16, Math.max(0.0625, speed));
      if (v.paused) v.play().catch(() => undefined);
      if (Math.abs(v.currentTime - target) > 0.3) v.currentTime = target;
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - target) > 0.03 && !v.seeking) v.currentTime = target;
    }
  }
  async seek(t: number, layer: Layer) {
    const v = this.video;
    if (!this.ready) {
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        v.addEventListener('loadeddata', done, { once: true });
        setTimeout(done, 5000);
      });
    }
    if (!v.paused) v.pause();
    if (!Number.isFinite(v.duration)) return;
    const target = mediaTime(t, v.duration, layer);
    if (Math.abs(v.currentTime - target) < 1e-4) return;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      v.addEventListener('seeked', done, { once: true });
      setTimeout(done, 3000);
      v.currentTime = target;
    });
  }
  dispose() {
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
  }
}

interface GifFrame {
  canvas: HTMLCanvasElement;
  end: number;
}

class GifSource implements MediaSource {
  frames: GifFrame[] = [];
  total = 0;
  w = 1;
  h = 1;
  ready = false;
  current: HTMLCanvasElement | null = null;
  loading: Promise<void>;
  onUpdate?: () => void;
  constructor(url: string) {
    this.loading = this.load(url)
      .then(() => this.onUpdate?.())
      .catch((e) => console.warn('GIF decode failed', e));
  }
  async load(url: string) {
    const { parseGIF, decompressFrames } = await import('gifuct-js');
    const buf = await (await fetch(url)).arrayBuffer();
    const gif = parseGIF(buf);
    const frames = decompressFrames(gif, true);
    this.w = gif.lsd.width;
    this.h = gif.lsd.height;
    const full = document.createElement('canvas');
    full.width = this.w;
    full.height = this.h;
    const fctx = full.getContext('2d')!;
    const patch = document.createElement('canvas');
    const pctx = patch.getContext('2d')!;
    let time = 0;
    for (const fr of frames) {
      const { width, height, top, left } = fr.dims;
      const before = fr.disposalType === 3 ? fctx.getImageData(0, 0, this.w, this.h) : null;
      patch.width = width;
      patch.height = height;
      pctx.putImageData(new ImageData(new Uint8ClampedArray(fr.patch), width, height), 0, 0);
      fctx.drawImage(patch, left, top);
      const snap = document.createElement('canvas');
      snap.width = this.w;
      snap.height = this.h;
      snap.getContext('2d')!.drawImage(full, 0, 0);
      time += Math.max(0.02, (fr.delay || 100) / 1000);
      this.frames.push({ canvas: snap, end: time });
      if (fr.disposalType === 2) fctx.clearRect(left, top, width, height);
      else if (before) fctx.putImageData(before, 0, 0);
    }
    this.total = time;
    this.current = this.frames[0]?.canvas ?? null;
    this.ready = this.frames.length > 0;
  }
  get width() {
    return this.w;
  }
  get height() {
    return this.h;
  }
  get drawable() {
    return this.current;
  }
  frameKey() {
    return this.current ? this.frames.findIndex((f) => f.canvas === this.current) : -1;
  }
  update(t: number, _playing: boolean, layer: Layer) {
    if (!this.ready) return;
    const mt = mediaTime(t, this.total, layer);
    this.current = (this.frames.find((f) => mt < f.end) ?? this.frames[this.frames.length - 1]).canvas;
  }
  async seek(t: number, layer: Layer) {
    await this.loading;
    this.update(t, false, layer);
  }
  dispose() {
    this.frames = [];
  }
}

interface LottieAnim {
  totalFrames: number;
  frameRate: number;
  goToAndStop(v: number, isFrame?: boolean): void;
  destroy(): void;
}

class LottieSource implements MediaSource {
  canvas = document.createElement('canvas');
  anim: LottieAnim | null = null;
  ready = false;
  loading: Promise<void>;
  lastFrame = -1;
  onUpdate?: () => void;
  constructor(url: string) {
    this.loading = this.load(url)
      .then(() => this.onUpdate?.())
      .catch((e) => console.warn('Lottie load failed', e));
  }
  async load(url: string) {
    const data = await (await fetch(url)).json();
    const lottie = (await import('lottie-web/build/player/lottie_light_canvas')).default;
    const scale = Math.min(4, 1024 / Math.max(data.w || 512, data.h || 512));
    this.canvas.width = Math.round((data.w || 512) * Math.max(1, scale));
    this.canvas.height = Math.round((data.h || 512) * Math.max(1, scale));
    const ctx = this.canvas.getContext('2d')!;
    this.anim = lottie.loadAnimation({
      renderer: 'canvas',
      loop: false,
      autoplay: false,
      animationData: data,
      rendererSettings: { context: ctx, clearCanvas: true, preserveAspectRatio: 'xMidYMid meet' },
    } as never) as unknown as LottieAnim;
    this.ready = true;
  }
  get width() {
    return this.canvas.width;
  }
  get height() {
    return this.canvas.height;
  }
  get drawable() {
    return this.ready ? this.canvas : null;
  }
  frameKey() {
    return this.ready ? this.lastFrame : -1;
  }
  update(t: number, _playing: boolean, layer: Layer) {
    if (!this.anim) return;
    const dur = this.anim.totalFrames / (this.anim.frameRate || 30);
    const frame = Math.min(this.anim.totalFrames - 1, mediaTime(t, dur, layer) * (this.anim.frameRate || 30));
    if (Math.abs(frame - this.lastFrame) < 1e-3) return;
    this.lastFrame = frame;
    this.anim.goToAndStop(frame, true);
  }
  async seek(t: number, layer: Layer) {
    await this.loading;
    this.update(t, false, layer);
  }
  dispose() {
    this.anim?.destroy();
  }
}

/** Owns one media source per (layer, asset) pair. */
export class MediaRegistry {
  private sources = new Map<string, { assetId: string; source: MediaSource }>();
  /** Fired when any source has new pixels outside of normal timeline playback. */
  onUpdate: () => void = () => undefined;
  /** Soundtrack analysis shared by every Surface (audio-reactive layers). */
  audio: AudioReader | null = null;
  constructor(public assets: AssetResolver) {}

  get(layer: Layer): MediaSource | null {
    if (!layer.assetId) return null;
    const existing = this.sources.get(layer.id);
    if (existing && existing.assetId === layer.assetId) return existing.source;
    existing?.source.dispose();
    const url = this.assets.url(layer.assetId);
    if (!url) return null;
    let source: MediaSource;
    switch (layer.kind) {
      case 'video':
        source = new VideoSource(url);
        break;
      case 'gif':
        source = new GifSource(url);
        break;
      case 'lottie':
        source = new LottieSource(url);
        break;
      default:
        source = new ImageSource(url);
    }
    source.onUpdate = () => this.onUpdate();
    this.sources.set(layer.id, { assetId: layer.assetId, source });
    return source;
  }

  /** Disposes sources whose layers no longer exist. */
  retain(layerIds: Set<string>) {
    for (const [id, s] of this.sources) {
      if (!layerIds.has(id)) {
        s.source.dispose();
        this.sources.delete(id);
      }
    }
  }

  disposeAll() {
    for (const s of this.sources.values()) s.source.dispose();
    this.sources.clear();
  }
}
