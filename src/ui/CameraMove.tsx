import { useEffect, useRef, useState } from 'react';
import { useDoc } from '../state/store';
import { usePlayhead } from '../state/playhead';
import { createCameraMove } from '../actions';
import { CAMERA_MOVES, type CameraMoveKind } from '../core/cameraMoves';
import { EASES } from '../core/easing';
import type { EaseName } from '../types';
import { Field, NumberInput, Segmented, Select, TextInput, Toggle } from './controls';
import { Icon } from './icons';

const SIDED: CameraMoveKind[] = ['orbit', 'truck', 'reveal', 'close-up'];

/**
 * "Camera move…": turns the current view into a timed camera move (orbit, push in, crane,
 * follow an object…) and can save the range as a named clip for the movie export.
 */
export function CameraMoveButton() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const win = ref.current?.ownerDocument.defaultView ?? window;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    win.addEventListener('pointerdown', close);
    return () => win.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div className="menu-wrap" ref={ref}>
      <button
        className={`btn ${open ? 'on' : ''}`}
        onClick={() => setOpen(!open)}
        title="Create a camera move from the current view (orbit, push in, follow an object…)"
        data-testid="camera-move-open"
      >
        <Icon name="camera" /> Camera move…
      </button>
      {/* Opens upwards over the viewport; downwards when the timeline has its own window. */}
      {open && <CameraMoveForm up={ref.current?.ownerDocument === document} onDone={() => setOpen(false)} />}
    </div>
  );
}

function CameraMoveForm({ onDone, up }: { onDone: () => void; up: boolean }) {
  const objects = useDoc((s) => s.doc.objects);
  const scenes = useDoc((s) => s.doc.scenes);
  const duration = useDoc((s) => s.doc.timeline.duration);
  const playhead = usePlayhead((s) => Math.round(s.time * 100) / 100);
  const [kind, setKind] = useState<CameraMoveKind>('orbit');
  const [focus, setFocus] = useState<string>(objects.length > 1 ? objects[objects.length - 1].id : '');
  const [start, setStart] = useState(playhead);
  const [length, setLength] = useState(Math.max(0.5, Math.min(3, duration - playhead) || 3));
  const [amount, setAmount] = useState(0.5);
  const [direction, setDirection] = useState<'1' | '-1'>('1');
  const [easeName, setEase] = useState<EaseName>('easeInOut');
  const [asClip, setAsClip] = useState(false);
  const [clip, setClip] = useState(() => {
    let n = scenes.length + 1;
    while (scenes.some((s) => s.name === `Clip ${n}`)) n++;
    return `Clip ${n}`;
  });
  const hint = CAMERA_MOVES.find((m) => m.value === kind)?.hint;
  const needsObject = kind === 'follow';
  return (
    <div className={`menu camera-move ${up ? 'up' : ''}`} role="dialog" aria-label="Camera move" data-testid="camera-move">
      <div className="menu-title">Frame the view you want to start from, then pick a move.</div>
      <Field label="Move">
        <Select value={kind} onChange={setKind} options={CAMERA_MOVES.map((m) => ({ value: m.value, label: m.label }))} testId="camera-move-kind" />
      </Field>
      <p className="hint">{hint}</p>
      <Field label="Focus on" title="What the camera looks at; the current view's centre when 'Current view'">
        <Select
          value={focus}
          onChange={setFocus}
          options={[
            ...(needsObject ? [] : [{ value: '', label: 'Current view' }]),
            ...(objects.length > 1 ? [{ value: '*', label: 'All objects' }] : []),
            ...objects.map((o) => ({ value: o.id, label: o.name })),
          ]}
          testId="camera-move-focus"
        />
      </Field>
      <Field label="Start (s)">
        <NumberInput value={start} min={0} max={600} step={0.1} slider={false} onChange={setStart} testId="camera-move-start" />
      </Field>
      <Field label="Length (s)">
        <NumberInput value={length} min={0.1} max={120} step={0.1} slider={false} onChange={setLength} testId="camera-move-length" />
      </Field>
      {kind !== 'hold' && kind !== 'follow' && (
        <Field label="Amount">
          <NumberInput value={amount} min={0} max={1} step={0.05} onChange={setAmount} />
        </Field>
      )}
      {SIDED.includes(kind) && (
        <Field label="Direction">
          <Segmented
            value={direction}
            onChange={setDirection}
            options={[
              { value: '-1', label: '← Left' },
              { value: '1', label: 'Right →' },
            ]}
          />
        </Field>
      )}
      {kind !== 'follow' && (
        <Field label="Easing">
          <Select value={easeName} onChange={setEase} options={EASES.filter((e) => e !== 'step').map((e) => ({ value: e, label: e }))} />
        </Field>
      )}
      <Field label="Save as clip" title="Also saves the time range as a named scene, which Export → Movie can render on its own">
        <span data-testid="camera-move-asclip">
          <Toggle value={asClip} onChange={setAsClip} />
        </span>
      </Field>
      {asClip && (
        <Field label="Clip name">
          <TextInput value={clip} onChange={setClip} testId="camera-move-clip" />
        </Field>
      )}
      <div className="row">
        <button
          className="btn primary grow"
          data-testid="camera-move-create"
          onClick={() => {
            const f = focus === '' ? null : focus === '*' ? null : focus;
            createCameraMove({
              kind,
              start,
              duration: length,
              amount,
              direction: Number(direction) as 1 | -1,
              ease: easeName,
              focus: f,
              ...(focus === '*' ? { focusAll: true } : {}),
              clip: asClip ? clip.trim() || undefined : undefined,
            });
            onDone();
          }}
        >
          Create {start.toFixed(1)}–{(start + length).toFixed(1)} s
        </button>
      </div>
    </div>
  );
}
