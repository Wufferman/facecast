// Document model for a facecast project. Everything here is plain JSON so it can
// be saved, undone and shipped to the standalone HTML viewer.

export type Vec3 = [number, number, number];

export type SampleId = 'handheld' | 'watch' | 'speaker' | 'dock';
export type ModelFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'step';

export type ModelSource =
  | { kind: 'sample'; id: SampleId }
  | { kind: 'file'; assetId: string; name: string; format: ModelFormat }
  /** No file: an empty object that other objects hang under, moved and keyed as one. */
  | { kind: 'group'; name: string };

/**
 * Triangles of one mesh. meshKey is the mesh's index in depth-first traversal order
 * within its object; `object` is the object id (missing = the first object, "main").
 */
export interface SurfacePart {
  object?: string;
  meshKey: number;
  triangles: number[];
}

/**
 * A 3D file (or sample) placed in the scene. Each object is normalised to fit a
 * radius-1 sphere standing on the floor, then moved/rotated/scaled by its transform.
 * Tracks: px, py, pz (position), rx, ry, rz (rotation, degrees), scale, visible.
 */
export interface SceneObject {
  id: string;
  name: string;
  source: ModelSource;
  position: Vec3;
  /** Euler rotation in degrees (XYZ). */
  rotation: Vec3;
  scale: number;
  /** Attach to another object: moves, rotates and scales with it. */
  parent: string | null;
  visible: boolean;
  upAxis: 'y' | 'z';
  tracks: Tracks;
  /** A floor, backdrop or stage set: checks don't report it sinking below the floor or overlapping. */
  ground?: boolean;
  /**
   * Old projects only: look changes by mesh or material name. Converted to part materials
   * (`fromFile`) when the project loads; not written any more.
   */
  materials?: Record<string, MaterialOverride>;
  /** Its own turntable: turns about its vertical axis (its parent's up), on top of its rotation. */
  spin?: ObjectSpin;
  /**
   * The file's length unit: the object keeps its real size (scene.unitMm millimetres per scene
   * unit) instead of being fitted to radius 1, so parts of one CAD set keep their relative sizes.
   */
  units?: LengthUnit;
}

export type LengthUnit = 'mm' | 'cm' | 'm' | 'in';
/** Millimetres in one of each unit. */
export const UNIT_MM: Record<LengthUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };

/**
 * Millimetres per scene unit for objects kept at their real size: a round number (1, 2 or 5
 * × 10ⁿ) near the largest one's radius, so it is about 1 scene unit, as fitted objects are.
 * `radiusMm` gives an object's bounding radius in mm (null until loaded).
 */
export function autoUnitMm(objects: SceneObject[], radiusMm: (o: SceneObject) => number | null): number | null {
  let r = 0;
  for (const o of objects) if (o.units) r = Math.max(r, radiusMm(o) ?? 0);
  if (!(r > 0)) return null;
  let best = 1;
  let err = Infinity;
  const k = Math.floor(Math.log10(r));
  for (let e = k - 1; e <= k + 1; e++)
    for (const a of [1, 2, 5]) {
      const c = a * 10 ** e;
      const d = Math.abs(Math.log(r / c));
      if (d < err) [best, err] = [Number(c.toPrecision(3)), d];
    }
  return best;
}

/** `revolutions` turns (negative = clockwise from above) between `start` and `end` (seconds), then holds. */
export interface ObjectSpin {
  revolutions: number;
  start: number;
  end: number;
  /** Missing = 'linear' (an even turntable speed). */
  ease?: EaseName;
}

/** Replaces parts of a model material; what is left out stays as the file has it. */
export interface MaterialOverride {
  color?: string;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  emissive?: string;
  emissiveIntensity?: number;
}

export type Projection = 'planar' | 'box' | 'cylindrical';

export interface UVSettings {
  projection: Projection;
  /** Rotation of the projected image in degrees. */
  rotation: number;
  scale: number;
  offset: [number, number];
  flipU: boolean;
  flipV: boolean;
  /** Cylinder axis for cylindrical projection. */
  axis: 'auto' | 'x' | 'y' | 'z';
  /** Crop: this region of the projected canvas ([x0, y0, x1, y1] in %, y from the top) becomes the whole canvas. */
  window?: [number, number, number, number];
}

