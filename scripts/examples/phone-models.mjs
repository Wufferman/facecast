/**
 * Builds the parts of "Aster One", an original, made-up phone designed for the teaser example
 * (scripts/examples/teaser.mjs). Every part is its own GLB, so the teaser can pull the phone apart
 * layer by layer and put it back together. All parts share one coordinate frame (metres, Y up,
 * front towards +Z, the phone standing on y = 0), like the CAD-derived models next to them.
 *
 *   npm i --no-save @gltf-transform/core @gltf-transform/functions @gltf-transform/extensions meshoptimizer
 *   node scripts/examples/phone-models.mjs
 *
 * Writes scripts/examples/models/aster-*.glb and adds "aster" to models.json. Nothing here runs in the app.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { weld, meshopt, prune, dedup } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';

const OUT = new URL('./models/', import.meta.url);
await MeshoptEncoder.ready;

// Millimetres while building; written in metres.
const W = 72, H = 150, D = 8.2, R = 11; // outer size and corner radius
const RIM = 1.5; // frame wall
const CY = H / 2; // centre height

/** sRGB hex → linear RGB. */
const lin = (hex) => [0, 2, 4].map((i) => Math.pow(parseInt(hex.slice(1 + i, 3 + i), 16) / 255, 2.2));
const MATERIALS = {
  titanium: { color: lin('#8a8d93'), metal: 1, rough: 0.32 },
  titaniumDark: { color: lin('#4a4d53'), metal: 1, rough: 0.4 },
  back: { color: lin('#1d2a4a'), metal: 0.1, rough: 0.42 },
  island: { color: lin('#141a2c'), metal: 0.2, rough: 0.12 },
  glass: { color: lin('#000000'), metal: 0, rough: 0.06, alpha: 0.18 },
  lensGlass: { color: lin('#06070b'), metal: 0.3, rough: 0.05 },
  lensRing: { color: lin('#2a2d33'), metal: 1, rough: 0.25 },
  panel: { color: lin('#050608'), metal: 0.1, rough: 0.3 },
  panelEdge: { color: lin('#15171c'), metal: 0.2, rough: 0.5 },
  board: { color: lin('#101626'), metal: 0.2, rough: 0.55 },
  chip: { color: lin('#1a1c22'), metal: 0.4, rough: 0.35 },
  shield: { color: lin('#b9bcc4'), metal: 1, rough: 0.28 },
  gold: { color: lin('#c9a24c'), metal: 1, rough: 0.3 },
  battery: { color: lin('#20232a'), metal: 0.3, rough: 0.45 },
  copper: { color: lin('#b8693a'), metal: 1, rough: 0.3 },
  ferrite: { color: lin('#17181b'), metal: 0, rough: 0.7 },
  flash: { color: lin('#f2e6c8'), metal: 0, rough: 0.3 },
  black: { color: lin('#0a0b0e'), metal: 0, rough: 0.6 },
  ceramic: { color: lin('#b59b6e'), metal: 0, rough: 0.5 },
  flex: { color: lin('#c77a1c'), metal: 0.2, rough: 0.4 },
  batterySeam: { color: lin('#9aa0aa'), metal: 1, rough: 0.35 },
  boardEdge: { color: lin('#1c2a24'), metal: 0.1, rough: 0.6 },
  inductor: { color: lin('#3b3d42'), metal: 0.3, rough: 0.7 },
  crystal: { color: lin('#c9ccd2'), metal: 1, rough: 0.25 },
  antennaLine: { color: lin('#3a3d44'), metal: 0, rough: 0.55 },
  lensDome: { color: lin('#05060a'), metal: 0.5, rough: 0.02 },
  satellite: { color: lin('#2a2f3c'), metal: 0.6, rough: 0.25 },
  solar: { color: lin('#14234d'), metal: 0.5, rough: 0.2 },
  dish: { color: lin('#e8e8ea'), metal: 0.1, rough: 0.45 },
  beam: { color: lin('#8fb4ff'), metal: 0, rough: 1, alpha: 0.04 },
  earth: { color: lin('#05080f'), metal: 0, rough: 0.8 },
  atmosphere: { color: lin('#000000'), metal: 0, rough: 1, alpha: 0.85, emissive: [0.3, 0.6, 1.0] },
  star: { color: lin('#000000'), metal: 0, rough: 1, emissive: [1, 1, 1] },
};

