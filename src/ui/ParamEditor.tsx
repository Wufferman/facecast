import type { ParamDef } from '../content/types';
import { isAnimatable } from '../content/types';
import type { Keyframe, KeyValue, ParamValue } from '../types';
import { ColorInput, Field, NumberInput, Select, TextInput, Toggle } from './controls';
import { KeyButton } from './KeyButton';
import { usePlayhead } from '../state/playhead';
import { evaluateTrack } from '../core/timeline';
import { useRef } from 'react';
import { useDoc } from '../state/store';
import { fontFamilyValue, isFontAsset } from '../content/fonts';
import { createAsset } from '../state/assets';

/** Font menu: built-in families, fonts uploaded to the project, and "Upload font…". */
function FontSelect({ def, value, onChange }: { def: ParamDef; value: string; onChange: (v: ParamValue) => void }) {
  const assets = useDoc((s) => s.doc.assets);
  const fileRef = useRef<HTMLInputElement>(null);
  const fonts = assets.filter(isFontAsset).map((a) => ({ value: fontFamilyValue(a.id), label: a.name.replace(/\.[^.]+$/, '') }));
  const options = [...(def.options ?? []), ...fonts, { value: '__upload', label: 'Upload font… (.ttf, .otf, .woff)' }];
  return (
    <>
      <Select
        value={value}
        options={options}
        onChange={(v) => {
          if (v === '__upload') fileRef.current?.click();
          else onChange(v);
        }}
      />
      <input
        ref={fileRef}
        type="file"
        hidden
        accept=".ttf,.otf,.woff,.woff2"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          const meta = createAsset(file, file.name);
          useDoc.getState().mutate((d) => void d.assets.push(meta));
          onChange(fontFamilyValue(meta.id));
        }}
        data-testid="font-upload"
      />
    </>
  );
}

export function ValueControl({ def, value, onChange }: { def: ParamDef; value: ParamValue; onChange: (v: ParamValue) => void }) {
  switch (def.type) {
    case 'number':
      return <NumberInput value={Number(value)} min={def.min} max={def.max} step={def.step} onChange={onChange} />;
    case 'color':
      return <ColorInput value={String(value)} onChange={onChange} />;
    case 'bool':
      return <Toggle value={Boolean(value)} onChange={onChange} />;
    case 'select':
      if (def.key === 'font') return <FontSelect def={def} value={String(value)} onChange={onChange} />;
      return <Select value={String(value)} onChange={onChange} options={def.options ?? []} />;
    case 'textarea':
      return <TextInput value={String(value)} onChange={onChange} multiline rows={3} />;
    case 'code':
      return <TextInput value={String(value)} onChange={onChange} multiline rows={12} code />;
    default:
      return <TextInput value={String(value)} onChange={onChange} />;
  }
}

/** Shows the value at the playhead for animated params. */
function AnimatedValue({ def, base, keys, onChange }: { def: ParamDef; base: ParamValue; keys: Keyframe[]; onChange: (v: ParamValue) => void }) {
  // ~15 updates per second are plenty for a value display.
  const time = usePlayhead((s) => Math.round(s.time * 15) / 15);
  const v = (evaluateTrack(keys, time) ?? base) as ParamValue;
  return <ValueControl def={def} value={v} onChange={onChange} />;
}

export function ParamRow({
  def,
  value,
  keys,
  onChange,
  onAddKey,
  onRemoveKey,
}: {
  def: ParamDef;
  value: ParamValue;
  keys?: Keyframe[];
  onChange: (v: ParamValue) => void;
  onAddKey: (t: number, v: KeyValue) => void;
  onRemoveKey: (id: string) => void;
}) {
  const animatable = isAnimatable(def);
  const wide = def.type === 'code' || def.type === 'textarea';
  return (
    <Field
      label={def.label}
      title={def.hint}
      extra={
        animatable ? (
          <KeyButton
            keys={keys}
            onAdd={(t) => onAddKey(t, (evaluateTrack(keys, t) ?? value) as KeyValue)}
            onRemove={onRemoveKey}
          />
        ) : undefined
      }
    >
      <div className={wide ? 'wide-control' : ''}>
        {keys?.length ? <AnimatedValue def={def} base={value} keys={keys} onChange={onChange} /> : <ValueControl def={def} value={value} onChange={onChange} />}
      </div>
    </Field>
  );
}
