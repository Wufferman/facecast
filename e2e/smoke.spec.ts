import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function openApp(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./?fresh');
  await expect(page.getByTestId('viewport').locator('canvas')).toBeVisible();
  // The sample loads with demo surfaces.
  await expect(page.getByTestId('surface-list').locator('li')).toHaveCount(3);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0 && !!(window as any).__facecast.engine.controls);
  // Let the camera settle after auto-framing.
  await page.waitForTimeout(1000);
  return errors;
}

test('loads the sample device with demo surfaces', async ({ page }) => {
  const errors = await openApp(page);
  await expect(page.getByTestId('timeline')).toBeVisible();
  expect(errors).toEqual([]);
});

test('select a face, create a Surface, assign a blink and render frames', async ({ page }) => {
  const errors = await openApp(page);
  // Click the middle of the display in the default framing.
  const canvas = page.getByTestId('viewport').locator('canvas');
  const box = (await canvas.boundingBox())!;
  await expect(async () => {
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35);
    await expect(page.getByTestId('selection-count')).toContainText('triangles selected', { timeout: 2000 });
  }).toPass({ timeout: 30_000 });

  await page.getByTestId('create-surface').click();
  await expect(page.getByTestId('surface-list').locator('li')).toHaveCount(4);
  await page.getByTestId('surface-name').fill('Test screen');
  await page.getByTestId('surface-name').press('Enter');
  await page.getByTestId('add-layer').selectOption('blink');
  await expect(page.getByTestId('layer-list').locator('li')).toHaveCount(1);

  const doc = await page.evaluate(() => (window as any).__facecast.doc());
  const surface = doc.surfaces.find((s: any) => s.name === 'Test screen');
  expect(surface.layers[0].kind).toBe('blink');
  expect(surface.parts[0].triangles.length).toBeGreaterThan(0);

  // Render a few frames through the real exporter.
  await page.getByTestId('export-open').click();
  await page.getByTestId('res-720p').click();
  await page.getByTestId('movie-duration').fill('0.1');
  await page.getByTestId('movie-duration').press('Enter');
  const render = page.getByTestId('render-movie');
  await expect(render).toBeEnabled();
  const download = page.waitForEvent('download');
  await render.click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.(mp4|webm)$/);
  const bytes = readFileSync((await file.path())!);
  expect(bytes.byteLength).toBeGreaterThan(1000);
  expect(errors).toEqual([]);
});

test('exports a self-contained HTML viewer that runs', async ({ page, context }, testInfo) => {
  await openApp(page);
  await page.getByTestId('export-open').click();
  await page.getByTestId('tab-3d').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('export-html').click();
  const file = await download;
  const html = readFileSync((await file.path())!, 'utf8');
  expect(html).toContain('FacecastViewer.mount');
  const htmlPath = testInfo.outputPath('viewer.html');
  writeFileSync(htmlPath, html);
  // Close the editor so the two WebGL pages don't compete on slow software renderers.
  await page.close();
  const viewer = await context.newPage();
  const errors: string[] = [];
  viewer.on('pageerror', (e) => errors.push(e.message));
  await viewer.goto(pathToFileURL(htmlPath).href, { waitUntil: 'domcontentloaded' });
  await expect(viewer.locator('.fc-bar button')).toBeVisible({ timeout: 120_000 });
  expect(errors).toEqual([]);
});

test('saves and reloads a project', async ({ page }) => {
  await openApp(page);
  const before = await page.evaluate(() => (window as any).__facecast.doc());
  const roundTrip = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const data = await api.saveBytes();
    await api.loadBytes(data);
    return api.doc();
  });
  expect(roundTrip.surfaces.map((s: any) => s.name)).toEqual(before.surfaces.map((s: any) => s.name));
});

test('imports a Draco-compressed GLB', async ({ page }) => {
  const errors = await openApp(page);
  await page.getByTestId('open-file').locator('xpath=following-sibling::input').setInputFiles(fileURLToPath(new URL('./fixtures/cube-draco.glb', import.meta.url)));
  await page.waitForFunction(() => {
    const api = (window as any).__facecast;
    return api.doc().model?.name === 'cube-draco.glb' && api.engine.meshes.length === 1 && !api.ui().loading;
  });
  const toasts = await page.evaluate(() => (window as any).__facecast.ui().toasts.map((t: any) => t.kind));
  expect(toasts).not.toContain('error');
  // The animation clip inside the file is detected too.
  expect(await page.evaluate(() => (window as any).__facecast.engine.clips.map((c: any) => c.name))).toEqual(['Spin']);
  expect(errors).toEqual([]);
});

test('<facecast-viewer> web component plays a .facecast project', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./embed.html');
  await page.waitForFunction(() => (document.getElementById('main') as any)?.loaded === true, null, { timeout: 60_000 });
  const state = await page.evaluate(async () => {
    const el = document.getElementById('main') as any;
    const png = await el.toBlob();
    el.pause();
    el.currentTime = 1.5;
    return { duration: el.duration, paused: el.paused, time: el.currentTime, png: png.size, surfaces: el.project.surfaces.length };
  });
  expect(state.duration).toBeGreaterThan(0);
  expect(state.paused).toBe(true);
  expect(state.time).toBeCloseTo(1.5);
  expect(state.png).toBeGreaterThan(1000);
  expect(state.surfaces).toBe(3);
  await expect(page.locator('#main [slot="hotspot-led"]')).toHaveAttribute('data-visible', '');
  expect(errors).toEqual([]);
});

