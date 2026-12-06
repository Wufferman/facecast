import { SupportNote } from './Support';
import { useEffect, useRef, useState } from 'react';
import { useUI, type ExportTab } from '../state/ui';
import { useDoc } from '../state/store';
import { usePlayhead } from '../state/playhead';
import { Field, NumberInput, Segmented, Select, TextInput, Toggle } from './controls';
import { Icon } from './icons';
import { downloadBlob } from '../export/download';
import { slug, saveProject, loadProjectFile, setPublish } from '../actions';
import { normalizeDomains } from '../core/locked';
import { AbortedError } from '../export/render';
import { getAssetBlob } from '../state/assets';
import { editFrames, editLength, editPieces, type EditPiece } from '../core/edits';
import type { EditList } from '../types';

type Res = { id: string; label: string; w: number; h: number };
const MOVIE_PRESETS: Res[] = [
  { id: '720p', label: '720p', w: 1280, h: 720 },
  { id: '1080p', label: '1080p', w: 1920, h: 1080 },
  { id: '4k', label: '4K', w: 3840, h: 2160 },
  { id: 'square', label: 'Square 1080', w: 1080, h: 1080 },
  { id: 'vertical', label: 'Vertical 9:16', w: 1080, h: 1920 },
  { id: 'portrait', label: 'Portrait 4:5', w: 1080, h: 1350 },
];
const STILL_PRESETS: Res[] = [
  ...MOVIE_PRESETS,
  { id: '6k', label: '6K', w: 6144, h: 3456 },
];

interface Busy {
  label: string;
  done: number;
  total: number;
  controller: AbortController;
}

function useBusy() {
  const [busy, setBusy] = useState<Busy | null>(null);
  const [finished, setFinished] = useState(false);
  const toast = useUI((s) => s.toast);
  const run = async (label: string, total: number, fn: (signal: AbortSignal, progress: (d: number, t: number) => void) => Promise<void>) => {
    const controller = new AbortController();
    setBusy({ label, done: 0, total, controller });
    const started = performance.now();
    try {
      await fn(controller.signal, (done, t) => setBusy((b) => (b ? { ...b, done, total: t } : b)));
      toast(`${label} finished in ${((performance.now() - started) / 1000).toFixed(1)}s`, 'success');
      setFinished(true);
    } catch (e) {
      if (e instanceof AbortedError || (e as Error).name === 'AbortError') toast('Export cancelled');
      else {
        console.error(e);
        toast(`Export failed: ${(e as Error).message}`, 'error');
      }
    } finally {
      setBusy(null);
    }
  };
  return { busy, run, finished };
}

function ResolutionPicker({ presets, value, onChange, custom, setCustom }: { presets: Res[]; value: string; onChange: (v: string) => void; custom: [number, number]; setCustom: (v: [number, number]) => void }) {
  return (
    <>
      <div className="preset-grid">
        {[...presets, { id: 'custom', label: 'Custom', w: custom[0], h: custom[1] }].map((p) => (
          <button key={p.id} className={`btn ${value === p.id ? 'on' : ''}`} onClick={() => onChange(p.id)} data-testid={`res-${p.id}`}>
            {p.label}
            {p.id !== 'custom' && <span className="muted small">{p.w}×{p.h}</span>}
          </button>
        ))}
      </div>
      {value === 'custom' && (
        <div className="row">
          <Field label="Width">
            <NumberInput slider={false} value={custom[0]} min={16} max={8192} step={2} onChange={(v) => setCustom([Math.round(v), custom[1]])} />
          </Field>
          <Field label="Height">
            <NumberInput slider={false} value={custom[1]} min={16} max={8192} step={2} onChange={(v) => setCustom([custom[0], Math.round(v)])} />
          </Field>
        </div>
      )}
    </>
  );
}

function resolve(presets: Res[], id: string, custom: [number, number]): [number, number] {
  const p = presets.find((x) => x.id === id);
  return p ? [p.w, p.h] : custom;
}