// ------------------------------------------------------------------------------------- shapes

function roundedRect(w, h, r, cx = 0, cy = 0) {
  const s = new THREE.Shape();
  const x = cx - w / 2, y = cy - h / 2;
  r = Math.min(r, w / 2, h / 2);
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

function circle(r, cx = 0, cy = 0) {
  const s = new THREE.Shape();
  s.absarc(cx, cy, r, 0, Math.PI * 2, false);
  return s;
}

/** Extrudes a shape between z0 and z1, with an optional small rounded bevel. */
function slab(shape, z0, z1, { bevel = 0, curve = 48 } = {}) {
  const depth = z1 - z0 - 2 * bevel;
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.01, depth),
    curveSegments: curve,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: bevel >= 0.6 ? 6 : 4,
  });
  g.translate(0, 0, z0 + bevel);
  return g;
}

/** Cylinder along Z between z0 and z1. */
function disk(r, x, y, z0, z1, segments = 64) {
  const g = new THREE.CylinderGeometry(r, r, z1 - z0, segments, 1);
  g.rotateX(Math.PI / 2);
  g.translate(x, y, (z0 + z1) / 2);
  return g;
}

function box(w, h, d, x, y, z) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

/** Joins geometries into one smooth-shaded part (creases above 35° stay sharp). */
function part(...geos) {
  const merged = mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g)).map((g) => {
    for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k);
    return g;
  }));
  const creased = toCreasedNormals(merged, (35 * Math.PI) / 180);
  const welded = mergeVertices(creased, 1e-4);
  const scale = new THREE.Matrix4().makeScale(0.001, 0.001, 0.001);
  welded.applyMatrix4(scale);
  return welded;
}

// -------------------------------------------------------------------------------------- parts

const Z = D / 2; // the phone spans z = -Z … +Z
const models = {};

// 1. Frame: the titanium band with its buttons and port. This is the main object.
{
  const outer = roundedRect(W, H, R, 0, CY);
  outer.holes.push(roundedRect(W - 2 * RIM, H - 2 * RIM, R - RIM, 0, CY));
  const sideX = W / 2;
  const button = (len, y, side) => slab(roundedRect(1.4, len, 0.7, side * (sideX + 0.35), y), -1.3, 1.3, { bevel: 0.35, curve: 12 });
  // Antenna lines: thin plastic breaks in the metal band, two on each long side and two on top and bottom.
  const sideLine = (side, y) => slab(roundedRect(2 * Z - 1.8, 0.9, 0.2, 0, y), 0, 0.12, { curve: 4 }).rotateY(-Math.PI / 2).translate(side > 0 ? W / 2 + 0.05 : -W / 2 + 0.07, 0, 0);
  const endLine = (x, top) => slab(roundedRect(0.9, 2 * Z - 1.8, 0.2, x, 0), 0, 0.12, { curve: 4 }).rotateX(Math.PI / 2).translate(0, top ? H + 0.05 : 0.11, 0);
  // Holes on the bottom edge: speaker on one side of the port, microphones on the other, two screws.
  const hole = (x, r = 0.55) => new THREE.CylinderGeometry(r, r, 0.4, 16).translate(x, 0.19, 0);
  const screw = (x) => new THREE.CylinderGeometry(0.55, 0.55, 0.3, 20).translate(x, 0.14, 0);
  // SIM tray on the left side, with its eject pin hole.
  const tray = slab(roundedRect(2.6, 15, 1.2, 0, 62), 0, 0.1, { curve: 12 }).rotateY(-Math.PI / 2).translate(-W / 2 + 0.04, 0, 0);
  const pin = disk(0.35, 0, 0, 0, 0.12, 12).rotateY(-Math.PI / 2).translate(-W / 2 + 0.04, 56, 0);
  models.frame = [
    { name: 'Frame', material: 'titanium', geo: part(slab(outer, -Z, Z, { bevel: 0.7 })) }, // above ~0.75 the caps fill the hole
    { name: 'Antenna lines', material: 'antennaLine', geo: part(sideLine(1, 16), sideLine(1, 136), sideLine(-1, 16), sideLine(-1, 136), endLine(-22, true), endLine(22, true), endLine(-22, false), endLine(22, false)) },
    { name: 'Speaker holes', material: 'black', geo: part(...[0, 1, 2, 3, 4, 5].map((i) => hole(-10 - i * 2.1))) },
    { name: 'Microphone holes', material: 'black', geo: part(...[0, 1, 2].map((i) => hole(10 + i * 2.1, 0.45))) },
    { name: 'Screws', material: 'shield', geo: part(screw(-6.6), screw(6.6)) },
    { name: 'SIM tray', material: 'titanium', geo: part(tray) },
    { name: 'SIM pin hole', material: 'black', geo: part(pin) },
    { name: 'Power button', material: 'titanium', geo: part(button(17, 104, 1)) },
    { name: 'Volume up', material: 'titanium', geo: part(button(11, 112, -1)) },
    { name: 'Volume down', material: 'titanium', geo: part(button(11, 98, -1)) },
    { name: 'Action button', material: 'titaniumDark', geo: part(button(6, 127, -1)) },
    { name: 'Port', material: 'black', geo: part(slab(roundedRect(9, 3.2, 1.6, 0, 0), -0.5, 0.5, { curve: 16 }).rotateX(Math.PI / 2).translate(0, 0.49, 0)) },
  ];
}

