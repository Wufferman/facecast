import { ease } from '../../core/easing';
import { rgba } from '../../core/color';
import { num, str, type GeneratorDef } from '../types';

/** Intensity 0..1 of a blink cycle with optional fade edges. */
export function blinkIntensity(t: number, on: number, off: number, fade: number, phase = 0): number {
  const period = Math.max(0.001, on + off);
  const x = (((t + phase) % period) + period) % period;
  if (x >= on) return 0;
  const f = Math.min(fade, on / 2);
  if (f <= 0) return 1;
  if (x < f) return ease('easeInOut', x / f);
  if (x > on - f) return ease('easeInOut', (on - x) / f);
  return 1;
}

function drawLight(ctx: CanvasRenderingContext2D, w: number, h: number, color: string, k: number, glow: number, shape: string) {
  if (k <= 0) return;
  if (shape === 'dot') {
    const r = Math.min(w, h) * 0.32;
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, r * (1 + glow * 1.6));
    g.addColorStop(0, rgba(color, k));
    g.addColorStop(1 / (1 + glow * 1.6), rgba(color, k));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    return;
  }
  if (shape === 'ring') {
    ctx.strokeStyle = rgba(color, k);
    ctx.lineWidth = Math.min(w, h) * 0.08;
    ctx.shadowColor = rgba(color, k);
    ctx.shadowBlur = Math.min(w, h) * 0.1 * glow;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.36, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
    return;
  }
  ctx.fillStyle = rgba(color, k);
  ctx.fillRect(0, 0, w, h);
  if (glow > 0) {
    // Brighter centre for a lit-from-behind feel.
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7);
    g.addColorStop(0, rgba('#ffffff', 0.35 * glow * k));
    g.addColorStop(1, rgba('#ffffff', 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}

const shapeParam = {
  key: 'shape',
  label: 'Shape',
  type: 'select' as const,
  default: 'fill',
  options: [
    { value: 'fill', label: 'Fill surface' },
    { value: 'dot', label: 'Dot' },
    { value: 'ring', label: 'Ring' },
  ],
};

export const blink: GeneratorDef = {
  kind: 'blink',
  label: 'Blink / pulse',
  category: 'Light',
  description: 'On/off blinking or a smooth pulse — status LEDs, notification lights.',
  params: [
    { key: 'color', label: 'Color', type: 'color', default: '#35ff7a' },
    { key: 'mode', label: 'Mode', type: 'select', default: 'blink', options: [
      { value: 'blink', label: 'Blink' },
      { value: 'pulse', label: 'Pulse (sine)' },
      { value: 'double', label: 'Double blink' },
    ] },
    { key: 'on', label: 'On time (s)', type: 'number', default: 0.5, min: 0.02, max: 10, step: 0.01 },
    { key: 'off', label: 'Off time (s)', type: 'number', default: 0.5, min: 0, max: 10, step: 0.01 },
    { key: 'fade', label: 'Fade (s)', type: 'number', default: 0.08, min: 0, max: 2, step: 0.01 },
    { key: 'min', label: 'Off level', type: 'number', default: 0, min: 0, max: 1, step: 0.01 },
    { key: 'glow', label: 'Glow', type: 'number', default: 0.6, min: 0, max: 2, step: 0.01 },
    { key: 'phase', label: 'Phase (s)', type: 'number', default: 0, min: 0, max: 10, step: 0.01 },
    shapeParam,
  ],
  draw(ctx, w, h, f, p) {
    const on = num(p, 'on', 0.5);
    const off = num(p, 'off', 0.5);
    const mode = str(p, 'mode', 'blink');
    const phase = num(p, 'phase');
    let k: number;
    if (mode === 'pulse') {
      const period = Math.max(0.01, on + off);
      k = 0.5 - 0.5 * Math.cos(((f.t + phase) / period) * Math.PI * 2);
    } else if (mode === 'double') {
      const period = Math.max(0.01, on * 4 + off);
      const x = (((f.t + phase) % period) + period) % period;
      k = x < on * 3 ? blinkIntensity(x, on, on, num(p, 'fade')) : 0;
    } else {
      k = blinkIntensity(f.t, on, off, num(p, 'fade'), phase);
    }
    const min = num(p, 'min');
    drawLight(ctx, w, h, str(p, 'color', '#35ff7a'), min + (1 - min) * k, num(p, 'glow'), str(p, 'shape', 'fill'));
  },
};

export const solid: GeneratorDef = {
  kind: 'solid',
  label: 'Solid color',
  category: 'Color',
  description: 'A flat color fill.',
  params: [{ key: 'color', label: 'Color', type: 'color', default: '#2b7fff' }],
  draw(ctx, w, h, _f, p) {
    ctx.fillStyle = str(p, 'color', '#2b7fff');
    ctx.fillRect(0, 0, w, h);
  },
};

export const gradient: GeneratorDef = {
  kind: 'gradient',
  label: 'Gradient',
  category: 'Color',
  description: 'Linear or radial gradient that can rotate or drift.',
  params: [
    { key: 'color1', label: 'Color A', type: 'color', default: '#6a5cff' },
    { key: 'color2', label: 'Color B', type: 'color', default: '#00d4ff' },
    { key: 'type', label: 'Type', type: 'select', default: 'linear', options: [
      { value: 'linear', label: 'Linear' },
      { value: 'radial', label: 'Radial' },
    ] },
    { key: 'angle', label: 'Angle (°)', type: 'number', default: 45, min: -360, max: 360, step: 1 },
    { key: 'spin', label: 'Spin (°/s)', type: 'number', default: 20, min: -360, max: 360, step: 1 },
  ],
  draw(ctx, w, h, f, p) {
    const c1 = str(p, 'color1');
    const c2 = str(p, 'color2');
    let g: CanvasGradient;
    if (str(p, 'type') === 'radial') {
      const pulse = 0.5 + 0.5 * Math.sin((f.t * num(p, 'spin', 20) * Math.PI) / 180);
      g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) * (0.35 + 0.25 * pulse));
    } else {
      const a = ((num(p, 'angle', 45) + f.t * num(p, 'spin', 20)) * Math.PI) / 180;
      const r = Math.hypot(w, h) / 2;
      const dx = Math.cos(a) * r;
      const dy = Math.sin(a) * r;
      g = ctx.createLinearGradient(w / 2 - dx, h / 2 - dy, w / 2 + dx, h / 2 + dy);
    }
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  },
};

