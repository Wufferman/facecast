/**
 * "facecast-setup": a compact, AI-friendly JSON description of a project's
 * Surfaces, layers, clips, keyframes, scenes, camera and look — everything
 * except geometry and binary assets. Used to hand the setup to an AI agent and
 * apply its answer back.
 */
import type {
  AudioBand,
  AudioLink,
  BlendMode,
  Doc,
  EaseName,
  FitMode,
  Keyframe,
  KeyValue,
  Layer,
  LayerKind,
  MaterialPart,
  PartMaterial,
  Rig,
  RigMotion,
  RigMotionType,
  Axis,
  Vec3,
  Motion,
  MotionType,
  LayerSpan,
  Projection,
  Scene,
  ScreenLook,
  Surface,
  SurfacePart,
  Tracks,
  UVSettings,
} from '../types';
import { GENERATORS, GENERATOR_LIST, defaultParams, isGenerator } from '../content/generators';
import type { ParamDef } from '../content/types';
import { isAnimatable } from '../content/types';
import { DEFAULT_MATERIAL } from './docDefaults';
import { DEFAULT_UV } from './uv';
import { EASES } from './easing';
import { cssToHex } from './color';
import { didYouMean } from './suggest';
import { uid } from './ids';
import { MOTION_INFO, MOTION_TYPES } from '../content/motion';
import { fontAssetOf, fontFamilyValue, isFontAsset } from '../content/fonts';
import { FONT_OPTIONS } from '../content/typography';
import { AXES, RIG_MOTIONS, RIG_MOTION_TYPES, axisIndex } from './rigs';
import { DEFAULT_PART_MATERIAL, MATERIAL_PRESETS, presetById, type MaterialValues } from './materials';

export const SETUP_FORMAT = 'facecast-setup';

export type Facing = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

/** Where a Surface sits on the model. */
export type SetupTarget =
  | 'existing'
  | {
      /** Mesh name (see the model description). */
      mesh: string;
      /** Object name, when several objects have a mesh with this name. */
      object?: string;
      /** Only faces pointing this way (default: the whole mesh). */
      facing?: Facing | [number, number, number];
      /** Degrees of tolerance for `facing` (default 25). */
      tolerance?: number;
    };

export interface SetupKey {
  t: number;
  v: KeyValue;
  ease?: EaseName;
}

export interface SetupLayer {
  name: string;
  kind: LayerKind;
  visible?: boolean;
  opacity?: number;
  blend?: BlendMode;
  fit?: FitMode;
  /** Track matte: the layer directly below (previous in the array) shapes this one and is not drawn itself. */
  matte?: 'alpha' | 'invert' | null;
  /** Media layers only: the name of an asset already in the project. */
  asset?: string;
  params?: Record<string, KeyValue>;
  /** When the layer is active; omit or null for the whole timeline. */
  span?: Partial<LayerSpan> | null;
  /** Track name → keys. Tracks: visible, opacity, p.<param>. */
  keyframes?: Record<string, SetupKey[]>;
  /** Motion presets (entrance/exit/loop), combined. */
  motion?: Motion[];
  /** Reactions to the soundtrack. */
  audio?: AudioLink[];
}

export interface SetupSurface {
  name: string;
  target?: SetupTarget;
  visible?: boolean;
  resolution?: number;
  material?: Partial<Surface['material']>;
  uv?: Partial<Omit<UVSettings, 'offset'>> & { offset?: [number, number] };
  layers: SetupLayer[];
  /** Surface tracks: emissive, press (0 = up, 1 = pressed in). */
  keyframes?: Record<string, SetupKey[]>;
  /** Physical press travel in % of the model size (default 1.2). */
  pressDepth?: number;
}

export interface SetupScene {
  name: string;
  start: number;
  end: number;
  loop?: boolean;
  /** Name of the scene that follows when this one ends (when loop is false). */
  next?: string | null;
  /** Blend into the scene when it is activated: seconds (0 = cut) and easing. */
  transition?: { duration: number; ease?: EaseName };
}

export interface SetupObject {
  /** Name of an existing object (files can't be added from a setup). */
  name: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number;
  visible?: boolean;
  /** Name of the object to attach to (moves with it), or null. */
  parent?: string | null;
  /** Tracks: px, py, pz, rx, ry, rz (degrees), scale, visible. */
  keyframes?: Record<string, SetupKey[]>;
}

/**
 * Which parts a material covers: "existing" (what it covers now), a mesh name, a mesh target
 * (with `facing`, only those faces), or every part whose colour in the 3D file is `color`.
 */
export type MaterialTarget =
  | 'existing'
  | string
  | Exclude<SetupTarget, 'existing'>
  | { color: string; object?: string };

export interface SetupMaterial {
  name: string;
  /** A library finish (see the reference); fields given here override it. */
  preset?: string;
  parts?: MaterialTarget[] | 'existing';
  color?: string;
  metalness?: number;
  roughness?: number;
  clearcoat?: number;
  transmission?: number;
  opacity?: number;
  /** Tracks: color, metalness, roughness, opacity. */
  keyframes?: Record<string, SetupKey[]>;
}

/** Parts that move or stretch over time (see Rig). */
export interface SetupRig {
  name: string;
  kind?: 'move' | 'stretch';
  /** Mesh names, mesh targets (with `facing`: only those faces, to measure a stretch zone) or "existing". */
  parts?: MaterialTarget[] | 'existing';
  /** stretch: the object to stretch (default: the object of the parts). */
  object?: string;
  axis?: Axis;
  /** move: the point it turns and scales around: "center", "start", "end" (of the parts along the axis) or [x, y, z]. */
  pivot?: 'center' | 'start' | 'end' | Vec3;
  /** stretch: the stretching section along the axis (default: the parts' extent). */
  zone?: [number, number];
  anchor?: Rig['anchor'];
  offset?: Vec3;
  rotation?: Vec3;
  stretch?: number;
  motion?: Partial<RigMotion>[];
  /** Tracks: px, py, pz, rx, ry, rz, stretch. */
  keyframes?: Record<string, SetupKey[]>;
}

export interface SetupCamera {
  shots?: { name: string; position: [number, number, number]; target: [number, number, number]; fov?: number }[];
  keys?: { t: number; shot: string; ease?: EaseName }[];
}

export interface Setup {
  format: typeof SETUP_FORMAT;
  version: 1;
  name?: string;
  timeline?: Partial<Doc['timeline']>;
  scene?: Partial<Omit<Doc['scene'], 'hdri' | 'bloom'>> & { bloom?: Partial<Doc['scene']['bloom']> };
  animation?: { turntable?: Partial<Doc['animation']['turntable']>; clip?: string | null; clipSpeed?: number };
  /** 3D objects in the scene (position/animate them; leave out to keep them as they are). */
  objects?: SetupObject[];
  /** Materials of the model's own parts (leave out to keep them as they are). */
  materials?: SetupMaterial[];
  /** Parts that move or stretch over time (leave out to keep them as they are). */
  rigs?: SetupRig[];
  surfaces: SetupSurface[];
  scenes?: SetupScene[];
  camera?: SetupCamera;
}

/** What the AI needs to know about the model to place Surfaces. */
export interface MeshInfo {
  name: string;
  triangles: number;
  /** Bounding box centre and size in normalised scene units (model fits a radius-1 sphere, floor at y = 0). */
  center: [number, number, number];
  size: [number, number, number];
  /** Share of surface area facing each direction (front = +z, towards the default camera). */
  facing: Partial<Record<Facing, number>>;
  /** Hidden internal part (not visible from outside). */
  internal?: boolean;
  /** Colour in the 3D file (only when the file's parts differ in colour, as CAD exports do). */
  color?: string;
  /** Name of the part material on it ("Name (faces)" when it covers only some faces). */
  material?: string;
}

export interface ModelInfo {
  name: string;
  meshes: MeshInfo[];
  objects?: { name: string; file: string; parent: string | null }[];
  /** Canvas aspect (width / height) of each existing Surface, for precise layouts. */
  surfaces?: { name: string; aspect: number }[];
  clips: string[];
  assets: { name: string; kind: string }[];
  /** The project's soundtrack, if any. */
  soundtrack?: { name: string; duration: number; offset: number } | null;
}

// ------------------------------------------------------------------ doc → setup

const r3 = (n: number) => Math.round(n * 1000) / 1000;

function keysOut(tracks: Tracks): Record<string, SetupKey[]> | undefined {
  const out: Record<string, SetupKey[]> = {};
  for (const [name, keys] of Object.entries(tracks)) {
    if (keys?.length) out[name] = keys.map((k) => ({ t: r3(k.t), v: k.v, ease: k.ease }));
  }
  return Object.keys(out).length ? out : undefined;
}

/** Current project as a setup (geometry and binary assets are referenced, not included). */
export function docToSetup(doc: Doc): Setup {
  const assetName = (id?: string) => doc.assets.find((a) => a.id === id)?.name;
  // Uploaded fonts are referred to by file name.
  const fontNamesOut = (params: Layer['params']) => {
    const out = { ...params };
    const id = typeof out.font === 'string' ? fontAssetOf(out.font) : undefined;
    const name = id && assetName(id);
    if (name) out.font = name;
    // Built-in families by name rather than their long list of fonts.
    else if (typeof out.font === 'string') out.font = FONT_OPTIONS.find((o) => o.value === out.font)?.label ?? out.font;
    return out;
  };
  const shotName = new Map(doc.shots.map((s) => [s.id, s.name]));
  const sceneName = new Map(doc.scenes.map((s) => [s.id, s.name]));
  const { hdri: _hdri, ...scene } = doc.scene;
  void _hdri;
  return {
    format: SETUP_FORMAT,
    version: 1,
    name: doc.name,
    timeline: { ...doc.timeline },
    scene: structuredClone(scene),
    animation: structuredClone(doc.animation),
    objects: (doc.objects ?? []).map((o) => ({
      name: o.name,
      position: o.position.map(r3) as [number, number, number],
      rotation: o.rotation.map(r3) as [number, number, number],
      scale: r3(o.scale),
      visible: o.visible,
      parent: (doc.objects ?? []).find((p) => p.id === o.parent)?.name ?? null,
      keyframes: keysOut(o.tracks ?? {}),
    })),
    materials: (doc.materials ?? []).map((m) => ({
      name: m.name,
      ...(m.preset ? { preset: m.preset } : {}),
      parts: 'existing' as const,
      color: m.color,
      metalness: r3(m.metalness),
      roughness: r3(m.roughness),
      clearcoat: r3(m.clearcoat),
      transmission: r3(m.transmission),
      opacity: r3(m.opacity),
      keyframes: keysOut(m.tracks),
    })),
    rigs: (doc.rigs ?? []).map((r) => ({
      name: r.name,
      kind: r.kind,
      parts: 'existing' as const,
      ...(r.object && r.kind === 'stretch' ? { object: (doc.objects ?? []).find((o) => o.id === r.object)?.name ?? r.object } : {}),
      axis: r.axis,
      ...(r.kind === 'move' ? { pivot: r.pivot.map(r3) as Vec3 } : { zone: r.zone.map(r3) as [number, number], anchor: r.anchor }),
      offset: r.offset.map(r3) as Vec3,
      rotation: r.rotation.map(r3) as Vec3,
      stretch: r3(r.stretch),
      motion: structuredClone(r.motion),
      keyframes: keysOut(r.tracks),
    })),
    surfaces: doc.surfaces.map((s) => ({
      name: s.name,
      target: 'existing' as const,
      visible: s.visible,
      resolution: s.resolution,
      material: { ...s.material },
      uv: { ...s.uv, offset: [...s.uv.offset] as [number, number] },
      layers: s.layers.map((l) => ({
        name: l.name,
        kind: l.kind,
        visible: l.visible,
        opacity: l.opacity,
        blend: l.blend,
        ...(l.matte ? { matte: l.matte } : {}),
        fit: l.fit,
        ...(l.assetId ? { asset: assetName(l.assetId) } : {}),
        params: fontNamesOut(l.params),
        span: l.span ? { ...l.span } : null,
        ...(l.motion?.length ? { motion: structuredClone(l.motion) } : {}),
        ...(l.audio?.length ? { audio: structuredClone(l.audio) } : {}),
        keyframes: keysOut(l.tracks),
      })),
      keyframes: keysOut(s.tracks),
      ...(s.pressDepth !== undefined ? { pressDepth: s.pressDepth } : {}),
    })),
    scenes: doc.scenes.map((s) => ({
      name: s.name,
      start: r3(s.start),
      end: r3(s.end),
      loop: s.loop,
      next: s.next ? sceneName.get(s.next) ?? null : null,
      ...(s.transition ? { transition: { ...s.transition } } : {}),
    })),
    camera: {
      shots: doc.shots.map((s) => ({ name: s.name, position: s.position.map(r3) as [number, number, number], target: s.target.map(r3) as [number, number, number], fov: r3(s.fov) })),
      keys: doc.cameraKeys.map((k) => ({ t: r3(k.t), shot: shotName.get(k.shotId) ?? '', ease: k.ease })),
    },
  };
}