// 2. Cover glass, on the front.
models.glass = [{ name: 'Cover glass', material: 'glass', geo: part(slab(roundedRect(W - 1.2, H - 1.2, R - 0.6, 0, CY), Z - 0.7, Z + 0.05, { bevel: 0.3 })) }];

// 3. Display panel under the glass. Its front face is the screen.
models.display = [
  { name: 'Display', material: 'panel', geo: part(slab(roundedRect(W - 3.2, H - 3.2, R - 1.6, 0, CY), Z - 1.6, Z - 0.75)) },
  { name: 'Display flex', material: 'panelEdge', geo: part(box(14, 9, 0.3, 0, 8, Z - 1.8)) },
  // The front camera in a punch hole near the top, and the earpiece slit above it.
  { name: 'Front camera', material: 'black', geo: part(disk(1.75, 0, H - 9.5, Z - 0.75, Z - 0.66, 48)) },
  { name: 'Front lens', material: 'lensDome', geo: part(disk(0.8, 0, H - 9.5, Z - 0.66, Z - 0.62, 32)) },
  { name: 'Earpiece', material: 'black', geo: part(slab(roundedRect(11, 0.7, 0.35, 0, H - 1.9), Z - 0.6, Z + 0.12, { curve: 8 })) },
];

// 4. Logic board in the upper half: a gold-edged board with a processor, memory, RF shields,
// arrays of tiny capacitors, board-to-board connectors and an antenna cable; a flex cable runs
// down the side to the bottom modules (speaker, haptic motor, USB-C receptacle), which travel with it.
{
  const outline = roundedRect(W - 6, 46, 3, 0, 120);
  outline.holes.push(circle(12.5, 0, 125)); // the camera module passes through here
  const edge = roundedRect(W - 5.4, 46.6, 3.3, 0, 120);
  edge.holes.push(circle(12.2, 0, 125));
  const z0 = -0.9, z1 = -0.1;
  // A seeded random, so the parts land in the same places every time.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const inBoard = (x, y, pad = 0) => Math.abs(x) < (W - 6) / 2 - 1.5 - pad && y > 98.5 + pad && y < 141.5 - pad && Math.hypot(x, y - 125) > 14 + pad;
  const free = (x, y, rects) => rects.every(([rx, ry, rw, rh]) => Math.abs(x - rx) > rw / 2 + 0.6 || Math.abs(y - ry) > rh / 2 + 0.6);
  // Big parts: [x, y, w, h].
  const SOC = [-19, 109, 13, 13], MEM = [-4.5, 106, 9, 8], MODEM = [20, 131, 9, 9], SHIELD1 = [-20.5, 133, 15, 10], SHIELD2 = [19, 110, 14, 12];
  const CONN = [[3, 135.5, 10, 2.6], [-2, 100.5, 12, 2.6], [29, 121, 2.6, 9]];
  // The satellite receiver: a 1.6 mm chip in a gold ring, beside the modem.
  const SAT = [11.5, 140, 1.6, 1.6];
  const big = [SOC, MEM, MODEM, SHIELD1, SHIELD2, ...CONN, [8, 118, 7, 5], [-9, 122, 5, 5], [SAT[0], SAT[1], 4, 4]];
  // Mid-size parts scattered over the free board: power inductors, crystals, small ICs, screw bosses.
  const placeSome = (n, w, h) => {
    const out = [];
    for (let k = 0; k < 400 && out.length < n; k++) {
      const x = (rnd() - 0.5) * (W - 10), y = 100 + rnd() * 40;
      if (inBoard(x, y, Math.max(w, h) / 2 + 0.3) && free(x, y, big.map(([a, b, c, d]) => [a, b, c + w, d + h]))) {
        out.push([x, y, w, h]);
        big.push([x, y, w + 0.6, h + 0.6]);
      }
    }
    return out;
  };
  const BOSSES = [[-28, 140.5], [28, 140.5], [-28, 100.5], [28, 100.5]];
  for (const [x, y] of BOSSES) big.push([x, y, 4, 4]);
  const inductors = [...placeSome(6, 2.5, 2.0), ...placeSome(8, 1.6, 1.2)];
  const crystals = placeSome(3, 2.0, 1.2);
  const smallIcs = [...placeSome(6, 3, 3), ...placeSome(6, 2, 2)];
  const caps = [], resistors = [];
  // Capacitor arrays: neat rows around the processor and memory, plus scattered parts.
  for (const [cx, cy, cols, rows] of [[-19, 100.3, 10, 2], [-10.5, 109, 2, 8], [-4.5, 112, 7, 2], [20, 124.5, 9, 2], [9.5, 104, 6, 4], [-8, 139.5, 12, 2]]) {
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) caps.push([cx + (i - (cols - 1) / 2) * 1.15, cy + (j - (rows - 1) / 2) * 1.0]);
  }
  for (let n = 0; n < 900 && resistors.length < 140; n++) {
    const x = (rnd() - 0.5) * (W - 8), y = 99 + rnd() * 42;
    if (inBoard(x, y, 0.5) && free(x, y, big) && free(x, y, [...caps, ...resistors].map(([a, b]) => [a, b, 1, 0.8]))) resistors.push([x, y, rnd() < 0.5]);
  }
  const lid = (r, h) => [
    slab(roundedRect(r[2], r[3], 0.8, r[0], r[1]), z1, z1 + h, { bevel: 0.15, curve: 8 }),
    slab(roundedRect(r[2] - 1.6, r[3] - 1.6, 0.6, r[0], r[1]), z1 + h - 0.05, z1 + h + 0.12, { curve: 8 }),
  ];
  const pins = (r) => {
    const out = [];
    const along = r[2] > r[3];
    const n = Math.floor((along ? r[2] : r[3]) / 0.5) - 2;
    for (let i = 0; i < n; i++) for (const side of [-1, 1]) {
      const t = (i - (n - 1) / 2) * 0.5;
      out.push(along ? box(0.22, 0.5, 0.5, r[0] + t, r[1] + side * (r[3] / 2 + 0.15), z1 + 0.25) : box(0.5, 0.22, 0.5, r[0] + side * (r[2] / 2 + 0.15), r[1] + t, z1 + 0.25));
    }
    return out;
  };
  const antenna = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(27, 136, z1 + 0.7), new THREE.Vector3(30.5, 128, z1 + 0.9), new THREE.Vector3(30.5, 100, z1 + 1.2), new THREE.Vector3(31.2, 60, z1 + 1.6), new THREE.Vector3(30.8, 14, z1 + 1.6),
  ]), 64, 0.45, 8, false);
  // Bottom modules, under the battery.
  const grille = [];
  for (let i = 0; i < 9; i++) for (let j = 0; j < 3; j++) grille.push(disk(0.42, -27 + i * 1.5, 9.5 + j * 1.5, 1.55, 1.75, 8));
  models.board = [
    { name: 'Board', material: 'board', geo: part(slab(outline, z0, z1)) },
    { name: 'Board edge', material: 'boardEdge', geo: part(slab(edge, z0 + 0.15, z1 - 0.15)) },
    { name: 'Processor', material: 'chip', geo: part(slab(roundedRect(SOC[2], SOC[3], 1.2, SOC[0], SOC[1]), z1, z1 + 1.1, { bevel: 0.2, curve: 8 })) },
    { name: 'Processor frame', material: 'gold', geo: part(slab((() => { const o = roundedRect(SOC[2] + 2, SOC[3] + 2, 1.6, SOC[0], SOC[1]); o.holes.push(roundedRect(SOC[2] + 0.4, SOC[3] + 0.4, 1.3, SOC[0], SOC[1])); return o; })(), z1, z1 + 0.35, { curve: 8 })) },
    { name: 'Memory', material: 'chip', geo: part(slab(roundedRect(MEM[2], MEM[3], 0.8, MEM[0], MEM[1]), z1, z1 + 0.9, { bevel: 0.15, curve: 8 })) },
    { name: 'Modem', material: 'chip', geo: part(slab(roundedRect(MODEM[2], MODEM[3], 0.8, MODEM[0], MODEM[1]), z1, z1 + 0.8, { bevel: 0.15, curve: 8 })) },
    { name: 'Shields', material: 'shield', geo: part(...lid(SHIELD1, 1.1), ...lid(SHIELD2, 1.0), ...lid([8, 118, 7, 5], 0.8), ...lid([-9, 122, 5, 5], 0.7)) },
    { name: 'Connectors', material: 'chip', geo: part(...CONN.map((r) => slab(roundedRect(r[2], r[3], 0.3, r[0], r[1]), z1, z1 + 0.9, { curve: 4 }))) },
    { name: 'Pins', material: 'gold', geo: part(...CONN.flatMap(pins)) },
    { name: 'Capacitors', material: 'ceramic', geo: part(...caps.map(([x, y]) => box(0.9, 0.5, 0.5, x, y, z1 + 0.25))) },
    { name: 'Capacitor ends', material: 'shield', geo: part(...caps.flatMap(([x, y]) => [box(0.18, 0.52, 0.52, x - 0.38, y, z1 + 0.26), box(0.18, 0.52, 0.52, x + 0.38, y, z1 + 0.26)])) },
    { name: 'Resistors', material: 'chip', geo: part(...resistors.map(([x, y, r]) => box(r ? 1.0 : 0.6, r ? 0.6 : 1.0, 0.35, x, y, z1 + 0.18))) },
    { name: 'Antenna cable', material: 'black', geo: part(antenna) },
    { name: 'Inductors', material: 'inductor', geo: part(...inductors.map(([x, y, w, h]) => slab(roundedRect(w, h, 0.25, x, y), z1, z1 + 1.0, { bevel: 0.12, curve: 4 }))) },
    { name: 'Crystals', material: 'crystal', geo: part(...crystals.map(([x, y, w, h]) => slab(roundedRect(w, h, 0.2, x, y), z1, z1 + 0.55, { bevel: 0.08, curve: 4 }))) },
    { name: 'Small chips', material: 'chip', geo: part(...smallIcs.map(([x, y, w, h]) => slab(roundedRect(w, h, 0.15, x, y), z1, z1 + 0.6, { bevel: 0.08, curve: 4 }))) },
    { name: 'Chip pads', material: 'shield', geo: part(...smallIcs.flatMap(([x, y, w, h]) => { const o = []; const n = Math.round(w / 0.5); for (let i = 0; i < n; i++) for (const sd of [-1, 1]) o.push(box(0.22, 0.3, 0.12, x + (i - (n - 1) / 2) * 0.45, y + sd * (h / 2 + 0.1), z1 + 0.06)); return o; })) },
    { name: 'Screw bosses', material: 'gold', geo: part(...BOSSES.map(([x, y]) => { const o = circle(1.7, x, y); o.holes.push(circle(0.9, x, y)); return slab(o, z1, z1 + 0.08, { curve: 24 }); }), ...BOSSES.map(([x, y]) => disk(1.0, x, y, z1, z1 + 0.9, 6))) },
    { name: 'Satellite receiver', material: 'satellite', geo: part(slab(roundedRect(SAT[2], SAT[3], 0.2, SAT[0], SAT[1]), z1, z1 + 0.45, { curve: 6 })) },
    { name: 'Satellite ring', material: 'gold', geo: part(slab((() => { const o = circle(1.9, SAT[0], SAT[1]); o.holes.push(circle(1.45, SAT[0], SAT[1])); return o; })(), z1, z1 + 0.12, { curve: 32 })) },
    { name: 'Flex cable', material: 'flex', geo: part(box(5, 80, 0.15, 25.5, 58, 1.9), box(8, 4, 0.4, 25.5, 97, 1.6)) },
    { name: 'Speaker', material: 'titaniumDark', geo: part(slab(roundedRect(16, 7, 1.5, -21, 11), -2.4, 1.5, { bevel: 0.3, curve: 8 })) },
    { name: 'Speaker grille', material: 'black', geo: part(...grille) },
    { name: 'Haptic motor', material: 'shield', geo: part(slab(roundedRect(16, 7, 3.4, 20, 11), -2.2, 1.4, { bevel: 0.4, curve: 12 })) },
    { name: 'USB-C receptacle', material: 'shield', geo: part(slab(roundedRect(9.6, 6, 1.7, 0, 5), -1.8, 1.8, { bevel: 0.2, curve: 12 })) },
  ];
}

