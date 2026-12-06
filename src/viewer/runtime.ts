/**
 * Standalone runtime for exported HTML viewers. Bundled on its own (IIFE) and
 * inlined into each exported file. It reuses the editor's compositor,
 * generators, materials, stage and post-processing so the result matches.
 */
import { stageAt, stageKey } from '../core/stage';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Stage } from '../three/stage';
import { PostFX } from '../three/postfx';
import { SurfaceVisual, autoResolution } from '../three/surfaceVisual';
import { PressDriver } from '../three/press';
import { applyObjectTransform } from '../three/sceneObject';
import { MediaRegistry } from '../content/media';
import { ScreenOverlay, locateIn, type LocateScene } from '../three/screenOverlay';
import { advancePlayback, evaluateCamera, findScene } from '../core/timeline';
import { setCameraRoll } from '../three/cameraRoll';
import { SceneBlend, transitionInto } from '../three/transition';
import type { Scene, SceneSettings } from '../types';
import type { ViewerPayload } from '../export/html';
import { autoProfile, playerFpsCap } from '../three/qualityProfiles';
import { ensureFonts } from '../content/fonts';
import { audioReader } from '../core/audio';
import { SoundtrackPlayer, soundtrackSource } from '../audio/player';
import { clipPoseKey } from '../three/clipPose';
import { isAnimated, materialAt, setValues as valuesSet } from '../core/materials';
import { RigDriver } from '../three/rigDriver';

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
  const profile = autoProfile();
  renderer.setPixelRatio(Math.min(profile.maxDpr, window.devicePixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 100);
  const stage = new Stage(renderer, scene, (id) => (assets[id] ? { url: assets[id], name: doc.assets.find((a) => a.id === id)?.name } : undefined));
  stage.apply(doc.scene);
  const postfx = new PostFX(renderer, scene, camera);
  postfx.apply(doc.scene);
  postfx.setQuality(profile.msaa, profile.bloomScale);
  stage.setShadowMapSize(profile.shadowMapSize);
  renderer.transmissionResolutionScale = profile.transmissionScale;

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
  media.audio = audioReader(doc);
  const visuals = new Map<string, SurfaceVisual>();
  // Screen Surfaces (captions, titles) over the frame.
  const screen = new ScreenOverlay(media);
  postfx.overlay = screen;
  // Uploaded fonts; text redraws once each has loaded.
  ensureFonts(doc.assets, (id) => assets[id], () => {
    for (const v of visuals.values()) v.invalidate();
    pendingFonts = 2;
  });
  let pendingFonts = 0;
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
  postfx.orbitTarget = controls.target;
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.enabled = options.controls;
  const box = new THREE.Box3().setFromObject(root);
  const h = box.max.y - box.min.y;
  const vHalf = (17.5 * Math.PI) / 180;
  const hHalf = Math.atan(Math.tan(vHalf) * Math.min(1, (canvas.clientWidth || window.innerWidth) / (canvas.clientHeight || window.innerHeight)));
  const dist = 1.12 / Math.sin(Math.min(vHalf, hHalf));
  const dir = new THREE.Vector3(0.4, 0.42, 1).normalize().multiplyScalar(dist);
  const firstShot = evaluateCamera(doc.cameraKeys, doc.shots, 0);
  if (firstShot) {
    camera.position.set(...firstShot.position);
    controls.target.set(...firstShot.target);
    camera.fov = firstShot.fov;
    setCameraRoll(camera, firstShot.roll);
  } else {
    camera.position.set(dir.x, h / 2 + dir.y, dir.z);
    controls.target.set(0, h / 2, 0);
  }
  controls.update();
  let follow = doc.cameraKeys.length > 0;
  controls.addEventListener('start', () => {
    follow = false;
    setCameraRoll(camera, 0);
  });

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
  // Sound: off until the viewer asks for it, and the audio file is only fetched then. Embedded
  // audio sits at the end of the page, after this script, so it may still be downloading.
  let player: SoundtrackPlayer | null = null;
  let on = false;
  const syncSound = () => player?.update(time, playing, doc.audio ?? null, !on);
  const lateAudio = () => {
    const el = document.getElementById('facecast-audio');
    if (el && el.dataset.asset) assets[el.dataset.asset] = el.textContent!.trim();
  };
  const addSoundButton = () => {
    lateAudio();
    const soundUrl = soundtrackSource(doc.audio, (id) => assets[id]);
    if (!soundUrl) return;
    const sb = document.createElement('button');
    const sLabel = () => {
      sb.textContent = on ? 'Sound on' : 'Sound off';
      sb.classList.toggle('on', on);
    };
    sb.onclick = () => {
      on = !on;
      if (on && !player) {
        player = new SoundtrackPlayer();
        player.setSource(soundUrl);
      }
      player?.retryNow();
      sLabel();
      syncSound();
    };
    sLabel();
    sb.className = 'fc-sound';
    bar.appendChild(sb);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addSoundButton, { once: true });
  else addSoundButton();
  // Scene buttons: each activates a named section of the timeline.
  let sceneId: string | null = null;
  const sceneButtons: HTMLButtonElement[] = [];
  const markScenes = () => sceneButtons.forEach((b) => b.classList.toggle('on', (b.dataset.scene || null) === sceneId));
  if (doc.scenes.length) {
    for (const sc of [{ id: '', name: 'All', start: -1 }, ...doc.scenes]) {
      const b = document.createElement('button');
      b.textContent = sc.name;
      b.dataset.scene = sc.id;
      b.onclick = () => {
        sceneId = sc.id || null;
        if (sc.start >= 0) {
          // The scene's own animation from its start, blending in from what is on screen.
          if (doc.cameraKeys.length) follow = true;
          startBlend(sc as Scene);
          time = sc.start;
        }
        playing = true;
        label();
        markScenes();
        pending = Math.max(pending, 2);
      };
      sceneButtons.push(b);
      bar.appendChild(b);
    }
    markScenes();
  }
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
  let posterImg = document.getElementById('facecast-poster');

  // Render on demand: only when playing, while the camera moves, or after a resize/media load.
  let pending = 3;
  const invalidate = () => (pending = Math.max(pending, 2));
  if (pendingFonts) invalidate();
  controls.addEventListener('change', invalidate);

  window.addEventListener('resize', invalidate);
  btn.addEventListener('click', invalidate);
  stage.onChange = invalidate;
  media.onUpdate = () => {
    for (const v of visuals.values()) v.invalidate();
    invalidate();
  };
  for (const v of visuals.values()) v.maxTextureSize = profile.surfaceRes;
  // Size each live texture to its Surface's size on screen-relevant scale (small LEDs get small textures).
  const overlayMeshes = new Map<string, { geometry: THREE.BufferGeometry; mesh: THREE.Object3D }[]>();
  /** Screen layers that follow objects, Surfaces or points (callouts). */
  let occluders: THREE.Object3D[] | null = null;
  const locateScene: LocateScene = {
    root: (key) => {
      const o = doc.objects?.find((x) => x.name.toLowerCase() === key);
      return o && objectRoots.get(o.id);
    },
    surface: (key) => {
      const s = doc.surfaces.find((x) => x.name.toLowerCase() === key);
      return ((s && overlayMeshes.get(s.id)) || []).map((p) => p.mesh);
    },
    occluders: () => {
      if (!occluders) {
        const overlays = new Set([...overlayMeshes.values()].flat().map((p) => p.mesh));
        occluders = [];
        root.traverse((o) => {
          if ((o as THREE.Mesh).isMesh && !overlays.has(o)) occluders!.push(o);
        });
      }
      return occluders;
    },
  };
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    const id = m.userData?.surfaceId as string | undefined;
    if (m.isMesh && id) overlayMeshes.set(id, [...(overlayMeshes.get(id) ?? []), { geometry: m.geometry, mesh: m }]);
  });
  for (const [id, parts] of overlayMeshes) {
    const v = visuals.get(id);
    if (v) v.autoRes = autoResolution(parts);
  }
  let shadowKey = '';
  let stageLive = '';
  let stageShown: SceneSettings = doc.scene;
  let blend: SceneBlend | null = null;
  const startBlend = (sc: Scene | undefined) => {
    blend?.end();
    blend = null;
    const spec = transitionInto(sc);
    if (!spec || !sc) return;
    blend = new SceneBlend(Math.max(0, sc.start), spec, {
      roots: objectRoots.values(),
      pivot,
      camera: follow ? { position: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov } : null,
      visuals: visuals.values(),
      stage: stageShown,
    });
  };
  // Object roots carry their id in glTF extras.
  const objectRoots = new Map<string, THREE.Object3D>();
  root.traverse((o) => {
    const id = o.userData?.objectId as string | undefined;
    if (id) objectRoots.set(id, o);
  });
  const animatedObjects = (doc.objects ?? []).filter((o) => objectRoots.has(o.id));
  const press = new PressDriver();
  const pressEntries = doc.surfaces
    .filter((s) => s.tracks.press?.length)
    .map((s) => ({ surface: s, overlays: (overlayMeshes.get(s.id) ?? []).map((p) => p.mesh as THREE.Mesh) }));
  // Keyframed part materials: the file carries their id on each mesh (glTF extras).
  const animatedMaterials = (doc.materials ?? []).filter(isAnimated).map((m) => {
    const mats = new Set<THREE.MeshStandardMaterial>();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.userData?.partMaterial === m.id) for (const x of [mesh.material].flat()) mats.add(x as THREE.MeshStandardMaterial);
    });
    return { m, mats: [...mats] };
  }).filter((x) => x.mats.length);
  // Moving and stretching parts: moved meshes carry their rig ids, object roots their object id.
  const rigs = new RigDriver();
  if (doc.rigs?.length) {
    const rootOf = (o: THREE.Object3D) => {
      for (let n: THREE.Object3D | null = o; n; n = n.parent) if (n.userData?.objectId) return n;
      return null;
    };
    const meshesUnder = (root: THREE.Object3D | undefined) => {
      const out: THREE.Mesh[] = [];
      root?.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !m.userData?.facecastOverlay) out.push(m);
      });
      return out;
    };
    const all = meshesUnder(root);
    rigs.sync(doc.rigs, 0, {
      meshesOf: (r) => all.filter((m) => (m.userData?.rigIds as string[] | undefined)?.includes(r.id)),
      objectMeshes: (r) => meshesUnder(objectRoots.get(r.object ?? doc.objects[0]?.id ?? '')),
      rootOf,
      basePosition: (m) => press.baseOf(m),
    });
  }
  const timer = new THREE.Timer();
  // Orbiting (and the damping after it) renders at 60 fps; playback at the project frame rate.
  let interactingUntil = 0;
  controls.addEventListener('start', () => (interactingUntil = Infinity));
  controls.addEventListener('end', () => (interactingUntil = performance.now() + 800));
  let lastRender = -Infinity;
  renderer.setAnimationLoop((ts) => {
    const cap = playerFpsCap({ playing, interacting: performance.now() < interactingUntil, fps: doc.timeline.fps });
    // Skipped callbacks count into the next frame's time step.
    if (ts - lastRender < 1000 / cap - 2) return;
    lastRender = ts;
    timer.update(ts);
    const dt = Math.min(0.1, timer.getDelta());
    controls.update();
    syncSound();
    if (!playing && pending <= 0) return;
    pending = Math.max(0, pending - 1);
    if (playing) {
      const r = advancePlayback({ t: time, playing, scene: sceneId }, dt, doc.timeline, doc.scenes);
      time = r.t;
      if (r.sceneChanged) {
        startBlend(findScene(doc.scenes, r.scene));
        sceneId = r.scene;
        markScenes();
      }
      if (!r.playing) {
        playing = false;
        label();
      }
    }
    const tt = doc.animation.turntable;
    pivot.rotation.y = tt.enabled ? (Math.PI * 2 * tt.revolutions * time) / Math.max(0.01, doc.timeline.duration) : 0;
    if (mixer && clip) mixer.setTime((time * doc.animation.clipSpeed) % Math.max(0.001, clip.duration));
    let objectKey = '';
    for (const o of animatedObjects) objectKey += applyObjectTransform(objectRoots.get(o.id)!, o, time);
    const w = blend?.weight(time) ?? null;
    if (blend && w === null) {
      blend.end();
      blend = null;
    }
    if (blend && w !== null) {
      blend.applyObjects(w);
      blend.setFade(w);
      objectKey += `|${w}`;
    }
    if (doc.scene.tracks) {
      let at = stageAt(doc.scene, time);
      if (blend && w !== null) at = blend.blendStage(at, w);
      stageShown = at;
      const k = stageKey(at);
      if (k !== stageLive) {
        stageLive = k;
        stage.apply(at);
        postfx.applyLive(at);
      }
    }
    if (pressEntries.length) press.apply(pressEntries, time);
    for (const { m, mats } of animatedMaterials) {
      const v = materialAt(m, time);
      // Materials kept from the file change only the values they set.
      const keys = valuesSet(m);
      for (const mat of mats) {
        if (keys.has('color')) mat.color.set(v.color);
        if (keys.has('metalness')) mat.metalness = v.metalness;
        if (keys.has('roughness')) mat.roughness = v.roughness;
        if (keys.has('opacity')) mat.opacity = v.opacity;
      }
    }
    const rigKey = rigs.active ? rigs.apply(time, false) : '';
    const key = `${pivot.rotation.y}|${mixer && clip ? clipPoseKey(root, clip) : 0}|${press.key}|${objectKey}|${rigKey}`;
    if (key !== shadowKey) {
      shadowKey = key;
      renderer.shadowMap.needsUpdate = true;
    }
    const surfaceT = playing ? Math.floor(time * profile.surfaceFps) / profile.surfaceFps : time;
    for (const s of doc.surfaces) visuals.get(s.id)?.update(s, surfaceT, doc.timeline.duration, playing);
    const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
    screen.update(doc.surfaces, surfaceT, doc.timeline.duration, playing, buf.x, buf.y, (name, anchor, occlude) => locateIn(locateScene, camera, name, anchor, occlude));
    if (follow) {
      const scenePose = evaluateCamera(doc.cameraKeys, doc.shots, time);
      const pose = scenePose && blend && w !== null ? blend.blendPose(scenePose, w) : scenePose;
      if (pose) {
        camera.position.set(...pose.position);
        controls.target.set(...pose.target);
        if (camera.fov !== pose.fov) {
          camera.fov = pose.fov;
          camera.updateProjectionMatrix();
        }
        setCameraRoll(camera, pose.roll);
      }
      postfx.setFocus(pose?.focus);
    } else postfx.setFocus(null);
    postfx.render(dt);
    if (posterImg) {
      // The first real frame is on screen: fade the poster out.
      const img = posterImg;
      posterImg = null;
      img.style.opacity = '0';
      setTimeout(() => img.remove(), 500);
    }
  });
}