type Loose = Record<string, unknown>;
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Copy of o without the fields equal to their default (and without undefined ones). */
function dropDefaults(o: Loose, defaults: Loose): Loose {
  const out: Loose = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && !(k in defaults && sameJson(v, defaults[k]))) out[k] = v;
  return out;
}
/** Keyframes without the default ease; undefined when there are none. */
function compactKeys(k: unknown): Loose | undefined {
  if (!k || typeof k !== 'object' || !Object.keys(k).length) return undefined;
  const out: Loose = {};
  for (const [track, list] of Object.entries(k as Record<string, SetupKey[]>)) out[track] = Array.isArray(list) ? list.map((key) => (key.ease === 'easeInOut' ? { t: key.t, v: key.v } : key)) : list;
  return out;
}
/** Tracks without key ids, to compare content. */
const plainTracks = (tr: Tracks) => Object.entries(tr).sort().map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])]);
const nonEmpty = (o: Loose) => (Object.keys(o).length ? o : undefined);

/** A setup object without its default values (see compactSetup). */
export function compactObject(o: Loose): Loose {
  return dropDefaults({ ...o, keyframes: compactKeys(o.keyframes) }, { rotation: [0, 0, 0], scale: 1, visible: true, parent: null });
}

/** A setup layer without its default values (see compactSetup). */
export function compactLayer(l: Loose): Loose {
  const kind = l.kind as string | undefined;
  const gen: Loose = kind && isGenerator(kind) ? defaultParams(kind) : { start: 0, speed: 1, trimIn: 0, trimOut: 0, loop: true };
  if ('font' in gen) gen.font = FONT_OPTIONS.find((o) => o.value === gen.font)?.label ?? gen.font;
  const params = l.params && typeof l.params === 'object' ? nonEmpty(dropDefaults(l.params as Loose, gen)) : l.params;
  return dropDefaults({ ...l, params, keyframes: compactKeys(l.keyframes) }, { visible: true, opacity: 1, blend: 'normal', fit: kind === 'image' ? 'fit' : 'fill', span: null });
}

/** A setup surface without its default values (see compactSetup). */
export function compactSurface(s: Loose): Loose {
  return dropDefaults(
    {
      ...s,
      material: s.material && typeof s.material === 'object' ? nonEmpty(dropDefaults(s.material as Loose, DEFAULT_MATERIAL as unknown as Loose)) : s.material,
      uv: s.uv && typeof s.uv === 'object' ? nonEmpty(dropDefaults(s.uv as Loose, DEFAULT_UV as unknown as Loose)) : s.uv,
      keyframes: compactKeys(s.keyframes),
      layers: Array.isArray(s.layers) ? s.layers.map((l) => compactLayer(l as Loose)) : s.layers,
    },
    { visible: true, target: 'existing' },
  );
}

/** A setup material without its default values: those of its preset, or of a new material. */
export function compactMaterial(m: Loose): Loose {
  const base = presetById(m.preset as string | undefined) ?? DEFAULT_PART_MATERIAL;
  const { color, metalness, roughness, clearcoat, transmission, opacity } = base;
  return dropDefaults({ ...m, keyframes: compactKeys(m.keyframes) }, { parts: 'existing', color, metalness, roughness, clearcoat, transmission, opacity });
}

/** A setup rig without its default values. */
export function compactRig(r: Loose): Loose {
  return dropDefaults({ ...r, keyframes: compactKeys(r.keyframes) }, { parts: 'existing', anchor: 'start', offset: [0, 0, 0], rotation: [0, 0, 0], stretch: 1, motion: [] });
}

/**
 * A setup without the values that are at their defaults: what an agent reads (get_scene).
 * Leaving a field out of a setup means the same as its default (or keeps the current value,
 * which then is the default), so applying the compact setup changes nothing, while a project
 * with many layers reads in about half the tokens.
 */
export function compactSetup(setup: Setup): Setup {
  return {
    ...setup,
    objects: setup.objects?.map((o) => compactObject(o as unknown as Loose)) as unknown as Setup['objects'],
    ...(setup.materials ? { materials: setup.materials.map((m) => compactMaterial(m as unknown as Loose)) as unknown as Setup['materials'] } : {}),
    ...(setup.rigs ? { rigs: setup.rigs.map((r) => compactRig(r as unknown as Loose)) as unknown as Setup['rigs'] } : {}),
    surfaces: setup.surfaces.map((s) => compactSurface(s as unknown as Loose)) as unknown as Setup['surfaces'],
  };
}

/**
 * A patch between two full setups (setupMerge's diffSetup), with the items it adds written
 * compactly like get_scene writes them. Changed fields keep their values, defaults included:
 * a value set back to its default is a change the reader must see.
 */
export function compactPatch(patch: Loose, base: Setup): Loose {
  const out = { ...patch };
  const isNew = (list: unknown, name: string) => !Array.isArray(list) || !list.some((x) => String((x as Loose).name).toLowerCase() === name.toLowerCase());
  const each = (v: unknown, fn: (name: string, item: Loose) => Loose) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    const o: Loose = {};
    for (const [name, item] of Object.entries(v as Loose)) o[name] = name === '$order' || !item || typeof item !== 'object' || Array.isArray(item) ? item : fn(name, item as Loose);
    return o;
  };
  if (out.objects) out.objects = each(out.objects, (name, item) => (isNew(base.objects, name) ? compactObject(item) : item));
  if (out.materials) out.materials = each(out.materials, (name, item) => (isNew(base.materials, name) ? compactMaterial(item) : item));
  if (out.rigs) out.rigs = each(out.rigs, (name, item) => (isNew(base.rigs, name) ? compactRig(item) : item));
  if (out.surfaces)
    out.surfaces = each(out.surfaces, (name, item) => {
      if (isNew(base.surfaces, name)) return compactSurface(item);
      const layers = base.surfaces.find((s) => s.name.toLowerCase() === name.toLowerCase())?.layers;
      return item.layers ? { ...item, layers: each(item.layers, (ln, l) => (isNew(layers, ln) ? compactLayer(l) : l)) } : item;
    });
  return out;
}

// ------------------------------------------------------------------ prompt

/**
 * One parameter in the reference, compactly: `key` type-or-range =default — meaning. The legend
 * above the list explains the notation once instead of every line spelling it out.
 */
function paramLine(p: ParamDef, description = ''): string {
  const fontLabel = (v: unknown) => FONT_OPTIONS.find((o) => o.value === v)?.label ?? v;
  let type: string;
  if (p.type === 'number') type = p.min !== undefined || p.max !== undefined ? `${p.min ?? '…'}–${p.max ?? '…'}` : 'number';
  else if (p.type === 'select' && p.key === 'font') type = 'font';
  else if (p.type === 'select') {
    const values = p.options!.map((o) => o.value);
    // Font weights: a numbered run reads as a range.
    if (values.length > 4 && values.every((v, i) => v === String(100 * (i + 1)))) type = `"100"…"${values[values.length - 1]}"`;
    // Choices the generator's description already lists (icons) aren't repeated.
    else if (values.length > 8 && values.every((v) => description.includes(v))) type = 'one of the names above';
    else type = values.map((v) => `"${v}"`).join('|');
  } else if (p.type === 'textarea' || p.type === 'code') type = 'string';
  else type = p.type;
  const raw = p.key === 'font' ? fontLabel(p.default) : p.type === 'code' || p.type === 'textarea' ? String(p.default).slice(0, 60) + (String(p.default).length > 60 ? '…' : '') : p.default;
  const animatable = isAnimatable(p);
  const flag = !animatable && (p.type === 'number' || p.type === 'color' || p.type === 'bool') ? ' static' : animatable && p.type !== 'number' && p.type !== 'color' && p.type !== 'bool' ? ' animatable' : '';
  // The label adds nothing when it only repeats the key.
  const label = p.label.toLowerCase() === p.key.toLowerCase() ? '' : p.label;
  const meaning = [label, p.hint].filter(Boolean).join('. ');
  return `\`${p.key}\` ${type} =${JSON.stringify(raw)}${flag}${meaning ? ` — ${meaning}` : ''}`;
}

