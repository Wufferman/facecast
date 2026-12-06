import * as THREE from 'three';
import { setGroupSource } from '../content/compositor';
import { legacyMaterials } from './legacyMaterials';
import type { Doc, ModelSource, PartMaterial, Scene, SceneObject, SceneSettings, Surface, SurfacePart, Vec3 } from '../types';
import { UNIT_MM } from '../types';
import type { TriangleGraph } from '../core/meshGraph';
import { evaluateCamera, trackOr, type CameraPose } from '../core/timeline';
import { cameraRoll, setCameraRoll } from './cameraRoll';
import { stageAt, stageKey } from '../core/stage';
import { ScreenOverlay, locateIn } from './screenOverlay';
import { captionSurface } from '../core/captions';
import { MediaRegistry } from '../content/media';
import { assetResolver, getAssetBlob } from '../state/assets';

/** Where the engine gets asset bytes (model files) and URLs (media). */
export interface AssetSource {
  blob(id: string): Blob | undefined;
  url(id: string): string | undefined;
}

const globalAssets: AssetSource = { blob: getAssetBlob, url: (id) => assetResolver.url(id) };
import { SurfaceVisual, autoResolution } from './surfaceVisual';
import { clipPoseKey } from './clipPose';

const mix32 = (a: number, b: number) => (Math.imul(a, 31) + b) | 0;
import { buildHighlightGeometry, buildSurfaceGeometry } from './overlay';
import { loadModel } from './loaders';
import { ObjectEntry, applyObjectTransform, disposeObject3D } from './sceneObject';
import { createSample } from './samples';
import { findHiddenMeshes } from './hiddenParts';
import { PressDriver } from './press';
import { PartMaterialDriver } from './partMaterials';
import { RigDriver, type RigHost } from './rigDriver';
import { SceneBlend, transitionInto } from './transition';
import type { Stage } from './stage';
import type { PostFX } from './postfx';
import { PROFILES, type QualityProfile } from './qualityProfiles';
import { ensureFonts, fontsReady } from '../content/fonts';
import { audioReader } from '../core/audio';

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
    for (const ch of p.object ?? '') h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    h = Math.imul(h ^ p.meshKey, 16777619);
    for (const t of p.triangles) h = Math.imul(h ^ t, 16777619);
    h = Math.imul(h ^ 0xffff, 16777619);
  }
  return `${parts.length}:${h >>> 0}`;
}

/** Reference to a mesh: object id (missing = main) and its traversal index within the object. */
export interface MeshRef {
  object?: string;
  meshKey: number;
}

/**
 * Imperative scene state shared by the React viewer, the exporters and tests.
 * Hierarchy: pivot (turntable) → object roots (transform, optionally parented to another
 * object) → normalizer (fit to unit radius, on the floor) → up (axis fix) → model.
 */
/** Screen Surfaces to draw: the project's, with burned-in captions on top. */
function withCaptions(doc: Doc): Surface[] {
  const c = captionSurface(doc);
  return c ? [...doc.surfaces, c] : doc.surfaces;
}

export class Engine {
  pivot = new THREE.Group();
  /** Loaded objects by id, in document order. */
  objects = new Map<string, ObjectEntry>();
  /** All meshes of all objects (for picking), with their references. */
  meshes: THREE.Mesh[] = [];
  meshRefs: Required<MeshRef>[] = [];
  /** Height of everything (for framing). */
  height = 1;
  media: MediaRegistry;
  /** Screen Surfaces (captions, titles) drawn over the frame; PostFX draws it last. */
  screen: ScreenOverlay;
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
  /** Bumped whenever the set of meshes changes so overlays and React re-sync. */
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
  /** Materials of the model's own parts (doc.materials). */
  readonly partMaterials = new PartMaterialDriver();
  /** Parts that move and stretch over time (doc.rigs). */
  readonly rigs = new RigDriver();

  /** Don't draw internal parts (no rendering, no shadow casting). */
  hideInternal = true;

  // ------------------------------------------------ compatibility accessors (main object)

  /** The main (first) object. */
  get main(): ObjectEntry | undefined {
    return this.objects.values().next().value;
  }
  get model(): THREE.Object3D | null {
    return this.main?.model ?? null;
  }
  get normalizer(): THREE.Group {
    return this.main?.normalizer ?? this.fallbackGroup;
  }
  private fallbackGroup = new THREE.Group();
  /** All animation clips; names are prefixed with the object name when several objects have clips. */
  get clips(): THREE.AnimationClip[] {
    return this.clipList().map((c) => c.clip);
  }
  get clipNames(): string[] {
    return this.clipList().map((c) => c.name);
  }
  private clipList(): { name: string; clip: THREE.AnimationClip; entry: ObjectEntry }[] {
    const withClips = [...this.objects.values()].filter((e) => e.clips.length);
    const prefix = withClips.length > 1;
    return withClips.flatMap((e) => e.clips.map((clip) => ({ name: prefix ? `${this.objectName(e.id)} / ${clip.name}` : clip.name, clip, entry: e })));
  }
  private objectNames = new Map<string, string>();
  objectName(id: string): string {
    return this.objectNames.get(id) ?? id;
  }
  /** Meshes hidden as internal parts, across all objects. */
  get hiddenMeshes(): Set<THREE.Mesh> {
    const out = new Set<THREE.Mesh>();
    for (const e of this.objects.values()) for (const m of e.hidden) out.add(m);
    return out;
  }

