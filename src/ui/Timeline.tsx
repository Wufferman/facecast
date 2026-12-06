import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { useDoc } from '../state/store';
import { usePlayhead } from '../state/playhead';
import { useUI } from '../state/ui';
import { IconButton, Select } from './controls';
import { addCameraKey, gotoShot, playSceneFromView } from '../actions';
import { DEFAULT_TRANSITION } from '../three/transition';
import type { CameraPath, Doc, EaseName, Keyframe, Layer, LayerSpan, Scene } from '../types';
import { CAMERA_PATHS } from '../types';
import { uid } from '../core/ids';
import { EASES } from '../core/easing';
import { Icon } from './icons';
import { viewOf } from './popout';
import { CameraMoveButton } from './CameraMove';
import { base64ToBytes } from '../core/audio';
import type { Soundtrack } from '../types';

interface KeyRef {
  kind: 'camera' | 'surface' | 'layer' | 'object';
  objectId?: string;
  surfaceId?: string;
  layerId?: string;
  track?: string;
  id: string;
  t: number;
}

/** Moves with playback without re-rendering React: the DOM node is updated directly. */
function Playhead({ duration }: { duration: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const place = (t: number) => {
      if (ref.current) ref.current.style.left = `${(t / duration) * 100}%`;
    };
    place(usePlayhead.getState().time);
    return usePlayhead.subscribe((s, prev) => {
      if (s.time !== prev.time) place(s.time);
    });
  }, [duration]);
  return <div className="tl-playhead" ref={ref} />;
}

function TimeReadout() {
  // Text only needs ~10 updates per second.
  const time = usePlayhead((s) => Math.round(s.time * 10) / 10);
  const duration = useDoc((s) => s.doc.timeline.duration);
  return (
    <span className="tl-time" data-testid="time">
      {time.toFixed(2)} <span className="muted">/ {duration.toFixed(2)}s</span>
    </span>
  );
}

function Ruler({ duration }: { duration: number }) {
  const step = duration <= 4 ? 0.5 : duration <= 12 ? 1 : duration <= 40 ? 5 : 10;
  const ticks = [];
  for (let t = 0; t <= duration + 1e-6; t += step) ticks.push(t);
  return (
    <div className="tl-ruler">
      {ticks.map((t) => (
        <span key={t} style={{ left: `${(t / duration) * 100}%` }}>
          {Number(t.toFixed(2))}s
        </span>
      ))}
    </div>
  );
}

function moveKey(ref: KeyRef, t: number) {
  useDoc.getState().mutate((d: Doc) => {
    const fix = (keys: Keyframe[] | undefined) => {
      const k = keys?.find((x) => x.id === ref.id);
      if (k) k.t = t;
      keys?.sort((a, b) => a.t - b.t);
    };
    if (ref.kind === 'camera') {
      const k = d.cameraKeys.find((x) => x.id === ref.id);
      if (k) k.t = t;
      d.cameraKeys.sort((a, b) => a.t - b.t);
      return;
    }
    if (ref.kind === 'object') {
      fix(d.objects.find((o) => o.id === ref.objectId)?.tracks[ref.track!]);
      return;
    }
    const s = d.surfaces.find((x) => x.id === ref.surfaceId);
    if (!s) return;
    if (ref.kind === 'surface') fix(s.tracks[ref.track!]);
    else fix(s.layers.find((l) => l.id === ref.layerId)?.tracks[ref.track!]);
  });
}

function deleteKey(ref: KeyRef) {
  useDoc.getState().mutate((d: Doc) => {
    if (ref.kind === 'camera') {
      d.cameraKeys = d.cameraKeys.filter((k) => k.id !== ref.id);
      return;
    }
    if (ref.kind === 'object') {
      const tracks = d.objects.find((o) => o.id === ref.objectId)?.tracks;
      if (!tracks?.[ref.track!]) return;
      tracks[ref.track!] = tracks[ref.track!].filter((k) => k.id !== ref.id);
      if (!tracks[ref.track!].length) delete tracks[ref.track!];
      return;
    }
    const s = d.surfaces.find((x) => x.id === ref.surfaceId);
    if (!s) return;
    const tracks = ref.kind === 'surface' ? s.tracks : s.layers.find((l) => l.id === ref.layerId)?.tracks;
    if (!tracks) return;
    tracks[ref.track!] = tracks[ref.track!].filter((k) => k.id !== ref.id);
    if (!tracks[ref.track!].length) delete tracks[ref.track!];
  });
}

