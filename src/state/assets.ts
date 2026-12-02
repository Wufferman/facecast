import type { AssetMeta } from '../types';
import { uid } from '../core/ids';

/**
 * Binary assets (model files, images, video…) live outside the undoable document:
 * the document only references them by id.
 */
const blobs = new Map<string, Blob>();
const urls = new Map<string, string>();

export function putAsset(id: string, blob: Blob) {
  blobs.set(id, blob);
  const old = urls.get(id);
  if (old) URL.revokeObjectURL(old);
  urls.delete(id);
}

export function createAsset(file: Blob, name: string): AssetMeta {
  const id = uid('a');
  putAsset(id, file);
  return { id, name, mime: file.type || guessMime(name), size: file.size };
}

export function getAssetBlob(id: string): Blob | undefined {
  return blobs.get(id);
}

export function getAssetUrl(id: string): string | undefined {
  const b = blobs.get(id);
  if (!b) return undefined;
  let u = urls.get(id);
  if (!u) urls.set(id, (u = URL.createObjectURL(b)));
  return u;
}

export function allAssetIds(): string[] {
  return [...blobs.keys()];
}

export function clearAssets(keep: Set<string> = new Set()) {
  for (const id of [...blobs.keys()]) {
    if (keep.has(id)) continue;
    blobs.delete(id);
    const u = urls.get(id);
    if (u) URL.revokeObjectURL(u);
    urls.delete(id);
  }
}

export function guessMime(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    gif: 'image/gif',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    json: 'application/json',
    glb: 'model/gltf-binary',
    gltf: 'model/gltf+json',
    stl: 'model/stl',
    obj: 'model/obj',
    step: 'model/step',
    stp: 'model/step',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    opus: 'audio/ogg',
    wav: 'audio/wav',
    flac: 'audio/flac',
    weba: 'audio/webm',
    ttf: 'font/ttf',
    otf: 'font/otf',
    woff: 'font/woff',
    woff2: 'font/woff2',
  };
  return map[ext] ?? 'application/octet-stream';
}

export const assetResolver = { url: getAssetUrl };
