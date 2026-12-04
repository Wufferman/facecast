/**
 * Turns open-licensed CAD (STEP) files into the small GLB models the example projects use
 * (scripts/examples/models/*.glb), plus models.json with each model's bounds and anchor points.
 * The examples are built from these GLBs by scripts/examples/{laptop,macropad,keyboard}.mjs.
 *
 * Sources (see public/samples/CREDITS.md for licenses and changes):
 *   git clone --depth 1 https://github.com/FrameworkComputer/Framework-Laptop-16   <src>/Framework-Laptop-16
 *     then unzip "Framework Laptop 16 with Expansion Bay Shell CAD.zip" into <src>/Framework-Laptop-16/cad
 *   git clone --depth 1 https://github.com/adafruit/Adafruit_CAD_Parts            <src>/Adafruit_CAD_Parts
 *   git clone --depth 1 https://github.com/designedbydark/open-source-keyboards-designedbydark <src>/oss-keyboards
 *
 *   npm i --no-save @gltf-transform/core @gltf-transform/functions @gltf-transform/extensions meshoptimizer
 *   node scripts/examples/cad-models.mjs <src>
 *
 * Every model is metres, Y up, front towards +Z. Nothing here runs in the app.
 */
import occtimportjs from 'occt-import-js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { weld, simplifyPrimitive, meshopt, prune, dedup } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const SRC = process.argv[2];
if (!SRC) throw new Error('usage: node scripts/examples/cad-models.mjs <folder with the source repositories>');
const OUT = new URL('./models/', import.meta.url);
mkdirSync(OUT, { recursive: true });
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const occt = await occtimportjs();

// ---------------------------------------------------------------------------------------------
// Geometry helpers. A "part" is { positions: Float32Array, normals: Float32Array, index: Uint32Array }.

function readStep(file) {
  const r = occt.ReadStepFile(new Uint8Array(readFileSync(join(SRC, file))), {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.0008,
    angularDeflection: 0.35,
  });
  if (!r.success) throw new Error(`could not read ${file}`);
  const out = [];
  const walk = (node, path) => {
    for (const i of node.meshes) {
      const m = r.meshes[i];
      out.push({
        i,
        name: m.name ?? '',
        path: path.join(' / '),
        color: m.color ?? null,
        positions: Float32Array.from(m.attributes.position.array),
        normals: m.attributes.normal ? Float32Array.from(m.attributes.normal.array) : null,
        index: Uint32Array.from(m.index.array),
      });
    }
    node.children.forEach((c) => walk(c, [...path, c.name]));
  };
  walk(r.root, []);
  return out;
}

function bounds(part) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const p = part.positions;
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
    if (p[i + k] < min[k]) min[k] = p[i + k];
    if (p[i + k] > max[k]) max[k] = p[i + k];
  }
  return { min, max, center: min.map((v, k) => (v + max[k]) / 2), size: min.map((v, k) => max[k] - v) };
}

/** Applies a THREE.Matrix4 to positions (and its rotation to normals). */
function transformed(part, m) {
  const p = part.positions.slice();
  const n = part.normals ? part.normals.slice() : null;
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3().getNormalMatrix(m);
  for (let i = 0; i < p.length; i += 3) {
    v.set(p[i], p[i + 1], p[i + 2]).applyMatrix4(m);
    p[i] = v.x; p[i + 1] = v.y; p[i + 2] = v.z;
    if (n) {
      v.set(n[i], n[i + 1], n[i + 2]).applyMatrix3(nm).normalize();
      n[i] = v.x; n[i + 1] = v.y; n[i + 2] = v.z;
    }
  }
  return { ...part, positions: p, normals: n };
}

function merge(parts) {
  const nv = parts.reduce((s, p) => s + p.positions.length, 0);
  const ni = parts.reduce((s, p) => s + p.index.length, 0);
  const positions = new Float32Array(nv), normals = new Float32Array(nv), index = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const p of parts) {
    positions.set(p.positions, vo);
    if (p.normals) normals.set(p.normals, vo);
    for (let i = 0; i < p.index.length; i++) index[io + i] = p.index[i] + vo / 3;
    vo += p.positions.length;
    io += p.index.length;
  }
  return { positions, normals, index };
}

