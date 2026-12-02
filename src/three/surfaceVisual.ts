import * as THREE from 'three';
import type { Surface } from '../types';
import { SurfaceCompositor } from '../content/compositor';
import type { MediaRegistry } from '../content/media';
import { canvasSize } from '../core/uv';
import { trackOr } from '../core/timeline';
import { createSurfaceMaterial, updateSurfaceMaterial } from './surfaceMaterial';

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

  private lastSurface: Surface | null = null;
  private lastTime = NaN;
  private lastRes = 0;

  update(surface: Surface, t: number, duration: number, playing: boolean) {
    // Nothing changed: keep the last frame and skip the texture upload.
    // (Media sources call invalidate() when a frame finishes loading or seeking.)
    const res = Math.min(this.maxTextureSize, Math.max(64, surface.resolution));
    if (surface === this.lastSurface && t === this.lastTime && res === this.lastRes) return;
    this.lastSurface = surface;
    this.lastTime = t;
    this.lastRes = res;
    const { width, height } = canvasSize(this.aspect, res);
    if (width !== this.compositor.canvas.width || height !== this.compositor.canvas.height) {
      this.compositor.resize(width, height);
      // A canvas resize needs a fresh GPU texture.
      this.texture.dispose();
    }
    this.compositor.render(surface, t, duration, playing);
    this.texture.needsUpdate = true;
    const emissive = trackOr(surface.tracks, 'emissive', t, surface.material.emissive);
    updateSurfaceMaterial(this.material, surface.material, emissive, this.aspect);
    this.material.visible = surface.visible;
    this.material.transparent = surface.material.baseOpacity < 1;
  }

  /** Forces a redraw on the next update (e.g. after a resize or for export). */
  invalidate() {
    this.lastSurface = null;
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
