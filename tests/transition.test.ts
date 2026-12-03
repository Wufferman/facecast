import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_TRANSITION, SceneBlend, transitionInto } from '../src/three/transition';

describe('scene transitions', () => {
  it('defaults, cuts and never outlasts the scene', () => {
    expect(transitionInto({ start: 0, end: 5 })).toEqual(DEFAULT_TRANSITION);
    expect(transitionInto({ start: 0, end: 5, transition: { duration: 0, ease: 'linear' } })).toBeNull();
    expect(transitionInto({ start: 2, end: 2.25, transition: { duration: 1, ease: 'linear' } })?.duration).toBe(0.25);
    expect(transitionInto(null)).toBeNull();
  });

  it('blends placement, turntable and camera from the captured state into the scene', () => {
    const root = new THREE.Group();
    root.position.set(0, 0, 0);
    const pivot = new THREE.Group();
    pivot.rotation.y = 0.1;
    const blend = new SceneBlend(3, { duration: 1, ease: 'linear' }, {
      roots: [root],
      pivot,
      camera: { position: [0, 0, 10], target: [0, 0, 0], fov: 30 },
      visuals: [],
    });
    expect(blend.weight(2.9)).toBeNull();
    expect(blend.weight(4)).toBeNull();
    const w = blend.weight(3.5)!;
    expect(w).toBeCloseTo(0.5);
    // The scene puts the object at x = 2 and the turntable just short of a full turn.
    root.position.set(2, 0, 0);
    pivot.rotation.y = Math.PI * 2 - 0.1;
    blend.applyObjects(w);
    expect(root.position.x).toBeCloseTo(1);
    // Shortest way round: 0.1 → -0.1 (not a near-full spin).
    expect(pivot.rotation.y).toBeCloseTo(0);
    const pose = blend.blendPose({ position: [10, 0, 0], target: [0, 2, 0], fov: 50 }, w);
    expect(pose.position).toEqual([5, 0, 5]);
    expect(pose.target).toEqual([0, 1, 0]);
    expect(pose.fov).toBe(40);
  });
});
