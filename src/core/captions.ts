/**
 * Subtitles for sound-off viewing: cues on the project's timeline, burned into renders as a
 * screen overlay drawn above everything, and written out as SRT or WebVTT (also for an edit
 * list, with the cues moved to where its pieces land).
 */
import type { Captions, Cue, Doc, Surface } from '../types';
import type { EditPiece } from './edits';
import { DEFAULT_UV } from './uv';
import { DEFAULT_MATERIAL } from './docDefaults';

/** Reads SRT or WebVTT text: cue times and text; numbering, styling and notes are dropped. */
export function parseCaptions(src: string): Cue[] {
  const time = (s: string) => {
    const m = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(s.trim());
    if (!m) return NaN;
    return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
  };
  const cues: Cue[] = [];
  for (const block of src.replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [a, b] = lines[at].split('-->');
    const start = time(a);
    const end = time(b.trim().split(/\s+/)[0]);
    // Tags (<i>, <b>, {\an8}, <v Speaker>) are formatting: the words remain.
    const text = lines
      .slice(at + 1)
      .join('\n')
      .replace(/<[^>]*>|\{\\[^}]*\}/g, '')
      .trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
  }
  return cues.sort((x, y) => x.start - y.start);
}

const stamp = (t: number, sep: ',' | '.') => {
  const ms = Math.max(0, Math.round(t * 1000));
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${sep}${p(ms % 1000, 3)}`;
};

export function toSrt(cues: Cue[]): string {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function toVtt(cues: Cue[]): string {
  return `WEBVTT\n\n${cues.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${c.text}\n`).join('\n')}`;
}

/** The cues as they fall in an edit: each piece's part of them, moved to where the piece plays. */
export function cuesForEdit(cues: Cue[], pieces: EditPiece[]): Cue[] {
  const out: Cue[] = [];
  let at = 0;
  for (const p of pieces) {
    for (const c of cues) {
      const start = Math.max(c.start, p.start);
      const end = Math.min(c.end, p.end);
      // Slivers a cut leaves behind are not worth showing.
      if (end - start >= 0.25) out.push({ start: at + start - p.start, end: at + end - p.start, text: c.text });
    }
    at += p.end - p.start;
  }
  // The same cue running across a cut stays one cue.
  return out.reduce<Cue[]>((acc, c) => {
    const last = acc[acc.length - 1];
    if (last && last.text === c.text && Math.abs(last.end - c.start) < 1e-3) last.end = c.end;
    else acc.push({ ...c });
    return acc;
  }, []);
}

export const CAPTIONS_SURFACE = '__captions';

const memo = new WeakMap<Captions, Surface>();

/** Burned-in captions as a screen Surface drawn above all others (one layer per cue). */
export function captionSurface(doc: Doc): Surface | null {
  const c = doc.captions;
  if (!c?.burnIn || !c.cues.length) return null;
  const hit = memo.get(c);
  if (hit) return hit;
  const st = c.style ?? {};
  const top = st.position === 'top';
  const surface: Surface = {
    id: CAPTIONS_SURFACE,
    name: 'Captions',
    visible: true,
    screen: true,
    parts: [],
    uv: { ...DEFAULT_UV },
    material: { ...DEFAULT_MATERIAL },
    resolution: 1024,
    tracks: {},
    layers: c.cues.map((cue, i) => ({
      id: `${CAPTIONS_SURFACE}-${i}`,
      name: `Caption ${i + 1}`,
      kind: 'subtitle',
      visible: true,
      opacity: 1,
      blend: 'normal',
      fit: 'fill',
      params: {
        text: cue.text,
        y: top ? 6 : 94,
        anchor: top ? 'top' : 'bottom',
        size: st.size ?? 4.5,
        color: st.color ?? '#ffffff',
        background: st.background ?? '#000000',
        backgroundOpacity: st.background === null ? 0 : (st.backgroundOpacity ?? 0.6),
      },
      tracks: {},
      span: { start: cue.start, end: cue.end, fadeIn: 0, fadeOut: 0 },
      motion: [],
    })),
  };
  memo.set(c, surface);
  return surface;
}

/** The cue showing at time t, if any. */
export const cueAt = (doc: Doc, t: number) => doc.captions?.cues.find((c) => t >= c.start && t < c.end) ?? null;
