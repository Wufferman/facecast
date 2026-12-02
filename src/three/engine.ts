import * as THREE from 'three';
import type { Doc, ModelSource, SceneSettings, Surface, SurfacePart } from '../types';
import { buildTriangleGraph, type TriangleGraph } from '../core/meshGraph';
import { evaluateCamera, type CameraPose } from '../core/timeline';
import { MediaRegistry } from '../content/media';
import { assetResolver, getAssetBlob } from '../state/assets';

/** Where the engine gets asset bytes (model files) and URLs (media). */
export interface AssetSource {
  blob(id: string): Blob | undefined;
  url(id: string): string | undefined;
}

const globalAssets: AssetSource = { blob: getAssetBlob, url: (id) => assetResolver.url(id) };
import { SurfaceVisual, autoResolution } from './surfaceVisual';
import { buildHighlightGeometry, buildSurfaceGeometry } from './overlay';
import { collectMeshes, loadModel } from './loaders';
import { createSample } from './samples';
import type { Stage } from './stage';
import type { PostFX } from './postfx';
import { PROFILES, type QualityProfile } from './qualityProfiles';

/**
 * BVH-accelerated raycasting keeps picking fast on multi-million-triangle CAD
 * meshes. The library is only downloaded when a large mesh is loaded.
 */
let bvhReady: Promise<void> | null = null;
function loadBvh(): Promise<void> {
  bvhReady ??= import('three-mesh-bvh').then(({ acceleratedRaycast, computeBoundsTree, disposeBoundsTree }) => {
    THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
    THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
    THREE.Mesh.prototype.raycast = acceleratedRaycast;
  });
  return bvhReady;
}

interface SurfaceEntry {
  visual: SurfaceVisual;
  geomKey: string;
  overlays: THREE.Mesh[];
}

export interface ControlsLike {
  target: THREE.Vector3;
  update(): void;
  enabled: boolean;
}

const partsKeyCache = new WeakMap<SurfacePart[], string>();

/** FNV-1a over the triangle lists — identity for overlay geometry caching (memoised per array). */
function partsKey(parts: SurfacePart[]): string {
  const cached = partsKeyCache.get(parts);
  if (cached) return cached;
  const key = computePartsKey(parts);
  partsKeyCache.set(parts, key);
  return key;
}

function computePartsKey(parts: SurfacePart[]): string {
  let h = 2166136261;
  for (const p of parts) {
    h = Math.imul(h ^ p.meshKey, 16777619);
    for (const t of p.triangles) h = Math.imul(h ^ t, 16777619);
    h = Math.imul(h ^ 0xffff, 16777619);
  }
  return `${parts.length}:${h >>> 0}`;
}

function disposeObject(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) {
      if (m.geometry?.boundsTree) m.geometry.disposeBoundsTree?.();
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
        mat.dispose();
      }
    }
  });
}

/**
 * Imperative scene state shared by the React viewer, the exporters and tests.
 * Hierarchy: pivot (turntable) → normalizer (fit to unit radius, on the floor) → up (axis fix) → model.
 */
