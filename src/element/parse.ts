/**
 * Parsers for <model-viewer>-style attribute values, e.g. camera-orbit="0deg 75deg 105%".
 * Unitless angles are radians and unitless lengths are meters (model units), as in model-viewer.
 */

export type Token = number | 'auto';

const ANGLE = /^(-?\d*\.?\d+(?:e-?\d+)?)(deg|rad|turn)?$/i;
const LENGTH = /^(-?\d*\.?\d+(?:e-?\d+)?)(m|cm|mm|%)?$/i;

/** Angle in radians, or 'auto'. Returns null when it can't be parsed. */
export function parseAngle(s: string | undefined | null): Token | null {
  if (!s) return null;
  const v = s.trim();
  if (v === 'auto') return 'auto';
  const m = ANGLE.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'rad').toLowerCase();
  return unit === 'deg' ? (n * Math.PI) / 180 : unit === 'turn' ? n * Math.PI * 2 : n;
}

export interface Length {
  value: number;
  /** '%' is relative to the ideal framing distance; 'm' is model units (meters). */
  unit: 'm' | '%';
}

export function parseLength(s: string | undefined | null): Length | 'auto' | null {
  if (!s) return null;
  const v = s.trim();
  if (v === 'auto') return 'auto';
  const m = LENGTH.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  switch ((m[2] ?? 'm').toLowerCase()) {
    case '%':
      return { value: n, unit: '%' };
    case 'cm':
      return { value: n / 100, unit: 'm' };
    case 'mm':
      return { value: n / 1000, unit: 'm' };
    default:
      return { value: n, unit: 'm' };
  }
}

export interface Orbit {
  theta: Token | null;
  phi: Token | null;
  radius: Length | 'auto' | null;
}

/** "theta phi radius"; any part may be omitted or 'auto'. */
export function parseOrbit(s: string | undefined | null): Orbit {
  const parts = (s ?? '').trim().split(/\s+/).filter(Boolean);
  return { theta: parseAngle(parts[0]), phi: parseAngle(parts[1]), radius: parseLength(parts[2]) };
}

/** "x y z" in model units (m/cm/mm), or null for auto. */
export function parseVector(s: string | undefined | null): [number, number, number] | null {
  if (!s || s.trim() === 'auto') return null;
  const parts = s.trim().split(/\s+/);
  if (parts.length !== 3) return null;
  const out = parts.map((p) => {
    const l = parseLength(p);
    return l && l !== 'auto' && l.unit === 'm' ? l.value : NaN;
  });
  return out.some((n) => !Number.isFinite(n)) ? null : (out as [number, number, number]);
}

/** Duration in milliseconds: "3s", "300ms" or a unitless number of ms. */
export function parseDuration(s: string | undefined | null, fallback: number): number {
  if (!s) return fallback;
  const m = /^(\d*\.?\d+)(ms|s)?$/i.exec(s.trim());
  if (!m) return fallback;
  return (m[2] ?? 'ms').toLowerCase() === 's' ? Number(m[1]) * 1000 : Number(m[1]);
}

/** Field of view in degrees from "30deg", "0.5rad" or unitless degrees. */
export function parseFov(s: string | undefined | null): number | null {
  if (!s || s.trim() === 'auto') return null;
  const v = s.trim();
  if (/^-?\d*\.?\d+$/.test(v)) return Number(v);
  const a = parseAngle(v);
  return typeof a === 'number' ? (a * 180) / Math.PI : null;
}

/** Number with an optional fallback, e.g. exposure="1.2". */
export function parseNumber(s: string | undefined | null, fallback: number): number {
  const n = s == null || s.trim() === '' ? NaN : Number(s);
  return Number.isFinite(n) ? n : fallback;
}

export const deg = (rad: number) => (rad * 180) / Math.PI;
