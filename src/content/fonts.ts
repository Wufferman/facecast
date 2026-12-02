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

const loaded = new Map<string, Promise<void>>();

/**
 * Registers the document's fonts with the browser (once per asset). onLoaded runs after
 * each font becomes available so text can be redrawn with it.
 */
export function ensureFonts(assets: AssetMeta[], url: (id: string) => string | undefined, onLoaded: () => void) {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  for (const a of assets) {
    if (!isFontAsset(a) || loaded.has(a.id)) continue;
    const src = url(a.id);
    if (!src) continue;
    const face = new FontFace(`${PREFIX}${a.id}`, `url(${JSON.stringify(src)})`);
    const p = face
      .load()
      .then((f) => {
        document.fonts.add(f);
        onLoaded();
      })
      .catch((e) => console.warn(`Could not load font ${a.name}:`, e));
    loaded.set(a.id, p);
  }
}

/** Resolves once every font registered so far has loaded (or failed). Used before export frames. */
export function fontsReady(): Promise<unknown> {
  return Promise.all(loaded.values());
}
