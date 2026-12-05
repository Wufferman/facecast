/**
 * Builds the "teaser" example: a product teaser for Aster One, a made-up phone
 * (scripts/examples/phone-models.mjs). The phone wakes in the dark, pulls itself apart layer by layer,
 * puts itself back together, shows its screen in use, fires its camera and ends on a title card.
 * It uses the motion features of facecast throughout: object keyframes, parenting, the insertion
 * helper (in both directions), camera moves and clips, motion presets, physical presses, touches,
 * masks, media (video, Lottie), an uploaded font, a synthesized soundtrack with audio reactions,
 * and scenes that blend into each other.
 *
 * Writes public/samples/teaser.facecast and records docs/examples/teaser.gif.
 *
 *   npm run build && node scripts/examples/teaser.mjs
 *
 * SHEET=out.png renders a contact sheet instead of the GIF (TIMES=1,2,3 picks the times).
 */
import { readFileSync } from 'node:fs';
import { withEditor, saveProject, recordGif, contactSheet } from './lib.mjs';

const FILE = 'teaser.facecast';
/** The Aster mark: a four-pointed star (viewBox 24). */
const STAR = 'M12 1C12.9 7.6 16.4 11.1 23 12C16.4 12.9 12.9 16.4 12 23C11.1 16.4 7.6 12.9 1 12C7.6 11.1 11.1 7.6 12 1Z';
const asset = (name) => readFileSync(new URL(`./assets/${name}`, import.meta.url)).toString('base64');