// 5. Battery: a pouch cell in the lower half, with a protection board and a connector tab.
models.battery = [
  { name: 'Battery', material: 'battery', geo: part(slab(roundedRect(W - 8, 74, 4, 0, 57), -1.6, 1.3, { bevel: 0.6, curve: 16 })) },
  { name: 'Cell seam', material: 'batterySeam', geo: part(slab(roundedRect(W - 7.4, 74.6, 4.3, 0, 57), -0.2, 0.0, { curve: 16 })) },
  { name: 'Protection board', material: 'board', geo: part(slab(roundedRect(30, 4.2, 1, -6, 96.6), -0.6, 0.4, { curve: 8 })) },
  { name: 'Battery chips', material: 'chip', geo: part(...[-16, -11, -4, 2].map((x) => box(3, 2.2, 0.6, x, 96.6, 0.7))) },
  { name: 'Battery tab', material: 'gold', geo: part(box(8, 3, 0.5, 9, 96.6, 0.65)) },
];

// 6. Wireless charging coil behind the battery.
{
  const ring = circle(25, 0, 62);
  ring.holes.push(circle(15.5, 0, 62));
  const ferrite = circle(26.5, 0, 62);
  ferrite.holes.push(circle(14, 0, 62));
  models.coil = [
    { name: 'Coil', material: 'copper', geo: part(slab(ring, -2.35, -2.0, { curve: 96 })) },
    { name: 'Ferrite', material: 'ferrite', geo: part(slab(ferrite, -2.65, -2.35, { curve: 96 })) },
  ];
}

