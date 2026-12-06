/**
 * Merging setups without losing anyone's work. An assistant (a connected agent, or an AI chat
 * answer pasted into the AI dialog) usually sends back a whole setup, based on the project as
 * it was when it read it. If the user edited the project in the meantime, applying that setup
 * as is would undo those edits. Instead we work out what the assistant changed compared with
 * what it saw, and apply only that on top of the current project.
 *
 * Lists of named things (surfaces, layers, objects, materials, rigs, scenes) are matched by name, so a patch is
 * an object keyed by name: {"surfaces": {"Screen": {"layers": {"Title": {"opacity": 0.5}}}}}.
 * In such a list null removes the item and "$order" gives the new order of the names.
 */

import { didYouMean } from './suggest';

type Json = unknown;
type Obj = Record<string, Json>;

const isObj = (v: Json): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNamed = (v: Json): v is Obj[] => Array.isArray(v) && v.every((x) => isObj(x) && typeof x.name === 'string');
const key = (name: unknown) => String(name).toLowerCase();

export function deepEqual(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

/** Applies a patch: objects merge, named lists merge by name, anything else is replaced. */
export function mergeNamed(base: Json, patch: Json): Json {
  if (!isObj(patch)) return patch;
  if (isNamed(base)) {
    const out = [...base];
    for (const [name, v] of Object.entries(patch)) {
      if (name === '$order') continue;
      const i = out.findIndex((x) => key(x.name) === key(name));
      if (v === null) {
        if (i >= 0) out.splice(i, 1);
      } else if (i >= 0) out[i] = mergeNamed(out[i], v) as Obj;
      else out.push({ name, ...(isObj(v) ? v : {}) });
    }
    const order = patch.$order;
    if (!Array.isArray(order)) return out;
    // Named items take the given order; others stay where they were.
    const rank = new Map(order.map((n, i) => [key(n), i]));
    const ranked = out.filter((x) => rank.has(key(x.name))).sort((a, b) => rank.get(key(a.name))! - rank.get(key(b.name))!);
    const result: Obj[] = [];
    let r = 0;
    for (const x of out) result.push(rank.has(key(x.name)) ? ranked[r++] : x);
    return result;
  }
  const out: Obj = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) out[k] = v === null ? null : mergeNamed(out[k], v);
  return out;
}

const SAME = Symbol('same');

function diff(base: Json, next: Json): Json | typeof SAME {
  if (deepEqual(base, next)) return SAME;
  if (Array.isArray(base) && Array.isArray(next) && isNamed(base) && isNamed(next) && (base.length || next.length)) {
    const out: Obj = {};
    for (const item of next) {
      const b = base.find((x) => key(x.name) === key(item.name));
      if (!b) out[item.name as string] = item;
      else {
        const d = diff(b, item);
        if (d !== SAME) out[item.name as string] = d;
      }
    }
    for (const b of base) if (!next.some((x) => key(x.name) === key(b.name))) out[b.name as string] = null;
    const common = (list: Obj[], other: Obj[]) => list.map((x) => key(x.name)).filter((n) => other.some((y) => key(y.name) === n));
    if (!deepEqual(common(base, next), common(next, base))) out.$order = next.map((x) => x.name);
    return Object.keys(out).length ? out : SAME;
  }
  if (isObj(base) && isObj(next)) {
    // Fields left out are kept: only what is given can change.
    const out: Obj = {};
    for (const [k, v] of Object.entries(next)) {
      const d = diff(base[k], v);
      if (d !== SAME) out[k] = d;
    }
    return Object.keys(out).length ? out : SAME;
  }
  return next;
}

/** The changes from `base` to `next` as a patch (null when nothing changed). */
export function diffSetup(base: Json, next: Json): Obj | null {
  const d = diff(base, next);
  return d === SAME || !isObj(d) ? null : d;
}

/** Readable paths of what a patch changes: "surfaces › Screen › layers › Title › opacity". */
export function changedPaths(patch: Json, prefix: string[] = [], out: string[] = []): string[] {
  if (!isObj(patch)) {
    out.push(prefix.join(' › ') + (patch === null ? ' (removed)' : ''));
    return out;
  }
  for (const [k, v] of Object.entries(patch)) {
    if (k === '$order') out.push([...prefix, '(order)'].join(' › '));
    else if (isObj(v) && prefix.length < 6) changedPaths(v, [...prefix, k], out);
    else out.push([...prefix, k].join(' › ') + (v === null ? ' (removed)' : ''));
  }
  return out;
}

