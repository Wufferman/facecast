/**
 * Basic building blocks: position-able shapes, text, icons, SVG paths and patterns.
 * Combined, stacked and keyframed they can express most screen graphics.
 *
 * Layout model (shared by all of them):
 * - x, y: centre position in % of the canvas width / height (0,0 = top-left, 50,50 = centre).
 * - w, h, size, stroke widths: % of the canvas's SHORTER side, so 50×50 is always a square.
 * - rotation in degrees, clockwise.
 */
import type { FrameInfo, GeneratorDef, LayerCache, ParamDef, Params } from '../types';
import { deviceToCanvas } from '../types';
import { bool, num, str } from '../types';
import { applyCase, textStyle, typeParams } from '../typography';
import { rgba as rgbaColor } from '../../core/color';
import { ICONS, ICON_NAMES } from './icons';

const pos = (def: { x?: number; y?: number } = {}): ParamDef[] => [
  { key: 'x', label: 'X (% of width)', type: 'number', default: def.x ?? 50, min: -50, max: 150, step: 0.5 },
  { key: 'y', label: 'Y (% of height)', type: 'number', default: def.y ?? 50, min: -50, max: 150, step: 0.5 },
];
const rotation: ParamDef = { key: 'rotation', label: 'Rotation (°)', type: 'number', default: 0, min: -720, max: 720, step: 1 };
const glow: ParamDef = { key: 'glow', label: 'Glow', type: 'number', default: 0, min: 0, max: 3, step: 0.05 };
const TRANSPARENT = '#00000000';

interface Frame {
  m: number;
}

/** Moves the origin to (x, y), applies rotation; returns the shorter side in px. */
function place(ctx: CanvasRenderingContext2D, w: number, h: number, p: Params): Frame {
  ctx.translate((num(p, 'x', 50) / 100) * w, (num(p, 'y', 50) / 100) * h);
  const r = num(p, 'rotation', 0);
  if (r) ctx.rotate((r * Math.PI) / 180);
  return { m: Math.min(w, h) };
}

function setGlow(ctx: CanvasRenderingContext2D, color: string, amount: number, m: number) {
  if (amount <= 0) return;
  ctx.shadowColor = color;
  ctx.shadowBlur = amount * m * 0.06;
}

function paint(ctx: CanvasRenderingContext2D, fill: string, stroke: string, strokeW: number, path?: Path2D) {
  if (fill && fill !== TRANSPARENT) {
    ctx.fillStyle = fill;
    if (path) ctx.fill(path);
    else ctx.fill();
  }
  if (strokeW > 0 && stroke && stroke !== TRANSPARENT) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = strokeW;
    if (path) ctx.stroke(path);
    else ctx.stroke();
  }
}

