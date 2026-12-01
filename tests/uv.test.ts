import { describe, expect, it } from 'vitest';
import { canvasSize, cylinderAxis, DEFAULT_UV, projectUV } from '../src/core/uv';
import { symmetricEigen3 } from '../src/core/linalg';
import type { UVSettings } from '../src/types';

/** A 2x1 rectangle in the XY plane facing +Z (two triangles). */
const rect = new Float32Array([0, 0, 0, 2, 0, 0, 2, 1, 0, 0, 0, 0, 2, 1, 0, 0, 1, 0]);

function uvAt(uvs: Float32Array, vertex: number): [number, number] {
  return [uvs[vertex * 2], uvs[vertex * 2 + 1]];
}

describe('symmetricEigen3', () => {
  it('finds eigenvalues of a diagonal matrix in ascending order', () => {
    const { values, vectors } = symmetricEigen3([3, 0, 0, 0, 1, 0, 0, 0, 2]);
    expect(values[0]).toBeCloseTo(1);
    expect(values[2]).toBeCloseTo(3);
    expect(Math.abs(vectors[0][1])).toBeCloseTo(1);
  });
  it('handles off-diagonal terms', () => {
    const { values } = symmetricEigen3([2, 1, 0, 1, 2, 0, 0, 0, 5]);
    expect(values[0]).toBeCloseTo(1);
    expect(values[1]).toBeCloseTo(3);
    expect(values[2]).toBeCloseTo(5);
  });
});

describe('planar projection', () => {
  it('maps a front-facing rectangle to the unit square, upright', () => {
    const { uvs, aspect } = projectUV(rect, DEFAULT_UV);
    expect(aspect).toBeCloseTo(2);
    expect(uvAt(uvs, 0)).toEqual([0, 0]);
    expect(uvAt(uvs, 1)[0]).toBeCloseTo(1);
    expect(uvAt(uvs, 2)[1]).toBeCloseTo(1);
  });

  it('rotates by 90° and swaps the aspect', () => {
    const { aspect } = projectUV(rect, { ...DEFAULT_UV, rotation: 90 });
    expect(aspect).toBeCloseTo(0.5);
  });

  it('flips and scales around the centre', () => {
    const flipped = projectUV(rect, { ...DEFAULT_UV, flipU: true }).uvs;
    expect(uvAt(flipped, 0)[0]).toBeCloseTo(1);
    const scaled = projectUV(rect, { ...DEFAULT_UV, scale: 2 }).uvs;
    expect(uvAt(scaled, 0)[0]).toBeCloseTo(0.25);
    expect(uvAt(scaled, 1)[0]).toBeCloseTo(0.75);
    const offset = projectUV(rect, { ...DEFAULT_UV, offset: [0.1, 0] }).uvs;
    expect(uvAt(offset, 0)[0]).toBeCloseTo(-0.1);
  });

  it('keeps a face-up panel readable from the front', () => {
    // 1x1 square in XZ facing +Y.
    const up = new Float32Array([0, 0, 1, 1, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
    const { uvs } = projectUV(up, DEFAULT_UV);
    // The near edge (z = 1) is the bottom of the image, x grows to the right.
    expect(uvAt(uvs, 0)).toEqual([0, 0]);
    expect(uvAt(uvs, 1)[0]).toBeCloseTo(1);
    expect(uvAt(uvs, 2)[1]).toBeCloseTo(1);
  });
});

describe('box projection', () => {
  it('produces values in 0..1 and aspect 1', () => {
    const { uvs, aspect } = projectUV(rect, { ...DEFAULT_UV, projection: 'box' });
    expect(aspect).toBe(1);
    for (const v of uvs) {
      expect(v).toBeGreaterThanOrEqual(-1e-6);
      expect(v).toBeLessThanOrEqual(1 + 1e-6);
    }
  });
});

describe('cylindrical projection', () => {
  function cylinder(arcDeg: number, n = 24, r = 1, h = 2): Float32Array {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const a0 = ((-arcDeg / 2 + (i / n) * arcDeg) * Math.PI) / 180;
      const a1 = ((-arcDeg / 2 + ((i + 1) / n) * arcDeg) * Math.PI) / 180;
      const p = (a: number, y: number) => [r * Math.sin(a), y, r * Math.cos(a)];
      out.push(...p(a0, 0), ...p(a1, 0), ...p(a1, h), ...p(a0, 0), ...p(a1, h), ...p(a0, h));
    }
    return new Float32Array(out);
  }

  it('detects the cylinder axis automatically', () => {
    const axis = cylinderAxis(cylinder(180), 'auto');
    expect(axis[1]).toBeCloseTo(1, 3);
  });

  it('unrolls a half cylinder with the right aspect and left-to-right order', () => {
    const settings: UVSettings = { ...DEFAULT_UV, projection: 'cylindrical' };
    const { uvs, aspect } = projectUV(cylinder(180), settings);
    // arc length π·r over height 2
    expect(aspect).toBeCloseTo(Math.PI / 2, 1);
    // First vertex is at the far left (angle -90°, x = -1) → u = 0.
    expect(uvAt(uvs, 0)[0]).toBeCloseTo(0, 2);
    expect(uvAt(uvs, 2)[1]).toBeCloseTo(1, 4);
  });
});

describe('canvasSize', () => {
  it('keeps the longest side at the resolution', () => {
    expect(canvasSize(2, 1024)).toEqual({ width: 1024, height: 512 });
    expect(canvasSize(0.5, 1024)).toEqual({ width: 512, height: 1024 });
  });
});
