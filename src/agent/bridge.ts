/**
 * Connection to a local agent through facecast-mcp (mcp/facecast-mcp.mjs). The server
 * listens on 127.0.0.1; this tab long-polls it for commands and posts the results back.
 * The pairing link (#agent=<port>:<token>) is kept for the session, so a reload reconnects,
 * and the server keeps its token between runs, so when the agent app restarts it this tab
 * waits and reconnects by itself. Large data goes as raw bytes; long commands report progress.
 */
import { create } from 'zustand';
import { MCP_SERVER_VERSION, isNewer } from './version';

export type AgentStatus = 'off' | 'connecting' | 'connected' | 'error';

export interface AgentLogEntry {
  at: number;
  method: string;
  ok: boolean;
  note?: string;
}

interface AgentState {
  status: AgentStatus;
  message: string;
  port: number | null;
  log: AgentLogEntry[];
  /** Version of the connected facecast-mcp. */
  serverVersion: string | null;
  /** The connected server is older than the one this editor ships. */
  updateAvailable: boolean;
  /** What the connected server can do (e.g. "share"). */
  features: string[];
  /** Started by an agent app ("mcp") or on its own ("helper"). */
  mode: 'mcp' | 'helper' | null;
}

export const useAgent = create<AgentState>(() => ({ status: 'off', message: '', port: null, log: [], serverVersion: null, updateAvailable: false, features: [], mode: null }));

const KEY = 'facecast.agent';
/** What this editor can do beyond the basic bridge (the server says what it can do in /hello). */
const FEATURES = ['blobs', 'progress', 'share'];
let session: { port: number; token: string; tab: string; abort: AbortController; features: Set<string> } | null = null;

export function parsePairing(text: string): { port: number; token: string } | null {
  const m = /agent=(\d{2,5}):([A-Za-z0-9_-]{8,})/.exec(text);
  return m ? { port: Number(m[1]), token: m[2] } : null;
}

/** Ports facecast-mcp tries, in order (it moves on when one is taken). */
const PORTS = Array.from({ length: 10 }, (_, i) => 47621 + i);
const AUTO_KEY = 'facecast.agent.auto';
/** Another editor tab took over the connection. */
let displaced = false;

export type FindResult = { found: true; mode: 'mcp' | 'helper' } | { found: false; reason: 'none' | 'old' | 'other-editor' | 'no-pair'; editor?: string };

/**
 * Finds facecast running on this computer (the extension installed in an AI app, or the
 * helper) and connects to it, without a link. The first time, the browser may ask to allow
 * this page to reach this computer. Remembered, so later visits connect by themselves.
 */
