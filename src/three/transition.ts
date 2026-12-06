/**
 * Scene transitions. Activating a scene (a button, a link, the end of the previous scene)
 * plays that scene's own animation from its start, independent of where playback was, and
 * blends into it from whatever was on screen: camera, object placement, turntable, surface
 * content and glow. Shared by the editor, <facecast-viewer> and the HTML viewer.
 */
import * as THREE from 'three';
import { ease } from '../core/easing';
import type { EaseName, Scene, SceneSettings } from '../types';
import { blendStage } from '../core/stage';
import type { CameraPose } from '../core/timeline';
import type { SurfaceVisual } from './surfaceVisual';

export interface SceneTransition {
  /** Seconds; 0 cuts straight to the scene. */
  duration: number;
  ease: EaseName;
}

export const DEFAULT_TRANSITION: SceneTransition = { duration: 0.6, ease: 'easeInOut' };

/** The transition into a scene (null = cut), never longer than the scene itself. */
export function transitionInto(scene: Pick<Scene, 'start' | 'end' | 'transition'> | undefined | null): SceneTransition | null {
  if (!scene) return null;
  const tr = scene.transition ?? DEFAULT_TRANSITION;
  const duration = Math.min(tr.duration, Math.max(0, scene.end - scene.start));
  return duration > 0.01 ? { duration, ease: tr.ease } : null;
}

interface Placement {
  p: THREE.Vector3;
  q: THREE.Quaternion;
  s: THREE.Vector3;
}

export interface BlendSources {
  roots: Iterable<THREE.Object3D>;
  pivot?: THREE.Object3D | null;
  /** The pose on screen now (null: the camera is not animated, leave it alone). */
  camera: CameraPose | null;
  visuals: Iterable<SurfaceVisual>;
  /** The stage values on screen now (exposure, light, background, bloom). */
  stage?: SceneSettings | null;
}

const lerp = (a: number, b: number, w: number) => a + (b - a) * w;

/** A running blend from a captured "before" state into a scene that starts at `start`. */
export class SceneBlend {
  private placements = new Map<THREE.Object3D, Placement>();
  private pivotY = 0;
  private pivot: THREE.Object3D | null = null;
  private camera: CameraPose | null = null;
  private visuals: SurfaceVisual[] = [];
  private stage: SceneSettings | null = null;

  constructor(
    readonly start: number,
    readonly spec: SceneTransition,
    from: BlendSources,
  ) {
    for (const r of from.roots) this.placements.set(r, { p: r.position.clone(), q: r.quaternion.clone(), s: r.scale.clone() });
    if (from.pivot) {
      this.pivot = from.pivot;
      this.pivotY = from.pivot.rotation.y;
    }
    this.camera = from.camera ? structuredClone(from.camera) : null;
    this.stage = from.stage ? structuredClone(from.stage) : null;
    for (const v of from.visuals) {
      v.beginFade();
      this.visuals.push(v);
    }
  }

  /** Weight of the scene (0 = all "before", 1 = all scene) at scene time t; null once finished. */
  weight(t: number): number | null {
    const x = (t - this.start) / this.spec.duration;
    if (!(x >= 0) || x >= 1) return null;
    return ease(this.spec.ease, x);
  }

  /** Call after the scene's own placement was applied for this frame. */
  applyObjects(w: number) {
    for (const [root, from] of this.placements) {
      root.position.lerpVectors(from.p, root.position, w);
      root.quaternion.slerpQuaternions(from.q, root.quaternion, w);
      root.scale.lerpVectors(from.s, root.scale, w);
    }
    if (this.pivot) {
      // Shortest way round for the turntable.
      let d = this.pivot.rotation.y - this.pivotY;
      d = ((((d + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
      this.pivot.rotation.y = this.pivotY + d * w;
    }
  }

  /** Blends the scene's camera pose with the pose that was on screen. */
  blendPose(pose: CameraPose, w: number): CameraPose {
    const c = this.camera;
    if (!c) return pose;
    return {
      position: [lerp(c.position[0], pose.position[0], w), lerp(c.position[1], pose.position[1], w), lerp(c.position[2], pose.position[2], w)],
      target: [lerp(c.target[0], pose.target[0], w), lerp(c.target[1], pose.target[1], w), lerp(c.target[2], pose.target[2], w)],
      fov: lerp(c.fov, pose.fov, w),
      roll: lerp(c.roll ?? 0, pose.roll ?? 0, w),
    };
  }

  /** Blends the scene's stage values with those that were on screen. */
  blendStage(s: SceneSettings, w: number): SceneSettings {
    return this.stage ? blendStage(this.stage, s, w) : s;
  }

  /** Surfaces show the old content fading out over the scene's. */
  setFade(w: number) {
    for (const v of this.visuals) v.fade = 1 - w;
  }

  end() {
    for (const v of this.visuals) v.endFade();
    this.visuals = [];
  }
}
