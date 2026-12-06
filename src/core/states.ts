/**
 * Screen states: reusable screens (boot, ready, measure, result) designed once as a state
 * Surface and played on any Surface over time, with transitions (fade, slide, push).
 *
 * A play is expanded into real layers on the playing Surface: copies of the state's layers,
 * shifted to the play's start, clipped where the next state has taken over and given the
 * transition as motion presets. Everything that draws or measures layers (editor, viewer,
 * HTML player, inspect) then works unchanged. The copies are marked `fromState` and rebuilt
 * whenever the document changes, so editing the state updates every Surface that plays it.
 */
import type { Doc, Layer, Motion, StatePlay, Surface } from '../types';

/** The layers a Surface's plays produce, bottom first. */
function playLayers(doc: Doc, surface: Surface): Layer[] {
  const plays = [...(surface.plays ?? [])].sort((a, b) => a.at - b.at);
  const out: Layer[] = [];
  const duration = doc.timeline.duration;
  plays.forEach((play, i) => {
    const st = doc.surfaces.find((s) => s.id === play.state && s.state);
    if (!st) return;
    const next: StatePlay | undefined = plays[i + 1];
    const inTr = play.transition && play.transition.type !== 'cut' && play.transition.duration > 0 ? play.transition : null;
    const outTr = next?.transition && next.transition.type !== 'cut' && next.transition.duration > 0 ? next.transition : null;
    const start = play.at;
    // The old state stays while the next one comes in, then goes.
    const end = next ? next.at + (outTr?.duration ?? 0) : Math.max(duration, start + 0.05);
    for (const l of st.layers) {
      if (l.fromState) continue;
      const s0 = start + (l.span?.start ?? 0);
      const s1 = Math.min(end, l.span ? start + l.span.end : end);
      if (s1 - s0 < 1e-3) continue;
      const motion: Motion[] = [...(l.motion ?? [])];
      const ease = 'easeInOut' as const;
      // Transitions only touch layers that are there when the state starts / ends.
      if (inTr && s0 - start < 1e-3) {
        const dir = inTr.direction ?? 'left';
        if (inTr.type === 'fade') motion.push({ type: 'fade-in', duration: inTr.duration, ease });
        else motion.push({ type: 'slide-in', duration: inTr.duration, direction: dir, amount: 100, ease });
      }
      if (outTr && end - s1 < 1e-3) {
        const dir = outTr.direction ?? 'left';
        if (outTr.type === 'fade') motion.push({ type: 'fade-out', duration: outTr.duration, ease });
        else if (outTr.type === 'push') motion.push({ type: 'slide-out', duration: outTr.duration, direction: dir, amount: 100, ease });
      }
      const tracks: Layer['tracks'] = {};
      for (const [k, keys] of Object.entries(l.tracks)) tracks[k] = keys.map((kf) => ({ ...kf, t: kf.t + start }));
      out.push({
        ...structuredClone(l),
        id: `${surface.id}~${i}~${l.id}`,
        tracks,
        span: { start: s0, end: s1, fadeIn: l.span?.fadeIn ?? 0, fadeOut: l.span && s1 === start + l.span.end ? l.span.fadeOut : 0 },
        motion,
        fromState: st.id,
      });
    }
  });
  return out;
}

/** What the generated layers depend on: plays, the states they use and the timeline length. */
function stateKey(doc: Doc, s: Surface): string {
  if (!s.plays?.length) return '';
  const used = new Set(s.plays.map((p) => p.state));
  return JSON.stringify([s.plays, doc.timeline.duration, doc.surfaces.filter((x) => used.has(x.id)).map((x) => [x.id, x.layers.filter((l) => !l.fromState)])]);
}

/** Surface id → the key its generated layers were built from (immer drafts change identity). */
const built = new Map<string, string>();

/**
 * Rebuilds the layers that plays generate, on every Surface (works on a plain object or an
 * immer draft). Cheap when nothing changed.
 */
export function expandStates(doc: Doc) {
  // States that no longer exist stop playing.
  for (const s of doc.surfaces) {
    const own = s.layers.filter((l) => !l.fromState);
    const has = own.length !== s.layers.length;
    if (!s.plays?.length && !has) continue;
    if (s.plays?.length) s.plays = s.plays.filter((p) => doc.surfaces.some((x) => x.id === p.state && x.state));
    if (!s.plays?.length) {
      delete s.plays;
      if (has) s.layers = own;
      continue;
    }
    const key = stateKey(doc, s);
    // Up to date, and still all below the Surface's own layers.
    const generated = s.layers.length - own.length;
    if (has && built.get(s.id) === key && s.layers.slice(0, generated).every((l) => l.fromState)) continue;
    s.layers = [...playLayers(doc, s), ...own];
    built.set(s.id, key);
  }
}

/** Which state shows on a Surface at time t (the latest play that has started). */
export function stateAt(doc: Doc, surface: Surface, t: number): Surface | null {
  const play = [...(surface.plays ?? [])].sort((a, b) => a.at - b.at).filter((p) => p.at <= t + 1e-6).pop();
  return play ? (doc.surfaces.find((s) => s.id === play.state) ?? null) : null;
}

export const ownLayers = (s: Surface) => s.layers.filter((l) => !l.fromState);
