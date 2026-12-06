/**
 * What a picture would show an agent, as measured text: where each object sits in the frame,
 * which way each Surface faces and whether something hides it, where every layer of a Surface
 * is drawn, what covers what, whether text is cut off, too small or low in contrast, and how
 * all of that changes over time. Agents used to take screenshot after screenshot to find this
 * out; a few hundred characters of measurements are cheaper and more exact than an image.
 *
 * Must run while the engine is posed at time t (inside renderFrames' frame callback), so the
 * camera, objects, clips and press animations are exactly what the render shows.
 */
import { groupTime } from '../content/generators/basic';
import * as THREE from 'three';
import { screenStack } from '../three/screenOverlay';
import { canvasCoverage, type Box } from '../three/coverage';
import type { Doc, Layer, Surface } from '../types';
import { engine } from '../three/engine';
import { BLEND, SurfaceCompositor, layerState } from '../content/compositor';
import { evaluateParams } from '../core/timeline';
import { rgba } from '../core/color';
import { applyCase, textStyle } from '../content/typography';
import { r2, type Line, type Moment } from './inspectFormat';
import { stateAt } from '../core/states';

export { formatInspection } from './inspectFormat';

/** Long side of the canvas layers are measured on (percent precision needs no more). */
const MEASURE = 200;
/** Alpha (0–255) above which a pixel counts as drawn, and as fully covering. */
const DRAWN = 24;
const OPAQUE = 230;
/** Text smaller than this many pixels on a 1080p frame is hard to read. */
const MIN_TEXT_PX = 9;

export interface InspectOptions {
  /** Only report these Surfaces' layers (names, case-insensitive). Empty: all in view. */
  surfaces?: string[];
  /** Frame aspect (width / height) the camera renders at. */
  aspect: number;
}


const pct = (v: number) => Math.round(v * 100);
const range = (a: number, b: number) => `${pct(a)}–${pct(b)}%`;
const q = (s: string) => `"${s.length > 40 ? `${s.slice(0, 39)}…` : s}"`;

function luminance(r: number, g: number, b: number) {
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

const median = (a: number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};

// ------------------------------------------------------------------ projection helpers

const v3 = new THREE.Vector3();

/** Projects a world point to frame fractions (0..1, top-left origin); null behind the camera. */
function toFrame(p: THREE.Vector3, cam: THREE.PerspectiveCamera): [number, number] | null {
  v3.copy(p).applyMatrix4(cam.matrixWorldInverse);
  if (v3.z > -cam.near) return null;
  v3.applyMatrix4(cam.projectionMatrix);
  return [(v3.x + 1) / 2, (1 - v3.y) / 2];
}

class Rect {
  x0 = Infinity;
  y0 = Infinity;
  x1 = -Infinity;
  y1 = -Infinity;
  add(x: number, y: number) {
    this.x0 = Math.min(this.x0, x);
    this.y0 = Math.min(this.y0, y);
    this.x1 = Math.max(this.x1, x);
    this.y1 = Math.max(this.y1, y);
  }
  get empty() {
    return this.x0 > this.x1;
  }
  /** Part inside the 0..1 frame (area fraction of the frame). */
  visibleArea() {
    const w = Math.max(0, Math.min(1, this.x1) - Math.max(0, this.x0));
    const h = Math.max(0, Math.min(1, this.y1) - Math.max(0, this.y0));
    return w * h;
  }
  /** Frame edges this rectangle crosses. */
  cut(): string[] {
    const out: string[] = [];
    const m = 0.002;
    if (this.x0 < -m) out.push('left');
    if (this.x1 > 1 + m) out.push('right');
    if (this.y0 < -m) out.push('top');
    if (this.y1 > 1 + m) out.push('bottom');
    return out;
  }
  text() {
    const c = (v: number) => Math.max(-0.5, Math.min(1.5, v));
    return `x ${range(c(this.x0), c(this.x1))} y ${range(c(this.y0), c(this.y1))}`;
  }
}

function isShown(o: THREE.Object3D | null): boolean {
  for (let n = o; n; n = n.parent) if (!n.visible) return false;
  return true;
}

const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1, (i >> 1) & 1, (i >> 2) & 1));

/** Screen rectangle and world box of an object's visible meshes. */
function objectExtent(model: THREE.Object3D, cam: THREE.PerspectiveCamera, hidden: Set<THREE.Mesh>) {
  const rect = new Rect();
  const world = new THREE.Box3();
  let behind = false;
  const p = new THREE.Vector3();
  const b = new THREE.Box3();
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || hidden.has(m) || !isShown(m)) return;
    const g = m.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    b.copy(g.boundingBox!);
    const size = b.getSize(new THREE.Vector3());
    for (const c of CORNERS) {
      p.set(b.min.x + c.x * size.x, b.min.y + c.y * size.y, b.min.z + c.z * size.z).applyMatrix4(m.matrixWorld);
      world.expandByPoint(p);
      const f = toFrame(p, cam);
      if (f) rect.add(f[0], f[1]);
      else behind = true;
    }
  });
  return { rect, world, behind };
}

// ------------------------------------------------------------------ surfaces in 3D

