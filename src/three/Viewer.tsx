import { useEffect, useReducer, useRef } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, TransformControls } from '@react-three/drei';
import * as THREE from 'three';
import { engine, type MeshRef } from './engine';
import { setCameraRoll } from './cameraRoll';
import { setLoaderRenderer } from './loaders';
import { Stage } from './stage';
import { PostFX } from './postfx';
import { useDoc } from '../state/store';
import { getAssetUrl } from '../state/assets';
import { useUI } from '../state/ui';
import { usePlayhead } from '../state/playhead';
import { combineSelection, floodFill } from '../core/meshGraph';
import { advancePlayback } from '../core/timeline';
import type { Doc, SurfacePart } from '../types';
import { useQuality } from './quality';
import { setObjectTransform } from '../actions';
import { objectTransformAt } from './sceneObject';
import { originalFace } from './splitZone';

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
    gl.transmissionResolutionScale = engine.profile.transmissionScale;
    setLoaderRenderer(gl);
    engine.scene = scene;
    engine.camera = camera;
    engine.stage = stage;
    engine.postfx = postfx;
    postfx.overlay = engine.screen;
    stage.onChange = () => engine.invalidate();
    void engine.refreshInternalParts();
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
  const view = useQuality((s) => s.view);
  useEffect(() => {
    engine.editMode = view === 'edit';
    engine.invalidate();
  }, [view]);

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
    if (!consecutive || engine.dragging || engine.lowRes || delta <= 0 || delta > 1) return;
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
  const last = useRef({ t: -1, doc: null as Doc | null, follow: false, rendered: 0, cue: 0 }).current;
  const adapt = useAdaptiveDpr();
  useFrame((_, delta) => {
    if (engine.exporting) return;
    const doc = useDoc.getState().doc;
    const ph = usePlayhead.getState();
    const ui = useUI.getState();
    const follow = ui.cameraFollow && doc.cameraKeys.length > 0;
    // A scene was activated (scene button, play-scene): blend into it from what is on screen.
    if (ph.cue !== last.cue) {
      last.cue = ph.cue;
      engine.beginSceneTransition(doc.scenes.find((s) => s.id === ph.scene), follow);
    } else if (!ph.playing && engine.transitioning) engine.cancelSceneTransition();
    let t = ph.time;
    if (ph.playing) {
      const r = advancePlayback({ t, playing: true, scene: ph.scene }, Math.min(delta, 0.1), doc.timeline, doc.scenes);
      t = r.t;
      // A scene handing over to its next scene blends too.
      if (r.sceneChanged) engine.beginSceneTransition(doc.scenes.find((s) => s.id === r.scene), follow);
      usePlayhead.setState({ time: t, playing: r.playing, scene: r.scene });
    }
    // Render on demand: skip the frame when nothing moved.
    const changed = ph.playing || t !== last.t || doc !== last.doc || follow !== last.follow || engine.transitioning;
    const pending = engine.consumeFrame();
    if (!changed && !pending) {
      adapt(false, delta);
      return;
    }
    // Frame budget: never above 60 fps (120/144 Hz screens would double the work); playback
    // renders at the project frame rate on Balanced/Low; edits like slider drags at 30 fps.
    // Camera orbiting keeps 60 fps for smoothness. Skipped frames stay pending.
    const now = performance.now();
    const highQ = useQuality.getState().mode === 'high';
    // Behind the Export/Help dialogs the viewport is barely visible: 10 fps is plenty.
    const covered = !!ui.exportOpen || ui.helpOpen || ui.aiOpen;
    const fpsCap = covered ? 10 : engine.dragging ? 60 : ph.playing ? (highQ ? 60 : Math.min(60, Math.max(24, doc.timeline.fps))) : 30;
    if (now - last.rendered < 1000 / fpsCap - 2) {
      engine.invalidate(1);
      return;
    }
    last.rendered = now;
    adapt(true, delta);
    last.t = t;
    last.doc = doc;
    last.follow = follow;
    const c0 = performance.now();
    engine.applyTime(doc, t, { playing: ph.playing, followCamera: follow });
    engine.render();
    engine.stats.cpuMs += performance.now() - c0;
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
      // A rolled shot stands upright again when orbited by hand.
      if (engine.camera) setCameraRoll(engine.camera, 0);
    };
    // Damped orbiting keeps emitting 'change' until the camera settles.
    const onChange = () => engine.invalidate();
    // Render at a lower pixel ratio while the camera is being dragged.
    let restore: ReturnType<typeof setTimeout> | undefined;
    const lowerRes = () => {
      clearTimeout(restore);
      engine.lowRes = true;
      const p = useQuality.getState().profile;
      if (p.interactionDpr < Math.min(window.devicePixelRatio, p.maxDpr)) setDpr(p.interactionDpr);
    };
    const restoreRes = () => {
      clearTimeout(restore);
      restore = setTimeout(() => {
        engine.dragging = false;
        engine.lowRes = false;
        setDpr([1, Math.min(engine.dprCap, useQuality.getState().profile.maxDpr)]);
      }, 250);
    };
    // Camera drags: lower resolution and allow 60 fps for smooth orbiting.
    const onDragStart = () => {
      engine.dragging = true;
      lowerRes();
    };
    const onDragEnd = restoreRes;
    // Held edits in the panels or timeline (slider drags, clip drags, scrubbing) also render at
    // the lower interaction resolution; quick clicks don't, as each switch reallocates buffers.
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let holding = false;
    const onPanelDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.('.panel, .timeline')) return;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        holding = true;
        lowerRes();
      }, 150);
    };
    const onPanelUp = () => {
      clearTimeout(holdTimer);
      if (holding) {
        holding = false;
        restoreRes();
      }
    };
    window.addEventListener('pointerdown', onPanelDown, true);
    window.addEventListener('pointerup', onPanelUp, true);
    window.addEventListener('pointercancel', onPanelUp, true);
    const ev = controls as unknown as THREE.EventDispatcher<{ start: object; end: object; change: object }>;
    ev.addEventListener('start', onStart);
    ev.addEventListener('start', onDragStart);
    ev.addEventListener('end', onDragEnd);
    ev.addEventListener('change', onChange);
    return () => {
      clearTimeout(restore);
      clearTimeout(holdTimer);
      window.removeEventListener('pointerdown', onPanelDown, true);
      window.removeEventListener('pointerup', onPanelUp, true);
      window.removeEventListener('pointercancel', onPanelUp, true);
      ev.removeEventListener('start', onStart);
      ev.removeEventListener('start', onDragStart);
      ev.removeEventListener('end', onDragEnd);
      ev.removeEventListener('change', onChange);
    };
  }, [controls, setDpr]);
  return <OrbitControls makeDefault enableDamping dampingFactor={0.12} minDistance={0.3} maxDistance={20} />;
}

