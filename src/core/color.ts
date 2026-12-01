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
