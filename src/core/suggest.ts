/**
 * "Did you mean …?" for names an agent (or a person) got slightly wrong: a typo, another
 * case, a common synonym (fontSize for size, colour for color).
 */
const ALIASES: Record<string, string[]> = {
  size: ['fontsize', 'textsize', 'font-size', 'scale'],
  color: ['colour', 'fill', 'fontcolor', 'textcolor', 'fg', 'foreground'],
  keyframes: ['tracks', 'keys', 'animation', 'animations'],
  motion: ['motions', 'effects', 'animate'],
  text: ['content', 'value', 'label', 'string'],
  rotation: ['rotate', 'angle'],
  opacity: ['alpha', 'transparency'],
  background: ['bg', 'backgroundcolor'],
  weight: ['fontweight', 'bold'],
  font: ['fontfamily', 'family', 'typeface'],
  align: ['textalign', 'alignment', 'anchor'],
  span: ['time', 'timing', 'range', 'clip'],
  camera: ['cam', 'cameras'],
  surfaces: ['surface', 'screens'],
  objects: ['object', 'models'],
  scenes: ['scene', 'chapters'],
};

function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length];
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '');

/** The option closest to input, or null when none is close. */
export function closest(input: string, options: readonly string[]): string | null {
  const n = norm(input);
  for (const o of options) if (norm(o) === n) return o;
  for (const o of options) if ((ALIASES[o] ?? []).some((a) => norm(a) === n)) return o;
  let best: string | null = null;
  let bestD = Infinity;
  for (const o of options) {
    const d = distance(n, norm(o));
    if (d < bestD) [best, bestD] = [o, d];
  }
  // Allow about one edit per three letters; a prefix of a long name also counts ("sub" ≠ "subtitle").
  if (best && bestD <= Math.max(1, Math.floor(norm(best).length / 3))) return best;
  const prefix = options.filter((o) => norm(o).startsWith(n) && n.length >= 4);
  return prefix.length === 1 ? prefix[0] : null;
}

/** ` (did you mean "x"?)`, or '' when nothing is close. */
export function didYouMean(input: string, options: readonly string[]): string {
  const c = closest(input, options);
  return c && c !== input ? ` (did you mean "${c}"?)` : '';
}