// ------------------------------------------------------------------------------------------------
// A Lottie animation for the screen: a ring draws itself, then a tick (face unlock).
const UNLOCK_LOTTIE = (() => {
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

// ------------------------------------------------------------------------------------------------

/** Runs in the editor page. */
async function buildProject({ fonts, lottie, STAR }) {
  const f = window.__facecast;
  const A = f.actions;
  const X = window.__ex;
  const D = 34;
  const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  // ---------------------------------------------------------------------------- the phone's parts
  A.newProject();
  await X.addModel('aster-frame.glb', 'Aster One');
  const ids = {};
  const PARTS = [
    ['glass', 'Cover glass'],
    ['display', 'Display'],
    ['board', 'Logic board'],
    ['battery', 'Battery'],
    ['coil', 'Charging coil'],
    ['back', 'Back glass'],
    ['camera', 'Camera'],
  ];
  for (const [key, name] of PARTS) {
    ids[key] = await X.addModel(`aster-${key}.glb`, name);
    X.place(ids[key]);
  }
  f.playhead.setState({ playing: false, time: 0 });

  // ---------------------------------------------------------------------------- media and fonts
  A.addFont(new File([fromB64(fonts.semibold)], 'InterDisplay-SemiBold.woff2', { type: 'font/woff2' }));
  A.addFont(new File([fromB64(fonts.light)], 'InterDisplay-Light.woff2', { type: 'font/woff2' }));
  const video = await recordViewfinder();

  // ---------------------------------------------------------------------------- soundtrack
  const T = {
    haloOn: 0.4,
    power: 4.55,
    wake: 4.7,
    split: 8.0,
    join: 14.7,
    seated: 16.3,
    unlock: 17.25,
    home: 18.3,
    tapCamera: 19.5,
    shutter: 20.7,
    swipe: 21.6,
    widgets: 22.1,
    notify: 23.0,
    volume: 24.0,
    action: 25.75,
    finale: 29.0,
  };
  await A.setSoundtrack(await soundtrack(T, D), 'Aster One teaser');

  // ---------------------------------------------------------------------------- the setup
  const { docToSetup } = await f.setup();
  const setup = docToSetup(f.doc());
  setup.name = 'Aster One teaser';
  setup.timeline = { duration: D, fps: 30, loop: true };
  setup.scene = {
    ...setup.scene,
    background: 'gradient',
    color: '#151a26',
    color2: '#020203',
    envIntensity: 0.75,
    exposure: 1.05,
    shadow: true,
    bloom: { enabled: true, strength: 0.85, radius: 0.55, threshold: 1.0 },
  };

  // Every part hangs on the frame, so turning the frame turns the whole phone.
  const R = (t, v, ease = 'easeInOut') => ({ t, v, ease });
  for (const o of setup.objects) {
    if (o.name === 'Aster One') {
      o.keyframes = {
        ry: [R(0, 200), R(2.4, 200), R(5.8, 340), R(7, 336), R(16.4, 336), R(17.2, 352), R(24.9, 356), R(25.7, 520), R(28.9, 524), R(29.9, 706), R(D, 714)],
      };
    } else o.parent = 'Aster One';
  }

  const sans = 'InterDisplay-SemiBold.woff2', thin = 'InterDisplay-Light.woff2';
  const span = (start, end, fadeIn = 0.2, fadeOut = 0.2) => ({ start, end, fadeIn, fadeOut });
  const appIcon = (i, x, y, color, icon, start) => [
    { name: `App ${i}`, kind: 'shape', params: { shape: 'rect', x, y, w: 17, h: 17, radius: 26, fill: color }, span: span(start, T.widgets - 0.5, 0, 0.25), motion: [{ type: 'pop-in', duration: 0.35, delay: i * 0.035, x, y }] },
    { name: `App ${i} glyph`, kind: 'icon', params: { icon, x, y, size: 9, color: '#ffffff', weight: 2.2 }, span: span(start, T.widgets - 0.5, 0, 0.25), motion: [{ type: 'pop-in', duration: 0.35, delay: i * 0.035 + 0.05, x, y }] },
  ];
  const apps = [
    ['#ff6b6b', 'message'], ['#4dabf7', 'mail'], ['#ffd43b', 'sun'], ['#69db7c', 'phone'],
    ['#845ef7', 'music'], ['#ff922b', 'calendar'], ['#20c997', 'location'], ['#f06595', 'heart'],
    ['#748ffc', 'cloud'], ['#ced4da', 'settings'], ['#fab005', 'star'], ['#63e6be', 'clock'],
  ];
  const cols = [17, 39, 61, 83];
  const homeLayers = [
    ...apps.flatMap(([c, icon], i) => appIcon(i, cols[i % 4], 22 + Math.floor(i / 4) * 12, c, icon, T.home)),
    { name: 'Dock', kind: 'shape', params: { shape: 'rect', x: 50, y: 89, w: 92, h: 24, radius: 30, fill: '#ffffff1f' }, span: span(T.home, T.widgets - 0.5, 0.3, 0.25), motion: [{ type: 'slide-in', direction: 'up', duration: 0.45 }] },
    ...[['#2f9e44', 'phone'], ['#1c7ed6', 'search'], ['#e8590c', 'music'], ['#212529', 'camera']].flatMap(([c, icon], i) => appIcon(12 + i, cols[i], 89, c, icon, T.home + 0.15)),
  ];
  const CAM = { x: cols[3], y: 89 }; // the camera app's icon

  const screenLayers = [
    // Wake: a circular reveal of the live wallpaper (a mask), a logo that draws itself, the name.
    { name: 'Reveal', kind: 'shape', params: { shape: 'ellipse', x: 50, y: 50, w: 0, h: 0, fill: '#ffffff' }, keyframes: { 'p.w': [R(T.wake, 0, 'easeOut'), R(T.wake + 1.1, 260)], 'p.h': [R(T.wake, 0, 'easeOut'), R(T.wake + 1.1, 260)] } },
    {
      name: 'Wallpaper',
      kind: 'shader',
      matte: 'alpha',
      params: {
        code: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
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
      },
      span: span(T.wake, D, 0, 0),
      audio: [{ band: 'bass', target: 'scale', min: 1, max: 1.04 }],
    },
    {
      name: 'Logo',
      kind: 'path',
      params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 46, w: 34, h: 34, fill: '#ffffff', stroke: '#ffffff', strokeWidth: 0.35, draw: 0, glow: 1.2 },
      span: span(T.wake + 0.3, 7.5, 0, 0.4),
      keyframes: { 'p.draw': [R(T.wake + 0.3, 0, 'easeInOut'), R(T.wake + 1.6, 100)] },
      motion: [{ type: 'breathe', delay: 1.8, speed: 0.5, amount: 0.06, x: 50, y: 46 }],
    },
    { name: 'Name', kind: 'label', params: { text: 'Aster One', x: 50, y: 60, size: 11, font: sans, weight: '600', color: '#ffffff', spacing: 0.02 }, span: span(T.wake + 1.4, 7.5, 0.5, 0.4), motion: [{ type: 'slide-in', direction: 'up', duration: 0.7, amount: 0.3 }] },

    // Lock screen while the phone comes apart.
    { name: 'Clock', kind: 'label', params: { text: '9:41', x: 50, y: 20, size: 30, font: thin, weight: '300', color: '#ffffff' }, span: span(7.5, T.unlock + 0.6, 0.6, 0.3), motion: [{ type: 'slide-in', direction: 'down', duration: 0.8, amount: 0.2 }] },
    { name: 'Date', kind: 'label', params: { text: 'Saturday, December 5', x: 50, y: 11, size: 5.2, font: sans, weight: '600', color: '#ffffffcc' }, span: span(7.7, T.unlock + 0.6, 0.6, 0.3) },
    { name: 'Lock', kind: 'icon', params: { icon: 'lock', x: 50, y: 4.5, size: 5, color: '#ffffffcc' }, span: span(7.7, T.unlock, 0.4, 0.15) },
    { name: 'Unlock', kind: 'lottie', asset: 'unlock.json', params: { start: 0, speed: 1, loop: false }, fit: 'fit', span: span(T.unlock, T.home + 0.1, 0.1, 0.2), motion: [{ type: 'shrink-out', duration: 0.3 }] },

    // Home screen: icons pop in one after another; a finger taps the camera.
    { name: 'Status', kind: 'label', params: { text: '9:41', x: 12, y: 3, size: 4.4, font: sans, weight: '600', align: 'left' }, span: span(T.home, D, 0.3, 0) },
    { name: 'Battery icon', kind: 'icon', params: { icon: 'battery', x: 88, y: 3, size: 6, color: '#ffffff' }, span: span(T.home, D, 0.3, 0) },
    { name: 'Wifi icon', kind: 'icon', params: { icon: 'wifi', x: 78, y: 3, size: 5, color: '#ffffff' }, span: span(T.home, D, 0.3, 0) },
    ...homeLayers,
    { name: 'Tap camera', kind: 'touch', params: { x: CAM.x, y: CAM.y, at: 0.25, hold: 0.12, size: 16 }, span: span(T.tapCamera - 0.25, T.tapCamera + 0.7, 0, 0) },

    // Camera app: the viewfinder video inside a rounded rectangle (a mask), a shutter button.
    { name: 'Camera bg', kind: 'solid', params: { color: '#000000' }, span: span(T.tapCamera + 0.1, T.swipe + 0.45, 0, 0), motion: [{ type: 'zoom-in', duration: 0.4, x: CAM.x, y: CAM.y }, { type: 'slide-out', direction: 'up', duration: 0.4 }] },
    { name: 'Viewfinder mask', kind: 'shape', params: { shape: 'rect', x: 50, y: 45, w: 100, h: 134, radius: 4, fill: '#ffffff' }, span: span(T.tapCamera + 0.1, T.swipe + 0.45, 0, 0), motion: [{ type: 'zoom-in', duration: 0.4, x: CAM.x, y: CAM.y }, { type: 'slide-out', direction: 'up', duration: 0.4 }] },
    { name: 'Viewfinder', kind: 'video', asset: video, matte: 'alpha', fit: 'fill', params: { start: 0, speed: 1, loop: true }, span: span(T.tapCamera + 0.1, T.swipe + 0.45, 0, 0) },
    { name: 'Grid', kind: 'pattern', params: { pattern: 'grid', color1: '#ffffff30', color2: '#00000000', cells: 3, thickness: 0.02, angle: 0 }, span: span(T.tapCamera + 0.5, T.swipe, 0.3, 0.2) },
    { name: 'Mode', kind: 'label', params: { text: 'PHOTO', x: 50, y: 79, size: 4.2, font: sans, weight: '600', color: '#ffd43b', spacing: 0.15 }, span: span(T.tapCamera + 0.4, T.swipe + 0.3, 0.3, 0.2) },
    { name: 'Shutter ring', kind: 'shape', params: { shape: 'ring', x: 50, y: 88, w: 21, h: 21, fill: '#ffffff', thickness: 9 }, span: span(T.tapCamera + 0.4, T.swipe + 0.3, 0.3, 0.2), motion: [{ type: 'pop-in', duration: 0.35, x: 50, y: 88 }] },
    { name: 'Shutter', kind: 'shape', params: { shape: 'ellipse', x: 50, y: 88, w: 16, h: 16, fill: '#ffffff' }, span: span(T.tapCamera + 0.4, T.swipe + 0.3, 0.3, 0.2), keyframes: { 'p.w': [R(T.shutter, 16, 'easeOut'), R(T.shutter + 0.08, 13, 'easeOut'), R(T.shutter + 0.3, 16)], 'p.h': [R(T.shutter, 16, 'easeOut'), R(T.shutter + 0.08, 13, 'easeOut'), R(T.shutter + 0.3, 16)] } },
    { name: 'Thumbnail', kind: 'shape', params: { shape: 'rect', x: 18, y: 88, w: 13, h: 13, radius: 20, fill: '#f4a261', stroke: '#ffffff', strokeWidth: 0.8 }, span: span(T.shutter + 0.25, T.swipe + 0.3, 0, 0.2), motion: [{ type: 'pop-in', duration: 0.4, x: 18, y: 88 }] },
    { name: 'Shot flash', kind: 'solid', params: { color: '#ffffff' }, opacity: 0.75, span: span(T.shutter + 0.02, T.shutter + 0.16, 0.02, 0.12) },
    { name: 'Tap shutter', kind: 'touch', params: { x: 50, y: 88, at: 0.2, hold: 0.1, size: 16 }, span: span(T.shutter - 0.2, T.shutter + 0.6, 0, 0) },
    { name: 'Swipe home', kind: 'touch', params: { x: 50, y: 97, at: 0.05, hold: 0.35, toX: 50, toY: 62, size: 16 }, span: span(T.swipe - 0.05, T.swipe + 0.8, 0, 0) },

    // Widgets: live values from a JSON template.
    {
      name: 'Widgets',
      kind: 'uimock',
      params: {
        font: sans,
        scale: 1.05,
        template: JSON.stringify({
          theme: { background: '#00000000', foreground: '#ffffff', accent: '#8fb4ff', muted: '#ffffffaa' },
          clock: '9:42',
          battery: { from: 92, to: 91 },
          rows: [
            { type: 'spacer', weight: 0.6 },
            { type: 'title', text: 'Today' },
            { type: 'value', label: 'Move', value: { from: 120, to: 486, decimals: 0 }, unit: 'kcal' },
            { type: 'bar', label: 'Steps goal', value: { from: 12, to: 74 } },
            { type: 'chart' },
            { type: 'value', label: 'Heart rate', value: { from: 64, to: 72, mode: 'noise' }, unit: 'bpm' },
            { type: 'button', text: 'Start workout' },
            { type: 'spacer', weight: 0.4 },
          ],
        }),
      },
      span: span(T.widgets, 29.9, 0.35, 0.3),
      motion: [{ type: 'slide-in', direction: 'up', duration: 0.6, amount: 0.25 }],
    },
    // A notification slides down, with an icon and two lines.
    ...[
      { name: 'Banner', kind: 'shape', params: { shape: 'rect', x: 50, y: 10, w: 92, h: 20, radius: 22, fill: '#1d2333ee' } },
      { name: 'Banner icon', kind: 'shape', params: { shape: 'rect', x: 15, y: 10, w: 11, h: 11, radius: 24, fill: '#8fb4ff' } },
      { name: 'Banner glyph', kind: 'icon', params: { icon: 'camera', x: 15, y: 10, size: 6.5, color: '#0b1020', weight: 2.4 } },
      { name: 'Banner title', kind: 'label', params: { text: 'Memories', x: 26, y: 8.6, size: 4.3, font: sans, weight: '600', align: 'left' } },
      { name: 'Banner text', kind: 'label', params: { text: 'Your sunset shot is ready', x: 26, y: 11.8, size: 3.8, font: sans, weight: '600', color: '#ffffffaa', align: 'left' } },
    ].map((l) => ({ ...l, span: span(T.notify, T.notify + 2.6, 0.1, 0.25), motion: [{ type: 'slide-in', direction: 'down', duration: 0.5, amount: 0.25 }, { type: 'slide-out', direction: 'up', duration: 0.35, amount: 0.25 }] })),
    // Volume up: a pill on the left edge fills up.
    { name: 'Volume pill', kind: 'shape', params: { shape: 'rect', x: 6, y: 40, w: 7, h: 34, radius: 50, fill: '#ffffff33' }, span: span(T.volume, T.volume + 1.6, 0.15, 0.3), motion: [{ type: 'slide-in', direction: 'right', duration: 0.3, amount: 0.15 }] },
    {
      name: 'Volume level',
      kind: 'shape',
      params: { shape: 'rect', x: 6, y: 44, w: 7, h: 16, radius: 50, fill: '#ffffff' },
      span: span(T.volume, T.volume + 1.6, 0.15, 0.3),
      keyframes: { 'p.h': [R(T.volume, 16, 'easeOut'), R(T.volume + 0.25, 24, 'easeOut'), R(T.volume + 0.6, 32)], 'p.y': [R(T.volume, 44, 'easeOut'), R(T.volume + 0.25, 42, 'easeOut'), R(T.volume + 0.6, 40)] },
    },

    // Title card: the logo again, the name, a line that types itself.
    { name: 'Card dim', kind: 'solid', params: { color: '#000000' }, opacity: 0.55, span: span(T.finale + 0.6, D, 0.6, 0) },
    {
      name: 'Logo end',
      kind: 'path',
      params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 30, w: 30, h: 30, fill: '#ffffff', stroke: '#ffffff', strokeWidth: 0.35, draw: 0, glow: 1.4 },
      span: span(T.finale + 0.8, D, 0, 0),
      keyframes: { 'p.draw': [R(T.finale + 0.8, 0, 'easeInOut'), R(T.finale + 2, 100)] },
      motion: [{ type: 'spin', delay: 2, speed: 0.05, x: 50, y: 30 }],
      audio: [{ band: 'bass', target: 'scale', min: 1, max: 1.08 }],
    },
    { name: 'Title', kind: 'label', params: { text: 'Aster One', x: 50, y: 42, size: 13, font: sans, weight: '600', color: '#ffffff' }, span: span(T.finale + 1.8, D, 0.6, 0), motion: [{ type: 'slide-in', direction: 'up', duration: 0.8, amount: 0.25 }] },
    { name: 'Tagline', kind: 'text', params: { text: 'Every layer, reconsidered.', mode: 'typed', size: 3.1, font: thin, weight: '300', color: '#ffffffdd', speed: 1.6, cursor: false }, span: span(T.finale + 2.6, D, 0, 0) },
    { name: 'Coming soon', kind: 'label', params: { text: 'COMING SOON', x: 50, y: 86, size: 4, font: sans, weight: '600', color: '#8fb4ff', spacing: 0.3 }, span: span(T.finale + 3.6, D, 0.8, 0), motion: [{ type: 'breathe', speed: 0.6, amount: 0.05, x: 50, y: 86 }] },
  ];

  // The power button wakes the phone; the action button fires the camera; volume up.
  const click = (t) => [R(t, 0, 'easeIn'), R(t + 0.07, 1, 'linear'), R(t + 0.2, 1, 'easeOut'), R(t + 0.3, 0)];
  const button = (name, mesh, presses) => ({ name, target: { mesh, object: 'Aster One' }, material: { baseOpacity: 0, emissive: 0 }, layers: [], pressDepth: 0.5, keyframes: { press: presses.flatMap(click) } });

  setup.surfaces = [
    {
      name: 'Screen',
      target: { mesh: 'Display', object: 'Display', facing: 'front' },
      resolution: 1024,
      material: { baseColor: '#010102', emissive: 1.45, glass: false, roughness: 0.5, look: 'oled', pixelDensity: 1080 },
      uv: { projection: 'planar' },
      layers: screenLayers,
      keyframes: { emissive: [R(0, 1.45), R(T.finale + 0.5, 1.45, 'easeInOut'), R(T.finale + 1.5, 1.7)] },
    },
    {
      name: 'Halo',
      target: { mesh: 'Halo', object: 'Camera', facing: 'back' },
      resolution: 512,
      material: { baseColor: '#0b0d14', emissive: 3.2, glass: true, roughness: 0.15 },
      uv: { projection: 'planar' },
      layers: [
        { name: 'Ignite', kind: 'shape', params: { shape: 'arc', x: 50, y: 50, w: 110, h: 110, thickness: 45, start: 200, sweep: 0, fill: '#9fc0ff' }, span: span(T.haloOn, 3.2, 0, 0.5), keyframes: { 'p.sweep': [R(T.haloOn, 0, 'easeInOut'), R(T.haloOn + 1.6, 360)] } },
        { name: 'Idle', kind: 'breathing', params: { color: '#8fb4ff', period: 3.2, min: 0.18, max: 0.75, glow: 0.4 }, span: span(2.9, T.action, 0.5, 0.1), audio: [{ band: 'level', target: 'opacity', min: 0.5, max: 1 }] },
        {
          name: 'Spin',
          kind: 'shader',
          params: {
            code: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 p = fragCoord / iResolution.xy - 0.5;
  float a = atan(p.y, p.x);
  float head = mod(-iTime * 9.0, 6.2832);
  float d = mod(a - head + 6.2832, 6.2832);
  float tail = exp(-d * 1.4) + 0.12;
  vec3 col = mix(vec3(0.35, 0.5, 1.0), vec3(1.0), exp(-d * 6.0));
  fragColor = vec4(col * tail * 1.6, 1.0);
}`,
          },
          span: span(T.action + 0.1, T.finale, 0.1, 0.5),
        },
        { name: 'Glow', kind: 'solid', params: { color: '#9fc0ff' }, span: span(T.finale, D, 0.6, 0), audio: [{ band: 'bass', target: 'opacity', min: 0.45, max: 1 }] },
      ],
      keyframes: { emissive: [R(0, 0.5, 'easeOut'), R(T.haloOn + 0.2, 3.6, 'easeInOut'), R(3, 3.2)] },
    },
    {
      name: 'Flash',
      target: { mesh: 'Flash', object: 'Camera' },
      material: { baseColor: '#2a2618', emissive: 7 },
      layers: [{ name: 'Fire', kind: 'blink', params: { color: '#fff6dc', mode: 'double', on: 0.08, off: 0.12, fade: 0.03, glow: 1 }, span: span(T.action + 0.12, T.action + 0.95, 0, 0) }],
    },
    ...[1, 2, 3].map((i) => ({
      name: `Lens ${i}`,
      target: { mesh: `Lens_${i}`, object: 'Camera' },
      resolution: 256,
      material: { baseColor: '#020204', emissive: 0.6, glass: true, roughness: 0.05 },
      layers: [{ name: 'Coating', kind: 'gradient', params: { type: 'radial', color1: '#2b2f7a', color2: '#020204', angle: 0, spin: 0 }, opacity: 0.55, audio: [{ band: 'treble', target: 'opacity', min: 0.35, max: 0.9 }] }],
    })),
    {
      name: 'Back logo',
      target: { mesh: 'Back', object: 'Back glass', facing: 'back' },
      resolution: 512,
      material: { baseOpacity: 0, emissive: 1.6, glass: false },
      uv: { projection: 'planar' },
      layers: [
        { name: 'Mark', kind: 'path', params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 62, w: 14, h: 14, fill: '#cfdcff', stroke: '#cfdcff', strokeWidth: 0.5, draw: 0, glow: 0.6 }, keyframes: { 'p.draw': [R(1.0, 0, 'easeInOut'), R(2.6, 100)], opacity: [R(2.6, 1, 'easeInOut'), R(4.2, 0.35)] } },
      ],
    },
    {
      name: 'Circuit',
      target: { mesh: 'Board', object: 'Logic board', facing: 'front' },
      resolution: 1024,
      material: { baseColor: '#0c1222', emissive: 1.3, roughness: 0.45 },
      uv: { projection: 'planar' },
      layers: [
        {
          name: 'Traces',
          kind: 'shader',
          params: {
            code: `float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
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
          },
          span: span(T.split - 0.4, T.seated + 0.6, 0.6, 0.6),
        },
      ],
    },
    {
      name: 'Speaker',
      target: { mesh: 'Speaker_grille', object: 'Logic board' },
      material: { baseColor: '#050608', emissive: 3 },
      layers: [{ name: 'Sound', kind: 'solid', params: { color: '#7fb2ff' }, span: span(T.split, T.seated + 0.6, 0.4, 0.4), audio: [{ band: 'bass', target: 'opacity', min: 0.1, max: 1 }] }],
    },
    {
      name: 'Processor',
      target: { mesh: 'Processor', object: 'Logic board', facing: 'front' },
      resolution: 256,
      material: { baseColor: '#121318', emissive: 2.2 },
      uv: { projection: 'planar' },
      layers: [
        {
          name: 'Die',
          kind: 'shader',
          params: {
            code: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 g = abs(fract(uv * 9.0) - 0.5);
  float line = smoothstep(0.47, 0.5, max(g.x, g.y));
  float wave = sin(length(uv - 0.5) * 22.0 - iTime * 5.0) * 0.5 + 0.5;
  vec3 col = vec3(0.08, 0.14, 0.4) * line * (0.4 + wave * 1.6);
  fragColor = vec4(col, 1.0);
}`,
          },
          span: span(T.split, T.seated + 0.8, 0.5, 0.5),
          audio: [{ band: 'bass', target: 'opacity', min: 0.5, max: 1 }],
        },
        { name: 'Chip name', kind: 'label', params: { text: 'X1', x: 50, y: 52, size: 34, font: sans, weight: '600', color: '#d8e2ff', glow: 1.1 }, span: span(T.split + 0.4, T.seated + 0.8, 0.5, 0.5) },
      ],
    },
    {
      name: 'Battery label',
      target: { mesh: 'Battery', object: 'Battery', facing: 'front' },
      resolution: 512,
      material: { baseColor: '#1b1e25', emissive: 1.4, roughness: 0.4 },
      uv: { projection: 'planar' },
      layers: [
        { name: 'Brand', kind: 'path', params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 25, w: 12, h: 12, fill: '#ffffff', stroke: '#00000000', strokeWidth: 0 } },
        { name: 'Capacity', kind: 'label', params: { text: '5,200 mAh', x: 50, y: 42, size: 13, font: sans, weight: '600', color: '#ffffff' } },
        { name: 'Life', kind: 'label', params: { text: 'TWO-DAY BATTERY', x: 50, y: 52, size: 4.6, font: sans, weight: '600', color: '#8fb4ff', spacing: 0.25 } },
        { name: 'Charge', kind: 'progress', params: { style: 'segments', auto: false, value: 10, color: '#7cf29c', track: '#ffffff22', background: '#00000000', label: false }, opacity: 0.95, keyframes: { 'p.value': [R(T.split, 10, 'easeInOut'), R(T.join, 100)] } },
      ],
      keyframes: { emissive: [R(T.split, 0.4, 'easeOut'), R(T.split + 1.2, 1.4)] },
    },
    {
      name: 'Coil glow',
      target: { mesh: 'Coil', object: 'Charging coil', facing: 'front' },
      resolution: 512,
      material: { baseOpacity: 0, emissive: 2.6 },
      uv: { projection: 'planar' },
      layers: [
        {
          name: 'Energy',
          kind: 'shader',
          params: {
            code: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 p = fragCoord / iResolution.xy - 0.5;
  float r = length(p);
  float ring = sin(r * 70.0 - iTime * 8.0) * 0.5 + 0.5;
  vec3 col = mix(vec3(1.0, 0.45, 0.15), vec3(1.0, 0.85, 0.5), ring) * (0.35 + ring);
  fragColor = vec4(col, 1.0);
}`,
          },
          span: span(T.split + 0.3, T.seated + 0.4, 0.6, 0.4),
          audio: [{ band: 'bass', target: 'opacity', min: 0.25, max: 1 }],
        },
      ],
    },
    button('Power', 'Power_button', [T.power, T.finale + 0.2]),
    button('Volume up', 'Volume_up', [T.volume, T.volume + 0.32]),
    button('Action', 'Action_button', [T.action]),
  ];

  setup.scenes = [
    { name: 'Awaken', start: 0, end: 7, loop: false, next: 'Inside', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Inside', start: 7, end: 17, loop: false, next: 'Display', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Display', start: 17, end: 25, loop: false, next: 'Camera', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Camera', start: 25, end: 29, loop: false, next: 'Finale', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Finale', start: 29, end: D, loop: false, next: 'Awaken', transition: { duration: 1, ease: 'easeInOut' } },
  ];
  setup.camera = { shots: [], keys: [] };
  const applied = await f.applySetup(setup);
  if (applied.errors.length) return { ...applied };

  // ---------------------------------------------------------------------------- explode and rebuild
  // Each layer leaves along the phone's own axis (front parts forwards, back parts backwards),
  // outer layers first; then they come back in the reverse order. The insertion helper writes the keys.
  const SPREAD = [
    ['glass', 'front', 1.0, 0],
    ['display', 'front', 0.74, 1],
    ['board', 'front', 0.38, 2],
    ['battery', 'front', 0.38, 2],
    ['coil', 'back', 0.3, 2],
    ['back', 'back', 0.6, 1],
    ['camera', 'back', 0.92, 0],
  ];
  for (const [key, direction, distance, order] of SPREAD) {
    await X.at(0);
    A.animateInsertion(ids[key], { direction, distance, start: T.split + order * 0.14, duration: 1.5, style: 'straight', mode: 'remove' });
    await X.at(0);
    A.animateInsertion(ids[key], { direction, distance, start: T.join + (2 - order) * 0.16, duration: 1.3, style: 'straight', mode: 'insert' });
  }

  // ---------------------------------------------------------------------------- camera
  // Each move starts from a view set here. The view is set right before the move is made: on the
  // next frame the editor would put the camera back where the earlier moves have it at that time.
  const F = 1 / 30;
  const DRIVE = [10.0 + F, 13.9]; // the drive-through
  const move = async (t, position, target, fov, o) => {
    await X.at(t);
    f.engine.applyPose({ position, target, fov });
    A.createCameraMove({ focus: null, ease: 'easeInOut', amount: 0.5, direction: 1, start: t, ...o });
  };
  // Awaken: drifting in on the halo as it lights up, then a reveal while the phone turns to face us.
  await move(0, [0.22, 1.56, 1.05], [0, 1.5, 0], 26, { kind: 'push', duration: 2.4, amount: 0.3, clip: 'Awaken' });
  await move(2.4 + F, [1.1, 1.25, 4.6], [0, 0.92, 0], 30, { kind: 'reveal', duration: 4.5, amount: 0.4, direction: -1 });
  // Inside: a three-quarter view from the side, orbiting while the layers spread, then sliding along the stack.
  await move(7, [3.1, 1.6, 5.0], [0, 0.9, 0], 32, { kind: 'orbit', duration: DRIVE[0] - 7, amount: 0.06, direction: 1, clip: 'Inside' });
  await move(DRIVE[1] + F, [-2.6, 2.6, 3.4], [0, 0.85, 0], 30, { kind: 'orbit', duration: 16.9 - DRIVE[1] - F, amount: 0.05, direction: 1 });
  driveThrough();
  // Display: face on, pushing in on the screen.
  await move(17, [0.75, 1.05, 4.5], [0, 0.92, 0], 30, { kind: 'push', duration: 7.9, amount: 0.4, clip: 'Display' });
  // Camera: the back, closing in on the lenses and the halo.
  await move(25, [-1.3, 2.0, 3.7], [0, 1.3, 0], 28, { kind: 'close-up', duration: 3.9, amount: 0.7, focus: ids.camera, clip: 'Camera' });
  // Finale: a slow, low hero move on the title card.
  await move(29, [-1.2, 1.5, 3.4], [0, 0.95, 0], 30, { kind: 'crane-down', duration: D - 29, amount: 0.3, clip: 'Finale' });

  /**
   * The drive-through: while the phone is apart, the camera flies up the gap between the display
   * and the board, low over the parts, and rises out of the top to look down on the whole stack.
   * Points are in the phone's own frame (scene units), turned with the phone; dense keys follow a smooth path.
   */
  function driveThrough() {
    const path = [
      // [camera, look at]: in from the side at the bottom, up the gap, out of the top, then looking down.
      [[2.1, 0.45, 1.1], [0, 0.5, 0.45]],
      [[0.95, 0.32, 0.6], [-0.1, 0.6, 0.42]],
      [[0.2, 0.42, 0.56], [0, 1.0, 0.33]],
      [[0.0, 0.85, 0.56], [0, 1.45, 0.32]],
      [[0.0, 1.3, 0.56], [0, 1.8, 0.3]],
      [[0.0, 1.85, 0.62], [0, 1.6, 0.3]],
      [[0.0, 2.4, 0.85], [0, 1.3, 0.3]],
      [[0.8, 3.2, 1.6], [0, 0.95, 0.1]],
    ];


    const cr = (p0, p1, p2, p3, t) => p1.map((_, k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t * t * t));
    const sample = (which, u) => {
      const pts = path.map((p) => p[which]);
      const x = u * (pts.length - 1);
      const i = Math.min(pts.length - 2, Math.floor(x));
      return cr(pts[Math.max(0, i - 1)], pts[i], pts[i + 1], pts[Math.min(pts.length - 1, i + 2)], x - i);
    };
    const ry = (336 * Math.PI) / 180;
    const turn = ([x, y, z]) => [x * Math.cos(ry) + z * Math.sin(ry), y, -x * Math.sin(ry) + z * Math.cos(ry)];
    const [t0, t1] = DRIVE;
    const N = 40;
    const st = f.store.getState();
    const keys = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; // ease in and out of the whole flight
      const shotId = st.addShot({ name: `↝ Drive-through ${i + 1}`, position: turn(sample(0, e)), target: turn(sample(1, e)), fov: 52 - 14 * Math.max(0, (u - 0.75) / 0.25) });
      keys.push({ id: `kdrive${i}`, t: Math.round((t0 + (t1 - t0) * u) * 1000) / 1000, shotId, ease: 'linear' });
    }
    st.mutate((d) => {
      d.cameraKeys = [...d.cameraKeys.filter((k) => k.t < t0 - 1e-3 || k.t > t1 + 1e-3), ...keys].sort((a, b) => a.t - b.t);
    });
  }

  /** Where the timeline camera is at time t: [position, target, fov]. */
  async function camAt(t) {
    await X.at(t);
    const p = f.engine.currentPose();
    return [p.position, p.target, p.fov];
  }

  f.store.getState().mutate((d) => void (d.timeline.duration = D));
  await X.at(0);
  return { errors: [], warnings: applied.warnings };

  // ---------------------------------------------------------------------------- helpers

  /** Records a 4-second "viewfinder" clip (a sunset over hills) as WebM and adds it as an asset; returns its name. */
  async function recordViewfinder() {
    const W = 360, H = 480, FPS = 30, LEN = 4;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const draw = (t) => {
      const sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#1c2b5a');
      sky.addColorStop(0.45, '#f08a5d');
      sky.addColorStop(0.7, '#ffd29d');
      g.fillStyle = sky;
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#fff3d6';
      g.beginPath();
      g.arc(W * 0.62, H * (0.56 + t * 0.01), 34, 0, Math.PI * 2);
      g.fill();
      for (const [k, y, col, amp] of [[0.6, 0.62, '#7a4a6b', 18], [1, 0.7, '#4b2f52', 26], [1.6, 0.8, '#22172c', 34]]) {
        g.fillStyle = col;
        g.beginPath();
        g.moveTo(0, H);
        for (let x = 0; x <= W; x += 6) g.lineTo(x, H * y + Math.sin((x + t * 40 * k) * 0.02 * k) * amp + Math.sin((x + t * 22 * k) * 0.05) * amp * 0.3);
        g.lineTo(W, H);
        g.fill();
      }
      g.fillStyle = '#ffffff22';
      for (let i = 0; i < 4; i++) g.fillRect(((i * 97 + t * 30) % (W + 120)) - 120, H * (0.18 + i * 0.07), 120, 6);
    };
    draw(0);
    const rec = new MediaRecorder(c.captureStream(FPS), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 1_500_000 });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start();
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        draw(t);
        if (t < LEN) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    rec.stop();
    await done;
    const name = 'viewfinder.webm';
    // Media layers are added onto the selected Surface; a scratch Surface takes them and goes again.
    await addMediaAsset(new File(chunks, name, { type: 'video/webm' }), 'video');
    await addMediaAsset(new File([lottie], 'unlock.json', { type: 'application/json' }), 'lottie');
    return name;
  }

  /** Adds a media file as a project asset (media layers are added onto a Surface: a scratch one, removed by the setup). */
  async function addMediaAsset(file, kind) {
    const { docToSetup } = await f.setup();
    if (!f.doc().surfaces.some((s) => s.name === 'Scratch')) {
      const cur = docToSetup(f.doc());
      await f.applySetup({ ...cur, surfaces: [...cur.surfaces, { name: 'Scratch', target: { mesh: 'Port', object: 'Aster One' }, layers: [] }] });
    }
    f.ui().selectSurface(f.doc().surfaces.find((s) => s.name === 'Scratch').id);
    A.addMediaLayer(file, kind);
  }

  /** The soundtrack: a dark drone, a riser into the split, a pulse while the parts float, UI sounds, a closing chord. */
  async function soundtrack(T, LEN) {
    const SR = 44100;
    const ctx = new OfflineAudioContext(2, SR * LEN, SR);
    const master = ctx.createGain();
    master.gain.value = 0.75;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
    // A long, soft reverb (generated impulse).
    const verb = ctx.createConvolver();
    const ir = ctx.createBuffer(2, SR * 3, SR);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    }
    verb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.35;
    verb.connect(wet).connect(master);
    const bus = (dry = 1) => {
      const g = ctx.createGain();
      g.gain.value = dry;
      g.connect(master);
      g.connect(verb);
      return g;
    };
    const out = bus();
    const tone = (freq, t0, dur, gain, type = 'sine', attack = 0.01, dest = out, glideTo = null) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t0);
      if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(gain, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(dest);
      o.start(t0);
      o.stop(t0 + dur + 0.05);
    };
    const noise = (t0, dur, gain, f0, f1, q = 1, attack = dur * 0.9) => {
      const buf = ctx.createBuffer(1, SR * dur, SR);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const s = ctx.createBufferSource();
      s.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = q;
      bp.frequency.setValueAtTime(f0, t0);
      bp.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(gain, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      s.connect(bp).connect(g).connect(out);
      s.start(t0);
    };
    const hit = (t, gain = 1) => {
      tone(90, t, 1.6, 0.9 * gain, 'sine', 0.004, out, 32);
      noise(t, 0.5, 0.25 * gain, 3000, 300, 0.7, 0.005);
    };
    const click = (t, gain = 0.3) => {
      tone(2600, t, 0.04, gain, 'square', 0.001);
      tone(140, t, 0.09, gain * 1.5, 'sine', 0.002);
    };
    // Drone: A minor with a slowly opening filter.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(220, 0);
    lp.frequency.exponentialRampToValueAtTime(1600, T.split);
    lp.frequency.exponentialRampToValueAtTime(500, T.seated + 1);
    lp.frequency.exponentialRampToValueAtTime(2200, LEN);
    lp.connect(bus(0.9));
    for (const [fq, g] of [[55, 0.16], [82.4, 0.08], [110, 0.07], [130.8, 0.04], [164.8, 0.035]]) {
      for (const det of [-3, 3]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = fq;
        o.detune.value = det;
        const gg = ctx.createGain();
        gg.gain.setValueAtTime(0, 0);
        gg.gain.linearRampToValueAtTime(g * 0.5, 3);
        gg.gain.setValueAtTime(g * 0.5, LEN - 3);
        gg.gain.linearRampToValueAtTime(0, LEN);
        o.connect(gg).connect(lp);
        o.start(0);
        o.stop(LEN);
      }
    }
    // Halo ignition shimmer, back logo.
    for (const [i, fq] of [880, 1318.5, 1760, 2637].entries()) tone(fq, T.haloOn + i * 0.18, 2.5, 0.05, 'sine', 0.3);
    // Power: click and wake chime.
    click(T.power, 0.35);
    for (const [i, fq] of [659.3, 987.8, 1318.5].entries()) tone(fq, T.wake + 0.05 + i * 0.09, 2.6, 0.12, 'triangle', 0.01);
    // Riser into the split, the hit, a tick per part.
    noise(6.0, T.split - 6.0, 0.22, 300, 6000, 1.3);
    tone(110, 6.0, T.split - 6.0, 0.08, 'sawtooth', T.split - 6.1, out, 440);
    hit(T.split, 1);
    for (let i = 0; i < 3; i++) click(T.split + i * 0.14, 0.18);
    // A pulse (eighth notes at 120 bpm) while the parts float: the coil and the chip follow it.
    for (let t = T.split + 0.5, i = 0; t < T.join; t += 0.25, i++) {
      if (i % 2 === 0) tone(55, t, 0.32, 0.6, 'sine', 0.005, out, 45);
      tone([440, 523.3, 659.3, 784, 659.3, 523.3][i % 6] * (i % 12 < 6 ? 1 : 1.122), t, 0.22, 0.05, 'square', 0.004);
    }
    // Rebuild: a reversed whoosh and a solid clunk when it seats.
    noise(T.join - 0.2, T.seated - T.join + 0.2, 0.2, 5000, 400, 1.1);
    hit(T.seated, 0.8);
    click(T.seated + 0.02, 0.35);
    // Display: a soft melody and UI ticks for every touch.
    const mel = [[0, 659.3], [0.5, 784], [1, 880], [2, 987.8], [2.5, 880], [3, 784], [4, 659.3], [5, 587.3], [5.5, 659.3], [6, 784]];
    for (const [dt, fq] of mel) tone(fq, T.unlock + dt, 0.9, 0.06, 'triangle', 0.01);
    for (let t = T.unlock; t < 25; t += 1) tone(55 * 1.5, t, 0.8, 0.25, 'sine', 0.02);
    tone(1318.5, T.unlock + 0.6, 0.5, 0.08); // unlocked
    for (const t of [T.tapCamera, T.swipe, T.widgets]) click(t, 0.15);
    noise(T.shutter, 0.12, 0.35, 2500, 1500, 0.8, 0.004); // shutter
    click(T.shutter + 0.06, 0.2);
    tone(1046.5, T.notify, 0.5, 0.09);
    tone(1568, T.notify + 0.12, 0.7, 0.08);
    click(T.volume, 0.12);
    click(T.volume + 0.32, 0.12);
    // Camera: action button, double flash, a whoosh while the halo spins.
    click(T.action, 0.3);
    noise(T.action + 0.12, 0.1, 0.3, 3000, 1800, 0.8, 0.004);
    noise(T.action + 0.32, 0.1, 0.3, 3000, 1800, 0.8, 0.004);
    noise(T.action + 0.4, 2.6, 0.12, 800, 4000, 2, 1.2);
    // Finale: a big hit and an open chord that swells, plus a heartbeat.
    hit(T.finale, 1.1);
    for (const fq of [110, 164.8, 220, 277.2, 329.6, 440, 554.4]) tone(fq, T.finale + 0.1, LEN - T.finale, 0.05, 'triangle', 2.5);
    for (let t = T.finale + 1; t < LEN - 1; t += 1) tone(48, t, 0.5, 0.45, 'sine', 0.01, out, 40);

    const buf = await ctx.startRendering();
    const pcm = new DataView(new ArrayBuffer(44 + buf.length * 4));
    const str = (o, s) => [...s].forEach((c, i) => pcm.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF'); pcm.setUint32(4, 36 + buf.length * 4, true); str(8, 'WAVEfmt ');
    pcm.setUint32(16, 16, true); pcm.setUint16(20, 1, true); pcm.setUint16(22, 2, true); pcm.setUint32(24, SR, true);
    pcm.setUint32(28, SR * 4, true); pcm.setUint16(32, 4, true); pcm.setUint16(34, 16, true); str(36, 'data'); pcm.setUint32(40, buf.length * 4, true);
    const L = buf.getChannelData(0), Rc = buf.getChannelData(1);
    for (let i = 0; i < buf.length; i++) {
      pcm.setInt16(44 + i * 4, Math.max(-1, Math.min(1, L[i])) * 0x7fff, true);
      pcm.setInt16(46 + i * 4, Math.max(-1, Math.min(1, Rc[i])) * 0x7fff, true);
    }
    return new Blob([pcm], { type: 'audio/wav' });
  }
}

await withEditor(async ({ page, base }) => {
  const fonts = { semibold: asset('InterDisplay-SemiBold.woff2'), light: asset('InterDisplay-Light.woff2') };
  const result = await page.evaluate(buildProject, { fonts, lottie: UNLOCK_LOTTIE, STAR });
  if (result.errors.length) throw new Error('setup errors:\n' + result.errors.join('\n'));
  if (result.warnings.length) console.warn('setup warnings:\n' + result.warnings.join('\n'));
  if (process.env.SHEET) {
    const times = (process.env.TIMES ?? '1,3,5,6.5,8.6,11,14,16.8,18.6,20,22,23.6,26,27.5,30,33').split(',').map(Number);
    await contactSheet(page, times, process.env.SHEET, { size: { width: 480, height: 300 } });
    return;
  }
  const project = await saveProject(page, FILE);
  if (!process.env.NO_GIF) await recordGif(page, base, FILE, project, 'teaser.gif', { FPS: 6 });
});
