import { rgba } from '../../core/color';
import { FONT_OPTIONS } from '../typography';
import { noise1 } from '../random';
import { str, type GeneratorDef, type LayerCache } from '../types';

export const DEFAULT_UI_TEMPLATE = JSON.stringify(
  {
    theme: { background: '#0b1020', foreground: '#eef1ff', accent: '#4cc9f0', muted: '#8590b8' },
    clock: '9:41',
    rows: [
      { type: 'status', left: '{time}', right: '{battery}%' },
      { type: 'title', text: 'Morning ride' },
      { type: 'value', label: 'Speed', value: { from: 0, to: 32.4, decimals: 1 }, unit: 'km/h' },
      { type: 'value', label: 'Heart rate', value: { from: 96, to: 142, mode: 'noise' }, unit: 'bpm' },
      { type: 'chart' },
      { type: 'bar', label: 'Battery', value: { from: 84, to: 79 } },
      { type: 'button', text: 'Pause' },
    ],
  },
  null,
  2,
);

type AnimatedValue = number | string | { from: number; to: number; decimals?: number; mode?: 'ramp' | 'noise' };

interface Row {
  type: 'status' | 'title' | 'value' | 'bar' | 'chart' | 'text' | 'button' | 'divider' | 'spacer';
  text?: string;
  label?: string;
  left?: string;
  right?: string;
  unit?: string;
  value?: AnimatedValue;
  color?: string;
  weight?: number;
}

interface Template {
  theme?: { background?: string; foreground?: string; accent?: string; muted?: string; font?: string };
  clock?: string;
  battery?: AnimatedValue;
  rows?: Row[];
}

const WEIGHTS: Record<Row['type'], number> = {
  status: 0.55,
  title: 1.2,
  value: 1.35,
  bar: 1,
  chart: 2,
  text: 0.8,
  button: 1.25,
  divider: 0.3,
  spacer: 0.5,
};

export function resolveValue(v: AnimatedValue | undefined, t: number, duration: number, seed: number): number | string {
  if (v === undefined) return '';
  if (typeof v !== 'object') return v;
  const k = Math.min(1, Math.max(0, t / Math.max(0.01, duration)));
  const raw =
    v.mode === 'noise'
      ? v.from + (v.to - v.from) * noise1(t * 0.8, seed)
      : v.from + (v.to - v.from) * (1 - Math.pow(1 - k, 2));
  return Number(raw.toFixed(v.decimals ?? 0));
}

function clockString(base: string, t: number): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(base.trim());
  if (!m) return base;
  const total = Number(m[1]) * 60 + Number(m[2]) + Math.floor(t / 60);
  return `${Math.floor(total / 60) % 24}:${String(total % 60).padStart(2, '0')}`;
}

function parse(cache: LayerCache, json: string): Template | { error: string } {
  if (cache.json === json) return cache.parsed as Template;
  cache.json = json;
  try {
    cache.parsed = JSON.parse(json) as Template;
  } catch (e) {
    cache.parsed = { error: (e as Error).message };
  }
  return cache.parsed as Template;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2));
}

