import { nextFrame, nextTick } from './ticks';
import * as THREE from 'three';
import { engine } from '../three/engine';
import { freezeView } from '../three/viewFreeze';
import { useDoc } from '../state/store';
import { useUI } from '../state/ui';
import type { Doc } from '../types';
import type { CameraPose } from '../core/timeline';

export interface FrameJob {
  width: number;
  height: number;
  fps: number;
  /** Start time in seconds. */
  start: number;
  frames: number;
  transparent: boolean;
  /** Exact times to render instead of start + i / fps (frames = times.length). */
  times?: number[];
  /** Pieces of the timeline played back to back (an edit list): for cutting the soundtrack to match. */
  segments?: { start: number; frames: number }[];
  /** Reframe: frames narrower than this aspect widen the view to show as much across (see engine.fitAspect). */
  fitAspect?: number;
  /** false: keep the editor's current view instead of following the timeline camera. */
  followCamera?: boolean;
  /** Look from this pose instead (the timeline and the editor's view are left as they are). */
  pose?: CameraPose;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export class AbortedError extends Error {
  constructor() {
    super('Export cancelled');
    this.name = 'AbortError';
  }
}

export { nextFrame } from './ticks';

/**
 * Deterministic offline rendering. Takes over the live renderer, resizes it to
 * the output size, then for every frame: sets the timeline time, waits for media
 * to seek exactly, renders, and hands the canvas to `onFrame`. Real time plays
 * no part, so slow frames never drop or stutter.
 */
export async function renderFrames(job: FrameJob, onFrame: (canvas: HTMLCanvasElement, index: number, t: number) => Promise<void> | void) {
  const gl = engine.gl;
  const camera = engine.camera;
  if (!gl || !camera || !engine.postfx || !engine.stage) throw new Error('Renderer not ready');
  const doc: Doc = useDoc.getState().doc;
  const prevSize = gl.getSize(new THREE.Vector2());
  const prevRatio = gl.getPixelRatio();
  const prevAspect = camera.aspect;
  const prevPose = engine.currentPose();
  const prevClear = gl.getClearAlpha();
  const followCamera = !job.pose && job.followCamera !== false && doc.cameraKeys.length > 0;
  const hasMedia = doc.surfaces.some((s) => s.layers.some((l) => l.assetId));
  // The editor keeps showing its last frame while the renderer is borrowed (no flicker).
  const release = freezeView();
  engine.exporting = true;
  engine.cancelSceneTransition();
  engine.setHighlightVisible(false);
  try {
    // Let the live loop see the flag before we take over.
    await nextFrame();
    engine.setExportQuality(true);
    gl.setPixelRatio(1);
    gl.setSize(job.width, job.height, false);
    camera.aspect = job.width / job.height;
    camera.updateProjectionMatrix();
    if (job.fitAspect) {
      engine.fitAspect = job.fitAspect;
      engine.applyPose(engine.currentPose());
    }
    if (job.pose) engine.applyPose(job.pose);
    engine.postfx.setSize(job.width, job.height);
    if (job.transparent) engine.stage.apply({ ...doc.scene, background: 'transparent' });
    await engine.stage.ready;
    for (let i = 0; i < job.frames; i++) {
      if (job.signal?.aborted) throw new AbortedError();
      const t = job.times?.[i] ?? job.start + i / job.fps;
      // Media layers (video, GIF, Lottie) get their sources on a first pass, then seek exactly.
      if (hasMedia || i === 0) engine.applyTime(doc, t, { playing: false, followCamera });
      await engine.prepareFrame(doc, t);
      engine.applyTime(doc, t, { playing: false, followCamera });
      // First frame: render once to compile shaders, upload textures and refresh the shadow
      // map at the new size, so the captured frame never shows a half-updated scene.
      if (i === 0) engine.render();
      engine.render();
      await onFrame(gl.domElement, i, t);
      job.onProgress?.(i + 1, job.frames);
      if (i % 2 === 0) await nextTick();
    }
  } finally {
    gl.setPixelRatio(prevRatio);
    gl.setSize(prevSize.x, prevSize.y, false);
    camera.aspect = prevAspect;
    camera.updateProjectionMatrix();
    engine.postfx.setSize(prevSize.x, prevSize.y);
    if (engine.fitAspect) {
      const pose = engine.currentPose();
      engine.fitAspect = null;
      engine.applyPose(pose);
    }
    engine.stage.apply(useDoc.getState().doc.scene);
    gl.setClearAlpha(prevClear);
    if (!followCamera || !useUI.getState().cameraFollow) engine.applyPose(prevPose);
    engine.setHighlightVisible(true);
    engine.exporting = false;
    engine.setExportQuality(false);
    release();
  }
}

/** Copies the current WebGL frame to a 2D canvas (optionally scaled). */
export function snapshot(source: HTMLCanvasElement, width = source.width, height = source.height): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  c.getContext('2d')!.drawImage(source, 0, 0, width, height);
  return c;
}

export function canvasToBlob(c: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), type, quality));
}
