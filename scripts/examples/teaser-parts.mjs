/**
 * Content for the Aster One teaser (scripts/examples/teaser.mjs): shader code, the Lottie unlock
 * animation and the screen states. Kept apart so the builder reads as a storyboard.
 */

/** The Aster mark: a four-pointed star (viewBox 24). */
export const STAR = 'M12 1C12.9 7.6 16.4 11.1 23 12C16.4 12.9 12.9 16.4 12 23C11.1 16.4 7.6 12.9 1 12C7.6 11.1 11.1 7.6 12 1Z';

export const SHADERS = {
  /**
   * The Earth's night side, on a cylindrical canvas (u = longitude, v = latitude): dark oceans,
   * continents from seamless noise, cities as warm clusters of light, thin cloud.
   */
  earth: `float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float n(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h(i), h(i + vec3(1, 0, 0)), f.x), mix(h(i + vec3(0, 1, 0)), h(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h(i + vec3(0, 0, 1)), h(i + vec3(1, 0, 1)), f.x), mix(h(i + vec3(0, 1, 1)), h(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++) { s += a * n(p); p *= 2.03; a *= 0.5; } return s; }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float lon = uv.x * 6.2832 + iTime * 0.004;
  vec3 p = vec3(cos(lon), sin(lon), (uv.y - 0.5) * 3.2) * 2.2;
  float land = smoothstep(0.5, 0.53, fbm(p));
  vec3 col = mix(vec3(0.004, 0.012, 0.035), vec3(0.012, 0.014, 0.018), land);
  float city = pow(fbm(p * 14.0 + 3.0), 4.0) * land;
  float spark = step(0.9, h(floor(p * 260.0))) * land * smoothstep(0.08, 0.2, city);
  col += vec3(1.0, 0.62, 0.28) * (smoothstep(0.1, 0.3, city) * 0.22 + spark * 0.9);
  float cloud = smoothstep(0.55, 0.8, fbm(p * 1.6 + vec3(0.0, 0.0, iTime * 0.01)));
  col = mix(col, vec3(0.06, 0.08, 0.12), cloud * 0.6);
  fragColor = vec4(col, 1.0);
}`,
  wallpaper: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float t = iTime * 0.18;
  float a = sin(uv.y * 3.0 + t * 2.0 + sin(uv.x * 4.0 - t)) * 0.5 + 0.5;
  float b = sin(uv.x * 2.5 - t * 1.6 + cos(uv.y * 5.0 + t)) * 0.5 + 0.5;
  vec3 deep = vec3(0.02, 0.03, 0.09);
  vec3 blue = vec3(0.18, 0.32, 0.95);
  vec3 violet = vec3(0.62, 0.28, 0.95);
  vec3 col = mix(deep, blue, smoothstep(0.35, 1.0, a) * (1.0 - uv.y * 0.6));
  col = mix(col, violet, smoothstep(0.55, 1.0, b) * 0.65 * uv.y);
  col += vec3(0.9, 0.8, 1.0) * pow(max(0.0, 1.0 - length((uv - vec2(0.5, 0.62)) * vec2(1.0, 0.5))), 6.0) * 0.35;
  fragColor = vec4(col, 1.0);
}`,
  haloSpin: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 p = fragCoord / iResolution.xy - 0.5;
  float a = atan(p.y, p.x);
  float head = mod(-iTime * 9.0, 6.2832);
  float d = mod(a - head + 6.2832, 6.2832);
  float tail = exp(-d * 1.4) + 0.12;
  vec3 col = mix(vec3(0.35, 0.5, 1.0), vec3(1.0), exp(-d * 6.0));
  fragColor = vec4(col * tail * 1.6, 1.0);
}`,
  traces: `float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 g = uv * vec2(72.0, 50.0);
  vec2 id = floor(g), f = fract(g);
  float r = h(id);
  bool horiz = h(vec2(id.y, 3.0)) < 0.5 == (r < 0.8);
  float d = horiz ? abs(f.y - 0.5) : abs(f.x - 0.5);
  float line = smoothstep(0.14, 0.04, d) * step(0.18, h(id + 7.3));
  float via = smoothstep(0.3, 0.18, length(f - 0.5)) * step(0.93, h(id + 2.1));
  float along = horiz ? id.x + f.x : id.y + f.y;
  float lane = horiz ? id.y : id.x + 40.0;
  float pulse = pow(fract(along * 0.035 - iTime * (0.35 + h(vec2(lane, 1.0)) * 0.5) + h(vec2(lane, 9.0))), 24.0);
  vec3 col = vec3(0.025, 0.04, 0.09);
  col += (line + via) * vec3(0.55, 0.42, 0.16) * 0.55;
  col += line * pulse * vec3(0.45, 0.75, 1.6) * 2.6;
  fragColor = vec4(col, 1.0);
}`,
  die: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 g = abs(fract(uv * 9.0) - 0.5);
  float line = smoothstep(0.47, 0.5, max(g.x, g.y));
  float wave = sin(length(uv - 0.5) * 22.0 - iTime * 5.0) * 0.5 + 0.5;
  vec3 col = vec3(0.08, 0.14, 0.4) * line * (0.4 + wave * 1.6);
  fragColor = vec4(col, 1.0);
}`,
  coil: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 p = fragCoord / iResolution.xy - 0.5;
  float r = length(p);
  float ring = sin(r * 70.0 - iTime * 8.0) * 0.5 + 0.5;
  vec3 col = mix(vec3(1.0, 0.45, 0.15), vec3(1.0, 0.85, 0.5), ring) * (0.35 + ring);
  fragColor = vec4(col, 1.0);
}`,
  /**
   * A real-looking circuit board, printed (lit by the scene): dark solder mask, copper traces and
   * pours showing faintly through it, vias, gold test pads, fiducials and silkscreen outlines.
   */
  pcb: `float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float box(vec2 p, vec2 c, vec2 s) { vec2 d = abs(p - c) - s; return max(d.x, d.y); }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 px = uv * vec2(1100.0, 700.0);
  vec3 mask = vec3(0.035, 0.07, 0.055);
  vec3 copper = vec3(0.09, 0.16, 0.11);
  // Fine traces on a 0.25 mm grid, with 45° jogs: lanes in bundles.
  vec2 g = px / 6.0;
  vec2 id = floor(g), f = fract(g);
  float r = h(floor(id / vec2(9.0, 1.0)));
  bool horiz = h(vec2(floor(id.y / 3.0), 5.0)) < 0.55;
  float lane = horiz ? id.y : id.x;
  float on = step(0.45, h(vec2(lane, floor((horiz ? id.x : id.y) / 14.0))));
  float d = horiz ? abs(f.y - 0.5) : abs(f.x - 0.5);
  float trace = smoothstep(0.22, 0.12, d) * on;
  // Copper pours: big soft areas a touch brighter, with a faint grain.
  float pour = smoothstep(0.62, 0.7, h(floor(px / 90.0))) * 0.6;
  vec3 col = mix(mask, copper, max(trace * 0.9, pour * 0.55));
  col *= 0.92 + 0.08 * h(floor(px * 0.7));
  // Vias: rings of tinned copper with a dark hole.
  vec2 vg = px / 22.0;
  vec2 vf = fract(vg) - 0.5;
  float via = step(0.82, h(floor(vg) + 3.1));
  float vr = length(vf * 22.0);
  col = mix(col, vec3(0.42, 0.4, 0.34), via * smoothstep(3.2, 2.6, vr) * smoothstep(1.0, 1.5, vr));
  col = mix(col, vec3(0.01), via * smoothstep(1.4, 1.0, vr));
  // Gold test pads, sparse, and two fiducials.
  vec2 tg = px / 48.0;
  vec2 tf = fract(tg) - 0.5;
  float tp = step(0.93, h(floor(tg) + 8.7)) * smoothstep(9.0, 7.5, length(tf * 48.0));
  col = mix(col, vec3(0.78, 0.6, 0.28), tp);
  for (int i = 0; i < 2; i++) {
    vec2 c = i == 0 ? vec2(60.0, 640.0) : vec2(1040.0, 60.0);
    float l = length(px - c);
    col = mix(col, vec3(0.8, 0.78, 0.72), smoothstep(7.0, 6.0, l));
    col = mix(col, mask, smoothstep(12.0, 11.0, l) * step(7.0, l));
  }
  // Silkscreen: thin off-white outlines of parts and pin-1 dots.
  vec2 sg = px / 70.0;
  vec2 sid = floor(sg);
  vec2 sc = (sid + 0.5) * 70.0;
  vec2 ss = vec2(10.0 + h(sid) * 18.0, 8.0 + h(sid + 1.0) * 12.0);
  float outline = abs(box(px, sc, ss)) < 0.9 ? 1.0 : 0.0;
  float has = step(0.72, h(sid + 5.0));
  col = mix(col, vec3(0.78, 0.8, 0.76), outline * has * 0.85);
  col = mix(col, vec3(0.78, 0.8, 0.76), has * smoothstep(2.4, 1.6, length(px - (sc - ss + 4.5))));
  fragColor = vec4(col, 1.0);
}`,
  /** Laser-etched marking texture on a chip lid: fine brushed grain. */
  etch: `float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float g = h(vec2(floor(fragCoord.y * 0.7), 1.0)) * 0.05;
  vec3 col = vec3(0.075, 0.078, 0.085) + g;
  col += smoothstep(0.03, 0.0, min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y))) * 0.05;
  fragColor = vec4(col, 1.0);
}`,
  /** Wire windings of the charging coil: dark gaps between turns, over the copper part (alpha). */
  windings: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 p = fragCoord / iResolution.xy - 0.5;
  float r = length(p) * 2.0;
  float turns = 26.0;
  float w = fract(r * turns + atan(p.y, p.x) / 6.2832);
  float gap = smoothstep(0.08, 0.0, w) + smoothstep(0.92, 1.0, w);
  float sheen = 0.5 + 0.5 * sin(w * 3.1416);
  vec3 col = mix(vec3(0.05, 0.025, 0.01), vec3(0.95, 0.55, 0.3) * sheen, 1.0 - gap);
  fragColor = vec4(col, 0.55 + 0.45 * gap);
}`,
  /** The satellite receiver's die: a tiny phased array whose cells light up in sweeps. */
  receiver: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 g = uv * 8.0;
  vec2 f = fract(g) - 0.5;
  float cell = smoothstep(0.32, 0.22, max(abs(f.x), abs(f.y)));
  float sweep = sin((floor(g.x) + floor(g.y)) * 0.8 - iTime * 6.0) * 0.5 + 0.5;
  vec3 col = vec3(0.1, 0.2, 0.55) * cell * (0.35 + sweep * 1.8);
  col += vec3(0.6, 0.8, 1.0) * pow(sweep, 8.0) * cell;
  fragColor = vec4(col, 1.0);
}`,
  /** Data flowing down the link: bright packets on a faint cone, see-through between them. */
  beam: `float h(float x) { return fract(sin(x * 91.7) * 43758.5453); }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float lanes = 48.0;
  float lane = floor(uv.x * lanes);
  float lx = fract(uv.x * lanes) - 0.5;
  float speed = 0.55 + h(lane) * 0.6;
  float y = fract(uv.y * 5.0 + iTime * speed * 1.6 + h(lane + 4.0));
  float packet = smoothstep(0.0, 0.02, y) * smoothstep(0.12, 0.02, y) * smoothstep(0.35, 0.05, abs(lx)) * step(0.35, h(lane + 7.0));
  float up = fract(uv.y * 2.0 - iTime * 0.4 + h(lane + 9.0));
  float back = smoothstep(0.0, 0.02, up) * smoothstep(0.06, 0.02, up) * smoothstep(0.3, 0.05, abs(lx)) * step(0.7, h(lane + 2.0));
  float rings = pow(sin(uv.y * 40.0 + iTime * 9.0) * 0.5 + 0.5, 30.0) * 0.35;
  float glow = 0.1 + rings;
  vec3 col = vec3(0.45, 0.65, 1.0) * (glow + packet * 1.2) + vec3(1.0, 0.85, 0.6) * back;
  float a = clamp(glow * 0.8 + packet + back, 0.0, 1.0);
  fragColor = vec4(col, a);
}`,
  /** Multi-layer insulation: crinkled gold foil, printed (the scene lights it). */
  foil: `float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float c = 0.0, a = 0.5;
  vec2 p = uv * 7.0;
  for (int i = 0; i < 5; i++) { c += a * abs(n(p) * 2.0 - 1.0); p = p * 2.1 + 3.7; a *= 0.5; }
  float crease = pow(1.0 - c, 4.0);
  vec3 dark = vec3(0.32, 0.2, 0.05), lite = vec3(1.0, 0.82, 0.42);
  vec3 col = mix(dark, lite, smoothstep(0.15, 0.85, c + crease * 0.6));
  float tape = step(0.97, fract(uv.y * 3.0)) + step(0.985, fract(uv.x * 2.0));
  col = mix(col, vec3(0.75, 0.75, 0.72), clamp(tape, 0.0, 1.0) * 0.8);
  fragColor = vec4(col, 1.0);
}`,
  /** Solar cells: dark blue-black cells, silver bus bars and fingers. */
  cells: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 g = uv * vec2(22.0, 8.0);
  vec2 f = fract(g);
  float gap = step(0.94, f.x) + step(0.92, f.y);
  float finger = step(0.96, fract(f.y * 10.0)) * 0.35 + step(0.985, fract(f.x * 3.0)) * 0.7;
  vec3 col = vec3(0.03, 0.05, 0.12) + vec3(0.05, 0.07, 0.16) * (1.0 - uv.y * 0.6);
  col = mix(col, vec3(0.6, 0.62, 0.66), clamp(finger, 0.0, 1.0));
  col = mix(col, vec3(0.75, 0.76, 0.78), clamp(gap, 0.0, 1.0));
  fragColor = vec4(col, 1.0);
}`,
  /** Light sweeping over solar cells. */
  sheen: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float s = pow(max(0.0, sin((uv.x + uv.y * 0.4) * 3.0 - iTime * 0.8)), 24.0);
  fragColor = vec4(vec3(0.8, 0.9, 1.0) * s, s * 0.6);
}`,
};

