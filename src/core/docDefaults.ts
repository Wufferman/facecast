import type { AnimationSettings, Doc, Layer, ModelSource, SceneObject, SceneSettings, Soundtrack, Surface, SurfaceMaterial, TimelineSettings } from '../types';
import { DEFAULT_UV } from './uv';
import { fillPartMaterial } from './materials';
import { fillRig } from './rigs';

export const DEFAULT_SCENE: SceneSettings = {
  background: 'gradient',
  color: '#3a4150',
  color2: '#0d0f14',
  envIntensity: 1,
  hdri: null,
  exposure: 1,
  toneMapping: 'aces',
  shadow: true,
  upAxis: 'y',
  bloom: { enabled: true, strength: 0.9, radius: 0.55, threshold: 1.1 },
};

export const DEFAULT_TIMELINE: TimelineSettings = { duration: 6, fps: 30, loop: true };

export const DEFAULT_ANIMATION: AnimationSettings = {
  turntable: { enabled: false, revolutions: 1 },
  clip: null,
  clipSpeed: 1,
};

export const DEFAULT_MATERIAL: SurfaceMaterial = {
  baseColor: '#050608',
  baseOpacity: 1,
  emissive: 1.6,
  glass: true,
  roughness: 0.35,
  look: 'none',
  pixelDensity: 160,
};

export function emptyDoc(): Doc {
  return {
    version: 1,
    name: 'Untitled',
    model: null,
    objects: [],
    surfaces: [],
    materials: [],
    rigs: [],
    timeline: { ...DEFAULT_TIMELINE },
    shots: [],
    cameraKeys: [],
    scenes: [],
    animation: structuredClone(DEFAULT_ANIMATION),
    scene: structuredClone(DEFAULT_SCENE),
    assets: [],
    audio: null,
  };
}

function fillSoundtrack(a: Partial<Soundtrack>): Soundtrack {
  return {
    assetId: a.assetId ?? null,
    name: a.name ?? 'Audio',
    duration: a.duration ?? 0,
    offset: a.offset ?? 0,
    volume: a.volume ?? 1,
    delivery: a.delivery === 'link' || a.delivery === 'none' ? a.delivery : 'embed',
    url: a.url ?? '',
    envelope: a.envelope ?? null,
  };
}

function fillLayer(l: Partial<Layer>): Layer {
  return {
    id: l.id ?? 'layer',
    name: l.name ?? 'Layer',
    kind: l.kind ?? 'solid',
    visible: l.visible ?? true,
    opacity: l.opacity ?? 1,
    blend: l.blend ?? 'normal',
    fit: l.fit ?? 'fill',
    assetId: l.assetId,
    params: l.params ?? {},
    tracks: l.tracks ?? {},
    span: l.span ?? null,
    motion: l.motion ?? [],
    ...(l.matte === 'alpha' || l.matte === 'invert' ? { matte: l.matte } : {}),
    ...(l.audio?.length ? { audio: l.audio } : {}),
    ...(l.follow ? { follow: l.follow, ...(l.followOffset ? { followOffset: l.followOffset } : {}) } : {}),
    ...(l.anchor ? { anchor: l.anchor } : {}),
    ...(l.occlude ? { occlude: true } : {}),
    ...(l.aspects?.length ? { aspects: l.aspects } : {}),
  };
}

function fillSurface(s: Partial<Surface>): Surface {
  return {
    id: s.id ?? 'surface',
    name: s.name ?? 'Surface',
    visible: s.visible ?? true,
    parts: s.parts ?? [],
    uv: { ...DEFAULT_UV, ...(s.uv ?? {}) },
    material: { ...DEFAULT_MATERIAL, ...(s.material ?? {}) },
    resolution: s.resolution ?? 1024,
    layers: (s.layers ?? []).map(fillLayer),
    tracks: s.tracks ?? {},
    ...(s.pressDepth !== undefined ? { pressDepth: s.pressDepth } : {}),
    ...(s.screen ? { screen: true } : {}),
  };
}

export const MAIN_OBJECT = 'main';

export function makeObject(source: ModelSource, init: Partial<SceneObject> = {}): SceneObject {
  return {
    id: init.id ?? MAIN_OBJECT,
    name: init.name ?? (source.kind === 'sample' ? source.id[0].toUpperCase() + source.id.slice(1) : source.name.replace(/\.[^.]+$/, '')),
    source,
    position: init.position ?? [0, 0, 0],
    rotation: init.rotation ?? [0, 0, 0],
    scale: init.scale ?? 1,
    parent: init.parent ?? null,
    visible: init.visible ?? true,
    upAxis: init.upAxis ?? 'y',
    tracks: init.tracks ?? {},
    ...(init.ground ? { ground: true } : {}),
    // Old projects' look changes: kept until the editor turns them into part materials.
    ...(init.materials && Object.keys(init.materials).length ? { materials: init.materials } : {}),
    ...(init.spin ? { spin: init.spin } : {}),
    ...(init.units ? { units: init.units } : {}),
  };
}

/** Sets the main object (single-model helper), keeping `model` in sync. */
export function setMainSource(doc: Doc, source: ModelSource | null, upAxis: 'y' | 'z' = 'y') {
  doc.model = source;
  doc.objects = source ? [makeObject(source, { upAxis })] : [];
}

/** Fills defaults for fields that older or hand-written documents may lack. */
export function migrateDoc(input: Partial<Doc>): Doc {
  const base = emptyDoc();
  // Older projects had a single `model` (and the up axis in scene settings).
  const objects: SceneObject[] = (input.objects?.length
    ? input.objects.map((o) => makeObject(o.source, o))
    : input.model
      ? [makeObject(input.model, { upAxis: input.scene?.upAxis ?? 'y' })]
      : []);
  return {
    ...base,
    ...input,
    version: 1,
    objects,
    model: objects[0]?.source ?? null,
    surfaces: (input.surfaces ?? []).map(fillSurface),
    materials: (input.materials ?? []).map(fillPartMaterial),
    rigs: (input.rigs ?? []).map(fillRig),
    timeline: { ...base.timeline, ...(input.timeline ?? {}) },
    animation: {
      ...base.animation,
      ...(input.animation ?? {}),
      turntable: { ...base.animation.turntable, ...(input.animation?.turntable ?? {}) },
    },
    scene: {
      ...base.scene,
      ...(input.scene ?? {}),
      bloom: { ...base.scene.bloom, ...(input.scene?.bloom ?? {}) },
    },
    shots: input.shots ?? [],
    cameraKeys: input.cameraKeys ?? [],
    scenes: input.scenes ?? [],
    assets: input.assets ?? [],
    audio: input.audio ? fillSoundtrack(input.audio) : null,
  };
}