interface Tri {
  /** Corners and centre, local space. */
  pts: THREE.Vector3[];
  center: THREE.Vector3;
  /** Front-side unit normal (local) and area. */
  normal: THREE.Vector3;
  area: number;
}

const shapeCache = new WeakMap<THREE.BufferGeometry, Tri[]>();

/** Up to ~600 triangles spread over an overlay, with their front-side normals. */
function overlayShape(g: THREE.BufferGeometry): Tri[] {
  let out = shapeCache.get(g);
  if (out) return out;
  const pos = g.getAttribute('position');
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const nn = new THREE.Vector3();
  const index = g.getIndex();
  const tri = (index ? index.count : pos.count) / 3;
  const vi = (k: number) => (index ? index.getX(k) : k);
  out = [];
  const step = Math.max(1, Math.floor(tri / 600));
  for (let i = 0; i < tri; i += step) {
    const a = new THREE.Vector3().fromBufferAttribute(pos, vi(i * 3));
    const b = new THREE.Vector3().fromBufferAttribute(pos, vi(i * 3 + 1));
    const c = new THREE.Vector3().fromBufferAttribute(pos, vi(i * 3 + 2));
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    const area = n.length() / 2;
    if (area <= 0) continue;
    n.normalize();
    // Shading normals say which side is the front; winding is unreliable in exported models.
    if (nrm) {
      const sn = new THREE.Vector3().fromBufferAttribute(nrm, vi(i * 3)).add(nn.fromBufferAttribute(nrm, vi(i * 3 + 1))).add(nn.fromBufferAttribute(nrm, vi(i * 3 + 2)));
      if (sn.dot(n) < 0) n.negate();
    }
    out.push({ pts: [a, b, c], center: a.clone().add(b).add(c).divideScalar(3), normal: n, area });
  }
  shapeCache.set(g, out);
  return out;
}

const raycaster = new THREE.Raycaster();

interface SurfaceView {
  inView: boolean;
  rect: Rect;
  /** Angle between the Surface's normal and the direction to the camera (0 = straight on). */
  angle: number;
  /** Sample points hidden behind something else, and what hides them. */
  blocked: number;
  samples: number;
  blockers: Map<string, number>;
  /** Short side of the Surface on a 1080p frame, in pixels. */
  shortPx: number;
}

function meshLabel(mesh: THREE.Object3D): string {
  const ref = engine.refOf(mesh);
  const obj = ref ? engine.objectName(ref.object) : '';
  const name = mesh.name && !/^mesh_?\d*$/i.test(mesh.name) ? mesh.name : '';
  return [obj, name].filter(Boolean).join(' / ') || 'another part';
}

function surfaceView(surface: Surface, cam: THREE.PerspectiveCamera, aspect: number): SurfaceView {
  const rect = new Rect();
  const overlays = engine.surfaceOverlays(surface.id).filter((o) => isShown(o));
  // Per triangle: does it face the camera, and at what angle? (A Surface may wrap around a
  // part or cover both sides of a thin panel, so one average normal says little.)
  const facing: { c: THREE.Vector3; pts: THREE.Vector3[] }[] = [];
  const all: THREE.Vector3[] = [];
  let total = 0;
  let front = 0;
  let angleFront = 0;
  let angleAll = 0;
  const toCam = new THREE.Vector3();
  const wn = new THREE.Vector3();
  for (const o of overlays) {
    o.updateWorldMatrix(true, false);
    for (const t of overlayShape(o.geometry)) {
      const c = t.center.clone().applyMatrix4(o.matrixWorld);
      const pts = t.pts.map((p) => p.clone().applyMatrix4(o.matrixWorld));
      all.push(...pts);
      wn.copy(t.normal).transformDirection(o.matrixWorld);
      toCam.copy(cam.position).sub(c).normalize();
      const deg = (Math.acos(Math.max(-1, Math.min(1, wn.dot(toCam)))) * 180) / Math.PI;
      total += t.area;
      angleAll += deg * t.area;
      if (deg < 90) {
        front += t.area;
        angleFront += deg * t.area;
        facing.push({ c, pts });
      }
    }
  }
  const away = front <= total * 0.03;
  const angle = away ? angleAll / Math.max(1e-12, total) : angleFront / front;
  let behind = 0;
  const shown = away ? all : facing.flatMap((f) => f.pts);
  for (const p of shown) {
    const f = toFrame(p, cam);
    if (f) rect.add(f[0], f[1]);
    else behind++;
  }
  // Is something in front? Cast rays from the camera to points spread over the Surface.
  const blockers = new Map<string, number>();
  let blocked = 0;
  let samples = 0;
  const candidates = away ? [] : facing.map((f) => f.c);
  const step = Math.max(1, Math.floor(candidates.length / 24));
  // Its own part can't hide it (hits there are the Surface itself, at grazing angles too).
  const own = new Set(surface.parts.map((p) => engine.meshOf(p)));
  const targets = engine.meshes.filter((m) => isShown(m) && !engine.hiddenMeshes.has(m) && !own.has(m));
  const dir = new THREE.Vector3();
  for (let i = 0; i < candidates.length; i += step) {
    const p = candidates[i];
    const f = toFrame(p, cam);
    if (!f || f[0] < 0 || f[0] > 1 || f[1] < 0 || f[1] > 1) continue;
    samples++;
    dir.copy(p).sub(cam.position);
    const dist = dir.length();
    raycaster.set(cam.position, dir.divideScalar(dist));
    raycaster.far = dist;
    const hit = raycaster.intersectObjects(targets, false)[0];
    // The Surface lies on its own part: hits within a hair of the point are the Surface itself.
    if (hit && hit.distance < dist - Math.max(0.004, dist * 0.004)) {
      blocked++;
      const who = meshLabel(hit.object);
      blockers.set(who, (blockers.get(who) ?? 0) + 1);
    }
  }
  const inView = !rect.empty && rect.visibleArea() > 0 && behind < shown.length;
  const shortPx = Math.min((Math.min(1, rect.x1) - Math.max(0, rect.x0)) * 1080 * aspect, (Math.min(1, rect.y1) - Math.max(0, rect.y0)) * 1080);
  return { inView, rect, angle, blocked, samples, blockers, shortPx: Math.max(0, shortPx) };
}

