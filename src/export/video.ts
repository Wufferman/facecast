import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import { renderFrames, type FrameJob } from './render';
import { rgbaToYuv, VIDEO_COLOR_SPACE, type YuvLayout } from './yuv';

export type VideoFormat = 'mp4' | 'webm';
export type VideoQuality = 'standard' | 'high' | 'max';

/** Bits per pixel per frame. Higher keeps coloured edges and dark gradients clean while things move. */
const BPP: Record<VideoQuality, number> = { standard: 0.12, high: 0.25, max: 0.45 };

export interface PickedConfig extends VideoEncoderConfig {
  /** How frames are handed to the encoder: our own 4:2:0 or full 4:4:4 conversion, or the browser's (alpha). */
  layout: YuvLayout | 'rgba';
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

function avcCandidates(w: number, h: number): string[] {
  const px = w * h;
  const level = px <= 921600 ? '1f' : px <= 2228224 ? '28' : px <= 8912896 ? '33' : '34';
  return [`avc1.6400${level}`, `avc1.4d00${level}`, `avc1.4200${level}`, 'avc1.640034'];
}

export function webCodecsAvailable(): boolean {
  return typeof window !== 'undefined' && 'VideoEncoder' in window && 'VideoFrame' in window;
}

export async function pickConfig(format: VideoFormat, width: number, height: number, fps: number, alpha: boolean, quality: VideoQuality = 'high'): Promise<PickedConfig | null> {
  if (!webCodecsAvailable()) return null;
  const bitrate = Math.round(Math.min(100e6, Math.max(2e6, width * height * fps * BPP[quality])));
  // WebM without alpha tries VP9 profile 1 (4:4:4, full-resolution colour) first.
  const candidates: { codec: string; layout: PickedConfig['layout'] }[] =
    format === 'mp4'
      ? avcCandidates(width, height).map((codec) => ({ codec, layout: 'I420' as const }))
      : [
          ...(alpha ? [] : [{ codec: 'vp09.01.40.08.03', layout: 'I444' as const }]),
          ...['vp09.00.40.08', 'vp09.00.10.08', 'vp8'].map((codec) => ({ codec, layout: alpha ? ('rgba' as const) : ('I420' as const) })),
        ];
  for (const { codec, layout } of candidates) {
    const config = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      latencyMode: 'quality',
      ...(format === 'mp4' ? { avc: { format: 'avc' } } : {}),
      ...(alpha && format === 'webm' ? { alpha: 'keep' as const } : {}),
    } as VideoEncoderConfig;
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) return { ...config, layout };
    } catch {
      // Try the next codec.
    }
  }
  return null;
}

/** Reads the rendered frame back and converts it ourselves (see yuv.ts). */
function frameReader(width: number, height: number, layout: YuvLayout) {
  const c = new OffscreenCanvas(width, height);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  let buf: Uint8Array | undefined;
  return (source: HTMLCanvasElement, timestamp: number, duration: number) => {
    g.drawImage(source, 0, 0, width, height);
    buf = rgbaToYuv(g.getImageData(0, 0, width, height).data, width, height, layout, buf);
    return new VideoFrame(buf as BufferSource, { format: layout, codedWidth: width, codedHeight: height, timestamp, duration, colorSpace: VIDEO_COLOR_SPACE });
  };
}

/** Which formats this browser can encode at the given size. */
export async function supportedVideoFormats(width: number, height: number, fps: number): Promise<Record<VideoFormat, boolean>> {
  const w = even(width);
  const h = even(height);
  return {
    mp4: !!(await pickConfig('mp4', w, h, fps, false)),
    webm: !!(await pickConfig('webm', w, h, fps, false)),
  };
}

export interface VideoAudio {
  blob: Blob;
  /** Timeline time where the audio starts. */
  offset: number;
  volume: number;
}

const AUDIO_RATE = 48000;

