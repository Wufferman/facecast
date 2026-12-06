import * as THREE from 'three';
import { SurfaceCompositor } from '../content/compositor';
import type { MediaRegistry } from '../content/media';
import type { FrameShape, Layer, Surface, Vec3 } from '../types';

export const frameShape = (aspect: number): FrameShape => (aspect > 1.05 ? 'landscape' : aspect < 0.95 ? 'portrait' : 'square');

/**
 * Where a named object or Surface is in the frame (% from the left and top), or null: its
 * centre, or `anchor` on it (in the object's own space; in the world without a name). With
 * occlude, null while something is in front of that point.
 */
export type Locate = (name: string | undefined, anchor?: Vec3, occlude?: boolean) => [number, number] | null;

export interface LocateScene {
  /** An object's root node by name (lower case). */
  root(name: string): THREE.Object3D | undefined;
  /** The meshes a Surface is drawn on, by name (lower case). */
  surface(name: string): THREE.Object3D[];
  /** What can hide a point (for occlude). */
  occluders(): THREE.Object3D[];
}

const ray = new THREE.Raycaster();
const tmp = new THREE.Vector3();

/** The shared Locate for the editor, the viewer and the HTML player. */
export function locateIn(scene: LocateScene, camera: THREE.Camera, name: string | undefined, anchor?: Vec3, occlude?: boolean): [number, number] | null {
  const p = new THREE.Vector3();
  const key = name?.toLowerCase();
  const root = key ? scene.root(key) : undefined;
  if (anchor && (root || !key)) {
    p.set(...anchor);
    if (root) {
      root.updateWorldMatrix(true, false);
      root.localToWorld(p);
    }
  } else if (key) {
    const box = new THREE.Box3();
    if (root) box.setFromObject(root);
    else for (const m of scene.surface(key)) box.expandByObject(m);
    if (box.isEmpty()) return null;
    box.getCenter(p);
  } else return null;
  camera.updateMatrixWorld();
  if (occlude) {
    const from = camera.getWorldPosition(tmp);
    const dist = from.distanceTo(p);
    ray.set(from, p.clone().sub(from).normalize());
    ray.far = dist * 0.995;
    ray.firstHitOnly = true;
    const visible = scene.occluders().filter((o) => {
      for (let n: THREE.Object3D | null = o; n; n = n.parent) if (!n.visible) return false;
      return true;
    });
    if (ray.intersectObjects(visible, false).length) return null;
  }
  return framePoint(p, camera);
}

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
      const tracks = !!(l.follow || l.anchor);
      const at = tracks && locate ? locate(l.follow, l.anchor, l.occlude) : null;
      // A follower whose point is off camera or covered is hidden (a callout pointing at nothing).
      if (tracks && locate && !at && (l.occlude || l.kind === 'callout')) continue;
      if (!at) {
        layers.push(l);
        continue;
      }
      const [dx, dy] = l.followOffset ?? [0, 0];
      // A callout's line ends on the point; its label stays put unless given an offset from it.
      if (l.kind === 'callout') layers.push({ ...l, params: { ...l.params, toX: at[0], toY: at[1], ...(l.followOffset ? { x: at[0] + dx, y: at[1] + dy } : {}) } });
      else layers.push({ ...l, params: { ...l.params, x: at[0] + dx, y: at[1] + dy } });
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
