/**
 * <facecast-viewer>: a drop-in web component, in the spirit of <model-viewer>,
 * that plays a .facecast project (model + live animated Surfaces + timeline)
 * or a plain .glb/.gltf file.
 *
 *   <script src="facecast-viewer.min.js"></script>
 *   <facecast-viewer src="device.facecast" camera-controls autoplay></facecast-viewer>
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ToneMappingMode } from 'postprocessing';
import { Engine } from '../three/engine';
import { Stage } from '../three/stage';
import { PostFX } from '../three/postfx';
import { setDecoderBase, setLoaderRenderer } from '../three/loaders';
import { autoProfile, playerFpsCap, PROFILES } from '../three/qualityProfiles';
import { schedule, unschedule } from './scheduler';
import { createProjectStream, readProjectForViewing } from '../core/project';
import { emptyDoc, migrateDoc } from '../core/docDefaults';
import { advancePlayback, evaluateCamera, findScene, type CameraPose } from '../core/timeline';
import { setCameraRoll } from '../three/cameraRoll';
import { bakeGlb } from '../export/bake';
import type { Doc, SceneSettings } from '../types';
import { SoundtrackPlayer, soundtrackSource } from '../audio/player';
import { parseDuration, parseFov, parseNumber, parseOrbit, parseVector, parseLength, deg, type Length } from './parse';
import { openQuickLook, quickLookSupported, runWebXR, webxrSupported, type ArMode } from './ar';

declare const __FACECAST_VERSION__: string;
const VERSION = typeof __FACECAST_VERSION__ === 'string' ? __FACECAST_VERSION__ : 'dev';

const STYLE = `
:host { display: block; position: relative; width: 300px; height: 150px; contain: strict; overflow: hidden;
  --poster-color: rgba(255,255,255,0); --progress-bar-color: rgba(0,0,0,.4); --progress-bar-height: 5px;
  --progress-mask: #fff; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
:host([hidden]) { display: none; }
.container { position: absolute; inset: 0; }
canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; outline: none; }
.hotspots { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.hotspot { position: absolute; left: 0; top: 0; will-change: transform; pointer-events: auto; }
.hotspot[data-hidden] { visibility: hidden; }
.poster { position: absolute; inset: 0; background-color: var(--poster-color); background-size: contain;
  background-repeat: no-repeat; background-position: center; transition: opacity .3s; pointer-events: none; }
.poster.hide { opacity: 0; }
.progress { position: absolute; top: 0; left: 0; right: 0; height: var(--progress-bar-height); pointer-events: none; transition: opacity .3s; }
.progress .bar { height: 100%; width: 0; background: var(--progress-bar-color); transition: width .15s; }
.progress.hide { opacity: 0; }
.prompt { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); pointer-events: none; opacity: 0; transition: opacity .4s; }
.prompt.show { opacity: 1; }
.prompt .hand { width: 40px; height: 40px; animation: wiggle 2.2s ease-in-out infinite; filter: drop-shadow(0 2px 4px rgba(0,0,0,.4)); }
@keyframes wiggle { 0%,100% { transform: translateX(-30px); } 50% { transform: translateX(30px); } }
.ar-btn { position: absolute; right: 12px; bottom: 12px; display: none; border: none; border-radius: 18px; padding: 8px 14px;
  background: #fff; color: #222; font: 600 13px system-ui, sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.25); cursor: pointer; }
.ar-btn.show { display: block; }
.scenes { position: absolute; left: 12px; bottom: 12px; display: flex; flex-wrap: wrap; gap: 6px; max-width: calc(100% - 120px); }
.scenes button { border: 1px solid rgba(255,255,255,.25); background: rgba(10,14,22,.85); color: #fff; border-radius: 16px;
  padding: 5px 12px; font: 13px system-ui, sans-serif; cursor: pointer; }
.scenes button[data-active] { background: #fff; color: #111; }
.sound-btn { position: absolute; top: 12px; right: 12px; width: 34px; height: 34px; border-radius: 50%; border: 1px solid rgba(255,255,255,.25);
  background: rgba(10,14,22,.75); color: #fff; display: grid; place-items: center; cursor: pointer; padding: 0; }
.sound-btn[hidden] { display: none; }
.sound-btn svg { width: 18px; height: 18px; }
.xr-overlay { position: fixed; inset: 0; display: none; pointer-events: none; }
.xr-overlay.active { display: block; }
.xr-overlay button { pointer-events: auto; position: absolute; top: 16px; right: 16px; border: none; border-radius: 50%;
  width: 40px; height: 40px; background: rgba(0,0,0,.5); color: #fff; font-size: 20px; }
.xr-overlay .hint { position: absolute; bottom: 40px; width: 100%; text-align: center; color: #fff; font: 15px system-ui; text-shadow: 0 1px 3px #000; }
`;

const SPEAKER = `<path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/>`;
const SOUND_ON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${SPEAKER}<path d="M16 9a4 4 0 010 6M18.5 6.5a7.5 7.5 0 010 11"/></svg>`;
const SOUND_OFF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${SPEAKER}<path d="M16 9l5 6M21 9l-5 6"/></svg>`;

const HAND = `<svg class="hand" viewBox="0 0 24 24" fill="#fff" stroke="#333" stroke-width=".6"><path d="M9 11V5.5a1.5 1.5 0 013 0V10h.5V3.5a1.5 1.5 0 013 0V10h.5V5a1.5 1.5 0 013 0v9.5c0 4-2.5 7.5-7 7.5-3.3 0-5-1.6-6.7-4.3L3 13.3a1.4 1.4 0 012.2-1.7L7.5 14V7.5a1.5 1.5 0 013 0V11z"/></svg>`;

type Detail = Record<string, unknown>;

interface Vector3D {
  x: number;
  y: number;
  z: number;
  toString(): string;
}

function vec(v: THREE.Vector3, unit = 'm'): Vector3D {
  return { x: v.x, y: v.y, z: v.z, toString: () => `${v.x}${unit} ${v.y}${unit} ${v.z}${unit}` };
}

function isZip(bytes: Uint8Array) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isGlb(bytes: Uint8Array) {
  return bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

/** Directory the script was loaded from, for decoders served next to it. */
const SCRIPT_BASE = (() => {
  const src = (document.currentScript as HTMLScriptElement | null)?.src;
  return src ? src.slice(0, src.lastIndexOf('/') + 1) : '';
})();

