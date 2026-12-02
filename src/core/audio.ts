/**
 * Soundtrack analysis: a small loudness envelope (overall level plus a log-spaced
 * spectrum) computed once from the decoded audio and stored in the project. Everything
 * audio-reactive reads this envelope, so it is deterministic for exports and needs no
 * Web Audio (nor the audio file itself) in viewers.
 */
import type { AudioBand, AudioEnvelope, AudioLink, Doc } from '../types';

export const AUDIO_RATE = 25;
export const AUDIO_BANDS = 10;
const FFT_SIZE = 2048;
const F_MIN = 40;
const F_MAX = 16000;

export const AUDIO_BAND_LABELS: Record<AudioBand, string> = { level: 'Loudness', bass: 'Bass', mid: 'Mids', treble: 'Treble' };
/** Spectrum bands that make up each named band. */
const BAND_RANGES: Record<Exclude<AudioBand, 'level'>, [number, number]> = { bass: [0, 2], mid: [3, 6], treble: [7, 9] };

// ---------------------------------------------------------------- encoding

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- analysis

/** In-place iterative radix-2 FFT. */
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Mixes channels down to mono. */
export function toMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const c of channels) for (let i = 0; i < out.length; i++) out[i] += c[i] / channels.length;
  return out;
}

/**
 * Analyses mono PCM into an envelope. Values are normalised so the loudest moment of each
 * band reads ~1 (with a floor, so near-silent tracks don't get boosted into noise).
 * Yields to the event loop now and then so long tracks don't freeze the page.
 */
export async function analyseAudio(pcm: Float32Array, sampleRate: number, yieldEvery = 400): Promise<AudioEnvelope> {
  const frames = Math.max(1, Math.ceil((pcm.length / sampleRate) * AUDIO_RATE));
  const level = new Float32Array(frames);
  const spec = new Float32Array(frames * AUDIO_BANDS);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const hann = new Float32Array(FFT_SIZE).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  // FFT bin ranges per log-spaced band.
  const binHz = sampleRate / FFT_SIZE;
  const edges = Array.from({ length: AUDIO_BANDS + 1 }, (_, b) => F_MIN * Math.pow(F_MAX / F_MIN, b / AUDIO_BANDS));
  const bins = edges.slice(0, -1).map((lo, b) => [Math.max(1, Math.floor(lo / binHz)), Math.max(Math.floor(lo / binHz) + 1, Math.min(FFT_SIZE / 2, Math.ceil(edges[b + 1] / binHz)))]);
  for (let f = 0; f < frames; f++) {
    const center = Math.round((f / AUDIO_RATE) * sampleRate);
    const start = center - FFT_SIZE / 2;
    let sum = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = pcm[start + i] ?? 0;
      sum += s * s;
      re[i] = s * hann[i];
      im[i] = 0;
    }
    level[f] = Math.sqrt(sum / FFT_SIZE);
    fft(re, im);
    for (let b = 0; b < AUDIO_BANDS; b++) {
      let e = 0;
      const [lo, hi] = bins[b];
      for (let k = lo; k < hi; k++) e += re[k] * re[k] + im[k] * im[k];
      spec[f * AUDIO_BANDS + b] = Math.sqrt(e / (hi - lo));
    }
    if (yieldEvery && f % yieldEvery === yieldEvery - 1) await new Promise((r) => setTimeout(r, 0));
  }
  const quantise = (src: Float32Array, stride: number) => {
    const out = new Uint8Array(src.length);
    for (let c = 0; c < stride; c++) {
      let max = 0;
      for (let i = c; i < src.length; i += stride) max = Math.max(max, src[i]);
      const norm = Math.max(max, stride === 1 ? 0.02 : 1e-3);
      // Perceptual-ish curve so quiet passages still move.
      for (let i = c; i < src.length; i += stride) out[i] = Math.round(255 * Math.pow(Math.min(1, src[i] / norm), 0.7));
    }
    return out;
  };
  return { rate: AUDIO_RATE, level: bytesToBase64(quantise(level, 1)), spectrum: bytesToBase64(quantise(spec, AUDIO_BANDS)), bands: AUDIO_BANDS };
}

// ---------------------------------------------------------------- lookup

/** Decoded envelope with fast lookups by timeline time. */
export class AudioReader {
  private level: Uint8Array;
  private spectrum: Uint8Array;
  readonly bands: number;
  readonly rate: number;
  private out: Float32Array;

  constructor(env: AudioEnvelope, private offset = 0) {
    this.level = base64ToBytes(env.level);
    this.spectrum = base64ToBytes(env.spectrum);
    this.bands = env.bands;
    this.rate = env.rate;
    this.out = new Float32Array(env.bands);
  }

  private sample(arr: Uint8Array, stride: number, channel: number, t: number): number {
    const frames = arr.length / stride;
    const x = (t - this.offset) * this.rate;
    if (x < 0 || x > frames - 1 || !frames) return 0;
    const i = Math.floor(x);
    const f = x - i;
    const a = arr[i * stride + channel];
    const b = arr[Math.min(frames - 1, i + 1) * stride + channel];
    return (a + (b - a) * f) / 255;
  }

  /** Loudness of a named band at timeline time t, 0–1. */
  value(band: AudioBand, t: number): number {
    if (band === 'level') return this.sample(this.level, 1, 0, t);
    const [lo, hi] = BAND_RANGES[band];
    let v = 0;
    for (let b = lo; b <= hi; b++) v = Math.max(v, this.sample(this.spectrum, this.bands, b, t));
    return v;
  }

  /** All spectrum bands at t (reused array). */
  spectrumAt(t: number): Float32Array {
    for (let b = 0; b < this.bands; b++) this.out[b] = this.sample(this.spectrum, this.bands, b, t);
    return this.out;
  }

  /** A key for "what the audio looks like at t", for redraw skipping. */
  key(t: number): number {
    return Math.round((t - this.offset) * this.rate * 4);
  }
}

/** Reader for a document's soundtrack, cached per envelope + offset. */
const readers = new WeakMap<AudioEnvelope, Map<number, AudioReader>>();
export function audioReader(doc: Pick<Doc, 'audio'>): AudioReader | null {
  const a = doc.audio;
  if (!a?.envelope) return null;
  let byOffset = readers.get(a.envelope);
  if (!byOffset) readers.set(a.envelope, (byOffset = new Map()));
  let r = byOffset.get(a.offset);
  if (!r) byOffset.set(a.offset, (r = new AudioReader(a.envelope, a.offset)));
  return r;
}

/** Value of an audio link at time t. */
export function linkValue(link: AudioLink, reader: AudioReader | null, t: number): number {
  const v = reader ? reader.value(link.band, t) : 0;
  return link.min + (link.max - link.min) * v;
}
