import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import { renderFrames, type FrameJob } from './render';
import { VIDEO_COLOR_SPACE, type YuvLayout } from './yuv';
import { EncodePool } from './workers';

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

/** Yields to the event loop without timer throttling (background tabs delay timers). */
const yieldNow = () =>
  new Promise<void>((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => r();
    ch.port2.postMessage(null);
  });

/**
 * Reads rendered frames back without stalling the GPU: each frame is copied into a pixel
 * buffer and fenced, and collected a frame or two later, while the next frame is being
 * prepared and rendered. Falls back to a plain (blocking) read where that is unavailable.
 */
class FrameReadback {
  private slots: { pbo: WebGLBuffer; fence: WebGLSync | null }[] = [];
  private next = 0;

  constructor(
    private gl: WebGL2RenderingContext | null,
    private width: number,
    private height: number,
    count: number,
  ) {
    if (!gl || typeof gl.fenceSync !== 'function') return;
    for (let i = 0; i < count; i++) {
      const pbo = gl.createBuffer();
      if (!pbo) break;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_READ);
      this.slots.push({ pbo, fence: null });
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  /** Starts copying the canvas' current frame; collect() it later, in the same order. */
  capture(source: HTMLCanvasElement): number | Uint8Array {
    const gl = this.gl;
    const { width, height } = this;
    if (!gl || !this.slots.length || source.width !== width || source.height !== height) {
      // Plain read: through a 2D canvas (top-down rows).
      const c = new OffscreenCanvas(width, height);
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(source, 0, 0, width, height);
      return new Uint8Array(g.getImageData(0, 0, width, height).data.buffer);
    }
    const i = this.next;
    this.next = (this.next + 1) % this.slots.length;
    const slot = this.slots[i];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    slot.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return i;
  }

  get pending() {
    return this.slots.length;
  }

  /** Waits for a captured frame (without blocking) and copies it into `into` (bottom-up rows). */
  async collect(i: number, into: Uint8Array) {
    const gl = this.gl!;
    const slot = this.slots[i];
    if (slot.fence) {
      for (let tries = 0; tries < 2000; tries++) {
        const r = gl.clientWaitSync(slot.fence, 0, 0);
        if (r === gl.ALREADY_SIGNALED || r === gl.CONDITION_SATISFIED || r === gl.WAIT_FAILED) break;
        await yieldNow();
      }
      gl.deleteSync(slot.fence);
      slot.fence = null;
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, into);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    for (const s of this.slots) {
      if (s.fence) gl.deleteSync(s.fence);
      gl.deleteBuffer(s.pbo);
    }
    this.slots = [];
  }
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
  const keyEvery = Math.max(1, Math.round(job.fps * 2));
  const encode = async (frame: VideoFrame, i: number) => {
    encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
  };
  const stamp = (i: number) => ({ timestamp: Math.round(i * frameDuration), duration: Math.round(frameDuration) });
  // Pipeline: frame i is copied back from the GPU asynchronously, handed to a worker that
  // converts it to YUV on another core while the next frames render, and the converted frames
  // go to the encoder in order.
  const pool = layout === 'rgba' ? null : new EncodePool();
  const frameBytes = width * height * 4;
  const depth = Math.max(2, Math.min(2 * (pool?.size ?? 1) + 1, Math.floor(320e6 / frameBytes)));
  const spare: Uint8Array[] = [];
  const pending: { i: number; yuv: Promise<Uint8Array> }[] = [];
  const captured: { i: number; slot: number }[] = [];
  let readback = null as FrameReadback | null;
  const convert = (i: number, rgba: Uint8Array, flipY: boolean) => {
    const yuv = pool!.run({ op: 'yuv', rgba, width, height, layout: layout as YuvLayout, flipY }).then((r) => {
      if (spare.length < depth) spare.push(r.back as Uint8Array);
      return r.out;
    });
    // Handled when encoded; this keeps a cancelled export from reporting stray errors.
    yuv.catch(() => undefined);
    pending.push({ i, yuv });
  };
  const collectOldest = async () => {
    const c = captured.shift()!;
    const rgba = spare.pop() ?? new Uint8Array(frameBytes);
    await readback!.collect(c.slot, rgba);
    convert(c.i, rgba, true);
  };
  const encodeOldest = async () => {
    const next = pending.shift()!;
    const yuv = await next.yuv;
    await encode(new VideoFrame(yuv as BufferSource, { format: layout as YuvLayout, codedWidth: width, codedHeight: height, colorSpace: VIDEO_COLOR_SPACE, ...stamp(next.i) }), next.i);
  };
  try {
    await renderFrames({ ...job, width, height, transparent: job.transparent && alpha }, async (canvas, i) => {
      if (error) throw error;
      if (!pool) return encode(new VideoFrame(canvas, { ...stamp(i), alpha: alpha ? 'keep' : 'discard' }), i);
      readback ??= new FrameReadback(canvas.getContext('webgl2'), width, height, 3);
      const got = readback.capture(canvas);
      if (typeof got !== 'number') convert(i, got, false);
      else {
        captured.push({ i, slot: got });
        // Keep one slot free for the next frame.
        if (captured.length >= readback.pending) await collectOldest();
      }
      while (pending.length >= depth) await encodeOldest();
    });
    while (captured.length) await collectOldest();
    while (pending.length) await encodeOldest();
    await encoder.flush();
    if (error) throw error;
  } finally {
    readback?.dispose();
    pool?.dispose();
    if (encoder.state !== 'closed') encoder.close();
  }
  if (pcm && audio) {
    const { encodePcm } = await import('../audio/encode');
    const out = (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => (mp4 ? mp4.addAudioChunk(chunk, meta) : webm!.addAudioChunk(chunk, meta));
    if (job.segments?.length) {
      // An edit: the soundtrack cut at the same points, with a few ms of fade at each join.
      const fade = Math.round(AUDIO_RATE * 0.006);
      const lengths = job.segments.map((g) => Math.round((g.frames / job.fps) * AUDIO_RATE));
      const total = lengths.reduce((a, b) => a + b, 0);
      const channels = pcm.channels.map((src) => {
        const dst = new Float32Array(total);
        let at = 0;
        job.segments!.forEach((g, i) => {
          const from = Math.round((g.start - audio.offset) * AUDIO_RATE);
          const n = lengths[i];
          for (let k = 0; k < n; k++) {
            const gain = Math.min(1, (k + 1) / fade, (n - k) / fade);
            dst[at + k] = (src[from + k] ?? 0) * (job.segments!.length > 1 ? gain : 1);
          }
          at += n;
        });
        return dst;
      });
      await encodePcm(pcm.codec, channels, AUDIO_RATE, 128000, out);
    } else {
      // Sample in the decoded audio that lines up with the first exported frame.
      const from = Math.round((job.start - audio.offset) * AUDIO_RATE);
      const length = Math.round((job.frames / job.fps) * AUDIO_RATE);
      await encodePcm(pcm.codec, pcm.channels, AUDIO_RATE, 128000, out, { from, length });
    }
  }
  if (mp4) {
    mp4.finalize();
    return { blob: new Blob([mp4.target.buffer], { type: 'video/mp4' }), audio: !!pcm };
  }
  webm!.finalize();
  return { blob: new Blob([webm!.target.buffer], { type: 'video/webm' }), audio: !!pcm };
}
