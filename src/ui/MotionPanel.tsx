import { useDoc, upsertKey } from '../state/store';
import { selectionCount, useUI } from '../state/ui';
import { usePlayhead } from '../state/playhead';
import { Field, IconButton, NumberInput, Section, Segmented, Select, TextInput } from './controls';
import { KeyButton } from './KeyButton';
import { createRigFromSelection, remeasureRigZone, setRigPivot } from '../actions';
import { RIG_MOTIONS, RIG_MOTION_TYPES, fillMotion } from '../core/rigs';
import { evaluateTrack } from '../core/timeline';
import type { Axis, Rig, RigMotionType } from '../types';

const AXIS_OPTIONS: { value: Axis; label: string }[] = [
  { value: 'x', label: 'X' },
  { value: 'y', label: 'Y' },
  { value: 'z', label: 'Z' },
];

function useRigUpdate(id: string) {
  const mutate = useDoc((s) => s.mutate);
  return (fn: (r: Rig) => void) => mutate((d) => fn(d.rigs!.find((r) => r.id === id)!));
}

/** A keyframeable number: shows the value at the playhead; edits set a key there once animated. */
function TrackNumber({ rig, track, label, base, set, min, max, step, title }: { rig: Rig; track: string; label: string; base: number; set: (r: Rig, v: number) => void; min: number; max: number; step: number; title?: string }) {
  const fps = useDoc((s) => s.doc.timeline.fps);
  const u = useRigUpdate(rig.id);
  const keys = rig.tracks[track];
  const time = usePlayhead((s) => (keys?.length ? Math.round(s.time * 15) / 15 : 0));
  const value = keys?.length ? ((evaluateTrack(keys, time) as number) ?? base) : base;
  return (
    <Field
      label={label}
      title={title}
      extra={
        <KeyButton
          keys={keys}
          onAdd={(t) => u((r) => void (r.tracks[track] = upsertKey(r.tracks[track] ?? [], t, (evaluateTrack(r.tracks[track], t) as number) ?? base, fps)))}
          onRemove={(kid) =>
            u((r) => {
              r.tracks[track] = (r.tracks[track] ?? []).filter((k) => k.id !== kid);
              if (!r.tracks[track].length) delete r.tracks[track];
            })
          }
        />
      }
    >
      <NumberInput
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(v) =>
          u((r) => {
            if (r.tracks[track]?.length) r.tracks[track] = upsertKey(r.tracks[track], usePlayhead.getState().time, v, fps);
            else set(r, v);
          })
        }
      />
    </Field>
  );
}

const AX = ['x', 'y', 'z'] as const;

