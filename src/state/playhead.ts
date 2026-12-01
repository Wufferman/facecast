import { create } from 'zustand';

interface PlayheadState {
  time: number;
  playing: boolean;
  setTime(t: number): void;
  play(): void;
  pause(): void;
  toggle(): void;
}

/** High-frequency playback state, kept apart from the undoable document. */
export const usePlayhead = create<PlayheadState>((set, get) => ({
  time: 0,
  playing: true,
  setTime: (t) => set({ time: t }),
  play: () => set({ playing: true }),
  pause: () => set({ playing: false }),
  toggle: () => set({ playing: !get().playing }),
}));