/** The reference in parts, so agents can load only what they need. */
function referenceParts() {
  const gen = (g: (typeof GENERATOR_LIST)[number]) => `- **${g.kind}** — ${g.description}\n${g.params.map((p) => `  - ${paramLine(p, g.description)}`).join('\n')}`;
  const head = `### Setup format reference

Top level: \`{ "format": "facecast-setup", "version": 1, "name", "timeline", "scene", "animation", "objects": [...], "materials": [...], "rigs": [...], "surfaces": [...], "scenes": [...], "camera" }\`.

- **timeline**: \`duration\` (seconds), \`fps\` (24/25/30/50/60), \`loop\` (bool).
- **scene**: \`background\` ("gradient" | "solid" | "transparent"), \`color\`, \`color2\` (hex), \`envIntensity\` (0–3), \`exposure\` (0.2–3), \`shadow\` (bool), \`upAxis\` ("y" | "z"), \`bloom\`: { \`enabled\`, \`strength\` 0–4, \`threshold\` 0–2 (only pixels brighter than this glow), \`radius\` 0–1 }.
- **animation**: \`turntable\`: { \`enabled\`, \`revolutions\` (per timeline, may be negative) }, \`clip\` (glTF clip name or null), \`clipSpeed\`.

**Objects** — the 3D files in the scene (you can move and animate them, not add new ones). Each is scaled to fit a sphere of radius 1 and stands on the floor at its position:
- \`name\` (existing object), \`position\` [x, y, z] in scene units (1 ≈ the object's radius; y is up, 0 = floor), \`rotation\` [x, y, z] in degrees, \`scale\` (1 = as loaded), \`visible\`, \`parent\` (name of an object to attach to: it then moves, turns and scales with the parent, and its position is relative to the parent), \`keyframes\`: tracks \`px\`, \`py\`, \`pz\`, \`rx\`, \`ry\`, \`rz\`, \`scale\`, \`visible\`.
- Animate objects together: e.g. a phone sliding onto a charger (\`px\` keys), a lid opening (\`rx\`), a device dropping in (\`py\` from 2 to 0, ease "easeOut"), earbuds attached to their case (\`parent\`). The turntable spins everything.
- Inserting one object into another (a card into a slot, a plug into a socket, a watch onto a dock): give the inserted object its final, seated \`position\`/\`rotation\` as the last keys, and start it outside along the insertion axis (e.g. 1–1.5 × its size above for a top slot). For a natural move, add a key where it is lined up just outside the opening (same rotation as seated), hold it ~0.1 s, then push straight in with "easeInOut"; the first key may come from the side, tilted 15–25°. Attaching it to the receiving object (\`parent\`) makes the axes follow that object.

**Materials** (what the model's own parts are made of: aluminium, plastic, glass… CAD files arrive grey) and **Rigs** (parts that move or stretch over time: lids, dials, bellows, idle motion): \`"materials": [...]\`, \`"rigs": [...]\`. Ask for their fields with topics "materials" / "rigs" before using them.

**Surface** — an area of the model showing content:
- \`name\` (unique), \`target\`: \`"existing"\` (keep the faces of the existing Surface with this name) or \`{ "mesh": "<mesh name>" }\` (whole mesh) or \`{ "mesh": "<mesh name>", "facing": "front" | "back" | "left" | "right" | "top" | "bottom", "tolerance": 25 }\` (only the faces of that mesh pointing that way; front = towards the default camera, +z). With several objects, mesh names read "Object › Mesh" (or add \`"object": "<name>"\`).
- \`visible\` (bool), \`resolution\` (max texture px: 256/512/1024/2048).
- \`material\`: \`baseColor\` (hex, shown where layers are transparent — the "screen off" colour), \`baseOpacity\` (0–1; 0 lets the original model show through), \`emissive\` (0–10; how strongly the content glows; screens ~1.5, LEDs 3–5), \`glass\` (bool, glossy cover), \`roughness\` (0–1), \`look\` ("none" | "lcd" | "oled" | "pixel"), \`pixelDensity\` (pixels across, for the looks).
- \`uv\`: \`projection\` ("planar" | "box" | "cylindrical"), \`rotation\` (degrees), \`scale\`, \`offset\` [u, v], \`flipU\`, \`flipV\`, \`axis\` ("auto" | "x" | "y" | "z", cylindrical only).
- \`layers\`: bottom layer first (later layers draw on top).
- \`keyframes\`: { "emissive": [keys], "press": [keys] }.
- **Physical press** (buttons, keys, switches): the "press" track (0 = up, 1 = pushed in) moves the mesh this Surface sits on into the device by \`pressDepth\` (% of model size, default 1.2). A natural click: \`[{ "t": 2, "v": 0, "ease": "easeIn" }, { "t": 2.07, "v": 1, "ease": "linear" }, { "t": 2.22, "v": 1, "ease": "easeOut" }, { "t": 2.32, "v": 0 }]\`. Pair it with an emissive flash or with screen content whose clip starts right after (cause and effect).

**Layer**:
- \`name\`, \`kind\` (a generator below, or a media kind "image" | "video" | "gif" | "lottie" — media only with \`asset\` set to an existing asset name; you cannot add new files).
- \`visible\` (bool), \`opacity\` (0–1), \`blend\` ("normal" | "multiply" | "screen" | "overlay" | "lighten" | "darken" | "add" | "difference"), \`fit\` ("fit" | "fill" | "stretch", media).
- \`audio\` (optional, needs a soundtrack): \`[{ "band": "bass", "target": "scale", "min": 1, "max": 1.15 }]\` drives a value from the music — value = min + (max − min) × loudness (0–1) of \`band\` ("level" | "bass" | "mid" | "treble"). \`target\` is "opacity" (multiplies the layer's opacity), "scale" (around the centre) or "p.<param>" for any numeric parameter (e.g. "p.size", "p.speed"). Bars and line charts with \`source\` "audio" show the spectrum / level directly. Use it for beat pulses, glowing speakers, equalisers and lights that follow the music.
- \`matte\` (optional): "alpha" shows this layer only inside the layer directly below it (the previous entry in \`layers\`); "invert" shows it only outside. That layer below then works as a mask and is not drawn itself. Use it for reveals (a shape growing under an image), wipes, cut-outs and screen-in-screen (a rounded rect under a video).
- \`params\`: generator parameters (below). Omitted params use the default.
- \`span\`: when the layer is active, \`{ "start": s, "end": s, "fadeIn": s, "fadeOut": s }\`, or null for the whole timeline. Inside the span the generator's own clock starts at 0 (typewriter text starts typing, progress starts filling).
- \`keyframes\`: { "<track>": [ { "t": seconds, "v": value, "ease": "${EASES.join('" | "')}" } ] }. Tracks: "visible" (bool), "opacity" (0–1), "p.<param>" for animatable params (numbers, colours, booleans). Keys use timeline time; "ease" shapes the change towards the next key.
- Media layers also take params \`start\`, \`speed\`, \`trimIn\`, \`trimOut\`, \`loop\`.

**Generators** (\`kind\` and \`params\`). Each param: \`key\` type or range =default — meaning. Numbers, colours and booleans are animatable (keyframe track "p.<key>") unless marked static. \`font\` takes one of: ${FONT_OPTIONS.map((o) => `"${o.label}"`).join(' | ')}, or an uploaded font file name.
`;
  const tail = `
**Scenes** — named timeline sections viewers can switch between with buttons: \`{ "name", "start", "end", "loop" (bool), "next" (name of the scene that follows when loop is false, or null to stop), "transition" }\`. Scenes may overlap; effects inside a scene come from the layer spans/keyframes at those times. Activating a scene plays its own animation from its start, wherever playback was, and blends into it from what is on screen (camera, object placement, surface content and glow): \`"transition": { "duration": 0.6, "ease": "easeInOut" }\` (the default when omitted; duration 0 cuts). Design each scene to stand on its own: a button can start it at any moment.

**Camera**: \`shots\`: [{ "name", "position": [x, y, z], "target": [x, y, z], "fov" (degrees) }] in scene units; \`keys\`: [{ "t", "shot": "<shot name>", "ease" }] — the camera moves between shots over the timeline. Leave camera as-is unless asked.

`;
  const composing = `### Composing with basic layers (shape, label, icon, path, pattern)
These five are building blocks: stack them (bottom first) and keyframe their params to build almost any screen graphic. They cost nothing while they don't change, so prefer them over many complex generators.
- **Layout:** \`x\`, \`y\` = centre in **% of the canvas width / height** (0,0 top-left; 50,50 centre). \`w\`, \`h\`, \`size\` and \`strokeWidth\` are **% of the canvas's shorter side** (so w = h gives a square/circle). On a portrait screen with aspect 0.6 (width/height), the full width is w = 100 and the full height is h = 100 / 0.6 ≈ 167. \`rotation\` in degrees, clockwise.
- **Motion presets** (\`"motion": [...]\` on any layer, combined in order) animate a whole layer without keyframes — the easiest way to bring things to life:
${MOTION_TYPES.map((t) => `  - \`${t}\` (${MOTION_INFO[t].group.toLowerCase()}): ${MOTION_INFO[t].hint}${MOTION_INFO[t].amount ? ` \`amount\` = ${MOTION_INFO[t].amount!.label}, default ${MOTION_INFO[t].amount!.default}.` : ''}${MOTION_INFO[t].direction ? ' Takes `direction`.' : ''}`).join('\n')}
  - Fields: \`type\`, \`duration\` (s, entrances/exits, default 0.5), \`delay\` (s after the clip starts, or before it ends for exits), \`amount\`, \`speed\` (cycles/s for loops, default 1), \`direction\` ("left" | "right" | "up" | "down"), \`ease\`, pivot \`x\`/\`y\` (% of canvas, default 50/50 — set it to the element's position so pulses/spins happen around it).
  - Entrances run when the layer's clip (\`span\`) starts, exits finish when it ends — give a layer a span to choreograph it. Example: \`"span": { "start": 1.2, "end": 4 }, "motion": [{ "type": "pop-in", "x": 70, "y": 85 }, { "type": "pulse", "delay": 0.5, "x": 70, "y": 85 }, { "type": "fade-out", "duration": 0.3 }]\`.
- **Animate** anything numeric or colour with keyframes, e.g. slide in: \`"keyframes": { "p.y": [{ "t": 2, "v": -10, "ease": "easeOut" }, { "t": 2.4, "v": 12 }] }\`; fade with \`opacity\`; show/hide with \`span\`.
- **Recipes:**
  - progress ring: shape "ring" (track, dim colour, sweep 360) + shape "arc" on top with \`p.sweep\` keyframed 0 → 360, \`start\` 0 = top.
  - button / pill / card: shape "rect" with \`radius\` + label on top; a toggle switch = rect radius 50 + ellipse knob with \`p.x\` keyframed.
  - status bar: label (time, align left) + icons (wifi, signal, battery) at small size near y ≈ 5.
  - notification banner: rect radius 6 at the top + icon + two labels, all with the same span and a \`p.y\` slide-in keyframe.
  - gauge / dial: shape "arc" (sweep 270, start -135) + shape "line" as a needle with \`p.rotation\` keyframed; tick marks with several short lines.
  - logo or signature that draws itself: path with \`p.draw\` keyframed 0 → 100.
  - list / settings screen: repeat rect + label + icon rows at increasing y.
  - circular reveal: shape "ellipse" with \`p.w\`/\`p.h\` keyframed from 0 to 250, then the content layer above it with \`"matte": "alpha"\`.
  - text filled with video or a gradient: label below, the video/gradient layer above with \`"matte": "alpha"\`.
  - LED matrix / LCD feel: pattern "dots" or "scanlines" over content with blend "multiply"; sheen: pattern "stripes" with low-alpha colour and speed.
- Colours accept alpha as #rrggbbaa (e.g. "#ffffff33").
- Example layers for a call screen:
\`\`\`json
[
  { "name": "Bg", "kind": "solid", "params": { "color": "#05070d" } },
  { "name": "Avatar", "kind": "shape", "params": { "shape": "ellipse", "x": 50, "y": 32, "w": 34, "h": 34, "fill": "#2b3a67" } },
  { "name": "Avatar icon", "kind": "icon", "params": { "icon": "user", "x": 50, "y": 32, "size": 18, "color": "#c9d6ff" } },
  { "name": "Name", "kind": "label", "params": { "text": "Maya", "x": 50, "y": 55, "size": 11, "weight": "700" } },
  { "name": "Calling", "kind": "label", "params": { "text": "calling…", "x": 50, "y": 63, "size": 6, "color": "#8a93b8" } },
  { "name": "Accept", "kind": "shape", "params": { "shape": "ellipse", "x": 70, "y": 85, "w": 20, "h": 20, "fill": "#22c55e", "glow": 0.6 },
    "keyframes": { "p.w": [{ "t": 0, "v": 20 }, { "t": 0.5, "v": 23, "ease": "easeInOut" }, { "t": 1, "v": 20 }] } },
  { "name": "Accept icon", "kind": "icon", "params": { "icon": "phone", "x": 70, "y": 85, "size": 10 } }
]
\`\`\`

`;
  const touch = `### Touches on screens
- Layer kind **touch** draws a fingertip that approaches, presses at \`x\`, \`y\` (% of canvas), holds for \`hold\` seconds and lifts with a ripple, at \`at\` seconds after the layer clip starts. Set \`toX\`/\`toY\` for a swipe (it glides during \`hold\`), \`repeat\` to tap every N seconds. Put it on top of the screen layers, at the position of the button being pressed.
- Choreograph cause and effect: the touch at the button's position, then the button reacting (motion "pulse" or a colour keyframe) and the next screen appearing (a clip starting ~0.15 s after the tap, with an entrance motion).

`;
  const tips = `### Generator tips
- Status LEDs: kind "blink" (mode "blink" | "pulse" | "double"), surface emissive 3–5, glass false.
- Charging / standby: kind "breathing".
- Screens: kind "uimock" (its \`template\` param is a JSON string with \`theme\` and \`rows\`: types title, text, value, bar, chart, button, status, divider, spacer; values may be \`{ "from", "to", "decimals", "mode": "ramp" | "noise" }\` and text may use {time} and {battery}), or "text", "gradient", "bars", "linechart", "progress".
- Glow comes from emissive × bright content; it only blooms above the bloom threshold.
`;
  const materials = `### Materials
**Materials** — what the model's own parts are made of (CAD files usually arrive flat grey). Each: \`name\` (unique), \`preset\` (a finish: ${MATERIAL_PRESETS.map((p) => `"${p.id}"`).join(', ')}), then any of \`color\` (hex), \`metalness\` 0–1, \`roughness\` 0–1 (0 = mirror), \`clearcoat\` 0–1 (lacquer), \`transmission\` 0–1 (glass; costs an extra render pass, use only on glass), \`opacity\` 0–1, \`keyframes\` (tracks \`color\`, \`metalness\`, \`roughness\`, \`opacity\`; e.g. a colour change). Fields given override the preset.
- \`parts\`: a list of mesh names (\`"Body"\`), mesh targets as for Surfaces (\`{ "mesh": "Shell", "facing": "top" }\` covers only those faces), \`{ "color": "#hex" }\` (every part with that colour in the file: the parts table shows it), and \`"existing"\` (what it covers now, to add to it). Leave out to keep. A part in several materials takes the last one. The parts table shows each part's material.
- Example: \`"materials": [{ "name": "Body", "preset": "space-grey", "parts": ["Case", "Lid"] }, { "name": "Keys", "preset": "plastic-black", "parts": [{ "color": "#1a1a1a" }] }]\`.

`;
  const rigs = `### Rigs
**Rigs** — parts of a model that move or stretch over time, without separate files (makes scenes feel alive). Coordinates are in the object's own space (radius-1 units, floor at y = 0, before the object's placement; the parts table's centres and sizes, for a single unmoved object). Each: \`name\`, \`kind\`, \`parts\` (mesh names, or mesh targets with \`facing\`; "existing" keeps them), \`axis\` ("x" | "y" | "z"), \`offset\` [x, y, z], \`rotation\` [x, y, z] degrees, \`stretch\` (1 = as modelled), \`motion\`, \`keyframes\` (tracks \`px\` \`py\` \`pz\` \`rx\` \`ry\` \`rz\` \`stretch\`).
- \`"kind": "move"\` (default): the parts move, turn and stretch along \`axis\` around \`pivot\` ("center" | "start" | "end" of the parts along the axis, or [x, y, z]; default their centre). A lid on a hinge: pivot "start" or the hinge point, keys on \`rx\`. A dial: \`rz\`. A part that is its own bellows: \`stretch\` with pivot at its fixed end.
- \`"kind": "stretch"\`: the section the \`parts\` cover (or \`zone\` [start, end] along \`axis\`; default the parts' extent, axis their longest side) stretches by \`stretch\`, and everything of the object beyond it moves along rigidly; \`anchor\` ("start" | "center" | "end") stays put. Works on one-mesh models too (pick the faces with \`facing\`, or give \`zone\`). For bellows, an accordion, a telescoping antenna, a spring, a slide-out drawer.
- \`motion\`: looping, no keyframes needed: ${RIG_MOTION_TYPES.map((t) => `\`${t}\` (${RIG_MOTIONS[t].hint} \`amount\` = ${RIG_MOTIONS[t].amount.label}, default ${RIG_MOTIONS[t].amount.default}; \`speed\` default ${RIG_MOTIONS[t].speed})`).join(', ')}. Fields \`type\`, \`amount\`, \`speed\` (cycles/s), \`delay\` (s). They act along/around \`axis\` and add to the keyframes.
- Example: \`"rigs": [{ "name": "Bellows", "kind": "stretch", "parts": ["Bellows"], "motion": [{ "type": "breathe", "amount": 0.4, "speed": 0.5 }] }, { "name": "Lid", "parts": ["Lid"], "axis": "x", "pivot": "start", "keyframes": { "rx": [{ "t": 0, "v": 0 }, { "t": 1.5, "v": -100 }] } }]\`.

`;
  return { gen, head, tail, composing, touch, tips, materials, rigs };
}