export function applyPick(ref: MeshRef, faceIndex: number, op: 'replace' | 'add' | 'remove') {
  const graph = engine.graph(ref);
  if (!graph) return;
  const ui = useUI.getState();
  const tris = floodFill(graph, faceIndex, ui.tolerance, ui.floodMode);
  const mainId = engine.main?.id;
  const object = ref.object ?? mainId;
  const meshKey = ref.meshKey;
  const same = (p: SurfacePart) => (p.object ?? mainId) === object && p.meshKey === meshKey;
  let next: SurfacePart[];
  if (op === 'replace') next = [{ object, meshKey, triangles: tris }];
  else {
    next = ui.selection.map((p) => ({ ...p }));
    const existing = next.find(same);
    if (existing) existing.triangles = combineSelection(existing.triangles, tris, op);
    else if (op === 'add') next.push({ object, meshKey, triangles: tris });
    next = next.filter((p) => p.triangles.length > 0);
  }
  ui.setSelection(next);
}

function ModelPrimitive() {
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    const ui = useUI.getState();
    if (!ui.selectMode || e.delta > 4) return;
    e.stopPropagation();
    const ref = engine.refOf(e.object);
    if (!ref || e.faceIndex == null) return;
    const op = e.shiftKey ? 'add' : e.altKey || e.ctrlKey || e.metaKey ? 'remove' : 'replace';
    // A stretched part may have its triangles cut at the zone: pick the file's triangle.
    applyPick(ref, originalFace(e.object, e.faceIndex), op);
  };
  // Hover info costs a raycast on every pointer move (also during orbit drags), so it is only
  // computed while the pointer rests: 150 ms after the last move.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const gl = useThree((st) => st.gl);
  const camera = useThree((st) => st.camera);
  useEffect(() => {
    const el = gl.domElement;
    const ray = new THREE.Raycaster();
    const onPointerMove = (ev: PointerEvent) => {
      clearTimeout(hoverTimer.current);
      if (ev.buttons) return;
      hoverTimer.current = setTimeout(() => {
        if (!useUI.getState().selectMode) return;
        const r = el.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
        const hit = ray.intersectObjects(engine.meshes, false)[0];
        const ref = hit ? engine.refOf(hit.object) : null;
        const mesh = ref ? engine.meshOf(ref) : undefined;
        const meshName = mesh ? mesh.name || `Mesh ${ref!.meshKey}` : null;
        const name = meshName && engine.objects.size > 1 ? `${engine.objectName(ref!.object)} › ${meshName}` : meshName;
        if (useUI.getState().hoverInfo !== name) useUI.getState().set({ hoverInfo: name });
      }, 150);
    };
    const onLeave = () => {
      clearTimeout(hoverTimer.current);
      useUI.getState().set({ hoverInfo: null });
    };
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerleave', onLeave);
    return () => {
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerleave', onLeave);
    };
  }, [gl, camera]);
  return <primitive object={engine.pivot} onClick={onClick} />;
}

