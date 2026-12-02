import { SoundtrackPlayer } from './player';
import { useDoc } from '../state/store';
import { usePlayhead } from '../state/playhead';
import { useUI } from '../state/ui';
import { getAssetUrl } from '../state/assets';
import { engine } from '../three/engine';

/** Keeps the editor's soundtrack in step with the playhead. Returns a stop function. */
export function startEditorAudio(): () => void {
  const player = new SoundtrackPlayer();
  const sync = () => {
    const a = useDoc.getState().doc.audio;
    player.setSource(a?.assetId ? getAssetUrl(a.assetId) : null);
    const ph = usePlayhead.getState();
    player.update(ph.time, ph.playing && !engine.exporting, a ?? null, useUI.getState().audioMuted);
  };
  const unsubs = [usePlayhead.subscribe(sync), useDoc.subscribe(sync), useUI.subscribe((s, p) => s.audioMuted !== p.audioMuted && sync())];
  // Browsers only allow sound after a user gesture: try again on the first one.
  const onGesture = () => {
    player.retryNow();
    sync();
  };
  window.addEventListener('pointerdown', onGesture, true);
  window.addEventListener('keydown', onGesture, true);
  sync();
  return () => {
    unsubs.forEach((u) => u());
    window.removeEventListener('pointerdown', onGesture, true);
    window.removeEventListener('keydown', onGesture, true);
    player.dispose();
  };
}