/**
 * What part of the timeline to render: all of it, one clip (a named scene, e.g. made with
 * Camera move → Save as clip) or a custom start and length.
 */
function useClipRange(initialDuration: number, durationTestId?: string, maxDuration = 600, withEdits = false) {
  const scenes = useDoc((s) => s.doc.scenes);
  const doc = useDoc((s) => s.doc);
  const edits = withEdits ? (doc.edits ?? []) : [];
  const [range, setRange] = useState('all');
  const [start, setStart] = useState(0);
  const [duration, setDuration] = useState(initialDuration);
  const scene = scenes.find((s) => s.id === range);
  const edit = edits.find((e) => e.id === range) ?? null;
  const pieces = edit ? editPieces(doc, edit) : null;
  const eff = edit && pieces?.length
    ? { start: pieces[0].start, duration: editLength(pieces), name: edit.name }
    : scene
      ? { start: scene.start, duration: Math.max(0.05, scene.end - scene.start), name: scene.name }
      : { start: range === 'custom' ? start : 0, duration, name: null as string | null };
  const fields = (
    <>
      {(scenes.length > 0 || edits.length > 0) && (
        <Field label="Range" title="Render one clip (a named scene on the timeline), an edit (a cut-down of clips) or a custom part">
          <Select
            value={range}
            onChange={setRange}
            options={[
              { value: 'all', label: 'From the start' },
              ...scenes.map((s) => ({ value: s.id, label: `Clip: ${s.name} (${s.start.toFixed(1)}–${s.end.toFixed(1)} s)` })),
              ...edits.map((e) => ({ value: e.id, label: `Edit: ${e.name} (${editLength(editPieces(doc, e)).toFixed(1)} s${e.size ? `, ${e.size[0]}×${e.size[1]}` : ''})` })),
              { value: 'custom', label: 'Custom range' },
            ]}
            testId="export-range"
          />
        </Field>
      )}
      {edit && pieces && <div className="muted small" data-testid="export-edit-cuts">{pieces.map((p) => p.label).join(' → ') || 'No cuts'}{edit.size ? ` · ${edit.size[0]}×${edit.size[1]}${edit.reframe === 'fit' ? ', fit' : ''}` : ''}</div>}
      {range === 'custom' && (
        <Field label="Start (s)">
          <NumberInput value={start} min={0} max={600} step={0.1} slider={false} onChange={setStart} testId="export-start" />
        </Field>
      )}
      {!scene && !edit && (
        <Field label="Duration (s)">
          <NumberInput value={duration} min={0.1} max={maxDuration} step={0.1} slider={false} onChange={setDuration} testId={durationTestId} />
        </Field>
      )}
    </>
  );
  return { ...eff, fields, scenes, edit: pieces?.length ? edit : null, pieces, edits };
}

