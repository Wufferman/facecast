import * as THREE from 'three';

const DEG = Math.PI / 180;
const rot = new THREE.Matrix4();

/**
 * Camera roll (degrees; positive turns the picture clockwise), applied in the projection
 * matrix: orbit controls keep working as they are (they always point the camera upright),
 * and everything that projects through the camera (rendering, picking, inspect) sees the roll.
 */
export function setCameraRoll(cam: THREE.PerspectiveCamera, deg: number | undefined) {
  const roll = Number.isFinite(deg) ? (deg as number) : 0;
  if (!cam.userData.rollPatched) {
    if (!roll) return;
    const base = cam.updateProjectionMatrix.bind(cam);
    cam.updateProjectionMatrix = () => {
      base();
      const r = cam.userData.roll as number;
      if (!r) return;
      cam.projectionMatrix.multiply(rot.makeRotationZ(-r * DEG));
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    };
    cam.userData.rollPatched = true;
  }
  if ((cam.userData.roll ?? 0) === roll) return;
  cam.userData.roll = roll;
  cam.updateProjectionMatrix();
}

export const cameraRoll = (cam: THREE.Camera): number => (cam.userData.roll as number | undefined) ?? 0;
