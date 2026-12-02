import { create } from 'zustand';
import { PROFILES, autoProfile, detectLowEnd, type QualityMode, type QualityProfile } from './qualityProfiles';

export { PROFILES, autoProfile, detectLowEnd };
export type { QualityMode, QualityProfile };

const KEY = 'facecast.quality';
const VIEW_KEY = 'facecast.view';

/**
 * Edit: fast working view. Frames are drawn straight to the screen without the
 * post-processing chain (no bloom glow, no MSAA), with lighter shadows and Surface
 * textures. Preview: everything, exactly as exports look.
 */
export type ViewMode = 'edit' | 'preview';

function readView(): ViewMode {
  try {
    if (localStorage.getItem(VIEW_KEY) === 'preview') return 'preview';
  } catch {
    // Storage can be unavailable (private mode).
  }
  return 'edit';
}

/** Lighter textures and shadows for the Edit view. */
function editProfile(p: QualityProfile): QualityProfile {
  return { ...p, shadowMapSize: Math.min(p.shadowMapSize, 1024), surfaceRes: Math.min(p.surfaceRes, 1024), surfaceFps: Math.min(p.surfaceFps, 30) };
}

function effective(mode: QualityMode, view: ViewMode) {
  const base = resolveProfile(mode);
  return view === 'edit' ? editProfile(base) : base;
}

function readMode(): QualityMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'high' || v === 'balanced' || v === 'low' || v === 'auto') return v;
  } catch {
    // Storage can be unavailable (private mode).
  }
  return 'auto';
}

export function resolveProfile(mode: QualityMode): QualityProfile {
  if (mode === 'auto') return autoProfile();
  return PROFILES[mode];
}

interface QualityState {
  mode: QualityMode;
  view: ViewMode;
  profile: QualityProfile;
  setMode(m: QualityMode): void;
  setView(v: ViewMode): void;
}

export const useQuality = create<QualityState>((set, get) => ({
  mode: readMode(),
  view: readView(),
  profile: effective(readMode(), readView()),
  setMode: (mode) => {
    try {
      localStorage.setItem(KEY, mode);
    } catch {
      // ignore
    }
    set({ mode, profile: effective(mode, get().view) });
  },
  setView: (view) => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // ignore
    }
    set({ view, profile: effective(get().mode, view) });
  },
}));