  /** Runs the internal-part detection once per loaded object (needs the renderer). */
  async refreshInternalParts() {
    if (!this.gl || !this.scene) return;
    let changed = false;
    for (const e of this.objects.values()) {
      if (e.internalChecked || !e.model) continue;
      e.internalChecked = true;
      for (const m of e.hidden) m.visible = true;
      const model = e.model;
      const hidden = e.meshes.length > 1 ? await findHiddenMeshes(this.gl, this.scene, model, e.meshes) : new Set<THREE.Mesh>();
      // The object may have been replaced or removed while the GPU was busy.
      if (this.objects.get(e.id) !== e || e.model !== model) continue;
      e.hidden = hidden;
      changed = true;
    }
    // Detection swaps materials while it draws: make sure part materials are back on.
    this.partMaterials.reassert();
    if (changed) {
      this.applyInternalVisibility();
      this.emit();
    }
  }

  /** Shows or hides the internal parts (exports show them so files stay complete). */
  setInternalHidden(hide: boolean) {
    this.hideInternal = hide;
    this.applyInternalVisibility();
  }

  private applyInternalVisibility() {
    for (const e of this.objects.values()) for (const m of e.hidden) m.visible = !this.hideInternal;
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
  /** Editor helpers (transform handles) that never appear in exports. */
  editorOnly = new Set<THREE.Object3D>();
  /** Called when a font of the project can't be used (damaged file, not a font). */
  onFontError: ((name: string) => void) | null = null;
  /** Edit view: frames skip the post-processing chain (see PostFX.renderDirect). */
  editMode = false;

  constructor(private assets: AssetSource = globalAssets) {
    this.partMaterials.beforeBuild = () => this.rigs.toRest();
    this.media = new MediaRegistry({ url: (id) => this.assets.url(id) });
    this.screen = new ScreenOverlay(this.media);
    this.media.onUpdate = () => {
      for (const e of this.surfaces.values()) e.visual.invalidate();
      this.invalidate();
    };
    this.pivot.name = 'facecast-pivot';
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  // ---------------------------------------------------------------- objects

  static sourceId(source: ModelSource | null): string {
    if (!source) return 'none';
    return source.kind === 'sample' ? `sample:${source.id}` : source.kind === 'group' ? 'group' : `file:${source.assetId}`;
  }

  private async loadObject(source: ModelSource): Promise<{ object: THREE.Object3D; clips: THREE.AnimationClip[] }> {
    if (source.kind === 'sample') return { object: createSample(source.id), clips: [] };
    if (source.kind === 'group') return { object: new THREE.Group(), clips: [] };
    const blob = this.assets.blob(source.assetId);
    if (!blob) throw new Error(`Model data missing for ${source.name}`);
    const loaded = await loadModel(await blob.arrayBuffer(), source.format);
    // Compile the new materials' shaders in the background (parallel compile where the GPU
    // driver supports it) so the first frame with the model doesn't freeze the page.
    if (this.gl && this.scene && this.camera) {
      try {
        await this.gl.compileAsync(loaded.object, this.camera, this.scene);
      } catch {
        // Not critical: shaders then compile on first render.
      }
    }
    return loaded;
  }

  /** Scene units per file unit for an object kept at its real size, or null (fit radius 1). */
  static fixedScale(doc: Doc, o: SceneObject): number | null {
    const mm = doc.scene.unitMm;
    return o.units && mm && mm > 0 ? UNIT_MM[o.units] / mm : null;
  }

  /**
   * Makes the loaded objects match the document: loads new files, drops removed objects,
   * re-parents, and applies up axes. Resolves once everything needed is loaded.
   */
  async syncObjects(doc: Doc): Promise<void> {
    const wanted = doc.objects ?? [];
    for (const o of wanted) this.objectNames.set(o.id, o.name);
    // Remove objects that are gone.
    for (const [id, e] of [...this.objects]) {
      if (!wanted.some((o) => o.id === id)) {
        e.dispose();
        this.objects.delete(id);
      }
    }
    const loads: Promise<void>[] = [];
    let structural = false;
    const ordered = new Map<string, ObjectEntry>();
    for (const o of wanted) {
      let e = this.objects.get(o.id);
      if (!e) {
        e = new ObjectEntry(o.id, o.name);
        structural = true;
      }
      ordered.set(o.id, e);
      e.root.name = `facecast-object_${o.name}`;
      const sid = Engine.sourceId(o.source);
      if (sid !== e.sourceId) {
        e.sourceId = sid;
        const entry = e;
        const token = ++entry.loadToken;
        loads.push(
          this.loadObject(o.source).then(({ object, clips }) => {
            if (token !== entry.loadToken || !this.objects.has(entry.id)) {
              disposeObject3D(object);
              return;
            }
            entry.fixedScale = Engine.fixedScale(doc, o);
            entry.setModel(object, clips, o.upAxis);
            this.onObjectLoaded(entry);
          }),
        );
      } else if (e.upAxis !== o.upAxis && e.model) {
        e.fixedScale = Engine.fixedScale(doc, o);
        e.setUpAxis(o.upAxis);
        structural = true;
      } else if (e.model && e.setFixedScale(Engine.fixedScale(doc, o))) structural = true;
    }
    this.objects = ordered;
    // Parenting: an object hangs under its parent's root (or the turntable pivot).
    for (const o of wanted) {
      const e = this.objects.get(o.id)!;
      const parent = (o.parent && o.parent !== o.id && this.objects.get(o.parent)?.root) || this.pivot;
      if (e.root.parent !== parent && !this.isAncestor(e.root, parent)) {
        parent.add(e.root);
        structural = true;
      }
    }
    if (structural) this.rebuildMeshIndex();
    this.applyObjectTransforms(doc, 0, true);
    await Promise.all(loads);
  }

  private isAncestor(node: THREE.Object3D, maybeChild: THREE.Object3D): boolean {
    for (let p: THREE.Object3D | null = maybeChild; p; p = p.parent) if (p === node) return true;
    return false;
  }

  private onObjectLoaded(e: ObjectEntry) {
    const big = e.meshes.filter((m) => {
      const g = m.geometry as THREE.BufferGeometry;
      const tris = (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
      return tris > 2000 && !(m as THREE.SkinnedMesh).isSkinnedMesh;
    });
    if (big.length) {
      void loadBvh().then(() => {
        for (const m of big) if (!m.geometry.boundsTree) m.geometry.computeBoundsTree();
      });
    }
    this.rebuildMeshIndex();
    // Detect internal parts once the first frame is out.
    setTimeout(() => void this.refreshInternalParts(), 200);
  }

  /** Rebuilds the flat mesh list and invalidates everything that depends on geometry. */
  private rebuildMeshIndex() {
    this.meshes = [];
    this.meshRefs = [];
    for (const e of this.objects.values()) {
      e.meshes.forEach((m, i) => {
        this.meshes.push(m);
        this.meshRefs.push({ object: e.id, meshKey: i });
      });
    }
    // Overlays were children of meshes that may be gone: rebuild them.
    for (const entry of this.surfaces.values()) this.disposeSurface(entry);
    this.surfaces.clear();
    this.clearHighlights();
    this.press.reset();
    this.rigs.reset();
    this.modelVersion++;
    this.shadowKey = '';
    this.updateBounds();
    this.invalidate();
    this.emit();
  }

  /** The object a part refers to (missing object = the main one). */
  entryOf(ref: MeshRef): ObjectEntry | undefined {
    return ref.object ? this.objects.get(ref.object) : this.main;
  }

  meshOf(ref: MeshRef): THREE.Mesh | undefined {
    return this.entryOf(ref)?.meshes[ref.meshKey];
  }

  /** Reference for a picked mesh, or null when it is not part of an object. */
  refOf(mesh: THREE.Object3D): Required<MeshRef> | null {
    const i = this.meshes.indexOf(mesh as THREE.Mesh);
    return i < 0 ? null : this.meshRefs[i];
  }

  graph(ref: MeshRef): TriangleGraph | null {
    return this.entryOf(ref)?.graph(ref.meshKey) ?? null;
  }

  /** Global index of a mesh (for older callers); -1 when not found. */
  meshKeyOf(object: THREE.Object3D): number {
    return this.meshes.indexOf(object as THREE.Mesh);
  }

  /** Bounding box of all visible objects with the turntable at rest. */
  sceneBox(): THREE.Box3 {
    const rot = this.pivot.rotation.y;
    this.pivot.rotation.y = 0;
    this.pivot.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const e of this.objects.values()) if (e.model && e.root.visible) box.union(new THREE.Box3().setFromObject(e.up, true));
    this.pivot.rotation.y = rot;
    this.pivot.updateMatrixWorld(true);
    return box;
  }

  private bounds = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), 1);

