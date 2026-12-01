import type { Keyframe } from '../types';
import { usePlayhead } from '../state/playhead';
import { keyAt } from '../state/store';
import { useDoc } from '../state/store';

/** ◆ toggle next to an animatable property: adds a key at the playhead or removes the one there. */
export function KeyButton({ keys, onAdd, onRemove }: { keys: Keyframe[] | undefined; onAdd: (t: number) => void; onRemove: (id: string) => void }) {
  const fps = useDoc((s) => s.doc.timeline.fps);
  // Subscribe to "is there a key under the playhead" only, not to every time tick.
  const hereId = usePlayhead((s) => keyAt(keys, s.time, fps)?.id);
  const here = keys?.find((k) => k.id === hereId);
  const animated = !!keys?.length;
  return (
    <button
      className={`key-btn ${here ? 'here' : animated ? 'animated' : ''}`}
      title={here ? 'Remove keyframe at playhead' : 'Add keyframe at playhead'}
      onClick={() => (here ? onRemove(here.id) : onAdd(usePlayhead.getState().time))}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2l10 10-10 10L2 12z" fill={here ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.5" />
      </svg>
    </button>
  );
}