/**
 * Where a part material applies: a whole mesh of an object, or only some of its triangles
 * (`triangles`, for models that come as one mesh, like most STL files).
 */
export interface MaterialPart {
  object?: string;
  meshKey: number;
  /** Triangle indices; missing = the whole mesh. */
  triangles?: number[];
}

/**
 * A physical material for parts of the model itself (the body, buttons, the glass), replacing
 * whatever the 3D file had: CAD exports usually come in flat grey. Tracks: color, metalness,
 * roughness, opacity.
 */
export interface PartMaterial {
  id: string;
  name: string;
  parts: MaterialPart[];
  color: string;
  metalness: number;
  roughness: number;
  /** Clear lacquer layer on top (car paint, glossy plastic). */
  clearcoat: number;
  /** Light passing through (glass, clear plastic). */
  transmission: number;
  /** Below 1 the part is see-through without refraction. */
  opacity: number;
  /** Library entry it was made from (informational). */
  preset?: string;
  /**
   * Keep each part's own material from the file (its textures: a PCB's print, a label) and
   * change only the values in `changes`; the others stay as the file has them.
   */
  fromFile?: boolean;
  /** With fromFile: the values set here. */
  changes?: MaterialValueKey[];
  /** Glow colour (hex) and strength; missing = no glow (or the file's, with fromFile). */
  emissive?: string;
  emissiveIntensity?: number;
  tracks: Tracks;
}

export type MaterialValueKey = 'color' | 'metalness' | 'roughness' | 'clearcoat' | 'transmission' | 'opacity';

export type Axis = 'x' | 'y' | 'z';

export type RigMotionType = 'breathe' | 'float' | 'bounce' | 'wiggle' | 'spin' | 'shake';

/** A looping motion on a rig, without keyframes (an idle "alive" feel). */
export interface RigMotion {
  type: RigMotionType;
  /** Strength: breathe = extra stretch (0.2 = 20 %), float/bounce/shake = distance (scene units), wiggle = degrees. */
  amount: number;
  /** Cycles per second (spin: turns per second). */
  speed: number;
  /** Seconds before it starts. */
  delay: number;
}

/**
 * Parts of a model that move over time, without separate 3D files.
 * - 'move': the parts move, turn and stretch (along `axis`) around `pivot` as one piece: a lid,
 *   a dial, a button, a bellows that is its own part.
 * - 'stretch': a zone across the object (between `zone[0]` and `zone[1]` along `axis`) stretches;
 *   what lies beyond it moves along rigidly. Works on one-mesh models (STL): a bellows, a
 *   telescoping antenna, a spring.
 * Coordinates are in the object's own space: radius-1 units, floor at y = 0, before the object's
 * position, rotation and scale. Tracks: px, py, pz, rx, ry, rz (degrees), stretch.
 */
export interface Rig {
  id: string;
  name: string;
  kind: 'move' | 'stretch';
  /** move: the meshes that move. stretch: the parts the zone was measured from (for reference). */
  parts: MaterialPart[];
  /** The object a stretch applies to (missing = the main object). */
  object?: string;
  axis: Axis;
  pivot: Vec3;
  /** stretch: the stretching section along `axis`. */
  zone: [number, number];
  /** stretch: which end stays put. */
  anchor: 'start' | 'center' | 'end';
  offset: Vec3;
  /** Degrees around the pivot (XYZ). */
  rotation: Vec3;
  /** move: scale along the axis; stretch: how much the zone stretches (1 = as modelled). */
  stretch: number;
  motion: RigMotion[];
  tracks: Tracks;
}

export type ScreenLook = 'none' | 'lcd' | 'oled' | 'pixel';

