import * as THREE from 'three';
import type { Doc, EaseName, LayerKind, MaterialPart, SampleId, SceneObject } from './types';
import { explodeMoves, type ExplodeMode, type ExplodeMove } from './core/explode';
import type { Vec3 } from './core/insertion';
import { MATERIAL_PRESETS, nextMaterialName, presetById } from './core/materials';
import { insertionKeys, type InsertOptions } from './core/insertion';
import { CAMERA_MOVES, cameraMoveKeys, type CameraMoveOptions, type Focus } from './core/cameraMoves';
import { useDoc, keyAt, upsertKey, type LoadOptions } from './state/store';
import { objectTransformAt } from './three/sceneObject';
import { fontFamilyValue, isFontFile } from './content/fonts';
import { analyseFile, isAudioFile } from './audio/import';
import { useUI } from './state/ui';
import { usePlayhead } from './state/playhead';
import { createAsset, getAssetBlob, putAsset, clearAssets } from './state/assets';
import { engine } from './three/engine';
import { formatFromName } from './three/loaders';
import { demoSurfaces, sampleDoc } from './demo';
import { MAIN_OBJECT, emptyDoc, makeObject, setMainSource } from './core/docDefaults';
import { emptyBrief } from './core/brief';
import type { AssetBytes } from './core/project';

/** Kept in sync with core/project.ts; the zip code itself is loaded on demand. */
const PROJECT_EXT = '.facecast';
const HISTORY_EXT = '.facecast-history';
import { PRESETS, presetMaterial } from './presets';
import { uid } from './core/ids';
import { downloadBlob } from './export/download';

const toast = (t: string, k?: 'info' | 'error' | 'success') => useUI.getState().toast(t, k);

export type ObjectChannel = 'px' | 'py' | 'pz' | 'rx' | 'ry' | 'rz' | 'scale';

/**
 * Sets transform channels of an object. Channels that are animated get a key at the
 * playhead (auto-key); the others change the object's base value. Unchanged values are
 * skipped, so dragging along one axis never adds keys to the others.
 */
export function setObjectTransform(id: string, values: Partial<Record<ObjectChannel, number>>) {
  const t = usePlayhead.getState().time;
  const doc = useDoc.getState().doc;
  const obj = doc.objects.find((o) => o.id === id);
  if (!obj) return;
  const now = objectTransformAt(obj, t);
  const current: Record<ObjectChannel, number> = {
    px: now.position[0], py: now.position[1], pz: now.position[2],
    rx: now.rotation[0], ry: now.rotation[1], rz: now.rotation[2],
    scale: now.scale,
  };
  const changed = (Object.entries(values) as [ObjectChannel, number][]).filter(([ch, v]) => Number.isFinite(v) && Math.abs(v - current[ch]) > 1e-6);
  if (!changed.length) return;
  const record = useUI.getState().autoKey;
  useDoc.getState().mutate((d) => {
    const o = d.objects.find((x) => x.id === id);
    if (!o) return;
    for (const [ch, v] of changed) {
      if (o.tracks[ch]?.length) o.tracks[ch] = upsertKey(o.tracks[ch], t, v, d.timeline.fps);
      else if (record) {
        // Auto-key on a channel that wasn't animated: it moves from where it was (at 0 s) to here.
        const keys = t > 0.5 / d.timeline.fps ? upsertKey([], 0, current[ch], d.timeline.fps) : [];
        o.tracks[ch] = upsertKey(keys, t, v, d.timeline.fps);
      }
      else if (ch === 'scale') o.scale = v;
      else if (ch[0] === 'p') o.position['xyz'.indexOf(ch[1])] = v;
      else o.rotation['xyz'.indexOf(ch[1])] = v;
    }
  });
}

const TRANSFORM_CHANNELS: ObjectChannel[] = ['px', 'py', 'pz', 'rx', 'ry', 'rz', 'scale'];

/** Keys every transform channel of an object at the playhead (its current placement). */
export function keyObjectTransform(id: string) {
  const t = usePlayhead.getState().time;
  useDoc.getState().mutate((d) => {
    const o = d.objects.find((x) => x.id === id);
    if (!o) return;
    const now = objectTransformAt(o, t);
    const values = [...now.position, ...now.rotation, now.scale];
    TRANSFORM_CHANNELS.forEach((ch, i) => (o.tracks[ch] = upsertKey(o.tracks[ch] ?? [], t, values[i], d.timeline.fps)));
  });
}

/**
 * Builds an insertion (or removal) move for an object. Its placement at the playhead is the
 * seated pose: put it where it belongs first, then call this. Keys of the moved channels
 * inside the new time range are replaced.
 */
export function animateInsertion(id: string, opts: InsertOptions) {
  const doc = useDoc.getState().doc;
  const obj = doc.objects.find((o) => o.id === id);
  if (!obj) return;
  const pose = objectTransformAt(obj, usePlayhead.getState().time);
  const keys = insertionKeys(pose, opts);
  const end = opts.start + opts.duration;
  const fps = doc.timeline.fps;
  const channels: ObjectChannel[] = opts.style === 'approach' || Object.keys(obj.tracks).some((k) => k[0] === 'r') ? ['px', 'py', 'pz', 'rx', 'ry', 'rz'] : ['px', 'py', 'pz'];
  useDoc.getState().mutate((d) => {
    const o = d.objects.find((x) => x.id === id);
    if (!o) return;
    d.timeline.duration = Math.max(d.timeline.duration, Math.min(600, Math.ceil(end * 2) / 2));
    for (const ch of channels) {
      const i = 'xyz'.indexOf(ch[1]);
      let track = (o.tracks[ch] ?? []).filter((k) => k.t < opts.start - 0.5 / fps || k.t > end + 0.5 / fps);
      for (const k of keys) {
        track = upsertKey(track, k.t, ch[0] === 'p' ? k.position[i] : k.rotation[i], fps);
        const key = track.find((x) => Math.abs(x.t - k.t) < 0.5 / fps)!;
        key.ease = k.ease;
      }
      o.tracks[ch] = track;
    }
  });
  usePlayhead.setState({ time: opts.start, playing: false });
}

