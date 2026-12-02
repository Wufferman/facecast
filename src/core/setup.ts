/**
 * "facecast-setup": a compact, AI-friendly JSON description of a project's
 * Surfaces, layers, clips, keyframes, scenes, camera and look — everything
 * except geometry and binary assets. Used to hand the setup to an AI agent and
 * apply its answer back.
 */
import type {
  BlendMode,
  Doc,
  EaseName,
  FitMode,
  Keyframe,
  KeyValue,
  Layer,
  LayerKind,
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
import { isHexColor } from './color';
import { uid } from './ids';

export const SETUP_FORMAT = 'facecast-setup';

export type Facing = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

/** Where a Surface sits on the model. */
export type SetupTarget =
  | 'existing'
  | {
      /** Mesh name (see the model description). */
      mesh: string;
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
  /** Media layers only: the name of an asset already in the project. */
  asset?: string;
  params?: Record<string, KeyValue>;
  /** When the layer is active; omit or null for the whole timeline. */
  span?: Partial<LayerSpan> | null;
  /** Track name → keys. Tracks: visible, opacity, p.<param>. */
  keyframes?: Record<string, SetupKey[]>;
}

export interface SetupSurface {
  name: string;
  target?: SetupTarget;
  visible?: boolean;
  resolution?: number;
  material?: Partial<Surface['material']>;
  uv?: Partial<Omit<UVSettings, 'offset'>> & { offset?: [number, number] };
  layers: SetupLayer[];
  /** Surface tracks: emissive. */
  keyframes?: Record<string, SetupKey[]>;
}

export interface SetupScene {
  name: string;
  start: number;
  end: number;
  loop?: boolean;
  /** Name of the scene that follows when this one ends (when loop is false). */
  next?: string | null;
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
}

export interface ModelInfo {
  name: string;
  meshes: MeshInfo[];
  clips: string[];
  assets: { name: string; kind: string }[];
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
        fit: l.fit,
        ...(l.assetId ? { asset: assetName(l.assetId) } : {}),
        params: { ...l.params },
        span: l.span ? { ...l.span } : null,
        keyframes: keysOut(l.tracks),
      })),
      keyframes: keysOut(s.tracks),
    })),
    scenes: doc.scenes.map((s) => ({ name: s.name, start: r3(s.start), end: r3(s.end), loop: s.loop, next: s.next ? sceneName.get(s.next) ?? null : null })),
    camera: {
      shots: doc.shots.map((s) => ({ name: s.name, position: s.position.map(r3) as [number, number, number], target: s.target.map(r3) as [number, number, number], fov: r3(s.fov) })),
      keys: doc.cameraKeys.map((k) => ({ t: r3(k.t), shot: shotName.get(k.shotId) ?? '', ease: k.ease })),
    },
  };
}

// ------------------------------------------------------------------ prompt

function paramLine(p: ParamDef): string {
  const parts: string[] = [`\`${p.key}\` (${p.type === 'textarea' || p.type === 'code' ? 'string' : p.type}`];
  if (p.type === 'number' && (p.min !== undefined || p.max !== undefined)) parts.push(` ${p.min ?? '…'}–${p.max ?? '…'}`);
  if (p.type === 'select') parts.push(`: ${p.options!.map((o) => `"${o.value}"`).join(' | ')}`);
  parts.push(`, default ${JSON.stringify(p.type === 'code' || p.type === 'textarea' ? String(p.default).slice(0, 60) + (String(p.default).length > 60 ? '…' : '') : p.default)}`);
  if (isAnimatable(p)) parts.push(', animatable');
  parts.push(')');
  return `${parts.join('')} — ${p.label}${p.hint ? `. ${p.hint}` : ''}`;
}