/** Three.js geometry to a part, with normals smoothed up to 35° (creases stay sharp). */
function fromThree(geo) {
  const g = toCreasedNormals(geo.index ? geo.toNonIndexed() : geo, (35 * Math.PI) / 180);
  const idx = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: g.getAttribute('position').count }, (_, i) => i);
  return { positions: Float32Array.from(g.getAttribute('position').array), normals: Float32Array.from(g.getAttribute('normal').array), index: idx };
}

/** CAD (millimetres) to model space (metres, Y up). */
const mm = 0.001;
const Y_UP = new THREE.Matrix4().makeScale(mm, mm, mm);
const Z_UP = new THREE.Matrix4().makeRotationX(-Math.PI / 2).multiply(new THREE.Matrix4().makeScale(mm, mm, mm));

/** A keycap: rounded, tapered, with a slightly dished top. Base centred on the origin, z up. */
function keycap(units, { pitch = 19.05, gap = 0.9, height = 8.2, taper = 2.6, r = 1.6 } = {}) {
  const w = units * pitch - gap, d = pitch - gap;
  const s = new THREE.Shape();
  const x = -w / 2, y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r); s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(s, { depth: height - 1, bevelEnabled: true, bevelThickness: 1, bevelSize: 0.8, bevelSegments: 3, curveSegments: 4 });
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i) + 1; // bevel starts at -1
    const t = Math.min(1, Math.max(0, z / height));
    const sx = 1 - (taper * 2 * t) / w, sy = 1 - (taper * 2 * t) / d;
    p.setXYZ(i, p.getX(i) * sx, p.getY(i) * sy, z);
  }
  g.deleteAttribute('normal');
  return g;
}

/** A switch housing: square bottom, slightly tapered top, a stem. Base on the origin, z up. */
function switchHousing() {
  const parts = [];
  const top = new THREE.BoxGeometry(14.6, 14.6, 5.2, 1, 1, 1);
  top.translate(0, 0, 2.6);
  const stem = new THREE.BoxGeometry(4, 4, 3.6);
  stem.translate(0, 0, 5.2 + 1.8);
  parts.push(fromThree(top), fromThree(stem));
  return merge(parts);
}

// ---------------------------------------------------------------------------------------------
// glTF output.

/** Colours are sRGB (as picked); glTF stores linear values, converted when written. */
const MATERIALS = {
  aluminium: { color: [0.62, 0.64, 0.67], metal: 1, rough: 0.38 },
  aluminiumDark: { color: [0.32, 0.33, 0.36], metal: 1, rough: 0.42 },
  blackPlastic: { color: [0.025, 0.027, 0.03], metal: 0, rough: 0.55 },
  rubber: { color: [0.02, 0.02, 0.022], metal: 0, rough: 0.85 },
  keys: { color: [0.06, 0.065, 0.07], metal: 0, rough: 0.5 },
  glass: { color: [0.01, 0.012, 0.015], metal: 0, rough: 0.08 },
  ledOff: { color: [0.2, 0.22, 0.22], metal: 0, rough: 0.25 },
  steel: { color: [0.5, 0.5, 0.52], metal: 1, rough: 0.3 },
  frosted: { color: [0.86, 0.87, 0.9], metal: 0, rough: 0.45 },
  smoke: { color: [0.16, 0.17, 0.19], metal: 0, rough: 0.35 },
  pcbBlack: { color: [0.03, 0.035, 0.03], metal: 0, rough: 0.6 },
  caseBlue: { color: [0.12, 0.16, 0.27], metal: 0.8, rough: 0.35 },
  brass: { color: [0.7, 0.55, 0.3], metal: 1, rough: 0.35 },
};

/**
 * Writes one GLB. `nodes` is a list of { name, part, material, ratio?, parent? }; `groups` are
 * pivot nodes { name, translation } that nodes can sit in; `animation` is { name, node, keys:
 * [{ t, angleX }] } (a rotation about X).
 */
