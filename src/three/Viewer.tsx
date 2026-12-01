import { useEffect } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { engine } from './engine';
import { Stage } from './stage';
import { PostFX } from './postfx';
import { useDoc } from '../state/store';
import { getAssetUrl } from '../state/assets';
import { useUI } from '../state/ui';
import { usePlayhead } from '../state/playhead';
import { combineSelection, floodFill } from '../core/meshGraph';
import { normalizeTime } from '../core/timeline';
import type { SurfacePart } from '../types';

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
    engine.scene = scene;
    engine.camera = camera;
    engine.stage = stage;
    engine.postfx = postfx;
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
  }, [size, dpr]);

  return null;
}

/** Advances the playhead, applies the document at the current time and renders. */
function Driver() {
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
    engine.applyTime(doc, t, { playing: ph.playing, followCamera: ui.cameraFollow && doc.cameraKeys.length > 0 });
    engine.render();
  }, 1);
  return null;
}

function Controls() {
  const controls = useThree((s) => s.controls) as unknown as THREE.EventDispatcher<{ start: object }> & { target: THREE.Vector3; update(): void; enabled: boolean } | null;
  useEffect(() => {
    if (!controls) return;
    engine.controls = controls;
    engine.frame();
    const onStart = () => {
      // Orbiting by hand takes the camera off the camera track until play is pressed.
      if (useUI.getState().cameraFollow && useDoc.getState().doc.cameraKeys.length) useUI.getState().set({ cameraFollow: false });
    };
    controls.addEventListener('start', onStart);
    return () => controls.removeEventListener('start', onStart);
  }, [controls]);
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
  return (
    <div className={`viewport ${background === 'transparent' ? 'checker' : ''}`} data-testid="viewport">
      <Canvas
        flat
        shadows="variance"
        dpr={[1, 2]}
        gl={{ preserveDrawingBuffer: true, antialias: false, alpha: true, powerPreference: 'high-performance' }}
        camera={{ fov: 35, near: 0.01, far: 200, position: [1.2, 1.2, 3.6] }}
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