function MovieTab({ run }: { run: ReturnType<typeof useBusy>['run'] }) {
  const doc = useDoc((s) => s.doc);
  const [format, setFormat] = useState<'mp4' | 'webm' | 'png'>('mp4');
  const [res, setRes] = useState('1080p');
  const [custom, setCustom] = useState<[number, number]>([1600, 900]);
  const [fps, setFps] = useState(doc.timeline.fps);
  const [quality, setQuality] = useState<'standard' | 'high' | 'max'>('high');
  const range = useClipRange(doc.timeline.duration, 'movie-duration', 600, true);
  const { duration } = range;
  const [transparent, setTransparent] = useState(false);
  const [support, setSupport] = useState<{ mp4: boolean; webm: boolean } | null>(null);
  const [w, h] = resolve(MOVIE_PRESETS, res, custom);
  useEffect(() => {
    let live = true;
    import('../export/video').then((m) => m.supportedVideoFormats(w, h, fps)).then((s) => live && setSupport(s));
    return () => {
      live = false;
    };
  }, [w, h, fps]);
  useEffect(() => {
    if (support && format === 'mp4' && !support.mp4 && support.webm) setFormat('webm');
  }, [support, format]);
  const frames = Math.max(1, Math.round(duration * fps));
  const alphaOk = format !== 'mp4';
  /** Renders one range, or the pieces of an edit back to back at its size, and downloads it. */
  const renderRange = async (start: number, length: number, clipName: string | null, signal: AbortSignal, progress: (d: number, t: number) => void, edit?: { list: EditList; pieces: EditPiece[] }) => {
    const [ow, oh] = edit?.list.size ?? [w, h];
    const cut = edit ? editFrames(edit.pieces, fps) : null;
    const n = cut ? cut.times.length : Math.max(1, Math.round(length * fps));
    const job = {
      width: ow,
      height: oh,
      fps,
      start: cut ? cut.times[0] : start,
      frames: n,
      ...(cut && edit!.pieces.length > 1 ? { times: cut.times, segments: cut.segments } : {}),
      ...(edit?.list.reframe === 'fit' ? { fitAspect: 16 / 9 } : {}),
      transparent: transparent && alphaOk,
      signal,
      onProgress: progress,
    };
    const name = `${slug(doc.name)}${clipName ? `-${slug(clipName)}` : ''}-${ow}x${oh}`;
    if (format === 'png') {
      const { renderPngSequence } = await import('../export/images');
      downloadBlob(await renderPngSequence(job, slug(doc.name)), `${name}-png.zip`);
    } else {
      const { encodeVideo } = await import('../export/video');
      const a = doc.audio;
      const audioBlob = a?.assetId ? getAssetBlob(a.assetId) : null;
      const out = await encodeVideo(format, job, a && audioBlob ? { blob: audioBlob, offset: a.offset, volume: a.volume } : null, quality);
      if (audioBlob && !out.audio) useUI.getState().toast('This browser cannot encode audio here, so the video has no sound.');
      downloadBlob(out.blob, `${name}.${format}`);
    }
  };
  const downloadCaptions = async (f: 'srt' | 'vtt') => {
    const { toSrt, toVtt, cuesForEdit } = await import('../core/captions');
    const cues = range.edit && range.pieces ? cuesForEdit(doc.captions!.cues, range.pieces) : doc.captions!.cues;
    downloadBlob(new Blob([f === 'srt' ? toSrt(cues) : toVtt(cues)], { type: 'text/plain' }), `${slug(doc.name)}${range.edit ? `-${slug(range.edit.name)}` : ''}.${f}`);
  };
  const go = () => run(`${format.toUpperCase()} export`, frames, (signal, progress) => renderRange(range.start, duration, range.name, signal, progress, range.edit && range.pieces ? { list: range.edit, pieces: range.pieces } : undefined));
  const goEdits = () => {
    const all = range.edits.map((list) => ({ list, pieces: editPieces(doc, list) })).filter((e) => e.pieces.length);
    const total = all.reduce((a, e) => a + editFrames(e.pieces, fps).times.length, 0);
    return run(`${all.length} edits`, total, async (signal, progress) => {
      let done = 0;
      for (const e of all) {
        await renderRange(0, 0, e.list.name, signal, (d) => progress(done + d, total), e);
        done += editFrames(e.pieces, fps).times.length;
      }
    });
  };
  const goAll = () => {
    const clips = range.scenes;
    const total = clips.reduce((n, c) => n + Math.max(1, Math.round((c.end - c.start) * fps)), 0);
    return run(`${clips.length} clips`, total, async (signal, progress) => {
      let done = 0;
      for (const c of clips) {
        const n = Math.max(1, Math.round((c.end - c.start) * fps));
        await renderRange(c.start, c.end - c.start, c.name, signal, (d) => progress(done + d, total));
        done += n;
      }
    });
  };
  return (
    <>
      <Field label="Format">
        <Segmented
          value={format}
          onChange={setFormat}
          options={[
            { value: 'mp4', label: 'MP4 (H.264)' },
            { value: 'webm', label: 'WebM' },
            { value: 'png', label: 'PNG sequence' },
          ]}
        />
      </Field>
      {support && format !== 'png' && !support[format] && (
        <div className="note">This browser cannot encode {format.toUpperCase()} at {w}×{h}. {support.webm ? 'Try WebM.' : 'Try a PNG sequence, or use Chrome/Edge for WebCodecs video encoding.'}</div>
      )}
      <ResolutionPicker presets={MOVIE_PRESETS} value={res} onChange={setRes} custom={custom} setCustom={setCustom} />
      <Field label="Frame rate">
        <Select value={String(fps)} onChange={(v) => setFps(Number(v))} options={['24', '25', '30', '50', '60'].map((v) => ({ value: v, label: `${v} fps` }))} />
      </Field>
      {format !== 'png' && (
        <Field label="Quality" title="Higher quality keeps coloured edges and dark gradients clean while things move; files get bigger">
          <Segmented
            value={quality}
            onChange={setQuality}
            options={[
              { value: 'standard', label: 'Standard', title: 'Smallest files' },
              { value: 'high', label: 'High', title: 'Clean motion; the default' },
              { value: 'max', label: 'Maximum', title: 'For editing or re-encoding later' },
            ]}
          />
        </Field>
      )}
      {range.fields}
      {(doc.captions?.cues.length ?? 0) > 0 && (
        <Field label="Subtitles" title="Captions for sound-off viewing: drawn into the video, and/or as a file next to it">
          <span data-testid="captions-burn"><Toggle value={!!doc.captions?.burnIn} onChange={(v) => useDoc.getState().mutate((d) => void (d.captions && (d.captions.burnIn = v)))} label="Burn in" /></span>
          {(['srt', 'vtt'] as const).map((f) => (
            <button key={f} className="btn small" onClick={() => downloadCaptions(f)} data-testid={`captions-${f}`} title={`${doc.captions!.cues.length} cues as ${f === 'srt' ? 'SRT' : 'WebVTT'}${range.edit ? `, timed for “${range.edit.name}”` : ''}`}>
              .{f}
            </button>
          ))}
        </Field>
      )}
      <Field label="Transparent">
        <Toggle value={transparent && alphaOk} onChange={setTransparent} label={alphaOk ? 'Alpha channel' : 'Not available for MP4'} />
      </Field>
      <p className="muted small">
        {frames} frames, rendered offline frame by frame — every frame is exact, however long it takes. Camera keys, keyframes, video layers and the turntable are all sampled at each frame time.
      </p>
      <div className="export-actions">
        <button className="btn primary" onClick={go} disabled={format !== 'png' && support !== null && !support[format]} data-testid="render-movie">
          <Icon name="film" /> Render {range.name ? `“${range.name}”` : format === 'png' ? 'PNG sequence' : format.toUpperCase()}
        </button>
        {range.edits.length > 1 && (
          <button className="btn" onClick={goEdits} disabled={format !== 'png' && support !== null && !support[format]} title="Render every edit (cut-down) as its own file, each at its own size" data-testid="render-all-edits">
            Render all {range.edits.length} edits
          </button>
        )}
        {range.scenes.length > 1 && (
          <button className="btn" onClick={goAll} disabled={format !== 'png' && support !== null && !support[format]} title="Render every clip (named scene) as its own file" data-testid="render-all-clips">
            Render all {range.scenes.length} clips
          </button>
        )}
      </div>
    </>
  );
}

