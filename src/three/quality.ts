import { create } from 'zustand';
import { PROFILES, detectLowEnd, type QualityMode, type QualityProfile } from './qualityProfiles';

export { PROFILES, detectLowEnd };
export type { QualityMode, QualityProfile };

const KEY = 'facecast.quality';

function readMode(): QualityMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'high' || v === 'low' || v === 'auto') return v;
  } catch {
    // Storage can be unavailable (private mode).
  }
  return 'auto';
}

export function resolveProfile(mode: QualityMode): QualityProfile {
  if (mode === 'auto') return detectLowEnd() ? PROFILES.low : PROFILES.high;
  return PROFILES[mode];
}

interface QualityState {
  mode: QualityMode;
  profile: QualityProfile;
  setMode(m: QualityMode): void;
}

export const useQuality = create<QualityState>((set) => ({
  mode: readMode(),
  profile: resolveProfile(readMode()),
  setMode: (mode) => {
    try {
      localStorage.setItem(KEY, mode);
    } catch {
      // ignore
    }
    set({ mode, profile: resolveProfile(mode) });
  },
}));
