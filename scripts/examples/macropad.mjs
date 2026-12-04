/**
 * Builds the "macropad" example: Adafruit's MacroPad RP2040 kit (open CAD, MIT) assembles
 * itself from four models (bottom plate, board, keyplate with switches, keycaps and knob),
 * then the OLED boots and the keys light up in a rainbow.
 * Writes public/samples/macropad.facecast and records docs/examples/macropad.gif.
 *
 *   npm run build && node scripts/examples/macropad.mjs
 */
import { withEditor, saveProject, recordGif, contactSheet } from './lib.mjs';

const FILE = 'macropad.facecast';

await withEditor(async ({ page, base }) => {
  const result = await page.evaluate(buildProject);
  if (result.errors.length) throw new Error('setup errors:\n' + result.errors.join('\n'));
  if (result.warnings.length) console.warn('setup warnings:\n' + result.warnings.join('\n'));
  if (process.env.SHEET) await contactSheet(page, [0.2, 1.2, 2.4, 3.6, 4.6, 6, 8, 9.5], process.env.SHEET, { size: { width: 480, height: 300 } });
  const project = await saveProject(page, FILE);
  if (!process.env.NO_GIF) await recordGif(page, base, FILE, project, 'macropad.gif');
});

/** Runs in the editor page. */
async function buildProject() {
  const f = window.__facecast;
  const A = f.actions;
  const X = window.__ex;
  const D = 10;

  A.newProject();
  await X.addModel('macropad-bottom.glb', 'Bottom plate');
  const parts = [];
  for (const [file, name] of [['macropad-board.glb', 'Board'], ['macropad-keyplate.glb', 'Keyplate'], ['macropad-keycaps.glb', 'Keycaps']]) {
    const id = await X.addModel(file, name);
    X.place(id);
    parts.push(id);
  }
  f.playhead.setState({ playing: false, time: 0 });

  // Assembly: each layer drops onto the one below.
  const DROPS = [0.3, 1.5, 2.7], FALL = 1.0, ON = 4.0;

  const { docToSetup } = await f.setup();
  const setup = docToSetup(f.doc());
  setup.name = 'MacroPad demo';
  setup.timeline = { duration: D, fps: 30, loop: true };
  setup.scene = { ...setup.scene, background: 'gradient', color: '#2d2440', color2: '#09080d', envIntensity: 1, bloom: { enabled: true, strength: 0.9, radius: 0.55, threshold: 1.0 } };
  setup.surfaces = [
    {
      name: 'OLED',
      target: { mesh: 'OLED', object: 'Board', facing: 'top' },
      material: { baseColor: '#000000', emissive: 1.5, glass: true, roughness: 0.15 },
      layers: [
        { name: 'Title', kind: 'label', params: { text: 'MACROPAD', x: 50, y: 24, size: 13, color: '#ffffff', weight: '700' }, span: { start: ON, end: D, fadeIn: 0.15, fadeOut: 0 }, motion: [{ type: 'wipe-in', direction: 'right', duration: 0.5 }] },
        { name: 'Mode', kind: 'label', params: { text: 'RGB  WAVE', x: 50, y: 52, size: 9, color: '#ffffff' }, span: { start: ON + 0.5, end: D, fadeIn: 0.2, fadeOut: 0 } },
        { name: 'Volume track', kind: 'shape', params: { shape: 'rect', x: 50, y: 78, w: 140, h: 9, radius: 50, fill: '#00000000', stroke: '#ffffff', strokeWidth: 1.2 }, span: { start: ON + 0.8, end: D, fadeIn: 0.2, fadeOut: 0 } },
        {
          name: 'Volume',
          kind: 'shape',
          params: { shape: 'rect', x: 50, y: 78, w: 20, h: 6, radius: 50, fill: '#ffffff', stroke: '#00000000', strokeWidth: 0 },
          span: { start: ON + 0.8, end: D, fadeIn: 0.2, fadeOut: 0 },
          keyframes: {
            'p.w': [{ t: ON + 0.8, v: 20, ease: 'easeInOut' }, { t: ON + 2.4, v: 120, ease: 'easeInOut' }, { t: ON + 3.6, v: 70, ease: 'easeInOut' }, { t: D, v: 100 }],
            'p.x': [{ t: ON + 0.8, v: 16, ease: 'easeInOut' }, { t: ON + 2.4, v: 41, ease: 'easeInOut' }, { t: ON + 3.6, v: 28.5, ease: 'easeInOut' }, { t: D, v: 36 }],
          },
        },
      ],
    },
    {
      name: 'Key lights',
      target: { mesh: 'Keycaps', object: 'Keycaps' },
      material: { baseColor: '#d9dbe2', emissive: 0.9 },
      uv: { projection: 'planar' },
      keyframes: { emissive: [{ t: ON, v: 0, ease: 'easeOut' }, { t: ON + 0.9, v: 0.9 }] },
      layers: [
        {
          name: 'Rainbow',
          kind: 'shader',
          params: {
            code: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float h = uv.x * 0.7 + uv.y * 0.5 - iTime * 0.4;
  vec3 col = 0.5 + 0.5 * cos(6.2832 * (h + vec3(0.0, 0.33, 0.67)));
  col = pow(col, vec3(1.6));
  fragColor = vec4(col, 1.0);
}`,
          },
          span: { start: ON + 0.2, end: D, fadeIn: 0.9, fadeOut: 0 },
        },
      ],
    },
  ];
  setup.camera = {
    shots: [
      { name: 'Assembly', position: [1.55, 1.75, 2.25], target: [0, 0.3, 0], fov: 32 },
      { name: 'Lit', position: [1.15, 1.25, 1.95], target: [0, 0.3, -0.1], fov: 32 },
      { name: 'Screen', position: [-0.16, 1.85, -0.15], target: [-0.18, 0.2, -0.66], fov: 30 },
      { name: 'Wide', position: [-1.5, 1.5, 2.1], target: [0, 0.25, 0], fov: 32 },
    ],
    keys: [
      { t: 0, shot: 'Assembly', ease: 'easeInOut' },
      { t: 3.8, shot: 'Assembly', ease: 'easeInOut' },
      { t: 5.0, shot: 'Lit', ease: 'easeInOut' },
      { t: 6.8, shot: 'Screen', ease: 'easeInOut' },
      { t: 7.6, shot: 'Screen', ease: 'easeInOut' },
      { t: D, shot: 'Wide', ease: 'easeInOut' },
    ],
  };
  setup.scenes = [
    { name: 'Assemble', start: 0, end: ON, loop: false, next: 'Light up' },
    { name: 'Light up', start: ON, end: D, loop: true, next: null },
  ];
  const applied = await f.applySetup(setup);
  if (applied.errors.length) return { ...applied };

  for (const [i, id] of parts.entries()) {
    await X.at(0);
    A.animateInsertion(id, { direction: 'above', distance: 1.4, start: DROPS[i], duration: FALL, style: 'straight', mode: 'insert' });
  }
  f.store.getState().mutate((d) => void (d.timeline.duration = D));
  await X.at(0);
  return { errors: [], warnings: applied.warnings };
}
