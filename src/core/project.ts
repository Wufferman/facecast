import { Unzip, UnzipInflate, strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { Doc } from '../types';
import { migrateDoc } from './docDefaults';
import { LOCK_FILE, createUnlocker, unlockEntries } from './locked';

export const PROJECT_EXT = '.facecast';
export const PROJECT_FORMAT = 'facecast-project';
/** A project with its history (see state/history): the same zip plus history.json. */
export const HISTORY_EXT = '.facecast-history';

export interface AssetBytes {
  id: string;
  data: Uint8Array;
}

export interface Poster {
  data: Uint8Array;
  /** 'webp' or 'png' (browsers without WebP encoding). */
  ext: string;
}

/**
 * Packs a document and its asset bytes into a single zip archive. An optional poster image
 * goes first and uncompressed, so a viewer can show it as soon as the first bytes of the
 * file arrive (see readLeadingPoster).
 */
export function serializeProject(doc: Doc, assets: AssetBytes[], poster?: Poster, history?: { data: unknown; assetIds: string[] }): Uint8Array {
  const files: Zippable = {};
  if (poster) files[`poster.${poster.ext}`] = [poster.data, { level: 0 }];
  files['project.json'] = strToU8(JSON.stringify({ format: PROJECT_FORMAT, version: doc.version, doc }, null, 2));
  if (history) files['history.json'] = strToU8(JSON.stringify(history.data));
  // A history file also keeps media that only earlier versions use.
  const wanted = new Set([...doc.assets.map((a) => a.id), ...(history?.assetIds ?? [])]);
  // The soundtrack goes last: a streaming viewer can start before it has arrived.
  const late = doc.audio?.assetId ?? null;
  const ordered = [...assets.filter((a) => a.id !== late), ...assets.filter((a) => a.id === late)];
  for (const a of ordered) {
    if (!wanted.has(a.id)) continue;
    // Media is usually already compressed: store it.
    files[`assets/${a.id}`] = [a.data, { level: 0 }];
  }
  return zipSync(files, { level: 6 });
}

/**
 * Reads the poster from the start of a (possibly partially downloaded) project file.
 * Returns null when the file doesn't start with a stored poster entry or more bytes are needed.
 */
export function readLeadingPoster(head: Uint8Array): { data: Uint8Array; mime: string } | null {
  if (head.length < 30) return null;
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (v.getUint32(0, true) !== 0x04034b50) return null;
  const flags = v.getUint16(6, true);
  const method = v.getUint16(8, true);
  const size = v.getUint32(18, true);
  const nameLen = v.getUint16(26, true);
  const extraLen = v.getUint16(28, true);
  if (method !== 0 || flags & 8 || head.length < 30 + nameLen) return null;
  const name = strFromU8(head.subarray(30, 30 + nameLen));
  const m = /^poster\.(webp|png|jpe?g)$/.exec(name);
  if (!m) return null;
  const start = 30 + nameLen + extraLen;
  if (head.length < start + size) return null;
  return { data: head.slice(start, start + size), mime: m[1] === 'png' ? 'image/png' : m[1] === 'webp' ? 'image/webp' : 'image/jpeg' };
}

export const VIEW_ONLY_MESSAGE = "This is a view-only facecast file: it plays in <facecast-viewer>, but it can't be opened for editing. Open the original project instead.";

function projectFromFiles(files: Record<string, Uint8Array>): { doc: Doc; assets: AssetBytes[]; history?: unknown } {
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
  const history = files['history.json'] ? JSON.parse(strFromU8(files['history.json'])) : undefined;
  if (history) {
    // Media only earlier versions use.
    for (const [name, data] of Object.entries(files)) {
      const id = name.startsWith('assets/') ? name.slice(7) : '';
      if (id && !assets.some((a) => a.id === id)) assets.push({ id, data });
    }
  }
  return { doc, assets, history };
}

/** Opens an editable project (the editor). View-only files are refused. */
export function deserializeProject(bytes: Uint8Array): { doc: Doc; assets: AssetBytes[]; history?: unknown } {
  const files = unzipSync(bytes);
  if (files[LOCK_FILE]) throw new Error(VIEW_ONLY_MESSAGE);
  return projectFromFiles(files);
}

/** Opens any project for viewing, including view-only ones (when `host` may play them). */
export async function readProjectForViewing(bytes: Uint8Array, host: string): Promise<{ doc: Doc; assets: AssetBytes[] }> {
  const files = unzipSync(bytes);
  return projectFromFiles(files[LOCK_FILE] ? await unlockEntries(files, host) : files);
}

export interface ProjectStreamHandlers {
  /** The leading poster image, as soon as its bytes are in. */
  onPoster?(data: Uint8Array, mime: string): void;
  /** project.json parsed (the document and its asset list). */
  onProject?(doc: Doc): void;
  /** One asset's bytes. */
  onAsset?(id: string, data: Uint8Array): void;
  /** Reading failed (e.g. a view-only file this site may not play). */
  onError?(error: Error): void;
}

/**
 * Reads a project zip while it downloads and reports each part as soon as it is complete:
 * poster → project.json → assets (soundtrack last). Feed it chunks with push(); throws on
 * malformed zip data, in which case callers fall back to reading the whole file. View-only
 * files are decrypted entry by entry when `host` may play them; parts are still reported in
 * file order.
 */
export function createProjectStream(h: ProjectStreamHandlers, host = '') {
  let doc: Doc | null = null;
  let unlocker: ReturnType<typeof createUnlocker> | null = null;
  let chain: Promise<void> = Promise.resolve();
  let failed = false;
  const handle = (name: string, bytes: Uint8Array) => {
    const poster = /^poster\.(webp|png|jpe?g)$/.exec(name);
    if (poster) h.onPoster?.(bytes, poster[1] === 'png' ? 'image/png' : poster[1] === 'webp' ? 'image/webp' : 'image/jpeg');
    else if (name === 'project.json') {
      const parsed = JSON.parse(strFromU8(bytes));
      if (parsed.format !== PROJECT_FORMAT) throw new Error('Not a facecast project');
      doc = migrateDoc(parsed.doc);
      h.onProject?.(doc);
    } else if (name.startsWith('assets/')) h.onAsset?.(name.slice(7), bytes);
  };
  const enqueue = (name: string, bytes: Uint8Array) => {
    chain = chain.then(async () => {
      if (failed) return;
      try {
        if (name === LOCK_FILE) {
          unlocker = createUnlocker(bytes, host);
          return;
        }
        const plain = unlocker && !name.startsWith('poster.') ? await unlocker.open(name, bytes) : bytes;
        handle(name, plain);
      } catch (e) {
        failed = true;
        h.onError?.(e as Error);
      }
    });
  };
  const unzip = new Unzip((file) => {
    const parts: Uint8Array[] = [];
    file.ondata = (err, data, final) => {
      if (err) throw err;
      parts.push(data);
      if (!final) return;
      let bytes: Uint8Array;
      if (parts.length === 1) bytes = parts[0];
      else {
        bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let o = 0;
        for (const p of parts) {
          bytes.set(p, o);
          o += p.length;
        }
      }
      enqueue(file.name, bytes);
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  return {
    push(chunk: Uint8Array, final = false) {
      unzip.push(chunk, final);
    },
    /** Resolves when every part pushed so far has been handled. */
    settled() {
      return chain;
    },
    get doc() {
      return doc;
    },
  };
}