function ImageTab({ run }: { run: ReturnType<typeof useBusy>['run'] }) {
  const doc = useDoc((s) => s.doc);
  const playhead = usePlayhead((s) => s.time);
  const [res, setRes] = useState('4k');
  const [custom, setCustom] = useState<[number, number]>([2400, 2400]);
  const [time, setTime] = useState(Number(playhead.toFixed(2)));
  const [transparent, setTransparent] = useState(false);
  const [w, h] = resolve(STILL_PRESETS, res, custom);
  const go = () =>
    run('PNG still', 1, async (signal) => {
      const { renderStill } = await import('../export/images');
      const blob = await renderStill({ width: w, height: h, fps: doc.timeline.fps, start: time, transparent, signal });
      downloadBlob(blob, `${slug(doc.name)}-${time.toFixed(2)}s-${w}x${h}.png`);
    });
  return (
    <>
      <ResolutionPicker presets={STILL_PRESETS} value={res} onChange={setRes} custom={custom} setCustom={setCustom} />
      <Field label="Time (s)">
        <NumberInput value={time} min={0} max={doc.timeline.duration} step={0.01} onChange={setTime} />
      </Field>
      <Field label="Transparent">
        <Toggle value={transparent} onChange={setTransparent} label="Transparent background" />
      </Field>
      <div className="export-actions">
        <button className="btn primary" onClick={go} data-testid="render-still">
          <Icon name="image" /> Render PNG
        </button>
      </div>
    </>
  );
}

