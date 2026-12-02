/**
 * Plays the soundtrack in step with a timeline clock. Shared by the editor, the HTML
 * viewer and <facecast-viewer>; uses a plain <audio> element (streams, no decoding up
 * front, nothing loaded until a source is set).
 */
export interface TrackTiming {
  offset: number;
  duration: number;
  volume: number;
}

/** Larger differences between the audio and the timeline are corrected by seeking. */
const MAX_DRIFT = 0.2;

export class SoundtrackPlayer {
  readonly el: HTMLAudioElement;
  private src = '';
  private lastTry = 0;
  /** True once the browser refused to start playback (no user gesture yet). */
  blocked = false;

  constructor() {
    this.el = new Audio();
    this.el.preload = 'auto';
  }

  setSource(url: string | null | undefined) {
    const next = url ?? '';
    if (next === this.src) return;
    this.src = next;
    if (next) this.el.src = next;
    else {
      this.el.pause();
      this.el.removeAttribute('src');
      this.el.load();
    }
  }

  /** Call whenever the timeline time or play state changes (cheap; fine every frame). */
  update(t: number, playing: boolean, track: TrackTiming | null, muted = false) {
    const el = this.el;
    if (!this.src || !track) {
      if (!el.paused) el.pause();
      return;
    }
    el.volume = Math.min(1, Math.max(0, track.volume));
    el.muted = muted;
    const at = t - track.offset;
    const inside = at >= 0 && at < track.duration;
    if (!playing || !inside || muted) {
      if (!el.paused) el.pause();
      return;
    }
    if (el.paused) {
      // Retry at most once a second while the browser blocks autoplay.
      const now = performance.now();
      if (now - this.lastTry < 1000) return;
      this.lastTry = now;
      el.currentTime = at;
      el.play().then(
        () => (this.blocked = false),
        () => (this.blocked = true),
      );
    } else if (Math.abs(el.currentTime - at) > MAX_DRIFT) {
      el.currentTime = at;
    }
  }

  /** Lets the next update() try to start playback right away (e.g. after a click). */
  retryNow() {
    this.lastTry = 0;
  }

  dispose() {
    this.setSource(null);
  }
}

/** Where a viewer gets the soundtrack from, or null when it has no playable audio. */
export function soundtrackSource(audio: { assetId: string | null; delivery: string; url: string } | null | undefined, assetUrl: (id: string) => string | undefined): string | null {
  if (!audio || audio.delivery === 'none') return null;
  if (audio.assetId) return assetUrl(audio.assetId) ?? null;
  if (audio.delivery === 'link' && audio.url) return audio.url;
  return null;
}