// 7. Back glass.
models.back = [{ name: 'Back', material: 'back', geo: part(slab(roundedRect(W - 1.2, H - 1.2, R - 0.6, 0, CY), -Z - 0.05, -Z + 0.7, { bevel: 0.3 })) }];

// 8. Camera: a round island on the back with three lenses, a flash and a halo light ring.
{
  const cx = 0, cy = 125, r = 15;
  const zBack = -Z; // back surface
  const lenses = [
    [cx - 6.2, cy + 4.6],
    [cx + 6.2, cy + 4.6],
    [cx, cy - 6.4],
  ];
  const halo = circle(r + 1.7, cx, cy);
  halo.holes.push(circle(r + 0.15, cx, cy));
  models.camera = [
    { name: 'Camera island', material: 'island', geo: part(slab(circle(r, cx, cy), zBack - 1.6, zBack + 0.8, { bevel: 0.6, curve: 96 })) },
    { name: 'Halo', material: 'panelEdge', geo: part(slab(halo, zBack - 1.2, zBack + 0.6, { curve: 96 })) },
    { name: 'Camera module', material: 'titaniumDark', geo: part(disk(12, cx, cy, zBack + 0.8, zBack + 4.9, 64)) },
    ...lenses.flatMap(([x, y], i) => {
      // A raised metal ring with a chamfered edge, a black inner ring, and a slightly domed glass.
      const ring = circle(5.4, x, y);
      ring.holes.push(circle(4.5, x, y));
      const inner = circle(4.55, x, y);
      inner.holes.push(circle(3.5, x, y));
      const DR = 14, cap = Math.asin(3.6 / DR); // a shallow cap: its rim sits in the bezel, its top level with the ring
      const dome = new THREE.SphereGeometry(DR, 48, 6, 0, Math.PI * 2, 0, cap);
      dome.rotateX(-Math.PI / 2); // the cap now bulges towards -z, out of the back
      dome.translate(x, y, zBack - 2.5 + DR * Math.cos(cap));
      return [
        { name: `Lens ring ${i + 1}`, material: 'lensRing', geo: part(slab(ring, zBack - 2.9, zBack - 1.2, { bevel: 0.3, curve: 64 })) },
        { name: `Lens bezel ${i + 1}`, material: 'black', geo: part(slab(inner, zBack - 2.65, zBack - 1.3, { curve: 64 })) },
        { name: `Lens ${i + 1}`, material: 'lensGlass', geo: part(dome) },
      ];
    }),
    { name: 'Flash', material: 'flash', geo: part(disk(1.6, cx + 9.4, cy - 5.2, zBack - 1.75, zBack - 1.5, 32)) },
    { name: 'LiDAR', material: 'black', geo: part(disk(1.7, cx + 9.4, cy + 5.2, zBack - 1.75, zBack - 1.45, 32)) },
    { name: 'Rear microphone', material: 'black', geo: part(disk(0.4, cx - 10.2, cy - 4.6, zBack - 1.68, zBack - 1.5, 12)) },
  ];
}

