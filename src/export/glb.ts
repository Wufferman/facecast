import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { engine } from '../three/engine';
import { useDoc } from '../state/store';
import { trackOr } from '../core/timeline';

/**
 * Exports the model with every Surface baked in as a textured mesh, using the
 * Surface textures at time t. Overlay meshes carry `extras.surfaceId` so the
 * HTML viewer can find them. With `bake: false` they get a placeholder material
 * that the viewer replaces with a live one.
 */
export async function exportGlb(t: number, opts: { bake: boolean } = { bake: true }): Promise<ArrayBuffer> {
  const doc = useDoc.getState().doc;
  if (!engine.model) throw new Error('No model loaded');
  // Pause the live preview while exporting.
  const wasExporting = engine.exporting;
  engine.exporting = true;
  try {
    return await exportGlbInner(doc, t, opts);
  } finally {
    engine.exporting = wasExporting;
  }
}

async function exportGlbInner(doc: ReturnType<typeof useDoc.getState>['doc'], t: number, opts: { bake: boolean }): Promise<ArrayBuffer> {
  engine.applyTime(doc, t, { playing: false, followCamera: false });
  await engine.prepareFrame(doc, t);
  engine.applyTime(doc, t, { playing: false, followCamera: false });

  const restore: (() => void)[] = [];
  const rot = engine.pivot.rotation.y;
  engine.pivot.rotation.y = 0;
  restore.push(() => (engine.pivot.rotation.y = rot));
  engine.setHighlightVisible(false);
  restore.push(() => engine.setHighlightVisible(true));

  for (const s of doc.surfaces) {
    const visual = engine.surfaceVisual(s.id);
    const overlays = engine.surfaceOverlays(s.id);
    if (!visual || !overlays.length) continue;
    let mat: THREE.Material;
    if (opts.bake) {
      const canvas = document.createElement('canvas');
      canvas.width = visual.compositor.canvas.width;
      canvas.height = visual.compositor.canvas.height;
      canvas.getContext('2d')!.drawImage(visual.compositor.canvas, 0, 0);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = true;
      const emissive = trackOr(s.tracks, 'emissive', t, s.material.emissive);
      mat = new THREE.MeshStandardMaterial({
        name: `facecast:${s.name}`,
        map: tex,
        emissiveMap: tex,
        emissive: new THREE.Color(1, 1, 1),
        emissiveIntensity: emissive,
        roughness: s.material.glass ? Math.min(0.25, s.material.roughness) : s.material.roughness,
        transparent: s.material.baseOpacity < 1,
      });
      restore.push(() => {
        tex.dispose();
        mat.dispose();
      });
    } else {
      mat = new THREE.MeshStandardMaterial({ name: `facecast:${s.name}`, color: '#000000' });
      restore.push(() => mat.dispose());
    }
    for (const o of overlays) {
      const prev = o.material;
      const prevVisible = o.visible;
      o.material = mat;
      o.visible = s.visible;
      o.userData.surfaceName = s.name;
      restore.push(() => {
        o.material = prev;
        o.visible = prevVisible;
      });
    }
  }

  try {
    const exporter = new GLTFExporter();
    const result = await exporter.parseAsync(engine.pivot, {
      binary: true,
      onlyVisible: true,
      animations: engine.clips,
      maxTextureSize: 4096,
    });
    return result as ArrayBuffer;
  } finally {
    for (const fn of restore.reverse()) fn();
  }
}
