import { useDoc } from '../state/store';
import { selectionCount, useUI } from '../state/ui';
import { Field, IconButton, NumberInput, Section, Segmented, Select, TextInput, Toggle, ColorInput } from './controls';
import { addObjectFile, addSampleObject, animateInsertion, createSurfaceFromSelection, removeObject, setHdri, setSoundtrack } from '../actions';
import * as THREE from 'three';
import { DIRECTION_VECTORS, INSERT_DIRECTIONS, type InsertDirection, type InsertStyle } from '../core/insertion';
import { createAsset, getAssetBlob } from '../state/assets';
import { Icon } from './icons';
import { KeyButton } from './KeyButton';
import { usePlayhead } from '../state/playhead';
import { upsertKey } from '../state/store';
import { evaluateTrack } from '../core/timeline';
import { LIGHTING_PRESETS, SHADOW_OPACITY, stageAt } from '../core/stage';
import { SAMPLES } from '../three/samples';
import { engine } from '../three/engine';
import { useEffect, useRef, useState } from 'react';
import type { BackgroundMode, FloorSettings, LengthUnit, SampleId, SceneObject, StageLight } from '../types';
import { UNIT_MM, autoUnitMm } from '../types';
import { detectLowEnd, useQuality, type QualityMode } from '../three/quality';
import { MaterialsSection } from './MaterialsPanel';
import { MotionSection } from './MotionPanel';

function useModelVersion() {
  const [v, setV] = useState(engine.modelVersion);
  useEffect(() => {
    // Counter, not the version: the engine also emits when internal parts are detected.
    const off = engine.onChange(() => setV((n) => n + 1));
    return () => {
      off();
    };
  }, []);
  return v;
}

const AXES = ['x', 'y', 'z'] as const;

/** One numeric transform field with its ◆ keyframe button (track: px, ry, scale…). */
function TransformField({ obj, track, label, value, min, max, step }: { obj: SceneObject; track: string; label: string; value: number; min: number; max: number; step: number }) {
  const fps = useDoc((s) => s.doc.timeline.fps);
  const keys = obj.tracks[track];
  // Animated: show the value at the playhead (~15 Hz).
  const time = usePlayhead((s) => (keys?.length ? Math.round(s.time * 15) / 15 : 0));
  const shown = keys?.length ? Number(evaluateTrack(keys, time) ?? value) : value;
  const edit = (fn: (o: SceneObject) => void) =>
    useDoc.getState().mutate((d) => {
      const o = d.objects.find((x) => x.id === obj.id);
      if (o) fn(o);
    });
  const set = (v: number) =>
    edit((o) => {
      if (o.tracks[track]?.length) o.tracks[track] = upsertKey(o.tracks[track], usePlayhead.getState().time, v, fps);
      else if (track === 'scale') o.scale = v;
      else if (track[0] === 'p') o.position[AXES.indexOf(track[1] as 'x')] = v;
      else o.rotation[AXES.indexOf(track[1] as 'x')] = v;
    });
  return (
    <Field
      label={label}
      extra={
        <KeyButton
          keys={keys}
          onAdd={(t) => edit((o) => void (o.tracks[track] = upsertKey(o.tracks[track] ?? [], t, shown, fps)))}
          onRemove={(id) =>
            edit((o) => {
              o.tracks[track] = (o.tracks[track] ?? []).filter((k) => k.id !== id);
              if (!o.tracks[track].length) delete o.tracks[track];
            })
          }
        />
      }
    >
      <NumberInput value={shown} min={min} max={max} step={step} onChange={set} testId={`obj-${track}`} />
    </Field>
  );
}

/** Size of an object along a direction, for a sensible default insertion distance. */
function sizeAlong(id: string, dir: InsertDirection) {
  const root = engine.objects.get(id)?.model;
  if (!root) return 0.5;
  const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  const v = DIRECTION_VECTORS[dir];
  return Math.abs(v[0]) * size.x + Math.abs(v[1]) * size.y + Math.abs(v[2]) * size.z;
}