/** A Lottie animation for the screen: a ring draws itself, then a tick (face unlock). */
export const UNLOCK_LOTTIE = (() => {
  const T = (p = [0, 0], extra = {}) => ({ ty: 'tr', p: { a: 0, k: p }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 }, ...extra });
  const trim = (f0, f1) => ({
    ty: 'tm',
    s: { a: 0, k: 0 },
    e: { a: 1, k: [{ t: f0, s: [0], i: { x: [0.25], y: [1] }, o: { x: [0.6], y: [0] } }, { t: f1, s: [100] }] },
    o: { a: 0, k: 0 },
    m: 1,
    nm: 'Trim',
  });
  const layer = (ind, nm, shapes) => ({
    ddd: 0, ind, ty: 4, nm, sr: 1, ao: 0, ip: 0, op: 45, st: 0, bm: 0,
    ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [100, 100, 0] }, a: { a: 0, k: [0, 0, 0] }, s: { a: 0, k: [100, 100, 100] } },
    shapes,
  });
  const stroke = (c, w) => ({ ty: 'st', c: { a: 0, k: c }, o: { a: 0, k: 100 }, w: { a: 0, k: w }, lc: 2, lj: 2, nm: 'Stroke' });
  return JSON.stringify({
    v: '5.7.4', fr: 30, ip: 0, op: 45, w: 200, h: 200, nm: 'Unlock', ddd: 0, assets: [],
    layers: [
      layer(1, 'Tick', [
        { ty: 'gr', nm: 'Tick', it: [{ ty: 'sh', nm: 'Path', ks: { a: 0, k: { c: false, v: [[-19, 1], [-6, 14], [20, -13]], i: [[0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0]] } } }, stroke([1, 1, 1, 1], 6), T()] },
        trim(15, 27),
      ]),
      layer(2, 'Ring', [
        { ty: 'gr', nm: 'Ring', it: [{ ty: 'el', nm: 'Ellipse', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [96, 96] } }, stroke([0.56, 0.72, 1, 1], 5), T([0, 0], { r: { a: 0, k: -90 } })] },
        trim(0, 18),
      ]),
    ],
  });
})();
