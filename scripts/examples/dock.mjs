/**
 * Builds the "dock" example from scratch, the way a person would in the editor:
 * a phone slides into a charging dock (insertion helper), the screens and the dock light
 * react (an AI-style facecast-setup), a synthesized soundtrack drives the light, and camera
 * moves cut the timeline into two clips. Writes public/samples/dock.facecast (viewer copy:
 * compressed audio) and records docs/examples/dock.gif from <facecast-viewer>.
 *
 *   npm run build && node scripts/examples/dock.mjs
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import gifenc from 'gifenc';
const { GIFEncoder, quantize, applyPalette } = gifenc;

const PORT = 4179;
const ROOT = new URL('../../', import.meta.url);
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--base', '/'], { cwd: ROOT, stdio: 'ignore', detached: true });
const stopServer = () => {
  try {
    process.kill(-server.pid);
  } catch {
    // already gone
  }
};
const base = `http://localhost:${PORT}`;
for (let i = 0; ; i++) {
  try {
    if ((await fetch(base)).ok) break;
  } catch {
    if (i > 60) throw new Error('vite preview did not start');
  }
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('console', (m) => m.type() === 'error' && console.error('[page]', m.text()));
  await page.goto(`${base}/?test`);
  await page.waitForFunction(() => window.__facecast);

  const result = await page.evaluate(buildProject);
  if (result.errors.length) throw new Error('setup errors:\n' + result.errors.join('\n'));
  if (result.warnings.length) console.warn('setup warnings:\n' + result.warnings.join('\n'));
  const project = Buffer.from(result.bytes, 'base64');
  writeFileSync(new URL('public/samples/dock.facecast', ROOT), project);
  // The preview serves the last build; hand the viewer the file just written.
  await page.route('**/samples/dock.facecast', (route) => route.fulfill({ body: project, contentType: 'application/zip' }));
  console.log(`dock.facecast: ${(Buffer.from(result.bytes, 'base64').length / 1024).toFixed(0)} kB; ${result.summary}`);

  // Record the GIF from the web component, the way a site would show it.
  const W = 480, H = 326, FPS = 8;
  await page.setViewportSize({ width: W, height: H });
  await page.goto(`${base}/embed.html`);
  await page.setContent(
    `<!doctype html><style>html,body{margin:0;background:#0e1015}facecast-viewer{width:${W}px;height:${H}px;display:block}</style>` +
      `<script src="${base}/facecast-viewer.min.js"></script><facecast-viewer src="${base}/samples/dock.facecast" interaction-prompt="none"></facecast-viewer>`,
  );
  await page.waitForFunction(() => document.querySelector('facecast-viewer')?.loaded, null, { timeout: 60000 });
  const duration = await page.evaluate(() => document.querySelector('facecast-viewer').duration);
  const frames = [];
  for (let i = 0; i < Math.round(duration * FPS); i++) {
    const rgba = await page.evaluate(
      async ({ t, W, H }) => {
        const v = document.querySelector('facecast-viewer');
        v.pause();
        v.currentTime = t;
        const img = await createImageBitmap(await v.toBlob());
        const c = new OffscreenCanvas(W, H);
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0, W, H);
        const data = g.getImageData(0, 0, W, H).data;
        let s = '';
        for (let j = 0; j < data.length; j += 0x8000) s += String.fromCharCode(...data.subarray(j, j + 0x8000));
        return btoa(s);
      },
      { t: i / FPS, W, H },
    );
    frames.push(new Uint8ClampedArray(Buffer.from(rgba, 'base64')));
  }
  const picks = frames.filter((_, i) => i % Math.ceil(frames.length / 8) === 0);
  const sample = new Uint8ClampedArray(picks.reduce((s, f) => s + f.length, 0));
  picks.forEach((f, i) => sample.set(f, i * f.length));
  const palette = quantize(sample, 256);
  const gif = GIFEncoder();
  for (const f of frames) gif.writeFrame(applyPalette(f, palette), W, H, { palette, delay: 1000 / FPS, repeat: 0 });
  gif.finish();
  writeFileSync(new URL('docs/examples/dock.gif', ROOT), gif.bytes());
  console.log(`dock.gif: ${frames.length} frames, ${(gif.bytes().length / 1024).toFixed(0)} kB`);
} finally {
  await browser.close();
  stopServer();
}

