import * as THREE from 'three';
import type { Surface } from '../types';
import { SurfaceCompositor } from '../content/compositor';
import type { MediaRegistry } from '../content/media';
import { canvasSize } from '../core/uv';
import { trackOr } from '../core/timeline';
import { createSurfaceMaterial, updateSurfaceMaterial } from './surfaceMaterial';

/**
 * Live texture size from the Surface's size on the (radius-1 normalised) model: about
 * 900 px per world unit of its largest dimension, as a power of two between 128 and 2048.
 */
export function autoResolution(parts: { geometry: THREE.BufferGeometry; mesh: THREE.Object3D }[]): number {
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    p.mesh.updateWorldMatrix(true, false);
    box.union(tmp.copy(p.geometry.boundingBox!).applyMatrix4(p.mesh.matrixWorld));
  }
  if (box.isEmpty()) return 1024;
  const size = box.getSize(new THREE.Vector3());
  const px = Math.max(size.x, size.y, size.z) * 900;
  return Math.min(2048, Math.max(128, 2 ** Math.ceil(Math.log2(Math.max(1, px)))));
}

/** Compositor + texture + material for one Surface. Shared by the editor and the HTML viewer. */
export class SurfaceVisual {
  compositor: SurfaceCompositor;
  texture: THREE.CanvasTexture;
  material: THREE.MeshPhysicalMaterial;
  aspect = 1;
  maxTextureSize = 2048;

  constructor(media: MediaRegistry) {
    this.compositor = new SurfaceCompositor(media);
    this.compositor.resize(16, 16);
    this.texture = new THREE.CanvasTexture(this.compositor.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.texture.wrapS = this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.material = createSurfaceMaterial(this.texture);
  }

  setAspect(aspect: number) {
    this.aspect = aspect;
    this.lastSurface = null;
  }

  /**
   * Texture size suited to how large the Surface is on the model (a small LED does not need
   * 1024 px). Applies to the live preview; exports pass `full` and use the Surface's setting.
   */
  autoRes = Infinity;

  private lastSurface: Surface | null = null;
  private lastTime = NaN;
  private lastRes = 0;
  private lastKey: string | null = null;

  /** Scene transitions: how much of the previous content still shows (1 → 0). */
  fade = 0;
  private fadeFrom: HTMLCanvasElement | null = null;
  private fadeEmissive = 0;
  private lastEmissive = 0;

  /** Keeps what the surface shows now, to fade it out over new content. */
  beginFade() {
    const src = this.compositor.canvas;
    const c = this.fadeFrom ?? document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(src, 0, 0);
    this.fadeFrom = c;
    this.fadeEmissive = this.lastEmissive;
    this.fade = 1;
  }

  endFade() {
    if (!this.fade && !this.fadeFrom) return;
    this.fade = 0;
    this.fadeFrom = null;
    this.invalidate();
  }

  /** Returns true when the texture was redrawn (and will be uploaded). */
  update(surface: Surface, t: number, duration: number, playing: boolean, full = false): boolean {
    // Material parameters (emissive keyframes etc.) are cheap: always apply them.
    let emissive = trackOr(surface.tracks, 'emissive', t, surface.material.emissive);
    this.lastEmissive = emissive;
    const fading = this.fade > 0 && !!this.fadeFrom;
    if (fading) {
      emissive = emissive + (this.fadeEmissive - emissive) * this.fade;
      this.invalidate();
    }
    updateSurfaceMaterial(this.material, surface.material, emissive, this.aspect);
    this.material.visible = surface.visible;
    this.material.transparent = surface.material.baseOpacity < 1;

    const res = Math.min(this.maxTextureSize, full ? Infinity : this.autoRes, Math.max(64, surface.resolution));
    const same = surface === this.lastSurface && res === this.lastRes;
    // Nothing changed: keep the last frame and skip the redraw and texture upload.
    // (Media sources call invalidate() when a frame finishes loading or seeking.)
    if (same && t === this.lastTime) return false;
    const { width, height } = canvasSize(this.aspect, res);
    const resized = width !== this.compositor.canvas.width || height !== this.compositor.canvas.height;
    if (resized) this.compositor.resize(width, height);
    const key = this.compositor.frameKey(surface, t, duration, playing);
    this.lastTime = t;
    if (same && !resized && key !== null && key === this.lastKey) return false;
    this.lastSurface = surface;
    this.lastRes = res;
    this.lastKey = key;
    // A canvas resize needs a fresh GPU texture.
    if (resized) this.texture.dispose();
    this.compositor.render(surface, t, duration, playing);
    if (fading) {
      const c = this.compositor.canvas;
      const ctx = c.getContext('2d') as CanvasRenderingContext2D;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = this.fade;
      ctx.drawImage(this.fadeFrom!, 0, 0, c.width, c.height);
      ctx.restore();
    }
    this.texture.needsUpdate = true;
    return true;
  }

  /** Forces a redraw on the next update (e.g. after a resize or for export). */
  invalidate() {
    this.lastSurface = null;
    this.lastKey = null;
  }

  prepare(surface: Surface, t: number) {
    this.invalidate();
    return this.compositor.prepare(surface, t);
  }

  dispose() {
    this.texture.dispose();
    this.material.dispose();
    this.compositor.dispose();
  }
}
