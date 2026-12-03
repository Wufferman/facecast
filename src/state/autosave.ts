import { get, set, del } from 'idb-keyval';
import { useDoc } from './store';
import { getAssetBlob, putAsset } from './assets';
import { migrateDoc } from '../core/docDefaults';
import type { Doc } from '../types';
import { useUI } from './ui';

const DOC_KEY = 'facecast.autosave.doc';
const assetKey = (id: string) => `facecast.autosave.asset.${id}`;

/** Debounced autosave of the document and its assets to IndexedDB. */
export function startAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const saved = new Set<string>();
  const save = async (doc: Doc) => {
    try {
      for (const a of doc.assets) {
        if (saved.has(a.id)) continue;
        const blob = getAssetBlob(a.id);
        if (blob) {
          await set(assetKey(a.id), blob);
          saved.add(a.id);
        }
      }
      await set(DOC_KEY, doc);
    } catch (e) {
      console.warn('Autosave failed', e);
    }
  };
  const unsub = useDoc.subscribe((s, prev) => {
    if (s.doc === prev.doc) return;
    clearTimeout(timer);
    timer = setTimeout(() => save(s.doc), 800);
  });
  save(useDoc.getState().doc);
  return () => {
    clearTimeout(timer);
    unsub();
  };
}

export async function restoreAutosave(): Promise<boolean> {
  try {
    const raw = await get(DOC_KEY);
    if (!raw) return false;
    const doc = migrateDoc(raw as Doc);
    for (const a of doc.assets) {
      const blob = await get(assetKey(a.id));
      if (blob instanceof Blob) putAsset(a.id, blob);
    }
    useDoc.getState().load(doc, { message: 'Continued from your last session' });
    useUI.getState().set({ selectedSurfaceId: doc.surfaces[0]?.id ?? null });
    return true;
  } catch (e) {
    console.warn('Could not restore autosave', e);
    return false;
  }
}

export async function clearAutosave() {
  await del(DOC_KEY);
}
