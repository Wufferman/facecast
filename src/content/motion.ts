import type { Motion, MotionType } from '../types';
import { ease } from '../core/easing';
import { noise1 } from './random';

export interface MotionInfo {
  label: string;
  group: 'Entrance' | 'Exit' | 'Loop';
  /** What `amount` means and its default. */
  amount?: { label: string; default: number; min: number; max: number };
  direction?: boolean;
  hint: string;
}

export const MOTION_INFO: Record<MotionType, MotionInfo> = {
  'fade-in': { label: 'Fade in', group: 'Entrance', hint: 'Opacity 0 → 1.' },
  'slide-in': { label: 'Slide in', group: 'Entrance', direction: true, amount: { label: 'Distance (% of canvas)', default: 30, min: 0, max: 200 }, hint: 'Moves in the given direction into place.' },
  'pop-in': { label: 'Pop in', group: 'Entrance', amount: { label: 'Overshoot', default: 1.7, min: 0, max: 5 }, hint: 'Scales up from 0 with a little overshoot.' },
  'zoom-in': { label: 'Zoom in', group: 'Entrance', amount: { label: 'Start scale (%)', default: 160, min: 0, max: 500 }, hint: 'Scales from the start scale to 100% while fading in.' },
  'wipe-in': { label: 'Wipe in', group: 'Entrance', direction: true, hint: 'Reveals the layer like a wipe in the given direction.' },
  'fade-out': { label: 'Fade out', group: 'Exit', hint: 'Opacity 1 → 0, ending at the end of the clip.' },
  'slide-out': { label: 'Slide out', group: 'Exit', direction: true, amount: { label: 'Distance (% of canvas)', default: 30, min: 0, max: 200 }, hint: 'Moves away in the given direction.' },
  'shrink-out': { label: 'Shrink out', group: 'Exit', hint: 'Scales down to 0.' },
  pulse: { label: 'Pulse', group: 'Loop', amount: { label: 'Scale (%)', default: 8, min: 0, max: 100 }, hint: 'Gently grows and shrinks.' },
  breathe: { label: 'Breathe', group: 'Loop', amount: { label: 'Fade depth (%)', default: 60, min: 0, max: 100 }, hint: 'Opacity swells up and down.' },
  spin: { label: 'Spin', group: 'Loop', direction: true, hint: 'Rotates continuously (left = counter-clockwise).' },
  float: { label: 'Float', group: 'Loop', direction: true, amount: { label: 'Distance (% of canvas)', default: 3, min: 0, max: 50 }, hint: 'Drifts back and forth smoothly (up/down or left/right).' },
  bounce: { label: 'Bounce', group: 'Loop', direction: true, amount: { label: 'Height (% of canvas)', default: 6, min: 0, max: 50 }, hint: 'Hops repeatedly.' },
  shake: { label: 'Shake', group: 'Loop', amount: { label: 'Distance (% of canvas)', default: 2, min: 0, max: 20 }, hint: 'Nervous jitter (alerts, errors, vibration).' },
  wiggle: { label: 'Wiggle', group: 'Loop', amount: { label: 'Angle (°)', default: 8, min: 0, max: 90 }, hint: 'Rocks back and forth around the pivot.' },
  blink: { label: 'Blink', group: 'Loop', hint: 'On/off, half of each cycle.' },
};

export const MOTION_TYPES = Object.keys(MOTION_INFO) as MotionType[];

export interface MotionState {
  /** Offset in fractions of the canvas width / height. */
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  /** Radians, clockwise. */
  rot: number;
  alpha: number;
  /** Reveal: visible fraction 0..1 and the side it grows from. */
  reveal: number;
  revealFrom: 'left' | 'right' | 'top' | 'bottom';
  /** Pivot in fractions of the canvas. */
  px: number;
  py: number;
}

export const IDENTITY: MotionState = { tx: 0, ty: 0, sx: 1, sy: 1, rot: 0, alpha: 1, reveal: 1, revealFrom: 'left', px: 0.5, py: 0.5 };

const DIR = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as const;

function backOut(k: number, s: number) {
  const x = k - 1;
  return 1 + (s + 1) * x * x * x + s * x * x;
}

const amt = (m: Motion) => m.amount ?? MOTION_INFO[m.type]?.amount?.default ?? 0;

/**
 * Combined transform of a layer's motions at local time `t` (seconds since its clip
 * started) in a clip of length `len`.
 */