export interface SurfaceMaterial {
  /** Color of the surface where content is transparent. */
  baseColor: string;
  /** Opacity of the base color under the content (0 = see the original model). */
  baseOpacity: number;
  emissive: number;
  glass: boolean;
  roughness: number;
  look: ScreenLook;
  /** Pixels across the longest side for the pixel-grid looks. */
  pixelDensity: number;
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'lighten'
  | 'darken'
  | 'add'
  | 'difference';

export type FitMode = 'fit' | 'fill' | 'stretch';

export type EaseName = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'step' | 'backOut' | 'elasticOut' | 'bounceOut';

export type KeyValue = number | string | boolean;

export interface Keyframe {
  id: string;
  t: number;
  v: KeyValue;
  ease: EaseName;
}

/** Track names: 'visible', 'opacity', or 'p.<paramKey>' for generator parameters. */
export type Tracks = Record<string, Keyframe[]>;

export type MediaKind = 'image' | 'video' | 'gif' | 'lottie';
export type GeneratorKind =
  | 'callout'
  | 'subtitle'
  | 'group'
  | 'shape'
  | 'label'
  | 'icon'
  | 'path'
  | 'pattern'
  | 'touch'
  | 'blink'
  | 'solid'
  | 'gradient'
  | 'breathing'
  | 'text'
  | 'progress'
  | 'spinner'
  | 'waveform'
  | 'bars'
  | 'linechart'
  | 'uimock'
  | 'shader';
export type LayerKind = MediaKind | GeneratorKind;

export type ParamValue = number | string | boolean;

export type MotionType =
  | 'fade-in'
  | 'slide-in'
  | 'pop-in'
  | 'zoom-in'
  | 'wipe-in'
  | 'fade-out'
  | 'slide-out'
  | 'shrink-out'
  | 'pulse'
  | 'breathe'
  | 'spin'
  | 'float'
  | 'bounce'
  | 'shake'
  | 'wiggle'
  | 'blink';

/**
 * A motion preset applied to a whole layer when it is composited. Entrances run from
 * the start of the layer's clip, exits end at the end of the clip, loops repeat.
 */
export interface Motion {
  type: MotionType;
  /** Seconds (entrances/exits). */
  duration?: number;
  /** Seconds after the clip starts (entrances/loops) or before it ends (exits). */
  delay?: number;
  /** Strength; meaning depends on the type (see MOTION_INFO). */
  amount?: number;
  /** Cycles per second (loops). */
  speed?: number;
  /** Movement direction (slide, wipe, float, bounce, spin). */
  direction?: 'left' | 'right' | 'up' | 'down';
  ease?: EaseName;
  /** Pivot for scale/rotation in % of the canvas (default 50, 50). */
  x?: number;
  y?: number;
}

/** When a layer is active on the timeline. Without a span it runs for the whole timeline. */
export interface LayerSpan {
  start: number;
  end: number;
  /** Seconds to fade in after start / out before end. */
  fadeIn: number;
  fadeOut: number;
}

export interface Layer {
  id: string;
  name: string;
  kind: LayerKind;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  fit: FitMode;
  assetId?: string;
  params: Record<string, ParamValue>;
  tracks: Tracks;
  /** Active time range; null/undefined = the whole timeline. */
  span?: LayerSpan | null;
  /** Motion presets, combined (e.g. pop-in + float). */
  motion?: Motion[];
  /**
   * Track matte: the layer directly below shapes this one and is not drawn itself.
   * 'alpha' shows this layer where the matte is opaque; 'invert' where it is transparent.
   */
  matte?: MatteMode | null;
  /** Values driven by the soundtrack (audio-reactive). */
  audio?: AudioLink[];
  /** Screen Surfaces: keep the layer's x/y on this object or Surface as it moves in the frame. */
  follow?: string;
  /** With follow: offset from the followed point, % of the frame [x, y]. */
  followOffset?: [number, number];
  /**
   * A point to follow, in scene units: on the followed object (its own space, so it moves and
   * turns with it), or in the world without follow. A callout's leader line ends there.
   */
  anchor?: Vec3;
  /** Hidden while something is in front of the followed point (seen from the camera). */
  occlude?: boolean;
  /** Screen Surfaces: show the layer only in frames of these shapes (per-format captions). */
  aspects?: FrameShape[];
  /** Generated from this screen state (by a play); rebuilt from the state, not edited here. */
  fromState?: string;
  /**
   * Group layers (a precomp): the state Surface whose layers this layer plays as one clip,
   * on its own clock (from the layer's span start, plus params.offset).
   */
  group?: string;
}

export type FrameShape = 'landscape' | 'portrait' | 'square';

/** Frequency bands of the soundtrack analysis. */
export type AudioBand = 'level' | 'bass' | 'mid' | 'treble';

/**
 * Drives a value from the soundtrack: value = min + (max − min) × band loudness (0–1).
 * target: 'opacity' (multiplies the layer opacity), 'scale' (around the centre) or
 * 'p.<param>' for any numeric generator parameter.
 */
export interface AudioLink {
  band: AudioBand;
  target: string;
  min: number;
  max: number;
}

/**
 * Compact loudness analysis of the soundtrack, stored in the project so audio-reactive
 * visuals work everywhere (exports, viewers) without the audio file or Web Audio.
 * Each band is a base64 string of 8-bit values sampled `rate` times per second.
 */
export interface AudioEnvelope {
  rate: number;
  /** Overall loudness. */
  level: string;
  /** Spectrum: AUDIO_BANDS log-spaced bands from ~40 Hz to ~16 kHz, interleaved per frame. */
  spectrum: string;
  bands: number;
}

/** How the soundtrack reaches viewers (.facecast for <facecast-viewer>, HTML export). */
export type AudioDelivery = 'embed' | 'link' | 'none';

export interface Soundtrack {
  /** The audio file in the project (original compressed format). */
  assetId: string | null;
  name: string;
  /** Length of the audio in seconds. */
  duration: number;
  /** Timeline time where the audio starts (may be negative to skip an intro). */
  offset: number;
  /** 0–1. */
  volume: number;
  /** Embed the file, link to `url`, or leave it out; audio-reactive visuals work in every case. */
  delivery: AudioDelivery;
  /** Public URL of the audio, for delivery 'link'. */
  url: string;
  envelope: AudioEnvelope | null;
}

export type MatteMode = 'alpha' | 'invert';

export interface Surface {
  id: string;
  name: string;
  visible: boolean;
  parts: SurfacePart[];
  uv: UVSettings;
  material: SurfaceMaterial;
  /** Texture size in pixels along the longest side. */
  resolution: number;
  layers: Layer[];
  /** Surface-level tracks: 'emissive', 'press' (0 = up, 1 = pressed in). */
  tracks: Tracks;
  /** How far a physical press pushes the part in, in % of the model size (default 1.2). */
  pressDepth?: number;
  /**
   * Drawn over the whole frame instead of on faces (captions, titles, logos): pinned to the
   * picture, unlit and in exact colours. Has no parts.
   */
  screen?: boolean;
  /**
   * A screen state (boot, ready, result…): a reusable set of layers that is not drawn itself
   * but played on other Surfaces. Has no parts.
   */
  state?: boolean;
  /** Screen states this Surface plays, in time order; their layers are drawn below its own. */
  plays?: StatePlay[];
}

export type StateTransitionType = 'cut' | 'fade' | 'slide' | 'push';

/** A screen state playing on a Surface from `at` until the next one starts. */
export interface StatePlay {
  /** Id of the state Surface. */
  state: string;
  at: number;
  /** How it replaces the state before it: slide = in over it, push = both move (a swipe). */
  transition?: { type: StateTransitionType; duration: number; direction?: 'left' | 'right' | 'up' | 'down' };
}

export interface CameraShot {
  id: string;
  name: string;
  position: Vec3;
  target: Vec3;
  fov: number;
  /** Degrees; positive turns the picture clockwise (0 = upright). */
  roll?: number;
  /** The point in sharp focus with depth of field (missing = the target). */
  focus?: Vec3;
}

/**
 * How the camera travels from a key to the next: 'orbit' swings round the target (keeps its
 * distance, the default), 'linear' moves in a straight line (a dolly or push), 'spline' flows
 * through the neighbouring keys' shots on a smooth curve.
 */
export type CameraPath = 'orbit' | 'linear' | 'spline';
export const CAMERA_PATHS: CameraPath[] = ['orbit', 'linear', 'spline'];

export interface CameraKey {
  id: string;
  t: number;
  shotId: string;
  ease: EaseName;
  /** Missing = 'orbit'. */
  path?: CameraPath;
}

export type BackgroundMode = 'solid' | 'gradient' | 'transparent';

/**
 * An extra light. Positions are in scene units (models have radius 1, standing on y = 0).
 * Intensity doesn't fall off with distance (like the key light); about 1 matches the key.
 */
export interface StageLight {
  name: string;
  /** spot: a cone at `target`; point: all round; directional: parallel rays from `position` towards `target`; area: a soft rectangular panel facing `target` (lights only lit materials, no shadows). */
  type: 'spot' | 'point' | 'directional' | 'area';
  color: string;
  intensity: number;
  position: Vec3;
  /** What it points at (spot, directional, area; default the scene centre). */
  target?: Vec3;
  /** Spot cone, degrees (default 30). */
  angle?: number;
  /** Area panel width and height (default 1 × 1). */
  size?: [number, number];
}

/** The built-in key light (it casts the ground shadow). */
export interface KeyLight {
  /** Missing = white. */
  color?: string;
  /** Multiplies the light (default 1; it also follows envIntensity). */
  intensity?: number;
  /** Where it shines from, relative to the scene centre (default [1.5, 6, 2.5]: high, front right). */
  direction?: Vec3;
}

/**
 * What the model stands on. 'shadow': only its shadow, over whatever is behind (the default).
 * 'infinite': a coloured floor that fades into the background towards the horizon.
 * 'cyclorama': a floor that curves up into a wall behind the model (at −z), with no visible seam.
 */
export interface FloorSettings {
  type: 'shadow' | 'infinite' | 'cyclorama';
  /** Floor colour; missing = the background's bottom colour, so floor and background meet without an edge. */
  color?: string;
  /** Darkness of the key light's soft shadow, 0–1 (default 0.32). */
  shadow?: number;
  /** Contact shadow: a dark, tighter shadow right where objects touch the floor, 0–1 (default 0 = off). */
  contact?: number;
}
/** 'none' shows colours as given (white background stays white, brand colours stay exact). */
export type ToneMapping = 'aces' | 'agx' | 'neutral' | 'none';

export interface SceneSettings {
  background: BackgroundMode;
  color: string;
  color2: string;
  envIntensity: number;
  /** Asset id of a custom equirectangular HDR/EXR environment, or null for the built-in studio. */
  hdri: string | null;
  exposure: number;
  /** Missing = 'aces'. */
  toneMapping?: ToneMapping;
  shadow: boolean;
  /** Missing = { type: 'shadow' }. */
  floor?: FloorSettings;
  /** Which model axis points up. CAD files are often Z-up. */
  upAxis: 'y' | 'z';
  /** Real size: millimetres per scene unit, for objects with file units (set from the first one). */
  unitMm?: number;
  bloom: { enabled: boolean; strength: number; radius: number; threshold: number };
  /**
   * Depth of field: sharp around the shot's focus point (its target unless it sets one),
   * blurring what is nearer or farther. strength = bokeh size (0–10), range = depth kept sharp
   * (scene units; models have radius 1).
   */
  dof?: { enabled: boolean; strength: number; range: number };
  key?: KeyLight;
  lights?: StageLight[];
  /** Animated stage: exposure, envIntensity, color, color2, bloom (strength), key, light.<name>.intensity / .color. */
  tracks?: Tracks;
}

export interface AnimationSettings {
  turntable: { enabled: boolean; revolutions: number };
  clip: string | null;
  clipSpeed: number;
}

export interface TimelineSettings {
  duration: number;
  fps: number;
  loop: boolean;
}

export interface AssetMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
}