test('sets when an effect starts and ends by dragging its timeline clip', async ({ page }) => {
  await openApp(page);
  const layerId = await page.evaluate(() => (window as any).__facecast.doc().surfaces[1].layers[0].id);
  const lanes = (await page.locator('.tl-lanes').boundingBox())!;
  const bar = page.getByTestId(`span-${layerId}`);
  const b = (await bar.boundingBox())!;
  const x = (t: number) => lanes.x + (t / 6) * lanes.width;
  await page.mouse.move(b.x + 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(x(2), b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  const span = await page.evaluate(() => (window as any).__facecast.doc().surfaces[1].layers[0].span);
  expect(span.start).toBeCloseTo(2, 1);
  expect(span.end).toBeCloseTo(6, 1);
  await expect(page.getByTestId('span-start')).toHaveValue(/^2(\.0+)?$/);
});

test('scene buttons activate scenes in <facecast-viewer>', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./embed.html#example-scenes');
  await page.waitForFunction(() => (document.getElementById('phone') as any)?.loaded === true, null, { timeout: 60_000 });
  expect(await page.evaluate(() => (document.getElementById('phone') as any).activeScene)).toBe('Idle');
  await page.click('button[data-scene="Charging"][data-for="phone"]');
  await expect(page.locator('button[data-scene="Charging"][data-for="phone"]')).toHaveAttribute('aria-pressed', 'true');
  const state = await page.evaluate(() => {
    const el = document.getElementById('phone') as any;
    return { scene: el.activeScene, t: el.currentTime, names: el.scenes.map((s: any) => s.name) };
  });
  expect(state.scene).toBe('Charging');
  expect(state.t).toBeGreaterThanOrEqual(4.5);
  expect(state.names).toEqual(['Idle', 'Incoming call', 'Charging']);
  expect(errors).toEqual([]);
});

test('the viewport actually renders the model (not a blank frame)', async ({ page }) => {
  await openApp(page);
  // Rendering is on demand; make sure a frame was drawn recently.
  await page.evaluate(() => (window as any).__facecast.engine.invalidate(3));
  await page.waitForTimeout(800);
  const spread = await page.evaluate(() => {
    const src = document.querySelector('[data-testid=viewport] canvas') as HTMLCanvasElement;
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(src, 0, 0, 64, 64);
    const d = ctx.getImageData(0, 0, 64, 64).data;
    let min = 255;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
      min = Math.min(min, l);
      max = Math.max(max, l);
    }
    return max - min;
  });
  // A blank or single-colour frame has no spread; the device on the gradient has plenty.
  expect(spread).toBeGreaterThan(60);
});

test('AI setup: copy a prompt, paste an answer, apply and undo', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('ai-open').click();
  await page.getByTestId('ai-request').fill('Make the LED blink red');
  await page.locator('.ai-preview summary').click();
  const prompt = (await page.locator('.ai-preview pre').textContent())!;
  expect(prompt).toContain('Make the LED blink red');
  // Act as the AI: take the current setup from the prompt and change it.
  const current = JSON.parse(/## Current setup\n```json\n([\s\S]*?)\n```/.exec(prompt)![1]);
  const led = current.surfaces.find((s: any) => s.name === 'Power LED');
  led.layers = [{ name: 'Red blink', kind: 'blink', params: { color: '#ff3b30', on: 0.2, off: 0.3 } }];
  current.surfaces.push({ name: 'Back', target: { mesh: 'Body', facing: 'back' }, layers: [{ name: 'Fill', kind: 'solid', params: { color: '#223366' } }] });
  await page.getByTestId('ai-answer').fill('Sure!\n```json\n' + JSON.stringify(current) + '\n```\n- done');
  await page.getByTestId('ai-check').click();
  await expect(page.getByTestId('ai-result')).toContainText('New Surface "Back"');
  await page.getByTestId('ai-apply').click();
  const after = await page.evaluate(() => (window as any).__facecast.doc());
  expect(after.surfaces.map((s: any) => s.name)).toContain('Back');
  expect(after.surfaces.find((s: any) => s.name === 'Power LED').layers[0].params.color).toBe('#ff3b30');
  await page.keyboard.press('Control+z');
  const undone = await page.evaluate(() => (window as any).__facecast.doc());
  expect(undone.surfaces.map((s: any) => s.name)).not.toContain('Back');
});

test('physical press moves the part; touch and motion layers can be added', async ({ page }) => {
  await openApp(page);
  const button = await page.evaluate(() => {
    const api = (window as any).__facecast;
    const s = api.doc().surfaces.find((x: any) => x.name === 'Home button');
    api.ui().selectSurface(s.id, null);
    api.playhead.setState({ playing: false, time: 1 });
    return s.id;
  });
  await page.getByText('Press & touch').click();
  await page.getByTestId('add-press').click();
  await page.getByTestId('add-touch').click();
  const z = async (t: number) =>
    page.evaluate(async (t) => {
      const api = (window as any).__facecast;
      api.playhead.setState({ time: t });
      api.engine.applyTime(api.doc(), t, { playing: false, followCamera: false });
      const e = api.engine;
      return e.meshes.find((m: any) => m.name === 'Button').position.z;
    }, t);
  const up = await z(0.5);
  const down = await z(1.12);
  expect(down).toBeLessThan(up - 0.001);
  expect(await z(2)).toBeCloseTo(up, 6);
  const layers = await page.evaluate((id) => (window as any).__facecast.doc().surfaces.find((s: any) => s.id === id).layers.map((l: any) => l.kind), button);
  expect(layers).toContain('touch');
  await page.getByTestId('add-motion').selectOption('pulse');
  await expect(page.getByTestId('motion-row')).toHaveCount(1);
});
