/**
 * Edit lists: cut-downs of one project (a 30 s, 15 s and 6 s version) as running orders of
 * scenes and timeline ranges. Nothing is copied: a render plays the pieces back to back.
 */
import type { Doc, EditList } from '../types';

export interface EditPiece {
  /** The scene's name, or the range as text. */
  label: string;
  /** Where the piece lies on the timeline (seconds). */
  start: number;
  end: number;
}

/** The pieces of an edit list on the project's timeline; cuts that point at nothing are skipped. */
export function editPieces(doc: Doc, e: EditList): EditPiece[] {
  const out: EditPiece[] = [];
  const dur = doc.timeline.duration;
  const clamp = (v: number) => Math.min(dur, Math.max(0, v));
  for (const c of e.cuts) {
    if (c.scene) {
      const sc = doc.scenes.find((s) => s.id === c.scene);
      if (!sc) continue;
      const start = clamp(sc.start + Math.max(0, c.from ?? 0));
      const end = clamp(Math.min(sc.end, c.to !== undefined ? sc.start + c.to : sc.end));
      if (end - start > 1e-3) out.push({ label: sc.name, start, end });
    } else if (c.start !== undefined && c.end !== undefined) {
      const start = clamp(c.start);
      const end = clamp(c.end);
      if (end - start > 1e-3) out.push({ label: `${start.toFixed(2)}–${end.toFixed(2)} s`, start, end });
    }
  }
  return out;
}

export const editLength = (pieces: EditPiece[]) => pieces.reduce((a, p) => a + p.end - p.start, 0);

/**
 * Frame times for rendering the pieces back to back at fps, and where each piece starts in
 * the output (for audio and labels).
 */
export function editFrames(pieces: EditPiece[], fps: number) {
  const times: number[] = [];
  const segments: { start: number; frames: number }[] = [];
  for (const p of pieces) {
    const frames = Math.max(1, Math.round((p.end - p.start) * fps));
    segments.push({ start: p.start, frames });
    for (let i = 0; i < frames; i++) times.push(p.start + i / fps);
  }
  return { times, segments };
}

/** A time in the edit (seconds from its start) on the project's timeline, with its piece. */
export function editToTimeline(pieces: EditPiece[], t: number): { t: number; piece: number } {
  let at = Math.max(0, t);
  for (let i = 0; i < pieces.length; i++) {
    const len = pieces[i].end - pieces[i].start;
    if (at < len || i === pieces.length - 1) return { t: pieces[i].start + Math.min(at, len), piece: i };
    at -= len;
  }
  return { t: 0, piece: -1 };
}

export const findEdit = (doc: Doc, name: string) => (doc.edits ?? []).find((e) => e.name.toLowerCase() === name.toLowerCase());
