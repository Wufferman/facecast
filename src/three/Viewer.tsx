import { useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { engine } from './engine';
import { setLoaderRenderer } from './loaders';
import { Stage } from './stage';
import { PostFX } from './postfx';
import { useDoc } from '../state/store';
import { getAssetUrl } from '../state/assets';
import { useUI } from '../state/ui';
import { usePlayhead } from '../state/playhead';
import { combineSelection, floodFill } from '../core/meshGraph';
import { normalizeTime } from '../core/timeline';
import type { Doc, SurfacePart } from '../types';
import { useQuality } from './quality';

/** Creates the stage + post-processing for this renderer and keeps them in sync with the document. */
function SceneSetup() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);

  useEffect(() => {
    const stage = new Stage(gl, scene, (id) => {
      const url = getAssetUrl(id);
      return url ? { url, name: useDoc.getState().doc.assets.find((a) => a.id === id)?.name } : undefined;
    });
    const postfx = new PostFX(gl, scene, camera);
    engine.gl = gl;
    setLoaderRenderer(gl);
    engine.scene = scene;
    engine.camera = camera;
    engine.stage = stage;
    engine.postfx = postfx;
    stage.onChange = () => engine.invalidate();
    engine.setProfile(useQuality.getState().profile);
    const doc = useDoc.getState().doc;
    engine.applyScene(doc.scene);
    return () => {
      postfx.dispose();
      stage.dispose();
      engine.stage = null;
      engine.postfx = null;
    };
  }, [gl, scene, camera]);

  useEffect(() => {
    if (!engine.exporting) engine.postfx?.setSize(size.width, size.height);
    engine.invalidate();
  }, [size, dpr]);

  const profile = useQuality((s) => s.profile);
  useEffect(() => engine.setProfile(profile), [profile]);

  return null;
}

/** Advances the playhead, applies the document at the current time and renders. */
/**
 * Adaptive resolution: while frames render back to back (playback, orbiting),
 * track the frame time. 0.75 s below ~45 fps lowers the pixel ratio by 0.25
 * (down to 1); 3 s above ~70 fps raises it back towards the profile's maximum.
 */
function useAdaptiveDpr() {
  const setDpr = useThree((s) => s.setDpr);
  const st = useRef({ ema: 1 / 60, slow: 0, fast: 0, lastRendered: false }).current;
  return (rendered: boolean, delta: number) => {
    const consecutive = rendered && st.lastRendered;
    st.lastRendered = rendered;
    // An explicit "High" choice means maximum quality: never lower the resolution.
    if (useQuality.getState().mode === 'high') return;
    if (!consecutive || engine.dragging || delta <= 0 || delta > 1) return;
    st.ema = st.ema * 0.85 + delta * 0.15;
    const max = useQuality.getState().profile.maxDpr;
    const cap = Math.min(engine.dprCap, max);
    // Accumulate time (not frames) so very slow machines react just as quickly.
    if (st.ema > 1 / 45) {
      st.slow += delta;
      st.fast = 0;
    } else if (st.ema < 1 / 70) {
      st.fast += delta;
      st.slow = 0;
    } else {
      st.slow = st.fast = 0;
    }
    let next = cap;
    if (st.slow > 0.75 && cap > 1) next = Math.max(1, cap - 0.25);
    else if (st.fast > 3 && cap < max) next = Math.min(max, cap + 0.25);
    if (next !== cap) {
      st.slow = st.fast = 0;
      engine.dprCap = next;
      setDpr([1, next]);
    }
  };
}

function Driver() {
  const last = useRef({ t: -1, doc: null as Doc | null, follow: false }).current;
  const adapt = useAdaptiveDpr();
  useFrame((_, delta) => {
    if (engine.exporting) return;
    const doc = useDoc.getState().doc;
    const ph = usePlayhead.getState();
    const ui = useUI.getState();
    let t = ph.time;
    if (ph.playing) {
      const { duration, loop } = doc.timeline;
      const next = t + Math.min(delta, 0.1);
      if (!loop && next >= duration) {
        t = duration;
        ph.pause();
      } else t = normalizeTime(next, duration, loop);
      ph.setTime(t);
    }
    const follow = ui.cameraFollow && doc.cameraKeys.length > 0;
    // Render on demand: skip the frame when nothing moved.
    const changed = ph.playing || t !== last.t || doc !== last.doc || follow !== last.follow;
    const pending = engine.consumeFrame();
    adapt(changed || pending, delta);
    if (!changed && !pending) return;
    last.t = t;
    last.doc = doc;
    last.follow = follow;
    engine.applyTime(doc, t, { playing: ph.playing, followCamera: follow });
    engine.render();
  }, 1);
  return null;
}

