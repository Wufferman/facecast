import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { Engine } from '../three/engine';
import type { Doc } from '../types';
import { trackOr } from '../core/timeline';

/**
 * Temporarily swaps every Surface overlay to a plain textured material holding
 * the frame at time t (or a placeholder when bake is false), runs `fn`, then
 * restores the live materials. Used by GLB/USDZ export and the web component.
 */
export async function withBakedSurfaces<T>(engine: Engine, doc: Doc, t: number, bake: boolean, fn: () => Promise<T>): Promise<T> {
  if (!engine.model) throw new Error('No model loaded');
  const wasExporting = engine.exporting;
  engine.exporting = true;
  const restore: (() => void)[] = [() => (engine.exporting = wasExporting)];
  try {
    engine.applyTime(doc, t, { playing: false, followCamera: false, full: true });
    await engine.prepareFrame(doc, t);
    engine.applyTime(doc, t, { playing: false, followCamera: false, full: true });
    const rot = engine.pivot.rotation.y;
    engine.pivot.rotation.y = 0;
    restore.push(() => (engine.pivot.rotation.y = rot));
    engine.setHighlightVisible(false);
    restore.push(() => engine.setHighlightVisible(true));
    // Exported files keep every part, including the ones hidden from the preview.
    // Players pose rigged parts themselves: they get the file at rest. Stills keep the pose.
    if (!bake && engine.rigs.active) {
      engine.rigs.toRest();
      restore.push(() => void engine.rigs.reapply());
    }
    const hid = engine.hideInternal;
    engine.setInternalHidden(false);
    restore.push(() => engine.setInternalHidden(hid));

    for (const s of doc.surfaces) {
      const visual = engine.surfaceVisual(s.id);
      const overlays = engine.surfaceOverlays(s.id);
      if (!visual || !overlays.length) continue;
      let mat: THREE.Material;
      if (bake) {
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
    return await fn();
  } finally {
    for (const r of restore.reverse()) r();
    engine.invalidate();
  }
}

/**
 * Binary glTF of the model with Surfaces baked at time t. For players (bake false) it also
 * holds objects hidden at t that show at another time (e.g. one step of a flipbook): the
 * player switches them on and off, so they must be in the file.
 */
export function bakeGlb(engine: Engine, doc: Doc, t: number, bake = true): Promise<ArrayBuffer> {
  return withBakedSurfaces(engine, doc, t, bake, async () => {
    const shown: THREE.Object3D[] = [];
    if (!bake) {
      for (const o of doc.objects) {
        const root = engine.objects.get(o.id)?.root;
        const ever = o.visible || (o.tracks?.visible ?? []).some((k) => !!k.v);
        if (root && !root.visible && ever) {
          root.visible = true;
          shown.push(root);
        }
      }
    }
    try {
      return await exportPivot(engine);
    } finally {
      for (const r of shown) r.visible = false;
    }
  });
}

async function exportPivot(engine: Engine): Promise<ArrayBuffer> {
  const result = await new GLTFExporter().parseAsync(engine.pivot, {
    binary: true,
    onlyVisible: true,
    animations: engine.clips,
    maxTextureSize: 4096,
  });
  return result as ArrayBuffer;
}
