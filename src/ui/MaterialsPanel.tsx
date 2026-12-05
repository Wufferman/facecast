import { useEffect, useState } from 'react';
import { useDoc, upsertKey } from '../state/store';
import { selectionCount, useUI } from '../state/ui';
import { usePlayhead } from '../state/playhead';
import { Field, IconButton, NumberInput, Section, Select, TextInput, ColorInput } from './controls';
import { KeyButton } from './KeyButton';
import { addSameColourParts, addSelectionToMaterial, createMaterialFromSelection } from '../actions';
import { MATERIAL_PRESETS, presetById } from '../core/materials';
import { evaluateTrack } from '../core/timeline';
import { engine } from '../three/engine';
import type { KeyValue, MaterialPart, PartMaterial } from '../types';

const PRESET_OPTIONS = MATERIAL_PRESETS.map((p) => ({ value: p.id, label: `${p.label} · ${p.group}` }));

/** Re-renders when the loaded meshes change (part names come from them). */
function useMeshes() {
  const [, setN] = useState(0);
  useEffect(() => {
    const off = engine.onChange(() => setN((n) => n + 1));
    return () => void off();
  }, []);
  return engine;
}

function partLabel(p: MaterialPart): string {
  const mesh = engine.meshOf(p);
  const base = (mesh?.name || `Part ${p.meshKey + 1}`).trim();
  const obj = engine.objects.size > 1 ? `${engine.objectName(p.object ?? engine.main?.id ?? '')} › ` : '';
  return `${obj}${base}${p.triangles ? ` (${p.triangles.length} faces)` : ''}`;
}

type Animatable = 'color' | 'metalness' | 'roughness' | 'opacity';

/** A value that can be keyframed: shows it at the playhead; edits set a key there when animated. */
function useAnimated(m: PartMaterial, key: Animatable) {
  const fps = useDoc((s) => s.doc.timeline.fps);
  const keys = m.tracks[key];
  // Only follow the playhead when the value is animated (a coarse clock, not every tick).
  const time = usePlayhead((s) => (keys?.length ? Math.round(s.time * 15) / 15 : 0));
  const value = (keys?.length ? (evaluateTrack(keys, time) ?? m[key]) : m[key]) as KeyValue;
  const update = (fn: (x: PartMaterial) => void) => useDoc.getState().mutate((d) => fn(d.materials!.find((x) => x.id === m.id)!));
  const set = (v: KeyValue) =>
    update((x) => {
      if (x.tracks[key]?.length) x.tracks[key] = upsertKey(x.tracks[key], usePlayhead.getState().time, v, fps);
      else (x as unknown as Record<string, KeyValue>)[key] = v;
      if (key !== 'opacity') delete x.preset;
    });
  const keyButton = (
    <KeyButton
      keys={keys}
      onAdd={(t) => update((x) => void (x.tracks[key] = upsertKey(x.tracks[key] ?? [], t, (evaluateTrack(x.tracks[key], t) ?? x[key]) as KeyValue, fps)))}
      onRemove={(id) =>
        update((x) => {
          x.tracks[key] = (x.tracks[key] ?? []).filter((k) => k.id !== id);
          if (!x.tracks[key].length) delete x.tracks[key];
        })
      }
    />
  );
  return { value, set, keyButton };
}

function NumberRow({ m, k, label, title }: { m: PartMaterial; k: 'metalness' | 'roughness' | 'opacity'; label: string; title?: string }) {
  const a = useAnimated(m, k);
  return (
    <Field label={label} title={title} extra={a.keyButton}>
      <NumberInput value={a.value as number} min={0} max={1} step={0.01} onChange={a.set} />
    </Field>
  );
}

function ColorRow({ m }: { m: PartMaterial }) {
  const a = useAnimated(m, 'color');
  return (
    <Field label="Colour" extra={a.keyButton}>
      <ColorInput value={a.value as string} onChange={a.set} />
    </Field>
  );
}

