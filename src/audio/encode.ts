/**
 * Audio encoding with WebCodecs: shrinking a soundtrack for the web, and the audio track
 * of movie exports. Everything is feature-detected; callers fall back gracefully.
 */
import { decodeAudioAt } from './decode';

export type AudioCodec = 'opus' | 'aac';

const CODEC_STRING: Record<AudioCodec, string> = { opus: 'opus', aac: 'mp4a.40.2' };

export async function audioEncoderSupports(codec: AudioCodec, sampleRate: number, channels: number, bitrate: number): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined') return false;
  try {
    const r = await AudioEncoder.isConfigSupported({ codec: CODEC_STRING[codec], sampleRate, numberOfChannels: channels, bitrate });
    return !!r.supported;
  } catch {
    return false;
  }
}

/**
 * Encodes PCM (planar channels) and hands each chunk to `out`. `from`/`length` select a
 * range in samples; time before 0 or after the end is filled with silence.
 */
export async function encodePcm(
  codec: AudioCodec,
  channels: Float32Array[],
  sampleRate: number,
  bitrate: number,
  out: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void,
  range?: { from: number; length: number },
) {
  let error: Error | null = null;
  const encoder = new AudioEncoder({ output: out, error: (e) => (error = e as Error) });
  encoder.configure({ codec: CODEC_STRING[codec], sampleRate, numberOfChannels: channels.length, bitrate });
  const from = range?.from ?? 0;
  const length = range?.length ?? channels[0].length;
  const block = 4800;
  try {
    for (let pos = 0; pos < length; pos += block) {
      if (error) throw error;
      const n = Math.min(block, length - pos);
      const data = new Float32Array(n * channels.length);
      channels.forEach((c, ch) => {
        for (let i = 0; i < n; i++) data[ch * n + i] = c[from + pos + i] ?? 0;
      });
      const frame = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: channels.length, timestamp: Math.round((pos / sampleRate) * 1e6), data });
      encoder.encode(frame);
      frame.close();
      if (encoder.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 0));
    }
    await encoder.flush();
    if (error) throw error;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}

/** Web compression settings: mono AAC plays in every browser; Opus is the fallback (Chromium on Linux has no AAC encoder). */
const WEB: { codec: AudioCodec; bitrate: number }[] = [
  { codec: 'aac', bitrate: 64000 },
  { codec: 'opus', bitrate: 48000 },
];

async function webCodec() {
  for (const c of WEB) if (await audioEncoderSupports(c.codec, 48000, 1, c.bitrate)) return c;
  return null;
}

/** Can this browser shrink audio for the web? */
export async function canCompressAudio(): Promise<boolean> {
  return !!(await webCodec());
}

/** Expected size of a compressed soundtrack, in bytes. */
export function compressedSize(seconds: number) {
  return (seconds * 64000) / 8 + 2000;
}

/**
 * Re-encodes a soundtrack as mono AAC (64 kbps) or Opus (48 kbps) in an .m4a (MP4) file —
 * about half to a third of a typical 128 kbps MP3, and plenty for a background track in a viewer.
 */
export async function compressAudio(blob: Blob): Promise<Blob> {
  const web = await webCodec();
  if (!web) throw new Error('This browser cannot encode audio');
  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
  const buffer = await decodeAudioAt(await blob.arrayBuffer(), 48000);
  const mono = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) mono[i] += d[i] / buffer.numberOfChannels;
  }
  const muxer = new Muxer({ target: new ArrayBufferTarget(), audio: { codec: web.codec, numberOfChannels: 1, sampleRate: 48000 }, fastStart: 'in-memory' });
  await encodePcm(web.codec, [mono], 48000, web.bitrate, (chunk, meta) => muxer.addAudioChunk(chunk, meta));
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'audio/mp4' });
}

const viewerCache = new WeakMap<Blob, Promise<Blob>>();

/**
 * The soundtrack as it goes into viewer exports: compressed when that makes it meaningfully
 * smaller (the project keeps the original for movie exports). Falls back to the original.
 */
export function audioForViewer(blob: Blob): Promise<Blob> {
  let p = viewerCache.get(blob);
  if (!p) {
    p = (async () => {
      if (!(await canCompressAudio())) return blob;
      try {
        const small = await compressAudio(blob);
        return small.size < blob.size * 0.8 ? small : blob;
      } catch {
        return blob;
      }
    })();
    viewerCache.set(blob, p);
  }
  return p;
}
