import { SupportNote } from './Support';
import { FollowBanner, ShareInbox } from './ShareDialog';
import { hideDone, undoAgentSession, useAgentActivity } from '../agent/activity';
import { useEffect, useState } from 'react';
import { PROFILES, useQuality } from '../three/quality';
import { useUI } from '../state/ui';
import { useShallow } from 'zustand/react/shallow';
import { openFiles, createSurfaceFromSelection, addCameraKey, nudgeSelectedObject, keyObjectTransform, playSceneFromView } from '../actions';
import { useDoc, undo, redo } from '../state/store';
import { usePlayhead } from '../state/playhead';
import { engine } from '../three/engine';
import { Icon } from './icons';

/** "Agent is editing…" while a connected agent works, then "Agent done" with an undo. */
function AgentActivityBadge() {
  const { phase, label, changes, undoSteps } = useAgentActivity();
  if (phase === 'idle') return null;
  return (
    <>
      {phase === 'working' && <div className="agent-frame" aria-hidden />}
      <div className={`agent-badge ${phase}`} role="status" aria-live="polite" data-testid="agent-activity">
        {phase === 'working' ? (
          <>
            <span className="agent-badge-dot" aria-hidden />
            <span>
              <b>Agent is editing…</b> <span className="muted">{label}</span>
            </span>
          </>
        ) : (
          <>
            <span className="agent-check" aria-hidden>
              ✓
            </span>
            <span>
              <b>Agent done</b>
              {changes > 0 && (
                <span className="muted">
                  {' '}
                  · {changes} change{changes === 1 ? '' : 's'}
                </span>
              )}
            </span>
            {undoSteps > 0 && (
              <button className="btn small" onClick={undoAgentSession} data-testid="agent-undo">
                Undo
              </button>
            )}
            <button className="icon-btn" aria-label="Dismiss" onClick={hideDone}>
              ×
            </button>
          </>
        )}
      </div>
    </>
  );
}

export function Toasts() {
  const toasts = useUI((s) => s.toasts);
  const dismiss = useUI((s) => s.dismiss);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismiss(t.id)}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function DropZone() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      // The Guide takes its own files.
      if (!e.dataTransfer?.types.includes('Files') || useUI.getState().guideOpen) return;
      depth++;
      setOver(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setOver(false);
      if (e.dataTransfer?.files.length && !useUI.getState().guideOpen) openFiles(e.dataTransfer.files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
  if (!over) return null;
  return (
    <div className="drop-overlay">
      <div>
        <Icon name="upload" size={40} />
        <p>Drop a 3D model (GLB, GLTF, OBJ, STL, STEP), a .facecast project, or media for the selected Surface</p>
      </div>
    </div>
  );
}

/** Scene buttons over the viewport: try scenes the way viewers will activate them. */
function SceneButtons() {
  const scenes = useDoc((s) => s.doc.scenes);
  const active = usePlayhead((s) => s.scene);
  if (!scenes.length) return null;
  return (
    <div className="hud-scenes" data-testid="scene-buttons">
      <button className={active === null ? 'on' : ''} onClick={() => usePlayhead.setState({ scene: null, playing: true })}>
        Whole timeline
      </button>
      {scenes.map((s) => (
        <button key={s.id} className={active === s.id ? 'on' : ''} onClick={() => playSceneFromView(s)}>
          {s.name}
        </button>
      ))}
    </div>
  );
}

/** Live performance numbers: what the editor costs on this machine. */
function PerfHUD() {
  const on = useUI((s) => s.perfHud);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!on) return;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const secs = (now - last) / 1000;
      last = now;
      const s = engine.stats;
      const q = useQuality.getState();
      const dpr = engine.gl?.getPixelRatio() ?? 1;
      setText(
        [
          `renders ${(s.renders / secs).toFixed(0)}/s · CPU ${(s.renders ? s.cpuMs / s.renders : 0).toFixed(1)} ms/frame (${((s.cpuMs / (secs * 1000)) * 100).toFixed(0)}% of a core)`,
          `texture uploads ${(s.uploads / secs).toFixed(0)}/s · draw calls ${s.calls} · triangles ${s.triangles.toLocaleString()}`,
          `surfaces visible ${s.visibleSurfaces}/${s.totalSurfaces} · internal parts hidden ${engine.hideInternal ? engine.hiddenMeshes.size : 0} · DPR ${dpr.toFixed(2)} · ${q.mode}${q.mode === 'auto' ? ` (${q.profile === PROFILES.low ? 'low' : 'balanced'})` : ''}`,
        ].join('\n'),
      );
      s.renders = 0;
      s.cpuMs = 0;
      s.uploads = 0;
    }, 500);
    return () => clearInterval(id);
  }, [on]);
  if (!on) return null;
  return (
    <pre className="hud-perf" data-testid="perf-hud">
      {text || 'measuring…'}
    </pre>
  );
}