function MaterialEditor({ m }: { m: PartMaterial }) {
  useMeshes();
  const count = useUI((s) => selectionCount(s.selection));
  const mutate = useDoc((s) => s.mutate);
  const u = (fn: (x: PartMaterial) => void) => mutate((d) => fn(d.materials!.find((x) => x.id === m.id)!));
  const static1 = (k: 'clearcoat' | 'transmission') => (v: number) =>
    u((x) => {
      x[k] = v;
      delete x.preset;
    });
  return (
    <div className="material-editor" data-testid="material-editor">
      <Field label="Name">
        <TextInput value={m.name} onChange={(v) => u((x) => void (x.name = v.trim() || x.name))} />
      </Field>
      <Field label="Finish" title="A starting point: sets colour, metalness, roughness, clearcoat and transmission">
        <Select
          value={m.preset ?? ''}
          options={[{ value: '', label: 'Custom' }, ...PRESET_OPTIONS]}
          onChange={(id) => {
            const p = presetById(id);
            if (!p) return;
            u((x) => {
              Object.assign(x, { color: p.color, metalness: p.metalness, roughness: p.roughness, clearcoat: p.clearcoat, transmission: p.transmission, opacity: p.opacity, preset: p.id });
            });
          }}
        />
      </Field>
      <ColorRow m={m} />
      <NumberRow m={m} k="metalness" label="Metalness" />
      <NumberRow m={m} k="roughness" label="Roughness" title="0 = mirror, 1 = fully matte" />
      <Field label="Clearcoat" title="A clear lacquer layer on top: glossy plastic, ceramic, car paint">
        <NumberInput value={m.clearcoat} min={0} max={1} step={0.01} onChange={static1('clearcoat')} />
      </Field>
      <Field label="Transmission" title="Light passes through (glass). Costs an extra render pass while any glass is in view; use it only for glass.">
        <NumberInput value={m.transmission} min={0} max={1} step={0.01} onChange={static1('transmission')} />
      </Field>
      <NumberRow m={m} k="opacity" label="Opacity" />
      <div className="muted small">Parts ({m.parts.length})</div>
      <ul className="list compact" data-testid="material-parts">
        {m.parts.map((p, i) => (
          <li key={`${p.object ?? ''}.${p.meshKey}.${i}`}>
            <span className="grow ellipsis">{partLabel(p)}</span>
            <IconButton icon="trash" title="Take this part off the material" onClick={() => u((x) => void x.parts.splice(i, 1))} />
          </li>
        ))}
      </ul>
      <div className="row">
        <button className="btn grow" disabled={!count} onClick={() => addSelectionToMaterial(m.id, 'parts')} title="Add the whole parts you selected in the viewport">
          Add parts
        </button>
        <button className="btn" disabled={!count} onClick={() => addSelectionToMaterial(m.id, 'faces')} title="Add only the selected faces (for models that are one mesh, like STL files)">
          Faces
        </button>
        <button className="btn" disabled={!m.parts.some((p) => !p.triangles)} onClick={() => void addSameColourParts(m.id)} title="Add every part that has the same colour in the 3D file (CAD colour groups)">
          Same colour
        </button>
      </div>
    </div>
  );
}

/** Materials of the model's own parts: assign library finishes to parts or faces. */
export function MaterialsSection() {
  const materials = useDoc((s) => s.doc.materials ?? []);
  const hasModel = useDoc((s) => s.doc.objects.length > 0);
  const selectedId = useUI((s) => s.selectedMaterialId);
  const count = useUI((s) => selectionCount(s.selection));
  const set = useUI((s) => s.set);
  const mutate = useDoc((s) => s.mutate);
  const [preset, setPreset] = useState('aluminium');
  const selected = materials.find((m) => m.id === selectedId);
  if (!hasModel) return null;
  return (
    <Section title={`Materials (${materials.length})`} defaultOpen={materials.length > 0}>
      <p className="hint">Make the model look like the real thing: select parts, pick a finish, press Parts (or Faces for a region).</p>
      <div className="row">
        <Select value={preset} options={PRESET_OPTIONS} onChange={setPreset} testId="material-preset" />
      </div>
      <div className="row">
        <button className="btn primary grow" disabled={!count} onClick={() => createMaterialFromSelection('parts', preset)} title="New material on the whole parts you selected" data-testid="material-parts-btn">
          Parts
        </button>
        <button className="btn grow" disabled={!count} onClick={() => createMaterialFromSelection('faces', preset)} title="New material on just the selected faces">
          Faces
        </button>
      </div>
      {materials.length > 0 && (
        <ul className="list" data-testid="material-list">
          {materials.map((m) => (
            <li key={m.id} className={m.id === selectedId ? 'selected' : ''} onClick={() => set({ selectedMaterialId: m.id === selectedId ? null : m.id })}>
              <span className="swatch" style={{ background: m.color }} />
              <span className="grow ellipsis">{m.name}</span>
              <span className="muted small">{m.parts.length}</span>
              <IconButton
                icon="trash"
                title="Remove the material (the parts get their own look back)"
                onClick={() => {
                  mutate((d) => void (d.materials = (d.materials ?? []).filter((x) => x.id !== m.id)));
                  if (selectedId === m.id) set({ selectedMaterialId: null });
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {selected && <MaterialEditor m={selected} />}
    </Section>
  );
}
