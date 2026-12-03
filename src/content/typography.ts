/**
 * Typography shared by the text generators (Text, Label, UI mock): font families, weights and
 * the style parameters (italic, case, spacing, line height, outline, shadow).
 *
 * Built-in families are stacks of fonts that come with common operating systems, ending in a
 * generic family, so nothing is downloaded and every computer shows something close. Fonts the
 * user adds (uploaded, or picked from the fonts installed on their computer) are project assets
 * and travel with the project (see fonts.ts).
 */
import { bool, num, str, type ParamDef, type Params } from './types';

export const FONT_OPTIONS = [
  // The first four are the original choices: their values are stored in projects, keep them.
  { value: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', label: 'Sans (system)' },
  { value: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', label: 'Mono' },
  { value: 'Georgia, Times New Roman, serif', label: 'Serif' },
  { value: 'Impact, Haettenschweiler, Arial Narrow Bold, sans-serif', label: 'Condensed' },
  { value: 'Inter, Roboto, Helvetica Neue, Arial Nova, Nimbus Sans, Arial, sans-serif', label: 'Grotesque' },
  { value: 'Avenir, Montserrat, Corbel, URW Gothic, source-sans-pro, sans-serif', label: 'Geometric' },
  { value: 'Seravek, Gill Sans Nova, Ubuntu, Calibri, DejaVu Sans, source-sans-pro, sans-serif', label: 'Humanist' },
  { value: 'ui-rounded, Hiragino Maru Gothic ProN, Quicksand, Comfortaa, Manjari, Arial Rounded MT, Arial Rounded MT Bold, Calibri, source-sans-pro, sans-serif', label: 'Rounded' },
  { value: 'Bahnschrift, DIN Alternate, Franklin Gothic Medium, Nimbus Sans Narrow, sans-serif-condensed, sans-serif', label: 'Industrial' },
  { value: 'Charter, Bitstream Charter, Sitka Text, Cambria, serif', label: 'Transitional serif' },
  { value: 'Iowan Old Style, Palatino Linotype, URW Palladio L, P052, serif', label: 'Old-style serif' },
  { value: 'Didot, Bodoni MT, Noto Serif Display, URW Palladio L, P052, Sylfaen, serif', label: 'Didone (fashion)' },
  { value: 'Rockwell, Rockwell Nova, Roboto Slab, DejaVu Serif, Sitka Small, serif', label: 'Slab serif' },
  { value: 'Superclarendon, Bookman Old Style, URW Bookman, URW Bookman L, Georgia Pro, Georgia, serif', label: 'Antique' },
  { value: 'Nimbus Mono PS, Courier New, Cutive Mono, monospace', label: 'Typewriter' },
  { value: 'Segoe Print, Bradley Hand, Chilanka, TSCu_Comic, casual, cursive', label: 'Handwritten' },
];

export const DEFAULT_FONT = FONT_OPTIONS[0].value;

export const WEIGHT_OPTIONS = [
  { value: '100', label: 'Thin' },
  { value: '200', label: 'Extra light' },
  { value: '300', label: 'Light' },
  { value: '400', label: 'Regular' },
  { value: '500', label: 'Medium' },
  { value: '600', label: 'Semibold' },
  { value: '700', label: 'Bold' },
  { value: '800', label: 'Extra bold' },
  { value: '900', label: 'Black' },
];

export const CASE_OPTIONS = [
  { value: 'none', label: 'As typed' },
  { value: 'upper', label: 'UPPERCASE' },
  { value: 'lower', label: 'lowercase' },
  { value: 'title', label: 'Title Case' },
];

/** Font, weight and style parameters (keys: font, weight, italic, case, spacing, lineHeight, outline…, shadow…). */
export function typeParams(defaults: { font?: string; weight?: string; lineHeight?: boolean } = {}): ParamDef[] {
  return [
    { key: 'font', label: 'Font', type: 'select', default: defaults.font ?? DEFAULT_FONT, options: FONT_OPTIONS },
    { key: 'weight', label: 'Weight', type: 'select', default: defaults.weight ?? '700', options: WEIGHT_OPTIONS },
    { key: 'italic', label: 'Italic', type: 'bool', default: false, animatable: false },
    { key: 'case', label: 'Case', type: 'select', default: 'none', options: CASE_OPTIONS },
    { key: 'spacing', label: 'Letter spacing (em)', type: 'number', default: 0, min: -0.2, max: 1, step: 0.01 },
    ...(defaults.lineHeight === false ? [] : [{ key: 'lineHeight', label: 'Line height', type: 'number', default: 1.2, min: 0.6, max: 3, step: 0.05 } as ParamDef]),
    { key: 'outline', label: 'Outline (% of size)', type: 'number', default: 0, min: 0, max: 30, step: 0.5 },
    { key: 'outlineColor', label: 'Outline color', type: 'color', default: '#000000' },
    { key: 'shadow', label: 'Shadow blur (% of size)', type: 'number', default: 0, min: 0, max: 100, step: 1 },
    { key: 'shadowColor', label: 'Shadow color', type: 'color', default: '#000000aa' },
  ];
}

/** The CSS font shorthand for these parameters at a pixel size. */
export function fontOf(p: Params, size: number, dflt: { font?: string; weight?: string } = {}): string {
  return `${bool(p, 'italic') ? 'italic ' : ''}${str(p, 'weight', dflt.weight ?? '700')} ${Math.max(0.5, size)}px ${str(p, 'font', dflt.font ?? DEFAULT_FONT)}`;
}

/** Applies upper/lower/title case. */
export function applyCase(text: string, mode: string): string {
  if (mode === 'upper') return text.toUpperCase();
  if (mode === 'lower') return text.toLowerCase();
  if (mode === 'title') return text.toLowerCase().replace(/(^|[\s\-–—/(“"'])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
  return text;
}

type Ctx = CanvasRenderingContext2D & { letterSpacing?: string };

/** Sets font, letter spacing and shadow on the context; returns a fillText that also outlines (apply the case first). */
export function textStyle(ctx: Ctx, p: Params, size: number, dflt: { font?: string; weight?: string } = {}) {
  ctx.font = fontOf(p, size, dflt);
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${num(p, 'spacing', 0) * size}px`;
  const blur = (num(p, 'shadow', 0) / 100) * size;
  if (blur > 0) {
    ctx.shadowColor = str(p, 'shadowColor', '#000000aa');
    ctx.shadowBlur = blur;
    ctx.shadowOffsetY = blur * 0.25;
  }
  const outline = (num(p, 'outline', 0) / 100) * size;
  return (t: string, x: number, y: number) => {
    if (outline > 0) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = outline * 2;
      ctx.strokeStyle = str(p, 'outlineColor', '#000000');
      ctx.strokeText(t, x, y);
      // The shadow is drawn once, under the outline.
      ctx.shadowColor = 'transparent';
      ctx.fillText(t, x, y);
      ctx.restore();
    } else ctx.fillText(t, x, y);
  };
}