export class Engine {
  pivot = new THREE.Group();
  normalizer = new THREE.Group();
  up = new THREE.Group();
  model: THREE.Object3D | null = null;
  meshes: THREE.Mesh[] = [];
  clips: THREE.AnimationClip[] = [];
  mixer: THREE.AnimationMixer | null = null;
  height = 1;
  media: MediaRegistry;
  private graphs = new Map<number, TriangleGraph>();
  private surfaces = new Map<string, SurfaceEntry>();
  private highlights: THREE.Mesh[] = [];
  private highlightMat = new THREE.MeshBasicMaterial({
    color: '#3d8bff',
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  private modelId = '';
  private upAxis: 'y' | 'z' = 'y';
  private loadToken = 0;
  /** Bumped whenever the model changes so React can re-sync. */
  modelVersion = 0;

  gl: THREE.WebGLRenderer | null = null;
  scene: THREE.Scene | null = null;
  camera: THREE.PerspectiveCamera | null = null;
  controls: ControlsLike | null = null;
  stage: Stage | null = null;
  postfx: PostFX | null = null;
  /** True while an offline export owns the renderer. */
  exporting = false;
  listeners = new Set<() => void>();
  /** Live preview quality (exports always use full quality). */
  profile: QualityProfile = PROFILES.high;
  /** Frames left to render even if nothing else changed (render-on-demand). */
  private pendingFrames = 2;
  private shadowKey = '';
  /** Current pixel-ratio cap; lowered/raised by adaptive resolution while playing. */
  dprCap = PROFILES.high.maxDpr;
  /** True while the user drags the camera. */
  dragging = false;
  /** True while a held interaction renders at the reduced interaction resolution. */
  lowRes = false;

  constructor(private assets: AssetSource = globalAssets) {
    this.media = new MediaRegistry({ url: (id) => this.assets.url(id) });
    this.media.onUpdate = () => {
      for (const e of this.surfaces.values()) e.visual.invalidate();
      this.invalidate();
    };
    this.pivot.name = 'facecast-pivot';
    this.pivot.add(this.normalizer);
    this.normalizer.add(this.up);
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  // ---------------------------------------------------------------- model

  static sourceId(source: ModelSource | null): string {
    if (!source) return 'none';
    return source.kind === 'sample' ? `sample:${source.id}` : `file:${source.assetId}`;
  }

  async loadSource(source: ModelSource | null, upAxis: 'y' | 'z'): Promise<void> {
    const id = Engine.sourceId(source);
    if (id === this.modelId) {
      if (upAxis !== this.upAxis) this.setUpAxis(upAxis);
      return;
    }
    const token = ++this.loadToken;
    let object: THREE.Object3D | null = null;
    let clips: THREE.AnimationClip[] = [];
    if (source?.kind === 'sample') object = createSample(source.id);
    else if (source?.kind === 'file') {
      const blob = this.assets.blob(source.assetId);
      if (!blob) throw new Error(`Model data missing for ${source.name}`);
      const loaded = await loadModel(await blob.arrayBuffer(), source.format);
      object = loaded.object;
      clips = loaded.clips;
    }
    if (token !== this.loadToken) {
      if (object) disposeObject(object);
      return;
    }
    this.modelId = id;
    this.setModel(object, clips, upAxis);
  }

  setModel(object: THREE.Object3D | null, clips: THREE.AnimationClip[], upAxis: 'y' | 'z') {
    for (const entry of this.surfaces.values()) this.disposeSurface(entry);
    this.surfaces.clear();
    this.clearHighlights();
    if (this.model) {
      this.up.remove(this.model);
      disposeObject(this.model);
    }
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.graphs.clear();
    this.model = object;
    this.clips = clips;
    this.meshes = [];
    if (object) {
      this.up.add(object);
      object.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
          // Skinned/morphed meshes are drawn in bind pose for overlays; keep culling sane.
          m.frustumCulled = !(m as THREE.SkinnedMesh).isSkinnedMesh;
        }
      });
      this.meshes = collectMeshes(object);
      const big = this.meshes.filter((m) => {
        const g = m.geometry as THREE.BufferGeometry;
        const tris = (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
        return tris > 2000 && !(m as THREE.SkinnedMesh).isSkinnedMesh;
      });
      if (big.length) {
        void loadBvh().then(() => {
          for (const m of big) if (!m.geometry.boundsTree) m.geometry.computeBoundsTree();
        });
      }
      if (clips.length) this.mixer = new THREE.AnimationMixer(object);
    }
    this.setUpAxis(upAxis);
    this.modelVersion++;
    this.shadowKey = '';
    this.invalidate();
    this.emit();
  }

  setUpAxis(upAxis: 'y' | 'z') {
    this.upAxis = upAxis;
    this.up.rotation.set(upAxis === 'z' ? -Math.PI / 2 : 0, 0, 0);
    this.normalize();
    // Overlays live under the meshes, so they follow automatically.
  }

  /** Scales and centres the model to radius 1, standing on y = 0. */
  normalize() {
    const rot = this.pivot.rotation.y;
    this.pivot.rotation.y = 0;
    this.normalizer.position.set(0, 0, 0);
    this.normalizer.scale.setScalar(1);
    this.pivot.updateMatrixWorld(true);
    if (!this.model) {
      this.pivot.rotation.y = rot;
      return;
    }
    const box = new THREE.Box3().setFromObject(this.up, true);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const s = 1 / Math.max(1e-9, sphere.radius);
    const c = box.getCenter(new THREE.Vector3());
    this.normalizer.scale.setScalar(s);
    this.normalizer.position.set(-c.x * s, -box.min.y * s, -c.z * s);
    this.height = (box.max.y - box.min.y) * s;
    this.pivot.rotation.y = rot;
    this.pivot.updateMatrixWorld(true);
  }

  graph(meshKey: number): TriangleGraph | null {
    const mesh = this.meshes[meshKey];
    if (!mesh) return null;
    let g = this.graphs.get(meshKey);
    if (!g) {
      const geo = mesh.geometry as THREE.BufferGeometry;
      const pos = geo.getAttribute('position');
      const positions = pos.array instanceof Float32Array && pos.itemSize === 3 && !(pos as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
        ? pos.array
        : Float32Array.from({ length: pos.count * 3 }, (_, i) => pos.getComponent(Math.floor(i / 3), i % 3));
      g = buildTriangleGraph(positions, geo.getIndex()?.array ?? null);
      this.graphs.set(meshKey, g);
    }
    return g;
  }

  meshKeyOf(object: THREE.Object3D): number {
    return this.meshes.indexOf(object as THREE.Mesh);
  }

  // ---------------------------------------------------------------- camera

  defaultPose(fov = 35): CameraPose {
    const target: [number, number, number] = [0, this.height / 2, 0];
    // Fit the unit sphere in both directions: narrow portrait viewports need more distance.
    const aspect = this.camera?.aspect ?? 1;
    const vHalf = ((fov / 2) * Math.PI) / 180;
    const hHalf = Math.atan(Math.tan(vHalf) * Math.min(1, aspect));
    const dist = 1.12 / Math.sin(Math.min(vHalf, hHalf));
    const dir = new THREE.Vector3(0.4, 0.42, 1).normalize().multiplyScalar(dist);
    return { position: [dir.x, target[1] + dir.y, dir.z], target, fov };
  }

  applyPose(pose: CameraPose) {
    const cam = this.camera;
    if (!cam) return;
    cam.position.set(...pose.position);
    if (Math.abs(cam.fov - pose.fov) > 1e-4) {
      cam.fov = pose.fov;
      cam.updateProjectionMatrix();
    }
    if (this.controls) {
      this.controls.target.set(...pose.target);
      this.controls.update();
    } else cam.lookAt(...pose.target);
  }

  frame() {
    this.applyPose(this.defaultPose(this.camera?.fov ?? 35));
  }

  currentPose(): CameraPose {
    const cam = this.camera!;
    const target = this.controls?.target ?? new THREE.Vector3(0, this.height / 2, 0);
    return { position: cam.position.toArray() as CameraPose['position'], target: target.toArray() as CameraPose['target'], fov: cam.fov };
  }

  // ---------------------------------------------------------------- surfaces

  private disposeSurface(entry: SurfaceEntry) {
    for (const o of entry.overlays) {
      o.parent?.remove(o);
      o.geometry.dispose();
    }
    entry.visual.dispose();
  }

  syncSurfaces(doc: Doc) {
    this.invalidate();
    const seen = new Set<string>();
    const layerIds = new Set<string>();
    for (const s of doc.surfaces) {
      seen.add(s.id);
      for (const l of s.layers) layerIds.add(l.id);
      let entry = this.surfaces.get(s.id);
      if (!entry) {
        entry = { visual: new SurfaceVisual(this.media), geomKey: '', overlays: [] };
        this.surfaces.set(s.id, entry);
      }
      const key = `${this.modelVersion}|${partsKey(s.parts)}|${JSON.stringify(s.uv)}`;
      if (key !== entry.geomKey) {
        entry.geomKey = key;
        for (const o of entry.overlays) {
          o.parent?.remove(o);
          o.geometry.dispose();
        }
        entry.overlays = [];
        if (this.model) {
          const { parts, aspect } = buildSurfaceGeometry(s.parts, this.meshes, this.pivot, s.uv, 1);
          entry.visual.setAspect(aspect);
          entry.visual.autoRes = autoResolution(parts.map((p) => ({ geometry: p.geometry, mesh: this.meshes[p.meshKey] })));
          for (const p of parts) {
            const mesh = new THREE.Mesh(p.geometry, entry.visual.material);
            mesh.name = `facecast-surface_${s.name}`;
            mesh.userData.facecastOverlay = true;
            mesh.userData.surfaceId = s.id;
            mesh.raycast = () => undefined;
            mesh.renderOrder = 2;
            this.meshes[p.meshKey].add(mesh);
            entry.overlays.push(mesh);
          }
        }
      }
    }
    for (const [id, entry] of this.surfaces) {
      if (!seen.has(id)) {
        this.disposeSurface(entry);
        this.surfaces.delete(id);
      }
    }
    this.media.retain(layerIds);
  }

  surfaceVisual(id: string): SurfaceVisual | undefined {
    return this.surfaces.get(id)?.visual;
  }

  surfaceOverlays(id: string): THREE.Mesh[] {
    return this.surfaces.get(id)?.overlays ?? [];
  }

  private clearHighlights() {
    for (const h of this.highlights) {
      h.parent?.remove(h);
      h.geometry.dispose();
    }
    this.highlights = [];
  }

  /** Asks the live loop to render again (render-on-demand). */
  invalidate(frames = 2) {
    this.pendingFrames = Math.max(this.pendingFrames, frames);
  }

  /** True once per pending frame; the live loop skips rendering otherwise. */
  consumeFrame(): boolean {
    if (this.pendingFrames <= 0) return false;
    this.pendingFrames--;
    return true;
  }

  setSelection(parts: SurfacePart[]) {
    this.invalidate();
    this.clearHighlights();
    for (const p of parts) {
      const mesh = this.meshes[p.meshKey];
      if (!mesh || !p.triangles.length) continue;
      const h = new THREE.Mesh(buildHighlightGeometry(mesh, p.triangles, 1), this.highlightMat);
      h.userData.facecastOverlay = true;
      h.raycast = () => undefined;
      h.renderOrder = 3;
      mesh.add(h);
      this.highlights.push(h);
    }
  }

  setHighlightVisible(v: boolean) {
    this.invalidate();
    for (const h of this.highlights) h.visible = v;
  }

  // ---------------------------------------------------------------- time

  applyScene(s: SceneSettings) {
    this.stage?.apply(s);
    this.postfx?.apply(s);
    if (s.upAxis !== this.upAxis && this.model) this.setUpAxis(s.upAxis);
    this.shadowKey = '';
    this.invalidate();
  }

  /** Applies a preview quality profile to the renderer pipeline. */
  setProfile(p: QualityProfile) {
    this.profile = p;
    this.dprCap = p.maxDpr;
    if (!this.exporting) {
      this.postfx?.setQuality(p.msaa, p.bloomScale);
      this.stage?.setShadowMapSize(p.shadowMapSize);
    }
    for (const e of this.surfaces.values()) e.visual.invalidate();
    this.invalidate();
  }

  /** Full quality for offline rendering; restores the preview profile afterwards. */
  setExportQuality(on: boolean) {
    const p = on ? PROFILES.high : this.profile;
    this.postfx?.setQuality(p.msaa, p.bloomScale);
    this.stage?.setShadowMapSize(p.shadowMapSize);
    this.shadowKey = '';
    this.invalidate();
  }

  /** Puts every animated thing at time t. Deterministic apart from live video playback. */
  applyTime(doc: Doc, t: number, opts: { playing: boolean; followCamera: boolean; full?: boolean }) {
    const { duration } = doc.timeline;
    const full = opts.full || this.exporting;
    const tt = doc.animation.turntable;
    this.pivot.rotation.y = tt.enabled ? (Math.PI * 2 * tt.revolutions * t) / Math.max(0.01, duration) : 0;
    if (this.mixer) {
      const clip = this.clips.find((c) => c.name === doc.animation.clip);
      this.mixer.stopAllAction();
      if (clip) {
        const action = this.mixer.clipAction(clip);
        action.play();
        this.mixer.setTime((t * doc.animation.clipSpeed) % Math.max(0.001, clip.duration));
      }
    }
    // The shadow map only needs re-rendering when the model moves.
    const shadowKey = `${this.pivot.rotation.y}|${this.mixer && doc.animation.clip ? t : 0}|${this.modelVersion}`;
    if (shadowKey !== this.shadowKey && this.gl) {
      this.shadowKey = shadowKey;
      this.gl.shadowMap.needsUpdate = true;
    }
    // Live preview: cap surface texture size and redraw rate to the quality profile.
    const surfaceT = full || !opts.playing ? t : Math.floor(t * this.profile.surfaceFps) / this.profile.surfaceFps;
    const maxRes = full ? PROFILES.high.surfaceRes : this.profile.surfaceRes;
    for (const s of doc.surfaces) {
      const visual = this.surfaces.get(s.id)?.visual;
      if (!visual) continue;
      visual.maxTextureSize = maxRes;
      visual.update(s, surfaceT, duration, opts.playing, full);
    }
    if (opts.followCamera) {
      const pose = evaluateCamera(doc.cameraKeys, doc.shots, t);
      if (pose) this.applyPose(pose);
    }
  }

  async prepareFrame(doc: Doc, t: number) {
    await Promise.all(doc.surfaces.map((s: Surface) => this.surfaces.get(s.id)?.visual.prepare(s, t)));
  }

  render() {
    if (this.postfx) this.postfx.render();
    else if (this.gl && this.scene && this.camera) this.gl.render(this.scene, this.camera);
  }
}

export const engine = new Engine();
