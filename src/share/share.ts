/**
 * Sharing with people on the same network, through the facecast helper (mcp/facecast-mcp.mjs)
 * running on each computer. Send someone a copy of the project, hand it over (they continue,
 * you watch), or watch someone work live. The helpers do the networking; this module keeps
 * what the helper reports, sends the project when someone watches, and applies what arrives.
 */
import { create } from 'zustand';
import { helperFetch, useAgent } from '../agent/bridge';
import { useDoc } from '../state/store';
import { asAuthor, asAuthorSync } from '../state/history';
import { usePlayhead } from '../state/playhead';
import { useUI } from '../state/ui';
import type { Doc } from '../types';

export interface SharePeer {
  id: string;
  name: string;
  address: string;
  version: string;
  online: boolean;
}

export interface ShareState {
  on: boolean;
  id: string;
  name: string;
  /** Where others can reach this computer (for "add by address"). */
  addresses: string[];
  peers: SharePeer[];
  /** Projects offered to you. */
  incoming: { id: string; from: string; title: string; size: number; mode: 'copy' | 'handover' }[];
  /** People who ask to watch you, or (while watching you) to take over. */
  requests: { id: string; from: string; kind: 'follow' | 'takeover' }[];
  /** People watching you. */
  followers: { id: string; peer: string; name: string }[];
  /** The person you watch. */
  following: { id: string; name: string } | null;
  /** Your requests that wait for an answer. */
  waiting: { peer: string; kind: string }[];
}

export const useShare = create<ShareState>(() => ({
  on: false,
  id: '',
  name: '',
  addresses: [],
  peers: [],
  incoming: [],
  requests: [],
  followers: [],
  following: null,
  waiting: [],
}));

/** The connected helper can share (facecast-mcp 0.5.0 or newer). */
export const canShare = () => {
  const a = useAgent.getState();
  return a.status === 'connected' && a.features.includes('share');
};

const toast = (text: string, kind: 'info' | 'success' | 'error' = 'info') => useUI.getState().toast(text, kind);

