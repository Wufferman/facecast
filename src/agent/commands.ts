/**
 * Commands a connected agent can run in the editor (see mcp/facecast-mcp.mjs for the tools
 * that call them). Every change goes through the normal store, so it shows live, is one
 * undo step and is saved like any edit.
 */
import * as A from '../actions';
import { useDoc, undo, redo } from '../state/store';
import { useUI } from '../state/ui';
import { usePlayhead } from '../state/playhead';
import { engine } from '../three/engine';
import { objectTransformAt } from '../three/sceneObject';
import type { SampleId } from '../types';
import type { CameraMoveKind } from '../core/cameraMoves';
import type { InsertDirection, InsertStyle } from '../core/insertion';

type Params = Record<string, unknown>;
interface Out {
  result: unknown;
  /** Shown in the agent activity list. */
  note?: string;
}

const frames = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const n = (v: unknown, dflt: number) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);
const toast = (t: string) => useUI.getState().toast(`Agent: ${t}`, 'info');

function objectByName(name: unknown) {
  const doc = useDoc.getState().doc;
  const s = String(name ?? '').toLowerCase();
  const o = doc.objects.find((x) => x.name.toLowerCase() === s || x.id === name) ?? (doc.objects.length === 1 && !s ? doc.objects[0] : undefined);
  if (!o) throw new Error(`No object named "${String(name)}". Objects: ${doc.objects.map((x) => x.name).join(', ')}`);
  return o;
}

function toBase64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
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

const handlers: Record<string, (p: Params) => Promise<Out>> = {
  async get_scene() {
    const [{ docToSetup }, { modelInfo }] = await Promise.all([import('../core/setup'), import('../three/aiSetup')]);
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
    return {
      result: {
        setup: docToSetup(doc),
        model: engine.model ? modelInfo(engine, doc) : null,
        selected,
        playhead: { time: ph.time, playing: ph.playing },
        soundtrack: doc.audio ? { name: doc.audio.name, duration: doc.audio.duration, offset: doc.audio.offset } : null,
      },
    };
  },

  async get_reference() {
    const { setupReference } = await import('../core/setup');
    return { result: setupReference() };
  },

  async apply_setup(p) {
    const [{ applySetup, docToSetup, parseSetupText, SETUP_FORMAT }, { targetResolver }] = await Promise.all([import('../core/setup'), import('../three/aiSetup')]);
    let setup = p.setup as Record<string, unknown> | string;
    if (typeof setup === 'string') {
      const parsed = parseSetupText(setup);
      if (!parsed.setup) throw new Error(parsed.error ?? 'Could not read the setup.');
      setup = parsed.setup as unknown as Record<string, unknown>;
    }
    const doc = useDoc.getState().doc;
    const full = { format: SETUP_FORMAT, version: 1, ...setup } as Record<string, unknown>;
    if (!Array.isArray(full.surfaces)) full.surfaces = docToSetup(doc).surfaces;
    const r = applySetup(doc, full as never, targetResolver(engine));
    const applied = !r.errors.length && !p.dry_run;
    if (applied) {
      const next = r.doc;
      useDoc.getState().mutate((d) => void Object.assign(d, structuredClone(next)));
      const sel = useUI.getState().selectedSurfaceId;
      if (sel && !next.surfaces.some((s) => s.id === sel)) useUI.getState().selectSurface(next.surfaces[0]?.id ?? null);
      toast(r.summary[0] ?? 'applied a setup');
    }
    return { result: { applied, summary: r.summary, errors: r.errors, adjusted: r.warnings }, note: r.errors.length ? `${r.errors.length} errors` : r.summary.slice(0, 2).join('; ') };
  },

  async render_frame(p) {
    const { renderStill } = await import('../export/images');
    const doc = useDoc.getState().doc;
    const width = Math.round(Math.min(1920, Math.max(64, n(p.width, 960))));
    const height = Math.round(Math.min(1920, Math.max(64, n(p.height, 540))));
    const time = Math.min(doc.timeline.duration, Math.max(0, n(p.time, usePlayhead.getState().time)));
    const blob = await renderStill({ width, height, fps: doc.timeline.fps, start: time, transparent: !!p.transparent });
    return { result: { png: toBase64(new Uint8Array(await blob.arrayBuffer())), time, width, height }, note: `${width}×${height} at ${time.toFixed(2)} s` };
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
    toast(`moved ${o.name}`);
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
    toast(`${mode === 'insert' ? 'inserts' : 'removes'} ${o.name}`);
    return { result: { object: o.name, start, end: start + duration, duration: useDoc.getState().doc.timeline.duration }, note: o.name };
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

  async import_file(p) {
    const name = String(p.name);
    const bin = atob(String(p.data));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], name);
    const { formatFromName } = await import('../three/loaders');
    const is3d = !!formatFromName(name);
    const hasModel = useDoc.getState().doc.objects.length > 0;
    if (is3d && hasModel && p.mode !== 'replace') A.addObjectFile(file);
    else await A.openFile(file);
    await objectsLoaded(120_000);
    const doc = useDoc.getState().doc;
    toast(`opened ${name}`);
    return { result: { opened: name, objects: doc.objects.map((o) => o.name), soundtrack: doc.audio?.name ?? null, surfaces: doc.surfaces.map((s) => s.name) }, note: name };
  },

  async save_project(p) {
    if (Array.isArray(p.domains)) {
      const { normalizeDomains } = await import('../core/locked');
      A.setPublish({ domains: normalizeDomains(p.domains.map(String)) });
    }
    const viewOnly = typeof p.view_only === 'boolean' ? p.view_only : undefined;
    const bytes = await A.projectBytes({ forViewer: !!p.for_viewer, viewOnly });
    return { result: { data: toBase64(bytes) }, note: `${(bytes.length / 1024).toFixed(0)} kB` };
  },

  async export_html(p) {
    const { exportHtmlViewer } = await import('../export/html');
    const blob = await exportHtmlViewer({ autoplay: p.autoplay !== false, controls: p.controls !== false, branding: true });
    return { result: { html: await blob.text() }, note: `${(blob.size / 1024).toFixed(0)} kB` };
  },

  async undo(p) {
    if (p.redo) redo();
    else undo();
    return { result: { ok: true } };
  },
};

export async function runAgentCommand(method: string, params: Params): Promise<Out> {
  const h = handlers[method];
  if (!h) throw new Error(`Unknown command "${method}" — update facecast-mcp to match this editor.`);
  return h(params);
}