// ------------------------------------------------------------------ layers on a surface

const measurers = new Map<string, SurfaceCompositor>();
let layerCanvas: CanvasRenderingContext2D | null = null;
let measureCtx: CanvasRenderingContext2D | null = null;
let stackCanvas: CanvasRenderingContext2D | null = null;

function ctx2d(c: CanvasRenderingContext2D | null, w: number, h: number) {
  const ctx = c ?? document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

const TEXT_KINDS = new Set(['label', 'text']);

function whyInactive(layer: Layer, t: number, duration: number): string {
  const s = layer.span;
  if (s && t < s.start) return `starts ${r2(s.start)} s`;
  if (s && t >= Math.min(s.end, duration)) return `ended ${r2(s.end)} s`;
  return layerState(layer, t, duration).visible ? 'opacity 0' : 'hidden';
}

interface LayerReport {
  lines: Line[];
  warnings: string[];
  /** Layers drawing something now. */
  showing: number;
}

const faceMasks = new WeakMap<THREE.Mesh[], { w: number; h: number; mask: Uint8Array }>();

/**
 * Which canvas pixels lie on the Surface's faces (1) and which on nothing (0): the canvas spans
 * the bounding box of the faces' UVs, so a rounded or cut-out part leaves canvas with no face.
 */
function faceMask(overlays: THREE.Mesh[], w: number, h: number): Uint8Array | null {
  if (!overlays.length) return null;
  const hit = faceMasks.get(overlays);
  if (hit && hit.w === w && hit.h === h) return hit.mask;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.beginPath();
  for (const o of overlays) {
    const geo = o.geometry as THREE.BufferGeometry;
    const uv = geo.getAttribute('uv');
    if (!uv) continue;
    const index = geo.getIndex();
    const count = index ? index.count : uv.count;
    for (let k = 0; k + 2 < count; k += 3) {
      for (let j = 0; j < 3; j++) {
        const i = index ? index.getX(k + j) : k + j;
        const x = uv.getX(i) * w;
        const y = (1 - uv.getY(i)) * h;
        if (j === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
    }
  }
  g.fill('nonzero');
  // Hairline gaps between neighbouring triangles are faces too.
  g.lineWidth = 1;
  g.strokeStyle = '#fff';
  g.stroke();
  const d = g.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  for (let k = 0; k < w * h; k++) mask[k] = d[k * 4 + 3] > 0 ? 1 : 0;
  faceMasks.set(overlays, { w, h, mask });
  return mask;
}

function surfaceLayers(surface: Surface, doc: Doc, t: number, aspect: number, shortPx: number, overlays: THREE.Mesh[] = []): LayerReport {
  const duration = doc.timeline.duration;
  const w = aspect >= 1 ? MEASURE : Math.max(8, Math.round(MEASURE * aspect));
  const h = aspect >= 1 ? Math.max(8, Math.round(MEASURE / aspect)) : MEASURE;
  let comp = measurers.get(surface.id);
  if (!comp) measurers.set(surface.id, (comp = new SurfaceCompositor(engine.media)));
  comp.resize(w, h);
  const stack = (stackCanvas = ctx2d(stackCanvas, w, h));
  const m = surface.material;
  if (m.baseOpacity > 0) {
    stack.fillStyle = rgba(m.baseColor, m.baseOpacity);
    stack.fillRect(0, 0, w, h);
  }
  const warnings: string[] = [];
  const inactive: string[] = [];
  const masks: (Uint8ClampedArray | null)[] = [];
  const layers = surface.layers;
  const lines = new Map<Layer, Line>();
  /** Readability problems, reported only if the layer isn't buried under others anyway. */
  const pending = new Map<Layer, string[]>();
  const later = (layer: Layer, msg: string) => pending.set(layer, [...(pending.get(layer) ?? []), msg]);
  /** Text too small to read, by layer: many of them (UI labels) are reported as one line. */
  const tiny = new Map<Layer, number>();
  const small: [Layer, number][] = [];
  let showing = 0;
  const where = `on ${q(surface.name)}`;
  layers.forEach((layer, i) => {
    masks.push(null);
    if (layers[i + 1]?.matte) return;
    const st = layerState(layer, t, duration);
    if (!st.visible || st.opacity <= 0) {
      inactive.push(`${layer.name} (${whyInactive(layer, t, duration)})`);
      return;
    }
    const below = TEXT_KINDS.has(layer.kind) ? stack.getImageData(0, 0, w, h).data : null;
    const lc = (layerCanvas = ctx2d(layerCanvas, w, h));
    comp!.drawLayer(lc, layers, i, t, duration, false);
    const px = lc.getImageData(0, 0, w, h).data;
    stack.globalCompositeOperation = BLEND[layer.blend] ?? 'source-over';
    stack.drawImage(lc.canvas, 0, 0);
    stack.globalCompositeOperation = 'source-over';
    const mask = new Uint8ClampedArray(w * h);
    const r = new Rect();
    let drawn = 0;
    for (let k = 0; k < w * h; k++) {
      const a = px[k * 4 + 3];
      mask[k] = a;
      if (a > DRAWN) {
        drawn++;
        r.add((k % w) / w, Math.floor(k / w) / h);
      }
    }
    masks[i] = mask;
    const kind = layer.assetId ? 'media' : layer.kind;
    const params = evaluateParams(layer.params, layer.tracks, t);
    const txt = typeof params.text === 'string' ? params.text : '';
    const label = `${q(layer.name)} ${kind}${txt && layer.name !== txt ? ` ${q(txt)}` : ''}`;
    const line: Line = { key: `L:${surface.id}:${layer.id}`, head: label, fields: [], indent: true, parent: `S:${surface.id}` };
    lines.set(layer, line);
    if (layer.kind === 'group') {
      const contents = doc.surfaces.find((x) => x.id === layer.group);
      line.fields.push(['group', contents ? `plays ${q(contents.name)} at ${r2(groupTime(params, st.localT))} s` : 'plays nothing (no contents)']);
    }
    if (!drawn) {
      // Blinking or pulsing lights are dark at some moments: check around t before calling it a problem.
      const lit = Array.from({ length: 24 }, (_, k) => (k % 2 ? -1 : 1) * 0.09 * (1 + (k >> 1))).some((dt) => {
        const tt = t + dt;
        if (tt < 0 || tt > duration) return false;
        const c = ctx2d(lc, w, h);
        comp!.drawLayer(c, layers, i, tt, duration, false);
        const d = c.getImageData(0, 0, w, h).data;
        for (let k = 3; k < d.length; k += 4) if (d[k] > DRAWN) return true;
        return false;
      });
      const why = lit ? 'dark now (lights up around it)' : layer.assetId ? 'draws nothing (media not loaded?)' : 'draws nothing (off the Surface or empty)';
      line.fields.push(['box', why]);
      if (!lit) warnings.push(`${label} ${where} is active but draws nothing visible`);
      return;
    }
    showing++;
    r.x1 += 1 / w;
    r.y1 += 1 / h;
    const full = r.x0 <= 0.01 && r.y0 <= 0.01 && r.x1 >= 0.99 && r.y1 >= 0.99;
    line.fields.push(['box', full ? 'full' : r.text()]);
    // Content where the Surface has no faces doesn't show (a logo left outside a "facing" subset).
    const faces = full ? null : faceMask(overlays, w, h);
    if (faces) {
      let on = 0;
      for (let k = 0; k < w * h; k++) if (mask[k] > DRAWN && faces[k]) on++;
      const share = on / drawn;
      if (share < 0.9) {
        line.fields.push(['faces', share < 0.05 ? 'off the faces: not shown' : `${pct(1 - share)}% off the faces`]);
        if (share < 0.6)
          warnings.push(
            `${label} ${where} draws ${share < 0.05 ? 'entirely' : `${pct(1 - share)}% of itself`} where the Surface has no faces (${r.text()} of its canvas), so ${share < 0.05 ? 'it does not show' : 'that part does not show'}. The canvas spans the box around the faces the Surface covers (a "facing" filter changes it): place it with place_on_mesh, or look at render_frame with surface ${q(surface.name)}`,
          );
      }
    }
    if (st.opacity < 0.99) line.fields.push(['opacity', `opacity ${r2(st.opacity)}`]);
    if (TEXT_KINDS.has(layer.kind)) {
      // Readability: size on screen and contrast with what is behind it.
      const size = typeof params.size === 'number' ? params.size / 100 : 0;
      // Labels size to the Surface's short side, text blocks to its height.
      const heightPx = aspect >= 1 ? shortPx : shortPx / aspect;
      const tall = Math.round(size ? size * (layer.kind === 'label' ? shortPx : heightPx) : (r.y1 - r.y0) * heightPx);
      if (shortPx > 0) {
        line.fields.push(['px', `${tall} px text`]);
        if (tall < MIN_TEXT_PX) tiny.set(layer, tall);
      }
      // Text as it lands (faded text over what is below), against what is below.
      let peak = 0;
      for (let k = 3; k < px.length; k += 4) peak = Math.max(peak, px[k]);
      const fg: number[] = [];
      const bg: number[] = [];
      let seeThrough = 0;
      for (let k = 0; k < w * h; k++) {
        const a = px[k * 4 + 3];
        if (a < peak * 0.8) continue;
        const ba = below![k * 4 + 3];
        if (ba < 128) {
          seeThrough++;
          continue;
        }
        const f = a / 255;
        const mixc = (j: number) => below![k * 4 + j] * (1 - f) + px[k * 4 + j] * f;
        fg.push(luminance(mixc(0), mixc(1), mixc(2)));
        bg.push(luminance(below![k * 4], below![k * 4 + 1], below![k * 4 + 2]));
      }
      if (seeThrough > fg.length) line.fields.push(['contrast', surface.screen ? 'over the picture' : 'over the bare model']);
      else if (fg.length && bg.length) {
        const a = median(fg);
        const b = median(bg);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        line.fields.push(['contrast', `contrast ${ratio.toFixed(1)}`]);
        if (ratio < 3 && peak >= 230) later(layer, `text ${label} ${where} has low contrast (${ratio.toFixed(1)}:1) against what is behind it`);
      }
      const ex = 2 / w;
      const ey = 2 / h;
      const edge = { left: r.x0 <= ex, right: r.x1 >= 1 - ex, top: r.y0 <= ey, bottom: r.y1 >= 1 - ey };
      // A label's width measured as it is drawn: faint anti-aliased edges don't decide it.
      if (layer.kind === 'label' && !Number(params.rotation)) {
        const m = (measureCtx ??= document.createElement('canvas').getContext('2d')!);
        const sizePx = (Number(params.size ?? 10) / 100) * Math.min(w, h);
        textStyle(m, params, sizePx, { weight: '600' });
        const tw = m.measureText(applyCase(String(params.text ?? ''), String(params.case ?? 'none'))).width;
        const x = (Number(params.x ?? 50) / 100) * w;
        const left = params.align === 'left' ? x : params.align === 'right' ? x - tw : x - tw / 2;
        if (left < 0) edge.left = true;
        if (left + tw > w) edge.right = true;
      }
      const edges = (Object.keys(edge) as (keyof typeof edge)[]).filter((k) => edge[k]);
      if (edges.length && !full) {
        line.fields.push(['edge', `touches ${edges.join('+')} edge`]);
        later(layer, `text ${label} ${where} reaches the ${edges.join(' and ')} edge: probably cut off`);
      }
    }
  });
  // Coverage: how much of each layer is hidden under opaque layers above it (normal blend).
  const cover = new Uint8ClampedArray(w * h);
  for (let i = layers.length - 1; i >= 0; i--) {
    const mask = masks[i];
    if (!mask) continue;
    let hid = 0;
    let drawn = 0;
    for (let k = 0; k < mask.length; k++) {
      if (mask[k] <= DRAWN) continue;
      drawn++;
      if (cover[k] >= OPAQUE) hid++;
    }
    const c = drawn ? hid / drawn : 0;
    const line = lines.get(layers[i]);
    if (line && c >= 0.02) line.fields.push(['covered', `${pct(c)}% under layers above`]);
    if (line && c >= 0.95) warnings.push(`${q(layers[i].name)} ${where} is hidden under the layers above it`);
    else {
      warnings.push(...(pending.get(layers[i]) ?? []));
      const tall = tiny.get(layers[i]);
      if (tall !== undefined) small.push([layers[i], tall]);
    }
    if ((layers[i].blend ?? 'normal') === 'normal') for (let k = 0; k < mask.length; k++) if (mask[k] > cover[k]) cover[k] = mask[k];
  }
  if (small.length >= 4) {
    small.sort((a, b) => a[1] - b[1]);
    const shown = small.slice(0, 3).map(([l]) => q(l.name)).join(', ');
    warnings.push(`${small.length} text layers ${where} are under ${MIN_TEXT_PX} px tall on a 1080p frame (smallest ~${small[0][1]} px: ${shown} and ${small.length - 3} more); fine for device-UI detail seen from afar, otherwise enlarge them or move the camera closer`);
  } else for (const [l, tall] of small.reverse()) warnings.push(`text ${q(l.name)} ${where} is only ~${tall} px tall on a 1080p frame (hard to read)`);
  const out = [...lines.values()];
  if (inactive.length) out.push({ key: `I:${surface.id}`, head: 'not showing', fields: [['list', inactive.join(', ')]], indent: true, parent: `S:${surface.id}` });
  return { lines: out, warnings, showing };
}

// ------------------------------------------------------------------ one moment

/**
 * What the frame shows behind the models: a grid of rays finds the floor, where it fades
 * into the background (the horizon band), the cyclorama's edge and the edges of ground
 * objects (plates, backdrops) that end inside the frame.
 */
function backgroundReport(doc: Doc, cam: THREE.PerspectiveCamera, aspect: number, hidden: Set<THREE.Mesh>): { line: Line | null; warnings: string[] } {
  const s = engine.stageShown ?? doc.scene;
  const floor = s.floor?.type ?? 'shadow';
  const stage = engine.stage;
  const owner = new Map<THREE.Object3D, { name: string; ground: boolean }>();
  const meshes: THREE.Mesh[] = [];
  for (const o of doc.objects) {
    const e = engine.objects.get(o.id);
    if (!e?.model || o.source.kind === 'group' || !isShown(e.root)) continue;
    e.model.traverseVisible((m) => {
      if (!(m as THREE.Mesh).isMesh || hidden.has(m as THREE.Mesh)) return;
      meshes.push(m as THREE.Mesh);
      owner.set(m, { name: o.name, ground: !!o.ground });
    });
  }
  const grounds = doc.objects.some((o) => o.ground);
  if (floor === 'shadow' && !grounds) return { line: null, warnings: [] };
  const cols = 32;
  const rows = Math.max(8, Math.min(32, Math.round(cols / aspect)));
  // Per cell: 'm' model, 'g:<name>' ground object, 'f' floor, 'h' fading floor, 'b' background.
  const grid: string[][] = [];
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  for (let r = 0; r < rows; r++) {
    const row: string[] = [];
    for (let c = 0; c < cols; c++) {
      ndc.set(((c + 0.5) / cols) * 2 - 1, 1 - ((r + 0.5) / rows) * 2);
      ray.setFromCamera(ndc, cam);
      const hit = ray.intersectObjects(meshes, false)[0];
      const f = stage?.floorHit(ray) ?? null;
      const fd = f ? f.point.distanceTo(ray.ray.origin) : Infinity;
      if (hit && hit.distance < fd) {
        const who = owner.get(hit.object);
        row.push(who?.ground ? `g:${who.name}` : 'm');
      } else row.push(!f || f.alpha < 0.1 ? 'b' : f.alpha > 0.9 ? 'f' : 'h');
    }
    grid.push(row);
  }
  const at = (r: number) => Math.round(((r + 0.5) / rows) * 100);
  const fields: [string, string][] = [];
  const warnings: string[] = [];
  const rowsWith = (test: (k: string) => boolean) => grid.map((row, r) => (row.some(test) ? r : -1)).filter((r) => r >= 0);
  const span = (rs: number[]) => `${at(rs[0])}–${at(rs[rs.length - 1])}%`;
  const fade = rowsWith((k) => k === 'h');
  const back = rowsWith((k) => k === 'b');
  const solid = rowsWith((k) => k === 'f');
  if (floor !== 'shadow') {
    if (solid.length) fields.push(['floor', `${floor} floor from ${at(solid[0])}% down`]);
    if (fade.length && floor === 'infinite') fields.push(['horizon', `fades into the background ${span(fade)} from the top`]);
    if (back.length) fields.push(['backdrop', `background shows ${span(back)} from the top`]);
    // A floor that differs from the background where it fades out shows as a band.
    if (floor === 'infinite' && fade.length && back.length && s.background !== 'transparent') {
      const fc = new THREE.Color(s.floor?.color ?? (s.background === 'gradient' ? s.color2 : s.color));
      const y = fade[0] / rows;
      const bc = s.background === 'gradient' ? new THREE.Color(s.color2).lerp(new THREE.Color(s.color), 1 - y) : new THREE.Color(s.color);
      const d = Math.max(...(['r', 'g', 'b'] as const).map((k) => Math.abs(fc[k] - bc[k])));
      if (d > 0.04) warnings.push(`the infinite floor (#${fc.getHexString()}) meets a different background colour (#${bc.getHexString()}) ${span(fade)} from the top, which shows as a horizon band. Leave floor.color unset to match the background, set it to the background colour there, or frame tighter`);
    }
    if (floor === 'cyclorama') {
      // The wall's edge: solid floor right next to background.
      const edge = grid.some((row, r) => row.some((k, c) => k === 'f' && [grid[r - 1]?.[c], row[c - 1], row[c + 1]].includes('b')));
      if (edge) {
        fields.push(['edge', 'cyclorama edge in frame']);
        warnings.push(`the cyclorama's edge is in frame (${span(back)} from the top shows the background past it); frame tighter, raise the camera target or use the infinite floor`);
      }
    }
  }
  // Ground objects (plates, backdrops) whose edge lies inside the frame.
  const edges = new Map<string, number[]>();
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const k = grid[r][c];
      if (!k.startsWith('g:')) continue;
      const near = [grid[r - 1]?.[c], grid[r + 1]?.[c], grid[r][c - 1], grid[r][c + 1]];
      if (!near.some((n) => n === 'b' || n === 'f' || n === 'h')) continue;
      const box = edges.get(k) ?? [c, r, c, r];
      edges.set(k, [Math.min(box[0], c), Math.min(box[1], r), Math.max(box[2], c), Math.max(box[3], r)]);
    }
  for (const [k, [c0, r0, c1, r1]] of edges) {
    const name = k.slice(2);
    const where = `x ${Math.round((c0 / cols) * 100)}–${Math.round(((c1 + 1) / cols) * 100)}% y ${Math.round((r0 / rows) * 100)}–${Math.round(((r1 + 1) / rows) * 100)}%`;
    fields.push([`g:${name}`, `edge of ${q(name)} at ${where}`]);
    warnings.push(`the edge of ground object ${q(name)} shows in frame (${where}); scale it up, frame tighter, or use an infinite floor or cyclorama instead`);
  }
  if (!fields.length) return { line: null, warnings };
  return { line: { key: 'bg', head: 'background', fields }, warnings };
}
/** Everything measurable at the engine's current pose (time t). */
export function inspectMoment(doc: Doc, t: number, opts: InspectOptions): Moment {
  const cam = engine.camera;
  if (!cam) throw new Error('Renderer not ready');
  cam.updateMatrixWorld();
  engine.pivot.updateMatrixWorld(true);
  const lines: Line[] = [];
  const warnings: string[] = [];
  const pose = engine.currentPose();
  const v = (a: number[]) => `(${a.map(r2).join(', ')})`;
  lines.push({ key: 'cam', head: 'camera', fields: [['pos', v(pose.position)], ['target', `→ ${v(pose.target)}`], ['fov', `fov ${Math.round(pose.fov)}`]] });

  // Objects: where they are in the frame and in the scene.
  const boxes: { name: string; box: THREE.Box3 }[] = [];
  const hidden = engine.hiddenMeshes;
  for (const o of doc.objects) {
    const e = engine.objects.get(o.id);
    const group = o.source.kind === 'group';
    const members = group ? doc.objects.filter((m) => m.parent === o.id).map((m) => q(m.name)) : [];
    const line: Line = { key: `O:${o.id}`, head: group ? `group ${q(o.name)} of ${members.join(', ') || 'nothing'}` : `object ${q(o.name)}`, fields: [] };
    lines.push(line);
    if (!e?.model) {
      line.fields.push(['state', 'not loaded']);
      continue;
    }
    if (!isShown(e.root)) {
      line.fields.push(['state', 'hidden']);
      continue;
    }
    // A group's extent is its members'.
    const { rect, world, behind } = objectExtent(group ? e.root : e.model, cam, hidden);
    if (world.isEmpty()) continue;
    // Floors and backdrops sit below and around everything on purpose; a group overlaps its members.
    if (!o.ground && !group) boxes.push({ name: o.name, box: world });
    const area = rect.empty ? 0 : rect.visibleArea();
    if (!area) line.fields.push(['frame', 'out of frame']);
    else {
      line.fields.push(['frame', `${rect.text()} (${Math.max(1, pct(area))}%)`]);
      const cut = rect.cut();
      // Close-ups cut objects off on purpose: reported, not a problem.
      if (cut.length || behind) line.fields.push(['cut', `cut off ${behind ? 'by the camera' : cut.join('+')}`]);
    }
    line.fields.push(['box', `box x ${r2(world.min.x)}…${r2(world.max.x)} y ${r2(world.min.y)}…${r2(world.max.y)} z ${r2(world.min.z)}…${r2(world.max.z)}`]);
    const size = world.getSize(new THREE.Vector3());
    const tol = Math.max(0.005, size.y * 0.01);
    if (world.min.y < -tol && !o.ground) {
      line.fields.push(['floor', `${r2(-world.min.y)} below the floor`]);
      warnings.push(`object ${q(o.name)} sinks ${r2(-world.min.y)} below the floor`);
    }
  }
  // Boxes that overlap (fine for a card in its slot; a hint when things collide).
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].box;
      const b = boxes[j].box;
      if (!a.intersectsBox(b)) continue;
      const vol = (x: THREE.Box3) => {
        const s = x.getSize(v3);
        return Math.max(1e-9, s.x * s.y * s.z);
      };
      const share = vol(a.clone().intersect(b)) / Math.min(vol(a), vol(b));
      if (share < 0.01) continue;
      lines.push({ key: `X:${boxes[i].name}:${boxes[j].name}`, head: `boxes of ${q(boxes[i].name)} and ${q(boxes[j].name)} overlap`, fields: [['share', `${pct(share)}% of the smaller`]] });
    }

  const cue = doc.captions?.burnIn ? doc.captions.cues.find((c) => t >= c.start && t < c.end) : null;
  if (cue) lines.push({ key: 'cc', head: 'caption', fields: [['text', q(cue.text.replace(/\n/g, ' / '))]] });
  const bg = backgroundReport(doc, cam, opts.aspect, hidden);
  if (bg.line) lines.push(bg.line);
  warnings.push(...bg.warnings);

  // Surfaces: placement on screen, facing, obstruction, then their layers.
  const only = (opts.surfaces ?? []).map((s) => s.toLowerCase());
  for (const s of doc.surfaces) {
    if (only.length && !only.includes(s.name.toLowerCase())) continue;
    // A state isn't drawn itself: where it plays is reported on those Surfaces.
    if (s.state) continue;
    if (s.screen) {
      // Drawn over the frame: always in view, 1080 px on the short side of the frame.
      const line: Line = { key: `S:${s.id}`, head: `screen surface ${q(s.name)}`, fields: [['frame', s.visible ? 'over the frame' : 'hidden']] };
      lines.push(line);
      const stack = s.visible ? screenStack([s], opts.aspect, (n, anchor, occlude) => engine.locate(doc, n, cam, anchor, occlude)) : null;
      if (!stack) continue;
      const rep = surfaceLayers(stack, doc, t, opts.aspect, 1080);
      lines.push(...rep.lines);
      warnings.push(...rep.warnings);
      continue;
    }
    const on = engine.objectName(s.parts[0]?.object ?? engine.main?.id ?? '');
    const name = `surface ${q(s.name)}${doc.objects.length > 1 && on ? ` on ${q(on)}` : ''}`;
    const line: Line = { key: `S:${s.id}`, head: name, fields: [] };
    lines.push(line);
    const playing = s.plays?.length ? stateAt(doc, s, t) : null;
    if (playing) line.fields.push(['state', `state ${q(playing.name)}`]);
    if (!s.visible) {
      line.fields.push(['frame', 'hidden']);
      continue;
    }
    const view = surfaceView(s, cam, opts.aspect);
    if (!view.inView) {
      line.fields.push(['frame', 'out of frame']);
      if (only.length) warnings.push(`${name} is out of frame`);
      continue;
    }
    line.fields.push(['frame', view.rect.text()]);
    const angle = Math.round(view.angle);
    const away = angle > 92;
    if (away) {
      line.fields.push(['angle', `faces away (${angle}°)`]);
      if (only.length) warnings.push(`${name} faces away from the camera`);
    } else {
      line.fields.push(['angle', `${angle}°${angle > 70 ? ' (steep)' : ''}`]);
      line.fields.push(['px', `${Math.round(view.shortPx)} px`]);
    }
    const cut = view.rect.cut();
    if (cut.length) line.fields.push(['cut', `cut off ${cut.join('+')}`]);
    const share = view.samples ? view.blocked / view.samples : 0;
    const who = [...view.blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([n]) => q(n)).join(', ');
    if (!away && share > 0) line.fields.push(['hidden', `${pct(share)}% hidden by ${who}`]);
    if (away) continue;
    // Parts lying on top of the Surface (a bezel over the glass) hide part of the canvas from every angle.
    const cover = canvasCoverage(engine, engine.surfaceOverlays(s.id), new Set(s.parts.map((p) => engine.meshOf(p))));
    const covered = cover.samples ? cover.covered / cover.samples : 0;
    if (covered >= 0.03) {
      const by = [...cover.by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([m]) => q(meshLabel(m))).join(', ');
      const lo = (x: number) => (x < 3 ? 0 : Math.floor(x));
      const hi = (x: number) => (x > 97 ? 100 : Math.ceil(x));
      const box = (b: Box) => `x ${lo(b.x0)}–${hi(b.x1)}% y ${lo(b.y0)}–${hi(b.y1)}%`;
      const v = cover.visible;
      // The window that stays visible, when the cover is along the edges (a bezel); else where the cover is.
      const edge = v && (v.x1 - v.x0) * (v.y1 - v.y0) < 8500;
      const region = !v ? 'no canvas visible' : edge ? `canvas visible ${box(v)}` : `covered canvas ${box(cover.hidden!)}`;
      line.fields.push(['covered', `${pct(covered)}% under ${by}; ${region}`]);
      if (covered >= 0.1) warnings.push(`${name}: ${pct(covered)}% of its canvas lies under ${by} (${region}). ${edge ? 'Keep content inside, or fit the canvas to it with "uv": { "fit": "visible" }' : 'Keep content clear of it'}`);
    }
    const vis = engine.surfaceVisual(s.id);
    const aspect = vis ? vis.compositor.canvas.width / Math.max(1, vis.compositor.canvas.height) : 1;
    const rep = surfaceLayers(s, doc, t, aspect || 1, view.shortPx, engine.surfaceOverlays(s.id));
    // Hidden is only a problem while it shows something.
    if (share >= 0.25 && rep.showing) warnings.push(`${name} is ${pct(share)}% hidden behind ${who} while it shows content`);
    lines.push(...rep.lines);
    warnings.push(...rep.warnings);
  }
  return { t, lines, warnings };
}