/**
 * Explodes or assembles several objects along an axis, one after another. Each object's
 * assembled place is read where its move starts (explode) or ends (assemble); keys inside
 * its move are replaced. Returns the moves, in object order.
 */
export function animateExplode(ids: string[], o: { axis: Vec3; distances: number[]; start: number; duration: number; stagger: number; mode: ExplodeMode; ease: EaseName }): ExplodeMove[] {
  const doc = useDoc.getState().doc;
  const objs = ids.map((id) => doc.objects.find((x) => x.id === id)!).filter(Boolean);
  // Assembled pose at the right moment for each part.
  const bases = objs.map((obj, i) => {
    const t0 = o.start + i * o.stagger;
    return objectTransformAt(obj, o.mode === 'explode' ? t0 : t0 + o.duration).position as Vec3;
  });
  const moves = explodeMoves(bases, o);
  const fps = doc.timeline.fps;
  const end = Math.max(...moves.map((m) => m.t1));
  useDoc.getState().mutate((d) => {
    d.timeline.duration = Math.max(d.timeline.duration, Math.min(600, Math.ceil(end * 2) / 2));
    objs.forEach((obj, i) => {
      const x = d.objects.find((y) => y.id === obj.id);
      if (!x) return;
      const m = moves[i];
      for (const [k, ch] of (['px', 'py', 'pz'] as const).entries()) {
        // Static axes stay without keys when the move doesn't touch them.
        if (!x.tracks[ch] && Math.abs(m.from[k] - m.to[k]) < 1e-9 && Math.abs(m.from[k] - x.position[k]) < 1e-9) continue;
        let track = (x.tracks[ch] ?? []).filter((kf) => kf.t < m.t0 - 0.5 / fps || kf.t > m.t1 + 0.5 / fps);
        track = upsertKey(track, m.t0, m.from[k], fps);
        track.find((kf) => Math.abs(kf.t - m.t0) < 0.5 / fps)!.ease = o.ease;
        track = upsertKey(track, m.t1, m.to[k], fps);
        x.tracks[ch] = track;
      }
    });
  });
  usePlayhead.setState({ time: o.start, playing: false });
  return moves;
}

/** Moves the selected object by a small step (keyboard nudge). */
export function nudgeSelectedObject(axis: 'x' | 'y' | 'z', delta: number) {
  const doc = useDoc.getState().doc;
  const id = useUI.getState().selectedObjectId;
  const obj = doc.objects.find((o) => o.id === id);
  if (!obj || doc.objects.length < 2) return false;
  const now = objectTransformAt(obj, usePlayhead.getState().time);
  const ch = `p${axis}` as ObjectChannel;
  setObjectTransform(obj.id, { [ch]: now.position['xyz'.indexOf(axis)] + delta });
  return true;
}

export async function loadSample(id: SampleId, withDemo = true) {
  const doc = sampleDoc(id);
  useUI.getState().set({ selection: [], selectedSurfaceId: null, selectedLayerId: null, cameraFollow: true });
  try {
    useUI.getState().set({ loading: 'Loading sample…' });
    await engine.syncObjects(doc);
    if (withDemo) doc.surfaces = demoSurfaces(engine, id);
  } finally {
    useUI.getState().set({ loading: null });
  }
  clearAssets();
  useDoc.getState().load(doc);
  engine.frame();
  usePlayhead.getState().setTime(0);
  usePlayhead.getState().play();
  if (doc.surfaces[0]) useUI.getState().selectSurface(doc.surfaces[0].id, doc.surfaces[0].layers.at(-1)?.id ?? null);
}

export function newProject() {
  clearAssets();
  useDoc.getState().load(emptyDoc());
  useUI.getState().set({ selection: [], selectedSurfaceId: null, selectedLayerId: null });
}

const MEDIA: Record<string, LayerKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  svg: 'image',
  gif: 'gif',
  mp4: 'video',
  webm: 'video',
  mov: 'video',
  json: 'lottie',
};