/**
 * A named section of the timeline that viewers can activate (e.g. with a button):
 * "Idle", "Incoming call", "Charging"…
 */
export interface Scene {
  id: string;
  name: string;
  start: number;
  end: number;
  /** Loop inside the scene; otherwise continue with `next` or stop at the end. */
  loop: boolean;
  next: string | null;
  /**
   * How the scene blends in when it is activated (button, link, previous scene ending): from
   * whatever is on screen into the scene's own animation. Missing = 0.6 s ease-in-out; 0 = cut.
   */
  transition?: { duration: number; ease: EaseName };
}

/** One subtitle: shown from start to end (timeline seconds); \n breaks lines. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

export interface CaptionStyle {
  /** Text height, % of the frame's short side (default 4.5). */
  size?: number;
  position?: 'bottom' | 'top';
  color?: string;
  /** Box behind the text; null = none (default a dark box). */
  background?: string | null;
  backgroundOpacity?: number;
}

export interface Captions {
  cues: Cue[];
  /** Drawn into renders and exports (otherwise only exported as a file). */
  burnIn?: boolean;
  style?: CaptionStyle;
}

/** One piece of an edit list: a scene, optionally trimmed, or a range of the timeline. */
export interface EditCut {
  /** Scene id; `from` / `to` trim it (seconds from the scene's start). */
  scene?: string;
  from?: number;
  to?: number;
  /** A range of the timeline (seconds), when no scene is given. */
  start?: number;
  end?: number;
}

