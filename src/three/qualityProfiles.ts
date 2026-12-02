/**
 * Preview quality. Only affects the live editor; offline exports always render
 * at full quality at their own resolution.
 */
export type QualityMode = 'auto' | 'high' | 'balanced' | 'low';

export interface QualityProfile {
  /** Max device-pixel ratio for the viewport. */
  maxDpr: number;
  /** Pixel ratio while the camera is being dragged. */
  interactionDpr: number;
  msaa: number;
  /** Bloom render scale relative to the viewport. */
  bloomScale: number;
  shadowMapSize: number;
  /** Longest side of live Surface textures. */
  surfaceRes: number;
  /** Live Surface textures are redrawn at most this often while playing. */
  surfaceFps: number;
}

export const PROFILES: Record<'high' | 'balanced' | 'low', QualityProfile> = {
  high: { maxDpr: 2, interactionDpr: 1.25, msaa: 4, bloomScale: 1, shadowMapSize: 2048, surfaceRes: 2048, surfaceFps: 60 },
  // Desktop default: visually close to High at roughly half the pixels and texture traffic.
  balanced: { maxDpr: 1.5, interactionDpr: 1, msaa: 2, bloomScale: 0.5, shadowMapSize: 1024, surfaceRes: 1024, surfaceFps: 30 },
  low: { maxDpr: 1.25, interactionDpr: 0.85, msaa: 0, bloomScale: 0.5, shadowMapSize: 1024, surfaceRes: 512, surfaceFps: 30 },
};

/** Phones, tablets and low-core machines get the low profile in auto mode. */
export function detectLowEnd(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const small = Math.min(window.screen?.width ?? 1920, window.screen?.height ?? 1080) < 700;
  const cores = navigator.hardwareConcurrency ?? 8;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return coarse || small || cores <= 4 || memory <= 4;
}


/** Profile used by "Auto": Low on phones and low-power machines, Balanced elsewhere. */
export function autoProfile(): QualityProfile {
  return detectLowEnd() ? PROFILES.low : PROFILES.balanced;
}