// 9. A communications satellite, for the "Everywhere" scene (its own frame: it stands on y = 0, dish
// pointing down). Not to scale with the phone: the teaser sizes it.
{
  const bus = box(30, 34, 30, 0, 42, 0);
  // Wings tilted 35° about their boom, as they track the sun.
  const TILT = (35 * Math.PI) / 180;
  const tilt = (g) => g.translate(0, -46, 0).rotateX(TILT).translate(0, 46, 0);
  const wing = (side) => [tilt(box(70, 0.8, 26, side * 56, 46, 0))];
  const wingFrame = (side) => {
    const o = roundedRect(71.5, 27.5, 0.6, side * 56, 0);
    o.holes.push(roundedRect(70, 26, 0.3, side * 56, 0));
    return tilt(slab(o, -0.6, 0.6, { curve: 4 }).rotateX(Math.PI / 2).translate(0, 46, 0));
  };
  const boom = (side) => new THREE.CylinderGeometry(0.9, 0.9, 7, 12).rotateZ(Math.PI / 2).translate(side * 18.5, 46, 0);
  // A parabolic dish opening downwards, with its feed horn.
  const prof = [];
  for (let i = 0; i <= 16; i++) {
    const r = (i / 16) * 15;
    prof.push(new THREE.Vector2(r, 22 - (r * r) / 30));
  }
  const dish = new THREE.LatheGeometry(prof, 64);
  const dishBack = new THREE.LatheGeometry(prof.map((v) => new THREE.Vector2(v.x, v.y + 0.6)).reverse(), 64);
  models.satellite = [
    { name: 'Bus', material: 'gold', geo: part(bus, box(32, 2, 32, 0, 25, 0), box(32, 2, 32, 0, 59, 0)) },
    { name: 'Solar panels', material: 'solar', geo: part(...wing(1), ...wing(-1)) },
    { name: 'Panel frames', material: 'shield', geo: part(wingFrame(1), wingFrame(-1), boom(1), boom(-1)) },
    { name: 'Dish', material: 'dish', geo: part(dish, dishBack) },
    { name: 'Feed', material: 'titaniumDark', geo: part(new THREE.CylinderGeometry(1.2, 2.2, 14, 24).translate(0, 13, 0), new THREE.CylinderGeometry(3, 3, 3, 24).translate(0, 5.5, 0)) },
    { name: 'Antennas', material: 'shield', geo: part(new THREE.CylinderGeometry(0.4, 0.4, 16, 8).translate(9, 68, 9), new THREE.CylinderGeometry(0.4, 0.4, 10, 8).translate(-10, 65, -8), new THREE.SphereGeometry(2.2, 16, 12).translate(-10, 70, -8)) },
    { name: 'Beacon', material: 'flash', geo: part(new THREE.SphereGeometry(1.4, 16, 12).translate(9, 77, 9)) },
  ];
  // The orbit set: the Earth (its night side gets a texture in the teaser), a thin atmosphere
  // shell, and a starfield of tiny glowing points on a far sphere.
  models.earth = [
    { name: 'Earth', material: 'earth', geo: part(new THREE.SphereGeometry(1000, 160, 96)) },
    // Inside out (mirrored, so its faces point inwards): only the far side draws, which the Earth hides
    // except in a thin ring around its edge: a glowing limb without a haze over the planet.
    { name: 'Atmosphere', material: 'atmosphere', geo: part(new THREE.SphereGeometry(1009, 192, 96).scale(-1, 1, 1)) },
  ];
  {
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const stars = [];
    for (let i = 0; i < 2600; i++) {
      const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      const size = 0.9 + Math.pow(rnd(), 8) * 2.6;
      stars.push(new THREE.OctahedronGeometry(size, 0).translate(r * Math.cos(th) * 1000, u * 1000, r * Math.sin(th) * 1000));
    }
    models.stars = [{ name: 'Stars', material: 'star', geo: part(...stars) }];
  }
  // The link: a cone of light from the dish down to the phone.
  models.beam = [{ name: 'Beam', material: 'beam', geo: part(new THREE.CylinderGeometry(16, 2, 200, 64, 1, true).translate(0, 100, 0)) }];
}

