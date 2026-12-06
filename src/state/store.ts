import { create } from 'zustand';
import { produce, setAutoFreeze } from 'immer';
import { expandStates } from '../core/states';

// Structural sharing without freezing: unchanged surfaces/layers keep their identity,
// so the engine only redraws and re-uploads what an edit actually touched.
setAutoFreeze(false);
import { temporal } from 'zundo';
import type { CameraKey, CameraShot, Doc, Keyframe, KeyValue, Layer, LayerKind, Surface, SurfacePart } from '../types';
import { emptyDoc, DEFAULT_MATERIAL } from '../core/docDefaults';
import { DEFAULT_UV } from '../core/uv';
import { uid } from '../core/ids';
import { defaultParams, GENERATORS, isGenerator } from '../content/generators';

interface DocState {
  doc: Doc;
  /**
   * Replace the whole document (load/new). Clears undo history. keepHistory: the same project
   * continues (restored autosave, live updates from someone you watch), so its history goes on.
   */
  load(doc: Doc, opts?: LoadOptions): void;
  /** Replace the whole document as one undoable change (restoring a version). */
  replace(doc: Doc): void;
  /** Apply an in-place edit to a deep copy of the document. */
  mutate(recipe: (d: Doc) => void): void;
  addSurface(parts: SurfacePart[], name?: string): string;
  updateSurface(id: string, recipe: (s: Surface) => void): void;
  removeSurface(id: string): void;
  addLayer(surfaceId: string, kind: LayerKind, init?: Partial<Layer>): string;
  updateLayer(surfaceId: string, layerId: string, recipe: (l: Layer) => void): void;
  removeLayer(surfaceId: string, layerId: string): void;
  moveLayer(surfaceId: string, layerId: string, dir: 1 | -1): void;
  /** Sets a layer param; when the param is animated, writes a keyframe at time t instead. */
  setParam(surfaceId: string, layerId: string, key: string, value: KeyValue, t: number): void;
  addShot(shot: Omit<CameraShot, 'id' | 'name'> & { name?: string }): string;
  setCameraKeys(keys: CameraKey[]): void;
}

function findSurface(d: Doc, id: string) {
  return d.surfaces.find((s) => s.id === id);
}

function findLayer(d: Doc, sid: string, lid: string) {
  return findSurface(d, sid)?.layers.find((l) => l.id === lid);
}

/** Inserts or replaces a key at time t (within half a frame). */
export function upsertKey(keys: Keyframe[], t: number, v: KeyValue, fps = 30): Keyframe[] {
  const eps = 0.5 / fps;
  const i = keys.findIndex((k) => Math.abs(k.t - t) < eps);
  if (i >= 0) {
    const next = [...keys];
    next[i] = { ...next[i], v };
    return next;
  }
  return [...keys, { id: uid('k'), t, v, ease: 'easeInOut' as const }].sort((a, b) => a.t - b.t);
}

export function keyAt<K extends { t: number }>(keys: K[] | undefined, t: number, fps = 30): K | undefined {
  const eps = 0.5 / fps;
  return keys?.find((k) => Math.abs(k.t - t) < eps);
}

export function nextSurfaceName(doc: Doc): string {
  let i = doc.surfaces.length + 1;
  while (doc.surfaces.some((s) => s.name === `Surface ${i}`)) i++;
  return `Surface ${i}`;
}

export interface LoadOptions {
  keepHistory?: boolean;
  /** What the history shows for this load ("Opened dock.facecast"). */
  message?: string;
}
/** Told before a document is loaded (the history starts over or continues). */
export const loadListeners = new Set<(doc: Doc, opts: LoadOptions) => void>();

let lastSet = 0;
/** The next change starts its own undo step (agent commands, applied AI answers), even right after another. */
export const newUndoStep = () => void (lastSet = 0);
/** While set, every change is part of one undo step (an agent's atomic batch). */
let group: { started: boolean } | null = null;
/** Starts (true) or ends (false) one undo step for all changes in between. Returns whether the group changed anything. */
export function undoGroup(on: boolean): boolean {
  const started = !!group?.started;
  group = on ? { started: false } : null;
  lastSet = 0;
  return started;
}

