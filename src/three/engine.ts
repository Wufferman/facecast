import * as THREE from 'three';
import type { Doc, ModelSource, SceneSettings, Surface, SurfacePart } from '../types';
import { buildTriangleGraph, type TriangleGraph } from '../core/meshGraph';
import { evaluateCamera, trackOr, type CameraPose } from '../core/timeline';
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
import { findHiddenMeshes } from './hiddenParts';
import { PressDriver } from './press';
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

/** Per-overlay data for visibility tests, in the overlay's local space. */
interface CullInfo {
  center: THREE.Vector3;
  radius: number;
  /** Area-weighted average normal. */
  normal: THREE.Vector3;
  /** sin of the largest angle between any face normal and `normal` (>1 = never back-facing). */
  sinCone: number;
}

interface SurfaceEntry {
  visual: SurfaceVisual;
  geomKey: string;
  overlays: THREE.Mesh[];
  cull: CullInfo[];
  /** Screen-space texture size currently in use (with hysteresis). */
  lodRes: number;
}

function cullInfo(g: THREE.BufferGeometry): CullInfo {
  g.computeBoundingSphere();
  const pos = g.getAttribute('position');
  const sum = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const faces: THREE.Vector3[] = [];
  for (let i = 0; i + 2 < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    sum.add(n);
    if (faces.length < 4096 && n.lengthSq() > 0) faces.push(n.normalize());
  }
  const normal = sum.lengthSq() > 0 ? sum.normalize() : new THREE.Vector3(0, 0, 1);
  let minDot = 1;
  for (const f of faces) minDot = Math.min(minDot, f.dot(normal));
  // Beyond 90° some face can always see the camera: never cull by facing.
  const sinCone = minDot <= 0 ? 2 : Math.sqrt(1 - minDot * minDot);
  return { center: g.boundingSphere!.center.clone(), radius: g.boundingSphere!.radius, normal, sinCone };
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
  /** Running counters for the performance overlay (reset by the reader). */
  stats = { renders: 0, cpuMs: 0, uploads: 0, visibleSurfaces: 0, totalSurfaces: 0, calls: 0, triangles: 0 };

  private press = new PressDriver();

  /** Meshes that can't be seen from outside the model (internal parts). */
  hiddenMeshes = new Set<THREE.Mesh>();
  /** Don't draw internal parts (no rendering, no shadow casting). */
  hideInternal = true;
  private internalCheckedFor = -1;
  private lastClip: string | null | undefined = undefined;
  private lastClipTime = NaN;

  /** Runs the internal-part detection once per loaded model (needs the renderer). */
  refreshInternalParts() {
    if (!this.gl || !this.scene || !this.model || this.internalCheckedFor === this.modelVersion) return;
    this.internalCheckedFor = this.modelVersion;
    for (const m of this.hiddenMeshes) m.visible = true;
    this.hiddenMeshes = this.meshes.length > 1 ? findHiddenMeshes(this.gl, this.scene, this.model, this.meshes) : new Set();
    this.applyInternalVisibility();
    this.emit();
  }

  /** Shows or hides the internal parts (exports show them so files stay complete). */
  setInternalHidden(hide: boolean) {
    this.hideInternal = hide;
    this.applyInternalVisibility();
  }

  private applyInternalVisibility() {
    for (const m of this.hiddenMeshes) m.visible = !this.hideInternal;
    this.shadowKey = '';
    this.invalidate();
  }

  /** Skip work for Surfaces the camera can't see. Off during AR (the XR camera differs). */
  culling = true;
  private frustum = new THREE.Frustum();
  private projScreen = new THREE.Matrix4();
  private tmpV = new THREE.Vector3();
  private tmpN = new THREE.Vector3();
  private tmpC = new THREE.Vector3();
  private tmpV2 = new THREE.Vector2();

  /**
   * Is any part of this Surface in view and facing the camera? Returns its projected
   * diameter in device pixels (0 when not visible).
   */
  private surfaceScreenSize(entry: SurfaceEntry, bufferHeight: number): number {
    const cam = this.camera!;
    let best = 0;
    entry.overlays.forEach((o, i) => {
      const info = entry.cull[i];
      if (!info || !o.visible) return;
      const center = this.tmpC.copy(info.center).applyMatrix4(o.matrixWorld);
      const scale = o.matrixWorld.getMaxScaleOnAxis();
      const radius = info.radius * scale;
      if (!this.frustum.intersectsSphere(new THREE.Sphere(center, radius))) return;
      const toCam = this.tmpV.copy(cam.position).sub(center);
      const dist = Math.max(1e-6, toCam.length());
      if (info.sinCone <= 1) {
        const n = this.tmpN.copy(info.normal).transformDirection(o.matrixWorld);
        // Facing away for every face (with a margin for perspective across the Surface).
        if (n.dot(toCam.divideScalar(dist)) < -(info.sinCone + radius / dist)) return;
      }
      const px = ((2 * radius) / (2 * Math.max(dist - radius, 1e-3) * Math.tan(((cam.fov / 2) * Math.PI) / 180))) * bufferHeight;
      best = Math.max(best, px);
    });
    return best;
  }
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
    this.press.reset();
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
    this.hiddenMeshes = new Set();
    this.lastClip = undefined;
    // Static models don't need their local matrices recomposed every frame.
    if (object && !clips.length) {
      object.traverse((o) => {
        o.updateMatrix();
        o.matrixAutoUpdate = false;
      });
    }
    this.invalidate();
    // Detect internal parts once the first frame is out.
    const version = this.modelVersion;
    setTimeout(() => {
      if (version === this.modelVersion) this.refreshInternalParts();
    }, 200);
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
        entry = { visual: new SurfaceVisual(this.media), geomKey: '', overlays: [], cull: [], lodRes: 0 };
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
          entry.cull = parts.map((p) => cullInfo(p.geometry));
          entry.lodRes = 0;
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
      // Only touch the mixer when the clip or its time actually changes.
      const clip = this.clips.find((c) => c.name === doc.animation.clip);
      const clipTime = clip ? (t * doc.animation.clipSpeed) % Math.max(0.001, clip.duration) : NaN;
      if ((clip?.name ?? null) !== this.lastClip) {
        this.mixer.stopAllAction();
        if (clip) this.mixer.clipAction(clip).play();
        this.lastClip = clip?.name ?? null;
        this.lastClipTime = NaN;
      }
      if (clip && clipTime !== this.lastClipTime) {
        this.mixer.setTime(clipTime);
        this.lastClipTime = clipTime;
      }
    }
    // Physical button presses move parts of the model.
    this.press.apply(
      doc.surfaces.filter((s) => s.tracks.press?.length).map((s) => ({ surface: s, overlays: this.surfaceOverlays(s.id) })),
      t,
    );
    // The shadow map only needs re-rendering when the model moves.
    const shadowKey = `${this.pivot.rotation.y}|${this.mixer && doc.animation.clip ? t : 0}|${this.modelVersion}|${this.press.key}`;
    if (shadowKey !== this.shadowKey && this.gl) {
      this.shadowKey = shadowKey;
      this.gl.shadowMap.needsUpdate = true;
    }
    // Camera first: visibility below depends on where it ends up.
    if (opts.followCamera) {
      const pose = evaluateCamera(doc.cameraKeys, doc.shots, t);
      if (pose) this.applyPose(pose);
    }
    // Live preview: cap surface texture size and redraw rate to the quality profile.
    const surfaceT = full || !opts.playing ? t : Math.floor(t * this.profile.surfaceFps) / this.profile.surfaceFps;
    const maxRes = full ? PROFILES.high.surfaceRes : this.profile.surfaceRes;
    const cull = !full && this.culling && !!this.camera && !!this.gl;
    let bufferHeight = 0;
    if (cull) {
      const cam = this.camera!;
      cam.updateMatrixWorld();
      this.pivot.updateMatrixWorld();
      this.projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projScreen);
      bufferHeight = this.gl!.getDrawingBufferSize(this.tmpV2).y;
    }
    let glowVisible = false;
    let visibleCount = 0;
    const threshold = doc.scene.bloom.threshold;
    for (const s of doc.surfaces) {
      const entry = this.surfaces.get(s.id);
      if (!entry) continue;
      const visual = entry.visual;
      visual.maxTextureSize = maxRes;
      if (cull) {
        const px = s.visible ? this.surfaceScreenSize(entry, bufferHeight) : 0;
        // Not visible: don't composite or upload anything. It catches up when it reappears.
        if (px <= 0) continue;
        // Texture size follows the on-screen size: 1.3 texels per pixel, power of two,
        // grows immediately, shrinks only after a 4× drop (avoids thrashing while zooming).
        const want = Math.min(4096, Math.max(64, 2 ** Math.ceil(Math.log2(px * 1.3))));
        if (want > entry.lodRes || want * 4 <= entry.lodRes) entry.lodRes = want;
        visual.autoRes = entry.lodRes;
        if (!glowVisible && trackOr(s.tracks, 'emissive', t, s.material.emissive) >= threshold * 0.6) glowVisible = true;
      } else glowVisible = true;
      visibleCount++;
      if (visual.update(s, surfaceT, duration, opts.playing, full)) this.stats.uploads++;
    }
    this.stats.visibleSurfaces = visibleCount;
    this.stats.totalSurfaces = doc.surfaces.length;
    // Bloom only matters when something glowing is in view.
    this.postfx?.setBloomActive(glowVisible || full);
  }

  async prepareFrame(doc: Doc, t: number) {
    await Promise.all(doc.surfaces.map((s: Surface) => this.surfaces.get(s.id)?.visual.prepare(s, t)));
  }

  render() {
    const gl = this.gl;
    if (gl) {
      // Count draw calls over all passes of this frame, not just the last one.
      gl.info.autoReset = false;
      gl.info.reset();
    }
    if (this.postfx) this.postfx.render();
    else if (gl && this.scene && this.camera) gl.render(this.scene, this.camera);
    this.stats.renders++;
    if (gl) {
      this.stats.calls = gl.info.render.calls;
      this.stats.triangles = gl.info.render.triangles;
    }
  }
}

export const engine = new Engine();