const R2D = 180 / Math.PI;

/**
 * Move / rotate / scale handle on the selected object (only with several objects).
 * Edits go through setObjectTransform, so animated channels get a key at the playhead.
 */
function ObjectGizmo() {
  const selectedId = useUI((s) => s.selectedObjectId);
  const mode = useUI((s) => s.gizmoMode);
  const snap = useUI((s) => s.snap);
  const count = useDoc((s) => s.doc.objects.length);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const off = engine.onChange(rerender);
    return () => {
      off();
    };
  }, []);
  const ref = useRef<THREE.Object3D>(null);
  const entry = selectedId ? engine.objects.get(selectedId) : undefined;
  const root = entry?.model ? entry.root : undefined;
  useEffect(() => {
    const c = ref.current;
    if (!c || !root) return;
    engine.editorOnly.add(c);
    const onDrag = (e: { value: unknown }) => {
      engine.dragging = !!e.value;
      engine.invalidate();
    };
    c.addEventListener('dragging-changed' as never, onDrag as never);
    return () => {
      engine.editorOnly.delete(c);
      c.removeEventListener('dragging-changed' as never, onDrag as never);
      engine.dragging = false;
    };
  }, [root]);
  if (!root || count < 2 || !selectedId) return null;
  const commit = () => {
    if (mode === 'translate') setObjectTransform(selectedId, { px: root.position.x, py: root.position.y, pz: root.position.z });
    else if (mode === 'rotate') setObjectTransform(selectedId, { rx: root.rotation.x * R2D, ry: root.rotation.y * R2D, rz: root.rotation.z * R2D });
    else {
      // Uniform scale: follow whichever axis handle moved the most.
      const o = useDoc.getState().doc.objects.find((x) => x.id === selectedId);
      const base = root.scale.toArray().reduce((best, v) => (Math.abs(v - (o?.scale ?? 1)) > Math.abs(best - (o?.scale ?? 1)) ? v : best), root.scale.x);
      root.scale.setScalar(base);
      setObjectTransform(selectedId, { scale: Math.max(0.01, base) });
    }
    engine.invalidate();
  };
  return (
    <TransformControls
      ref={ref as never}
      object={root}
      mode={mode}
      size={0.75}
      translationSnap={snap ? GRID_STEP / 2 : null}
      rotationSnap={snap ? Math.PI / 12 : null}
      scaleSnap={snap ? 0.05 : null}
      onObjectChange={commit}
      onChange={() => engine.invalidate()}
    />
  );
}

