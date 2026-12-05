import { useEffect, useRef, useState } from 'react';
import { PANELS, togglePopout } from './popout';
import type { PanelId } from '../state/ui';
import { useStore } from 'zustand';
import { useDoc, undo, redo } from '../state/store';
import { useUI } from '../state/ui';
import { IconButton } from './controls';
import { Icon } from './icons';
import { loadSample, openFiles, saveProject, newProject, EXAMPLE_PROJECTS, openExampleProject } from '../actions';
import { SAMPLES } from '../three/samples';
import { AgentButton } from './AgentPanel';
import { GuideButton } from './Guide';
import { ShareButton } from './ShareDialog';
import { HistoryButton } from './HistoryDialog';
import { TextInput } from './controls';
import { useQuality } from '../three/quality';

export const ACCEPT = '.glb,.gltf,.obj,.stl,.step,.stp,.facecast,.facecast-history,.hdr,.exr,.png,.jpg,.jpeg,.webp,.svg,.gif,.mp4,.webm,.mov,.json,.ttf,.otf,.woff,.woff2,.mp3,.m4a,.aac,.ogg,.opus,.wav,.flac';

export function TopBar() {
  const name = useDoc((s) => s.doc.name);
  const canUndo = useStore(useDoc.temporal, (s) => s.pastStates.length > 0);
  const canRedo = useStore(useDoc.temporal, (s) => s.futureStates.length > 0);
  const fileRef = useRef<HTMLInputElement>(null);
  const set = useUI((s) => s.set);
  const view = useQuality((s) => s.view);
  const setView = useQuality((s) => s.setView);
  return (
    <header className="topbar">
      <div className="brand">
        <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
          <path d="M16 2l12 7v14l-12 7-12-7V9z" fill="#1c2230" stroke="#3d8bff" strokeWidth="2" />
          <path d="M16 9l7 4v7l-7 4-7-4v-7z" fill="#3d8bff" />
        </svg>
        <span>facecast</span>
      </div>
      <div className="doc-name">
        <TextInput value={name} onChange={(v) => useDoc.getState().mutate((d) => void (d.name = v || 'Untitled'))} />
      </div>
      <div className="topbar-group">
        <button className="btn" onClick={() => fileRef.current?.click()} title="Open a 3D model, media, a font or a project" data-testid="open-file">
          <Icon name="upload" /> <span className="tb-label">Open…</span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          hidden
          multiple
          onChange={(e) => {
            if (e.target.files) openFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <select
          className="btn"
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'new') newProject();
            else if (v.startsWith('project:')) void openExampleProject(v.slice(8));
            else if (v) loadSample(v as never, true);
          }}
          data-testid="samples"
          title="Load a built-in sample"
        >
          <option value="">Samples…</option>
          <optgroup label="Models">
            {SAMPLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </optgroup>
          <optgroup label="Example projects">
            {EXAMPLE_PROJECTS.map((p) => (
              <option key={p.file} value={`project:${p.file}`}>
                {p.label}
              </option>
            ))}
          </optgroup>
          <option value="new">Empty project</option>
        </select>
        <button className="btn" onClick={() => saveProject()} title="Save project (.facecast)">
          <Icon name="download" /> <span className="tb-label">Save</span>
        </button>
      </div>
      <div className="segmented view-mode" role="group" aria-label="Viewport mode">
        <button
          className={view === 'edit' ? 'on' : ''}
          onClick={() => setView('edit')}
          title="Edit: fast working view without glow and anti-aliasing (V toggles)"
          data-testid="view-edit"
        >
          Edit
        </button>
        <button
          className={view === 'preview' ? 'on' : ''}
          onClick={() => setView('preview')}
          title="Preview: full quality with glow, exactly as exports look (V toggles)"
          data-testid="view-preview"
        >
          Preview
        </button>
      </div>
      <div className="topbar-group">
        <IconButton icon="undo" title="Undo (Ctrl+Z)" onClick={undo} disabled={!canUndo} />
        <IconButton icon="redo" title="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!canRedo} />
        <HistoryButton />
        <button className="btn" onClick={() => set({ aiOpen: true })} title="Let an AI agent design the effects: copy a prompt, paste the answer back" data-testid="ai-open">
          <Icon name="wand" /> <span className="tb-label">AI setup</span>
        </button>
        <GuideButton />
        <AgentButton />
        <ShareButton />
        <WindowsMenu />
        <IconButton icon="help" title="Help & shortcuts" onClick={() => set({ helpOpen: true })} />
        <a className="icon-btn" href="https://github.com/Wufferman/facecast" target="_blank" rel="noreferrer" title="Source on GitHub" aria-label="GitHub">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M8 0a8 8 0 00-2.5 15.6c.4 0 .5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.3 1.9.9 2.3.7.1-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.5 7.5 0 014 0c1.5-1 2.2-.8 2.2-.8.4 1.1.2 1.9.1 2.1.5.6.8 1.3.8 2.1 0 3.1-1.9 3.8-3.6 4 .3.3.6.8.6 1.5v2.2c0 .2.1.5.6.4A8 8 0 008 0z" />
          </svg>
        </a>
        <button className="btn primary" onClick={() => set({ exportOpen: 'movie' })} data-testid="export-open">
          <Icon name="film" /> Export
        </button>
      </div>
    </header>
  );
}

/** Move panels into their own windows, e.g. onto a second monitor. */
function WindowsMenu() {
  const [open, setOpen] = useState(false);
  const popouts = useUI((s) => s.popouts);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div className="menu-wrap windows-menu" ref={ref}>
      <IconButton icon="windows" title="Windows: move panels to their own windows (other monitors)" onClick={() => setOpen(!open)} testId="windows-menu" />
      {open && (
        <div className="menu" role="menu">
          <div className="menu-title">Open in a separate window</div>
          {(Object.keys(PANELS) as PanelId[]).map((id) => (
            <button
              key={id}
              role="menuitemcheckbox"
              aria-checked={popouts.includes(id)}
              onClick={() => {
                togglePopout(id);
                setOpen(false);
              }}
              data-testid={`popout-toggle-${id}`}
            >
              <span className="check">{popouts.includes(id) ? '✓' : ''}</span>
              {PANELS[id].title}
            </button>
          ))}
          <p className="hint">Drag the window to another screen. Closing it puts the panel back.</p>
        </div>
      )}
    </div>
  );
}
