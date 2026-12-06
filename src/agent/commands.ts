/**
 * Commands a connected agent can run in the editor (see mcp/facecast-mcp.mjs for the tools
 * that call them). Every change goes through the normal store, so it shows live, is one
 * undo step and is saved like any edit.
 */
import * as A from '../actions';
import { useDoc, undo, redo, newUndoStep, undoGroup } from '../state/store';
import { useUI } from '../state/ui';
import { usePlayhead } from '../state/playhead';
import { engine } from '../three/engine';
import { objectTransformAt } from '../three/sceneObject';
import * as THREE from 'three';
import type { CameraPose } from '../core/timeline';
import { uid } from '../core/ids';
import type { AssetMeta, EditList, SampleId } from '../types';
import { UNIT_MM } from '../types';
import type { CameraMoveKind } from '../core/cameraMoves';
import type { InsertDirection, InsertStyle } from '../core/insertion';
import { changedPaths, diffSetup, mergeNamed, preparePatch, rebaseSetup, summarizePaths } from '../core/setupMerge';
import type { Doc } from '../types';
import { beginCommand, commandLabel, endCommand } from './activity';
import { freezeView } from '../three/viewFreeze';
import { asAuthor, authorLabel, commitPending, holdHistory, restoreVersion, revertChange, useHistory } from '../state/history';

type Params = Record<string, unknown>;
/** Reports progress of a long command to the agent (done of total, optional message). */
export type Progress = (done: number, total?: number, message?: string) => void;
interface Out {
  result: unknown;
  /** Shown in the agent activity list. */
  note?: string;
}

const frames = async () => {
  const { nextFrame } = await import('../export/render');
  await nextFrame();
  await nextFrame();
};
const n = (v: unknown, dflt: number) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);

function objectByName(name: unknown) {
  const doc = useDoc.getState().doc;
  const s = String(name ?? '').toLowerCase();
  const o = doc.objects.find((x) => x.name.toLowerCase() === s || x.id === name) ?? (doc.objects.length === 1 && !s ? doc.objects[0] : undefined);
  if (!o) throw new Error(`No object named "${String(name)}". Objects: ${doc.objects.map((x) => x.name).join(', ')}`);
  return o;
}

async function seek(t: number) {
  usePlayhead.setState({ time: Math.max(0, t), playing: false });
  await frames();
}

/** Waits until every object of the project has loaded in the viewport. */
async function objectsLoaded(ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const doc = useDoc.getState().doc;
    if (doc.objects.every((o) => engine.objects.get(o.id)?.model) && !useUI.getState().loading) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * Everything the next render depends on is in place: models loaded, the engine has the latest
 * document (surfaces rebuilt, fonts and media ready). Renders right after an edit used to catch
 * the scene half-updated.
 */
async function settle(t: number) {
  await objectsLoaded();
  await frames();
  const doc = useDoc.getState().doc;
  engine.syncSurfaces(doc);
  await document.fonts?.ready;
  await engine.prepareFrame(doc, t);
}

let partsCache: { key: string; meshes: unknown } | null = null;

/** The parts table is slow on big models and only changes when models do. */
async function modelParts() {
  const { modelInfo } = await import('../three/aiSetup');
  const doc = useDoc.getState().doc;
  // The material column follows the project's materials (which parts, not their values).
  const mats = (doc.materials ?? []).map((m) => `${m.name}:${m.parts.map((p) => `${p.object ?? ''}.${p.meshKey}.${p.triangles?.length ?? ''}`).join(',')}`).join(';');
  const key = `${engine.modelVersion}|${doc.assets.map((a) => a.id).join(',')}|${mats}`;
  if (partsCache?.key !== key) partsCache = { key, meshes: engine.model ? modelInfo(engine, doc) : null };
  return partsCache.meshes as ReturnType<typeof modelInfo> | null;
}

function encodeImage(canvas: HTMLCanvasElement, png: boolean): Promise<{ data: Uint8Array; mime: string }> {
  const mime = png ? 'image/png' : 'image/jpeg';
  return new Promise((ok, fail) =>
    canvas.toBlob(
      async (b) => (b ? ok({ data: new Uint8Array(await b.arrayBuffer()), mime }) : fail(new Error('Could not encode the image.'))),
      mime,
      0.9,
    ),
  );
}

/**
 * What the agent knows of the project: the setup it last read, plus its own changes since.
 * Whole setups it sends are applied as changes against this, so edits the user makes in the
 * editor between prompts are kept instead of being overwritten.
 */
let agentView: Record<string, unknown> | null = null;
/** True when the running command already updated agentView itself. */
let viewHandled = false;
/** The project right after the agent's last command (to notice the user's edits). */
let lastAgentDoc: Doc | null = null;
/**
 * The full setup the agent knows: its last get_scene plus the effects of its own commands
 * since. get_scene with `since` answers with the changes from this, not the whole project.
 */
let agentFull: Record<string, unknown> | null = null;
/** Version id of the agent's last read; `since` must name it. */
let readVersion = '';
let readCount = 0;
/** Model parts key at the agent's last read: the parts table is resent only when it changed. */
let readPartsKey = '';

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * A camera for one look that changes nothing (render_frame, inspect): an explicit pose, or
 * `frame` to fit named objects and Surfaces (as they are at time t) from a direction.
 * "timeline" / "view" / undefined give null (the usual cameras).
 */
function lookPose(cam: unknown, t: number, aspect: number): CameraPose | null {
  if (!cam || typeof cam !== 'object' || Array.isArray(cam)) return null;
  const c = cam as Record<string, unknown>;
  const v3 = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as [number, number, number]) : null);
  const fov = Math.min(90, Math.max(5, n(c.fov, engine.currentPose().fov)));
  const roll = Math.min(180, Math.max(-180, n(c.roll, 0)));
  if (c.frame !== undefined) {
    const doc = useDoc.getState().doc;
    const names = (Array.isArray(c.frame) ? c.frame : [c.frame]).map(String);
    engine.applyTime(doc, t, { playing: false, followCamera: false });
    const box = new THREE.Box3();
    for (const name of names) {
      const key = name.toLowerCase();
      const o = doc.objects.find((x) => x.name.toLowerCase() === key);
      const s = doc.surfaces.find((x) => x.name.toLowerCase() === key);
      const root = o && engine.objects.get(o.id)?.root;
      if (root) box.expandByObject(root);
      else if (s) for (const m of engine.surfaceOverlays(s.id)) box.expandByObject(m);
      else throw new Error(`Nothing named "${name}" to frame. Objects: ${doc.objects.map((x) => x.name).join(', ')}. Surfaces: ${doc.surfaces.map((x) => x.name).join(', ')}.`);
    }
    if (box.isEmpty()) throw new Error(`${names.join(', ')}: nothing loaded to frame yet.`);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dir = new THREE.Vector3(...(v3(c.from) ?? [0.4, 0.42, 1]));
    if (dir.lengthSq() < 1e-9) dir.set(0, 0, 1);
    dir.normalize();
    // Fit the bounding sphere in the narrower of the two directions, plus padding.
    const vHalf = (fov / 2) * (Math.PI / 180);
    const hHalf = Math.atan(Math.tan(vHalf) * aspect);
    const dist = (Math.max(0.01, sphere.radius) * (1 + Math.min(2, Math.max(-0.5, n(c.padding, 0.1))))) / Math.sin(Math.min(vHalf, hHalf));
    const p = sphere.center.clone().addScaledVector(dir, dist);
    return { position: [r3(p.x), r3(p.y), r3(p.z)], target: [r3(sphere.center.x), r3(sphere.center.y), r3(sphere.center.z)], fov: r3(fov), ...(roll ? { roll } : {}) };
  }
  const position = v3(c.position);
  const target = v3(c.target);
  if (!position || !target) throw new Error('camera: give "timeline", "view", { "position": [x,y,z], "target": [x,y,z], "fov", "roll" } or { "frame": ["<object or Surface>"], "from": [x,y,z], "padding" }.');
  return { position, target, fov, ...(roll ? { roll } : {}) };
}

/**
 * get_scene's filters for big projects: `surfaces` (names) keeps only those Surfaces,
 * `layers: false` lists each Surface's layers by name only. The version still covers the
 * whole project, so a later `since` read works as usual.
 */
function narrowSetup(setup: Record<string, unknown>, p: Params): Record<string, unknown> {
  const pick = Array.isArray(p.surfaces) ? new Set(p.surfaces.map((x) => String(x).toLowerCase())) : null;
  if (!pick && p.layers !== false) return setup;
  let surfaces = (Array.isArray(setup.surfaces) ? setup.surfaces : []) as Record<string, unknown>[];
  const out: Record<string, unknown> = { ...setup };
  if (pick) {
    const missing = [...pick].filter((x) => !surfaces.some((s) => String(s.name).toLowerCase() === x));
    if (missing.length) throw new Error(`No surface named ${missing.map((x) => `"${x}"`).join(', ')}. Surfaces: ${surfaces.map((s) => s.name).join(', ')}`);
    const others = surfaces.filter((s) => !pick.has(String(s.name).toLowerCase())).map((s) => s.name);
    surfaces = surfaces.filter((s) => pick.has(String(s.name).toLowerCase()));
    if (others.length) out.other_surfaces = others;
  }
  if (p.layers === false) surfaces = surfaces.map((s) => ({ ...s, layers: ((s.layers ?? []) as Record<string, unknown>[]).map((l) => `${String(l.name)} (${String(l.kind)})`) }));
  out.surfaces = surfaces;
  return out;
}