/** Builds an insert / remove move from the object's current (seated) placement. */
function InsertionPanel({ obj }: { obj: SceneObject }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'insert' | 'remove'>('insert');
  const [direction, setDirection] = useState<InsertDirection>('above');
  const [style, setStyle] = useState<InsertStyle>('straight');
  const [distance, setDistance] = useState<number | null>(null);
  const [duration, setDuration] = useState(1.2);
  const time = usePlayhead((s) => Math.round(s.time * 100) / 100);
  const dist = distance ?? Math.round(sizeAlong(obj.id, direction) * 1.1 * 100) / 100;
  if (!open)
    return (
      <button className="btn wide" onClick={() => setOpen(true)} title="Animate this object sliding into (or out of) another one" data-testid="insertion-open">
        <Icon name="wand" /> Insert / remove animation…
      </button>
    );
  return (
    <div className="subpanel" data-testid="insertion-panel">
      <p className="hint">
        Place {obj.name} where it ends up (seated in the other object) at the playhead, then create the move. Directions follow the axes of the object it is attached to.
      </p>
      <Field label="Animation">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'insert', label: 'Insert', title: 'Ends at the current placement' },
            { value: 'remove', label: 'Remove', title: 'Starts at the current placement' },
          ]}
        />
      </Field>
      <Field label="Direction">
        <Select value={direction} onChange={(v) => setDirection(v as InsertDirection)} options={INSERT_DIRECTIONS} testId="insertion-direction" />
      </Field>
      <Field label="Path">
        <Segmented
          value={style}
          onChange={setStyle}
          options={[
            { value: 'straight', label: 'Straight', title: 'Slides along the axis' },
            { value: 'approach', label: 'Angled', title: 'Comes in at an angle, lines up with the opening, pauses, then pushes in' },
          ]}
        />
      </Field>
      <Field label="Distance" title="How far outside it starts (scene units; the model is about 2 across)">
        <NumberInput value={dist} min={0} max={10} step={0.05} onChange={setDistance} />
      </Field>
      <Field label="Duration (s)">
        <NumberInput value={duration} min={0.1} max={30} step={0.1} onChange={setDuration} />
      </Field>
      <div className="row">
        <button
          className="btn primary grow"
          onClick={() => animateInsertion(obj.id, { mode, direction, style, distance: dist, start: time, duration })}
          data-testid="insertion-create"
          title={`Keys from ${time.toFixed(2)} s to ${(time + duration).toFixed(2)} s`}
        >
          Create {time.toFixed(1)}–{(time + duration).toFixed(1)} s
        </button>
        <button className="btn" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
    </div>
  );
}