/**
 * Where an object or Surface (by name, case-insensitive) sits in the frame at the engine's
 * current pose, as frame fractions (top-left origin); the whole frame for a screen Surface.
 * Null when nothing has that name or it is out of view.
 */
export function regionOf(doc: Doc, name: string, aspect: number): { x0: number; y0: number; x1: number; y1: number } | null {
  const cam = engine.camera;
  if (!cam) return null;
  cam.updateMatrixWorld();
  engine.pivot.updateMatrixWorld(true);
  const key = name.toLowerCase();
  const s = doc.surfaces.find((x) => x.name.toLowerCase() === key);
  let rect: Rect | null = null;
  if (s?.screen) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  if (s) {
    const view = surfaceView(s, cam, aspect);
    if (view.inView) rect = view.rect;
  } else {
    const o = doc.objects.find((x) => x.name.toLowerCase() === key);
    const e = o && engine.objects.get(o.id);
    if (e?.model) rect = objectExtent(o!.source.kind === 'group' ? e.root : e.model, cam, engine.hiddenMeshes).rect;
  }
  if (!rect || rect.empty || !rect.visibleArea()) return null;
  const c = (v: number) => Math.max(0, Math.min(1, v));
  return { x0: c(rect.x0), y0: c(rect.y0), x1: c(rect.x1), y1: c(rect.y1) };
}