export function Timeline() {
  const doc = useDoc((s) => s.doc);
  const { duration, fps, loop } = doc.timeline;
  const playing = usePlayhead((s) => s.playing);
  const cameraFollow = useUI((s) => s.cameraFollow);
  const selectedLayerId = useUI((s) => s.selectedLayerId);
  const selectedCameraKey = useUI((s) => s.selectedCameraKey);
  const camKey = doc.cameraKeys.find((k) => k.id === selectedCameraKey);
  const selectedScene = useUI((s) => s.selectedScene);
  const activeScene = usePlayhead((s) => s.scene);
  const scene = doc.scenes.find((s) => s.id === selectedScene);
  const addScene = () => {
    const t = usePlayhead.getState().time;
    const start = Math.min(t, Math.max(0, duration - 0.5));
    const id = uid('sc');
    mutate((d) => {
      let n = d.scenes.length + 1;
      while (d.scenes.some((s) => s.name === `Scene ${n}`)) n++;
      d.scenes.push({ id, name: `Scene ${n}`, start, end: Math.min(duration, start + 2), loop: true, next: null });
    });
    useUI.getState().set({ selectedScene: id });
  };
  const updateScene = (fn: (s: Scene) => void) =>
    mutate((d) => {
      const sc = d.scenes.find((x) => x.id === selectedScene);
      if (sc) fn(sc);
    });
  const lanesRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(() => {
    try {
      return Number(localStorage.getItem('facecast.timelineHeight')) || undefined;
    } catch {
      return undefined;
    }
  });
  const startResize = (e: RPointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().height;
    const move = (ev: PointerEvent) => {
      const h = Math.round(Math.min(window.innerHeight * 0.7, Math.max(110, startH + startY - ev.clientY)));
      setHeight(h);
      try {
        localStorage.setItem('facecast.timelineHeight', String(h));
      } catch {
        // ignore
      }
    };
    const up = () => {
      viewOf(e).removeEventListener('pointermove', move);
      viewOf(e).removeEventListener('pointerup', up);
    };
    viewOf(e).addEventListener('pointermove', move);
    viewOf(e).addEventListener('pointerup', up);
  };
  const mutate = useDoc((s) => s.mutate);

  const timeAt = (clientX: number) => {
    const r = lanesRef.current!.getBoundingClientRect();
    const t = ((clientX - r.left) / r.width) * duration;
    return Math.min(duration, Math.max(0, Math.round(t * fps) / fps));
  };

  const scrub = (e: RPointerEvent) => {
    if ((e.target as HTMLElement).closest('.tl-key, .tl-span')) return;
    const t = timeAt(e.clientX);
    // Scrubbing outside the active scene leaves it, so playback then covers the whole timeline.
    const ph = usePlayhead.getState();
    const active = ph.scene ? doc.scenes.find((s) => s.id === ph.scene) : undefined;
    usePlayhead.setState({ playing: false, time: t, scene: active && t >= active.start && t <= active.end ? active.id : null });
    const move = (ev: PointerEvent) => usePlayhead.setState({ time: timeAt(ev.clientX) });
    const up = () => {
      viewOf(e).removeEventListener('pointermove', move);
      viewOf(e).removeEventListener('pointerup', up);
    };
    viewOf(e).addEventListener('pointermove', move);
    viewOf(e).addEventListener('pointerup', up);
  };

  const dragKey = (e: RPointerEvent, ref: KeyRef) => {
    e.stopPropagation();
    if (e.button === 2) return;
    const startX = e.clientX;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      moved = true;
      moveKey(ref, timeAt(ev.clientX));
    };
    const up = (ev: PointerEvent) => {
      viewOf(e).removeEventListener('pointermove', move);
      viewOf(e).removeEventListener('pointerup', up);
      if (!moved) {
        usePlayhead.setState({ playing: false, time: ref.t });
        if (ref.layerId) useUI.getState().selectSurface(ref.surfaceId!, ref.layerId);
        else if (ref.surfaceId) useUI.getState().selectSurface(ref.surfaceId, null);
        if (ref.kind === 'camera') useUI.getState().set({ cameraFollow: true, selectedCameraKey: ref.id });
      } else ev.preventDefault();
    };
    viewOf(e).addEventListener('pointermove', move);
    viewOf(e).addEventListener('pointerup', up);
  };

  const key = (ref: KeyRef, cls = '') => (
    <button
      key={ref.id}
      className={`tl-key ${cls} ${ref.id === selectedCameraKey ? 'picked' : ''}`}
      style={{ left: `${(ref.t / duration) * 100}%` }}
      title={`${ref.track ?? 'camera'} @ ${ref.t.toFixed(2)}s — drag to move, right-click to delete`}
      onPointerDown={(e) => dragKey(e, ref)}
      onContextMenu={(e) => {
        e.preventDefault();
        deleteKey(ref);
      }}
    />
  );

  /** Drag a layer's clip: move it, or trim its start/end. Double-click resets to the whole timeline. */
  const dragSpan = (e: RPointerEvent, surfaceId: string, layer: Layer, mode: 'move' | 'start' | 'end') => {
    e.stopPropagation();
    e.preventDefault();
    useUI.getState().selectSurface(surfaceId, layer.id);
    const s0: LayerSpan = layer.span ? { ...layer.span } : { start: 0, end: duration, fadeIn: 0, fadeOut: 0 };
    const t0 = timeAt(e.clientX);
    const minLen = 1 / fps;
    const move = (ev: PointerEvent) => {
      const dt = timeAt(ev.clientX) - t0;
      const next = { ...s0 };
      if (mode === 'move') {
        const len = s0.end - s0.start;
        next.start = Math.min(duration - len, Math.max(0, s0.start + dt));
        next.end = next.start + len;
      } else if (mode === 'start') next.start = Math.min(s0.end - minLen, Math.max(0, s0.start + dt));
      else next.end = Math.max(s0.start + minLen, Math.min(duration, s0.end + dt));
      useDoc.getState().updateLayer(surfaceId, layer.id, (l) => void (l.span = next));
    };
    const up = () => {
      viewOf(e).removeEventListener('pointermove', move);
      viewOf(e).removeEventListener('pointerup', up);
    };
    viewOf(e).addEventListener('pointermove', move);
    viewOf(e).addEventListener('pointerup', up);
  };

  const spanBar = (surfaceId: string, layer: Layer) => {
    const s = layer.span;
    const start = s ? Math.max(0, s.start) : 0;
    const end = s ? Math.min(duration, s.end) : duration;
    const len = Math.max(1e-6, end - start);
    const fadeIn = s ? Math.min(1, s.fadeIn / len) * 100 : 0;
    const fadeOut = s ? Math.min(1, s.fadeOut / len) * 100 : 0;
    return (
      <div
        className={`tl-span ${s ? 'set' : ''}`}
        style={{
          left: `${(start / duration) * 100}%`,
          width: `${(len / duration) * 100}%`,
          ['--fade-in' as string]: `${fadeIn}%`,
          ['--fade-out' as string]: `${100 - fadeOut}%`,
        }}
        title={s ? `Active ${start.toFixed(2)}s – ${end.toFixed(2)}s · drag to move, drag edges to trim, double-click for whole timeline` : 'Active for the whole timeline · drag the edges to set when this effect starts and ends'}
        onPointerDown={(e) => dragSpan(e, surfaceId, layer, 'move')}
        onDoubleClick={() => useDoc.getState().updateLayer(surfaceId, layer.id, (l) => void (l.span = null))}
        data-testid={`span-${layer.id}`}
      >
        <span className="tl-span-handle start" onPointerDown={(e) => dragSpan(e, surfaceId, layer, 'start')} />
        <span className="tl-span-handle end" onPointerDown={(e) => dragSpan(e, surfaceId, layer, 'end')} />
      </div>
    );
  };

  /** Drag a scene bar: move it or trim either edge. */
  const dragScene = (e: RPointerEvent, scene: Scene, mode: 'move' | 'start' | 'end') => {
    e.stopPropagation();
    e.preventDefault();
    useUI.getState().set({ selectedScene: scene.id });
    const s0 = { start: scene.start, end: scene.end };
    const t0 = timeAt(e.clientX);
    const minLen = 1 / fps;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dt = timeAt(ev.clientX) - t0;
      if (!moved && Math.abs(dt) < 1e-6) return;
      moved = true;
      let { start, end } = s0;
      if (mode === 'move') {
        const len = end - start;
        start = Math.min(duration - len, Math.max(0, start + dt));
        end = start + len;
      } else if (mode === 'start') start = Math.min(end - minLen, Math.max(0, start + dt));
      else end = Math.max(start + minLen, Math.min(duration, end + dt));
      mutate((d) => {
        const sc = d.scenes.find((x) => x.id === scene.id);
        if (sc) Object.assign(sc, { start, end });
      });
    };
    const up = () => {
      viewOf(e).removeEventListener('pointermove', move);
      viewOf(e).removeEventListener('pointerup', up);
      if (!moved && mode === 'move') usePlayhead.setState({ time: scene.start, playing: false, scene: scene.id });
    };
    viewOf(e).addEventListener('pointermove', move);
    viewOf(e).addEventListener('pointerup', up);
  };

  const rows: { id: string; label: string; cls?: string; keys: KeyRef[]; onClick?: () => void; span?: { surfaceId: string; layer: Layer }; scenes?: boolean; audio?: boolean }[] = [];
  rows.push({ id: 'scenes', label: 'Scenes', cls: 'scenes', keys: [], scenes: true });
  rows.push({
    id: 'camera',
    label: 'Camera',
    cls: 'camera',
    keys: doc.cameraKeys.map((k) => ({ kind: 'camera' as const, id: k.id, t: k.t })),
  });
  if (doc.audio) rows.push({ id: 'audio', label: `♪ ${doc.audio.name}`, cls: 'audio', keys: [], audio: true });
  // Objects (only worth a row when there are several or they are animated).
  for (const o of doc.objects) {
    if (doc.objects.length < 2 && !Object.keys(o.tracks).length) continue;
    rows.push({
      id: `obj-${o.id}`,
      label: `▣ ${o.name}`,
      cls: 'object',
      keys: Object.entries(o.tracks).flatMap(([track, ks]) => ks.map((k) => ({ kind: 'object' as const, objectId: o.id, track, id: k.id, t: k.t }))),
      onClick: () => useUI.getState().set({ selectedObjectId: o.id }),
    });
  }
  for (const s of doc.surfaces) {
    rows.push({
      id: s.id,
      label: s.name,
      cls: 'surface',
      keys: Object.entries(s.tracks).flatMap(([track, ks]) => ks.map((k) => ({ kind: 'surface' as const, surfaceId: s.id, track, id: k.id, t: k.t }))),
      onClick: () => useUI.getState().selectSurface(s.id, null),
    });
    for (const l of [...s.layers].reverse()) {
      rows.push({
        id: l.id,
        label: l.name,
        cls: `layer ${l.id === selectedLayerId ? 'selected' : ''}`,
        keys: Object.entries(l.tracks).flatMap(([track, ks]) => ks.map((k) => ({ kind: 'layer' as const, surfaceId: s.id, layerId: l.id, track, id: k.id, t: k.t }))),
        onClick: () => useUI.getState().selectSurface(s.id, l.id),
        span: { surfaceId: s.id, layer: l },
      });
    }
  }

  return (
    <footer className="timeline" data-testid="timeline" style={{ height }}>
      <div className="tl-resize" title="Drag to resize the timeline" onPointerDown={startResize} />
      <div className="tl-bar">
        <IconButton
          icon={playing ? 'pause' : 'play'}
          title="Play / pause (Space)"
          testId="play"
          onClick={() => {
            const ph = usePlayhead.getState();
            if (!ph.playing) {
              if (!loop && ph.time >= duration) ph.setTime(0);
              useUI.getState().set({ cameraFollow: true });
            }
            ph.toggle();
          }}
        />
        <TimeReadout />
        <IconButton icon="loop" title="Loop" active={loop} onClick={() => mutate((d) => void (d.timeline.loop = !loop))} />
        <label className="tl-setting">
          Duration
          <input type="number" min={0.5} max={600} step={0.5} value={duration} onChange={(e) => Number(e.target.value) > 0 && mutate((d) => void (d.timeline.duration = Number(e.target.value)))} />s
        </label>
        <label className="tl-setting">
          FPS
          <Select value={String(fps)} onChange={(v) => mutate((d) => void (d.timeline.fps = Number(v)))} options={['24', '25', '30', '50', '60'].map((v) => ({ value: v, label: v }))} />
        </label>
        <div className="grow" />
        {scene && (
          <div className="tl-camkey tl-scene-editor" data-testid="scene-editor">
            <input
              key={scene.id}
              defaultValue={scene.name}
              title="Scene name (used by data-scene buttons in <facecast-viewer>)"
              onBlur={(e) => e.target.value.trim() && updateScene((s) => void (s.name = e.target.value.trim()))}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              data-testid="scene-name"
            />
            <label className="tl-setting" title="Loop inside the scene">
              <input type="checkbox" checked={scene.loop} onChange={(e) => updateScene((s) => void (s.loop = e.target.checked))} /> Loop
            </label>
            {!scene.loop && (
              <select value={scene.next ?? ''} title="What plays when this scene ends" onChange={(e) => updateScene((s) => void (s.next = e.target.value || null))}>
                <option value="">then stop</option>
                {doc.scenes
                  .filter((s) => s.id !== scene.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      then {s.name}
                    </option>
                  ))}
              </select>
            )}
            <SceneTransitionPicker
              value={scene.transition?.duration ?? DEFAULT_TRANSITION.duration}
              onChange={(duration) => updateScene((s) => void (s.transition = { duration, ease: s.transition?.ease ?? DEFAULT_TRANSITION.ease }))}
            />
            <IconButton icon="play" title="Play this scene" onClick={() => playSceneFromView(scene)} />
            <IconButton
              icon="trash"
              title="Delete scene"
              onClick={() => {
                mutate((d) => {
                  d.scenes = d.scenes.filter((s) => s.id !== scene.id).map((s) => (s.next === scene.id ? { ...s, next: null } : s));
                });
                useUI.getState().set({ selectedScene: null });
                if (usePlayhead.getState().scene === scene.id) usePlayhead.setState({ scene: null });
              }}
            />
            <IconButton icon="x" title="Close" onClick={() => useUI.getState().set({ selectedScene: null })} />
          </div>
        )}
        {camKey && (
          <div className="tl-camkey" data-testid="camera-key-editor">
            <span className="muted">Camera key {camKey.t.toFixed(2)}s</span>
            <select
              value={camKey.shotId}
              title="Shot"
              onChange={(e) => mutate((d) => void (d.cameraKeys.find((k) => k.id === camKey.id)!.shotId = e.target.value))}
            >
              {doc.shots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              value={camKey.ease}
              title="Easing towards the next camera key"
              onChange={(e) => mutate((d) => void (d.cameraKeys.find((k) => k.id === camKey.id)!.ease = e.target.value as EaseName))}
            >
              {EASES.map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </select>
            <select
              value={camKey.path ?? 'orbit'}
              title="Path to the next camera key: orbit swings round the target, linear moves straight (a dolly), spline curves smoothly through the neighbouring keys"
              data-testid="camera-key-path"
              onChange={(e) =>
                mutate((d) => {
                  const k = d.cameraKeys.find((x) => x.id === camKey.id)!;
                  if (e.target.value === 'orbit') delete k.path;
                  else k.path = e.target.value as CameraPath;
                })
              }
            >
              {CAMERA_PATHS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <IconButton
              icon="trash"
              title="Delete camera key"
              onClick={() => {
                mutate((d) => void (d.cameraKeys = d.cameraKeys.filter((k) => k.id !== camKey.id)));
                useUI.getState().set({ selectedCameraKey: null });
              }}
            />
            <IconButton icon="x" title="Close" onClick={() => useUI.getState().set({ selectedCameraKey: null })} />
          </div>
        )}
        <button className="btn" onClick={addScene} title="Add a named scene at the playhead. Viewers can activate scenes with buttons." data-testid="add-scene">
          <Icon name="plus" /> Scene
        </button>
        <CameraMoveButton />
        <button className="btn" onClick={addCameraKey} title="Save the current view as a camera shot at the playhead" data-testid="add-camera-key">
          <Icon name="camera" /> Add camera key
        </button>
        {doc.shots.length > 0 && (
          <select value="" onChange={(e) => e.target.value && gotoShot(e.target.value)} title="Jump to a saved shot">
            <option value="">Shots ({doc.shots.length})…</option>
            {doc.shots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        {doc.cameraKeys.length > 0 && (
          <button className={`btn ${cameraFollow ? 'on' : ''}`} onClick={() => useUI.getState().set({ cameraFollow: !cameraFollow })} title="When on, the camera follows the camera keys">
            {cameraFollow ? 'Camera: animated' : 'Camera: free'}
          </button>
        )}
      </div>
      <div className="tl-body">
        <div className="tl-labels">
          <div className="tl-label ruler-spacer" />
          {rows.map((r) => (
            <div key={r.id} className={`tl-label ${r.cls ?? ''}`} onClick={r.onClick} title={r.label}>
              {r.label}
            </div>
          ))}
        </div>
        <div className="tl-lanes" ref={lanesRef} onPointerDown={scrub}>
          <Ruler duration={duration} />
          {rows.map((r) => (
            <div key={r.id} className={`tl-lane ${r.cls ?? ''}`}>
              {r.span && spanBar(r.span.surfaceId, r.span.layer)}
              {r.scenes &&
                doc.scenes.map((sc) => (
                  <div
                    key={sc.id}
                    className={`tl-scene ${sc.id === selectedScene ? 'picked' : ''} ${sc.id === activeScene ? 'active' : ''}`}
                    style={{ left: `${(Math.max(0, sc.start) / duration) * 100}%`, width: `${((Math.min(duration, sc.end) - Math.max(0, sc.start)) / duration) * 100}%` }}
                    title={`${sc.name}: ${sc.start.toFixed(2)}s – ${sc.end.toFixed(2)}s${sc.loop ? ' (loops)' : ''} · click to select, drag to move, drag edges to trim`}
                    onPointerDown={(e) => dragScene(e, sc, 'move')}
                    data-testid={`scene-${sc.name}`}
                  >
                    <span className="tl-scene-name">
                      {sc.loop ? '↻ ' : ''}
                      {sc.name}
                    </span>
                    <span className="tl-span-handle start" onPointerDown={(e) => dragScene(e, sc, 'start')} />
                    <span className="tl-span-handle end" onPointerDown={(e) => dragScene(e, sc, 'end')} />
                  </div>
                ))}
              {r.audio && doc.audio && (
                <AudioClip
                  audio={doc.audio}
                  duration={duration}
                  timeAt={timeAt}
                  onOffset={(v) => mutate((d) => void (d.audio && (d.audio.offset = v)))}
                />
              )}
              {r.keys.map((k) => key(k, r.cls?.split(' ')[0]))}
            </div>
          ))}
          <Playhead duration={duration} />
        </div>
      </div>
    </footer>
  );
}

/** The soundtrack as a waveform clip; drag it sideways to change where the audio starts. */
function AudioClip({ audio, duration, timeAt, onOffset }: { audio: Soundtrack; duration: number; timeAt: (x: number) => number; onOffset: (v: number) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const level = audio.envelope?.level;
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !level) return;
    const bytes = base64ToBytes(level);
    const w = (c.width = Math.max(1, Math.min(4096, Math.round(c.clientWidth * devicePixelRatio))));
    const h = (c.height = Math.max(1, Math.round(c.clientHeight * devicePixelRatio)));
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#7fd4ff';
    for (let x = 0; x < w; x++) {
      const a = Math.floor((x / w) * bytes.length);
      const b = Math.max(a + 1, Math.floor(((x + 1) / w) * bytes.length));
      let m = 0;
      for (let i = a; i < b && i < bytes.length; i++) m = Math.max(m, bytes[i]);
      const bh = Math.max(1, (m / 255) * h);
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
  }, [level, audio.duration, duration]);
  const drag = (e: RPointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const o0 = audio.offset;
    const t0 = timeAt(e.clientX);
    let moved = false;
    const move = (ev: PointerEvent) => {
      moved = true;
      onOffset(Math.round((o0 + timeAt(ev.clientX) - t0) * 100) / 100);
    };
    const up = () => {
      viewOf(e).removeEventListener('pointermove', move);
      viewOf(e).removeEventListener('pointerup', up);
      if (!moved) usePlayhead.setState({ time: Math.max(0, Math.min(duration, o0)), playing: false });
    };
    viewOf(e).addEventListener('pointermove', move);
    viewOf(e).addEventListener('pointerup', up);
  };
  return (
    <div
      className="tl-audio"
      style={{ left: `${(audio.offset / duration) * 100}%`, width: `${(audio.duration / duration) * 100}%` }}
      title={`${audio.name}: starts at ${audio.offset.toFixed(2)}s · drag to move`}
      onPointerDown={drag}
      data-testid="audio-clip"
    >
      <canvas ref={canvasRef} />
    </div>
  );
}

const TRANSITION_STEPS = [0, 0.3, 0.6, 1, 1.5, 2, 3];

/** How a scene blends in when a button (or the previous scene) activates it. */
function SceneTransitionPicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const steps = TRANSITION_STEPS.includes(value) ? TRANSITION_STEPS : [...TRANSITION_STEPS, value].sort((a, b) => a - b);
  return (
    <select
      value={String(value)}
      title="Transition: when a button activates this scene, it plays from its start and blends in from whatever is on screen (camera, objects, screens)"
      onChange={(e) => onChange(Number(e.target.value))}
      data-testid="scene-transition"
    >
      {steps.map((v) => (
        <option key={v} value={String(v)}>
          {v === 0 ? 'cut in' : `blend in ${v} s`}
        </option>
      ))}
    </select>
  );
}
