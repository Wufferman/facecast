import { engine } from './three/engine';
import { useDoc } from './state/store';
import { useUI } from './state/ui';
import { usePlayhead } from './state/playhead';
import { applyPick } from './three/Viewer';
import * as actions from './actions';
import { projectBytes, loadProjectBytes } from './actions';
import { SurfaceCompositor } from './content/compositor';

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
    /** Editor actions (adding objects, camera moves, insertion…), for scripted projects. */
    actions,
    /** The AI-setup format: docToSetup / applySetup. */
    setup: () => import('./core/setup'),
    /** Applies a facecast-setup object like the AI dialog does; returns its errors and warnings. */
    applySetup: async (setup: unknown) => {
      const [{ applySetup }, { targetResolver }] = await Promise.all([import('./core/setup'), import('./three/aiSetup')]);
      const r = applySetup(useDoc.getState().doc, setup as never, targetResolver(engine));
      if (!r.errors.length) useDoc.getState().mutate((d) => void Object.assign(d, structuredClone(r.doc)));
      return { errors: r.errors, warnings: r.warnings };
    },
    saveBytes: (forViewer = false) => projectBytes({ forViewer }),
    loadBytes: (b: Uint8Array) => loadProjectBytes(b),
    /** Runs a local-agent command (what the MCP tools call), e.g. agent('render_frame', { time: 1 }). */
    agent: (method: string, params: Record<string, unknown> = {}) => import('./agent/commands').then((m) => m.runAgentCommand(method, params)),
    /** The project history (state/history). */
    history: () => import('./state/history'),
    /** Turns the compositor's direct-draw fast path on or off, to compare its pixels. */
    compositorDirect: (on: boolean) => void (SurfaceCompositor.direct = on),
    pick: (meshKey: number, face: number, op: 'replace' | 'add' | 'remove' = 'replace', object?: string) => applyPick({ object, meshKey }, face, op),
  };
}
