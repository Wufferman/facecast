import { useEffect, useRef, useState } from 'react';
import { useDoc } from '../state/store';
import { useUI } from '../state/ui';
import { useAgent } from '../agent/bridge';
import { getAssetUrl } from '../state/assets';
import { addBriefFiles, addBriefModel, briefObject, removeBriefFile, updateBrief } from '../actions';
import { FORMATS, briefGaps, emptyBrief } from '../core/brief';
import type { BriefFile, BriefQuestion } from '../types';
import { Icon } from './icons';
import { TextInput } from './controls';
import { Snippet } from './AgentPanel';

const ACCEPT = '.glb,.gltf,.obj,.stl,.step,.stp,.png,.jpg,.jpeg,.webp,.svg';
export const GUIDE_PROMPT = 'Read the facecast Guide (the brief tool) and make what it describes. Ask me in the Guide if anything is unclear.';

/** Top-bar button: opens the Guide; a dot shows when the agent is waiting for answers. */
export function GuideButton() {
  const open = useUI((s) => s.guideOpen);
  const waiting = useDoc((s) => s.doc.brief?.questions.filter((q) => !q.answer?.trim()).length ?? 0);
  return (
    <>
      <button
        className={`btn guide-btn${waiting ? ' asking' : ''}`}
        onClick={() => useUI.getState().set({ guideOpen: true })}
        title={waiting ? `The agent asks ${waiting === 1 ? 'a question' : `${waiting} questions`}` : 'Tell an agent what to make: your story, 3D files and reference images'}
        data-testid="guide-open"
      >
        <Icon name="film" /> <span className="tb-label">Guide</span>
        {waiting > 0 && (
          <span className="guide-pip" aria-label={`${waiting} questions`}>
            {waiting}
          </span>
        )}
      </button>
      {open && <GuideDialog onClose={() => useUI.getState().set({ guideOpen: false })} />}
    </>
  );
}