export function mediaKindFromName(name: string): LayerKind | null {
  return MEDIA[name.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

export async function openFiles(files: FileList | File[]) {
  for (const f of Array.from(files)) await openFile(f);
}

export async function openFile(file: File) {
  const name = file.name;
  if (name.toLowerCase().endsWith(PROJECT_EXT) || name.toLowerCase().endsWith(HISTORY_EXT)) return loadProjectFile(file);
  const format = formatFromName(name);
  if (format) {
    const meta = createAsset(file, name);
    const prev = useDoc.getState().doc;
    const doc: Doc = { ...emptyDoc(), name: name.replace(/\.[^.]+$/, ''), scene: prev.scene, timeline: prev.timeline };
    setMainSource(doc, { kind: 'file', assetId: meta.id, name, format }, prev.objects[0]?.upAxis ?? 'y');
    doc.assets = [meta];
    useUI.getState().set({ selection: [], selectedSurfaceId: null, selectedLayerId: null });
    // Keep the new blob, drop assets of the previous project.
    clearAssets(new Set([meta.id]));
    useDoc.getState().load(doc);
    toast(`Loaded ${name}. Click a face to select it.`, 'success');
    return;
  }
  if (/\.(hdr|exr)$/i.test(name)) return setHdri(file);
  if (isFontFile(name)) return void addFont(file);
  if (/\.(srt|vtt)$/i.test(name)) return void (await setCaptionsFile(file));
  if (isAudioFile(name)) return setSoundtrack(file);
  const kind = mediaKindFromName(name);
  if (kind) return addMediaLayer(file, kind);
  toast(`Unsupported file: ${name}`, 'error');
}

/**
 * Subtitles from an SRT or WebVTT file: replace the project's cues, burned in unless the
 * project already chose otherwise. Returns how many cues were read.
 */
export async function setCaptionsFile(file: Blob, burnIn?: boolean): Promise<number> {
  const { parseCaptions } = await import('./core/captions');
  const cues = parseCaptions(await file.text());
  if (!cues.length) {
    toast('No subtitles found in that file (SRT or WebVTT).', 'error');
    return 0;
  }
  useDoc.getState().mutate((d) => {
    d.captions = { ...(d.captions ?? {}), cues, burnIn: burnIn ?? d.captions?.burnIn ?? true };
  });
  toast(`${cues.length} subtitles loaded${useDoc.getState().doc.captions?.burnIn ? ', shown in the picture' : ''}.`, 'success');
  return cues.length;
}

/**
 * Sets the project's soundtrack. The file is kept in its original (compressed) format;
 * a small loudness analysis is stored with the project for audio-reactive visuals.
 */
export async function setSoundtrack(file: Blob | null, name = (file as File | null)?.name ?? 'Audio') {
  const store = useDoc.getState();
  if (!file) {
    store.mutate((d) => {
      d.assets = d.assets.filter((a) => a.id !== d.audio?.assetId);
      d.audio = null;
    });
    return;
  }
  useUI.getState().set({ loading: 'Analysing audio…' });
  try {
    const { envelope, duration } = await analyseFile(file);
    const meta = createAsset(file, name);
    store.mutate((d) => {
      const prev = d.audio;
      d.assets = d.assets.filter((a) => a.id !== prev?.assetId);
      d.assets.push(meta);
      d.audio = { assetId: meta.id, name, duration, offset: prev?.offset ?? 0, volume: prev?.volume ?? 1, delivery: prev?.delivery ?? 'embed', url: prev?.url ?? '', envelope };
      // A soundtrack longer than the timeline usually means the timeline should cover it.
      if (!prev && duration > d.timeline.duration && duration <= 600) d.timeline.duration = Math.ceil(duration * 10) / 10;
    });
    toast(`Soundtrack: ${name} (${(file.size / 1e6).toFixed(1)} MB)`, 'success');
  } catch (e) {
    toast(`Could not read the audio file: ${(e as Error).message}`, 'error');
  } finally {
    useUI.getState().set({ loading: null });
  }
}

/** Adds a font file to the project; applies it to the selected text/label layer, if any. Returns the font-family value. */
export function addFont(file: File): string {
  const meta = createAsset(file, file.name);
  const family = fontFamilyValue(meta.id);
  const ui = useUI.getState();
  let applied = false;
  useDoc.getState().mutate((d) => {
    d.assets.push(meta);
    const layer = d.surfaces.find((s) => s.id === ui.selectedSurfaceId)?.layers.find((l) => l.id === ui.selectedLayerId);
    if (layer && 'font' in layer.params) {
      layer.params.font = family;
      applied = true;
    }
  });
  toast(applied ? `Font ${file.name} applied to the selected layer.` : `Font ${file.name} added. Pick it in the Font menu of a text or label layer.`, 'success');
  return family;
}

export function setHdri(file: File | null) {
  const store = useDoc.getState();
  if (!file) {
    store.mutate((d) => {
      d.scene.hdri = null;
    });
    return;
  }
  const meta = createAsset(file, file.name);
  store.mutate((d) => {
    d.assets = d.assets.filter((a) => a.id !== d.scene.hdri);
    d.assets.push(meta);
    d.scene.hdri = meta.id;
  });
  toast(`Environment: ${file.name}`, 'success');
}

export function addMediaLayer(file: File, kind: LayerKind) {
  const ui = useUI.getState();
  const sid = ui.selectedSurfaceId;
  if (!sid) {
    toast('Select or create a Surface first, then drop media onto it.', 'error');
    return;
  }
  const meta = createAsset(file, file.name);
  const store = useDoc.getState();
  store.mutate((d) => {
    d.assets.push(meta);
  });
  const id = store.addLayer(sid, kind, { assetId: meta.id, name: file.name, fit: kind === 'image' ? 'fit' : 'fill' });
  ui.selectSurface(sid, id);
}

/** Swaps the media of an existing image/video/GIF/Lottie layer, keeping its place and settings. */
export function replaceLayerMedia(surfaceId: string, layerId: string, file: File): string {
  const meta = createAsset(file, file.name);
  useDoc.getState().mutate((d) => {
    d.assets.push(meta);
    const l = d.surfaces.find((s) => s.id === surfaceId)?.layers.find((x) => x.id === layerId);
    if (!l) return;
    const old = l.assetId;
    l.assetId = meta.id;
    if (old && !d.surfaces.some((s) => s.layers.some((x) => x.assetId === old))) d.assets = d.assets.filter((a) => a.id !== old);
  });
  return layerId;
}

export function createSurfaceFromSelection(name?: string): string | null {
  const ui = useUI.getState();
  if (!ui.selection.length) {
    toast('Click a face on the model first.', 'error');
    return null;
  }
  const id = useDoc.getState().addSurface(ui.selection, name);
  ui.set({ selection: [] });
  ui.selectSurface(id, null);
  return id;
}

export function replaceSurfaceFaces(surfaceId: string) {
  const sel = useUI.getState().selection;
  if (!sel.length) return;
  useDoc.getState().updateSurface(surfaceId, (s) => {
    s.parts = structuredClone(sel);
  });
  useUI.getState().set({ selection: [] });
}

export function duplicateSurface(surfaceId: string) {
  const store = useDoc.getState();
  const src = store.doc.surfaces.find((s) => s.id === surfaceId);
  if (!src) return;
  const id = uid('s');
  store.mutate((d) => {
    const copy = structuredClone(src);
    copy.id = id;
    copy.name = `${src.name} copy`;
    copy.layers = copy.layers.map((l) => ({ ...l, id: uid('l') }));
    d.surfaces.splice(d.surfaces.findIndex((s) => s.id === surfaceId) + 1, 0, copy);
  });
  useUI.getState().selectSurface(id, null);
}

export function applyPreset(surfaceId: string, presetId: string, replace = true) {
  const preset = PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  const layers = preset.layers();
  useDoc.getState().updateSurface(surfaceId, (s) => {
    s.material = presetMaterial(preset, s.material);
    s.layers = replace ? layers : [...s.layers, ...layers];
  });
  useUI.getState().selectSurface(surfaceId, layers.at(-1)?.id ?? null);
}

export function addCameraKey() {
  if (!engine.camera) return;
  const t = usePlayhead.getState().time;
  const store = useDoc.getState();
  const pose = engine.currentPose();
  const existing = keyAt(store.doc.cameraKeys, t, store.doc.timeline.fps);
  const shotId = store.addShot({ ...pose });
  store.mutate((d) => {
    if (existing) d.cameraKeys = d.cameraKeys.map((k) => (k.id === existing.id ? { ...k, shotId } : k));
    else d.cameraKeys = [...d.cameraKeys, { id: uid('k'), t, shotId, ease: 'easeInOut' as const }].sort((a, b) => a.t - b.t);
  });
  useUI.getState().set({ cameraFollow: true });
  toast(`Camera shot saved at ${t.toFixed(2)}s`, 'success');
}

/** Name prefix of shots made by camera moves; unused ones are cleaned up. */
const MOVE_SHOT = '↝ ';

/**
 * Turns the current view into a camera move between `start` and `start + duration`,
 * replacing the camera keys in that range. With `focus`, the move centres on that object
 * (and "follow" tracks it). With `clip`, the range is also saved as a named scene, which
 * the movie export can render on its own.
 */
export function createCameraMove(opts: CameraMoveOptions & { focus: string | null; focusAll?: boolean; clip?: string }) {
  const doc = useDoc.getState().doc;
  const base = engine.currentPose();
  const needsFocus = opts.focus !== null || !!opts.focusAll || opts.kind === 'follow' || opts.kind === 'close-up';
  let focus: Focus | undefined;
  if (needsFocus) {
    const cache = new Map<number, ReturnType<typeof engine.boundsAt>>();
    const at = (t: number) => {
      const k = Math.round(t * 1000);
      if (!cache.has(k)) cache.set(k, engine.boundsAt(doc, opts.focus, t));
      return cache.get(k)!;
    };
    focus = { center: (t) => at(t).center, radius: at(opts.start).radius };
  }
  const keys = cameraMoveKeys(base, opts, focus);
  // Put the objects back where the playhead is.
  engine.applyTime(doc, usePlayhead.getState().time, { playing: false, followCamera: false });
  const label = CAMERA_MOVES.find((m) => m.value === opts.kind)?.label ?? 'Move';
  const end = opts.start + Math.max(0.1, opts.duration);
  const eps = 0.5 / doc.timeline.fps;
  useDoc.getState().mutate((d) => {
    d.timeline.duration = Math.max(d.timeline.duration, Math.min(600, Math.ceil(end * 2) / 2));
    const kept = d.cameraKeys.filter((k) => k.t < opts.start - eps || k.t > end + eps);
    const added = keys.map((k, i) => {
      const shotId = uid('c');
      d.shots.push({ id: shotId, name: `${MOVE_SHOT}${label} ${i + 1}`, position: k.pose.position, target: k.pose.target, fov: k.pose.fov });
      return { id: uid('k'), t: k.t, shotId, ease: k.ease };
    });
    d.cameraKeys = [...kept, ...added].sort((a, b) => a.t - b.t);
    const used = new Set(d.cameraKeys.map((k) => k.shotId));
    d.shots = d.shots.filter((s) => used.has(s.id) || !s.name.startsWith(MOVE_SHOT));
    if (opts.clip) {
      const existing = d.scenes.find((s) => s.name === opts.clip);
      if (existing) Object.assign(existing, { start: opts.start, end });
      else d.scenes.push({ id: uid('sc'), name: opts.clip, start: opts.start, end, loop: false, next: null });
    }
  });
  useUI.getState().set({ cameraFollow: true });
  usePlayhead.setState({ time: opts.start, playing: false });
  toast(`${label}: ${keys.length} camera keys, ${opts.start.toFixed(1)}–${end.toFixed(1)} s${opts.clip ? ` · clip "${opts.clip}"` : ''}`, 'success');
}

export function gotoShot(shotId: string) {
  const s = useDoc.getState().doc.shots.find((x) => x.id === shotId);
  if (!s) return;
  useUI.getState().set({ cameraFollow: false });
  engine.applyPose({ position: s.position, target: s.target, fov: s.fov, roll: s.roll });
}

/**
 * Applies the soundtrack's viewer delivery to a copy of the doc: 'link' and 'none' leave the
 * audio file out (the small reaction envelope stays, so visuals still move to the music).
 */
export function docForViewer(src: Doc): Doc {
  const a = src.audio;
  if (!a?.assetId || a.delivery === 'embed') return src;
  const doc = structuredClone(src);
  doc.assets = doc.assets.filter((x) => x.id !== a.assetId);
  doc.audio = { ...a, assetId: null };
  return doc;
}

/**
 * An asset's bytes as they go into a viewer export: an embedded soundtrack is compressed
 * when that makes it meaningfully smaller.
 */
export async function viewerAssetBlob(doc: Doc, id: string): Promise<Blob | undefined> {
  const blob = getAssetBlob(id);
  if (!blob || id !== doc.audio?.assetId) return blob;
  const { audioForViewer } = await import('./audio/encode');
  return audioForViewer(blob);
}

/**
 * The project as .facecast bytes. `forViewer` applies the soundtrack's viewer delivery and
 * the project's publish setting: view-only copies are locked (see core/locked.ts) unless
 * `viewOnly` overrides it.
 */
/** withHistory: a .facecast-history file, the project with its history (and media earlier versions use). */
export async function projectBytes(opts: { forViewer?: boolean; viewOnly?: boolean; withHistory?: boolean } = {}): Promise<Uint8Array> {
  const source = useDoc.getState().doc;
  const doc = opts.forViewer ? structuredClone(docForViewer(source)) : source;
  if (opts.forViewer) delete doc.publish;
  const assets: AssetBytes[] = [];
  for (const a of doc.assets) {
    const blob = opts.forViewer ? await viewerAssetBlob(doc, a.id) : getAssetBlob(a.id);
    if (blob && opts.forViewer && blob.type && blob.type !== a.mime) Object.assign(a, { mime: blob.type, size: blob.size });
    if (blob) assets.push({ id: a.id, data: new Uint8Array(await blob.arrayBuffer()) });
  }
  const { serializeProject } = await import('./core/project');
  // A small still of the current view lets <facecast-viewer> show something right away.
  const still = engine.exporting ? null : await engine.capturePoster();
  const poster = still ? { data: new Uint8Array(await still.arrayBuffer()), ext: still.type === 'image/webp' ? 'webp' : 'png' } : undefined;
  let history: { data: unknown; assetIds: string[] } | undefined;
  if (opts.withHistory && !opts.forViewer) {
    const H = await import('./state/history');
    // Entries made just now get their messages a moment later: wait for them.
    await H.historySettled();
    const data = H.exportHistory();
    if (data) {
      const extra = [...H.historyAssets()].filter(([id]) => !doc.assets.some((a) => a.id === id));
      for (const [id] of extra) {
        const blob = getAssetBlob(id);
        if (blob) assets.push({ id, data: new Uint8Array(await blob.arrayBuffer()) });
      }
      history = { data: { ...data, mimes: Object.fromEntries(extra) }, assetIds: extra.map(([id]) => id) };
    }
  }
  const bytes = serializeProject(doc, assets, poster, history);
  if (!opts.forViewer || !(opts.viewOnly ?? source.publish?.viewOnly)) return bytes;
  const { lockProject } = await import('./core/locked');
  return lockProject(bytes, source.publish?.domains ?? []);
}

/** Sets how viewer copies are saved (one undo step). */
export function setPublish(p: { viewOnly?: boolean; domains?: string[] }) {
  useDoc.getState().mutate((d) => {
    const cur = d.publish ?? { viewOnly: false, domains: [] };
    d.publish = { viewOnly: p.viewOnly ?? cur.viewOnly, domains: p.domains ?? cur.domains };
  });
}

/** Saves the project with its history, as a .facecast-history file (plain .facecast saves never include it). */
export async function saveProjectWithHistory() {
  const doc = useDoc.getState().doc;
  const bytes = await projectBytes({ withHistory: true });
  downloadBlob(new Blob([bytes as BlobPart], { type: 'application/zip' }), `${slug(doc.name)}${HISTORY_EXT}`);
  toast('Saved the project with its history', 'success');
}

export async function saveProject(opts: { forViewer?: boolean } = {}) {
  const doc = useDoc.getState().doc;
  const bytes = await projectBytes(opts);
  const locked = opts.forViewer && !!doc.publish?.viewOnly;
  downloadBlob(new Blob([bytes as BlobPart], { type: 'application/zip' }), `${slug(doc.name)}${opts.forViewer ? (locked ? '-view-only' : '-viewer') : ''}${PROJECT_EXT}`);
  toast(
    opts.forViewer
      ? `Saved for viewers${locked ? ', view-only' : ''} (${(bytes.length / 1048576).toFixed(2)} MB)${locked ? '. Keep the editable project to make changes later.' : ''}`
      : 'Project saved',
    'success',
  );
}

export async function loadProjectBytes(bytes: Uint8Array, opts?: LoadOptions) {
  const { deserializeProject } = await import('./core/project');
  const { doc, assets, history } = deserializeProject(bytes);
  const mimes = ((history as { mimes?: Record<string, string> } | undefined)?.mimes ?? {}) as Record<string, string>;
  clearAssets();
  for (const a of assets) {
    const meta = doc.assets.find((m) => m.id === a.id);
    putAsset(a.id, new Blob([a.data as BlobPart], { type: meta?.mime ?? mimes[a.id] ?? 'application/octet-stream' }));
  }
  useUI.getState().set({ selection: [], selectedSurfaceId: doc.surfaces[0]?.id ?? null, selectedLayerId: null, cameraFollow: true });
  useDoc.getState().load(doc, opts);
  usePlayhead.getState().setTime(0);
  // A .facecast-history file: its history continues here.
  if (history && !opts?.keepHistory) {
    const { importHistory } = await import('./state/history');
    await importHistory(history as never, useDoc.getState().doc, opts?.message ?? 'Opened with its history');
  }
}

/** Finished example projects shipped with the app (public/samples). */
export const EXAMPLE_PROJECTS = [
  { file: 'dock.facecast', label: 'Phone docking (moves, camera clips, sound)' },
  { file: 'timed.facecast', label: 'Phone with scenes (call, charging)' },
  { file: 'speaker.facecast', label: 'Speaker with light ring' },
  { file: 'teaser.facecast', label: 'Product launch film: a satellite phone comes apart, orbit shot' },
  // Built from open-licensed CAD by other authors: see public/samples/CREDITS.md.
  { file: 'laptop.facecast', label: 'Laptop: lid opens, expansion cards slide in' },
  { file: 'macropad.facecast', label: 'MacroPad: assembles, OLED and RGB keys' },
  { file: 'keyboard.facecast', label: 'Keyboard: assembles, RGB wave' },
];

export async function openExampleProject(file: string) {
  useUI.getState().set({ loading: 'Opening example…' });
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}samples/${file}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await loadProjectBytes(new Uint8Array(await res.arrayBuffer()));
    usePlayhead.getState().play();
  } catch (e) {
    toast(`Could not open the example: ${(e as Error).message}`, 'error');
  } finally {
    useUI.getState().set({ loading: null });
  }
}

