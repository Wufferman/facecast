import { describe, expect, it } from 'vitest';
import { rgbaToYuv, yuvSize } from '../src/export/yuv';

const px = (...c: number[][]) => new Uint8ClampedArray(c.flatMap(([r, g, b]) => [r, g, b, 255]));

describe('RGBA → YUV (BT.709, video range)', () => {
  it('maps reference colours to standard values', () => {
    const out = rgbaToYuv(px([255, 255, 255], [0, 0, 0], [255, 0, 0]), 3, 1, 'I444');
    // Y plane, then U, then V.
    expect([...out.subarray(0, 3)]).toEqual([235, 16, 63]);
    expect([...out.subarray(3, 6)]).toEqual([128, 128, 102]);
    expect([...out.subarray(6, 9)]).toEqual([128, 128, 240]);
  });

  it('averages each 2×2 block for 4:2:0 chroma and handles odd sizes', () => {
    // A 2×2 block: two red, two green → chroma of the average colour (127.5, 127.5, 0).
    const out = rgbaToYuv(px([255, 0, 0], [0, 255, 0], [255, 0, 0], [0, 255, 0]), 2, 2, 'I420');
    const avg = rgbaToYuv(px([127.5, 127.5, 0]), 1, 1, 'I444');
    expect(out.length).toBe(yuvSize(2, 2, 'I420').size);
    expect(out[4]).toBe(avg[1]);
    expect(out[5]).toBe(avg[2]);
    const odd = rgbaToYuv(px(...Array.from({ length: 15 }, () => [10, 200, 30])), 5, 3, 'I420');
    expect(odd.length).toBe(15 + 2 * 3 * 2);
  });
});

describe('export helpers', () => {
  it('reads bottom-up rows (WebGL) the same as top-down ones', () => {
    const top = px([255, 0, 0], [0, 0, 255]); // 1×2: red above blue
    const bottomUp = px([0, 0, 255], [255, 0, 0]);
    expect([...rgbaToYuv(bottomUp, 1, 2, 'I444', undefined, true)]).toEqual([...rgbaToYuv(top, 1, 2, 'I444')]);
  });

  it('converts on the main thread when workers are unavailable', async () => {
    const { EncodePool } = await import('../src/export/workers');
    const pool = new EncodePool(2);
    const rgba = new Uint8Array(px([255, 255, 255], [0, 0, 0]));
    const r = await pool.run({ op: 'yuv', rgba, width: 2, height: 1, layout: 'I444', flipY: false });
    expect([...r.out.subarray(0, 2)]).toEqual([235, 16]);
    pool.dispose();
  });
});
