// Document model for a facecast project. Everything here is plain JSON so it can
// be saved, undone and shipped to the standalone HTML viewer.

export type Vec3 = [number, number, number];

export type SampleId = 'handheld' | 'watch' | 'speaker';
export type ModelFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'step';

export type ModelSource =
  | { kind: 'sample'; id: SampleId }
  | { kind: 'file'; assetId: string; name: string; format: ModelFormat };

/** Triangles of one mesh. meshKey is the mesh's index in depth-first traversal order. */
export interface SurfacePart {
  meshKey: number;
  triangles: number[];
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
}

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
  /** Surface-level tracks: 'emissive'. */
  tracks: Tracks;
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
}

export interface Doc {
  version: 1;
  name: string;
  model: ModelSource | null;
  surfaces: Surface[];
  timeline: TimelineSettings;
  shots: CameraShot[];
  cameraKeys: CameraKey[];
  /** Named, activatable sections of the timeline. */
  scenes: Scene[];
  animation: AnimationSettings;
  scene: SceneSettings;
  assets: AssetMeta[];
}