export async function loadProjectFile(file: File) {
  try {
    await loadProjectBytes(new Uint8Array(await file.arrayBuffer()));
    toast(`Opened ${file.name}`, 'success');
  } catch (e) {
    toast(`Could not open project: ${(e as Error).message}`, 'error');
  }
}

export function slug(s: string) {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'facecast';
}

// ------------------------------------------------------------------ objects

/** Position for a new object: just to the right of everything that is already there. */
function nextObjectPosition(): [number, number, number] {
  const box = engine.sceneBox();
  if (box.isEmpty()) return [0, 0, 0];
  return [Math.round((box.max.x + 1.15) * 100) / 100, 0, 0];
}

function addObject(source: import('./types').ModelSource, name?: string) {
  const store = useDoc.getState();
  const id = uid('o');
  store.mutate((d) => {
    let n = name ?? (source.kind === 'sample' ? source.id[0].toUpperCase() + source.id.slice(1) : source.name.replace(/\.[^.]+$/, ''));
    const base = n;
    for (let i = 2; d.objects.some((o) => o.name === n); i++) n = `${base} ${i}`;
    // Files added to objects kept at their real size (one CAD set) keep theirs too.
    const units = source.kind === 'file' ? d.objects.find((o) => o.units)?.units : undefined;
    d.objects.push(makeObject(source, { id, name: n, position: d.objects.length ? nextObjectPosition() : [0, 0, 0], ...(units ? { units } : {}) }));
    d.model = d.objects[0].source;
  });
  useUI.getState().set({ selectedObjectId: id });
  return id;
}

