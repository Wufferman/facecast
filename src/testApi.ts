import { engine } from './three/engine';
import { useDoc } from './state/store';
import { useUI } from './state/ui';
import { usePlayhead } from './state/playhead';
import { applyPick } from './three/Viewer';
import { projectBytes, loadProjectBytes } from './actions';

/** Small hook for end-to-end tests and debugging from the console. */
export function installTestApi() {
  (window as unknown as { __facecast: unknown }).__facecast = {
    engine,
    store: useDoc,
    doc: () => useDoc.getState().doc,
    ui: () => useUI.getState(),
    playhead: usePlayhead,
    /** Index of a mesh by name within an object (default: the main object). */
    meshKey: (name: string, object?: string) => (object ? engine.objects.get(object) : engine.main)?.meshes.findIndex((m) => m.name === name) ?? -1,
    saveBytes: () => projectBytes(),
    loadBytes: (b: Uint8Array) => loadProjectBytes(b),
    pick: (meshKey: number, face: number, op: 'replace' | 'add' | 'remove' = 'replace', object?: string) => applyPick({ object, meshKey }, face, op),
  };
}
