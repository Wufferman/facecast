import * as THREE from 'three';
import { SurfaceCompositor } from '../content/compositor';
import type { MediaRegistry } from '../content/media';
import type { FrameShape, Layer, Surface } from '../types';

export const frameShape = (aspect: number): FrameShape => (aspect > 1.05 ? 'landscape' : aspect < 0.95 ? 'portrait' : 'square');

/** Where a named object or Surface is in the frame (% from the left and top), or null. */
export type Locate = (name: string) => [number, number] | null;

/**
 * The layers of all visible screen Surfaces as one stack for a frame of this shape: layers
 * meant for other shapes are left out, followers are moved onto what they follow.
 */
export function screenStack(surfaces: Surface[], aspect: number, locate?: Locate): Surface | null {
  const shown = surfaces.filter((s) => s.screen && s.visible);
  if (!shown.length) return null;
  const shape = frameShape(aspect);
  const layers: Layer[] = [];
  for (const s of shown)
    for (const l of s.layers) {
      if (l.aspects?.length && !l.aspects.includes(shape)) continue;
      const at = l.follow && locate ? locate(l.follow) : null;
      layers.push(at ? { ...l, params: { ...l.params, x: at[0] + (l.followOffset?.[0] ?? 0), y: at[1] + (l.followOffset?.[1] ?? 0) } } : l);
    }
  if (!layers.length) return null;
  return { ...shown[0], layers, material: { ...shown[0].material, baseOpacity: 0 } };
}

/** Projects a world point to % of the frame (null behind the camera). */
export function framePoint(p: THREE.Vector3, camera: THREE.Camera): [number, number] | null {
  const v = p.clone().project(camera);
  if (v.z > 1) return null;
  return [((v.x + 1) / 2) * 100, ((1 - v.y) / 2) * 100];
}

/**
 * Screen Surfaces drawn over the finished frame (after bloom and tone mapping), so captions
 * stay where they are put, at the size they are given, in exactly their colours.
 */
export class ScreenOverlay {
  readonly compositor: SurfaceCompositor;
  private texture: THREE.CanvasTexture;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  active = false;

  constructor(media: MediaRegistry) {
    this.compositor = new SurfaceCompositor(media);
    this.compositor.resize(16, 16);
    this.texture = new THREE.CanvasTexture(this.compositor.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false, depthTest: false, depthWrite: false }));
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  /** Redraws the overlay for a frame of width × height drawing-buffer pixels. */
  update(surfaces: Surface[], t: number, duration: number, playing: boolean, width: number, height: number, locate?: Locate) {
    const stack = width > 0 && height > 0 ? screenStack(surfaces, width / height, locate) : null;
    this.active = !!stack;
    if (!stack) return;
    // Up to 2048 px on the long side: sharp text at 1080p and 4K-ish previews without huge uploads.
    const k = Math.min(1, 2048 / Math.max(width, height));
    const w = Math.max(16, Math.round(width * k));
    const h = Math.max(16, Math.round(height * k));
    const c = this.compositor.canvas;
    if (c.width !== w || c.height !== h) {
      this.compositor.resize(w, h);
      // A new canvas size needs a new GPU texture.
      this.texture.dispose();
    }
    this.compositor.render(stack, t, duration, playing);
    this.texture.needsUpdate = true;
  }

  prepare(surfaces: Surface[], t: number) {
    const stack = screenStack(surfaces, 16 / 9);
    return stack ? this.compositor.prepare(stack, t) : Promise.resolve();
  }

  /** Draws the overlay onto what the renderer has drawn to the screen. */
  draw(renderer: THREE.WebGLRenderer) {
    if (!this.active) return;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
    renderer.autoClear = auto;
  }

  dispose() {
    this.texture.dispose();
    this.compositor.dispose();
  }
}
