/**
 * Builds the "keyboard" example: the Open Source Sixty keyboard case (open CAD, Apache 2.0)
 * assembles from four models (bottom case, plate with switches, top case, keycaps generated to
 * fit the plate), then an RGB wave runs across the keys and a typing ripple follows.
 * Writes public/samples/keyboard.facecast and records docs/examples/keyboard.gif.
 *
 *   npm run build && node scripts/examples/keyboard.mjs
 */
import { withEditor, saveProject, recordGif, contactSheet } from './lib.mjs';

const FILE = 'keyboard.facecast';

await withEditor(async ({ page, base }) => {
  const result = await page.evaluate(buildProject);
  if (result.errors.length) throw new Error('setup errors:\n' + result.errors.join('\n'));
  if (result.warnings.length) console.warn('setup warnings:\n' + result.warnings.join('\n'));
  if (process.env.SHEET) await contactSheet(page, [0.2, 1.2, 2.4, 3.6, 4.6, 6, 8, 9.5], process.env.SHEET, { size: { width: 480, height: 300 } });
  const project = await saveProject(page, FILE);
  if (!process.env.NO_GIF) await recordGif(page, base, FILE, project, 'keyboard.gif');
});

/** Runs in the editor page. */
async function buildProject() {
  const f = window.__facecast;
  const A = f.actions;
  const X = window.__ex;
  const D = 10;

  A.newProject();
  await X.addModel('oss60-bottom.glb', 'Bottom case');
  const parts = [];
  for (const [file, name] of [['oss60-plate.glb', 'Plate'], ['oss60-top.glb', 'Top case'], ['oss60-keycaps.glb', 'Keycaps']]) {
    const id = await X.addModel(file, name);
    X.place(id);
    parts.push(id);
  }
  f.playhead.setState({ playing: false, time: 0 });

  const DROPS = [0.3, 1.4, 2.5], FALL = 0.95, ON = 3.8;
  const { docToSetup } = await f.setup();
  const setup = docToSetup(f.doc());
  setup.name = 'Keyboard demo';
  setup.timeline = { duration: D, fps: 30, loop: true };
  setup.scene = { ...setup.scene, background: 'gradient', color: '#1f2a3d', color2: '#07080c', envIntensity: 1, bloom: { enabled: true, strength: 0.8, radius: 0.55, threshold: 1.0 } };
  setup.surfaces = [
    {
      name: 'Key lights',
      target: { mesh: 'Keycaps', object: 'Keycaps' },
      material: { baseColor: '#e4e6ec', emissive: 0.9 },
      uv: { projection: 'planar' },
      keyframes: { emissive: [{ t: ON, v: 0, ease: 'easeOut' }, { t: ON + 0.9, v: 0.9 }] },
      layers: [
        {
          name: 'Rainbow wave',
          kind: 'shader',
          params: {
            code: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  float h = uv.x * 1.2 - iTime * 0.35;
  vec3 col = 0.5 + 0.5 * cos(6.2832 * (h + vec3(0.0, 0.33, 0.67)));
  // A typing ripple: rings spreading from a few spots, one after another.
  vec2 p = uv * vec2(iResolution.x / iResolution.y, 1.0);
  float ring = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float t0 = 2.2 + fi * 0.8;
    float age = iTime - t0;
    vec2 c = vec2(0.6 + 0.55 * fi, 0.35 + 0.15 * mod(fi, 2.0)) * vec2(iResolution.x / iResolution.y * 0.4, 1.0);
    float d = length(p - c) - age * 0.9;
    ring += (age > 0.0 ? 1.0 : 0.0) * exp(-d * d * 120.0) * exp(-age * 1.2);
  }
  col = mix(pow(col, vec3(1.6)), vec3(1.0), clamp(ring, 0.0, 1.0));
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
      { name: 'Assembly', position: [1.4, 1.6, 2.2], target: [0, 0.15, 0], fov: 30 },
      { name: 'Low', position: [1.45, 0.45, 1.25], target: [0.15, 0.12, 0], fov: 30 },
      { name: 'Top', position: [0, 2.6, 1.0], target: [0, 0.1, 0.05], fov: 30 },
      { name: 'Wide', position: [-1.5, 1.2, 2.2], target: [0, 0.12, 0], fov: 30 },
    ],
    keys: [
      { t: 0, shot: 'Assembly', ease: 'easeInOut' },
      { t: 3.6, shot: 'Assembly', ease: 'easeInOut' },
      { t: 5.4, shot: 'Low', ease: 'easeInOut' },
      { t: 7.2, shot: 'Top', ease: 'easeInOut' },
      { t: D, shot: 'Wide', ease: 'easeInOut' },
    ],
  };
  setup.scenes = [
    { name: 'Assemble', start: 0, end: ON, loop: false, next: 'RGB' },
    { name: 'RGB', start: ON, end: D, loop: true, next: null },
  ];
  const applied = await f.applySetup(setup);
  if (applied.errors.length) return { ...applied };

  for (const [i, id] of parts.entries()) {
    await X.at(0);
    A.animateInsertion(id, { direction: 'above', distance: 1.1, start: DROPS[i], duration: FALL, style: 'straight', mode: 'insert' });
  }
  f.store.getState().mutate((d) => void (d.timeline.duration = D));
  await X.at(0);
  return { errors: [], warnings: applied.warnings };
}
