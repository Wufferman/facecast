/**
 * "facecast-setup": a compact, AI-friendly JSON description of a project's
 * Surfaces, layers, clips, keyframes, scenes, camera and look — everything
 * except geometry and binary assets. Used to hand the setup to an AI agent and
 * apply its answer back.
 */
import { CAMERA_PATHS } from '../types';
import type {
  KeyLight,
  StageLight,
  CameraPath,
  CaptionStyle,
  Cue,
  EditCut,
  EditList,
  FloorSettings,
  AudioBand,
  AudioLink,
  BlendMode,
  Doc,
  EaseName,
  FitMode,
  FrameShape,
  MaterialOverride,
  Keyframe,
  KeyValue,
  Layer,
  LayerKind,
  Motion,
  MotionType,
  LayerSpan,
  Projection,
  Scene,
  StatePlay,
  StateTransitionType,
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
import { LIGHTING_PRESETS, SHADOW_OPACITY, stageTrack, stageTrackNames } from './stage';
import { DEFAULT_UV } from './uv';
import { EASES } from './easing';
import { cssToHex } from './color';
import { didYouMean } from './suggest';
import { uid } from './ids';
import { editLength, editPieces } from './edits';
import { parseCaptions } from './captions';
import { expandStates } from './states';
import { MOTION_INFO, MOTION_TYPES } from '../content/motion';
import { fontAssetOf, fontFamilyValue, isFontAsset } from '../content/fonts';
import { FONT_OPTIONS } from '../content/typography';

export const SETUP_FORMAT = 'facecast-setup';

export type Facing = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

/** Where a Surface sits on the model. */
export type SetupTarget =
  | 'existing'
  /** The frame itself: captions and HUD drawn over the picture, unlit and exact in colour. */
  | 'screen'
  /** A screen state: layers other Surfaces play (not drawn itself). */
  | 'state'
  | {
      /** Mesh name (see the model description). */
      mesh: string;
      /** Object name, when several objects have a mesh with this name. */
      object?: string;
      /** Only faces pointing this way (default: the whole mesh). */
      facing?: Facing | [number, number, number];
      /** Degrees of tolerance for `facing` (default 25). */
      tolerance?: number;
      /** Leave out faces another part lies on top of (glass under a bezel). */
      uncovered?: boolean;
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
  /** Screen Surfaces: keep this layer's x/y on an object or Surface (by name) as it moves in the frame. */
  follow?: string | null;
  /** Screen Surfaces: % of the frame added to the followed point. */
  followOffset?: [number, number];
  anchor?: [number, number, number];
  occlude?: boolean;
  /** Screen Surfaces: only in frames of these shapes. */
  aspects?: FrameShape[];
  /** Screen Surfaces: size in pixels of a 1080 px short side (sets params.size). */
  sizePx?: number;
  /** Group layers: the state Surface (by name) whose layers this layer plays as one clip. */
  group?: string;
  /**
   * Group layers: names of layers of this Surface to move into a new state Surface (named by
   * `group`, or after this layer) that this layer then plays: grouping in one call.
   */
  gather?: string[];
}

export interface SetupSurface {
  name: string;
  target?: SetupTarget;
  visible?: boolean;
  resolution?: number;
  material?: Partial<Surface['material']>;
  uv?: Partial<Omit<UVSettings, 'offset' | 'window'>> & { offset?: [number, number]; window?: [number, number, number, number] | null; fit?: 'visible' };
  layers: SetupLayer[];
  /** Surface tracks: emissive, press (0 = up, 1 = pressed in). */
  keyframes?: Record<string, SetupKey[]>;
  /** Physical press travel in % of the model size (default 1.2). */
  pressDepth?: number;
  /** Screen states played on this Surface: { state (name), at (s), transition }. */
  plays?: { state: string; at: number; transition?: { type: string; duration?: number; direction?: string } | string | null }[];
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

/** A cut-down: scenes (names, or { scene, from, to } to trim) or { start, end } timeline ranges, in order. */
export interface SetupEdit {
  name: string;
  cuts: (string | { scene?: string; from?: number; to?: number; start?: number; end?: number })[];
  size?: [number, number] | null;
  reframe?: 'crop' | 'fit';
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
  /** Shown only from start to end (s): shorthand for the visible keys. */
  visible_range?: [number, number];
  /** A floor, backdrop or stage set (checks ignore it sinking or overlapping). */
  ground?: boolean;
  /** Mesh or material name → look changes; null removes one (or all). */
  materials?: Record<string, MaterialOverride | null> | null;
  /** Makes this a group of these objects (created when the name is new): they keep their place and move with it. */
  group?: string[];
  /** Its own turntable; null stops it. */
  spin?: { revolutions?: number; start?: number; end?: number; ease?: EaseName } | null;
}

export interface SetupCamera {
  shots?: { name: string; position: [number, number, number]; target: [number, number, number]; fov?: number; roll?: number; focus?: [number, number, number] | null }[];
  keys?: { t: number; shot: string; ease?: EaseName; cut?: boolean; path?: CameraPath }[];
}

export interface Setup {
  format: typeof SETUP_FORMAT;
  version: 1;
  name?: string;
  timeline?: Partial<Doc['timeline']>;
  scene?: Partial<Omit<Doc['scene'], 'hdri' | 'bloom' | 'tracks' | 'floor' | 'dof' | 'key' | 'lights'>> & {
    preset?: string;
    key?: Partial<KeyLight> | null;
    lights?: Partial<StageLight>[] | Record<string, Partial<StageLight> | null> | null;
    bloom?: Partial<Doc['scene']['bloom']>;
    dof?: Partial<NonNullable<Doc['scene']['dof']>> | null;
    floor?: (Partial<Omit<FloorSettings, 'color'>> & { color?: string | null }) | null;
    keyframes?: Record<string, SetupKey[]> | null;
  };
  animation?: { turntable?: Partial<Doc['animation']['turntable']>; clip?: string | null; clipSpeed?: number };
  /** 3D objects in the scene (position/animate them; leave out to keep them as they are). */
  objects?: SetupObject[];
  surfaces: SetupSurface[];
  scenes?: SetupScene[];
  edits?: SetupEdit[];
  /** Subtitles: cues, or SRT / WebVTT text in "srt"; null removes them. */
  captions?: { cues?: { start: number; end: number; text: string }[]; srt?: string; burnIn?: boolean; style?: CaptionStyle } | null;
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
  /** The file's material: its name and base colour, e.g. "pcb_green #2e7d32". */
  material?: string;
  /** Hidden internal part (not visible from outside). */
  internal?: boolean;
}

export interface ModelInfo {
  name: string;
  meshes: MeshInfo[];
  objects?: { name: string; file: string; parent: string | null }[];
  /** Canvas aspect (width / height) of each existing Surface, for precise layouts. */
  surfaces?: { name: string; aspect: number | "frame" }[];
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
    scene: (({ tracks, ...rest }) => ({ ...structuredClone(rest), ...(keysOut(tracks ?? {}) ? { keyframes: keysOut(tracks ?? {}) } : {}) }))(scene),
    animation: structuredClone(doc.animation),
    objects: (doc.objects ?? []).map((o) => ({
      name: o.name,
      position: o.position.map(r3) as [number, number, number],
      rotation: o.rotation.map(r3) as [number, number, number],
      scale: r3(o.scale),
      visible: o.visible,
      parent: (doc.objects ?? []).find((p) => p.id === o.parent)?.name ?? null,
      keyframes: keysOut(o.tracks ?? {}),
      ...(o.ground ? { ground: true } : {}),
      ...(o.materials && Object.keys(o.materials).length ? { materials: structuredClone(o.materials) } : {}),
      ...(o.spin ? { spin: { ...o.spin } } : {}),
      ...(o.source.kind === 'group' ? { group: (doc.objects ?? []).filter((m) => m.parent === o.id).map((m) => m.name) } : {}),
    })),
    surfaces: doc.surfaces.map((s) => ({
      name: s.name,
      target: s.screen ? ('screen' as const) : s.state ? ('state' as const) : ('existing' as const),
      visible: s.visible,
      resolution: s.resolution,
      material: { ...s.material },
      uv: { ...s.uv, offset: [...s.uv.offset] as [number, number] },
      ...(s.plays?.length
        ? {
            plays: s.plays.map((p) => ({
              state: doc.surfaces.find((x) => x.id === p.state)?.name ?? '',
              at: r3(p.at),
              ...(p.transition && p.transition.type !== 'cut' ? { transition: { ...p.transition } } : {}),
            })),
          }
        : {}),
      // Layers that plays generate are rebuilt from the states, not listed.
      layers: s.layers.filter((l) => !l.fromState).map((l) => ({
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
        ...(l.follow ? { follow: l.follow, ...(l.followOffset ? { followOffset: [...l.followOffset] as [number, number] } : {}) } : {}),
        ...(l.anchor ? { anchor: l.anchor.map(r3) as [number, number, number] } : {}),
        ...(l.occlude ? { occlude: true } : {}),
        ...(l.aspects?.length ? { aspects: [...l.aspects] } : {}),
        ...(l.kind === 'group' && doc.surfaces.some((x) => x.id === l.group) ? { group: doc.surfaces.find((x) => x.id === l.group)!.name } : {}),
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
    ...(doc.edits?.length
      ? {
          edits: doc.edits.map((e) => ({
            name: e.name,
            cuts: e.cuts.map((c) => {
              if (!c.scene) return { start: r3(c.start ?? 0), end: r3(c.end ?? 0) };
              const scene = sceneName.get(c.scene) ?? '';
              return c.from === undefined && c.to === undefined ? scene : { scene, ...(c.from !== undefined ? { from: r3(c.from) } : {}), ...(c.to !== undefined ? { to: r3(c.to) } : {}) };
            }),
            ...(e.size ? { size: e.size } : {}),
            ...(e.reframe ? { reframe: e.reframe } : {}),
          })),
        }
      : {}),
    ...(doc.captions
      ? {
          captions: {
            cues: doc.captions.cues.map((c) => ({ start: r3(c.start), end: r3(c.end), text: c.text })),
            ...(doc.captions.burnIn ? { burnIn: true } : {}),
            ...(doc.captions.style && Object.keys(doc.captions.style).length ? { style: { ...doc.captions.style } } : {}),
          },
        }
      : {}),
    camera: {
      shots: doc.shots.map((s) => ({ name: s.name, position: s.position.map(r3) as [number, number, number], target: s.target.map(r3) as [number, number, number], fov: r3(s.fov), ...(s.roll ? { roll: r3(s.roll) } : {}), ...(s.focus ? { focus: s.focus.map(r3) as [number, number, number] } : {}) })),
      keys: doc.cameraKeys.map((k) => ({ t: r3(k.t), shot: shotName.get(k.shotId) ?? '', ease: k.ease, ...(k.path && k.path !== 'orbit' ? { path: k.path } : {}) })),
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

Top level: \`{ "format": "facecast-setup", "version": 1, "name", "timeline", "scene", "animation", "surfaces": [...], "scenes": [...], "camera" }\`.

- **timeline**: \`duration\` (seconds), \`fps\` (24/25/30/50/60), \`loop\` (bool).
- **scene**: \`background\` ("gradient" | "solid" | "transparent"), \`color\`, \`color2\` (hex), \`envIntensity\` (0–3), \`exposure\` (0.2–3), \`toneMapping\` ("aces" default, dims whites and shifts strong colours | "agx" | "neutral" | "none": exact colours, white stays white), \`shadow\` (bool), \`floor\`: { \`type\` ("shadow": only the shadow, default | "infinite": a floor fading into the background | "cyclorama": floor curving up into a wall behind, at −z), \`color\` (default: the background's bottom colour, seamless), \`shadow\` 0–1 (0.32), \`contact\` 0–1 (dark shadow where objects touch; 0) }, \`upAxis\` ("y" | "z"), \`bloom\`: { \`enabled\`, \`strength\` 0–4, \`threshold\` 0–2 (only pixels brighter than this glow), \`radius\` 0–1 }. \`dof\` (depth of field): { \`enabled\`, \`strength\` 0–10, \`range\` (depth kept sharp) }, sharp at each shot's \`focus\` [x,y,z] (default its target; keys blend it: rack focus). \`preset\`, \`key\`, \`lights\` (topic "lighting"). \`keyframes\`: tracks \`exposure\`, \`envIntensity\`, \`color\`, \`color2\`, \`bloom\` (strength) animate the stage.
- **animation**: \`turntable\`: { \`enabled\`, \`revolutions\` (per timeline, may be negative) }, \`clip\` (glTF clip name or null), \`clipSpeed\`.

**Objects** — the 3D files in the scene (you can move and animate them, not add new ones). Each is scaled to fit a sphere of radius 1 and stands on the floor at its position:
- \`name\` (existing object), \`position\` [x, y, z] in scene units (1 ≈ the object's radius; y is up, 0 = floor), \`rotation\` [x, y, z] in degrees, \`scale\` (1 = as loaded), \`visible\`, \`parent\` (name of an object to attach to: it then moves, turns and scales with the parent, and its position is relative to the parent), \`keyframes\`: tracks \`px\`, \`py\`, \`pz\`, \`rx\`, \`ry\`, \`rz\`, \`scale\`, \`visible\`. \`visible_range\` [start, end]: shown only then. \`ground\`: true for a floor or backdrop (checks ignore it). \`materials\`: { "<mesh or material name>": { \`color\`, \`roughness\`, \`metalness\`, \`opacity\`, \`emissive\` (hex), \`emissiveIntensity\` } } restyles parts of the file (null restores one). \`spin\`: { \`revolutions\` (−: clockwise), \`start\`, \`end\` (s; default the whole timeline), \`ease\` (linear) } turns just this object (or group) about its vertical axis; null stops it. \`group\`: [object names] makes this object a group of them (a new name creates it at their middle): they keep their place and move, turn and scale with it; their positions become relative to it.
- Animate objects together: e.g. a phone sliding onto a charger (\`px\` keys), a lid opening (\`rx\`), a device dropping in (\`py\` from 2 to 0, ease "easeOut"), earbuds attached to their case (\`parent\`). The turntable spins everything; \`spin\` turns one object or group.
- Inserting one object into another (a card into a slot, a plug into a socket, a watch onto a dock): give the inserted object its final, seated \`position\`/\`rotation\` as the last keys, and start it outside along the insertion axis (e.g. 1–1.5 × its size above for a top slot). For a natural move, add a key where it is lined up just outside the opening (same rotation as seated), hold it ~0.1 s, then push straight in with "easeInOut"; the first key may come from the side, tilted 15–25°. Attaching it to the receiving object (\`parent\`) makes the axes follow that object.

**Surface** — an area of the model showing content:
- \`name\` (unique), \`target\`: \`"existing"\` (keep the faces of the existing Surface with this name) or \`{ "mesh": "<mesh name>" }\` (whole mesh) or \`{ "mesh": "<mesh name>", "facing": "front" | "back" | "left" | "right" | "top" | "bottom", "tolerance": 25 }\` (only the faces of that mesh pointing that way; front = towards the default camera, +z). With several objects, mesh names read "Object › Mesh" (or add \`"object": "<name>"\`). Add \`"uncovered": true\` to leave out faces another part lies on (glass under a bezel): the canvas then fits what is visible. \`"screen"\`: captions and HUD over the frame (topic "screen"). Several Surfaces can lie on the same faces (a colour over the whole shell, then a logo with \`baseOpacity\` 0 on its top): a later Surface in the list draws over an earlier one, and transparent canvas shows the one below. A \`facing\` filter fits the canvas to the faces it keeps, so layer positions (% of the canvas) change with it; inspect warns about layers left where there are no faces. \`"state"\`: a reusable screen state (boot, ready, result…), played by other Surfaces' \`plays\`, or the contents of a group layer (precomp) (topic "composing").
- \`visible\` (bool), \`resolution\` (max texture px: 256/512/1024/2048).
- \`material\`: \`baseColor\` (hex, shown where layers are transparent — the "screen off" colour), \`baseOpacity\` (0–1; 0 lets the original model show through), \`emissive\` (0–10; how strongly the content glows; screens ~1.5, LEDs 3–5), \`glass\` (bool, glossy cover), \`roughness\` (0–1), \`look\` ("none" | "lcd" | "oled" | "pixel"), \`pixelDensity\` (pixels across, for the looks).
- \`uv\`: \`projection\` ("planar": onto the best-fit plane, up = world up, or away from the camera on up/down faces | "box" | "cylindrical" around \`axis\`), \`rotation\` (degrees, + turns content clockwise; 90 makes a wide canvas tall, apply_setup reports the new aspect), \`scale\` (both axes, about the centre; 2 = content twice as big), \`offset\` [u, v] (canvas fractions, + moves content right / up), \`flipU\`, \`flipV\`. \`window\` [x0, y0, x1, y1] (% of the canvas, y down) crops: that region becomes the whole canvas. \`"fit": "visible"\` sets the window to what no other part covers (a bezel); inspect reports covered canvas. To put a logo at a spot on a part, don't guess: place_on_mesh gives the canvas x/y and rotation for a scene point or a frame spot (and can move the layer there).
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

**Edits** (cut-downs, e.g. 30 s / 15 s / 6 s, without copying anything): \`edits\`: [{ "name", "cuts": ["<scene>" | { "scene", "from", "to" } (trimmed: s from the scene's start) | { "start", "end" } (a timeline range)], "size": [w, h] (e.g. [1080, 1920]), "reframe": "crop" (default: same height of view, sides cut) | "fit" (all of the 16:9 width stays in) }], played back to back. A name like "15s" is checked against the length. render_frame \`edit\` shows each cut; export_video \`edit\` / \`edits\` renders them.

**Captions** (subtitles for sound-off viewing): \`captions\`: { "cues": [{ "start", "end", "text" (\\n breaks a line) }] or "srt": "<SRT or WebVTT text>", "burnIn" (bool: drawn into renders and exports), "style": { "size" (% of the short side, 4.5), "position" ("bottom" | "top"), "color", "background" (box colour, null for none), "backgroundOpacity" } }; null removes them. export_captions writes .srt / .vtt (also timed for an edit list).

**Camera**: \`shots\`: [{ "name", "position": [x, y, z], "target": [x, y, z], "fov" (degrees), "roll" (degrees, + turns the picture clockwise) }] in scene units; \`keys\`: [{ "t", "shot": "<shot name>", "ease", "path", "cut" }] — a key's ease shapes the move away from it, its \`path\` how it travels: "orbit" (default), "linear" (straight dolly), "spline" (smooth curve through the neighbouring shots; middle keys "ease": "linear" flow through). \`"cut": true\` jumps to the key's shot. In a patch, edit keys by time: \`"keys": { "4.5": { "shot": "Close" }, "7": null }\`; shots merge by name. Leave camera as-is unless asked; to just look, give render_frame or inspect a \`camera\`.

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


- **Screen states** (a UI library for the device): design each screen once as a Surface with \`"target": "state"\` (layers as usual, timed from the state's start; not drawn itself), then let any Surface play them: \`"plays": [{ "state": "Boot", "at": 0 }, { "state": "Ready", "at": 3, "transition": "push-left" }]\`. A state shows until the next starts. Transitions: "cut", "fade", "slide" (in over the old), "push" (both move, a swipe), with -left/-right/-up/-down, or { "type", "duration" (0.4), "direction" }. The playing Surface's own layers (status bar, finger) draw on top. Editing a state updates every Surface playing it. render_frame with \`surface\` set to a state shows it flat (time = seconds into the state).
- **Groups (precomps)**: a layer \`"kind": "group"\` with \`"group": "<state name>"\` plays that state's layers as one clip: its own \`span\`, \`motion\`, opacity, keyframes, and params \`x\`, \`y\` (centre, %), \`scale\` (%), \`rotation\`, \`offset\` (s into the contents when the layer starts), \`speed\`, \`loop\` (s, 0 = off). The contents run on the group's clock from its span start. Several group layers can play the same contents (a "final screen" copy is one more layer). To group existing layers in one call: \`{ "Intro": { "kind": "group", "gather": ["Title [1]", "Logo [1]"] } }\` moves them into a new state named after the layer (or \`group\`) and puts the group where the topmost of them was; their timing is unchanged.`;
  const touch = `### Touches on screens
- Layer kind **touch** draws a fingertip that approaches, presses at \`x\`, \`y\` (% of canvas), holds for \`hold\` seconds and lifts with a ripple, at \`at\` seconds after the layer clip starts. Set \`toX\`/\`toY\` for a swipe (it glides during \`hold\`), or \`swipe\` ("left" | "right" | "up" | "down", as seen on the device even when the canvas is turned by uv rotation) with \`distance\` (% of the short side); \`style\` "hand" draws a finger that stays upright on the device, \`repeat\` to tap every N seconds. Put it on top of the screen layers, at the position of the button being pressed.
- Choreograph cause and effect: the touch at the button's position, then the button reacting (motion "pulse" or a colour keyframe) and the next screen appearing (a clip starting ~0.15 s after the tap, with an entrance motion).

`;
  const tips = `### Generator tips
- Status LEDs: kind "blink" (mode "blink" | "pulse" | "double"), surface emissive 3–5, glass false.
- Charging / standby: kind "breathing".
- Screens: kind "uimock" (its \`template\` param is a JSON string with \`theme\` and \`rows\`: types title, text, value, bar, chart, button, status, divider, spacer; values may be \`{ "from", "to", "decimals", "mode": "ramp" | "noise" }\` and text may use {time} and {battery}), or "text", "gradient", "bars", "linechart", "progress".
- Glow comes from emissive × bright content; it only blooms above the bloom threshold.
`;
  const screen = `### Screen Surfaces (captions, HUD, callouts)
- \`"target": "screen"\`: the canvas is the frame itself, drawn over the finished picture: never lit, blurred, bloomed or tone-mapped, so colours are exact and text stays sharp. Layer layout is the same (x, y in % of the frame; sizes in % of its short side). Several screen Surfaces stack in list order.
- Per layer: \`sizePx\` sets \`size\` in pixels of a 1080 px short side (exact for label, shape, icon; text sizes by height). \`aspects\`: ["landscape" | "portrait" | "square"] shows the layer only in frames of those shapes, e.g. one caption layout per export format. \`follow\`: an object or Surface name; the layer's x, y track its centre in the frame, plus \`followOffset\` [dx, dy] (%): labels that stay on a moving part. \`anchor\` [x, y, z]: a point on the followed object instead of its centre (its own scene units; turns with it), or in the world without follow. \`occlude\`: true hides the layer while the point is behind something.
- **Callouts** (kind "callout"): a label at x, y with a leader line to toX, toY; with follow/anchor the line ends on that 3D point as the camera moves (the label stays put, or keeps \`followOffset\` from the point), and it hides when the point leaves the frame. \`draw\` 0 → 100 draws the line, then the text. Line: \`line\` (colour), \`lineWidth\`, \`lineStyle\` "solid" | "dashed" | "dotted", \`shape\` "elbow" | "straight" | "curve", \`marker\` "dot" | "ring" | "arrow" | "none" (\`dot\` = its size), \`elbow\`/\`shelf\` (level stretch under the label), \`glow\`. E.g. \`{ "kind": "callout", "follow": "Phone", "anchor": [0.3, 1.6, 0.1], "occlude": true, "params": { "text": "48 MP camera", "x": 75, "y": 20 } }\`.
- inspect and render_frame measure them like any Surface (px = frame pixels at 1080p).
- A dip to black or white between scenes: a full-frame rect keyed in \`opacity\`.

`;
  const lighting = `### Lighting
- \`scene.preset\`: "product white" (white, soft, light shadow), "studio dark" (dark gradient, cool rim), "dramatic" (black, side key, two rims), "soft" (bright, low contrast). Expands into scene values; fields next to it win.
- \`scene.key\`: the built-in key light that casts the shadow: { \`color\`, \`intensity\` (×, default 1), \`direction\` [x, y, z] from the scene centre, y > 0 (default [1.5, 6, 2.5]) }.
- \`scene.lights\`: extra lights [{ \`name\`, \`type\` "spot" | "point" | "directional" | "area", \`color\`, \`intensity\` (about 1 matches the key), \`position\` [x, y, z], \`target\` (default the centre), \`angle\` (spot cone °, 30), \`size\` [w, h] (area) }]. No falloff, no shadows. A rim light: a spot behind and above the model, aimed at it. In a patch: \`"lights": { "Rim": { "intensity": 2 }, "Fill": null }\`.
- Keyframes (\`scene.keyframes\`): \`key\` (intensity), \`keyColor\`, \`light.<name>.intensity\`, \`light.<name>.color\`. Scene transitions blend lights by name.

`;
  return { gen, head, tail, composing, touch, tips, screen, lighting };
}

const vec3Of = (v: unknown): [number, number, number] | null => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n)) ? ([...v] as [number, number, number]) : null);

/** Markdown reference of everything a setup can contain. */
export function setupReference(): string {
  const r = referenceParts();
  return `${r.head}${GENERATOR_LIST.map(r.gen).join('\n')}\n${r.tail}${r.composing}${r.touch}${r.screen}${r.lighting}${r.tips}`;
}

/** Topics of the reference besides the generator kinds. */
export const REFERENCE_TOPICS = ['composing', 'touch', 'screen', 'lighting', 'tips', 'all'] as const;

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
    want.has('composing') ? r.composing : '',
    want.has('touch') ? r.touch : '',
    want.has('screen') ? r.screen : '',
    want.has('lighting') ? r.lighting : '',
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
      return `| ${m.name} | ${m.triangles} | ${m.center.map(r3).join(', ')} | ${m.size.map(r3).join(' × ')} | ${facing || '—'} |${m.internal ? ' internal (hidden) |' : ' |'}`;
    })
    .join('\n');
  return `### The model: ${model.name}

Scene units: each object is scaled to fit a sphere of radius 1 and stands on the floor (y = 0) at its position; +y is up, +z faces the default camera ("front"). Mesh positions below include the objects' current placement.
${model.objects && model.objects.length > 1 ? `Objects: ${model.objects.map((o) => `"${o.name}" (${o.file}${o.parent ? `, attached to "${o.parent}"` : ''})`).join(', ')}.` : ''}

| Mesh | Triangles | Centre (x, y, z) | Size (x × y × z) | Faces pointing | Notes |
|---|---|---|---|---|---|
${meshes}

${model.surfaces?.length ? `Surface canvases (aspect = width / height, use it for basic-layer layouts): ${model.surfaces.map((s) => (s.aspect === 'frame' ? `"${s.name}" = the frame (screen)` : `"${s.name}" ${r3(s.aspect)}${s.aspect < 0.95 ? ' (portrait)' : s.aspect > 1.05 ? ' (landscape)' : ' (square)'}`)).join(', ')}. New Surfaces get the aspect of their faces.\n` : ''}${model.soundtrack ? `Soundtrack: "${model.soundtrack.name}", ${r3(model.soundtrack.duration)} s, starting at ${r3(model.soundtrack.offset)} s on the timeline. Layers can react to it (see "audio" links).\n` : ''}Animation clips: ${model.clips.length ? model.clips.map((c) => `"${c}"`).join(', ') : 'none'}.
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
const nameKey = (x: string) => String(x).trim().toLowerCase();

/** Creates the groups a setup names that don't exist yet, at the middle of their members, on the floor. */
function createGroups(objects: Doc['objects'], given: SetupObject[], warnings: string[], summary: string[]) {
  for (const so of given) {
    if (!so || !Array.isArray(so.group)) continue;
    const g = objects.find((o) => nameKey(o.name) === nameKey(so.name));
    if (g) {
      if (g.source.kind !== 'group') warnings.push(`Object "${so.name}" is a 3D file, not a group: "group" skipped. Pick a new name for the group.`);
      continue;
    }
    const top = so.group.map((m) => objects.find((x) => nameKey(x.name) === nameKey(m))).filter((m): m is Doc['objects'][number] => !!m && !m.parent);
    const mid = (i: number) => Math.round((top.reduce((a, m) => a + m.position[i], 0) / Math.max(1, top.length)) * 1000) / 1000;
    const name = String(so.name).trim().slice(0, 80);
    objects.push({ id: uid('o'), name, source: { kind: 'group', name }, position: [mid(0), 0, mid(2)], rotation: [0, 0, 0], scale: 1, parent: null, visible: true, upAxis: 'y', tracks: {} });
    summary.push(`New group "${name}"`);
  }
}

/** Moves objects in and out of groups without moving them in the scene. */
function groupMembers(objects: Doc['objects'], given: SetupObject[], warnings: string[], summary: string[]) {
  for (const so of given) {
    if (!so || !Array.isArray(so.group)) continue;
    const grp = objects.find((o) => nameKey(o.name) === nameKey(so.name));
    if (!grp || grp.source.kind !== 'group') continue;
    const members: Doc['objects'] = [];
    for (const m of so.group) {
      const o = objects.find((x) => nameKey(x.name) === nameKey(m));
      if (!o) warnings.push(`Group "${so.name}": no object named "${m}".`);
      else if (o !== grp && !members.includes(o)) members.push(o);
    }
    const plain = grp.rotation.every((r) => !r) && grp.scale === 1 && !Object.keys(grp.tracks).length;
    // Positions are relative to the parent: shift them by the group's position, keys too.
    const move = (o: Doc['objects'][number], sign: 1 | -1) => {
      o.position = o.position.map((v, i) => Math.round((v + sign * grp.position[i]) * 10000) / 10000) as [number, number, number];
      for (const [i, ch] of ['px', 'py', 'pz'].entries()) for (const k of o.tracks[ch] ?? []) if (typeof k.v === 'number') k.v = Math.round((k.v + sign * grp.position[i]) * 10000) / 10000;
    };
    const joined: string[] = [];
    for (const m of members) {
      if (m.parent === grp.id) continue;
      if (m.parent) {
        warnings.push(`Group "${grp.name}": "${m.name}" is attached to another object; detach it first ("parent": null).`);
        continue;
      }
      if (isDescendant(objects, grp.id, m.id)) {
        warnings.push(`Group "${grp.name}": "${m.name}" contains the group; skipped.`);
        continue;
      }
      move(m, -1);
      m.parent = grp.id;
      joined.push(m.name);
    }
    const left: string[] = [];
    for (const o of objects)
      if (o.parent === grp.id && !members.includes(o)) {
        move(o, 1);
        o.parent = null;
        left.push(o.name);
      }
    if ((joined.length || left.length) && !plain) warnings.push(`Group "${grp.name}" is turned, scaled or animated: objects moved in or out were shifted by its position only; check their placement.`);
    if (joined.length || left.length) summary.push(`Group "${grp.name}": ${[joined.length && `+ ${joined.join(', ')}`, left.length && `− ${left.join(', ')}`].filter(Boolean).join('; ')}`);
  }
}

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
  resolveTarget(target: Exclude<SetupTarget, 'existing' | 'screen' | 'state'>): SurfacePart[] | string;
  /** The region of a Surface's canvas no other part lies on ([x0, y0, x1, y1] in %), or an error. */
  visibleWindow?(parts: SurfacePart[], uv: UVSettings): [number, number, number, number] | string;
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
const TOP_FIELDS = ['format', 'version', 'name', 'timeline', 'scene', 'animation', 'objects', 'surfaces', 'scenes', 'edits', 'captions', 'camera'] as const;
const SURFACE_FIELDS = ['name', 'target', 'visible', 'resolution', 'material', 'uv', 'layers', 'keyframes', 'pressDepth', 'plays'] as const;
const LAYER_FIELDS = ['name', 'kind', 'visible', 'opacity', 'blend', 'fit', 'matte', 'asset', 'params', 'span', 'keyframes', 'motion', 'audio', 'follow', 'followOffset', 'anchor', 'occlude', 'aspects', 'sizePx', 'group', 'gather'] as const;
const SHAPES: FrameShape[] = ['landscape', 'portrait', 'square'];

const OVERRIDE_FIELDS = ['color', 'roughness', 'metalness', 'opacity', 'emissive', 'emissiveIntensity'] as const;

/** An object's material overrides, checked; undefined when none are left. */
function materialsIn(where: string, given: SetupObject['materials'], warnings: string[]): Record<string, MaterialOverride> | undefined {
  if (!given || typeof given !== 'object') return undefined;
  const out: Record<string, MaterialOverride> = {};
  for (const [name, v] of Object.entries(given)) {
    if (!v || typeof v !== 'object') continue;
    const at = `${where}, material "${name}"`;
    for (const k of Object.keys(v)) if (!(OVERRIDE_FIELDS as readonly string[]).includes(k)) warnings.push(`${at}: unknown field "${k}" ignored${didYouMean(k, OVERRIDE_FIELDS)}.`);
    const o: MaterialOverride = {};
    for (const k of ['color', 'emissive'] as const)
      if (v[k] !== undefined) {
        const hex = cssToHex(v[k]);
        if (hex) o[k] = hex;
        else warnings.push(`${at}: ${k} ${JSON.stringify(v[k])} is not a colour; skipped.`);
      }
    if (v.roughness !== undefined) o.roughness = clamp(v.roughness, 0, 1, 0.5);
    if (v.metalness !== undefined) o.metalness = clamp(v.metalness, 0, 1, 0);
    if (v.opacity !== undefined) o.opacity = clamp(v.opacity, 0, 1, 1);
    if (v.emissiveIntensity !== undefined) o.emissiveIntensity = clamp(v.emissiveIntensity, 0, 20, 1);
    if (Object.keys(o).length) out[name] = o;
  }
  return Object.keys(out).length ? out : undefined;
}

/** follow / followOffset / aspects of a layer; only screen Surfaces have them. */
function screenFields(where: string, sl: SetupLayer, screen: boolean, warnings: string[]): Partial<Layer> {
  if (sl.follow == null && sl.followOffset == null && sl.aspects == null && sl.anchor == null && sl.occlude == null) return {};
  if (!screen) {
    warnings.push(`${where}: follow, anchor and aspects only work on screen Surfaces (target "screen"); skipped.`);
    return {};
  }
  const out: Partial<Layer> = {};
  if (typeof sl.follow === 'string' && sl.follow.trim()) {
    out.follow = sl.follow.trim();
    const o = sl.followOffset;
    if (Array.isArray(o) && o.length === 2) out.followOffset = [clamp(o[0], -100, 100, 0), clamp(o[1], -100, 100, 0)];
  }
  if (sl.anchor != null) {
    const a = vec3Of(sl.anchor);
    if (a) out.anchor = a;
    else warnings.push(`${where}: anchor must be [x, y, z] (scene units, on the followed object); skipped.`);
  }
  if (sl.occlude === true && (out.follow || out.anchor)) out.occlude = true;
  if (Array.isArray(sl.aspects)) {
    const bad = sl.aspects.filter((a) => !SHAPES.includes(a));
    if (bad.length) warnings.push(`${where}: aspects ${bad.join(', ')} are not one of ${SHAPES.join(', ')}.`);
    const ok = SHAPES.filter((a) => sl.aspects!.includes(a));
    if (ok.length && ok.length < 3) out.aspects = ok;
  }
  return out;
}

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
    let s = setup.scene;
    const sc = out.scene;
    if (s.preset !== undefined) {
      const name = String(s.preset).toLowerCase().replace(/[-_]/g, ' ');
      const preset = LIGHTING_PRESETS[name];
      if (!preset) warnings.push(`scene.preset ${JSON.stringify(s.preset)} is not one of ${Object.keys(LIGHTING_PRESETS).map((p) => `"${p}"`).join(', ')}; skipped.`);
      else {
        // The preset's values first; anything else in this scene block overrides them.
        const { preset: _p, ...rest } = s;
        s = { ...structuredClone(preset), ...rest, bloom: { ...preset.bloom, ...rest.bloom } };
        summary.push(`Lighting preset "${name}"`);
      }
    }
    if (s.background && ['gradient', 'solid', 'transparent'].includes(s.background)) sc.background = s.background;
    for (const k of ['color', 'color2'] as const) {
      if (s[k] === undefined) continue;
      const hex = cssToHex(s[k]);
      if (hex) sc[k] = hex;
      else warnings.push(`scene.${k} ${JSON.stringify(s[k])} is not a colour; kept.`);
    }
    if (s.envIntensity !== undefined) sc.envIntensity = clamp(s.envIntensity, 0, 3, sc.envIntensity);
    if (s.exposure !== undefined) sc.exposure = clamp(s.exposure, 0.2, 3, sc.exposure);
    if (s.toneMapping !== undefined) {
      if (['aces', 'agx', 'neutral', 'none'].includes(s.toneMapping as string)) sc.toneMapping = s.toneMapping;
      else warnings.push(`scene.toneMapping ${JSON.stringify(s.toneMapping)} is not one of aces, agx, neutral, none; kept.`);
    }
    if (typeof s.shadow === 'boolean') sc.shadow = s.shadow;
    if (s.floor === null) delete sc.floor;
    else if (s.floor && typeof s.floor === 'object') {
      const f = s.floor;
      const fl: FloorSettings = { ...(sc.floor ?? { type: 'shadow' }) };
      if (f.type !== undefined) {
        if (['shadow', 'infinite', 'cyclorama'].includes(f.type)) fl.type = f.type;
        else warnings.push(`scene.floor.type ${JSON.stringify(f.type)} is not one of shadow, infinite, cyclorama; kept.`);
      }
      if (f.color === null) delete fl.color;
      else if (f.color !== undefined) {
        const hex = cssToHex(f.color);
        if (hex) fl.color = hex;
        else warnings.push(`scene.floor.color ${JSON.stringify(f.color)} is not a colour; kept.`);
      }
      if (f.shadow !== undefined) fl.shadow = clamp(f.shadow, 0, 1, SHADOW_OPACITY);
      if (f.contact !== undefined) fl.contact = clamp(f.contact, 0, 1, 0);
      sc.floor = fl;
      if (!sc.shadow && f.shadow !== undefined) warnings.push('scene.floor.shadow has no effect while scene.shadow is false.');
    }
    if (s.upAxis === 'y' || s.upAxis === 'z') sc.upAxis = s.upAxis;
    if (s.key === null) delete sc.key;
    else if (s.key && typeof s.key === 'object') {
      const k: KeyLight = { ...sc.key };
      if (s.key.color !== undefined) {
        const hex = cssToHex(s.key.color);
        if (hex) k.color = hex;
        else warnings.push(`scene.key.color ${JSON.stringify(s.key.color)} is not a colour; kept.`);
      }
      if (s.key.intensity !== undefined) k.intensity = clamp(s.key.intensity, 0, 10, 1);
      if (s.key.direction !== undefined) {
        const d = vec3Of(s.key.direction);
        if (d && d[1] > 0) k.direction = d;
        else warnings.push('scene.key.direction must be [x, y, z] with y > 0 (from above); kept.');
      }
      sc.key = k;
    }
    if (s.lights === null) delete sc.lights;
    else if (s.lights && typeof s.lights === 'object') {
      const entries: Partial<StageLight>[] = Array.isArray(s.lights)
        ? s.lights
        : Object.entries(s.lights).flatMap(([name, l]) => (l ? [{ ...l, name }] : []));
      const lights: StageLight[] = [];
      for (const l of entries) {
        const name = typeof l?.name === 'string' ? l.name.trim() : '';
        const position = vec3Of(l?.position);
        if (!name || !position) {
          warnings.push(`Light ${JSON.stringify(l?.name)} needs a name and a position [x, y, z]; skipped.`);
          continue;
        }
        const type = (['spot', 'point', 'directional', 'area'] as const).find((t) => t === l.type);
        if (!type) warnings.push(`Light "${name}": type ${JSON.stringify(l.type)} is not one of spot, point, directional, area; it is a spot.`);
        const color = l.color === undefined ? '#ffffff' : cssToHex(l.color);
        if (!color) warnings.push(`Light "${name}": color ${JSON.stringify(l.color)} is not a colour; white.`);
        const target = l.target === undefined ? null : vec3Of(l.target);
        const size = Array.isArray(l.size) && l.size.length === 2 ? ([clamp(l.size[0], 0.01, 50, 1), clamp(l.size[1], 0.01, 50, 1)] as [number, number]) : null;
        lights.push({
          name,
          type: type ?? 'spot',
          color: color ?? '#ffffff',
          intensity: clamp(l.intensity, 0, 50, 1),
          position,
          ...(target ? { target } : {}),
          ...(l.angle !== undefined ? { angle: clamp(l.angle, 1, 179, 30) } : {}),
          ...(size ? { size } : {}),
        });
      }
      if (lights.length) sc.lights = lights;
      else delete sc.lights;
      if (sc.tracks) for (const track of Object.keys(sc.tracks)) if (track.startsWith('light.') && !stageTrack(track, sc)) delete sc.tracks[track];
    }
    if (s.dof === null) delete sc.dof;
    else if (s.dof && typeof s.dof === 'object') {
      const d = { ...(sc.dof ?? { enabled: true, strength: 3, range: 0.4 }) };
      if (typeof s.dof.enabled === 'boolean') d.enabled = s.dof.enabled;
      if (s.dof.strength !== undefined) d.strength = clamp(s.dof.strength, 0, 10, d.strength);
      if (s.dof.range !== undefined) d.range = clamp(s.dof.range, 0.01, 50, d.range);
      sc.dof = d;
    }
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

  if (setup.scene && setup.scene.keyframes !== undefined) {
    const before = JSON.stringify(out.scene.tracks ?? {});
    const tracks = keysIn('Stage', setup.scene.keyframes ?? undefined, (track) => stageTrack(track, out.scene), stageTrackNames(out.scene));
    if (Object.keys(tracks).length) out.scene.tracks = tracks;
    else delete out.scene.tracks;
    const strip = (t: Tracks | undefined) => JSON.stringify(Object.entries(t ?? {}).map(([k, v]) => [k, v.map((x) => [x.t, x.v, x.ease])]));
    if (strip(JSON.parse(before)) !== strip(out.scene.tracks)) summary.push(`Stage: ${out.scene.tracks ? `animated (${Object.keys(out.scene.tracks).join(', ')})` : 'no longer animated'}`);
  }
  if (Array.isArray(setup.objects)) createGroups(out.objects, setup.objects, warnings, summary);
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
      // Keys get new ids on every apply: compare what they do, so only real changes are reported.
      const state = () => JSON.stringify([o.position, o.rotation, o.scale, o.visible, o.parent, !!o.ground, o.materials ?? null, o.spin ?? null, Object.entries(o.tracks).map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])])]);
      const before = state();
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
      const vr = so.visible_range;
      if (vr !== undefined) {
        if (Array.isArray(vr) && vr.length === 2 && vr.every((x) => Number.isFinite(x)) && vr[1] > vr[0]) {
          const [a, b] = [clampT(vr[0]), clampT(vr[1])];
          const keys: Keyframe[] = [];
          if (a > 0) keys.push({ id: uid('k'), t: 0, v: false, ease: 'step' });
          keys.push({ id: uid('k'), t: a, v: true, ease: 'step' });
          if (b < duration) keys.push({ id: uid('k'), t: b, v: false, ease: 'step' });
          o.tracks = { ...o.tracks, visible: keys };
          o.visible = true;
        } else warnings.push(`Object "${so.name}": visible_range needs [start, end] in seconds with end after start; skipped.`);
      }
      if (typeof so.ground === 'boolean') {
        if (so.ground) o.ground = true;
        else delete o.ground;
      }
      if (so.spin === null) delete o.spin;
      else if (so.spin && typeof so.spin === 'object') {
        const sp = so.spin;
        const start = sp.start !== undefined ? clampT(sp.start) : o.spin?.start ?? 0;
        const end = sp.end !== undefined ? clampT(sp.end) : o.spin?.end ?? duration;
        if (end <= start) warnings.push(`Object "${so.name}": spin needs end after start; skipped.`);
        else {
          const ease = sp.ease !== undefined && EASES.includes(sp.ease) ? sp.ease : sp.ease === undefined ? o.spin?.ease : undefined;
          if (sp.ease !== undefined && !EASES.includes(sp.ease)) warnings.push(`Object "${so.name}": spin ease ${JSON.stringify(sp.ease)} is unknown; linear.`);
          o.spin = { revolutions: clamp(sp.revolutions, -50, 50, o.spin?.revolutions ?? 1), start, end, ...(ease && ease !== 'linear' ? { ease } : {}) };
        }
      }
      const looks = o.materials;
      if (so.materials !== undefined) {
        const m = materialsIn(`Object "${so.name}"`, so.materials, warnings);
        if (m) o.materials = m;
        else delete o.materials;
      }
      if (state() !== before) {
        const recoloured = JSON.stringify(looks ?? null) !== JSON.stringify(o.materials ?? null);
        const spin = o.spin ? `, spinning ${o.spin.revolutions} turn${Math.abs(o.spin.revolutions) === 1 ? '' : 's'} ${o.spin.start}–${o.spin.end}s` : '';
        const what = (Object.keys(o.tracks).length ? `animated (${Object.keys(o.tracks).join(', ')})` : 'moved') + spin;
        summary.push(`Object "${o.name}": ${recoloured ? `materials ${o.materials ? Object.keys(o.materials).join(', ') : 'as in the file'}` : what}`);
      }
    }
  }
  if (Array.isArray(setup.objects)) groupMembers(out.objects, setup.objects, warnings, summary);

  const surfaces: Surface[] = [];
  const names = new Set<string>();
  const pendingPlays: [Surface, NonNullable<SetupSurface['plays']>][] = [];
  /** Group layers and the state (by name) each plays, resolved once all Surfaces exist. */
  const pendingGroups: { layer: Layer; comp: string; where: string; host: string }[] = [];
  const setupNames = new Set(setup.surfaces.map((x) => String(x?.name ?? '').trim()));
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
    let screen = target === 'screen' || (target === 'existing' && !!existing?.screen);
    const state = target === 'state' || (target === 'existing' && !!existing?.state) || (!ss.target && !!existing?.state);
    if (target === 'screen' || target === 'state') {
      parts = [];
    } else if (target === 'existing' || (!target && existing)) {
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
      screen = false;
    } else {
      errors.push(`Surface "${name}" needs a target ("existing", "screen", "state" or { "mesh": "…" }).`);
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
    const win = (u as { window?: unknown }).window;
    if (Array.isArray(win) && win.length === 4 && win.every((x) => Number.isFinite(Number(x)))) {
      const [x0, y0, x1, y1] = win.map((x) => clamp(x, -100, 200, 0));
      if (x1 - x0 >= 1 && y1 - y0 >= 1) uv.window = [x0, y0, x1, y1];
      else warnings.push(`Surface "${name}": uv.window needs [x0, y0, x1, y1] with x1 > x0 and y1 > y0; skipped.`);
    } else if (win === undefined && ubase.window) uv.window = [...ubase.window];
    else if (win != null) warnings.push(`Surface "${name}": uv.window needs [x0, y0, x1, y1] in % of the canvas; skipped.`);
    const fit = (u as { fit?: unknown }).fit;
    if (fit === 'visible') {
      delete uv.window;
      const w = ctx.visibleWindow?.(parts, uv);
      if (typeof w === 'string') warnings.push(`Surface "${name}": uv fit "visible": ${w}`);
      else if (w) {
        uv.window = w;
        summary.push(`"${name}": canvas fitted to its visible region x ${w[0]}–${w[2]}% y ${w[1]}–${w[3]}% of the faces`);
      }
    } else if (fit !== undefined) warnings.push(`Surface "${name}": uv fit must be "visible"; skipped.`);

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
        if (sl.sizePx !== undefined) {
          const sizeDef = defs.find((d) => d.key === 'size');
          if (!screen) warnings.push(`${where}: sizePx only works on screen Surfaces (target "screen"); use params.size.`);
          else if (!sizeDef) warnings.push(`${where}: ${kind} has no size, so sizePx was skipped.`);
          else {
            // Sizes are % of the frame's short side (text: of its height, the short side in landscape).
            params.size = clamp(Number(sl.sizePx) / 10.8, sizeDef.min ?? 0, sizeDef.max ?? 1000, Number(params.size));
            if (kind === 'text') warnings.push(`${where}: text sizes are % of the frame height, so sizePx is exact in landscape frames only; "label" sizes by the short side.`);
          }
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
      const grouped = kind === 'group' && (sl.group != null || sl.gather !== undefined);
      if (kind === 'group' && !grouped) warnings.push(`${where}: a group layer needs "group" (a state Surface's name) or "gather" (layers to move into it); it shows nothing yet.`);
      layers.push({
        id: uid('l'),
        motion,
        ...(audio.length ? { audio } : {}),
        ...screenFields(where, sl, screen, warnings),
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
      if (grouped) pendingGroups.push({ layer: layers[layers.length - 1], comp: typeof sl.group === 'string' ? sl.group : '', where, host: name });
    }
    // gather: move the named layers into a new state Surface the group layer plays.
    const gathered: Surface[] = [];
    for (const [li, sl] of (Array.isArray(ss.layers) ? ss.layers : []).entries()) {
      if (sl?.kind !== 'group' || sl.gather === undefined) continue;
      const g = pendingGroups.find((x) => x.host === name && x.layer.name === String(sl.name ?? sl.kind).slice(0, 80));
      if (!g) continue;
      const where = `Surface "${name}", layer "${sl.name ?? li + 1}"`;
      const compName = (typeof sl.group === 'string' && sl.group.trim()) || g.layer.name;
      g.comp = compName;
      if (!Array.isArray(sl.gather) || !sl.gather.length) {
        warnings.push(`${where}: gather needs a list of this Surface's layer names; nothing moved.`);
        continue;
      }
      if (names.has(compName) || setupNames.has(compName) || compName === name) {
        // Gathering into an existing state adds nothing new: the layers stay where they are.
        warnings.push(`${where}: there is already a Surface named "${compName}", so nothing was gathered; pick another "group" name, or drop "gather" to play that state.`);
        continue;
      }
      const pulled: Layer[] = [];
      for (const n of sl.gather) {
        const l = layers.find((x) => x.name === n && x !== g.layer);
        if (!l) warnings.push(`${where}: gather: no layer named "${n}" on "${name}"${didYouMean(String(n), layers.map((x) => x.name))}; skipped.`);
        else if (!pulled.includes(l)) pulled.push(l);
      }
      if (!pulled.length) continue;
      // Like precomposing: the group takes the place of the topmost gathered layer.
      const top = Math.max(...pulled.map((l) => layers.indexOf(l)));
      const kept = layers.filter((l) => l !== g.layer);
      const at = kept.indexOf(layers[top]);
      kept.splice(at + 1, 0, g.layer);
      const order = kept.filter((l) => !pulled.includes(l));
      layers.splice(0, layers.length, ...order);
      // The contents keep their stacking order.
      pulled.sort((a, b) => kept.indexOf(a) - kept.indexOf(b));
      gathered.push({
        id: uid('s'),
        name: compName,
        visible: true,
        parts: [],
        uv: { ...DEFAULT_UV },
        material: { ...DEFAULT_MATERIAL },
        resolution: 1024,
        layers: pulled,
        tracks: {},
        state: true,
      });
      names.add(compName);
      summary.push(`"${name}": ${pulled.length} layer${pulled.length === 1 ? '' : 's'} (${pulled.map((l) => l.name).join(', ')}) gathered into group "${compName}", played by layer "${g.layer.name}"`);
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
      ...(screen ? { screen: true } : {}),
      ...(state ? { state: true } : {}),
      // Plays that this setup doesn't mention stay; resolved below, once all states exist.
      ...(existing?.plays && ss.plays === undefined ? { plays: existing.plays } : {}),
    });
    if (Array.isArray(ss.plays) || ss.plays === null) pendingPlays.push([surfaces[surfaces.length - 1], ss.plays ?? []]);
    surfaces.push(...gathered);
    if (!existing) summary.push(`New ${state ? 'screen state' : 'Surface'} "${name}" with ${layers.length} layer${layers.length === 1 ? '' : 's'}`);
    else {
      const ownBefore = existing.layers.filter((l) => !l.fromState);
      const before = ownBefore.map((l) => `${l.kind}:${l.name}`).join(',');
      const after = layers.map((l) => `${l.kind}:${l.name}`).join(',');
      if (before !== after) summary.push(`"${name}": layers ${ownBefore.map((l) => l.name).join(', ') || '—'} → ${layers.map((l) => l.name).join(', ') || '—'}`);
      else {
        // Compare everything except ids to see whether anything else changed.
        const strip = (x: { layers: Layer[]; tracks: Tracks; material: unknown; uv: unknown; visible: boolean; resolution: number }) =>
          JSON.stringify([x.material, x.uv, x.visible, x.resolution, x.layers.map((l) => [l.name, l.kind, l.visible, l.opacity, l.blend, l.matte ?? null, l.fit, l.assetId ?? null, Object.entries(l.params).sort(), l.span ?? null, l.motion ?? [], l.audio ?? [], Object.entries(l.tracks).sort().map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])])]), Object.fromEntries(Object.entries(x.tracks).map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])]))]);
        if (strip({ ...existing, layers: ownBefore }) !== strip({ layers, tracks: surfTracks, material, uv, visible: typeof ss.visible === 'boolean' ? ss.visible : true, resolution: [256, 512, 1024, 2048].includes(Number(ss.resolution)) ? Number(ss.resolution) : existing.resolution }))
          summary.push(`"${name}": settings updated`);
      }
    }
  }
  for (const s of doc.surfaces) if (!names.has(s.name)) summary.push(`Surface "${s.name}" removed`);
  // Screen states played on Surfaces, by name, in time order.
  for (const [surface, given] of pendingPlays) {
    const plays: StatePlay[] = [];
    const where = `Surface "${surface.name}"`;
    for (const [i, g] of given.entries()) {
      const st = surfaces.find((x) => x.state && x.name.toLowerCase() === String(g?.state ?? '').toLowerCase());
      if (!st) {
        const states = surfaces.filter((x) => x.state).map((x) => x.name);
        warnings.push(`${where}, plays[${i}]: no screen state named "${g?.state}"${states.length ? `${didYouMean(String(g?.state ?? ''), states)}. States: ${states.join(', ')}` : ' (make one: a Surface with "target": "state")'}; skipped.`);
        continue;
      }
      if (st === surface) {
        warnings.push(`${where} can't play itself; skipped.`);
        continue;
      }
      const play: StatePlay = { state: st.id, at: clampT(g.at) };
      // "push-left" is short for { type: "push", direction: "left" }.
      const tr = typeof g.transition === 'string' ? { type: g.transition.split('-')[0], direction: g.transition.split('-')[1] } : g.transition;
      if (tr && typeof tr === 'object') {
        const type = tr.type as StateTransitionType;
        if (!['cut', 'fade', 'slide', 'push'].includes(type)) warnings.push(`${where}, plays[${i}]: transition type "${tr.type}" unknown (cut, fade, slide, push); cut used.`);
        else if (type !== 'cut') {
          const dir = ['left', 'right', 'up', 'down'].includes(String(tr.direction)) ? (tr.direction as 'left') : undefined;
          if (tr.direction !== undefined && !dir) warnings.push(`${where}, plays[${i}]: direction "${tr.direction}" unknown (left, right, up, down); left used.`);
          play.transition = { type, duration: clamp((tr as { duration?: number }).duration, 0.05, 5, 0.4), ...(dir && type !== 'fade' ? { direction: dir } : {}) };
        }
      }
      plays.push(play);
    }
    plays.sort((a, b) => a.at - b.at);
    if (plays.length) surface.plays = plays;
    else delete surface.plays;
    const before = JSON.stringify(doc.surfaces.find((x) => x.id === surface.id)?.plays ?? []);
    if (before !== JSON.stringify(plays))
      summary.push(`"${surface.name}" plays ${plays.map((p) => `${surfaces.find((x) => x.id === p.state)!.name} at ${r3(p.at)} s${p.transition ? ` (${p.transition.type}${p.transition.direction ? ` ${p.transition.direction}` : ''})` : ''}`).join(', ') || 'no states'}`);
  }
  // Group layers: the state Surface each plays.
  for (const g of pendingGroups) {
    if (!g.comp) continue;
    const st = surfaces.find((x) => x.name.toLowerCase() === g.comp.toLowerCase());
    if (!st || !st.state) {
      const states = surfaces.filter((x) => x.state).map((x) => x.name);
      warnings.push(`${g.where}: ${st ? `"${st.name}" is not a state Surface (only a Surface with "target": "state" can be a group's contents)` : `no state Surface named "${g.comp}"${didYouMean(g.comp, states)}`}${states.length ? `. States: ${states.join(', ')}` : ''}; the group shows nothing.`);
      continue;
    }
    const host = surfaces.find((x) => x.name === g.host);
    if (host === st) {
      warnings.push(`${g.where}: a group can't play the Surface it is on; the group shows nothing.`);
      continue;
    }
    g.layer.group = st.id;
  }
  // Surfaces can share faces (a colour over the shell, a logo on its top): say which draws on top,
  // when that is new (new faces, or the two swapped places in the list).
  const onFaces = surfaces.filter((x) => !x.screen && !x.state && x.parts.length);
  const oldIndex = (x: Surface) => doc.surfaces.findIndex((o) => o.id === x.id);
  const fresh = (x: Surface) => {
    const was = doc.surfaces.find((o) => o.id === x.id);
    return !was || JSON.stringify(was.parts) !== JSON.stringify(x.parts);
  };
  const tris = new Map<Surface, Map<string, Set<number>>>();
  const trisOf = (x: Surface) => {
    let m = tris.get(x);
    if (!m) tris.set(x, (m = new Map(x.parts.map((p) => [`${p.object ?? ''}|${p.meshKey}`, new Set(p.triangles)]))));
    return m;
  };
  for (const [i, below] of onFaces.entries()) {
    for (const above of onFaces.slice(i + 1)) {
      const swapped = oldIndex(below) >= 0 && oldIndex(above) >= 0 && oldIndex(below) > oldIndex(above);
      if (!fresh(below) && !fresh(above) && !swapped) continue;
      const mine = trisOf(below);
      const shared = above.parts.some((p) => {
        const set = mine.get(`${p.object ?? ''}|${p.meshKey}`);
        return !!set && p.triangles.some((t) => set.has(t));
      });
      if (shared) summary.push(`"${above.name}" shares faces with "${below.name}" and draws over it (later Surfaces in the list draw on top; transparent canvas shows the one below)`);
    }
  }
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

  // Edit lists, after scenes: their cuts name scenes of this same setup.
  const editsIn = setup.edits as unknown;
  if (Array.isArray(editsIn) || (editsIn && typeof editsIn === 'object')) {
    const given = (Array.isArray(editsIn) ? editsIn : Object.entries(editsIn as Record<string, object | null>).filter(([, v]) => v).map(([name, v]) => ({ ...v, name }))) as SetupEdit[];
    const edits: EditList[] = [];
    for (const e of given) {
      if (!e?.name) continue;
      const where = `Edit "${e.name}"`;
      unknownFields(where, e, ['name', 'cuts', 'size', 'reframe']);
      const cuts: EditCut[] = [];
      for (const c of Array.isArray(e.cuts) ? e.cuts : []) {
        const sceneName = typeof c === 'string' ? c : c && typeof c === 'object' ? c.scene : undefined;
        if (sceneName !== undefined) {
          const lower = String(sceneName).toLowerCase();
          // A scene renamed in the same patch is found by its unchanged time range.
          const was = doc.scenes.find((x) => x.name.toLowerCase() === lower);
          const sc = out.scenes.find((x) => x.name.toLowerCase() === lower) ?? (was ? out.scenes.find((x) => x.start === was.start && x.end === was.end && !doc.scenes.some((y) => y.name === x.name)) : undefined);
          if (!sc) {
            warnings.push(`${where}: no scene named "${sceneName}"${didYouMean(String(sceneName), out.scenes.map((x) => x.name))}; cut skipped.`);
            continue;
          }
          const cut: EditCut = { scene: sc.id };
          if (typeof c === 'object') {
            unknownFields(`${where}, cut "${sc.name}"`, c, ['scene', 'from', 'to']);
            const len = sc.end - sc.start;
            if (Number.isFinite(c.from)) cut.from = clamp(c.from, 0, len, 0);
            if (Number.isFinite(c.to)) cut.to = clamp(c.to, (cut.from ?? 0) + 0.05, len, len);
          }
          cuts.push(cut);
        } else if (c && typeof c === 'object' && Number.isFinite(c.start) && Number.isFinite(c.end)) {
          unknownFields(`${where}, cut`, c, ['start', 'end']);
          const start = clampT(c.start);
          cuts.push({ start, end: Math.max(start + 0.05, clamp(c.end, 0, duration, duration)) });
        } else warnings.push(`${where}: a cut is a scene name, { "scene", "from", "to" } or { "start", "end" }; ${JSON.stringify(c)} skipped.`);
      }
      const size = Array.isArray(e.size) && e.size.length === 2 && e.size.every((v) => Number.isFinite(v)) ? (e.size.map((v) => Math.round(Math.min(3840, Math.max(64, v)))) as [number, number]) : undefined;
      if (e.size && !size) warnings.push(`${where}: size is [width, height] in px; ignored.`);
      if (e.reframe !== undefined && e.reframe !== 'crop' && e.reframe !== 'fit') warnings.push(`${where}: reframe is "crop" or "fit"; "${e.reframe}" ignored.`);
      const list: EditList = {
        id: doc.edits?.find((x) => x.name === e.name)?.id ?? uid('ed'),
        name: String(e.name),
        cuts,
        ...(size ? { size } : {}),
        ...(e.reframe === 'crop' || e.reframe === 'fit' ? { reframe: e.reframe } : {}),
      };
      edits.push(list);
      const pieces = editPieces({ ...out, edits }, list);
      const len = editLength(pieces);
      // A name that says how long it should be ("15s", "6 sec") is checked.
      const want = /(?:^|\D)(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\b/i.exec(list.name)?.[1];
      if (want && Math.abs(len - Number(want)) > 0.25) warnings.push(`${where} runs ${len.toFixed(2)} s, not ${want} s.`);
      const before = JSON.stringify(doc.edits?.find((x) => x.name === list.name) ?? null);
      if (before !== JSON.stringify(list))
        summary.push(`${where}: ${pieces.map((p) => p.label).join(' → ') || 'no cuts'} (${len.toFixed(2)} s${size ? `, ${size[0]}×${size[1]}${list.reframe ? ` ${list.reframe}` : ''}` : ''})`);
    }
    for (const e of doc.edits ?? []) if (!edits.some((x) => x.name === e.name)) summary.push(`Edit "${e.name}" removed`);
    if (edits.length) out.edits = edits;
    else delete out.edits;
  }

  if (setup.captions === null) {
    if (doc.captions) summary.push('Captions removed');
    delete out.captions;
  } else if (setup.captions && typeof setup.captions === 'object') {
    const c = setup.captions;
    unknownFields('captions', c, ['cues', 'srt', 'burnIn', 'style']);
    let cues: Cue[] = [];
    if (typeof c.srt === 'string') {
      cues = parseCaptions(c.srt);
      if (!cues.length) warnings.push('captions.srt: no cues found (SRT or WebVTT text: "00:00:01,000 --> 00:00:03,500" then the text).');
    } else if (Array.isArray(c.cues))
      for (const [i, q] of c.cues.entries()) {
        const start = Number(q?.start);
        const end = Number(q?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || typeof q?.text !== 'string' || !q.text.trim()) {
          warnings.push(`captions.cues[${i}]: needs start < end (s) and text; skipped.`);
          continue;
        }
        cues.push({ start: clampT(start), end: Math.min(duration, end), text: q.text.trim() });
      }
    cues.sort((a, b) => a.start - b.start);
    for (let i = 1; i < cues.length; i++) if (cues[i].start < cues[i - 1].end - 1e-3) warnings.push(`captions: "${cues[i].text.slice(0, 30)}" starts before "${cues[i - 1].text.slice(0, 30)}" ends; only one shows at a time.`);
    const late = cues.filter((q) => q.start >= duration);
    if (late.length) warnings.push(`captions: ${late.length} cue(s) start after the timeline ends (${duration} s).`);
    const style: CaptionStyle = {};
    const st = c.style && typeof c.style === 'object' ? c.style : {};
    unknownFields('captions.style', st, ['size', 'position', 'color', 'background', 'backgroundOpacity']);
    if (Number.isFinite(st.size)) style.size = clamp(st.size, 1, 20, 4.5);
    if (st.position === 'top' || st.position === 'bottom') style.position = st.position;
    const col = (v: unknown) => (typeof v === 'string' ? cssToHex(v) : null);
    if (st.color !== undefined) col(st.color) ? (style.color = col(st.color)!) : warnings.push('captions.style.color: not a colour; ignored.');
    if (st.background === null) style.background = null;
    else if (st.background !== undefined) col(st.background) ? (style.background = col(st.background)!) : warnings.push('captions.style.background: not a colour; ignored.');
    if (Number.isFinite(st.backgroundOpacity)) style.backgroundOpacity = clamp(st.backgroundOpacity, 0, 1, 0.6);
    out.captions = { cues, ...(c.burnIn ? { burnIn: true } : {}), ...(Object.keys(style).length ? { style } : {}) };
    if (JSON.stringify(out.captions) !== JSON.stringify(doc.captions ?? null)) {
      // Fast talkers: more than ~20 characters per second is hard to read.
      const fast = cues.filter((q) => q.text.replace(/\s+/g, ' ').length / (q.end - q.start) > 20);
      if (fast.length) warnings.push(`captions: ${fast.length} cue(s) are on screen too briefly to read (over 20 characters a second), e.g. "${fast[0].text.slice(0, 40)}"; give them more time or fewer words.`);
      summary.push(`Captions: ${cues.length} cue${cues.length === 1 ? '' : 's'}${c.burnIn ? ', burned in' : ' (not burned in: export them with export_captions, or set burnIn)'}`);
    }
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
      const roll = clamp(s.roll, -180, 180, 0);
      const focus = s.focus === undefined || s.focus === null ? null : vec(s.focus);
      if (s.focus && !focus) warnings.push(`Camera shot "${s.name}": focus must be [x, y, z]; it focuses on the target.`);
      out.shots.push({ id, name: s.name, position, target, fov: clamp(s.fov, 10, 90, 30), ...(roll ? { roll } : {}), ...(focus ? { focus } : {}) });
    }
    out.cameraKeys = (Array.isArray(setup.camera.keys) ? setup.camera.keys : [])
      .filter((k) => {
        const ok = !!k && shotIds.has(k.shot);
        if (!ok) warnings.push(`Camera key at ${k?.t}s references unknown shot ${JSON.stringify(k?.shot)}; skipped.`);
        if (ok && k.path !== undefined && k.path !== null && !CAMERA_PATHS.includes(k.path)) warnings.push(`Camera key at ${k.t}s: path ${JSON.stringify(k.path)} is not one of ${CAMERA_PATHS.join(', ')}; it orbits.`);
        return ok;
      })
      .map((k) => ({
        id: uid('k'),
        t: clampT(k.t),
        shotId: shotIds.get(k.shot)!,
        ease: EASES.includes(k.ease as EaseName) ? (k.ease as EaseName) : 'easeInOut',
        ...(k.path && k.path !== 'orbit' && CAMERA_PATHS.includes(k.path) ? { path: k.path } : {}),
        cut: k.cut === true,
      }))
      .sort((a, b) => a.t - b.t)
      // A key's ease shapes the move away from it: a cut to a key holds the key before it.
      .map((k, i, all) => {
        if (all[i + 1]?.cut) k.ease = 'step';
        const { cut: _cut, ...rest } = k;
        return rest;
      });
    if (out.cameraKeys.length !== doc.cameraKeys.length || out.shots.length !== doc.shots.length) summary.push(`Camera: ${out.shots.length} shots, ${out.cameraKeys.length} keys`);
  }

  if (!summary.length && !errors.length) summary.push('No visible changes.');
  // Layers that screen states play on Surfaces, rebuilt for the result.
  if (!errors.length) expandStates(out);
  return { doc: errors.length ? doc : out, errors, warnings, summary };
}
