/** Text form of an inspection (see inspect.ts): pure, so it is unit-tested on its own. */

export const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * One reported line: a heading and tagged fields, keyed so later times can list only the
 * fields that changed.
 */
export interface Line {
  key: string;
  head: string;
  fields: [tag: string, text: string][];
  /** Key of the line this one belongs under (a layer's Surface). */
  parent?: string;
  indent?: boolean;
}

export const lineText = (l: Line, fields = l.fields) => `${l.indent ? '    ' : ''}${l.head}${fields.length ? `: ${fields.map((f) => f[1]).join(' · ')}` : ''}`;

export interface Moment {
  t: number;
  lines: Line[];
  warnings: string[];
}

/**
 * The report: the first moment in full, later ones only with the fields that changed, then
 * the problems once each with the times they apply to.
 */
export function formatInspection(moments: Moment[], aspect: number): string {
  const out: string[] = [`Frame ${r2(aspect)}:1. Frame x/y in % from top-left; layer boxes in % of their Surface; px = size on a 1080p frame; ° = Surface angle to the camera (0 = head-on); box = scene units, floor at y = 0.`];
  let prev = new Map<string, Line>();
  moments.forEach((m, i) => {
    out.push(`t = ${r2(m.t)} s${i ? ' (changes only)' : ''}`);
    if (!i) out.push(...m.lines.map((l) => lineText(l)));
    else {
      let changed = 0;
      const cur = new Map(m.lines.map((l) => [l.key, l]));
      const printed = new Set<string>();
      // A layer's line goes under its Surface's heading, printed bare if the Surface didn't change.
      const emit = (l: Line, text: string) => {
        if (l.parent && !printed.has(l.parent)) {
          const p = cur.get(l.parent) ?? prev.get(l.parent);
          if (p) out.push(p.head);
          printed.add(l.parent);
        }
        out.push(text);
        printed.add(l.key);
        changed++;
      };
      for (const l of m.lines) {
        const before = prev.get(l.key);
        if (!before) {
          emit(l, lineText(l));
          continue;
        }
        const old = new Map(before.fields);
        const tags = new Set(l.fields.map((f) => f[0]));
        const diff: [string, string][] = l.fields.filter(([tag, text]) => old.get(tag) !== text);
        for (const [tag, text] of before.fields) if (!tags.has(tag)) diff.push([tag, tag === 'opacity' ? 'opacity 1' : `no longer ${text}`]);
        if (diff.length) emit(l, lineText(l, diff));
      }
      for (const [k, l] of prev) if (!cur.has(k)) emit(l, `${l.indent ? '    ' : ''}gone: ${l.head}`);
      if (!changed) out.push('  nothing changed');
    }
    prev = new Map(m.lines.map((l) => [l.key, l]));
  });
  const warn = new Map<string, number[]>();
  for (const m of moments) for (const w of m.warnings) warn.set(w, [...(warn.get(w) ?? []), m.t]);
  if (warn.size) {
    out.push('Problems:');
    for (const [w, ts] of warn) out.push(`- ${w}${moments.length > 1 ? ` (at ${ts.length === moments.length ? 'all times' : ts.map((x) => `${r2(x)} s`).join(', ')})` : ''}`);
  } else out.push('No problems found.');
  return out.join('\n');
}
