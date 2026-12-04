import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { clipPoseKey } from '../src/three/clipPose';

describe('clipPoseKey', () => {
  // A lid that opens over the first second, then stays open for three more.
  const root = new THREE.Group();
  const lid = new THREE.Object3D();
  lid.name = 'Lid';
  root.add(lid);
  const clip = new THREE.AnimationClip('Open lid', 4, [new THREE.NumberKeyframeTrack('Lid.position[y]', [0, 1, 4], [0, 1, 1])]);
  const mixer = new THREE.AnimationMixer(root);
  mixer.clipAction(clip).play();
  const at = (t: number) => {
    mixer.setTime(t);
    return clipPoseKey(root, clip);
  };

  it('changes while the clip moves the model', () => {
    expect(at(0.2)).not.toBe(at(0.5));
  });

  it('stays the same while the clip holds a pose, so the shadow is not redrawn', () => {
    const k = at(1.5);
    expect(at(2.5)).toBe(k);
    expect(at(3.9)).toBe(k);
  });

  it('ignores nodes the clip does not animate', () => {
    const k = at(2);
    const other = new THREE.Object3D();
    root.add(other);
    other.position.x = 5;
    expect(clipPoseKey(root, clip)).toBe(k);
  });
});
