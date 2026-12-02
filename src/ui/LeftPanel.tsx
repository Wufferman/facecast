import { useDoc } from '../state/store';
import { selectionCount, useUI } from '../state/ui';
import { Field, IconButton, NumberInput, Section, Segmented, Select, TextInput, Toggle, ColorInput } from './controls';
import { addObjectFile, addSampleObject, createSurfaceFromSelection, removeObject, setHdri } from '../actions';
import { Icon } from './icons';
import { KeyButton } from './KeyButton';
import { usePlayhead } from '../state/playhead';
import { upsertKey } from '../state/store';
import { evaluateTrack } from '../core/timeline';
import { SAMPLES } from '../three/samples';
import { engine } from '../three/engine';
import { useEffect, useRef, useState } from 'react';
import type { BackgroundMode, SampleId, SceneObject } from '../types';
import { detectLowEnd, useQuality, type QualityMode } from '../three/quality';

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

function ObjectsSection() {
  const objects = useDoc((s) => s.doc.objects);
  const animation = useDoc((s) => s.doc.animation);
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
            {selected.source.kind === 'sample' ? `Sample: ${selected.source.id}` : selected.source.name} · {engine.objects.get(selected.id)?.meshes.length ?? 0} meshes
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
      <Field label="Turntable" title="Spins everything together">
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
          <li key={s.id} className={s.id === selectedId ? 'selected' : ''} onClick={() => selectSurface(s.id, s.layers.at(-1)?.id ?? null)}>
            <span className="swatch" style={{ background: s.material.baseColor }} />
            <span className="grow ellipsis">{s.name}</span>
            <span className="muted small">{s.layers.length}L</span>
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
        <Field label={scene.background === 'gradient' ? 'Top color' : 'Color'}>
          <ColorInput value={scene.color} onChange={(v) => m((s) => void (s.color = v))} />
        </Field>
      )}
      {scene.background === 'gradient' && (
        <Field label="Bottom color">
          <ColorInput value={scene.color2} onChange={(v) => m((s) => void (s.color2 = v))} />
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
      <Field label="Env. intensity">
        <NumberInput value={scene.envIntensity} min={0} max={3} step={0.05} onChange={(v) => m((s) => void (s.envIntensity = v))} />
      </Field>
      <Field label="Exposure">
        <NumberInput value={scene.exposure} min={0.2} max={3} step={0.05} onChange={(v) => m((s) => void (s.exposure = v))} />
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
      <Field label="Ground shadow">
        <Toggle value={scene.shadow} onChange={(v) => m((s) => void (s.shadow = v))} />
      </Field>
      <Field label="Bloom">
        <Toggle value={scene.bloom.enabled} onChange={(v) => m((s) => void (s.bloom.enabled = v))} />
      </Field>
      {scene.bloom.enabled && (
        <>
          <Field label="Bloom strength">
            <NumberInput value={scene.bloom.strength} min={0} max={4} step={0.05} onChange={(v) => m((s) => void (s.bloom.strength = v))} />
          </Field>
          <Field label="Bloom threshold" title="Only pixels brighter than this glow. Emissive surfaces above 1 pass it.">
            <NumberInput value={scene.bloom.threshold} min={0} max={2} step={0.01} onChange={(v) => m((s) => void (s.bloom.threshold = v))} />
          </Field>
          <Field label="Bloom radius">
            <NumberInput value={scene.bloom.radius} min={0} max={1} step={0.01} onChange={(v) => m((s) => void (s.bloom.radius = v))} />
          </Field>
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
      <ObjectsSection />
      <SceneSection />
    </aside>
  );
}