function Controls() {
  const setDpr = useThree((s) => s.setDpr);
  const controls = useThree((s) => s.controls) as unknown as THREE.EventDispatcher<{ start: object }> & { target: THREE.Vector3; update(): void; enabled: boolean } | null;
  useEffect(() => {
    if (!controls) return;
    engine.controls = controls;
    engine.frame();
    const onStart = () => {
      // Orbiting by hand takes the camera off the camera track until play is pressed.
      if (useUI.getState().cameraFollow && useDoc.getState().doc.cameraKeys.length) useUI.getState().set({ cameraFollow: false });
    };
    // Damped orbiting keeps emitting 'change' until the camera settles.
    const onChange = () => engine.invalidate();
    // Render at a lower pixel ratio while the camera is being dragged.
    let restore: ReturnType<typeof setTimeout> | undefined;
    const onDragStart = () => {
      clearTimeout(restore);
      engine.dragging = true;
      const p = useQuality.getState().profile;
      if (p.interactionDpr < Math.min(window.devicePixelRatio, p.maxDpr)) setDpr(p.interactionDpr);
    };
    const onDragEnd = () => {
      clearTimeout(restore);
      restore = setTimeout(() => {
        engine.dragging = false;
        setDpr([1, Math.min(engine.dprCap, useQuality.getState().profile.maxDpr)]);
      }, 250);
    };
    const ev = controls as unknown as THREE.EventDispatcher<{ start: object; end: object; change: object }>;
    ev.addEventListener('start', onStart);
    ev.addEventListener('start', onDragStart);
    ev.addEventListener('end', onDragEnd);
    ev.addEventListener('change', onChange);
    return () => {
      clearTimeout(restore);
      ev.removeEventListener('start', onStart);
      ev.removeEventListener('start', onDragStart);
      ev.removeEventListener('end', onDragEnd);
      ev.removeEventListener('change', onChange);
    };
  }, [controls, setDpr]);
  return <OrbitControls makeDefault enableDamping dampingFactor={0.12} minDistance={0.3} maxDistance={20} />;
}

export function applyPick(meshKey: number, faceIndex: number, op: 'replace' | 'add' | 'remove') {
  const graph = engine.graph(meshKey);
  if (!graph) return;
  const ui = useUI.getState();
  const tris = floodFill(graph, faceIndex, ui.tolerance, ui.floodMode);
  let next: SurfacePart[];
  if (op === 'replace') next = [{ meshKey, triangles: tris }];
  else {
    next = ui.selection.map((p) => ({ ...p }));
    const existing = next.find((p) => p.meshKey === meshKey);
    if (existing) existing.triangles = combineSelection(existing.triangles, tris, op);
    else if (op === 'add') next.push({ meshKey, triangles: tris });
    next = next.filter((p) => p.triangles.length > 0);
  }
  ui.setSelection(next);
}

function ModelPrimitive() {
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    const ui = useUI.getState();
    if (!ui.selectMode || e.delta > 4) return;
    e.stopPropagation();
    const meshKey = engine.meshKeyOf(e.object);
    if (meshKey < 0 || e.faceIndex == null) return;
    const op = e.shiftKey ? 'add' : e.altKey || e.ctrlKey || e.metaKey ? 'remove' : 'replace';
    applyPick(meshKey, e.faceIndex, op);
  };
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const key = engine.meshKeyOf(e.object);
    const name = key >= 0 ? engine.meshes[key].name || `Mesh ${key}` : null;
    if (useUI.getState().hoverInfo !== name) useUI.getState().set({ hoverInfo: name });
  };
  return <primitive object={engine.pivot} onClick={onClick} onPointerMove={onMove} onPointerOut={() => useUI.getState().set({ hoverInfo: null })} />;
}

export function Viewer() {
  const background = useDoc((s) => s.doc.scene.background);
  const maxDpr = useQuality((s) => s.profile.maxDpr);
  return (
    <div className={`viewport ${background === 'transparent' ? 'checker' : ''}`} data-testid="viewport">
      <Canvas
        flat
        shadows="variance"
        dpr={[1, maxDpr]}
        gl={{ preserveDrawingBuffer: true, antialias: false, alpha: true, powerPreference: 'high-performance' }}
        camera={{ fov: 35, near: 0.05, far: 100, position: [1.2, 1.2, 3.6] }}
        onPointerMissed={(e) => {
          const ui = useUI.getState();
          if (ui.selectMode && !e.shiftKey && ui.selection.length) ui.setSelection([]);
        }}
      >
        <SceneSetup />
        <ModelPrimitive />
        <Controls />
        <Driver />
      </Canvas>
    </div>
  );
}