function ObjectsSection() {
  const objects = useDoc((s) => s.doc.objects);
  const animation = useDoc((s) => s.doc.animation);
  const duration = useDoc((s) => s.doc.timeline.duration);
  const mutate = useDoc((s) => s.mutate);
  const selectedId = useUI((s) => s.selectedObjectId);
  const set = useUI((s) => s.set);
  useModelVersion();
  const [, setTick] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const clips = engine.clipNames;
  const selected = objects.find((o) => o.id === selectedId) ?? (objects.length === 1 ? objects[0] : undefined);
  const editSel = (fn: (o: SceneObject) => void) =>
    mutate((d) => {
      const o = d.objects.find((x) => x.id === selected?.id);
      if (o) fn(o);
    });
  // Objects that may become the parent (not itself, not its own descendants).
  const descendants = (id: string): Set<string> => {
    const out = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const o of objects) {
        if (o.parent && out.has(o.parent) && !out.has(o.id)) {
          out.add(o.id);
          grew = true;
        }
      }
    }
    return out;
  };
  const hidden = engine.hiddenMeshes.size;
  return (
    <Section title={objects.length > 1 ? `Objects (${objects.length})` : 'Model'}>
      {objects.length > 1 && (
        <ul className="list" data-testid="object-list">
          {objects.map((o) => (
            <li key={o.id} className={o.id === selected?.id ? 'selected' : ''} onClick={() => set({ selectedObjectId: o.id })}>
              <span className="grow ellipsis" style={{ paddingLeft: o.parent ? 12 : 0 }}>
                {o.parent ? '↳ ' : ''}
                {o.name}
              </span>
              {Object.keys(o.tracks).length > 0 && <span className="muted small" title="Animated">◆</span>}
              <IconButton icon={o.visible ? 'eye' : 'eyeOff'} title={o.visible ? 'Hide' : 'Show'} onClick={() => mutate((d) => void (d.objects.find((x) => x.id === o.id)!.visible = !o.visible))} />
            </li>
          ))}
        </ul>
      )}
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn grow" onClick={() => fileRef.current?.click()} title="Add another 3D file to the scene" data-testid="add-object">
          <Icon name="plus" /> Add 3D file…
        </button>
        <select
          className="btn"
          value=""
          title="Add a sample object"
          onChange={(e) => e.target.value && addSampleObject(e.target.value as SampleId)}
          data-testid="add-sample-object"
        >
          <option value="">+ Sample</option>
          {SAMPLES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <input
          ref={fileRef}
          type="file"
          hidden
          accept=".glb,.gltf,.obj,.stl,.step,.stp"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) addObjectFile(f);
            e.target.value = '';
          }}
        />
      </div>
      {selected && (
        <div className="object-panel">
          {objects.length > 1 && (
            <Field label="Name">
              <TextInput value={selected.name} onChange={(v) => v.trim() && editSel((o) => void (o.name = v.trim()))} />
            </Field>
          )}
          <div className="muted small ellipsis" style={{ marginBottom: 4 }}>
            {selected.source.kind === 'group'
              ? `Group of ${objects.filter((o) => o.parent === selected.id).length} objects: they move, turn and scale with it`
              : `${selected.source.kind === 'sample' ? `Sample: ${selected.source.id}` : selected.source.name} · ${engine.objects.get(selected.id)?.meshes.length ?? 0} meshes`}
          </div>
          {objects.length > 1 && (
            <>
              {AXES.map((a) => (
                <TransformField key={a} obj={selected} track={`p${a}`} label={`Position ${a.toUpperCase()}`} value={selected.position[AXES.indexOf(a)]} min={-10} max={10} step={0.01} />
              ))}
              {AXES.map((a) => (
                <TransformField key={a} obj={selected} track={`r${a}`} label={`Rotation ${a.toUpperCase()} (°)`} value={selected.rotation[AXES.indexOf(a)]} min={-180} max={180} step={1} />
              ))}
              <TransformField obj={selected} track="scale" label="Scale" value={selected.scale} min={0.05} max={5} step={0.01} />
              <Field label="Attach to" title="Moves, turns and scales with the other object; its position becomes relative to it">
                <Select
                  value={selected.parent ?? ''}
                  onChange={(v) => editSel((o) => void (o.parent = v || null))}
                  options={[{ value: '', label: 'Nothing (free)' }, ...objects.filter((o) => !descendants(selected.id).has(o.id)).map((o) => ({ value: o.id, label: o.name }))]}
                />
              </Field>
            </>
          )}
          <Field label="Up axis">
            <Segmented
              value={selected.upAxis}
              onChange={(v) => editSel((o) => void (o.upAxis = v))}
              options={[
                { value: 'y', label: 'Y up' },
                { value: 'z', label: 'Z up', title: 'Common for CAD / STL files' },
              ]}
            />
          </Field>
          {selected.source.kind !== 'group' && (
            <Field label="Size" title="Fit: scaled to a standard size. A unit: keeps the file's real size, so parts of one CAD set keep their sizes relative to each other">
              <Select
                testId="object-units"
                value={selected.units ?? ''}
                onChange={(v) =>
                  mutate((d) => {
                    const o = d.objects.find((x) => x.id === selected.id);
                    if (!o) return;
                    if (v) o.units = v as LengthUnit;
                    else delete o.units;
                    if (!d.scene.unitMm) {
                      const mm = autoUnitMm(d.objects, (x) => (x.units && engine.objects.get(x.id)?.model ? engine.objects.get(x.id)!.fileRadius * UNIT_MM[x.units] : null));
                      if (mm) d.scene.unitMm = mm;
                    }
                  })
                }
                options={[
                  { value: '', label: 'Fit' },
                  ...(Object.keys(UNIT_MM) as LengthUnit[]).map((u) => ({ value: u, label: `Real size, file in ${u}` })),
                ]}
              />
            </Field>
          )}
          {objects.length > 1 && (
            <>
              <Field label="Spin" title="Its own turntable: turns this object (or group) about its vertical axis while the rest stays still">
                <Toggle
                  value={!!selected.spin}
                  onChange={(v) => editSel((o) => (v ? void (o.spin = { revolutions: 1, start: 0, end: duration }) : void delete o.spin))}
                />
              </Field>
              {selected.spin && (
                <Field label="Turns · from · to (s)" title="Revolutions (negative = clockwise from above), between these times">
                  <div className="row">
                    <NumberInput value={selected.spin.revolutions} min={-10} max={10} step={0.25} onChange={(v) => editSel((o) => void (o.spin!.revolutions = v))} />
                    <NumberInput value={selected.spin.start} min={0} max={duration} step={0.1} onChange={(v) => editSel((o) => void (o.spin!.start = Math.min(v, o.spin!.end - 0.05)))} />
                    <NumberInput value={selected.spin.end} min={0} max={duration} step={0.1} onChange={(v) => editSel((o) => void (o.spin!.end = Math.max(v, o.spin!.start + 0.05)))} />
                  </div>
                </Field>
              )}
            </>
          )}
          {objects.length > 1 && <InsertionPanel obj={selected} />}
          {objects.length > 1 && (
            <button className="btn wide" onClick={() => removeObject(selected.id)} title="Removes the object and the Surfaces on it">
              <Icon name="trash" /> Remove {selected.name}
            </button>
          )}
        </div>
      )}
      {hidden > 0 && (
        <Field label="Internal parts" title="Parts that can't be seen from outside are not drawn and cast no shadows. Exports still include them.">
          <Toggle
            value={!engine.hideInternal}
            onChange={(show) => {
              engine.setInternalHidden(!show);
              setTick((n) => n + 1);
            }}
            label={`${hidden} hidden${engine.hideInternal ? '' : ' (shown)'}`}
          />
        </Field>
      )}
      <Field label="Turntable" title="Spins everything together (Spin on an object turns just that one)">
        <Toggle value={animation.turntable.enabled} onChange={(v) => mutate((d) => void (d.animation.turntable.enabled = v))} />
      </Field>
      {animation.turntable.enabled && (
        <Field label="Revolutions">
          <NumberInput value={animation.turntable.revolutions} min={-4} max={4} step={0.25} onChange={(v) => mutate((d) => void (d.animation.turntable.revolutions = v))} />
        </Field>
      )}
      {clips.length > 0 && (
        <>
          <Field label="Animation clip">
            <Select
              value={animation.clip ?? ''}
              onChange={(v) => mutate((d) => void (d.animation.clip = v || null))}
              options={[{ value: '', label: 'None' }, ...clips.map((c, i) => ({ value: c, label: `${c} (${engine.clips[i].duration.toFixed(1)}s)` }))]}
            />
          </Field>
          <Field label="Clip speed">
            <NumberInput value={animation.clipSpeed} min={0} max={4} step={0.05} onChange={(v) => mutate((d) => void (d.animation.clipSpeed = v))} />
          </Field>
        </>
      )}
      <button className="btn wide" onClick={() => engine.frame()}>
        Frame {objects.length > 1 ? 'everything' : 'model'}
      </button>
    </Section>
  );
}

