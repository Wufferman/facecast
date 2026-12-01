/**
 * Standalone runtime for exported HTML viewers. Bundled on its own (IIFE) and
 * inlined into each exported file. It reuses the editor's compositor,
 * generators, materials, stage and post-processing so the result matches.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Stage } from '../three/stage';
import { PostFX } from '../three/postfx';
import { SurfaceVisual } from '../three/surfaceVisual';
import { MediaRegistry } from '../content/media';
import { evaluateCamera, normalizeTime } from '../core/timeline';
import type { ViewerPayload } from '../export/html';

function base64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function mount(canvas: HTMLCanvasElement) {
  const payload = JSON.parse(document.getElementById('facecast-data')!.textContent!) as ViewerPayload;
  const modelB64 = document.getElementById('facecast-model')!.textContent!;
  const { doc, aspects, assets, options } = payload;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, preserveDrawingBuffer: false });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 100);
  const stage = new Stage(renderer, scene, (id) => (assets[id] ? { url: assets[id], name: doc.assets.find((a) => a.id === id)?.name } : undefined));
  stage.apply(doc.scene);
  const postfx = new PostFX(renderer, scene, camera);
  postfx.apply(doc.scene);

  const gltf = await new GLTFLoader().parseAsync(base64ToBuffer(modelB64), '');
  const root = gltf.scene;
  scene.add(root);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  const pivot = root.getObjectByName('facecast-pivot') ?? root;
  const media = new MediaRegistry({ url: (id) => assets[id] });
  const visuals = new Map<string, SurfaceVisual>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    // Names are sanitised by the glTF loader, so overlays are identified by their extras.
    const id = m.userData?.surfaceId as string | undefined;
    if (!m.isMesh || !id) return;
    let v = visuals.get(id);
    if (!v) {
      v = new SurfaceVisual(media);
      v.setAspect(aspects[id] ?? 1);
      visuals.set(id, v);
    }
    (m.material as THREE.Material).dispose();
    m.material = v.material;
    m.castShadow = false;
    m.renderOrder = 2;
  });

  const mixer = gltf.animations.length ? new THREE.AnimationMixer(root) : null;
  const clip = gltf.animations.find((c) => c.name === doc.animation.clip);
  if (mixer && clip) mixer.clipAction(clip).play();

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.enabled = options.controls;
  const box = new THREE.Box3().setFromObject(root);
  const h = box.max.y - box.min.y;
  const dist = 1.12 / Math.sin((17.5 * Math.PI) / 180);
  const dir = new THREE.Vector3(0.4, 0.42, 1).normalize().multiplyScalar(dist);
  const firstShot = evaluateCamera(doc.cameraKeys, doc.shots, 0);
  if (firstShot) {
    camera.position.set(...firstShot.position);
    controls.target.set(...firstShot.target);
    camera.fov = firstShot.fov;
  } else {
    camera.position.set(dir.x, h / 2 + dir.y, dir.z);
    controls.target.set(0, h / 2, 0);
  }
  controls.update();
  let follow = doc.cameraKeys.length > 0;
  controls.addEventListener('start', () => (follow = false));

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const hh = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, hh, false);
    camera.aspect = w / hh;
    camera.updateProjectionMatrix();
    postfx.setSize(w, hh);
  };
  window.addEventListener('resize', resize);
  resize();

  let playing = options.autoplay;
  let time = 0;
  const bar = document.createElement('div');
  bar.className = 'fc-bar';
  const btn = document.createElement('button');
  const label = () => (btn.textContent = playing ? 'Pause' : 'Play');
  btn.onclick = () => {
    playing = !playing;
    if (playing) follow = doc.cameraKeys.length > 0;
    label();
  };
  label();
  bar.appendChild(btn);
  document.body.appendChild(bar);
  if (options.branding) {
    const a = document.createElement('a');
    a.className = 'fc-brand';
    a.href = 'https://github.com/Wufferman/facecast';
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'made with facecast';
    document.body.appendChild(a);
  }
  document.getElementById('facecast-loading')?.remove();

  const timer = new THREE.Timer();
  renderer.setAnimationLoop((ts) => {
    timer.update(ts);
    const dt = Math.min(0.1, timer.getDelta());
    if (playing) time = normalizeTime(time + dt, doc.timeline.duration, doc.timeline.loop);
    const tt = doc.animation.turntable;
    pivot.rotation.y = tt.enabled ? (Math.PI * 2 * tt.revolutions * time) / Math.max(0.01, doc.timeline.duration) : 0;
    if (mixer && clip) mixer.setTime((time * doc.animation.clipSpeed) % Math.max(0.001, clip.duration));
    for (const s of doc.surfaces) visuals.get(s.id)?.update(s, time, doc.timeline.duration, playing);
    if (follow) {
      const pose = evaluateCamera(doc.cameraKeys, doc.shots, time);
      if (pose) {
        camera.position.set(...pose.position);
        controls.target.set(...pose.target);
        if (camera.fov !== pose.fov) {
          camera.fov = pose.fov;
          camera.updateProjectionMatrix();
        }
      }
    }
    controls.update();
    postfx.render(dt);
  });
}
