import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SampleId } from '../types';

export const SAMPLES: { id: SampleId; label: string; description: string }[] = [
  { id: 'handheld', label: 'Handheld device', description: 'Rounded device with a display, a round button and a status LED' },
  { id: 'watch', label: 'Smartwatch', description: 'Round watch face, crown and strap' },
  { id: 'speaker', label: 'Smart speaker', description: 'Cylinder speaker with a light ring and a top display' },
  { id: 'dock', label: 'Charging dock', description: 'Desk dock with a slot that fits the handheld, and a charge light' },
];

function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function slab(w: number, h: number, depth: number, r: number, bevel: number, curve = 10): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(roundedRectShape(w - bevel * 2, h - bevel * 2, Math.max(0.001, r - bevel)), {
    depth: depth - bevel * 2,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 4,
    curveSegments: curve,
  });
  g.translate(0, 0, -(depth - bevel * 2) / 2);
  return g;
}

function mat(color: string, roughness: number, metalness = 0, extra: Partial<THREE.MeshPhysicalMaterialParameters> = {}) {
  return new THREE.MeshPhysicalMaterial({ color, roughness, metalness, ...extra });
}

function mesh(name: string, g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh {
  const out = new THREE.Mesh(g, m);
  out.name = name;
  out.castShadow = true;
  out.receiveShadow = true;
  return out;
}

/**
 * A generic handheld: body shell, recessed display glass, round button below the
 * display and a small LED. The display glass and button are their own meshes so
 * one click selects them; the body is one smooth mesh to show region growing.
 */
function handheld(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'Handheld';
  const W = 0.72, H = 1.42, D = 0.1;
  const body = mesh('Body', slab(W, H, D, 0.11, 0.025, 16), mat('#b4b9c2', 0.5, 0.1, { clearcoat: 0.2 }));
  g.add(body);
  const bezel = mesh('Front', new THREE.ShapeGeometry(roundedRectShape(W - 0.04, H - 0.04, 0.09), 12), mat('#121418', 0.3));
  bezel.position.z = D / 2 + 0.0005;
  g.add(bezel);
  const screen = mesh('Display', new THREE.PlaneGeometry(W - 0.12, (W - 0.12) * 1.62, 1, 1), mat('#050607', 0.2, 0, { clearcoat: 1 }));
  screen.position.set(0, 0.12, D / 2 + 0.001);
  g.add(screen);
  const button = mesh('Button', new THREE.CylinderGeometry(0.075, 0.075, 0.015, 48, 1), mat('#2a2d33', 0.35));
  button.rotation.x = Math.PI / 2;
  button.position.set(0, -0.56, D / 2 + 0.008);
  g.add(button);
  const led = mesh('LED', new THREE.SphereGeometry(0.022, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat('#1a2a1e', 0.2));
  led.rotation.x = Math.PI / 2;
  led.position.set(0.26, 0.63, D / 2 + 0.001);
  g.add(led);
  const cam = mesh('Camera', new THREE.CylinderGeometry(0.018, 0.018, 0.006, 32), mat('#050506', 0.1));
  cam.rotation.x = Math.PI / 2;
  cam.position.set(0, 0.63, D / 2 + 0.003);
  g.add(cam);
  g.rotation.x = -0.12;
  return g;
}

function watch(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'Watch';
  const R = 0.42;
  const caseGeo = mergeVertices(new THREE.CylinderGeometry(R, R * 0.97, 0.16, 96, 4));
  caseGeo.computeVertexNormals();
  const watchCase = mesh('Case', caseGeo, mat('#b8bcc4', 0.25, 0.9));
  watchCase.rotation.x = Math.PI / 2;
  g.add(watchCase);
  const bezel = mesh('Bezel', new THREE.TorusGeometry(R - 0.03, 0.03, 16, 96), mat('#1a1b1f', 0.3, 0.6));
  bezel.position.z = 0.08;
  g.add(bezel);
  const face = mesh('Face', new THREE.CircleGeometry(R - 0.055, 96), mat('#040405', 0.15, 0, { clearcoat: 1 }));
  face.position.z = 0.081;
  g.add(face);
  const crown = mesh('Crown', new THREE.CylinderGeometry(0.05, 0.05, 0.08, 32), mat('#c9ccd2', 0.3, 0.9));
  crown.rotation.z = Math.PI / 2;
  crown.position.set(R + 0.03, 0.06, 0);
  g.add(crown);
  const strapGeo = slab(0.5, 0.9, 0.06, 0.06, 0.015, 8);
  const strapMat = mat('#1f2230', 0.85);
  const top = mesh('Strap top', strapGeo, strapMat);
  top.position.set(0, 0.75, -0.04);
  const bottom = mesh('Strap bottom', strapGeo.clone(), strapMat);
  bottom.position.set(0, -0.75, -0.04);
  g.add(top, bottom);
  return g;
}

function speaker(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'Speaker';
  const R = 0.5, H = 0.85;
  const shell = mesh('Fabric', new THREE.CylinderGeometry(R, R, H, 96, 1, true), mat('#3b3f47', 0.95));
  shell.position.y = H / 2;
  g.add(shell);
  const ring = mesh('Light ring', new THREE.CylinderGeometry(R + 0.002, R + 0.002, 0.05, 96, 1, true), mat('#15161a', 0.3));
  ring.position.y = 0.12;
  g.add(ring);
  const top = mesh('Top', new THREE.CylinderGeometry(R, R, 0.06, 96), mat('#202227', 0.5));
  top.position.y = H + 0.03;
  g.add(top);
  const disp = mesh('Top display', new THREE.CircleGeometry(R * 0.55, 64), mat('#050507', 0.2, 0, { clearcoat: 1 }));
  disp.rotation.x = -Math.PI / 2;
  disp.position.y = H + 0.061;
  g.add(disp);
  const base = mesh('Base', new THREE.CylinderGeometry(R * 0.96, R * 0.9, 0.05, 96), mat('#111216', 0.6));
  base.position.y = 0.025;
  g.add(base);
  return g;
}

/**
 * A desk dock with an upright slot sized for the handheld (0.72 × 0.1 with clearance), a
 * back rest to lean against and a thin charge light on the front lip.
 */
function dock(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'Dock';
  const body = mat('#d9dce2', 0.55, 0.05, { clearcoat: 0.3 });
  const dark = mat('#2b2e35', 0.7);
  const W = 1.0, Dp = 0.56, BASE = 0.12, GAP = 0.14, SLOT_W = 0.84;
  const base = mesh('Base', slab(W, Dp, BASE, 0.12, 0.03, 16), body);
  base.rotation.x = -Math.PI / 2;
  base.position.y = BASE / 2;
  g.add(base);
  // Front lip and back rest leave a slot of width GAP between them (centred on z = 0).
  const lipD = 0.08, lipH = 0.16;
  const lip = mesh('Front lip', slab(SLOT_W + 0.1, lipH, lipD, 0.04, 0.012, 10), body);
  lip.position.set(0, BASE + lipH / 2 - 0.005, GAP / 2 + lipD / 2);
  g.add(lip);
  const restD = 0.1, restH = 0.46;
  const rest = mesh('Back rest', slab(SLOT_W + 0.1, restH, restD, 0.05, 0.015, 10), body);
  rest.position.set(0, BASE + restH / 2 - 0.005, -GAP / 2 - restD / 2);
  g.add(rest);
  for (const sx of [-1, 1]) {
    const side = mesh(sx < 0 ? 'Slot left' : 'Slot right', new THREE.BoxGeometry(0.05, lipH, GAP), body);
    side.position.set(sx * (SLOT_W / 2 + 0.025), BASE + lipH / 2 - 0.005, 0);
    g.add(side);
  }
  const floor = mesh('Slot pad', new THREE.PlaneGeometry(SLOT_W, GAP), dark);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = BASE + 0.001;
  g.add(floor);
  const light = mesh('Charge light', new THREE.PlaneGeometry(0.5, 0.026), mat('#0d1016', 0.3));
  light.position.set(0, BASE + lipH * 0.45, GAP / 2 + lipD + 0.0015);
  g.add(light);
  return g;
}

export function createSample(id: SampleId): THREE.Group {
  switch (id) {
    case 'dock':
      return dock();
    case 'watch':
      return watch();
    case 'speaker':
      return speaker();
    default:
      return handheld();
  }
}