/** Markdown reference of everything a setup can contain. */
export function setupReference(): string {
  const r = referenceParts();
  return `${r.head}${GENERATOR_LIST.map(r.gen).join('\n')}\n${r.tail}${r.materials}${r.rigs}${r.composing}${r.touch}${r.tips}`;
}

/** Topics of the reference besides the generator kinds. */
export const REFERENCE_TOPICS = ['materials', 'rigs', 'composing', 'touch', 'tips', 'all'] as const;

/**
 * The reference for an agent: without topics the format and a one-line index of the generators
 * (about a third of the whole); topics add generator kinds with their parameters ("label"),
 * "composing" (layout, motion presets, recipes), "touch", "tips" or "all".
 */
export function setupReferenceFor(topics: string[] = []): { text: string; unknown: string[] } {
  const r = referenceParts();
  const want = new Set(topics.map((t) => t.trim().toLowerCase()));
  if (want.has('all')) return { text: setupReference(), unknown: [] };
  const kinds = GENERATOR_LIST.map((g) => g.kind as string);
  const unknown = [...want].filter((t) => !kinds.includes(t) && !(REFERENCE_TOPICS as readonly string[]).includes(t));
  const picked = GENERATOR_LIST.filter((g) => want.has(g.kind));
  const index = GENERATOR_LIST.filter((g) => !want.has(g.kind)).map((g) => `- **${g.kind}** — ${g.description}`).join('\n');
  const parts = [
    r.head,
    picked.map(r.gen).join('\n'),
    index ? `${picked.length ? '\nOther generators (ask for their parameters with topics):\n' : ''}${index}` : '',
    `\n${r.tail}`,
    want.has('materials') ? r.materials : '',
    want.has('rigs') ? r.rigs : '',
    want.has('composing') ? r.composing : '',
    want.has('touch') ? r.touch : '',
    want.has('tips') ? r.tips : '',
  ];
  const missing = [...(REFERENCE_TOPICS as readonly string[])].filter((t) => t !== 'all' && !want.has(t));
  const label = (t: string) => (t === 'composing' ? '"composing" (layout units, motion presets, recipes: read it before building screens)' : `"${t}"`);
  const more = `\nMore with topics: generator kinds for their parameters (e.g. ["label", "shape"])${missing.length ? `, ${missing.map(label).join(', ')}` : ''}, or "all".\n`;
  return { text: parts.filter(Boolean).join('\n') + more, unknown };
}

const FACING_DIR: Record<Facing, [number, number, number]> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
};

export function facingVector(f: Facing | [number, number, number]): [number, number, number] {
  return Array.isArray(f) ? f : FACING_DIR[f];
}

function modelSection(model: ModelInfo): string {
  const meshes = model.meshes
    .map((m) => {
      const facing = Object.entries(m.facing)
        .filter(([, v]) => (v ?? 0) >= 0.08)
        .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
        .map(([k, v]) => `${k} ${Math.round((v ?? 0) * 100)}%`)
        .join(', ');
      return `| ${m.name} | ${m.triangles} | ${m.center.map(r3).join(', ')} | ${m.size.map(r3).join(' × ')} | ${facing || '—'} | ${[m.internal ? 'internal (hidden)' : '', m.color ? `file colour ${m.color}` : '', m.material ? `material ${m.material}` : ''].filter(Boolean).join(', ')} |`;
    })
    .join('\n');
  return `### The model: ${model.name}

Scene units: each object is scaled to fit a sphere of radius 1 and stands on the floor (y = 0) at its position; +y is up, +z faces the default camera ("front"). Mesh positions below include the objects' current placement.
${model.objects && model.objects.length > 1 ? `Objects: ${model.objects.map((o) => `"${o.name}" (${o.file}${o.parent ? `, attached to "${o.parent}"` : ''})`).join(', ')}.` : ''}

| Mesh | Triangles | Centre (x, y, z) | Size (x × y × z) | Faces pointing | Notes |
|---|---|---|---|---|---|
${meshes}

${model.surfaces?.length ? `Surface canvases (aspect = width / height, use it for basic-layer layouts): ${model.surfaces.map((s) => `"${s.name}" ${r3(s.aspect)}${s.aspect < 0.95 ? ' (portrait)' : s.aspect > 1.05 ? ' (landscape)' : ' (square)'}`).join(', ')}. New Surfaces get the aspect of their faces.\n` : ''}${model.soundtrack ? `Soundtrack: "${model.soundtrack.name}", ${r3(model.soundtrack.duration)} s, starting at ${r3(model.soundtrack.offset)} s on the timeline. Layers can react to it (see "audio" links).\n` : ''}Animation clips: ${model.clips.length ? model.clips.map((c) => `"${c}"`).join(', ') : 'none'}.
Assets you may reference in media layers: ${model.assets.filter((a) => a.kind !== 'font').length ? model.assets.filter((a) => a.kind !== 'font').map((a) => `"${a.name}" (${a.kind})`).join(', ') : 'none'}.${model.assets.some((a) => a.kind === 'font') ? `\nUploaded fonts (use the file name as the "font" parameter of text and label layers): ${model.assets.filter((a) => a.kind === 'font').map((a) => `"${a.name}"`).join(', ')}.` : ''}`;
}

/** The full text to paste into an AI agent. */
export function buildPrompt(doc: Doc, model: ModelInfo, request: string): string {
  const setup = docToSetup(doc);
  return `# facecast setup task

You are editing the setup of a **facecast** project. facecast puts live, animated visuals on the surfaces of a 3D model (screens, LEDs, buttons) for product mockups and marketing renders. Below are the instructions, a reference of the setup format, a description of the model, the current setup, and what the user wants.

## Instructions
1. Read what the user wants (at the end), the model description and the current setup.
2. Return the **complete updated setup** as one JSON object in a single \`\`\`json code block, with \`"format": "facecast-setup"\` and \`"version": 1\`. Return everything that should exist afterwards: Surfaces, layers or scenes you leave out are removed.
3. Keep existing Surfaces with \`"target": "existing"\` and their exact name unless asked to remove or rename them. To add a Surface, target a mesh by name (optionally only the faces pointing one way). Pick meshes by name, size and position from the model table.
4. Use only the generator kinds and parameters in the reference. Colours are hex strings like "#35ff7a". Times are seconds within the timeline duration. Don't add media layers unless an existing asset fits.
5. Keep it tasteful and readable: dark screen backgrounds, a few clear elements, smooth easing, effects timed so they don't all start at once.
6. After the code block, add 2–5 short bullet points explaining what you changed. Don't ask questions — make sensible choices.

${setupReference()}

${modelSection(model)}

## Current setup
\`\`\`json
${JSON.stringify(setup, null, 1)}
\`\`\`

## What the user wants
${request.trim() || '(Describe what you want here, for example: "Make the display show an incoming call from 2 to 5 seconds, and make the LED blink red during the call.")'}
`;
}