/** Decodes the soundtrack and picks an encoder; null when the browser can't encode audio for this container. */
async function prepareAudio(format: VideoFormat, audio: VideoAudio) {
  const { audioEncoderSupports } = await import('../audio/encode');
  const codecs: ('aac' | 'opus')[] = format === 'mp4' ? ['aac', 'opus'] : ['opus'];
  let codec: 'aac' | 'opus' | null = null;
  for (const c of codecs) if (await audioEncoderSupports(c, AUDIO_RATE, 2, 128000)) { codec = c; break; }
  if (!codec) return null;
  const { decodeAudioAt } = await import('../audio/decode');
  const buf = await decodeAudioAt(await audio.blob.arrayBuffer(), AUDIO_RATE, 2);
  const channels = [0, 1].map((c) => {
    const src = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1));
    if (audio.volume === 1) return src;
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = src[i] * audio.volume;
    return out;
  });
  return { codec, channels };
}

/** Encodes a video; with `audio`, adds the soundtrack (cut to the exported range) when the browser can encode it. */
export async function encodeVideo(format: VideoFormat, job: FrameJob, audio?: VideoAudio | null, quality: VideoQuality = 'high'): Promise<{ blob: Blob; audio: boolean }> {
  const width = even(job.width);
  const height = even(job.height);
  const alphaWanted = job.transparent && format === 'webm';
  let config = await pickConfig(format, width, height, job.fps, alphaWanted, quality);
  let alpha = alphaWanted && !!config;
  if (!config && alphaWanted) {
    config = await pickConfig(format, width, height, job.fps, false, quality);
    alpha = false;
  }
  if (!config) throw new Error(`${format.toUpperCase()} encoding is not supported in this browser at ${width}×${height}.`);

  const pcm = audio ? await prepareAudio(format, audio).catch(() => null) : null;
  const audioCfg = pcm ? { numberOfChannels: 2, sampleRate: AUDIO_RATE } : null;
  const mp4 =
    format === 'mp4'
      ? new Mp4Muxer({
          target: new Mp4Target(),
          video: { codec: 'avc', width, height, frameRate: job.fps },
          ...(audioCfg && pcm ? { audio: { codec: pcm.codec, ...audioCfg } } : {}),
          fastStart: 'in-memory',
        })
      : null;
  const webm =
    format === 'webm'
      ? new WebmMuxer({
          target: new WebmTarget(),
          video: { codec: config.codec.startsWith('vp8') ? 'V_VP8' : 'V_VP9', width, height, frameRate: job.fps, alpha },
          ...(audioCfg ? { audio: { codec: 'A_OPUS', ...audioCfg } } : {}),
        })
      : null;
  let error: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (mp4) mp4.addVideoChunk(chunk, meta);
      else webm!.addVideoChunk(chunk, meta);
    },
    error: (e) => (error = e as Error),
  });
  const { layout, ...encoderConfig } = config;
  encoder.configure(encoderConfig);
  const frameDuration = 1e6 / job.fps;
  const read = layout === 'rgba' ? null : frameReader(width, height, layout);
  try {
    await renderFrames({ ...job, width, height, transparent: job.transparent && alpha }, async (canvas, i) => {
      if (error) throw error;
      const ts = Math.round(i * frameDuration);
      const dur = Math.round(frameDuration);
      const frame = read ? read(canvas, ts, dur) : new VideoFrame(canvas, { timestamp: ts, duration: dur, alpha: alpha ? 'keep' : 'discard' });
      encoder.encode(frame, { keyFrame: i % Math.max(1, Math.round(job.fps * 2)) === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
    });
    await encoder.flush();
    if (error) throw error;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (pcm && audio) {
    const { encodePcm } = await import('../audio/encode');
    // Sample in the decoded audio that lines up with the first exported frame.
    const from = Math.round((job.start - audio.offset) * AUDIO_RATE);
    const length = Math.round((job.frames / job.fps) * AUDIO_RATE);
    await encodePcm(pcm.codec, pcm.channels, AUDIO_RATE, 128000, (chunk, meta) => (mp4 ? mp4.addAudioChunk(chunk, meta) : webm!.addAudioChunk(chunk, meta)), { from, length });
  }
  if (mp4) {
    mp4.finalize();
    return { blob: new Blob([mp4.target.buffer], { type: 'video/mp4' }), audio: !!pcm };
  }
  webm!.finalize();
  return { blob: new Blob([webm!.target.buffer], { type: 'video/webm' }), audio: !!pcm };
}