function polygon(ctx: CanvasRenderingContext2D, rx: number, ry: number, sides: number, inner = 1) {
  const n = Math.max(3, Math.round(sides));
  const pts = inner < 1 ? n * 2 : n;
  ctx.beginPath();
  for (let i = 0; i < pts; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / pts;
    const k = inner < 1 && i % 2 ? inner : 1;
    const px = Math.cos(a) * rx * k;
    const py = Math.sin(a) * ry * k;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.closePath();
}

export const shape: GeneratorDef = {
  kind: 'shape',
  label: 'Shape',
  category: 'Basic',
  description: 'Rectangle, rounded box, circle/ellipse, ring, arc or pie, triangle, polygon, star or line — positioned, filled, outlined, glowing.',
  params: [
    {
      key: 'shape',
      label: 'Shape',
      type: 'select',
      default: 'rect',
      options: ['rect', 'ellipse', 'ring', 'arc', 'pie', 'triangle', 'polygon', 'star', 'line'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
    },
    ...pos(),
    { key: 'w', label: 'Width (% of short side)', type: 'number', default: 40, min: 0, max: 400, step: 0.5 },
    { key: 'h', label: 'Height (% of short side)', type: 'number', default: 40, min: 0, max: 400, step: 0.5 },
    rotation,
    { key: 'fill', label: 'Fill', type: 'color', default: '#3d8bff' },
    { key: 'stroke', label: 'Outline', type: 'color', default: TRANSPARENT },
    { key: 'strokeWidth', label: 'Outline / line width (%)', type: 'number', default: 0, min: 0, max: 50, step: 0.1 },
    { key: 'radius', label: 'Corner radius (%)', type: 'number', default: 0, min: 0, max: 50, step: 0.5, hint: 'rect only, % of the short side' },
    { key: 'start', label: 'Arc start (°)', type: 'number', default: 0, min: -720, max: 720, step: 1, hint: 'ring/arc/pie; 0 = top, clockwise' },
    { key: 'sweep', label: 'Arc sweep (°)', type: 'number', default: 360, min: 0, max: 360, step: 1, hint: 'ring/arc/pie: animate this for progress rings' },
    { key: 'thickness', label: 'Ring thickness (%)', type: 'number', default: 15, min: 0.5, max: 100, step: 0.5, hint: 'ring/arc, % of the width' },
    { key: 'anchor', label: 'Line anchor', type: 'select', default: 'center', options: [
      { value: 'center', label: 'Centred on x, y' },
      { value: 'start', label: 'Starts at x, y (needle)' },
    ], hint: 'line only; rotation 0 points right, -90 up' },
    { key: 'sides', label: 'Sides / points', type: 'number', default: 5, min: 3, max: 24, step: 1, hint: 'polygon/star' },
    { key: 'inner', label: 'Star inner radius', type: 'number', default: 0.45, min: 0.05, max: 1, step: 0.01 },
    glow,
  ],
  key: () => 0,
  draw(ctx, w, h, _f, p) {
    const { m } = place(ctx, w, h, p);
    const bw = (num(p, 'w', 40) / 100) * m;
    const bh = (num(p, 'h', 40) / 100) * m;
    const fill = str(p, 'fill', '#3d8bff');
    const stroke = str(p, 'stroke', TRANSPARENT);
    const sw = (num(p, 'strokeWidth', 0) / 100) * m;
    const kind = str(p, 'shape', 'rect');
    setGlow(ctx, fill !== TRANSPARENT ? fill : stroke, num(p, 'glow', 0), m);
    const a0 = ((num(p, 'start', 0) - 90) * Math.PI) / 180;
    const a1 = a0 + (Math.min(360, Math.max(0, num(p, 'sweep', 360))) * Math.PI) / 180;
    switch (kind) {
      case 'ellipse':
        ctx.beginPath();
        ctx.ellipse(0, 0, bw / 2, bh / 2, 0, 0, Math.PI * 2);
        paint(ctx, fill, stroke, sw);
        break;
      case 'ring':
      case 'arc': {
        // A thick arc stroked with the fill colour (round caps for "arc", flat for "ring").
        const t = (num(p, 'thickness', 15) / 100) * bw;
        ctx.beginPath();
        ctx.ellipse(0, 0, Math.max(0.1, bw / 2 - t / 2), Math.max(0.1, bh / 2 - t / 2), 0, a0, a1);
        ctx.lineWidth = t;
        ctx.lineCap = kind === 'arc' ? 'round' : 'butt';
        ctx.strokeStyle = fill;
        if (a1 > a0) ctx.stroke();
        break;
      }
      case 'pie':
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.ellipse(0, 0, bw / 2, bh / 2, 0, a0, a1);
        ctx.closePath();
        paint(ctx, fill, stroke, sw);
        break;
      case 'triangle':
        ctx.beginPath();
        ctx.moveTo(0, -bh / 2);
        ctx.lineTo(bw / 2, bh / 2);
        ctx.lineTo(-bw / 2, bh / 2);
        ctx.closePath();
        paint(ctx, fill, stroke, sw);
        break;
      case 'polygon':
        polygon(ctx, bw / 2, bh / 2, num(p, 'sides', 6));
        paint(ctx, fill, stroke, sw);
        break;
      case 'star':
        polygon(ctx, bw / 2, bh / 2, num(p, 'sides', 5), num(p, 'inner', 0.45));
        paint(ctx, fill, stroke, sw);
        break;
      case 'line':
        // A line of length w along the rotation, coloured with the outline (or fill) colour.
        // "start" anchors the line at (x, y) — needles and clock hands pivot at their base.
        ctx.beginPath();
        if (str(p, 'anchor', 'center') === 'start') {
          ctx.moveTo(0, 0);
          ctx.lineTo(bw, 0);
        } else {
          ctx.moveTo(-bw / 2, 0);
          ctx.lineTo(bw / 2, 0);
        }
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(1, sw || m * 0.01);
        ctx.strokeStyle = stroke !== TRANSPARENT ? stroke : fill;
        ctx.stroke();
        break;
      default: {
        const r = Math.min((num(p, 'radius', 0) / 100) * m, bw / 2, bh / 2);
        ctx.beginPath();
        ctx.roundRect(-bw / 2, -bh / 2, bw, bh, r);
        paint(ctx, fill, stroke, sw);
      }
    }
  },
};

export const label: GeneratorDef = {
  kind: 'label',
  label: 'Label',
  category: 'Basic',
  description: 'One piece of positioned text (clock, value, title, button caption…).',
  params: [
    { key: 'text', label: 'Text', type: 'text', default: 'Label' },
    ...pos(),
    { key: 'size', label: 'Size (% of short side)', type: 'number', default: 10, min: 0.5, max: 200, step: 0.1 },
    { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
    ...typeParams({ weight: '600', lineHeight: false }),
    { key: 'align', label: 'Anchor', type: 'select', default: 'center', options: [
      { value: 'left', label: 'Left edge at x' },
      { value: 'center', label: 'Centred on x' },
      { value: 'right', label: 'Right edge at x' },
    ] },
    rotation,
    glow,
  ],
  key: () => 0,
  draw(ctx, w, h, _f, p) {
    const { m } = place(ctx, w, h, p);
    const size = (num(p, 'size', 10) / 100) * m;
    const color = str(p, 'color', '#fff');
    const fill = textStyle(ctx, p, size, { weight: '600' });
    ctx.textAlign = str(p, 'align', 'center') as CanvasTextAlign;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    if (num(p, 'glow', 0) > 0) setGlow(ctx, color, num(p, 'glow', 0), m);
    fill(applyCase(str(p, 'text', ''), str(p, 'case', 'none')), 0, 0);
  },
};

/**
 * Subtitle text: wrapped to a width, centred, on an optional box — the look of TV captions.
 * Burned-in captions use it; it also works as an ordinary layer.
 */
export const subtitle: GeneratorDef = {
  kind: 'subtitle',
  label: 'Subtitle',
  category: 'Basic',
  description: 'Caption text wrapped to a width, centred on a box (sound-off subtitles).',
  params: [
    { key: 'text', label: 'Text', type: 'text', default: 'Subtitle' },
    { key: 'x', label: 'X (% of width)', type: 'number', default: 50, min: -50, max: 150, step: 0.5 },
    { key: 'y', label: 'Y (% of height)', type: 'number', default: 92, min: -50, max: 150, step: 0.5 },
    { key: 'anchor', label: 'Y is the', type: 'select', default: 'bottom', options: [
      { value: 'bottom', label: 'Bottom of the text' },
      { value: 'top', label: 'Top of the text' },
      { value: 'middle', label: 'Middle of the text' },
    ] },
    { key: 'size', label: 'Size (% of short side)', type: 'number', default: 4.5, min: 0.5, max: 40, step: 0.1 },
    { key: 'width', label: 'Max width (% of width)', type: 'number', default: 80, min: 10, max: 100, step: 1 },
    { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
    { key: 'background', label: 'Box', type: 'color', default: '#000000' },
    { key: 'backgroundOpacity', label: 'Box opacity', type: 'number', default: 0.6, min: 0, max: 1, step: 0.05 },
    ...typeParams({ weight: '600', lineHeight: false }),
  ],
  key: () => 0,
  draw(ctx, w, h, _f, p) {
    const m = Math.min(w, h);
    const size = (num(p, 'size', 4.5) / 100) * m;
    const maxW = (num(p, 'width', 80) / 100) * w;
    const fill = textStyle(ctx, p, size, { weight: '600' });
    const text = applyCase(str(p, 'text', ''), str(p, 'case', 'none'));
    // Wrap each given line at word boundaries.
    const lines: string[] = [];
    for (const para of text.split(/\n/)) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (line && ctx.measureText(next).width > maxW) {
          lines.push(line);
          line = word;
        } else line = next;
      }
      lines.push(line);
    }
    if (!lines.some((l) => l)) return;
    const lh = size * 1.3;
    const padX = size * 0.45;
    const padY = size * 0.18;
    const blockH = lines.length * lh;
    const y = (num(p, 'y', 92) / 100) * h;
    const anchor = str(p, 'anchor', 'bottom');
    const top = anchor === 'top' ? y : anchor === 'middle' ? y - blockH / 2 : y - blockH;
    const x = (num(p, 'x', 50) / 100) * w;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const opacity = num(p, 'backgroundOpacity', 0.6);
    lines.forEach((l, i) => {
      if (!l) return;
      const cy = top + i * lh + lh / 2;
      if (opacity > 0) {
        const tw = ctx.measureText(l).width;
        ctx.save();
        ctx.shadowColor = 'transparent';
        ctx.fillStyle = rgbaColor(str(p, 'background', '#000000'), opacity);
        ctx.fillRect(x - tw / 2 - padX, cy - lh / 2 - padY / 2, tw + 2 * padX, lh + padY);
        ctx.restore();
      }
      ctx.fillStyle = str(p, 'color', '#ffffff');
      fill(l, x, cy);
    });
  },
};

/**
 * A label with a leader line to a point: dot on the point, a line to the label and a short
 * shelf under its near edge. On a screen Surface with \`follow\` / \`anchor\`, the point tracks a
 * spot on a 3D object as the camera moves.
 */
export const callout: GeneratorDef = {
  kind: 'callout',
  label: 'Callout',
  category: 'Basic',
  description: 'A label with a leader line to a point (toX, toY); on a screen Surface it can point at a spot on an object.',
  params: [
    { key: 'text', label: 'Text', type: 'text', default: 'Feature' },
    ...pos({ x: 70, y: 30 }),
    { key: 'toX', label: 'Point X (% of width)', type: 'number', default: 50, min: -50, max: 150, step: 0.5 },
    { key: 'toY', label: 'Point Y (% of height)', type: 'number', default: 50, min: -50, max: 150, step: 0.5 },
    { key: 'size', label: 'Text size (% of short side)', type: 'number', default: 4, min: 0.5, max: 50, step: 0.1 },
    { key: 'color', label: 'Text colour', type: 'color', default: '#ffffff' },
    ...typeParams({ weight: '600', lineHeight: false }),
    { key: 'line', label: 'Line colour', type: 'color', default: '#ffffff' },
    { key: 'lineWidth', label: 'Line width (% of short side)', type: 'number', default: 0.25, min: 0, max: 5, step: 0.05 },
    { key: 'lineStyle', label: 'Line style', type: 'select', default: 'solid', options: [
      { value: 'solid', label: 'Solid' },
      { value: 'dashed', label: 'Dashed' },
      { value: 'dotted', label: 'Dotted' },
    ] },
    { key: 'shape', label: 'Line shape', type: 'select', default: 'elbow', options: [
      { value: 'elbow', label: 'Elbow (angled, then level)' },
      { value: 'straight', label: 'Straight (no shelf)' },
      { value: 'curve', label: 'Curve' },
    ] },
    { key: 'marker', label: 'Point marker', type: 'select', default: 'dot', options: [
      { value: 'dot', label: 'Dot' },
      { value: 'ring', label: 'Ring' },
      { value: 'arrow', label: 'Arrow' },
      { value: 'none', label: 'None' },
    ] },
    { key: 'dot', label: 'Marker size (% of short side)', type: 'number', default: 0.8, min: 0, max: 10, step: 0.1 },
    { key: 'elbow', label: 'Shelf under the label', type: 'bool', default: true },
    { key: 'shelf', label: 'Shelf length (× text size)', type: 'number', default: 1.2, min: 0, max: 20, step: 0.1 },
    glow,
    { key: 'background', label: 'Label background', type: 'color', default: TRANSPARENT },
    { key: 'draw', label: 'Draw (%)', type: 'number', default: 100, min: 0, max: 100, step: 0.5, hint: 'Animate 0 → 100: the line draws out from the point, then the text fades in' },
  ],
  key: () => 0,
  draw(ctx, w, h, _f, p) {
    const m = Math.min(w, h);
    const x = (num(p, 'x', 70) / 100) * w;
    const y = (num(p, 'y', 30) / 100) * h;
    const px = (num(p, 'toX', 50) / 100) * w;
    const py = (num(p, 'toY', 50) / 100) * h;
    const size = (num(p, 'size', 4) / 100) * m;
    const draw = Math.min(100, Math.max(0, num(p, 'draw', 100)));
    // The label sits on the far side of x from the point.
    const dir = x >= px ? 1 : -1;
    const gap = size * 0.35;
    const shape = str(p, 'shape', 'elbow');
    const shelf = bool(p, 'elbow', true) ? size * num(p, 'shelf', 1.2) : 0;
    const end: [number, number] = [x - dir * gap, y];
    const knee: [number, number] = [end[0] - dir * shelf, y];
    // The line as a polyline (a curve is sampled): point → (knee) → label.
    let pts: [number, number][];
    if (shape === 'curve') {
      // Leaves the point heading for the knee's height, arrives level.
      const c: [number, number] = [px + (knee[0] - px) * 0.15, knee[1]];
      pts = Array.from({ length: 25 }, (_, i) => {
        const t = i / 24;
        const a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, d = t * t;
        return [a * px + b * c[0] + d * knee[0], a * py + b * c[1] + d * knee[1]] as [number, number];
      });
      if (shelf) pts.push(end);
    } else if (shape === 'straight' || !shelf) pts = [[px, py], end];
    else pts = [[px, py], knee, end];
    const lw = (num(p, 'lineWidth', 0.25) / 100) * m;
    const line = str(p, 'line', '#ffffff');
    const k = Math.min(1, draw / 60);
    if (k > 0 && line !== TRANSPARENT) {
      const dot = (num(p, 'dot', 0.8) / 100) * m;
      const marker = str(p, 'marker', 'dot');
      setGlow(ctx, line, num(p, 'glow', 0), m);
      ctx.fillStyle = line;
      ctx.strokeStyle = line;
      if (dot > 0 && marker === 'dot') {
        ctx.beginPath();
        ctx.arc(px, py, dot, 0, Math.PI * 2);
        ctx.fill();
      } else if (dot > 0 && marker === 'ring') {
        ctx.beginPath();
        ctx.lineWidth = Math.max(1, lw);
        ctx.arc(px, py, dot * 1.4, 0, Math.PI * 2);
        ctx.stroke();
      } else if (dot > 0 && marker === 'arrow') {
        // Points at the spot, along the line's first stretch.
        const [qx, qy] = pts[1];
        const a = Math.atan2(py - qy, px - qx);
        const s = dot * 2.5;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - s * Math.cos(a - 0.45), py - s * Math.sin(a - 0.45));
        ctx.lineTo(px - s * Math.cos(a + 0.45), py - s * Math.sin(a + 0.45));
        ctx.closePath();
        ctx.fill();
      }
      const style = str(p, 'lineStyle', 'solid');
      if (style === 'dashed') ctx.setLineDash([lw * 4, lw * 3]);
      else if (style === 'dotted') ctx.setLineDash([0, lw * 2.5]);
      if (lw > 0) {
        let left = k * pts.slice(1).reduce((a, q, i) => a + Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]), 0);
        ctx.strokeStyle = line;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(px, py);
        for (let i = 1; i < pts.length && left > 0; i++) {
          const [ax, ay] = pts[i - 1];
          const [bx, by] = pts[i];
          const len = Math.hypot(bx - ax, by - ay);
          const t = len > 0 ? Math.min(1, left / len) : 1;
          ctx.lineTo(ax + (bx - ax) * t, ay + (by - ay) * t);
          left -= len;
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.shadowBlur = 0;
    }
    const alpha = Math.min(1, Math.max(0, (draw - 60) / 40));
    if (alpha <= 0) return;
    ctx.globalAlpha *= alpha;
    const fill = textStyle(ctx, p, size, { weight: '600' });
    const content = applyCase(str(p, 'text', ''), str(p, 'case', 'none'));
    ctx.textAlign = dir > 0 ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    const bg = str(p, 'background', TRANSPARENT);
    if (bg !== TRANSPARENT) {
      const tw = ctx.measureText(content).width;
      const pad = size * 0.4;
      const bx = dir > 0 ? x - pad : x - tw - pad;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(bx, y - size * 0.5 - pad, tw + pad * 2, size + pad * 2, pad);
      ctx.fill();
    }
    ctx.fillStyle = str(p, 'color', '#ffffff');
    fill(content, x, y);
  },
};

const pathCache = new Map<string, Path2D>();
function path2d(d: string): Path2D | null {
  let p = pathCache.get(d);
  if (!p) {
    try {
      p = new Path2D(d);
    } catch {
      return null;
    }
    if (pathCache.size > 256) pathCache.clear();
    pathCache.set(d, p);
  }
  return p;
}

const lengthCache = new Map<string, number>();
/** Total length of an SVG path (for draw-on animations). */
function pathLength(d: string): number {
  let len = lengthCache.get(d);
  if (len === undefined) {
    try {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      el.setAttribute('d', d);
      len = el.getTotalLength();
    } catch {
      len = 0;
    }
    lengthCache.set(d, len);
  }
  return len;
}

/** Draws a path given in a box of vbw×vbh units, scaled to sizePx and centred. */
function drawPath(ctx: CanvasRenderingContext2D, d: string, vbw: number, vbh: number, bw: number, bh: number, p: Params, defaults: { fill: string; stroke: string; strokeWidth: number }) {
  const path = path2d(d);
  if (!path) return;
  const s = Math.min(bw / vbw, bh / vbh);
  ctx.scale(s, s);
  ctx.translate(-vbw / 2, -vbh / 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const fill = str(p, 'fill', defaults.fill);
  const stroke = str(p, 'stroke', defaults.stroke);
  const sw = num(p, 'strokeWidth', defaults.strokeWidth);
  const draw = Math.min(100, Math.max(0, num(p, 'draw', 100))) / 100;
  if (draw < 1) {
    // Line-drawing animation: dash the outline and hide the fill until fully drawn.
    const len = pathLength(d);
    if (len > 0 && sw > 0 && stroke !== TRANSPARENT) {
      ctx.setLineDash([len * draw, len]);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = sw;
      ctx.stroke(path);
      ctx.setLineDash([]);
    }
    return;
  }
  if (fill !== TRANSPARENT) {
    ctx.fillStyle = fill;
    ctx.fill(path, str(p, 'fillRule', 'nonzero') as CanvasFillRule);
  }
  if (sw > 0 && stroke !== TRANSPARENT) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = sw;
    ctx.stroke(path);
  }
}

export const icon: GeneratorDef = {
  kind: 'icon',
  label: 'Icon',
  category: 'Basic',
  description: `Built-in line icon: ${ICON_NAMES.join(', ')}.`,
  params: [
    { key: 'icon', label: 'Icon', type: 'select', default: 'heart', options: ICON_NAMES.map((n) => ({ value: n, label: n })) },
    ...pos(),
    { key: 'size', label: 'Size (% of short side)', type: 'number', default: 30, min: 1, max: 200, step: 0.5 },
    { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
    { key: 'weight', label: 'Line weight', type: 'number', default: 2, min: 0.5, max: 5, step: 0.1 },
    { key: 'filled', label: 'Filled', type: 'bool', default: false },
    rotation,
    glow,
  ],
  key: () => 0,
  draw(ctx, w, h, _f, p) {
    const { m } = place(ctx, w, h, p);
    const size = (num(p, 'size', 30) / 100) * m;
    const color = str(p, 'color', '#fff');
    setGlow(ctx, color, num(p, 'glow', 0), m);
    const d = ICONS[str(p, 'icon', 'heart')] ?? ICONS.heart;
    drawPath(ctx, d, 24, 24, size, size, { draw: 100 } as Params, {
      fill: bool(p, 'filled') ? color : TRANSPARENT,
      stroke: color,
      strokeWidth: num(p, 'weight', 2),
    });
  },
};

export const path: GeneratorDef = {
  kind: 'path',
  label: 'SVG path',
  category: 'Basic',
  description: 'Any SVG path ("d" attribute) — logos, glyphs, custom icons, curves. "Draw" animates a line drawing.',
  params: [
    { key: 'd', label: 'Path data (d)', type: 'textarea', default: 'M4 14c4-8 12-8 16 0', hint: 'SVG path syntax in a viewBox of vbw × vbh units' },
    { key: 'vbw', label: 'viewBox width', type: 'number', default: 24, min: 1, max: 10000, step: 1, animatable: false },
    { key: 'vbh', label: 'viewBox height', type: 'number', default: 24, min: 1, max: 10000, step: 1, animatable: false },
    ...pos(),
    { key: 'w', label: 'Width (% of short side)', type: 'number', default: 50, min: 0, max: 400, step: 0.5 },
    { key: 'h', label: 'Height (% of short side)', type: 'number', default: 50, min: 0, max: 400, step: 0.5 },
    rotation,
    { key: 'fill', label: 'Fill', type: 'color', default: TRANSPARENT },
    { key: 'stroke', label: 'Stroke', type: 'color', default: '#ffffff' },
    { key: 'strokeWidth', label: 'Stroke width (viewBox units)', type: 'number', default: 2, min: 0, max: 100, step: 0.1 },
    { key: 'draw', label: 'Draw (%)', type: 'number', default: 100, min: 0, max: 100, step: 0.5, hint: 'Animate 0 → 100 to draw the outline; the fill appears at 100' },
    { key: 'fillRule', label: 'Fill rule', type: 'select', default: 'nonzero', options: [
      { value: 'nonzero', label: 'Non-zero' },
      { value: 'evenodd', label: 'Even-odd (holes)' },
    ] },
    glow,
  ],
  key: () => 0,
  draw(ctx, w, h, _f, p) {
    const { m } = place(ctx, w, h, p);
    const bw = (num(p, 'w', 50) / 100) * m;
    const bh = (num(p, 'h', 50) / 100) * m;
    setGlow(ctx, str(p, 'stroke', '#fff') !== TRANSPARENT ? str(p, 'stroke', '#fff') : str(p, 'fill', '#fff'), num(p, 'glow', 0), m);
    drawPath(ctx, str(p, 'd', ''), Math.max(1, num(p, 'vbw', 24)), Math.max(1, num(p, 'vbh', 24)), bw, bh, p, { fill: TRANSPARENT, stroke: '#ffffff', strokeWidth: 2 });
  },
};

export const pattern: GeneratorDef = {
  kind: 'pattern',
  label: 'Pattern',
  category: 'Basic',
  description: 'Repeating stripes, checkerboard, dots, grid, scanlines or rays; can scroll. Great as texture or with blend modes.',
  params: [
    { key: 'pattern', label: 'Pattern', type: 'select', default: 'stripes', options: ['stripes', 'checker', 'dots', 'grid', 'scanlines', 'rays'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })) },
    { key: 'color1', label: 'Color A', type: 'color', default: '#ffffff22' },
    { key: 'color2', label: 'Color B (background)', type: 'color', default: TRANSPARENT },
    { key: 'cells', label: 'Repeats across', type: 'number', default: 12, min: 1, max: 400, step: 0.5 },
    { key: 'thickness', label: 'Line / dot size (0–1)', type: 'number', default: 0.5, min: 0.02, max: 1, step: 0.01 },
    { key: 'angle', label: 'Angle (°)', type: 'number', default: 45, min: -360, max: 360, step: 1 },
    { key: 'speed', label: 'Scroll (repeats/s)', type: 'number', default: 0, min: -20, max: 20, step: 0.05 },
  ],
  key: (f, p) => (num(p, 'speed', 0) === 0 ? 0 : Math.round(f.t * num(p, 'speed', 0) * 64)),
  draw(ctx, w, h, f, p, _cache: LayerCache) {
    const bg = str(p, 'color2', TRANSPARENT);
    if (bg !== TRANSPARENT) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    }
    const kind = str(p, 'pattern', 'stripes');
    const cell = Math.max(2, w / Math.max(1, num(p, 'cells', 12)));
    const k = Math.min(1, Math.max(0.02, num(p, 'thickness', 0.5)));
    const shift = (((f.t * num(p, 'speed', 0)) % 1) + 1) % 1;
    const color = str(p, 'color1', '#ffffff22');
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    const diag = Math.hypot(w, h);
    if (kind === 'rays') {
      const n = Math.max(2, Math.round(num(p, 'cells', 12)));
      const rot = ((num(p, 'angle', 0) * Math.PI) / 180) + shift * ((Math.PI * 2) / n);
      for (let i = 0; i < n; i++) {
        const a = rot + (i * Math.PI * 2) / n;
        ctx.beginPath();
        ctx.moveTo(w / 2, h / 2);
        ctx.arc(w / 2, h / 2, diag, a, a + ((Math.PI * 2) / n) * k);
        ctx.closePath();
        ctx.fill();
      }
      return;
    }
    if (kind === 'scanlines') {
      const off = shift * cell;
      for (let y = -cell + off; y < h; y += cell) ctx.fillRect(0, y, w, cell * k);
      return;
    }
    ctx.translate(w / 2, h / 2);
    if (kind === 'stripes' || kind === 'grid') ctx.rotate((num(p, 'angle', 45) * Math.PI) / 180);
    const off = shift * cell;
    const half = diag / 2 + cell;
    if (kind === 'stripes') {
      for (let x = -half + off; x < half; x += cell) ctx.fillRect(x, -half, cell * k, half * 2);
    } else if (kind === 'grid') {
      const lw = Math.max(1, cell * k * 0.2);
      for (let x = -half + off; x < half; x += cell) ctx.fillRect(x, -half, lw, half * 2);
      for (let y = -half + off; y < half; y += cell) ctx.fillRect(-half, y, half * 2, lw);
    } else if (kind === 'checker') {
      const startX = -w / 2 - cell + off;
      const startY = -h / 2 - cell;
      for (let iy = 0, y = startY; y < h / 2 + cell; y += cell, iy++)
        for (let ix = 0, x = startX; x < w / 2 + cell; x += cell, ix++) if ((ix + iy) % 2 === 0) ctx.fillRect(x, y, cell, cell);
    } else {
      // dots
      const r = (cell / 2) * k;
      for (let y = -h / 2 - cell; y < h / 2 + cell; y += cell)
        for (let x = -w / 2 - cell + off; x < w / 2 + cell; x += cell) {
          ctx.beginPath();
          ctx.arc(x + cell / 2, y + cell / 2, r, 0, Math.PI * 2);
          ctx.fill();
        }
    }
  },
};