/** File bytes from the server: raw from current servers, base64 from older ones. */
function bytesOf(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  const bin = atob(String(data ?? ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const toSetup = async (doc: Doc) => (await import('../core/setup')).docToSetup(doc) as unknown as Record<string, unknown>;

/** inspect's measurements at each time, posed exactly as a render would be. */
async function measure(times: number[], surfaces: string[], aspect: number, followCamera: boolean, progress?: Progress, pose?: CameraPose | null) {
  const { renderFrames } = await import('../export/render');
  const { inspectMoment } = await import('./inspect');
  const doc = useDoc.getState().doc;
  await settle(times[0]);
  const moments: ReturnType<typeof inspectMoment>[] = [];
  await renderFrames(
    {
      width: Math.round(180 * aspect),
      height: 180,
      transparent: false,
      fps: doc.timeline.fps,
      start: times[0],
      frames: times.length,
      times,
      followCamera,
      ...(pose ? { pose } : {}),
      onProgress: times.length > 1 ? (d, total) => progress?.(d, total, `moment ${d} of ${total}`) : undefined,
    },
    (_canvas, _i, t) => {
      moments.push(inspectMoment(useDoc.getState().doc, t, { aspect, surfaces }));
    },
  );
  return moments;
}

/** Warnings apply_setup's check has already reported to the agent. */
const reported = new Set<string>();

/**
 * After an edit: the problems inspect finds on the Surfaces it touched, at a moment their
 * changed layers show (after their clip starts and fades in), so a mistake comes back with
 * the edit instead of needing another call.
 */
/** The Surface lies on other faces, or they are mapped differently. */
const reshaped = (a: Doc['surfaces'][number], b: Doc['surfaces'][number]) => (a.parts !== b.parts || a.uv !== b.uv) && JSON.stringify([a.parts, a.uv]) !== JSON.stringify([b.parts, b.uv]);

async function checkEdit(before: Doc, after: Doc): Promise<string | null> {
  const touched = after.surfaces.filter((s) => {
    const b = before.surfaces.find((x) => x.id === s.id);
    return !b || JSON.stringify(b.layers) !== JSON.stringify(s.layers) || reshaped(b, s);
  });
  if (!touched.length) return null;
  // New faces or UVs move every layer on the canvas: check them all.
  const changed = touched.flatMap((s) => {
    const b = before.surfaces.find((x) => x.id === s.id);
    return s.layers.filter((l) => !b || reshaped(b, s) || !b.layers.some((o) => JSON.stringify(o) === JSON.stringify(l)));
  });
  const d = after.timeline.duration;
  const settleAt = (l: (typeof changed)[number]) => (l.span ? l.span.start + l.span.fadeIn : 0) + Math.max(0, ...(l.motion ?? []).map((m) => (m.delay ?? 0) + (m.duration ?? 0.5)));
  const t = Math.min(d, Math.max(0, ...changed.map(settleAt)) + 0.05);
  const moments = await measure([t], touched.map((s) => s.name), 16 / 9, true);
  const w = moments[0].warnings;
  const at = `at ${Math.round(t * 100) / 100} s`;
  if (!w.length) return `no problems found ${at}`;
  // Problems this check already reported are only counted: the same warnings on every edit
  // cost tokens and hide the new one.
  const fresh = w.filter((x) => !reported.has(x));
  for (const x of fresh) reported.add(x);
  const old = w.length - fresh.length;
  const again = old ? `${old} problem${old === 1 ? '' : 's'} reported before, still there` : '';
  return fresh.length ? `${at}: ${fresh.join('; ')}${again ? ` (+ ${again})` : ''}` : `${at}: no new problems (${again})`;
}

/** One Surface's content, flat and head-on (what is drawn on it, not the 3D view). */
async function renderSurface(p: Params): Promise<Out> {
  const doc = useDoc.getState().doc;
  const s = doc.surfaces.find((x) => x.name.toLowerCase() === String(p.surface).toLowerCase());
  if (!s) throw new Error(`No surface named "${String(p.surface)}". Surfaces: ${doc.surfaces.map((x) => x.name).join(', ')}`);
  // A screen state: its own time (seconds into the state), at the shape of a Surface that plays it.
  const player = s.state ? doc.surfaces.find((x) => x.plays?.some((pl) => pl.state === s.id)) : null;
  const t = s.state ? Math.max(0, n(p.time, 1.5)) : Math.min(doc.timeline.duration, Math.max(0, n(p.time, usePlayhead.getState().time)));
  await settle(s.state ? usePlayhead.getState().time : t);
  const vis = engine.surfaceVisual((player ?? s).id);
  if (!vis && !s.state) throw new Error('The surface is not ready.');
  const { SurfaceCompositor } = await import('../content/compositor');
  const comp = new SurfaceCompositor(engine.media);
  const long = Math.round(Math.min(1024, Math.max(64, n(p.width, 512))));
  const aspect = vis?.aspect || (s.state ? 9 / 19.5 : 1);
  const w = aspect >= 1 ? long : Math.max(16, Math.round(long * aspect));
  const h = aspect >= 1 ? Math.max(16, Math.round(long / aspect)) : long;
  comp.resize(w, h);
  comp.render(s, t, doc.timeline.duration, false);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(comp.canvas, 0, 0);
  comp.dispose();
  const img = await encodeImage(out, p.format === 'png');
  const when = s.state ? `${t.toFixed(2)} s into the state${player ? `, shaped like "${player.name}"` : ''}` : `at ${t.toFixed(2)} s`;
  return { result: { image: img.data, mime: img.mime, message: `"${s.name}" ${when}, flat, ${w}×${h}` }, note: `${s.name} flat` };
}

/** A 3D file the agent imported, placed as asked in the same call (name, position, scale…). */
function placeObject(id: string, p: Params): string {
  const v3 = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as [number, number, number]) : null);
  const doc = useDoc.getState().doc;
  const parent = typeof p.parent === 'string' && p.parent ? objectByName(p.parent).id : undefined;
  const wanted = typeof p.object === 'string' ? p.object.trim().slice(0, 80) : '';
  if (wanted && doc.objects.some((o) => o.id !== id && o.name.toLowerCase() === wanted.toLowerCase())) throw new Error(`An object is already named "${wanted}".`);
  useDoc.getState().mutate((d) => {
    const o = d.objects.find((x) => x.id === id);
    if (!o) return;
    if (wanted) o.name = wanted;
    const pos = v3(p.position);
    const rot = v3(p.rotation);
    if (pos) o.position = pos;
    if (rot) o.rotation = rot;
    if (typeof p.scale === 'number' && p.scale > 0) o.scale = Math.min(100, Math.max(0.01, p.scale));
    if (typeof p.visible === 'boolean') o.visible = p.visible;
    if (parent !== undefined) o.parent = parent;
  });
  return useDoc.getState().doc.objects.find((x) => x.id === id)?.name ?? '';
}

/** An image, video, GIF, Lottie or SVG put on a named Surface: a new layer, or the media of an existing one swapped. */
function mediaToSurface(file: File, kind: Parameters<typeof A.addMediaLayer>[1], surface: string, layer: string): string {
  const doc = useDoc.getState().doc;
  const s = doc.surfaces.find((x) => x.name.toLowerCase() === surface.toLowerCase());
  if (!s) throw new Error(`No surface named "${surface}". Surfaces: ${doc.surfaces.map((x) => x.name).join(', ')}`);
  const existing = layer ? s.layers.find((l) => l.name.toLowerCase() === layer.toLowerCase()) : undefined;
  if (existing && existing.kind !== kind) throw new Error(`Layer "${existing.name}" on "${s.name}" is a ${existing.kind} layer; ${file.name} needs a ${kind} layer. Pick another layer name.`);
  const ui = useUI.getState();
  if (existing) {
    const id = A.replaceLayerMedia(s.id, existing.id, file);
    ui.selectSurface(s.id, id);
    return existing.name;
  }
  ui.selectSurface(s.id, null);
  A.addMediaLayer(file, kind);
  const id = useUI.getState().selectedLayerId;
  if (layer && id) useDoc.getState().updateSurface(s.id, (x) => void (x.layers.find((l) => l.id === id)!.name = layer.slice(0, 80)));
  return useDoc.getState().doc.surfaces.find((x) => x.id === s.id)?.layers.find((l) => l.id === id)?.name ?? '';
}

/** Reference images from the Guide on one labelled sheet (cells up to 512 px, numbered as in the brief). */
async function referenceSheet(items: { f: { assetId: string; name: string }; i: number }[]) {
  const { getAssetBlob } = await import('../state/assets');
  const bitmaps = await Promise.all(items.map(async ({ f }) => {
    const blob = getAssetBlob(f.assetId);
    return blob ? createImageBitmap(blob).catch(() => null) : null;
  }));
  const cell = items.length === 1 ? 1024 : 512;
  const cols = Math.min(2, items.length);
  const rows = Math.ceil(items.length / cols);
  const canvas = document.createElement('canvas');
  canvas.width = cell * cols;
  canvas.height = cell * rows;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#202020';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  items.forEach(({ f, i }, k) => {
    const x = (k % cols) * cell;
    const y = Math.floor(k / cols) * cell;
    const bm = bitmaps[k];
    if (bm) {
      const sc = Math.min((cell - 8) / bm.width, (cell - 8) / bm.height);
      ctx.drawImage(bm, x + (cell - bm.width * sc) / 2, y + (cell - bm.height * sc) / 2, bm.width * sc, bm.height * sc);
      bm.close();
    }
    const label = `${i + 1} ${f.name}`;
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(0,0,0,.7)';
    ctx.fillRect(x + 4, y + 4, ctx.measureText(label).width + 12, 22);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x + 10, y + 20);
  });
  return encodeImage(canvas, false);
}

/**
 * How much two moments differ, as numbers (a loop's first and last frame, a cut that should
 * match): mean and largest channel difference and the share of pixels that visibly changed.
 */
async function compareFrames(p: Params): Promise<Out> {
  const { renderFrames } = await import('../export/render');
  const doc = useDoc.getState().doc;
  const clampT = (t: number) => Math.min(doc.timeline.duration, Math.max(0, t));
  const times = (p.compare as unknown[]).slice(0, 2).map((t) => clampT(n(t, 0)));
  if (times.length !== 2) throw new Error('compare: give two times, e.g. [0, 5.96].');
  const width = Math.round(Math.min(960, Math.max(64, n(p.width, 480))));
  const height = Math.round(Math.min(960, Math.max(64, n(p.height, 270))));
  await settle(times[0]);
  const pose = lookPose(p.camera, times[0], width / height);
  const px: Uint8ClampedArray[] = [];
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = height;
  const ctx = scratch.getContext('2d', { willReadFrequently: true })!;
  await renderFrames({ width, height, fps: doc.timeline.fps, start: times[0], frames: 2, times, transparent: false, followCamera: p.camera !== 'view', ...(pose ? { pose } : {}) }, (canvas) => {
    ctx.drawImage(canvas, 0, 0, width, height);
    px.push(ctx.getImageData(0, 0, width, height).data);
  });
  const [a, b] = px;
  let sum = 0;
  let max = 0;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    sum += d;
    if (d > max) max = d;
    if (d > 8) changed++;
  }
  const count = a.length / 4;
  const mean = sum / count;
  const share = (changed / count) * 100;
  const verdict = max <= 8 ? 'the same' : share < 0.5 ? 'nearly the same' : share < 5 ? 'slightly different' : 'different';
  return {
    result: { message: `${times[0].toFixed(2)} s vs ${times[1].toFixed(2)} s at ${width}×${height}: ${verdict} (mean difference ${mean.toFixed(2)}/255, largest ${max}/255, ${share.toFixed(1)}% of pixels changed by more than 8/255)` },
    note: `compare: ${verdict}`,
  };
}

/** The project when an atomic batch began (to roll back to). */
let groupStart: Doc | null = null;

