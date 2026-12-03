import { useEffect, useState } from 'react';
import { authorLabel, commitPending, restoreVersion, revertChange, useHistory, type Commit } from '../state/history';
import { useUI } from '../state/ui';
import { Icon } from './icons';
import { saveProjectWithHistory } from '../actions';
import { IconButton } from './controls';

/** Top-bar button: the project's history, like a git log. */
export function HistoryButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        icon="history"
        title="History: every change, by you or an agent, with who made it. Take back one change, or go back to a version."
        onClick={() => {
          commitPending();
          setOpen(true);
        }}
        testId="history-open"
      />
      {open && <HistoryDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ago(at: number, now: number) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString();
}

function HistoryDialog({ onClose }: { onClose: () => void }) {
  const commits = useHistory((s) => s.commits);
  const [open, setOpen] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  const toast = useUI.getState().toast;
  const act = (fn: () => { message: string; conflicts?: string[] }) => {
    try {
      const r = fn();
      toast(r.message, r.conflicts?.length ? 'info' : 'success');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const list = [...commits].reverse();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal history-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="History" data-testid="history-dialog">
        <header>
          <h2>
            <Icon name="history" size={18} /> History
          </h2>
          <span className="grow" />
          <button
            className="btn small"
            onClick={() => void saveProjectWithHistory().catch((e) => toast((e as Error).message, 'error'))}
            title="Save the project with this history as a .facecast-history file: open it later, or give it to someone, and the history continues. Plain .facecast saves don't include the history."
            data-testid="history-save"
          >
            <Icon name="download" size={12} /> Save with history
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>
        <p className="hint">
          Every change to this project, newest first. <b>Take back</b> undoes just that change and keeps everything done after it; <b>Go back here</b> makes the project exactly as it was then. Both are new entries, so
          nothing is lost. <b>Save with history</b> keeps it in a <code>.facecast-history</code> file; plain <code>.facecast</code> saves leave it out.
        </p>
        <ol className="history-list" data-testid="history-list">
          {list.map((c, i) => (
            <Entry key={c.id} c={c} current={i === 0} now={now} expanded={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} onRevert={() => act(() => revertChange(c.id))} onRestore={() => act(() => restoreVersion(c.id))} />
          ))}
        </ol>
      </div>
    </div>
  );
}

function Entry({ c, current, now, expanded, onToggle, onRevert, onRestore }: { c: Commit; current: boolean; now: number; expanded: boolean; onToggle: () => void; onRevert: () => void; onRestore: () => void }) {
  return (
    <li className={`history-entry ${current ? 'current' : ''}`} data-testid="history-entry" data-author={c.author.kind}>
      <span className={`history-dot ${c.author.kind}`} aria-hidden="true" />
      <div className="history-body">
        <div className="history-line">
          <span className={`history-author ${c.author.kind}`}>{authorLabel(c.author)}</span>
          <button className="history-msg" onClick={onToggle} disabled={!c.changes.length} title={c.changes.length ? 'Show what changed' : undefined} data-testid="history-message">
            {c.message}
          </button>
          <span className="history-time" title={new Date(c.at).toLocaleString()}>
            {ago(c.at, now)}
          </span>
        </div>
        {expanded && (
          <ul className="history-changes">
            {c.changes.slice(0, 40).map((p) => (
              <li key={p}>{p}</li>
            ))}
            {c.changes.length > 40 && <li>…and {c.changes.length - 40} more</li>}
          </ul>
        )}
        <div className="history-actions">
          {current && <span className="history-now">Current</span>}
          {c.parent && (
            <button className="btn small" onClick={onRevert} title="Undo just this change, keeping everything done after it" data-testid="history-revert">
              <Icon name="undo" size={12} /> Take back
            </button>
          )}
          {!current && (
            <button className="btn small" onClick={onRestore} title="Make the project exactly as it was after this change" data-testid="history-restore">
              <Icon name="history" size={12} /> Go back here
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