export class FacecastViewerElement extends HTMLElement {
  static get observedAttributes() {
    return [
      'src', 'alt', 'poster', 'loading', 'reveal', 'camera-controls', 'disable-zoom', 'disable-pan', 'disable-tap',
      'auto-rotate', 'auto-rotate-delay', 'rotation-per-second', 'interaction-prompt', 'interaction-prompt-threshold',
      'camera-orbit', 'camera-target', 'field-of-view', 'min-camera-orbit', 'max-camera-orbit', 'min-field-of-view',
      'max-field-of-view', 'interpolation-decay', 'autoplay', 'animation-name', 'camera-animation', 'environment-image',
      'skybox-image', 'exposure', 'shadow-intensity', 'shadow-softness', 'tone-mapping', 'bloom', 'background',
      'ar', 'ar-modes', 'ar-height', 'quality', 'touch-action', 'scene', 'scene-buttons',
    ];
  }

  private root: ShadowRoot;
  private canvas: HTMLCanvasElement;
  private posterEl: HTMLDivElement;
  private progressEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private promptEl: HTMLDivElement;
  private arButton: HTMLButtonElement;
  private hotspotLayer: HTMLDivElement;
  private xrOverlay: HTMLDivElement;

  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
  private controls: OrbitControls | null = null;
  private engine: Engine | null = null;
  private stage: Stage | null = null;
  private postfx: PostFX | null = null;
  private doc: Doc | null = null;
  private assets = new Map<string, Blob>();
  private urls = new Map<string, string>();
  private extraUrls = new Map<string, string>();
  private skybox: THREE.Texture | null = null;
  private skyboxKey = '';

