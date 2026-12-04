/**
 * Shared by the example builders (laptop.mjs, macropad.mjs, keyboard.mjs): starts the built app,
 * opens the editor with the test API, serves the CAD-derived models from scripts/examples/models,
 * saves the project and records its GIF from <facecast-viewer>.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import gifenc from 'gifenc';
const { GIFEncoder, quantize, applyPalette } = gifenc;

export const ROOT = new URL('../../', import.meta.url);
const MODELS = new URL('./models/', import.meta.url);
export const models = JSON.parse(readFileSync(new URL('models.json', MODELS), 'utf8'));

/** Runs `fn({ page, base })` against `vite preview` of the last build, then cleans up. */
export async function withEditor(fn, port = 4180) {
  const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--base', '/'], { cwd: ROOT, stdio: 'ignore', detached: true });
  const base = `http://localhost:${port}`;
  try {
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
      await page.route('**/example-models/*', (route) => {
        const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
        route.fulfill({ body: readFileSync(new URL(name, MODELS)), contentType: 'model/gltf-binary' });
      });
      await page.goto(`${base}/?test`);
      await page.waitForFunction(() => window.__facecast);
      await page.evaluate(installHelpers);
      return await fn({ page, base });
    } finally {
      await browser.close();
    }
  } finally {
    try {
      process.kill(-server.pid);
    } catch {
      // already gone
    }
  }
}

/** Helpers available in the page as window.__ex. */
function installHelpers() {
  const f = window.__facecast;
  const A = f.actions;
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__ex = {
    frames,
    wait,
    async at(t) {
      f.playhead.setState({ time: t, playing: false });
      await frames();
    },
    /** Adds a GLB from scripts/examples/models as a new object; resolves with its id once loaded. */
    async addModel(file, name) {
      const bytes = await (await fetch(`/example-models/${file}`)).arrayBuffer();
      const before = new Set(f.doc().objects.map((o) => o.id));
      A.addObjectFile(new File([bytes], file, { type: 'model/gltf-binary' }));
      const id = f.doc().objects.find((o) => !before.has(o.id)).id;
      f.store.getState().mutate((d) => void (d.objects.find((o) => o.id === id).name = name));
      for (let i = 0; i < 200 && !f.engine.objects.get(id)?.model; i++) await wait(50);
      if (!f.engine.objects.get(id)?.model) throw new Error(`${file} did not load`);
      await frames();
      return id;
    },
    /**
     * Places object `id` so that its model sits where it belongs in the main object's model
     * space (both models share one CAD frame). `center` is the CAD point that the part's own
     * bounding-box centre should land on (default: where it already is in the CAD file).
     */
    place(id, { center = null, ry = 0 } = {}) {
      const main = f.engine.objects.get(f.doc().objects[0].id);
      const e = f.engine.objects.get(id);
      const s0 = main.normalizer.scale.x, p0 = main.normalizer.position;
      const si = e.normalizer.scale.x, pi = e.normalizer.position;
      const k = s0 / si;
      // In its own normalised space the part's box centre is (0, h, 0).
      const c = center ?? this.cadCenter(id);
      const h = si * c[1] + pi.y; // the centre's height in the part's normalised space
      const W = [s0 * c[0] + p0.x, s0 * c[1] + p0.y, s0 * c[2] + p0.z];
      const values = { scale: k, px: W[0], py: W[1] - k * h, pz: W[2], ry };
      A.setObjectTransform(id, values);
      return values;
    },
    /** Centre of a part's bounding box in its own (CAD) coordinates. */
    cadCenter(id) {
      const e = f.engine.objects.get(id);
      const s = e.normalizer.scale.x, p = e.normalizer.position;
      // normalizer.position = (-c.x·s, -min.y·s, -c.z·s); the height comes from e.height.
      const minY = -p.y / s;
      return [-p.x / s, minY + e.height / s / 2, -p.z / s];
    },
  };
}

/** Saves the project from the page; returns its bytes. */
export async function saveProject(page, file) {
  const b64 = await page.evaluate(async () => {
    const bytes = await window.__facecast.saveBytes(true);
    let s = '';
    for (let j = 0; j < bytes.length; j += 0x8000) s += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
    return btoa(s);
  });
  const bytes = Buffer.from(b64, 'base64');
  writeFileSync(new URL(`public/samples/${file}`, ROOT), bytes);
  console.log(`${file}: ${(bytes.length / 1024).toFixed(0)} kB`);
  return bytes;
}

/** Records docs/examples/<gif> from <facecast-viewer> playing the project. */
export async function recordGif(page, base, file, project, gif, { W = 480, H = 326, FPS = 8 } = {}) {
  await page.route(`**/samples/${file}`, (route) => route.fulfill({ body: project, contentType: 'application/zip' }));
  await page.setViewportSize({ width: W, height: H });
  await page.goto(`${base}/embed.html`);
  await page.setContent(
    `<!doctype html><style>html,body{margin:0;background:#0e1015}facecast-viewer{width:${W}px;height:${H}px;display:block}</style>` +
      `<script src="${base}/facecast-viewer.min.js"></script><facecast-viewer src="${base}/samples/${file}" interaction-prompt="none"></facecast-viewer>`,
  );
  await page.waitForFunction(() => document.querySelector('facecast-viewer')?.loaded, null, { timeout: 120000 });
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
  const enc = GIFEncoder();
  for (const f of frames) enc.writeFrame(applyPalette(f, palette), W, H, { palette, delay: 1000 / FPS, repeat: 0 });
  enc.finish();
  writeFileSync(new URL(`docs/examples/${gif}`, ROOT), enc.bytes());
  console.log(`${gif}: ${frames.length} frames, ${(enc.bytes().length / 1024).toFixed(0)} kB`);
}

/** Renders a contact sheet of the current project (for checking a build by eye). */
export async function contactSheet(page, times, out, { size = { width: 480, height: 300 }, pose = null } = {}) {
  const b64 = await page.evaluate(async ({ times, size, pose }) => {
    if (pose) window.__facecast.engine.applyPose(pose);
    const r = await window.__facecast.agent('render_frame', { times, ...size, format: 'png', ...(pose ? { camera: 'view' } : {}) });
    const bytes = r.result.image;
    let s = '';
    for (let j = 0; j < bytes.length; j += 0x8000) s += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
    return btoa(s);
  }, { times, size, pose });
  writeFileSync(out, Buffer.from(b64, 'base64'));
}
