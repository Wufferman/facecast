/**
 * Export work that runs on other CPU cores: RGBA → YUV for the video encoder, and matching
 * GIF frames to their palette. Buffers are transferred, not copied.
 */
import { applyPalette } from 'gifenc';
import { rgbaToYuv, type YuvLayout } from './yuv';

export type EncodeJob =
  | { op: 'yuv'; rgba: Uint8Array; width: number; height: number; layout: YuvLayout; flipY: boolean }
  | { op: 'palette'; rgba: Uint8ClampedArray; palette: number[][]; format: 'rgb565' | 'rgba4444' };

self.onmessage = (e: MessageEvent<{ id: number; job: EncodeJob }>) => {
  const { id, job } = e.data;
  try {
    const out =
      job.op === 'yuv'
        ? rgbaToYuv(job.rgba, job.width, job.height, job.layout, undefined, job.flipY)
        : (applyPalette(job.rgba, job.palette, job.format) as Uint8Array);
    // The input comes back too, so the next frame can reuse it.
    (self as unknown as Worker).postMessage({ id, out, back: job.rgba }, [out.buffer, job.rgba.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: (err as Error).message });
  }
};
