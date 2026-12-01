import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import { renderFrames, type FrameJob } from './render';

export type VideoFormat = 'mp4' | 'webm';

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

function avcCandidates(w: number, h: number): string[] {
  const px = w * h;
  const level = px <= 921600 ? '1f' : px <= 2228224 ? '28' : px <= 8912896 ? '33' : '34';
  return [`avc1.6400${level}`, `avc1.4d00${level}`, `avc1.4200${level}`, 'avc1.640034'];
}

export function webCodecsAvailable(): boolean {
  return typeof window !== 'undefined' && 'VideoEncoder' in window && 'VideoFrame' in window;
}

export async function pickConfig(format: VideoFormat, width: number, height: number, fps: number, alpha: boolean): Promise<VideoEncoderConfig | null> {
  if (!webCodecsAvailable()) return null;
  const bitrate = Math.round(Math.min(80e6, Math.max(2e6, width * height * fps * 0.16)));
  const codecs = format === 'mp4' ? avcCandidates(width, height) : ['vp09.00.40.08', 'vp09.00.10.08', 'vp8'];
  for (const codec of codecs) {
    const config: VideoEncoderConfig = {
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
      if (support.supported) return config;
    } catch {
      // Try the next codec.
    }
  }
  return null;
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

export async function encodeVideo(format: VideoFormat, job: FrameJob): Promise<Blob> {
  const width = even(job.width);
  const height = even(job.height);
  const alphaWanted = job.transparent && format === 'webm';
  let config = await pickConfig(format, width, height, job.fps, alphaWanted);
  let alpha = alphaWanted && !!config;
  if (!config && alphaWanted) {
    config = await pickConfig(format, width, height, job.fps, false);
    alpha = false;
  }
  if (!config) throw new Error(`${format.toUpperCase()} encoding is not supported in this browser at ${width}×${height}.`);

  const mp4 = format === 'mp4' ? new Mp4Muxer({ target: new Mp4Target(), video: { codec: 'avc', width, height, frameRate: job.fps }, fastStart: 'in-memory' }) : null;
  const webm =
    format === 'webm'
      ? new WebmMuxer({
          target: new WebmTarget(),
          video: { codec: config.codec.startsWith('vp8') ? 'V_VP8' : 'V_VP9', width, height, frameRate: job.fps, alpha },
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
  encoder.configure(config);
  const frameDuration = 1e6 / job.fps;
  try {
    await renderFrames({ ...job, width, height, transparent: job.transparent && alpha }, async (canvas, i) => {
      if (error) throw error;
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameDuration), duration: Math.round(frameDuration), alpha: alpha ? 'keep' : 'discard' });
      encoder.encode(frame, { keyFrame: i % Math.max(1, Math.round(job.fps * 2)) === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
    });
    await encoder.flush();
    if (error) throw error;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (mp4) {
    mp4.finalize();
    return new Blob([mp4.target.buffer], { type: 'video/mp4' });
  }
  webm!.finalize();
  return new Blob([webm!.target.buffer], { type: 'video/webm' });
}