// ------------------------------------------------------------------ parse + validate + apply

/** Extracts the setup JSON from an AI reply (code fence, or the outermost {...}). */
export function parseSetupText(text: string): { setup: Setup | null; error: string | null } {
  const candidates: string[] = [];
  for (const m of text.matchAll(/```(?:json|JSON)?\s*\n([\s\S]*?)```/g)) candidates.push(m[1]);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  let lastError = 'No JSON found in the pasted text.';
  for (const c of candidates) {
    try {
      const obj = JSON.parse(c);
      if (obj && typeof obj === 'object' && obj.format === SETUP_FORMAT) return { setup: obj as Setup, error: null };
      if (obj && typeof obj === 'object' && Array.isArray(obj.surfaces)) return { setup: { ...obj, format: SETUP_FORMAT, version: 1 } as Setup, error: null };
      lastError = 'Found JSON, but it is not a facecast setup (missing "format": "facecast-setup" and "surfaces").';
    } catch (e) {
      lastError = `The JSON could not be read: ${(e as Error).message}`;
    }
  }
  return { setup: null, error: lastError };
}

/** True when `id` is (indirectly) attached to `ancestor`. */
function isDescendant(objects: Doc['objects'], id: string, ancestor: string): boolean {
  const seen = new Set<string>();
  for (let cur = objects.find((o) => o.id === id); cur?.parent && !seen.has(cur.id); cur = objects.find((o) => o.id === cur!.parent)) {
    seen.add(cur.id);
    if (cur.parent === ancestor) return true;
  }
  return false;
}

export interface ApplyContext {
  /** Resolves a mesh target to triangles; returns an error string when it can't. */
  resolveTarget(target: Exclude<SetupTarget, 'existing'>): SurfacePart[] | string;
  /** Every mesh whose colour in the 3D file is `color` (hex), optionally in one object. */
  resolveColor?(color: string, object?: string): MaterialPart[] | string;
  /** Bounds of parts at rest in their object's space (rigs default their pivot and zone to it). */
  measure?(parts: MaterialPart[]): { min: Vec3; max: Vec3 } | null;
}

export interface ApplyResult {
  doc: Doc;
  errors: string[];
  warnings: string[];
  summary: string[];
}

const BLENDS: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'lighten', 'darken', 'add', 'difference'];
const FITS: FitMode[] = ['fit', 'fill', 'stretch'];
const LOOKS: ScreenLook[] = ['none', 'lcd', 'oled', 'pixel'];
const PROJECTIONS: Projection[] = ['planar', 'box', 'cylindrical'];
const MEDIA = new Set(['image', 'video', 'gif', 'lottie']);

const clamp = (n: unknown, lo: number, hi: number, fallback: number) => {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  return Math.min(hi, Math.max(lo, v));
};

/** Validates a setup against the project and builds the resulting document. Never throws. */
const TOP_FIELDS = ['format', 'version', 'name', 'timeline', 'scene', 'animation', 'objects', 'materials', 'rigs', 'surfaces', 'scenes', 'camera'] as const;
const RIG_FIELDS = ['name', 'kind', 'parts', 'object', 'axis', 'pivot', 'zone', 'anchor', 'offset', 'rotation', 'stretch', 'motion', 'keyframes'] as const;
const MATERIAL_FIELDS = ['name', 'preset', 'parts', 'color', 'metalness', 'roughness', 'clearcoat', 'transmission', 'opacity', 'keyframes'] as const;
const VALUE_FIELDS = ['color', 'metalness', 'roughness', 'clearcoat', 'transmission', 'opacity'] as const;
const SURFACE_FIELDS = ['name', 'target', 'visible', 'resolution', 'material', 'uv', 'layers', 'keyframes', 'pressDepth'] as const;
const LAYER_FIELDS = ['name', 'kind', 'visible', 'opacity', 'blend', 'fit', 'matte', 'asset', 'params', 'span', 'keyframes', 'motion', 'audio'] as const;

