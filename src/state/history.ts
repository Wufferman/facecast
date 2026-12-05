/**
 * Version history of the open project, like a git log: every change becomes an entry with
 * who made it (you, a connected agent, the AI dialog, someone you watch), what changed and
 * when. Any entry can be taken back on its own (like `git revert`: later work is kept), or the
 * whole project restored to how it was then (as a new entry, so nothing is lost).
 *
 * Changes in quick succession by the same author form one entry; each agent command is its
 * own. Versions share structure in memory and are stored as patches (IndexedDB), so the
 * history survives a reload. Opening another project starts a new history.
 */
import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { loadListeners, newUndoStep, useDoc } from './store';
import { applyDoc, diffDoc, merge3, type DocPatch } from '../core/docMerge';
import { migrateDoc } from '../core/docDefaults';
import type { Doc } from '../types';

export type AuthorKind = 'you' | 'agent' | 'ai' | 'person' | 'system';
export interface Author {
  kind: AuthorKind;
  /** A person's name, or what the change was ("Undo", "Applying a setup"). */
  name?: string;
}

export interface Commit {
  id: string;
  at: number;
  author: Author;
  message: string;
  /** Readable places that changed ("surfaces › Screen › layers › Title › opacity"). */
  changes: string[];
  doc: Doc;
  /** The project before this change (null for the first entry). */
  parent: Doc | null;
  /** The message was set on purpose (restore, take back) and is kept. */
  fixed?: boolean;
}

interface HistoryState {
  commits: Commit[];
}

export const useHistory = create<HistoryState>(() => ({ commits: [] }));

const MAX = 300;
const GROUP_MS = 1500;
const KEY = 'facecast.autosave.history';