  private loadToken = 0;
  private loadedSrc: string | null = null;
  private visible = false;
  private started = false;
  private posterDismissed = false;
  private playing = false;
  private time = 0;
  private lastTs = 0;
  private interacted = false;
  /** The viewer orbited away from the project's camera; activating a scene brings it back. */
  private cameraFree = false;
  private lastInteraction = 0;
  private loadedAt = 0;
  private goal: { pose: CameraPose; } | null = null;
  private hotspots = new Map<Element, HTMLDivElement>();
  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private screenObserver: IntersectionObserver | null = null;
  /** Within 200 px of the viewport: loaded ahead of time. */
  private near = false;
  private presentingAR = false;
  private sceneId: string | null = null;
  private sceneBar: HTMLDivElement;
  private canAR = false;
  private dirty = true;
  private soundBtn: HTMLButtonElement;
  /** Soundtrack: nothing is downloaded until sound is turned on. */
  private soundUrl: string | null = null;
  private player: SoundtrackPlayer | null = null;
  private soundOn = false;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.innerHTML = `<style>${STYLE}</style>
<div class="container">
  <canvas part="canvas" tabindex="0"></canvas>
  <div class="hotspots"></div>
  <div class="poster" part="default-poster"><slot name="poster"></slot></div>
  <div class="progress" part="default-progress-bar"><slot name="progress-bar"><div class="bar" part="default-progress-mask"></div></slot></div>
  <div class="prompt" part="default-interaction-prompt"><slot name="interaction-prompt">${HAND}</slot></div>
  <div class="scenes" part="scene-buttons"></div>
  <button class="sound-btn" part="audio-button" type="button" hidden></button>
  <slot name="ar-button"><button class="ar-btn" part="default-ar-button" type="button" aria-label="View in your space">View in AR</button></slot>
  <slot></slot>
  <div class="xr-overlay"><button type="button" aria-label="Exit AR">✕</button><div class="hint">Point at the floor, then tap to place</div></div>
</div>`;
    const $ = <T extends Element>(s: string) => this.root.querySelector(s) as T;
    this.canvas = $('canvas');
    this.posterEl = $('.poster');
    this.progressEl = $('.progress');
    this.barEl = $('.progress .bar');
    this.promptEl = $('.prompt');
    this.arButton = $('.ar-btn');
    this.hotspotLayer = $('.hotspots');
    this.xrOverlay = $('.xr-overlay');
    this.sceneBar = $('.scenes');
    this.soundBtn = $('.sound-btn');
    this.soundBtn.addEventListener('click', () => (this.muted = this.soundOn));
    this.renderSoundButton();
    this.sceneBar.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b) this.playScene(b.dataset.scene || null);
    });
    this.root.querySelector('slot:not([name])')!.addEventListener('slotchange', () => this.syncHotspots());
    this.root.querySelector('slot[name="ar-button"]')!.addEventListener('click', () => void this.activateAR());
    this.xrOverlay.querySelector('button')!.addEventListener('click', () => void this.renderer?.xr.getSession()?.end());
    for (const ev of ['pointerdown', 'wheel', 'keydown'] as const) this.canvas.addEventListener(ev, () => this.onUserInteraction(), { passive: true });
  }

  // ------------------------------------------------------------------ lifecycle

  /** Buttons anywhere on the page: [data-scene] inside this element, or [data-scene][data-for="<this id>"]. */
  private onDocumentClick = (e: Event) => {
    const t = (e.target as Element | null)?.closest?.('[data-scene]');
    if (!t) return;
    const target = t.getAttribute('data-for');
    const mine = target ? !!this.id && target.replace(/^#/, '') === this.id : this.contains(t);
    if (!mine) return;
    const name = t.getAttribute('data-scene');
    this.playScene(name === '' || name === 'all' ? null : name);
  };

  connectedCallback() {
    document.addEventListener('click', this.onDocumentClick);
    this.updateAria();
    this.updatePoster();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this);
    // Near the viewport (200 px ahead): load, so it is ready when it scrolls in.
    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        // Entries come oldest first and can pile up (page start, then a jump to an #anchor): the last one counts.
        const near = entries[entries.length - 1].isIntersecting;
        if (near === this.near) return;
        this.near = near;
        if (near) this.maybeLoad();
      },
      { rootMargin: '200px' },
    );
    this.intersectionObserver.observe(this);
    // On screen: play and render. Viewers just outside it would otherwise take turns with
    // the ones in view for nothing.
    this.screenObserver = new IntersectionObserver((entries) => {
      // A viewer that only touches the edge of the screen counts as intersecting: it needs pixels.
      const e = entries[entries.length - 1];
      const v = e.isIntersecting && e.intersectionRect.width * e.intersectionRect.height > 0;
      if (v === this.visible) return;
      this.visible = v;
      this.dispatch('model-visibility', { visible: v && !!this.doc });
      if (v) this.maybeLoad();
      this.updateLoop();
    });
    this.screenObserver.observe(this);
    if (this.getAttribute('loading') === 'eager') this.maybeLoad(true);
    this.syncHotspots();
  }

  disconnectedCallback() {
    document.removeEventListener('click', this.onDocumentClick);
    this.player?.el.pause();
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    this.screenObserver?.disconnect();
    this.near = false;
    this.visible = false;
    this.updateLoop();
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null) {
    if (old === value) return;
    switch (name) {
      case 'src':
        this.loadedSrc = null;
        this.maybeLoad(this.getAttribute('loading') === 'eager');
        break;
      case 'alt':
        this.updateAria();
        break;
      case 'poster':
        this.updatePoster();
        break;
      case 'reveal':
        if (value !== 'manual' && this.doc) this.dismissPoster();
        break;
      case 'scene':
        if (this.doc) this.playScene(value);
        break;
      case 'scene-buttons':
        this.renderSceneButtons();
        break;
      case 'autoplay':
        if (value !== null) this.play();
        break;
      case 'camera-orbit':
      case 'camera-target':
      case 'field-of-view':
        this.goal = this.doc ? { pose: this.attributePose() } : null;
        break;
      case 'ar':
      case 'ar-modes':
        void this.updateAR();
        break;
      case 'quality':
        this.applyQuality();
        break;
      case 'touch-action':
        this.style.touchAction = value ?? '';
        break;
      default:
        break;
    }
    this.applyControls();
    this.applySceneOverrides();
    this.dirty = true;
  }

  // ------------------------------------------------------------------ public API (model-viewer compatible where possible)

  /** True once the source has loaded. */
  get loaded() {
    return !!this.doc && !!this.engine?.model;
  }
  get modelIsVisible() {
    return this.loaded && this.visible;
  }
  get paused() {
    return !this.playing;
  }
  get currentTime() {
    return this.time;
  }
  set currentTime(t: number) {
    this.time = Math.max(0, Math.min(this.duration, Number(t) || 0));
    this.dirty = true;
  }
  get duration() {
    return this.doc?.timeline.duration ?? 0;
  }
  get availableAnimations(): string[] {
    return this.engine?.clips.map((c) => c.name) ?? [];
  }
  get canActivateAR() {
    return this.canAR;
  }
  /** The loaded facecast document (read-only snapshot). */
  get project(): Doc | null {
    return this.doc ? structuredClone(this.doc) : null;
  }
  static get version() {
    return VERSION;
  }

  /** Named scenes of the project (timeline sections that buttons can activate). */
  get scenes(): { id: string; name: string; start: number; end: number; loop: boolean; next: string | null }[] {
    return (this.doc?.scenes ?? []).map((s) => ({ ...s, next: findScene(this.doc!.scenes, s.next)?.name ?? null }));
  }

  /** Name of the active scene, or null when the whole timeline plays. */
  get activeScene(): string | null {
    return findScene(this.doc?.scenes ?? [], this.sceneId)?.name ?? null;
  }
  set activeScene(name: string | null) {
    this.playScene(name);
  }

  /** Jumps to a scene (by name or id) and plays it; null plays the whole timeline from where it is. */
  playScene(name: string | null) {
    if (!this.doc) return;
    const sc = name ? findScene(this.doc.scenes, name) : undefined;
    if (name && !sc) {
      console.warn(`<facecast-viewer>: no scene named "${name}"`);
      return;
    }
    if (sc && this.engine) {
      // Play the scene's own animation from its start, blending in from what is on screen
      // (the camera glides back if the viewer had orbited away).
      const animated = this.cameraAnimated() && !this.presentingAR;
      this.engine.beginSceneTransition(sc, animated);
      if (animated) {
        this.cameraFree = false;
        this.goal = null;
      }
    }
    this.setActiveScene(sc?.id ?? null);
    if (sc) this.time = Math.max(0, sc.start);
    if (!this.playing) {
      this.playing = true;
      this.dispatch('play');
    }
    this.dirty = true;
    this.updateLoop();
  }

  private setActiveScene(id: string | null) {
    if (id === this.sceneId) return;
    this.sceneId = id;
    const name = this.activeScene;
    this.markSceneTriggers();
    this.dispatch('scene-change', { scene: name });
  }

  /** Marks buttons for the active scene with data-active / aria-pressed so pages can style them. */
  private markSceneTriggers() {
    const name = (this.activeScene ?? '').toLowerCase();
    const triggers = [
      ...this.querySelectorAll('[data-scene]'),
      ...(this.id ? document.querySelectorAll(`[data-scene][data-for="${CSS.escape(this.id)}"], [data-scene][data-for="#${CSS.escape(this.id)}"]`) : []),
      ...this.sceneBar.querySelectorAll('button'),
    ];
    for (const el of triggers) {
      const s = (el.getAttribute('data-scene') ?? '').toLowerCase();
      const on = s === name || (!name && (s === '' || s === 'all'));
      el.toggleAttribute('data-active', on);
      el.setAttribute('aria-pressed', String(on));
    }
  }

  private renderSceneButtons() {
    this.sceneBar.textContent = '';
    if (!this.hasAttribute('scene-buttons') || !this.doc?.scenes.length) return;
    const mk = (label: string, scene: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.dataset.scene = scene;
      b.setAttribute('part', 'scene-button');
      this.sceneBar.appendChild(b);
    };
    mk('All', '');
    for (const s of this.doc.scenes) mk(s.name, s.name);
    this.markSceneTriggers();
  }

  /** The model or .facecast file (reflects the src attribute). */
  get src() {
    return this.getAttribute('src') ?? '';
  }

  set src(v: string) {
    if (v) this.setAttribute('src', v);
    else this.removeAttribute('src');
  }

  /** Sound is off (muted) by default; setting this to false from a click turns the soundtrack on. */
  get muted() {
    return !this.soundOn;
  }

  set muted(m: boolean) {
    const on = !m && !!this.soundUrl;
    if (on === this.soundOn) return;
    this.soundOn = on;
    if (on && !this.player) {
      this.player = new SoundtrackPlayer();
      this.player.setSource(this.soundUrl);
    }
    this.player?.retryNow();
    this.syncSound();
    this.renderSoundButton();
    this.dispatch('sound', { on });
  }

  /** True when the project has a soundtrack this viewer can play. */
  get hasSound() {
    return !!this.soundUrl;
  }

  private renderSoundButton() {
    this.soundBtn.hidden = !this.soundUrl;
    this.soundBtn.innerHTML = this.soundOn ? SOUND_ON : SOUND_OFF;
    this.soundBtn.setAttribute('aria-label', this.soundOn ? 'Turn sound off' : 'Turn sound on');
    this.soundBtn.setAttribute('aria-pressed', String(this.soundOn));
  }

  private syncSound() {
    this.player?.update(this.time, this.playing && this.started, this.doc?.audio ?? null, !this.soundOn);
  }

  private resetSound() {
    this.player?.dispose();
    this.player = null;
    this.soundOn = false;
    this.soundUrl = this.doc ? soundtrackSource(this.doc.audio, (id) => this.assetUrl(id)) : null;
    this.renderSoundButton();
  }

  play(options?: { repetitions?: number }) {
    void options;
    if (this.playing) return;
    if (this.doc && !this.doc.timeline.loop && this.time >= this.duration) this.time = 0;
    this.playing = true;
    this.dispatch('play');
    this.updateLoop();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.dispatch('pause');
    this.dirty = true;
  }

  dismissPoster() {
    if (this.posterDismissed) return;
    this.posterDismissed = true;
    this.posterEl.classList.add('hide');
    this.dispatch('poster-dismissed');
  }

  showPoster() {
    this.posterDismissed = false;
    this.posterEl.classList.remove('hide');
  }

  getCameraOrbit() {
    const s = this.currentSpherical();
    const radius = s.radius / this.unitScale();
    return { theta: s.theta, phi: s.phi, radius, toString: () => `${deg(s.theta)}deg ${deg(s.phi)}deg ${radius}m` };
  }

  getCameraTarget(): Vector3D {
    const t = this.controls?.target ?? new THREE.Vector3();
    return vec(this.worldToModel(t.clone()));
  }

  getFieldOfView() {
    return this.camera.fov;
  }

  /** Skips the camera interpolation to the current camera-orbit/target/field-of-view. */
  jumpCameraToGoal() {
    if (!this.goal) this.goal = { pose: this.attributePose() };
    this.applyPose(this.goal.pose);
    this.goal = null;
    this.dirty = true;
  }

  resetTurntableRotation(theta = 0) {
    const s = this.currentSpherical();
    this.applyPose(this.poseFromSpherical(theta, s.phi, s.radius, this.controls!.target.clone(), this.camera.fov));
  }

  /** Re-frames the model for the current element size. */
  updateFraming() {
    this.resize();
    this.jumpCameraToGoal();
  }

  /** Renders the current frame to an image. */
  async toBlob(options: { mimeType?: string; qualityArgument?: number; idealAspect?: boolean } = {}): Promise<Blob> {
    this.renderFrame();
    return new Promise((resolve, reject) =>
      this.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), options.mimeType ?? 'image/png', options.qualityArgument),
    );
  }

  toDataURL(type = 'image/png', quality?: number): string {
    this.renderFrame();
    return this.canvas.toDataURL(type, quality);
  }

  /** Binary glTF of the model with Surfaces baked at the current frame. */
  async exportScene(options: { binary?: boolean } = {}): Promise<Blob> {
    void options;
    if (!this.engine || !this.doc) throw new Error('Nothing loaded');
    const buf = await bakeGlb(this.engine, this.doc, this.time, true);
    return new Blob([buf], { type: 'model/gltf-binary' });
  }

  /** Hit-tests the model at a client point. Position and normal are in model units. */
  positionAndNormalFromPoint(clientX: number, clientY: number): { position: Vector3D; normal: Vector3D; uv: THREE.Vector2 | null } | null {
    if (!this.engine?.model) return null;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObjects(this.engine.meshes, false)[0];
    if (!hit) return null;
    const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    const model = this.engine.model;
    const p = model.worldToLocal(hit.point.clone());
    const nm = n.transformDirection(new THREE.Matrix4().copy(model.matrixWorld).invert());
    return { position: vec(p), normal: vec(nm, ''), uv: hit.uv ?? null };
  }

  async activateAR() {
    if (!this.engine || !this.doc || !this.renderer || this.presentingAR) return;
    const modes = (this.getAttribute('ar-modes') ?? 'webxr quick-look').split(/\s+/) as ArMode[];
    const h = parseLength(this.getAttribute('ar-height'));
    const arHeight = h && h !== 'auto' && h.unit === 'm' ? h.value : null;
    try {
      if (modes.includes('webxr') && (await webxrSupported())) {
        this.presentingAR = true;
        this.engine.culling = false;
        this.xrOverlay.classList.add('active');
        await runWebXR(this.engine, this.doc, this.renderer, this.scene, this.camera, arHeight, {
          overlay: this.xrOverlay,
          tick: (dt) => this.advance(dt, true),
          status: (s, reason) => {
            if (s === 'object-placed') this.xrOverlay.querySelector('.hint')!.textContent = '';
            this.dispatch('ar-status', { status: s, reason });
          },
        });
      } else if (modes.includes('quick-look') && quickLookSupported()) {
        this.dispatch('ar-status', { status: 'session-started' });
        await openQuickLook(this.engine, this.doc, this.time, arHeight);
      } else {
        throw new Error('AR is not supported on this device');
      }
    } catch (e) {
      this.dispatch('ar-status', { status: 'failed', reason: (e as Error).message });
    } finally {
      this.presentingAR = false;
      if (this.engine) this.engine.culling = true;
      this.xrOverlay.classList.remove('active');
      this.updateLoop();
      this.dirty = true;
    }
  }

  // ------------------------------------------------------------------ loading

  private maybeLoad(force = false) {
    const src = this.getAttribute('src');
    if (!src || src === this.loadedSrc) return;
    if (!force && !this.visible && !this.near && this.getAttribute('loading') !== 'eager') return;
    this.loadedSrc = src;
    void this.load(src);
  }

  /**
   * Downloads `url`. Project files are read while they stream in: the embedded poster shows
   * as soon as it arrives, `ready` resolves once everything except the soundtrack is in (so
   * the model becomes interactive early), and the soundtrack is attached when it lands.
   * `ready` resolves null for plain model files or unreadable zips; use `bytes` then.
   */
  private download(url: string, token: number) {
    let resolveReady!: (v: { doc: Doc; blobs: Map<string, Blob> } | null) => void;
    const ready = new Promise<{ doc: Doc; blobs: Map<string, Blob> } | null>((r) => (resolveReady = r));
    const blobs = new Map<string, Blob>();
    let doc: Doc | null = null;
    let late: string | null = null;
    let started = false;
    let lateSize = 0;
    const blobOf = (id: string, data: Uint8Array) => new Blob([data as BlobPart], { type: doc?.assets.find((m) => m.id === id)?.mime ?? 'application/octet-stream' });
    const check = () => {
      if (started || !doc) return;
      if (doc.assets.every((a) => a.id === late || blobs.has(a.id))) {
        started = true;
        resolveReady({ doc, blobs });
      }
    };
    const stream = createProjectStream({
      onPoster: (data, mime) => token === this.loadToken && this.showEmbeddedPoster(new Blob([data as BlobPart], { type: mime })),
      onProject: (d) => {
        doc = d;
        late = d.audio?.assetId ?? null;
        lateSize = d.assets.find((a) => a.id === late)?.size ?? 0;
        check();
      },
      onAsset: (id, data) => {
        blobs.set(id, blobOf(id, data));
        if (started) {
          // The soundtrack arrived after the model went live.
          if (token === this.loadToken && this.doc && id === late) {
            this.resetSound();
            this.dispatch('sound-ready');
          }
        } else check();
      },
      // Fall back to reading the whole file, which reports the reason (e.g. a site lock).
      onError: () => (streaming = false),
    }, location.hostname);
    let streaming: boolean | null = null;
    const bytes = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const total = Number(res.headers.get('content-length')) || 0;
      const chunks: Uint8Array[] = [];
      let got = 0;
      const feed = (chunk: Uint8Array, final: boolean) => {
        if (streaming === null && chunk.length >= 2) streaming = chunk[0] === 0x50 && chunk[1] === 0x4b;
        if (!streaming) return;
        try {
          stream.push(chunk, final);
        } catch {
          streaming = false;
        }
      };
      if (!res.body) {
        const all = new Uint8Array(await res.arrayBuffer());
        feed(all, true);
        return all;
      }
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        feed(value, false);
        // Progress counts what the model needs, not the soundtrack that comes after it.
        if (token === this.loadToken && total && !started) this.setProgress(0.8 * Math.min(1, got / Math.max(1, total - lateSize)));
      }
      feed(new Uint8Array(0), true);
      const out = new Uint8Array(got);
      let o = 0;
      for (const c of chunks) {
        out.set(c, o);
        o += c.length;
      }
      return out;
    })();
    bytes.then(
      async () => {
        await stream.settled();
        if (!started) {
          started = true;
          resolveReady(streaming && doc ? { doc, blobs } : null);
        }
      },
      () => {
        if (!started) {
          started = true;
          resolveReady(null);
        }
      },
    );
    return { ready, bytes };
  }

  private embeddedPoster: string | null = null;

  private showEmbeddedPoster(blob: Blob) {
    if (this.hasAttribute('poster') || this.posterDismissed) return;
    if (this.embeddedPoster) URL.revokeObjectURL(this.embeddedPoster);
    this.embeddedPoster = URL.createObjectURL(blob);
    this.posterEl.style.backgroundImage = `url("${this.embeddedPoster}")`;
    this.dispatch('poster-shown');
  }

  private async load(src: string) {
    const token = ++this.loadToken;
    this.setProgress(0);
    try {
      const dl = this.download(src, token);
      const early = await dl.ready;
      if (token !== this.loadToken) return;
      let doc: Doc;
      let blobs = new Map<string, Blob>();
      if (early) {
        doc = early.doc;
        blobs = early.blobs;
      } else if (isZip(await dl.bytes)) {
        const bytes = await dl.bytes;
        const project = await readProjectForViewing(bytes, location.hostname);
        doc = project.doc;
        for (const a of project.assets) {
          const meta = doc.assets.find((m) => m.id === a.id);
          blobs.set(a.id, new Blob([a.data as BlobPart], { type: meta?.mime ?? 'application/octet-stream' }));
        }
      } else {
        const bytes = await dl.bytes;
        const name = src.split(/[?#]/)[0].split('/').pop() || 'model.glb';
        const format = isGlb(bytes) ? 'glb' : name.toLowerCase().endsWith('.gltf') ? 'gltf' : /\.stl$/i.test(name) ? 'stl' : /\.obj$/i.test(name) ? 'obj' : 'glb';
        doc = migrateDoc({ ...emptyDoc(), name, model: { kind: 'file', assetId: 'model', name, format } });
        blobs.set('model', new Blob([bytes as BlobPart]));
        doc.scene.background = 'transparent';
        doc.scene.bloom.enabled = false;
      }
      if (doc.objects.some((o) => o.source.kind === 'file' && o.source.format === 'step')) throw new Error('STEP models are not supported in <facecast-viewer>; open the project in the editor and export a GLB-based project instead.');
      this.setAssets(blobs);
      this.initGL();
      const engine = this.engine!;
      await engine.syncObjects(doc);
      if (token !== this.loadToken) return;
      this.doc = doc;
      engine.syncSurfaces(doc);
      this.applySceneOverrides();
      this.applyControls();
      this.time = 0;
      this.goal = null;
      this.applyPose(this.initialPose());
      this.setProgress(1);
      this.loadedAt = performance.now();
      this.interacted = false;
      this.cameraFree = false;
      this.dirty = true;
      this.sceneId = null;
      if (this.hasAttribute('autoplay')) this.playing = true;
      this.resetSound();
      this.renderSceneButtons();
      const initial = this.getAttribute('scene');
      if (initial) {
        this.playScene(initial);
        // The first frame shows the scene as is, without blending in from the start pose.
        this.engine?.cancelSceneTransition();
      } else this.markSceneTriggers();
      if (this.getAttribute('reveal') !== 'manual') this.dismissPoster();
      void this.updateAR();
      this.updateLoop();
      // Loaded just outside the viewport: draw one frame now, so shaders are compiled and
      // textures uploaded before it scrolls in instead of on its first visible frame.
      if (!this.visible) this.renderFrame();
      this.dispatch('load', { url: src });
      this.dispatch('model-visibility', { visible: this.visible });
    } catch (e) {
      if (token !== this.loadToken) return;
      this.setProgress(1);
      console.error('<facecast-viewer>', e);
      this.dispatch('error', { type: 'loadfailure', sourceError: e });
    }
  }

  private setAssets(blobs: Map<string, Blob>) {
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
    this.assets = blobs;
  }

  private assetUrl(id: string): string | undefined {
    if (this.extraUrls.has(id)) return this.extraUrls.get(id);
    const b = this.assets.get(id);
    if (!b) return undefined;
    let u = this.urls.get(id);
    if (!u) this.urls.set(id, (u = URL.createObjectURL(b)));
    return u;
  }

  private setProgress(p: number) {
    this.barEl.style.width = `${Math.round(p * 100)}%`;
    this.progressEl.classList.toggle('hide', p >= 1);
    this.dispatch('progress', { totalProgress: p });
  }

  // ------------------------------------------------------------------ rendering setup

  private initGL() {
    if (this.renderer) return;
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;
    setLoaderRenderer(renderer);
    this.engine = new Engine({ blob: (id) => this.assets.get(id), url: (id) => this.assetUrl(id) });
    const stage = new Stage(renderer, this.scene, (id) => {
      const url = this.assetUrl(id);
      return url ? { url, name: this.doc?.assets.find((a) => a.id === id)?.name ?? id } : undefined;
    });
    stage.onChange = () => (this.dirty = true);
    this.stage = stage;
    this.postfx = new PostFX(renderer, this.scene, this.camera);
    this.scene.add(this.engine.pivot);
    const e = this.engine;
    e.gl = renderer;
    e.scene = this.scene;
    e.camera = this.camera;
    e.stage = stage;
    e.postfx = this.postfx;
    this.postfx.overlay = e.screen;
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.addEventListener('change', () => {
      this.dirty = true;
      this.dispatch('camera-change', { source: this.interacting ? 'user-interaction' : 'none' });
    });
    this.controls.addEventListener('start', () => {
      this.interacting = true;
      setCameraRoll(this.camera, 0);
      this.onUserInteraction();
    });
    this.controls.addEventListener('end', () => (this.interacting = false));
    e.controls = this.controls;
    this.applyQuality();
    this.resize();
  }

  private interacting = false;

  private applyQuality() {
    if (!this.engine || !this.renderer) return;
    const q = this.getAttribute('quality');
    const profile = q === 'high' || q === 'balanced' || q === 'low' ? PROFILES[q] : autoProfile();
    this.engine.setProfile(profile);
    this.renderer.transmissionResolutionScale = profile.transmissionScale;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, profile.maxDpr));
    this.resize();
  }

  private resize() {
    if (!this.renderer) return;
    const w = Math.max(1, this.clientWidth);
    const h = Math.max(1, this.clientHeight);
    this.renderer.setSize(w, h, false);
    this.postfx?.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private effectiveScene(): SceneSettings | null {
    if (!this.doc) return null;
    const s = structuredClone(this.doc.scene);
    s.exposure = parseNumber(this.getAttribute('exposure'), s.exposure);
    const bg = this.getAttribute('background');
    if (bg === 'transparent' || this.hasAttribute('skybox-image')) s.background = 'transparent';
    else if (bg && bg !== 'project') {
      s.background = 'solid';
      s.color = bg;
    }
    const bloom = this.getAttribute('bloom');
    if (bloom === 'off' || bloom === 'false') s.bloom.enabled = false;
    else if (bloom !== null) {
      s.bloom.enabled = true;
      s.bloom.strength = parseNumber(bloom, s.bloom.strength);
    }
    const env = this.getAttribute('environment-image') ?? this.getAttribute('skybox-image');
    if (env && env !== 'neutral' && env !== 'legacy') {
      const id = `url:${env}`;
      this.extraUrls.set(id, new URL(env, document.baseURI).href);
      s.hdri = id;
    } else if (env === 'neutral' || env === 'legacy') s.hdri = null;
    if (this.getAttribute('shadow-intensity') === '0') s.shadow = false;
    else if (this.hasAttribute('shadow-intensity')) s.shadow = true;
    return s;
  }

  private applySceneOverrides() {
    const s = this.effectiveScene();
    if (!s || !this.engine || !this.stage || !this.postfx) return;
    const intensity = this.getAttribute('shadow-intensity');
    this.stage.shadowScale = intensity !== null ? parseNumber(intensity, 1) : 1;
    this.engine.applyScene(s);
    const softness = this.getAttribute('shadow-softness');
    if (softness !== null) this.stage.setShadowSoftness(2 + 18 * Math.min(1, Math.max(0, parseNumber(softness, 0.5))));
    // The project's own tone mapping (applied with the scene) unless the page asks for another.
    const tone = this.getAttribute('tone-mapping')?.toLowerCase();
    if (tone) this.postfx.setToneMode(tone === 'agx' ? ToneMappingMode.AGX : tone === 'neutral' || tone === 'commerce' ? ToneMappingMode.NEUTRAL : tone === 'none' || tone === 'linear' ? ToneMappingMode.LINEAR : ToneMappingMode.ACES_FILMIC);
    if (this.engine.clipNames.length) this.doc!.animation.clip = this.getAttribute('animation-name') ?? this.doc!.animation.clip ?? this.engine.clipNames[0] ?? null;
    void this.applySkybox();
  }

  private async applySkybox() {
    const url = this.getAttribute('skybox-image');
    if ((url ?? '') === this.skyboxKey) {
      if (this.skybox) this.scene.background = this.skybox;
      return;
    }
    this.skyboxKey = url ?? '';
    this.skybox?.dispose();
    this.skybox = null;
    if (!url) return;
    const href = new URL(url, document.baseURI).href;
    const loader = /\.exr($|\?)/i.test(href)
      ? new (await import('three/examples/jsm/loaders/EXRLoader.js')).EXRLoader()
      : /\.hdr($|\?)/i.test(href)
        ? new (await import('three/examples/jsm/loaders/HDRLoader.js')).HDRLoader()
        : new THREE.TextureLoader();
    const tex = await loader.loadAsync(href);
    if (this.skyboxKey !== url) return tex.dispose();
    tex.mapping = THREE.EquirectangularReflectionMapping;
    if (tex instanceof THREE.Texture && !(loader instanceof THREE.TextureLoader)) tex.colorSpace = THREE.LinearSRGBColorSpace;
    else tex.colorSpace = THREE.SRGBColorSpace;
    this.skybox = tex;
    this.scene.background = tex;
    this.dirty = true;
  }

  private applyControls() {
    const c = this.controls;
    if (!c) return;
    c.enabled = this.hasAttribute('camera-controls');
    c.enableZoom = !this.hasAttribute('disable-zoom');
    c.enablePan = !this.hasAttribute('disable-pan');
    const min = parseOrbit(this.getAttribute('min-camera-orbit'));
    const max = parseOrbit(this.getAttribute('max-camera-orbit'));
    c.minAzimuthAngle = typeof min.theta === 'number' ? min.theta : -Infinity;
    c.maxAzimuthAngle = typeof max.theta === 'number' ? max.theta : Infinity;
    c.minPolarAngle = typeof min.phi === 'number' ? min.phi : 0.05;
    c.maxPolarAngle = typeof max.phi === 'number' ? max.phi : Math.PI - 0.05;
    const ideal = this.idealRadius();
    const len = (l: Length | 'auto' | null, fallback: number) => (l && l !== 'auto' ? (l.unit === '%' ? (ideal * l.value) / 100 : l.value * this.unitScale()) : fallback);
    c.minDistance = len(min.radius, ideal * 0.25);
    c.maxDistance = len(max.radius, ideal * 4);
    const rps = this.getAttribute('rotation-per-second');
    const radPerSec = rps ? (parseOrbit(rps).theta as number) || Math.PI / 6 : Math.PI / 6;
    c.autoRotateSpeed = (radPerSec * 60) / (2 * Math.PI);
    c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: this.hasAttribute('disable-pan') ? THREE.TOUCH.DOLLY_ROTATE : THREE.TOUCH.DOLLY_PAN };
  }

  // ------------------------------------------------------------------ camera

  /** World units per model unit (models are normalised to radius 1). */
  private unitScale() {
    return this.engine?.normalizer.scale.x ?? 1;
  }

  private idealRadius(fov = this.camera.fov) {
    const vHalf = ((fov / 2) * Math.PI) / 180;
    const hHalf = Math.atan(Math.tan(vHalf) * Math.min(1, this.camera.aspect));
    return 1.12 / Math.sin(Math.min(vHalf, hHalf));
  }

  private modelToWorld(p: THREE.Vector3) {
    return this.engine?.model ? this.engine.model.localToWorld(p) : p;
  }

  private worldToModel(p: THREE.Vector3) {
    return this.engine?.model ? this.engine.model.worldToLocal(p) : p;
  }

  private currentSpherical() {
    const t = this.controls?.target ?? new THREE.Vector3();
    const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(t));
    return { theta: s.theta, phi: s.phi, radius: s.radius };
  }

  private poseFromSpherical(theta: number, phi: number, radius: number, target: THREE.Vector3, fov: number): CameraPose {
    const p = new THREE.Vector3().setFromSpherical(new THREE.Spherical(radius, phi, theta)).add(target);
    return { position: [p.x, p.y, p.z], target: [target.x, target.y, target.z], fov };
  }

  /** Pose from camera-orbit / camera-target / field-of-view, falling back to model-viewer defaults. */
  private attributePose(): CameraPose {
    const fov = parseFov(this.getAttribute('field-of-view')) ?? 30;
    const minFov = parseFov(this.getAttribute('min-field-of-view')) ?? 10;
    const maxFov = parseFov(this.getAttribute('max-field-of-view')) ?? 45;
    const f = Math.min(maxFov, Math.max(minFov, fov));
    const o = parseOrbit(this.getAttribute('camera-orbit'));
    const theta = typeof o.theta === 'number' ? o.theta : 0;
    const phi = typeof o.phi === 'number' ? o.phi : (75 * Math.PI) / 180;
    const ideal = this.idealRadius(f);
    const radius = o.radius && o.radius !== 'auto' ? (o.radius.unit === '%' ? (ideal * o.radius.value) / 100 : o.radius.value * this.unitScale()) : ideal * 1.05;
    const tv = parseVector(this.getAttribute('camera-target'));
    const target = tv ? this.modelToWorld(new THREE.Vector3(...tv)) : new THREE.Vector3(0, (this.engine?.height ?? 1) / 2, 0);
    return this.poseFromSpherical(theta, phi, radius, target, f);
  }

  /** Explicit camera attributes win; otherwise the project's first camera key; otherwise the default. */
  private initialPose(): CameraPose {
    const explicit = ['camera-orbit', 'camera-target', 'field-of-view'].some((a) => this.hasAttribute(a));
    if (!explicit && this.doc && this.cameraAnimated()) {
      const p = evaluateCamera(this.doc.cameraKeys, this.doc.shots, 0);
      if (p) return p;
    }
    return this.attributePose();
  }

  private cameraAnimated() {
    return !!this.doc?.cameraKeys.length && this.getAttribute('camera-animation') !== 'none' && !this.hasAttribute('camera-orbit');
  }

  private applyPose(p: CameraPose) {
    this.camera.position.set(...p.position);
    if (this.camera.fov !== p.fov) {
      this.camera.fov = p.fov;
      this.camera.updateProjectionMatrix();
    }
    this.controls?.target.set(...p.target);
    this.controls?.update();
    setCameraRoll(this.camera, p.roll);
    this.postfx?.setFocus(p.focus);
  }

  // ------------------------------------------------------------------ loop

  private updateLoop() {
    const run = !!this.renderer && !!this.doc && this.visible && this.isConnected && !this.presentingAR;
    if (run === this.started) return;
    this.started = run;
    this.lastTs = 0;
    if (run) schedule(this);
    else unschedule(this);
    if (!run) this.player?.el.pause();
  }

  private onUserInteraction() {
    this.interacted = true;
    this.cameraFree = true;
    this.lastInteraction = performance.now();
    this.goal = null;
    this.promptEl.classList.remove('show');
  }

  /** Advances the timeline by dt and applies it (no rendering). */
  private advance(dt: number, forceApply = false) {
    const doc = this.doc;
    const engine = this.engine;
    if (!doc || !engine) return;
    if (this.playing) {
      const r = advancePlayback({ t: this.time, playing: true, scene: this.sceneId }, dt, doc.timeline, doc.scenes);
      this.time = r.t;
      this.playing = r.playing;
      if (r.sceneChanged) {
        // Handing over to the next scene blends from the last frame of this one.
        engine.beginSceneTransition(findScene(doc.scenes, r.scene), this.cameraAnimated() && !this.cameraFree && !this.presentingAR);
        this.setActiveScene(r.scene);
      }
      if (r.ended) this.dispatch('finished', { scene: this.activeScene });
    }
    // Follow the project's camera keys until the user takes over (also when scrubbing while paused).
    const follow = this.cameraAnimated() && !this.cameraFree;
    engine.applyTime(doc, this.time, { playing: this.playing, followCamera: follow && !this.presentingAR });
    if (forceApply) this.dirty = false;
  }

  /** The user is moving the camera (or it is still settling, or turning by itself). */
  get interactive(): boolean {
    return this.interacting || !!this.goal || performance.now() - this.lastInteraction < 1000 || !!this.controls?.autoRotate;
  }

  /** For the page-wide scheduler: how far past its frame interval this viewer is. */
  overdue(ts: number): number {
    if (!this.lastTs) return Infinity;
    // Frame budget: playback at the project frame rate, 60 fps while the camera moves.
    const cap = playerFpsCap({ playing: this.playing, interacting: this.interactive, fps: this.doc?.timeline.fps ?? 30 });
    return ts - this.lastTs - (1000 / cap - 2);
  }

  frame(ts: number): boolean {
    // Frames the scheduler skipped count into the next frame's time step.
    const dt = this.lastTs ? Math.min(0.1, (ts - this.lastTs) / 1000) : 0;
    this.lastTs = ts;
    const c = this.controls!;
    // Auto-rotate after the delay since the last interaction.
    const delay = parseDuration(this.getAttribute('auto-rotate-delay'), 3000);
    c.autoRotate = this.hasAttribute('auto-rotate') && performance.now() - Math.max(this.lastInteraction, this.loadedAt) > (this.interacted ? delay : 0);
    // Smoothly approach attribute camera goals.
    if (this.goal) {
      const decay = parseDuration(this.getAttribute('interpolation-decay'), 50);
      const k = 1 - Math.exp((-dt * 1000) / Math.max(1, decay));
      const g = this.goal.pose;
      const tgt = c.target.clone().lerp(new THREE.Vector3(...g.target), k);
      const cur = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(c.target));
      const end = new THREE.Spherical().setFromVector3(new THREE.Vector3(...g.position).sub(new THREE.Vector3(...g.target)));
      let dTheta = end.theta - cur.theta;
      if (dTheta > Math.PI) dTheta -= Math.PI * 2;
      if (dTheta < -Math.PI) dTheta += Math.PI * 2;
      const next = new THREE.Spherical(cur.radius + (end.radius - cur.radius) * k, cur.phi + (end.phi - cur.phi) * k, cur.theta + dTheta * k);
      const pos = new THREE.Vector3().setFromSpherical(next).add(tgt);
      this.applyPose({ position: [pos.x, pos.y, pos.z], target: [tgt.x, tgt.y, tgt.z], fov: this.camera.fov + (g.fov - this.camera.fov) * k });
      if (Math.abs(dTheta) < 1e-4 && Math.abs(end.phi - cur.phi) < 1e-4 && Math.abs(end.radius - cur.radius) < 1e-4) this.goal = null;
    }
    c.update();
    // Interaction prompt.
    const promptOn = this.hasAttribute('camera-controls') && this.getAttribute('interaction-prompt') !== 'none' && !this.interacted;
    const threshold = parseDuration(this.getAttribute('interaction-prompt-threshold'), 3000);
    this.promptEl.classList.toggle('show', promptOn && performance.now() - this.loadedAt > threshold);
    const pending = this.engine!.consumeFrame();
    this.syncSound();
    if (!this.playing && !this.dirty && !pending && !this.goal && !c.autoRotate) return false;
    this.dirty = false;
    this.advance(dt);
    this.postfx!.render(dt);
    this.updateHotspots();
    return true;
  }

  private renderFrame() {
    if (!this.doc || !this.engine) return;
    this.engine.applyTime(this.doc, this.time, { playing: false, followCamera: this.cameraAnimated() && !this.cameraFree });
    this.postfx?.render();
  }

  // ------------------------------------------------------------------ hotspots

  private syncHotspots() {
    const children = [...this.children].filter((c) => (c.getAttribute('slot') ?? '').startsWith('hotspot'));
    for (const [el, wrap] of this.hotspots) {
      if (!children.includes(el)) {
        wrap.remove();
        this.hotspots.delete(el);
      }
    }
    for (const el of children) {
      if (this.hotspots.has(el)) continue;
      const wrap = document.createElement('div');
      wrap.className = 'hotspot';
      const slot = document.createElement('slot');
      slot.name = el.getAttribute('slot')!;
      wrap.appendChild(slot);
      this.hotspotLayer.appendChild(wrap);
      this.hotspots.set(el, wrap);
    }
    this.dirty = true;
  }

  private updateHotspots() {
    if (!this.hotspots.size || !this.engine?.model) return;
    const w = this.clientWidth;
    const h = this.clientHeight;
    const camDir = new THREE.Vector3();
    for (const [el, wrap] of this.hotspots) {
      const p = parseVector(el.getAttribute('data-position'));
      if (!p) {
        wrap.setAttribute('data-hidden', '');
        continue;
      }
      const world = this.modelToWorld(new THREE.Vector3(...p));
      let facing = true;
      const n = parseVector(el.getAttribute('data-normal'));
      if (n) {
        const nw = new THREE.Vector3(...n).transformDirection(this.engine.model.matrixWorld);
        camDir.copy(this.camera.position).sub(world).normalize();
        facing = nw.dot(camDir) > 0;
      }
      const ndc = world.clone().project(this.camera);
      const onScreen = ndc.z < 1 && Math.abs(ndc.x) <= 1.1 && Math.abs(ndc.y) <= 1.1;
      wrap.style.transform = `translate(${((ndc.x + 1) / 2) * w}px, ${((1 - ndc.y) / 2) * h}px)`;
      if (facing && onScreen) {
        wrap.removeAttribute('data-hidden');
        el.setAttribute('data-visible', '');
      } else {
        wrap.setAttribute('data-hidden', '');
        el.removeAttribute('data-visible');
      }
    }
  }

  // ------------------------------------------------------------------ misc

  private async updateAR() {
    const wanted = this.hasAttribute('ar') && !!this.doc;
    let ok = false;
    if (wanted) {
      const modes = (this.getAttribute('ar-modes') ?? 'webxr quick-look').split(/\s+/);
      ok = (modes.includes('webxr') && (await webxrSupported())) || (modes.includes('quick-look') && quickLookSupported());
    }
    this.canAR = ok;
    this.arButton.classList.toggle('show', ok);
  }

  private updateAria() {
    this.setAttribute('role', 'img');
    this.setAttribute('aria-label', this.getAttribute('alt') ?? 'Interactive 3D model with animated surfaces');
  }

  private updatePoster() {
    const p = this.getAttribute('poster');
    this.posterEl.style.backgroundImage = p ? `url("${new URL(p, document.baseURI).href}")` : '';
  }

  private dispatch(type: string, detail: Detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

// Draco/Basis decoders are served next to this script (decoders/draco, decoders/basis).
if (SCRIPT_BASE) setDecoderBase(`${SCRIPT_BASE}decoders/`);

if (!customElements.get('facecast-viewer')) customElements.define('facecast-viewer', FacecastViewerElement);

declare global {
  interface HTMLElementTagNameMap {
    'facecast-viewer': FacecastViewerElement;
  }
}