  private updateBounds() {
    const box = this.sceneBox();
    if (box.isEmpty()) {
      this.bounds.set(new THREE.Vector3(0, 0.5, 0), 1);
      this.height = 1;
    } else {
      box.getBoundingSphere(this.bounds);
      this.height = box.max.y - Math.min(0, box.min.y);
    }
    this.stage?.setBounds(this.bounds.center, this.bounds.radius);
  }

  /** Applies each object's transform (with keyframes) at time t; returns a change key. */
  private applyObjectTransforms(doc: Doc, t: number, force = false): string {
    let key = '';
    for (const o of doc.objects ?? []) {
      const e = this.objects.get(o.id);
      if (!e) continue;
      key += applyObjectTransform(e.root, o, t) + ';';
    }
    if (force) this.pivot.updateMatrixWorld(true);
    return key;
  }

  // ---------------------------------------------------------------- camera

  defaultPose(fov = 35): CameraPose {
    const c = this.bounds.center;
    const r = Math.max(0.2, this.bounds.radius);
    const target: [number, number, number] = [c.x, c.y, c.z];
    // Fit the unit sphere in both directions: narrow portrait viewports need more distance.
    const aspect = this.camera?.aspect ?? 1;
    const vHalf = ((fov / 2) * Math.PI) / 180;
    const hHalf = Math.atan(Math.tan(vHalf) * Math.min(1, aspect));
    const dist = (1.12 * r) / Math.sin(Math.min(vHalf, hHalf));
    const dir = new THREE.Vector3(0.4, 0.42, 1).normalize().multiplyScalar(dist);
    return { position: [c.x + dir.x, c.y + dir.y, c.z + dir.z], target, fov };
  }

