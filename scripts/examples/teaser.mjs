/**
 * Builds the "teaser" example: the launch film for Aster One, a made-up phone
 * (scripts/examples/phone-models.mjs), remade with everything facecast has learned since the first cut:
 *
 * - part materials (titanium, frosted glass, PCB, gold foil) instead of the files' flat colours;
 * - a lit stage: the "studio dark" preset, rim and kick lights, an infinite floor with contact
 *   shadows, depth of field with a rack focus, and stage keyframes that turn the backdrop to night;
 * - object groups: animate_explode pulls the phone apart and puts it back together;
 * - spline camera paths through a handful of shots (the drive-through, the satellite reveal);
 * - a motion rig: the periscope lens pushes out of the camera island;
 * - screen states and group layers (precomps): lock, home, camera, widgets and satellite screens,
 *   designed once and played with fades, slides and pushes; the live wallpaper is one precomp;
 * - a screen Surface: supers, callouts pinned to the parts as the camera moves, a dip to black,
 *   with portrait layouts for vertical cuts;
 * - captions (sound-off subtitles, exported as SRT) and edit lists: 30 s, 15 s, 6 s and a vertical 15 s;
 * - object spin for the closing turn; exact screen colours (emissive 1).
 *
 * New in the story: AsterLink, a patent-pending satellite receiver smaller than a grain of rice, and
 * the satellite it talks to: it drops into the night sky and data streams down a beam to the phone.
 *
 * Writes public/samples/teaser.facecast and records docs/examples/teaser.gif.
 *
 *   npm run build && node scripts/examples/teaser.mjs
 *
 * SHEET=out.png renders a contact sheet instead of the GIF (TIMES=1,2,3 picks the times).
 * FILMS=dir also exports the marketing films into dir (MP4s of the film and every edit list, SRT captions).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { withEditor, saveProject, recordGif, contactSheet } from './lib.mjs';
import { STAR, SHADERS, UNLOCK_LOTTIE } from './teaser-parts.mjs';

const FILE = 'teaser.facecast';
const asset = (name) => readFileSync(new URL(`./assets/${name}`, import.meta.url)).toString('base64');

/** Runs in the editor page. */
async function buildProject({ fonts, lottie, STAR, SHADERS }) {
  const f = window.__facecast;
  const A = f.actions;
  const X = window.__ex;
  const D = 46;
  const F = 1 / 30;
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
  // The satellite and its beam: separate objects, placed by the setup.
  ids.satellite = await X.addModel('aster-satellite.glb', 'Satellite');
  ids.beam = await X.addModel('aster-beam.glb', 'Beam');
  // The orbit set, far off to the side of the studio: the Earth and a starfield.
  ids.earth = await X.addModel('aster-earth.glb', 'Earth');
  ids.stars = await X.addModel('aster-stars.glb', 'Stars');
  f.playhead.setState({ playing: false, time: 0 });

  // ---------------------------------------------------------------------------- media and fonts
  A.addFont(new File([fromB64(fonts.semibold)], 'InterDisplay-SemiBold.woff2', { type: 'font/woff2' }));
  A.addFont(new File([fromB64(fonts.light)], 'InterDisplay-Light.woff2', { type: 'font/woff2' }));
  const video = await recordViewfinder();

  // ---------------------------------------------------------------------------- the story's beats
  const T = {
    haloOn: 0.4,
    power: 4.55,
    wake: 4.7,
    lock: 7.5,
    split: 8.0,
    drive: [10.6, 13.4], // the camera flies up the gap between the display and the board
    receiver: [13.4, 16.4], // close on the satellite receiver, focus racking onto it
    join: 16.5,
    seated: 18.1,
    unlock: 19.25,
    home: 20.3,
    tapCamera: 21.5,
    shutter: 22.7,
    swipe: 23.6,
    widgets: 23.95,
    notify: 25.0,
    volume: 26.0,
    action: 27.75,
    tele: 28.1,
    sky: 31.0, // night falls: "Everywhere"
    orbit: [32.6, 35.6], // cut to space: the satellite over the night side of the Earth
    satIn: 32.6,
    link: 33.3, // the satellite locks on, the beam comes down
    speed: 34.4,
    finale: 40.0,
  };
  await A.setSoundtrack(await soundtrack(T, D), 'Aster One film');

  // ---------------------------------------------------------------------------- the setup
  const { docToSetup } = await f.setup();
  const setup = docToSetup(f.doc());
  const R = (t, v, ease = 'easeInOut') => ({ t, v, ease });
  setup.name = 'Aster One film';
  setup.timeline = { duration: D, fps: 30, loop: true };
  const BG = ['#151a26', '#020203'], NIGHT = ['#0b1634', '#000004'];
  const ORBIT = [60, 60, 0]; // where the orbit set stands, out of sight of the studio
  setup.scene = {
    ...setup.scene,
    preset: 'studio dark',
    background: 'gradient',
    color: BG[0],
    color2: BG[1],
    envIntensity: 0.8,
    exposure: 1.05,
    shadow: true,
    floor: { type: 'shadow', shadow: 0.5, contact: 0.6 },
    bloom: { enabled: true, strength: 0.85, radius: 0.55, threshold: 1.0 },
    dof: { enabled: true, strength: 0.75, range: 1.1 },
    key: { color: '#fff4e8', intensity: 1.0, direction: [1.5, 6, 2.5] },
    lights: [
      { name: 'Rim', type: 'spot', color: '#9fb8ff', intensity: 1.5, position: [-2.6, 4.2, -4.2], target: [0, 1, 0], angle: 32 },
      { name: 'Kick', type: 'spot', color: '#ffd9b0', intensity: 0.8, position: [3.6, 1.6, -3.2], target: [0, 0.9, 0], angle: 28 },
      { name: 'Satellite light', type: 'point', color: '#8fb4ff', intensity: 0, position: [0, 4.6, 0.4] },
    ],
    keyframes: {
      color: [R(T.sky - 0.2, BG[0]), R(T.sky + 0.6, NIGHT[0]), R(T.finale - 0.3, NIGHT[0]), R(T.finale + 0.7, BG[0])],
      color2: [R(T.sky - 0.2, BG[1]), R(T.sky + 0.6, NIGHT[1]), R(T.finale - 0.3, NIGHT[1]), R(T.finale + 0.7, BG[1])],
      bloom: [R(T.link - 0.2, 0.85), R(T.link + 0.6, 1.25), R(T.finale - 0.3, 1.25), R(T.finale + 0.7, 0.9)],
      'light.Satellite light.intensity': [R(T.link - 0.1, 0), R(T.link + 0.8, 1.3), R(T.finale - 0.4, 1.3), R(T.finale, 0)],
      'light.Rim.color': [R(T.sky, '#9fb8ff'), R(T.sky + 0.8, '#6f8fff'), R(T.finale, '#6f8fff'), R(T.finale + 0.8, '#9fb8ff')],
    },
  };

  // Every part hangs on the frame, so turning the frame turns the whole phone.
  for (const o of setup.objects) {
    if (o.name === 'Aster One') {
      o.keyframes = {
        ry: [R(0, 200), R(2.4, 200), R(5.8, 340), R(7, 336), R(T.split - 0.2, 400), R(T.seated + 0.3, 400), R(19.2, 352), R(26.9, 356), R(27.7, 520), R(30.6, 524), R(T.sky + 0.1, 700), R(T.finale - 0.1, 702), R(T.finale + 0.5, 708)],
      };
      // The closing turn: one slow revolution under the title card.
      o.spin = { revolutions: 1, start: T.finale + 1.2, end: D, ease: 'easeInOut' };
    } else if (o.name === 'Satellite') {
      // Over the Earth in the orbit shot (drifting along its orbit), then overhead in the night sky.
      const [o0, o1] = T.orbit;
      o.position = [0, 5.2, 0];
      o.scale = 0.9;
      o.visible_range = [o0 - 0.05, T.finale];
      o.keyframes = { px: [R(o0, ORBIT[0] - 1.4, 'linear'), R(o1 - F, ORBIT[0] + 1.2, 'step'), R(o1, 0)], py: [R(o0, ORBIT[1] + 4.0, 'step'), R(o1, 5.2)], pz: [R(o0, 0, 'step'), R(o1, 0)], scale: [R(o0, 1.5, 'step'), R(o1, 0.9)] };
      o.spin = { revolutions: 0.12, start: o0, end: T.finale, ease: 'linear' };
    } else if (o.name === 'Beam') {
      // Down to the ground in the orbit shot, then from the satellite overhead into the phone.
      const [, o1] = T.orbit;
      o.position = [0, 1.86, 0];
      o.scale = 1.62;
      o.visible_range = [T.link - 0.05, T.finale];
      o.keyframes = { px: [R(T.link - 0.05, ORBIT[0] - 1.4 + (2.6 * (T.link - T.orbit[0])) / (o1 - T.orbit[0]), 'linear'), R(o1 - F, ORBIT[0] + 1.2, 'step'), R(o1, 0)], py: [R(T.link - 0.05, ORBIT[1] - 1.0, 'step'), R(o1, 1.86)], scale: [R(T.link - 0.05, 2.5, 'step'), R(o1, 1.62)] };
    } else if (o.name === 'Earth') {
      // A planet of radius 40 whose top sits just under the satellite's orbit.
      o.scale = 40 * Math.sqrt(3); // fitted by its bounding box: the sphere's radius is scale / √3
      o.position = [ORBIT[0], ORBIT[1] - 78.5, -14];
      o.visible_range = [T.orbit[0] - 0.05, T.orbit[1]];
    } else if (o.name === 'Stars') {
      o.scale = 70 * Math.sqrt(3); // inside the camera's far plane
      o.position = [ORBIT[0], ORBIT[1] - 70, 0];
      o.visible_range = [T.orbit[0] - 0.05, T.orbit[1]];
    } else o.parent = 'Aster One';
  }

  // ---------------------------------------------------------------------------- part materials
  const parts = (object, ...meshes) => meshes.map((mesh) => ({ mesh, object }));
  setup.materials = [
    { name: 'Titanium', preset: 'titanium', color: '#8d9096', roughness: 0.3, parts: parts('Aster One', 'Frame', 'SIM_tray', 'Power_button', 'Volume_up', 'Volume_down') },
    { name: 'Action key', preset: 'anodised-blue', color: '#3a4f86', parts: parts('Aster One', 'Action_button') },
    { name: 'Back glass', preset: 'glass-frosted', color: '#22305a', transmission: 0, opacity: 1, roughness: 0.42, clearcoat: 0.5, parts: parts('Back glass', 'Back') },
    { name: 'Camera island', preset: 'glass-smoked', color: '#121829', transmission: 0, opacity: 1, roughness: 0.12, clearcoat: 1, parts: parts('Camera', 'Camera_island') },
    { name: 'Lens rings', preset: 'titanium', color: '#4a4d55', roughness: 0.22, parts: parts('Camera', 'Lens_ring_1', 'Lens_ring_2', 'Lens_ring_3') },
    { name: 'Lens glass', fromFile: true, clearcoat: 1, roughness: 0.02, parts: parts('Camera', 'Lens_1', 'Lens_2', 'Lens_3') },
    { name: 'Circuit board', preset: 'pcb', color: '#0e1628', parts: parts('Logic board', 'Board') },
    { name: 'Shields', preset: 'steel', roughness: 0.3, parts: parts('Logic board', 'Shields') },
    { name: 'Gold', preset: 'gold', parts: [...parts('Logic board', 'Pins', 'Processor_frame', 'Satellite_ring', 'Screw_bosses'), ...parts('Battery', 'Battery_tab')] },
    { name: 'Flex', preset: 'plastic-gloss', color: '#b8741f', roughness: 0.35, parts: parts('Logic board', 'Flex_cable') },
    { name: 'Battery wrap', preset: 'soft-touch', color: '#1a1c20', parts: parts('Battery', 'Battery') },
    { name: 'Copper coil', preset: 'copper', parts: parts('Charging coil', 'Coil') },
    { name: 'Earth base', preset: 'plastic-black', color: '#000000', roughness: 1, parts: parts('Earth', 'Earth') },
    { name: 'Dish', preset: 'plastic-white', parts: parts('Satellite', 'Dish') },
    { name: 'Struts', preset: 'aluminium', parts: parts('Satellite', 'Panel_frames', 'Antennas') },
    // The atmosphere only glows: no light falls on it, so it reads as a thin haze and a bright limb.
    { name: 'Atmosphere', fromFile: true, color: '#000000', metalness: 0, roughness: 1, opacity: 0.7, emissive: '#5a98ff', emissiveIntensity: 1.5, parts: parts('Earth', 'Atmosphere') },
  ];

  // ---------------------------------------------------------------------------- motion rig
  // The 5× periscope: the third lens pushes out of the island, holds, and goes back.
  setup.rigs = [
    {
      name: 'Periscope',
      kind: 'move',
      parts: parts('Camera', 'Lens_ring_3', 'Lens_bezel_3', 'Lens_3'),
      axis: 'z',
      keyframes: { pz: [R(T.tele, 0, 'backOut'), R(T.tele + 0.5, -0.09), R(30.1, -0.09), R(30.5, 0)] },
    },
  ];

  // ---------------------------------------------------------------------------- the screen
  const sans = 'InterDisplay-SemiBold.woff2', thin = 'InterDisplay-Light.woff2';
  const span = (start, end, fadeIn = 0.2, fadeOut = 0.2) => ({ start, end, fadeIn, fadeOut });
  /** Layers written in timeline time, moved to a state's own clock (it starts at `t0`). */
  const at = (t0, layers) =>
    layers.map((l) => ({
      ...l,
      ...(l.span ? { span: { ...l.span, start: Math.max(0, l.span.start - t0), end: l.span.end - t0 } } : {}),
      ...(l.keyframes ? { keyframes: Object.fromEntries(Object.entries(l.keyframes).map(([k, ks]) => [k, ks.map((x) => ({ ...x, t: Math.max(0, x.t - t0) }))])) } : {}),
    }));
  /** The live wallpaper, a precomp: every screen that uses it plays the same state, its clock kept in step. */
  const wallpaper = (t0, extra = {}) => ({ name: 'Wallpaper', kind: 'group', group: 'Wallpaper', params: { offset: t0 }, ...extra });

  const appIcon = (i, x, y, color, icon) => [
    { name: `App ${i}`, kind: 'shape', params: { shape: 'rect', x, y, w: 17, h: 17, radius: 26, fill: color }, motion: [{ type: 'pop-in', duration: 0.35, delay: i * 0.035, x, y }] },
    { name: `App ${i} glyph`, kind: 'icon', params: { icon, x, y, size: 9, color: '#ffffff', weight: 2.2 }, motion: [{ type: 'pop-in', duration: 0.35, delay: i * 0.035 + 0.05, x, y }] },
  ];
  const apps = [
    ['#ff6b6b', 'message'], ['#4dabf7', 'mail'], ['#ffd43b', 'sun'], ['#69db7c', 'phone'],
    ['#845ef7', 'music'], ['#ff922b', 'calendar'], ['#20c997', 'location'], ['#f06595', 'heart'],
    ['#748ffc', 'cloud'], ['#ced4da', 'settings'], ['#fab005', 'star'], ['#63e6be', 'clock'],
  ];
  const cols = [17, 39, 61, 83];
  const CAM = { x: cols[3], y: 89 }; // the camera app's icon

  const states = [
    { name: 'Wallpaper', target: 'state', layers: [{ name: 'Waves', kind: 'shader', params: { code: SHADERS.wallpaper }, audio: [{ band: 'bass', target: 'scale', min: 1, max: 1.04 }] }] },
    {
      // Wake: a circular reveal of the wallpaper, a logo that draws itself, the name.
      name: 'Wake',
      target: 'state',
      layers: at(T.wake, [
        { name: 'Reveal', kind: 'shape', params: { shape: 'ellipse', x: 50, y: 50, w: 0, h: 0, fill: '#ffffff' }, keyframes: { 'p.w': [R(T.wake, 0, 'easeOut'), R(T.wake + 1.1, 260)], 'p.h': [R(T.wake, 0, 'easeOut'), R(T.wake + 1.1, 260)] } },
        { ...wallpaper(T.wake), matte: 'alpha' },
        {
          name: 'Logo',
          kind: 'path',
          params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 46, w: 34, h: 34, fill: '#ffffff', stroke: '#ffffff', strokeWidth: 0.35, draw: 0, glow: 1.2 },
          span: span(T.wake + 0.3, 30, 0, 0),
          keyframes: { 'p.draw': [R(T.wake + 0.3, 0, 'easeInOut'), R(T.wake + 1.6, 100)] },
          motion: [{ type: 'breathe', delay: 1.8, speed: 0.5, amount: 0.06, x: 50, y: 46 }],
        },
        { name: 'Name', kind: 'label', params: { text: 'Aster One', x: 50, y: 60, size: 11, font: sans, weight: '600', color: '#ffffff', spacing: 0.02 }, span: span(T.wake + 1.4, 30, 0.5, 0), motion: [{ type: 'slide-in', direction: 'up', duration: 0.7, amount: 0.3 }] },
      ]),
    },
    {
      // Lock screen while the phone comes apart; face unlock (Lottie) once it is whole again.
      name: 'Lock',
      target: 'state',
      layers: at(T.lock, [
        wallpaper(T.lock),
        { name: 'Clock', kind: 'label', params: { text: '9:41', x: 50, y: 20, size: 30, font: thin, weight: '300', color: '#ffffff' }, span: span(T.lock, T.unlock + 0.6, 0.6, 0.3), motion: [{ type: 'slide-in', direction: 'down', duration: 0.8, amount: 0.2 }] },
        { name: 'Date', kind: 'label', params: { text: 'Sunday, December 6', x: 50, y: 11, size: 5.2, font: sans, weight: '600', color: '#ffffffcc' }, span: span(T.lock + 0.2, T.unlock + 0.6, 0.6, 0.3) },
        { name: 'Lock', kind: 'icon', params: { icon: 'lock', x: 50, y: 4.5, size: 5, color: '#ffffffcc' }, span: span(T.lock + 0.2, T.unlock, 0.4, 0.15) },
        { name: 'Unlock', kind: 'lottie', asset: 'unlock.json', params: { start: 0, speed: 1, loop: false }, fit: 'fit', span: span(T.unlock, T.home + 0.1, 0.1, 0.2), motion: [{ type: 'shrink-out', duration: 0.3 }] },
      ]),
    },
    {
      name: 'Home',
      target: 'state',
      layers: [
        wallpaper(T.home),
        ...apps.flatMap(([c, icon], i) => appIcon(i, cols[i % 4], 22 + Math.floor(i / 4) * 12, c, icon)),
        { name: 'Dock', kind: 'shape', params: { shape: 'rect', x: 50, y: 89, w: 92, h: 24, radius: 30, fill: '#ffffff1f' }, motion: [{ type: 'slide-in', direction: 'up', duration: 0.45 }] },
        ...[['#2f9e44', 'phone'], ['#1c7ed6', 'search'], ['#e8590c', 'music'], ['#212529', 'camera']].flatMap(([c, icon], i) => appIcon(12 + i, cols[i], 89, c, icon)),
      ],
    },
    {
      // Camera app: the viewfinder video inside a rounded rectangle (a mask), a shutter button.
      name: 'Camera app',
      target: 'state',
      layers: at(T.tapCamera + 0.1, [
        { name: 'Camera bg', kind: 'solid', params: { color: '#000000' } },
        { name: 'Viewfinder mask', kind: 'shape', params: { shape: 'rect', x: 50, y: 45, w: 100, h: 134, radius: 4, fill: '#ffffff' } },
        { name: 'Viewfinder', kind: 'video', asset: video, matte: 'alpha', fit: 'fill', params: { start: 0, speed: 1, loop: true } },
        { name: 'Grid', kind: 'pattern', params: { pattern: 'grid', color1: '#ffffff30', color2: '#00000000', cells: 3, thickness: 0.02, angle: 0 }, span: span(T.tapCamera + 0.5, 40, 0.3, 0) },
        { name: 'Mode', kind: 'label', params: { text: 'PHOTO', x: 50, y: 79, size: 4.2, font: sans, weight: '600', color: '#ffd43b', spacing: 0.15 }, span: span(T.tapCamera + 0.4, 40, 0.3, 0) },
        { name: 'Shutter ring', kind: 'shape', params: { shape: 'ring', x: 50, y: 88, w: 21, h: 21, fill: '#ffffff', thickness: 9 }, span: span(T.tapCamera + 0.4, 40, 0.3, 0), motion: [{ type: 'pop-in', duration: 0.35, x: 50, y: 88 }] },
        { name: 'Shutter', kind: 'shape', params: { shape: 'ellipse', x: 50, y: 88, w: 16, h: 16, fill: '#ffffff' }, span: span(T.tapCamera + 0.4, 40, 0.3, 0), keyframes: { 'p.w': [R(T.shutter, 16, 'easeOut'), R(T.shutter + 0.08, 13, 'easeOut'), R(T.shutter + 0.3, 16)], 'p.h': [R(T.shutter, 16, 'easeOut'), R(T.shutter + 0.08, 13, 'easeOut'), R(T.shutter + 0.3, 16)] } },
        { name: 'Thumbnail', kind: 'shape', params: { shape: 'rect', x: 18, y: 88, w: 13, h: 13, radius: 20, fill: '#f4a261', stroke: '#ffffff', strokeWidth: 0.8 }, span: span(T.shutter + 0.25, 40, 0, 0), motion: [{ type: 'pop-in', duration: 0.4, x: 18, y: 88 }] },
        { name: 'Shot flash', kind: 'solid', params: { color: '#ffffff' }, opacity: 0.75, span: span(T.shutter + 0.02, T.shutter + 0.16, 0.02, 0.12) },
      ]),
    },
    {
      // Widgets: live values from a JSON template.
      name: 'Widgets',
      target: 'state',
      layers: [
        wallpaper(T.widgets),
        {
          name: 'Today',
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
          span: span(0, 6, 0, 0),
          motion: [{ type: 'slide-in', direction: 'up', duration: 0.6, amount: 0.25 }],
        },
      ],
    },
    {
      // AsterLink: no cell service, the phone finds the satellite, locks on and runs a speed test.
      name: 'Satellite',
      target: 'state',
      layers: at(T.sky, [
        wallpaper(T.sky, { opacity: 0.55 }),
        { name: 'Night', kind: 'solid', params: { color: '#020410' }, opacity: 0.45 },
        { name: 'Search track', kind: 'shape', params: { shape: 'ring', x: 50, y: 40, w: 46, h: 46, fill: '#ffffff1c', thickness: 6 }, span: span(T.sky + 0.2, T.link, 0.3, 0.2) },
        { name: 'Search arc', kind: 'shape', params: { shape: 'arc', x: 50, y: 40, w: 46, h: 46, fill: '#8fb4ff', thickness: 6, start: 0, sweep: 80 }, span: span(T.sky + 0.2, T.link, 0.3, 0.2), motion: [{ type: 'spin', speed: 0.8, x: 50, y: 40 }] },
        { name: 'Search icon', kind: 'icon', params: { icon: 'signal', x: 50, y: 40, size: 15, color: '#ffffff' }, span: span(T.sky + 0.2, T.link, 0.3, 0.2), motion: [{ type: 'breathe', speed: 1.2, amount: 50 }] },
        { name: 'Search text', kind: 'label', params: { text: 'No cell service', x: 50, y: 56, size: 5.2, font: sans, weight: '600' }, span: span(T.sky + 0.3, T.link, 0.3, 0.2) },
        { name: 'Search sub', kind: 'label', params: { text: 'Finding a satellite…', x: 50, y: 60.5, size: 4, font: sans, weight: '600', color: '#ffffffaa' }, span: span(T.sky + 0.9, T.link, 0.3, 0.2), motion: [{ type: 'breathe', speed: 1, amount: 40 }] },
        { name: 'Link glow', kind: 'shape', params: { shape: 'ellipse', x: 50, y: 22, w: 30, h: 30, fill: '#8fb4ff', glow: 0.4 }, opacity: 0.18, span: span(T.link + 0.1, 60, 0.2, 0), motion: [{ type: 'pulse', amount: 14, speed: 0.8, x: 50, y: 22 }] },
        { name: 'Link ring', kind: 'shape', params: { shape: 'ring', x: 50, y: 22, w: 26, h: 26, fill: '#8fb4ff', thickness: 8 }, span: span(T.link + 0.1, 60, 0, 0), motion: [{ type: 'pop-in', duration: 0.45, x: 50, y: 22 }] },
        { name: 'Link mark', kind: 'path', params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 22, w: 13, h: 13, fill: '#ffffff', stroke: '#ffffff', strokeWidth: 0.3 }, span: span(T.link + 0.2, 60, 0, 0), motion: [{ type: 'pop-in', duration: 0.45, x: 50, y: 22 }] },
        { name: 'Link title', kind: 'label', params: { text: 'Connected via AsterLink', x: 50, y: 35, size: 5.2, font: sans, weight: '600' }, span: span(T.link + 0.35, 60, 0.3, 0), motion: [{ type: 'slide-in', direction: 'up', duration: 0.5, amount: 3 }] },
        { name: 'Link sub', kind: 'label', params: { text: 'Satellite · 550 km overhead', x: 50, y: 39.5, size: 3.8, font: sans, weight: '600', color: '#8fb4ff' }, span: span(T.link + 0.5, 60, 0.3, 0) },
        ...speedTest(T.speed, T.speed + 3.2, true),
        ...speedTest(T.speed + 3.2, 60, false),
      ]),
    },
  ];

  /** The speed test card: counting up (live) or at its result. */
  function speedTest(start, end, live) {
    const v = (from, to, decimals = 0) => (live ? { from, to, decimals } : to);
    return [
      {
        name: live ? 'Speed test' : 'Speed result',
        kind: 'uimock',
        params: {
          font: sans,
          scale: 1.0,
          template: JSON.stringify({
            theme: { background: '#00000000', foreground: '#ffffff', accent: '#8fb4ff', muted: '#ffffffaa' },
            rows: [
              { type: 'spacer', weight: 3.2 },
              { type: 'value', label: 'Download', value: v(0, 942), unit: 'Mbps' },
              { type: 'value', label: 'Upload', value: v(0, 186), unit: 'Mbps' },
              { type: 'value', label: 'Latency', value: v(90, 24), unit: 'ms' },
              { type: 'bar', label: 'Signal', value: v(12, 96) },
              { type: 'spacer', weight: 0.15 },
            ],
          }),
        },
        span: span(start, end, live ? 0.35 : 0, 0),
        ...(live ? { motion: [{ type: 'slide-in', direction: 'up', duration: 0.5, amount: 8 }] } : {}),
      },
    ];
  }

  // Layers that belong to the Screen itself draw over whichever state plays: status bar, touches,
  // the notification, the volume pill and the title card.
  const statusUntil = T.sky;
  const ownLayers = [
    { name: 'Status', kind: 'label', params: { text: '9:41', x: 12, y: 3, size: 4.4, font: sans, weight: '600', align: 'left' }, span: span(T.home, D, 0.3, 0) },
    { name: 'Battery icon', kind: 'icon', params: { icon: 'battery', x: 88, y: 3, size: 6, color: '#ffffff' }, span: span(T.home, D, 0.3, 0) },
    { name: 'Wifi icon', kind: 'icon', params: { icon: 'wifi', x: 78, y: 3, size: 5, color: '#ffffff' }, span: span(T.home, statusUntil, 0.3, 0.2) },
    { name: 'No service', kind: 'label', params: { text: 'No service', x: 77, y: 3, size: 3.6, font: sans, weight: '600', color: '#ffffffaa', align: 'right' }, span: span(T.sky + 0.2, T.link, 0.2, 0.2) },
    { name: 'Sat badge', kind: 'path', params: { d: STAR, vbw: 24, vbh: 24, x: 74.5, y: 3, w: 4.4, h: 4.4, fill: '#8fb4ff', stroke: '#8fb4ff', strokeWidth: 0.5 }, span: span(T.link + 0.2, D, 0.2, 0), motion: [{ type: 'pop-in', duration: 0.35, x: 74.5, y: 3 }] },
    { name: 'Sat label', kind: 'label', params: { text: 'SAT', x: 71, y: 3, size: 3.6, font: sans, weight: '600', color: '#8fb4ff', align: 'right', spacing: 0.08 }, span: span(T.link + 0.3, D, 0.2, 0) },
    { name: 'Tap camera', kind: 'touch', params: { x: CAM.x, y: CAM.y, at: 0.25, hold: 0.12, size: 16 }, span: span(T.tapCamera - 0.25, T.tapCamera + 0.7, 0, 0) },
    { name: 'Tap shutter', kind: 'touch', params: { x: 50, y: 88, at: 0.2, hold: 0.1, size: 16 }, span: span(T.shutter - 0.2, T.shutter + 0.6, 0, 0) },
    { name: 'Swipe home', kind: 'touch', params: { x: 50, y: 97, at: 0.05, hold: 0.3, swipe: 'up', distance: 35, size: 16 }, span: span(T.swipe - 0.05, T.swipe + 0.8, 0, 0) },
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
    { name: 'Card dim', kind: 'solid', params: { color: '#000000' }, opacity: 0.9, span: span(T.finale + 0.4, D, 0.6, 0) },
    {
      name: 'Logo end',
      kind: 'path',
      params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 30, w: 30, h: 30, fill: '#ffffff', stroke: '#ffffff', strokeWidth: 0.35, draw: 0, glow: 0.7 },
      span: span(T.finale + 0.6, D, 0, 0),
      keyframes: { 'p.draw': [R(T.finale + 0.6, 0, 'easeInOut'), R(T.finale + 1.8, 100)] },
      motion: [{ type: 'spin', delay: 2, speed: 0.05, x: 50, y: 30 }],
      audio: [{ band: 'bass', target: 'scale', min: 1, max: 1.08 }],
    },
    { name: 'Title', kind: 'label', params: { text: 'Aster One', x: 50, y: 42, size: 13, font: sans, weight: '600', color: '#ffffff' }, span: span(T.finale + 1.6, D, 0.6, 0), motion: [{ type: 'slide-in', direction: 'up', duration: 0.8, amount: 0.25 }] },
    { name: 'Tagline', kind: 'label', params: { text: 'Satellite internet. Built in.', x: 50, y: 50, size: 4.6, font: thin, weight: '300', color: '#ffffffdd' }, span: span(T.finale + 2.3, D, 0.6, 0) },
    { name: 'Coming soon', kind: 'label', params: { text: 'COMING SOON', x: 50, y: 86, size: 4, font: sans, weight: '600', color: '#8fb4ff', spacing: 0.3 }, span: span(T.finale + 3.2, D, 0.8, 0), motion: [{ type: 'breathe', speed: 0.6, amount: 0.05, x: 50, y: 86 }] },
  ];

  // ---------------------------------------------------------------------------- titles over the frame
  // A screen Surface: supers, callouts that stay on their parts while the camera moves, a dip to
  // black. Callouts have a landscape and a portrait layout, for the vertical cut.
  /**
   * A title lockup: a small, letter-spaced eyebrow in the accent colour over a big headline that
   * wraps to the frame (subtitle layers without a box), sized for 16:9 and again for 9:16.
   */
  const lockup = (name, eyebrow, headline, start, end, o = {}) =>
    [['landscape', 6.0, 78, o.y ?? 81], ['portrait', 6.0, 86, o.y ?? 76]].flatMap(([aspect, size, width, y]) => {
      const aspects = aspect === 'landscape' ? ['landscape', 'square'] : ['portrait'];
      const s0 = o.size ? o.size * (size / 6.4) : size;
      const enter = (d) => [{ type: 'slide-in', direction: 'up', duration: 0.8, amount: 2.5, delay: d }, { type: 'fade-out', duration: 0.35 }];
      return [
        ...(eyebrow ? [{ name: `${name} eyebrow (${aspect})`, kind: 'label', aspects, params: { text: eyebrow, x: 50, y: y - (aspect === 'landscape' ? 3.2 : 2.2), size: s0 * 0.36, font: sans, weight: '600', color: '#8fb4ff', spacing: 0.32, case: 'upper', shadow: 30, shadowColor: '#000000aa' }, span: span(start, end, 0.4, 0.3), motion: enter(0) }] : []),
        { name: `${name} (${aspect})`, kind: 'subtitle', aspects, params: { text: headline, x: 50, y: y + 1, anchor: 'top', size: s0, width, font: sans, weight: '600', color: '#ffffff', backgroundOpacity: 0, spacing: -0.02, shadow: 25, shadowColor: '#000000aa' }, span: span(start + 0.12, end, 0.45, 0.3), motion: enter(0.12) },
      ];
    });
  const callout = (name, text, follow, start, end, land, port) =>
    [['landscape', land], ['portrait', port]].map(([aspect, p]) => ({
      name: `${name} (${aspect})`,
      kind: 'callout',
      follow,
      occlude: false,
      aspects: aspect === 'landscape' ? ['landscape', 'square'] : ['portrait'],
      params: { text, x: p[0], y: p[1], size: aspect === 'landscape' ? 2.8 : 3.8, font: sans, weight: '600', color: '#ffffff', line: '#8fb4ffcc', lineWidth: 0.16, marker: 'ring', dot: 0.9, shape: 'elbow', glow: 0.6, shadow: 20, draw: 0 },
      span: span(start, end, 0, 0.35),
      keyframes: { 'p.draw': [R(start, 0, 'easeOut'), R(start + 0.9, 100)] },
    }));
  const hud = {
    name: 'Titles',
    target: 'screen',
    layers: [
      ...callout('Processor', 'X1 · 3 nm', 'Processor', 8.9, T.drive[0] - 0.1, [74, 18], [62, 14]),
      ...callout('Battery', '5,200 mAh · two days', 'Battery label', 9.1, T.drive[0] - 0.1, [76, 72], [64, 84]),
      ...callout('Coil', 'Qi2 magnetic charging', 'Coil windings', 9.3, T.drive[0] - 0.1, [22, 80], [32, 90]),
      ...callout('Receiver', 'AsterLink satellite receiver', 'Satellite receiver', T.receiver[0] + 1.3, T.receiver[1], [70, 26], [50, 16]),
      ...lockup('Intro', 'Introducing', 'Aster One', 1.2, 4.3, { y: 86 }),
      ...lockup('Inside', 'Engineered inside out', 'Every layer, reconsidered.', 8.4, T.drive[0] + 0.4, { size: 5.4 }),
      ...lockup('Receiver', 'Patent pending · 1.6 mm', 'A satellite receiver smaller than a grain of rice.', T.receiver[0] + 1.9, T.receiver[1] + 0.1, { size: 4.6 }),
      ...lockup('Display', 'ProMotion OLED', 'Brilliant. Fluid. Always on.', 21.0, 23.4, { size: 5.0 }),
      ...callout('Tele', '5× periscope telephoto', 'Lens 3', T.tele + 0.5, 30.6, [72, 24], [56, 14]),
      ...lockup('Tele', '5× periscope telephoto', 'Get closer from further.', 28.6, 30.7, { size: 5.0 }),
      ...callout('Satellite', 'AsterLink orbit · 550 km', 'Satellite glow', T.link + 0.4, T.orbit[1] - 0.1, [74, 20], [58, 12]),
      ...lockup('No towers', 'AsterLink', 'No towers.', T.sky + 0.4, T.orbit[0] - 0.05, { size: 7.2 }),
      ...lockup('No dead zones', 'Satellite internet, built in', 'No dead zones.', T.orbit[0] + 0.5, T.orbit[1] - 0.1, { size: 7.2 }),
      ...lockup('Everywhere', 'Up to 942 Mbps', 'Fast internet. Everywhere.', T.orbit[1] + 0.5, 38.5, { size: 6.4, y: 12 }),
      // The end card: the picture dims to black and the lockup takes the frame.
      { name: 'End dim', kind: 'solid', params: { color: '#020306' }, span: span(43.4, D, 0.8, 0) },
      { name: 'End mark', kind: 'path', params: { d: STAR, vbw: 24, vbh: 24, x: 50, y: 34, w: 9, h: 9, fill: '#ffffff', stroke: '#ffffff', strokeWidth: 0.3, draw: 0, glow: 0.5 }, span: span(43.8, D, 0, 0), keyframes: { 'p.draw': [R(43.8, 0, 'easeInOut'), R(44.6, 100)] } },
      ...lockup('End', 'Satellite internet. Built in.', 'Aster One', 44.3, D, { y: 50, size: 9 }),
      ...lockup('End date', null, 'Coming 2027', 44.9, D, { y: 66, size: 3.2 }),
      // Fades: in from black, a dip into the night scene, out at the end.
      { name: 'Dip', kind: 'solid', params: { color: '#000000' }, keyframes: { opacity: [R(0, 1, 'easeOut'), R(0.9, 0, 'step'), R(T.sky - 0.45, 0, 'easeIn'), R(T.sky, 1, 'easeOut'), R(T.sky + 0.45, 0, 'step'), R(D - 0.6, 0, 'easeIn'), R(D, 1)] } },
    ],
  };

  // ---------------------------------------------------------------------------- the Surfaces
  const click = (t) => [R(t, 0, 'easeIn'), R(t + 0.07, 1, 'linear'), R(t + 0.2, 1, 'easeOut'), R(t + 0.3, 0)];
  const button = (name, mesh, presses) => ({ name, target: { mesh, object: 'Aster One' }, material: { baseOpacity: 0, emissive: 0 }, layers: [], pressDepth: 0.5, keyframes: { press: presses.flatMap(click) } });

  setup.surfaces = [
    ...states,
    {
      name: 'Screen',
      target: { mesh: 'Display', object: 'Display', facing: 'front' },
      resolution: 1024,
      // Emissive 1: the screen shows its content in exactly its colours, like a real display.
      material: { baseColor: '#010102', emissive: 1, glass: false, look: 'oled', pixelDensity: 1080 },
      uv: { projection: 'planar' },
      plays: [
        { state: 'Wake', at: T.wake },
        { state: 'Lock', at: T.lock, transition: { type: 'fade', duration: 0.6 } },
        { state: 'Home', at: T.home, transition: { type: 'fade', duration: 0.3 } },
        { state: 'Camera app', at: T.tapCamera + 0.1, transition: { type: 'slide', direction: 'up', duration: 0.35 } },
        { state: 'Widgets', at: T.widgets, transition: { type: 'push', direction: 'up', duration: 0.4 } },
        { state: 'Satellite', at: T.sky, transition: { type: 'fade', duration: 0.5 } },
      ],
      layers: ownLayers,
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
        { name: 'Spin', kind: 'shader', params: { code: SHADERS.haloSpin }, span: span(T.action + 0.1, T.sky, 0.1, 0.5) },
        { name: 'Signal', kind: 'blink', params: { color: '#9fc0ff', mode: 'pulse', on: 0.4, off: 0.4, fade: 0.3, min: 0.25 }, span: span(T.link, D, 0.4, 0) },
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
      material: { baseColor: '#020204', emissive: 0.6, glass: true, roughness: 0.03 },
      layers: [{ name: 'Coating', kind: 'gradient', params: { type: 'radial', color1: i === 3 ? '#5a2f7a' : '#2b2f7a', color2: '#020204', angle: 0, spin: 0 }, opacity: 0.55, audio: [{ band: 'treble', target: 'opacity', min: 0.35, max: 0.9 }] }],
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
    // The inside is printed, not glowing: lit by the scene like the real parts.
    {
      name: 'Circuit',
      target: { mesh: 'Board', object: 'Logic board', facing: 'front' },
      resolution: 2048,
      material: { baseColor: '#0b1712', emissive: 0, roughness: 0.38 },
      uv: { projection: 'planar' },
      layers: [
        { name: 'Board', kind: 'shader', params: { code: SHADERS.pcb } },
        ...[
          ['U2401', 33, 56], ['C1203', 47, 18], ['J5100', 56, 8], ['FL220', 78, 70], ['L1802', 12, 84], ['R3301', 64, 46], ['Q900', 90, 30], ['TP14', 24, 30], ['C88', 70, 88], ['U1400', 8, 52],
        ].map(([text, x, y]) => ({ name: `Silk ${text}`, kind: 'label', params: { text, x, y, size: 1.9, font: 'Condensed', weight: '600', color: '#c7cbc3', spacing: 0.05 } })),
        { name: 'Board ID', kind: 'label', params: { text: 'ASTER-A1 820-02911 REV 05', x: 42, y: 93, size: 2.2, font: 'Condensed', weight: '600', color: '#c7cbc3', spacing: 0.08 } },
      ],
    },
    {
      name: 'Satellite receiver',
      target: { mesh: 'Satellite_receiver', object: 'Logic board', facing: 'front' },
      resolution: 256,
      material: { baseColor: '#1a1d24', emissive: 0, roughness: 0.3 },
      uv: { projection: 'planar' },
      layers: [
        { name: 'Lid', kind: 'shader', params: { code: SHADERS.etch } },
        { name: 'Mark', kind: 'label', params: { text: 'AL1', x: 50, y: 42, size: 34, font: 'Condensed', weight: '600', color: '#5d626c' } },
        { name: 'Lot', kind: 'label', params: { text: '2648', x: 50, y: 72, size: 20, font: 'Condensed', weight: '600', color: '#4c5058' } },
        { name: 'Pin 1', kind: 'shape', params: { shape: 'ellipse', x: 18, y: 18, w: 9, h: 9, fill: '#3a3e46' } },
      ],
    },
    {
      name: 'Processor',
      target: { mesh: 'Processor', object: 'Logic board', facing: 'front' },
      resolution: 512,
      material: { baseColor: '#16181c', emissive: 0, roughness: 0.32 },
      uv: { projection: 'planar' },
      layers: [
        { name: 'Lid', kind: 'shader', params: { code: SHADERS.etch } },
        { name: 'Logo', kind: 'path', params: { d: STAR, vbw: 24, vbh: 24, x: 22, y: 22, w: 13, h: 13, fill: '#5a5f69', stroke: '#00000000', strokeWidth: 0 } },
        { name: 'Chip name', kind: 'label', params: { text: 'X1', x: 50, y: 42, size: 26, font: sans, weight: '600', color: '#6a6f79' } },
        { name: 'Part no', kind: 'label', params: { text: 'APX1 2639 · 3NM', x: 50, y: 62, size: 7, font: 'Condensed', weight: '600', color: '#575c65', spacing: 0.06 } },
        { name: 'Lot', kind: 'label', params: { text: '339S01244 TW', x: 50, y: 74, size: 6, font: 'Condensed', weight: '600', color: '#4f535b', spacing: 0.06 } },
      ],
    },
    {
      name: 'Battery label',
      target: { mesh: 'Battery', object: 'Battery', facing: 'front' },
      resolution: 1024,
      material: { baseColor: '#17191d', emissive: 0, roughness: 0.55 },
      uv: { projection: 'planar' },
      layers: [
        { name: 'Wrap', kind: 'solid', params: { color: '#17191d' } },
        { name: 'Label', kind: 'shape', params: { shape: 'rect', x: 50, y: 42, w: 78, h: 72, radius: 3, fill: '#1f2227', stroke: '#2c3036', strokeWidth: 0.3 } },
        { name: 'Brand', kind: 'path', params: { d: STAR, vbw: 24, vbh: 24, x: 22, y: 18, w: 6, h: 6, fill: '#c9ccd2', stroke: '#00000000', strokeWidth: 0 } },
        { name: 'Type', kind: 'label', params: { text: 'Li-ion Polymer Battery', x: 27, y: 18, size: 4.2, font: sans, weight: '600', color: '#c9ccd2', align: 'left' } },
        { name: 'Rating', kind: 'label', params: { text: '3.87 V   5,200 mAh   20.12 Wh', x: 19, y: 26, size: 3.4, font: 'Condensed', weight: '600', color: '#aeb2b9', align: 'left' } },
        { name: 'Model', kind: 'label', params: { text: 'A3127  ·  616-00981', x: 19, y: 31, size: 3.0, font: 'Condensed', weight: '600', color: '#8e939b', align: 'left' } },
        ...['Do not puncture, crush or expose to fire.', 'Do not disassemble. Risk of fire and burns.', 'Use only with the device it was designed for.'].map((text, i) => ({ name: `Warning ${i + 1}`, kind: 'label', params: { text, x: 19, y: 42 + i * 4.2, size: 2.4, font: 'Condensed', weight: '600', color: '#7d828a', align: 'left' } })),
        { name: 'Cells', kind: 'label', params: { text: 'Li-ion', x: 26, y: 64, size: 3, font: 'Condensed', weight: '600', color: '#8e939b' } },
        { name: 'Origin', kind: 'label', params: { text: 'Made in Vietnam', x: 62, y: 64, size: 2.6, font: 'Condensed', weight: '600', color: '#7d828a' } },
        { name: 'Barcode mask', kind: 'shape', params: { shape: 'rect', x: 72, y: 26, w: 16, h: 6, fill: '#ffffff' } },
        { name: 'Barcode bars', kind: 'pattern', matte: 'alpha', params: { pattern: 'stripes', color1: '#aab0b8', color2: '#00000000', cells: 120, thickness: 0.45, angle: 90 } },
      ],
    },
    {
      name: 'Coil windings',
      target: { mesh: 'Coil', object: 'Charging coil', facing: 'front' },
      resolution: 1024,
      material: { baseOpacity: 0, emissive: 0, roughness: 0.3 },
      uv: { projection: 'planar' },
      layers: [{ name: 'Wire', kind: 'shader', params: { code: SHADERS.windings } }],
    },
    // The satellite: solar cells, a beacon, a glowing feed horn when it locks on, and the beam.
    {
      name: 'Solar cells',
      target: { mesh: 'Solar_panels', object: 'Satellite' },
      resolution: 1024,
      material: { baseColor: '#0a1230', emissive: 0, glass: true, roughness: 0.12 },
      uv: { projection: 'box' },
      layers: [{ name: 'Cells', kind: 'shader', params: { code: SHADERS.cells } }],
    },
    {
      name: 'Insulation',
      target: { mesh: 'Bus', object: 'Satellite' },
      resolution: 1024,
      material: { baseColor: '#b8862e', emissive: 0, glass: true, roughness: 0.25 },
      uv: { projection: 'box' },
      layers: [{ name: 'Foil', kind: 'shader', params: { code: SHADERS.foil } }],
    },
    {
      name: 'Beacon',
      target: { mesh: 'Beacon', object: 'Satellite' },
      material: { baseColor: '#2a0808', emissive: 5 },
      layers: [{ name: 'Blink', kind: 'blink', params: { color: '#ff4a3d', mode: 'double', on: 0.06, off: 0.14, fade: 0.04, glow: 1 } }],
    },
    {
      name: 'Satellite glow',
      target: { mesh: 'Feed', object: 'Satellite' },
      material: { baseColor: '#141826', emissive: 4 },
      layers: [{ name: 'Locked', kind: 'breathing', params: { color: '#9fc0ff', period: 1.2, min: 0.4, max: 1, glow: 0.8 }, span: span(T.link - 0.2, D, 0.3, 0) }],
    },
    {
      name: 'Night side',
      target: { mesh: 'Earth', object: 'Earth' },
      resolution: 2048,
      material: { baseColor: '#03060d', emissive: 1.2, glass: false, roughness: 1 },
      // Wrapped around the x axis, so the poles are off to the sides and the top, where the camera
      // looks, is the equator: no pinching.
      uv: { projection: 'cylindrical', axis: 'x' },
      layers: [{ name: 'Earth at night', kind: 'shader', params: { code: SHADERS.earth } }],
    },
    {
      name: 'Beam',
      target: { mesh: 'Beam', object: 'Beam' },
      resolution: 1024,
      material: { baseOpacity: 0, emissive: 3, glass: false },
      uv: { projection: 'cylindrical', axis: 'y' },
      layers: [{ name: 'Data', kind: 'shader', params: { code: SHADERS.beam }, span: span(T.link, D, 0, 0), motion: [{ type: 'wipe-in', direction: 'down', duration: 0.9 }], audio: [{ band: 'level', target: 'opacity', min: 0.75, max: 1 }] }],
    },
    button('Power', 'Power_button', [T.power, T.finale + 0.2]),
    button('Volume up', 'Volume_up', [T.volume, T.volume + 0.32]),
    button('Action', 'Action_button', [T.action]),
    hud,
  ];

  setup.scenes = [
    { name: 'Awaken', start: 0, end: 7, loop: false, next: 'Inside', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Inside', start: 7, end: 19, loop: false, next: 'Display', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Display', start: 19, end: 27, loop: false, next: 'Camera', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Camera', start: 27, end: T.sky, loop: false, next: 'Everywhere', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Everywhere', start: T.sky, end: T.finale, loop: false, next: 'Finale', transition: { duration: 0.8, ease: 'easeInOut' } },
    { name: 'Finale', start: T.finale, end: D, loop: false, next: 'Awaken', transition: { duration: 1, ease: 'easeInOut' } },
  ];

  // Cut-downs for social, from the same timeline: nothing is copied.
  const r = (start, end) => ({ start, end });
  const fifteen = [r(4.4, 7), r(13.6, 16), r(32.8, 39.6), r(42.8, D)];
  setup.edits = [
    { name: '30s', cuts: [r(3, 7), r(8, 10.6), r(13.4, 16.4), r(19, 24), r(27.5, 30.8), r(T.sky, T.finale), r(42.9, D)] },
    { name: '15s', cuts: fifteen },
    { name: '6s', cuts: [r(33.4, 35.4), r(36.2, 37.8), r(43.6, D)] },
    { name: 'Vertical 15s', cuts: fifteen, size: [1080, 1920], reframe: 'crop' },
  ];

  // Sound-off subtitles, delivered as .srt next to each film.
  setup.captions = {
    burnIn: false,
    cues: [
      { start: 1.0, end: 4.4, text: 'Meet Aster One.' },
      { start: 8.4, end: 12.6, text: 'Every layer, reconsidered.' },
      { start: 12.9, end: 16.9, text: 'A patent-pending satellite receiver,\nsmaller than a grain of rice.' },
      { start: 19.4, end: 26.4, text: 'A display that keeps up with you.' },
      { start: 27.8, end: 30.6, text: 'A 5× periscope telephoto.' },
      { start: 31.4, end: 35.2, text: 'No towers. No dead zones.' },
      { start: 35.4, end: 39.6, text: 'Fast satellite internet, everywhere.' },
      { start: 41.5, end: 45.5, text: 'Aster One. Coming 2027.' },
    ],
  };
  setup.camera = { shots: [], keys: [] };
  const applied = await f.applySetup(setup);
  if (applied.errors.length) return { ...applied };

  // ---------------------------------------------------------------------------- explode and rebuild
  // Each layer leaves along the phone's own axis (front parts forwards, back parts backwards),
  // outer layers first; then they come back, inner layers first.
  const SPREAD = [
    ['glass', 1.0],
    ['camera', -0.92],
    ['display', 0.74],
    ['back', -0.6],
    ['board', 0.38],
    ['battery', 0.38],
    ['coil', -0.3],
  ];
  const nameOf = (key) => PARTS.find(([k]) => k === key)[1];
  const seated = Object.fromEntries(SPREAD.map(([key]) => [key, [...f.doc().objects.find((o) => o.id === ids[key]).position]]));
  await f.agent('animate_explode', { objects: SPREAD.map(([k]) => nameOf(k)), axis: 'z', distances: SPREAD.map(([, d]) => d), start: T.split, duration: 1.5, stagger: 0.07 });
  // animate_explode takes each part's assembled place at the end of its move: hold the seated
  // place there, then let it write the way back.
  const back = [...SPREAD].reverse();
  const DUR = 1.3, STAG = 0.08;
  f.store.getState().mutate((d) => {
    back.forEach(([key], i) => {
      const o = d.objects.find((x) => x.id === ids[key]);
      const t = Math.round((T.join + i * STAG + DUR) * 1000) / 1000;
      o.tracks.pz = [...o.tracks.pz, { id: `khold${i}`, t, v: seated[key][2], ease: 'easeInOut' }].sort((a, b) => a.t - b.t);
    });
  });
  await f.agent('animate_explode', { objects: back.map(([k]) => nameOf(k)), axis: 'z', distances: back.map(([, d]) => d), start: T.join, duration: DUR, stagger: STAG, mode: 'assemble' });

  // ---------------------------------------------------------------------------- camera
  // Ready-made moves start from a view set here, right before the move is made.
  const move = async (t, position, target, fov, o) => {
    await X.at(t);
    f.engine.applyPose({ position, target, fov });
    A.createCameraMove({ focus: null, ease: 'easeInOut', amount: 0.5, direction: 1, start: t, ...o });
  };
  await move(0, [0.22, 1.56, 1.05], [0, 1.5, 0], 26, { kind: 'push', duration: 2.4, amount: 0.3 });
  await move(2.4 + F, [1.1, 1.25, 4.6], [0, 0.92, 0], 30, { kind: 'reveal', duration: 4.5, amount: 0.4, direction: -1 });
  await move(7, [-0.4, 1.3, 5.6], [0.15, 0.92, 0], 34, { kind: 'orbit', duration: T.drive[0] - 7, amount: 0.05, direction: -1 });
  await move(T.receiver[1] + F, [-2.6, 2.6, 3.4], [0, 0.85, 0], 30, { kind: 'orbit', duration: 18.9 - T.receiver[1] - F, amount: 0.05, direction: 1 });
  await move(19, [0.75, 1.05, 4.5], [0, 0.92, 0], 30, { kind: 'push', duration: 7.9, amount: 0.4 });
  await move(27, [-1.3, 2.0, 3.7], [0, 1.3, 0], 28, { kind: 'close-up', duration: T.sky - 27 - 0.1, amount: 0.7, focus: ids.camera });
  await move(T.finale, [-1.2, 1.5, 3.4], [0, 0.95, 0], 30, { kind: 'crane-down', duration: D - T.finale, amount: 0.3 });

  // Where the satellite receiver is while the phone is apart (it rides with the board).
  await X.at(T.receiver[0] + 1);
  const rx = (() => {
    const e = f.engine.objects.get(ids.board);
    let mesh = null;
    e.root.traverse((m) => m.isMesh && /^Satellite_receiver/.test(m.name) && (mesh = m));
    const box = new mesh.geometry.boundingBox.constructor().setFromObject(mesh);
    const c = box.getCenter(box.min.clone());
    return [c.x, c.y, c.z];
  })();
  const ry = (400 * Math.PI) / 180; // the phone's turn while it is apart
  /** A point in the phone's own frame (scene units), turned with the phone. */
  const turn = ([x, y, z]) => [x * Math.cos(ry) + z * Math.sin(ry), y, -x * Math.sin(ry) + z * Math.cos(ry)];
  const add = (v, w) => v.map((x, i) => x + w[i]);

  const st = f.store.getState();
  /** Camera keys through shots: `path` "spline" flows through them on a smooth curve. */
  function keys(list, from, to) {
    const made = list.map((k, i) => {
      const shotId = st.addShot({ name: k.name, position: k.position, target: k.target, fov: k.fov, ...(k.focus ? { focus: k.focus } : {}) });
      // A cut: the key before it holds ("step") and the camera jumps.
      return { id: `k${k.name.replace(/\W+/g, '')}${i}`, t: Math.round(k.t * 1000) / 1000, shotId, ease: list[i + 1]?.cut ? 'step' : (k.ease ?? 'easeInOut'), path: k.path ?? 'spline' };
    });
    st.mutate((d) => {
      d.cameraKeys = [...d.cameraKeys.filter((k) => k.t < from - 1e-3 || k.t > to + 1e-3), ...made].sort((a, b) => a.t - b.t);
    });
  }
  // The drive-through: in low from the side, up the gap between the display and the board, out of
  // the top; then down onto the board, the focus racking from the processor onto the receiver.
  const fly = [
    [[2.1, 0.45, 1.1], [0, 0.5, 0.45]],
    [[0.2, 0.42, 0.56], [0, 1.0, 0.33]],
    [[0.0, 1.3, 0.56], [0, 1.8, 0.3]],
    [[0.0, 2.4, 0.85], [0, 1.3, 0.3]],
  ];
  const [d0, d1] = T.drive;
  const receiverView = add(rx, turn([0.05, 0.12, 0.42]));
  keys(
    [
      ...fly.map(([p, t], i) => ({ name: `↝ Drive ${i + 1}`, t: d0 + ((d1 - d0) * i) / (fly.length - 1), position: turn(p), target: turn(t), fov: 50, ease: i === 0 ? 'easeIn' : 'linear' })),
      { name: '↝ Board', t: T.receiver[0] + 0.9, position: add(rx, turn([0.25, 0.25, 0.75])), target: add(rx, turn([-0.15, -0.25, 0])), fov: 34, focus: add(rx, turn([-0.2, -0.32, 0])), ease: 'easeInOut' },
      { name: '↝ Receiver', t: T.receiver[0] + 1.9, position: receiverView, target: rx, fov: 28, focus: rx, path: 'linear' },
      { name: '↝ Receiver hold', t: T.receiver[1], position: add(receiverView, turn([-0.04, -0.02, -0.06])), target: rx, fov: 27, focus: rx, path: 'linear' },
    ],
    d0,
    T.receiver[1],
  );
  // Everywhere: on the screen as service drops, out and up to find the satellite overhead and the
  // beam reaching down, across the sky, and back to the speed test on the screen.
  const [o0, o1] = T.orbit;
  const O = (x, y, z) => [ORBIT[0] + x, ORBIT[1] + y, ORBIT[2] + z];
  keys(
    [
      { name: '✦ No service', t: T.sky, position: [-0.45, 1.0, 4.1], target: [0, 0.95, 0], fov: 30, path: 'linear' },
      { name: '✦ No service end', t: o0 - F, position: [-0.4, 1.0, 3.6], target: [0, 0.95, 0], fov: 30, path: 'linear' },
      { name: '✦ Orbit', t: o0, cut: true, position: O(4.2, 3.4, 9.6), target: O(0, 2.6, -4), fov: 38, path: 'linear', ease: 'linear' },
      { name: '✦ Orbit end', t: o1 - F, position: O(2.4, 3.2, 7.6), target: O(0, 2.7, -4), fov: 36, path: 'linear' },
      { name: '✦ Overhead', t: o1, cut: true, position: [0.95, 0.5, 4.7], target: [0, 1.6, 0], fov: 42 },
      { name: '✦ Across', t: 37.7, position: [-0.85, 0.5, 4.3], target: [0, 1.62, 0], fov: 42 },
      { name: '✦ Speed', t: 38.6, position: [-0.4, 1.02, 3.7], target: [0, 0.95, 0], fov: 30, path: 'linear' },
      { name: '✦ Speed hold', t: T.finale - F, position: [-0.34, 1.0, 3.35], target: [0, 0.95, 0], fov: 30, path: 'linear' },
    ],
    T.sky,
    T.finale - F,
  );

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

  /** The soundtrack: a dark drone, a riser into the split, a pulse while the parts float, UI sounds, the satellite link, a closing chord. */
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
    // Drone: A minor with a slowly opening filter; it darkens into the night scene and opens at the end.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(220, 0);
    lp.frequency.exponentialRampToValueAtTime(1600, T.split);
    lp.frequency.exponentialRampToValueAtTime(500, T.seated + 1);
    lp.frequency.exponentialRampToValueAtTime(900, T.sky);
    lp.frequency.exponentialRampToValueAtTime(320, T.link);
    lp.frequency.exponentialRampToValueAtTime(2400, LEN);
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
    // Halo ignition shimmer.
    for (const [i, fq] of [880, 1318.5, 1760, 2637].entries()) tone(fq, T.haloOn + i * 0.18, 2.5, 0.05, 'sine', 0.3);
    // Power: click and wake chime.
    click(T.power, 0.35);
    for (const [i, fq] of [659.3, 987.8, 1318.5].entries()) tone(fq, T.wake + 0.05 + i * 0.09, 2.6, 0.12, 'triangle', 0.01);
    // Riser into the split, the hit, a tick per part.
    noise(6.0, T.split - 6.0, 0.22, 300, 6000, 1.3);
    tone(110, 6.0, T.split - 6.0, 0.08, 'sawtooth', T.split - 6.1, out, 440);
    hit(T.split, 1);
    for (let i = 0; i < 4; i++) click(T.split + i * 0.14, 0.18);
    // A pulse (eighth notes at 120 bpm) while the parts float: the coil and the chip follow it.
    for (let t = T.split + 0.5, i = 0; t < T.join; t += 0.25, i++) {
      if (i % 2 === 0) tone(55, t, 0.32, 0.6, 'sine', 0.005, out, 45);
      tone([440, 523.3, 659.3, 784, 659.3, 523.3][i % 6] * (i % 12 < 6 ? 1 : 1.122), t, 0.22, 0.05, 'square', 0.004);
    }
    // The receiver locks: a bright ping.
    tone(2093, T.receiver[0] + 1.2, 1.2, 0.09, 'sine', 0.005);
    tone(3136, T.receiver[0] + 1.32, 1.0, 0.05, 'sine', 0.005);
    // Rebuild: a reversed whoosh and a solid clunk when it seats.
    noise(T.join - 0.2, T.seated - T.join + 0.2, 0.2, 5000, 400, 1.1);
    hit(T.seated, 0.8);
    click(T.seated + 0.02, 0.35);
    // Display: a soft melody and UI ticks for every touch.
    const mel = [[0, 659.3], [0.5, 784], [1, 880], [2, 987.8], [2.5, 880], [3, 784], [4, 659.3], [5, 587.3], [5.5, 659.3], [6, 784]];
    for (const [dt, fq] of mel) tone(fq, T.unlock + dt, 0.9, 0.06, 'triangle', 0.01);
    for (let t = T.unlock; t < 27; t += 1) tone(55 * 1.5, t, 0.8, 0.25, 'sine', 0.02);
    tone(1318.5, T.unlock + 0.6, 0.5, 0.08);
    for (const t of [T.tapCamera, T.swipe, T.widgets]) click(t, 0.15);
    noise(T.shutter, 0.12, 0.35, 2500, 1500, 0.8, 0.004);
    click(T.shutter + 0.06, 0.2);
    tone(1046.5, T.notify, 0.5, 0.09);
    tone(1568, T.notify + 0.12, 0.7, 0.08);
    click(T.volume, 0.12);
    click(T.volume + 0.32, 0.12);
    // Camera: action button, double flash, the periscope motor, a whoosh while the halo spins.
    click(T.action, 0.3);
    noise(T.action + 0.12, 0.1, 0.3, 3000, 1800, 0.8, 0.004);
    noise(T.action + 0.32, 0.1, 0.3, 3000, 1800, 0.8, 0.004);
    tone(180, T.tele, 0.45, 0.08, 'sawtooth', 0.02, out, 360);
    noise(T.action + 0.4, 2.6, 0.12, 800, 4000, 2, 1.2);
    // Everywhere: wind as night falls, the satellite descending, a sweep and a chord when it locks
    // on, then data chirps while the speed test runs.
    noise(T.sky - 0.4, 2.2, 0.16, 400, 1200, 0.6, 1);
    noise(T.satIn, T.link - T.satIn, 0.14, 6000, 700, 1.5);
    tone(220, T.satIn, T.link - T.satIn, 0.05, 'triangle', 1.2, out, 110);
    tone(330, T.link - 0.6, 0.6, 0.08, 'sine', 0.5, out, 1320);
    hit(T.link, 0.9);
    for (const fq of [220, 329.6, 440, 554.4, 659.3]) tone(fq, T.link + 0.05, 5.5, 0.045, 'triangle', 0.8);
    for (let t = T.link + 0.6, i = 0; t < T.finale - 0.6; t += 0.125, i++) {
      if (i % 4 === 0) tone(55, t, 0.3, 0.45, 'sine', 0.005, out, 46);
      if ((i * 7) % 5 < 2) tone([1760, 2093, 2349, 2637, 3136][(i * 3) % 5], t, 0.06, 0.035, 'square', 0.002);
    }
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

/** Exports the films through the editor's own exporter (the same as the export_video tool). */
async function exportFilms(page, dir, { width = 1280, height = 720 } = {}) {
  mkdirSync(dir, { recursive: true });
  const write = (name, b64) => {
    writeFileSync(`${dir}/${name}`, Buffer.from(b64, 'base64'));
    console.log(`${dir}/${name}`);
  };
  const run = (method, params) =>
    page.evaluate(
      async ({ method, params }) => {
        const r = await window.__facecast.agent(method, params);
        const toB64 = (bytes) => {
          if (typeof bytes === 'string') return btoa(unescape(encodeURIComponent(bytes)));
          let s = '';
          for (let j = 0; j < bytes.length; j += 0x8000) s += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
          return btoa(s);
        };
        const res = r.result ?? r;
        if (res.files) return { files: res.files, message: res.message };
        return { data: toB64(res.data), message: res.message };
      },
      { method, params },
    );
  const only = process.env.ONLY?.split(',');
  const want = (n) => !only || only.includes(n);
  const t0 = Date.now();
  // CAPTIONS_ONLY=1 rewrites the SRT files without rendering the films again.
  const captionsOnly = !!process.env.CAPTIONS_ONLY;
  if (want('film') && captionsOnly) write('aster-one-film.srt', (await run('export_captions', { path: 'aster-one-film.srt' })).data);
  else if (want('film')) {
    const film = await run('export_media', { file_name: 'aster-one-film.mp4', format: 'mp4', width, height, quality: 'high' });
    write('aster-one-film.mp4', film.data);
    write('aster-one-film.srt', (await run('export_captions', { path: 'aster-one-film.srt' })).data);
    console.log(film.message, `${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  for (const edit of ['30s', '15s', '6s', 'Vertical 15s']) {
    if (!want(edit)) continue;
    const slug = edit.toLowerCase().replace(/\s+/g, '-');
    if (captionsOnly) {
      write(`aster-one-${slug}.srt`, (await run('export_captions', { path: `aster-one-${slug}.srt`, edit })).data);
      continue;
    }
    const vertical = edit.startsWith('Vertical');
    const r = await run('export_media', { file_name: `aster-one-${slug}.mp4`, format: 'mp4', edit, quality: 'high', ...(vertical ? { width: Math.round(height * 0.5625 / 2) * 2, height } : { width, height }) });
    write(`aster-one-${slug}.mp4`, r.data);
    write(`aster-one-${slug}.srt`, (await run('export_captions', { path: `aster-one-${slug}.srt`, edit })).data);
    console.log(r.message, `${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
}

await withEditor(async ({ page, base }) => {
  const fonts = { semibold: asset('InterDisplay-SemiBold.woff2'), light: asset('InterDisplay-Light.woff2') };
  const result = await page.evaluate(buildProject, { fonts, lottie: UNLOCK_LOTTIE, STAR, SHADERS });
  if (result.errors.length) throw new Error('setup errors:\n' + result.errors.join('\n'));
  if (result.warnings.length) console.warn('setup warnings:\n' + result.warnings.join('\n'));
  if (process.env.SHEET) {
    const times = (process.env.TIMES ?? '1,3,5,6.5,9.3,11,12.6,15.5,17.2,19.8,21.2,22.4,24.5,25.6,28.6,31.6,33.8,35.6,37.2,39.4,42,45').split(',').map(Number);
    for (let i = 0; i < times.length; i += 16) await contactSheet(page, times.slice(i, i + 16), process.env.SHEET.replace(/\.png$/, `-${i / 16 + 1}.png`), { size: { width: Number(process.env.SW ?? 480), height: Number(process.env.SH ?? 270) } });
    if (process.env.EVAL) console.log(JSON.stringify(await page.evaluate(process.env.EVAL), null, 1).slice(0, 6000));
    if (process.env.DUMP) for (const [k, v] of Object.entries(await page.evaluate(() => window.__dbg ?? {}))) writeFileSync(`${process.env.DUMP}/${k}.png`, Buffer.from(v, 'base64'));
    return;
  }
  const project = process.env.NO_SAVE ? null : await saveProject(page, FILE);
  if (process.env.FILMS) await exportFilms(page, process.env.FILMS, { width: Number(process.env.FW ?? 1280), height: Number(process.env.FH ?? 720) });
  if (!process.env.NO_GIF) await recordGif(page, base, FILE, project, 'teaser.gif', { FPS: 6 });
});
