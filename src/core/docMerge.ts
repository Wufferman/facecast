/**
 * Diffs and merges of whole projects (Doc), for the history: patches to store versions
 * compactly, and a three-way merge to take back one change while keeping everything done
 * after it (like `git revert`).
 *
 * Lists of things with an id (surfaces, layers, objects, scenes, assets, keys…) are matched by
 * id, so reordering, adding or removing one item doesn't touch the others. Other arrays and
 * values are atomic.
 */
import { deepEqual } from './setupMerge';

type J = unknown;
type Obj = Record<string, J>;
type Item = Obj & { id: string };

const isObj = (v: J): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isIdList = (v: J): v is Item[] => Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) && typeof x.id === 'string');
const idLists = (a: J, b: J) => Array.isArray(a) && Array.isArray(b) && (a.length || b.length) && (isIdList(a) || !a.length) && (isIdList(b) || !b.length);

/** A stored change: replace a value, patch an object's keys, or patch an id-list. */
export type DocPatch = { $v: J } | { $del: true } | { $o: Record<string, DocPatch> } | { $l: { order: string[]; items: Record<string, DocPatch> } };

/** The patch from a to b (null when they are equal). */
export function diffDoc(a: J, b: J): DocPatch | null {
  if (a === b || deepEqual(a, b)) return null;
  if (idLists(a, b)) {
    const before = new Map((a as Item[]).map((x) => [x.id, x]));
    const items: Record<string, DocPatch> = {};
    for (const x of b as Item[]) {
      const old = before.get(x.id);
      if (!old) items[x.id] = { $v: x };
      else {
        const d = diffDoc(old, x);
        if (d) items[x.id] = d;
      }
    }
    return { $l: { order: (b as Item[]).map((x) => x.id), items } };
  }
  if (isObj(a) && isObj(b)) {
    const o: Record<string, DocPatch> = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b) || b[k] === undefined) {
        if (k in a && a[k] !== undefined) o[k] = { $del: true };
        continue;
      }
      const d = diffDoc(a[k], b[k]);
      if (d) o[k] = d;
    }
    return { $o: o };
  }
  return { $v: b };
}

/** Applies a patch made by diffDoc. */
export function applyDoc(a: J, p: DocPatch | null): J {
  if (!p) return a;
  if ('$v' in p) return p.$v;
  if ('$del' in p) return undefined;
  if ('$l' in p) {
    const before = new Map((Array.isArray(a) ? (a as Item[]) : []).map((x) => [x.id, x]));
    return p.$l.order.map((id) => (p.$l.items[id] ? applyDoc(before.get(id), p.$l.items[id]) : before.get(id))).filter((x) => x !== undefined);
  }
  const out: Obj = isObj(a) ? { ...a } : {};
  for (const [k, sub] of Object.entries(p.$o)) {
    const v = applyDoc(out[k], sub);
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

const label = (x: J, id: string) => (isObj(x) && typeof x.name === 'string' && x.name ? x.name : id);

/**
 * Three-way merge: `ours` plus the change from `base` to `theirs`. Where `ours` changed the same
 * thing differently since `base`, ours is kept and the place is listed in `conflicts`.
 */
export function merge3(base: J, ours: J, theirs: J, path: string[] = [], conflicts: string[] = []): J {
  if (deepEqual(base, theirs)) return ours;
  if (deepEqual(base, ours) || deepEqual(ours, theirs)) return theirs;
  if (idLists(base, ours) && idLists(base, theirs) && idLists(ours, theirs)) {
    const b = new Map((base as Item[]).map((x) => [x.id, x]));
    const t = new Map((theirs as Item[]).map((x) => [x.id, x]));
    const out: Item[] = [];
    for (const o of ours as Item[]) {
      const bi = b.get(o.id);
      const ti = t.get(o.id);
      if (!ti && bi) {
        // Theirs removes it: only if we didn't change it meanwhile.
        if (deepEqual(o, bi)) continue;
        conflicts.push([...path, label(o, o.id)].join(' › ') + ' (changed since; kept)');
        out.push(o);
      } else if (ti && bi) out.push(merge3(bi, o, ti, [...path, label(o, o.id)], conflicts) as Item);
      else out.push(o);
    }
    // Items theirs has that base didn't (added back), placed after their neighbour in theirs.
    const theirsList = theirs as Item[];
    theirsList.forEach((ti, i) => {
      if (out.some((x) => x.id === ti.id)) return;
      if (b.has(ti.id)) {
        // We removed it since; theirs changes it: it stays removed.
        if (!deepEqual(b.get(ti.id), ti)) conflicts.push([...path, label(ti, ti.id)].join(' › ') + ' (removed since)');
        return;
      }
      const prev = theirsList.slice(0, i).reverse().find((x) => out.some((y) => y.id === x.id));
      const at = prev ? out.findIndex((y) => y.id === prev.id) + 1 : 0;
      out.splice(at, 0, ti);
    });
    return out;
  }
  if (isObj(base) && isObj(ours) && isObj(theirs)) {
    const out: Obj = { ...ours };
    for (const k of new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])) {
      const v = merge3(base[k], ours[k], theirs[k], [...path, k], conflicts);
      if (v === undefined) delete out[k];
      else out[k] = v;
    }
    return out;
  }
  conflicts.push(path.join(' › ') || '(project)');
  return ours;
}
