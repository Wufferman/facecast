import { useEffect } from 'react';
import { engine } from './engine';
import { useDoc } from '../state/store';
import { useUI } from '../state/ui';
import type { Doc } from '../types';

/** Pushes document changes into the imperative engine. */
export function useEngineSync() {
  useEffect(() => {
    let lastModel: Doc['model'] | undefined;
    let lastUp: string | undefined;
    let lastScene: Doc['scene'] | undefined;
    let pendingSurfaces = false;

    const sync = async (doc: Doc) => {
      if (doc.model !== lastModel || doc.scene.upAxis !== lastUp) {
        const changedModel = Engine_sourceChanged(lastModel, doc.model);
        lastModel = doc.model;
        lastUp = doc.scene.upAxis;
        if (changedModel) {
          useUI.getState().set({ loading: doc.model ? `Loading ${doc.model.kind === 'sample' ? 'sample' : doc.model.name}…` : null, selection: [] });
          try {
            await engine.loadSource(doc.model, doc.scene.upAxis);
            if (!engine.exporting) engine.frame();
          } catch (e) {
            console.error(e);
            useUI.getState().toast(`Could not load model: ${(e as Error).message}`, 'error');
          } finally {
            useUI.getState().set({ loading: null });
          }
        } else engine.setUpAxis(doc.scene.upAxis);
        pendingSurfaces = true;
      }
      if (doc.scene !== lastScene) {
        lastScene = doc.scene;
        engine.applyScene(doc.scene);
      }
      engine.syncSurfaces(useDoc.getState().doc);
      pendingSurfaces = false;
    };
    void pendingSurfaces;

    sync(useDoc.getState().doc);
    const unsubDoc = useDoc.subscribe((s, prev) => {
      if (s.doc !== prev.doc) sync(s.doc);
    });
    const unsubSel = useUI.subscribe((s, prev) => {
      if (s.selection !== prev.selection) engine.setSelection(s.selection);
    });
    const unsubModel = engine.onChange(() => {
      engine.syncSurfaces(useDoc.getState().doc);
      engine.setSelection(useUI.getState().selection);
    });
    return () => {
      unsubDoc();
      unsubSel();
      unsubModel();
    };
  }, []);
}

function Engine_sourceChanged(a: Doc['model'] | undefined, b: Doc['model']): boolean {
  if (a === undefined) return true;
  return JSON.stringify(a) !== JSON.stringify(b);
}