function GifTab({ run }: { run: ReturnType<typeof useBusy>['run'] }) {
  const doc = useDoc((s) => s.doc);
  const [width, setWidth] = useState(480);
  const [aspect, setAspect] = useState<'1:1' | '16:9' | '9:16' | '4:5'>('1:1');
  const [fps, setFps] = useState(20);
  const range = useClipRange(Math.min(doc.timeline.duration, 3), undefined, 20);
  const { duration } = range;
  const [transparent, setTransparent] = useState(false);
  const ratio = { '1:1': 1, '16:9': 9 / 16, '9:16': 16 / 9, '4:5': 5 / 4 }[aspect];
  const h = Math.round((width * ratio) / 2) * 2;
  const frames = Math.max(1, Math.round(duration * fps));
  const go = () =>
    run('GIF export', frames, async (signal, progress) => {
      const { renderGif } = await import('../export/images');
      const blob = await renderGif({ width, height: h, fps, start: range.start, frames, transparent, signal, onProgress: progress });
      downloadBlob(blob, `${slug(doc.name)}${range.name ? `-${slug(range.name)}` : ''}-${width}x${h}.gif`);
    });
  return (
    <>
      <p className="muted small">Best for short loops — an LED blink, a charging pulse. Set the timeline duration to one loop for a seamless GIF.</p>
      <Field label="Width">
        <Select value={String(width)} onChange={(v) => setWidth(Number(v))} options={['240', '320', '480', '640', '800'].map((v) => ({ value: v, label: `${v} px` }))} />
      </Field>
      <Field label="Aspect">
        <Segmented value={aspect} onChange={setAspect} options={(['1:1', '16:9', '9:16', '4:5'] as const).map((v) => ({ value: v, label: v }))} />
      </Field>
      <Field label="Frame rate">
        <Select value={String(fps)} onChange={(v) => setFps(Number(v))} options={['10', '12', '15', '20', '25', '30'].map((v) => ({ value: v, label: `${v} fps` }))} />
      </Field>
      {range.fields}
      <Field label="Transparent">
        <Toggle value={transparent} onChange={setTransparent} label="1-bit transparency" />
      </Field>
      <div className="export-actions">
        <button className="btn primary" onClick={go}>
          Render GIF ({width}×{h}, {frames} frames)
        </button>
      </div>
    </>
  );
}