export function addObjectFile(file: File): string | null {
  const format = formatFromName(file.name);
  if (!format) {
    toast(`Unsupported 3D file: ${file.name}`, 'error');
    return null;
  }
  const meta = createAsset(file, file.name);
  useDoc.getState().mutate((d) => void d.assets.push(meta));
  const id = addObject({ kind: 'file', assetId: meta.id, name: file.name, format });
  toast(`Added ${file.name}. Move it in the Objects panel or keyframe its position.`, 'success');
  return id;
}

export function addSampleObject(id: SampleId) {
  addObject({ kind: 'sample', id });
}

/** Removes an object, the faces that belonged to it, and Surfaces left without faces. */
export function removeObject(id: string) {
  const store = useDoc.getState();
  const mainId = store.doc.objects[0]?.id;
  store.mutate((d) => {
    // Children stay where they are: their positions were relative to the removed object.
    const gone = d.objects.find((o) => o.id === id);
    const plain = !!gone && gone.rotation.every((r) => !r) && gone.scale === 1;
    const lift = (o: SceneObject): SceneObject => {
      if (!plain) return { ...o, parent: gone?.parent ?? null };
      const add = (v: number, i: number) => v + gone!.position[i];
      const tracks = { ...o.tracks };
      for (const [i, ch] of ['px', 'py', 'pz'].entries()) if (tracks[ch]) tracks[ch] = tracks[ch].map((k) => (typeof k.v === 'number' ? { ...k, v: add(k.v, i) } : k));
      return { ...o, parent: gone!.parent ?? null, position: o.position.map(add) as SceneObject['position'], tracks };
    };
    d.objects = d.objects.filter((o) => o.id !== id).map((o) => (o.parent === id ? lift(o) : o));
    d.surfaces = d.surfaces
      .map((s) => ({ ...s, parts: s.parts.filter((p) => (p.object ?? mainId) !== id) }))
      .filter((s) => s.screen || s.state || s.parts.length > 0);
    // The first object is the main one; faces without an object id belong to it.
    const newMain = d.objects[0]?.id;
    if (newMain !== mainId) d.surfaces.forEach((s) => s.parts.forEach((p) => (p.object = p.object ?? mainId)));
    d.model = d.objects[0]?.source ?? null;
  });
  useUI.getState().set({ selectedObjectId: null, selection: [] });
}