function GuideDialog({ onClose }: { onClose: () => void }) {
  const doc = useDoc((s) => s.doc);
  const brief = doc.brief ?? emptyBrief();
  const status = useAgent((s) => s.status);
  const gaps = briefGaps(brief, doc);
  const open = brief.questions.filter((q) => !q.answer?.trim());
  const answered = brief.questions.filter((q) => q.answer?.trim());
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal guide-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Guide" data-testid="guide-dialog">
        <header>
          <h2>
            <Icon name="film" size={18} /> Guide
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>
        <p className="muted small">Tell a connected agent what to make. It reads this, asks here if something is missing, then builds it in the editor.</p>

        {open.length > 0 && (
          <section className="guide-questions" data-testid="guide-questions">
            <h3>The agent asks</h3>
            {open.map((q) => (
              <Question key={q.id} q={q} />
            ))}
          </section>
        )}

        <h3>What should it make?</h3>
        <TextInput
          multiline
          rows={6}
          value={brief.story}
          onChange={(v) => updateBrief((b) => void (b.story = v))}
          testId="guide-story"
        />
        <p className="muted small">The story, scene by scene if you have it: who it is for, what it shows, what viewers should remember, any captions.</p>

        <div className="guide-row">
          <label>
            <span>Length</span>
            <input
              type="number"
              min={1}
              max={600}
              step={1}
              value={brief.duration || ''}
              placeholder="s"
              onChange={(e) => updateBrief((b) => void (b.duration = Math.max(0, Math.min(600, Number(e.target.value) || 0))))}
              data-testid="guide-duration"
            />
            <span className="muted">s</span>
          </label>
          <div className="guide-formats" role="group" aria-label="Formats">
            {FORMATS.map((f) => {
              const on = brief.formats.includes(f);
              return (
                <button
                  key={f}
                  className={`btn small${on ? ' active' : ''}`}
                  aria-pressed={on}
                  onClick={() => updateBrief((b) => void (b.formats = on ? b.formats.filter((x) => x !== f) : [...b.formats, f]))}
                  data-testid={`guide-format-${f}`}
                >
                  {f}
                </button>
              );
            })}
          </div>
        </div>

        <h3>Look and brand</h3>
        <TextInput multiline rows={2} value={brief.style} onChange={(v) => updateBrief((b) => void (b.style = v))} testId="guide-style" />
        <p className="muted small">Colours (hex if you have them), fonts, mood, references, music.</p>

        <h3>3D files and reference images</h3>
        <div
          className={`guide-drop${over ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            // The editor's own drop zone would open the files in the scene.
            e.preventDefault();
            e.stopPropagation();
            setOver(false);
            addBriefFiles(e.dataTransfer.files);
          }}
          onClick={() => input.current?.click()}
          data-testid="guide-drop"
        >
          <Icon name="upload" /> Drop 3D models (GLB, OBJ, STL, STEP…) or images (screenshots, mood boards, UI designs), or click to choose
          <input
            ref={input}
            type="file"
            multiple
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              if (e.target.files) addBriefFiles(e.target.files);
              e.target.value = '';
            }}
            data-testid="guide-file"
          />
        </div>
        {brief.files.length > 0 && (
          <ul className="guide-files" data-testid="guide-files">
            {brief.files.map((f) => (
              <FileRow key={f.id} f={f} inScene={briefObject(doc, f.id)?.name ?? null} />
            ))}
          </ul>
        )}

        <h3>{gaps.length ? 'Still missing' : 'Ready'}</h3>
        {gaps.length ? (
          <ul className="guide-gaps" data-testid="guide-gaps">
            {gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        ) : (
          <p className="small" data-testid="guide-ready">
            Everything the agent needs to start is here. It may still ask about details.
          </p>
        )}

        {answered.length > 0 && (
          <details className="guide-answered">
            <summary>Answered ({answered.length})</summary>
            {answered.map((q) => (
              <Question key={q.id} q={q} />
            ))}
          </details>
        )}

        <h3>Then tell your agent</h3>
        <Snippet text={GUIDE_PROMPT} testId="guide-prompt" />
        {status !== 'connected' && (
          <p className="muted small">
            No agent is connected yet: use <b>Agent</b> in the top bar to connect one.
          </p>
        )}
      </div>
    </div>
  );
}

function FileRow({ f, inScene }: { f: BriefFile; inScene: string | null }) {
  const url = f.kind === 'image' ? getAssetUrl(f.assetId) : undefined;
  return (
    <li data-testid="guide-file-row">
      <div className="guide-thumb">{url ? <img src={url} alt="" /> : <Icon name={f.kind === 'model' ? 'cube' : 'image'} size={22} />}</div>
      <div className="guide-file-body">
        <div className="guide-file-head">
          <b title={f.name}>{f.name}</b>
          <span className="muted small">{f.kind === 'model' ? (inScene ? `in the scene as "${inScene}"` : '3D model') : 'reference image'}</span>
          {f.kind === 'model' && !inScene && (
            <button className="btn small" onClick={() => addBriefModel(f.id)} title="Put it in the scene now (the agent can also do this)">
              Add to scene
            </button>
          )}
          <button className="icon-btn" title="Remove from the Guide" aria-label={`Remove ${f.name}`} onClick={() => removeBriefFile(f.id)}>
            <Icon name="trash" size={14} />
          </button>
        </div>
        <TextInput
          value={f.note}
          onChange={(v) => updateBrief((b) => void (b.files.find((x) => x.id === f.id)!.note = v))}
          testId="guide-file-note"
        />
        <span className="muted small">
          {f.kind === 'model' ? 'What is it? Part names, real size, how it moves or assembles.' : 'What is it, and what to take from it: the look, a layout, a screen design, colours…'}
        </span>
      </div>
    </li>
  );
}

function Question({ q }: { q: BriefQuestion }) {
  const [text, setText] = useState(q.answer ?? '');
  const answer = (v: string) => updateBrief((b) => void (b.questions.find((x) => x.id === q.id)!.answer = v));
  return (
    <div className={`guide-question${q.answer?.trim() ? ' done' : ''}`} data-testid="guide-question">
      <b>{q.question}</b>
      {q.why && <div className="muted small">{q.why}</div>}
      {q.options && q.options.length > 0 && (
        <div className="guide-options">
          {q.options.map((o) => (
            <button key={o} className={`btn small${q.answer === o ? ' active' : ''}`} onClick={() => (setText(o), answer(o))}>
              {o}
            </button>
          ))}
        </div>
      )}
      <div className="guide-answer">
        <input
          value={text}
          placeholder={q.options?.length ? 'Or write your own answer' : 'Your answer'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && text.trim() && answer(text.trim())}
          data-testid="guide-answer"
        />
        <button className="btn small primary" disabled={!text.trim() || text.trim() === q.answer} onClick={() => answer(text.trim())} data-testid="guide-answer-send">
          {q.answer?.trim() ? 'Change' : 'Answer'}
        </button>
      </div>
    </div>
  );
}
