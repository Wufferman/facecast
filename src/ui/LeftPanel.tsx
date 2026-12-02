import { useDoc } from '../state/store';
import { selectionCount, useUI } from '../state/ui';
import { Field, IconButton, NumberInput, Section, Segmented, Select, Toggle, ColorInput } from './controls';
import { createSurfaceFromSelection, setHdri } from '../actions';
import { engine } from '../three/engine';
import { useEffect, useRef, useState } from 'react';
import type { BackgroundMode } from '../types';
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

function ModelSection() {
  const model = useDoc((s) => s.doc.model);
  const upAxis = useDoc((s) => s.doc.scene.upAxis);
  const animation = useDoc((s) => s.doc.animation);
  const mutate = useDoc((s) => s.mutate);
  useModelVersion();
  const [, setTick] = useState(0);
  const clips = engine.clips;
  const name = !model ? 'No model' : model.kind === 'sample' ? `Sample: ${model.id}` : model.name;
  return (
    <Section title="Model">
      <div className="model-name" title={name}>
        {name}
        <span className="muted"> · {engine.meshes.length} meshes</span>
      </div>
      {engine.hiddenMeshes.size > 0 && (
        <Field label="Internal parts" title="Parts that can't be seen from outside the model are not drawn and cast no shadows. Exports still include them.">
          <Toggle
            value={!engine.hideInternal}
            onChange={(show) => {
              engine.setInternalHidden(!show);
              setTick((n) => n + 1);
            }}
            label={`${engine.hiddenMeshes.size} hidden${engine.hideInternal ? '' : ' (shown)'}`}
          />
        </Field>
      )}
      <Field label="Up axis">
        <Segmented
          value={upAxis}
          onChange={(v) => mutate((d) => void (d.scene.upAxis = v))}
          options={[
            { value: 'y', label: 'Y up' },
            { value: 'z', label: 'Z up', title: 'Common for CAD / STL files' },
          ]}
        />
      </Field>
      <Field label="Turntable">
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
              options={[{ value: '', label: 'None' }, ...clips.map((c) => ({ value: c.name, label: `${c.name} (${c.duration.toFixed(1)}s)` }))]}
            />
          </Field>
          <Field label="Clip speed">
            <NumberInput value={animation.clipSpeed} min={0} max={4} step={0.05} onChange={(v) => mutate((d) => void (d.animation.clipSpeed = v))} />
          </Field>
        </>
      )}
      <button className="btn wide" onClick={() => engine.frame()}>
        Frame model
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
      <ModelSection />
      <SceneSection />
    </aside>
  );
}