export interface Rebased {
  /** The setup to apply: the current project plus the assistant's own changes. */
  setup: Obj;
  /** The assistant's changes, as a patch. */
  patch: Obj | null;
  /** What the user changed since the assistant looked (kept). */
  userChanges: string[];
  /** Fields both changed; the assistant's newer request wins. */
  conflicts: string[];
}

/**
 * `seen` is the setup the assistant based its answer on, `theirs` its answer, `current` the
 * project now (all in the facecast-setup shape).
 */
export function rebaseSetup(seen: Json, theirs: Json, current: Obj): Rebased {
  const patch = diffSetup(seen, theirs);
  const user = diffSetup(seen, current);
  const mine = new Set(patch ? changedPaths(patch) : []);
  const userChanges = user ? changedPaths(user) : [];
  const conflicts = userChanges.filter((p) => mine.has(p));
  if (patch) prune(patch, seen, current, [], conflicts);
  return { setup: (patch ? mergeNamed(current, patch) : current) as Obj, patch, userChanges, conflicts };
}

/**
 * Edits to an item the user has since removed or renamed can't be applied (they are only part
 * of the item): drop them and report a conflict. New items are kept.
 */
function prune(patch: Obj, seen: Json, current: Json, path: string[], conflicts: string[]) {
  for (const [k, v] of Object.entries(patch)) {
    if (k === '$order' || !isObj(v)) continue;
    if (isNamed(seen) && isNamed(current)) {
      const wasThere = seen.some((x) => key(x.name) === key(k));
      const cur = current.find((x) => key(x.name) === key(k));
      if (wasThere && !cur) {
        delete patch[k];
        conflicts.push(`${[...path, k].join(' › ')} (removed or renamed in the editor; the assistant's edits to it were skipped)`);
        continue;
      }
      if (wasThere && cur) prune(v, seen.find((x) => key(x.name) === key(k)), cur, [...path, k], conflicts);
    } else if (isObj(seen) && isObj(current)) prune(v, seen[k], current[k], [...path, k], conflicts);
  }
}

/**
 * A short list of changed paths: when there are more than `max`, paths are grouped by their
 * first segments with a count ("surfaces › Screen › layers › Clock (4 changes)"), coarser
 * until the list fits. An agent needs to know where things changed, not every field.
 */
export function summarizePaths(paths: string[], max = 12): string[] {
  if (paths.length <= max) return paths;
  for (const depth of [4, 2, 1]) {
    const groups = new Map<string, number>();
    for (const p of paths) {
      const k = p.split(' › ').slice(0, depth).join(' › ');
      groups.set(k, (groups.get(k) ?? 0) + 1);
    }
    if (groups.size <= max || depth === 1) return [...groups].slice(0, max).map(([k, n]) => (n > 1 ? `${k} (${n} changes)` : k));
  }
  return paths.slice(0, max);
}


/**
 * Checks a patch against the project before it is merged:
 * - named lists given as arrays are merged by name (items left out are kept, not removed: to
 *   remove one, key it by name with null);
 * - a name that matches nothing, given without what a new item needs (a Surface's target, a
 *   layer's kind or asset), is almost always a misspelling: that is an error naming what exists.
 */