export const uimock: GeneratorDef = {
  kind: 'uimock',
  label: 'Screen UI mock',
  category: 'UI',
  description: 'A stack of titles, values, bars and charts from a JSON template.',
  params: [
    { key: 'template', label: 'Template (JSON)', type: 'code', default: DEFAULT_UI_TEMPLATE },
    { key: 'scale', label: 'Text scale', type: 'number', default: 1, min: 0.3, max: 3, step: 0.05 },
    { key: 'font', label: 'Font', type: 'select', default: 'system-ui, sans-serif', options: [{ value: 'system-ui, sans-serif', label: 'Sans (system)' }, ...FONT_OPTIONS.slice(1)] },
  ],
  draw(ctx, w, h, f, p, cache) {
    const tpl = parse(cache, str(p, 'template', DEFAULT_UI_TEMPLATE));
    if ('error' in tpl) {
      ctx.fillStyle = '#300';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#f88';
      ctx.font = `${h * 0.05}px monospace`;
      ctx.fillText('Template error', w * 0.05, h * 0.1);
      return;
    }
    const theme = { background: '#0b1020', foreground: '#eef1ff', accent: '#4cc9f0', muted: '#8590b8', ...(tpl.theme ?? {}) };
    // theme.font in the template wins over the Font parameter.
    const family = typeof tpl.theme?.font === 'string' && tpl.theme.font.trim() ? tpl.theme.font : str(p, 'font', 'system-ui, sans-serif');
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, w, h);
    const rows = tpl.rows ?? [];
    const pad = Math.min(w, h) * 0.07;
    const innerW = w - pad * 2;
    const totalWeight = rows.reduce((s, r) => s + (r.weight ?? WEIGHTS[r.type] ?? 1), 0) || 1;
    const unit = (h - pad * 2) / totalWeight;
    const scale = Number(p.scale ?? 1);
    const fs = (k: number) => Math.min(unit * k, innerW * 0.12 * k) * scale;
    const battery = resolveValue(tpl.battery ?? { from: 87, to: 84 }, f.t, f.duration, 99);
    const fill = (s = '') =>
      s.replace('{time}', clockString(tpl.clock ?? '9:41', f.t)).replace('{battery}', String(battery));
    ctx.textBaseline = 'middle';
    let y = pad;
    rows.forEach((row, i) => {
      const rh = unit * (row.weight ?? WEIGHTS[row.type] ?? 1);
      const cy = y + rh / 2;
      const accent = row.color ?? theme.accent;
      ctx.textAlign = 'left';
      switch (row.type) {
        case 'status': {
          ctx.font = `600 ${fs(0.45)}px ${family}`;
          ctx.fillStyle = theme.foreground;
          ctx.fillText(fill(row.left ?? '{time}'), pad, cy);
          ctx.textAlign = 'right';
          ctx.fillText(fill(row.right ?? ''), w - pad, cy);
          break;
        }
        case 'title': {
          ctx.font = `700 ${fs(0.6)}px ${family}`;
          ctx.fillStyle = theme.foreground;
          ctx.fillText(fill(row.text), pad, cy);
          break;
        }
        case 'text': {
          ctx.font = `400 ${fs(0.45)}px ${family}`;
          ctx.fillStyle = theme.muted;
          ctx.fillText(fill(row.text), pad, cy);
          break;
        }
        case 'value': {
          ctx.font = `500 ${fs(0.32)}px ${family}`;
          ctx.fillStyle = theme.muted;
          ctx.fillText(fill(row.label), pad, y + rh * 0.25);
          ctx.font = `700 ${fs(0.62)}px ${family}`;
          ctx.fillStyle = accent;
          const v = String(resolveValue(row.value, f.t, f.duration, i * 31 + 5));
          ctx.fillText(v, pad, y + rh * 0.64);
          if (row.unit) {
            const vw = ctx.measureText(v).width;
            ctx.font = `500 ${fs(0.32)}px ${family}`;
            ctx.fillStyle = theme.muted;
            ctx.fillText(` ${row.unit}`, pad + vw, y + rh * 0.68);
          }
          break;
        }
        case 'bar': {
          const v = Number(resolveValue(row.value ?? 50, f.t, f.duration, i * 17 + 3)) || 0;
          ctx.font = `500 ${fs(0.32)}px ${family}`;
          ctx.fillStyle = theme.muted;
          ctx.fillText(fill(row.label), pad, y + rh * 0.28);
          ctx.textAlign = 'right';
          ctx.fillText(`${Math.round(v)}%`, w - pad, y + rh * 0.28);
          const bh = Math.max(3, rh * 0.18);
          ctx.fillStyle = rgba(theme.foreground, 0.12);
          roundRect(ctx, pad, y + rh * 0.62 - bh / 2, innerW, bh, bh / 2);
          ctx.fill();
          ctx.fillStyle = accent;
          roundRect(ctx, pad, y + rh * 0.62 - bh / 2, (innerW * Math.min(100, Math.max(0, v))) / 100, bh, bh / 2);
          ctx.fill();
          break;
        }
        case 'chart': {
          const ch = rh * 0.8;
          const top = y + rh * 0.1;
          ctx.strokeStyle = accent;
          ctx.lineWidth = Math.max(1.5, rh * 0.025);
          ctx.beginPath();
          const n = 60;
          for (let k = 0; k <= n; k++) {
            const x = k / n;
            const v = noise1(x * 6 + f.t * 0.6, i + 11);
            const px = pad + x * innerW;
            const py = top + ch - v * ch;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.lineTo(pad + innerW, top + ch);
          ctx.lineTo(pad, top + ch);
          ctx.closePath();
          ctx.fillStyle = rgba(accent, 0.15);
          ctx.fill();
          break;
        }
        case 'button': {
          const bh = rh * 0.62;
          ctx.fillStyle = rgba(accent, 0.16);
          roundRect(ctx, pad, cy - bh / 2, innerW, bh, bh / 2);
          ctx.fill();
          ctx.strokeStyle = accent;
          ctx.lineWidth = Math.max(1.5, bh * 0.06);
          ctx.stroke();
          ctx.fillStyle = accent;
          ctx.textAlign = 'center';
          ctx.font = `700 ${fs(0.4)}px ${family}`;
          ctx.fillText(fill(row.text), w / 2, cy);
          break;
        }
        case 'divider': {
          ctx.fillStyle = rgba(theme.foreground, 0.12);
          ctx.fillRect(pad, cy, innerW, Math.max(1, rh * 0.05));
          break;
        }
        default:
          break;
      }
      y += rh;
    });
  },
};
