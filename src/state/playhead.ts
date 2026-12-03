import { create } from 'zustand';

interface PlayheadState {
  time: number;
  playing: boolean;
  /** Active scene id: playback stays inside that scene. Null plays the whole timeline. */
  scene: string | null;
  /** Bumped each time a scene is activated (playScene): the viewport blends into it. */
  cue: number;
  setTime(t: number): void;
  play(): void;
  pause(): void;
  toggle(): void;
  /** Jumps to a scene's start and plays it (null = whole timeline). */
  playScene(id: string | null, start?: number): void;
}

/** High-frequency playback state, kept apart from the undoable document. */
export const usePlayhead = create<PlayheadState>((set, get) => ({
  time: 0,
  playing: true,
  scene: null,
  cue: 0,
  setTime: (t) => set({ time: t }),
  play: () => set({ playing: true }),
  pause: () => set({ playing: false }),
  toggle: () => set({ playing: !get().playing }),
  playScene: (id, start) => set({ scene: id, playing: true, cue: get().cue + 1, ...(start !== undefined ? { time: start } : {}) }),
}));