function RigEditor({ rig }: { rig: Rig }) {
  const u = useRigUpdate(rig.id);
  const move = rig.kind === 'move';
  return (
    <div className="rig-editor" data-testid="rig-editor">
      <Field label="Name">
        <TextInput value={rig.name} onChange={(v) => u((r) => void (r.name = v.trim() || r.name))} />
      </Field>
      <Field label="Axis" title={move ? 'Stretch, float, bounce and shake go along it; wiggle and spin turn around it' : 'The direction the section stretches in'}>
        <Segmented
          value={rig.axis}
          options={AXIS_OPTIONS}
          onChange={(v) => {
            u((r) => void (r.axis = v));
            if (!move) void remeasureRigZone(rig.id);
          }}
        />
      </Field>
      {move ? (
        <>
          <Field label="Pivot" title="The point it turns and stretches around (object space)">
            <Segmented
              value={'' as string}
              options={[
                { value: 'start', label: 'Start', title: 'The start of the parts along the axis (a hinge)' },
                { value: 'center', label: 'Centre' },
                { value: 'end', label: 'End', title: 'The end of the parts along the axis' },
              ]}
              onChange={(v) => void setRigPivot(rig.id, v as 'start' | 'center' | 'end')}
            />
          </Field>
          <div className="row small muted">Pivot {rig.pivot.map((v) => v.toFixed(3)).join(', ')}</div>
          {AX.map((a, i) => (
            <TrackNumber key={`p${a}`} rig={rig} track={`p${a}`} label={`Move ${a.toUpperCase()}`} base={rig.offset[i]} min={-2} max={2} step={0.001} set={(r, v) => void (r.offset[i] = v)} />
          ))}
          {AX.map((a, i) => (
            <TrackNumber key={`r${a}`} rig={rig} track={`r${a}`} label={`Turn ${a.toUpperCase()}`} base={rig.rotation[i]} min={-180} max={180} step={1} set={(r, v) => void (r.rotation[i] = v)} />
          ))}
        </>
      ) : (
        <>
          <Field label="Zone" title="The section that stretches, along the axis (object space)">
            <div className="row">
              <NumberInput value={rig.zone[0]} min={-2} max={2} step={0.001} slider={false} onChange={(v) => u((r) => void (r.zone = [Math.min(v, r.zone[1]), r.zone[1]]))} />
              <NumberInput value={rig.zone[1]} min={-2} max={2} step={0.001} slider={false} onChange={(v) => u((r) => void (r.zone = [r.zone[0], Math.max(v, r.zone[0])]))} />
            </div>
          </Field>
          <Field label="Stays put" title="Which end of the zone doesn't move">
            <Segmented
              value={rig.anchor}
              options={[
                { value: 'start', label: 'Start' },
                { value: 'center', label: 'Middle' },
                { value: 'end', label: 'End' },
              ]}
              onChange={(v) => u((r) => void (r.anchor = v))}
            />
          </Field>
        </>
      )}
      <TrackNumber rig={rig} track="stretch" label="Stretch" base={rig.stretch} min={0.1} max={4} step={0.01} set={(r, v) => void (r.stretch = v)} title="1 = as modelled; 2 = twice as long along the axis" />
      <div className="muted small">Looping motion</div>
      {rig.motion.map((m, i) => {
        const info = RIG_MOTIONS[m.type];
        return (
          <div key={i} className="rig-motion">
            <div className="row">
              <span className="grow" title={info.hint}>
                {info.label}
              </span>
              <IconButton icon="trash" title="Remove this motion" onClick={() => u((r) => void r.motion.splice(i, 1))} />
            </div>
            {m.type !== 'spin' && (
              <Field label="Amount" title={info.amount.label}>
                <NumberInput value={m.amount} min={info.amount.min} max={Math.min(info.amount.max, info.amount.default * 5 || 1)} step={info.amount.max > 10 ? 1 : 0.001} onChange={(v) => u((r) => void (r.motion[i].amount = v))} />
              </Field>
            )}
            <Field label="Speed" title={m.type === 'spin' ? 'Turns per second' : 'Cycles per second'}>
              <NumberInput value={m.speed} min={0} max={m.type === 'shake' ? 30 : 4} step={0.01} onChange={(v) => u((r) => void (r.motion[i].speed = v))} />
            </Field>
            <Field label="Delay" title="Seconds before it starts">
              <NumberInput value={m.delay} min={0} max={30} step={0.1} slider={false} onChange={(v) => u((r) => void (r.motion[i].delay = v))} />
            </Field>
          </div>
        );
      })}
      <Select
        value={'' as string}
        options={[{ value: '', label: '+ Add motion…' }, ...RIG_MOTION_TYPES.map((t) => ({ value: t, label: `${RIG_MOTIONS[t].label} — ${RIG_MOTIONS[t].hint}` }))]}
        onChange={(t) => t && u((r) => void r.motion.push(fillMotion({ type: t as RigMotionType })))}
        testId="rig-add-motion"
      />
    </div>
  );
}

/** Parts that move or stretch over time. */
export function MotionSection() {
  const rigs = useDoc((s) => s.doc.rigs ?? []);
  const hasModel = useDoc((s) => s.doc.objects.length > 0);
  const selectedId = useUI((s) => s.selectedRigId);
  const count = useUI((s) => selectionCount(s.selection));
  const set = useUI((s) => s.set);
  const mutate = useDoc((s) => s.mutate);
  const selected = rigs.find((r) => r.id === selectedId);
  if (!hasModel) return null;
  return (
    <Section title={`Motion (${rigs.length})`} defaultOpen={rigs.length > 0}>
      <p className="hint">Bring parts to life: select them, then make them move (a lid, a dial, a button) or stretch a section (bellows, an antenna); the rest of the model follows.</p>
      <div className="row">
        <button className="btn primary grow" disabled={!count} onClick={() => void createRigFromSelection('move')} title="The selected parts move, turn and stretch as one piece" data-testid="rig-move-btn">
          Move parts
        </button>
        <button className="btn grow" disabled={!count} onClick={() => void createRigFromSelection('stretch')} title="The selected section stretches along its longest side; what lies beyond it moves along. Works on one-mesh models (STL) too." data-testid="rig-stretch-btn">
          Stretch section
        </button>
      </div>
      {rigs.length > 0 && (
        <ul className="list" data-testid="rig-list">
          {rigs.map((r) => (
            <li key={r.id} className={r.id === selectedId ? 'selected' : ''} onClick={() => set({ selectedRigId: r.id === selectedId ? null : r.id })}>
              <span className="grow ellipsis">{r.name}</span>
              <span className="muted small">{r.kind === 'stretch' ? 'stretch' : 'move'}</span>
              <IconButton
                icon="trash"
                title="Remove (the parts go back to where they were modelled)"
                onClick={() => {
                  mutate((d) => void (d.rigs = (d.rigs ?? []).filter((x) => x.id !== r.id)));
                  if (selectedId === r.id) set({ selectedRigId: null });
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {selected && <RigEditor rig={selected} />}
    </Section>
  );
}