/** Phase of a touch at local time t: <0 approaching, 0..hold pressed, >hold releasing. */
function touchPhase(t: number, p: Params): number {
  const at = num(p, 'at', 0.5);
  const repeat = num(p, 'repeat', 0);
  let tc = t - at;
  if (repeat > 0 && tc > -0.25) tc = ((((tc + 0.25) % repeat) + repeat) % repeat) - 0.25;
  return tc;
}

export const touch: GeneratorDef = {
  kind: 'touch',
  label: 'Touch / tap',
  category: 'UI',
  description: 'A fingertip pressing the screen at a position (tap, long press or swipe), with a ripple — shows where a user touches.',
  params: [
    ...pos({ x: 50, y: 70 }),
    { key: 'at', label: 'Touch at (s)', type: 'number', default: 0.5, min: 0, max: 600, step: 0.05, animatable: false, hint: 'Seconds after the layer clip starts' },
    { key: 'hold', label: 'Hold (s)', type: 'number', default: 0.15, min: 0.03, max: 10, step: 0.01, animatable: false, hint: 'Longer = long press; with "Swipe to" set, the swipe takes this long' },
    { key: 'toX', label: 'Swipe to X (%)', type: 'number', default: -1, min: -1, max: 150, step: 0.5, animatable: false, hint: '-1 = no swipe' },
    { key: 'toY', label: 'Swipe to Y (%)', type: 'number', default: -1, min: -1, max: 150, step: 0.5, animatable: false },
    { key: 'swipe', label: 'Swipe', type: 'select', default: 'none', animatable: false, hint: 'As seen on the device, whichever way the canvas is turned on it (instead of Swipe to)', options: [
      { value: 'none', label: 'No swipe / use Swipe to' },
      { value: 'left', label: 'Left' },
      { value: 'right', label: 'Right' },
      { value: 'up', label: 'Up' },
      { value: 'down', label: 'Down' },
    ] },
    { key: 'distance', label: 'Swipe distance (% of short side)', type: 'number', default: 40, min: 1, max: 200, step: 1, animatable: false },
    { key: 'repeat', label: 'Repeat every (s)', type: 'number', default: 0, min: 0, max: 60, step: 0.1, animatable: false, hint: '0 = once' },
    { key: 'size', label: 'Finger size (% of short side)', type: 'number', default: 12, min: 2, max: 60, step: 0.5 },
    { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
    { key: 'style', label: 'Style', type: 'select', default: 'both', options: [
      { value: 'both', label: 'Fingertip + ripple' },
      { value: 'finger', label: 'Fingertip only' },
      { value: 'ripple', label: 'Ripple only' },
      { value: 'hand', label: 'Finger (upright on the device)' },
    ] },
  ],
  key(f, p) {
    const tc = touchPhase(f.t, p);
    const hold = num(p, 'hold', 0.15);
    if (tc < -0.25 || tc > hold + 0.8) return 'idle';
    return Math.round(tc * 120);
  },
  draw(ctx, w, h, f, p) {
    const tc = touchPhase(f.t, p);
    const hold = Math.max(0.03, num(p, 'hold', 0.15));
    if (tc < -0.25 || tc > hold + 0.8) return;
    const m = Math.min(w, h);
    const r = (num(p, 'size', 12) / 100) * m * 0.5;
    const color = str(p, 'color', '#ffffff');
    const style = str(p, 'style', 'both');
    const x0 = (num(p, 'x', 50) / 100) * w;
    const y0 = (num(p, 'y', 70) / 100) * h;
    const toX = num(p, 'toX', -1);
    const toY = num(p, 'toY', -1);
    const dirName = str(p, 'swipe', 'none');
    const SWIPES: Record<string, [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
    let x1 = x0;
    let y1 = y0;
    if (SWIPES[dirName]) {
      // A direction on the device, turned into the canvas's own.
      const [dx, dy] = deviceToCanvas(f.orient, ...SWIPES[dirName]);
      const d = (num(p, 'distance', 40) / 100) * m;
      x1 = x0 + dx * d;
      y1 = y0 + dy * d;
    } else if (toX >= 0 || toY >= 0) {
      x1 = ((toX >= 0 ? toX : num(p, 'x', 50)) / 100) * w;
      y1 = ((toY >= 0 ? toY : num(p, 'y', 70)) / 100) * h;
    }
    const k = Math.min(1, Math.max(0, tc / hold));
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    const cx = x0 + (x1 - x0) * (tc < 0 ? 0 : e);
    const cy = y0 + (y1 - y0) * (tc < 0 ? 0 : e);
    // Ripple from the touch-down point.
    if (style !== 'finger' && tc >= 0 && tc < 0.7) {
      const q = tc / 0.7;
      ctx.strokeStyle = rgbaHex(color, (1 - q) * 0.8);
      ctx.lineWidth = Math.max(1, r * 0.18 * (1 - q));
      ctx.beginPath();
      ctx.arc(x0, y0, r * (1 + q * 2.2), 0, Math.PI * 2);
      ctx.stroke();
    }
    if (style === 'ripple') return;
    // Fingertip: approaches (fades in, shrinks onto the glass), presses, lifts away.
    let alpha = 1;
    let scale = 1;
    if (tc < 0) {
      const q = (tc + 0.25) / 0.25;
      alpha = q;
      scale = 1.35 - 0.35 * q;
    } else if (tc > hold) {
      const q = Math.min(1, (tc - hold) / 0.25);
      alpha = 1 - q;
      scale = 1 + 0.3 * q;
    }
    if (alpha <= 0) return;
    if (style === 'hand') {
      drawFinger(ctx, cx, cy, r * scale, color, alpha, f.orient, tc >= 0 && tc <= hold);
      return;
    }
    ctx.fillStyle = rgbaHex(color, 0.3 * alpha);
    ctx.beginPath();
    ctx.arc(cx, cy, r * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = rgbaHex(color, 0.85 * alpha);
    ctx.lineWidth = Math.max(1, r * 0.12);
    ctx.stroke();
    if (tc >= 0 && tc <= hold) {
      ctx.fillStyle = rgbaHex(color, 0.55 * alpha);
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

/**
 * A fingertip with the finger behind it, pointing up the device the way a right hand reaches
 * for a phone (from below, slightly from the right), however the canvas is turned on it.
 */
function drawFinger(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number, orient: FrameInfo['orient'], pressed: boolean) {
  const [dx, dy] = deviceToCanvas(orient, 0.28, 0.96);
  if (pressed) {
    // Contact under the tip.
    ctx.fillStyle = rgbaHex(color, 0.35 * alpha);
    ctx.beginPath();
    ctx.arc(x, y, r * 1.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.save();
  ctx.translate(x, y);
  // Local +y runs from the tip down the finger.
  ctx.rotate(Math.atan2(dy, dx) - Math.PI / 2);
  const wTip = r * 1.05;
  const len = r * 6;
  ctx.shadowColor = `rgba(0,0,0,${0.35 * alpha})`;
  ctx.shadowBlur = r * 0.8;
  ctx.shadowOffsetY = r * 0.25;
  ctx.fillStyle = rgbaHex(color, 0.92 * alpha);
  ctx.beginPath();
  ctx.moveTo(-wTip, 0);
  ctx.arc(0, 0, wTip, Math.PI, 0);
  ctx.lineTo(wTip * 1.15, len);
  ctx.lineTo(-wTip * 1.15, len);
  ctx.closePath();
  ctx.fill();
  ctx.shadowColor = 'transparent';
  // The nail, and a knuckle crease.
  ctx.fillStyle = `rgba(0,0,0,${0.12 * alpha})`;
  ctx.beginPath();
  ctx.ellipse(0, wTip * 0.35, wTip * 0.55, wTip * 0.7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = `rgba(0,0,0,${0.12 * alpha})`;
  ctx.lineWidth = Math.max(1, r * 0.08);
  ctx.beginPath();
  ctx.moveTo(-wTip * 0.7, wTip * 2.4);
  ctx.quadraticCurveTo(0, wTip * 2.65, wTip * 0.7, wTip * 2.4);
  ctx.stroke();
  ctx.restore();
}

function rgbaHex(hex: string, a: number) {
  return rgbaColor(hex, a);
}

/**
 * A group (precomp): plays the layers of a state Surface as one layer, on its own clock, moved
 * and scaled as a whole. The compositor draws it; this definition gives its parameters.
 */
export const group: GeneratorDef = {
  kind: 'group',
  label: 'Group (precomp)',
  category: 'Basic',
  description: 'Plays the layers of a state Surface as one clip: its own span, time offset, position, scale and motion. Several group layers can play the same contents.',
  params: [
    { key: 'x', label: 'Centre X (% of width)', type: 'number', default: 50, min: -100, max: 200, step: 0.5 },
    { key: 'y', label: 'Centre Y (% of height)', type: 'number', default: 50, min: -100, max: 200, step: 0.5 },
    { key: 'scale', label: 'Scale (%)', type: 'number', default: 100, min: 1, max: 1000, step: 1 },
    rotation,
    { key: 'offset', label: 'Start at (s into the contents)', type: 'number', default: 0, min: -3600, max: 3600, step: 0.05, hint: 'Time in the contents shown when the layer starts.' },
    { key: 'speed', label: 'Speed', type: 'number', default: 1, min: 0, max: 10, step: 0.05 },
    { key: 'loop', label: 'Loop every (s, 0 = off)', type: 'number', default: 0, min: 0, max: 3600, step: 0.05, animatable: false },
  ],
  draw() {},
};

/** Time in a group's contents at local time localT (seconds since the layer started). */
export function groupTime(p: Params, localT: number): number {
  const run = Math.max(0, localT) * num(p, 'speed', 1);
  const loop = num(p, 'loop', 0);
  return (loop > 0 ? run % loop : run) + num(p, 'offset', 0);
}