/** Markdown reference of everything a setup can contain. */
export function setupReference(): string {
  const gens = GENERATOR_LIST.map((g) => `- **${g.kind}** — ${g.description}\n${g.params.map((p) => `  - ${paramLine(p)}`).join('\n')}`).join('\n');
  return `### Setup format reference

Top level: \`{ "format": "facecast-setup", "version": 1, "name", "timeline", "scene", "animation", "surfaces": [...], "scenes": [...], "camera" }\`.

- **timeline**: \`duration\` (seconds), \`fps\` (24/25/30/50/60), \`loop\` (bool).
- **scene**: \`background\` ("gradient" | "solid" | "transparent"), \`color\`, \`color2\` (hex), \`envIntensity\` (0–3), \`exposure\` (0.2–3), \`shadow\` (bool), \`upAxis\` ("y" | "z"), \`bloom\`: { \`enabled\`, \`strength\` 0–4, \`threshold\` 0–2 (only pixels brighter than this glow), \`radius\` 0–1 }.
- **animation**: \`turntable\`: { \`enabled\`, \`revolutions\` (per timeline, may be negative) }, \`clip\` (glTF clip name or null), \`clipSpeed\`.

**Surface** — an area of the model showing content:
- \`name\` (unique), \`target\`: \`"existing"\` (keep the faces of the existing Surface with this name) or \`{ "mesh": "<mesh name>" }\` (whole mesh) or \`{ "mesh": "<mesh name>", "facing": "front" | "back" | "left" | "right" | "top" | "bottom", "tolerance": 25 }\` (only the faces of that mesh pointing that way; front = towards the default camera, +z).
- \`visible\` (bool), \`resolution\` (max texture px: 256/512/1024/2048).
- \`material\`: \`baseColor\` (hex, shown where layers are transparent — the "screen off" colour), \`baseOpacity\` (0–1; 0 lets the original model show through), \`emissive\` (0–10; how strongly the content glows; screens ~1.5, LEDs 3–5), \`glass\` (bool, glossy cover), \`roughness\` (0–1), \`look\` ("none" | "lcd" | "oled" | "pixel"), \`pixelDensity\` (pixels across, for the looks).
- \`uv\`: \`projection\` ("planar" | "box" | "cylindrical"), \`rotation\` (degrees), \`scale\`, \`offset\` [u, v], \`flipU\`, \`flipV\`, \`axis\` ("auto" | "x" | "y" | "z", cylindrical only).
- \`layers\`: bottom layer first (later layers draw on top).
- \`keyframes\`: { "emissive": [keys] }.

**Layer**:
- \`name\`, \`kind\` (a generator below, or a media kind "image" | "video" | "gif" | "lottie" — media only with \`asset\` set to an existing asset name; you cannot add new files).
- \`visible\` (bool), \`opacity\` (0–1), \`blend\` ("normal" | "multiply" | "screen" | "overlay" | "lighten" | "darken" | "add" | "difference"), \`fit\` ("fit" | "fill" | "stretch", media).
- \`params\`: generator parameters (below). Omitted params use the default.
- \`span\`: when the layer is active, \`{ "start": s, "end": s, "fadeIn": s, "fadeOut": s }\`, or null for the whole timeline. Inside the span the generator's own clock starts at 0 (typewriter text starts typing, progress starts filling).
- \`keyframes\`: { "<track>": [ { "t": seconds, "v": value, "ease": "${EASES.join('" | "')}" } ] }. Tracks: "visible" (bool), "opacity" (0–1), "p.<param>" for animatable params (numbers, colours, booleans). Keys use timeline time; "ease" shapes the change towards the next key.
- Media layers also take params \`start\`, \`speed\`, \`trimIn\`, \`trimOut\`, \`loop\`.

**Generators** (\`kind\` and \`params\`):
${gens}

**Scenes** — named timeline sections viewers can switch between with buttons: \`{ "name", "start", "end", "loop" (bool), "next" (name of the scene that follows when loop is false, or null to stop) }\`. Scenes may overlap; effects inside a scene come from the layer spans/keyframes at those times.

**Camera**: \`shots\`: [{ "name", "position": [x, y, z], "target": [x, y, z], "fov" (degrees) }] in scene units; \`keys\`: [{ "t", "shot": "<shot name>", "ease" }] — the camera moves between shots over the timeline. Leave camera as-is unless asked.

### Generator tips
- Status LEDs: kind "blink" (mode "blink" | "pulse" | "double"), surface emissive 3–5, glass false.
- Charging / standby: kind "breathing".
- Screens: kind "uimock" (its \`template\` param is a JSON string with \`theme\` and \`rows\`: types title, text, value, bar, chart, button, status, divider, spacer; values may be \`{ "from", "to", "decimals", "mode": "ramp" | "noise" }\` and text may use {time} and {battery}), or "text", "gradient", "bars", "linechart", "progress".
- Glow comes from emissive × bright content; it only blooms above the bloom threshold.
`;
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

Scene units: the model is scaled to fit a sphere of radius 1 and stands on the floor (y = 0); +y is up, +z faces the default camera ("front").

| Mesh | Triangles | Centre (x, y, z) | Size (x × y × z) | Faces pointing | Notes |
|---|---|---|---|---|---|
${meshes}

Animation clips: ${model.clips.length ? model.clips.map((c) => `"${c}"`).join(', ') : 'none'}.
Assets you may reference in media layers: ${model.assets.length ? model.assets.map((a) => `"${a.name}" (${a.kind})`).join(', ') : 'none'}.`;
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

export interface ApplyContext {
  /** Resolves a mesh target to triangles; returns an error string when it can't. */
  resolveTarget(target: Exclude<SetupTarget, 'existing'>): SurfacePart[] | string;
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
      if (isHexColor(s[k])) sc[k] = s[k] as string;
      else warnings.push(`scene.${k} is not a hex colour; kept.`);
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

  const keysIn = (where: string, raw: Record<string, SetupKey[]> | undefined, allowed: (track: string) => ParamDef | 'number' | 'bool' | null): Tracks => {
    const tracks: Tracks = {};
    if (!raw || typeof raw !== 'object') return tracks;
    for (const [track, keys] of Object.entries(raw)) {
      const kind = allowed(track);
      if (!kind) {
        warnings.push(`${where}: unknown keyframe track "${track}" was skipped.`);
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
        } else if (typeof kind === 'object' && kind.type === 'color' && !isHexColor(v)) {
          warnings.push(`${where}: "${track}" key value ${JSON.stringify(v)} is not a hex colour; skipped.`);
          continue;
        }
        list.push({ id: uid('k'), t: clampT(k.t), v, ease: EASES.includes(k.ease as EaseName) ? (k.ease as EaseName) : 'easeInOut' });
      }
      if (list.length) tracks[track] = list.sort((a, b) => a.t - b.t);
    }
    return tracks;
  };

  const surfaces: Surface[] = [];
  const names = new Set<string>();
  for (const [si, ss] of setup.surfaces.entries()) {
    const name = String(ss?.name ?? `Surface ${si + 1}`).trim() || `Surface ${si + 1}`;
    if (names.has(name)) {
      errors.push(`Two Surfaces are named "${name}"; names must be unique.`);
      continue;
    }
    names.add(name);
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
      baseColor: isHexColor(m.baseColor) ? m.baseColor : base.baseColor,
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
            warnings.push(`${where}: unknown parameter "${k}" for ${kind} was skipped.`);
            continue;
          }
          if (def.type === 'number') params[k] = clamp(Number(v), def.min ?? -Infinity, def.max ?? Infinity, Number(def.default));
          else if (def.type === 'bool') params[k] = Boolean(v);
          else if (def.type === 'color') {
            if (isHexColor(v)) params[k] = v;
            else warnings.push(`${where}: "${k}" must be a hex colour; default used.`);
          } else if (def.type === 'select') {
            if (def.options!.some((o) => o.value === v)) params[k] = String(v);
            else warnings.push(`${where}: "${k}" must be one of ${def.options!.map((o) => o.value).join(', ')}; default used.`);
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
        errors.push(`${where}: unknown kind ${JSON.stringify(kind)}. Use one of: ${GENERATOR_LIST.map((g) => g.kind).join(', ')}.`);
        continue;
      }
      let span: LayerSpan | null = null;
      if (sl.span && typeof sl.span === 'object') {
        const start = clampT(sl.span.start ?? 0);
        const end = Math.max(start + 0.01, clamp(sl.span.end ?? duration, 0, duration, duration));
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
      });
      layers.push({
        id: uid('l'),
        name: String(sl.name ?? kind).slice(0, 80),
        kind,
        visible: typeof sl.visible === 'boolean' ? sl.visible : true,
        opacity: clamp(sl.opacity, 0, 1, 1),
        blend: BLENDS.includes(sl.blend as BlendMode) ? (sl.blend as BlendMode) : 'normal',
        fit: FITS.includes(sl.fit as FitMode) ? (sl.fit as FitMode) : kind === 'image' ? 'fit' : 'fill',
        assetId,
        params,
        tracks,
        span,
      });
    }
    const surfTracks = keysIn(`Surface "${name}"`, ss.keyframes, (track) => (track === 'emissive' ? { key: 'emissive', label: 'Emissive', type: 'number', default: 1, min: 0, max: 10 } : null));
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
    });
    if (!existing) summary.push(`New Surface "${name}" with ${layers.length} layer${layers.length === 1 ? '' : 's'}`);
    else {
      const before = existing.layers.map((l) => `${l.kind}:${l.name}`).join(',');
      const after = layers.map((l) => `${l.kind}:${l.name}`).join(',');
      if (before !== after) summary.push(`"${name}": layers ${existing.layers.map((l) => l.name).join(', ') || '—'} → ${layers.map((l) => l.name).join(', ') || '—'}`);
      else {
        // Compare everything except ids to see whether anything else changed.
        const strip = (x: { layers: Layer[]; tracks: Tracks; material: unknown; uv: unknown; visible: boolean; resolution: number }) =>
          JSON.stringify([x.material, x.uv, x.visible, x.resolution, x.layers.map((l) => ({ ...l, id: 0, tracks: Object.fromEntries(Object.entries(l.tracks).map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])])) })), Object.fromEntries(Object.entries(x.tracks).map(([k, v]) => [k, v.map((kf) => [kf.t, kf.v, kf.ease])]))]);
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
      scenes.push({ id, name: String(sc.name), start, end: Math.max(start + 0.05, clamp(sc.end, 0, duration, duration)), loop: sc.loop !== false, next: null });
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
