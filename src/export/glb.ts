import { engine } from '../three/engine';
import { useDoc } from '../state/store';
import { bakeGlb } from './bake';

/**
 * Exports the model with every Surface baked in as a textured mesh, using the
 * Surface textures at time t. Overlay meshes carry `extras.surfaceId` so the
 * HTML viewer can find them. With `bake: false` they get a placeholder material
 * that the viewer replaces with a live one.
 */
export function exportGlb(t: number, opts: { bake: boolean } = { bake: true }): Promise<ArrayBuffer> {
  return bakeGlb(engine, useDoc.getState().doc, t, opts.bake);
}