/** Move / Rotate / Scale switch, shown while an object's handle is in the viewport. */
function GizmoBar() {
  const mode = useUI((s) => s.gizmoMode);
  const selected = useUI((s) => s.selectedObjectId);
  const { showGrid, snap, autoKey } = useUI(useShallow((s) => ({ showGrid: s.showGrid, snap: s.snap, autoKey: s.autoKey })));
  const objects = useDoc((s) => s.doc.objects);
  const obj = objects.find((o) => o.id === selected);
  if (!obj || objects.length < 2) return null;
  const btn = (m: typeof mode, label: string, key: string) => (
    <button className={mode === m ? 'on' : ''} onClick={() => useUI.getState().set({ gizmoMode: m })} title={`${label} (${key})`} data-testid={`gizmo-${m}`}>
      {label}
    </button>
  );
  return (
    <div className="hud-gizmo">
      <span className="muted small ellipsis">{obj.name}</span>
      <div className="segmented">
        {btn('translate', 'Move', 'W')}
        {btn('rotate', 'Rotate', 'E')}
        {btn('scale', 'Scale', 'R')}
      </div>
      <div className="segmented">
        <button className={showGrid ? 'on' : ''} onClick={() => useUI.getState().set({ showGrid: !showGrid })} title="Floor grid (G)" data-testid="toggle-grid">
          Grid
        </button>
        <button className={snap ? 'on' : ''} onClick={() => useUI.getState().set({ snap: !snap })} title="Snap moves to 0.05 and turns to 15° steps (S)" data-testid="toggle-snap">
          Snap
        </button>
      </div>
      <button
        className={`btn rec ${autoKey ? 'on' : ''}`}
        onClick={() => useUI.getState().set({ autoKey: !autoKey })}
        title="Auto-key: dragging the object records keyframes at the playhead (K)"
        data-testid="toggle-autokey"
      >
        ● Auto-key
      </button>
      <button className="btn" onClick={() => keyObjectTransform(obj.id)} title="Key position, rotation and scale at the playhead" data-testid="key-object">
        ◆
      </button>
      <button className="icon-btn" title="Deselect object" onClick={() => useUI.getState().set({ selectedObjectId: null })} aria-label="Deselect object">
        ×
      </button>
    </div>
  );
}

export function ViewportHUD() {
  const loading = useUI((s) => s.loading);
  const hover = useUI((s) => s.hoverInfo);
  const selectMode = useUI((s) => s.selectMode);
  const hasModel = useDoc((s) => s.doc.objects.length > 0);
  const selection = useUI((s) => s.selection);
  const count = selection.reduce((n, p) => n + p.triangles.length, 0);
  return (
    <>
      <SceneButtons />
      <AgentActivityBadge />
      <FollowBanner />
      <ShareInbox />
      <PerfHUD />
      <GizmoBar />
      {count > 0 && (
        <div className="hud-selection">
          <span>
            {count} triangle{count === 1 ? '' : 's'} selected
          </span>
          <button className="btn primary" onClick={() => createSurfaceFromSelection()}>
            Create Surface <kbd>Enter</kbd>
          </button>
          <button className="btn" onClick={() => useUI.getState().setSelection([])}>
            Clear
          </button>
        </div>
      )}
      {loading && <div className="hud-loading">{loading}</div>}
      {!hasModel && !loading && (
        <div className="hud-empty">
          <Icon name="cube" size={40} />
          <p>Drop a 3D model here or pick a sample</p>
        </div>
      )}
      {hover && selectMode && <div className="hud-hover">{hover}</div>}
    </>
  );
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'],
  ['Ctrl/⌘ Z', 'Undo'],
  ['Ctrl/⌘ Shift Z, Ctrl Y', 'Redo'],
  ['Click', 'Select a face region'],
  ['Shift + click', 'Add region to selection'],
  ['Alt/Ctrl + click', 'Remove region from selection'],
  ['Enter', 'Create Surface from selection'],
  ['Esc', 'Clear selection / close dialog'],
  ['F', 'Frame the model'],
  ['V', 'Switch between Edit (fast) and Preview (full quality)'],
  ['W / E / R', 'Move / rotate / scale handle on the selected object'],
  ['G / S', 'Floor grid / snap to grid and 15° steps'],
  ['K', 'Auto-key: dragging an object records keyframes'],
  ['Alt + arrows', 'Nudge the selected object (←/→ X, ↑/↓ Y, Shift+↑/↓ Z)'],
  ['C', 'Add camera key at the playhead'],
  ['Home / End', 'Jump to start / end'],
  ['← / →', 'Step one frame'],
];

