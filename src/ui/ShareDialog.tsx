import { useEffect, useState } from 'react';
import { connectAgent, parsePairing, useAgent } from '../agent/bridge';
import { addPeer, answerOffer, answerRequest, requestFollow, requestTakeover, sendProject, setSharing, stopFollower, stopFollowing, useShare } from '../share/share';
import { useUI } from '../state/ui';
import { Icon } from './icons';
import { ConnectRunning, Snippet } from './AgentPanel';

const SERVER_FILE = 'facecast-mcp.mjs';
const fail = (e: unknown) => useUI.getState().toast((e as Error).message, 'error');
const run = (p: Promise<unknown>) => void p.catch(fail);

/** Top-bar button: sharing with people on the same network. */
export function ShareButton() {
  const [open, setOpen] = useState(false);
  const { on, followers, following, incoming, requests } = useShare();
  const pending = incoming.length + requests.length;
  const label = following ? `Watching ${following.name}` : followers.length ? `${followers.length} watching` : 'Share';
  return (
    <>
      <button
        className={`btn share-btn ${on ? 'on' : ''}`}
        onClick={() => setOpen(true)}
        title="Share with people on the same network: send the project, hand it over, or watch each other work"
        data-testid="share-open"
      >
        <Icon name="share" /> <span className="tb-label tb-status">{label}</span>
        {pending > 0 && <span className="share-count">{pending}</span>}
      </button>
      {open && <ShareDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ShareDialog({ onClose }: { onClose: () => void }) {
  const agent = useAgent();
  const share = useShare();
  const [name, setName] = useState(share.name);
  const [address, setAddress] = useState('');
  const [link, setLink] = useState('');
  const [withHistory, setWithHistory] = useState(true);
  const connected = agent.status === 'connected';
  const able = connected && agent.features.includes('share');
  useEffect(() => setName((n) => n || share.name), [share.name]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const serverUrl = new URL(`${import.meta.env.BASE_URL}${SERVER_FILE}`, location.href).href;
  const pairing = parsePairing(link);
  const busyWith = (id: string) => share.following?.id === id || share.followers.some((f) => f.peer === id);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal agent-dialog share-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Share on this network" data-testid="share-dialog">
        <header>
          <h2>
            <Icon name="share" size={18} /> Share on this network
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>

        {!able && (
          <>
            <p className="muted">
              Send a project to someone nearby without saving files, hand it over so they finish while you watch, or watch each other work live. Each
              computer runs the small facecast helper; projects go straight from one computer to the other, never through the internet.
            </p>
            {connected ? (
              <p className="share-warn" data-testid="share-update">
                The connected facecast helper ({agent.serverVersion}) is too old to share. Update it from <b>Agent</b> (download facecast.mcpb), or download{' '}
                <a href={serverUrl} download={SERVER_FILE}>
                  {SERVER_FILE}
                </a>{' '}
                again.
              </p>
            ) : (
              <>
              <section className="ai-step">
                <h3>
                  <span className="step-no">1</span> Installed facecast in your AI app?
                </h3>
                <p className="small">
                  Then that is the helper already, nothing else to install. Keep the app open (it starts facecast) and connect:
                </p>
                <ConnectRunning label="Connect to facecast on this computer" testId="share-find" />
              </section>
              <section className="ai-step">
                <h3>
                  <span className="step-no">2</span> Or start the helper by itself
                </h3>
                <p className="small">
                  No AI app? Get facecast.mcpb under <b>Agent</b> and install it in one, or download{' '}
                  <a href={serverUrl} download={SERVER_FILE}>
                    {SERVER_FILE}
                  </a>{' '}
                  (one file, needs Node.js 18 or newer) and run:
                </p>
                <Snippet text={`node ${SERVER_FILE} --helper`} />
                <p className="small muted">It opens this editor with a link that connects it; later visits connect by themselves.</p>
                <div className="row">
                  <input className="grow" placeholder="…or paste the link it printed" value={link} onChange={(e) => setLink(e.target.value)} />
                  <button className="btn primary" disabled={!pairing} onClick={() => pairing && void connectAgent(pairing.port, pairing.token)}>
                    Connect
                  </button>
                </div>
              </section>
              </>
            )}
          </>
        )}

        {able && (
          <>
            <div className="share-me">
              <label className="switch-row">
                <input type="checkbox" checked={share.on} onChange={(e) => run(setSharing(e.target.checked, name))} data-testid="share-toggle" />
                <span>Visible on this network as</span>
              </label>
              <input
                className="grow"
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => share.on && name !== share.name && run(setSharing(true, name))}
                data-testid="share-name"
              />
            </div>
            {!share.on && <p className="muted small">Turn this on to see people nearby. While it is off, nobody on the network can reach you.</p>}

            {share.on && (
              <>
                {share.addresses.length > 0 && (
                  <p className="muted small" data-testid="share-address">
                    Your address: <code>{share.addresses.join(', ')}</code>
                  </p>
                )}
                <h3 className="share-h">People nearby</h3>
                {share.peers.length === 0 && <p className="muted small">Nobody yet. Others appear here when they turn sharing on; on some networks you need to add them by address.</p>}
                <ul className="share-peers" data-testid="share-peers">
                  {share.peers.map((p) => (
                    <li key={p.id} className={p.online ? '' : 'offline'}>
                      <span className="share-avatar" aria-hidden>
                        {p.name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="share-peer-name">
                        <b>{p.name}</b>
                        <span className="muted small">
                          {share.following?.id === p.id ? ' · you watch them' : share.followers.some((f) => f.peer === p.id) ? ' · watches you' : ''}
                        </span>
                      </span>
                      <button className="btn small" onClick={() => run(sendProject(p.id, 'copy', undefined, withHistory))} title="They get their own copy" data-testid="share-send">
                        Send a copy
                      </button>
                      <button className="btn small" onClick={() => run(sendProject(p.id, 'handover', undefined, withHistory))} title="They continue editing; you watch them work" data-testid="share-handover">
                        Hand over
                      </button>
                      <button className="btn small" disabled={busyWith(p.id)} onClick={() => run(requestFollow(p.id))} title="Watch them work, live" data-testid="share-follow">
                        Watch
                      </button>
                    </li>
                  ))}
                </ul>
                {share.peers.length > 0 && (
                  <label className="switch-row small" title="They can see who changed what, and take back changes made before they got it">
                    <input type="checkbox" checked={withHistory} onChange={(e) => setWithHistory(e.target.checked)} data-testid="share-with-history" /> Send the history with the project
                  </label>
                )}
                {share.waiting.length > 0 && (
                  <p className="muted small">
                    Waiting for {share.waiting.map((w) => `${w.peer} (${w.kind === 'takeover' ? 'take over' : 'watch'})`).join(', ')}…
                  </p>
                )}
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(addPeer(address).then(() => setAddress('')));
                  }}
                >
                  <input className="grow" placeholder="Add by address, e.g. 192.168.1.20:47640" value={address} onChange={(e) => setAddress(e.target.value)} data-testid="share-add-address" />
                  <button className="btn" disabled={!address.trim()} data-testid="share-add">
                    Add
                  </button>
                </form>

                {share.followers.length > 0 && (
                  <>
                    <h3 className="share-h">Watching you</h3>
                    <ul className="share-peers">
                      {share.followers.map((f) => (
                        <li key={f.id}>
                          <span className="share-avatar" aria-hidden>
                            {f.name.slice(0, 1).toUpperCase()}
                          </span>
                          <span className="share-peer-name">
                            <b>{f.name}</b>
                          </span>
                          <button className="btn small" onClick={() => run(stopFollower(f.id))}>
                            Stop
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <p className="muted small">
                  Only people you accept get anything from you. Projects travel unencrypted inside your network: share on networks you trust.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);

/** Offers and requests from others, wherever you are in the editor. */
export function ShareInbox() {
  const { incoming, requests } = useShare();
  if (!incoming.length && !requests.length) return null;
  return (
    <div className="share-inbox" data-testid="share-inbox">
      {incoming.map((o) => (
        <div key={o.id} className="share-card">
          <div>
            {o.mode === 'handover' ? (
              <>
                <b>{o.from}</b> hands over <b>“{o.title}”</b> ({size(o.size)}): you continue editing, {o.from} watches.
              </>
            ) : (
              <>
                <b>{o.from}</b> sends you <b>“{o.title}”</b> ({size(o.size)}).
              </>
            )}
            <div className="muted small">Opening it replaces the project you have open (save it first if you want to keep it).</div>
          </div>
          <div className="row">
            <button className="btn primary" onClick={() => run(answerOffer(o.id, true))} data-testid="share-accept">
              Open it
            </button>
            <button className="btn" onClick={() => run(answerOffer(o.id, false))}>
              Decline
            </button>
          </div>
        </div>
      ))}
      {requests.map((r) => (
        <div key={r.id} className="share-card">
          <div>
            {r.kind === 'takeover' ? (
              <>
                <b>{r.from}</b> would like to take over: they continue editing, you watch.
              </>
            ) : (
              <>
                <b>{r.from}</b> would like to watch you work. They see this project and your changes live.
              </>
            )}
          </div>
          <div className="row">
            <button className="btn primary" onClick={() => run(answerRequest(r.id, true))} data-testid="share-allow">
              {r.kind === 'takeover' ? 'Hand over' : 'Allow'}
            </button>
            <button className="btn" onClick={() => run(answerRequest(r.id, false))}>
              {r.kind === 'takeover' ? 'Keep editing' : 'Decline'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** While watching someone: whose work this is, and the way to take over. */
export function FollowBanner() {
  const following = useShare((s) => s.following);
  const waiting = useShare((s) => s.waiting.some((w) => w.kind === 'takeover'));
  if (!following) return null;
  return (
    <div className="follow-banner" data-testid="follow-banner">
      <span className="agent-badge-dot share-dot" aria-hidden />
      <span>
        Watching <b>{following.name}</b> work · <span className="muted">changes you make here are replaced by theirs</span>
      </span>
      <button className="btn small primary" disabled={waiting} onClick={() => run(requestTakeover())} data-testid="share-takeover">
        {waiting ? 'Asked…' : 'Take over'}
      </button>
      <button className="btn small" onClick={() => run(stopFollowing())} data-testid="share-unfollow">
        Stop watching
      </button>
    </div>
  );
}
