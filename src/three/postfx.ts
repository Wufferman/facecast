import * as THREE from 'three';
import { BloomEffect, EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import type { SceneSettings } from '../types';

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
  tone: ToneMappingEffect;
  bloomPass: EffectPass;
  tonePass: EffectPass;
  private bloomWanted = true;
  private bloomActive = true;

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    renderer.toneMapping = THREE.NoToneMapping;
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 4 });
    this.renderPass = new RenderPass(scene, camera);
    this.bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 0.9, luminanceSmoothing: 0.2, intensity: 1, radius: 0.6 });
    this.tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    this.bloomPass = new EffectPass(camera, this.bloom);
    this.tonePass = new EffectPass(camera, this.tone);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.tonePass);
  }

  apply(s: SceneSettings) {
    this.bloom.intensity = s.bloom.strength;
    this.bloom.luminanceMaterial.threshold = s.bloom.threshold;
    (this.bloom.mipmapBlurPass as unknown as { radius: number }).radius = s.bloom.radius;
    this.bloomWanted = s.bloom.enabled;
    this.bloomPass.enabled = this.bloomWanted && this.bloomActive;
    // ToneMappingEffect reads exposure from the renderer.
    this.renderer.toneMappingExposure = s.exposure;
  }

  /** Skips the bloom passes when nothing that could glow is visible. */
  setBloomActive(active: boolean) {
    if (active === this.bloomActive) return;
    this.bloomActive = active;
    this.bloomPass.enabled = this.bloomWanted && active;
  }

  /** Preview vs. export quality: MSAA samples and bloom resolution. */
  setQuality(msaa: number, bloomScale: number) {
    if (this.composer.multisampling !== msaa) this.composer.multisampling = msaa;
    const res = (this.bloom as unknown as { resolution?: { scale: number } }).resolution;
    if (res && res.scale !== bloomScale) res.scale = bloomScale;
  }

  setCamera(camera: THREE.Camera) {
    this.composer.setMainCamera(camera);
  }

  setSize(w: number, h: number) {
    this.composer.setSize(w, h, false);
  }

  render(delta = 0) {
    this.composer.render(delta);
  }

  dispose() {
    this.composer.dispose();
  }
}
