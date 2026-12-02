/** Decodes compressed audio at a given sample rate without opening an audio device. */
export async function decodeAudioAt(bytes: ArrayBuffer, sampleRate: number, channels = 1): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(channels, 1, sampleRate);
  return ctx.decodeAudioData(bytes);
}