  /**
   * Reframing for exports of another shape: when set, frames narrower than this aspect widen
   * the view so they still show everything a frame of this aspect shows across.
   */
  fitAspect: number | null = null;
  /** The pose's own fov, before reframing widens it. */
  private poseFov: number | null = null;

  applyPose(pose: CameraPose) {
    const cam = this.camera;
    if (!cam) return;
    cam.position.set(...pose.position);
    let fov = pose.fov;
    this.poseFov = pose.fov;
    if (this.fitAspect && cam.aspect < this.fitAspect) fov = (2 * Math.atan((Math.tan((fov * Math.PI) / 360) * this.fitAspect) / cam.aspect) * 180) / Math.PI;
    if (Math.abs(cam.fov - fov) > 1e-4) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    if (this.controls) {
      this.controls.target.set(...pose.target);
      this.controls.update();
    } else cam.lookAt(...pose.target);
    setCameraRoll(cam, pose.roll);
    this.postfx?.setFocus(pose.focus);
  }

  frame() {
    this.updateBounds();
    this.applyPose(this.defaultPose(this.camera?.fov ?? 35));
  }

  currentPose(): CameraPose {
    const cam = this.camera!;
    const target = this.controls?.target ?? this.bounds.center.clone();
    const roll = cameraRoll(cam);
    return { position: cam.position.toArray() as CameraPose['position'], target: target.toArray() as CameraPose['target'], fov: this.fitAspect && this.poseFov !== null ? this.poseFov : cam.fov, ...(roll ? { roll } : {}) };
  }

  // ---------------------------------------------------------------- surfaces

  private disposeSurface(entry: SurfaceEntry) {
    for (const o of entry.overlays) {
      o.parent?.remove(o);
      o.geometry.dispose();
    }
    entry.visual.dispose();
  }

  /** Puts the project's part materials on the meshes (cheap when nothing changed). */
  syncMaterials(doc: Doc) {
    // Old projects' look changes on objects act as part materials (until the editor converts them).
    const legacy = legacyMaterials(doc, this);
    const list = legacy.length ? this.withLegacy(legacy, doc.materials) : doc.materials;
    if (this.partMaterials.sync(list, this.modelVersion, (p) => this.meshOf(p), () => this.meshes)) this.invalidate();
  }

  private legacyList: { legacy: PartMaterial[]; own: PartMaterial[] | undefined; list: PartMaterial[] } | null = null;
  /** One list object while nothing changed (the driver compares by identity). */
  private withLegacy(legacy: PartMaterial[], own: PartMaterial[] | undefined): PartMaterial[] {
    const l = this.legacyList;
    if (l && l.legacy === legacy && l.own === own) return l.list;
    this.legacyList = { legacy, own, list: [...legacy, ...(own ?? [])] };
    return this.legacyList.list;
  }

  /** Takes the project's rigs (cheap when nothing changed). */
  syncRigs(doc: Doc) {
    let roots: Map<THREE.Mesh, THREE.Object3D> | null = null;
    const host: RigHost = {
      meshesOf: (r) => r.parts.map((p) => this.meshOf(p)).filter((m): m is THREE.Mesh => !!m),
      objectMeshes: (r) => (r.object ? this.objects.get(r.object) : this.main)?.meshes ?? [],
      basePosition: (mesh) => this.press.baseOf(mesh),
      rootOf: (mesh) => {
        if (!roots) {
          roots = new Map();
          for (const e of this.objects.values()) for (const m of e.meshes) roots.set(m, e.root);
        }
        return roots.get(mesh) ?? null;
      },
    };
    if (this.rigs.sync(doc.rigs, this.modelVersion, host)) {
      this.shadowKey = '';
      this.invalidate();
    }
  }

