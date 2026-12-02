import * as THREE from 'three';
import type { Engine } from '../three/engine';
import type { Doc } from '../types';
import { withBakedSurfaces } from '../export/bake';

/**
 * AR for <facecast-viewer>:
 * - WebXR "immersive-ar" (Android Chrome): hit-test placement, Surfaces stay live and animated.
 * - Quick Look (iOS Safari): a USDZ snapshot of the current frame with Surfaces baked in.
 */

export type ArMode = 'webxr' | 'quick-look';

export function quickLookSupported(): boolean {
  const a = document.createElement('a');
  return !!a.relList?.supports?.('ar');
}

export async function webxrSupported(): Promise<boolean> {
  const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
  if (!xr || !window.isSecureContext) return false;
  try {
    return await xr.isSessionSupported('immersive-ar');
  } catch {
    return false;
  }
}

/** Scales the model so it has real-world size: arHeight in meters, else model units as meters. */
function realWorldScale(engine: Engine, arHeight: number | null, isSample: boolean): number {
  const s = engine.normalizer.scale.x || 1;
  const modelHeight = engine.height / s;
  const target = arHeight ?? (isSample ? 0.15 : null);
  return target ? target / Math.max(1e-6, modelHeight) : 1;
}

/** Temporarily rescales the normalizer to `scale` (world = meters) keeping the model on the floor. */
function withScale<T>(engine: Engine, scale: number, fn: () => T): T {
  const s0 = engine.normalizer.scale.x;
  const p0 = engine.normalizer.position.clone();
  engine.normalizer.scale.setScalar(scale);
  engine.normalizer.position.copy(p0).multiplyScalar(scale / s0);
  engine.pivot.updateMatrixWorld(true);
  try {
    return fn();
  } finally {
    engine.normalizer.scale.setScalar(s0);
    engine.normalizer.position.copy(p0);
    engine.pivot.updateMatrixWorld(true);
  }
}

export async function openQuickLook(engine: Engine, doc: Doc, t: number, arHeight: number | null) {
  const { USDZExporter } = await import('three/examples/jsm/exporters/USDZExporter.js');
  const scale = realWorldScale(engine, arHeight, doc.model?.kind === 'sample');
  const usdz = await withBakedSurfaces(engine, doc, t, true, () =>
    withScale(engine, scale, () => new USDZExporter().parseAsync(engine.pivot, { quickLookCompatible: true } as never)),
  );
  const url = URL.createObjectURL(new Blob([usdz as BlobPart], { type: 'model/vnd.usdz+zip' }));
  const a = document.createElement('a');
  a.rel = 'ar';
  a.href = `${url}#allowsContentScaling=0`;
  a.appendChild(document.createElement('img'));
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export interface WebXRHooks {
  /** Advance the animation; called every XR frame. */
  tick(dt: number): void;
  status(s: 'session-started' | 'object-placed' | 'not-presenting' | 'failed', reason?: string): void;
  /** Element for the DOM overlay (exit button lives there). */
  overlay: HTMLElement;
}

/** Runs an immersive-ar session. Resolves when the session ends. */
export async function runWebXR(
  engine: Engine,
  doc: Doc,
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  arHeight: number | null,
  hooks: WebXRHooks,
): Promise<void> {
  const xr = (navigator as Navigator & { xr?: XRSystem }).xr!;
  const session = await xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test'],
    optionalFeatures: ['dom-overlay', 'local-floor'],
    domOverlay: { root: hooks.overlay },
  } as XRSessionInit);

  const stage = engine.stage!;
  const prev = {
    background: scene.background,
    scale: engine.normalizer.scale.x,
    position: engine.normalizer.position.clone(),
    pivotPos: engine.pivot.position.clone(),
    stagePos: stage.group.position.clone(),
    loop: true,
  };
  const scale = realWorldScale(engine, arHeight, doc.model?.kind === 'sample');
  engine.normalizer.scale.setScalar(scale);
  engine.normalizer.position.copy(prev.position).multiplyScalar(scale / prev.scale);
  engine.pivot.visible = false;
  scene.background = null;

  const reticle = new THREE.Mesh(
    new THREE.RingGeometry(0.06, 0.08, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 }),
  );
  reticle.matrixAutoUpdate = false;
  reticle.visible = false;
  scene.add(reticle);

  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  await renderer.xr.setSession(session);
  hooks.status('session-started');

  const viewerSpace = await session.requestReferenceSpace('viewer');
  const hitSource = await session.requestHitTestSource?.({ space: viewerSpace });
  if (!hitSource) throw new Error('Hit testing is not available');
  let placed = false;
  const onSelect = () => {
    if (!reticle.visible) return;
    const p = new THREE.Vector3().setFromMatrixPosition(reticle.matrix);
    engine.pivot.position.copy(p);
    stage.group.position.copy(p);
    engine.pivot.visible = true;
    placed = true;
    renderer.shadowMap.needsUpdate = true;
    hooks.status('object-placed');
  };
  session.addEventListener('select', onSelect);

  let last = 0;
  await new Promise<void>((resolve) => {
    session.addEventListener('end', () => resolve(), { once: true });
    renderer.setAnimationLoop((time, frame) => {
      const dt = last ? Math.min(0.1, (time - last) / 1000) : 0;
      last = time;
      if (frame) {
        const ref = renderer.xr.getReferenceSpace();
        const hits = ref ? frame.getHitTestResults(hitSource) : [];
        if (hits.length && ref) {
          const pose = hits[0].getPose(ref);
          if (pose) {
            reticle.visible = !placed;
            reticle.matrix.fromArray(pose.transform.matrix);
          }
        } else reticle.visible = false;
      }
      hooks.tick(dt);
      renderer.render(scene, camera);
    });
  });

  // Restore the regular preview.
  hitSource.cancel();
  session.removeEventListener('select', onSelect);
  renderer.setAnimationLoop(null);
  renderer.xr.enabled = false;
  scene.remove(reticle);
  reticle.geometry.dispose();
  (reticle.material as THREE.Material).dispose();
  scene.background = prev.background;
  engine.normalizer.scale.setScalar(prev.scale);
  engine.normalizer.position.copy(prev.position);
  engine.pivot.position.copy(prev.pivotPos);
  stage.group.position.copy(prev.stagePos);
  engine.pivot.visible = true;
  renderer.shadowMap.needsUpdate = true;
  hooks.status('not-presenting');
}