async function writeGlb(file, { nodes, groups = [], animation = null }) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('Scene');
  const root = doc.createNode(file.replace(/\.glb$/, ''));
  scene.addChild(root);
  const groupNodes = new Map();
  for (const g of groups) {
    const n = doc.createNode(g.name).setTranslation(g.translation);
    root.addChild(n);
    groupNodes.set(g.name, n);
  }
  const mats = new Map();
  const material = (key) => {
    if (typeof key === 'object') {
      const id = JSON.stringify(key);
      if (!mats.has(id)) mats.set(id, doc.createMaterial('Source colour').setBaseColorFactor([...key.map((c) => Math.pow(c, 2.2)), 1]).setMetallicFactor(0).setRoughnessFactor(0.5));
      return mats.get(id);
    }
    if (!mats.has(key)) {
      const m = MATERIALS[key];
      if (!m) throw new Error(`unknown material ${key}`);
      mats.set(key, doc.createMaterial(key).setBaseColorFactor([...m.color.map((c) => Math.pow(c, 2.2)), 1]).setMetallicFactor(m.metal).setRoughnessFactor(m.rough));
    }
    return mats.get(key);
  };
  const prims = [];
  for (const n of nodes) {
    if (!n.part.index.length) continue;
    const g = n.parent ? groupNodes.get(n.parent) : null;
    let part = n.part;
    if (g) {
      const t = g.getTranslation();
      part = transformed(part, new THREE.Matrix4().makeTranslation(-t[0], -t[1], -t[2]));
    }
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(part.positions).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(part.normals).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(part.index).setBuffer(buffer))
      .setMaterial(material(n.material));
    prims.push({ prim, name: n.name, ratio: n.ratio ?? 1, error: n.error ?? 0.002 });
    const node = doc.createNode(n.name).setMesh(doc.createMesh(n.name).addPrimitive(prim));
    (g ?? root).addChild(node);
  }
  if (animation) {
    const target = groupNodes.get(animation.node);
    const times = new Float32Array(animation.keys.map((k) => k.t));
    const quats = new Float32Array(animation.keys.flatMap((k) => [Math.sin(k.angleX / 2), 0, 0, Math.cos(k.angleX / 2)]));
    const sampler = doc
      .createAnimationSampler()
      .setInput(doc.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer))
      .setOutput(doc.createAccessor().setType('VEC4').setArray(quats).setBuffer(buffer))
      .setInterpolation('LINEAR');
    const channel = doc.createAnimationChannel().setTargetNode(target).setTargetPath('rotation').setSampler(sampler);
    doc.createAnimation(animation.name).addSampler(sampler).addChannel(channel);
  }
  await doc.transform(weld());
  let before = 0, after = 0;
  for (const { prim, name, ratio, error } of prims) {
    const b = prim.getIndices().getCount() / 3;
    if (ratio < 1) simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error });
    const a = prim.getIndices().getCount() / 3;
    if (process.env.VERBOSE) console.log(`  ${name}: ${b} → ${a}`);
    before += b;
    after += a;
  }
  await doc.transform(dedup(), prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const bytes = await io.writeBinary(doc);
  writeFileSync(new URL(file, OUT), bytes);
  console.log(`${file}: ${before} → ${after} triangles, ${(bytes.length / 1024).toFixed(0)} kB`);
}

const info = {};
const box = (part) => {
  const b = bounds(part);
  return { min: b.min, max: b.max };
};

