import { describe, expect, it } from 'vitest';
import { buildTriangleGraph, combineSelection, floodFill } from '../src/core/meshGraph';

/** Unit cube as a non-indexed triangle soup (like STL): 12 triangles, 2 per face. */
function cubeSoup(): Float32Array {
  const faces: number[][][] = [
    // +z
    [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    // -z
    [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
    // +x
    [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
    // -x
    [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    // +y
    [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
    // -y
    [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  ];
  const out: number[] = [];
  for (const [a, b, c, d] of faces) out.push(...a, ...b, ...c, ...a, ...c, ...d);
  return new Float32Array(out);
}

/** A strip of quads bending around a cylinder: n segments over `arcDeg` degrees. */
function arcStrip(n: number, arcDeg: number): Float32Array {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = ((i / n) * arcDeg * Math.PI) / 180;
    const a1 = (((i + 1) / n) * arcDeg * Math.PI) / 180;
    const p = (a: number, y: number) => [Math.sin(a), y, Math.cos(a)];
    const v00 = p(a0, 0), v10 = p(a1, 0), v11 = p(a1, 1), v01 = p(a0, 1);
    out.push(...v00, ...v10, ...v11, ...v00, ...v11, ...v01);
  }
  return new Float32Array(out);
}

describe('buildTriangleGraph', () => {
  it('welds a triangle soup into a connected graph', () => {
    const g = buildTriangleGraph(cubeSoup(), null);
    expect(g.triCount).toBe(12);
    // Every cube triangle shares 3 edges with other triangles.
    for (let t = 0; t < 12; t++) expect(g.offsets[t + 1] - g.offsets[t]).toBe(3);
    expect(g.areas[0]).toBeCloseTo(0.5);
  });

  it('works with indexed geometry', () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const g = buildTriangleGraph(pos, idx);
    expect(g.triCount).toBe(2);
    expect(Array.from(g.adj)).toEqual([1, 0]);
  });
});

describe('floodFill', () => {
  it('selects exactly one flat face of a cube', () => {
    const g = buildTriangleGraph(cubeSoup(), null);
    expect(floodFill(g, 0, 10)).toEqual([0, 1]);
    expect(floodFill(g, 5, 10)).toEqual([4, 5]);
  });

  it('selects the whole cube with a 90° tolerance in smooth mode', () => {
    const g = buildTriangleGraph(cubeSoup(), null);
    expect(floodFill(g, 0, 90.5, 'smooth')).toHaveLength(12);
  });

  it('seed mode stops on a curve where smooth mode follows it', () => {
    const g = buildTriangleGraph(arcStrip(12, 120), null);
    const seedOnly = floodFill(g, 0, 15, 'seed');
    const smooth = floodFill(g, 0, 15, 'smooth');
    expect(seedOnly.length).toBeLessThan(smooth.length);
    expect(smooth).toHaveLength(24);
  });

  it('returns nothing for an invalid seed', () => {
    const g = buildTriangleGraph(cubeSoup(), null);
    expect(floodFill(g, 99, 10)).toEqual([]);
  });
});

describe('combineSelection', () => {
  it('adds, removes and replaces', () => {
    expect(combineSelection([1, 2], [3, 2], 'add')).toEqual([1, 2, 3]);
    expect(combineSelection([1, 2, 3], [2], 'remove')).toEqual([1, 3]);
    expect(combineSelection([1, 2, 3], [9, 4], 'replace')).toEqual([4, 9]);
  });
});
