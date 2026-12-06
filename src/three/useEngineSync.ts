import { loadProgress } from './loadProgress';
import { withoutLegacyMaterials } from './legacyMaterials';
import { useEffect } from 'react';
import { Engine, engine } from './engine';
import { useDoc } from '../state/store';
import { useUI } from '../state/ui';
import type { Doc } from '../types';
import { UNIT_MM, autoUnitMm } from '../types';

/** Pushes document changes into the imperative engine. */
export function useEngineSync() {
  useEffect(() => {
    let lastStructure = '';
    let lastScene: Doc['scene'] | undefined;

    // What requires (re)loading or re-parenting; plain transform edits don't.
    const structure = (doc: Doc) =>
      JSON.stringify([doc.scene.unitMm ?? null, (doc.objects ?? []).map((o) => [o.id, o.name, Engine.sourceId(o.source), o.parent, o.upAxis, o.units ?? null])]);

    const sync = async (doc: Doc) => {
      const key = structure(doc);
      if (key !== lastStructure) {
        const prevSources = new Set(((JSON.parse(lastStructure || '[null, []]') as [unknown, unknown[][]])[1] ?? []).map((x) => x[2]));
        const newSources = (doc.objects ?? []).filter((o) => !prevSources.has(Engine.sourceId(o.source)));
        lastStructure = key;
        if (newSources.length) useUI.getState().set({ loading: `Loading ${newSources.map((o) => o.name).join(', ')}…` });
        try {
          await engine.syncObjects(doc);
          // New files: frame everything so they are in view.
          if (newSources.length && !engine.exporting) engine.frame();
        } catch (e) {
          console.error(e);
          useUI.getState().toast(`Could not load model: ${(e as Error).message}`, 'error');
        } finally {
          if (newSources.length) useUI.getState().set({ loading: null });
        }
      }
      // Old projects: look changes on objects become part materials, once their models are in.
      const cur = useDoc.getState().doc;
      // Objects at real size need millimetres per scene unit: pick it once they are loaded.
      if (!cur.scene.unitMm && cur.objects.some((o) => o.units)) {
        const mm = autoUnitMm(cur.objects, (o) => (o.units && engine.objects.get(o.id)?.model ? engine.objects.get(o.id)!.fileRadius * UNIT_MM[o.units] : null));
        if (mm) return useDoc.getState().load({ ...cur, scene: { ...cur.scene, unitMm: mm } }, { keepHistory: true });
      }
      if (cur.objects.some((o) => o.materials)) {
        const converted = withoutLegacyMaterials(cur, engine);
        if (converted !== cur) return useDoc.getState().load(converted, { keepHistory: true });
      }
      if (doc.scene !== lastScene) {
        lastScene = doc.scene;
        engine.applyScene(doc.scene);
      }
      engine.syncSurfaces(useDoc.getState().doc);
    };

    loadProgress.report = (text) => {
      if (useUI.getState().loading) useUI.getState().set({ loading: text });
    };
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