function ThreeDTab({ run }: { run: ReturnType<typeof useBusy>['run'] }) {
  const doc = useDoc((s) => s.doc);
  const playhead = usePlayhead((s) => s.time);
  const [autoplay, setAutoplay] = useState(true);
  const [controls, setControls] = useState(true);
  const [branding, setBranding] = useState(true);
  return (
    <>
      <h3>GLB (static)</h3>
      <p className="muted small">The model with each Surface baked in as a textured mesh, using the frame at the playhead ({playhead.toFixed(2)}s). Glow is stored as emissive strength.</p>
      <div className="note">
        Plain glTF/GLB cannot carry animated canvas or video textures, so a GLB holds one frame. For live, animated surfaces use the HTML viewer below or a movie export.
      </div>
      <div className="export-actions">
        <button
          className="btn primary"
          data-testid="export-glb"
          onClick={() =>
            run('GLB export', 1, async () => {
              const { exportGlb } = await import('../export/glb');
              const buf = await exportGlb(usePlayhead.getState().time);
              downloadBlob(new Blob([buf], { type: 'model/gltf-binary' }), `${slug(doc.name)}.glb`);
            })
          }
        >
          <Icon name="cube" /> Export GLB
        </button>
      </div>
      <h3>Embed on a website</h3>
      <p className="muted small">
        Save the project, upload the .facecast file next to your page and use the <code>&lt;facecast-viewer&gt;</code> web component — like model-viewer, with live Surfaces.{' '}
        <a href={`${import.meta.env.BASE_URL}embed.html`} target="_blank" rel="noreferrer">
          All attributes and examples
        </a>
      </p>
      <pre className="snippet">{`<script src="${new URL(`${import.meta.env.BASE_URL}facecast-viewer.min.js`, location.href).href}"></script>
<facecast-viewer src="${slug(doc.name)}.facecast" camera-controls autoplay ar></facecast-viewer>`}</pre>
      <ViewerCopyOptions />
      <div className="export-actions">
        <button className="btn" onClick={() => navigator.clipboard?.writeText((document.querySelector('.snippet') as HTMLElement).innerText)}>
          Copy snippet
        </button>
        <button className="btn primary" onClick={() => saveProject({ forViewer: true })} data-testid="save-viewer-3d">
          <Icon name="download" /> Save .facecast{doc.publish?.viewOnly ? ' (view only)' : ''}
        </button>
      </div>
      <h3>Interactive HTML viewer</h3>
      <p className="muted small">One self-contained .html file: model, live animated surfaces, camera moves and assets. Open it in a browser or embed it with an iframe.</p>
      <Field label="Autoplay">
        <Toggle value={autoplay} onChange={setAutoplay} />
      </Field>
      <Field label="Orbit controls">
        <Toggle value={controls} onChange={setControls} />
      </Field>
      <Field label="Credit link">
        <Toggle value={branding} onChange={setBranding} label="“made with facecast”" />
      </Field>
      <div className="export-actions">
        <button
          className="btn primary"
          data-testid="export-html"
          onClick={() =>
            run('HTML viewer export', 1, async () => {
              const { exportHtmlViewer } = await import('../export/html');
              downloadBlob(await exportHtmlViewer({ autoplay, controls, branding }), `${slug(doc.name)}-viewer.html`);
            })
          }
        >
          <Icon name="download" /> Export HTML viewer
        </button>
      </div>
    </>
  );
}

/** Editable or view-only copies for viewers (saved with the project). */
function ViewerCopyOptions() {
  const publish = useDoc((s) => s.doc.publish);
  const viewOnly = !!publish?.viewOnly;
  return (
    <div className="viewer-copy" data-testid="viewer-copy">
      <Field label="Visitors get">
        <Segmented
          value={viewOnly ? 'locked' : 'editable'}
          onChange={(v) => setPublish({ viewOnly: v === 'locked' })}
          options={[
            { value: 'editable', label: 'Editable file', title: 'A normal .facecast: anyone who downloads it can open it in facecast' },
            { value: 'locked', label: 'View only', title: 'Plays in <facecast-viewer>, but facecast refuses to open it for editing' },
          ]}
        />
      </Field>
      {viewOnly ? (
        <>
          <p className="muted small">
            The file plays in <code>&lt;facecast-viewer&gt;</code>, but facecast won't open it for editing and unzipping it shows only the poster: the project and every
            asset are encrypted. <b>Keep your editable project</b> to make changes later. Like any 3D shown on the web, a determined person can still capture what the
            browser displays; this stops casual copying and re-editing.
          </p>
          <Field label="Only on sites" title="Optional: the file only plays on these sites and their subdomains (and on localhost for testing)">
            <TextInput value={(publish?.domains ?? []).join(', ')} onChange={(v) => setPublish({ domains: normalizeDomains(v) })} testId="viewer-domains" />
          </Field>
          <p className="muted small">Optional, e.g. <code>example.com, shop.example.org</code>. Leave empty to play anywhere.</p>
        </>
      ) : (
        <p className="muted small">A normal project file: visitors who download it can open and edit it in facecast.</p>
      )}
    </div>
  );
}