let author: Author = { kind: 'you' };
let pending: { author: Author; base: Doc; last: Doc; timer: ReturnType<typeof setTimeout> } | null = null;
let seq = 0;
/** Set while an agent's atomic batch runs: all its changes become one entry by this author. */
let held: Author | null = null;
const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Changes made while fn runs are credited to `who` (and kept apart from others' changes). */
export async function asAuthor<T>(who: Author, fn: () => T | Promise<T>): Promise<T> {
  commitPending();
  const prev = author;
  author = held ?? who;
  try {
    return await fn();
  } finally {
    commitPending();
    author = prev;
  }
}

/** All changes until holdHistory(null) form one entry by `who` (an agent's atomic batch). */
export function holdHistory(who: Author | null) {
  if (who) {
    commitPending();
    held = who;
    author = who;
  } else {
    held = null;
    commitPending();
  }
}

export function asAuthorSync<T>(who: Author, fn: () => T): T {
  commitPending();
  const prev = author;
  author = who;
  try {
    return fn();
  } finally {
    commitPending();
    author = prev;
  }
}

const sameAuthor = (a: Author, b: Author) => a.kind === b.kind && a.name === b.name;

function onChange(doc: Doc, prev: Doc) {
  if (pending && !sameAuthor(pending.author, author)) commitPending();
  if (!pending) pending = { author, base: prev, last: doc, timer: setTimeout(commitPending, GROUP_MS) };
  else {
    pending.last = doc;
    clearTimeout(pending.timer);
    pending.timer = setTimeout(commitPending, GROUP_MS);
  }
}

/** Turns the changes made so far into an entry (called before reading the history). */
export function commitPending() {
  const p = pending;
  if (!p || held) return;
  pending = null;
  clearTimeout(p.timer);
  if (p.last === p.base) return;
  // The entry exists right away (so the order is right); what changed is filled in a moment later.
  const id = newId();
  push({ id, at: Date.now(), author: p.author, message: summary(p.author, []), changes: [], doc: p.last, parent: p.base });
  const done = describe(p.base, p.last).then((changes) =>
    useHistory.setState((s) => {
      if (!changes.length) return { commits: s.commits.filter((c) => c.id !== id) };
      return { commits: s.commits.map((c) => (c.id === id ? { ...c, changes, message: c.fixed ? c.message : summary(p.author, changes) } : c)) };
    }),
  );
  describing.add(done);
  void done.finally(() => describing.delete(done));
}

/** Entries whose description (message, what changed) is still being worked out. */
const describing = new Set<Promise<unknown>>();

/** Commits pending changes and waits until every entry has its message: before saving or sending the history. */
export async function historySettled() {
  commitPending();
  while (describing.size) await Promise.allSettled([...describing]);
}

function push(c: Commit) {
  useHistory.setState((s) => {
    const commits = [...s.commits, c];
    return { commits: commits.length > MAX ? commits.slice(commits.length - MAX) : commits };
  });
  schedulePersist();
}

/** Starts a new history for a project (opened, or continued without a saved history). */
export function startNewHistory(doc: Doc, message: string) {
  commitPending();
  useHistory.setState({ commits: [{ id: newId(), at: Date.now(), author: { kind: 'system' }, message, changes: [], doc, parent: null }] });
  schedulePersist();
}

/** What changed, readably, by names (falls back to the raw structure). */
async function describe(a: Doc, b: Doc): Promise<string[]> {
  const [{ docToSetup }, { diffSetup, changedPaths }] = await Promise.all([import('../core/setup'), import('../core/setupMerge')]);
  const d = diffSetup(docToSetup(a), docToSetup(b));
  if (d) return changedPaths(d);
  const raw = diffDoc(a, b);
  return raw ? rawPaths(raw, b) : [];
}

function rawPaths(p: DocPatch, at: unknown, prefix: string[] = [], out: string[] = []): string[] {
  if (out.length > 40) return out;
  if ('$o' in p) for (const [k, sub] of Object.entries(p.$o)) rawPaths(sub, (at as Record<string, unknown>)?.[k], [...prefix, k], out);
  else if ('$l' in p) {
    const list = Array.isArray(at) ? (at as { id: string; name?: string }[]) : [];
    for (const [id, sub] of Object.entries(p.$l.items)) rawPaths(sub, list.find((x) => x.id === id), [...prefix, list.find((x) => x.id === id)?.name ?? id], out);
    if (!Object.keys(p.$l.items).length) out.push([...prefix, '(order)'].join(' › '));
  } else out.push(prefix.join(' › ') || '(project)');
  return out;
}

const WHO: Record<AuthorKind, string> = { you: 'You', agent: 'Agent', ai: 'AI setup', person: 'Someone', system: 'facecast' };
export const authorLabel = (a: Author) => (a.kind === 'person' ? (a.name ?? 'Someone') : WHO[a.kind]);

function summary(a: Author, changes: string[]): string {
  const prefix = a.kind !== 'person' && a.name ? `${a.name}: ` : '';
  if (!changes.length) return `${prefix}changes`;
  const short = (path: string) => path.split(' › ').slice(-3).join(' › ');
  const head = changes.slice(0, 2).map(short).join(', ');
  return `${prefix}${head}${changes.length > 2 ? ` and ${changes.length - 2} more` : ''}`;
}

// ---------------------------------------------------------------- recording

let started = false;
/** Starts recording (once): every change of the document goes into the history. */
export function startHistory() {
  if (started) return;
  started = true;
  useDoc.subscribe((s, p) => {
    if (loading) {
      loading = false;
      return;
    }
    if (s.doc !== p.doc) onChange(s.doc, p.doc);
  });
  loadListeners.add((doc, opts) => {
    // The load's own change of the document is recorded here, not by the subscription.
    loading = true;
    const prev = useDoc.getState().doc;
    if (opts.keepHistory) {
      if (doc !== prev && useHistory.getState().commits.length) onChange(doc, prev);
      return;
    }
    // Another project: a new history, starting with how it was opened.
    startNewHistory(doc, opts.message ?? `Opened “${doc.name || 'Untitled'}”`);
  });
}
let loading = false;

// ---------------------------------------------------------------- going back

/** The commit's project, as of now (the newest is the current project). */
export function findCommit(id: string): Commit | undefined {
  commitPending();
  return useHistory.getState().commits.find((c) => c.id === id);
}

/** Brings the whole project back to how it was after this entry (one undoable change). */
export function restoreVersion(id: string, who: Author = { kind: 'you' }): { message: string } {
  const c = findCommit(id);
  if (!c) throw new Error('That version is no longer in the history.');
  newUndoStep();
  const message = `Restored the version “${c.message}”`;
  asAuthorSync({ ...who, name: who.kind === 'person' ? who.name : 'Restore' }, () => useDoc.getState().replace(structuredClone(c.doc)));
  rename(message);
  return { message };
}

/** Takes back just this entry's change, keeping everything done after it (like git revert). */
export function revertChange(id: string, who: Author = { kind: 'you' }): { message: string; conflicts: string[] } {
  const c = findCommit(id);
  if (!c) throw new Error('That change is no longer in the history.');
  if (!c.parent) throw new Error('This is where the history starts; restore a later version instead.');
  const conflicts: string[] = [];
  const merged = merge3(c.doc, useDoc.getState().doc, c.parent, [], conflicts) as Doc;
  const message = `Took back “${c.message}”${conflicts.length ? ` (${conflicts.length} later edit${conflicts.length === 1 ? '' : 's'} kept)` : ''}`;
  if (merged === useDoc.getState().doc || JSON.stringify(merged) === JSON.stringify(useDoc.getState().doc)) return { message: 'Nothing to take back: those changes are already gone.', conflicts };
  newUndoStep();
  asAuthorSync({ ...who, name: who.kind === 'person' ? who.name : 'Take back' }, () => useDoc.getState().replace(merged));
  rename(message);
  return { message, conflicts };
}

/** Gives the newest entry a clearer message (restore, take back). */
function rename(message: string) {
  useHistory.setState((s) => {
    const last = s.commits[s.commits.length - 1];
    return last ? { commits: [...s.commits.slice(0, -1), { ...last, message, fixed: true }] } : s;
  });
  schedulePersist();
}

// ---------------------------------------------------------------- kept between reloads

export interface StoredHistory {
  v: 1;
  base: Doc;
  entries: { id: string; at: number; author: Author; message: string; changes: string[]; fixed?: boolean; patch: DocPatch | null }[];
  /** Media types of assets only earlier versions use (in history files). */
  mimes?: Record<string, string>;
}

/** The history as patches (small), for IndexedDB and history files. */
export function exportHistory(): StoredHistory | null {
  commitPending();
  const commits = useHistory.getState().commits;
  if (!commits.length) return null;
  const base = commits[0].parent ?? commits[0].doc;
  let prev: Doc = base;
  const entries = commits.map((c) => {
    const patch = diffDoc(prev, c.doc);
    prev = c.doc;
    return { id: c.id, at: c.at, author: c.author, message: c.message, changes: c.changes.slice(0, 60), fixed: c.fixed, patch };
  });
  return { v: 1, base, entries };
}

/** Every asset any version uses (id → media type), for history files. */
export function historyAssets(): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of useHistory.getState().commits) for (const d of [c.parent, c.doc]) for (const a of d?.assets ?? []) out.set(a.id, a.mime);
  return out;
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => void persist(), 1500);
}

