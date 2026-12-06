import * as THREE from 'three';
import { BloomEffect, DepthOfFieldEffect, EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import type { SceneSettings } from '../types';

/** The project's tone mapping: 'none' (linear) keeps colours as given. */
export const TONE_MODE: Record<NonNullable<SceneSettings['toneMapping']>, ToneMappingMode> = {
  aces: ToneMappingMode.ACES_FILMIC,
  agx: ToneMappingMode.AGX,
  neutral: ToneMappingMode.NEUTRAL,
  none: ToneMappingMode.LINEAR,
};

const THREE_TONE: Partial<Record<ToneMappingMode, THREE.ToneMapping>> = {
  [ToneMappingMode.LINEAR]: THREE.LinearToneMapping,
  [ToneMappingMode.REINHARD]: THREE.ReinhardToneMapping,
  [ToneMappingMode.CINEON]: THREE.CineonToneMapping,
  [ToneMappingMode.ACES_FILMIC]: THREE.ACESFilmicToneMapping,
  [ToneMappingMode.AGX]: THREE.AgXToneMapping,
  [ToneMappingMode.NEUTRAL]: THREE.NeutralToneMapping,
};

/**
 * HDR pipeline: the scene renders to a half-float buffer without tone mapping,
 * bloom picks up only values above the luminance threshold (emissive surfaces
 * pushed above 1.0), then ACES tone mapping maps the result to the display.
 * That is what makes the bloom "selective" without per-object layers.
 */
export class PostFX {
  composer: EffectComposer;
  renderPass: RenderPass;
  bloom: BloomEffect;
  /**
   * Two alternative final passes, so each frame does a single full-screen effect pass:
   * bloom + tone mapping merged (postprocessing combines effects into one shader), or
   * tone mapping alone when bloom is off or nothing glowing is visible.
   */
  glowPass: EffectPass;
  plainPass: EffectPass;
  /** Depth of field, its own pass before the final one; off (and free) unless the scene asks. */
  dof: DepthOfFieldEffect;
  dofPass: EffectPass;
  /** What the hosts' orbit controls look at: in focus unless a shot names a focus point. */
  orbitTarget: THREE.Vector3 | null = null;
  private focusPoint = new THREE.Vector3();
  private shotFocus = false;
  private tones: ToneMappingEffect[];
  private bloomWanted = true;
  private bloomActive = true;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.Camera) {
    renderer.toneMapping = THREE.NoToneMapping;
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 4 });
    this.renderPass = new RenderPass(scene, camera);
    this.bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 0.9, luminanceSmoothing: 0.2, intensity: 1, radius: 0.6 });
    this.tones = [new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }), new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC })];
    this.glowPass = new EffectPass(camera, this.bloom, this.tones[0]);
    this.plainPass = new EffectPass(camera, this.tones[1]);
    this.dof = new DepthOfFieldEffect(camera, { focusDistance: 3, focusRange: 0.4, bokehScale: 3, resolutionScale: 0.5 });
    this.dof.target = this.focusPoint;
    this.dofPass = new EffectPass(camera, this.dof);
    this.dofPass.enabled = false;
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.dofPass);
    this.composer.addPass(this.glowPass);
    this.composer.addPass(this.plainPass);
    this.updatePasses();
  }

  private updatePasses() {
    const glow = this.bloomWanted && this.bloomActive;
    this.glowPass.enabled = glow;
    this.plainPass.enabled = !glow;
    // Only the active final pass may draw to the screen (the composer marks just the last one).
    this.glowPass.renderToScreen = glow;
    this.plainPass.renderToScreen = !glow;
  }

  apply(s: SceneSettings) {
    this.bloom.intensity = s.bloom.strength;
    this.bloom.luminanceMaterial.threshold = s.bloom.threshold;
    (this.bloom.mipmapBlurPass as unknown as { radius: number }).radius = s.bloom.radius;
    this.bloomWanted = s.bloom.enabled;
    this.dofPass.enabled = !!s.dof?.enabled && s.dof.strength > 0;
    if (s.dof) {
      this.dof.bokehScale = s.dof.strength;
      this.dof.cocMaterial.focusRange = s.dof.range;
    }
    this.updatePasses();
    // ToneMappingEffect reads exposure from the renderer.
    this.renderer.toneMappingExposure = s.exposure;
    this.setToneMode(TONE_MODE[s.toneMapping ?? 'aces']);
  }

  /** The keyframed stage values only (exposure, bloom strength), leaving the rest as applied. */
  applyLive(s: SceneSettings) {
    this.bloom.intensity = s.bloom.strength;
    this.renderer.toneMappingExposure = s.exposure;
  }

  /** The shot's focus point (null: the orbit target). */
  setFocus(p: readonly [number, number, number] | null | undefined) {
    this.shotFocus = !!p;
    if (p) this.focusPoint.set(p[0], p[1], p[2]);
  }

  setToneMode(mode: ToneMappingMode) {
    for (const t of this.tones) if (t.mode !== mode) t.mode = mode;
  }

  /** Skips the bloom passes when nothing that could glow is visible. */
  setBloomActive(active: boolean) {
    if (active === this.bloomActive) return;
    this.bloomActive = active;
    this.updatePasses();
  }

  /** Preview vs. export quality: MSAA samples and bloom resolution. */
  setQuality(msaa: number, bloomScale: number) {
    if (this.composer.multisampling !== msaa) this.composer.multisampling = msaa;
    const res = (this.bloom as unknown as { resolution?: { scale: number } }).resolution;
    if (res && res.scale !== bloomScale) res.scale = bloomScale;
  }

  setCamera(camera: THREE.Camera) {
    this.camera = camera;
    this.composer.setMainCamera(camera);
    this.dof.mainCamera = camera;
  }

  setSize(w: number, h: number) {
    this.composer.setSize(w, h, false);
  }

  /** Drawn over the finished frame (screen Surfaces: captions, titles). */
  overlay: { draw(r: THREE.WebGLRenderer): void } | null = null;

  render(delta = 0) {
    if (this.dofPass.enabled && !this.shotFocus && this.orbitTarget) this.focusPoint.copy(this.orbitTarget);
    this.composer.render(delta);
    this.overlay?.draw(this.renderer);
  }

  /**
   * Interaction fast path: renders the scene straight to the canvas with the renderer's own
   * tone mapping, skipping the HDR buffer, MSAA resolve and effect passes (about 3x cheaper).
   * Used by the editor's Edit view.
   */
  renderDirect() {
    const r = this.renderer;
    const prev = r.toneMapping;
    r.toneMapping = THREE_TONE[this.tones[1].mode] ?? THREE.ACESFilmicToneMapping;
    r.setRenderTarget(null);
    // The composer turns the renderer's autoClear off, so clear colour and depth by hand.
    r.clear(true, true, true);
    r.render(this.scene, this.camera);
    r.toneMapping = prev;
    this.overlay?.draw(r);
  }

  dispose() {
    this.composer.dispose();
  }
}