// ---------------------------------------------------------------------------------------------
// Framework Laptop 16 (CC BY 4.0): the laptop with an "Open lid" clip, and one expansion card.
{
  const all = readStep('Framework-Laptop-16/cad/Framework_16_all_UMA_asm_0408.stp').map((m) => transformed(m, Y_UP));
  const mmb = (m) => bounds(m); // metres from here on
  const isLid = (m) => m.path.includes('LCD_ASM');
  const within = (b, [x0, x1], [y0, y1], [z0, z1]) => b.min[0] >= x0 * mm && b.max[0] <= x1 * mm && b.min[1] >= y0 * mm && b.max[1] <= y1 * mm && b.min[2] >= z0 * mm && b.max[2] <= z1 * mm;
  const used = new Set();
  const take = (pred) => {
    const out = all.filter((m) => !used.has(m) && pred(m, mmb(m)));
    out.forEach((m) => used.add(m));
    return out;
  };
  // Expansion cards: the six slot-sized blocks on the sides. They become their own model.
  const cards = take((m, b) => !isLid(m) && Math.abs(b.center[0]) > 0.16 && b.size[0] > 0.028 && b.size[2] > 0.028 && b.max[1] < -0.005);
  if (cards.length !== 6) throw new Error(`expected 6 expansion cards, found ${cards.length}`);
  // Duplicate design variants in the file: keep the RGB numpad and its named keys.
  take((m) => /NUMKB_FRAME(_PC|_RGB_PC)?$/.test(m.name) && !/NUMKB_FRAME_RGB$/.test(m.name));
  take((m, b) => !isLid(m) && !m.name && b.min[0] > 0.108 && b.max[1] < 0.0015 && b.min[2] > 0.044 && b.max[2] < 0.158);
  take((m) => m.name === 'GFW30_LOGO'); // the maker's logo is left out on purpose
  const n = (name, pred, material, ratio = 1, error) => ({ name, part: merge(take(pred)), material, ratio, error });
  const baseNodes = [
    n('Display', (m) => m.name === 'IFW70_ID_D_SCREEN_GLASS', 'glass'),
    n('Bezel', (m) => m.name === 'IFW70_ID_D_BEZEL', 'blackPlastic', 0.2, 0.004),
    n('Lid', (m) => m.name === 'IFW70_ID_D_ACOVER', 'aluminium', 0.5),
    n('Camera LED', (m, b) => isLid(m) && b.size[0] < 0.0025 && b.min[0] > 0.02, 'ledOff'),
    n('Webcam', (m, b) => isLid(m) && b.min[2] > 0.255, 'blackPlastic', 0.3),
    n('Lid trim', (m) => isLid(m), 'blackPlastic', 0.5),
    n('Keyboard', (m, b) => !m.name && b.max[1] < 0.0015 && b.min[1] > -0.0015 && b.min[2] > 0.044 && b.max[2] < 0.158 && b.max[0] < 0.106, 'keys', 0.12, 0.004),
    n('Numpad', (m) => m.name.startsWith('FW_LOTUS_ID_NUMPAD'), 'smoke', 0.15, 0.004),
    n('Numpad frame', (m) => m.name === 'IFW70_ID_D_NUMKB_FRAME_RGB', 'blackPlastic', 0.12, 0.004),
    n('Keyboard frame', (m) => m.name === 'IFW70_ID_D_KB_FRAME', 'blackPlastic', 0.08, 0.004),
    n('Power button', (m, b) => b.min[0] > 0.15 && b.max[0] < 0.166 && b.min[2] > 0.023 && b.max[2] < 0.035, 'blackPlastic'),
    n('Status LED left', (m) => m.name === 'IFW70_ID_D_SIDELED_L', 'ledOff'),
    n('Status LED right', (m) => m.name === 'IFW70_ID_D_SIDELED_R', 'ledOff'),
    n('Touchpad', (m) => m.name === 'IFW70_ID_D_TPMYLAR', 'glass'),
    n('Feet', (m) => /FOOT/.test(m.name), 'rubber', 0.5),
    n('Vents', (m, b) => b.max[1] < -0.011 && b.size[1] < 0.003, 'blackPlastic', 0.04, 0.01),
    n('Top cover', (m) => /KBCAP|TP_PLATE|LOGUP_CAP|UMA_CAP/.test(m.name), 'aluminium', 0.06, 0.006),
    n('Bottom cover', (m) => /DDOOR/.test(m.name), 'aluminiumDark', 0.15, 0.004),
    n('Trim', () => true, 'blackPlastic', 0.5),
  ];
  // The lid hinges about the X axis through the hinge barrels.
  const hinge = [0, 0.001, 0.0055];
  const lidNames = new Set(['Display', 'Bezel', 'Lid', 'Camera LED', 'Webcam', 'Lid trim']);
  baseNodes.forEach((x) => lidNames.has(x.name) && (x.parent = 'Lid hinge'));
  const DURATION = 12, OPEN = -116 * (Math.PI / 180), T0 = 0.3, T1 = 2.4;
  const keys = [{ t: 0, angleX: 0 }];
  for (let i = 0; i <= 16; i++) {
    const u = i / 16;
    keys.push({ t: T0 + (T1 - T0) * u, angleX: OPEN * (u * u * (3 - 2 * u)) });
  }
  keys.push({ t: DURATION, angleX: OPEN });
  await writeGlb('framework-laptop-16.glb', { nodes: baseNodes, groups: [{ name: 'Lid hinge', translation: hinge }], animation: { name: 'Open lid', node: 'Lid hinge', keys } });
  const baseAll = merge(all.filter((m) => !cards.includes(m) && !/LOGO/.test(m.name)));
  info['framework-laptop-16'] = { ...box(baseAll), clip: 'Open lid', clipDuration: DURATION, lidOpen: [T0, T1] };

  // The card model: the first right-hand card, moved so its own origin is its centre.
  const sorted = cards.map((c) => ({ c, b: bounds(c) })).sort((a, b) => a.b.center[0] - b.b.center[0] || a.b.center[2] - b.b.center[2]);
  const proto = sorted.find((s) => s.b.center[0] > 0).c;
  await writeGlb('framework-expansion-card.glb', { nodes: [{ name: 'Card', part: proto, material: 'aluminium' }] });
  info['framework-expansion-card'] = { ...box(proto), slots: sorted.map((s) => ({ side: s.b.center[0] > 0 ? 'right' : 'left', min: s.b.min, max: s.b.max })) };
}

