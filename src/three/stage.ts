import * as THREE from 'three';
import { createStudioScene, disposeScene } from './studioEnv';
import type { SceneSettings } from '../types';

/**
 * Studio stage: procedural softbox environment (image-based lighting), a soft key
 * light that casts the ground shadow, a shadow-catcher ground plane and the
 * background. Everything is deterministic so offline renders match the preview.
 * The model is normalised to radius 1 and sits on y = 0.
 */
export class Stage {
  group = new THREE.Group();
  key: THREE.DirectionalLight;
  fill: THREE.HemisphereLight;
  ground: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial>;
  envTexture: THREE.Texture | null = null;
  private bgTexture: THREE.CanvasTexture | null = null;
  private bgKey = '';
  private studioTexture: THREE.Texture | null = null;
  private hdriKey: string | null = null;
  private hdriTexture: THREE.Texture | null = null;
  /** Resolves when a pending custom environment has loaded. */
  ready: Promise<void> = Promise.resolve();

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private resolveAsset: (id: string) => { url: string; name?: string } | undefined = () => undefined,
  ) {
    this.group.name = 'facecast-stage';
    this.key = new THREE.DirectionalLight(0xffffff, 1.0);
    this.key.position.set(1.5, 6, 2.5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = 10;
    this.key.shadow.blurSamples = 20;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.02;
    const cam = this.key.shadow.camera;
    cam.left = cam.bottom = -2.5;
    cam.right = cam.top = 2.5;
    cam.near = 0.5;
    cam.far = 15;
    this.fill = new THREE.HemisphereLight(0xffffff, 0x404050, 0.25);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.ShadowMaterial({ opacity: 0.32 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.name = 'facecast-ground';
    this.ground.raycast = () => undefined;
    this.group.add(this.key, this.key.target, this.fill, this.ground);
    scene.add(this.group);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.VSMShadowMap;
    // The shadow only changes when the model moves; the engine requests updates.
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    this.buildEnvironment();
  }

  buildEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const studio = createStudioScene();
    this.studioTexture = pmrem.fromScene(studio, 0.02).texture;
    disposeScene(studio);
    pmrem.dispose();
    this.envTexture = this.studioTexture;
    this.scene.environment = this.envTexture;
  }

  /** Keeps the key light and its shadow covering the whole scene (several objects can spread out). */
  setBounds(center: THREE.Vector3, radius: number) {
    const r = Math.max(1, radius) * 1.35;
    const cam = this.key.shadow.camera;
    cam.left = cam.bottom = -r;
    cam.right = cam.top = r;
    cam.near = 0.5;
    cam.far = 6 + r * 6;
    cam.updateProjectionMatrix();
    this.key.position.set(center.x + 1.5 * (r / 1.35), 6 * Math.max(1, r / 1.35), center.z + 2.5 * (r / 1.35));
    this.key.target.position.set(center.x, 0, center.z);
    this.key.target.updateMatrixWorld();
    this.renderer.shadowMap.needsUpdate = true;
  }

  setShadowMapSize(size: number) {
    if (this.key.shadow.mapSize.x === size) return;
    this.key.shadow.mapSize.set(size, size);
    this.key.shadow.map?.dispose();
    this.key.shadow.map = null;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Called when an asynchronously loaded environment is ready. */
  onChange: () => void = () => undefined;

  /** Switches between the built-in studio and a custom equirectangular HDR/EXR. */
  setHdri(assetId: string | null) {
    if (assetId === this.hdriKey) return;
    this.hdriKey = assetId;
    const asset = assetId ? this.resolveAsset(assetId) : undefined;
    if (!asset) {
      this.hdriTexture?.dispose();
      this.hdriTexture = null;
      this.envTexture = this.studioTexture;
      this.scene.environment = this.envTexture;
      this.ready = Promise.resolve();
      return;
    }
    const isExr = /\.exr$/i.test(asset.name ?? '') || asset.url.startsWith('data:image/x-exr');
    this.ready = (async () => {
      const loader = isExr
        ? new (await import('three/examples/jsm/loaders/EXRLoader.js')).EXRLoader()
        : new (await import('three/examples/jsm/loaders/HDRLoader.js')).HDRLoader();
      const tex = await loader.loadAsync(asset.url);
      if (this.hdriKey !== assetId) {
        tex.dispose();
        return;
      }
      tex.mapping = THREE.EquirectangularReflectionMapping;
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const env = pmrem.fromEquirectangular(tex).texture;
      pmrem.dispose();
      tex.dispose();
      this.hdriTexture?.dispose();
      this.hdriTexture = env;
      this.envTexture = env;
      this.scene.environment = env;
      this.onChange();
    })().catch((e) => {
      console.warn('Could not load HDRI', e);
      this.envTexture = this.studioTexture;
      this.scene.environment = this.envTexture;
    });
  }

  apply(s: SceneSettings) {
    this.setHdri(s.hdri ?? null);
    this.scene.environmentIntensity = s.envIntensity;
    this.key.intensity = 1.0 * s.envIntensity;
    this.ground.visible = s.shadow;
    this.key.castShadow = s.shadow;
    this.renderer.toneMappingExposure = s.exposure;
    const key = `${s.background}|${s.color}|${s.color2}`;
    if (key === this.bgKey) return;
    this.bgKey = key;
    this.bgTexture?.dispose();
    this.bgTexture = null;
    if (s.background === 'transparent') {
      this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
    } else if (s.background === 'solid') {
      this.scene.background = new THREE.Color(s.color);
    } else {
      const c = document.createElement('canvas');
      c.width = 4;
      c.height = 512;
      const ctx = c.getContext('2d')!;
      const g = ctx.createLinearGradient(0, 0, 0, 512);
      g.addColorStop(0, s.color);
      g.addColorStop(1, s.color2);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 4, 512);
      this.bgTexture = new THREE.CanvasTexture(c);
      this.bgTexture.colorSpace = THREE.SRGBColorSpace;
      this.scene.background = this.bgTexture;
    }
  }

  dispose() {
    this.scene.remove(this.group);
    this.studioTexture?.dispose();
    this.hdriTexture?.dispose();
    this.bgTexture?.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
  }
}