/**
 * Activates a scene like a viewer's button does: it plays from its start and the viewport
 * (camera included, even after orbiting) blends into it with the scene's transition.
 */
export function playSceneFromView(scene: { id: string; start: number }) {
  useUI.getState().set({ cameraFollow: true });
  usePlayhead.getState().playScene(scene.id, scene.start);
}

// ---------------------------------------------------------------- the Guide (a brief for agents)

/** Changes the Guide (created on first use). */
export function updateBrief(recipe: (b: import('./types').Brief) => void) {
  useDoc.getState().mutate((d) => {
    d.brief ??= emptyBrief();
    recipe(d.brief);
  });
}

/** Adds 3D files and images to the Guide (kept in the project, not yet in the scene). Returns how many were taken. */
export function addBriefFiles(files: FileList | File[]): number {
  const taken = Array.from(files).filter((f) => formatFromName(f.name) || mediaKindFromName(f.name) === 'image');
  const skipped = Array.from(files).length - taken.length;
  if (skipped) toast(`${skipped} file${skipped === 1 ? '' : 's'} skipped: the Guide takes 3D models and images.`, 'error');
  if (!taken.length) return 0;
  const metas = taken.map((f) => ({ file: f, meta: createAsset(f, f.name) }));
  useDoc.getState().mutate((d) => {
    d.brief ??= emptyBrief();
    for (const { file, meta } of metas) {
      d.assets.push(meta);
      d.brief.files.push({ id: uid('f'), assetId: meta.id, name: file.name, kind: formatFromName(file.name) ? 'model' : 'image', note: '' });
    }
  });
  return taken.length;
}

