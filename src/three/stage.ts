import * as THREE from 'three';
import { createStudioScene, disposeScene } from './studioEnv';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { HorizontalBlurShader } from 'three/examples/jsm/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/examples/jsm/shaders/VerticalBlurShader.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import type { FloorSettings, SceneSettings, StageLight, Vec3 } from '../types';
import { SHADOW_OPACITY } from '../core/stage';

/** How far above the floor an object still darkens it with a contact shadow (models have radius 1). */
const CONTACT_HEIGHT = 0.35;
const CONTACT_SIZE = 256;

/**
 * Cyclorama: a floor from z = +depth to 0, a quarter circle of radius r up to a wall at z = −r,
 * and the wall up to `height`. Width along x. Normals face the model.
 */
function cycloramaGeometry(width: number, depth: number, r: number, height: number): THREE.BufferGeometry {
  const profile: [number, number][] = [];
  for (let i = 0; i <= 8; i++) profile.push([0, depth - (depth * i) / 8]);
  for (let i = 1; i <= 16; i++) {
    const a = (i / 16) * (Math.PI / 2);
    profile.push([r - r * Math.cos(a), -r * Math.sin(a)]);
  }
  for (let i = 1; i <= 8; i++) profile.push([r + ((height - r) * i) / 8, -r]);
  const pos: number[] = [];
  const index: number[] = [];
  const cols = 24;
  for (const [y, z] of profile) for (let c = 0; c <= cols; c++) pos.push(-width / 2 + (width * c) / cols, y, z);
  for (let r0 = 0; r0 < profile.length - 1; r0++)
    for (let c = 0; c < cols; c++) {
      const a = r0 * (cols + 1) + c;
      const b = a + cols + 1;
      index.push(a, a + 1, b, a + 1, b + 1, b);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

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
  ground: THREE.Mesh<THREE.BufferGeometry, THREE.ShadowMaterial>;
  /** Multiplies the floor's shadow darkness (the viewer element's shadow-intensity). */
  shadowScale = 1;
  private floorKey = '';
  private floor: FloorSettings = { type: 'shadow' };
  private plane = new THREE.PlaneGeometry(30, 30).rotateX(-Math.PI / 2);
  private cyc: THREE.BufferGeometry | null = null;
  private floorUniforms = {
    floorMode: { value: 0 },
    floorColor: { value: new THREE.Color() },
    fadeCenter: { value: new THREE.Vector2() },
    fadeRange: { value: new THREE.Vector2(6, 14) },
    contactMap: { value: null as THREE.Texture | null },
    contactBox: { value: new THREE.Vector4(0, 0, 5, 5) },
    contactStrength: { value: 0 },
  };
  private contact: { cam: THREE.OrthographicCamera; a: THREE.WebGLRenderTarget; b: THREE.WebGLRenderTarget; depth: THREE.MeshDepthMaterial; h: FullScreenQuad; v: FullScreenQuad } | null = null;
  private contactDirty = true;
  private center = new THREE.Vector3();
  /** Key light direction from the scene centre (scene.key.direction). */
  private keyDir: Vec3 = [1.5, 6, 2.5];
  /** Extra lights by name, rebuilt when a light's name or type changes. */
  private lights = new Map<string, { type: StageLight['type']; light: THREE.Light & { target?: THREE.Object3D } }>();
  private static areaReady = false;
  private radius = 1;
  envTexture: THREE.Texture | null = null;
  /**
   * Solid/gradient background as a full-screen quad drawn first, rather than scene.background:
   * scene.background is never tone mapped when rendering straight to the canvas, so the quad
   * keeps the interaction fast path (no post-processing) identical to the full pipeline.
   * It steps aside whenever scene.background is set (skybox) or backdropEnabled is false (AR).
   */
  backdrop: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  backdropEnabled = true;
  private wantBackdrop = false;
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
    this.backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: { top: { value: new THREE.Vector3() }, bottom: { value: new THREE.Vector3() } },
        // Colours are sRGB-encoded and mixed in sRGB space (as a 2D canvas gradient would be).
        vertexShader: 'varying float vY; void main() { vY = uv.y; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `uniform vec3 top; uniform vec3 bottom; varying float vY;
void main() {
  vec3 c = mix(bottom, top, vY);
  gl_FragColor = vec4(mix(pow(c * 0.9478672986 + 0.0521327014, vec3(2.4)), c * 0.0773993808, vec3(lessThanEqual(c, vec3(0.04045)))), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.backdrop.name = 'facecast-backdrop';
    this.backdrop.frustumCulled = false;
    this.backdrop.renderOrder = -1e9;
    this.backdrop.visible = false;
    this.group.add(this.backdrop);
    const prevHook = scene.onBeforeRender;
    scene.onBeforeRender = (...args) => {
      this.backdrop.visible = this.wantBackdrop && this.backdropEnabled && !scene.background;
      if (renderer.shadowMap.needsUpdate) this.contactDirty = true;
      prevHook.apply(scene, args);
    };
    this.key = new THREE.DirectionalLight(0xffffff, 1.0);
    this.key.position.set(1.5, 6, 2.5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = this.softness;
    this.key.shadow.blurSamples = 20;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.02;
    const cam = this.key.shadow.camera;
    cam.left = cam.bottom = -2.5;
    cam.right = cam.top = 2.5;
    cam.near = 0.5;
    cam.far = 15;
    this.fill = new THREE.HemisphereLight(0xffffff, 0x404050, 0.25);
    this.ground = new THREE.Mesh(this.plane, this.floorMaterial());
    this.ground.receiveShadow = true;
    this.ground.frustumCulled = false;
    this.ground.renderOrder = -1;
    // Nested render (as three's Reflector does): the contact shadow is redrawn only when the shadow is.
    this.ground.onBeforeRender = (r, _s, cam) => {
      if (this.contactDirty && this.floorUniforms.contactStrength.value > 0) this.renderContact(r, cam);
    };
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

  /**
   * The ground: three's shadow catcher, extended to paint a floor colour (faded towards the
   * horizon) and to add the contact shadow. Unlit, and converted like the backdrop, so a floor
   * in the background's colour meets it without an edge.
   */
  private floorMaterial(): THREE.ShadowMaterial {
    const m = new THREE.ShadowMaterial({ opacity: SHADOW_OPACITY });
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.floorUniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vFloorWorld;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvFloorWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vFloorWorld;
uniform float floorMode; uniform vec3 floorColor; uniform vec2 fadeCenter; uniform vec2 fadeRange;
uniform sampler2D contactMap; uniform vec4 contactBox; uniform float contactStrength;`,
        )
        .replace(
          'gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );',
          `float shade = opacity * ( 1.0 - getShadowMask() );
vec2 cuv = ( vFloorWorld.xz - contactBox.xy ) / contactBox.zw + 0.5;
if ( contactStrength > 0.0 && vFloorWorld.y < 0.01 && all( greaterThan( cuv, vec2( 0.0 ) ) ) && all( lessThan( cuv, vec2( 1.0 ) ) ) )
  shade = 1.0 - ( 1.0 - shade ) * ( 1.0 - contactStrength * texture2D( contactMap, cuv ).a );
if ( floorMode < 0.5 ) gl_FragColor = vec4( color, shade );
else {
  vec2 d = vFloorWorld.xz - fadeCenter;
  // The cyclorama fades only at its sides and front; the infinite floor all round.
  float dist = floorMode < 1.5 ? length( d ) : max( abs( d.x ), d.y );
  gl_FragColor = vec4( floorColor * ( 1.0 - shade ), 1.0 - smoothstep( fadeRange.x, fadeRange.y, dist ) );
}`,
        );
    };
    m.customProgramCacheKey = () => 'facecast-floor';
    return m;
  }

  /** Renders the objects' depth seen from below the floor into a small blurred map. */
  private renderContact(renderer: THREE.WebGLRenderer, viewCam: THREE.Camera) {
    this.contactDirty = false;
    if (!this.contact) {
      const opts = { type: THREE.HalfFloatType } as const;
      const depth = new THREE.MeshDepthMaterial({ depthTest: true, depthWrite: true });
      // Darkness falls off with height above the floor.
      depth.onBeforeCompile = (sh) => {
        sh.fragmentShader = sh.fragmentShader.replace(/gl_FragColor = vec4\( vec3\( 1\.0 - fragCoordZ \), opacity \);/, 'gl_FragColor = vec4( vec3( 0.0 ), 1.0 - fragCoordZ );');
      };
      const h = new FullScreenQuad(new THREE.ShaderMaterial(HorizontalBlurShader));
      const v = new FullScreenQuad(new THREE.ShaderMaterial(VerticalBlurShader));
      this.contact = {
        cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, CONTACT_HEIGHT),
        a: new THREE.WebGLRenderTarget(CONTACT_SIZE, CONTACT_SIZE, opts),
        b: new THREE.WebGLRenderTarget(CONTACT_SIZE, CONTACT_SIZE, opts),
        depth,
        h,
        v,
      };
      this.floorUniforms.contactMap.value = this.contact.a.texture;
    }
    const { cam, a, b, depth, h, v } = this.contact;
    const half = this.floorUniforms.contactBox.value.z / 2;
    cam.left = cam.bottom = -half;
    cam.right = cam.top = half;
    cam.updateProjectionMatrix();
    // Looking up from the floor, screen right = +x and screen up = +z, so map uv = world xz.
    cam.position.set(this.center.x, -1e-3, this.center.z);
    cam.up.set(0, 0, 1);
    cam.lookAt(this.center.x, 1, this.center.z);
    cam.updateMatrixWorld();
    const prev = {
      target: renderer.getRenderTarget(),
      background: this.scene.background,
      override: this.scene.overrideMaterial,
      alpha: renderer.getClearAlpha(),
      color: renderer.getClearColor(new THREE.Color()),
      autoClear: renderer.autoClear,
    };
    this.group.visible = false;
    this.scene.background = null;
    this.scene.overrideMaterial = depth;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    try {
      renderer.setRenderTarget(a);
      renderer.render(this.scene, cam);
      const blur = (amount: number) => {
        (h.material as THREE.ShaderMaterial).uniforms.tDiffuse.value = a.texture;
        (h.material as THREE.ShaderMaterial).uniforms.h.value = amount / CONTACT_SIZE;
        renderer.setRenderTarget(b);
        h.render(renderer);
        (v.material as THREE.ShaderMaterial).uniforms.tDiffuse.value = b.texture;
        (v.material as THREE.ShaderMaterial).uniforms.v.value = amount / CONTACT_SIZE;
        renderer.setRenderTarget(a);
        v.render(renderer);
      };
      // About ±0.15 units of spread around each touching point, then smoothed.
      blur(3.5);
      blur(1.2);
    } finally {
      this.group.visible = true;
      this.scene.background = prev.background;
      this.scene.overrideMaterial = prev.override;
      renderer.autoClear = prev.autoClear;
      renderer.setClearColor(prev.color, prev.alpha);
      renderer.setRenderTarget(prev.target);
      const vp = (viewCam as THREE.PerspectiveCamera & { viewport?: THREE.Vector4 }).viewport;
      if (vp) renderer.state.viewport(vp);
    }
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
    // Same direction, far enough out for the scene (the default [1.5, 6, 2.5] keeps its old place).
    const [dx, dy, dz] = this.keyDir;
    const k = Math.max(1, r / 1.35) * (Math.hypot(1.5, 6, 2.5) / (Math.hypot(dx, dy, dz) || 1));
    this.key.position.set(center.x + dx * k, Math.max(0.5, dy * k), center.z + dz * k);
    this.key.target.position.set(center.x, 0, center.z);
    this.key.target.updateMatrixWorld();
    this.center.copy(center);
    this.radius = r / 1.35;
    this.placeFloor();
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Sizes and places the floor around the objects; the contact map covers them with a margin. */
  private placeFloor() {
    const k = Math.max(1, this.radius);
    const u = this.floorUniforms;
    u.fadeCenter.value.set(this.center.x, this.center.z);
    u.contactBox.value.set(this.center.x, this.center.z, 2 * k * 1.4, 2 * k * 1.4);
    if (this.floor.type === 'cyclorama') {
      // The sweep starts a radius behind the centre; the wall stands 2.5 radii behind it.
      u.fadeRange.value.set(11 * k, 18 * k);
    } else u.fadeRange.value.set(5 * k, 14 * k);
    this.ground.position.set(this.center.x, 0, this.center.z);
    this.ground.scale.setScalar(k);
    this.contactDirty = true;
  }

  /** Shadow blur radius in texels of a 1024² map; smaller maps scale it so the softness stays the same. */
  private softness = 10;

  setShadowSoftness(radius: number) {
    this.softness = radius;
    this.applyShadowBlur();
    this.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * Shadow map resolution. Below 1024 the blur radius and sample count shrink with it, so the
   * (very soft) ground shadow looks the same while each redraw — every frame something moves —
   * costs a fraction: 512² with half the samples is about an eighth of the blur work.
   */
  setShadowMapSize(size: number) {
    if (this.key.shadow.mapSize.x === size) return;
    this.key.shadow.mapSize.set(size, size);
    this.key.shadow.map?.dispose();
    this.key.shadow.map = null;
    this.applyShadowBlur();
    this.renderer.shadowMap.needsUpdate = true;
  }

  private applyShadowBlur() {
    const scale = Math.min(1, this.key.shadow.mapSize.x / 1024);
    this.key.shadow.radius = this.softness * scale;
    this.key.shadow.blurSamples = Math.max(6, Math.round(20 * scale));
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
    this.key.intensity = (s.key?.intensity ?? 1) * s.envIntensity;
    this.key.color.set(s.key?.color ?? '#ffffff');
    const dir = s.key?.direction ?? [1.5, 6, 2.5];
    if (dir.join() !== this.keyDir.join()) {
      this.keyDir = [...dir];
      this.setBounds(this.center.clone(), this.radius);
    }
    this.applyLights(s.lights ?? []);
    this.key.castShadow = s.shadow;
    this.applyFloor(s);
    this.renderer.toneMappingExposure = s.exposure;
    const key = `${s.background}|${s.color}|${s.color2}`;
    if (key === this.bgKey) return;
    this.bgKey = key;
    this.scene.background = null;
    this.wantBackdrop = s.background !== 'transparent';
    if (!this.wantBackdrop) this.renderer.setClearColor(0x000000, 0);
    const srgb = (hex: string) => {
      const c = new THREE.Color(hex).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
      return new THREE.Vector3(c.r, c.g, c.b);
    };
    const u = this.backdrop.material.uniforms;
    u.top.value = srgb(s.color);
    u.bottom.value = srgb(s.background === 'solid' ? s.color : s.color2);
  }

  /**
   * Where a ray meets a coloured floor (infinite or cyclorama): the point and how much of the
   * floor shows there (1 = solid floor, 0 = faded into the background). Null for a shadow-only
   * floor or a miss.
   */
  floorHit(ray: THREE.Raycaster): { point: THREE.Vector3; alpha: number; wall: boolean } | null {
    if (this.floor.type === 'shadow' || !this.ground.visible) return null;
    const hits: THREE.Intersection[] = [];
    this.ground.updateMatrixWorld();
    THREE.Mesh.prototype.raycast.call(this.ground, ray, hits);
    const h = hits.sort((a, b) => a.distance - b.distance)[0];
    if (!h) return null;
    const u = this.floorUniforms;
    const dx = h.point.x - u.fadeCenter.value.x;
    const dz = h.point.z - u.fadeCenter.value.y;
    const dist = this.floor.type === 'infinite' ? Math.hypot(dx, dz) : Math.max(Math.abs(dx), dz);
    const [a, b] = [u.fadeRange.value.x, u.fadeRange.value.y];
    const s = Math.min(1, Math.max(0, (dist - a) / (b - a)));
    return { point: h.point, alpha: 1 - s * s * (3 - 2 * s), wall: h.point.y > 0.05 };
  }

  private applyLights(list: StageLight[]) {
    const seen = new Set<string>();
    for (const l of list) {
      seen.add(l.name);
      let e = this.lights.get(l.name);
      if (e && e.type !== l.type) {
        this.group.remove(e.light, ...(e.light.target ? [e.light.target] : []));
        e.light.dispose();
        e = undefined;
      }
      if (!e) {
        let light: THREE.Light & { target?: THREE.Object3D };
        if (l.type === 'spot') light = new THREE.SpotLight(0xffffff, 1, 0, 0.5, 0.35, 0);
        else if (l.type === 'point') light = new THREE.PointLight(0xffffff, 1, 0, 0);
        else if (l.type === 'directional') light = new THREE.DirectionalLight();
        else {
          if (!Stage.areaReady) {
            RectAreaLightUniformsLib.init();
            Stage.areaReady = true;
          }
          light = new THREE.RectAreaLight();
        }
        light.name = `facecast-light-${l.name}`;
        this.group.add(light);
        if (light.target) this.group.add(light.target);
        e = { type: l.type, light };
        this.lights.set(l.name, e);
      }
      const light = e.light;
      light.color.set(l.color);
      light.position.set(...l.position);
      const target = l.target ?? [this.center.x, 0.5, this.center.z];
      if (l.type === 'spot') {
        const spot = light as THREE.SpotLight;
        spot.angle = THREE.MathUtils.degToRad(Math.min(89, Math.max(1, l.angle ?? 30)) / 2);
        // Spot intensity is per steradian: scaled so 1 lights about like the key does.
        spot.intensity = l.intensity * Math.PI;
      } else if (l.type === 'point') light.intensity = l.intensity * Math.PI;
      else if (l.type === 'area') {
        const a = light as THREE.RectAreaLight;
        [a.width, a.height] = l.size ?? [1, 1];
        // Luminance: a 1 × 1 panel at 1 lights about like the key; bigger panels are brighter.
        a.intensity = l.intensity * 4;
        a.lookAt(...target);
      } else light.intensity = l.intensity;
      if (light.target) {
        light.target.position.set(...target);
        light.target.updateMatrixWorld();
      }
    }
    for (const [name, e] of this.lights)
      if (!seen.has(name)) {
        this.group.remove(e.light, ...(e.light.target ? [e.light.target] : []));
        e.light.dispose();
        this.lights.delete(name);
      }
  }

  private applyFloor(s: SceneSettings) {
    const f = s.floor ?? { type: 'shadow' as const };
    const u = this.floorUniforms;
    const m = this.ground.material;
    m.opacity = Math.min(1, (s.shadow ? (f.shadow ?? SHADOW_OPACITY) : 0) * this.shadowScale);
    u.contactStrength.value = Math.min(1, (f.contact ?? 0) * this.shadowScale);
    u.floorMode.value = f.type === 'infinite' ? 1 : f.type === 'cyclorama' ? 2 : 0;
    u.floorColor.value.set(f.color ?? (s.background === 'gradient' ? s.color2 : s.color));
    this.ground.visible = f.type !== 'shadow' || m.opacity > 0 || u.contactStrength.value > 0;
    const key = `${f.type}`;
    if (key === this.floorKey) return;
    this.floorKey = key;
    this.floor = f;
    if (f.type === 'cyclorama') this.cyc ??= cycloramaGeometry(40, 20, 1.5, 20).translate(0, 0, -1);
    this.ground.geometry = f.type === 'cyclorama' ? this.cyc! : this.plane;
    this.placeFloor();
  }

  dispose() {
    this.scene.remove(this.group);
    this.studioTexture?.dispose();
    this.hdriTexture?.dispose();
    this.backdrop.geometry.dispose();
    this.backdrop.material.dispose();
    this.plane.dispose();
    this.cyc?.dispose();
    this.ground.material.dispose();
    if (this.contact) {
      this.contact.a.dispose();
      this.contact.b.dispose();
      this.contact.depth.dispose();
      this.contact.h.dispose();
      this.contact.v.dispose();
    }
  }
}
