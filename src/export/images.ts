import { zipSync, type Zippable } from 'fflate';
import { GIFEncoder, quantize } from 'gifenc';
import { canvasToBlob, renderFrames, snapshot, type FrameJob } from './render';
import { EncodePool, workerCount } from './workers';

export async function renderStill(job: Omit<FrameJob, 'frames'>): Promise<Blob> {
  let blob: Blob | null = null;
  await renderFrames({ ...job, frames: 1 }, async (canvas) => {
    blob = await canvasToBlob(snapshot(canvas));
  });
  return blob!;
}

export async function renderPngSequence(job: FrameJob, name: string): Promise<Blob> {
  const files: Zippable = {};
  const digits = String(job.frames).length;
  // PNG compression runs off the main thread in the browser: keep several frames compressing
  // at once (one per spare core) while the next ones render.
  const inFlight = new Set<Promise<void>>();
  await renderFrames(job, async (canvas, i) => {
    const copy = snapshot(canvas);
    const p: Promise<void> = canvasToBlob(copy)
      .then(async (blob) => {
        files[`${name}_${String(i).padStart(Math.max(4, digits), '0')}.png`] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
      })
      .finally(() => inFlight.delete(p));
    inFlight.add(p);
    while (inFlight.size > workerCount()) await Promise.race(inFlight);
  });
  await Promise.all(inFlight);
  return new Blob([zipSync(files) as BlobPart], { type: 'application/zip' });
}

/** Animated GIF with a shared palette built from a few sample frames for stable colors. */
export async function renderGif(job: FrameJob): Promise<Blob> {
  const frames: Uint8ClampedArray[] = [];
  const { width, height } = job;
  await renderFrames(job, (canvas) => {
    const c = snapshot(canvas, width, height);
    frames.push(c.getContext('2d')!.getImageData(0, 0, width, height).data);
  });
  // Palette from a mosaic of up to 8 evenly spaced frames.
  const picks = Array.from({ length: Math.min(8, frames.length) }, (_, i) => frames[Math.floor((i * frames.length) / Math.min(8, frames.length))]);
  const sample = new Uint8ClampedArray(picks.reduce((s, f) => s + f.length, 0));
  let o = 0;
  for (const f of picks) {
    sample.set(f, o);
    o += f.length;
  }
  const format = job.transparent ? 'rgba4444' : 'rgb565';
  const palette = quantize(sample, 256, { format, oneBitAlpha: job.transparent });
  const transparentIndex = job.transparent ? palette.findIndex((p) => p[3] === 0) : -1;
  // Matching every pixel to the palette is the slow part: done on all spare cores at once.
  const pool = new EncodePool();
  let indexed: Uint8Array[];
  try {
    indexed = await Promise.all(frames.map((rgba) => pool.run({ op: 'palette', rgba, palette, format }).then((r) => r.out)));
  } finally {
    pool.dispose();
  }
  const gif = GIFEncoder();
  const delay = Math.round(1000 / job.fps);
  indexed.forEach((index) => {
    gif.writeFrame(index, width, height, {
      palette,
      delay,
      repeat: 0,
      ...(transparentIndex >= 0 ? { transparent: true, transparentIndex } : {}),
    });
  });
  gif.finish();
  return new Blob([gif.bytes() as BlobPart], { type: 'image/gif' });
}