export function preparePatch(current: Obj, patch: Obj): { patch: Obj; errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [];
  const keyed = (v: Json, what: string): Json => {
    if (!isNamed(v)) return v;
    notes.push(`${what} given as a list in a patch: merged by name, others kept (key by name with null to remove one).`);
    return Object.fromEntries(v.map((x) => [x.name as string, x]));
  };
  const names = (list: Json) => (isNamed(list) ? list.map((x) => x.name as string) : []);
  const find = (list: Json, name: string) => (isNamed(list) ? list.find((x) => key(x.name) === key(name)) : undefined);
  const out: Obj = { ...patch };
  for (const k of ['objects', 'scenes'] as const) if (out[k] !== undefined) out[k] = keyed(out[k], k);
  if (out.rigs !== undefined) {
    const rigs = keyed(out.rigs, 'rigs');
    if (isObj(rigs))
      for (const [rname, rv] of Object.entries(rigs)) {
        if (rname.startsWith('$') || rv === null || !isObj(rv) || find(current.rigs, rname)) continue;
        if (rv.parts === undefined) {
          errors.push(`No rig named "${rname}"${didYouMean(rname, names(current.rigs))}. Rigs: ${names(current.rigs).join(', ') || 'none'}. To create one, give it "parts" (mesh names).`);
          delete (rigs as Obj)[rname];
        }
      }
    out.rigs = rigs;
  }
  if (out.materials !== undefined) {
    const materials = keyed(out.materials, 'materials');
    if (isObj(materials))
      for (const [mname, mv] of Object.entries(materials)) {
        if (mname.startsWith('$') || mv === null || !isObj(mv) || find(current.materials, mname)) continue;
        if (mv.parts === undefined) {
          errors.push(`No material named "${mname}"${didYouMean(mname, names(current.materials))}. Materials: ${names(current.materials).join(', ') || 'none'}. To create one, give it "parts" (mesh names).`);
          delete (materials as Obj)[mname];
        }
      }
    out.materials = materials;
  }
  if (out.surfaces !== undefined) {
    const surfaces = keyed(out.surfaces, 'surfaces');
    if (isObj(surfaces)) {
      const next: Obj = {};
      for (const [sname, sv] of Object.entries(surfaces)) {
        if (sname.startsWith('$') || sv === null || !isObj(sv)) {
          next[sname] = sv;
          continue;
        }
        const existing = find(current.surfaces, sname);
        if (!existing && sv.target === undefined) {
          errors.push(`No Surface named "${sname}"${didYouMean(sname, names(current.surfaces))}. Surfaces: ${names(current.surfaces).join(', ') || 'none'}. To create one, give it a target ({ "mesh": "…" }).`);
          continue;
        }
        const s: Obj = { ...sv };
        // A new Surface has no list to merge into: its layers keyed by name become the list
        // (otherwise the Surface was created with no layers at all).
        if (!existing) {
          if (isObj(s.layers))
            s.layers = Object.entries(s.layers)
              .filter(([n, v]) => !n.startsWith('$') && isObj(v))
              .map(([n, v]) => ({ name: n, ...(v as Obj) }));
        } else if (s.layers !== undefined) {
          s.layers = keyed(s.layers, `"${sname}" layers`);
          if (existing && isObj(s.layers))
            for (const [lname, lv] of Object.entries(s.layers)) {
              if (lname.startsWith('$') || lv === null || !isObj(lv) || find(existing.layers, lname)) continue;
              if (lv.kind === undefined && lv.asset === undefined)
                errors.push(`No layer named "${lname}" on "${sname}"${didYouMean(lname, names(existing.layers))}. Layers: ${names(existing.layers).join(', ') || 'none'}. To add a layer, give it a kind.`);
            }
        }
        next[sname] = s;
      }
      out.surfaces = next;
    }
  }
  if (isObj(out.camera)) out.camera = prepareCamera(out.camera, isObj(current.camera) ? current.camera : {}, errors, notes);
  return { patch: out, errors, notes };
}

/**
 * Camera in a patch: shots merge by name like other lists. Keys can be edited one at a time,
 * keyed by their time: {"keys": {"2.5": {"shot": "Close"}, "4": null}} adds or changes the key
 * at 2.5 s and removes the one at 4 s; the others stay. A plain list of keys still replaces
 * them all.
 */
function prepareCamera(cam: Obj, current: Obj, errors: string[], notes: string[]): Obj {
  const out: Obj = { ...cam };
  if (Array.isArray(out.shots) && isNamed(out.shots)) {
    notes.push('camera shots given as a list in a patch: merged by name, others kept (key by name with null to remove one).');
    out.shots = Object.fromEntries(out.shots.map((s) => [s.name as string, s]));
  }
  if (isObj(out.keys)) {
    const keys = (Array.isArray(current.keys) ? current.keys : []).filter(isObj).map((k) => ({ ...k }));
    const near = (t: number) => keys.findIndex((k) => Math.abs(Number(k.t) - t) < 0.0005);
    for (const [ts, v] of Object.entries(out.keys)) {
      const t = Number(ts);
      if (!Number.isFinite(t)) {
        errors.push(`camera keys: "${ts}" is not a time. Key them by time in seconds, e.g. {"2.5": {"shot": "Close"}}, or null to remove.`);
        continue;
      }
      const i = near(t);
      if (v === null) {
        if (i >= 0) keys.splice(i, 1);
        else notes.push(`camera keys: no key at ${t} s to remove.`);
      } else if (isObj(v)) {
        if (i >= 0) keys[i] = { ...keys[i], ...v, t: v.t ?? t };
        else if (typeof v.shot !== 'string') errors.push(`camera keys: the new key at ${t} s needs a "shot".`);
        else keys.push({ t, ...v });
      }
    }
    // A list (not merged by name): send the whole result.
    out.keys = keys.sort((a, b) => Number(a.t) - Number(b.t)) as Json;
  }
  return out;
}
