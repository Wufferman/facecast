/**
 * View-only ("locked") .facecast files: a project that <facecast-viewer> plays but the editor
 * refuses to open. The zip keeps its layout (poster first, soundtrack last, so it still loads
 * in stages), but project.json and every asset are AES-GCM encrypted, and a locked.json entry
 * says how. The poster stays readable: it is only a preview.
 *
 * Honest limits: a browser has to decode whatever it shows, and this code is open source, so a
 * determined person can still recover the content (as with any 3D model shown on the web). It
 * stops the easy paths: unzipping the file, or opening it in facecast to edit and re-publish.
 *
 * Optional site lock: `domains` limits where the file plays. They are mixed into the key, so
 * editing the list in locked.json makes decryption fail.
 */
import { deflateSync, inflateSync, strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
// Pure-JS AES-GCM and HKDF: WebCrypto's crypto.subtle only exists on HTTPS pages and localhost,
// and view-only files must also play on plain-HTTP sites.
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const LOCK_FILE = 'locked.json';
export const LOCK_FORMAT = 'facecast-locked';

export interface LockInfo {
  format: typeof LOCK_FORMAT;
  version: 1;
  /** Random per file (base64). */
  salt: string;
  /** Sites the file plays on (and their subdomains); empty = anywhere. */
  domains: string[];
}

export interface PublishSettings {
  /** Viewer copies are saved view-only (locked). */
  viewOnly: boolean;
  /** With viewOnly: only play on these sites. Empty = anywhere. */
  domains: string[];
}

/** Not a secret — the key also depends on each file's salt and site list. */
const PEPPER = strToU8('facecast view-only project v1');

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** "https://www.Example.com/page" → "www.example.com"; blank and invalid entries are dropped. */
export function normalizeDomains(list: string[] | string): string[] {
  const items = typeof list === 'string' ? list.split(/[\s,]+/) : list;
  const out = new Set<string>();
  for (const raw of items) {
    const s = raw.trim().toLowerCase();
    if (!s) continue;
    let host: string;
    try {
      host = new URL(s.includes('://') ? s : `https://${s}`).hostname;
    } catch {
      continue;
    }
    if (/^[a-z0-9.-]+$/.test(host) && host.includes('.')) out.add(host.replace(/^\.+|\.+$/g, ''));
  }
  return [...out].sort();
}

/** Whether a page on `host` may play a file locked to `domains`. Local testing always works. */
export function hostAllowed(domains: string[], host: string): boolean {
  if (!domains.length) return true;
  const h = host.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost')) return true;
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

type Key = Uint8Array;

function deriveKey(info: LockInfo): Key {
  return hkdf(sha256, PEPPER, unb64(info.salt), strToU8(`domains:${info.domains.join(',')}`), 32);
}

function seal(key: Key, data: Uint8Array): Uint8Array {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = gcm(key, iv).encrypt(data);
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

function open(key: Key, data: Uint8Array): Uint8Array {
  try {
    return gcm(key, data.subarray(0, 12)).decrypt(data.subarray(12));
  } catch {
    throw new Error('This view-only facecast file is damaged or was changed after it was saved.');
  }
}

export function isLockedEntries(names: Iterable<string>) {
  for (const n of names) if (n === LOCK_FILE) return true;
  return false;
}

/** Turns a (viewer) project zip into a view-only one. */
export async function lockProject(zip: Uint8Array, domains: string[] = []): Promise<Uint8Array> {
  const files = unzipSync(zip);
  if (files[LOCK_FILE]) return zip;
  const info: LockInfo = { format: LOCK_FORMAT, version: 1, salt: b64(crypto.getRandomValues(new Uint8Array(16))), domains: normalizeDomains(domains) };
  const key = deriveKey(info);
  const out: Zippable = {};
  const names = Object.keys(files);
  // The poster stays first and readable; locked.json comes before anything encrypted.
  for (const n of names.filter((x) => x.startsWith('poster.'))) out[n] = [files[n], { level: 0 }];
  out[LOCK_FILE] = strToU8(JSON.stringify(info));
  for (const n of names) {
    if (n.startsWith('poster.')) continue;
    // JSON compresses well; do that before encrypting (ciphertext does not compress).
    const data = n === 'project.json' ? deflateSync(files[n], { level: 9 }) : files[n];
    out[n] = [seal(key, data), { level: 0 }];
  }
  return zipSync(out);
}

/**
 * Opens the entries of a locked file one by one (for streaming): call with locked.json first,
 * then each encrypted entry. Throws when this site may not play the file.
 */
export function createUnlocker(lockJson: Uint8Array, host: string) {
  const info = JSON.parse(strFromU8(lockJson)) as LockInfo;
  if (info.format !== LOCK_FORMAT) throw new Error('Unknown view-only format.');
  if (!hostAllowed(info.domains ?? [], host)) throw new Error(`This facecast file is locked to ${info.domains.join(', ')} and can't play on ${host}.`);
  const key = deriveKey(info);
  return {
    info,
    async open(name: string, data: Uint8Array): Promise<Uint8Array> {
      const plain = open(key, data);
      return name === 'project.json' ? inflateSync(plain) : plain;
    },
  };
}

/** Decrypts a whole locked zip into an ordinary project zip's entries. */
export async function unlockEntries(files: Record<string, Uint8Array>, host: string): Promise<Record<string, Uint8Array>> {
  const u = createUnlocker(files[LOCK_FILE], host);
  const out: Record<string, Uint8Array> = {};
  for (const [n, data] of Object.entries(files)) {
    if (n === LOCK_FILE) continue;
    out[n] = n.startsWith('poster.') ? data : await u.open(n, data);
  }
  return out;
}
