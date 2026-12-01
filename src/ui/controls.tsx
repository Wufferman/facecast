import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';

export function Section({ title, children, defaultOpen = true, actions }: { title: string; children: ReactNode; defaultOpen?: boolean; actions?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`section ${open ? 'open' : ''}`}>
      <header>
        <button className="section-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="chev">{open ? '▾' : '▸'}</span>
          {title}
        </button>
        {actions && <div className="section-actions">{actions}</div>}
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

export function Field({ label, children, extra, title }: { label: string; children: ReactNode; extra?: ReactNode; title?: string }) {
  return (
    <div className="field" title={title}>
      <label>{label}</label>
      <div className="field-control">{children}</div>
      {extra && <div className="field-extra">{extra}</div>}
    </div>
  );
}

export function NumberInput({
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.01,
  slider = true,
  testId,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  slider?: boolean;
  testId?: string;
}) {
  const [text, setText] = useState(String(round(value, step)));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(String(round(value, step)));
  }, [value, step]);
  const commit = (s: string) => {
    const n = Number(s);
    if (Number.isFinite(n)) onChange(n);
  };
  return (
    <div className="number-input">
      {slider && (
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={Math.min(max, Math.max(min, value))}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      )}
      <input
        type="number"
        data-testid={testId}
        value={text}
        step={step}
        onFocus={() => (focused.current = true)}
        onBlur={(e) => {
          focused.current = false;
          commit(e.target.value);
        }}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value !== '' && e.target.value !== '-') commit(e.target.value);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </div>
  );
}

function round(v: number, step: number) {
  const d = Math.max(0, Math.min(4, Math.ceil(-Math.log10(step || 1))));
  return Number(v.toFixed(d));
}

export function ColorInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const hex6 = value.length === 9 ? value.slice(0, 7) : value.length === 4 ? `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}` : value;
  const alpha = value.length === 9 ? value.slice(7) : '';
  return (
    <div className="color-input">
      <input type="color" value={hex6.slice(0, 7)} onChange={(e) => onChange(e.target.value + alpha)} />
      <input
        type="text"
        value={value}
        spellCheck={false}
        onChange={(e) => /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(e.target.value) && onChange(e.target.value)}
      />
    </div>
  );
}

export function Select<T extends string>({ value, onChange, options, testId }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; testId?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as T)} data-testid={testId}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" />
      {label && <span>{label}</span>}
    </label>
  );
}

export function IconButton({ icon, title, onClick, active, disabled, testId, size }: { icon: string; title: string; onClick: () => void; active?: boolean; disabled?: boolean; testId?: string; size?: number }) {
  return (
    <button className={`icon-btn ${active ? 'active' : ''}`} title={title} aria-label={title} onClick={onClick} disabled={disabled} data-testid={testId}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; title?: string }[] }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Text input that commits on blur/Enter so typing does not flood the undo stack. */
export function TextInput({ value, onChange, multiline, rows = 3, code, testId }: { value: string; onChange: (v: string) => void; multiline?: boolean; rows?: number; code?: boolean; testId?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  if (multiline)
    return (
      <textarea
        className={code ? 'code' : ''}
        rows={rows}
        value={text}
        spellCheck={!code}
        data-testid={testId}
        onChange={(e) => {
          setText(e.target.value);
          if (!code) onChange(e.target.value);
        }}
        onBlur={() => text !== value && onChange(text)}
        onKeyDown={(e) => {
          if (code && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) onChange(text);
          if (code && e.key === 'Tab') {
            e.preventDefault();
            const ta = e.currentTarget;
            const s = ta.selectionStart;
            const next = text.slice(0, s) + '  ' + text.slice(ta.selectionEnd);
            setText(next);
            requestAnimationFrame(() => (ta.selectionStart = ta.selectionEnd = s + 2));
          }
        }}
      />
    );
  return (
    <input
      type="text"
      value={text}
      data-testid={testId}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onChange(text)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}