function SelectionSection() {
  const { selection, tolerance, floodMode, selectMode, set } = useUI();
  const count = selectionCount(selection);
  return (
    <Section title="Select faces">
      <p className="hint">Click the model to select a region. <kbd>Shift</kbd> adds, <kbd>Alt</kbd>/<kbd>Ctrl</kbd> removes. Drag to orbit.</p>
      <Field label="Picking">
        <Toggle value={selectMode} onChange={(v) => set({ selectMode: v })} label={selectMode ? 'On' : 'Off'} />
      </Field>
      <Field label="Angle tolerance" title="Neighbouring triangles join the region while their normals stay within this angle">
        <NumberInput value={tolerance} min={0} max={90} step={1} onChange={(v) => set({ tolerance: v })} testId="tolerance" />
      </Field>
      <Field label="Compare with">
        <Segmented
          value={floodMode}
          onChange={(v) => set({ floodMode: v })}
          options={[
            { value: 'seed', label: 'Clicked', title: 'Flat panels: every triangle is compared with the one you clicked' },
            { value: 'smooth', label: 'Neighbour', title: 'Curved surfaces: follows gentle curvature, stops at creases' },
          ]}
        />
      </Field>
      <div className="selection-status" data-testid="selection-count">
        {count ? `${count} triangle${count === 1 ? '' : 's'} selected` : 'Nothing selected'}
      </div>
      <div className="row">
        <button className="btn primary grow" disabled={!count} onClick={() => createSurfaceFromSelection()} data-testid="create-surface">
          Create Surface
        </button>
        <button className="btn" disabled={!count} onClick={() => set({ selection: [] })}>
          Clear
        </button>
      </div>
    </Section>
  );
}