// ------------------------------------------------------------------------------------- writing

async function writeGlb(file, meshes) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('Scene');
  const root = doc.createNode(file.replace(/\.glb$/, ''));
  scene.addChild(root);
  const mats = new Map();
  const material = (key) => {
    if (!mats.has(key)) {
      const m = MATERIALS[key];
      const mat = doc.createMaterial(key).setBaseColorFactor([...m.color, m.alpha ?? 1]).setMetallicFactor(m.metal).setRoughnessFactor(m.rough);
      if (m.alpha !== undefined) mat.setAlphaMode('BLEND').setDoubleSided(false);
      if (key === 'beam' || key === 'dish') mat.setDoubleSided(true);
      if (m.emissive) mat.setEmissiveFactor(m.emissive);
      mats.set(key, mat);
    }
    return mats.get(key);
  };
  let tris = 0;
  for (const m of meshes) {
    const g = m.geo;
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.attributes.position.array)).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.attributes.normal.array)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(g.index.array)).setBuffer(buffer))
      .setMaterial(material(m.material));
    tris += g.index.count / 3;
    root.addChild(doc.createNode(m.name).setMesh(doc.createMesh(m.name).addPrimitive(prim)));
  }
  await doc.transform(weld(), dedup(), prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const bytes = await io.writeBinary(doc);
  writeFileSync(new URL(file, OUT), bytes);
  console.log(`${file}: ${tris} triangles, ${(bytes.length / 1024).toFixed(0)} kB`);
}

/** Bounds of a part in metres. */
function bounds(meshes) {
  const b = new THREE.Box3();
  for (const m of meshes) {
    m.geo.computeBoundingBox();
    b.union(m.geo.boundingBox);
  }
  const r = (v) => [v.x, v.y, v.z].map((x) => Math.round(x * 1e6) / 1e6);
  return { min: r(b.min), max: r(b.max) };
}

const info = {};
for (const [key, meshes] of Object.entries(models)) {
  await writeGlb(`aster-${key}.glb`, meshes);
  info[key] = bounds(meshes);
}
const jsonUrl = new URL('models.json', OUT);
const all = JSON.parse(readFileSync(jsonUrl, 'utf8'));
all.aster = { parts: info, size: [W / 1000, H / 1000, D / 1000] };
writeFileSync(jsonUrl, JSON.stringify(all, null, 1) + '\n');