async function persist() {
  const h = exportHistory();
  if (!h) return;
  try {
    await idbSet(KEY, h);
  } catch (e) {
    console.warn('Could not save the history', e);
  }
}

/**
 * Takes a stored history as this project's. Versions are migrated like a loaded project, so
 * the newest equals `current` when nothing happened after the history was stored; otherwise
 * the difference becomes one more entry. `note` adds an entry saying where it came from.
 */
export async function importHistory(s: StoredHistory, current: Doc, note?: string): Promise<boolean> {
  if (!s || s.v !== 1 || !s.entries?.length || !s.base) return false;
  commitPending();
  let raw: Doc = s.base;
  let prev: Doc | null = null;
  const commits: Commit[] = s.entries.map((e) => {
    raw = applyDoc(raw, e.patch) as Doc;
    const doc = migrateDoc(raw);
    const c = { ...e, doc, parent: !e.patch ? null : (prev ?? migrateDoc(s.base)) };
    prev = doc;
    return c;
  });
  const last = commits[commits.length - 1];
  // Key order can differ after loading; compare by content.
  const changes = diffDoc(last.doc, current) ? await describe(last.doc, current) : [];
  if (!changes.length) commits[commits.length - 1] = { ...last, doc: current };
  else commits.push({ id: newId(), at: Date.now(), author: { kind: 'system' }, message: 'Last changes before closing', changes, doc: current, parent: last.doc });
  if (note) commits.push({ id: newId(), at: Date.now(), author: { kind: 'system' }, message: note, changes: [], doc: current, parent: null, fixed: true });
  useHistory.setState({ commits: commits.length > MAX ? commits.slice(commits.length - MAX) : commits });
  schedulePersist();
  return true;
}

/** Restores the history saved with the autosave. */
export async function restoreHistory(current: Doc): Promise<boolean> {
  try {
    const s = (await idbGet(KEY)) as StoredHistory | undefined;
    return s ? await importHistory(s, current) : false;
  } catch (e) {
    console.warn('Could not restore the history', e);
    return false;
  }
}
