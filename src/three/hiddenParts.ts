import * as THREE from 'three';

const LAYER = 31;
const SIZE = 192;
/** Parts smaller than this (in pixels of the test views) are never hidden: too small to judge. */
const MIN_PX = 6;

function isSeeThrough(m: THREE.Mesh): boolean {
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  return mats.some((mat) => {
    const p = mat as THREE.MeshPhysicalMaterial;
    return !!mat && (mat.transparent || mat.opacity < 1 || (p.transmission ?? 0) > 0 || mat.alphaTest > 0);
  });
}

/** 26 directions: cube faces, edges and corners. */
function directions(): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) out.push(new THREE.Vector3(x, y, z).normalize());
  return out;
}

/**
 * Finds meshes that can't be seen from any direction outside the model (internal
 * screws, boards, brackets in CAD exports). Each mesh is drawn in a unique ID colour
 * from 26 orthographic views around its bounding sphere; meshes that never produce a
 * pixel are returned. Transparent meshes never occlude and are never returned; meshes
 * too small to be judged at this resolution are kept.
 */
export function findHiddenMeshes(renderer: THREE.WebGLRenderer, scene: THREE.Scene, root: THREE.Object3D, meshes: THREE.Mesh[]): Set<THREE.Mesh> {
  const hidden = new Set<THREE.Mesh>();
  if (meshes.length < 2) return hidden;
  root.updateWorldMatrix(true, true);
  const sphere = new THREE.Box3().setFromObject(root, true).getBoundingSphere(new THREE.Sphere());
  if (!Number.isFinite(sphere.radius) || sphere.radius <= 0) return hidden;

  const target = new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: true });
  const cam = new THREE.OrthographicCamera(-sphere.radius, sphere.radius, sphere.radius, -sphere.radius, 0.01, sphere.radius * 4);
  cam.layers.set(LAYER);
  const restore: (() => void)[] = [];
  const pixelSize = (2 * sphere.radius) / SIZE;
  const seen = new Uint8Array(meshes.length);
  const judgeable = meshes.map((m) => {
    const s = new THREE.Box3().setFromObject(m, true).getBoundingSphere(new THREE.Sphere());
    return (2 * s.radius) / pixelSize >= MIN_PX;
  });

  meshes.forEach((m, i) => {
    const prevMat = m.material;
    const prevLayers = m.layers.mask;
    const side = (Array.isArray(prevMat) ? prevMat[0] : prevMat)?.side ?? THREE.FrontSide;
    const seeThrough = isSeeThrough(m);
    if (seeThrough) seen[i] = 1;
    const id = i + 1;
    m.material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(((id >> 16) & 255) / 255, ((id >> 8) & 255) / 255, (id & 255) / 255),
      side,
      // See-through parts don't hide what is behind them.
      colorWrite: !seeThrough,
      depthWrite: !seeThrough,
    });
    m.layers.set(LAYER);
    restore.push(() => {
      (m.material as THREE.Material).dispose();
      m.material = prevMat;
      m.layers.mask = prevLayers;
    });
  });

  const prev = {
    target: renderer.getRenderTarget(),
    clear: renderer.getClearColor(new THREE.Color()),
    alpha: renderer.getClearAlpha(),
    autoClear: renderer.autoClear,
    shadows: renderer.shadowMap.enabled,
    background: scene.background,
    toneMapping: renderer.toneMapping,
    colorSpace: renderer.outputColorSpace,
  };
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = true;
  renderer.shadowMap.enabled = false;
  renderer.toneMapping = THREE.NoToneMapping;
  scene.background = null;
  const pixels = new Uint8Array(SIZE * SIZE * 4);
  try {
    // Render the meshes where they are, seen only through the ID layer.
    for (const dir of directions()) {
      cam.position.copy(sphere.center).addScaledVector(dir, sphere.radius * 2);
      cam.up.set(0, Math.abs(dir.y) > 0.9 ? 0 : 1, Math.abs(dir.y) > 0.9 ? 1 : 0);
      cam.lookAt(sphere.center);
      cam.updateMatrixWorld();
      renderer.render(scene, cam);
      renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, pixels);
      for (let p = 0; p < pixels.length; p += 4) {
        if (pixels[p + 3] === 0) continue;
        const id = (pixels[p] << 16) | (pixels[p + 1] << 8) | pixels[p + 2];
        if (id > 0 && id <= meshes.length) seen[id - 1] = 1;
      }
    }
  } finally {
    renderer.setRenderTarget(prev.target);
    renderer.setClearColor(prev.clear, prev.alpha);
    renderer.autoClear = prev.autoClear;
    renderer.shadowMap.enabled = prev.shadows;
    renderer.toneMapping = prev.toneMapping;
    renderer.outputColorSpace = prev.colorSpace;
    scene.background = prev.background;
    for (const r of restore) r();
    target.dispose();
  }
  meshes.forEach((m, i) => {
    if (!seen[i] && judgeable[i]) hidden.add(m);
  });
  return hidden;
}