/** Removes a file from the Guide (and from the project, unless the scene uses it). */
export function removeBriefFile(id: string) {
  useDoc.getState().mutate((d) => {
    const f = d.brief?.files.find((x) => x.id === id);
    if (!f || !d.brief) return;
    d.brief.files = d.brief.files.filter((x) => x.id !== id);
    const used = d.objects.some((o) => o.source.kind === 'file' && o.source.assetId === f.assetId);
    if (!used) d.assets = d.assets.filter((a) => a.id !== f.assetId);
  });
}

/** The scene object made from a Guide model, if it was added. */
export function briefObject(doc: Doc, fileId: string) {
  const f = doc.brief?.files.find((x) => x.id === fileId);
  return f ? doc.objects.find((o) => o.source.kind === 'file' && o.source.assetId === f.assetId) : undefined;
}

/** Puts a Guide model into the scene (once); returns the object's id. */
export function addBriefModel(fileId: string): string {
  const doc = useDoc.getState().doc;
  const f = doc.brief?.files.find((x) => x.id === fileId);
  if (!f || f.kind !== 'model') throw new Error(`No 3D file with id "${fileId}" in the Guide.`);
  const existing = briefObject(doc, fileId);
  if (existing) return existing.id;
  const format = formatFromName(f.name)!;
  const source = { kind: 'file' as const, assetId: f.assetId, name: f.name, format };
  if (!doc.objects.length) {
    // The first model becomes the main one, keeping everything else in the project.
    const id = uid('o');
    useDoc.getState().mutate((d) => {
      d.objects.push(makeObject(source, { id, name: f.name.replace(/\.[^.]+$/, '') }));
      d.model = d.objects[0].source;
    });
    return id;
  }
  return addObject(source);
}

// ---------------------------------------------------------------- part materials

/**
 * Turns the face selection into material parts: whole meshes ('parts'), or only the selected
 * triangles ('faces', for models that are one mesh, like most STL files).
 */
function selectionParts(mode: 'parts' | 'faces'): MaterialPart[] {
  return useUI.getState().selection
    .filter((p) => p.triangles.length)
    .map((p) => ({ ...(p.object ? { object: p.object } : {}), meshKey: p.meshKey, ...(mode === 'faces' ? { triangles: [...p.triangles] } : {}) }));
}

const samePart = (a: MaterialPart, b: MaterialPart) => (a.object ?? MAIN_OBJECT) === (b.object ?? MAIN_OBJECT) && a.meshKey === b.meshKey;

/** Adds parts to a material, and takes them off any other material (a part wears one). */
function assignParts(d: Doc, id: string, parts: MaterialPart[]) {
  const whole = parts.filter((p) => !p.triangles);
  for (const m of d.materials ?? []) {
    if (m.id === id) continue;
    m.parts = m.parts.filter((x) => x.triangles || !whole.some((w) => samePart(w, x)));
  }
  const target = d.materials?.find((m) => m.id === id);
  if (!target) return;
  for (const p of parts) {
    if (!p.triangles && target.parts.some((x) => !x.triangles && samePart(x, p))) continue;
    target.parts.push(p);
  }
}

/** A new part material on the selected parts (or faces), from a library finish. */
export function createMaterialFromSelection(mode: 'parts' | 'faces', presetId = 'aluminium'): string | null {
  const parts = selectionParts(mode);
  if (!parts.length) {
    toast('Click a part of the model first.', 'error');
    return null;
  }
  const preset = presetById(presetId) ?? MATERIAL_PRESETS[0];
  const id = uid('m');
  useDoc.getState().mutate((d) => {
    d.materials ??= [];
    const { color, metalness, roughness, clearcoat, transmission, opacity } = preset;
    d.materials.push({ id, name: nextMaterialName(d.materials, preset.label), parts: [], color, metalness, roughness, clearcoat, transmission, opacity, preset: preset.id, tracks: {} });
    assignParts(d, id, parts);
  });
  useUI.getState().set({ selection: [], selectedMaterialId: id });
  return id;
}

/** Adds the selected parts (or faces) to a material. */
export function addSelectionToMaterial(id: string, mode: 'parts' | 'faces') {
  const parts = selectionParts(mode);
  if (!parts.length) return toast('Click a part of the model first.', 'error');
  useDoc.getState().mutate((d) => assignParts(d, id, parts));
  useUI.getState().set({ selection: [] });
}