export const breathing: GeneratorDef = {
  kind: 'breathing',
  label: 'Breathing light',
  category: 'Light',
  description: 'Slow eased brightness swell — standby or charging indicators.',
  params: [
    { key: 'color', label: 'Color', type: 'color', default: '#ffb02e' },
    { key: 'period', label: 'Period (s)', type: 'number', default: 3, min: 0.2, max: 20, step: 0.1 },
    { key: 'min', label: 'Min level', type: 'number', default: 0.08, min: 0, max: 1, step: 0.01 },
    { key: 'max', label: 'Max level', type: 'number', default: 1, min: 0, max: 1, step: 0.01 },
    { key: 'glow', label: 'Glow', type: 'number', default: 0.4, min: 0, max: 2, step: 0.01 },
    shapeParam,
  ],
  draw(ctx, w, h, f, p) {
    const period = num(p, 'period', 3);
    const x = (f.t / period) % 1;
    // Asymmetric breath: quicker inhale, longer exhale.
    const k = x < 0.4 ? ease('easeInOut', x / 0.4) : ease('easeInOut', 1 - (x - 0.4) / 0.6);
    const lo = num(p, 'min');
    const hi = num(p, 'max', 1);
    drawLight(ctx, w, h, str(p, 'color'), lo + (hi - lo) * k, num(p, 'glow'), str(p, 'shape', 'fill'));
  },
};
