import * as THREE from 'three';

/**
 * A procedural photo-studio environment: a dim graduated cyclorama with three
 * softboxes (key, fill, rim) and a top strip. Rendered once into a PMREM cube
 * for image-based lighting and reflections. Softbox brightness is moderate so
 * glossy screens pick up a soft highlight instead of a blown-out hotspot.
 */
export function createStudioScene(): THREE.Scene {
  const scene = new THREE.Scene();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(20, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {},
      vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec3 vDir;
        void main() {
          float y = vDir.y;
          vec3 floorC = vec3(0.05, 0.05, 0.06);
          vec3 wall = vec3(0.42, 0.43, 0.47);
          vec3 top = vec3(0.75, 0.76, 0.8);
          vec3 c = y < 0.0 ? mix(wall * 0.6, floorC, smoothstep(0.0, -0.4, y)) : mix(wall, top, smoothstep(0.1, 0.9, y));
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  scene.add(sky);
  const box = (w: number, h: number, intensity: number, pos: [number, number, number], color = '#ffffff') => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    scene.add(m);
  };
  box(5, 7, 4.5, [7, 4, 6]); // key, front right
  box(6, 4, 2.2, [-8, 2, 4], '#dfe8ff'); // fill, front left, slightly cool
  box(3, 8, 2.6, [-3, 3, -8], '#fff2e0'); // rim, back left, slightly warm
  box(10, 1.6, 2.2, [0, 9, 0]); // top strip
  return scene;
}

export function disposeScene(scene: THREE.Scene) {
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    (m.material as THREE.Material | undefined)?.dispose?.();
  });
}