function ProjectTab() {
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <p className="muted small">A .facecast file is a zip with the model, every Surface, layer and keyframe, camera shots and all imported media. Your work also autosaves in this browser.</p>
      <div className="export-actions">
        <button className="btn" onClick={() => fileRef.current?.click()}>
          <Icon name="upload" /> Open project…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".facecast"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) loadProjectFile(f);
            e.target.value = '';
          }}
        />
        <button className="btn primary" onClick={() => saveProject()}>
          <Icon name="download" /> Save project
        </button>
      </div>
      <h3>For &lt;facecast-viewer&gt;</h3>
      <p className="muted small">
        The same file, minus anything a viewer doesn't need to download. The soundtrack follows its “In viewers” setting (Embed, Link or Leave out); its small
        reaction data is always kept, so visuals still move to the music.
      </p>
      <ViewerCopyOptions />
      <div className="export-actions">
        <button className="btn" onClick={() => saveProject({ forViewer: true })} data-testid="save-for-viewer">
          <Icon name="download" /> Save for viewer
        </button>
      </div>
    </>
  );
}

const TABS: { id: ExportTab; label: string }[] = [
  { id: 'movie', label: 'Movie' },
  { id: 'image', label: 'Still image' },
  { id: 'gif', label: 'GIF' },
  { id: '3d', label: '3D & web' },
  { id: 'project', label: 'Project' },
];

export default function ExportDialog() {
  const tab = useUI((s) => s.exportOpen);
  const set = useUI((s) => s.set);
  const { busy, run, finished } = useBusy();
  if (!tab) return null;
  const close = () => !busy && set({ exportOpen: null });
  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Export" data-testid="export-dialog">
        <header>
          <h2>Export</h2>
          <button className="icon-btn" onClick={close} aria-label="Close" disabled={!!busy}>
            <Icon name="x" />
          </button>
        </header>
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => !busy && set({ exportOpen: t.id })} data-testid={`tab-${t.id}`}>
              {t.label}
            </button>
          ))}
        </nav>
        {busy && (
          <div data-testid="export-progress">
            <p>
              {busy.label}… {busy.total > 1 ? `frame ${busy.done} / ${busy.total}` : ''}
            </p>
            <div className="progress">
              <div style={{ width: `${busy.total ? (busy.done / busy.total) * 100 : 0}%` }} />
            </div>
            <div className="export-actions">
              <button className="btn" onClick={() => busy.controller.abort()} data-testid="cancel-export">
                Cancel
              </button>
            </div>
          </div>
        )}
        <div style={{ display: busy ? 'none' : undefined }}>
            {tab === 'movie' && <MovieTab run={run} />}
            {tab === 'image' && <ImageTab run={run} />}
            {tab === 'gif' && <GifTab run={run} />}
            {tab === '3d' && <ThreeDTab run={run} />}
            {tab === 'project' && <ProjectTab />}
        </div>
        {finished && !busy && <SupportNote lead="Your export is ready. If facecast saved you some time," dismissible />}
      </div>
    </div>
  );
}
