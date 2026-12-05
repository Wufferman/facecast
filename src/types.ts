// Document model for a facecast project. Everything here is plain JSON so it can
// be saved, undone and shipped to the standalone HTML viewer.

export type Vec3 = [number, number, number];

export type SampleId = 'handheld' | 'watch' | 'speaker' | 'dock';
export type ModelFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'step';

export type ModelSource =
  | { kind: 'sample'; id: SampleId }
  | { kind: 'file'; assetId: string; name: string; format: ModelFormat };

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
  tracks: Tracks;
}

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

export type EaseName = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'step';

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
}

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
}

export interface CameraShot {
  id: string;
  name: string;
  position: Vec3;
  target: Vec3;
  fov: number;
}

export interface CameraKey {
  id: string;
  t: number;
  shotId: string;
  ease: EaseName;
}

export type BackgroundMode = 'solid' | 'gradient' | 'transparent';

export interface SceneSettings {
  background: BackgroundMode;
  color: string;
  color2: string;
  envIntensity: number;
  /** Asset id of a custom equirectangular HDR/EXR environment, or null for the built-in studio. */
  hdri: string | null;
  exposure: number;
  shadow: boolean;
  /** Which model axis points up. CAD files are often Z-up. */
  upAxis: 'y' | 'z';
  bloom: { enabled: boolean; strength: number; radius: number; threshold: number };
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
  animation: AnimationSettings;
  scene: SceneSettings;
  assets: AssetMeta[];
  /** Background audio, optional. */
  audio?: Soundtrack | null;
  /** How copies for viewers are saved: editable, or view-only (locked), optionally to some sites. */
  publish?: { viewOnly: boolean; domains: string[] };
}