// ---------------------------------------------------------------------------------------------
// Adafruit MacroPad RP2040 kit (MIT): bottom plate, board, keyplate with switches, and keycaps.
{
  const all = readStep('Adafruit_CAD_Parts/5128 MacroPad RP2040 Kit/5128 MacroPad RP2040-Assembly.step').map((m) => transformed(m, Z_UP));
  const by = (pred) => all.filter(pred);
  const color = (m) => m.color ?? [0.35, 0.35, 0.35];
  const inBoard = (m) => m.path.includes('MacroPad 2040');
  // The board keeps the colours from the CAD file, one node per colour plus the OLED and encoder.
  const boardParts = by(inBoard);
  const oled = boardParts.filter((m) => m.name.startsWith('ZJY130'));
  const encoder = boardParts.filter((m) => m.name.startsWith('PEC11'));
  const pcb = boardParts.filter((m) => m.name === 'Board');
  const rest = boardParts.filter((m) => !oled.includes(m) && !encoder.includes(m) && !pcb.includes(m));
  const byColour = new Map();
  rest.forEach((m) => {
    const k = color(m).map((c) => c.toFixed(2)).join(',');
    if (!byColour.has(k)) byColour.set(k, { colour: color(m), parts: [] });
    byColour.get(k).parts.push(m);
  });
  const boardNodes = [
    { name: 'PCB', part: merge(pcb), material: 'pcbBlack', ratio: 0.5 },
    { name: 'OLED', part: merge(oled), material: 'glass' },
    { name: 'Encoder', part: merge(encoder), material: 'steel', ratio: 0.25 },
    ...[...byColour.values()].map((g, i) => ({ name: `Components ${i + 1}`, part: merge(g.parts), material: g.colour, ratio: 0.4 })),
  ];
  await writeGlb('macropad-board.glb', { nodes: boardNodes });
  info['macropad-board'] = box(merge(boardParts));

  const bottom = by((m) => m.path.includes('bottom plate'));
  const screws = by((m) => m.path.includes('hardware'));
  await writeGlb('macropad-bottom.glb', { nodes: [{ name: 'Bottom plate', part: merge(bottom), material: 'smoke' }, { name: 'Screws', part: merge(screws), material: 'steel', ratio: 0.3 }] });
  info['macropad-bottom'] = box(merge([...bottom, ...screws]));

  const plate = by((m) => m.path.includes('Keyplate'));
  const switches = by((m) => m.path.includes('Switches'));
  await writeGlb('macropad-keyplate.glb', { nodes: [{ name: 'Keyplate', part: merge(plate), material: 'pcbBlack' }, { name: 'Switches', part: merge(switches), material: 'smoke', ratio: 0.35 }] });
  info['macropad-keyplate'] = box(merge([...plate, ...switches]));

  // Keycaps on the switch stems, and a knob on the encoder shaft.
  const caps = switches.map((s) => {
    const b = bounds(s);
    const g = keycap(1, { height: 7.6 });
    g.rotateX(-Math.PI / 2); // z up → y up
    g.scale(mm, mm, mm);
    g.translate(b.center[0], b.max[1] - 0.0045, b.center[2]);
    return fromThree(g);
  });
  const eb = bounds(merge(encoder));
  const knobGeo = new THREE.CylinderGeometry(0.0072, 0.0078, 0.012, 48, 1);
  knobGeo.translate(eb.center[0], eb.max[1] - 0.0045, eb.center[2]);
  await writeGlb('macropad-keycaps.glb', { nodes: [{ name: 'Keycaps', part: merge(caps), material: 'frosted' }, { name: 'Knob', part: fromThree(knobGeo), material: 'aluminiumDark' }] });
  info['macropad-keycaps'] = box(merge([...caps, fromThree(knobGeo)]));
}