async function call<T = Record<string, unknown>>(path: string, body?: unknown, raw?: Uint8Array): Promise<T> {
  const res = await helperFetch(path, { method: body === undefined && !raw ? 'GET' : 'POST', body: raw ? (raw as BlobPart) : body === undefined ? undefined : JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
  return out as T;
}

function setState(s: Partial<ShareState>) {
  useShare.setState({
    on: !!s.on,
    id: s.id ?? '',
    name: s.name ?? '',
    addresses: s.addresses ?? [],
    peers: s.peers ?? [],
    incoming: s.incoming ?? [],
    requests: s.requests ?? [],
    followers: s.followers ?? [],
    following: s.following ?? null,
    waiting: s.waiting ?? [],
  });
  updateBroadcast();
}

export async function refreshShare() {
  if (canShare()) setState(await call<ShareState>('/share/state'));
}

export async function setSharing(on: boolean, name?: string) {
  setState(await call<ShareState>('/share/config', { on, name }));
}

export async function addPeer(address: string) {
  setState(await call<ShareState>('/share/add', { address }));
}

const peerName = (id: string) => useShare.getState().peers.find((p) => p.id === id)?.name ?? 'them';

/**
 * Sends the project: a copy, or handing it over (they continue editing, you watch). With
 * `withHistory` it goes with its history, which continues on their side.
 */
export async function sendProject(peer: string, mode: 'copy' | 'handover', takeover?: string, withHistory = true) {
  const { projectBytes } = await import('../actions');
  const bytes = await projectBytes({ withHistory });
  const title = useDoc.getState().doc.name || 'Untitled';
  const q = new URLSearchParams({ peer, mode, title, ...(takeover ? { takeover } : {}) });
  await call(`/share/send?${q}`, undefined, bytes);
  if (!takeover) toast(`Sent "${title}" to ${peerName(peer)}. It opens when they accept.`, 'success');
}

export async function answerOffer(id: string, accept: boolean) {
  await call('/share/answer', { id, accept });
  if (accept) useUI.getState().set({ loading: 'Receiving the project…' });
}

export async function requestFollow(peer: string) {
  await call('/share/follow', { peer });
  toast(`Asked ${peerName(peer)}. You'll see their project once they agree.`);
}

export async function requestTakeover() {
  await call('/share/takeover', {});
}

export async function answerRequest(id: string, accept: boolean) {
  const r = await call<{ takeover: { peer: string; requestId: string } | null }>('/share/request-answer', { id, accept });
  // Letting someone take over: hand them the project as it is now.
  if (r.takeover) await sendProject(r.takeover.peer, 'handover', r.takeover.requestId);
}

export async function stopFollowing() {
  await call('/share/unfollow', {});
}

export async function stopFollower(id: string) {
  await call('/share/stop-follower', { id });
}

// ---------------------------------------------------------------- events from the helper

async function fetchBytes(key: string) {
  const res = await helperFetch(`/fetch?key=${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** The last project JSON applied while watching (unchanged ones are skipped). */
let lastLive = '';

export async function onShareEvent(ev: Record<string, unknown>) {
  try {
    switch (ev.type) {
      case 'state':
        setState(ev as Partial<ShareState>);
        break;
      case 'notice':
        toast(String(ev.text), (ev.kind as 'info') ?? 'info');
        break;
      case 'open': {
        const { loadProjectBytes } = await import('../actions');
        const bytes = await fetchBytes(String(ev.key));
        await loadProjectBytes(bytes, { message: `Received “${String(ev.title)}” from ${String(ev.from)}` });
        lastLive = '';
        useUI.getState().set({ loading: null });
        toast(ev.mode === 'handover' ? `"${String(ev.title)}" is yours to edit now; ${String(ev.from)} watches.` : `Opened "${String(ev.title)}" from ${String(ev.from)}.`, 'success');
        break;
      }
      case 'live-project': {
        const { loadProjectBytes } = await import('../actions');
        const bytes = await fetchBytes(String(ev.key));
        const from = useShare.getState().following?.name ?? 'Someone';
        await asAuthor({ kind: 'person', name: from }, () => loadProjectBytes(bytes, { keepHistory: true }));
        lastLive = '';
        syncPlayhead(Number(ev.time) || 0, !!ev.playing);
        break;
      }
      case 'live':
        if (typeof ev.doc === 'string' && ev.doc !== lastLive) {
          lastLive = ev.doc;
          applyDoc(JSON.parse(ev.doc) as Doc);
        }
        syncPlayhead(Number(ev.time) || 0, !!ev.playing);
        break;
      case 'follow-ended':
        lastLive = '';
        break;
    }
  } catch (e) {
    useUI.getState().set({ loading: null });
    toast(`Sharing: ${(e as Error).message}`, 'error');
  }
}

function applyDoc(doc: Doc) {
  const from = useShare.getState().following?.name ?? 'Someone';
  // Their edits continue the history here, credited to them.
  asAuthorSync({ kind: 'person', name: from }, () => useDoc.getState().load(doc, { keepHistory: true }));
  const ui = useUI.getState();
  if (ui.selectedSurfaceId && !doc.surfaces.some((s) => s.id === ui.selectedSurfaceId)) ui.selectSurface(doc.surfaces[0]?.id ?? null);
  if (ui.selectedObjectId && !doc.objects.some((o) => o.id === ui.selectedObjectId)) ui.set({ selectedObjectId: null });
}

function syncPlayhead(time: number, playing: boolean) {
  const ph = usePlayhead.getState();
  if (ph.playing !== playing) usePlayhead.setState({ playing });
  if (!playing || Math.abs(ph.time - time) > 0.35) ph.setTime(time);
}

// ---------------------------------------------------------------- sending to those who watch

let unsubscribe: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let tick: ReturnType<typeof setInterval> | undefined;
let sentAssets: string | null = null;
let sentDoc: Doc | null = null;
let sending = false;
let again = false;

function updateBroadcast() {
  const watched = useShare.getState().followers.length > 0;
  if (watched && !unsubscribe) {
    sentAssets = null;
    sentDoc = null;
    const a = useDoc.subscribe((s, p) => s.doc !== p.doc && schedule());
    const b = usePlayhead.subscribe((s, p) => (s.playing !== p.playing || (!s.playing && s.time !== p.time)) && schedule());
    tick = setInterval(() => usePlayhead.getState().playing && schedule(), 1000);
    unsubscribe = () => {
      a();
      b();
      clearInterval(tick);
    };
    schedule();
  } else if (!watched && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
    clearTimeout(timer);
  }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => void push(), 120);
}

async function push() {
  if (sending) {
    again = true;
    return;
  }
  sending = true;
  try {
    const doc = useDoc.getState().doc;
    const ph = usePlayhead.getState();
    const assets = doc.assets
      .map((a) => a.id)
      .sort()
      .join(',');
    if (assets !== sentAssets) {
      // New media (a model, a video): send the whole project once.
      const { projectBytes } = await import('../actions');
      const bytes = await projectBytes();
      const q = new URLSearchParams({ time: String(ph.time), playing: ph.playing ? '1' : '0', title: doc.name });
      await call(`/share/live-project?${q}`, undefined, bytes);
      sentAssets = assets;
    } else {
      await call('/share/live', { doc: doc !== sentDoc ? JSON.stringify(doc) : undefined, time: ph.time, playing: ph.playing, title: doc.name });
    }
    sentDoc = doc;
  } catch {
    // The helper is gone or restarting; the next change tries again.
  } finally {
    sending = false;
    if (again) {
      again = false;
      schedule();
    }
  }
}

// Forget the network state when the helper goes away; ask again when it is back.
useAgent.subscribe((s, p) => {
  if (s.status === p.status && s.features === p.features) return;
  if (canShare()) void refreshShare().catch(() => undefined);
  else if (s.status !== 'connected') setState({});
});