/** Size of a grid cell in scene units (objects fit a sphere of radius 1). */
const GRID_STEP = 0.1;

/** Floor grid for placing several objects; editor only, never exported. */
function FloorGrid() {
  const show = useUI((s) => s.showGrid);
  const count = useDoc((s) => s.doc.objects.length);
  const scene = useThree((s) => s.scene);
  const visible = show && count > 1;
  useEffect(() => {
    if (!visible) return;
    const group = new THREE.Group();
    group.name = 'facecast-grid';
    const minor = new THREE.GridHelper(6, 60, 0x3a4152, 0x252a36);
    const major = new THREE.GridHelper(6, 12, 0x56607a, 0x3a4152);
    for (const g of [minor, major]) {
      const m = g.material as THREE.LineBasicMaterial;
      m.transparent = true;
      m.opacity = g === minor ? 0.45 : 0.7;
      m.depthWrite = false;
      g.position.y = 0.001;
      g.raycast = () => {};
      group.add(g);
    }
    scene.add(group);
    engine.editorOnly.add(group);
    engine.invalidate();
    return () => {
      scene.remove(group);
      engine.editorOnly.delete(group);
      for (const g of [minor, major]) {
        g.geometry.dispose();
        (g.material as THREE.Material).dispose();
      }
      engine.invalidate();
    };
  }, [visible, scene]);
  return null;
}

/** The path the selected object travels over the timeline, with dots at its keyframes. */
function MotionPath() {
  const selectedId = useUI((s) => s.selectedObjectId);
  const objects = useDoc((s) => s.doc.objects);
  const duration = useDoc((s) => s.doc.timeline.duration);
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const off = engine.onChange(bump);
    return () => void off();
  }, []);
  const obj = objects.find((o) => o.id === selectedId);
  const root = obj ? engine.objects.get(obj.id)?.root : undefined;
  useEffect(() => {
    const frame = root?.parent;
    if (!obj || !frame || objects.length < 2) return;
    const tracks = (['px', 'py', 'pz'] as const).map((ch) => obj.tracks[ch] ?? []);
    if (!tracks.some((k) => k.length)) return;
    const steps = Math.min(900, Math.max(2, Math.ceil(duration * 30)));
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= steps; i++) pts.push(new THREE.Vector3(...objectTransformAt(obj, (i / steps) * duration).position));
    const times = [...new Set(tracks.flat().map((k) => k.t))];
    const group = new THREE.Group();
    const lineMat = new THREE.LineBasicMaterial({ color: 0x3d8bff, transparent: true, opacity: 0.9, depthTest: false });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
    const dotMat = new THREE.PointsMaterial({ color: 0xffd166, size: 7, sizeAttenuation: false, depthTest: false });
    const dots = new THREE.Points(new THREE.BufferGeometry().setFromPoints(times.map((t) => new THREE.Vector3(...objectTransformAt(obj, t).position))), dotMat);
    for (const o of [line, dots]) {
      o.renderOrder = 999;
      o.raycast = () => {};
      group.add(o);
    }
    frame.add(group);
    engine.editorOnly.add(group);
    engine.invalidate();
    return () => {
      frame.remove(group);
      engine.editorOnly.delete(group);
      line.geometry.dispose();
      dots.geometry.dispose();
      lineMat.dispose();
      dotMat.dispose();
      engine.invalidate();
    };
  }, [obj, root, objects.length, duration, version]);
  return null;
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
        gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true, powerPreference: 'high-performance' }}
        camera={{ fov: 35, near: 0.05, far: 100, position: [1.2, 1.2, 3.6] }}
        onPointerMissed={(e) => {
          const ui = useUI.getState();
          if (ui.selectMode && !e.shiftKey && ui.selection.length) ui.setSelection([]);
        }}
      >
        <SceneSetup />
        <ModelPrimitive />
        <Controls />
        <ObjectGizmo />
        <FloorGrid />
        <MotionPath />
        <Driver />
      </Canvas>
    </div>
  );
}