// ---------------------------------------------------------------------------------------------
// Open Source Sixty V2 keyboard (Apache 2.0): bottom case, plate with switches, top case, keycaps.
{
  const all = readStep('oss-keyboards/OPEN SOURCE SIXTYPERCENT V2.step');
  const plateRaw = all.find((m) => m.name === 'PLATE');
  // The plate is tilted (typing angle): fit its top plane z = a·y + b from upward faces.
  let sy = 0, sz = 0, syy = 0, syz = 0, cnt = 0;
  {
    const p = plateRaw.positions, ix = plateRaw.index;
    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3();
    let zmax = -Infinity;
    for (let i = 2; i < p.length; i += 3) zmax = Math.max(zmax, p[i]);
    for (let t = 0; t < ix.length; t += 3) {
      A.fromArray(p, ix[t] * 3); B.fromArray(p, ix[t + 1] * 3); C.fromArray(p, ix[t + 2] * 3);
      N.subVectors(B, A).cross(C.clone().sub(A)).normalize();
      if (N.z < 0.95) continue;
      for (const v of [A, B, C]) { sy += v.y; sz += v.z; syy += v.y * v.y; syz += v.y * v.z; cnt++; }
    }
  }
  const a = (cnt * syz - sy * sz) / (cnt * syy - sy * sy), b = (sz - a * sy) / cnt;
  const tilt = Math.atan(a);
  // Keys of the Tsangan 60% plate, row by row from the top (units).
  const rows = [
    [...Array(13).fill(1), 2],
    [1.5, ...Array(12).fill(1), 1.5],
    [1.75, ...Array(11).fill(1), 2.25],
    [2.25, ...Array(10).fill(1), 2.75],
    [1.5, 1, 1.5, 7, 1.5, 1, 1.5],
  ];
  const U = 19.05, ROW0 = -10.44; // first row centre (plate coordinates, mm)
  const caps = [], sws = [];
  rows.forEach((row) => {
    if (row.reduce((a, b) => a + b) !== 15) throw new Error('a 60% row is 15 units wide');
  });
  rows.forEach((row, r) => {
    let x = 0;
    for (const w of row) {
      const cx = x + (w * U) / 2, cy = ROW0 - r * U;
      x += w * U;
      const z = a * cy + b; // plate top under the key
      const place = new THREE.Matrix4().makeTranslation(cx, cy, z).multiply(new THREE.Matrix4().makeRotationX(tilt));
      const cap = keycap(w);
      cap.applyMatrix4(new THREE.Matrix4().multiplyMatrices(place, new THREE.Matrix4().makeTranslation(0, 0, 6.6)));
      caps.push(fromThree(cap));
      sws.push(transformed(switchHousing(), place));
    }
  });
  const kb = (parts) => parts.map((m) => transformed(m, Z_UP));
  const named = (n) => all.filter((m) => m.name === n);
  const topCase = [all[1]]; // the second, unplaced top case (all[2]) is a design variant
  const bottomCase = [...named('BOTTOM_V'), ...all.filter((m) => /Screw|WTUSBC|SM04B|Extruded|SHELL/.test(m.name))];
  await writeGlb('oss60-bottom.glb', { nodes: [{ name: 'Bottom case', part: merge(kb(bottomCase.slice(0, 1))), material: 'caseBlue', ratio: 0.5 }, { name: 'USB board', part: merge(kb(bottomCase.slice(1))), material: 'steel', ratio: 0.3 }] });
  info['oss60-bottom'] = box(merge(kb(bottomCase)));
  await writeGlb('oss60-plate.glb', { nodes: [{ name: 'Plate', part: merge(kb([plateRaw])), material: 'brass', ratio: 0.6 }, { name: 'Switches', part: merge(kb(sws)), material: 'smoke' }] });
  info['oss60-plate'] = box(merge(kb([plateRaw, ...sws])));
  await writeGlb('oss60-top.glb', { nodes: [{ name: 'Top case', part: merge(kb(topCase)), material: 'caseBlue', ratio: 0.6 }] });
  info['oss60-top'] = box(merge(kb(topCase)));
  await writeGlb('oss60-keycaps.glb', { nodes: [{ name: 'Keycaps', part: merge(kb(caps)), material: 'frosted' }] });
  info['oss60-keycaps'] = box(merge(kb(caps)));
  info['oss60-keycaps'].tiltDeg = (tilt * 180) / Math.PI;
}

writeFileSync(new URL('models.json', OUT), JSON.stringify(info, (k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v), 1) + '\n');
console.log('models.json written');