/** Adds every part with the same colour in the file as the material's parts (CAD colour groups). */
export async function addSameColourParts(id: string): Promise<number> {
  const { fileColor } = await import('./three/aiSetup');
  const doc = useDoc.getState().doc;
  const mat = doc.materials?.find((m) => m.id === id);
  if (!mat) return 0;
  const colours = new Set(mat.parts.map((p) => engine.meshOf(p)).filter((m): m is NonNullable<typeof m> => !!m).map(fileColor));
  const parts: MaterialPart[] = [];
  engine.meshes.forEach((m, i) => {
    const ref = engine.meshRefs[i];
    if (colours.has(fileColor(m)) && !mat.parts.some((x) => !x.triangles && samePart(x, ref))) parts.push({ object: ref.object, meshKey: ref.meshKey });
  });
  if (parts.length) useDoc.getState().mutate((d) => assignParts(d, id, parts));
  toast(parts.length ? `Added ${parts.length} part${parts.length === 1 ? '' : 's'} of the same colour.` : 'No other parts have that colour.', parts.length ? 'success' : 'info');
  return parts.length;
}

// ---------------------------------------------------------------- rigs (moving and stretching parts)

/** Bounds of the selection at rest in its object's space, and that object. */
async function selectionBounds(withFaces: boolean) {
  const { restBounds } = await import('./three/rigDriver');
  const sel = useUI.getState().selection.filter((p) => p.triangles.length);
  const box = new THREE.Box3();
  for (const p of sel) {
    const mesh = engine.meshOf(p);
    const root = engine.entryOf(p)?.root;
    if (!mesh || !root) continue;
    // A whole mesh selected: its box. Part of one (an STL): only those faces.
    const tris = (mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute('position').count) / 3;
    restBounds(mesh, root, withFaces && p.triangles.length < tris ? p.triangles : undefined, box);
  }
  return { sel, box, object: sel[0]?.object ?? engine.main?.id };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * A rig from the selection. 'move': the selected parts move as one, around their centre.
 * 'stretch': the selected section stretches along its longest side and the rest of the object
 * beyond it follows; it starts breathing so the effect shows at once.
 */
export async function createRigFromSelection(kind: 'move' | 'stretch'): Promise<string | null> {
  const { sel, box, object } = await selectionBounds(kind === 'stretch');
  if (!sel.length || box.isEmpty()) {
    toast('Click a part of the model first.', 'error');
    return null;
  }
  const { fillRig, nextRigName, AXES } = await import('./core/rigs');
  const size = box.getSize(new THREE.Vector3()).toArray();
  const k = size.indexOf(Math.max(...size));
  const axis = kind === 'stretch' ? AXES[k] : 'y';
  const centre = box.getCenter(new THREE.Vector3()).toArray().map(r3) as [number, number, number];
  const id = uid('r');
  const parts: MaterialPart[] = sel.map((p) => {
    const mesh = engine.meshOf(p);
    const tris = mesh ? (mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute('position').count) / 3 : 0;
    return { ...(p.object ? { object: p.object } : {}), meshKey: p.meshKey, ...(kind === 'stretch' && p.triangles.length < tris ? { triangles: [...p.triangles] } : {}) };
  });
  const firstName = (engine.meshOf(sel[0])?.name || '').trim();
  useDoc.getState().mutate((d) => {
    d.rigs ??= [];
    const base = kind === 'stretch' ? 'Stretch' : firstName || 'Moving part';
    d.rigs.push(
      fillRig({
        id,
        name: nextRigName(d.rigs, base),
        kind,
        parts,
        ...(kind === 'stretch' && object ? { object } : {}),
        axis,
        pivot: centre,
        zone: [r3(box.min.getComponent(k)), r3(box.max.getComponent(k))],
        motion: kind === 'stretch' ? [{ type: 'breathe', amount: 0.3, speed: 0.5, delay: 0 }] : [],
      }),
    );
  });
  useUI.getState().set({ selection: [], selectedRigId: id });
  return id;
}

/** Puts a move rig's pivot at the centre, start or end of its parts along its axis. */
export async function setRigPivot(id: string, where: 'center' | 'start' | 'end') {
  const { restBounds } = await import('./three/rigDriver');
  const rig = useDoc.getState().doc.rigs?.find((r) => r.id === id);
  if (!rig) return;
  const box = new THREE.Box3();
  for (const p of rig.parts) {
    const mesh = engine.meshOf(p);
    const root = engine.entryOf(p)?.root;
    if (mesh && root) restBounds(mesh, root, p.triangles, box);
  }
  if (box.isEmpty()) return;
  const k = rig.axis === 'x' ? 0 : rig.axis === 'y' ? 1 : 2;
  const pivot = box.getCenter(new THREE.Vector3()).toArray().map(r3) as [number, number, number];
  if (where === 'start') pivot[k] = r3(box.min.getComponent(k));
  if (where === 'end') pivot[k] = r3(box.max.getComponent(k));
  useDoc.getState().mutate((d) => void (d.rigs!.find((r) => r.id === id)!.pivot = pivot));
}

/** Measures a stretch rig's zone again from its parts along its (new) axis. */
export async function remeasureRigZone(id: string) {
  const { restBounds } = await import('./three/rigDriver');
  const rig = useDoc.getState().doc.rigs?.find((r) => r.id === id);
  if (!rig) return;
  const box = new THREE.Box3();
  for (const p of rig.parts) {
    const mesh = engine.meshOf(p);
    const root = engine.entryOf(p)?.root;
    if (mesh && root) restBounds(mesh, root, p.triangles, box);
  }
  if (box.isEmpty()) return;
  const k = rig.axis === 'x' ? 0 : rig.axis === 'y' ? 1 : 2;
  useDoc.getState().mutate((d) => void (d.rigs!.find((r) => r.id === id)!.zone = [r3(box.min.getComponent(k)), r3(box.max.getComponent(k))]));
}
