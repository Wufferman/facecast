import { useMemo, useState } from 'react';
import { useUI } from '../state/ui';
import { newUndoStep, useDoc } from '../state/store';
import { asAuthorSync } from '../state/history';
import { engine } from '../three/engine';
import { applySetup, buildPrompt, docToSetup, parseSetupText, type ApplyResult } from '../core/setup';
import { rebaseSetup } from '../core/setupMerge';
import type { Doc } from '../types';
import { modelInfo, targetResolver } from '../three/aiSetup';
import { downloadBlob } from '../export/download';
import { slug } from '../actions';
import { Icon } from './icons';

const DRAFT_KEY = 'facecast.aiRequest';

function readDraft() {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? '';
  } catch {
    return '';
  }
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for browsers without clipboard permission.
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

const EXAMPLES = [
  'Make the display show an incoming call from 2 s to 5 s, and make the LED blink red only during the call.',
  'Turn the screen into a music player with an animated equalizer, and add a scene "Playing" and a scene "Paused".',
  'Make everything feel premium: subtle glow, slower animations, a charging pulse on the button after 4 seconds.',
];

/**
 * The setup the AI was given (when the prompt or setup was copied). Its answer is applied as
 * changes against this, so edits made in the editor while the AI was working are kept.
 */
let sentSetup: unknown = null;
const remember = (doc: Doc) => (sentSetup = docToSetup(doc));

