/**
 * Builds the "laptop" example: the Framework Laptop 16 (open CAD, CC BY 4.0) opens its lid
 * (the model's glTF clip), wakes up, and six expansion cards (a second model) slide into
 * their bays one by one; each card lights the screen's port row and flashes the side LEDs.
 * Writes public/samples/laptop.facecast and records docs/examples/laptop.gif.
 *
 *   npm run build && node scripts/examples/laptop.mjs
 */
import { withEditor, saveProject, recordGif, contactSheet, models } from './lib.mjs';

const FILE = 'laptop.facecast';

await withEditor(async ({ page, base }) => {
  const result = await page.evaluate(buildProject, models);
  if (result.errors.length) throw new Error('setup errors:\n' + result.errors.join('\n'));
  if (result.warnings.length) console.warn('setup warnings:\n' + result.warnings.join('\n'));
  if (process.env.SHEET) await contactSheet(page, [3.0, 11.5], process.env.SHEET, { size: { width: 480, height: 300 } });
  const project = await saveProject(page, FILE);
  if (!process.env.NO_GIF) await recordGif(page, base, FILE, project, 'laptop.gif');
});

/** Runs in the editor page. */
async function buildProject(models) {
  const f = window.__facecast;
  const A = f.actions;
  const X = window.__ex;
  const D = models['framework-laptop-16'].clipDuration; // the lid clip spans the whole timeline

  A.newProject();
  const laptop = await X.addModel('framework-laptop-16.glb', 'Laptop');
  // Cards: right side first (front to back), then the left side.
  const slots = models['framework-expansion-card'].slots
    .map((s) => ({ ...s, center: s.min.map((v, k) => (v + s.max[k]) / 2) }))
    .sort((a, b) => (a.side === b.side ? b.center[2] - a.center[2] : a.side === 'right' ? -1 : 1));
  const cards = [];
  for (const [i, s] of slots.entries()) {
    const id = await X.addModel('framework-expansion-card.glb', `Card ${i + 1}`);
    X.place(id, { center: s.center, ry: s.side === 'left' ? 180 : 0 });
    cards.push({ id, side: s.side });
  }
  f.playhead.setState({ playing: false, time: 0 });

  // When each card goes in: right side while the camera looks at it, then the left side.
  const T_RIGHT = 3.6, T_LEFT = 6.7, STEP = 0.5, SLIDE = 0.6;
  cards.forEach((c, i) => (c.t = (c.side === 'right' ? T_RIGHT : T_LEFT) + (i % 3) * STEP));
  const seated = (c) => c.t + SLIDE;

  const { docToSetup } = await f.setup();
  const setup = docToSetup(f.doc());
  setup.name = 'Laptop demo';
  setup.timeline = { duration: D, fps: 30, loop: true };
  setup.animation = { ...setup.animation, clip: 'Open lid', clipSpeed: 1 };
  setup.scene = { ...setup.scene, background: 'gradient', color: '#2b3245', color2: '#08090d', envIntensity: 1, bloom: { enabled: true, strength: 0.7, radius: 0.5, threshold: 1.05 } };

  // The screen: wallpaper and clock after power-on, and a row of six ports that light up.
  const POWER = 2.5, BOOT = 2.75;
  const ports = cards.map((c, i) => {
    const x = 50 + (i - 2.5) * 8;
    return {
      name: `Port ${i + 1}`,
      kind: 'shape',
      params: { shape: 'rect', x, y: 82, w: 5.5, h: 3.2, radius: 40, fill: '#ffffff26', stroke: '#00000000', strokeWidth: 0 },
      span: { start: BOOT + 0.3, end: D, fadeIn: 0.4, fadeOut: 0 },
      keyframes: { 'p.fill': [{ t: seated(c) - 0.01, v: '#ffffff26', ease: 'step' }, { t: seated(c), v: '#3ddc97' }] },
    };
  });
  const ledFlashes = (side) =>
    cards
      .filter((c) => c.side === side)
      .flatMap((c) => [
        { t: seated(c) - 0.01, v: 0.35, ease: 'step' },
        { t: seated(c), v: 8, ease: 'easeOut' },
        { t: seated(c) + 0.35, v: 0.35 },
      ]);
  setup.surfaces = [
    {
      name: 'Screen',
      target: { mesh: 'Display', object: 'Laptop' },
      material: { baseColor: '#020304', emissive: 1.4, glass: true, roughness: 0.2 },
      uv: { projection: 'planar', rotation: 180, flipU: true },
      layers: [
        { name: 'Wallpaper', kind: 'gradient', params: { color1: '#25345c', color2: '#07090f', angle: 135, spin: 4 }, span: { start: BOOT, end: D, fadeIn: 0.6, fadeOut: 0 } },
        { name: 'Glow', kind: 'shape', params: { shape: 'ellipse', x: 72, y: 30, w: 70, h: 70, fill: '#5b7cff33', stroke: '#00000000', glow: 30 }, span: { start: BOOT, end: D, fadeIn: 1.2, fadeOut: 0 }, motion: [{ type: 'float', speed: 0.15, amount: 6 }] },
        { name: 'Clock', kind: 'label', params: { text: '9:41', x: 50, y: 40, size: 20, color: '#ffffff', weight: '200' }, span: { start: BOOT + 0.2, end: D, fadeIn: 0.5, fadeOut: 0 }, motion: [{ type: 'slide-in', direction: 'up', duration: 0.6 }] },
        { name: 'Date', kind: 'label', params: { text: 'Friday, 4 December', x: 50, y: 55, size: 3.6, color: '#c9d3ff' }, span: { start: BOOT + 0.45, end: D, fadeIn: 0.5, fadeOut: 0 } },
        { name: 'Ports label', kind: 'label', params: { text: 'EXPANSION CARDS', x: 50, y: 74, size: 2.4, color: '#8f9bc4', weight: '600' }, span: { start: BOOT + 0.3, end: D, fadeIn: 0.4, fadeOut: 0 } },
        ...ports,
      ],
    },
    {
      name: 'Power button',
      target: { mesh: 'Power_button', object: 'Laptop', facing: 'top' },
      material: { baseColor: '#0c0d10', emissive: 3 },
      layers: [{ name: 'Ring', kind: 'solid', params: { color: '#ffffff' }, span: { start: POWER, end: D, fadeIn: 0.05, fadeOut: 0 }, keyframes: { opacity: [{ t: POWER, v: 1, ease: 'easeOut' }, { t: POWER + 1.2, v: 0.25 }] } }],
      keyframes: { press: [{ t: POWER - 0.1, v: 0, ease: 'easeIn' }, { t: POWER - 0.03, v: 1, ease: 'linear' }, { t: POWER + 0.12, v: 1, ease: 'easeOut' }, { t: POWER + 0.22, v: 0 }] },
    },
    {
      name: 'Numpad RGB',
      target: { mesh: 'Numpad', object: 'Laptop', facing: 'top' },
      material: { baseColor: '#16171a', emissive: 2.2 },
      uv: { projection: 'planar' },
      layers: [
        {
          name: 'Rainbow wave',
          kind: 'shader',
          params: {
            code: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float h = uv.x * 0.8 + uv.y * 0.4 - iTime * 0.35;
  vec3 col = 0.55 + 0.45 * cos(6.2832 * (h + vec3(0.0, 0.33, 0.67)));
  fragColor = vec4(col, 1.0);
}`,
          },
          span: { start: BOOT + 0.4, end: D, fadeIn: 0.8, fadeOut: 0 },
        },
      ],
    },
    {
      name: 'LED right',
      target: { mesh: 'Status_LED_right', object: 'Laptop' },
      material: { baseColor: '#202425', emissive: 0.35 },
      layers: [{ name: 'White', kind: 'solid', params: { color: '#f4f6ff' }, span: { start: T_RIGHT, end: D, fadeIn: 0.05, fadeOut: 0 } }],
      keyframes: { emissive: ledFlashes('right') },
    },
    {
      name: 'LED left',
      target: { mesh: 'Status_LED_left', object: 'Laptop' },
      material: { baseColor: '#202425', emissive: 0.35 },
      layers: [{ name: 'White', kind: 'solid', params: { color: '#f4f6ff' }, span: { start: T_LEFT, end: D, fadeIn: 0.05, fadeOut: 0 } }],
      keyframes: { emissive: ledFlashes('left') },
    },
  ];
  // Camera: wide while the lid opens, the right bays, the left bays, then a slow hero orbit.
  setup.camera = {
    shots: [
      { name: 'Closed', position: [2.1, 1.45, 2.9], target: [0, 0.2, 0], fov: 30 },
      { name: 'Open', position: [1.45, 1.05, 2.45], target: [0, 0.42, 0], fov: 30 },
      { name: 'Right bays', position: [1.75, 0.42, 1.05], target: [0.6, 0.07, 0.02], fov: 30 },
      { name: 'Left bays', position: [-1.75, 0.42, 1.05], target: [-0.6, 0.07, 0.02], fov: 30 },
      { name: 'Hero left', position: [-1.35, 0.95, 2.4], target: [0, 0.4, 0], fov: 30 },
      { name: 'Hero right', position: [1.1, 0.85, 2.6], target: [0, 0.4, 0], fov: 30 },
    ],
    keys: [
      { t: 0, shot: 'Closed', ease: 'easeInOut' },
      { t: 2.6, shot: 'Open', ease: 'easeInOut' },
      { t: 3.4, shot: 'Right bays', ease: 'easeInOut' },
      { t: 5.6, shot: 'Right bays', ease: 'easeInOut' },
      { t: 6.5, shot: 'Left bays', ease: 'easeInOut' },
      { t: 8.6, shot: 'Left bays', ease: 'easeInOut' },
      { t: 9.8, shot: 'Hero left', ease: 'easeInOut' },
      { t: D, shot: 'Hero right', ease: 'linear' },
    ],
  };
  setup.scenes = [
    { name: 'Open', start: 0, end: 3.4, loop: false, next: 'Expansion cards' },
    { name: 'Expansion cards', start: 3.4, end: 9.6, loop: false, next: 'Showcase' },
    { name: 'Showcase', start: 9.6, end: D, loop: true, next: null },
  ];
  const applied = await f.applySetup(setup);
  if (applied.errors.length) return { ...applied };

  // Each card slides straight into its bay.
  for (const c of cards) {
    await X.at(0);
    A.animateInsertion(c.id, { direction: c.side, distance: 0.42, start: c.t, duration: SLIDE, style: 'straight', mode: 'insert' });
  }
  f.store.getState().mutate((d) => void (d.timeline.duration = D));
  await X.at(0);
  return { errors: [], warnings: applied.warnings };
}