export function applySetup(doc: Doc, setup: Setup, ctx: ApplyContext): ApplyResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const summary: string[] = [];
  const out = structuredClone(doc);
  if (setup.format !== SETUP_FORMAT) errors.push('Not a facecast setup ("format" must be "facecast-setup").');
  if (!Array.isArray(setup.surfaces)) {
    errors.push('"surfaces" must be a list.');
    return { doc, errors, warnings, summary };
  }

  // Fields this format doesn't have are ignored: say so (a typo would otherwise go unnoticed).
  const unknownFields = (where: string, obj: unknown, allowed: readonly string[]) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const k of Object.keys(obj)) if (!allowed.includes(k) && !k.startsWith('$')) warnings.push(`${where}: unknown field "${k}" ignored${didYouMean(k, allowed)}.`);
  };
  unknownFields('Setup', setup, TOP_FIELDS);
  if (setup.name && setup.name !== doc.name) out.name = String(setup.name);
  if (setup.timeline) {
    const t = setup.timeline;
    out.timeline = {
      duration: clamp(t.duration, 0.5, 600, doc.timeline.duration),
      fps: [24, 25, 30, 50, 60].includes(Number(t.fps)) ? Number(t.fps) : doc.timeline.fps,
      loop: typeof t.loop === 'boolean' ? t.loop : doc.timeline.loop,
    };
    if (out.timeline.duration !== doc.timeline.duration) summary.push(`Timeline duration ${doc.timeline.duration}s → ${out.timeline.duration}s`);
  }
  const duration = out.timeline.duration;
  const clampT = (t: unknown) => clamp(t, 0, duration, 0);

  if (setup.scene) {
    const s = setup.scene;
    const sc = out.scene;
    if (s.background && ['gradient', 'solid', 'transparent'].includes(s.background)) sc.background = s.background;
    for (const k of ['color', 'color2'] as const) {
      if (s[k] === undefined) continue;
      const hex = cssToHex(s[k]);
      if (hex) sc[k] = hex;
      else warnings.push(`scene.${k} ${JSON.stringify(s[k])} is not a colour; kept.`);
    }
    if (s.envIntensity !== undefined) sc.envIntensity = clamp(s.envIntensity, 0, 3, sc.envIntensity);
    if (s.exposure !== undefined) sc.exposure = clamp(s.exposure, 0.2, 3, sc.exposure);
    if (typeof s.shadow === 'boolean') sc.shadow = s.shadow;
    if (s.upAxis === 'y' || s.upAxis === 'z') sc.upAxis = s.upAxis;
    if (s.bloom) {
      if (typeof s.bloom.enabled === 'boolean') sc.bloom.enabled = s.bloom.enabled;
      if (s.bloom.strength !== undefined) sc.bloom.strength = clamp(s.bloom.strength, 0, 4, sc.bloom.strength);
      if (s.bloom.threshold !== undefined) sc.bloom.threshold = clamp(s.bloom.threshold, 0, 2, sc.bloom.threshold);
      if (s.bloom.radius !== undefined) sc.bloom.radius = clamp(s.bloom.radius, 0, 1, sc.bloom.radius);
    }
  }
  if (setup.animation) {
    const a = setup.animation;
    if (a.turntable) {
      if (typeof a.turntable.enabled === 'boolean') out.animation.turntable.enabled = a.turntable.enabled;
      if (a.turntable.revolutions !== undefined) out.animation.turntable.revolutions = clamp(a.turntable.revolutions, -10, 10, 1);
    }
    if (a.clip !== undefined) out.animation.clip = a.clip;
    if (a.clipSpeed !== undefined) out.animation.clipSpeed = clamp(a.clipSpeed, 0, 10, 1);
  }

  const keysIn = (where: string, raw: Record<string, SetupKey[]> | undefined, allowed: (track: string) => ParamDef | 'number' | 'bool' | null, names: readonly string[] = []): Tracks => {
    const tracks: Tracks = {};
    if (!raw || typeof raw !== 'object') return tracks;
    for (const [track, keys] of Object.entries(raw)) {
      const kind = allowed(track);
      if (!kind) {
        warnings.push(`${where}: unknown keyframe track "${track}" was skipped${didYouMean(track, names)}${names.length ? `; tracks: ${names.join(', ')}` : ''}.`);
        continue;
      }
      if (!Array.isArray(keys)) continue;
      const list: Keyframe[] = [];
      for (const k of keys) {
        if (!k || typeof k !== 'object') continue;
        let v = k.v;
        if (kind === 'bool' || (typeof kind === 'object' && kind.type === 'bool')) v = Boolean(v);
        else if (kind === 'number' || (typeof kind === 'object' && kind.type === 'number')) {
          const def = typeof kind === 'object' ? kind : null;
          v = clamp(Number(v), def?.min ?? -Infinity, def?.max ?? Infinity, 0);
        } else if (typeof kind === 'object' && kind.type === 'color') {
          const hex = cssToHex(v);
          if (!hex) {
            warnings.push(`${where}: "${track}" key value ${JSON.stringify(v)} is not a colour; skipped.`);
            continue;
          }
          v = hex;
        }
        list.push({ id: uid('k'), t: clampT(k.t), v, ease: EASES.includes(k.ease as EaseName) ? (k.ease as EaseName) : 'easeInOut' });
      }
      if (list.length) tracks[track] = list.sort((a, b) => a.t - b.t);
    }
    return tracks;
  };

  if (Array.isArray(setup.objects)) {
    const byName = new Map(out.objects.map((o) => [o.name, o]));
    for (const so of setup.objects) {
      const o = so && byName.get(so.name);
      if (!o) {
        warnings.push(`Object ${JSON.stringify(so?.name)} does not exist (new 3D files can't be added from a setup); skipped.`);
        continue;
      }
      const v3 = (v: unknown, fb: [number, number, number], lo: number, hi: number): [number, number, number] =>
        Array.isArray(v) && v.length === 3 ? [clamp(v[0], lo, hi, fb[0]), clamp(v[1], lo, hi, fb[1]), clamp(v[2], lo, hi, fb[2])] : fb;
      const before = JSON.stringify([o.position, o.rotation, o.scale, o.visible, o.parent, o.tracks]);
      o.position = v3(so.position, o.position, -100, 100);
      o.rotation = v3(so.rotation, o.rotation, -3600, 3600);
      if (so.scale !== undefined) o.scale = clamp(so.scale, 0.01, 100, o.scale);
      if (typeof so.visible === 'boolean') o.visible = so.visible;
      if (so.parent !== undefined) {
        const parent = so.parent ? out.objects.find((p) => p.name === so.parent) : null;
        if (so.parent && !parent) warnings.push(`Object "${so.name}": parent "${so.parent}" does not exist; kept as it was.`);
        else if (parent && (parent.id === o.id || isDescendant(out.objects, parent.id, o.id))) warnings.push(`Object "${so.name}": can't attach to "${so.parent}" (it would loop); kept as it was.`);
        else o.parent = parent?.id ?? null;
      }
      if (so.keyframes !== undefined)
        o.tracks = keysIn(`Object "${so.name}"`, so.keyframes, (track) =>
          track === 'visible'
            ? 'bool'
            : ['px', 'py', 'pz'].includes(track)
              ? { key: track, label: track, type: 'number', default: 0, min: -100, max: 100 }
              : ['rx', 'ry', 'rz'].includes(track)
                ? { key: track, label: track, type: 'number', default: 0, min: -3600, max: 3600 }
                : track === 'scale'
                  ? { key: track, label: track, type: 'number', default: 1, min: 0.01, max: 100 }
                  : null,
        );
      if (JSON.stringify([o.position, o.rotation, o.scale, o.visible, o.parent, o.tracks].map((x) => x)) !== before)
        summary.push(`Object "${o.name}": ${Object.keys(o.tracks).length ? `animated (${Object.keys(o.tracks).join(', ')})` : 'moved'}`);
    }
  }

  if (Array.isArray(setup.materials)) {
    const materials: PartMaterial[] = [];
    const seen = new Set<string>();
    const partKey = (p: MaterialPart) => `${p.object ?? ''}|${p.meshKey}|${p.triangles ? p.triangles.length : 'all'}`;
    for (const [mi, sm] of setup.materials.entries()) {
      const name = String(sm?.name ?? `Material ${mi + 1}`).trim() || `Material ${mi + 1}`;
      const where = `Material "${name}"`;
      if (seen.has(name.toLowerCase())) {
        errors.push(`Two materials are named "${name}"; names must be unique.`);
        continue;
      }
      seen.add(name.toLowerCase());
      unknownFields(where, sm, MATERIAL_FIELDS);
      const existing = (doc.materials ?? []).find((m) => m.name.toLowerCase() === name.toLowerCase());
      // Parts.
      let parts: MaterialPart[] = [];
      const rawParts = sm.parts === undefined || sm.parts === 'existing' ? ['existing' as const] : Array.isArray(sm.parts) ? sm.parts : null;
      if (!rawParts) {
        errors.push(`${where}: "parts" must be a list (mesh names, { "mesh": … }, { "color": … } or "existing").`);
        continue;
      }
      let failed = false;
      for (const t of rawParts) {
        if (t === 'existing') {
          if (existing) parts.push(...existing.parts);
          else if (sm.parts !== undefined) warnings.push(`${where}: "existing" in parts, but the material is new; ignored.`);
          continue;
        }
        if (t && typeof t === 'object' && 'color' in t) {
          const hex = cssToHex(t.color);
          const res = !hex ? `"${t.color}" is not a colour` : ctx.resolveColor ? ctx.resolveColor(hex, t.object) : 'parts can\'t be picked by colour here';
          if (typeof res === 'string') {
            errors.push(`${where}: ${res}.`);
            failed = true;
          } else parts.push(...res);
          continue;
        }
        const target = typeof t === 'string' ? { mesh: t } : t;
        if (!target || typeof target !== 'object' || typeof (target as { mesh?: unknown }).mesh !== 'string') {
          errors.push(`${where}: part ${JSON.stringify(t)} is not a mesh name, { "mesh": … }, { "color": … } or "existing".`);
          failed = true;
          continue;
        }
        const mt = target as Exclude<SetupTarget, 'existing'>;
        const res = ctx.resolveTarget(mt);
        if (typeof res === 'string') {
          errors.push(`${where}: ${res}`);
          failed = true;
          continue;
        }
        // Without `facing` the whole mesh: kept as a part, not a triangle list.
        for (const r of res) parts.push({ ...(r.object ? { object: r.object } : {}), meshKey: r.meshKey, ...(mt.facing ? { triangles: r.triangles } : {}) });
      }
      if (failed) continue;
      // The same part twice (e.g. "existing" plus its name) counts once.
      const keys = new Set<string>();
      parts = parts.filter((p) => !keys.has(partKey(p)) && !!keys.add(partKey(p)));
      if (!parts.length && !existing) warnings.push(`${where} covers no parts yet; give it "parts" (mesh names).`);
      // Values: a new preset fills the fields the sender left as they were.
      let preset: string | undefined = existing?.preset;
      if (sm.preset !== undefined && sm.preset !== null) {
        if (presetById(String(sm.preset))) preset = String(sm.preset);
        else warnings.push(`${where}: unknown preset ${JSON.stringify(sm.preset)}${didYouMean(String(sm.preset), MATERIAL_PRESETS.map((x) => x.id))}; kept the values. Presets: ${MATERIAL_PRESETS.map((x) => x.id).join(', ')}.`);
      } else if (sm.preset === null) preset = undefined;
      const presetChanged = !!preset && preset !== existing?.preset;
      const base: MaterialValues = existing ?? presetById(preset) ?? DEFAULT_PART_MATERIAL;
      const fromPreset = presetById(preset);
      const values = {} as MaterialValues;
      for (const k of VALUE_FIELDS) {
        const given = sm[k];
        const unchanged = given === undefined || (existing && sameJson(given, existing[k]));
        if (unchanged && presetChanged && fromPreset) {
          (values as Record<string, unknown>)[k] = fromPreset[k];
          continue;
        }
        if (given === undefined) {
          (values as Record<string, unknown>)[k] = base[k];
          continue;
        }
        if (k === 'color') {
          const hex = cssToHex(given);
          if (!hex) warnings.push(`${where}: color ${JSON.stringify(given)} is not a colour; kept ${base.color}.`);
          values.color = hex ?? base.color;
        } else {
          const n = Number(given);
          values[k] = clamp(n, 0, 1, base[k]);
          if (Number.isFinite(n) && values[k] !== n) warnings.push(`${where}: ${k} ${n} is outside 0–1; ${values[k]} used.`);
        }
      }
      const unit = (key: string) => ({ key, label: key, type: 'number' as const, default: 0, min: 0, max: 1 });
      const tracks =
        sm.keyframes !== undefined
          ? keysIn(where, sm.keyframes, (track) => (track === 'color' ? { key: 'color', label: 'Colour', type: 'color', default: '#ffffff' } : ['metalness', 'roughness', 'opacity'].includes(track) ? unit(track) : null), ['color', 'metalness', 'roughness', 'opacity'])
          : (existing?.tracks ?? {});
      const m: PartMaterial = { id: existing?.id ?? uid('m'), name, parts, ...values, ...(preset ? { preset } : {}), tracks };
      materials.push(m);
      if (!existing) summary.push(`New material "${name}"${preset ? ` (${presetById(preset)!.label})` : ''} on ${parts.length} part${parts.length === 1 ? '' : 's'}`);
      else if (!sameJson([existing.parts, existing.preset ?? null, ...VALUE_FIELDS.map((k) => existing[k]), plainTracks(existing.tracks)], [m.parts, m.preset ?? null, ...VALUE_FIELDS.map((k) => m[k]), plainTracks(m.tracks)])) summary.push(`Material "${name}" updated`);
    }
    for (const m of doc.materials ?? []) if (!seen.has(m.name.toLowerCase())) summary.push(`Material "${m.name}" removed`);
    out.materials = materials;
  }

  if (Array.isArray(setup.rigs)) {
    const rigs: Rig[] = [];
    const seen = new Set<string>();
    const v3 = (v: unknown, fb: Vec3, lo: number, hi: number): Vec3 => (Array.isArray(v) && v.length === 3 ? [clamp(v[0], lo, hi, fb[0]), clamp(v[1], lo, hi, fb[1]), clamp(v[2], lo, hi, fb[2])] : fb);
    const r3v = (v: Vec3) => v.map((x) => Math.round(x * 1000) / 1000) as Vec3;
    for (const [ri, sr] of setup.rigs.entries()) {
      const name = String(sr?.name ?? `Motion ${ri + 1}`).trim() || `Motion ${ri + 1}`;
      const where = `Rig "${name}"`;
      if (seen.has(name.toLowerCase())) {
        errors.push(`Two rigs are named "${name}"; names must be unique.`);
        continue;
      }
      seen.add(name.toLowerCase());
      unknownFields(where, sr, RIG_FIELDS);
      const existing = (doc.rigs ?? []).find((r) => r.name.toLowerCase() === name.toLowerCase());
      const kind: Rig['kind'] = sr.kind === 'move' || sr.kind === 'stretch' ? sr.kind : existing?.kind ?? 'move';
      if (sr.kind !== undefined && sr.kind !== 'move' && sr.kind !== 'stretch') warnings.push(`${where}: kind ${JSON.stringify(sr.kind)} must be "move" or "stretch"; ${kind} used.`);
      // Parts.
      let parts: MaterialPart[] = [];
      let partsChanged = false;
      const raw = sr.parts === undefined || sr.parts === 'existing' ? ['existing' as const] : Array.isArray(sr.parts) ? sr.parts : null;
      if (!raw) {
        errors.push(`${where}: "parts" must be a list of mesh names (or { "mesh": … }, "existing").`);
        continue;
      }
      let failed = false;
      for (const t of raw) {
        if (t === 'existing') {
          if (existing) parts.push(...existing.parts);
          continue;
        }
        partsChanged = true;
        const target = typeof t === 'string' ? { mesh: t } : t;
        if (!target || typeof target !== 'object' || typeof (target as { mesh?: unknown }).mesh !== 'string') {
          errors.push(`${where}: part ${JSON.stringify(t)} is not a mesh name, { "mesh": … } or "existing".`);
          failed = true;
          continue;
        }
        const mt = target as Exclude<SetupTarget, 'existing'>;
        const res = ctx.resolveTarget(mt);
        if (typeof res === 'string') {
          errors.push(`${where}: ${res}`);
          failed = true;
          continue;
        }
        for (const x of res) parts.push({ ...(x.object ? { object: x.object } : {}), meshKey: x.meshKey, ...(mt.facing ? { triangles: x.triangles } : {}) });
      }
      if (failed) continue;
      const pk = new Set<string>();
      parts = parts.filter((p) => {
        const k = `${p.object ?? ''}|${p.meshKey}|${p.triangles?.length ?? 'all'}`;
        return !pk.has(k) && !!pk.add(k);
      });
      if (!parts.length && !existing) {
        errors.push(`${where} needs "parts": the mesh names that move (or, for a stretch, the section that stretches).`);
        continue;
      }
      const bounds = partsChanged || !existing ? ctx.measure?.(parts) ?? null : null;
      // Axis: given, kept, or for a new stretch the parts' longest side.
      let axis: Axis = AXES.includes(sr.axis as Axis) ? (sr.axis as Axis) : existing?.axis ?? 'y';
      if (sr.axis !== undefined && !AXES.includes(sr.axis as Axis)) warnings.push(`${where}: axis ${JSON.stringify(sr.axis)} must be "x", "y" or "z"; ${axis} used.`);
      if (sr.axis === undefined && !existing && kind === 'stretch' && bounds) {
        const size = bounds.max.map((x, i) => x - bounds.min[i]);
        axis = AXES[size.indexOf(Math.max(...size))];
      }
      const k = axisIndex(axis);
      // Object (stretch).
      let object = existing?.object;
      if (sr.object !== undefined) {
        const o = out.objects.find((x) => x.name.toLowerCase() === String(sr.object).toLowerCase() || x.id === sr.object);
        if (o) object = o.id;
        else warnings.push(`${where}: object ${JSON.stringify(sr.object)} does not exist${didYouMean(String(sr.object), out.objects.map((x) => x.name))}; kept.`);
      } else if (partsChanged && parts[0]?.object) object = parts[0].object;
      // Pivot: keyword, vector, or (new parts and unchanged pivot) the parts' centre.
      const centre = (b: NonNullable<typeof bounds>): Vec3 => r3v(b.min.map((x, i) => (x + b.max[i]) / 2) as Vec3);
      let pivot: Vec3 = existing?.pivot ?? [0, 0, 0];
      const pivotGiven = sr.pivot !== undefined && !(existing && sameJson(sr.pivot, r3v(existing.pivot)));
      if (typeof sr.pivot === 'string') {
        const b = ctx.measure?.(parts) ?? null;
        if (!['center', 'start', 'end'].includes(sr.pivot)) warnings.push(`${where}: pivot ${JSON.stringify(sr.pivot)} must be "center", "start", "end" or [x, y, z]; kept.`);
        else if (!b) warnings.push(`${where}: can't measure the parts for pivot "${sr.pivot}"; kept.`);
        else {
          pivot = centre(b);
          if (sr.pivot === 'start') pivot[k] = r3v(b.min)[k];
          if (sr.pivot === 'end') pivot[k] = r3v(b.max)[k];
        }
      } else if (pivotGiven) pivot = v3(sr.pivot, pivot, -100, 100);
      else if (bounds) pivot = centre(bounds);
      // Zone: given, or (new parts and unchanged zone) the parts' extent along the axis.
      let zone: [number, number] = existing?.zone ?? [0, 0];
      const zoneGiven = Array.isArray(sr.zone) && sr.zone.length === 2 && !(existing && sameJson(sr.zone, existing.zone.map((x) => Math.round(x * 1000) / 1000)));
      if (zoneGiven) {
        const a = clamp(sr.zone![0], -100, 100, 0);
        const b = clamp(sr.zone![1], -100, 100, 0);
        zone = [Math.min(a, b), Math.max(a, b)];
      } else if (bounds && (partsChanged || !existing || sr.axis !== undefined)) zone = [bounds.min[k], bounds.max[k]];
      else if (sr.axis !== undefined && sr.axis !== existing?.axis) {
        const b = ctx.measure?.(parts) ?? null;
        if (b) zone = [b.min[k], b.max[k]];
      }
      if (kind === 'stretch' && zone[1] - zone[0] <= 1e-6) warnings.push(`${where}: the stretch zone is empty; give "zone": [start, end] along the ${axis} axis or parts that have some length along it.`);
      const anchor: Rig['anchor'] = sr.anchor === 'start' || sr.anchor === 'center' || sr.anchor === 'end' ? sr.anchor : existing?.anchor ?? 'start';
      const stretch = clamp(sr.stretch, 0.01, 20, existing?.stretch ?? 1);
      const motion: RigMotion[] = [];
      if (sr.motion !== undefined && !Array.isArray(sr.motion)) warnings.push(`${where}: "motion" must be a list; kept.`);
      for (const m of Array.isArray(sr.motion) ? sr.motion : existing?.motion ?? []) {
        const info = m && RIG_MOTIONS[m.type as RigMotionType];
        if (!info) {
          warnings.push(`${where}: unknown motion ${JSON.stringify(m?.type)} skipped${typeof m?.type === 'string' ? didYouMean(m.type, RIG_MOTION_TYPES) : ''}. Use one of: ${RIG_MOTION_TYPES.join(', ')}.`);
          continue;
        }
        motion.push({ type: m.type as RigMotionType, amount: clamp(m.amount, info.amount.min, info.amount.max, info.amount.default), speed: clamp(m.speed, 0, 60, info.speed), delay: clamp(m.delay, 0, 600, 0) });
      }
      const num = (key: string, lo: number, hi: number, d: number) => ({ key, label: key, type: 'number' as const, default: d, min: lo, max: hi });
      const tracks =
        sr.keyframes !== undefined
          ? keysIn(where, sr.keyframes, (track) => (['px', 'py', 'pz'].includes(track) ? num(track, -100, 100, 0) : ['rx', 'ry', 'rz'].includes(track) ? num(track, -3600, 3600, 0) : track === 'stretch' ? num(track, 0.01, 20, 1) : null), ['px', 'py', 'pz', 'rx', 'ry', 'rz', 'stretch'])
          : (existing?.tracks ?? {});
      const r: Rig = {
        id: existing?.id ?? uid('r'),
        name,
        kind,
        parts,
        ...(object ? { object } : {}),
        axis,
        pivot,
        zone,
        anchor,
        offset: v3(sr.offset, existing?.offset ?? [0, 0, 0], -100, 100),
        rotation: v3(sr.rotation, existing?.rotation ?? [0, 0, 0], -3600, 3600),
        stretch,
        motion,
        tracks,
      };
      rigs.push(r);
      if (!existing) summary.push(`New ${kind === 'stretch' ? 'stretch' : 'moving part'} "${name}"${motion.length ? ` (${motion.map((m) => m.type).join(', ')})` : ''}`);
      else if (!sameJson({ ...existing, id: 0, tracks: plainTracks(existing.tracks) }, { ...r, id: 0, tracks: plainTracks(r.tracks) })) summary.push(`Rig "${name}" updated`);
    }
    for (const r of doc.rigs ?? []) if (!seen.has(r.name.toLowerCase())) summary.push(`Rig "${r.name}" removed`);
    out.rigs = rigs;
  }

  const surfaces: Surface[] = [];
  const names = new Set<string>();
  for (const [si, ss] of setup.surfaces.entries()) {
    const name = String(ss?.name ?? `Surface ${si + 1}`).trim() || `Surface ${si + 1}`;
    if (names.has(name)) {
      errors.push(`Two Surfaces are named "${name}"; names must be unique.`);
      continue;
    }
    names.add(name);
    unknownFields(`Surface "${name}"`, ss, SURFACE_FIELDS);
    const existing = doc.surfaces.find((s) => s.name === name);
    let parts: SurfacePart[];
    const target = ss.target ?? (existing ? 'existing' : undefined);
    if (target === 'existing' || (!target && existing)) {
      if (!existing) {
        errors.push(`Surface "${name}" uses target "existing", but there is no Surface with that name. Use { "mesh": "…" } to create it.`);
        continue;
      }
      parts = existing.parts;
    } else if (target && typeof target === 'object') {
      const res = ctx.resolveTarget(target);
      if (typeof res === 'string') {
        errors.push(`Surface "${name}": ${res}`);
        continue;
      }
      parts = res;
    } else {
      errors.push(`Surface "${name}" needs a target ("existing" or { "mesh": "…" }).`);
      continue;
    }

    const m = ss.material ?? {};
    const base = existing?.material ?? DEFAULT_MATERIAL;
    const material = {
      baseColor: cssToHex(m.baseColor) ?? base.baseColor,
      baseOpacity: clamp(m.baseOpacity, 0, 1, base.baseOpacity),
      emissive: clamp(m.emissive, 0, 10, base.emissive),
      glass: typeof m.glass === 'boolean' ? m.glass : base.glass,
      roughness: clamp(m.roughness, 0, 1, base.roughness),
      look: LOOKS.includes(m.look as ScreenLook) ? (m.look as ScreenLook) : base.look,
      pixelDensity: clamp(m.pixelDensity, 8, 800, base.pixelDensity),
    };
    const u = ss.uv ?? {};
    const ubase = existing?.uv ?? DEFAULT_UV;
    const uv: UVSettings = {
      projection: PROJECTIONS.includes(u.projection as Projection) ? (u.projection as Projection) : ubase.projection,
      rotation: clamp(u.rotation, -360, 360, ubase.rotation),
      scale: clamp(u.scale, 0.05, 10, ubase.scale),
      offset: Array.isArray(u.offset) && u.offset.length === 2 ? [clamp(u.offset[0], -2, 2, 0), clamp(u.offset[1], -2, 2, 0)] : [...ubase.offset],
      flipU: typeof u.flipU === 'boolean' ? u.flipU : ubase.flipU,
      flipV: typeof u.flipV === 'boolean' ? u.flipV : ubase.flipV,
      axis: ['auto', 'x', 'y', 'z'].includes(u.axis as string) ? (u.axis as UVSettings['axis']) : ubase.axis,
    };

    const layers: Layer[] = [];
    for (const [li, sl] of (Array.isArray(ss.layers) ? ss.layers : []).entries()) {
      const where = `Surface "${name}", layer "${sl?.name ?? li + 1}"`;
      unknownFields(where, sl, LAYER_FIELDS);
      const kind = sl?.kind;
      let assetId: string | undefined;
      let params: Layer['params'];
      let defs: ParamDef[] = [];
      if (kind && isGenerator(kind)) {
        defs = GENERATORS[kind].params;
        params = defaultParams(kind);
        for (const [k, v] of Object.entries(sl.params ?? {})) {
          const def = defs.find((d) => d.key === k);
          if (!def) {
            warnings.push(`${where}: unknown parameter "${k}" for ${kind} was skipped${didYouMean(k, defs.map((d) => d.key))}.`);
            continue;
          }
          if (def.type === 'number') {
            const n = Number(v);
            params[k] = clamp(n, def.min ?? -Infinity, def.max ?? Infinity, Number(def.default));
            // Say when a value was changed: the agent would otherwise believe it got what it asked for.
            if (v === null || v === '' || !Number.isFinite(n)) warnings.push(`${where}: "${k}" must be a number (got ${JSON.stringify(v)}); ${params[k]} used.`);
            else if (params[k] !== n) warnings.push(`${where}: "${k}" ${n} is ${n < (def.min ?? -Infinity) ? 'below the minimum' : 'above the maximum'} ${params[k]}; ${params[k]} used.`);
          }
          else if (def.type === 'bool') params[k] = Boolean(v);
          else if (def.type === 'color') {
            const hex = cssToHex(v);
            if (hex) params[k] = hex;
            else warnings.push(`${where}: "${k}" ${JSON.stringify(v)} is not a colour (use #rrggbb); default used.`);
          } else if (def.type === 'select') {
            const font = k === 'font' ? doc.assets.find((a) => isFontAsset(a) && typeof v === 'string' && a.name.toLowerCase() === v.trim().toLowerCase()) : undefined;
            if (font) params[k] = fontFamilyValue(font.id);
            else if (def.options!.some((o) => o.value === v)) params[k] = String(v);
            // Options can also be given by their label ("Slab serif", "Bold").
            else if (typeof v === 'string' && def.options!.some((o) => o.label.toLowerCase() === v.trim().toLowerCase()))
              params[k] = def.options!.find((o) => o.label.toLowerCase() === v.trim().toLowerCase())!.value;
            else warnings.push(`${where}: "${k}" ${JSON.stringify(v)} must be one of ${def.options!.map((o) => (k === 'font' ? o.label : o.value)).join(', ')}${typeof v === 'string' ? didYouMean(v, def.options!.map((o) => o.value)) : ''}; default used.`);
          } else params[k] = typeof v === 'string' ? v : JSON.stringify(v);
        }
      } else if (kind && MEDIA.has(kind)) {
        const asset = doc.assets.find((a) => a.name === sl.asset);
        if (!asset) {
          warnings.push(`${where}: media layer needs an existing asset (got ${JSON.stringify(sl.asset)}); layer skipped.`);
          continue;
        }
        assetId = asset.id;
        params = { start: 0, speed: 1, trimIn: 0, trimOut: 0, loop: true };
        for (const [k, v] of Object.entries(sl.params ?? {})) if (k in params) params[k] = typeof params[k] === 'boolean' ? Boolean(v) : clamp(Number(v), 0, 600, Number(params[k]));
      } else {
        errors.push(
          kind === undefined
            ? `${where}: no "kind". A new layer needs one: ${GENERATOR_LIST.map((g) => g.kind).join(', ')}.`
            : `${where}: unknown kind ${JSON.stringify(kind)}${didYouMean(String(kind), GENERATOR_LIST.map((g) => g.kind))}. Use one of: ${GENERATOR_LIST.map((g) => g.kind).join(', ')}.`,
        );
        continue;
      }
      let span: LayerSpan | null = null;
      if (sl.span && typeof sl.span === 'object') {
        const start = clampT(sl.span.start ?? 0);
        const end = Math.max(start + 0.01, clamp(sl.span.end ?? duration, 0, duration, duration));
        if (Number(sl.span.start) >= duration) warnings.push(`${where}: span starts at ${sl.span.start} s, at or after the end of the timeline (${duration} s): the layer never shows. Lengthen the timeline or start it earlier.`);
        else if (Number(sl.span.end) > duration) warnings.push(`${where}: span end ${sl.span.end} s is after the end of the timeline; ends at ${duration} s.`);
        span = { start, end, fadeIn: clamp(sl.span.fadeIn, 0, end - start, 0), fadeOut: clamp(sl.span.fadeOut, 0, end - start, 0) };
      }
      const tracks = keysIn(where, sl.keyframes, (track) => {
        if (track === 'visible') return 'bool';
        if (track === 'opacity') return { key: 'opacity', label: 'Opacity', type: 'number', default: 1, min: 0, max: 1 };
        if (track.startsWith('p.')) {
          const def = defs.find((d) => d.key === track.slice(2));
          return def && isAnimatable(def) ? def : null;
        }
        return null;
      }, ['visible', 'opacity', ...defs.filter((d) => isAnimatable(d)).map((d) => `p.${d.key}`)]);
      const motion: Motion[] = [];
      for (const m of Array.isArray(sl.motion) ? sl.motion : []) {
        const info = m && MOTION_INFO[m.type as MotionType];
        if (!info) {
          warnings.push(`${where}: unknown motion ${JSON.stringify(m?.type)} skipped${typeof m?.type === 'string' ? didYouMean(m.type, MOTION_TYPES) : ''}. Use one of: ${MOTION_TYPES.join(', ')}.`);
          continue;
        }
        const mm: Motion = { type: m.type };
        if (m.duration !== undefined) mm.duration = clamp(m.duration, 0.05, 30, 0.5);
        if (m.delay !== undefined) mm.delay = clamp(m.delay, 0, 600, 0);
        if (m.amount !== undefined && info.amount) mm.amount = clamp(m.amount, info.amount.min, info.amount.max, info.amount.default);
        if (m.speed !== undefined) mm.speed = clamp(m.speed, 0.01, 30, 1);
        if (m.direction && ['left', 'right', 'up', 'down'].includes(m.direction)) mm.direction = m.direction;
        if (m.ease && EASES.includes(m.ease)) mm.ease = m.ease;
        if (m.x !== undefined) mm.x = clamp(m.x, -100, 200, 50);
        if (m.y !== undefined) mm.y = clamp(m.y, -100, 200, 50);
        motion.push(mm);
      }
      const audio: AudioLink[] = [];
      for (const a of Array.isArray(sl.audio) ? sl.audio : []) {
        const band = (['level', 'bass', 'mid', 'treble'] as AudioBand[]).includes(a?.band) ? a.band : null;
        const target = typeof a?.target === 'string' ? a.target : '';
        const pdef = target.startsWith('p.') ? defs.find((d) => d.key === target.slice(2)) : undefined;
        if (!band || !(target === 'opacity' || target === 'scale' || pdef?.type === 'number')) {
          warnings.push(`${where}: audio link ${JSON.stringify(a)} skipped. Use band level|bass|mid|treble and target opacity|scale|p.<numeric param>.`);
          continue;
        }
        const lo = pdef?.min ?? (target === 'scale' ? 0 : 0);
        const hi = pdef?.max ?? (target === 'scale' ? 5 : 1);
        const dflt = target === 'scale' ? [1, 1.2] : target === 'opacity' ? [0.3, 1] : [lo, hi];
        audio.push({ band, target: target as AudioLink['target'], min: clamp(a.min, lo, hi, dflt[0]), max: clamp(a.max, lo, hi, dflt[1]) });
      }
      layers.push({
        id: uid('l'),
        motion,
        ...(audio.length ? { audio } : {}),
        name: String(sl.name ?? kind).slice(0, 80),
        kind,
        visible: typeof sl.visible === 'boolean' ? sl.visible : true,
        opacity: clamp(sl.opacity, 0, 1, 1),
        blend: BLENDS.includes(sl.blend as BlendMode) ? (sl.blend as BlendMode) : 'normal',
        ...(layers.length > 0 && (sl.matte === 'alpha' || sl.matte === 'invert') ? { matte: sl.matte } : {}),
        fit: FITS.includes(sl.fit as FitMode) ? (sl.fit as FitMode) : kind === 'image' ? 'fit' : 'fill',
        assetId,
        params,
        tracks,
        span,
      });
    }
    const surfTracks = keysIn(`Surface "${name}"`, ss.keyframes, (track) =>
      track === 'emissive'
        ? { key: 'emissive', label: 'Emissive', type: 'number', default: 1, min: 0, max: 10 }
        : track === 'press'
          ? { key: 'press', label: 'Press', type: 'number', default: 0, min: 0, max: 1 }
          : null,
    );
    surfaces.push({
      id: existing?.id ?? uid('s'),
      name,
      visible: typeof ss.visible === 'boolean' ? ss.visible : true,
      parts,
      uv,
      material,
      resolution: [256, 512, 1024, 2048].includes(Number(ss.resolution)) ? Number(ss.resolution) : existing?.resolution ?? 1024,
      layers,
      tracks: surfTracks,
      ...(ss.pressDepth !== undefined ? { pressDepth: clamp(ss.pressDepth, 0.1, 8, 1.2) } : existing?.pressDepth !== undefined ? { pressDepth: existing.pressDepth } : {}),
    });
    if (!existing) summary.push(`New Surface "${name}" with ${layers.length} layer${layers.length === 1 ? '' : 's'}`);
    else {
      const before = existing.layers.map((l) => `${l.kind}:${l.name}`).join(',');
      const after = layers.map((l) => `${l.kind}:${l.name}`).join(',');
      if (before !== after) summary.push(`"${name}": layers ${existing.layers.map((l) => l.name).join(', ') || '—'} → ${layers.map((l) => l.name).join(', ') || '—'}`);
      else {
        // Compare everything except ids to see whether anything else changed.
        const strip = (x: { layers: Layer[]; tracks: Tracks; material: unknown; uv: unknown; visible: boolean; resolution: number }) =>
          JSON.stringify([x.material, x.uv, x.visible, x.resolution, x.layers.map((l) => [l.name, l.kind, l.visible, l.opacity, l.blend, l.matte ?? null, l.fit, l.assetId ?? null, Object.entries(l.params).sort(), l.span ?? null, l.motion ?? [], l.audio ?? [], Object.entries(l.tracks).sort().map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])])]), Object.fromEntries(Object.entries(x.tracks).map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])]))]);
        if (strip(existing) !== strip({ layers, tracks: surfTracks, material, uv, visible: typeof ss.visible === 'boolean' ? ss.visible : true, resolution: [256, 512, 1024, 2048].includes(Number(ss.resolution)) ? Number(ss.resolution) : existing.resolution }))
          summary.push(`"${name}": settings updated`);
      }
    }
  }
  for (const s of doc.surfaces) if (!names.has(s.name)) summary.push(`Surface "${s.name}" removed`);
  out.surfaces = surfaces;

  if (Array.isArray(setup.scenes)) {
    const scenes: Scene[] = [];
    const ids = new Map<string, string>();
    for (const sc of setup.scenes) {
      if (!sc?.name) continue;
      const id = doc.scenes.find((x) => x.name === sc.name)?.id ?? uid('sc');
      ids.set(sc.name, id);
      const start = clampT(sc.start);
      const tr = sc.transition && typeof sc.transition === 'object' ? sc.transition : null;
      scenes.push({
        id,
        name: String(sc.name),
        start,
        end: Math.max(start + 0.05, clamp(sc.end, 0, duration, duration)),
        loop: sc.loop !== false,
        next: null,
        ...(tr ? { transition: { duration: clamp(tr.duration, 0, 10, 0.6), ease: EASES.includes(tr.ease as EaseName) ? (tr.ease as EaseName) : 'easeInOut' } } : {}),
      });
    }
    setup.scenes.forEach((sc, i) => {
      if (!sc?.next || !scenes[i]) return;
      const id = ids.get(sc.next);
      if (id) scenes[i].next = id;
      else warnings.push(`Scene "${sc.name}": next scene "${sc.next}" does not exist; it will stop at its end.`);
    });
    const before = doc.scenes.map((s) => s.name).join(', ');
    const after = scenes.map((s) => s.name).join(', ');
    if (before !== after) summary.push(`Scenes: ${before || '—'} → ${after || '—'}`);
    out.scenes = scenes;
  }

  if (setup.camera) {
    const shots = Array.isArray(setup.camera.shots) ? setup.camera.shots : [];
    const shotIds = new Map<string, string>();
    const vec = (v: unknown): [number, number, number] | null => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n)) ? (v as [number, number, number]) : null);
    out.shots = [];
    for (const s of shots) {
      const position = vec(s?.position);
      const target = vec(s?.target);
      if (!s?.name || !position || !target) {
        warnings.push(`Camera shot ${JSON.stringify(s?.name)} needs a name, position [x,y,z] and target [x,y,z]; skipped.`);
        continue;
      }
      const id = doc.shots.find((x) => x.name === s.name)?.id ?? uid('c');
      shotIds.set(s.name, id);
      out.shots.push({ id, name: s.name, position, target, fov: clamp(s.fov, 10, 90, 30) });
    }
    out.cameraKeys = (Array.isArray(setup.camera.keys) ? setup.camera.keys : [])
      .filter((k) => {
        const ok = !!k && shotIds.has(k.shot);
        if (!ok) warnings.push(`Camera key at ${k?.t}s references unknown shot ${JSON.stringify(k?.shot)}; skipped.`);
        return ok;
      })
      .map((k) => ({ id: uid('k'), t: clampT(k.t), shotId: shotIds.get(k.shot)!, ease: EASES.includes(k.ease as EaseName) ? (k.ease as EaseName) : 'easeInOut' }))
      .sort((a, b) => a.t - b.t);
    if (out.cameraKeys.length !== doc.cameraKeys.length || out.shots.length !== doc.shots.length) summary.push(`Camera: ${out.shots.length} shots, ${out.cameraKeys.length} keys`);
  }

  if (!summary.length && !errors.length) summary.push('No visible changes.');
  return { doc: errors.length ? doc : out, errors, warnings, summary };
}