export function evaluateMotion(motions: Motion[] | undefined, t: number, len: number): MotionState {
  if (!motions?.length) return IDENTITY;
  const s: MotionState = { ...IDENTITY };
  let pivotSet = false;
  for (const m of motions) {
    const info = MOTION_INFO[m.type];
    if (!info) continue;
    if (!pivotSet && (m.x !== undefined || m.y !== undefined)) {
      s.px = (m.x ?? 50) / 100;
      s.py = (m.y ?? 50) / 100;
      pivotSet = true;
    }
    const dur = Math.max(0.01, m.duration ?? 0.5);
    const delay = Math.max(0, m.delay ?? 0);
    const dir = DIR[m.direction ?? (m.type === 'slide-out' ? 'down' : 'up')] ?? DIR.up;
    if (info.group === 'Entrance') {
      const raw = (t - delay) / dur;
      const k = raw <= 0 ? 0 : raw >= 1 ? 1 : ease(m.ease ?? 'easeOut', raw);
      switch (m.type) {
        case 'fade-in':
          s.alpha *= k;
          break;
        case 'slide-in': {
          const d = ((1 - k) * amt(m)) / 100;
          s.tx -= dir[0] * d;
          s.ty -= dir[1] * d;
          s.alpha *= raw <= 0 ? 0 : 1;
          break;
        }
        case 'pop-in': {
          const lin = Math.min(1, Math.max(0, raw));
          const sc = lin <= 0 ? 0 : lin >= 1 ? 1 : backOut(lin, amt(m));
          s.sx *= sc;
          s.sy *= sc;
          s.alpha *= Math.min(1, lin * 4);
          break;
        }
        case 'zoom-in': {
          const sc = amt(m) / 100 + (1 - amt(m) / 100) * k;
          s.sx *= sc;
          s.sy *= sc;
          s.alpha *= k;
          break;
        }
        case 'wipe-in':
          s.reveal *= k;
          // Wipe "right" grows from the left edge, "up" from the bottom, etc.
          s.revealFrom = m.direction === 'left' ? 'right' : m.direction === 'up' ? 'bottom' : m.direction === 'down' ? 'top' : 'left';
          break;
      }
    } else if (info.group === 'Exit') {
      const raw = (len - delay - t) / dur;
      const k = raw >= 1 ? 1 : raw <= 0 ? 0 : ease(m.ease ?? 'easeIn', raw);
      switch (m.type) {
        case 'fade-out':
          s.alpha *= k;
          break;
        case 'slide-out': {
          const d = ((1 - k) * amt(m)) / 100;
          s.tx += dir[0] * d;
          s.ty += dir[1] * d;
          break;
        }
        case 'shrink-out':
          s.sx *= k;
          s.sy *= k;
          break;
      }
    } else {
      if (t < delay) continue;
      const phase = (t - delay) * (m.speed ?? 1);
      const wave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
      const a = amt(m);
      switch (m.type) {
        case 'pulse': {
          const sc = 1 + (a / 100) * wave;
          s.sx *= sc;
          s.sy *= sc;
          break;
        }
        case 'breathe':
          s.alpha *= 1 - (a / 100) * wave;
          break;
        case 'spin':
          s.rot += phase * Math.PI * 2 * (m.direction === 'left' ? -1 : 1);
          break;
        case 'float': {
          const v = (a / 100) * Math.sin(phase * Math.PI * 2);
          if (m.direction === 'left' || m.direction === 'right') s.tx += v;
          else s.ty += v;
          break;
        }
        case 'bounce': {
          const v = (a / 100) * Math.abs(Math.sin(phase * Math.PI));
          s.tx += dir[0] * v;
          s.ty += dir[1] * v;
          break;
        }
        case 'shake':
          s.tx += (a / 100) * (noise1(phase * 12, 1) - 0.5) * 2;
          s.ty += (a / 100) * (noise1(phase * 12, 2) - 0.5) * 2;
          break;
        case 'wiggle':
          s.rot += ((a * Math.PI) / 180) * Math.sin(phase * Math.PI * 2);
          break;
        case 'blink':
          s.alpha *= ((phase % 1) + 1) % 1 < 0.5 ? 1 : 0;
          break;
      }
    }
  }
  return s;
}

export function isIdentity(s: MotionState): boolean {
  return s.tx === 0 && s.ty === 0 && s.sx === 1 && s.sy === 1 && s.rot === 0 && s.alpha === 1 && s.reveal === 1;
}

/** Stable short key of a motion state (for skipping unchanged frames). */
export function motionKey(s: MotionState): string {
  if (isIdentity(s)) return '';
  const r = (n: number) => Math.round(n * 2000) / 2000;
  return `${r(s.tx)},${r(s.ty)},${r(s.sx)},${r(s.sy)},${r(s.rot)},${r(s.alpha)},${r(s.reveal)}${s.revealFrom}`;
}