const handlers: Record<string, (p: Params, progress?: Progress) => Promise<Out>> = {
  async get_scene(p) {
    const { docToSetup, compactSetup, compactPatch } = await import('../core/setup');
    const doc = useDoc.getState().doc;
    const ui = useUI.getState();
    const surface = doc.surfaces.find((s) => s.id === ui.selectedSurfaceId);
    const selected = {
      object: doc.objects.find((o) => o.id === ui.selectedObjectId)?.name ?? null,
      surface: surface?.name ?? null,
      layer: surface?.layers.find((l) => l.id === ui.selectedLayerId)?.name ?? null,
      faces: ui.selection.reduce((s, p) => s + p.triangles.length, 0),
      facesOn: [...new Set(ui.selection.map((p) => engine.objects.get(p.object ?? doc.objects[0]?.id ?? '')?.meshes[p.meshKey]?.name).filter(Boolean))],
    };
    const ph = usePlayhead.getState();
    const result: Record<string, unknown> = {
      selected,
      playhead: { time: ph.time, playing: ph.playing },
      soundtrack: doc.audio ? { name: doc.audio.name, duration: doc.audio.duration, offset: doc.audio.offset } : null,
      view: engine.camera ? engine.currentPose() : null,
    };
    if (p.detail === 'summary') {
      result.summary = {
        name: doc.name,
        duration: doc.timeline.duration,
        fps: doc.timeline.fps,
        objects: doc.objects.map((o) => o.name),
        surfaces: doc.surfaces.map((s) => ({ name: s.name, layers: s.layers.map((l) => `${l.name} (${l.kind})`) })),
        scenes: doc.scenes.map((s) => ({ name: s.name, start: s.start, end: s.end })),
        cameraKeys: doc.cameraKeys.length,
      };
    } else {
      const full = docToSetup(doc);
      // Changes since the agent's last read (the version it names): only what is new to it.
      const since = typeof p.since === 'string' && p.since === readVersion && agentFull ? agentFull : null;
      if (since) {
        const d = diffSetup(since, full);
        result.changes = d ? compactPatch(d, since as never) : null;
      } else {
        if (typeof p.since === 'string' && p.since) result.since_unknown = `"${p.since}" is not your latest read (or the editor restarted): here is the whole project.`;
        // Values at their defaults are left out: about half the tokens on layered projects.
        result.setup = narrowSetup(compactSetup(full) as unknown as Record<string, unknown>, p);
      }
      agentFull = full as unknown as Record<string, unknown>;
      agentView = compactSetup(full) as unknown as Record<string, unknown>;
      viewHandled = true;
      readVersion = `v${++readCount}`;
      result.version = readVersion;
    }
    const partsKey = `${engine.modelVersion}|${doc.assets.map((a) => a.id).join(',')}`;
    const partsUnchanged = result.changes !== undefined && partsKey === readPartsKey && p.parts === undefined;
    if (p.detail !== 'summary') readPartsKey = partsKey;
    if (partsUnchanged) result.model = 'unchanged';
    else if (p.parts !== false && p.detail !== 'summary') {
      const info = await modelParts();
      if (info) {
        const { partsTable } = await import('../core/partsTable');
        const q = typeof p.parts === 'string' && p.parts ? p.parts.toLowerCase() : '';
        const { meshes, ...rest } = info;
        // Surface aspects change with their faces and uv (rotation turns a landscape canvas
        // portrait): read them now, not from the parts cache, which follows only the 3D files.
        rest.surfaces = doc.surfaces.map((s) => (s.screen ? { name: s.name, aspect: 'frame' } : { name: s.name, aspect: Math.round((engine.surfaceVisual(s.id)?.aspect ?? 1) * 1000) / 1000 }));
        result.model = { ...rest, parts: partsTable(q ? meshes.filter((m) => m.name.toLowerCase().includes(q)) : meshes) };
      } else result.model = null;
    }
    return { result };
  },

  async get_reference(p) {
    const { setupReferenceFor } = await import('../core/setup');
    const topics = Array.isArray(p.topics) ? p.topics.map(String) : typeof p.topics === 'string' ? [p.topics] : [];
    const r = setupReferenceFor(topics);
    return { result: r.unknown.length ? `Unknown topics: ${r.unknown.join(', ')}.\n\n${r.text}` : r.text, note: topics.length ? topics.join(', ') : 'core' };
  },

  async apply_setup(p) {
    const [{ applySetup, docToSetup, compactSetup, parseSetupText, SETUP_FORMAT }, { targetResolver }] = await Promise.all([import('../core/setup'), import('../three/aiSetup')]);
    let setup = p.setup as Record<string, unknown> | string;
    if (typeof setup === 'string') {
      const parsed = parseSetupText(setup);
      if (!parsed.setup) throw new Error(parsed.error ?? 'Could not read the setup.');
      setup = parsed.setup as unknown as Record<string, unknown>;
    }
    const doc = useDoc.getState().doc;
    const current = docToSetup(doc) as unknown as Record<string, unknown>;
    let full = { format: SETUP_FORMAT, version: 1, ...setup } as Record<string, unknown>;
    let kept: string[] = [];
    let conflicts: string[] = [];
    let agentPatch: Record<string, unknown> | null = null;
    // Lists given as objects keyed by name can only be a patch: treat them as one even without patch:true.
    const keyed = ['surfaces', 'objects', 'materials', 'rigs', 'scenes'].some((k) => (setup as Record<string, unknown>)[k] && typeof (setup as Record<string, unknown>)[k] === 'object' && !Array.isArray((setup as Record<string, unknown>)[k]));
    let patchNotes: string[] = [];
    if (p.patch || (keyed && p.replace !== true)) {
      // Misspelled names and lists that would replace whole lists are caught before merging.
      const prep = preparePatch(current, setup as Record<string, unknown>);
      if (prep.errors.length) return { result: { applied: false, summary: [], errors: prep.errors, adjusted: [] }, note: `${prep.errors.length} errors` };
      patchNotes = prep.notes;
      full = { ...(mergeNamed(current, prep.patch) as Record<string, unknown>), format: SETUP_FORMAT, version: 1 };
    }
    else if (agentView && p.replace !== true) {
      // A whole setup, based on what the agent saw: apply only what it changed, on top of the
      // project as it is now (with whatever the user did in the editor meanwhile).
      // The agent saw the compact setup (defaults left out): compare like with like.
      const r = rebaseSetup(agentView, full, compactSetup(current as never) as unknown as Record<string, unknown>);
      full = { ...r.setup, format: SETUP_FORMAT, version: 1 };
      kept = r.userChanges;
      conflicts = r.conflicts;
      agentPatch = r.patch;
    } else if (!Array.isArray(full.surfaces)) full.surfaces = current.surfaces;
    const r = applySetup(doc, full as never, targetResolver(engine));
    const applied = !r.errors.length && !p.dry_run;
    let check: string | null = null;
    const aspectOf = (id: string) => Math.round((engine.surfaceVisual(id)?.aspect ?? 0) * 1000) / 1000;
    const aspectsBefore = new Map(doc.surfaces.map((s) => [s.id, aspectOf(s.id)]));
    if (applied) {
      const next = r.doc;
      useDoc.getState().mutate((d) => void Object.assign(d, structuredClone(next)));
      // New faces or uv (a rotation turns a canvas portrait) change the canvas: sizes in % of
      // its short side change meaning with it.
      engine.syncSurfaces(useDoc.getState().doc);
      for (const s of useDoc.getState().doc.surfaces) {
        const a = aspectOf(s.id);
        const was = aspectsBefore.get(s.id);
        if (a && was !== a) r.summary.push(`"${s.name}" canvas aspect ${was ? `${was} → ` : ''}${a} (${a < 0.95 ? 'portrait' : a > 1.05 ? 'landscape' : 'square'})`);
      }
      const sel = useUI.getState().selectedSurfaceId;
      if (sel && !next.surfaces.some((s) => s.id === sel)) useUI.getState().selectSurface(next.surfaces[0]?.id ?? null);
      if (agentView && agentPatch) {
        agentView = mergeNamed(agentView, agentPatch) as Record<string, unknown>;
        viewHandled = true;
      }
      if (p.check !== false) check = await checkEdit(doc, next).catch(() => null);
    }
    return {
      result: {
        applied,
        summary: r.summary,
        errors: r.errors,
        adjusted: [...patchNotes, ...r.warnings],
        ...(check ? { check } : {}),
        ...(kept.length ? { kept_user_changes: summarizePaths(kept) } : {}),
        ...(conflicts.length ? { conflicts } : {}),
      },
      note: r.errors.length ? `${r.errors.length} errors` : r.summary.slice(0, 2).join('; ') };
  },

  async render_frame(p, progress) {
    const { renderFrames, snapshot } = await import('../export/render');
    const { regionOf } = await import('./inspect');
    const doc = useDoc.getState().doc;
    if (typeof p.surface === 'string') return renderSurface(p);
    if (Array.isArray(p.compare)) return compareFrames(p);
    const clampT = (t: number) => Math.min(doc.timeline.duration, Math.max(0, t));
    let times = (Array.isArray(p.times) && p.times.length ? p.times.slice(0, 16).map((t) => clampT(n(t, 0))) : [clampT(n(p.time, usePlayhead.getState().time))]) as number[];
    // An edit list: times count from the edit's start; by default the middle of each cut.
    let labels: string[] | null = null;
    let edit: EditList | null = null;
    if (typeof p.edit === 'string' && p.edit) {
      const { editPieces, editToTimeline, findEdit } = await import('../core/edits');
      edit = findEdit(doc, p.edit) ?? null;
      if (!edit) throw new Error(`No edit list named "${p.edit}". Edits: ${(doc.edits ?? []).map((x) => x.name).join(', ') || 'none'}`);
      const pieces = editPieces(doc, edit);
      if (!pieces.length) throw new Error(`Edit "${edit.name}" has no cuts that exist.`);
      const starts = pieces.map((_, i) => pieces.slice(0, i).reduce((a, x) => a + x.end - x.start, 0));
      const at: number[] = Array.isArray(p.times) && p.times.length ? p.times.slice(0, 16).map((t) => Math.max(0, n(t, 0))) : typeof p.time === 'number' ? [p.time] : pieces.slice(0, 16).map((x, i) => starts[i] + (x.end - x.start) / 2);
      const mapped = at.map((t) => editToTimeline(pieces, t));
      times = mapped.map((m) => m.t);
      labels = mapped.map((m, i) => `${at[i].toFixed(2)} s · ${pieces[m.piece].label}`);
    }
    const sheet = times.length > 1;
    // Contact sheets default to smaller cells so the whole sheet stays readable and quick; an
    // edit of another shape keeps its shape.
    const aspect = edit?.size ? edit.size[0] / edit.size[1] : 16 / 9;
    const long = sheet ? 480 : 960;
    const width = Math.round(Math.min(1920, Math.max(64, n(p.width, aspect >= 1 ? long : (long * 0.75) * aspect))));
    const height = Math.round(Math.min(1920, Math.max(64, n(p.height, aspect >= 1 ? long / aspect : long * 0.75))));
    const transparent = !!p.transparent;
    const png = transparent || p.format === 'png';
    await settle(times[0]);
    const pose = lookPose(p.camera, times[0], width / height);
    // zoom: a close look at part of the frame, rendered larger and cropped (not upscaled).
    let zoomName: string | null = null;
    let zoomBox: { x0: number; y0: number; x1: number; y1: number } | null = null;
    if (typeof p.zoom === 'string' && p.zoom.trim()) {
      zoomName = p.zoom.trim();
      const key = zoomName.toLowerCase();
      if (!doc.surfaces.some((x) => x.name.toLowerCase() === key) && !doc.objects.some((x) => x.name.toLowerCase() === key))
        throw new Error(`zoom: no object or Surface named "${zoomName}". Objects: ${doc.objects.map((o) => o.name).join(', ')}; Surfaces: ${doc.surfaces.map((x) => x.name).join(', ')}`);
    } else if (Array.isArray(p.zoom)) {
      const [x, y, w, h] = p.zoom.map((v) => n(v, NaN) / 100);
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error('zoom: [x, y, w, h] in % of the frame, or an object or Surface name');
      zoomBox = { x0: Math.max(0, x), y0: Math.max(0, y), x1: Math.min(1, x + w), y1: Math.min(1, y + h) };
    }
    const zoomed = !!(zoomName || zoomBox);
    // Render scale: enough for the region at full detail, at most 4× and 3840 px.
    const most = Math.max(1, Math.min(4, 3840 / Math.max(width, height)));
    const scale = !zoomed ? 1 : zoomBox ? Math.max(1, Math.min(most, 1 / Math.max(zoomBox.x1 - zoomBox.x0, zoomBox.y1 - zoomBox.y0))) : most;
    const regions: string[] = [];
    const cols = sheet ? Math.min(4, Math.ceil(Math.sqrt(times.length))) : 1;
    const rows = Math.ceil(times.length / cols);
    const out = document.createElement('canvas');
    out.width = width * cols;
    out.height = height * rows;
    const ctx = out.getContext('2d')!;
    if (!png) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, out.width, out.height);
    }
    await renderFrames(
      {
        width: Math.round(width * scale),
        height: Math.round(height * scale),
        fps: doc.timeline.fps,
        start: times[0],
        frames: times.length,
        times,
        transparent,
        followCamera: p.camera !== 'view',
        ...(pose ? { pose } : {}),
        ...(edit?.reframe === 'fit' ? { fitAspect: 16 / 9 } : {}),
        onProgress: sheet ? (d, total) => progress?.(d, total, `frame ${d} of ${total}`) : undefined,
      },
      (canvas, i, t) => {
        const x = (i % cols) * width;
        const y = Math.floor(i / cols) * height;
        if (!zoomed) ctx.drawImage(snapshot(canvas), x, y);
        else {
          let box = zoomBox;
          if (zoomName) {
            box = regionOf(useDoc.getState().doc, zoomName, width / height);
            // A margin around the named thing.
            if (box) {
              const m = Math.max(box.x1 - box.x0, box.y1 - box.y0) * 0.08;
              box = { x0: box.x0 - m, y0: box.y0 - m, x1: box.x1 + m, y1: box.y1 + m };
            }
          }
          // Same aspect as the cell: the larger side decides, centred on the region, kept in frame.
          const f = box ? Math.min(1, Math.max(1 / scale, box.x1 - box.x0, box.y1 - box.y0)) : 1;
          const cx = box ? Math.min(1 - f / 2, Math.max(f / 2, (box.x0 + box.x1) / 2)) : 0.5;
          const cy = box ? Math.min(1 - f / 2, Math.max(f / 2, (box.y0 + box.y1) / 2)) : 0.5;
          const snap = snapshot(canvas);
          ctx.drawImage(snap, (cx - f / 2) * snap.width, (cy - f / 2) * snap.height, f * snap.width, f * snap.height, x, y, width, height);
          const r = (v: number) => Math.round(v * 100);
          regions.push(box ? `x ${r(cx - f / 2)}–${r(cx + f / 2)}% y ${r(cy - f / 2)}–${r(cy + f / 2)}%` : 'not in view (whole frame)');
        }
        if (sheet) {
          const label = labels?.[i] ?? `${t.toFixed(2)} s`;
          ctx.font = '600 13px system-ui, sans-serif';
          const w = ctx.measureText(label).width + 10;
          ctx.fillStyle = 'rgba(0,0,0,.65)';
          ctx.fillRect(x + 4, y + 4, w, 20);
          ctx.fillStyle = '#fff';
          ctx.fillText(label, x + 9, y + 19);
        }
      },
    );
    const img = await encodeImage(out, png);
    return {
      result: {
        image: img.data,
        mime: img.mime,
        times,
        width,
        height,
        cols,
        rows,
        message:
          (sheet
            ? `${times.length} frames (${cols}×${rows} grid, left to right): ${times.map((t, i) => (labels ? `${labels[i]} (timeline ${t.toFixed(2)} s)` : `${t.toFixed(2)} s`)).join(', ')}`
            : `t = ${labels ? `${labels[0]} (timeline ${times[0].toFixed(2)} s)` : `${times[0].toFixed(2)} s`}, ${width}×${height}`) +
          (edit ? `; edit "${edit.name}"${edit.reframe ? `, ${edit.reframe}` : ''}` : '') +
          (zoomed ? `; zoomed on ${zoomName ? `"${zoomName}"` : 'the region'}: ${regions.length > 1 && new Set(regions).size === 1 ? regions[0] : regions.join(', ')} of the frame` : '') +
          // The pose it looked from, ready to keep as a camera shot.
          (pose ? `; camera ${JSON.stringify(pose)}` : ''),
      },
      note: sheet ? `${times.length} frames` : `${width}×${height} at ${times[0].toFixed(2)} s`,
    };
  },

  /** Stills (hero frames) as image files: one per scene (its middle, or start/end) or at given times. */
  async export_stills(p, progress) {
    const { renderFrames, snapshot } = await import('../export/render');
    const doc = useDoc.getState().doc;
    const at = p.at === 'start' ? 0 : p.at === 'end' ? 1 : 0.5;
    const clampT = (t: number) => Math.min(doc.timeline.duration, Math.max(0, t));
    const slug = (x: string) => x.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'still';
    let shots: { t: number; name: string }[];
    if (Array.isArray(p.times) && p.times.length) shots = p.times.slice(0, 50).map((t) => clampT(n(t, 0))).map((t) => ({ t, name: `t_${t.toFixed(2)}s` }));
    else if (doc.scenes.length) shots = doc.scenes.map((sc, i) => ({ t: clampT(sc.start + (sc.end - sc.start) * at - (at === 1 ? 1 / doc.timeline.fps : 0)), name: `${String(i + 1).padStart(2, '0')}_${slug(sc.name)}` }));
    else shots = [0.1, 0.5, 0.9].map((k, i) => ({ t: clampT(doc.timeline.duration * k), name: `${i + 1}_t_${(doc.timeline.duration * k).toFixed(2)}s` }));
    const width = Math.round(Math.min(3840, Math.max(64, n(p.width, 1920))));
    const height = Math.round(Math.min(3840, Math.max(64, n(p.height, 1080))));
    const png = p.format !== 'jpeg';
    await settle(shots[0].t);
    const pose = lookPose(p.camera, shots[0].t, width / height);
    // Nested binary doesn't travel as raw bytes: base64, which the server decodes.
    const files: { name: string; data: string }[] = [];
    await renderFrames(
      { width, height, fps: doc.timeline.fps, start: shots[0].t, frames: shots.length, times: shots.map((x) => x.t), transparent: !!p.transparent, followCamera: p.camera !== 'view', ...(pose ? { pose } : {}), onProgress: (d, total) => progress?.(d, total, `still ${d} of ${total}`) },
      async (canvas, i) => {
        const img = await encodeImage(snapshot(canvas), png || !!p.transparent);
        let bin = '';
        for (let k = 0; k < img.data.length; k += 0x8000) bin += String.fromCharCode(...img.data.subarray(k, k + 0x8000));
        files.push({ name: `${shots[i].name}.${png || p.transparent ? 'png' : 'jpg'}`, data: btoa(bin) });
      },
    );
    return { result: { files, message: shots.map((x) => `${x.name} at ${x.t.toFixed(2)} s`).join(', ') }, note: `${files.length} stills` };
  },

  async inspect(p, progress) {
    const doc = useDoc.getState().doc;
    const clampT = (t: number) => Math.min(doc.timeline.duration, Math.max(0, t));
    const times = (Array.isArray(p.times) && p.times.length ? p.times.slice(0, 16).map((t) => clampT(n(t, 0))) : [clampT(n(p.time, usePlayhead.getState().time))]) as number[];
    const surfaces = (Array.isArray(p.surfaces) ? p.surfaces : typeof p.surface === 'string' ? [p.surface] : []).map(String);
    const known = new Set(doc.surfaces.map((s) => s.name.toLowerCase()));
    const unknown = surfaces.filter((s) => !known.has(s.toLowerCase()));
    if (unknown.length) throw new Error(`No surface named ${unknown.map((s) => `"${s}"`).join(', ')}. Surfaces: ${doc.surfaces.map((s) => s.name).join(', ')}`);
    const { formatInspection } = await import('./inspect');
    const aspect = Math.min(4, Math.max(0.25, n(p.aspect, 16 / 9)));
    await settle(times[0]);
    const pose = lookPose(p.camera, times[0], aspect);
    const moments = await measure(times, surfaces, aspect, p.camera !== 'view', progress, pose);
    return { result: { message: (pose ? `Camera ${JSON.stringify(pose)}\n` : '') + formatInspection(moments, aspect) }, note: times.length > 1 ? `${times.length} moments` : `at ${times[0].toFixed(2)} s` };
  },

  async export_media(p, progress) {
    const doc = useDoc.getState().doc;
    const fromName = /\.(mp4|webm|gif)$/i.exec(String(p.file_name ?? ''))?.[1].toLowerCase();
    const format = String(p.format ?? fromName ?? 'mp4') as 'mp4' | 'webm' | 'gif';
    if (!['mp4', 'webm', 'gif'].includes(format)) throw new Error(`Unknown format "${format}" (mp4, webm or gif).`);
    const { editPieces, editFrames, editLength, findEdit } = await import('../core/edits');
    const size = (v: unknown, d: number) => Math.round(Math.min(3840, Math.max(64, n(v, d))));
    const fps = Math.round(Math.min(60, Math.max(1, n(p.fps, format === 'gif' ? 15 : doc.timeline.fps))));
    const transparent = !!p.transparent;
    // What to render: one range, a clip (named scene), an edit list, or several of either, each its own file.
    type Output = { name: string | null; pieces: { label: string; start: number; end: number }[]; width: number; height: number; reframe?: 'crop' | 'fit' };
    const plain = (name: string | null, pieces: Output['pieces']): Output => ({ name, pieces, width: size(p.width, 1280), height: size(p.height, 720) });
    const sceneByName = (name: string) => {
      const sc = doc.scenes.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!sc) throw new Error(`No clip (scene) named "${name}". Clips: ${doc.scenes.map((x) => x.name).join(', ') || 'none — make one with camera_move clip or a setup scene'}`);
      return sc;
    };
    const editByName = (name: string): Output => {
      const e = findEdit(doc, name);
      if (!e) throw new Error(`No edit list named "${name}". Edits: ${(doc.edits ?? []).map((x) => x.name).join(', ') || 'none — add "edits" with apply_setup'}`);
      const pieces = editPieces(doc, e);
      if (!pieces.length) throw new Error(`Edit "${e.name}" has no cuts that exist.`);
      // The edit's own size unless the call gives one.
      return { name: e.name, pieces, width: size(p.width, e.size?.[0] ?? 1280), height: size(p.height, e.size?.[1] ?? 720), ...(e.reframe ? { reframe: e.reframe } : {}) };
    };
    let outputs: Output[];
    const listOf = (v: unknown) => v === true || v === 'all' || Array.isArray(v);
    const many = listOf(p.clips) || listOf(p.edits);
    if (listOf(p.edits)) {
      const names = Array.isArray(p.edits) ? p.edits.map(String) : (doc.edits ?? []).map((e) => e.name);
      if (!names.length) throw new Error('This project has no edit lists. Add "edits" with apply_setup.');
      outputs = names.map(editByName);
    } else if (typeof p.edit === 'string' && p.edit) outputs = [editByName(p.edit)];
    else if (listOf(p.clips)) {
      const list = Array.isArray(p.clips) ? p.clips.map((x) => sceneByName(String(x))) : doc.scenes;
      if (!list.length) throw new Error('This project has no clips (named scenes). Export a range with start and end, or make clips first.');
      outputs = list.map((sc) => plain(sc.name, [{ label: sc.name, start: sc.start, end: sc.end }]));
    } else if (typeof p.clip === 'string' && p.clip) {
      const sc = sceneByName(p.clip);
      outputs = [plain(sc.name, [{ label: sc.name, start: sc.start, end: sc.end }])];
    } else {
      const start = Math.min(doc.timeline.duration, Math.max(0, n(p.start, 0)));
      const end = Math.min(doc.timeline.duration, Math.max(start + 1 / fps, n(p.end, doc.timeline.duration)));
      outputs = [plain(null, [{ label: '', start, end }])];
    }
    const plans = outputs.map((o) => ({ ...o, ...editFrames(o.pieces, fps) }));
    const total = plans.reduce((a, o) => a + o.times.length, 0);
    const abort = new AbortController();
    const label = `${format}${many ? `, ${plans.length} files` : plans[0].name ? ` "${plans[0].name}"` : ''}`;
    exporting = { abort, label };
    const stem = String(p.file_name ?? `export.${format}`).replace(/\.[^.]+$/, '');
    const slug = (x: string) => x.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'clip';
    const files: { name: string; data: string }[] = [];
    let data: Uint8Array | null = null;
    let bytesOut = 0;
    try {
      let done = 0;
      for (const [i, o] of plans.entries()) {
        await settle(o.times[0]);
        const job = {
          width: o.width,
          height: o.height,
          fps,
          start: o.times[0],
          frames: o.times.length,
          // Contiguous ranges render as before; edits jump between their pieces.
          ...(o.pieces.length > 1 ? { times: o.times, segments: o.segments } : {}),
          transparent,
          ...(o.reframe === 'fit' ? { fitAspect: 16 / 9 } : {}),
          signal: abort.signal,
          onProgress: (d: number) => progress?.(done + d, total, `${many ? `file ${i + 1} of ${plans.length} ("${o.name}"), ` : ''}frame ${done + d} of ${total}`),
        };
        let blob: Blob;
        if (format === 'gif') {
          const { renderGif } = await import('../export/images');
          blob = await renderGif(job);
        } else {
          const [{ encodeVideo }, { getAssetBlob }] = await Promise.all([import('../export/video'), import('../state/assets')]);
          const a = doc.audio;
          const audioBlob = a?.assetId ? getAssetBlob(a.assetId) : null;
          const quality = (['standard', 'high', 'max'] as const).find((q) => q === p.quality) ?? 'high';
          blob = (await encodeVideo(format, job, a && audioBlob ? { blob: audioBlob, offset: a.offset, volume: a.volume } : null, quality)).blob;
        }
        if (abort.signal.aborted) throw new Error('Export cancelled');
        done += o.times.length;
        bytesOut += blob.size;
        const buf = new Uint8Array(await blob.arrayBuffer());
        if (!many) data = buf;
        else {
          // Nested binary doesn't travel as raw bytes: base64, which the server decodes.
          let bin = '';
          for (let k = 0; k < buf.length; k += 0x8000) bin += String.fromCharCode(...buf.subarray(k, k + 0x8000));
          files.push({ name: `${stem}-${slug(o.name!)}.${format}`, data: btoa(bin) });
        }
      }
    } finally {
      exporting = null;
    }
    progress?.(total, total, 'encoding finished');
    const range = (pc: Output['pieces'][number]) => `${pc.label && !/ s$/.test(pc.label) ? `"${pc.label}" ` : ''}${pc.start.toFixed(2)}–${pc.end.toFixed(2)} s`;
    const describe = (o: Output) =>
      o.pieces.length > 1 || (o.name && !o.pieces[0].label.startsWith(o.name))
        ? `${o.name ? `"${o.name}" ` : ''}${o.width}×${o.height}${o.reframe ? ` ${o.reframe}` : ''}, ${editLength(o.pieces).toFixed(2)} s: ${o.pieces.map(range).join(' + ')}`
        : `${o.width}×${o.height}, ${range(o.pieces[0])}`;
    const message = `${format}, ${fps} fps; ${plans.map(describe).join('; ')}`;
    const note = `${format}${many ? ` ×${files.length}` : ''} ${(bytesOut / 1048576).toFixed(1)} MB`;
    if (many) return { result: { files, format, fps, frames: total, message }, note };
    const o = plans[0];
    return { result: { data: data!, format, width: o.width, height: o.height, fps, start: o.pieces[0].start, end: o.pieces[o.pieces.length - 1].end, frames: total, message }, note };
  },

  /** Subtitles as an SRT or WebVTT file, for the whole timeline or as they fall in an edit list. */
  async export_captions(p) {
    const doc = useDoc.getState().doc;
    const cues = doc.captions?.cues ?? [];
    if (!cues.length) throw new Error('This project has no captions. Add them with apply_setup "captions" (cues or SRT text) or import_file an .srt / .vtt.');
    const { toSrt, toVtt, cuesForEdit } = await import('../core/captions');
    const vtt = /\.vtt$/i.test(String(p.file_name ?? '')) || p.format === 'vtt';
    let list = cues;
    let where = 'the timeline';
    if (typeof p.edit === 'string' && p.edit) {
      const { editPieces, findEdit } = await import('../core/edits');
      const e = findEdit(doc, p.edit);
      if (!e) throw new Error(`No edit list named "${p.edit}". Edits: ${(doc.edits ?? []).map((x) => x.name).join(', ') || 'none'}`);
      list = cuesForEdit(cues, editPieces(doc, e));
      where = `edit "${e.name}"`;
    }
    return { result: { data: vtt ? toVtt(list) : toSrt(list), message: `${list.length} cues, ${vtt ? 'WebVTT' : 'SRT'}, timed for ${where}` }, note: `${list.length} cues` };
  },

  /** Stops the export that is running (a background export_video job). */
  async cancel_export() {
    if (!exporting) return { result: { cancelled: false, message: 'No export is running.' } };
    const label = exporting.label;
    exporting.abort.abort();
    return { result: { cancelled: true, message: `Cancelling the export (${label}).` } };
  },

  async set_playhead(p) {
    const ph = usePlayhead.getState();
    const time = typeof p.time === 'number' ? Math.max(0, Math.min(useDoc.getState().doc.timeline.duration, p.time)) : ph.time;
    usePlayhead.setState({ time, playing: typeof p.playing === 'boolean' ? p.playing : ph.playing });
    return { result: { time, playing: usePlayhead.getState().playing } };
  },

  async set_object(p) {
    const o = objectByName(p.object);
    const values: Partial<Record<A.ObjectChannel, number>> = {};
    const v3 = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number') ? (v as number[]) : null);
    const pos = v3(p.position);
    const rot = v3(p.rotation);
    if (pos) [values.px, values.py, values.pz] = pos;
    if (rot) [values.rx, values.ry, values.rz] = rot;
    if (typeof p.scale === 'number') values.scale = p.scale;
    const keyAt = typeof p.keyframe_at === 'number' ? p.keyframe_at : null;
    const ui = useUI.getState();
    const prevAuto = ui.autoKey;
    if (keyAt !== null) {
      await seek(keyAt);
      ui.set({ autoKey: true });
    }
    try {
      A.setObjectTransform(o.id, values);
    } finally {
      if (keyAt !== null) useUI.getState().set({ autoKey: prevAuto });
    }
    if (typeof p.visible === 'boolean') useDoc.getState().mutate((d) => void (d.objects.find((x) => x.id === o.id)!.visible = p.visible as boolean));
    const now = objectTransformAt(useDoc.getState().doc.objects.find((x) => x.id === o.id)!, usePlayhead.getState().time);
    return { result: { object: o.name, position: now.position, rotation: now.rotation, scale: now.scale, keyed: keyAt !== null }, note: o.name };
  },

  async add_sample(p) {
    const id = String(p.sample) as SampleId;
    if (!['handheld', 'watch', 'speaker', 'dock'].includes(id)) throw new Error(`Unknown sample "${id}".`);
    if (p.replace) await A.loadSample(id, true);
    else A.addSampleObject(id);
    await objectsLoaded();
    const doc = useDoc.getState().doc;
    return { result: { objects: doc.objects.map((o) => o.name) }, note: id };
  },

  async animate_insertion(p) {
    const o = objectByName(p.object);
    const start = Math.max(0, n(p.start, 0));
    const duration = Math.max(0.1, n(p.duration, 1.5));
    const mode = p.mode === 'remove' ? 'remove' : 'insert';
    // The seated pose is read at the playhead: where the move ends (insert) or starts (remove).
    await seek(mode === 'insert' ? start + duration : start);
    A.animateInsertion(o.id, {
      direction: (p.direction as InsertDirection) ?? 'above',
      distance: n(p.distance, 1),
      start,
      duration,
      style: (p.style as InsertStyle) ?? 'approach',
      mode,
    });
    return { result: { object: o.name, start, end: start + duration, duration: useDoc.getState().doc.timeline.duration }, note: o.name };
  },

  async animate_explode(p) {
    const { explodeAxis, explodeDistances } = await import('../core/explode');
    const { EASES } = await import('../core/easing');
    const doc = useDoc.getState().doc;
    let objs = Array.isArray(p.objects) ? p.objects.map((x) => objectByName(x)) : [];
    const fromGroup = typeof p.group === 'string';
    if (fromGroup) {
      const g = objectByName(p.group);
      objs = doc.objects.filter((o) => o.parent === g.id);
      if (!objs.length) throw new Error(`"${g.name}" has no objects in it.`);
    }
    if (!objs.length) throw new Error('Give objects (names) or group.');
    const axis = explodeAxis(p.axis ?? 'up');
    if (!axis) throw new Error(`Unknown axis ${JSON.stringify(p.axis)}: use "x", "-z", "up", "front", "left"… or [x, y, z].`);
    const start = Math.max(0, n(p.start, 0));
    const duration = Math.max(0.05, n(p.duration, 1));
    const mode = p.mode === 'assemble' ? 'assemble' : 'explode';
    // Along the axis: the part furthest that way moves furthest.
    if (p.order === 'axis' || (fromGroup && p.order !== 'given')) {
      const at = (o: (typeof objs)[number]) => objectTransformAt(o, start).position.reduce((a, v, i) => a + v * axis[i], 0);
      objs = [...objs].sort((a, b) => at(a) - at(b));
    }
    const dist = Array.isArray(p.distances) ? (p.distances as number[]) : n(p.distance, 0.3);
    const distances = explodeDistances(objs.length, dist, p.spread === 'center' ? 'center' : 'line');
    const ease = typeof p.ease === 'string' && (EASES as readonly string[]).includes(p.ease) ? (p.ease as never) : p.overshoot ? ('backOut' as never) : ('easeInOut' as never);
    const moves = A.animateExplode(
      objs.map((o) => o.id),
      { axis, distances, start, duration, stagger: n(p.stagger, 0), mode, ease },
    );
    const r2 = (v: number) => Math.round(v * 100) / 100;
    return {
      result: {
        [mode === 'explode' ? 'exploded' : 'assembled']: objs.map((o, i) => `${o.name} ${r2(moves[i].t0)}–${r2(moves[i].t1)} s, ${r2(distances[i])} along [${axis.map(r2).join(', ')}]`),
        ease,
        timeline: useDoc.getState().doc.timeline.duration,
      },
      note: `${objs.length} objects`,
    };
  },

  async camera_move(p) {
    const start = Math.max(0, n(p.start, 0));
    await seek(start);
    const from = p.from as { position?: number[]; target?: number[]; fov?: number } | undefined;
    if (from?.position && from.target) {
      engine.applyPose({ position: from.position as never, target: from.target as never, fov: n(from.fov, engine.currentPose().fov) });
      await frames();
    }
    const focusAll = p.focus === 'all';
    const focus = typeof p.focus === 'string' && !focusAll ? objectByName(p.focus).id : null;
    const before = useDoc.getState().doc.cameraKeys.length;
    A.createCameraMove({
      kind: (p.kind as CameraMoveKind) ?? 'orbit',
      start,
      duration: Math.max(0.2, n(p.duration, 3)),
      focus,
      focusAll,
      amount: n(p.amount, 0.5),
      direction: p.direction === -1 ? -1 : 1,
      ease: (p.ease as never) ?? 'easeInOut',
      clip: typeof p.clip === 'string' && p.clip ? p.clip : undefined,
    });
    const doc = useDoc.getState().doc;
    return {
      result: { cameraKeys: doc.cameraKeys.length, added: doc.cameraKeys.length - before, scenes: doc.scenes.map((s) => ({ name: s.name, start: s.start, end: s.end })) },
      note: `${String(p.kind)}${p.clip ? ` → ${String(p.clip)}` : ''}`,
    };
  },

  async import_file(p, progress) {
    const name = String(p.name);
    // Raw bytes from current servers, base64 from older ones.
    let bytes: Uint8Array;
    if (p.data instanceof Uint8Array) bytes = p.data;
    else {
      const bin = atob(String(p.data));
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    progress?.(0, undefined, `opening ${name}`);
    const file = new File([bytes as BlobPart], name);
    const { formatFromName } = await import('../three/loaders');
    const { isFontFile } = await import('../content/fonts');
    const is3d = !!formatFromName(name);
    const hasModel = useDoc.getState().doc.objects.length > 0;
    const extra: Record<string, unknown> = {};
    const mediaKind = A.mediaKindFromName(name);
    if (is3d && hasModel && p.mode !== 'replace') {
      const id = A.addObjectFile(file);
      if (id) extra.object = placeObject(id, p);
    } else if (mediaKind && typeof p.surface === 'string') extra.layer = mediaToSurface(file, mediaKind, p.surface, typeof p.layer === 'string' ? p.layer : '');
    else if (isFontFile(name)) extra.font = A.addFont(file);
    else if (/\.(srt|vtt)$/i.test(name)) {
      extra.captions = await A.setCaptionsFile(file, typeof p.burn_in === 'boolean' ? p.burn_in : undefined);
      if (!extra.captions) throw new Error(`No subtitles found in ${name} (SRT or WebVTT).`);
      extra.burnIn = !!useDoc.getState().doc.captions?.burnIn;
    } else await A.openFile(file);
    await objectsLoaded(120_000);
    const doc = useDoc.getState().doc;
    if (typeof extra.font === 'string') extra.use = `"font": ${JSON.stringify(extra.font)} on text, label or UI mock layers`;
    return { result: { opened: name, ...extra, objects: doc.objects.map((o) => o.name), soundtrack: doc.audio?.name ?? null, surfaces: doc.surfaces.map((s) => s.name) }, note: name };
  },

  async add_font(p, progress) {
    const { fetchGoogleFont, fetchFontUrl } = await import('../content/fontFetch');
    const { fontFamilyValue, fontInfo } = await import('../content/fonts');
    const { createAsset } = await import('../state/assets');
    const family = typeof p.family === 'string' ? p.family.trim() : '';
    const url = typeof p.url === 'string' ? p.url.trim() : '';
    if (!family && !url) throw new Error('Give "family" (a Google Fonts name, e.g. "Oswald") or "url" (a .ttf/.otf/.woff/.woff2 file). For a local file use import_file.');
    const weights = (Array.isArray(p.weights) ? p.weights : p.weights !== undefined ? [p.weights] : [400, 700]).map(Number).filter((w) => w >= 1 && w <= 1000);
    progress?.(0, undefined, `fetching ${family || url}`);
    const got = family ? await fetchGoogleFont(family, weights, p.italic === true) : { meta: null, files: [await fetchFontUrl(url)] };
    const fonts: { file: string; font: string; weight: number | string; italic?: boolean }[] = [];
    const added: AssetMeta[] = [];
    const doc = useDoc.getState().doc;
    for (const f of got.files) {
      const info = fontInfo(f.bytes);
      const variable = f.variable || info.variable;
      // The same file again: use the one the project has.
      const same = doc.assets.find((a) => a.name === f.name && a.size === f.bytes.byteLength) ?? added.find((a) => a.name === f.name && a.size === f.bytes.byteLength);
      const mime = `font/${f.name.split('.').pop()}`;
      const meta = same ?? createAsset(new Blob([f.bytes as BlobPart], { type: mime }), f.name);
      if (!same) added.push(meta);
      const range = got.meta?.weightRange;
      fonts.push({ file: f.name, font: fontFamilyValue(meta.id), weight: variable ? (range ? `${range[0]}–${range[1]}` : 'all') : f.weight, ...(f.italic ? { italic: true } : {}) });
    }
    if (added.length) useDoc.getState().mutate((d) => void d.assets.push(...added));
    const name = got.meta?.name || fonts[0].file;
    const one = fonts.length === 1;
    const message =
      `${added.length ? 'Added' : 'Already in the project:'} ${name}${got.meta?.license ? ` (${got.meta.license} licence)` : ''}. ` +
      (one
        ? `Use "font": ${JSON.stringify(fonts[0].font)} on text, label or UI mock layers${typeof fonts[0].weight === 'string' ? `; every weight ${fonts[0].weight} is real (set the layer's weight)` : ''}.`
        : `One file per weight: use the "font" of the weight you set on the layer: ${fonts.map((f) => `${f.weight}: ${JSON.stringify(f.font)}`).join(', ')}.`);
    return { result: { family: name, ...(got.meta?.license ? { license: got.meta.license } : {}), fonts, message }, note: name };
  },

  async read_project(p) {
    const { deserializeProject } = await import('../core/project');
    const { compactSetup, docToSetup } = await import('../core/setup');
    const { doc } = deserializeProject(bytesOf(p.data));
    const setup = narrowSetup(compactSetup(docToSetup(doc)) as unknown as Record<string, unknown>, p);
    const files = doc.objects.map((o) => (o.source.kind === 'sample' ? `${o.name} (sample ${o.source.id})` : `${o.name} (${o.source.name})`));
    const assets = doc.assets.filter((a) => !doc.objects.some((o) => o.source.kind === 'file' && o.source.assetId === a.id)).map((a) => `${a.name} (${a.mime}, ${Math.round(a.size / 1024)} kB)`);
    return { result: { file: String(p.name ?? ''), objects: files, assets, setup }, note: `${doc.surfaces.length} surfaces` };
  },

  async copy_surface(p) {
    const { deserializeProject } = await import('../core/project');
    const { clipLayer, cloneLayer, matchLayers, shiftLayer, uniqueName } = await import('../core/layerOps');
    const { putAsset } = await import('../state/assets');
    const src = deserializeProject(bytesOf(p.data));
    const fromName = String(p.surface ?? '');
    const from = src.doc.surfaces.find((s) => s.name.toLowerCase() === fromName.toLowerCase());
    if (!from) throw new Error(`No surface named "${fromName}" in ${String(p.name ?? 'that file')}. Surfaces: ${src.doc.surfaces.map((s) => s.name).join(', ')}`);
    const doc = useDoc.getState().doc;
    const toName = String(p.to_surface ?? from.name);
    const target = doc.surfaces.find((s) => s.name.toLowerCase() === toName.toLowerCase());
    if (!target && !from.screen) throw new Error(`No surface named "${toName}" here. Create it first (apply_setup with a target on a mesh), or name one of: ${doc.surfaces.map((s) => s.name).join(', ')}`);
    let layers = p.layers === undefined ? from.layers : matchLayers(from.layers, p.layers);
    if (!layers.length) throw new Error(`No layers of "${from.name}" match ${JSON.stringify(p.layers)}. Layers: ${from.layers.map((l) => l.name).slice(0, 40).join(', ')}`);
    const clip = Array.isArray(p.clip) && p.clip.length === 2 ? [Number(p.clip[0]), Number(p.clip[1])] : null;
    if (clip && !(clip[1] > clip[0])) throw new Error('clip needs [start, end] with end after start.');
    if (clip) layers = layers.map((l) => clipLayer(l, clip[0], clip[1])).filter((l): l is NonNullable<typeof l> => !!l);
    const dt = n(p.time_offset, 0);
    // Media and fonts come along: reuse an asset with the same name and size, else copy the bytes.
    const ids = new Map<string, string>();
    const added: string[] = [];
    const metas: AssetMeta[] = [];
    const bring = (id: string) => {
      if (ids.has(id)) return ids.get(id)!;
      const meta = src.doc.assets.find((a) => a.id === id);
      const bytes = src.assets.find((a) => a.id === id)?.data;
      const same = meta && doc.assets.find((a) => a.name === meta.name && a.size === meta.size);
      let to = id;
      if (same) to = same.id;
      else if (meta && bytes) {
        to = uid('a');
        putAsset(to, new Blob([bytes as BlobPart], { type: meta.mime }));
        added.push(meta.name);
        metas.push({ ...meta, id: to });
      }
      ids.set(id, to);
      return to;
    };
    const fontRef = /fc-font-([\w-]+)/g;
    const copies = layers.map((l) => {
      const c = shiftLayer(cloneLayer(l), dt);
      if (c.assetId) c.assetId = bring(c.assetId);
      for (const [k, v] of Object.entries(c.params)) if (typeof v === 'string' && v.includes('fc-font-')) c.params[k] = v.replace(fontRef, (_, id: string) => `fc-font-${bring(id)}`);
      return c;
    });
    const replace = p.mode === 'replace';
    let into = target?.name ?? toName;
    useDoc.getState().mutate((d) => {
      for (const m of metas) if (!d.assets.some((a) => a.id === m.id)) d.assets.push(m);
      let s = d.surfaces.find((x) => x.id === target?.id);
      if (!s) {
        s = { ...structuredClone(from), id: uid('s'), name: toName, layers: [], tracks: {} };
        d.surfaces.push(s);
        into = s.name;
      }
      const taken = new Set(replace ? [] : s.layers.map((l) => l.name.toLowerCase()));
      for (const c of copies) c.name = uniqueName(c.name, taken);
      s.layers = replace ? copies : [...s.layers, ...copies];
    });
    const span = copies.reduce((r, l) => (l.span ? [Math.min(r[0], l.span.start), Math.max(r[1], l.span.end)] : r), [Infinity, -Infinity]);
    return {
      result: {
        copied: copies.length,
        into,
        ...(replace ? { replaced: true } : {}),
        ...(span[1] >= span[0] ? { time: `${span[0]}–${span[1]} s` } : {}),
        ...(added.length ? { assets_added: added } : {}),
        layers: copies.length <= 30 ? copies.map((l) => l.name) : `${copies.slice(0, 30).map((l) => l.name).join(', ')}… (${copies.length})`,
      },
      note: `${copies.length} layers into ${into}`,
    };
  },

  async transform_layers(p) {
    const { matchLayers, shiftLayer, transformLayer } = await import('../core/layerOps');
    const doc = useDoc.getState().doc;
    const name = String(p.surface ?? '');
    const surface = doc.surfaces.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (!surface) throw new Error(`No surface named "${name}". Surfaces: ${doc.surfaces.map((s) => s.name).join(', ')}`);
    const picked = new Set(matchLayers(surface.layers, p.layers).map((l) => l.id));
    if (!picked.size) throw new Error(`No layers match ${JSON.stringify(p.layers)}. Layers: ${surface.layers.map((l) => l.name).slice(0, 40).join(', ')}`);
    const pair = (v: unknown): [number, number] | undefined => (Array.isArray(v) && v.length === 2 ? [Number(v[0]) || 0, Number(v[1]) || 0] : typeof v === 'number' ? [v, v] : undefined);
    const tr = { move: pair(p.move), scale: pair(p.scale), origin: pair(p.origin), size: typeof p.size === 'number' ? p.size : undefined };
    const dt = n(p.time_shift, 0);
    if (!tr.move && !tr.scale && tr.size === undefined && !dt) throw new Error('Give move, scale, size or time_shift.');
    useDoc.getState().mutate((d) => {
      const s = d.surfaces.find((x) => x.id === surface.id)!;
      s.layers = s.layers.map((l) => (picked.has(l.id) ? shiftLayer(transformLayer(l, tr), dt) : l));
    });
    const what = [tr.move && `moved ${tr.move.join(', ')}`, tr.scale && `scaled ${tr.scale.join(' × ')} about ${(tr.origin ?? [50, 50]).join(', ')}`, tr.size !== undefined && `size × ${tr.size}`, dt && `shifted ${dt > 0 ? '+' : ''}${dt} s`].filter(Boolean).join(', ');
    return { result: { changed: picked.size, of: surface.layers.length, surface: surface.name, did: what }, note: `${picked.size} layers: ${what}` };
  },

  /**
   * Where a point in the scene (or in the frame) lands on a Surface's canvas, and the rotation
   * that makes a scene direction read as up there; optionally moves a layer to it.
   */
  async place_on_mesh(p) {
    const { placeOnOverlays } = await import('../three/placeOnMesh');
    const { renderFrames } = await import('../export/render');
    const doc = useDoc.getState().doc;
    const name = String(p.surface ?? '');
    const surface = doc.surfaces.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (!surface) throw new Error(`No surface named "${name}". Surfaces: ${doc.surfaces.map((s) => s.name).join(', ')}`);
    if (surface.screen || surface.state) throw new Error(`"${surface.name}" is ${surface.screen ? 'a screen Surface: its canvas is the frame, so frame % are canvas %' : 'a screen state: it is drawn on the Surfaces that play it; place on one of those'}.`);
    const vec = (v: unknown, k: number) => (Array.isArray(v) && v.length === k && v.every((x) => Number.isFinite(Number(x))) ? v.map(Number) : null);
    const point = vec(p.point, 3);
    const frame = vec(p.frame, 2);
    if (!point === !frame) throw new Error('Give either point: [x, y, z] (scene units) or frame: [x, y] (% of the frame from the top-left, as in render_frame and inspect).');
    const upGiven = p.up === undefined || p.up === null ? null : vec(p.up, 3);
    if (p.up != null && !upGiven) throw new Error('up must be [x, y, z]: the scene direction that should read as up in the content.');
    const t = Math.min(doc.timeline.duration, Math.max(0, n(p.time, usePlayhead.getState().time)));
    const aspect = Math.min(4, Math.max(0.25, n(p.aspect, 16 / 9)));
    await settle(t);
    let placed: ReturnType<typeof placeOnOverlays> = null;
    let missed = false;
    await renderFrames({ width: Math.round(180 * aspect), height: 180, transparent: false, fps: doc.timeline.fps, start: t, frames: 1, times: [t], followCamera: true }, () => {
      const overlays = engine.surfaceOverlays(surface.id);
      const vis = engine.surfaceVisual(surface.id);
      if (!overlays.length || !vis) return;
      const W = vis.compositor.canvas.width || 1024;
      const H = vis.compositor.canvas.height || 1024;
      let target: THREE.Vector3;
      if (frame) {
        const cam = engine.camera!;
        cam.updateMatrixWorld();
        const ray = new THREE.Raycaster();
        ray.setFromCamera(new THREE.Vector2((frame[0] / 100) * 2 - 1, 1 - (frame[1] / 100) * 2), cam);
        const sides = overlays.map((o) => {
          const m = o.material as THREE.Material;
          const prev = m.side;
          m.side = THREE.DoubleSide;
          return () => void (m.side = prev);
        });
        // Overlays opt out of picking in the editor: test them directly.
        const hits: THREE.Intersection[] = [];
        for (const o of overlays) THREE.Mesh.prototype.raycast.call(o, ray, hits);
        hits.sort((x, y) => x.distance - y.distance);
        const hit = hits[0];
        sides.forEach((r) => r());
        if (!hit) {
          missed = true;
          return;
        }
        target = hit.point;
      } else target = new THREE.Vector3(...(point as [number, number, number]));
      placed = placeOnOverlays(overlays, W, H, target, upGiven ? new THREE.Vector3(...(upGiven as [number, number, number])) : null);
    });
    if (missed) throw new Error(`Frame point ${frame!.join(', ')}% is not on "${surface.name}" at ${t.toFixed(2)} s (seen at ${aspect.toFixed(2)}:1). Check with render_frame or inspect where the Surface is in the frame.`);
    const pl = placed as ReturnType<typeof placeOnOverlays>;
    if (!pl) throw new Error(`"${surface.name}" has no faces to place on.`);
    const notes: string[] = [];
    // Further than 5% of the canvas: the agent probably gave a point on another part.
    if (pl.distance > pl.shortSide * 0.05) notes.push(`The point is ${pl.distance} scene units from the Surface; the nearest point on it (${pl.point.join(', ')}) was used.`);
    if (!pl.inside) notes.push(`That point is outside the canvas (x ${pl.x}%, y ${pl.y}%): a layer there would not show. The canvas covers only part of these faces (uv.window, facing), or the point is on faces of the mesh the Surface leaves out.`);
    if (pl.mirrored) notes.push('The canvas is mirrored here: text and logos read backwards. Set uv.flipU (or flipV) on the Surface.');
    if (Math.abs(pl.stretch - 1) > 0.1) notes.push(`The canvas is stretched ${pl.stretch}× sideways here: round things come out oval.`);
    let applied: string[] = [];
    if (typeof p.layer === 'string' && p.layer) {
      const layer = surface.layers.find((l) => l.name.toLowerCase() === String(p.layer).toLowerCase());
      if (!layer) throw new Error(`No layer "${p.layer}" on "${surface.name}". Layers: ${surface.layers.map((l) => l.name).slice(0, 40).join(', ')}`);
      const { upsertKey } = await import('../state/store');
      const fps = doc.timeline.fps;
      const values: Record<string, number> = { x: pl.x, y: pl.y, rotation: pl.rotation };
      const has = (k: string) => typeof layer.params[k] === 'number';
      if (!has('x') || !has('y')) throw new Error(`Layer "${layer.name}" (${layer.kind}) has no x/y position to set.`);
      useDoc.getState().mutate((d) => {
        const l = d.surfaces.find((x) => x.id === surface.id)!.layers.find((x) => x.id === layer.id)!;
        for (const [k, v] of Object.entries(values)) {
          if (!has(k)) continue;
          // Animated values get a key at this time; others are set.
          if (l.tracks[`p.${k}`]?.length) l.tracks[`p.${k}`] = upsertKey(l.tracks[`p.${k}`], t, v, fps);
          else l.params[k] = v;
          applied.push(k);
        }
      });
      if (!has('rotation') && Math.abs(pl.rotation) > 0.5) notes.push(`"${layer.name}" can't rotate (${layer.kind}); it shows turned by ${-pl.rotation}° from the up you asked for.`);
      applied = applied.map((k) => `${k} ${values[k]}`);
    }
    // Objects kept at their real size: the canvas in mm on the product (scale 1).
    const owner = surface.parts[0] ? doc.objects.find((o) => o.id === (surface.parts[0].object ?? doc.objects[0]?.id)) : undefined;
    const ownerEntry = surface.parts[0] ? engine.entryOf(surface.parts[0]) : undefined;
    let shortMm: number | null = null;
    if (owner?.units && ownerEntry) {
      const perFileUnit = ownerEntry.normalizer.getWorldScale(new THREE.Vector3()).x;
      if (perFileUnit > 0) shortMm = Number(((pl.shortSide / perFileUnit) * UNIT_MM[owner.units]).toPrecision(3));
    }
    const message =
      `On "${surface.name}"${pl.part ? ` (part "${pl.part}")` : ''}: canvas x ${pl.x}%, y ${pl.y}%, rotation ${pl.rotation}° makes (${pl.up.join(', ')}) read as up. ` +
      `The canvas short side is ${pl.shortSide} scene units there (a size of 10% ≈ ${Number((pl.shortSide * 0.1).toPrecision(3))} units)` +
      (shortMm ? `, ${shortMm} mm on the real part (10% ≈ ${Number((shortMm * 0.1).toPrecision(3))} mm).` : '.') +
      (applied.length ? ` Set on "${p.layer}": ${applied.join(', ')}.` : '');
    return {
      result: { x: pl.x, y: pl.y, rotation: pl.rotation, short_side: pl.shortSide, ...(shortMm ? { short_side_mm: shortMm } : {}), point: pl.point, normal: pl.normal, distance: pl.distance, inside: pl.inside, ...(pl.mirrored ? { mirrored: true } : {}), message, ...(notes.length ? { warnings: notes } : {}) },
      note: `x ${pl.x}% y ${pl.y}% ${pl.rotation}°`,
    };
  },

  async save_project(p) {
    if (Array.isArray(p.domains)) {
      const { normalizeDomains } = await import('../core/locked');
      A.setPublish({ domains: normalizeDomains(p.domains.map(String)) });
    }
    const viewOnly = typeof p.view_only === 'boolean' ? p.view_only : undefined;
    const bytes = await A.projectBytes({ forViewer: !!p.for_viewer, viewOnly, withHistory: !!p.with_history });
    return { result: { data: bytes }, note: `${(bytes.length / 1024).toFixed(0)} kB` };
  },

  async export_html(p) {
    const { exportHtmlViewer } = await import('../export/html');
    const blob = await exportHtmlViewer({ autoplay: p.autoplay !== false, controls: p.controls !== false, branding: true });
    return { result: { html: await blob.text() }, note: `${(blob.size / 1024).toFixed(0)} kB` };
  },

  /**
   * An atomic batch (the server's batch with atomic: true): begin, then end (one undo step and
   * one history entry for everything in between) or rollback (back to how it was at begin).
   */
  async undo_group(p) {
    if (p.phase === 'begin') {
      groupStart = useDoc.getState().doc;
      undoGroup(true);
      holdHistory({ kind: 'agent', name: typeof p.label === 'string' && p.label ? p.label.slice(0, 80) : 'Batch' });
      return { result: { ok: true } };
    }
    let rolledBack = false;
    if (p.phase === 'rollback' && groupStart && useDoc.getState().doc !== groupStart) {
      useDoc.getState().replace(groupStart);
      rolledBack = true;
    }
    const changed = undoGroup(false);
    // The undo step recorded at the first change is the state just restored: drop it.
    if (rolledBack && changed) useDoc.temporal.setState((t) => ({ pastStates: t.pastStates.slice(0, -1) }));
    holdHistory(null);
    groupStart = null;
    return { result: { ok: true, rolled_back: rolledBack } };
  },

  /**
   * The Guide: the user's brief (story, deliverables, files with what each is) and what is
   * missing; reference images as one sheet; a Guide model into the scene; questions asked
   * in the editor, optionally waiting for the answers.
   */
  async brief(p, progress) {
    const { briefGaps } = await import('../core/brief');
    if (typeof p.add === 'string') {
      const id = A.addBriefModel(p.add);
      await objectsLoaded(120_000);
      const name = placeObject(id, p);
      return { result: { message: `"${name}" is in the scene. Its parts are in get_scene (parts: "${name}").` }, note: `added ${name}` };
    }
    const asked: string[] = [];
    if (Array.isArray(p.ask) && p.ask.length) {
      const qs = p.ask
        .map((q) => (typeof q === 'string' ? { question: q } : (q as Record<string, unknown>)))
        .filter((q) => typeof q.question === 'string' && q.question.trim())
        .slice(0, 8);
      const open = new Set((useDoc.getState().doc.brief?.questions ?? []).filter((q) => !q.answer?.trim()).map((q) => q.question.trim().toLowerCase()));
      A.updateBrief((b) => {
        for (const q of qs) {
          const question = String(q.question).trim().slice(0, 400);
          if (open.has(question.toLowerCase())) continue;
          const id = uid('q');
          asked.push(id);
          const options = Array.isArray(q.options) ? q.options.map((o) => String(o).slice(0, 80)).filter(Boolean).slice(0, 6) : [];
          b.questions.push({ id, question, ...(typeof q.why === 'string' && q.why.trim() ? { why: q.why.trim().slice(0, 300) } : {}), ...(options.length ? { options } : {}) });
        }
      });
      // The user sees the questions right away.
      useUI.getState().set({ guideOpen: true });
      useUI.getState().toast(`The agent asks ${qs.length === 1 ? 'a question' : `${qs.length} questions`} in the Guide`, 'info');
      const wait = Math.min(600, Math.max(0, n(p.wait, 0))) * 1000;
      const end = Date.now() + wait;
      const pending = () => (useDoc.getState().doc.brief?.questions ?? []).filter((q) => asked.includes(q.id) && !q.answer?.trim()).length;
      let tick = 0;
      while (asked.length && pending() && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 500));
        // Progress keeps the agent's client from timing out while the user types.
        if (++tick % 10 === 0) progress?.(asked.length - pending(), asked.length, 'waiting for answers in the Guide');
      }
    }
    const doc = useDoc.getState().doc;
    const b = doc.brief;
    const lines: string[] = [];
    if (!b) lines.push('The Guide is empty.');
    else {
      lines.push(`Story: ${b.story.trim() || '(none)'}`);
      lines.push(`Length: ${b.duration ? `${b.duration} s` : '(not set)'} · Formats: ${b.formats.join(', ') || '(not set)'}`);
      if (b.style.trim()) lines.push(`Look and brand: ${b.style.trim()}`);
      if (b.files.length) {
        lines.push('Files (id, kind, name: what it is):');
        b.files.forEach((f, i) => {
          const obj = A.briefObject(doc, f.id);
          const where = f.kind === 'model' ? (obj ? `, in the scene as "${obj.name}"` : ', not in the scene (brief add)') : `, image ${i + 1} on the sheet`;
          lines.push(`- ${f.id} ${f.kind} "${f.name}"${where}: ${f.note.trim() || '(no note)'}`);
        });
      }
      if (b.questions.length) {
        lines.push('Your questions:');
        for (const q of b.questions) lines.push(`- ${q.question} → ${q.answer?.trim() ? JSON.stringify(q.answer.trim()) : '(not answered yet)'}`);
      }
    }
    const gaps = briefGaps(b, doc);
    lines.push(gaps.length ? `Missing: ${gaps.join(' ')}` : 'Nothing obvious missing.');
    if (asked.length) {
      const left = (doc.brief?.questions ?? []).filter((q) => asked.includes(q.id) && !q.answer?.trim()).length;
      lines.push(left ? `Asked ${asked.length}; ${left} not answered yet${p.wait ? ' (wait ran out)' : ''}: call brief later (or with wait) to read the answers.` : `Asked ${asked.length}; all answered.`);
    }
    let image: Awaited<ReturnType<typeof encodeImage>> | null = null;
    if (p.images && b) {
      const want = Array.isArray(p.images) ? new Set(p.images.map(String)) : null;
      const imgs = b.files.map((f, i) => ({ f, i })).filter(({ f }) => f.kind === 'image' && (!want || want.has(f.id)));
      if (imgs.length) image = await referenceSheet(imgs.slice(0, 8));
      else lines.push('No reference images.');
    }
    return { result: { message: lines.join('\n'), ...(image ? { image: image.data, mime: image.mime } : {}) }, note: asked.length ? `asked ${asked.length}` : 'read the Guide' };
  },

  async undo(p) {
    if (p.redo) redo();
    else undo();
    return { result: { ok: true } };
  },

  async get_history(p) {
    commitPending();
    const limit = Math.max(1, Math.min(300, Number(p.limit) || 30));
    const commits = useHistory.getState().commits;
    const list = commits
      .slice(-limit)
      .reverse()
      .map((c, i) => ({
        id: c.id,
        when: new Date(c.at).toISOString(),
        author: authorLabel(c.author) + (c.author.kind === 'agent' ? ' (you)' : ''),
        message: c.message,
        changes: c.changes.slice(0, 20),
        ...(i === 0 ? { current: true } : {}),
        ...(c.parent ? {} : { start: true }),
      }));
    return { result: { entries: list, total: commits.length }, note: `${list.length} of ${commits.length} entries` };
  },

  async revert_change(p) {
    const id = String(p.id ?? '');
    if (!id) throw new Error('Give the id of a history entry (see get_history).');
    const who = { kind: 'agent' as const };
    if (p.mode === 'restore') {
      const r = restoreVersion(id, who);
      return { result: { ok: true, message: r.message }, note: r.message };
    }
    const r = revertChange(id, who);
    return { result: { ok: true, message: r.message, ...(r.conflicts.length ? { kept_later_edits: r.conflicts } : {}) }, note: r.message };
  },
};

