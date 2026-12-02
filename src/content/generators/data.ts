import { rgba } from '../../core/color';
import { noise1 } from '../random';
import { bool, num, str, type AudioFrame, type GeneratorDef } from '../types';

const bgParam = { key: 'background', label: 'Background', type: 'color' as const, default: '#0a0f1a' };

function fillBg(ctx: CanvasRenderingContext2D, w: number, h: number, bg: string) {
  if (bg && bg !== '#00000000') {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
  }
}

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number, color: string) {
  ctx.strokeStyle = rgba(color, 0.12);
  ctx.lineWidth = Math.max(1, h / 300);
  for (let i = 1; i < 4; i++) {
    const y = (h * i) / 4;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
}

export const progress: GeneratorDef = {
  kind: 'progress',
  label: 'Progress bar',
  category: 'UI',
  description: 'Bar or ring that fills up. Auto mode fills over the timeline.',
  params: [
    { key: 'style', label: 'Style', type: 'select', default: 'bar', options: [
      { value: 'bar', label: 'Bar' },
      { value: 'ring', label: 'Ring' },
      { value: 'segments', label: 'Segments (battery)' },
    ] },
    { key: 'auto', label: 'Auto fill over timeline', type: 'bool', default: true },
    { key: 'value', label: 'Value (%)', type: 'number', default: 65, min: 0, max: 100, step: 0.5 },
    { key: 'color', label: 'Color', type: 'color', default: '#3ddc97' },
    { key: 'track', label: 'Track', type: 'color', default: '#ffffff22' },
    bgParam,
    { key: 'label', label: 'Show %', type: 'bool', default: true },
  ],
  key: (f, p, w) => (bool(p, 'auto', true) ? Math.round(Math.min(1, f.t / Math.max(0.01, f.duration * 0.9)) * w) : 0),
  draw(ctx, w, h, f, p) {
    fillBg(ctx, w, h, str(p, 'background'));
    const v = bool(p, 'auto', true) ? Math.min(1, f.t / Math.max(0.01, f.duration * 0.9)) : num(p, 'value', 65) / 100;
    const color = str(p, 'color', '#3ddc97');
    const track = str(p, 'track', '#ffffff22');
    const style = str(p, 'style', 'bar');
    const m = Math.min(w, h);
    ctx.lineCap = 'round';
    if (style === 'ring') {
      const r = m * 0.36;
      ctx.lineWidth = m * 0.08;
      ctx.strokeStyle = track;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * v);
      ctx.stroke();
    } else if (style === 'segments') {
      const n = 5;
      const gap = w * 0.02;
      const sw = (w * 0.8 - gap * (n - 1)) / n;
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = v * n > i + 0.01 ? color : track;
        ctx.fillRect(w * 0.1 + i * (sw + gap), h * 0.3, sw, h * 0.4);
      }
    } else {
      const bh = Math.max(4, h * 0.12);
      const x = w * 0.1;
      const y = h * 0.55;
      ctx.lineWidth = bh;
      ctx.strokeStyle = track;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(w - x, y);
      ctx.stroke();
      if (v > 0) {
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + (w - 2 * x) * v, y);
        ctx.stroke();
      }
    }
    if (bool(p, 'label', true)) {
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${m * (style === 'ring' ? 0.18 : 0.16)}px system-ui, sans-serif`;
      const y = style === 'ring' ? h / 2 : style === 'segments' ? h * 0.85 : h * 0.32;
      ctx.fillText(`${Math.round(v * 100)}%`, w / 2, y);
    }
  },
};

export const spinner: GeneratorDef = {
  kind: 'spinner',
  label: 'Loading spinner',
  category: 'UI',
  description: 'Rotating arc or dots.',
  params: [
    { key: 'style', label: 'Style', type: 'select', default: 'arc', options: [
      { value: 'arc', label: 'Arc' },
      { value: 'dots', label: 'Dots' },
    ] },
    { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
    bgParam,
    { key: 'speed', label: 'Turns / s', type: 'number', default: 1, min: 0, max: 5, step: 0.05 },
    { key: 'size', label: 'Size', type: 'number', default: 0.5, min: 0.05, max: 1, step: 0.01 },
  ],
  draw(ctx, w, h, f, p) {
    fillBg(ctx, w, h, str(p, 'background'));
    const m = Math.min(w, h) * num(p, 'size', 0.5);
    const a = f.t * num(p, 'speed', 1) * Math.PI * 2;
    const color = str(p, 'color', '#fff');
    if (str(p, 'style') === 'dots') {
      const n = 8;
      for (let i = 0; i < n; i++) {
        const ang = a + (i / n) * Math.PI * 2;
        ctx.fillStyle = rgba(color, ((i + 1) / n) ** 1.5);
        ctx.beginPath();
        ctx.arc(w / 2 + Math.cos(ang) * m * 0.42, h / 2 + Math.sin(ang) * m * 0.42, m * 0.07, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }
    ctx.lineWidth = m * 0.1;
    ctx.lineCap = 'round';
    ctx.strokeStyle = rgba(color, 0.15);
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, m * 0.42, 0, Math.PI * 2);
    ctx.stroke();
    const sweep = Math.PI * (0.6 + 0.5 * Math.sin(a * 0.5));
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, m * 0.42, a, a + sweep);
    ctx.stroke();
  },
};

/** Sample at x (0..1 across the chart) for the given data source. */
export function series(source: string, x: number, t: number, seed: number, csv: number[], audio?: AudioFrame): number {
  if (source === 'audio') {
    if (!audio) return 0.05;
    // The spectrum, low → high, interpolated across x.
    const s = audio.spectrum;
    const pos = x * (s.length - 1);
    const i = Math.min(s.length - 2, Math.floor(pos));
    return 0.05 + 0.9 * (s[i] + (s[i + 1] - s[i]) * (pos - i));
  }
  if (source === 'sine') return 0.5 + 0.4 * Math.sin(x * Math.PI * 4 - t * 2);
  if (source === 'csv' && csv.length > 1) {
    const max = Math.max(...csv);
    const min = Math.min(...csv);
    const pos = x * (csv.length - 1);
    const i = Math.min(csv.length - 2, Math.floor(pos));
    const v = csv[i] + (csv[i + 1] - csv[i]) * (pos - i);
    return max === min ? 0.5 : 0.1 + (0.8 * (v - min)) / (max - min);
  }
  return 0.15 + 0.7 * noise1(x * 8 + t, seed);
}

function parseCsv(text: string): number[] {
  return text
    .split(/[\s,;]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

const sourceParam = {
  key: 'source',
  label: 'Data',
  type: 'select' as const,
  default: 'random',
  options: [
    { value: 'random', label: 'Random (smooth)' },
    { value: 'sine', label: 'Sine' },
    { value: 'csv', label: 'Custom values' },
    { value: 'audio', label: 'Soundtrack' },
  ],
};
const csvParam = { key: 'values', label: 'Values (comma separated)', type: 'textarea' as const, default: '3, 5, 4, 8, 6, 9, 7, 12, 10, 14' };

export const waveform: GeneratorDef = {
  kind: 'waveform',
  label: 'Waveform',
  category: 'Data',
  description: 'Oscilloscope or audio-style waveform.',
  params: [
    { key: 'style', label: 'Style', type: 'select', default: 'sine', options: [
      { value: 'sine', label: 'Oscilloscope' },
      { value: 'audio', label: 'Audio (mirrored)' },
    ] },
    { key: 'color', label: 'Color', type: 'color', default: '#4cc9f0' },
    bgParam,
    { key: 'frequency', label: 'Frequency', type: 'number', default: 3, min: 0.2, max: 20, step: 0.1 },
    { key: 'amplitude', label: 'Amplitude', type: 'number', default: 0.35, min: 0, max: 0.5, step: 0.01 },
    { key: 'speed', label: 'Speed', type: 'number', default: 1, min: 0, max: 10, step: 0.05 },
    { key: 'lineWidth', label: 'Line width', type: 'number', default: 3, min: 0.5, max: 20, step: 0.5 },
    { key: 'grid', label: 'Grid', type: 'bool', default: true },
  ],
  draw(ctx, w, h, f, p) {
    fillBg(ctx, w, h, str(p, 'background'));
    const color = str(p, 'color', '#4cc9f0');
    if (bool(p, 'grid', true)) drawGrid(ctx, w, h, color);
    const fr = num(p, 'frequency', 3);
    const amp = num(p, 'amplitude', 0.35) * h;
    const sp = num(p, 'speed', 1);
    const lw = num(p, 'lineWidth', 3) * (h / 256);
    if (str(p, 'style') === 'audio') {
      const bars = Math.max(16, Math.round(w / (lw * 3)));
      ctx.fillStyle = color;
      for (let i = 0; i < bars; i++) {
        const x = i / bars;
        const env = Math.sin(x * Math.PI);
        const v = (0.15 + 0.85 * noise1(i * 0.7 + f.t * sp * 6, 7)) * env * noise1(f.t * sp * 2 + i * 0.05, 3);
        const bh = Math.max(lw, v * amp * 2);
        ctx.fillRect(x * w + lw * 0.5, h / 2 - bh / 2, lw * 1.6, bh);
      }
      return;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.shadowColor = color;
    ctx.shadowBlur = lw * 3;
    ctx.beginPath();
    const steps = Math.max(64, Math.round(w / 2));
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      const y = h / 2 + Math.sin(x * fr * Math.PI * 2 - f.t * sp * 4) * amp * (0.75 + 0.25 * Math.sin(x * 3 + f.t * sp));
      if (i === 0) ctx.moveTo(x * w, y);
      else ctx.lineTo(x * w, y);
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
  },
};

export const bars: GeneratorDef = {
  kind: 'bars',
  label: 'Bar graph',
  category: 'Data',
  description: 'Animated bars — equalizer or dashboard chart.',
  params: [
    { key: 'count', label: 'Bars', type: 'number', default: 12, min: 1, max: 64, step: 1 },
    { key: 'color', label: 'Color', type: 'color', default: '#f72585' },
    { key: 'color2', label: 'Top color', type: 'color', default: '#ffd166' },
    bgParam,
    { key: 'speed', label: 'Speed', type: 'number', default: 1, min: 0, max: 10, step: 0.05 },
    sourceParam,
    csvParam,
    { key: 'seed', label: 'Seed', type: 'number', default: 1, min: 0, max: 999, step: 1, animatable: false },
  ],
  draw(ctx, w, h, f, p, cache) {
    fillBg(ctx, w, h, str(p, 'background'));
    const n = Math.max(1, Math.round(num(p, 'count', 12)));
    const csvText = str(p, 'values');
    if (cache.csvText !== csvText) {
      cache.csvText = csvText;
      cache.csv = parseCsv(csvText);
    }
    const csv = cache.csv as number[];
    const gap = (w / n) * 0.25;
    const bw = w / n - gap;
    const g = ctx.createLinearGradient(0, h, 0, 0);
    g.addColorStop(0, str(p, 'color'));
    g.addColorStop(1, str(p, 'color2'));
    ctx.fillStyle = g;
    const t = f.t * num(p, 'speed', 1);
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) / n;
      const v = series(str(p, 'source', 'random'), x, t, num(p, 'seed', 1) + i * 13, csv, f.audio);
      const bh = v * h * 0.9;
      ctx.fillRect(i * (bw + gap) + gap / 2, h - bh, bw, bh);
    }
  },
};

export const linechart: GeneratorDef = {
  kind: 'linechart',
  label: 'Line chart',
  category: 'Data',
  description: 'Scrolling line chart with optional area fill.',
  params: [
    { key: 'color', label: 'Color', type: 'color', default: '#80ffdb' },
    bgParam,
    { key: 'speed', label: 'Scroll speed', type: 'number', default: 0.5, min: 0, max: 10, step: 0.05 },
    { key: 'lineWidth', label: 'Line width', type: 'number', default: 3, min: 0.5, max: 20, step: 0.5 },
    { key: 'fill', label: 'Area fill', type: 'bool', default: true },
    { key: 'grid', label: 'Grid', type: 'bool', default: true },
    sourceParam,
    csvParam,
    { key: 'seed', label: 'Seed', type: 'number', default: 3, min: 0, max: 999, step: 1, animatable: false },
  ],
  draw(ctx, w, h, f, p, cache) {
    fillBg(ctx, w, h, str(p, 'background'));
    const color = str(p, 'color');
    if (bool(p, 'grid', true)) drawGrid(ctx, w, h, color);
    const csvText = str(p, 'values');
    if (cache.csvText !== csvText) {
      cache.csvText = csvText;
      cache.csv = parseCsv(csvText);
    }
    const csv = cache.csv as number[];
    const source = str(p, 'source', 'random');
    const t = f.t * num(p, 'speed', 0.5);
    const steps = 120;
    const pts: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      // Custom values reveal progressively instead of scrolling.
      // Soundtrack: loudness over the last 4 s, newest on the right.
      const v =
        source === 'audio'
          ? 0.05 + 0.9 * (f.audio?.at('level', (x - 1) * 4) ?? 0)
          : source === 'csv'
            ? series(source, x, 0, 0, csv)
            : series(source, x, t, num(p, 'seed', 3), csv);
      pts.push([x * w, h - v * h]);
    }
    let reveal = pts.length;
    if (source === 'csv') reveal = Math.max(2, Math.ceil(pts.length * Math.min(1, f.t / Math.max(0.01, f.duration * 0.8))));
    const vis = pts.slice(0, reveal);
    if (bool(p, 'fill', true)) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, rgba(color, 0.45));
      g.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(vis[0][0], h);
      vis.forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.lineTo(vis[vis.length - 1][0], h);
      ctx.fill();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = num(p, 'lineWidth', 3) * (h / 256);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    vis.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    const [lx, ly] = vis[vis.length - 1];
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(lx, ly, ctx.lineWidth * 1.8, 0, Math.PI * 2);
    ctx.fill();
  },
};

