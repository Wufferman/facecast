import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { SceneSettings } from '../types';

/**
 * Studio stage: procedural room environment (image-based lighting), a soft key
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

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene) {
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
    this.buildEnvironment();
  }

  buildEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.envTexture = pmrem.fromScene(room, 0.035).texture;
    room.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    pmrem.dispose();
    this.scene.environment = this.envTexture;
  }

  apply(s: SceneSettings) {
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
    this.envTexture?.dispose();
    this.bgTexture?.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
  }
}