/** Commands that change the project or the view: the viewport holds still while they work. */
/** The export running now; renders and edits wait for it (they would show up in the video). */
let exporting: { abort: AbortController; label: string } | null = null;
const BUSY_DURING_EXPORT = new Set(['render_frame', 'inspect', 'export_stills', 'export_media', 'set_playhead']);

const MUTATING = new Set(['apply_setup', 'set_object', 'add_sample', 'animate_insertion', 'animate_explode', 'camera_move', 'import_file', 'add_font', 'copy_surface', 'transform_layers', 'place_on_mesh', 'undo', 'revert_change']);

export async function runAgentCommand(method: string, params: Params, progress?: Progress): Promise<Out> {
  const h = handlers[method];
  if (!h) throw new Error(`Unknown command "${method}" — update facecast-mcp to match this editor.`);
  if (exporting && (MUTATING.has(method) || BUSY_DURING_EXPORT.has(method)))
    throw new Error(`An export is running (${exporting.label}); "${method}" would change or interrupt it. Wait for it with export_status (wait_seconds), or stop it with export_status cancel: true.`);
  beginCommand(commandLabel(method, params));
  const before = useDoc.getState().doc;
  let changed = false;
  try {
    // What the user changed in the editor since the agent's last command: reported, so the
    // agent builds on it rather than undoing it.
    let userEdits: string[] = [];
    if (lastAgentDoc && before !== lastAgentDoc) {
      const d = diffSetup(await toSetup(lastAgentDoc), await toSetup(before));
      if (d) userEdits = changedPaths(d);
    }
    viewHandled = false;
    // Each command is its own undo step, never merged into an edit made just before it.
    newUndoStep();
    // Edits land at the playhead (keys, poses): it must not move while the agent works.
    if (MUTATING.has(method) && usePlayhead.getState().playing) usePlayhead.setState({ playing: false });
    // Commands that seek the playhead or swap the project would show in-between frames: the
    // viewport shows the last frame until the result is ready, then cross-fades to it.
    const release = MUTATING.has(method) && !params.dry_run ? freezeView() : () => undefined;
    let out: Out;
    try {
      // Changes the command makes are the agent's own entry in the history.
      out = await asAuthor({ kind: 'agent', name: commandLabel(method, params) }, () => h(params, progress));
    } finally {
      release();
    }
    const after = useDoc.getState().doc;
    changed = after !== before;
    if (changed) {
      const d = diffSetup(await toSetup(before), await toSetup(after));
      // The agent knows the effect of its own commands.
      if (d && !viewHandled && agentView) agentView = mergeNamed(agentView, d) as Record<string, unknown>;
      // What the agent knows includes the effect of its own command (not the user's edits).
      if (d && agentFull && method !== 'get_scene') agentFull = mergeNamed(agentFull, d) as Record<string, unknown>;
      if (d) flashChanges(d, after);
    }
    lastAgentDoc = after;
    if (userEdits.length && out.result && typeof out.result === 'object' && !Array.isArray(out.result)) {
      out.result = {
        ...(out.result as Record<string, unknown>),
        user_edits_since_last_command: summarizePaths(userEdits),
      };
    }
    return out;
  } finally {
    endCommand(changed);
  }
}

/** Shows briefly in the viewport which surfaces and objects a command changed. */
function flashChanges(patch: Record<string, unknown>, doc: Doc) {
  const names = (v: unknown) =>
    v && typeof v === 'object'
      ? Object.keys(v)
          .filter((k) => k !== '$order' && (v as Record<string, unknown>)[k] !== null)
          .map((k) => k.toLowerCase())
      : [];
  const surfaces = names(patch.surfaces);
  const objects = names(patch.objects);
  engine.flash({
    surfaceIds: doc.surfaces.filter((s) => surfaces.includes(s.name.toLowerCase())).map((s) => s.id),
    objectIds: doc.objects.filter((o) => objects.includes(o.name.toLowerCase())).map((o) => o.id),
  });
}
