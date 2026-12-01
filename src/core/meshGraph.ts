/**
 * Triangle adjacency for region selection. Vertices are welded by quantised
 * position so that non-indexed meshes (STL, many OBJ/CAD exports) still form
 * connected surfaces.
 */
export interface TriangleGraph {
  triCount: number;
  /** Unit face normals, 3 per triangle. */
  normals: Float32Array;
  areas: Float32Array;
  /** CSR adjacency: neighbours of t are adj[offsets[t]..offsets[t+1]). */
  offsets: Uint32Array;
  adj: Uint32Array;
}

export function triangleVertexIndex(index: ArrayLike<number> | null, tri: number, corner: number): number {
  return index ? index[tri * 3 + corner] : tri * 3 + corner;
}

/**
 * Welds vertices that share a quantised position, using an open-addressing hash
 * table over typed arrays (much faster than string keys on million-vertex meshes).
 */
function weldPositions(positions: ArrayLike<number>, vertCount: number, inv: number) {
  let size = 1;
  while (size < vertCount * 2) size <<= 1;
  const mask = size - 1;
  const slots = new Int32Array(size).fill(-1);
  const qx = new Int32Array(vertCount);
  const qy = new Int32Array(vertCount);
  const qz = new Int32Array(vertCount);
  const rep = new Int32Array(vertCount);
  const weld = new Uint32Array(vertCount);
  let count = 0;
  // Quantise relative to the bounding-box minimum so large world offsets don't overflow int32.
  let mx = Infinity, my = Infinity, mz = Infinity;
  for (let i = 0; i < vertCount; i++) {
    if (positions[i * 3] < mx) mx = positions[i * 3];
    if (positions[i * 3 + 1] < my) my = positions[i * 3 + 1];
    if (positions[i * 3 + 2] < mz) mz = positions[i * 3 + 2];
  }
  for (let i = 0; i < vertCount; i++) {
    const x = Math.round((positions[i * 3] - mx) * inv) | 0;
    const y = Math.round((positions[i * 3 + 1] - my) * inv) | 0;
    const z = Math.round((positions[i * 3 + 2] - mz) * inv) | 0;
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    for (;;) {
      const r = slots[h];
      if (r === -1) {
        slots[h] = i;
        qx[i] = x;
        qy[i] = y;
        qz[i] = z;
        rep[i] = count;
        weld[i] = count++;
        break;
      }
      if (qx[r] === x && qy[r] === y && qz[r] === z) {
        weld[i] = rep[r];
        break;
      }
      h = (h + 1) & mask;
    }
  }
  return { weld, count };
}

