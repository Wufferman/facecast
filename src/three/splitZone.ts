import * as THREE from 'three';

/**
 * Splits the triangles of `g` that cross the planes c = a and c = b, where c = r·v + r3 is a
 * vertex's coordinate along a stretch axis. A stretch is linear inside its zone and a shift
 * outside, so it bends exactly at those planes; moving only the corners of a triangle that
 * spans one would keep it flat and pull it away from its neighbours (big CAD/STL faces).
 *
 * The result is indexed. Triangle i of the input stays triangle i (its first piece); the other
 * pieces are appended, and `faceOrigin` maps every triangle back to the input triangle it came
 * from. New vertices sit on the edges they cut and are shared by both triangles of the edge, so
 * the surface stays closed. Returns null when no triangle crosses a plane.
 */
export function splitAtPlanes(g: THREE.BufferGeometry, r: [number, number, number, number], a: number, b: number): { geometry: THREE.BufferGeometry; faceOrigin: Int32Array } | null {
  const pos = g.getAttribute('position');
  if (!pos || g.morphAttributes.position?.length) return null;
  const index = g.getIndex();
  const triCount = Math.floor((index ? index.count : pos.count) / 3);
  const vi = (t: number) => (index ? index.getX(t) : t);
  const n0 = pos.count;
  const c = new Float64Array(n0);
  for (let i = 0; i < n0; i++) c[i] = r[0] * pos.getX(i) + r[1] * pos.getY(i) + r[2] * pos.getZ(i) + r[3];
  const eps = Math.max(1e-7, (b - a) * 1e-5);
  // Band of a value: 0 below a, 1 inside, 2 above; -1/-2 for "on plane a/b".
  const band = (v: number) => (v < a - eps ? 0 : v <= a + eps ? -1 : v < b - eps ? 1 : v <= b + eps ? -2 : 2);
  const lo = (s: number) => (s === -1 ? 0 : s === -2 ? 1 : s); // lowest band a vertex can be in
  const hi = (s: number) => (s === -1 ? 1 : s === -2 ? 2 : s); // highest
  // A triangle crosses a plane when no band holds all three corners.
  const crosses = (s0: number, s1: number, s2: number) => Math.max(lo(s0), lo(s1), lo(s2)) > Math.min(hi(s0), hi(s1), hi(s2));
  let crossing = false;
  for (let t = 0; t < triCount && !crossing; t++) crossing = crosses(band(c[vi(t * 3)]), band(c[vi(t * 3 + 1)]), band(c[vi(t * 3 + 2)]));
  if (!crossing) return null;

  // Attributes as plain float arrays that grow as edges are cut.
  const names = Object.keys(g.attributes);
  const src = names.map((n) => g.getAttribute(n));
  const data: number[][] = src.map((attr) => {
    const out: number[] = new Array(attr.count * attr.itemSize);
    const get = [attr.getX, attr.getY, attr.getZ, attr.getW];
    for (let i = 0; i < attr.count; i++) for (let k = 0; k < attr.itemSize; k++) out[i * attr.itemSize + k] = get[k].call(attr, i);
    return out;
  });
  const cs: number[] = Array.from(c);
  let count = n0;
  const cut = new Map<string, number>();
  const edgeVertex = (u: number, w: number, plane: number) => {
    const key = u < w ? `${u},${w},${plane}` : `${w},${u},${plane}`;
    let v = cut.get(key);
    if (v !== undefined) return v;
    const f = (plane - cs[u]) / (cs[w] - cs[u]);
    for (let j = 0; j < names.length; j++) {
      const size = src[j].itemSize;
      const d = data[j];
      for (let k = 0; k < size; k++) d.push(d[u * size + k] + (d[w * size + k] - d[u * size + k]) * f);
    }
    cs.push(plane);
    v = count++;
    cut.set(key, v);
    return v;
  };
  /** Keeps the part of polygon `p` on one side of a plane (Sutherland–Hodgman). */
  const clip = (p: number[], plane: number, keepAbove: boolean) => {
    const out: number[] = [];
    const inside = (v: number) => (keepAbove ? cs[v] >= plane - eps : cs[v] <= plane + eps);
    for (let i = 0; i < p.length; i++) {
      const u = p[i], w = p[(i + 1) % p.length];
      const iu = inside(u), iw = inside(w);
      if (iu) out.push(u);
      if (iu !== iw && Math.abs(cs[u] - plane) > eps && Math.abs(cs[w] - plane) > eps) out.push(edgeVertex(u, w, plane));
    }
    return out;
  };

  const tris: number[] = new Array(triCount * 3);
  const extra: number[] = [];
  const extraOrigin: number[] = [];
  const extraGroup: number[] = [];
  // Which group (material) each input triangle draws with.
  const groups = g.groups;
  const groupOf = (t: number) => {
    for (let j = 0; j < groups.length; j++) if (t * 3 >= groups[j].start && t * 3 < groups[j].start + groups[j].count) return j;
    return -1;
  };
  for (let t = 0; t < triCount; t++) {
    const tri = [vi(t * 3), vi(t * 3 + 1), vi(t * 3 + 2)];
    if (!crosses(band(cs[tri[0]]), band(cs[tri[1]]), band(cs[tri[2]]))) {
      tris[t * 3] = tri[0];
      tris[t * 3 + 1] = tri[1];
      tris[t * 3 + 2] = tri[2];
      continue;
    }
    // One polygon per band it covers, fanned into triangles (same winding as the input).
    const pieces: number[][] = [];
    for (const [min, max] of [[-Infinity, a], [a, b], [b, Infinity]] as const) {
      let p = tri;
      if (min > -Infinity) p = clip(p, min, true);
      if (p.length >= 3 && max < Infinity) p = clip(p, max, false);
      for (let i = 1; i + 1 < p.length; i++) if (p[0] !== p[i] && p[i] !== p[i + 1] && p[0] !== p[i + 1]) pieces.push([p[0], p[i], p[i + 1]]);
    }
    if (!pieces.length) pieces.push(tri);
    tris[t * 3] = pieces[0][0];
    tris[t * 3 + 1] = pieces[0][1];
    tris[t * 3 + 2] = pieces[0][2];
    const grp = groups.length ? groupOf(t) : -1;
    for (let i = 1; i < pieces.length; i++) {
      extra.push(...pieces[i]);
      extraOrigin.push(t);
      extraGroup.push(grp);
    }
  }

  const out = new THREE.BufferGeometry();
  names.forEach((n, j) => {
    const attr = new THREE.BufferAttribute(new Float32Array(data[j]), src[j].itemSize);
    attr.name = src[j].name;
    out.setAttribute(n, attr);
  });
  // Appended pieces drawn with their triangle's material: sorted by group, one range per group.
  const order = extraOrigin.map((_, i) => i);
  if (groups.length) order.sort((x, y) => extraGroup[x] - extraGroup[y]);
  const all = new Array<number>(tris.length + extra.length);
  for (let i = 0; i < tris.length; i++) all[i] = tris[i];
  const faceOrigin = new Int32Array(triCount + extraOrigin.length);
  for (let t = 0; t < triCount; t++) faceOrigin[t] = t;
  order.forEach((e, i) => {
    all[tris.length + i * 3] = extra[e * 3];
    all[tris.length + i * 3 + 1] = extra[e * 3 + 1];
    all[tris.length + i * 3 + 2] = extra[e * 3 + 2];
    faceOrigin[triCount + i] = extraOrigin[e];
  });
  out.setIndex(count > 65535 ? new THREE.Uint32BufferAttribute(all, 1) : new THREE.Uint16BufferAttribute(all, 1));
  for (const grp of groups) out.addGroup(grp.start, grp.count, grp.materialIndex);
  if (groups.length) {
    let start = tris.length;
    let i = 0;
    while (i < order.length) {
      const gi = extraGroup[order[i]];
      let j = i;
      while (j < order.length && extraGroup[order[j]] === gi) j++;
      out.addGroup(start, (j - i) * 3, gi >= 0 ? groups[gi].materialIndex : 0);
      start += (j - i) * 3;
      i = j;
    }
  }
  out.name = g.name;
  out.userData = { ...g.userData, faceOrigin };
  return { geometry: out, faceOrigin };
}

/** The triangle of the file's geometry a ray hit on a (possibly split) stretched mesh. */
export function originalFace(object: THREE.Object3D, faceIndex: number): number {
  const origin = (object as THREE.Mesh).geometry?.userData?.faceOrigin as Int32Array | undefined;
  return origin && faceIndex < origin.length ? origin[faceIndex] : faceIndex;
}