function SurfacesSection() {
  const surfaces = useDoc((s) => s.doc.surfaces);
  const updateSurface = useDoc((s) => s.updateSurface);
  const selectedId = useUI((s) => s.selectedSurfaceId);
  const selectSurface = useUI((s) => s.selectSurface);
  return (
    <Section title={`Surfaces (${surfaces.length})`}>
      {surfaces.length === 0 && <p className="hint">No surfaces yet. Select faces and press “Create Surface”.</p>}
      <ul className="list" data-testid="surface-list">
        {surfaces.map((s) => (
          <li key={s.id} className={s.id === selectedId ? 'selected' : ''} onClick={() => selectSurface(s.id, s.layers.filter((l) => !l.fromState).at(-1)?.id ?? null)}>
            <span className="swatch" style={{ background: s.material.baseColor }} />
            <span className="grow ellipsis">{s.name}</span>
            {s.state && <span className="muted small" title="Screen state: a reusable screen that Surfaces play">state</span>}
            <span className="muted small">{s.layers.filter((l) => !l.fromState).length}L</span>
            <IconButton
              icon={s.visible ? 'eye' : 'eyeOff'}
              title={s.visible ? 'Hide' : 'Show'}
              onClick={() => updateSurface(s.id, (x) => void (x.visible = !x.visible))}
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function SceneSection() {
  const scene = useDoc((s) => s.doc.scene);
  const mutate = useDoc((s) => s.mutate);
  const m = (fn: (s: typeof scene) => void) => mutate((d) => fn(d.scene));
  const hdriRef = useRef<HTMLInputElement>(null);
  const qualityMode = useQuality((s) => s.mode);
  const perfHud = useUI((s) => s.perfHud);
  const setQualityMode = useQuality((s) => s.setMode);
  const autoLow = detectLowEnd();
  const hdriName = useDoc((s) => s.doc.assets.find((a) => a.id === s.doc.scene.hdri)?.name ?? null);
  const fps = useDoc((s) => s.doc.timeline.fps);
  // Keyed values show (and edit) the key at the playhead; the time is only watched then.
  const animated = !!scene.tracks && Object.keys(scene.tracks).length > 0;
  const time = usePlayhead((s) => (animated ? s.time : 0));
  const live = stageAt(scene, time);
  const setStage = (track: string, v: number | string, base: (s: typeof scene) => void) =>
    m((s) => {
      if (s.tracks?.[track]?.length) s.tracks[track] = upsertKey(s.tracks[track], usePlayhead.getState().time, v, fps);
      else base(s);
    });
  const keys = (track: string, now: number | string) => (
    <KeyButton
      keys={scene.tracks?.[track]}
      onAdd={(t) =>
        m((s) => {
          s.tracks ??= {};
          s.tracks[track] = upsertKey(s.tracks[track] ?? [], t, now, fps);
        })
      }
      onRemove={(id) =>
        m((s) => {
          if (!s.tracks?.[track]) return;
          s.tracks[track] = s.tracks[track].filter((k) => k.id !== id);
          if (!s.tracks[track].length) delete s.tracks[track];
          if (!Object.keys(s.tracks).length) delete s.tracks;
        })
      }
    />
  );
  const floor = scene.floor ?? { type: 'shadow' as const };
  return (
    <Section title="Scene & lighting" defaultOpen={false}>
      <Field label="Background">
        <Select<BackgroundMode>
          value={scene.background}
          onChange={(v) => m((s) => void (s.background = v))}
          options={[
            { value: 'gradient', label: 'Gradient' },
            { value: 'solid', label: 'Solid' },
            { value: 'transparent', label: 'Transparent' },
          ]}
        />
      </Field>
      {scene.background !== 'transparent' && (
        <Field label={scene.background === 'gradient' ? 'Top color' : 'Color'} extra={keys('color', live.color)}>
          <ColorInput value={live.color} onChange={(v) => setStage('color', v, (s) => void (s.color = v))} />
        </Field>
      )}
      {scene.background === 'gradient' && (
        <Field label="Bottom color" extra={keys('color2', live.color2)}>
          <ColorInput value={live.color2} onChange={(v) => setStage('color2', v, (s) => void (s.color2 = v))} />
        </Field>
      )}
      <Field label="Environment">
        <div className="row">
          <span className="grow ellipsis muted" title={hdriName ?? 'Built-in studio'}>{hdriName ?? 'Built-in studio'}</span>
          <button className="mini-btn" onClick={() => hdriRef.current?.click()} title="Load an equirectangular .hdr or .exr">
            HDRI…
          </button>
          {scene.hdri && (
            <button className="mini-btn" onClick={() => setHdri(null)} title="Back to the built-in studio">
              Reset
            </button>
          )}
          <input
            ref={hdriRef}
            type="file"
            accept=".hdr,.exr"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setHdri(f);
              e.target.value = '';
            }}
          />
        </div>
      </Field>
      <Field label="Env. intensity" extra={keys('envIntensity', live.envIntensity)}>
        <NumberInput value={live.envIntensity} min={0} max={3} step={0.05} onChange={(v) => setStage('envIntensity', v, (s) => void (s.envIntensity = v))} />
      </Field>
      <Field label="Exposure" extra={keys('exposure', live.exposure)}>
        <NumberInput value={live.exposure} min={0} max={3} step={0.05} onChange={(v) => setStage('exposure', v, (s) => void (s.exposure = Math.max(0.2, v)))} />
      </Field>
      <Field label="Tone mapping" title="Filmic (ACES) darkens whites and shifts saturated colours; None shows colours exactly as given.">
        <Select
          value={scene.toneMapping ?? 'aces'}
          onChange={(v) => m((s) => void (s.toneMapping = v as typeof s.toneMapping))}
          options={[
            { value: 'aces', label: 'Filmic (ACES)' },
            { value: 'agx', label: 'AgX' },
            { value: 'neutral', label: 'Neutral' },
            { value: 'none', label: 'None (exact colours)' },
          ]}
        />
      </Field>
      <Field label="Preview quality" title="Only affects the editor preview. Exports always render at full quality.">
        <Segmented<QualityMode>
          value={qualityMode}
          onChange={setQualityMode}
          options={[
            { value: 'auto', label: `Auto (${autoLow ? 'low' : 'balanced'})`, title: 'Low on phones, tablets and low-power machines; Balanced elsewhere. Resolution also adapts while playing.' },
            { value: 'high', label: 'High' },
            { value: 'balanced', label: 'Bal.', title: 'Balanced' },
            { value: 'low', label: 'Low' },
          ]}
        />
      </Field>
      <Field label="Performance stats" title="Live overlay with renders/s, CPU time per frame, texture uploads and draw calls. Also via ?perf in the URL.">
        <Toggle value={perfHud} onChange={(v) => useUI.getState().set({ perfHud: v })} />
      </Field>
      <Field label="Lighting preset" title="Sets background, environment, key and extra lights at once (undo to go back).">
        <Select<string>
          value=""
          onChange={(v) =>
            v &&
            m((s) => {
              const p = structuredClone(LIGHTING_PRESETS[v]);
              Object.assign(s, { ...p, bloom: { ...s.bloom, ...p.bloom } });
              if (!p.lights?.length) delete s.lights;
            })
          }
          options={[{ value: '', label: 'Choose…' }, ...Object.keys(LIGHTING_PRESETS).map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }))]}
        />
      </Field>
      <Field label="Key light" extra={keys('key', live.key?.intensity ?? 1)} title="The light that casts the ground shadow.">
        <div className="row">
          <ColorInput value={live.key?.color ?? '#ffffff'} onChange={(v) => setStage('keyColor', v, (s) => void (s.key = { ...s.key, color: v }))} />
          <NumberInput value={live.key?.intensity ?? 1} min={0} max={10} step={0.05} onChange={(v) => setStage('key', v, (s) => void (s.key = { ...s.key, intensity: v }))} />
        </div>
      </Field>
      {(live.lights ?? []).map((l, i) => (
        <div key={i} className="light-row" data-testid="stage-light">
          <Field label={l.name} extra={keys(`light.${l.name}.intensity`, l.intensity)}>
            <div className="row">
              <Select<StageLight['type']>
                value={l.type}
                onChange={(v) => m((s) => void (s.lights![i].type = v))}
                options={[
                  { value: 'spot', label: 'Spot' },
                  { value: 'point', label: 'Point' },
                  { value: 'directional', label: 'Directional' },
                  { value: 'area', label: 'Area' },
                ]}
              />
              <ColorInput value={l.color} onChange={(v) => setStage(`light.${l.name}.color`, v, (s) => void (s.lights![i].color = v))} />
              <NumberInput value={l.intensity} min={0} max={50} step={0.1} onChange={(v) => setStage(`light.${l.name}.intensity`, v, (s) => void (s.lights![i].intensity = v))} />
              <IconButton icon="trash" title="Remove light" onClick={() => m((s) => void (s.lights = s.lights!.filter((_, j) => j !== i)))} />
            </div>
          </Field>
          <Field label="Position" title="Scene units; the model has radius 1 and stands on y = 0. It points at the scene centre unless a target is set.">
            <div className="row">
              {[0, 1, 2].map((a) => (
                <NumberInput key={a} value={l.position[a]} min={-50} max={50} step={0.1} onChange={(v) => m((s) => void (s.lights![i].position[a] = v))} />
              ))}
            </div>
          </Field>
        </div>
      ))}
      <Field label="">
        <button
          className="mini-btn"
          data-testid="add-light"
          onClick={() =>
            m((s) => {
              const taken = new Set((s.lights ?? []).map((l) => l.name.toLowerCase()));
              let name = 'Rim';
              for (let n = 2; taken.has(name.toLowerCase()); n++) name = `Light ${n}`;
              s.lights = [...(s.lights ?? []), { name, type: 'spot', color: '#ffffff', intensity: 2, position: [-2.5, 2.5, -3], angle: 35 }];
            })
          }
        >
          Add light
        </button>
      </Field>
      <Field label="Floor" title="Shadow only: the shadow over the background. Infinite: a floor that fades into the background. Cyclorama: the floor curves up into a wall behind the model.">
        <Select<FloorSettings['type']>
          value={floor.type}
          onChange={(v) => m((s) => void (s.floor = { ...(s.floor ?? {}), type: v }))}
          options={[
            { value: 'shadow', label: 'Shadow only' },
            { value: 'infinite', label: 'Infinite' },
            { value: 'cyclorama', label: 'Cyclorama' },
          ]}
        />
      </Field>
      {floor.type !== 'shadow' && (
        <Field label="Floor color" title="Matches the background's bottom colour unless set.">
          <div className="row">
            <ColorInput value={floor.color ?? (scene.background === 'gradient' ? live.color2 : live.color)} onChange={(v) => m((s) => void (s.floor = { ...(s.floor ?? { type: 'shadow' }), color: v }))} />
            {floor.color && (
              <button className="mini-btn" title="Use the background's colour" onClick={() => m((s) => void delete s.floor?.color)}>
                Match
              </button>
            )}
          </div>
        </Field>
      )}
      <Field label="Ground shadow">
        <Toggle value={scene.shadow} onChange={(v) => m((s) => void (s.shadow = v))} />
      </Field>
      {scene.shadow && (
        <Field label="Shadow darkness">
          <NumberInput value={floor.shadow ?? SHADOW_OPACITY} min={0} max={1} step={0.01} onChange={(v) => m((s) => void (s.floor = { ...(s.floor ?? { type: 'shadow' }), shadow: v }))} />
        </Field>
      )}
      <Field label="Contact shadow" title="A darker, tighter shadow where objects touch the floor.">
        <NumberInput value={floor.contact ?? 0} min={0} max={1} step={0.05} onChange={(v) => m((s) => void (s.floor = { ...(s.floor ?? { type: 'shadow' }), contact: v }))} />
      </Field>
      <Field label="Bloom">
        <Toggle value={scene.bloom.enabled} onChange={(v) => m((s) => void (s.bloom.enabled = v))} />
      </Field>
      {scene.bloom.enabled && (
        <>
          <Field label="Bloom strength" extra={keys('bloom', live.bloom.strength)}>
            <NumberInput value={live.bloom.strength} min={0} max={4} step={0.05} onChange={(v) => setStage('bloom', v, (s) => void (s.bloom.strength = v))} />
          </Field>
          <Field label="Bloom threshold" title="Only pixels brighter than this glow. Emissive surfaces above 1 pass it.">
            <NumberInput value={scene.bloom.threshold} min={0} max={2} step={0.01} onChange={(v) => m((s) => void (s.bloom.threshold = v))} />
          </Field>
          <Field label="Bloom radius">
            <NumberInput value={scene.bloom.radius} min={0} max={1} step={0.01} onChange={(v) => m((s) => void (s.bloom.radius = v))} />
          </Field>
        </>
      )}
      <Field label="Depth of field" title="Sharp at each shot's focus point (its target unless set), blurred nearer and farther. Shown in Preview and exports, not in the Edit view.">
        <Toggle value={!!scene.dof?.enabled} onChange={(v) => m((s) => void (s.dof = { ...(s.dof ?? { strength: 3, range: 0.4 }), enabled: v }))} />
      </Field>
      {scene.dof?.enabled && (
        <>
          <Field label="Blur strength">
            <NumberInput value={scene.dof.strength} min={0} max={10} step={0.1} onChange={(v) => m((s) => void (s.dof!.strength = v))} />
          </Field>
          <Field label="Sharp depth" title="How deep the sharp zone is, in scene units (the model has radius 1).">
            <NumberInput value={scene.dof.range} min={0.01} max={50} step={0.05} onChange={(v) => m((s) => void (s.dof!.range = v))} />
          </Field>
        </>
      )}
    </Section>
  );
}

