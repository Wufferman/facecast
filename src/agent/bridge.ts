/**
 * Connection to a local agent through facecast-mcp (mcp/facecast-mcp.mjs). The server
 * listens on 127.0.0.1; this tab long-polls it for commands and posts the results back.
 * The pairing link (#agent=<port>:<token>) is kept for the session, so a reload reconnects.
 */
import { create } from 'zustand';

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
}

export const useAgent = create<AgentState>(() => ({ status: 'off', message: '', port: null, log: [] }));

const KEY = 'facecast.agent';
let session: { port: number; token: string; tab: string; abort: AbortController } | null = null;

export function parsePairing(text: string): { port: number; token: string } | null {
  const m = /agent=(\d{2,5}):([A-Za-z0-9_-]{8,})/.exec(text);
  return m ? { port: Number(m[1]), token: m[2] } : null;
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
}

export function disconnectAgent(message = '') {
  session?.abort.abort();
  session = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
  useAgent.setState({ status: 'off', message, port: null });
}

export async function connectAgent(port: number, token: string) {
  session?.abort.abort();
  const s = { port, token, tab: Math.random().toString(36).slice(2), abort: new AbortController() };
  session = s;
  useAgent.setState({ status: 'connecting', message: `Connecting to the agent on port ${port}…`, port });
  const base = `http://127.0.0.1:${port}`;
  const q = `token=${encodeURIComponent(token)}&tab=${s.tab}`;
  try {
    const res = await fetch(`${base}/hello?${q}`, { signal: s.abort.signal });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
  } catch (e) {
    if (session !== s) return;
    useAgent.setState({ status: 'error', message: `Could not reach the agent: ${(e as Error).message}. Is facecast-mcp still running? Ask the agent for a new link (open_editor).` });
    return;
  }
  try {
    sessionStorage.setItem(KEY, `agent=${port}:${token}`);
  } catch {
    // ignore
  }
  useAgent.setState({ status: 'connected', message: 'An agent can now read and edit this project.' });
  let failures = 0;
  while (session === s) {
    let cmd: { id: number; method: string; params: Record<string, unknown> } | null = null;
    try {
      const res = await fetch(`${base}/next?${q}`, { signal: s.abort.signal });
      if (res.status === 409 || res.status === 403) {
        const why = (await res.json().catch(() => null))?.error ?? 'The agent ended this connection.';
        if (session === s) disconnectAgent(why);
        return;
      }
      if (res.status === 200) cmd = await res.json();
      if (failures) useAgent.setState({ status: 'connected', message: 'Reconnected.' });
      failures = 0;
    } catch {
      if (session !== s) return;
      failures++;
      useAgent.setState({ status: 'connecting', message: 'Lost the agent; retrying…' });
      if (failures > 30) {
        useAgent.setState({ status: 'error', message: 'The agent stopped (facecast-mcp is not running).' });
        session = null;
        return;
      }
      await new Promise((r) => setTimeout(r, Math.min(5000, 500 * failures)));
      continue;
    }
    if (!cmd) continue;
    void run(s, base, q, cmd);
  }
}

async function run(s: NonNullable<typeof session>, base: string, q: string, cmd: { id: number; method: string; params: Record<string, unknown> }) {
  let body: { id: number; ok: boolean; result?: unknown; error?: string };
  let note: string | undefined;
  try {
    const { runAgentCommand } = await import('./commands');
    const out = await runAgentCommand(cmd.method, cmd.params ?? {});
    note = out.note;
    body = { id: cmd.id, ok: true, result: out.result };
  } catch (e) {
    note = (e as Error).message;
    body = { id: cmd.id, ok: false, error: (e as Error).message };
  }
  useAgent.setState((st) => ({ log: [{ at: Date.now(), method: cmd.method, ok: body.ok, note }, ...st.log].slice(0, 40) }));
  if (session !== s) return;
  await fetch(`${base}/result?${q}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
}
