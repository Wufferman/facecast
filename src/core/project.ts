import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { Doc } from '../types';
import { migrateDoc } from './docDefaults';

export const PROJECT_EXT = '.facecast';
export const PROJECT_FORMAT = 'facecast-project';

export interface AssetBytes {
  id: string;
  data: Uint8Array;
}

/** Packs a document and its asset bytes into a single zip archive. */
export function serializeProject(doc: Doc, assets: AssetBytes[]): Uint8Array {
  const files: Zippable = {
    'project.json': strToU8(JSON.stringify({ format: PROJECT_FORMAT, version: doc.version, doc }, null, 2)),
  };
  const wanted = new Set(doc.assets.map((a) => a.id));
  for (const a of assets) {
    if (!wanted.has(a.id)) continue;
    // Media is usually already compressed: store it.
    files[`assets/${a.id}`] = [a.data, { level: 0 }];
  }
  return zipSync(files, { level: 6 });
}

export function deserializeProject(bytes: Uint8Array): { doc: Doc; assets: AssetBytes[] } {
  const files = unzipSync(bytes);
  const json = files['project.json'];
  if (!json) throw new Error('Not a facecast project: project.json missing');
  const parsed = JSON.parse(strFromU8(json));
  if (parsed.format !== PROJECT_FORMAT) throw new Error('Not a facecast project');
  const doc = migrateDoc(parsed.doc);
  const assets: AssetBytes[] = [];
  for (const meta of doc.assets) {
    const data = files[`assets/${meta.id}`];
    if (data) assets.push({ id: meta.id, data });
  }
  return { doc, assets };
}