/** Runs in the editor page. */
async function buildProject() {
  const f = window.__facecast;
  const A = f.actions;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const at = async (t) => {
    f.playhead.setState({ time: t, playing: false });
    await frames();
  };

  await A.loadSample('dock', false);
  f.playhead.setState({ playing: false, time: 0 });
  A.addSampleObject('handheld');
  await wait(1200);
  const phone = f.doc().objects[1].id;
  const dock = f.doc().objects[0].id;

  // Seat the phone upright in the slot (the sample handheld leans back by 6.88°).
  A.setObjectTransform(phone, { px: 0, py: 0.195, pz: -0.101, rx: 6.88, ry: 0, rz: 0 });
  await at(0);

  // Soundtrack: a soft pad, a click when the phone seats, a two-note chime and a gentle pulse.
  const SR = 44100, LEN = 8;
  const ctx = new OfflineAudioContext(2, SR * LEN, SR);
  const out = ctx.createGain();
  out.gain.value = 0.8;
  out.connect(ctx.destination);
  const tone = (freq, t0, dur, gain, type = 'sine', attack = 0.01) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(out);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  };
  for (const [fq, g] of [[110, 0.05], [164.8, 0.035], [220, 0.03], [277.2, 0.02]]) tone(fq, 0, LEN, g, 'triangle', 1.5);
  // Whoosh while the phone drops in.
  const noise = ctx.createBuffer(1, SR * 2, SR);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const ns = ctx.createBufferSource();
  ns.buffer = noise;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(400, 0.6);
  bp.frequency.exponentialRampToValueAtTime(2400, 2.4);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0, 0.6);
  ng.gain.linearRampToValueAtTime(0.12, 2.2);
  ng.gain.exponentialRampToValueAtTime(0.0001, 2.65);
  ns.connect(bp).connect(ng).connect(out);
  ns.start(0.6);
  // Seat click + thump, then the chime.
  tone(70, 2.6, 0.25, 0.7, 'sine', 0.003);
  tone(2400, 2.6, 0.05, 0.25, 'square', 0.001);
  tone(880, 2.85, 1.2, 0.18);
  tone(1318.5, 3.05, 1.6, 0.16);
  // A slow pulse (the "charging" heartbeat) that the dock light follows.
  for (let t = 3.6; t < LEN - 0.3; t += 0.8) tone(55, t, 0.5, 0.55, 'sine', 0.02);
  const buf = await ctx.startRendering();
  const pcm = new DataView(new ArrayBuffer(44 + buf.length * 4));
  const str = (o, s) => [...s].forEach((c, i) => pcm.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); pcm.setUint32(4, 36 + buf.length * 4, true); str(8, 'WAVEfmt ');
  pcm.setUint32(16, 16, true); pcm.setUint16(20, 1, true); pcm.setUint16(22, 2, true); pcm.setUint32(24, SR, true);
  pcm.setUint32(28, SR * 4, true); pcm.setUint16(32, 4, true); pcm.setUint16(34, 16, true); str(36, 'data'); pcm.setUint32(40, buf.length * 4, true);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  for (let i = 0; i < buf.length; i++) {
    pcm.setInt16(44 + i * 4, Math.max(-1, Math.min(1, L[i])) * 0x7fff, true);
    pcm.setInt16(46 + i * 4, Math.max(-1, Math.min(1, R[i])) * 0x7fff, true);
  }
  await A.setSoundtrack(new Blob([pcm], { type: 'audio/wav' }), 'Docking chime');

  // Screens and lights, as a facecast-setup (the format the AI assistant reads and writes).
  const { docToSetup } = await f.setup();
  const setup = docToSetup(f.doc());
  setup.name = 'Dock demo';
  setup.timeline = { duration: 8, fps: 30, loop: true };
  setup.scene = { ...setup.scene, color: '#2e3546', color2: '#0b0d12', bloom: { enabled: true, strength: 0.8, radius: 0.5, threshold: 1.05 } };
  const DOCK = 2.6;
  setup.surfaces = [
    {
      name: 'Phone screen',
      target: { mesh: 'Display', object: 'Handheld' },
      material: { baseColor: '#030405', emissive: 1.5, glass: true, roughness: 0.25 },
      layers: [
        { name: 'Wallpaper', kind: 'gradient', params: { color1: '#1b2a4a', color2: '#05070d', angle: 160, spin: 0 }, keyframes: { opacity: [{ t: 0, v: 0.55 }, { t: DOCK, v: 0.55, ease: 'easeOut' }, { t: DOCK + 0.6, v: 1 }] } },
        { name: 'Clock', kind: 'label', params: { text: '9:41', x: 50, y: 22, size: 22, color: '#ffffff', weight: '300' }, span: { start: 0, end: DOCK + 0.2, fadeIn: 0, fadeOut: 0.3 } },
        { name: 'Ring', kind: 'progress', params: { style: 'ring', auto: false, value: 18, color: '#3ddc97', track: '#ffffff1f', background: '#00000000', label: true }, span: { start: DOCK + 0.15, end: 8, fadeIn: 0.35, fadeOut: 0 }, keyframes: { 'p.value': [{ t: DOCK + 0.15, v: 18, ease: 'easeInOut' }, { t: 7.6, v: 100 }] }, motion: [{ type: 'pop-in' }] },
        { name: 'Bolt', kind: 'icon', params: { icon: 'bolt', x: 50, y: 78, size: 14, color: '#3ddc97', filled: true }, span: { start: DOCK + 0.3, end: 8, fadeIn: 0.3, fadeOut: 0 }, audio: [{ band: 'bass', target: 'scale', min: 1, max: 1.35 }] },
      ],
    },
    {
      name: 'Charge light',
      target: { mesh: 'Charge light', object: 'Dock' },
      material: { baseColor: '#0d1016', emissive: 4 },
      layers: [
        { name: 'Charging', kind: 'solid', params: { color: '#3ddc97' }, span: { start: DOCK, end: 8, fadeIn: 0.08, fadeOut: 0 }, audio: [{ band: 'bass', target: 'opacity', min: 0.25, max: 1 }] },
      ],
      keyframes: { emissive: [{ t: DOCK, v: 9, ease: 'easeOut' }, { t: DOCK + 0.5, v: 4 }] },
    },
  ];
  setup.camera = { shots: [], keys: [] };
  const applied = await f.applySetup(setup);
  if (applied.errors.length) return { ...applied, bytes: '', summary: '' };

  // The phone drops into the slot: angled approach from above, lined up, pushed in.
  await at(0);
  A.animateInsertion(phone, { direction: 'above', distance: 1.1, start: 0.4, duration: DOCK - 0.4, style: 'approach', mode: 'insert' });

  // Camera: a wide three-quarter view, then two clips made with camera moves.
  await at(0);
  f.engine.applyPose({ position: [3.3, 2.7, 5.1], target: [0, 1.15, 0], fov: 32 });
  await frames();
  A.createCameraMove({ kind: 'follow', start: 0, duration: DOCK + 0.4, focus: null, focusAll: true, amount: 0.5, direction: 1, ease: 'easeInOut', clip: 'Docking' });
  await at(DOCK + 0.4);
  A.createCameraMove({ kind: 'close-up', start: DOCK + 0.4, duration: 2, focus: phone, amount: 0.5, ease: 'easeInOut', clip: 'Charging' });
  await at(DOCK + 2.4);
  A.createCameraMove({ kind: 'orbit', start: DOCK + 2.4, duration: 8 - DOCK - 2.4, focus: null, focusAll: true, amount: 0.1, direction: -1, ease: 'easeInOut', clip: 'Showcase' });
  await at(0);

  const d = f.doc();
  const bytes = await f.saveBytes(true);
  let s = '';
  for (let j = 0; j < bytes.length; j += 0x8000) s += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
  return {
    errors: [],
    warnings: applied.warnings,
    bytes: btoa(s),
    summary: `${d.surfaces.length} surfaces, ${d.camera?.keys?.length ?? d.cameraKeys?.length ?? '?'} camera keys, scenes ${d.scenes.map((x) => `${x.name} ${x.start}–${x.end}`).join(', ')}`,
  };
}