export function buildTriangleGraph(
  positions: ArrayLike<number>,
  index: ArrayLike<number> | null,
  weldTolerance?: number,
): TriangleGraph {
  const vertCount = positions.length / 3;
  const triCount = index ? Math.floor(index.length / 3) : Math.floor(vertCount / 3);

  // Weld tolerance defaults to a tiny fraction of the bounding box diagonal.
  let tol = weldTolerance;
  if (tol === undefined) {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < vertCount; i++) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
    tol = diag * 1e-6;
  }
  const inv = 1 / tol;
  const { weld, count: welded } = weldPositions(positions, vertCount, inv);

  const normals = new Float32Array(triCount * 3);
  const areas = new Float32Array(triCount);
  // Edge → first and second triangle; a third or later triangle on the same edge
  // (non-manifold) goes to `extra`. Pairs of neighbours are collected in typed arrays.
  const first = new Map<number, number>();
  const second = new Map<number, number>();
  const extra = new Map<number, number[]>();
  let pa = new Uint32Array(Math.max(16, triCount * 2));
  let pb = new Uint32Array(pa.length);
  let pairCount = 0;
  const pushPair = (a: number, b: number) => {
    if (a === b) return;
    if (pairCount === pa.length) {
      const na = new Uint32Array(pa.length * 2);
      const nb = new Uint32Array(pa.length * 2);
      na.set(pa);
      nb.set(pb);
      pa = na;
      pb = nb;
    }
    pa[pairCount] = a;
    pb[pairCount] = b;
    pairCount++;
  };
  for (let t = 0; t < triCount; t++) {
    const ia = triangleVertexIndex(index, t, 0);
    const ib = triangleVertexIndex(index, t, 1);
    const ic = triangleVertexIndex(index, t, 2);
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
    const e1x = positions[ib * 3] - ax, e1y = positions[ib * 3 + 1] - ay, e1z = positions[ib * 3 + 2] - az;
    const e2x = positions[ic * 3] - ax, e2y = positions[ic * 3 + 1] - ay, e2z = positions[ic * 3 + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    areas[t] = len / 2;
    if (len > 0) {
      normals[t * 3] = nx / len;
      normals[t * 3 + 1] = ny / len;
      normals[t * 3 + 2] = nz / len;
    }
    const w0 = weld[ia], w1 = weld[ib], w2 = weld[ic];
    for (let e = 0; e < 3; e++) {
      const a = e === 0 ? w0 : e === 1 ? w1 : w2;
      const b = e === 0 ? w1 : e === 1 ? w2 : w0;
      if (a === b) continue;
      const key = a < b ? a * welded + b : b * welded + a;
      const f = first.get(key);
      if (f === undefined) {
        first.set(key, t);
        continue;
      }
      const sec = second.get(key);
      if (sec === undefined) {
        second.set(key, t);
        pushPair(f, t);
        continue;
      }
      let list = extra.get(key);
      if (!list) extra.set(key, (list = []));
      pushPair(f, t);
      pushPair(sec, t);
      for (const o of list) pushPair(o, t);
      list.push(t);
    }
  }

  // Compressed sparse rows, with duplicate neighbours removed.
  const degree = new Uint32Array(triCount + 1);
  for (let i = 0; i < pairCount; i++) {
    degree[pa[i]]++;
    degree[pb[i]]++;
  }
  const rawOffsets = new Uint32Array(triCount + 1);
  for (let t = 0; t < triCount; t++) rawOffsets[t + 1] = rawOffsets[t] + degree[t];
  const raw = new Uint32Array(rawOffsets[triCount]);
  const fill = rawOffsets.slice(0, triCount);
  for (let i = 0; i < pairCount; i++) {
    raw[fill[pa[i]]++] = pb[i];
    raw[fill[pb[i]]++] = pa[i];
  }
  const offsets = new Uint32Array(triCount + 1);
  const adj = new Uint32Array(raw.length);
  let o = 0;
  for (let t = 0; t < triCount; t++) {
    offsets[t] = o;
    const start = rawOffsets[t];
    const end = rawOffsets[t + 1];
    for (let i = start; i < end; i++) {
      let dup = false;
      for (let j = offsets[t]; j < o; j++) if (adj[j] === raw[i]) dup = true;
      if (!dup) adj[o++] = raw[i];
    }
  }
  offsets[triCount] = o;
  return { triCount, normals, areas, offsets, adj: adj.slice(0, o) };
}

export type FloodMode = 'seed' | 'smooth';

/**
 * Connected triangles whose normals stay within `toleranceDeg`.
 * - 'seed': compared with the clicked triangle (good for flat panels).
 * - 'smooth': compared with the neighbour it was reached from (follows gentle curvature, stops at creases).
 */
export function floodFill(graph: TriangleGraph, seed: number, toleranceDeg: number, mode: FloodMode = 'seed'): number[] {
  if (seed < 0 || seed >= graph.triCount) return [];
  const cosTol = Math.cos((Math.min(180, Math.max(0, toleranceDeg)) * Math.PI) / 180) - 1e-6;
  const { normals, offsets, adj, areas } = graph;
  const visited = new Uint8Array(graph.triCount);
  const out: number[] = [];
  const queue: number[] = [seed];
  visited[seed] = 1;
  const sx = normals[seed * 3], sy = normals[seed * 3 + 1], sz = normals[seed * 3 + 2];
  while (queue.length) {
    const t = queue.pop()!;
    out.push(t);
    // Degenerate triangles are included but do not spread the selection.
    if (areas[t] === 0 && t !== seed) continue;
    const rx = mode === 'seed' ? sx : normals[t * 3];
    const ry = mode === 'seed' ? sy : normals[t * 3 + 1];
    const rz = mode === 'seed' ? sz : normals[t * 3 + 2];
    for (let o = offsets[t]; o < offsets[t + 1]; o++) {
      const n = adj[o];
      if (visited[n]) continue;
      const d = areas[n] === 0 ? 1 : rx * normals[n * 3] + ry * normals[n * 3 + 1] + rz * normals[n * 3 + 2];
      if (d >= cosTol) {
        visited[n] = 1;
        queue.push(n);
      }
    }
  }
  return out.sort((a, b) => a - b);
}

/** Set algebra on sorted-or-not triangle lists. */
export function combineSelection(current: number[], incoming: number[], op: 'replace' | 'add' | 'remove'): number[] {
  if (op === 'replace') return [...incoming].sort((a, b) => a - b);
  const set = new Set(current);
  if (op === 'add') for (const t of incoming) set.add(t);
  else for (const t of incoming) set.delete(t);
  return [...set].sort((a, b) => a - b);
}