export async function connectToRunning(): Promise<FindResult> {
  const probe = async (port: number) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/pair`, { signal: ctrl.signal });
      const body = await res.json().catch(() => ({}));
      if (res.ok && typeof body.token === 'string') return { port: Number(body.port) || port, token: body.token as string, mode: body.mode === 'helper' ? ('helper' as const) : ('mcp' as const) };
      if (body.editor) return { reason: 'other-editor' as const, editor: String(body.editor) };
      if (/no-pair/.test(String(body.error))) return { reason: 'no-pair' as const };
      // Servers before 0.6.0 answer every request without a token with "bad token".
      if (res.status === 403) return { reason: 'old' as const };
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  };
  const results = await Promise.all(PORTS.map(probe));
  const hit = results.find((r): r is { port: number; token: string; mode: 'mcp' | 'helper' } => !!r && 'token' in r);
  if (hit) {
    try {
      localStorage.setItem(AUTO_KEY, '1');
    } catch {
      // ignore
    }
    void connectAgent(hit.port, hit.token);
    return { found: true, mode: hit.mode };
  }
  const other = results.find((r) => r && 'reason' in r && r.reason === 'other-editor') as { editor?: string } | undefined;
  if (other) return { found: false, reason: 'other-editor', editor: other.editor };
  if (results.some((r) => r && 'reason' in r && r.reason === 'no-pair')) return { found: false, reason: 'no-pair' };
  if (results.some((r) => r && 'reason' in r && r.reason === 'old')) return { found: false, reason: 'old' };
  return { found: false, reason: 'none' };
}

/** What to tell the user when connectToRunning found nothing usable. */
export function findProblem(r: FindResult): string {
  if (r.found) return '';
  switch (r.reason) {
    case 'old':
      return 'facecast is running on this computer, but it is too old to connect by itself. Update it: download facecast.mcpb under Agent and install it again (or use its link).';
    case 'other-editor':
      return `facecast is running on this computer, but it was set up for ${r.editor}. Open that editor, or make a new facecast.mcpb for this one under Agent.`;
    case 'no-pair':
      return 'facecast is running with --no-pair: connect with the link it printed.';
    default:
      return 'facecast isn\'t running on this computer. Open the AI app that has the facecast extension (it starts facecast), or start the helper, then try again.';
  }
}

/** Connects when the page was opened with a pairing link, or reconnects after a reload. */
export function initAgentFromUrl() {
  // A pairing link opened in a tab that already shows the editor only changes the hash.
  window.addEventListener('hashchange', () => {
    const p = parsePairing(location.hash);
    if (!p) return;
    history.replaceState(null, '', location.pathname + location.search);
    void connectAgent(p.port, p.token);
  });
  let pairing = parsePairing(location.hash);
  if (pairing) {
    history.replaceState(null, '', location.pathname + location.search);
  } else {
    try {
      pairing = parsePairing(sessionStorage.getItem(KEY) ?? '');
    } catch {
      pairing = null;
    }
  }
  if (pairing) void connectAgent(pairing.port, pairing.token);
  else {
    // Connected by itself before: look again (quietly; nothing happens if facecast isn't running).
    let auto: boolean;
    try {
      auto = localStorage.getItem(AUTO_KEY) === '1';
    } catch {
      auto = false;
    }
    if (auto) {
      void connectToRunning();
      // Facecast starts with the AI app: keep looking while not connected.
      setInterval(() => {
        if (!displaced && useAgent.getState().status === 'off' && localStorage.getItem(AUTO_KEY) === '1') void connectToRunning();
      }, 30_000);
    }
  }
}

export function disconnectAgent(message = '', forget = false) {
  session?.abort.abort();
  session = null;
  try {
    sessionStorage.removeItem(KEY);
    // Disconnecting by hand: don't connect by itself next time.
    if (forget) localStorage.removeItem(AUTO_KEY);
  } catch {
    // ignore
  }
  useAgent.setState({ status: 'off', message, port: null, serverVersion: null, updateAvailable: false, features: [], mode: null });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Connects to facecast-mcp and runs its commands until disconnected. While the server is not
 * reachable (not started yet, or restarting with the agent app) it keeps trying quietly.
 */
export async function connectAgent(port: number, token: string) {
  displaced = false;
  session?.abort.abort();
  const s = { port, token, tab: Math.random().toString(36).slice(2), abort: new AbortController(), features: new Set<string>() };
  session = s;
  useAgent.setState({ status: 'connecting', message: `Connecting to the agent on port ${port}…`, port });
  const base = `http://127.0.0.1:${port}`;
  const q = `token=${encodeURIComponent(token)}&tab=${s.tab}`;
  try {
    sessionStorage.setItem(KEY, `agent=${port}:${token}`);
  } catch {
    // ignore
  }
  let failures = 0;
  let hello = true;
  while (session === s) {
    let cmd: { id: number; method: string; params: Record<string, unknown>; event?: Record<string, unknown> } | null = null;
    try {
      if (hello) {
        // (Re)claims the connection for this tab and learns what the server supports.
        const res = await fetch(`${base}/hello?${q}&features=${FEATURES.join(',')}&latest=${MCP_SERVER_VERSION}`, { signal: s.abort.signal });
        if (res.status === 403) {
          const why = (await res.json().catch(() => null))?.error ?? 'The agent refused this editor.';
          if (session === s) disconnectAgent(`${why}. Ask the agent for a new link (open_editor).`);
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const info = await res.json().catch(() => ({}));
        s.features = new Set(Array.isArray(info.features) ? info.features : []);
        hello = false;
        failures = 0;
        const serverVersion = typeof info.version === 'string' ? info.version : '0.1.0';
        // Connected once: on later visits, look for facecast on this computer by itself.
        try {
          localStorage.setItem(AUTO_KEY, '1');
        } catch {
          // ignore
        }
        const updateAvailable = isNewer(MCP_SERVER_VERSION, serverVersion);
        // Servers from 0.4.0 take this editor's tool list, so tools stay current without a reinstall.
        if (s.features.has('catalog')) await sendTools(base, q, s.abort.signal);
        const mode = info.mode === 'helper' ? 'helper' : 'mcp';
        useAgent.setState({
          status: 'connected',
          message: mode === 'helper' ? 'The facecast helper is connected (sharing on the network).' : 'An agent can now read and edit this project.',
          serverVersion,
          updateAvailable,
          features: [...s.features],
          mode,
        });
        // An agent keys things "at the playhead": it must not run while the agent works.
        if (mode === 'mcp') {
          const { usePlayhead } = await import('../state/playhead');
          usePlayhead.setState({ playing: false });
        }
        if (updateAvailable && !updateToastShown) {
          updateToastShown = true;
          const { useUI } = await import('../state/ui');
          useUI.getState().toast(`A newer facecast MCP server is available (${serverVersion} → ${MCP_SERVER_VERSION}). Open Agent to update.`, 'info');
        }
      }
      const res = await fetch(`${base}/next?${q}`, { signal: s.abort.signal });
      if (res.status === 409 || res.status === 403) {
        const why = (await res.json().catch(() => null))?.error ?? 'The agent ended this connection.';
        // Another tab took the connection: this one stays out of the way (no reconnecting by
        // itself, or the two tabs would keep taking it from each other).
        if (res.status === 409) displaced = true;
        if (session === s) disconnectAgent(why);
        return;
      }
      if (res.status === 200) cmd = await res.json();
    } catch {
      if (session !== s) return;
      failures++;
      hello = true;
      // The agent app may be restarting the server: keep trying, gently.
      useAgent.setState({
        status: 'connecting',
        message: failures > 3 ? 'Waiting for the agent… (it reconnects by itself when the agent app starts facecast again)' : 'Lost the agent; retrying…',
      });
      await sleep(Math.min(5000, 300 * failures));
      continue;
    }
    if (!cmd) continue;
    if (cmd.event) {
      // Not a command: news from the helper (people nearby, a project sent to you, live updates).
      const ev = cmd.event;
      void import('../share/share').then((m) => m.onShareEvent(ev));
      continue;
    }
    void run(s, base, q, cmd);
  }
}

let updateToastShown = false;

/** A request to the connected helper (facecast-mcp), e.g. helperFetch('/share/state'). */
export async function helperFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const s = session;
  if (!s || useAgent.getState().status !== 'connected') throw new Error('The facecast helper is not connected.');
  const url = `http://127.0.0.1:${s.port}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(s.token)}&tab=${s.tab}`;
  return fetch(url, { ...init, headers: { 'Content-Type': 'text/plain', ...(init.headers ?? {}) } });
}

