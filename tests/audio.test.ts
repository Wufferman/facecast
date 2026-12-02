import { describe, expect, it } from 'vitest';
import { AUDIO_RATE, AudioReader, analyseAudio, base64ToBytes, bytesToBase64, linkValue } from '../src/core/audio';

const SR = 22050;
/** 1 s of silence, 1 s of a 60 Hz tone, 1 s of a 5 kHz tone. */
function testSignal(): Float32Array {
  const pcm = new Float32Array(SR * 3);
  for (let i = SR; i < SR * 2; i++) pcm[i] = 0.8 * Math.sin((2 * Math.PI * 60 * i) / SR);
  for (let i = SR * 2; i < SR * 3; i++) pcm[i] = 0.8 * Math.sin((2 * Math.PI * 5000 * i) / SR);
  return pcm;
}

describe('audio envelope', () => {
  it('base64 round-trips bytes', () => {
    const b = new Uint8Array(70000).map((_, i) => (i * 7) % 256);
    expect(base64ToBytes(bytesToBase64(b))).toEqual(b);
  });

  it('separates bass and treble and follows loudness over time', async () => {
    const env = await analyseAudio(testSignal(), SR, 0);
    expect(env.rate).toBe(AUDIO_RATE);
    const r = new AudioReader(env);
    // Silence.
    expect(r.value('level', 0.4)).toBeLessThan(0.05);
    // Bass tone: bass high, treble low.
    expect(r.value('bass', 1.5)).toBeGreaterThan(0.8);
    expect(r.value('treble', 1.5)).toBeLessThan(0.3);
    // Treble tone: the opposite.
    expect(r.value('treble', 2.5)).toBeGreaterThan(0.8);
    expect(r.value('bass', 2.5)).toBeLessThan(0.3);
    expect(r.value('level', 1.5)).toBeGreaterThan(0.8);
    // Outside the audio: silent.
    expect(r.value('level', 10)).toBe(0);
    // Small: 3 s ≈ 75 frames × 11 bytes.
    expect(env.level.length + env.spectrum.length).toBeLessThan(1200);
  });

  it('applies the soundtrack offset and maps links to ranges', async () => {
    const env = await analyseAudio(testSignal(), SR, 0);
    const r = new AudioReader(env, 2);
    expect(r.value('bass', 3.5)).toBeGreaterThan(0.8);
    expect(r.value('bass', 1.5)).toBe(0);
    const v = linkValue({ band: 'bass', target: 'scale', min: 1, max: 1.5 }, r, 3.5);
    expect(v).toBeGreaterThan(1.4);
    expect(linkValue({ band: 'bass', target: 'scale', min: 1, max: 1.5 }, null, 3.5)).toBe(1);
  });
});