export default function AiDialog() {
  const open = useUI((s) => s.aiOpen);
  const set = useUI((s) => s.set);
  const toast = useUI((s) => s.toast);
  const doc = useDoc((s) => s.doc);
  const [request, setRequest] = useState(readDraft);
  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [merge, setMerge] = useState<{ kept: string[]; conflicts: string[] } | null>(null);

  const prompt = useMemo(() => (open && engine.model ? buildPrompt(doc, modelInfo(engine, doc), request) : ''), [open, doc, request]);
  if (!open) return null;
  const close = () => set({ aiOpen: false });

  const saveDraft = (v: string) => {
    setRequest(v);
    try {
      localStorage.setItem(DRAFT_KEY, v);
    } catch {
      // ignore
    }
  };

  const check = (text = answer) => {
    const parsed = parseSetupText(text);
    setParseError(parsed.error);
    setMerge(null);
    if (!parsed.setup) return setResult(null);
    const current = useDoc.getState().doc;
    let setup = parsed.setup;
    if (sentSetup) {
      // Keep what was changed in the editor since the prompt was copied.
      const r = rebaseSetup(sentSetup, setup, docToSetup(current) as unknown as Record<string, unknown>);
      if (r.userChanges.length) {
        setup = r.setup as unknown as typeof setup;
        setMerge({ kept: r.userChanges, conflicts: r.conflicts });
      }
    }
    setResult(applySetup(current, setup, targetResolver(engine)));
  };

  const apply = () => {
    if (!result || result.errors.length) return;
    const next = result.doc;
    // One undoable step of its own.
    newUndoStep();
    asAuthorSync({ kind: 'ai' }, () =>
      useDoc.getState().mutate((d) => {
        Object.assign(d, structuredClone(next));
      }),
    );
    const sel = useUI.getState().selectedSurfaceId;
    if (sel && !next.surfaces.some((s) => s.id === sel)) useUI.getState().selectSurface(next.surfaces[0]?.id ?? null);
    toast('AI setup applied — press Ctrl+Z to undo', 'success');
    setAnswer('');
    setResult(null);
    setMerge(null);
    sentSetup = null;
    close();
  };

  const sizeKb = (prompt.length / 1024).toFixed(0);

  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal ai-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="AI setup" data-testid="ai-dialog">
        <header>
          <h2>
            <Icon name="wand" size={18} /> AI setup assistant
          </h2>
          <button className="icon-btn" onClick={close} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>
        <p className="muted">
          Let an AI chat assistant design the effects for you. facecast writes a prompt with instructions, a reference of everything it can do, a
          description of your model's parts and the current setup. The AI answers with a new setup as JSON, which you paste back here.
        </p>

        <section className="ai-step">
          <h3>
            <span className="step-no">1</span> Describe what you want
          </h3>
          <textarea
            rows={4}
            value={request}
            onChange={(e) => saveDraft(e.target.value)}
            placeholder={EXAMPLES[0]}
            data-testid="ai-request"
          />
          <div className="ai-examples">
            {EXAMPLES.map((ex) => (
              <button key={ex} className="mini-btn" onClick={() => saveDraft(ex)} title={ex}>
                {ex.slice(0, 44)}…
              </button>
            ))}
          </div>
        </section>

        <section className="ai-step">
          <h3>
            <span className="step-no">2</span> Copy the prompt and paste it into your AI
          </h3>
          <div className="row">
            <button
              className="btn primary"
              data-testid="ai-copy"
              disabled={!prompt}
              onClick={async () => {
                // What the AI is given is the project now, not when the clipboard is done.
                const given = useDoc.getState().doc;
                const ok = await copy(prompt);
                if (ok) remember(given);
                setCopied(ok);
                toast(ok ? 'Prompt copied — paste it into your AI chat' : 'Could not copy; use Download instead', ok ? 'success' : 'error');
                setTimeout(() => setCopied(false), 2500);
              }}
            >
              <Icon name="copy" /> {copied ? 'Copied!' : 'Copy prompt'}
            </button>
            <button className="btn" disabled={!prompt} onClick={() => remember(useDoc.getState().doc) && downloadBlob(new Blob([prompt], { type: 'text/markdown' }), `${slug(doc.name)}-ai-prompt.md`)}>
              <Icon name="download" /> Download .md
            </button>
            <button className="btn" onClick={() => copy(JSON.stringify(docToSetup(doc), null, 1)).then((ok) => ok && (remember(doc), toast('Setup JSON copied', 'success')))} title="Only the current setup as JSON, without instructions">
              Copy setup JSON
            </button>
            <span className="muted small">{sizeKb} KB · {engine.meshes.length} model parts described</span>
          </div>
          <details className="ai-preview">
            <summary>Preview the prompt</summary>
            <pre>{prompt}</pre>
          </details>
          <p className="hint">Tip: if the AI asks questions instead of answering, reply “make your own choices and return the JSON”.</p>
        </section>

        <section className="ai-step">
          <h3>
            <span className="step-no">3</span> Paste the AI's answer
          </h3>
          <textarea
            rows={6}
            className="code"
            value={answer}
            placeholder={'Paste the whole reply — facecast finds the ```json block.'}
            onChange={(e) => {
              setAnswer(e.target.value);
              setResult(null);
              setParseError(null);
            }}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text');
              if (text) setTimeout(() => check(text), 0);
            }}
            data-testid="ai-answer"
          />
          <div className="row">
            <button className="btn" disabled={!answer.trim()} onClick={() => check()} data-testid="ai-check">
              Check
            </button>
            <button className="btn primary" disabled={!result || result.errors.length > 0} onClick={apply} data-testid="ai-apply">
              <Icon name="wand" /> Apply to project
            </button>
            <span className="muted small">Applying is one undo step (Ctrl+Z).</span>
          </div>
          {parseError && <div className="ai-msg error">{parseError}</div>}
          {result && (
            <div className="ai-result" data-testid="ai-result">
              {result.errors.length > 0 && (
                <div className="ai-msg error">
                  <b>Can't apply yet — {result.errors.length} problem{result.errors.length === 1 ? '' : 's'}:</b>
                  <ul>{result.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                  <span className="small">Tip: paste these messages back to the AI and ask it to fix the JSON.</span>
                </div>
              )}
              {result.errors.length === 0 && (
                <div className="ai-msg ok">
                  <b>Ready to apply:</b>
                  <ul>{result.summary.map((s, i) => <li key={i}>{s}</li>)}</ul>
                </div>
              )}
              {merge && (
                <div className="ai-msg ok" data-testid="ai-kept">
                  <b>
                    Keeps {merge.kept.length} change{merge.kept.length === 1 ? '' : 's'} you made in the editor since copying the prompt
                  </b>
                  <ul>
                    {merge.kept.slice(0, 8).map((k, i) => (
                      <li key={i}>{k}</li>
                    ))}
                    {merge.kept.length > 8 && <li>…and {merge.kept.length - 8} more</li>}
                  </ul>
                  {merge.conflicts.length > 0 && (
                    <span className="small">
                      Also changed by the AI (its version is used): {merge.conflicts.slice(0, 5).join('; ')}
                      {merge.conflicts.length > 5 ? '…' : ''}
                    </span>
                  )}
                </div>
              )}
              {result.warnings.length > 0 && (
                <div className="ai-msg warn">
                  <b>Adjusted automatically:</b>
                  <ul>{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