/** Gives the server this editor's tools (see src/agent/tools.json). */
async function sendTools(base: string, q: string, signal: AbortSignal) {
  const { default: catalog } = await import('./tools.json');
  const res = await fetch(`${base}/tools?${q}`, { method: 'POST', body: JSON.stringify({ tools: catalog.tools }), headers: { 'Content-Type': 'text/plain' }, signal });
  if (!res.ok) console.warn('facecast-mcp did not take the tool list', res.status);
}

function toBase64(bytes: Uint8Array) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Files the server sent as raw bytes ({$blob}) are fetched before the command runs. */
async function resolveParams(base: string, q: string, params: Record<string, unknown>) {
  const out = { ...params };
  for (const [k, v] of Object.entries(out)) {
    const key = v && typeof v === 'object' ? (v as { $blob?: unknown }).$blob : undefined;
    if (typeof key !== 'string') continue;
    const res = await fetch(`${base}/fetch?${q}&key=${encodeURIComponent(key)}`);
    if (!res.ok) throw new Error(`Could not receive ${k} from the agent (HTTP ${res.status}).`);
    out[k] = new Uint8Array(await res.arrayBuffer());
  }
  return out;
}

/** Binary result fields go as raw bytes when the server takes them, else as base64 text. */
async function packResult(s: NonNullable<typeof session>, base: string, q: string, id: number, result: unknown) {
  if (!result || typeof result !== 'object') return result;
  const out = { ...(result as Record<string, unknown>) };
  for (const [k, v] of Object.entries(out)) {
    if (!(v instanceof Uint8Array)) continue;
    if (s.features.has('blobs')) {
      const res = await fetch(`${base}/blob?${q}&id=${id}&key=${encodeURIComponent(k)}`, {
        method: 'POST',
        body: v as BlobPart,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
      if (!res.ok) throw new Error(`Could not send ${k} to the agent (HTTP ${res.status}).`);
      out[k] = { $blob: k };
    } else out[k] = toBase64(v);
  }
  return out;
}

/** Progress for the agent's client, at most ~4 updates a second. */
function progressReporter(s: NonNullable<typeof session>, base: string, q: string, id: number) {
  if (!s.features.has('progress')) return undefined;
  let last = 0;
  return (done: number, total?: number, message?: string) => {
    const now = performance.now();
    if (now - last < 250 && done !== total) return;
    last = now;
    void fetch(`${base}/progress?${q}&id=${id}`, { method: 'POST', body: JSON.stringify({ done, total, message }), headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
  };
}

async function run(s: NonNullable<typeof session>, base: string, q: string, cmd: { id: number; method: string; params: Record<string, unknown> }) {
  let body: { id: number; ok: boolean; result?: unknown; error?: string };
  let note: string | undefined;
  try {
    const { runAgentCommand } = await import('./commands');
    const params = await resolveParams(base, q, cmd.params ?? {});
    const out = await runAgentCommand(cmd.method, params, progressReporter(s, base, q, cmd.id));
    note = out.note;
    body = { id: cmd.id, ok: true, result: await packResult(s, base, q, cmd.id, out.result) };
  } catch (e) {
    note = (e as Error).message;
    body = { id: cmd.id, ok: false, error: (e as Error).message };
  }
  useAgent.setState((st) => ({ log: [{ at: Date.now(), method: cmd.method, ok: body.ok, note }, ...st.log].slice(0, 40) }));
  if (session !== s) return;
  await fetch(`${base}/result?${q}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
}
