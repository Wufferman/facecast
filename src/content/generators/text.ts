import { num, str, bool, type GeneratorDef } from '../types';

export const FONT_OPTIONS = [
  { value: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', label: 'Sans' },
  { value: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', label: 'Mono' },
  { value: 'Georgia, Times New Roman, serif', label: 'Serif' },
  { value: 'Impact, Haettenschweiler, Arial Narrow Bold, sans-serif', label: 'Condensed' },
];

export const text: GeneratorDef = {
  kind: 'text',
  label: 'Text',
  category: 'Text',
  description: 'Static, scrolling ticker or typewriter text.',
  params: [
    { key: 'text', label: 'Text', type: 'textarea', default: 'Hello from facecast  •  ' },
    { key: 'mode', label: 'Mode', type: 'select', default: 'scroll', options: [
      { value: 'static', label: 'Static' },
      { value: 'scroll', label: 'Scroll (ticker)' },
      { value: 'scrollUp', label: 'Scroll up (credits)' },
      { value: 'typed', label: 'Typewriter' },
    ] },
    { key: 'font', label: 'Font', type: 'select', default: FONT_OPTIONS[0].value, options: FONT_OPTIONS },
    { key: 'size', label: 'Size (% of height)', type: 'number', default: 40, min: 2, max: 200, step: 1 },
    { key: 'weight', label: 'Weight', type: 'select', default: '700', options: [
      { value: '400', label: 'Regular' },
      { value: '600', label: 'Semibold' },
      { value: '700', label: 'Bold' },
      { value: '900', label: 'Black' },
    ] },
    { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
    { key: 'background', label: 'Background', type: 'color', default: '#00000000' },
    { key: 'speed', label: 'Speed', type: 'number', default: 1, min: 0, max: 10, step: 0.05, hint: 'Screens per second for scrolling, characters ×10/s for typing' },
    { key: 'align', label: 'Align', type: 'select', default: 'center', options: [
      { value: 'left', label: 'Left' },
      { value: 'center', label: 'Center' },
      { value: 'right', label: 'Right' },
    ] },
    { key: 'cursor', label: 'Cursor', type: 'bool', default: true },
  ],
  key(f, p, w) {
    const mode = str(p, 'mode', 'scroll');
    const speed = num(p, 'speed', 1);
    if (mode === 'static') return 0;
    if (mode === 'typed') return `${Math.floor(f.t * speed * 10)}|${bool(p, 'cursor', true) && Math.floor(f.t * 2) % 2 === 0}`;
    // Scrolling: one key per device pixel of movement.
    return Math.round(f.t * speed * w * (mode === 'scrollUp' ? 0.25 : 1));
  },
  draw(ctx, w, h, f, p) {
    const bg = str(p, 'background', '#00000000');
    if (bg !== '#00000000') {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    }
    const size = (num(p, 'size', 40) / 100) * h;
    ctx.font = `${str(p, 'weight', '700')} ${size}px ${str(p, 'font', FONT_OPTIONS[0].value)}`;
    ctx.fillStyle = str(p, 'color', '#fff');
    ctx.textBaseline = 'middle';
    const content = str(p, 'text');
    const mode = str(p, 'mode', 'scroll');
    const speed = num(p, 'speed', 1);
    const align = str(p, 'align', 'center') as CanvasTextAlign;
    const pad = w * 0.05;
    const ax = align === 'left' ? pad : align === 'right' ? w - pad : w / 2;
    const lines = content.split('\n');
    const lh = size * 1.2;

    if (mode === 'scroll') {
      const line = content.replace(/\n/g, '   ');
      const tw = Math.max(1, ctx.measureText(line).width);
      ctx.textAlign = 'left';
      const travel = speed * w;
      let x = w - ((f.t * travel) % (tw + w));
      // Seamless repeat when the text is shorter than the canvas.
      if (tw < w) {
        x = -((f.t * travel) % tw);
        for (let k = 0; x + k * tw < w; k++) ctx.fillText(line, x + k * tw, h / 2);
      } else ctx.fillText(line, x, h / 2);
      return;
    }
    ctx.textAlign = align;
    if (mode === 'scrollUp') {
      const total = lines.length * lh + h;
      const y0 = h - ((f.t * speed * h * 0.25) % total);
      lines.forEach((l, i) => ctx.fillText(l, ax, y0 + i * lh + lh / 2));
      return;
    }
    let visible = lines;
    let showCursor = false;
    if (mode === 'typed') {
      const chars = Math.floor(f.t * speed * 10);
      let left = chars;
      visible = lines.map((l) => {
        const part = l.slice(0, Math.max(0, left));
        left -= l.length + 1;
        return part;
      });
      showCursor = bool(p, 'cursor', true) && Math.floor(f.t * 2) % 2 === 0;
    }
    const y0 = h / 2 - ((lines.length - 1) * lh) / 2;
    let lastLine = 0;
    visible.forEach((l, i) => {
      if (l.length > 0 || i === 0) lastLine = i;
      ctx.fillText(l, ax, y0 + i * lh);
    });
    if (showCursor) {
      const l = visible[lastLine];
      const tw = ctx.measureText(l).width;
      const x = align === 'left' ? ax + tw : align === 'right' ? ax : ax + tw / 2;
      ctx.fillRect(x + size * 0.05, y0 + lastLine * lh - size * 0.45, size * 0.08, size * 0.9);
    }
  },
};
