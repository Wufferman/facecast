/**
 * Fonts by name: downloads a family from the Google Fonts collection (github.com/google/fonts,
 * whole TTF files; variable fonts carry every weight) or a font file from a URL, so an agent
 * without font files can still use a typeface.
 */

const RAW = 'https://raw.githubusercontent.com/google/fonts/main';
const LICENSE_DIRS = ['ofl', 'apache', 'ufl'] as const;

export interface FontFileEntry {
  style: 'normal' | 'italic';
  weight: number;
  filename: string;
}

export interface FontFamilyMeta {
  name: string;
  license: string;
  fonts: FontFileEntry[];
  /** Weight axis range of a variable font. */
  weightRange?: [number, number];
}

/** The collection's folder for a family: lower case, letters and digits only. */
export const familyDir = (family: string) => family.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Reads the parts of a METADATA.pb that matter here. */
export function parseFontMetadata(text: string): FontFamilyMeta | null {
  const str = (block: string, key: string) => new RegExp(`^\\s*${key}:\\s*"([^"]*)"`, 'm').exec(block)?.[1];
  const num = (block: string, key: string) => Number(new RegExp(`^\\s*${key}:\\s*([\\d.]+)`, 'm').exec(block)?.[1]);
  const blocks = (tag: string) => [...text.matchAll(new RegExp(`^${tag} \\{([\\s\\S]*?)^\\}`, 'gm'))].map((m) => m[1]);
  const fonts = blocks('fonts')
    .map((b) => ({ style: str(b, 'style') === 'italic' ? ('italic' as const) : ('normal' as const), weight: num(b, 'weight') || 400, filename: str(b, 'filename') ?? '' }))
    .filter((f) => f.filename);
  if (!fonts.length) return null;
  const wght = blocks('axes').find((b) => str(b, 'tag') === 'wght');
  const head = text.slice(0, text.search(/^fonts \{/m));
  return {
    name: str(head, 'name') ?? '',
    license: str(head, 'license') ?? '',
    fonts,
    ...(wght ? { weightRange: [num(wght, 'min_value'), num(wght, 'max_value')] as [number, number] } : {}),
  };
}

/**
 * The files to download: a variable font once (it has every weight), else the static file
 * nearest each weight asked for.
 */
export function pickFontFiles(meta: FontFamilyMeta, weights: number[], italic: boolean): FontFileEntry[] {
  const style = italic ? 'italic' : 'normal';
  const pool = meta.fonts.filter((f) => f.style === style);
  if (!pool.length) return [];
  const variable = pool.find((f) => /\[.*\]/.test(f.filename));
  if (variable) return [variable];
  const out: FontFileEntry[] = [];
  for (const w of weights.length ? weights : [400]) {
    const best = pool.reduce((a, b) => (Math.abs(b.weight - w) < Math.abs(a.weight - w) ? b : a));
    if (!out.includes(best)) out.push(best);
  }
  return out;
}

export interface FetchedFont {
  name: string;
  bytes: Uint8Array;
  weight: number;
  italic: boolean;
  variable: boolean;
}

async function get(url: string): Promise<Response | null> {
  try {
    const r = await fetch(url);
    return r.ok ? r : null;
  } catch {
    return null;
  }
}

/** Downloads a Google Fonts family; throws with what to do instead when it can't. */
export async function fetchGoogleFont(family: string, weights: number[], italic: boolean): Promise<{ meta: FontFamilyMeta; files: FetchedFont[] }> {
  const dir = familyDir(family);
  if (!dir) throw new Error('Give a font family name, e.g. "Oswald".');
  let meta: FontFamilyMeta | null = null;
  let base = '';
  for (const lic of LICENSE_DIRS) {
    const r = await get(`${RAW}/${lic}/${dir}/METADATA.pb`);
    if (!r) continue;
    meta = parseFontMetadata(await r.text());
    base = `${RAW}/${lic}/${dir}`;
    if (meta) break;
  }
  if (!meta) throw new Error(`"${family}" was not found in Google Fonts (or it could not be reached). Check the spelling as on fonts.google.com, give a "url" to a .ttf/.otf/.woff/.woff2 file, or import a local font file with import_file.`);
  const picked = pickFontFiles(meta, weights, italic);
  if (!picked.length) throw new Error(`"${meta.name}" has no ${italic ? 'italic' : 'upright'} style.`);
  const files: FetchedFont[] = [];
  for (const f of picked) {
    const r = await get(`${base}/${encodeURIComponent(f.filename)}`);
    if (!r) throw new Error(`Could not download ${f.filename} of "${meta.name}".`);
    files.push({ name: f.filename.replace(/\[.*\]/, '').replace(/\.ttf$/i, '') + '.ttf', bytes: new Uint8Array(await r.arrayBuffer()), weight: f.weight, italic, variable: /\[.*\]/.test(f.filename) });
  }
  return { meta, files };
}

/** Downloads a font file from a URL. */
export async function fetchFontUrl(url: string): Promise<FetchedFont> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url}" is not a URL.`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http(s) URLs can be fetched.');
  const r = await get(u.href);
  if (!r) throw new Error(`Could not download ${u.href} (not found, or the site does not allow it from a web page). Download it and use import_file with its path.`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const tag = String.fromCharCode(...bytes.slice(0, 4));
  const ext = tag === 'wOF2' ? 'woff2' : tag === 'wOFF' ? 'woff' : tag === 'OTTO' ? 'otf' : bytes[0] === 0 && bytes[1] === 1 ? 'ttf' : tag === 'true' ? 'ttf' : null;
  if (!ext) throw new Error(`${u.href} is not a font file (TTF, OTF, WOFF or WOFF2).`);
  const base = decodeURIComponent(u.pathname.split('/').pop() || 'font').replace(/\.[^.]+$/, '') || 'font';
  return { name: `${base}.${ext}`, bytes, weight: 400, italic: false, variable: false };
}
