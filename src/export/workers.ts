/**
 * A small pool of export workers (encode.worker.ts), one per spare CPU core (up to 4), so
 * frames are converted and encoded in parallel while the next ones render. Falls back to the
 * main thread where workers are unavailable.
 */
import type { EncodeJob } from './encode.worker';

export interface EncodeResult {
  out: Uint8Array;
  /** The input buffer, handed back for reuse. */
  back: Uint8Array | Uint8ClampedArray;
}
type Pending = { resolve: (v: EncodeResult) => void; reject: (e: Error) => void };

export function workerCount() {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(4, cores - 1));
}

export class EncodePool {
  private workers: Worker[] = [];
  private busy: number[] = [];
  private pending = new Map<number, Pending & { worker: number }>();
  private nextId = 1;

  constructor(size = workerCount()) {
    try {
      for (let i = 0; i < size; i++) {
        const w = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (e: MessageEvent<{ id: number; out?: Uint8Array; back?: Uint8Array; error?: string }>) => {
          const p = this.pending.get(e.data.id);
          if (!p) return;
          this.pending.delete(e.data.id);
          this.busy[p.worker]--;
          if (e.data.out && e.data.back) p.resolve({ out: e.data.out, back: e.data.back });
          else p.reject(new Error(e.data.error ?? 'Export worker failed'));
        };
        w.onerror = (e) => {
          // A worker that can't start (blocked, unsupported): fail its jobs, stop using it.
          e.preventDefault();
          this.busy[i] = Infinity;
          for (const [id, p] of this.pending) {
            if (p.worker !== i) continue;
            this.pending.delete(id);
            p.reject(new Error('Export worker failed'));
          }
        };
        this.workers.push(w);
        this.busy.push(0);
      }
    } catch {
      this.dispose();
    }
  }

  get size() {
    return this.workers.length;
  }

  /** Runs a job on the least busy worker; the input buffer is handed over (transferred). */
  run(job: EncodeJob): Promise<EncodeResult> {
    let best = -1;
    for (let i = 0; i < this.workers.length; i++) if (this.busy[i] !== Infinity && (best < 0 || this.busy[i] < this.busy[best])) best = i;
    if (best < 0) return runHere(job);
    const id = this.nextId++;
    this.busy[best]++;
    return new Promise<EncodeResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, worker: best });
      this.workers[best].postMessage({ id, job }, [job.rgba.buffer as ArrayBuffer]);
    }).catch(() => runHereAfterTransfer(job));
  }

  dispose() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.busy = [];
    for (const p of this.pending.values()) p.reject(new Error('Export cancelled'));
    this.pending.clear();
  }
}

async function runHere(job: EncodeJob): Promise<EncodeResult> {
  if (job.op === 'yuv') {
    const { rgbaToYuv } = await import('./yuv');
    return { out: rgbaToYuv(job.rgba, job.width, job.height, job.layout, undefined, job.flipY), back: job.rgba };
  }
  const { applyPalette } = await import('gifenc');
  return { out: applyPalette(job.rgba, job.palette, job.format) as Uint8Array, back: job.rgba };
}

/** The buffer went to a worker that then failed: it is detached, so the frame is lost. */
function runHereAfterTransfer(job: EncodeJob): Promise<EncodeResult> {
  if (job.rgba.byteLength === 0) return Promise.reject(new Error('An export worker stopped; please try the export again.'));
  return runHere(job);
}
