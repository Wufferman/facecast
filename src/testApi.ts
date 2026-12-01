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
    meshKey: (name: string) => engine.meshes.findIndex((m) => m.name === name),
    saveBytes: () => projectBytes(),
    loadBytes: (b: Uint8Array) => loadProjectBytes(b),
    pick: (meshKey: number, face: number, op: 'replace' | 'add' | 'remove' = 'replace') => applyPick(meshKey, face, op),
  };
}