export function HelpDialog() {
  const open = useUI((s) => s.helpOpen);
  const set = useUI((s) => s.set);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={() => set({ helpOpen: false })}>
      <div className="modal help" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Help">
        <header>
          <h2>Welcome to facecast</h2>
          <button className="icon-btn" onClick={() => set({ helpOpen: false })} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>
        <ol className="steps">
          <li>
            <b>Load a model.</b> Drop a GLB, GLTF, OBJ, STL or STEP file anywhere, or start from a sample.
          </li>
          <li>
            <b>Select faces.</b> Click the display, a button or an LED. The selection grows across connected faces within the angle tolerance.
          </li>
          <li>
            <b>Create a Surface</b> and give it content: a preset, a generator (blink, text, charts, UI mock, shader…) or your own image/video/GIF/Lottie.
          </li>
          <li>
            <b>Animate.</b> Use ◆ buttons to keyframe properties, and “Add camera key” to save camera shots on the timeline.
          </li>
          <li>
            <b>Or let an AI do it:</b> “AI setup” in the top bar writes a prompt for any AI chat assistant; paste its answer back to apply it. “Agent” connects an AI agent on your computer that edits the project directly (MCP).
          </li>
          <li>
            <b>Export</b> a movie (MP4/WebM/PNG sequence), stills, GIF loops, GLB or a self-contained HTML viewer.
          </li>
        </ol>
        <h3>Shortcuts</h3>
        <table className="shortcuts">
          <tbody>
            {SHORTCUTS.map(([k, v]) => (
              <tr key={k}>
                <td>
                  <kbd>{k}</kbd>
                </td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">Projects autosave in this browser. Use Save to download a portable .facecast file.</p>
        <SupportNote lead="facecast is free and open source." />
      </div>
    </div>
  );
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

/** The editor's keyboard shortcuts; also installed in pop-out panel windows. */
export const onShortcutKey = (e: KeyboardEvent) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !isTyping(e)) {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y' && !isTyping(e)) {
    e.preventDefault();
    redo();
    return;
  }
  if (isTyping(e) || mod) return;
  const ph = usePlayhead.getState();
  const doc = useDoc.getState().doc;
  const ui = useUI.getState();
  // Alt + arrows nudge the selected object: ←/→ X, ↑/↓ Y, Shift+↑/↓ Z. Ctrl is taken by the OS
  // on some systems, so the step is 0.01, or 0.1 with Shift on ←/→.
  if (e.altKey && e.key.startsWith('Arrow')) {
    const sign = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1;
    const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
    const axis = horizontal ? 'x' : e.shiftKey ? 'z' : 'y';
    const step = horizontal && e.shiftKey ? 0.1 : 0.01;
    if (nudgeSelectedObject(axis, sign * (axis === 'z' ? -1 : 1) * step)) e.preventDefault();
    return;
  }
  switch (e.key) {
    case ' ':
      e.preventDefault();
      if (!ph.playing) ui.set({ cameraFollow: true });
      ph.toggle();
      break;
    case 'Escape':
      if (ui.exportOpen || ui.helpOpen || ui.aiOpen) ui.set({ exportOpen: null, helpOpen: false, aiOpen: false });
      else ui.setSelection([]);
      break;
    case 'Enter':
      if (ui.selection.length) createSurfaceFromSelection();
      break;
    case 'f':
    case 'F':
      ui.set({ cameraFollow: false });
      engine.frame();
      break;
    case 'v':
    case 'V': {
      const q = useQuality.getState();
      q.setView(q.view === 'edit' ? 'preview' : 'edit');
      break;
    }
    case 'c':
    case 'C':
      addCameraKey();
      break;
    case 'g':
    case 'G':
      ui.set({ showGrid: !ui.showGrid });
      break;
    case 's':
    case 'S':
      ui.set({ snap: !ui.snap });
      break;
    case 'k':
    case 'K':
      ui.set({ autoKey: !ui.autoKey });
      break;
    case 'w':
    case 'W':
      ui.set({ gizmoMode: 'translate' });
      break;
    case 'e':
    case 'E':
      ui.set({ gizmoMode: 'rotate' });
      break;
    case 'r':
    case 'R':
      ui.set({ gizmoMode: 'scale' });
      break;
    case 'Home':
      usePlayhead.setState({ time: 0, playing: false });
      break;
    case 'End':
      usePlayhead.setState({ time: doc.timeline.duration, playing: false });
      break;
    case 'ArrowRight':
    case 'ArrowLeft': {
      const dt = (e.key === 'ArrowRight' ? 1 : -1) / doc.timeline.fps;
      usePlayhead.setState({
        playing: false,
        time: Math.min(doc.timeline.duration, Math.max(0, ph.time + dt)),
      });
      break;
    }
  }
};

export function useShortcuts() {
  useEffect(() => {
    window.addEventListener('keydown', onShortcutKey);
    return () => window.removeEventListener('keydown', onShortcutKey);
  }, []);
}