/**
 * How a frame of another shape is filled. 'crop': the same vertical view (a narrower frame
 * cuts the sides). 'fit': everything a 16:9 frame shows stays in (a taller frame adds room).
 */
export type Reframe = 'crop' | 'fit';

/** A cut-down: pieces of the timeline played back to back, rendered as one video. */
export interface EditList {
  id: string;
  name: string;
  cuts: EditCut[];
  /** Output size in px (e.g. 1080×1920 for a vertical version); missing = the export's. */
  size?: [number, number];
  reframe?: Reframe;
}

export interface Doc {
  version: 1;
  name: string;
  /** @deprecated Kept in sync with objects[0].source for older readers; use `objects`. */
  model: ModelSource | null;
  /** All 3D objects in the scene; the first one is the main object. */
  objects: SceneObject[];
  surfaces: Surface[];
  /** Materials of the model's own parts (missing in older projects = none). */
  materials?: PartMaterial[];
  /** Parts that move or stretch over time (missing in older projects = none). */
  rigs?: Rig[];
  timeline: TimelineSettings;
  shots: CameraShot[];
  cameraKeys: CameraKey[];
  /** Named, activatable sections of the timeline. */
  scenes: Scene[];
  /** Cut-downs (30 s / 15 s / 6 s …): scenes picked into a new running order, without copies. */
  edits?: EditList[];
  /** Subtitles for sound-off viewing: burned into renders and/or exported as SRT / WebVTT. */
  captions?: Captions;
  animation: AnimationSettings;
  scene: SceneSettings;
  assets: AssetMeta[];
  /** Background audio, optional. */
  audio?: Soundtrack | null;
  /** How copies for viewers are saved: editable, or view-only (locked), optionally to some sites. */
  publish?: { viewOnly: boolean; domains: string[] };
  /** What the user wants made, for an agent (the Guide). */
  brief?: Brief;
}

/** A 3D file or reference image the user gave the agent in the Guide, with what it is. */
export interface BriefFile {
  id: string;
  assetId: string;
  name: string;
  kind: 'model' | 'image';
  note: string;
}

/** A question an agent asked the user in the Guide. */
export interface BriefQuestion {
  id: string;
  question: string;
  /** Why it matters (shown under the question). */
  why?: string;
  /** Answers to pick from; the user can still write their own. */
  options?: string[];
  answer?: string;
}

/** The Guide: the story, the deliverables and the files, for an agent to build from. */
export interface Brief {
  story: string;
  /** Seconds, 0 = not set. */
  duration: number;
  /** Aspect ratios wanted, e.g. "16:9", "9:16". */
  formats: string[];
  /** Brand, colours, fonts, mood, music. */
  style: string;
  files: BriefFile[];
  questions: BriefQuestion[];
}
