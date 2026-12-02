/** Decoding and analysing a soundtrack in the editor (Web Audio is used only here). */
import { analyseAudio, toMono } from '../core/audio';
import type { AudioEnvelope } from '../types';
import { decodeAudioAt } from './decode';

export const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i;
export const isAudioFile = (name: string) => AUDIO_EXT.test(name);

/** Analysis sample rate: plenty for a 16 kHz spectrum, and half the work of 44.1 kHz. */
const ANALYSIS_RATE = 22050;

export function decodeAudio(bytes: ArrayBuffer): Promise<AudioBuffer> {
  // An offline context decodes without opening an audio device and resamples for us.
  return decodeAudioAt(bytes, ANALYSIS_RATE);
}

export async function analyseFile(blob: Blob): Promise<{ envelope: AudioEnvelope; duration: number }> {
  const buffer = await decodeAudio(await blob.arrayBuffer());
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const envelope = await analyseAudio(toMono(channels), buffer.sampleRate);
  return { envelope, duration: buffer.duration };
}
