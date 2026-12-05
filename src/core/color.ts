export type RGBA = [number, number, number, number];

/** Parses #rgb, #rgba, #rrggbb and #rrggbbaa. Returns components in 0..255 (alpha 0..1). */
export function parseHex(hex: string): RGBA {
  let h = hex.trim().replace('#', '');
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return [0, 0, 0, 1];
  return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
}

export function toHex([r, g, b, a]: RGBA): string {
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}${a < 1 ? c(a * 255) : ''}`;
}

export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v);
}

export function lerpColor(a: string, b: string, t: number): string {
  const ca = parseHex(a);
  const cb = parseHex(b);
  return toHex([0, 1, 2, 3].map((i) => ca[i] + (cb[i] - ca[i]) * t) as RGBA);
}

export function rgba(hex: string, alphaMul = 1): string {
  const [r, g, b, a] = parseHex(hex);
  return `rgba(${r},${g},${b},${(a * alphaMul).toFixed(4)})`;
}

const NAMED: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', lime: '#00ff00', blue: '#0000ff', yellow: '#ffff00',
  cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', orange: '#ffa500', purple: '#800080', pink: '#ffc0cb',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', navy: '#000080', teal: '#008080', maroon: '#800000', olive: '#808000',
  gold: '#ffd700', brown: '#a52a2a', violet: '#ee82ee', indigo: '#4b0082', coral: '#ff7f50', crimson: '#dc143c', turquoise: '#40e0d0',
  skyblue: '#87ceeb', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightgray: '#d3d3d3', lightgrey: '#d3d3d3', transparent: '#00000000',
};

/**
 * Any common CSS colour as hex: #hex, rgb()/rgba(), hsl()/hsla() and colour names. Null when
 * it isn't one. Agents often write "red" or "rgb(255, 0, 0)"; rejecting those cost a round trip.
 */
export function cssToHex(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (isHexColor(s)) return s;
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`;
  if (NAMED[s]) return NAMED[s];
  const fn = /^(rgba?|hsla?)\(\s*([^)]*)\)$/.exec(s);
  if (!fn) return null;
  const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const num = (p: string, scale: number) => (p.endsWith('%') ? (parseFloat(p) / 100) * scale : parseFloat(p));
  const a = parts[3] !== undefined ? Math.min(1, Math.max(0, num(parts[3], 1))) : 1;
  if (fn[1].startsWith('rgb')) {
    const [r, g, b] = parts.slice(0, 3).map((p) => num(p, 255));
    if ([r, g, b, a].some((x) => !Number.isFinite(x))) return null;
    return toHex([r, g, b, a]);
  }
  const h = (((parseFloat(parts[0]) % 360) + 360) % 360) / 360;
  const sat = num(parts[1], 1);
  const l = num(parts[2], 1);
  if ([h, sat, l, a].some((x) => !Number.isFinite(x))) return null;
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
  const p = 2 * l - q;
  const ch = (t: number) => {
    t = ((t % 1) + 1) % 1;
    const c = t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return c * 255;
  };
  return toHex([ch(h + 1 / 3), ch(h), ch(h - 1 / 3), a]);
}
