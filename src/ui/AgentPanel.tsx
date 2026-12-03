import { useEffect, useState } from 'react';
import { MCP_SERVER_VERSION } from '../agent/version';
import { connectAgent, connectToRunning, disconnectAgent, findProblem, parsePairing, useAgent } from '../agent/bridge';
import { useUI } from '../state/ui';
import { Icon } from './icons';
import { downloadBlob } from '../export/download';

const SERVER_FILE = 'facecast-mcp.mjs';

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    useUI.getState().toast('Copied', 'success');
  } catch {
    useUI.getState().toast('Could not copy — select the text instead', 'error');
  }
}

export function Snippet({ text, testId }: { text: string; testId?: string }) {
  return (
    <div className="agent-snippet">
      <pre data-testid={testId}>{text}</pre>
      <button className="icon-btn" title="Copy" aria-label="Copy" onClick={() => copy(text)}>
        <Icon name="copy" size={14} />
      </button>
    </div>
  );
}

/**
 * Connects to facecast already running on this computer (the extension in an AI app, or the
 * helper), without a link.
 */
export function ConnectRunning({ label = 'Connect', testId = 'agent-find' }: { label?: string; testId?: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const find = async () => {
    setBusy(true);
    setProblem('');
    try {
      setProblem(findProblem(await connectToRunning()));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={() => void find()} data-testid={testId}>
          <Icon name="plug" /> {busy ? 'Looking…' : label}
        </button>
      </div>
      {problem && (
        <p className="share-warn small" data-testid={`${testId}-problem`}>
          {problem}
        </p>
      )}
    </>
  );
}

/** Top-bar button: shows whether a local agent is connected and opens the connection panel. */
export function AgentButton() {
  const status = useAgent((s) => s.status);
  const update = useAgent((s) => s.updateAvailable);
  const [open, setOpen] = useState(false);
  const mode = useAgent((s) => s.mode);
  const label = status === 'connected' ? (mode === 'helper' ? 'Helper connected' : 'Agent connected') : status === 'connecting' ? 'Connecting…' : 'Agent';
  return (
    <>
      <button className={`btn agent-btn ${status}`} onClick={() => setOpen(true)} title="Let a local AI agent (an MCP client) work directly in this editor" data-testid="agent-open">
        <span className="agent-dot" aria-hidden /> <Icon name="plug" /> <span className="tb-label tb-status">{label}</span>
        {update && <span className="update-pip" title="A newer facecast MCP server is available" aria-label="update available" />}
      </button>
      {open && <AgentDialog onClose={() => setOpen(false)} />}
    </>
  );
}

async function saveBundle() {
  try {
    const { downloadBundle } = await import('../agent/mcpb');
    downloadBlob(await downloadBundle(), 'facecast.mcpb');
  } catch (e) {
    useUI.getState().toast(`Could not build the bundle: ${(e as Error).message}`, 'error');
  }
}

function AgentDialog({ onClose }: { onClose: () => void }) {
  const { status, message, port, log, serverVersion, updateAvailable } = useAgent();
  const [link, setLink] = useState('');
  const serverUrl = new URL(`${import.meta.env.BASE_URL}${SERVER_FILE}`, location.href).href;
  const path = `/path/to/${SERVER_FILE}`;
  const config = JSON.stringify({ mcpServers: { facecast: { command: 'node', args: [path] } } }, null, 2);
  const pairing = parsePairing(link);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal agent-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Connect an agent" data-testid="agent-dialog">
        <header>
          <h2>
            <Icon name="plug" size={18} /> Connect a local agent
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>

        <div className={`agent-status ${status}`} data-testid="agent-status">
          <span className="agent-dot" aria-hidden />
          <div>
            <b>{status === 'connected' ? `Connected (port ${port}${serverVersion ? `, facecast MCP ${serverVersion}` : ''})` : status === 'connecting' ? 'Connecting…' : status === 'error' ? 'Not connected' : 'No agent connected'}</b>
            {message && <div className="muted small">{message}</div>}
          </div>
          {status !== 'off' && (
            <button className="btn" onClick={() => disconnectAgent(status === 'error' ? '' : 'Disconnected.', true)} data-testid="agent-disconnect">
              {status === 'error' ? 'Dismiss' : 'Disconnect'}
            </button>
          )}
        </div>

        {updateAvailable && (
          <div className="agent-update" data-testid="agent-update">
            <div>
              <b>
                Update available: facecast MCP {serverVersion} → {MCP_SERVER_VERSION}
              </b>
              <div className="muted small">
                Download the new bundle and open it to replace the installed one (or replace {SERVER_FILE} if you set it up by hand), then restart the agent
                app. The current version keeps working meanwhile.
              </div>
            </div>
            <button className="btn primary" onClick={() => void saveBundle()} data-testid="agent-update-download">
              <Icon name="download" /> Download
            </button>
          </div>
        )}

        {status !== 'connected' && (
          <>
            <p className="muted">
              An AI agent on your computer (any app that supports MCP servers, such as a coding agent or a desktop chat app) can read this project, change
              effects, move objects, film camera moves, look at rendered frames, add files from your disk and save. You see every change live; each one is a
              single undo step.
            </p>
            <section className="ai-step agent-easy">
              <h3>
                <span className="step-no">1</span> Install facecast in your agent
              </h3>
              <p className="small">
                <b>One click:</b> download the bundle and open it, or drop it into your desktop chat app's extension settings. It works in apps that install MCP
                Bundles (.mcpb), and the app supplies Node.js.
              </p>
              <div className="row">
                <button className="btn primary" onClick={() => void saveBundle()} data-testid="agent-mcpb">
                  <Icon name="download" /> Download facecast.mcpb
                </button>
              </div>
              <details className="agent-manual">
                <summary className="small">Or set it up by hand</summary>
                <p className="small">
                  Download the server, <a href={serverUrl} download={SERVER_FILE}>{SERVER_FILE}</a> (one file, Node.js 18 or newer), or use{' '}
                  <code>mcp/{SERVER_FILE}</code> from a clone of the repository. Register it as an MCP server (stdio) that runs:
                </p>
                <Snippet text={`node ${path}`} />
                <p className="small">In an MCP configuration file that looks like this:</p>
                <Snippet text={config} testId="agent-config" />
                <p className="small muted">
                  It uses this editor ({location.origin}) by default; pass <code>--url</code> to use another copy, such as <code>npm run dev</code>.
                </p>
              </details>
            </section>
            <section className="ai-step">
              <h3>
                <span className="step-no">2</span> Connect this editor
              </h3>
              <p className="small">
                With the agent app open (it starts facecast), connect here; this editor then reconnects by itself on later visits. If your browser asks to allow
                access to devices on your local network, allow it: facecast runs on this computer.
              </p>
              <ConnectRunning label="Connect to facecast on this computer" />
              <p className="small muted">
                Or ask the agent to open facecast (<code>open_editor</code>): it opens the editor with a pairing link. You can also paste that link here:
              </p>
              <div className="row">
                <input className="grow" placeholder="https://…#agent=47621:…" value={link} onChange={(e) => setLink(e.target.value)} data-testid="agent-link" />
                <button className="btn primary" disabled={!pairing} onClick={() => pairing && void connectAgent(pairing.port, pairing.token)} data-testid="agent-connect">
                  Connect
                </button>
              </div>
            </section>
          </>
        )}

        {log.length > 0 && (
          <section className="agent-log">
            <h3>Agent activity</h3>
            <ul data-testid="agent-log">
              {log.map((e, i) => (
                <li key={i} className={e.ok ? '' : 'err'}>
                  <span className="muted small">{new Date(e.at).toLocaleTimeString()}</span> <code>{e.method}</code> {e.note && <span className="small">{e.note}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