  syncSurfaces(doc: Doc) {
    this.invalidate();
    this.groupDoc(doc);
    this.syncRigs(doc);
    this.syncMaterials(doc);
    const reader = audioReader(doc);
    if (reader !== this.media.audio) {
      this.media.audio = reader;
      for (const e of this.surfaces.values()) e.visual.invalidate();
    }
    ensureFonts(
      doc.assets,
      (id) => this.assets.url(id),
      () => {
        for (const e of this.surfaces.values()) e.visual.invalidate();
        this.invalidate();
      },
      (name) => this.onFontError?.(name),
    );
    const seen = new Set<string>();
    const layerIds = new Set<string>();
    for (const s of doc.surfaces) {
      seen.add(s.id);
      for (const l of s.layers) layerIds.add(l.id);
      // Screen Surfaces have no faces: the overlay draws them. States are only played elsewhere.
      if (s.screen || s.state) {
        seen.delete(s.id);
        continue;
      }
      let entry = this.surfaces.get(s.id);
      if (!entry) {
        entry = { visual: new SurfaceVisual(this.media), geomKey: '', overlays: [], cull: [], lodRes: 0 };
        this.surfaces.set(s.id, entry);
      }
      const key = `${this.modelVersion}|${partsKey(s.parts)}|${JSON.stringify(s.uv)}`;
      if (key !== entry.geomKey) {
        entry.geomKey = key;
        // Overlays are built from the meshes at rest; the rig pose comes back on the next frame.
        this.rigs.toRest();
        for (const o of entry.overlays) {
          o.parent?.remove(o);
          o.geometry.dispose();
        }
        entry.overlays = [];
        if (this.model) {
          // Parts may span several objects: resolve each to its mesh, index them locally.
          const partMeshes: THREE.Mesh[] = [];
          const localParts = s.parts.flatMap((p) => {
            const m = this.meshOf(p);
            if (!m) return [];
            partMeshes.push(m);
            return [{ meshKey: partMeshes.length - 1, triangles: p.triangles }];
          });
          const { parts, aspect } = buildSurfaceGeometry(localParts, partMeshes, this.pivot, s.uv, 1);
          entry.visual.setAspect(aspect);
          entry.visual.autoRes = autoResolution(parts.map((p) => ({ geometry: p.geometry, mesh: partMeshes[p.meshKey] })));
          entry.cull = parts.map((p) => cullInfo(p.geometry));
          entry.lodRes = 0;
          for (const p of parts) {
            const mesh = new THREE.Mesh(p.geometry, entry.visual.material);
            mesh.name = `facecast-surface_${s.name}`;
            mesh.userData.facecastOverlay = true;
            mesh.userData.surfaceId = s.id;
            mesh.raycast = () => undefined;
            mesh.renderOrder = 2;
            partMeshes[p.meshKey].add(mesh);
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
    this.stackSurfaces(doc);
    this.media.retain(layerIds);
  }

  /**
   * Surfaces on the same mesh (a colour over the whole shell, a logo on its top) stack in
   * list order: a later Surface draws over an earlier one, by depth offset and draw order, so
   * the result doesn't depend on the camera or on which is transparent.
   */
  private stackSurfaces(doc: Doc) {
    const placed: { meshes: Set<THREE.Mesh>; level: number }[] = [];
    for (const s of doc.surfaces) {
      const entry = this.surfaces.get(s.id);
      if (!entry || s.screen || s.state) continue;
      const meshes = new Set(s.parts.map((p) => this.meshOf(p)).filter((m): m is THREE.Mesh => !!m));
      let level = 0;
      for (const o of placed) if ([...meshes].some((m) => o.meshes.has(m))) level = Math.max(level, o.level + 1);
      placed.push({ meshes, level });
      const m = entry.visual.material;
      m.polygonOffsetFactor = -2 - level;
      m.polygonOffsetUnits = -2 - 4 * level;
      // Highlights draw at 3: stay below them.
      for (const o of entry.overlays) o.renderOrder = 2 + Math.min(level, 90) / 100;
    }
  }

  /** Where an object or Surface (by name) is in the frame now, % from left and top. */
  locate(doc: Doc, name: string | undefined, camera: THREE.Camera | null = this.camera, anchor?: Vec3, occlude?: boolean): [number, number] | null {
    if (!camera) return null;
    return locateIn(
      {
        root: (key) => {
          const o = doc.objects.find((x) => x.name.toLowerCase() === key);
          return o && this.objects.get(o.id)?.root;
        },
        surface: (key) => {
          const s = doc.surfaces.find((x) => x.name.toLowerCase() === key);
          return s ? this.surfaceOverlays(s.id) : [];
        },
        occluders: () => this.meshes.filter((m) => !this.hiddenMeshes.has(m)),
      },
      camera,
      name,
      anchor,
      occlude,
    );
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
    if (parts.length) this.rigs.toRest();
    for (const p of parts) {
      const mesh = this.meshOf(p);
      if (!mesh || !p.triangles.length) continue;
      const h = new THREE.Mesh(buildHighlightGeometry(mesh, p.triangles, 1), this.highlightMat);
      h.userData.facecastOverlay = true;
      h.raycast = () => undefined;
      h.renderOrder = 3;
      mesh.add(h);
      this.highlights.push(h);
    }
  }

  /**
   * A small full-quality still of the current view for project posters: no editor helpers,
   * no selection highlight. Resolves to null when nothing can be captured.
   */
  async capturePoster(maxWidth = 640): Promise<Blob | null> {
    const gl = this.gl;
    if (!gl || !this.meshes.length) return null;
    const wasExporting = this.exporting;
    const shown = this.highlights.filter((h) => h.visible);
    this.exporting = true;
    for (const h of shown) h.visible = false;
    try {
      this.render();
      const src = gl.domElement;
      const k = Math.min(1, maxWidth / Math.max(1, src.width));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(src.width * k));
      c.height = Math.max(1, Math.round(src.height * k));
      c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
      return await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/webp', 0.8));
    } catch {
      return null;
    } finally {
      this.exporting = wasExporting;
      for (const h of shown) h.visible = true;
      this.invalidate();
    }
  }

  private flashes: {
    objs: THREE.Object3D[];
    mat: THREE.Material & { opacity: number };
    start: number;
    boxes: THREE.BoxHelper[];
  }[] = [];
  private flashing = false;

  /**
   * Briefly glows what was just changed (by a connected agent): surfaces get a tinted overlay,
   * objects a box outline; both fade out. Editor-only, never in exports.
   */
  flash(targets: { surfaceIds?: string[]; objectIds?: string[] }, color = '#a970ff') {
    const objs: THREE.Object3D[] = [];
    const boxes: THREE.BoxHelper[] = [];
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    for (const id of targets.surfaceIds ?? []) {
      for (const o of this.surfaceOverlays(id)) {
        if (!o.parent) continue;
        const m = new THREE.Mesh(o.geometry, mat);
        m.position.copy(o.position);
        m.quaternion.copy(o.quaternion);
        m.scale.copy(o.scale);
        m.renderOrder = 4;
        m.raycast = () => undefined;
        m.userData.facecastOverlay = true;
        o.parent.add(m);
        objs.push(m);
      }
    }
    for (const id of targets.objectIds ?? []) {
      const root = this.objects.get(id)?.root;
      if (!root || !this.scene) continue;
      const box = new THREE.BoxHelper(root, color);
      (box.material as THREE.LineBasicMaterial).transparent = true;
      box.raycast = () => undefined;
      this.scene.add(box);
      boxes.push(box);
      objs.push(box);
    }
    if (!objs.length) {
      mat.dispose();
      return;
    }
    for (const o of objs) this.editorOnly.add(o);
    this.flashes.push({ objs, mat, start: performance.now(), boxes });
    if (!this.flashing) {
      this.flashing = true;
      requestAnimationFrame(() => this.tickFlashes());
    }
  }

  private tickFlashes() {
    const now = performance.now();
    const DURATION = 1400;
    this.flashes = this.flashes.filter((f) => {
      const x = (now - f.start) / DURATION;
      if (x >= 1) {
        for (const o of f.objs) {
          o.parent?.remove(o);
          this.editorOnly.delete(o);
        }
        for (const b of f.boxes) {
          b.geometry.dispose();
          (b.material as THREE.Material).dispose();
        }
        f.mat.dispose();
        return false;
      }
      // Quick rise, then a slow fade.
      const k = x < 0.15 ? x / 0.15 : 1 - (x - 0.15) / 0.85;
      f.mat.opacity = 0.5 * k;
      for (const b of f.boxes) {
        b.update();
        (b.material as THREE.LineBasicMaterial).opacity = k;
      }
      return true;
    });
    this.invalidate();
    if (this.flashes.length) requestAnimationFrame(() => this.tickFlashes());
    else this.flashing = false;
  }

  setHighlightVisible(v: boolean) {
    this.invalidate();
    for (const h of this.highlights) h.visible = v;
  }

  // ---------------------------------------------------------------- time

  /** The stage as last applied (with any page overrides); keyframes animate it in applyTime. */
  private sceneBase: SceneSettings | null = null;
  private stageLive = '';
  /** The stage values on screen (for scene transitions to blend from). */
  stageShown: SceneSettings | null = null;

  applyScene(s: SceneSettings) {
    this.sceneBase = s;
    this.stageShown = s;
    this.stageLive = '';
    this.stage?.apply(s);
    this.postfx?.apply(s);
    this.shadowKey = '';
    this.invalidate();
  }

  /** Keyframed stage values (exposure, light, background, bloom) at time t; nothing when unchanged. */
  private applyStage(doc: Doc, t: number, w: number | null) {
    const base = this.sceneBase ?? doc.scene;
    const tracks = doc.scene.tracks;
    let at = tracks && Object.keys(tracks).length ? stageAt({ ...base, tracks }, t) : base;
    if (this.blend && w !== null) at = this.blend.blendStage(at, w);
    this.stageShown = at;
    const key = stageKey(at);
    if (key === this.stageLive) return;
    this.stageLive = key;
    this.stage?.apply(at);
    this.postfx?.applyLive(at);
  }

  /** Applies a preview quality profile to the renderer pipeline. */
  setProfile(p: QualityProfile) {
    this.profile = p;
    this.dprCap = p.maxDpr;
    if (!this.exporting) {
      this.postfx?.setQuality(p.msaa, p.bloomScale);
      this.stage?.setShadowMapSize(p.shadowMapSize);
      if (this.gl) this.gl.transmissionResolutionScale = p.transmissionScale;
    }
    for (const e of this.surfaces.values()) e.visual.invalidate();
    this.invalidate();
  }

  /** Full quality for offline rendering; restores the preview profile afterwards. */
  setExportQuality(on: boolean) {
    const p = on ? PROFILES.high : this.profile;
    this.postfx?.setQuality(p.msaa, p.bloomScale);
    if (this.gl) this.gl.transmissionResolutionScale = p.transmissionScale;
    this.stage?.setShadowMapSize(p.shadowMapSize);
    this.shadowKey = '';
    this.invalidate();
  }

  /** Puts every animated thing at time t. Deterministic apart from live video playback. */
  /**
   * World-space bounding sphere of an object (or of everything) at timeline time t. Moves
   * objects to that time temporarily — call restoreTime() afterwards.
   */
  boundsAt(doc: Doc, objectId: string | null, t: number): { center: [number, number, number]; radius: number } {
    const tt = doc.animation.turntable;
    this.pivot.rotation.y = tt.enabled ? (Math.PI * 2 * tt.revolutions * t) / Math.max(0.01, doc.timeline.duration) : 0;
    this.applyObjectTransforms(doc, t);
    this.pivot.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const entry = objectId ? this.objects.get(objectId) : undefined;
    if (entry?.model) box.setFromObject(entry.model);
    else for (const e of this.objects.values()) if (e.model) box.expandByObject(e.model);
    if (box.isEmpty()) return { center: [0, 0.5, 0], radius: 1 };
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    return { center: sphere.center.toArray() as [number, number, number], radius: sphere.radius };
  }

  private blend: SceneBlend | null = null;

  /**
   * A scene was activated: blend from what is on screen now into it (call before its first
   * frame is applied). Scenes without a transition cut.
   */
  beginSceneTransition(scene: Scene | null | undefined, followCamera: boolean) {
    this.cancelSceneTransition();
    const spec = transitionInto(scene);
    if (!spec || !scene) return;
    this.blend = new SceneBlend(Math.max(0, scene.start), spec, {
      roots: [...this.objects.values()].map((e) => e.root),
      pivot: this.pivot,
      camera: followCamera && this.camera ? this.currentPose() : null,
      visuals: [...this.surfaces.values()].map((e) => e.visual),
      stage: this.stageShown,
    });
  }

  cancelSceneTransition() {
    this.blend?.end();
    this.blend = null;
  }

  get transitioning() {
    return !!this.blend;
  }

  /** Group layers find their contents in this document. */
  private groupDoc(doc: Doc) {
    if (this.groupsOf === doc.surfaces) return;
    this.groupsOf = doc.surfaces;
    const byId = new Map(doc.surfaces.map((s) => [s.id, s]));
    setGroupSource((id) => byId.get(id));
  }
  private groupsOf: Surface[] | null = null;

  applyTime(doc: Doc, t: number, opts: { playing: boolean; followCamera: boolean; full?: boolean }) {
    this.groupDoc(doc);
    const { duration } = doc.timeline;
    const blend = this.blend;
    const w = blend?.weight(t) ?? null;
    if (blend && w === null) this.cancelSceneTransition();
    const full = opts.full || this.exporting;
    const tt = doc.animation.turntable;
    this.pivot.rotation.y = tt.enabled ? (Math.PI * 2 * tt.revolutions * t) / Math.max(0.01, duration) : 0;
    // Objects move relative to each other (keyframed transforms, parenting).
    this.applyStage(doc, t, w);
    let objectKey = this.applyObjectTransforms(doc, t);
    if (blend && w !== null) {
      blend.applyObjects(w);
      objectKey += `|blend ${w}`;
    }
    // glTF animation: the selected clip plays on the object it belongs to.
    const selected = this.clipList().find((c) => c.name === doc.animation.clip);
    let clipPose = 0;
    for (const e of this.objects.values()) {
      if (!e.mixer) continue;
      // Only touch a mixer when its clip or time actually changes.
      const clip = selected?.entry === e ? selected.clip : undefined;
      const clipTime = clip ? (t * doc.animation.clipSpeed) % Math.max(0.001, clip.duration) : NaN;
      if ((clip?.name ?? null) !== e.lastClip) {
        e.mixer.stopAllAction();
        if (clip) e.mixer.clipAction(clip).play();
        e.lastClip = clip?.name ?? null;
        e.lastClipTime = NaN;
      }
      if (clip && clipTime !== e.lastClipTime) {
        e.mixer.setTime(clipTime);
        e.lastClipTime = clipTime;
      }
      // setTime has posed the nodes: key the shadow on that pose, not on the time, so a clip
      // that holds still (a lid that stays open) doesn't redraw the shadow every frame.
      if (clip && e.model) clipPose = mix32(clipPose, clipPoseKey(e.model, clip));
    }
    // Keyframed part materials (nothing to do for static ones).
    if (this.partMaterials.animated) this.partMaterials.applyTime(t);
    // Physical button presses move parts of the model.
    this.press.apply(
      doc.surfaces.filter((s) => s.tracks.press?.length).map((s) => ({ surface: s, overlays: this.surfaceOverlays(s.id) })),
      t,
    );
    // Moving and stretching parts (after presses: a pressed part can also be rigged).
    const rigKey = this.rigs.active ? this.rigs.apply(t, !opts.playing) : '';
    // The shadow map only needs re-rendering when the model moves.
    const shadowKey = `${this.pivot.rotation.y}|${clipPose}|${this.modelVersion}|${this.press.key}|${objectKey}|${rigKey}`;
    if (shadowKey !== this.shadowKey && this.gl) {
      this.shadowKey = shadowKey;
      this.gl.shadowMap.needsUpdate = true;
    }
    // Camera first: visibility below depends on where it ends up.
    if (opts.followCamera) {
      const pose = evaluateCamera(doc.cameraKeys, doc.shots, t);
      if (pose) this.applyPose(blend && w !== null ? blend.blendPose(pose, w) : pose);
    }
    if (blend && w !== null) blend.setFade(w);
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
        // Up to 1 a Surface shows exact colours and does not bloom (see PostFX glowMask).
        if (!glowVisible && trackOr(s.tracks, 'emissive', t, s.material.emissive) > 1) glowVisible = true;
      } else glowVisible = true;
      visibleCount++;
      if (visual.update(s, surfaceT, duration, opts.playing, full)) this.stats.uploads++;
    }
    if (this.gl && this.camera) {
      const size = this.gl.getDrawingBufferSize(this.tmpV2);
      this.screen.update(withCaptions(doc), surfaceT, duration, opts.playing, size.x, size.y, (name, anchor, occlude) => this.locate(doc, name, this.camera, anchor, occlude));
    }
    this.stats.visibleSurfaces = visibleCount;
    this.stats.totalSurfaces = doc.surfaces.length;
    // Bloom only matters when something glowing is in view.
    this.postfx?.setBloomActive(glowVisible || full);
  }

  async prepareFrame(doc: Doc, t: number) {
    this.groupDoc(doc);
    await fontsReady();
    await Promise.all([...doc.surfaces.map((s: Surface) => this.surfaces.get(s.id)?.visual.prepare(s, t)), this.screen.prepare(withCaptions(doc), t)]);
  }

  render() {
    const gl = this.gl;
    if (gl) {
      // Count draw calls over all passes of this frame, not just the last one.
      gl.info.autoReset = false;
      gl.info.reset();
    }
    // Something put the rigged parts at rest since the last applyTime: pose them again.
    if (this.rigs.dirty && this.rigs.active) {
      this.rigs.reapply(false);
      if (gl) gl.shadowMap.needsUpdate = true;
    }
    const hidden: THREE.Object3D[] = [];
    if (this.exporting) for (const o of this.editorOnly) if (o.visible) hidden.push(o);
    for (const o of hidden) o.visible = false;
    // Edit view: draw straight to the screen. Exports always take the full pipeline.
    if (this.postfx && this.editMode && !this.exporting) this.postfx.renderDirect();
    else if (this.postfx) {
      this.postfx.orbitTarget = this.controls?.target ?? null;
      this.postfx.render();
    }
    else if (gl && this.scene && this.camera) gl.render(this.scene, this.camera);
    for (const o of hidden) o.visible = true;
    this.stats.renders++;
    if (gl) {
      this.stats.calls = gl.info.render.calls;
      this.stats.triangles = gl.info.render.triangles;
    }
  }
}

export const engine = new Engine();
