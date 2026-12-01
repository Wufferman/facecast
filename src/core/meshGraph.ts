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
  const weld = new Uint32Array(vertCount);
  const map = new Map<string, number>();
  for (let i = 0; i < vertCount; i++) {
    const key = `${Math.round(positions[i * 3] * inv)},${Math.round(positions[i * 3 + 1] * inv)},${Math.round(positions[i * 3 + 2] * inv)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = map.size;
      map.set(key, id);
    }
    weld[i] = id;
  }

  const normals = new Float32Array(triCount * 3);
  const areas = new Float32Array(triCount);
  const edgeMap = new Map<number, number[]>();
  const welded = map.size;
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
    const w = [weld[ia], weld[ib], weld[ic]];
    for (let e = 0; e < 3; e++) {
      const a = w[e];
      const b = w[(e + 1) % 3];
      if (a === b) continue;
      const key = a < b ? a * welded + b : b * welded + a;
      let list = edgeMap.get(key);
      if (!list) edgeMap.set(key, (list = []));
      list.push(t);
    }
  }

  const neighbours: Set<number>[] = Array.from({ length: triCount }, () => new Set<number>());
  for (const list of edgeMap.values()) {
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        if (list[i] === list[j]) continue;
        neighbours[list[i]].add(list[j]);
        neighbours[list[j]].add(list[i]);
      }
  }
  const offsets = new Uint32Array(triCount + 1);
  for (let t = 0; t < triCount; t++) offsets[t + 1] = offsets[t] + neighbours[t].size;
  const adj = new Uint32Array(offsets[triCount]);
  for (let t = 0; t < triCount; t++) {
    let o = offsets[t];
    for (const n of neighbours[t]) adj[o++] = n;
  }
  return { triCount, normals, areas, offsets, adj };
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