export const useDoc = create<DocState>()(
  temporal(
    (set, get) => ({
      doc: emptyDoc(),
      load: (doc, opts = {}) => {
        for (const l of loadListeners) l(doc, opts);
        set({ doc });
        useDoc.temporal.getState().clear();
      },
      replace: (doc) => {
        if (doc !== get().doc) set({ doc });
      },
      mutate: (recipe) => {
        const next = produce(get().doc, (d) => {
          recipe(d);
          // Layers that screen states play on Surfaces follow the states.
          expandStates(d);
        });
        if (next !== get().doc) set({ doc: next });
      },
      addSurface: (parts, name) => {
        const id = uid('s');
        get().mutate((d) => {
          d.surfaces.push({
            id,
            name: name ?? nextSurfaceName(d),
            visible: true,
            parts: structuredClone(parts),
            uv: structuredClone(DEFAULT_UV),
            material: { ...DEFAULT_MATERIAL },
            resolution: 1024,
            layers: [],
            tracks: {},
          });
        });
        return id;
      },
      updateSurface: (id, recipe) =>
        get().mutate((d) => {
          const s = findSurface(d, id);
          if (s) recipe(s);
        }),
      removeSurface: (id) =>
        get().mutate((d) => {
          d.surfaces = d.surfaces.filter((s) => s.id !== id);
        }),
      addLayer: (surfaceId, kind, init) => {
        const id = uid('l');
        get().mutate((d) => {
          const s = findSurface(d, surfaceId);
          if (!s) return;
          s.layers.push({
            id,
            name: isGenerator(kind) ? GENERATORS[kind].label : kind[0].toUpperCase() + kind.slice(1),
            kind,
            visible: true,
            opacity: 1,
            blend: 'normal',
            fit: 'fill',
            params: isGenerator(kind) ? defaultParams(kind) : { start: 0, speed: 1, trimIn: 0, trimOut: 0, loop: true },
            tracks: {},
            ...(init ?? {}),
          });
        });
        return id;
      },
      updateLayer: (surfaceId, layerId, recipe) =>
        get().mutate((d) => {
          const l = findLayer(d, surfaceId, layerId);
          if (l) recipe(l);
        }),
      removeLayer: (surfaceId, layerId) =>
        get().mutate((d) => {
          const s = findSurface(d, surfaceId);
          if (s) s.layers = s.layers.filter((l) => l.id !== layerId);
        }),
      moveLayer: (surfaceId, layerId, dir) =>
        get().mutate((d) => {
          const s = findSurface(d, surfaceId);
          if (!s) return;
          const i = s.layers.findIndex((l) => l.id === layerId);
          const j = i + dir;
          if (i < 0 || j < 0 || j >= s.layers.length) return;
          [s.layers[i], s.layers[j]] = [s.layers[j], s.layers[i]];
        }),
      setParam: (surfaceId, layerId, key, value, t) =>
        get().mutate((d) => {
          const l = findLayer(d, surfaceId, layerId);
          if (!l) return;
          const track = l.tracks[`p.${key}`];
          if (track && track.length) l.tracks[`p.${key}`] = upsertKey(track, t, value, d.timeline.fps);
          else l.params[key] = value;
        }),
      addShot: (shot) => {
        const id = uid('c');
        get().mutate((d) => {
          d.shots.push({ id, name: shot.name ?? `Shot ${d.shots.length + 1}`, position: shot.position, target: shot.target, fov: shot.fov });
        });
        return id;
      },
      setCameraKeys: (keys) =>
        get().mutate((d) => {
          d.cameraKeys = [...keys].sort((a, b) => a.t - b.t);
        }),
    }),
    {
      limit: 100,
      partialize: (s) => ({ doc: s.doc }),
      equality: (a, b) => a.doc === b.doc,
      // Coalesce bursts (slider drags, typing) into one undo step.
      handleSet: (handleSet) => (state) => {
        const now = performance.now();
        if (group) {
          if (!group.started) handleSet(state);
          group.started = true;
        } else if (now - lastSet > 500) handleSet(state);
        lastSet = now;
      },
    },
  ),
);

export const undo = () => useDoc.temporal.getState().undo();
export const redo = () => useDoc.temporal.getState().redo();
