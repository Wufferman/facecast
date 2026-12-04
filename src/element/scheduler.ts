/**
 * One animation loop for every <facecast-viewer> on the page.
 *
 * Each viewer used to run its own requestAnimationFrame loop. With several on screen (an
 * examples page), all of them render on the same display frame: that frame takes the sum of
 * their costs and drops, the next one is idle, and motion stutters even though each viewer on
 * its own is smooth. The scheduler spreads them out instead: per display frame it renders the
 * viewers that are due, the one that drew longest ago first, and stops at a time budget or at half of the
 * running viewers (so two 30 fps viewers take turns on a 60 Hz screen instead of piling up on
 * the same frame). A viewer the user is moving always goes first. Viewers measure their own
 * time steps, so one that waits a frame still plays at the right speed.
 */
export interface ScheduledViewer {
  /** Milliseconds this viewer has been waiting past its frame interval (negative: not due). */
  overdue(ts: number): number;
  /** True while the user moves the camera: rendered first, every frame. */
  readonly interactive: boolean;
  /** Advances and renders; returns false when nothing changed and nothing was drawn. */
  frame(ts: number): boolean;
}

/** CPU time per display frame the viewers may use together before the rest wait a frame. */
const BUDGET_MS = 10;

/** Each viewer, with the number of its last render (a page-wide count, for taking turns fairly). */
const viewers = new Map<ScheduledViewer, number>();
let raf = 0;
let renders = 0;

function loop(ts: number) {
  raf = viewers.size ? requestAnimationFrame(loop) : 0;
  const due: ScheduledViewer[] = [];
  for (const v of viewers.keys()) if (v.interactive || v.overdue(ts) >= 0) due.push(v);
  if (!due.length) return;
  // The one the user is moving first, then whoever has waited longest since it last drew.
  due.sort((a, b) => Number(b.interactive) - Number(a.interactive) || viewers.get(a)! - viewers.get(b)!);
  const maxRenders = viewers.size > 1 ? Math.ceil(viewers.size / 2) : 1;
  const start = performance.now();
  let rendered = 0;
  for (const v of due) {
    if (!v.interactive && rendered > 0 && (rendered >= maxRenders || performance.now() - start > BUDGET_MS)) break;
    if (v.frame(ts)) {
      rendered++;
      viewers.set(v, ++renders);
    }
  }
}

export function schedule(v: ScheduledViewer) {
  if (!viewers.has(v)) viewers.set(v, 0);
  if (!raf) raf = requestAnimationFrame(loop);
}

export function unschedule(v: ScheduledViewer) {
  viewers.delete(v);
  if (!viewers.size && raf) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
}