/** Expected size of a soundtrack compressed for the web (64 kbps), in bytes. */
const compressedSize = (seconds: number) => (seconds * 64000) / 8 + 2000;
const mb = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`);

/** Soundtrack: file, timing, volume, how viewers get it, and optional compression. */
function SoundtrackSection() {
  const audio = useDoc((s) => s.doc.audio);
  const asset = useDoc((s) => s.doc.assets.find((a) => a.id === s.doc.audio?.assetId));
  const muted = useUI((s) => s.audioMuted);
  const set = useUI((s) => s.set);
  const fileRef = useRef<HTMLInputElement>(null);
  const [canCompress, setCanCompress] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void import('../audio/encode').then((m) => m.canCompressAudio()).then(setCanCompress);
  }, []);
  const edit = (fn: (a: NonNullable<typeof audio>) => void) =>
    useDoc.getState().mutate((d) => {
      if (d.audio) fn(d.audio);
    });
  const envelopeBytes = audio?.envelope ? Math.round(((audio.envelope.level.length + audio.envelope.spectrum.length) * 3) / 4) : 0;
  return (
    <Section key={audio ? "with" : "without"} title="Soundtrack" defaultOpen={!!audio}>
      <input
        ref={fileRef}
        type="file"
        hidden
        accept=".mp3,.m4a,.aac,.ogg,.oga,.opus,.wav,.flac,.weba"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void setSoundtrack(f);
        }}
        data-testid="audio-file"
      />
      {!audio ? (
        <>
          <p className="hint">Add music or sound effects. Layers can react to it (Inspector → React to sound), and movie exports include it.</p>
          <button className="btn wide" onClick={() => fileRef.current?.click()} data-testid="add-audio">
            <Icon name="sound" /> Add audio…
          </button>
        </>
      ) : (
        <>
          <div className="row">
            <span className="grow ellipsis" title={audio.name}>
              {audio.name}
            </span>
            <span className="muted small">
              {audio.duration.toFixed(1)} s{asset ? ` · ${mb(asset.size)}` : ''}
            </span>
            <IconButton icon={muted ? 'mute' : 'sound'} title={muted ? 'Unmute in the editor' : 'Mute in the editor'} onClick={() => set({ audioMuted: !muted })} />
            <IconButton icon="upload" title="Replace audio" onClick={() => fileRef.current?.click()} />
            <IconButton icon="trash" title="Remove audio" onClick={() => void setSoundtrack(null)} />
          </div>
          <Field label="Starts at (s)" title="Timeline time where the audio starts; negative skips the beginning of the file">
            <NumberInput value={audio.offset} min={-600} max={600} step={0.05} onChange={(v) => edit((a) => void (a.offset = v))} testId="audio-offset" />
          </Field>
          <Field label="Volume">
            <NumberInput value={audio.volume} min={0} max={1} step={0.05} onChange={(v) => edit((a) => void (a.volume = v))} />
          </Field>
          <Field label="In viewers" title="How <facecast-viewer> projects and HTML exports get the audio. Audio-reactive visuals work in every case.">
            <Segmented
              value={audio.delivery}
              onChange={(v) => edit((a) => void (a.delivery = v))}
              options={[
                { value: 'embed', label: 'Embed', title: 'The audio file travels inside the exported file' },
                { value: 'link', label: 'Link', title: 'Viewers stream it from a URL, only once someone turns sound on' },
                { value: 'none', label: 'Leave out', title: 'No audio in viewers; visuals still react to it' },
              ]}
            />
          </Field>
          {audio.delivery === 'link' && (
            <Field label="Audio URL" title="Where the viewer streams the audio from (same file, uploaded next to your page)">
              <TextInput value={audio.url} onChange={(v) => edit((a) => void (a.url = v.trim()))} testId="audio-url" />
            </Field>
          )}
          <p className="hint" data-testid="audio-size">
            Viewer files grow by {audio.delivery === 'embed' && asset ? `${canCompress ? `~${mb(Math.min(asset.size, compressedSize(audio.duration)))}` : mb(asset.size)} (audio${canCompress && compressedSize(audio.duration) < asset.size ? ', compressed for viewers automatically' : ''}) + ` : ''}
            {mb(envelopeBytes)} (reaction data){audio.delivery === 'link' ? '; the audio streams on demand' : ''}.
          </p>
          {canCompress && asset && asset.mime !== 'audio/mp4' && (
            <button
              className="btn wide"
              disabled={busy}
              title="Re-encode the project's copy as mono AAC/Opus (.m4a), about half to a third of a 128 kbps MP3. Viewer exports are compressed automatically either way; this also shrinks the project file."
              onClick={async () => {
                const blob = getAssetBlob(asset.id);
                if (!blob) return;
                setBusy(true);
                try {
                  const { compressAudio } = await import('../audio/encode');
                  const small = await compressAudio(blob);
                  if (small.size >= blob.size) {
                    useUI.getState().toast('The audio is already small; kept the original.', 'info');
                    return;
                  }
                  const name = audio.name.replace(/\.[^.]+$/, '') + '.m4a';
                  const meta = createAsset(small, name);
                  useDoc.getState().mutate((d) => {
                    if (!d.audio) return;
                    d.assets = d.assets.filter((a) => a.id !== d.audio!.assetId);
                    d.assets.push(meta);
                    d.audio.assetId = meta.id;
                    d.audio.name = name;
                  });
                  useUI.getState().toast(`Audio compressed: ${mb(blob.size)} → ${mb(small.size)}`, 'success');
                } catch (e) {
                  useUI.getState().toast(`Could not compress the audio: ${(e as Error).message}`, 'error');
                } finally {
                  setBusy(false);
                }
              }}
              data-testid="compress-audio"
            >
              {busy ? 'Compressing…' : `Compress project copy (${mb(asset.size)} → ~${mb(compressedSize(audio.duration))})`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

export function LeftPanel() {
  return (
    <aside className="panel left">
      <SelectionSection />
      <SurfacesSection />
      <MaterialsSection />
      <MotionSection />
      <ObjectsSection />
      <SoundtrackSection />
      <SceneSection />
    </aside>
  );
}
