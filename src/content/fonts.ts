/**
 * Uploaded fonts. A font file is a project asset; layers refer to it through a CSS
 * font-family value `"fc-font-<assetId>", system-ui, sans-serif`, so generators can pass
 * the value straight to ctx.font and the fallback shows until the font has loaded.
 */
import type { AssetMeta } from '../types';

const PREFIX = 'fc-font-';
const FONT_RE = /fc-font-([A-Za-z0-9_-]+)/g;

export const isFontFile = (name: string) => /\.(ttf|otf|woff2?)$/i.test(name);
export const isFontAsset = (a: Pick<AssetMeta, 'name' | 'mime'>) => a.mime.startsWith('font/') || isFontFile(a.name);
export const fontFamilyValue = (assetId: string) => `"${PREFIX}${assetId}", system-ui, sans-serif`;

/** Asset ids of uploaded fonts used anywhere in a value (string, object, array). */
export function fontAssetIds(value: unknown): string[] {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return [...s.matchAll(FONT_RE)].map((m) => m[1]);
}

/** Asset id of the uploaded font a value refers to, if any. */
export function fontAssetOf(value: unknown): string | undefined {
  return fontAssetIds(value)[0];
}

export interface FontInfo {
  /** The font has a weight axis (or other axes): every weight is real, not synthesised. */
  variable: boolean;
  /** Its own full name, e.g. "Inter Bold Italic" (TrueType/OpenType files). */
  name?: string;
  italic?: boolean;
}

/** Reads what a font file says about itself (sfnt/WOFF table directory and name table). */
export function fontInfo(bytes: Uint8Array): FontInfo {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12) return { variable: false };
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  const sig = tag(0);
  const tables = new Map<string, number>();
  try {
    if (sig === 'wOFF') {
      const n = v.getUint16(12);
      for (let i = 0; i < n; i++) tables.set(tag(44 + i * 20), -1); // compressed: presence only
    } else if (sig === 'wOF2') {
      // Compressed table directory; variable fonts are told by their axes in the name.
      return { variable: false };
    } else {
      const n = v.getUint16(4);
      for (let i = 0; i < n; i++) tables.set(tag(12 + i * 16), v.getUint32(12 + i * 16 + 8));
    }
  } catch {
    return { variable: false };
  }
  const info: FontInfo = { variable: tables.has('fvar') };
  const at = tables.get('name');
  if (at && at > 0) {
    try {
      const count = v.getUint16(at + 2);
      const strings = at + v.getUint16(at + 4);
      const found = new Map<number, string>();
      for (let i = 0; i < count; i++) {
        const r = at + 6 + i * 12;
        const platform = v.getUint16(r);
        const id = v.getUint16(r + 6);
        const len = v.getUint16(r + 8);
        const off = strings + v.getUint16(r + 10);
        if (![1, 2, 4].includes(id) || found.has(id)) continue;
        let text = '';
        if (platform === 3 || platform === 0) for (let k = 0; k + 1 < len; k += 2) text += String.fromCharCode(v.getUint16(off + k));
        else if (platform === 1) for (let k = 0; k < len; k++) text += String.fromCharCode(bytes[off + k]);
        if (text.trim()) found.set(id, text.trim());
      }
      info.name = found.get(4) ?? [found.get(1), found.get(2)].filter(Boolean).join(' ');
      info.italic = /italic|oblique/i.test(found.get(2) ?? found.get(4) ?? '');
    } catch {
      // unreadable name table: keep the file name
    }
  }
  return info;
}

/** Variable font by file name, for formats whose tables are compressed: "Inter[wght].woff2", "…-Variable…". */
const variableByName = (name: string) => /\[[a-z,]*wght[a-z,]*\]|variable|\bVF\b/i.test(name);

const loaded = new Map<string, Promise<void>>();

/**
 * Registers the document's fonts with the browser (once per asset). onLoaded runs after
 * each font becomes available so text can be redrawn with it. Variable fonts are registered
 * for the whole weight range, so the Weight parameter picks real weights.
 */
export function ensureFonts(assets: AssetMeta[], url: (id: string) => string | undefined, onLoaded: () => void, onError?: (name: string) => void) {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  for (const a of assets) {
    if (!isFontAsset(a) || loaded.has(a.id)) continue;
    const src = url(a.id);
    if (!src) continue;
    const p = fetch(src)
      .then((r) => r.arrayBuffer())
      .then((buf) => {
        const info = fontInfo(new Uint8Array(buf));
        const variable = info.variable || variableByName(a.name);
        return new FontFace(`${PREFIX}${a.id}`, buf, variable ? { weight: '1 1000' } : {}).load();
      })
      .catch(() => new FontFace(`${PREFIX}${a.id}`, `url(${JSON.stringify(src)})`).load())
      .then((f) => {
        document.fonts.add(f);
        onLoaded();
      })
      .catch((e) => {
        console.warn(`Could not load font ${a.name}:`, e);
        onError?.(a.name);
      });
    loaded.set(a.id, p);
  }
}

/** Resolves once every font registered so far has loaded (or failed). Used before export frames. */
export function fontsReady(): Promise<unknown> {
  return Promise.all(loaded.values());
}
