import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  // The top bar never squeezes or overlaps its controls, also in narrower windows.
  for (const width of [1440, 1280, 1100, 900]) {
    await page.setViewportSize({ width, height: 900 });
    const fit = await page.evaluate(() => {
      const bar = document.querySelector('.topbar')!;
      return bar.scrollWidth <= bar.clientWidth && [...bar.children].every((c) => c.scrollWidth <= Math.ceil(c.getBoundingClientRect().width) + 1);
    });
    expect(fit, `top bar at ${width}px`).toBe(true);
  }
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

test('the viewport renders the model in Edit and Preview, also while orbiting', async ({ page }) => {
  await openApp(page);
  const spread = () =>
    page.evaluate(() => {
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
  const box = (await page.getByTestId('viewport').locator('canvas').boundingBox())!;
  for (const mode of ['edit', 'preview']) {
    await page.getByTestId(`view-${mode}`).click();
    // Orbit a little and sample mid-drag: frames must keep showing the device.
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(box.x + box.width * (0.6 - 0.008 * i), box.y + box.height * 0.5);
      await page.waitForTimeout(60);
    }
    // A blank or single-colour frame has no spread; the device on the gradient has plenty.
    expect(await spread()).toBeGreaterThan(60);
    await page.mouse.up();
    await page.evaluate(() => (window as any).__facecast.engine.invalidate(3));
    await page.waitForTimeout(800);
    expect(await spread()).toBeGreaterThan(60);
  }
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

test('adds a second 3D object, parents it and animates them together; HTML export keeps both', async ({ page, context }, testInfo) => {
  const errors = await openApp(page);
  await page.getByTestId('add-sample-object').selectOption('speaker');
  await page.waitForFunction(() => {
    const e = (window as any).__facecast.engine;
    return e.objects.size === 2 && [...e.objects.values()].every((o: any) => o.model);
  }, null, { timeout: 60_000 });
  await expect(page.locator('.tl-label.object')).toHaveCount(2);
  const worldX = await page.evaluate(() => {
    const api = (window as any).__facecast;
    const [main, speaker] = api.doc().objects;
    api.store.getState().mutate((d: any) => {
      d.objects.find((o: any) => o.id === speaker.id).parent = main.id;
      d.objects.find((o: any) => o.id === main.id).tracks.px = [
        { id: 'a', t: 0, v: 0, ease: 'linear' },
        { id: 'b', t: 2, v: 1, ease: 'linear' },
      ];
    });
    const at = (t: number) => {
      api.engine.applyTime(api.doc(), t, { playing: false, followCamera: false });
      const root = api.engine.objects.get(speaker.id).root;
      root.updateWorldMatrix(true, false);
      return root.getWorldPosition(new root.position.constructor()).x;
    };
    return [at(0), at(2)];
  });
  // The attached speaker follows the main object's motion.
  expect(worldX[1] - worldX[0]).toBeGreaterThan(0.5);
  // Handles and keyboard nudge edit the selected object; animated channels get a key.
  await page.evaluate(() => {
    const api = (window as any).__facecast;
    api.ui().set({ selectedObjectId: api.doc().objects[1].id });
    api.playhead.setState({ playing: false, time: 0 });
  });
  await expect(page.getByTestId('gizmo-translate')).toBeVisible();
  await page.getByTestId('gizmo-rotate').click();
  const before = await page.evaluate(() => (window as any).__facecast.doc().objects[1].position[0]);
  await page.keyboard.press('Alt+Shift+ArrowRight');
  const after = await page.evaluate(() => (window as any).__facecast.doc().objects[1].position[0]);
  expect(after - before).toBeCloseTo(0.1, 5);
  // Surfaces can live on the second object.
  const part = await page.evaluate(() => {
    const api = (window as any).__facecast;
    const speaker = api.doc().objects[1];
    api.pick(api.meshKey('Top display', speaker.id), 0, 'replace', speaker.id);
    return api.ui().selection[0].object === speaker.id;
  });
  expect(part).toBe(true);
  await page.getByTestId('create-surface').click();
  await expect(page.getByTestId('surface-list').locator('li')).toHaveCount(4);
  expect(errors).toEqual([]);

  await page.getByTestId('export-open').click();
  await page.getByTestId('tab-3d').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('export-html').click();
  const html = readFileSync((await (await download).path())!, 'utf8');
  const htmlPath = testInfo.outputPath('multi.html');
  writeFileSync(htmlPath, html);
  await page.close();
  const viewer = await context.newPage();
  const viewerErrors: string[] = [];
  viewer.on('pageerror', (e) => viewerErrors.push(e.message));
  await viewer.goto(pathToFileURL(htmlPath).href, { waitUntil: 'domcontentloaded' });
  await expect(viewer.locator('.fc-bar button')).toBeVisible({ timeout: 120_000 });
  expect(viewerErrors).toEqual([]);
});

/** A mono 16-bit WAV: a bass thump every 0.5 s over a quiet high tone. */
function beatWav(seconds: number, rate = 22050) {
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const beat = Math.exp(-((t % 0.5) * 12)) * Math.sin(2 * Math.PI * 60 * t);
    const v = 0.7 * beat + 0.1 * Math.sin(2 * Math.PI * 3000 * t);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2);
  }
  return buf;
}

test('soundtrack: analysis, sound reactions, and small viewer exports', async ({ page, context }, testInfo) => {
  const errors = await openApp(page);
  const wav = beatWav(20);
  await page.getByTestId('open-file').locator('xpath=following-sibling::input').setInputFiles({ name: 'beat.wav', mimeType: 'audio/wav', buffer: wav });
  await page.waitForFunction(() => !!(window as any).__facecast.doc().audio?.envelope, null, { timeout: 30_000 });
  const audio = await page.evaluate(() => (window as any).__facecast.doc().audio);
  expect(audio.duration).toBeGreaterThan(19.5);
  // The reaction data is tiny compared with the audio itself.
  expect(audio.envelope.level.length + audio.envelope.spectrum.length).toBeLessThan(wav.length / 40);
  await expect(page.getByTestId('audio-clip')).toBeVisible();
  await expect(page.getByTestId('audio-size')).toContainText('reaction data');

  // Make a layer pulse to the bass.
  await page.getByTestId('surface-list').locator('li').first().click();
  await page.getByTestId('layer-list').locator('li').first().click();
  await page.getByTestId('add-audio-link').click();
  await expect(page.getByTestId('audio-link')).toHaveCount(1);
  const links = await page.evaluate(() => (window as any).__facecast.doc().surfaces[0].layers.flatMap((l: any) => l.audio ?? []));
  expect(links[0]).toMatchObject({ band: 'bass', target: 'scale' });

  const exportHtml = async () => {
    await page.getByTestId('export-open').click();
    await page.getByTestId('tab-3d').click();
    const download = page.waitForEvent('download');
    await page.getByTestId('export-html').click();
    const html = readFileSync((await (await download).path())!, 'utf8');
    await page.getByTestId('export-dialog').getByLabel('Close').click();
    return html;
  };
  // Leave out: no audio bytes at all, reactions still present.
  await page.getByRole('radio', { name: 'Leave out' }).click();
  const without = await exportHtml();
  expect(without).not.toContain('data:audio');
  expect(without).toContain('"spectrum"');
  // Embed: the audio goes in compressed when the browser can encode it.
  await page.getByRole('radio', { name: 'Embed' }).click();
  const withAudio = await exportHtml();
  const embedded = withAudio.match(/data:audio\/[^"<]+/)![0];
  expect(embedded.length).toBeLessThan((wav.length * 4) / 3);
  const canEncode = await page.evaluate(async () => {
    try {
      return (await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 48000 })).supported;
    } catch {
      return false;
    }
  });
  if (canEncode) expect(embedded.length).toBeLessThan(wav.length / 3);

  // Movie exports carry the soundtrack.
  await page.getByTestId('export-open').click();
  await page.getByTestId('tab-movie').click();
  await page.getByTestId('res-720p').click();
  await page.getByTestId('movie-duration').fill('0.5');
  await page.getByTestId('movie-duration').press('Enter');
  const movie = page.waitForEvent('download');
  await page.getByTestId('render-movie').click();
  const bytes = readFileSync((await (await movie).path())!);
  if (canEncode) expect(bytes.includes('soun') || bytes.includes('A_OPUS')).toBe(true);
  await page.getByTestId('export-dialog').getByLabel('Close').click();
  expect(errors).toEqual([]);

  // The .facecast for <facecast-viewer>: audio is stored last, the viewer goes live and then offers sound.
  const b64 = await page.evaluate(async () => {
    const bytes: Uint8Array = await (window as any).__facecast.saveBytes();
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const htmlPath = testInfo.outputPath('sound.html');
  writeFileSync(htmlPath, withAudio);
  await page.close();
  const embed = await context.newPage();
  const embedErrors: string[] = [];
  embed.on('pageerror', (e) => embedErrors.push(e.message));
  await embed.route('**/sound-test.facecast', (route) => route.fulfill({ body: Buffer.from(b64, 'base64'), contentType: 'application/zip' }));
  await embed.goto('./embed.html');
  await embed.evaluate(() => ((document.getElementById('main') as any).src = 'sound-test.facecast'));
  await embed.waitForFunction(() => (document.getElementById('main') as any)?.hasSound === true, null, { timeout: 60_000 });
  const soundBtn = embed.locator('#main .sound-btn');
  await expect(soundBtn).toBeVisible();
  await soundBtn.click();
  await expect(soundBtn).toHaveAttribute('aria-pressed', 'true');
  expect(embedErrors).toEqual([]);
  await embed.close();
  const viewer = await context.newPage();
  const viewerErrors: string[] = [];
  viewer.on('pageerror', (e) => viewerErrors.push(e.message));
  await viewer.goto(pathToFileURL(htmlPath).href, { waitUntil: 'domcontentloaded' });
  const sound = viewer.locator('.fc-bar .fc-sound');
  await expect(sound).toHaveText('Sound off', { timeout: 120_000 });
  await sound.click();
  await expect(sound).toHaveText('Sound on');
  expect(viewerErrors).toEqual([]);
});

test('panels pop out into their own windows and stay in sync', async ({ page }) => {
  const errors = await openApp(page);
  await page.getByTestId('windows-menu').click();
  const popupPromise = page.waitForEvent('popup');
  await page.getByTestId('popout-toggle-timeline').click();
  const popup = await popupPromise;
  // The timeline now lives in the other window, and the viewport gets the room.
  await expect(popup.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('timeline')).toHaveCount(0);
  // Its controls drive the editor: play from the popup, scrub there.
  const playing = () => page.evaluate(() => (window as any).__facecast.playhead.getState().playing);
  const before = await playing();
  await popup.getByTestId('play').click();
  await expect.poll(playing).toBe(!before);
  // Keyboard shortcuts work in the popup too.
  await popup.keyboard.press('Space');
  await expect.poll(playing).toBe(before);
  if (before) await popup.getByTestId('play').click();
  const lanes = popup.locator('.tl-lanes');
  const box = (await lanes.boundingBox())!;
  await popup.mouse.click(box.x + box.width * 0.5, box.y + 8);
  const t = await page.evaluate(() => (window as any).__facecast.playhead.getState().time);
  const duration = await page.evaluate(() => (window as any).__facecast.doc().timeline.duration);
  expect(Math.abs(t - duration / 2)).toBeLessThan(duration * 0.05);

  // The Inspector too; edits there land in the same project (and undo).
  await page.getByTestId('windows-menu').click();
  const inspectorPromise = page.waitForEvent('popup');
  await page.getByTestId('popout-toggle-inspector').click();
  const inspector = await inspectorPromise;
  await expect(inspector.getByTestId('inspector')).toBeVisible();
  await page.getByTestId('surface-list').locator('li').first().click();
  await expect(inspector.getByTestId('layer-list')).toBeVisible();

  // Closing a window docks its panel; so does the Dock button.
  await popup.close();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await inspector.getByTestId('dock-inspector').click();
  await expect(page.getByTestId('inspector')).toBeVisible();
  expect(errors).toEqual([]);
});

test('objects slide into each other: insertion helper, auto-key, grid and motion path', async ({ page }) => {
  const errors = await openApp(page);
  await page.getByTestId('add-sample-object').selectOption('watch');
  await page.waitForFunction(() => {
    const e = (window as any).__facecast.engine;
    return e.objects.size === 2 && [...e.objects.values()].every((o: any) => o.model);
  }, null, { timeout: 60_000 });
  const id = await page.evaluate(() => {
    const api = (window as any).__facecast;
    const watch = api.doc().objects[1];
    api.ui().set({ selectedObjectId: watch.id });
    api.playhead.setState({ playing: false, time: 1 });
    return watch.id;
  });
  // Grid on by default with several objects; G toggles it.
  const editorOnly = () => page.evaluate(() => (window as any).__facecast.engine.editorOnly.size);
  await expect(page.getByTestId('toggle-grid')).toHaveClass(/on/);
  const withGrid = await editorOnly();
  await page.getByTestId('toggle-grid').click();
  await expect.poll(editorOnly).toBe(withGrid - 1);
  await page.keyboard.press('g');
  await expect.poll(editorOnly).toBe(withGrid);

  // Seated pose = where it is now; build a "line up first" insertion from above.
  const seated = await page.evaluate((id) => (window as any).__facecast.doc().objects.find((o: any) => o.id === id).position, id);
  await page.getByTestId('insertion-open').click();
  await page.getByRole('radio', { name: 'Angled' }).click();
  await page.getByTestId('insertion-create').click();
  const tracks = await page.evaluate((id) => (window as any).__facecast.doc().objects.find((o: any) => o.id === id).tracks, id);
  expect(tracks.py.map((k: any) => +k.t.toFixed(2))).toEqual([1, 1.6, 1.72, 2.2]);
  expect(tracks.py[0].v).toBeGreaterThan(seated[1] + 0.1);
  expect(tracks.py.at(-1).v).toBeCloseTo(seated[1]);
  expect(tracks.rx ?? tracks.rz).toBeTruthy();
  // The motion path appears for the selected, animated object.
  await expect.poll(editorOnly).toBe(withGrid + 1);

  // Auto-key: nudging at 3 s records a move on a channel that had no keys.
  await page.evaluate(() => (window as any).__facecast.playhead.setState({ time: 3 }));
  await page.getByTestId('toggle-autokey').click();
  await page.keyboard.press('Alt+Shift+ArrowUp');
  const pz = await page.evaluate((id) => (window as any).__facecast.doc().objects.find((o: any) => o.id === id).tracks.pz, id);
  expect(pz.map((k: any) => k.t)).toEqual(expect.arrayContaining([3]));
  expect(errors).toEqual([]);
});

test('camera moves film an animation, saved as a clip that renders on its own', async ({ page }) => {
  const errors = await openApp(page);
  await page.getByTestId('add-sample-object').selectOption('watch');
  await page.waitForFunction(() => {
    const e = (window as any).__facecast.engine;
    return e.objects.size === 2 && [...e.objects.values()].every((o: any) => o.model);
  }, null, { timeout: 60_000 });
  // The watch drops in from above between 0.5 and 1.7 s.
  await page.evaluate(() => {
    const api = (window as any).__facecast;
    api.ui().set({ selectedObjectId: api.doc().objects[1].id });
    api.playhead.setState({ playing: false, time: 0.5 });
  });
  await page.getByTestId('insertion-open').click();
  await page.getByTestId('insertion-create').click();

  // Follow the watch while it moves, and keep the range as a clip.
  await page.getByTestId('camera-move-open').click();
  await page.getByTestId('camera-move-kind').selectOption('follow');
  await page.getByTestId('camera-move-length').fill('1.2');
  await page.getByTestId('camera-move-length').press('Enter');
  await page.getByTestId('camera-move-asclip').locator('label').click();
  await page.getByTestId('camera-move-clip').fill('Watch drop');
  await page.getByTestId('camera-move-create').click();
  const doc = await page.evaluate(() => (window as any).__facecast.doc());
  expect(doc.cameraKeys.length).toBeGreaterThanOrEqual(5);
  expect(doc.cameraKeys[0].t).toBeCloseTo(0.5);
  const clip = doc.scenes.find((s: any) => s.name === 'Watch drop');
  expect(clip).toMatchObject({ start: 0.5, loop: false });
  expect(clip.end).toBeCloseTo(1.7);
  // The camera target follows the watch down.
  const targets = await page.evaluate(() => {
    const api = (window as any).__facecast;
    const d = api.doc();
    const shot = (t: number) => {
      const k = [...d.cameraKeys].sort((a: any, b: any) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
      return d.shots.find((s: any) => s.id === k.shotId).target[1];
    };
    return [shot(0.5), shot(1.7)];
  });
  expect(targets[0]).toBeGreaterThan(targets[1] + 0.1);

  // A second move: a full orbit afterwards, replacing nothing before it.
  await page.evaluate(() => (window as any).__facecast.playhead.setState({ time: 2 }));
  await page.getByTestId('camera-move-open').click();
  await page.getByTestId('camera-move-kind').selectOption('orbit');
  await page.getByTestId('camera-move-create').click();
  const after = await page.evaluate(() => (window as any).__facecast.doc().cameraKeys.map((k: any) => k.t));
  expect(after.filter((t: number) => t <= 1.71).length).toBe(doc.cameraKeys.length);
  expect(Math.max(...after)).toBeGreaterThan(4.9);

  // Export just the clip.
  await page.getByTestId('export-open').click();
  await page.getByTestId('res-720p').click();
  await page.getByTestId('export-range').selectOption({ label: 'Clip: Watch drop (0.5–1.7 s)' });
  await expect(page.getByTestId('movie-duration')).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.getByTestId('render-movie').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/watch-drop-1280x720\.(mp4|webm)$/);
  expect(errors).toEqual([]);
});

test('the teaser example opens from a link and its launch page plays scenes while scrolling', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./?fresh&example=teaser.facecast');
  await page.waitForFunction(() => (window as any).__facecast?.doc().name === 'Aster One film', null, { timeout: 60_000 });
  const doc = await page.evaluate(() => (window as any).__facecast.doc());
  // The phone's frame and seven parts, then the satellite, its beam, the Earth and the stars.
  expect(doc.objects.map((o: any) => o.name)).toEqual([
    'Aster One', 'Cover glass', 'Display', 'Logic board', 'Battery', 'Charging coil', 'Back glass', 'Camera',
    'Satellite', 'Beam', 'Earth', 'Stars',
  ]);
  // Every part hangs on the frame and comes apart and back (insertion keys).
  expect(doc.objects.slice(1, 8).every((o: any) => o.parent === doc.objects[0].id && o.tracks.pz?.length === 4)).toBe(true);
  expect(doc.scenes.map((s: any) => s.name)).toEqual(['Awaken', 'Inside', 'Display', 'Camera', 'Everywhere', 'Finale']);
  expect(doc.edits.map((e: any) => e.name)).toEqual(['30s', '15s', '6s', 'Vertical 15s']);
  expect(doc.cameraKeys.length).toBeGreaterThan(40); // camera moves plus the drive-through path
  expect(doc.assets.map((a: any) => a.name)).toEqual(expect.arrayContaining(['InterDisplay-SemiBold.woff2', 'viewfinder.webm', 'unlock.json']));
  // The link is consumed, so a reload doesn't open the example again.
  expect(new URL(page.url()).searchParams.has('example')).toBe(false);

  await page.goto('./teaser.html');
  await page.waitForFunction(() => (document.getElementById('phone') as any)?.loaded === true, null, { timeout: 60_000 });
  await page.evaluate(() => document.getElementById('camera')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.waitForFunction(() => (document.getElementById('phone') as any).activeScene === 'Camera', null, { timeout: 10_000 });
  await expect(page.locator('nav a[data-for="Camera"]')).toHaveAttribute('aria-current', '');
  expect(errors).toEqual([]);
});

test('the docking example opens in the editor and plays its clips and sound in the viewer', async ({ page }) => {
  const errors = await openApp(page);
  await page.getByTestId('samples').selectOption('project:dock.facecast');
  await page.waitForFunction(() => (window as any).__facecast.doc().name === 'Dock demo', null, { timeout: 30_000 });
  const doc = await page.evaluate(() => (window as any).__facecast.doc());
  expect(doc.objects.map((o: any) => o.name)).toEqual(['Dock', 'Handheld']);
  expect(Object.keys(doc.objects[1].tracks)).toEqual(expect.arrayContaining(['px', 'py', 'pz', 'rx']));
  expect(doc.scenes.map((s: any) => s.name)).toEqual(['Docking', 'Charging', 'Showcase']);
  expect(doc.cameraKeys.length).toBeGreaterThanOrEqual(8);
  expect(doc.audio?.assetId).toBeTruthy();
  expect(errors).toEqual([]);

  await page.goto('./embed.html#example-dock');
  await page.waitForFunction(() => (document.getElementById('dock') as any)?.loaded === true, null, { timeout: 60_000 });
  await page.waitForFunction(() => (document.getElementById('dock') as any).hasSound === true, null, { timeout: 30_000 });
  const dock = page.locator('#dock');
  await expect(dock.locator('.sound-btn')).toBeVisible();
  await expect(page.locator('#dock-log')).toContainText('Soundtrack loaded');
  const scenes = await page.evaluate(() => (document.getElementById('dock') as any).scenes.map((s: any) => s.name));
  expect(scenes).toEqual(['Docking', 'Charging', 'Showcase']);
  expect(errors).toEqual([]);
});

test('the CAD examples open with their parts, and play in the viewer', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await openApp(page);
  const expected = [
    { file: 'laptop.facecast', name: 'Laptop demo', objects: ['Laptop', 'Card 1', 'Card 2', 'Card 3', 'Card 4', 'Card 5', 'Card 6'], scenes: ['Open', 'Expansion cards', 'Showcase'] },
    { file: 'macropad.facecast', name: 'MacroPad demo', objects: ['Bottom plate', 'Board', 'Keyplate', 'Keycaps'], scenes: ['Assemble', 'Light up'] },
    { file: 'keyboard.facecast', name: 'Keyboard demo', objects: ['Bottom case', 'Plate', 'Top case', 'Keycaps'], scenes: ['Assemble', 'RGB'] },
  ];
  for (const ex of expected) {
    await page.getByTestId('samples').selectOption(`project:${ex.file}`);
    await page.waitForFunction((n) => (window as any).__facecast.doc().name === n, ex.name, { timeout: 60_000 });
    const doc = await page.evaluate(() => (window as any).__facecast.doc());
    expect(doc.objects.map((o: any) => o.name)).toEqual(ex.objects);
    // Every part after the first is animated into place.
    for (const o of doc.objects.slice(1)) expect(Object.keys(o.tracks)).toEqual(expect.arrayContaining(['px', 'py', 'pz']));
    expect(doc.scenes.map((s: any) => s.name)).toEqual(ex.scenes);
    expect(doc.surfaces.length).toBeGreaterThan(0);
  }
  // The laptop's lid opens with the glTF clip inside the model.
  await page.getByTestId('samples').selectOption('project:laptop.facecast');
  await page.waitForFunction(() => (window as any).__facecast.engine.clipNames.includes('Open lid'), null, { timeout: 60_000 });
  expect(await page.evaluate(() => (window as any).__facecast.doc().animation.clip)).toBe('Open lid');
  expect(errors).toEqual([]);

  await page.goto('./embed.html#example-cad');
  for (const id of ['laptop', 'macropad', 'keyboard']) {
    await page.locator(`#${id}`).scrollIntoViewIfNeeded();
    await page.waitForFunction((i) => (document.getElementById(i) as any)?.loaded === true, id, { timeout: 60_000 });
  }
  expect(errors).toEqual([]);
});

/** Talks MCP (JSON-RPC over stdio) to mcp/facecast-mcp.mjs, like an agent's MCP client. */
function startMcp(editorUrl: string, stateDir = mkdtempSync(join(tmpdir(), 'facecast-mcp-state-')), serverFile = 'mcp/facecast-mcp.mjs', port = 47690) {
  // Its own pairing folder: tests never touch ~/.facecast-mcp.
  const proc = spawn(process.execPath, [serverFile, '--url', editorUrl, '--port', String(port)], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, FACECAST_STATE_DIR: stateDir },
  });
  const pending = new Map<number, (m: any) => void>();
  const notifications: any[] = [];
  let buf = '';
  let id = 0;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (c: string) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (msg.method) notifications.push(msg);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  const rpc = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n');
    });
  const tool = async (name: string, args: unknown = {}, meta?: unknown) => (await rpc('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })).result;
  const stop = () =>
    new Promise<void>((r) => {
      if (proc.exitCode !== null) return r();
      proc.once('exit', () => r());
      proc.kill();
    });
  return { proc, rpc, tool, notifications, stateDir, stop };
}

test('a local agent drives the editor through the facecast MCP server', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!);
  try {
    const init = await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.result.serverInfo.name).toBe('facecast');
    mcp.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const listed = (await mcp.rpc('tools/list')).result.tools;
    const tools = listed.map((t: any) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['open_editor', 'get_scene', 'apply_setup', 'render_frame', 'camera_move', 'import_file', 'save_project']));

    // Without an editor, tools explain how to connect.
    const notYet = await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 });
    const link = /(http\S+#agent=\d+:\S+)/.exec(notYet.content[0].text)![1];
    expect(link.startsWith(baseURL!)).toBe(true);

    // The pairing link connects this tab (and is removed from the address bar).
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    expect(page.url()).not.toContain('agent=');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    // An editor of the same version leaves the tool list byte for byte as it was, so the
    // client's prompt cache stays valid: no list_changed, same text.
    await page.waitForTimeout(500);
    expect(mcp.notifications.some((n) => n.method === 'notifications/tools/list_changed')).toBe(false);
    expect(JSON.stringify((await mcp.rpc('tools/list')).result.tools)).toBe(JSON.stringify(listed));

    const scene = JSON.parse((await mcp.tool('get_scene')).content[0].text);
    expect(scene.setup.format).toBe('facecast-setup');
    expect(scene.model.parts.split('\n').length).toBeGreaterThan(4); // header + one line per part
    const reference = (await mcp.tool('get_setup_reference')).content[0].text;
    expect(reference).toContain('Generators');

    // A partial setup keeps the surfaces; the change is one undo step.
    const surfaces = scene.setup.surfaces.length;
    const applied = JSON.parse((await mcp.tool('apply_setup', { setup: { scene: { color: '#123456' }, timeline: { duration: 7 } } })).content[0].text);
    expect(applied.applied).toBe(true);
    let doc = await page.evaluate(() => (window as any).__facecast.doc());
    expect(doc.scene.color).toBe('#123456');
    expect(doc.timeline.duration).toBe(7);
    expect(doc.surfaces.length).toBe(surfaces);
    const bad = await mcp.tool('apply_setup', { setup: { surfaces: [{ name: 'X', target: { mesh: 'Nope' }, layers: [] }] } });
    expect(JSON.parse(bad.content[0].text).errors.length).toBeGreaterThan(0);

    // Objects, insertion and camera moves.
    await mcp.tool('add_sample', { sample: 'dock' });
    const objects = await page.evaluate(() => (window as any).__facecast.doc().objects.map((o: any) => o.name));
    expect(objects).toEqual(['Handheld', 'Dock']);
    await mcp.tool('set_object', { object: 'Dock', position: [0, 0, 0.8] });
    await mcp.tool('animate_insertion', { object: 'Dock', direction: 'right', distance: 1.5, start: 0.5, duration: 1.5, style: 'straight' });
    const move = JSON.parse((await mcp.tool('camera_move', { kind: 'orbit', start: 2, duration: 3, focus: 'all', amount: 0.2, clip: 'Spin' })).content[0].text);
    expect(move.added).toBeGreaterThan(1);
    expect(move.scenes.map((s: any) => s.name)).toContain('Spin');
    doc = await page.evaluate(() => (window as any).__facecast.doc());
    expect(doc.objects[1].tracks.px.length).toBeGreaterThanOrEqual(2);

    // The agent can look at its work: one frame (JPEG by default, PNG on request) or a contact sheet.
    const frame = await mcp.tool('render_frame', { time: 1, width: 320, height: 200, format: 'png' });
    expect(frame.content[0].type).toBe('image');
    expect(Buffer.from(frame.content[0].data, 'base64').subarray(1, 4).toString()).toBe('PNG');
    const sheet = await mcp.tool('render_frame', { times: [0, 1, 2, 3, 4], width: 160, height: 90 });
    expect(sheet.content[0].mimeType).toBe('image/jpeg');
    expect(sheet.content[1].text).toContain('5 frames (3×2 grid');

    // Patches address surfaces and layers by name; batch runs several tools in one call.
    const summary = JSON.parse((await mcp.tool('get_scene', { detail: 'summary' })).content[0].text);
    const target = summary.summary.surfaces[0];
    const layer = target.layers[0].replace(/ \(.*\)$/, '');
    const batch = await mcp.tool('batch', {
      steps: [
        { tool: 'apply_setup', arguments: { patch: true, setup: { surfaces: { [target.name]: { layers: { [layer]: { opacity: 0.5 } } } } } } },
        { tool: 'set_playhead', arguments: { time: 1.5 } },
        { tool: 'get_scene', arguments: { detail: 'summary' } },
      ],
    });
    expect(batch.isError).toBeFalsy();
    expect(batch.content.map((c: any) => c.text.slice(0, 4))).toEqual(['[1] ', '[2] ', '[3] ']);
    doc = await page.evaluate(() => (window as any).__facecast.doc());
    const patched = doc.surfaces.find((s: any) => s.name === target.name);
    expect(patched.layers.length).toBe(target.layers.length);
    expect(patched.layers[0].opacity).toBe(0.5);
    const parts = JSON.parse((await mcp.tool('get_scene', { parts: 'zzz-none' })).content[0].text);
    expect(parts.model.parts.split('\n')).toHaveLength(1); // only the header

    // Files from disk in, projects out.
    const dir = mkdtempSync(join(tmpdir(), 'facecast-mcp-'));
    const glb = fileURLToPath(new URL('../public/samples/handheld-draco.glb', import.meta.url));
    const imported = JSON.parse((await mcp.tool('import_file', { path: glb })).content[0].text);
    expect(imported.objects.length).toBe(3);
    const saved = await mcp.tool('save_project', { path: join(dir, 'agent.facecast') });
    expect(saved.isError).toBeFalsy();
    expect(readFileSync(join(dir, 'agent.facecast')).subarray(0, 2).toString()).toBe('PK');
    const video = await mcp.tool('export_video', { path: join(dir, 'clip.mp4'), width: 320, height: 180, start: 0, end: 0.5 });
    expect(video.isError).toBeFalsy();
    expect(readFileSync(join(dir, 'clip.mp4')).subarray(4, 8).toString()).toBe('ftyp');

    // Undo goes back one agent step.
    await mcp.tool('undo');
    doc = await page.evaluate(() => (window as any).__facecast.doc());
    expect(doc.objects.length).toBe(2);
    expect(existsSync(join(dir, 'agent.facecast'))).toBe(true);

    await page.getByTestId('agent-open').click();
    await expect(page.getByTestId('agent-log')).toContainText('camera_move');
    expect(errors).toEqual([]);
  } finally {
    mcp.proc.kill();
  }
});

test('the Agent dialog builds a one-click MCP bundle (.mcpb) for this editor', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  await page.getByTestId('agent-open').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('agent-mcpb').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('facecast.mcpb');
  const path = await file.path();
  const { unzipSync, strFromU8 } = await import('fflate');
  const zip = unzipSync(readFileSync(path));
  const manifest = JSON.parse(strFromU8(zip['manifest.json']));
  expect(manifest.server.type).toBe('node');
  expect(strFromU8(zip[manifest.server.entry_point])).toBe(readFileSync('mcp/facecast-mcp.mjs', 'utf8'));
  expect(manifest.user_config.editor_url.default).toBe(baseURL);
  expect(manifest.server.mcp_config.args).toContain('${user_config.editor_url}');
  // The bundle lists exactly the server's tools.
  const mcp = startMcp(baseURL!);
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const tools = (await mcp.rpc('tools/list')).result.tools.map((t: any) => t.name);
    expect(manifest.tools.map((t: any) => t.name)).toEqual(tools);
  } finally {
    mcp.proc.kill();
  }
  writeFileSync(join(tmpdir(), 'facecast-test.mcpb'), readFileSync(path));
  expect(errors).toEqual([]);
});

test('a quiet "buy me a coffee" note shows in Help and after an export, and can be hidden', async ({ page }) => {
  const errors = await openApp(page);
  // Help always has it, with a scannable QR on demand.
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Help' });
  if (!(await help.isVisible())) await page.getByTitle('Help & shortcuts').click();
  await expect(help.getByTestId('support-link')).toHaveAttribute('href', 'https://www.paypal.me/jeffstampe');
  await help.getByRole('button', { name: 'QR' }).click();
  await expect(help.locator('.support-qr img')).toBeVisible();
  expect(await help.locator('.support-qr img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  if (await help.isVisible()) await help.getByLabel('Close').click();

  // The export dialog only shows it once something has been exported.
  await page.getByTestId('export-open').click();
  await page.getByTestId('tab-image').click();
  const dialog = page.getByTestId('export-dialog');
  await expect(dialog.getByTestId('support-note')).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.getByTestId('render-still').click();
  await download;
  await expect(dialog.getByTestId('support-note')).toBeVisible();
  await dialog.getByLabel("Don't show this again").click();
  await expect(dialog.getByTestId('support-note')).toHaveCount(0);
  const again = page.waitForEvent('download');
  await page.getByTestId('render-still').click();
  await again;
  await page.waitForTimeout(300);
  await expect(dialog.getByTestId('support-note')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('view-only copies play in <facecast-viewer>, can be site-locked, and the editor refuses to open them', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  await page.getByTestId('export-open').click();
  await page.getByTestId('tab-project').click();
  const box = page.getByTestId('viewer-copy');
  await box.getByRole('radio', { name: 'View only' }).click();
  await page.getByTestId('viewer-domains').fill('https://www.Shop.example/products, ');
  await page.getByTestId('viewer-domains').press('Enter');
  await expect(page.getByTestId('viewer-domains')).toHaveValue('www.shop.example');
  const download = page.waitForEvent('download');
  await page.getByTestId('save-for-viewer').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/-view-only\.facecast$/);
  const bytes = readFileSync(await file.path());
  const { unzipSync } = await import('fflate');
  expect(Object.keys(unzipSync(bytes))).toContain('locked.json');
  // The setting is part of the project (and undoable).
  expect(await page.evaluate(() => (window as any).__facecast.doc().publish)).toEqual({ viewOnly: true, domains: ['www.shop.example'] });

  // The editor won't open it.
  const refused = await page.evaluate(async (b64) => {
    try {
      await (window as any).__facecast.loadBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      return 'opened';
    } catch (e) {
      return (e as Error).message;
    }
  }, bytes.toString('base64'));
  expect(refused).toMatch(/view-only facecast file/);
  expect(errors).toEqual([]);

  // On the allowed site it plays; elsewhere the viewer reports why it can't.
  const viewerJs = readFileSync(fileURLToPath(new URL('../dist/facecast-viewer.min.js', import.meta.url)));
  const serve = async (origin: string) => {
    const p = await page.context().newPage();
    await p.route(`${origin}/**`, (route) => {
      const u = route.request().url();
      if (u.endsWith('/facecast-viewer.min.js')) return route.fulfill({ body: viewerJs, contentType: 'text/javascript' });
      if (u.endsWith('/locked.facecast')) return route.fulfill({ body: bytes, contentType: 'application/octet-stream' });
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><script src="/facecast-viewer.min.js"></script><facecast-viewer id="v" src="/locked.facecast" style="width:400px;height:300px;display:block"></facecast-viewer>
<script>window.events=[];for(const t of ['load','error'])v.addEventListener(t,(e)=>events.push(t+':'+(e.detail&&e.detail.sourceError?e.detail.sourceError.message:'')));</script>`,
      });
    });
    await p.goto(`${origin}/page.html`);
    await p.waitForFunction(() => (window as any).events?.length > 0, null, { timeout: 60_000 });
    const out = await p.evaluate(() => ({ events: (window as any).events, surfaces: (document.getElementById('v') as any).project?.surfaces.length ?? 0 }));
    await p.close();
    return out;
  };
  const ok = await serve('http://cdn.www.shop.example');
  expect(ok.events[0]).toBe('load:');
  expect(ok.surfaces).toBe(3);
  const elsewhere = await serve('http://copycat.example');
  expect(elsewhere.events[0]).toMatch(/^error:.*locked to www\.shop\.example/);
  expect(baseURL).toBeTruthy();
});

test('activating a scene plays it from its start and blends in from what is on screen', async ({ page }) => {
  const errors = await openApp(page);
  await page.goto('./embed.html#example-dock');
  await page.waitForFunction(() => (document.getElementById('dock') as any)?.loaded === true, null, { timeout: 60_000 });
  // Camera position along a scene switch, sampled every frame.
  const track = (from: string, to: string) =>
    page.evaluate(
      async ([a, b]) => {
        const el = document.getElementById('dock') as any;
        const pos = () => {
          const o = el.getCameraOrbit();
          const t = el.getCameraTarget();
          const r = o.radius;
          return [t.x + r * Math.sin(o.phi) * Math.sin(o.theta), t.y + r * Math.cos(o.phi), t.z + r * Math.sin(o.phi) * Math.cos(o.theta)];
        };
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        el.playScene(a);
        for (let i = 0; i < 40; i++) await frame();
        const out: number[][] = [pos()];
        el.playScene(b);
        const t0 = performance.now();
        while (performance.now() - t0 < 1500) {
          await frame();
          out.push(pos());
        }
        return { out, time: el.currentTime, scene: el.activeScene };
      },
      [from, to],
    );
  const r = await track('Showcase', 'Charging');
  expect(r.scene).toBe('Charging');
  const steps = r.out.slice(1).map((p, i) => Math.hypot(p[0] - r.out[i][0], p[1] - r.out[i][1], p[2] - r.out[i][2]));
  const total = Math.hypot(...r.out[r.out.length - 1].map((v, i) => v - r.out[0][i]));
  // The camera travels to the new scene's shot, but in many small steps rather than one cut.
  expect(total).toBeGreaterThan(0.3);
  // A cut would jump in the first frame; a blend starts where the camera was and eases over several frames.
  expect(steps[0]).toBeLessThan(total * 0.1);
  expect(steps.filter((s) => s > total * 0.05).length).toBeGreaterThanOrEqual(3);
  expect(errors).toEqual([]);
});

test('the agent connection survives a server restart, reports progress and sends raw bytes', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  let mcp = startMcp(baseURL!);
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const list = (await mcp.rpc('tools/list')).result.tools;
    const byName = Object.fromEntries(list.map((t: any) => [t.name, t]));
    expect(byName.get_scene.annotations.readOnlyHint).toBe(true);
    expect(byName.apply_setup.annotations.destructiveHint).toBe(false);
    expect(byName.export_video.annotations.destructiveHint).toBe(true);
    expect(byName.render_frame.title).toBe('Render a frame');

    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);

    // Results as compact JSON text only: no structuredContent copy of the same data.
    const scene = await mcp.tool('get_scene', { detail: 'summary' });
    expect(scene.structuredContent).toBeUndefined();
    expect(JSON.parse(scene.content[0].text).summary.objects).toEqual(['Handheld']);

    // Progress notifications while a video renders; the video arrives as raw bytes.
    const dir = mkdtempSync(join(tmpdir(), 'facecast-mcp-'));
    const video = await mcp.tool('export_video', { path: join(dir, 'clip.gif'), width: 160, height: 90, fps: 10, start: 0, end: 1 }, { progressToken: 'p1' });
    expect(video.isError).toBeFalsy();
    expect(readFileSync(join(dir, 'clip.gif')).subarray(0, 3).toString()).toBe('GIF');
    const progress = mcp.notifications.filter((n) => n.method === 'notifications/progress' && n.params.progressToken === 'p1');
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.at(-1).params.progress).toBe(progress.at(-1).params.total);

    // A batch can end with a preview.
    const batch = await mcp.tool('batch', { steps: [{ tool: 'set_playhead', arguments: { time: 1 } }], render: { width: 160, height: 90 }, inspect: true });
    expect(batch.content.some((c: any) => c.type === 'image')).toBe(true);
    // ...and with measurements, as text through the server.
    expect(batch.content.find((c: any) => c.type === 'text' && c.text.startsWith('[inspect] '))?.text).toMatch(/surface "Main display": x \d+/);

    // The agent app restarts the server: same pairing, and the open tab reconnects by itself.
    const stateDir = mcp.stateDir;
    await mcp.stop();
    await expect(page.getByTestId('agent-open')).not.toContainText('Agent connected', { timeout: 30_000 });
    mcp = startMcp(baseURL!, stateDir);
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected', { timeout: 20_000 });
    const again = await mcp.tool('get_scene', { detail: 'summary' });
    expect(again.isError).toBeFalsy();
    expect(JSON.parse(again.content[0].text).summary.objects).toEqual(['Handheld']);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test("edits made in the editor between an agent's calls are kept", async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!);
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);

    // The agent reads the project…
    const seen = JSON.parse((await mcp.tool('get_scene', { parts: false })).content[0].text).setup;
    // …the user edits it in the editor: a longer timeline and a hidden surface…
    await page.evaluate(() =>
      (window as any).__facecast.store.getState().mutate((d: any) => {
        d.timeline.duration = 9;
        d.surfaces[1].visible = false;
      }),
    );
    // …and the agent answers with a whole setup, based on what it read: a new look for the background.
    const theirs = structuredClone(seen);
    theirs.scene.color = '#224466';
    const applied = JSON.parse((await mcp.tool('apply_setup', { setup: theirs })).content[0].text);
    expect(applied.applied).toBe(true);
    expect(applied.kept_user_changes.join('\n')).toContain('timeline › duration');
    const doc = await page.evaluate(() => (window as any).__facecast.doc());
    expect(doc.scene.color).toBe('#224466');
    expect(doc.timeline.duration).toBe(9);
    expect(doc.surfaces[1].visible).toBe(false);

    // The next command tells the agent what the user changed in the meantime.
    await page.evaluate(() => (window as any).__facecast.store.getState().mutate((d: any) => void (d.surfaces[0].name = 'Big screen')));
    const next = JSON.parse((await mcp.tool('get_scene', { detail: 'summary' })).content[0].text);
    expect(next.user_edits_since_last_command.join('\n')).toContain('Big screen');

    // replace: true applies a setup exactly.
    const exact = JSON.parse((await mcp.tool('apply_setup', { setup: { timeline: { duration: 5 } }, replace: true })).content[0].text);
    expect(exact.applied).toBe(true);
    expect(await page.evaluate(() => (window as any).__facecast.doc().timeline.duration)).toBe(5);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('AI setup keeps edits made in the editor after the prompt was copied', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openApp(page);
  await page.getByTestId('ai-open').click();
  await page.getByTestId('ai-request').fill('Make the LED red');
  await page.locator('.ai-preview summary').click();
  const prompt = (await page.locator('.ai-preview pre').textContent())!;
  await page.getByTestId('ai-copy').click();
  // While the AI works, the user lengthens the timeline in the editor.
  await page.evaluate(() => (window as any).__facecast.store.getState().mutate((d: any) => void (d.timeline.duration = 11)));
  const answer = JSON.parse(/## Current setup\n```json\n([\s\S]*?)\n```/.exec(prompt)![1]);
  answer.surfaces.find((s: any) => s.name === 'Power LED').layers = [{ name: 'Red', kind: 'solid', params: { color: '#ff0000' } }];
  await page.getByTestId('ai-answer').fill('```json\n' + JSON.stringify(answer) + '\n```');
  await page.getByTestId('ai-check').click();
  await expect(page.getByTestId('ai-kept')).toContainText('timeline › duration');
  await page.getByTestId('ai-apply').click();
  const doc = await page.evaluate(() => (window as any).__facecast.doc());
  expect(doc.timeline.duration).toBe(11);
  expect(doc.surfaces.find((s: any) => s.name === 'Power LED').layers[0].params.color).toBe('#ff0000');
});

test('the editor shows while an agent edits, highlights what changed and offers to undo it', async ({ page }) => {
  const errors = await openApp(page);
  const api = (method: string, params: Record<string, unknown>) => page.evaluate(([m, p]) => (window as any).__facecast.agent(m, p), [method, params] as const);
  const before = await page.evaluate(() => (window as any).__facecast.doc());
  const surface = before.surfaces[0].name;
  const layer = before.surfaces[0].layers[0].name;
  const badge = page.getByTestId('agent-activity');
  await expect(badge).toHaveCount(0);
  const helpers = await page.evaluate(() => (window as any).__facecast.engine.editorOnly.size);

  // A slow command: the badge says what the agent is doing while it runs, and the view holds still.
  const running = page.evaluate(
    ([s, l]) =>
      (window as any).__facecast.agent('apply_setup', { patch: true, setup: { surfaces: { [s]: { layers: { [l]: { opacity: 0.5 } } } }, scene: { color: '#203040' } } }),
    [surface, layer],
  );
  await expect(badge).toContainText('Agent is editing');
  await running;
  // What changed glows briefly; the glow is editor-only.
  expect(await page.evaluate(() => (window as any).__facecast.engine.editorOnly.size)).toBeGreaterThan(helpers);
  await api('set_object', { object: before.objects[0].name, position: [0, 0.2, 0] });

  // A moment after the last command: done, with the number of changes and an undo.
  await expect(badge).toContainText('Agent done', { timeout: 6000 });
  await expect(badge).toContainText('2 changes');
  await page.getByTestId('agent-undo').click();
  await expect(badge).toHaveCount(0);
  const after = await page.evaluate(() => (window as any).__facecast.doc());
  expect(after.scene.color).toBe(before.scene.color);
  expect(after.surfaces[0].layers[0].opacity).toBe(before.surfaces[0].layers[0].opacity);
  expect(after.objects[0].position).toEqual(before.objects[0].position);
  // The glow has faded and was removed.
  expect(await page.evaluate(() => (window as any).__facecast.engine.editorOnly.size)).toBe(helpers);
  expect(errors).toEqual([]);
});

test("an older facecast-mcp takes the editor's current tools and offers an update", async ({ page, baseURL }) => {
  const errors = await openApp(page);
  // An "installed" server one version behind (here faked as 0.9.9), whose built-in tool list lacks the undo tool.
  const src = readFileSync('mcp/facecast-mcp.mjs', 'utf8');
  const current = /const VERSION = '([^']+)'/.exec(src)![1];
  const a = src.indexOf('const DEFAULT_TOOLS = ');
  const b = src.indexOf('/* TOOLS:END */');
  const tools = JSON.parse(src.slice(a + 'const DEFAULT_TOOLS = '.length, b).trim().replace(/;$/, ''));
  const old =
    src.slice(0, a).replace(`const VERSION = '${current}'`, "const VERSION = '0.9.9'") +
    `const DEFAULT_TOOLS = ${JSON.stringify(tools.filter((t: any) => t.name !== 'undo'))};\n` +
    src.slice(b);
  const file = join(mkdtempSync(join(tmpdir(), 'facecast-old-mcp-')), 'facecast-mcp.mjs');
  writeFileSync(file, old);
  const mcp = startMcp(baseURL!, undefined, file);
  try {
    const init = await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.result.capabilities.tools.listChanged).toBe(true);
    mcp.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const names = async () => (await mcp.rpc('tools/list')).result.tools.map((t: any) => t.name);
    expect(await names()).not.toContain('undo');

    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    // The editor hands over its tools; the client is told the list changed.
    await expect.poll(() => mcp.notifications.some((n) => n.method === 'notifications/tools/list_changed')).toBe(true);
    expect(await names()).toContain('undo');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const applied = await mcp.tool('apply_setup', { patch: true, setup: { scene: { color: '#102030' } } });
    const undone = await mcp.tool('undo', {});
    expect(undone.isError, JSON.stringify(undone).slice(0, 400)).toBeFalsy();
    expect(await page.evaluate(() => (window as any).__facecast.doc().scene.color)).not.toBe('#102030');
    // Relayed tools keep their result formats: an image with its caption.
    const shot = await mcp.tool('render_frame', { width: 160, height: 90 });
    expect(shot.content[0].type).toBe('image');
    expect(shot.content[1].text).toContain('160×90');

    // The user is offered the update, and so is the agent (once in a while, not on every result).
    await expect(page.locator('.agent-btn .update-pip')).toBeVisible();
    await page.getByTestId('agent-open').click();
    await expect(page.getByTestId('agent-update')).toContainText(`0.9.9 → ${current}`);
    const download = page.waitForEvent('download');
    await page.getByTestId('agent-update-download').click();
    expect((await download).suggestedFilename()).toBe('facecast.mcpb');
    const said = [applied, undone, shot].map((r) => JSON.stringify(r.content));
    expect(said.filter((t) => t.includes('facecast.mcpb'))).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

/** A facecast helper started on its own (--helper), as someone without an agent app would. */
function startHelper(editorUrl: string, port: number, sharePort: number, discoveryPort = 47731) {
  const proc = spawn(process.execPath, ['mcp/facecast-mcp.mjs', '--helper', '--no-open', '--url', editorUrl, '--port', String(port), '--share-port', String(sharePort), '--discovery-port', String(discoveryPort)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FACECAST_STATE_DIR: mkdtempSync(join(tmpdir(), 'facecast-helper-')) },
  });
  let out = '';
  const link = new Promise<string>((resolve) =>
    proc.stdout.on('data', (c: Buffer) => {
      out += c.toString();
      const m = /(http\S+#agent=\d+:\S+)/.exec(out);
      if (m) resolve(m[1]);
    }),
  );
  const stop = () =>
    new Promise<void>((r) => {
      if (proc.exitCode !== null) return r();
      proc.once('exit', () => r());
      proc.kill();
    });
  return { link, stop };
}

test('people on the same network send, hand over and watch projects through their helpers', async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000);
  const alice = page;
  const ctxB = await browser.newContext({ baseURL });
  const bob = await ctxB.newPage();
  const errors = [...(await openApp(alice)), ...(await openApp(bob))];
  // Separate discovery ports: they can't find each other by themselves, so adding by address is tested.
  const hA = startHelper(baseURL!, 47700, 47710, 47731);
  const hB = startHelper(baseURL!, 47701, 47711, 47732);
  const doc = (p: Page) => p.evaluate(() => (window as any).__facecast.doc());
  const edit = (p: Page, fn: string) => p.evaluate((f) => (window as any).__facecast.store.getState().mutate(new Function('d', f) as any), fn);
  try {
    for (const [p, h, name] of [
      [alice, hA, 'Alice'],
      [bob, hB, 'Bob'],
    ] as const) {
      await p.goto(await h.link);
      await expect(p.getByTestId('agent-open')).toContainText('Helper connected');
      await p.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
      await p.getByTestId('share-open').click();
      await p.getByTestId('share-name').fill(name);
      await p.getByTestId('share-toggle').click();
      await expect(p.getByTestId('share-toggle')).toBeChecked();
      await expect(p.getByTestId('share-address')).toBeVisible();
    }
    // Bob adds Alice by address (some networks block discovery); Alice then sees Bob too.
    await bob.getByTestId('share-add-address').fill('127.0.0.1:47710');
    await bob.getByTestId('share-add').click();
    await expect(bob.getByTestId('share-peers')).toContainText('Alice');
    await expect(alice.getByTestId('share-peers')).toContainText('Bob');

    // Alice sends Bob a copy; it opens once Bob accepts.
    await edit(alice, "d.name = 'Launch film'; d.scene.color = '#123456';");
    await alice.getByTestId('share-peers').locator('li', { hasText: 'Bob' }).getByTestId('share-send').click();
    await bob.keyboard.press('Escape');
    await expect(bob.getByTestId('share-inbox')).toContainText('Launch film');
    await bob.getByTestId('share-accept').click();
    await expect.poll(async () => (await doc(bob)).scene.color).toBe('#123456');
    expect((await doc(bob)).name).toBe('Launch film');
    // Alice's history came along: Bob sees her edit, credited to her session, and where it came from.
    const bobHistory = await bob.evaluate(async () => (await (window as any).__facecast.history()).useHistory.getState().commits.map((c: any) => c.message));
    expect(bobHistory.at(-1)).toMatch(/^Received “Launch film” from Alice/);
    expect(bobHistory.some((m: string) => m.includes('color'))).toBe(true);

    // Bob asks to watch; Alice allows; Bob sees her changes live.
    await bob.getByTestId('share-open').click();
    await bob.getByTestId('share-peers').locator('li', { hasText: 'Alice' }).getByTestId('share-follow').click();
    await bob.keyboard.press('Escape');
    await alice.keyboard.press('Escape');
    await expect(alice.getByTestId('share-inbox')).toContainText('Bob would like to watch');
    await alice.getByTestId('share-allow').click();
    await expect(bob.getByTestId('follow-banner')).toContainText('Alice');
    await expect(alice.getByTestId('share-open')).toContainText('1 watching');
    await edit(alice, 'd.timeline.duration = 8.5; d.surfaces[0].name = "Hero screen";');
    await expect.poll(async () => (await doc(bob)).timeline.duration, { timeout: 15_000 }).toBe(8.5);
    expect((await doc(bob)).surfaces[0].name).toBe('Hero screen');
    // New media travels too (the whole project is sent once when assets change).
    await alice.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = c.height = 8;
      const b = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/png'));
      await (window as any).__facecast.agent('import_file', { name: 'logo.png', data: new Uint8Array(await b.arrayBuffer()) });
    });
    const assets = (await doc(alice)).assets.length;
    expect(assets).toBeGreaterThan(0);
    await expect.poll(async () => (await doc(bob)).assets.length, { timeout: 20_000 }).toBe(assets);
    const layers = (d: any) => d.surfaces.map((x: any) => x.layers.map((l: any) => `${l.name}:${l.assetId ?? ''}`));
    expect(layers(await doc(bob))).toEqual(layers(await doc(alice)));
    expect(layers(await doc(bob)).flat().join()).toContain('logo.png');

    // Bob takes over: Alice hands over, and now watches Bob.
    await bob.getByTestId('share-takeover').click();
    await expect(alice.getByTestId('share-inbox')).toContainText('take over');
    await alice.getByTestId('share-allow').click();
    await expect(alice.getByTestId('follow-banner')).toContainText('Bob');
    await expect(bob.getByTestId('follow-banner')).toHaveCount(0);
    await edit(bob, "d.scene.color = '#654321';");
    await expect.poll(async () => (await doc(alice)).scene.color, { timeout: 15_000 }).toBe('#654321');

    // Alice stops watching: Bob's editor no longer has anyone watching.
    await alice.getByTestId('share-unfollow').click();
    await expect(alice.getByTestId('follow-banner')).toHaveCount(0);
    await expect(bob.getByTestId('share-open')).toHaveText(/Share/);
    expect(errors).toEqual([]);
  } finally {
    await hA.stop();
    await hB.stop();
    await ctxB.close();
  }
});

test('text layers take font families, weights and styles, and fonts the user adds', async ({ page }) => {
  const errors = await openApp(page);
  const api = (m: string, p: Record<string, unknown>) => page.evaluate(([a, b]) => (window as any).__facecast.agent(a, b), [m, p] as const);
  const screen = (await page.evaluate(() => (window as any).__facecast.doc())).surfaces[0].name;
  // Built-in families and styles by name, as an agent or the AI dialog would write them.
  const applied = await api('apply_setup', {
    patch: true,
    setup: { surfaces: { [screen]: { layers: { Headline: { kind: 'text', params: { text: 'Big news', mode: 'static', font: 'Slab serif', weight: 'Black', italic: true, case: 'upper', spacing: 0.1, outline: 4, outlineColor: '#ff0066', shadow: 20 } } } } } },
  });
  expect((applied.result as any).errors).toEqual([]);
  const layer = async () => (await page.evaluate(() => (window as any).__facecast.doc())).surfaces[0].layers.find((l: any) => l.name === 'Headline');
  const p = (await layer()).params;
  expect(p.font).toContain('Rockwell');
  expect(p.weight).toBe('900');
  expect([p.italic, p.case, p.outline]).toEqual([true, 'upper', 4]);
  // The setup names fonts by name, not by their list of fonts.
  const seen = ((await api('get_scene', { parts: false })).result as any).setup;
  expect(seen.surfaces[0].layers.find((l: any) => l.name === 'Headline').params.font).toBe('Slab serif');
  const shot = await api('render_frame', { width: 320, height: 180 });
  expect((shot.result as any).image.length).toBeGreaterThan(1000);

  // A font file of the user's own: uploaded from the Font menu, embedded in the project, and used.
  // A valid TrueType file that is always installed with the test tools.
  const fontFile = ['recorder/assets', 'dashboard/assets', 'traceViewer']
    .map((d) => `node_modules/playwright-core/lib/vite/${d}/codicon-DCmgc-ay.ttf`)
    .concat(readdirSync('node_modules/playwright-core/lib/vite/traceViewer').filter((f) => f.endsWith('.ttf')).map((f) => `node_modules/playwright-core/lib/vite/traceViewer/${f}`))
    .find((f) => existsSync(f))!;
  await page.evaluate(() => {
    const d = (window as any).__facecast.doc();
    const s = d.surfaces[0];
    (window as any).__facecast.ui().set({ selectedSurfaceId: s.id, selectedLayerId: s.layers.find((l: any) => l.name === 'Headline').id });
  });
  await expect(page.getByTestId('font-select')).toBeVisible();
  await expect(page.getByTestId('font-select').locator('option', { hasText: 'Didone' })).toHaveCount(1);
  await page.getByTestId('font-upload').setInputFiles(fontFile);
  await expect.poll(async () => (await layer()).params.font).toMatch(/fc-font-/);
  const fontAsset = (await page.evaluate(() => (window as any).__facecast.doc())).assets.find((a: any) => /\.ttf$/.test(a.name));
  expect(fontAsset).toBeTruthy();
  await expect.poll(() => page.evaluate((id) => document.fonts.check(`12px "fc-font-${id}"`) && [...document.fonts].some((f) => f.family.includes(id) && f.status === 'loaded'), fontAsset.id)).toBe(true);
  await expect(page.getByTestId('font-select').locator('option:checked')).toContainText('★');
  // It travels with the project.
  const bytes: number[] = await page.evaluate(async () => Array.from(await (window as any).__facecast.saveBytes()));
  await page.evaluate(async (b) => (window as any).__facecast.loadBytes(new Uint8Array(b)), bytes);
  expect((await page.evaluate(() => (window as any).__facecast.doc())).assets.some((a: any) => a.id === fontAsset.id)).toBe(true);
  expect(errors).toEqual([]);
});

test('history: changes by you and an agent can each be taken back, and the history survives a reload', async ({ page }) => {
  const errors = await openApp(page);
  const before = await page.evaluate(() => (window as any).__facecast.doc());
  const surface = before.surfaces[0].name;
  const layer = before.surfaces[0].layers[0].name;
  // You lengthen the timeline; then an agent dims a layer.
  await page.evaluate(() => (window as any).__facecast.store.getState().mutate((d: any) => void (d.timeline.duration = 13)));
  await page.waitForTimeout(1700);
  await page.evaluate(([s, l]) => (window as any).__facecast.agent('apply_setup', { patch: true, setup: { surfaces: { [s]: { layers: { [l]: { opacity: 0.25 } } } } } }), [surface, layer]);

  await page.getByTestId('history-open').click();
  const entries = page.getByTestId('history-entry');
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toHaveAttribute('data-author', 'agent');
  await expect(entries.nth(0)).toContainText('opacity');
  await expect(entries.nth(1)).toHaveAttribute('data-author', 'you');
  await expect(entries.nth(1)).toContainText('duration');
  await expect(entries.nth(2)).toContainText('Opened');

  // Take back your change: the agent's stays.
  await entries.nth(1).getByTestId('history-revert').click();
  let doc = await page.evaluate(() => (window as any).__facecast.doc());
  expect(doc.timeline.duration).toBe(before.timeline.duration);
  expect(doc.surfaces[0].layers[0].opacity).toBe(0.25);
  await expect(entries).toHaveCount(4);
  await expect(entries.nth(0)).toContainText('Took back');

  // The agent reads the history and goes back to the start.
  const h = await page.evaluate(() => (window as any).__facecast.agent('get_history', {}));
  expect(h.result.entries.map((e: any) => e.author)).toEqual(['You', 'Agent (you)', 'You', 'facecast']);
  await page.evaluate((id) => (window as any).__facecast.agent('revert_change', { id, mode: 'restore' }), h.result.entries[3].id);
  doc = await page.evaluate(() => (window as any).__facecast.doc());
  expect(doc.surfaces[0].layers[0].opacity).toBe(before.surfaces[0].layers[0].opacity);
  await expect(entries).toHaveCount(5);
  await expect(entries.nth(0)).toContainText('Restored');

  // After a reload the history is still there.
  await page.waitForTimeout(2500);
  await page.evaluate(() => localStorage.setItem('facecast.onboarded', '1'));
  await page.goto('./');
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  await page.getByTestId('history-open').click();
  await expect(page.getByTestId('history-entry')).toHaveCount(5);
  await expect(page.getByTestId('history-entry').nth(0)).toContainText('Restored');
  await page.keyboard.press('Escape');

  // A .facecast-history file brings the history along; a plain .facecast doesn't.
  const counts = await page.evaluate(async () => {
    const fc = (window as any).__facecast;
    const H = await fc.history();
    const withHistory = await fc.actions.projectBytes({ withHistory: true });
    const plain = await fc.actions.projectBytes();
    await fc.actions.loadSample('watch');
    const fresh = H.useHistory.getState().commits.length;
    await fc.loadBytes(withHistory);
    const restored = H.useHistory.getState().commits.map((c: any) => c.message);
    await fc.loadBytes(plain);
    return { fresh, restored, plain: H.useHistory.getState().commits.length };
  });
  expect(counts.fresh).toBe(1);
  expect(counts.restored).toHaveLength(6);
  expect(counts.restored[4]).toContain('Restored');
  expect(counts.restored[5]).toBe('Opened with its history');
  expect(counts.plain).toBe(1);
  expect(errors).toEqual([]);
});

test('the installed extension is the helper: the editor connects to it with one click, no link', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  // Nothing running: the editor says so.
  await page.getByTestId('share-open').click();
  await page.getByTestId('share-find').click();
  await expect(page.getByTestId('share-find-problem')).toContainText("isn't running");

  // Started by an AI app, as the extension is (on a port the editor looks at).
  const mcp = startMcp(baseURL!, undefined, undefined, 47626);
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    // Only the editor it is for gets the token.
    const refused = await fetch('http://127.0.0.1:47626/pair', { headers: { Origin: 'https://example.org' } });
    expect(refused.status).toBe(403);
    expect((await refused.json()).token).toBeUndefined();

    await page.getByTestId('share-find').click();
    await expect(page.getByTestId('share-toggle')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('facecast.agent.auto'))).toBe('1');
    // The agent works through the same connection.
    const scene = await mcp.tool('get_scene', { summary: true });
    expect(scene.isError).toBeFalsy();
    await page.keyboard.press('Escape');

    // Later visits connect by themselves (not from this tab's remembered link).
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('./?fresh');
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected', { timeout: 15_000 });
  } finally {
    await mcp.stop();
  }
  expect(errors).toEqual([]);
});

test('the HTML player keeps objects that are hidden at the start and shown later (flipbooks)', async ({ page }) => {
  const errors = await openApp(page);
  await page.getByTestId('add-sample-object').selectOption('speaker');
  await page.waitForFunction(() => {
    const e = (window as any).__facecast.engine;
    return e.objects.size === 2 && [...e.objects.values()].every((o: any) => o.model);
  }, null, { timeout: 60_000 });
  // The second object only shows from 1 s on.
  const id = await page.evaluate(() => {
    const api = (window as any).__facecast;
    const o = api.doc().objects[1];
    api.store.getState().mutate((d: any) => {
      d.objects[1].tracks.visible = [
        { id: 'a', t: 0, v: false, ease: 'step' },
        { id: 'b', t: 1, v: true, ease: 'step' },
      ];
    });
    api.playhead.getState().setTime(0);
    return o.id;
  });
  const html: string = (await page.evaluate(() => (window as any).__facecast.agent('export_html', {}))).result.html;
  const b64 = /id="facecast-model">([A-Za-z0-9+/=\s]+)</.exec(html)![1];
  const glb = Buffer.from(b64, 'base64');
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const roots = json.nodes.map((n: any) => n.extras?.objectId).filter(Boolean);
  expect(roots).toContain(id);
  // The editor is unchanged: the object is still hidden at 0 s.
  expect(await page.evaluate((oid) => (window as any).__facecast.engine.objects.get(oid).root.visible, id)).toBe(false);
  expect(errors).toEqual([]);
});

test('surface layers drawn straight onto the surface look the same as through the scratch canvas', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await openApp(page);
  for (const file of ['laptop.facecast', 'keyboard.facecast', 'macropad.facecast', 'timed.facecast', 'dock.facecast']) {
    await page.evaluate((f) => (window as any).__facecast.actions.openExampleProject(f), file);
    await page.waitForFunction(() => (window as any).__facecast.engine.meshes.length > 0, null, { timeout: 60_000 });
    await page.waitForTimeout(1500);
    const worst = await page.evaluate(() => {
      const api = (window as any).__facecast;
      const doc = api.doc();
      const dur = doc.timeline.duration;
      let worst = { diff: 0, at: '' };
      for (const s of doc.surfaces) {
        const v = api.engine.surfaceVisual(s.id);
        if (!v) continue;
        const c = v.compositor;
        for (let i = 0; i < 12; i++) {
          // Shaders and other generators that depend on wall time are drawn at the same t both ways.
          const t = (dur * i) / 12;
          const px = (direct: boolean) => {
            api.compositorDirect(direct);
            c.render(s, t, dur, false);
            return c.canvas.getContext('2d').getImageData(0, 0, c.canvas.width, c.canvas.height).data as Uint8ClampedArray;
          };
          const a = px(true);
          const b = px(false);
          // Share of channel values that clearly differ: compositing a faint glow in one step
          // instead of two only rounds differently (a level or two), a misplaced layer differs a lot.
          let off = 0;
          for (let k = 0; k < a.length; k++) if (Math.abs(a[k] - b[k]) > 8) off++;
          const diff = off / a.length;
          if (diff > worst.diff) worst = { diff, at: `${s.name} @ ${t.toFixed(2)}s` };
        }
      }
      api.compositorDirect(true);
      return worst;
    });
    expect(worst.diff, `${file}: ${worst.at}`).toBeLessThan(0.005);
  }
  expect(errors).toEqual([]);
});

test('viewers on one page take turns: only those on screen render, spread over display frames', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('./embed.html#example-cad');
  for (const id of ['laptop', 'macropad', 'keyboard']) await page.waitForFunction((i) => (document.getElementById(i) as any)?.loaded === true, id, { timeout: 90_000 });
  await page.evaluate(() => document.getElementById('laptop')!.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(1500);
  const r = await page.evaluate(async () => {
    const vs = [...document.querySelectorAll('facecast-viewer')] as any[];
    const onScreen = (v: Element) => {
      const b = v.getBoundingClientRect();
      return b.bottom > 0 && b.top < innerHeight;
    };
    // Which viewer drew on which display frame.
    let frame = 0;
    const perFrame = new Map<number, number>();
    const counts = new Map<string, number>();
    for (const v of vs) {
      const f = v.frame.bind(v);
      v.frame = (ts: number) => {
        const drew = f(ts);
        if (drew) {
          perFrame.set(frame, (perFrame.get(frame) ?? 0) + 1);
          counts.set(v.id || v.getAttribute('src'), (counts.get(v.id || v.getAttribute('src')) ?? 0) + 1);
        }
        return drew;
      };
    }
    await new Promise<void>((res) => {
      const t0 = performance.now();
      const step = (ts: number) => {
        frame++;
        if (ts - t0 < 4000) requestAnimationFrame(step);
        else res();
      };
      requestAnimationFrame(step);
    });
    return {
      running: vs.filter((v) => v.started).map((v) => v.id || v.getAttribute('src')),
      offScreenRunning: vs.filter((v) => v.started && !onScreen(v)).length,
      offScreen: vs.filter((v) => v.started && !onScreen(v)).map((v) => ({ id: v.id, visible: v.visible, near: v.near, top: v.getBoundingClientRect().top, bottom: v.getBoundingClientRect().bottom, h: innerHeight, scrollY })),
      maxPerFrame: Math.max(...perFrame.values()),
      counts: Object.fromEntries(counts),
    };
  });
  expect(r.offScreenRunning, JSON.stringify(r)).toBe(0);
  expect(r.running.length, JSON.stringify(r)).toBeGreaterThanOrEqual(2);
  // At most half of the running viewers draw on the same display frame...
  expect(r.maxPerFrame).toBeLessThanOrEqual(Math.ceil(r.running.length / 2));
  // ...and they take turns fairly.
  const n = r.running.map((id: string) => r.counts[id] ?? 0);
  expect(Math.min(...n)).toBeGreaterThan(0);
  expect(Math.max(...n) - Math.min(...n)).toBeLessThanOrEqual(Math.max(2, Math.max(...n) * 0.25));
});

test('agents read only what changed since their last read, and edit with patches', async ({ page }) => {
  const errors = await openApp(page);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    const first = await agent('get_scene');
    const surface = first.setup.surfaces[0].name as string;
    const layer = first.setup.surfaces[0].layers[0].name as string;
    // Nothing changed: no changes, and the parts table isn't resent.
    const same = await agent('get_scene', { since: first.version });
    // The agent's own patch (a keyed list, without patch: true) is already known to it...
    const applied = await agent('apply_setup', { setup: { surfaces: { [surface]: { layers: { [layer]: { opacity: 0.4 } } } } } });
    const afterOwn = await agent('get_scene', { since: same.version });
    // ...while the user's edit in the editor shows up, with its value.
    api.store.getState().mutate((d: any) => {
      d.scene.color = '#112233';
      d.surfaces[0].layers[0].visible = false;
    });
    const afterUser = await agent('get_scene', { since: afterOwn.version });
    // An outdated version gets the whole project.
    const stale = await agent('get_scene', { since: first.version });
    return { firstHasSetup: !!first.setup, same, applied, afterOwn, afterUser, stale, layerNow: api.doc().surfaces[0].layers[0].opacity, surface, layer };
  });
  expect(r.firstHasSetup).toBe(true);
  expect(r.same.changes).toBeNull();
  expect(r.same.model).toBe('unchanged');
  expect(r.same.setup).toBeUndefined();
  expect(r.applied.applied, JSON.stringify(r.applied)).toBe(true);
  expect(r.layerNow).toBe(0.4);
  expect(r.afterOwn.changes).toBeNull();
  expect(r.afterUser.changes).toEqual({ scene: { color: '#112233' }, surfaces: { [r.surface]: { layers: { [r.layer]: { visible: false } } } } });
  expect(r.stale.setup).toBeTruthy();
  expect(r.stale.since_unknown).toContain('not your latest read');
  expect(errors).toEqual([]);
});

test('inspect tells an agent where things are and what is wrong, as text', async ({ page }) => {
  const errors = await openApp(page);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    await agent('apply_setup', {
      setup: {
        surfaces: {
          'Main display': {
            layers: {
              'App UI': null,
              Headline: { kind: 'label', params: { text: 'A rather long headline that does not fit at all', y: 20, size: 14 } },
              'Fine print': { kind: 'label', params: { text: 'fine print', y: 85, size: 1.5 } },
              Ghost: { kind: 'label', params: { text: 'Grey on grey', y: 40, size: 8, color: '#2a2a2a' } },
              Panel: { kind: 'shape', params: { shape: 'rect', x: 50, y: 60, w: 60, h: 10, fill: '#1a1a1a' } },
              Hidden: { kind: 'label', params: { text: 'Behind the bar', y: 95, size: 4 } },
              Bar: { kind: 'shape', params: { shape: 'rect', x: 50, y: 95, w: 100, h: 12, fill: '#333333' } },
              'Slide in': { kind: 'label', params: { text: 'Hi', x: 50, y: 60, size: 6 }, motion: [{ type: 'slide-in', direction: 'right', duration: 1 }] },
            },
          },
        },
      },
    });
    const one = (await agent('inspect', { time: 2, surfaces: ['Main display'] })).message as string;
    const motion = (await agent('inspect', { times: [0, 0.3, 2], surfaces: ['Main display'] })).message as string;
    let unknown = '';
    await agent('inspect', { surfaces: ['Nope'] }).catch((e: Error) => (unknown = e.message));
    return { one, motion, unknown };
  });
  const { one, motion } = r;
  // Placement in the frame and on the Surface.
  expect(one).toMatch(/object "Handheld": x \d+–\d+% y \d+–\d+% \(\d+%\)/);
  expect(one).toMatch(/surface "Main display": x \d+–\d+% y \d+–\d+% · \d+° · \d+ px/);
  expect(one).toMatch(/"Panel" shape: x 20–80% y 5\d–6\d%/);
  // Problems an agent would otherwise have to spot in screenshots.
  const problems = one.slice(one.indexOf('Problems:'));
  expect(problems).toMatch(/"Headline".*reaches the left and right edge/);
  expect(problems).toMatch(/"Fine print".*only ~\d px tall/);
  expect(problems).toMatch(/"Ghost".*low contrast/);
  expect(problems).toMatch(/"Hidden" on "Main display" is hidden under the layers above it/);
  expect(problems).not.toMatch(/"Panel"|"Bar"|"Slide in"/);
  // Motion as a log: the label slides in from the left, later moments list only changes.
  const at = (t: string) => motion.slice(motion.indexOf(`t = ${t}`));
  const x0 = (s: string) => Number(/"Slide in" label "Hi": (?:[^\n]*?)x (-?\d+)/.exec(s)?.[1]);
  expect(at('0.3 s')).toContain('(changes only)');
  expect(x0(at('0.3 s'))).toBeLessThan(x0(at('2 s')));
  expect(at('2 s')).not.toContain('object "Handheld"');
  expect(r.unknown).toContain('No surface named "Nope"');
  // Far smaller than an image, and every number is exact.
  expect(one.length).toBeLessThan(3000);
  expect(errors).toEqual([]);
});

test('edits explain mistakes and check themselves; screens render flat', async ({ page }) => {
  const errors = await openApp(page);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    const L = (layers: unknown) => ({ setup: { surfaces: { 'Main display': { layers } } } });
    const typo = await agent('apply_setup', L({ 'App UX': { opacity: 0.5 } }));
    const surfaceTypo = await agent('apply_setup', { setup: { surfaces: { 'Main Displa': { layers: {} } } } });
    const adjusted = await agent('apply_setup', L({ Title: { kind: 'label', params: { text: 'Hi', fontSize: 12, color: 'red', size: 900 }, tracks: {} } }));
    const color = api.doc().surfaces[0].layers.find((l: any) => l.name === 'Title').params.color;
    // An array in a patch merges by name: the other Surfaces stay.
    const merged = await agent('apply_setup', { patch: true, setup: { surfaces: [{ name: 'Main display', layers: [{ name: 'Extra', kind: 'label', params: { text: 'x' } }] }] } });
    const surfaces = api.doc().surfaces.length;
    const tooLong = await agent('apply_setup', L({ Headline: { kind: 'label', params: { text: 'Welcome to the all-new experience', y: 30, size: 14 } } }));
    const flat = await agent('render_frame', { surface: 'Main display', width: 256 });
    const ref = await agent('get_reference', { topics: ['label'] });
    return { typo, surfaceTypo, adjusted, color, merged, surfaces, tooLong, flat: { message: flat.message, bytes: flat.image.length, mime: flat.mime }, ref };
  });
  expect(r.typo.applied).toBe(false);
  expect(r.typo.errors[0]).toContain('No layer named "App UX" on "Main display" (did you mean "App UI"?)');
  expect(r.surfaceTypo.errors[0]).toContain('(did you mean "Main display"?)');
  const adj = r.adjusted.adjusted.join('\n');
  expect(adj).toContain('unknown parameter "fontSize" for label was skipped (did you mean "size"?)');
  expect(adj).toContain('"size" 900 is above the maximum 200; 200 used');
  expect(adj).toContain('unknown field "tracks" ignored (did you mean "keyframes"?)');
  expect(r.color).toBe('#ff0000');
  expect(r.merged.adjusted[0]).toContain('merged by name');
  expect(r.surfaces).toBe(3);
  expect(r.tooLong.check).toMatch(/"Headline".*reaches the left and right edge/);
  expect(r.adjusted.check).toMatch(/no problems found|Title/);
  expect(r.flat.message).toMatch(/"Main display" at [\d.]+ s, flat, \d+×256|"Main display" at [\d.]+ s, flat, 256×\d+/);
  expect(r.flat.bytes).toBeGreaterThan(1000);
  expect(r.ref).toContain('`text`');
  expect(r.ref).toContain('More with topics');
  expect(errors).toEqual([]);
});

test('agent shortcuts: new Surfaces with layers, one-off cameras, roll, atomic batches, placed imports', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47627);
  const json = (r: any) => JSON.parse(r.content[0].text);
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const doc = () => page.evaluate(() => (window as any).__facecast.doc());

    const scene = json(await mcp.tool('get_scene'));
    const mesh = 'Front';
    const first = scene.setup.surfaces[0].name;

    // A new Surface keeps the layers sent with it (keyed by name, in a patch).
    const made = json(await mcp.tool('apply_setup', { setup: { surfaces: { Badge: { target: { mesh }, layers: { Mark: { kind: 'text', params: { text: 'Hi' } } } } } } }));
    expect(made.summary).toContain('New Surface "Badge" with 1 layer');

    // get_scene narrowed to one Surface, layers by name only.
    const narrow = json(await mcp.tool('get_scene', { surfaces: ['Badge'], layers: false, parts: false }));
    expect(narrow.setup.surfaces).toEqual([expect.objectContaining({ name: 'Badge', layers: ['Mark (text)'] })]);
    expect(narrow.setup.other_surfaces).toContain(first);

    // Looking from a one-off camera changes no camera keys; framing returns the pose it used.
    const keysBefore = (await doc()).cameraKeys.length;
    const framed = await mcp.tool('render_frame', { camera: { frame: ['Badge'], from: [0, 0, 1] }, width: 320, height: 180 });
    expect(framed.content[0].type).toBe('image');
    const pose = JSON.parse(/camera (\{.*\})/.exec(framed.content[1].text)![1]);
    expect(pose.position).toHaveLength(3);
    const looked = (await mcp.tool('inspect', { camera: pose })).content[0].text;
    expect(looked).toMatch(/^Camera \{/);
    expect((await doc()).cameraKeys.length).toBe(keysBefore);

    // Roll: a shot turned 90° clockwise puts what is above the target on the right of the picture.
    await mcp.tool('apply_setup', { setup: { camera: { shots: { Rolled: { position: [0, 0.5, 4], target: [0, 0.5, 0], fov: 30, roll: 90 } }, keys: [{ t: 0, shot: 'Rolled' }] } } });
    await mcp.tool('set_playhead', { time: 0.1 });
    await page.waitForFunction(() => (window as any).__facecast.engine.camera.userData.roll === 90);
    const above = await page.evaluate(() => {
      const { engine } = (window as any).__facecast;
      const p = engine.camera.position.clone().set(0, 1.5, 0).project(engine.camera);
      return [p.x, p.y];
    });
    expect(above[0]).toBeGreaterThan(0.2);
    expect(Math.abs(above[1])).toBeLessThan(0.1);

    // Atomic batch: a failing step undoes the steps before it.
    const color = (await doc()).scene.color;
    const failed = await mcp.tool('batch', { atomic: true, steps: [{ tool: 'apply_setup', arguments: { setup: { scene: { color: '#ff0000' } } } }, { tool: 'apply_setup', arguments: { setup: { surfaces: { Nope: { visible: false } } } } }] });
    expect(failed.isError).toBe(true);
    expect(failed.content.map((c: any) => c.text).join('\n')).toContain('Rolled back');
    expect((await doc()).scene.color).toBe(color);
    // …and a successful one is a single undo step.
    const ok = await mcp.tool('batch', { atomic: true, steps: [{ tool: 'apply_setup', arguments: { setup: { scene: { color: '#00ff00' } } } }, { tool: 'apply_setup', arguments: { setup: { timeline: { duration: 9 } } } }] });
    expect(ok.isError).toBeFalsy();
    expect((await doc()).timeline.duration).toBe(9);
    await mcp.tool('undo');
    const undone = await doc();
    expect([undone.scene.color, undone.timeline.duration]).toEqual([color, scene.setup.timeline?.duration ?? 6]);

    // Media onto a named Surface and layer; a 3D file placed and named in the same call.
    const svg = fileURLToPath(new URL('../public/favicon.svg', import.meta.url));
    const media = json(await mcp.tool('import_file', { path: svg, surface: 'Badge', layer: 'Logo' }));
    expect(media.layer).toBe('Logo');
    expect((await doc()).surfaces.find((s: any) => s.name === 'Badge').layers.map((l: any) => l.name)).toEqual(['Mark', 'Logo']);
    const glb = fileURLToPath(new URL('../public/samples/handheld-draco.glb', import.meta.url));
    const placed = json(await mcp.tool('import_file', { path: glb, object: 'Twin', position: [3, 0, -1], scale: 0.5 }));
    expect(placed.object).toBe('Twin');
    const twin = (await doc()).objects.find((o: any) => o.name === 'Twin');
    expect([twin.position, twin.scale]).toEqual([[3, 0, -1], 0.5]);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('the Guide: the user describes the film and adds files, the agent reads it, asks in the editor and gets the answer', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47628);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const objects = (await page.evaluate(() => (window as any).__facecast.doc())).objects.length;

    // The user fills in the Guide.
    await page.getByTestId('guide-open').click();
    const guide = page.getByTestId('guide-dialog');
    await expect(guide.getByTestId('guide-gaps')).toContainText('Describe what to make');
    await guide.getByTestId('guide-story').fill('A 20 second teaser for our handheld: it spins in, the screen lights up with the logo, then the tagline. For a trade fair loop.');
    await guide.getByTestId('guide-duration').fill('20');
    await guide.getByTestId('guide-format-16:9').click();
    await guide.getByTestId('guide-file').setInputFiles([
      fileURLToPath(new URL('../public/samples/handheld-draco.glb', import.meta.url)),
      fileURLToPath(new URL('../docs/hero.png', import.meta.url)),
    ]);
    await expect(guide.getByTestId('guide-file-row')).toHaveCount(2);
    await guide.getByTestId('guide-file-note').first().fill('The handheld, a second unit for the end shot');
    await guide.getByTestId('guide-file-note').first().press('Enter');
    await expect(guide.getByTestId('guide-gaps')).toContainText('Say what "hero.png" is');
    await page.screenshot({ path: 'test-results/guide.png' });

    // The agent reads it: the story, the files, what is missing; the images on one sheet.
    const read = text(await mcp.tool('brief'));
    expect(read).toContain('Story: A 20 second teaser');
    expect(read).toContain('Length: 20 s · Formats: 16:9');
    expect(read).toMatch(/model "handheld-draco\.glb", not in the scene .*: The handheld, a second unit/);
    expect(read).toContain('Missing: Say what "hero.png" is');
    const sheet = await mcp.tool('brief', { images: true });
    expect(sheet.content[0].type).toBe('image');

    // It asks, and waits while the user answers in the editor.
    const asking = mcp.tool('brief', { ask: [{ question: 'What is hero.png for?', why: 'So the screen matches it', options: ['The look of the screen', 'Only the mood'] }], wait: 30 });
    await expect(page.getByTestId('guide-questions')).toContainText('What is hero.png for?');
    await expect(page.getByTestId('guide-open')).toContainText('1');
    await page.screenshot({ path: 'test-results/guide-ask.png' });
    await page.getByTestId('guide-questions').getByRole('button', { name: 'The look of the screen' }).click();
    const answered = text(await asking);
    expect(answered).toContain('What is hero.png for? → "The look of the screen"');
    expect(answered).toContain('all answered');
    await expect(page.getByTestId('guide-questions')).toHaveCount(0);

    // It puts the Guide's model into the scene, placed and named.
    const id = /- (\S+) model "handheld-draco\.glb"/.exec(read)![1];
    const added = text(await mcp.tool('brief', { add: id, object: 'Second', position: [2, 0, 0] }));
    expect(added).toContain('"Second" is in the scene');
    const doc = await page.evaluate(() => (window as any).__facecast.doc());
    expect(doc.objects.length).toBe(objects + 1);
    expect(doc.objects.find((o: any) => o.name === 'Second').position).toEqual([2, 0, 0]);
    await expect(guide.getByTestId('guide-files')).toContainText('in the scene as "Second"');
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('quick agent helpers: canvas aspect after uv changes, frame compare, stills, versioned saves, ground objects', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47629);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    // Connecting an agent pauses playback.
    expect(await page.evaluate(() => (window as any).__facecast.playhead.getState().playing)).toBe(false);
    const scene = JSON.parse(text(await mcp.tool('get_scene', { parts: false })));
    const screen = scene.setup.surfaces[0].name;

    // A uv rotation turns the canvas: apply_setup says so.
    const turned = JSON.parse(text(await mcp.tool('apply_setup', { setup: { surfaces: { [screen]: { uv: { rotation: 90 } } } } })));
    expect(turned.summary.join('\n')).toMatch(new RegExp(`"${screen}" canvas aspect [\\d.]+ → [\\d.]+`));

    // The same moment twice is the same frame; a loop check is one call.
    expect(text(await mcp.tool('render_frame', { compare: [1, 1] }))).toContain(': the same');

    // Stills into a folder, and saves that never overwrite.
    const dir = mkdtempSync(join(tmpdir(), 'facecast-stills-'));
    const stills = text(await mcp.tool('export_stills', { dir, times: [0.5, 2], width: 320, height: 180 }));
    expect(stills).toContain('Wrote 2 files');
    expect(readdirSync(dir).sort()).toEqual(['t_0.50s.png', 't_2.00s.png']);
    expect(readFileSync(join(dir, 't_2.00s.png')).subarray(1, 4).toString()).toBe('PNG');
    const file = join(dir, 'Teaser.facecast');
    await mcp.tool('save_project', { path: file });
    expect(text(await mcp.tool('save_project', { path: file, new_version: true }))).toContain('Teaser_v2.facecast');
    expect(text(await mcp.tool('save_project', { path: file, new_version: true }))).toContain('Teaser_v3.facecast');

    // An object pushed under the floor is a problem, unless it is marked as ground.
    const name = scene.setup.objects[0].name;
    await mcp.tool('set_object', { object: name, position: [0, -0.3, 0] });
    expect(text(await mcp.tool('inspect'))).toContain('below the floor');
    await mcp.tool('apply_setup', { setup: { objects: { [name]: { ground: true } } } });
    expect(text(await mcp.tool('inspect'))).not.toContain('sinks');
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('screen surfaces and material overrides: captions over the frame in exact colours, per frame shape, following objects; recoloured parts', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47630);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const scene = JSON.parse(text(await mcp.tool('get_scene', { parts: false })));
    const object = scene.setup.objects[0].name;
    expect(text(await mcp.tool('get_setup_reference', { topics: ['screen'] }))).toContain('### Screen Surfaces');

    const applied = JSON.parse(
      text(
        await mcp.tool('apply_setup', {
          setup: {
            scene: { bloom: { enabled: true, strength: 2, threshold: 0 } },
            surfaces: {
              HUD: {
                target: 'screen',
                layers: [
                  { name: 'Patch', kind: 'shape', params: { shape: 'rect', x: 8, y: 12, w: 12, h: 12, fill: '#d4145a' } },
                  { name: 'Wide caption', kind: 'label', params: { text: 'Measured in seconds', y: 88 }, sizePx: 48, aspects: ['landscape'] },
                  { name: 'Tall caption', kind: 'label', params: { text: 'Seconds', y: 80 }, sizePx: 64, aspects: ['portrait'] },
                  { name: 'Tag', kind: 'label', params: { text: 'Here' }, follow: object, followOffset: [0, -10] },
                ],
              },
            },
          },
        }),
      ),
    );
    expect(applied.applied).toBe(true);
    expect(text(await mcp.tool('get_scene', { surfaces: ['HUD'] }))).toContain('"target":"screen"');

    // The patch is exactly its colour, though the scene tone-maps and blooms.
    const dir = mkdtempSync(join(tmpdir(), 'facecast-hud-'));
    await mcp.tool('export_stills', { dir, times: [1], width: 640, height: 360 });
    const png = readFileSync(join(dir, readdirSync(dir)[0])).toString('base64');
    const px = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(Math.round(0.08 * img.width), Math.round(0.12 * img.height), 1, 1).data.slice(0, 3)];
    }, png);
    const want = [0xd4, 0x14, 0x5a];
    expect(px.every((v, i) => Math.abs(v - want[i]) <= 2), `pixel ${px}`).toBe(true);

    // One caption per frame shape; the tag sits above the object.
    const wide = text(await mcp.tool('inspect', { aspect: 16 / 9 }));
    expect(wide).toContain('screen surface "HUD"');
    expect(wide).toContain('Wide caption');
    expect(wide).not.toContain('Tall caption');
    const tall = text(await mcp.tool('inspect', { aspect: 9 / 16 }));
    expect(tall).toContain('Tall caption');
    expect(tall).not.toContain('Wide caption');

    // The tag follows the object: centred on it, 10% of the frame above its centre.
    const range = (line: string, axis: 'x' | 'y') => {
      const m = new RegExp(`${axis} (\\d+)–(\\d+)%`).exec(line)!;
      return (Number(m[1]) + Number(m[2])) / 2;
    };
    const objLine = wide.split('\n').find((l: string) => l.startsWith(`object "${object}"`))!;
    const tagLine = wide.split('\n').find((l: string) => l.includes('"Tag" label'))!;
    expect(Math.abs(range(tagLine, 'x') - range(objLine, 'x'))).toBeLessThan(3);
    expect(Math.abs(range(tagLine, 'y') - (range(objLine, 'y') - 10))).toBeLessThan(3);
    expect(tagLine).toContain('over the picture');

    // Parts of the model take another colour; a name that matches nothing is reported.
    const colour = () =>
      page.evaluate(() => {
        const m = (window as any).__facecast.engine.main.meshes.find((x: any) => x.name === 'Body');
        return [`#${m.material.color.getHexString('srgb')}`, m.material.roughness];
      });
    const original = await colour();
    const wrong = text(await mcp.tool('apply_setup', { setup: { materials: { Tint: { fromFile: true, parts: ['Bodyy'], color: '#fff' } } } }));
    expect(wrong).toContain('Bodyy');
    expect(await colour()).toEqual(original);
    const fileMetal = await page.evaluate(() => (window as any).__facecast.engine.main.meshes.find((x: any) => x.name === 'Body').material.metalness);
    await mcp.tool('apply_setup', { setup: { materials: { Tint: { fromFile: true, parts: ['Body'], color: '#1e3a8a', roughness: 0.2 } } } });
    expect(await colour()).toEqual(['#1e3a8a', 0.2]);
    // Only the values given change: the rest stays as in the file.
    expect(await page.evaluate(() => (window as any).__facecast.engine.main.meshes.find((x: any) => x.name === 'Body').material.metalness)).toBe(fileMetal);
    await mcp.tool('apply_setup', { setup: { materials: { Tint: null } } });
    expect(await colour()).toEqual(original);
    // Old projects' look changes on objects become such materials when loaded.
    await page.evaluate(() => {
      const f = (window as any).__facecast;
      const d = structuredClone(f.doc());
      d.objects[0].materials = { Body: { color: '#00ff00', emissive: '#ff0000' } };
      f.store.getState().load(d);
    });
    await page.waitForFunction(() => (window as any).__facecast.doc().materials.some((m: any) => m.fromFile && m.name === 'Body'));
    expect(await page.evaluate(() => (window as any).__facecast.doc().objects[0].materials)).toBeUndefined();
    await expect.poll(colour).toEqual(['#00ff00', original[1]]);
    expect(await page.evaluate(() => `#${(window as any).__facecast.engine.main.meshes.find((x: any) => x.name === 'Body').material.emissive.getHexString('srgb')}`)).toBe('#ff0000');

    // Removing the object keeps the captions.
    await page.evaluate(() => (window as any).__facecast.actions.removeObject((window as any).__facecast.doc().objects[0].id));
    expect(await page.evaluate(() => (window as any).__facecast.doc().surfaces.some((s: any) => s.name === 'HUD' && s.screen))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('covered canvas: inspect says which part of a canvas lies under another part, and fit "visible" crops the canvas to the rest', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const f = (window as any).__facecast;
    const msg = async (surfaces: string[]) => (await f.agent('inspect', { surfaces })).result.message as string;
    const before = await msg(['Main display']);
    f.actions.addSampleObject('dock');
    await new Promise((res) => setTimeout(res, 500));
    const dock = f.doc().objects[1].id;
    const place = async (position: number[], scale: number) => {
      f.store.getState().mutate((d: any) => Object.assign(d.objects.find((o: any) => o.id === dock), { position, scale, rotation: [90, 0, 0] }));
      await new Promise((res) => setTimeout(res, 300));
    };
    // Across the middle of the display: no crop helps.
    await place([0, 1.25, 0.12], 0.35);
    const middle = await msg(['Main display']);
    const noCrop = (await f.agent('apply_setup', { setup: { surfaces: { 'Main display': { uv: { fit: 'visible' } } } } })).result;
    // Along the top edge, like a bezel: fit crops the canvas to the rest.
    await place([0, 1.62, 0.12], 0.6);
    const edge = await msg(['Main display']);
    const fit = (await f.agent('apply_setup', { setup: { surfaces: { 'Main display': { uv: { fit: 'visible' } } } } })).result;
    const after = await msg(['Main display']);
    const win = f.doc().surfaces.find((s: any) => s.name === 'Main display').uv.window;
    return { before, middle, noCrop, edge, fit, after, win };
  });
  expect(r.before).not.toContain('under');
  expect(r.middle).toMatch(/Main display" on "Handheld".* · \d+% under "Dock \/ Base"; covered canvas x \d+–\d+% y \d+–\d+%/);
  expect(r.middle).toContain('Keep content clear of it');
  expect(r.noCrop.adjusted.join('\n')).toContain('no crop helps');
  expect(r.edge).toMatch(/under "Dock \/ Base"; canvas visible x 0–100% y \d+–100%/);
  expect(r.edge).toContain('"fit": "visible"');
  expect(r.fit.summary.join('\n')).toMatch(/canvas fitted to its visible region x 0–100% y [\d.]+–100%/);
  expect(r.fit.summary.join('\n')).toMatch(/canvas aspect 0\.6\d+ → 0\.\d+/);
  expect(r.win[1]).toBeGreaterThan(15);
  expect(r.after).not.toContain('under');
  expect(errors).toEqual([]);
});

test('layers across projects: read another project, copy a surface with its media, transform many layers', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47631);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const dir = mkdtempSync(join(tmpdir(), 'facecast-copy-'));
    const source = join(dir, 'Movie1.facecast');

    // The source: three rows and a picture on the display, saved to a file.
    const rows = Object.fromEntries([1, 2, 3].map((i) => [`Row ${i} [quick]`, { kind: 'label', params: { text: `Row ${i}`, x: 50, y: 20 * i }, span: { start: i - 1, end: i + 1 } }]));
    await mcp.tool('apply_setup', { setup: { surfaces: { 'Main display': { layers: { ...rows, Title: { kind: 'label', params: { text: 'Title', y: 90 } } } } } } });
    const picture = fileURLToPath(new URL('../docs/hero.png', import.meta.url));
    await mcp.tool('import_file', { path: picture, surface: 'Main display', layer: 'Logo' });
    await mcp.tool('save_project', { path: source });

    // Here: the layers and the picture are gone.
    await page.evaluate(() =>
      (window as any).__facecast.store.getState().mutate((d: any) => {
        d.surfaces[0].layers = [];
        d.assets = d.assets.filter((a: any) => a.name !== 'hero.png');
      }),
    );

    const read = JSON.parse(text(await mcp.tool('read_project', { path: source, surfaces: ['Main display'], layers: false })));
    expect(read.file).toBe('Movie1.facecast');
    expect(read.assets.join()).toContain('hero.png');
    expect(read.setup.surfaces[0].layers).toContain('Row 2 [quick] (label)');
    expect(read.setup.other_surfaces).toContain('Home button');
    expect(await page.evaluate(() => (window as any).__facecast.doc().surfaces[0].layers.length)).toBe(0);

    // The quick rows of the first 2 s, 5 s later; then the picture.
    const copied = JSON.parse(text(await mcp.tool('copy_surface', { path: source, surface: 'Main display', layers: '*[quick]', clip: [0, 2], time_offset: 5 })));
    expect(copied).toMatchObject({ copied: 2, into: 'Main display', time: '5–7 s' });
    const logo = JSON.parse(text(await mcp.tool('copy_surface', { path: source, surface: 'Main display', layers: 'Logo' })));
    expect(logo.assets_added).toEqual(['hero.png']);

    // Squeeze the rows into the top half.
    const moved = JSON.parse(text(await mcp.tool('transform_layers', { surface: 'Main display', layers: '/^row/', scale: [1, 0.5], origin: [50, 0] })));
    expect(moved).toMatchObject({ changed: 2, of: 3 });
    const state = await page.evaluate(() => {
      const f = (window as any).__facecast;
      const s = f.doc().surfaces[0];
      const asset = f.doc().assets.find((a: any) => a.name === 'hero.png');
      return { layers: s.layers.map((l: any) => [l.name, l.params.y ?? null, l.span?.start ?? null, l.span?.end ?? null]), logoAsset: s.layers.find((l: any) => l.name === 'Logo')?.assetId === asset?.id };
    });
    expect(state.layers).toEqual([
      ['Row 1 [quick]', 10, 5, 7],
      ['Row 2 [quick]', 20, 6, 7],
      ['Logo', null, null, null],
    ]);
    expect(state.logoAsset).toBe(true);
    // One undo takes the transform back.
    await mcp.tool('undo');
    expect(await page.evaluate(() => (window as any).__facecast.doc().surfaces[0].layers[0].params.y)).toBe(20);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('groups and exploded views: objects grouped in place, moved as one, exploded along an axis', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47632);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    await page.evaluate(() => (window as any).__facecast.actions.addSampleObject('dock'));
    await page.waitForFunction(() => (window as any).__facecast.engine.objects.size === 2 && [...(window as any).__facecast.engine.objects.values()].every((e: any) => e.model));
    const names: string[] = await page.evaluate(() => (window as any).__facecast.doc().objects.map((o: any) => o.name));
    const world = () =>
      page.evaluate(async () => {
        const f = (window as any).__facecast;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return Object.fromEntries(
          f.doc().objects.map((o: any) => {
            const root = f.engine.objects.get(o.id).root;
            root.updateWorldMatrix(true, false);
            const p = root.getWorldPosition(root.position.clone());
            return [o.name, [p.x, p.y, p.z].map((v: number) => Math.round(v * 1000) / 1000)];
          }),
        );
      });
    await mcp.tool('set_playhead', { time: 0 });
    const before = await world();

    const grouped = JSON.parse(text(await mcp.tool('apply_setup', { setup: { objects: { Kit: { group: names } } } })));
    expect(grouped.summary).toContain('New group "Kit"');
    await page.waitForFunction(() => (window as any).__facecast.engine.objects.size === 3);
    const after = await world();
    for (const n of names) expect(after[n]).toEqual(before[n]);
    expect(text(await mcp.tool('inspect'))).toMatch(new RegExp(`group "Kit" of "${names[0]}", "${names[1]}"`));

    // The group moves everything.
    await mcp.tool('apply_setup', { setup: { objects: { Kit: { position: [after.Kit[0] + 1, 0, after.Kit[2]] } } } });
    const moved = await world();
    for (const n of names) expect(moved[n][0]).toBeCloseTo(before[n][0] + 1, 3);

    // Exploded upwards, one after the other: at the end both are higher, the top one most.
    const ex = JSON.parse(text(await mcp.tool('animate_explode', { group: 'Kit', axis: 'up', distance: 0.4, start: 0, duration: 1, stagger: 0.5, overshoot: true })));
    expect(ex.ease).toBe('backOut');
    expect(ex.exploded).toHaveLength(2);
    await mcp.tool('set_playhead', { time: 1.5 });
    const open = await world();
    const lift = names.map((n) => open[n][1] - moved[n][1]).sort();
    expect(lift[0]).toBeCloseTo(0.4, 2);
    expect(lift[1]).toBeCloseTo(0.8, 2);

    // Saved and opened again, the group is still there.
    const reopened = await page.evaluate(async () => {
      const f = (window as any).__facecast;
      await f.loadBytes(await f.saveBytes());
      const d = f.doc();
      const kit = d.objects.find((o: any) => o.name === 'Kit');
      return { kind: kit?.source.kind, members: d.objects.filter((o: any) => o.parent === kit?.id).length };
    });
    expect(reopened).toEqual({ kind: 'group', members: 2 });
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('stage keyframes: exposure fades the picture to black, the background colour changes over time', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47633);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const applied = JSON.parse(
      text(
        await mcp.tool('apply_setup', {
          setup: {
            scene: {
              background: 'solid',
              toneMapping: 'none',
              keyframes: {
                color: [{ t: 0, v: '#000000', ease: 'linear' }, { t: 1, v: '#ff0000' }],
                exposure: [{ t: 1, v: 1, ease: 'linear' }, { t: 2, v: 0 }],
              },
            },
          },
        }),
      ),
    );
    expect(applied.summary).toContain('Stage: animated (color, exposure)');
    const dir = mkdtempSync(join(tmpdir(), 'facecast-stage-'));
    await mcp.tool('export_stills', { dir, times: [0, 1, 2], width: 320, height: 180 });
    const files = readdirSync(dir).sort();
    // Corner (background) and centre (the model) of each still.
    const samples = await page.evaluate(async (pngs) => {
      const out: number[][][] = [];
      for (const b64 of pngs) {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const at = (x: number, y: number) => [...ctx.getImageData(Math.round(x * img.width), Math.round(y * img.height), 1, 1).data.slice(0, 3)];
        out.push([at(0.02, 0.02), at(0.5, 0.5)]);
      }
      return out;
    }, files.map((f) => readFileSync(join(dir, f)).toString('base64')));
    const [t0, t1, t2] = samples;
    expect(t0[0][0]).toBeLessThan(20);
    expect(t1[0][0]).toBeGreaterThan(200);
    expect(t1[0][1]).toBeLessThan(30);
    // Exposure 0: the lit model goes black.
    expect(Math.max(...t1[1])).toBeGreaterThan(40);
    expect(Math.max(...t2[1])).toBeLessThan(15);
    // The Stage panel shows the keyed value at the playhead.
    await mcp.tool('set_playhead', { time: 1.5 });
    expect(await page.evaluate(() => (window as any).__facecast.doc().scene.tracks.exposure.length)).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('floors: an infinite floor in its own colour, a seamless cyclorama, and a contact shadow', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47634);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    // Stills of the current setup: [top-left corner, bottom centre, mean brightness].
    const still = async (scene: object) => {
      const applied = JSON.parse(text(await mcp.tool('apply_setup', { setup: { scene: { background: 'solid', color: '#ffffff', toneMapping: 'none', ...scene } } })));
      expect(applied.adjusted ?? []).toEqual([]);
      const dir = mkdtempSync(join(tmpdir(), 'facecast-floor-'));
      await mcp.tool('export_stills', { dir, times: [0], width: 320, height: 180 });
      const png = readFileSync(join(dir, readdirSync(dir)[0])).toString('base64');
      return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height).data;
        const at = (x: number, y: number) => [...ctx.getImageData(Math.round(x * (img.width - 1)), Math.round(y * (img.height - 1)), 1, 1).data.slice(0, 3)];
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
        return { corner: at(0.02, 0.02), bottom: at(0.5, 0.98), mean: sum / (d.length / 4) / 3 };
      }, png);
    };
    const plain = await still({ floor: { type: 'shadow', shadow: 0 } });
    expect(plain.bottom[2]).toBeGreaterThan(240);
    expect(plain.bottom[0]).toBeGreaterThan(240);
    // An infinite blue floor: blue in front of the camera, white background above the horizon.
    const blue = await still({ floor: { type: 'infinite', color: '#2050c0', shadow: 0 } });
    expect(blue.corner[0]).toBeGreaterThan(240);
    expect(blue.bottom[2]).toBeGreaterThan(blue.bottom[0] + 80);
    // Matching the background: the floor disappears into it (no seam), only the model remains.
    const cyc = await still({ background: 'solid', color: '#d8c8a0', floor: { type: 'cyclorama', color: null, shadow: 0 } });
    expect(Math.abs(cyc.bottom[0] - 0xd8)).toBeLessThan(4);
    expect(Math.abs(cyc.corner[2] - 0xa0)).toBeLessThan(4);
    // A contact shadow darkens the picture (only where the model touches the floor).
    const noContact = await still({ floor: { type: 'shadow', contact: 0 } });
    const contact = await still({ floor: { contact: 1 } });
    expect(contact.mean).toBeLessThan(noContact.mean - 0.3);
    expect(await page.evaluate(() => (window as any).__facecast.doc().scene.floor)).toEqual({ type: 'shadow', shadow: 0, contact: 1 });
    // A bad type is reported, not applied.
    const bad = JSON.parse(text(await mcp.tool('apply_setup', { setup: { scene: { floor: { type: 'carpet' } } } })));
    expect(bad.adjusted.join(' ')).toContain('scene.floor.type');
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('inspect reports the horizon band, the cyclorama edge and ground-object edges', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const look = (setup: object) =>
    page.evaluate(async (setup) => {
      const api = (window as any).__facecast;
      const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
      await agent('apply_setup', { setup });
      return (await agent('inspect', { time: 0 })).message as string;
    }, setup);
  // A grey floor fading into a white-to-blue gradient: a band where they meet.
  const band = await look({ scene: { background: 'gradient', color: '#ffffff', color2: '#3060c0', floor: { type: 'infinite', color: '#808080' } } });
  expect(band).toMatch(/background: .*infinite floor from \d+% down/);
  expect(band).toMatch(/horizon band/);
  // The default floor colour on a solid background is seamless: no warning.
  const seamless = await look({ scene: { background: 'solid', color: '#e0e0e0', floor: { type: 'infinite', color: null } } });
  expect(seamless).toMatch(/background: /);
  expect(seamless).not.toMatch(/horizon band|cyclorama edge/);
  // A model marked as ground (a plate) whose edges are in frame.
  const plate = await look({ scene: { floor: { type: 'shadow' } }, objects: [{ name: 'Handheld', ground: true }] });
  expect(plate).toMatch(/edge of ground object "Handheld" shows in frame \(x \d+–\d+% y \d+–\d+%\)/);
  const none = await look({ objects: [{ name: 'Handheld', ground: false }] });
  expect(none).not.toMatch(/background: /);
  // Seen from far away, the cyclorama ends inside the frame.
  const cyc = await look({ scene: { floor: { type: 'cyclorama' } }, camera: { shots: [{ name: 'Wide', position: [0, 4, 40], target: [0, 3, 0], fov: 70 }], keys: [{ t: 0, shot: 'Wide' }] } });
  expect(cyc).toMatch(/cyclorama's edge is in frame/);
  expect(errors).toEqual([]);
});

test('render_frame zoom: a region at full detail, an object or Surface followed through a contact sheet', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (p: Record<string, unknown>) => (await api.agent('render_frame', { time: 1, format: 'png', ...p })).result;
    const pixels = async (res: any) => {
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return { w: img.width, h: img.height, at: (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)] };
    };
    // The top-left quarter at 320×180 is the same picture as the top-left of a 640×360 render.
    const full = await pixels(await agent({ width: 640, height: 360 }));
    const quarterRes = await agent({ width: 320, height: 180, zoom: [0, 0, 50, 50] });
    const quarter = await pixels(quarterRes);
    let diff = 0;
    let count = 0;
    for (let y = 5; y < 180; y += 12)
      for (let x = 5; x < 320; x += 12) {
        const a = full.at(x, y);
        const b = quarter.at(x, y);
        diff += Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
        count++;
      }
    const surface = api.doc().surfaces[0].name;
    const named = await agent({ width: 320, height: 180, zoom: surface });
    const sheet = await agent({ times: [0, 1, 2, 3], width: 160, height: 90, zoom: surface });
    const sheetPx = await pixels(sheet);
    let bad = '';
    await api.agent('render_frame', { zoom: 'Nope' }).catch((e: Error) => (bad = e.message));
    return { size: [quarter.w, quarter.h], diff: diff / count / 3, quarterMsg: quarterRes.message, namedMsg: named.message, sheetMsg: sheet.message, sheetSize: [sheetPx.w, sheetPx.h], surface, bad };
  });
  expect(r.size).toEqual([320, 180]);
  expect(r.diff).toBeLessThan(4);
  expect(r.quarterMsg).toContain('zoomed on the region: x 0–50% y 0–50% of the frame');
  expect(r.namedMsg).toMatch(new RegExp(`zoomed on "${r.surface}": x \\d+–\\d+% y \\d+–\\d+% of the frame`));
  expect(r.sheetMsg).toContain(`zoomed on "${r.surface}"`);
  expect(r.sheetSize).toEqual([320, 180]);
  expect(r.bad).toMatch(/zoom: no object or Surface named "Nope"/);
  expect(errors).toEqual([]);
});

test('exports over MCP: every clip as its own file, and a background job with progress, waiting and cancel', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47639);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const applied = JSON.parse(text(await mcp.tool('apply_setup', { setup: { scenes: [{ name: 'Intro', start: 0, end: 0.6 }, { name: 'Spin up', start: 0.6, end: 1.2 }] } })));
    expect(applied.adjusted ?? []).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'facecast-clips-'));
    const gif = { width: 96, height: 54, fps: 10 };

    // Every clip, each its own file next to the path.
    const all = await mcp.tool('export_video', { path: join(dir, 'teaser.gif'), clips: true, ...gif });
    expect(all.isError).toBeFalsy();
    expect(text(all)).toMatch(/Wrote 2 files/);
    expect(readdirSync(dir).sort()).toEqual(['teaser-Intro.gif', 'teaser-Spin_up.gif']);
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).subarray(0, 3).toString()).toBe('GIF');
    // One clip by name.
    const one = await mcp.tool('export_video', { path: join(dir, 'intro.gif'), clip: 'spin UP', ...gif });
    expect(text(one)).toContain('"Spin up" 0.60–1.20 s');
    const bad = await mcp.tool('export_video', { path: join(dir, 'x.gif'), clip: 'Outro', ...gif });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('No clip (scene) named "Outro". Clips: Intro, Spin up');

    // In the background: the call returns at once; edits wait, reading works; status reports progress.
    const long = { path: join(dir, 'long.gif'), width: 320, height: 180, fps: 30, start: 0, end: 4, background: true };
    const started = text(await mcp.tool('export_video', long));
    expect(started).toMatch(/Started export_video as job1 in the background/);
    const edit = await mcp.tool('apply_setup', { setup: { scene: { color: '#ff0000' } } });
    expect(edit.isError).toBe(true);
    expect(text(edit)).toMatch(/An export is running .*export_status/);
    expect((await mcp.tool('get_scene', { detail: 'summary' })).isError).toBeFalsy();
    await expect.poll(async () => text(await mcp.tool('export_status', {})), { timeout: 30_000 }).toMatch(/job1 \(export_video\): running, \d+ of 120 frames \(\d+%\)/);
    const finished = text(await mcp.tool('export_status', { job: 'job1', wait_seconds: 50 }));
    expect(finished).toMatch(/job1 \(export_video\): done after \d+ s\. Wrote .*long\.gif/);
    expect(readFileSync(join(dir, 'long.gif')).subarray(0, 3).toString()).toBe('GIF');
    // Edits work again, and a running job can be cancelled.
    expect((await mcp.tool('apply_setup', { setup: { scene: { color: '#202020' } } })).isError).toBeFalsy();
    text(await mcp.tool('export_video', { ...long, path: join(dir, 'stopped.gif'), end: 8 }));
    await expect.poll(async () => text(await mcp.tool('export_status', {})), { timeout: 30_000 }).toMatch(/job2 .*running, \d+ of/);
    expect(text(await mcp.tool('export_status', { cancel: true }))).toMatch(/job2 \(export_video\): cancelled/);
    expect(existsSync(join(dir, 'stopped.gif'))).toBe(false);
    expect((await mcp.tool('apply_setup', { setup: { scene: { color: '#303030' } } })).isError).toBeFalsy();
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('edit lists: a cut-down plays scenes in a new order at its own size, as a storyboard, a file and from the dialog', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    const applied = await agent('apply_setup', {
      setup: {
        scene: { background: 'solid', color: '#ffffff', toneMapping: 'none', floor: { type: 'shadow', shadow: 0 } },
        scenes: [{ name: 'Open', start: 0, end: 1 }, { name: 'Close', start: 2, end: 3 }],
        edits: [
          { name: 'Vertical', cuts: ['Close', { scene: 'Open', from: 0.5 }], size: [180, 320], reframe: 'fit' },
          { name: 'Vertical crop', cuts: ['Close', { scene: 'Open', from: 0.5 }], size: [180, 320] },
        ],
      },
    });
    // Share of the frame the model covers (non-white pixels).
    const covered = async (res: any) => {
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 700) n++;
      return { share: n / (d.length / 4), w: img.width, h: img.height };
    };
    const board = await agent('render_frame', { edit: 'Vertical', format: 'png' });
    const fit = await covered(await agent('render_frame', { edit: 'Vertical', time: 0.5, format: 'png' }));
    const crop = await covered(await agent('render_frame', { edit: 'Vertical crop', time: 0.5, format: 'png' }));
    const video = await agent('export_media', { edit: 'Vertical', format: 'gif', fps: 10 });
    let bad = '';
    await api.agent('export_media', { edit: 'Nope', format: 'gif' }).catch((e: Error) => (bad = e.message));
    return { summary: applied.summary, board: board.message, boardSize: [board.width, board.height, board.cols], fit, crop, video: { w: video.width, h: video.height, frames: video.frames, message: video.message, gif: String.fromCharCode(...video.data.slice(0, 3)) }, bad };
  });
  expect(r.summary.join(' ')).toContain('Edit "Vertical": Close → Open (1.50 s, 180×320 fit)');
  // A storyboard: the middle of each cut, labelled with edit time and cut, at the edit's shape.
  expect(r.board).toMatch(/2 frames .*0\.50 s · Close \(timeline 2\.50 s\), 1\.25 s · Open \(timeline 0\.75 s\); edit "Vertical", fit/);
  expect(r.boardSize[0] / r.boardSize[1]).toBeCloseTo(180 / 320, 1);
  // "fit" keeps the 16:9 width in view: the model is smaller in the tall frame than with "crop".
  expect(r.fit.share).toBeGreaterThan(0.01);
  expect(r.fit.share).toBeLessThan(r.crop.share * 0.8);
  // The export: the edit's size, its cuts back to back (10 + 5 frames at 10 fps).
  expect(r.video).toMatchObject({ w: 180, h: 320, frames: 15, gif: 'GIF' });
  expect(r.video.message).toContain('"Vertical" 180×320 fit, 1.50 s: "Close" 2.00–3.00 s + "Open" 0.50–1.00 s');
  expect(r.bad).toContain('No edit list named "Nope". Edits: Vertical, Vertical crop');

  // The export dialog offers the edits, shows their cuts and renders them at their size.
  await page.getByTestId('export-open').click();
  await page.getByTestId('export-range').selectOption({ label: 'Edit: Vertical (1.5 s, 180×320)' });
  await expect(page.getByTestId('export-edit-cuts')).toHaveText('Close → Open · 180×320, fit');
  await expect(page.getByTestId('render-all-edits')).toHaveText('Render all 2 edits');
  const download = page.waitForEvent('download');
  await page.getByTestId('render-movie').click();
  expect((await download).suggestedFilename()).toMatch(/-vertical-180x320\.(mp4|webm)$/);
  expect(errors).toEqual([]);
});

test('captions: burned into the picture while a cue shows, exported as SRT / WebVTT, imported from a file', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    const applied = await agent('apply_setup', {
      setup: {
        scene: { background: 'solid', color: '#ffffff', toneMapping: 'none' },
        scenes: [{ name: 'A', start: 0, end: 2 }, { name: 'B', start: 2, end: 4 }],
        edits: [{ name: 'Swap', cuts: ['B', 'A'] }],
        captions: { cues: [{ start: 0.5, end: 1.8, text: 'Meet Aster One' }, { start: 2.2, end: 3.6, text: 'Built to last' }], burnIn: true },
      },
    });
    // Darkness of the band where captions sit (bottom centre).
    const band = async (time: number) => {
      const res = await agent('render_frame', { time, width: 320, height: 180, format: 'png' });
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(110, 160, 100, 8).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      return sum / (d.length / 4) / 3;
    };
    const during = await band(1);
    const between = await band(1.9);
    const inspect = (await agent('inspect', { time: 1 })).message as string;
    const srt = (await agent('export_captions', { file_name: 'subs.srt' })).data as string;
    const vtt = (await agent('export_captions', { file_name: 'subs.vtt', edit: 'Swap' })).data as string;
    // An .srt file replaces the cues.
    const file = new TextEncoder().encode('1\n00:00:00,500 --> 00:00:02,000\nHello\n');
    const imported = await agent('import_file', { name: 'new.srt', data: file });
    return { summary: applied.summary, during, between, inspect, srt, vtt, imported, cues: api.doc().captions.cues };
  });
  expect(r.summary).toContain('Captions: 2 cues, burned in');
  expect(r.during).toBeLessThan(r.between - 20);
  expect(r.between).toBeGreaterThan(240);
  expect(r.inspect).toContain('caption: "Meet Aster One"');
  expect(r.srt).toBe('1\n00:00:00,500 --> 00:00:01,800\nMeet Aster One\n\n2\n00:00:02,200 --> 00:00:03,600\nBuilt to last\n');
  // In the edit B plays first: its cue comes first.
  expect(r.vtt).toBe('WEBVTT\n\n00:00:00.200 --> 00:00:01.600\nBuilt to last\n\n00:00:02.500 --> 00:00:03.800\nMeet Aster One\n');
  expect(r.imported).toMatchObject({ captions: 1, burnIn: true });
  expect(r.cues).toEqual([{ start: 0.5, end: 2, text: 'Hello' }]);

  // The export dialog: burn in on or off, and the subtitles as a file.
  await page.getByTestId('export-open').click();
  await page.getByTestId('captions-burn').locator('label').click();
  expect(await page.evaluate(() => (window as any).__facecast.doc().captions.burnIn)).toBe(false);
  const download = page.waitForEvent('download');
  await page.getByTestId('captions-srt').click();
  expect((await download).suggestedFilename()).toMatch(/\.srt$/);
  expect(errors).toEqual([]);
});

test('screen states: designed once, played on a Surface over time with a push, edited in one place', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    const applied = await agent('apply_setup', {
      setup: {
        surfaces: {
          Boot: { target: 'state', layers: [{ name: 'Bg', kind: 'solid', params: { color: '#ff0000' } }, { name: 'Logo', kind: 'label', params: { text: 'Booting', color: '#ffffff' } }] },
          Ready: { target: 'state', layers: [{ name: 'Bg', kind: 'solid', params: { color: '#0000ff' } }] },
          'Main display': { layers: { 'App UI': null }, plays: [{ state: 'Boot', at: 0 }, { state: 'Ready', at: 1, transition: { type: 'push', direction: 'left', duration: 0.4, ease: 'linear' } }] },
        },
      },
    });
    // Colour at a point of the flat Surface (x, y in 0..1).
    const flat = async (surface: string, time: number) => {
      const res = await agent('render_frame', { surface, time, format: 'png' });
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const at = (x: number, y: number) => [...ctx.getImageData(Math.round(x * (img.width - 1)), Math.round(y * (img.height - 1)), 1, 1).data.slice(0, 3)];
      return { at, message: res.message as string };
    };
    const boot = await flat('Main display', 0.5);
    const mid = await flat('Main display', 1.2);
    const ready = await flat('Main display', 2);
    const state = await flat('Boot', 1);
    const inspect = (await agent('inspect', { time: 2, surfaces: ['Main display'] })).message as string;
    // Editing the state changes the Surface that plays it.
    await agent('apply_setup', { setup: { surfaces: { Ready: { layers: { Bg: { params: { color: '#00ff00' } } } } } } });
    const green = await flat('Main display', 2);
    return {
      summary: applied.summary,
      boot: boot.at(0.5, 0.8),
      midLeft: mid.at(0.2, 0.8),
      midRight: mid.at(0.8, 0.8),
      ready: ready.at(0.5, 0.5),
      green: green.at(0.5, 0.5),
      stateMsg: state.message,
      inspect,
    };
  });
  expect(r.summary.join(' ')).toContain('"Main display" plays Boot at 0 s, Ready at 1 s (push left)');
  const red = (c: number[]) => c[0] > 200 && c[2] < 60;
  const blue = (c: number[]) => c[2] > 200 && c[0] < 60;
  expect(red(r.boot)).toBe(true);
  // Half-way through the push: the old state on the left, the new one coming in from the right.
  expect(red(r.midLeft)).toBe(true);
  expect(blue(r.midRight)).toBe(true);
  expect(blue(r.ready)).toBe(true);
  expect(r.green[1]).toBeGreaterThan(200);
  expect(r.stateMsg).toMatch(/"Boot" 1\.00 s into the state, shaped like "Main display"/);
  expect(r.inspect).toContain('state "Ready"');

  // The inspector: the Surface lists its plays; the state says where it plays; the layer list shows only own layers.
  await page.evaluate(() => {
    const d = (window as any).__facecast.doc();
    (window as any).__facecast.ui().set({ selectedSurfaceId: d.surfaces.find((s: any) => s.name === 'Main display').id, selectedLayerId: null });
  });
  await expect(page.getByTestId('state-plays').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('layer-list').locator('li')).toHaveCount(0);
  await page.evaluate(() => {
    const d = (window as any).__facecast.doc();
    (window as any).__facecast.ui().set({ selectedSurfaceId: d.surfaces.find((s: any) => s.name === 'Boot').id, selectedLayerId: null });
  });
  await expect(page.getByTestId('surface-kind')).toContainText('Played on Main display');
  await expect(page.getByTestId('layer-list').locator('li')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('surfaces sharing faces stack in list order, and layers off the faces are reported', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    const green = async () => {
      const res = await agent('render_frame', { time: 1, width: 480, height: 270, format: 'png' });
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 120 && d[i + 1] > d[i] + 25 && d[i + 1] > d[i + 2] + 25) n++;
      return n;
    };
    const paint = { name: 'Paint', target: { mesh: 'Display' }, material: { baseColor: '#802020', baseOpacity: 1 }, layers: [{ name: 'Red', kind: 'solid', params: { color: '#a02020' } }] };
    const logo = { name: 'Logo', target: { mesh: 'Display', facing: 'front' }, material: { baseOpacity: 0 }, layers: [{ name: 'Mark', kind: 'shape', params: { fill: '#00ff00', w: 50, h: 50 } }] };
    const keep = (await agent('get_scene', {})).setup.surfaces;
    const over = await agent('apply_setup', { setup: { surfaces: [...keep, paint, logo] }, replace: true });
    await agent('set_playhead', { time: 1 });
    const greenOver = await green();
    const under = await agent('apply_setup', { setup: { surfaces: [...keep, logo, paint] }, replace: true });
    const greenUnder = await green();
    // A mark in the corner of a round button's canvas lies on no face.
    const corner = await agent('apply_setup', {
      setup: { surfaces: { Ring: { target: { mesh: 'Button', facing: 'front' }, material: { baseOpacity: 0 }, layers: [{ name: 'Dot', kind: 'shape', params: { fill: '#ffffff', w: 8, h: 8, x: 5, y: 5 } }] } } },
    });
    return { over: over.summary, under: under.summary, greenOver, greenUnder, check: corner.check ?? '', cornerWarnings: corner.warnings ?? [] };
  });
  expect(r.over.join(' ')).toContain('"Logo" shares faces with "Paint" and draws over it');
  expect(r.under.join(' ')).toContain('"Paint" shares faces with "Logo" and draws over it');
  // The logo shows over the paint, and the paint covers it once it is later in the list.
  expect(r.greenOver).toBeGreaterThan(50);
  expect(r.greenUnder).toBeLessThan(r.greenOver / 10);
  expect(String(r.check)).toContain('"Dot" shape');
  expect(String(r.check)).toContain('where the Surface has no faces');
  expect(errors).toEqual([]);
});

test('place_on_mesh: a spot in the frame becomes canvas x/y and rotation, whichever way the canvas is turned', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => api.agent(m, p);
    // Green pixels (the bar) of a frame render: centre and spread, in % of the frame.
    const bright = async () => {
      const res = (await agent('render_frame', { time: 1, width: 640, height: 360, format: 'png' })).result;
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let y = 0; y < img.height; y++)
        for (let x = 0; x < img.width; x++) {
          const i = (y * img.width + x) * 4;
          if (d[i + 1] > 150 && d[i] < 110 && d[i + 2] < 110) {
            xs.push((x / img.width) * 100);
            ys.push((y / img.height) * 100);
          }
        }
      const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
      const sd = (a: number[]) => Math.sqrt(mean(a.map((v) => (v - mean(a)) ** 2)));
      // Spread in pixels (the frame is wider than tall).
      return { n: xs.length, x: mean(xs), y: mean(ys), wide: (sd(xs) * img.width) / 100, tall: (sd(ys) * img.height) / 100 };
    };
    const out: Record<string, unknown> = {};
    for (const rot of [0, 90]) {
      await agent('apply_setup', {
        setup: { surfaces: { 'Main display': { uv: { rotation: rot }, layers: [{ name: 'Bg', kind: 'solid', params: { color: '#000000' } }, { name: 'Bar', kind: 'shape', params: { fill: '#00ff00', w: 4, h: 24, x: 10, y: 10 } }] } } },
      });
      await agent('set_playhead', { time: 1 });
      const placed = (await agent('place_on_mesh', { surface: 'Main display', frame: [50, 40], time: 1, layer: 'Bar' })).result;
      out[rot] = { placed, seen: await bright() };
    }
    out.errors = [
      (await agent('place_on_mesh', { surface: 'Main display' }).catch((e: Error) => ({ error: e.message }))) as unknown,
      (await agent('place_on_mesh', { surface: 'Main display', frame: [2, 2] }).catch((e: Error) => ({ error: e.message }))) as unknown,
    ];
    return out;
  });
  for (const rot of ['0', '90']) {
    const { placed, seen } = r[rot] as { placed: any; seen: any };
    expect(placed.inside).toBe(true);
    expect(placed.message).toContain('Set on "Bar": x');
    // The bar lands where it was asked, standing upright in the frame.
    expect(seen.n).toBeGreaterThan(20);
    expect(Math.abs(seen.x - 50)).toBeLessThan(3);
    expect(Math.abs(seen.y - 40)).toBeLessThan(4);
    expect(seen.tall).toBeGreaterThan(seen.wide * 2);
  }
  // Turning the canvas turns the answer.
  const rot0 = (r['0'] as any).placed.rotation;
  const rot90 = (r['90'] as any).placed.rotation;
  expect(Math.abs(Math.abs(rot90 - rot0) - 90)).toBeLessThan(5);
  expect(JSON.stringify(r.errors)).toContain('Give either point');
  expect(JSON.stringify(r.errors)).toContain('is not on');
  expect(errors).toEqual([]);
});

test('groups (precomps): a group layer plays a state on its own clock, placed and scaled as a whole', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => api.agent(m, p);
    const applied = (
      await agent('apply_setup', {
        setup: {
          surfaces: {
            Card: { target: 'state', layers: [{ name: 'White', kind: 'solid', params: { color: '#ffffff' } }, { name: 'Late', kind: 'solid', params: { color: '#ff0000' }, span: { start: 1 } }] },
            'Main display': { layers: [{ name: 'Bg', kind: 'solid', params: { color: '#000000' } }, { name: 'Intro', kind: 'group', group: 'Card', span: { start: 2 }, params: { x: 25, y: 25, scale: 50 } }] },
          },
        },
      })
    ).result;
    // Colour at (x %, y %) of the flat render of the display at time t.
    const at = async (time: number, pts: [number, number][]) => {
      const res = (await agent('render_frame', { surface: 'Main display', time, width: 200, format: 'png' })).result;
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return pts.map(([x, y]) => {
        const d = ctx.getImageData(Math.round((x / 100) * (img.width - 1)), Math.round((y / 100) * (img.height - 1)), 1, 1).data;
        return d[0] > 200 && d[1] > 200 ? 'white' : d[0] > 200 ? 'red' : d[0] < 40 && d[1] < 40 ? 'black' : `${d[0]},${d[1]},${d[2]}`;
      });
    };
    const inside: [number, number] = [25, 25];
    const outside: [number, number] = [75, 75];
    const before = await at(1, [inside, outside]);
    const early = await at(2.5, [inside, outside]);
    const late = await at(3.5, [inside, outside]);
    const inspect = (await agent('inspect', { time: 2.5 })).result;
    return { warnings: applied.warnings ?? [], before, early, late, inspect: (inspect as unknown as { message: string }).message };
  });
  expect(r.warnings).toEqual([]);
  // Not started yet; then the contents from their own start (white), and 1 s in (red), in the top-left quarter only.
  expect(r.before).toEqual(['black', 'black']);
  expect(r.early).toEqual(['white', 'black']);
  expect(r.late).toEqual(['red', 'black']);
  expect(r.inspect).toContain('plays "Card" at 0.5 s');

  // The editor shows what a group plays and opens it.
  await page.getByText('Intro', { exact: true }).first().click();
  const picker = page.getByTestId('group-contents');
  await expect(picker.locator('select')).toHaveValue(/.+/);
  await page.getByTestId('group-open').click();
  await expect(page.getByTestId('surface-kind')).toContainText('Group layers playing it: “Intro” on Main display');
  expect(errors).toEqual([]);
});

test('touch: a swipe and the finger follow the device, whichever way the canvas is turned on it', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const api = (window as any).__facecast;
    const agent = async (m: string, p: Record<string, unknown> = {}) => (await api.agent(m, p)).result;
    // Centre of the bright finger in the frame, in % (zoomed on the display).
    const where = async (time: number) => {
      const res = await agent('render_frame', { time, width: 320, height: 320, format: 'png', zoom: 'Main display' });
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([res.image], { type: res.mime }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let y = 0; y < img.height; y++)
        for (let x = 0; x < img.width; x++) {
          const i = (y * img.width + x) * 4;
          if (d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200 && y < img.height * 0.75) {
            sx += x;
            sy += y;
            n++;
          }
        }
      return n ? [Math.round((sx / n / img.width) * 100), Math.round((sy / n / img.height) * 100)] : null;
    };
    const out: Record<string, (number[] | null)[]> = {};
    for (const rot of [0, 90]) {
      await agent('apply_setup', {
        setup: { surfaces: { 'Main display': { uv: { rotation: rot }, layers: [{ name: 'Bg', kind: 'solid', params: { color: '#203040' } }, { name: 'Tap', kind: 'touch', params: { x: 40, y: 50, at: 0.2, hold: 1, swipe: 'right', distance: 30, style: 'hand', size: 10 } }] } } },
      });
      out[rot] = [await where(0.3), await where(1.1)];
    }
    return out;
  });
  // Both ways the canvas is turned, the finger moves right on the device and stays at the same height.
  for (const rot of ['0', '90']) {
    const [a, b] = r[rot];
    expect(a).not.toBeNull();
    expect(b![0] - a![0]).toBeGreaterThan(6);
    expect(Math.abs(b![1] - a![1])).toBeLessThan(8);
  }
  expect(errors).toEqual([]);
});

test('camera paths: a linear push stays on its line in the engine, and the key editor sets the path', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(() =>
    (window as any).__facecast.applySetup({
      format: 'facecast-setup',
      version: 1,
      surfaces: [],
      camera: {
        shots: [
          { name: 'Wide', position: [3, 1, 3], target: [0, 0.5, 0], fov: 30 },
          { name: 'Close', position: [0, 0.6, 1.5], target: [0, 0.5, 0], fov: 30 },
        ],
        keys: [{ t: 0, shot: 'Wide', ease: 'linear', path: 'linear' }, { t: 2, shot: 'Close' }],
      },
    }),
  );
  expect(r.errors).toEqual([]);
  // Halfway: the midpoint of the straight line between the shots.
  await page.evaluate(() => { (window as any).__facecast.ui().set({ cameraFollow: true }); (window as any).__facecast.playhead.getState().setTime(1); });
  await page.waitForFunction(() => {
    const p = (window as any).__facecast.engine.camera.position;
    return Math.abs(p.x - 1.5) < 0.02 && Math.abs(p.y - 0.8) < 0.02 && Math.abs(p.z - 2.25) < 0.02;
  });
  // The camera key editor shows the path and switches it back to orbit.
  const id = await page.evaluate(() => (window as any).__facecast.doc().cameraKeys[0].id);
  await page.evaluate((id) => (window as any).__facecast.ui().set({ selectedCameraKey: id }), id);
  const path = page.getByTestId('camera-key-path');
  await expect(path).toHaveValue('linear');
  await path.selectOption('spline');
  expect(await page.evaluate(() => (window as any).__facecast.doc().cameraKeys[0].path)).toBe('spline');
  await path.selectOption('orbit');
  expect(await page.evaluate(() => (window as any).__facecast.doc().cameraKeys[0].path)).toBeUndefined();
  expect(errors).toEqual([]);
});

test('depth of field: sharp at the focus point, blurred away from it', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47635);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    // Sharpness: summed differences between neighbouring pixels in the middle of the frame.
    const sharpness = async (setup: object) => {
      const applied = JSON.parse(text(await mcp.tool('apply_setup', { setup })));
      expect(applied.adjusted ?? []).toEqual([]);
      const dir = mkdtempSync(join(tmpdir(), 'facecast-dof-'));
      await mcp.tool('export_stills', { dir, times: [0], width: 480, height: 270 });
      const png = readFileSync(join(dir, readdirSync(dir)[0])).toString('base64');
      return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height).data;
        let sum = 0;
        for (let y = Math.round(img.height * 0.2); y < img.height * 0.8; y++)
          for (let x = Math.round(img.width * 0.3); x < img.width * 0.7; x++) {
            const i = (y * img.width + x) * 4;
            sum += Math.abs(d[i + 1] - d[i + 5]);
          }
        return sum;
      }, png);
    };
    const camera = (focus?: number[]) => ({
      shots: [{ name: 'Wide', position: [0.6, 0.8, 3.2], target: [0, 0.9, 0], fov: 32, ...(focus ? { focus } : { focus: null }) }],
      keys: [{ t: 0, shot: 'Wide' }],
    });
    const off = await sharpness({ scene: { dof: { enabled: false } }, camera: camera() });
    const onTarget = await sharpness({ scene: { dof: { enabled: true, strength: 8, range: 0.3 } }, camera: camera() });
    const offTarget = await sharpness({ camera: camera([0, 0.9, -8]) });
    expect(offTarget).toBeLessThan(off * 0.75);
    expect(onTarget).toBeGreaterThan(offTarget * 1.2);
    expect(await page.evaluate(() => (window as any).__facecast.doc().shots.find((s: any) => s.name === 'Wide').focus)).toEqual([0, 0.9, -8]);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('lights: presets, extra coloured lights, a movable key light and keyed light intensity', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47636);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const apply = async (setup: object) => JSON.parse(text(await mcp.tool('apply_setup', { setup })));
    // Mean colour of the model's middle in stills at the given times.
    const shoot = async (times: number[]) => {
      const dir = mkdtempSync(join(tmpdir(), 'facecast-light-'));
      await mcp.tool('export_stills', { dir, times, width: 320, height: 180 });
      return page.evaluate(async (pngs) => {
        const out: number[][] = [];
        for (const b64 of pngs) {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          const d = ctx.getImageData(Math.round(img.width * 0.35), Math.round(img.height * 0.2), Math.round(img.width * 0.3), Math.round(img.height * 0.6)).data;
          const m = [0, 0, 0];
          for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) m[k] += d[i + k] / (d.length / 4);
          out.push(m);
        }
        return out;
      }, readdirSync(dir).sort().map((f) => readFileSync(join(dir, f)).toString('base64')));
    };
    const preset = await apply({ scene: { preset: 'studio dark' } });
    expect(preset.adjusted ?? []).toEqual([]);
    const scene = await page.evaluate(() => (window as any).__facecast.doc().scene);
    expect(scene.lights.map((l: any) => l.name)).toEqual(['Rim', 'Fill']);
    expect(scene.background).toBe('gradient');
    await expect(page.getByTestId('stage-light')).toHaveCount(0); // the Stage section is closed
    // A strong red light in front, faded in by keyframes from 0 (t = 0) to 6 (t = 1).
    const red = await apply({
      scene: {
        lights: { Red: { type: 'point', color: '#ff0000', intensity: 6, position: [0, 1, 2.5] } },
        keyframes: { 'light.Red.intensity': [{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: 6 }] },
      },
    });
    expect(red.adjusted ?? []).toEqual([]);
    const [dark, lit] = await shoot([0, 1]);
    expect(lit[0] - dark[0]).toBeGreaterThan(15);
    expect(lit[0] - lit[2]).toBeGreaterThan(dark[0] - dark[2] + 10);
    // The key light's colour and direction.
    await apply({ scene: { lights: { Red: null }, key: { color: '#0000ff', intensity: 3, direction: [-3, 4, 2] } } });
    expect(await page.evaluate(() => (window as any).__facecast.doc().scene.tracks?.['light.Red.intensity'])).toBeUndefined();
    const key = await page.evaluate(() => {
      const k = (window as any).__facecast.engine.stage.key;
      return { x: k.position.x, b: k.color.b, r: k.color.r };
    });
    expect(key.x).toBeLessThan(0);
    expect(key.b).toBeGreaterThan(0.9);
    expect(key.r).toBeLessThan(0.05);
    // Bad values are reported.
    const bad = await apply({ scene: { preset: 'disco', lights: { X: { type: 'laser' } } } });
    expect(bad.adjusted.join(' ')).toContain('scene.preset "disco"');
    expect(bad.adjusted.join(' ')).toContain('Light "X" needs a name and a position');
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('object spin: one object turns on its own while the other stays still', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47637);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    await mcp.tool('add_sample', { sample: 'dock' });
    await page.waitForFunction(() => (window as any).__facecast.doc().objects.length === 2);
    const names: string[] = await page.evaluate(() => (window as any).__facecast.doc().objects.map((o: any) => o.name));
    const r = JSON.parse(
      text(
        await mcp.tool('apply_setup', {
          setup: { timeline: { duration: 4 }, objects: { [names[1]]: { position: [2, 0, 0], spin: { revolutions: 1, start: 1, end: 3 } } } },
        }),
      ),
    );
    expect(r.adjusted ?? []).toEqual([]);
    expect(r.summary.join(' ')).toContain('spinning 1 turn 1–3s');
    // Each root's turn about y at a time, from the engine itself.
    const turns = (t: number) =>
      page.evaluate((t) => {
        const f = (window as any).__facecast;
        f.engine.applyTime(f.doc(), t, { playing: false, followCamera: false });
        return f.doc().objects.map((o: any) => {
          const root = f.engine.objects.get(o.id).root;
          const q = root.quaternion;
          return { deg: (2 * Math.atan2(q.y, q.w) * 180) / Math.PI, x: root.position.x };
        });
      }, t);
    const [a0, b0] = await turns(0.5);
    const [a1, b1] = await turns(1.5);
    const [a2, b2] = await turns(2);
    expect(Math.abs(b0.deg)).toBeLessThan(0.01);
    expect(b1.deg).toBeCloseTo(90, 0);
    expect(Math.abs(b2.deg)).toBeCloseTo(180, 0);
    for (const a of [a0, a1, a2]) expect(Math.abs(a.deg)).toBeLessThan(0.01);
    expect(b1.x).toBeCloseTo(2);
    // It survives saving and loading the project.
    const bytes = await page.evaluate(async () => Array.from(await (window as any).__facecast.saveBytes()));
    await page.evaluate(async (b: number[]) => (window as any).__facecast.loadBytes(new Uint8Array(b)), bytes as number[]);
    expect(await page.evaluate(() => (window as any).__facecast.doc().objects[1].spin)).toEqual({ revolutions: 1, start: 1, end: 3 });
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('callouts: the leader line ends on a point of the object from any angle, and hides when the point is covered', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  const mcp = startMcp(baseURL!, undefined, undefined, 47638);
  const text = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try {
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const link = /(http\S+#agent=\d+:\S+)/.exec((await mcp.tool('open_editor', { launch: false, wait_seconds: 0.2 })).content[0].text)![1];
    await page.goto(link);
    await expect(page.getByTestId('agent-open')).toContainText('Agent connected');
    await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
    const object = await page.evaluate(() => (window as any).__facecast.doc().objects[0].name);
    const callout = (anchor: number[], occlude: boolean) => ({
      surfaces: [
        {
          name: 'Notes',
          target: 'screen',
          layers: [
            { name: 'Cam', kind: 'callout', follow: object, anchor, occlude, params: { text: 'Camera', x: 80, y: 15, line: '#ff0000', dot: 2, lineWidth: 0.4, color: '#ff0000' } },
          ],
        },
      ],
    });
    // Red pixels' centre in a still, as % of the frame (null when none).
    const redAt = async (camera: object) => {
      const dir = mkdtempSync(join(tmpdir(), 'facecast-callout-'));
      await mcp.tool('export_stills', { dir, times: [0], width: 480, height: 270, camera });
      const png = readFileSync(join(dir, readdirSync(dir)[0])).toString('base64');
      return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height).data;
        // The dot: the red blob farthest from the label (left and down of it here).
        let best: [number, number] | null = null;
        let n = 0;
        for (let y = 0; y < img.height; y++)
          for (let x = 0; x < img.width; x++) {
            const i = (y * img.width + x) * 4;
            if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) {
              n++;
              if (!best || x + (img.height - y) < best[0] + (img.height - best[1])) best = [x, y];
            }
          }
        return { n, at: best ? [(best[0] / img.width) * 100, (best[1] / img.height) * 100] : null };
      }, png);
    };
    const front = { position: [0.4, 1, 3.4], target: [0, 0.9, 0], fov: 35 };
    const side = { position: [2.8, 1.6, 2], target: [0, 0.9, 0], fov: 35 };
    const r = JSON.parse(text(await mcp.tool('apply_setup', { setup: callout([0, 1.4, 0.2], false) })));
    expect(r.adjusted ?? []).toEqual([]);
    for (const cam of [front, side]) {
      const expected = await page.evaluate(
        ({ cam, object }) => {
          const f = (window as any).__facecast;
          const c = f.engine.camera.clone();
          c.position.set(...cam.position);
          c.lookAt(...cam.target);
          c.fov = cam.fov;
          c.aspect = 16 / 9;
          c.updateProjectionMatrix();
          return f.engine.locate(f.doc(), object, c, [0, 1.4, 0.2]);
        },
        { cam, object },
      );
      const got = await redAt(cam);
      expect(got.n).toBeGreaterThan(30);
      expect(Math.abs(got.at![0] - expected[0])).toBeLessThan(2.5);
      expect(Math.abs(got.at![1] - expected[1])).toBeLessThan(2.5);
    }
    // A point straight behind the phone: hidden with occlude, drawn without.
    await mcp.tool('apply_setup', { setup: callout([0, 0.9, -1.5], true) });
    expect((await redAt(front)).n).toBe(0);
    await mcp.tool('apply_setup', { setup: callout([0, 0.9, -1.5], false) });
    expect((await redAt(front)).n).toBeGreaterThan(30);
    const layer = await page.evaluate(() => (window as any).__facecast.doc().surfaces.find((s: any) => s.name === 'Notes').layers[0]);
    expect(layer.anchor).toEqual([0, 0.9, -1.5]);
    expect(errors).toEqual([]);
  } finally {
    await mcp.stop();
  }
});

test('stage values blend in scene transitions like the camera does', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(async () => {
    const f = (window as any).__facecast;
    f.store.getState().mutate((d: any) => {
      d.timeline.duration = 4;
      d.scene.tracks = { exposure: [{ id: 'a', t: 0, v: 1, ease: 'step' }, { id: 'b', t: 2, v: 0.2, ease: 'step' }] };
      d.scenes = [
        { id: 's1', name: 'Bright', start: 0, end: 2, loop: true, next: null },
        { id: 's2', name: 'Dim', start: 2, end: 4, loop: true, next: null, transition: { duration: 1, ease: 'linear' } },
      ];
    });
    await new Promise((res) => setTimeout(res, 100));
    const doc = f.doc();
    const exposure = (t: number) => {
      f.engine.applyTime(f.doc(), t, { playing: false, followCamera: false });
      return f.engine.gl.toneMappingExposure;
    };
    const before = exposure(1);
    f.engine.beginSceneTransition(doc.scenes[1], false);
    const mid = exposure(2.5);
    const end = exposure(3.2);
    return { before, mid, end };
  });
  expect(r.before).toBeCloseTo(1);
  expect(r.mid).toBeCloseTo(0.6, 2);
  expect(r.end).toBeCloseTo(0.2);
  expect(errors).toEqual([]);
});

test('part materials: an agent dresses the model, viewers and the HTML player keep it, removing it restores the file', async ({ page }) => {
  const errors = await openApp(page);
  const mesh: string = await page.evaluate(() => (window as any).__facecast.engine.meshes[0].name);
  const r = await page.evaluate(
    (name) =>
      (window as any).__facecast.agent('apply_setup', {
        setup: { materials: { Body: { preset: 'gold', parts: [name], keyframes: { color: [{ t: 0, v: '#ff0000' }, { t: 4, v: '#0000ff' }] } } } },
      }),
    mesh,
  );
  expect(r.result.errors ?? []).toEqual([]);
  // The mesh wears it, and the colour follows the keys.
  const state = await page.evaluate(async () => {
    const fc = (window as any).__facecast;
    fc.playhead.getState().setTime(2);
    await new Promise((res) => setTimeout(res, 300));
    const m = fc.engine.meshes[0].material;
    return { name: m.name, color: '#' + m.color.getHexString(), metalness: m.metalness };
  });
  expect(state.name).toBe('Body');
  expect(state.metalness).toBe(1);
  expect(state.color).not.toBe('#ff0000');
  // The agent's parts table says which part wears what.
  const scene = await page.evaluate(() => (window as any).__facecast.agent('get_scene', {}));
  expect(scene.result.model.parts.split('\n')[0]).toContain('| material');
  expect(scene.result.model.parts).toMatch(/\| Body$/m);
  // The HTML player: the material is in the file, marked so the player can animate it.
  const html: string = (await page.evaluate(() => (window as any).__facecast.agent('export_html', {}))).result.html;
  const b64 = /id="facecast-model">([A-Za-z0-9+/=\s]+)</.exec(html)![1];
  const glb = Buffer.from(b64, 'base64');
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  expect(json.materials.some((m: any) => m.name === 'Body' && m.pbrMetallicRoughness.metallicFactor === 1)).toBe(true);
  const id = await page.evaluate(() => (window as any).__facecast.doc().materials[0].id);
  expect(json.nodes.some((n: any) => n.extras?.partMaterial === id)).toBe(true);
  const payload = JSON.parse(/<script type="application\/json" id="facecast-data">([\s\S]*?)<\/script>/.exec(html)![1]);
  expect(payload.doc.materials[0].tracks.color).toHaveLength(2);
  // Saved projects (what <facecast-viewer> plays) keep it.
  const reloaded = await page.evaluate(async () => {
    const fc = (window as any).__facecast;
    await fc.loadBytes(await fc.saveBytes());
    await new Promise((res) => setTimeout(res, 1500));
    return { names: fc.doc().materials.map((m: any) => m.name), mesh: fc.engine.meshes[0].material.name };
  });
  expect(reloaded).toEqual({ names: ['Body'], mesh: 'Body' });
  // Removing it puts the file's own material back.
  await page.evaluate(() => (window as any).__facecast.agent('apply_setup', { setup: { materials: { Body: null } } }));
  await page.waitForTimeout(300);
  const back = await page.evaluate(() => {
    const m = (window as any).__facecast.engine.meshes[0];
    return { name: m.material.name, tagged: !!m.userData.partMaterial };
  });
  expect(back.name).not.toBe('Body');
  expect(back.tagged).toBe(false);
  expect(errors).toEqual([]);
});

test('motion rigs: an agent stretches a section and swings a part; overlays build at rest; the HTML player plays them', async ({ page, context }, testInfo) => {
  const errors = await openApp(page);
  const names: string[] = await page.evaluate(() => (window as any).__facecast.engine.meshes.map((m: any) => m.name));
  const r = await page.evaluate(
    ([a, b]) =>
      (window as any).__facecast.agent('apply_setup', {
        setup: {
          rigs: {
            Bellows: { kind: 'stretch', parts: [a], stretch: 1.5 },
            Lid: { parts: [b], axis: 'x', pivot: 'start', keyframes: { rx: [{ t: 0, v: 0 }, { t: 2, v: 40 }] } },
          },
        },
      }),
    [names[0], names[1]],
  );
  expect(r.result.errors ?? []).toEqual([]);
  const size = () =>
    page.evaluate(() => {
      const fc = (window as any).__facecast;
      const m = fc.engine.meshes[0];
      m.updateWorldMatrix(true, false);
      const geo = m.geometry;
      geo.computeBoundingBox();
      const s = geo.boundingBox.getSize(new m.position.constructor());
      return Math.max(s.x, s.y, s.z);
    });
  await page.evaluate(async () => {
    (window as any).__facecast.playhead.getState().setTime(2);
    await new Promise((res) => setTimeout(res, 400));
  });
  const posed = await page.evaluate(() => {
    const fc = (window as any).__facecast;
    const rig = fc.doc().rigs[0];
    return { tagged: fc.engine.meshes[1].userData.rigIds?.length ?? 0, auto: fc.engine.meshes[1].matrixAutoUpdate, zone: rig.zone, axis: rig.axis, active: fc.engine.rigs.active };
  });
  expect(posed).toMatchObject({ tagged: 1, auto: false, active: true });
  expect(posed.zone[1]).toBeGreaterThan(posed.zone[0]);
  const stretched = await size();
  // Toggling a Surface rebuild goes through rest and back: the pose survives.
  await page.evaluate(async () => {
    const fc = (window as any).__facecast;
    fc.engine.rigs.toRest();
    fc.engine.rigs.reapply();
    await new Promise((res) => setTimeout(res, 200));
  });
  expect(await size()).toBeCloseTo(stretched, 4);
  // The HTML player gets the rigs and the mesh tags.
  const html: string = (await page.evaluate(() => (window as any).__facecast.agent('export_html', {}))).result.html;
  const b64 = /id="facecast-model">([A-Za-z0-9+/=\s]+)</.exec(html)![1];
  const glb = Buffer.from(b64, 'base64');
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  expect(json.nodes.some((n: any) => n.extras?.rigIds?.length)).toBe(true);
  const payload = JSON.parse(/<script type="application\/json" id="facecast-data">([\s\S]*?)<\/script>/.exec(html)![1]);
  expect(payload.doc.rigs.map((x: any) => x.name)).toEqual(['Bellows', 'Lid']);
  expect(payload.doc.rigs[0].parts).toEqual([]);
  // The exported model is at rest (the player poses it), and the editor is posed again after export.
  expect(await size()).toBeCloseTo(stretched, 4);
  // Removing the rigs gives the parts back as modelled.
  await page.evaluate(() => (window as any).__facecast.agent('apply_setup', { setup: { rigs: { Bellows: null, Lid: null } } }));
  await page.waitForTimeout(300);
  const back = await page.evaluate(() => {
    const fc = (window as any).__facecast;
    return { tagged: fc.engine.meshes.filter((m: any) => m.userData.rigIds).length, active: fc.engine.rigs.active };
  });
  expect(back).toEqual({ tagged: 0, active: false });
  expect(await size()).toBeLessThan(stretched);
  expect(errors).toEqual([]);
  // The player runs it.
  const htmlPath = testInfo.outputPath('rigs.html');
  writeFileSync(htmlPath, html);
  await page.close();
  const viewer = await context.newPage();
  const playerErrors: string[] = [];
  viewer.on('pageerror', (e) => playerErrors.push(e.message));
  await viewer.goto(pathToFileURL(htmlPath).href, { waitUntil: 'domcontentloaded' });
  await expect(viewer.locator('.fc-bar button')).toBeVisible({ timeout: 120_000 });
  await viewer.waitForTimeout(1500);
  expect(playerErrors).toEqual([]);
});

test('file units: objects keep their real sizes relative to each other; sizes in mm for the agent', async ({ page }) => {
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  await page.evaluate(() => (window as any).__facecast.actions.addSampleObject('handheld'));
  await page.waitForFunction(() => (window as any).__facecast.engine.objects.size === 2 && [...(window as any).__facecast.engine.objects.values()].every((e: any) => e.model));
  const sizes = () =>
    page.evaluate(() => {
      const f = (window as any).__facecast;
      return f.doc().objects.map((o: any) => {
        const e = f.engine.objects.get(o.id);
        e.root.updateWorldMatrix(true, true);
        return e.normalizer.getWorldScale(new e.root.position.constructor()).x;
      });
    });
  const [a0, b0] = await sizes();
  expect(Math.abs(a0 - b0) / a0).toBeLessThan(0.01);
  const [first, second] = await page.evaluate(() => (window as any).__facecast.doc().objects.map((o: any) => o.name));
  const r = await page.evaluate(([a, b]) => (window as any).__facecast.agent('apply_setup', { setup: { objects: { [a]: { units: 'mm' }, [b]: { units: 'cm' } } } }), [first, second]);
  expect(JSON.stringify(r)).toContain('1 scene unit =');
  await page.waitForFunction(() => (window as any).__facecast.doc().scene.unitMm > 0);
  await expect.poll(async () => { const [a, b] = await sizes(); return Math.round((b / a) * 100) / 100; }).toBe(10);
  // The largest object is about one scene unit across its radius, like fitted ones.
  const radius = await page.evaluate(() => {
    const f = (window as any).__facecast;
    const o = f.doc().objects[1];
    return (f.engine.objects.get(o.id).fileRadius * 10) / f.doc().scene.unitMm;
  });
  expect(radius).toBeGreaterThan(0.5);
  expect(radius).toBeLessThan(2.1);
  const scene = await page.evaluate(() => (window as any).__facecast.agent('get_scene', {}));
  const model = (scene as any).model ?? (scene as any).result?.model;
  expect(model.scene_unit_mm).toBeGreaterThan(0);
  expect(model.objects[0].units).toBe('mm');
  expect(model.objects[1].size_mm[0]).toBeCloseTo(model.objects[0].size_mm[0] * 10, 0);
  // The panel shows it; Fit goes back to the standard size.
  await page.evaluate((id) => (window as any).__facecast.ui().set({ selectedObjectId: id }), await page.evaluate(() => (window as any).__facecast.doc().objects[0].id));
  await expect(page.getByTestId('object-units')).toHaveValue('mm');
  await page.getByTestId('object-units').selectOption('');
  await expect.poll(async () => { const [a] = await sizes(); return Math.abs(a - a0) / a0 < 0.01; }).toBe(true);
  expect(errors).toEqual([]);
});

test('add_font: an agent adds a font by its Google Fonts name and gets the value to use', async ({ page }) => {
  const errors = await openApp(page);
  const font = readFileSync(join(process.cwd(), 'scripts/examples/assets/InterDisplay-SemiBold.woff2'));
  const asked: string[] = [];
  await page.route('https://raw.githubusercontent.com/google/fonts/**', (route) => {
    const url = decodeURIComponent(route.request().url());
    asked.push(url);
    if (url.endsWith('/ofl/oswald/METADATA.pb'))
      return route.fulfill({ body: 'name: "Oswald"\nlicense: "OFL"\nfonts {\n  style: "normal"\n  weight: 400\n  filename: "Oswald[wght].ttf"\n}\naxes {\n  tag: "wght"\n  min_value: 200.0\n  max_value: 700.0\n}\n', headers: { 'access-control-allow-origin': '*' } });
    if (url.endsWith('/ofl/oswald/Oswald[wght].ttf')) return route.fulfill({ body: font, headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const r = await page.evaluate(() => (window as any).__facecast.agent('add_font', { family: 'Oswald' }));
  expect(r.result.family).toBe('Oswald');
  expect(r.result.fonts).toHaveLength(1);
  expect(r.result.fonts[0].weight).toBe('200–700');
  expect(r.result.message).toContain('"font":');
  const value: string = r.result.fonts[0].font;
  expect(await page.evaluate(() => (window as any).__facecast.doc().assets.filter((a: any) => a.mime.startsWith('font/')).map((a: any) => a.name))).toEqual(['Oswald.ttf']);
  // Asking again reuses it.
  const again = await page.evaluate(() => (window as any).__facecast.agent('add_font', { family: 'oswald' }));
  expect(again.result.fonts[0].font).toBe(value);
  expect(await page.evaluate(() => (window as any).__facecast.doc().assets.filter((a: any) => a.mime.startsWith('font/')).length)).toBe(1);
  // An unknown family says what to do instead.
  const missing = await page.evaluate(() => (window as any).__facecast.agent('add_font', { family: 'No Such Face' }).then(() => '', (e: Error) => e.message));
  expect(missing).toContain('import_file');
  expect(asked.some((u) => u.includes('/apache/nosuchface/'))).toBe(true);
  expect(errors).toEqual([]);
});

test('exact colours: a Surface at emissive 1 shows its hex colours under every tone mapping, and bloom leaves them alone', async ({ page }) => {
  test.setTimeout(420_000);
  const errors = await openApp(page);
  await page.waitForFunction(() => (window as any).__facecast?.engine.meshes.length > 0);
  const rows = await page.evaluate(async () => {
    const f = (window as any).__facecast;
    // Mean colour of a patch of the frame, zoomed on the Surface.
    // One render, two patches: the colour on its own and right beside the text.
    const sample = async (xs: number[]) => {
      const r = await f.agent('render_frame', { zoom: 'T', format: 'png', width: 320, height: 180 });
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([r.result.image], { type: 'image/png' }));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return xs.map((x) => {
        const d = ctx.getImageData(x, 85, 10, 10).data;
        const s = [0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k];
        return s.map((v) => Math.round(v / (d.length / 4)));
      });
    };
    const out: { tone: string; colour: string; got: number[]; edge: number[] }[] = [];
    for (const tone of ['aces', 'agx', 'neutral', 'none'])
      for (const colour of ['#8c0101', '#1c1a1a', '#ffffff']) {
        // White text beside the colour, bloom on: its halo must not tint the colour.
        await f.agent('apply_setup', {
          setup: {
            scene: { toneMapping: tone, bloom: { enabled: true } },
            surfaces: { T: { target: { mesh: 'Display' }, material: { baseColor: colour, baseOpacity: 1, glass: false }, layers: { W: { kind: 'shape', params: { shape: 'rect', x: 80, y: 50, w: 40, h: 200, fill: colour === '#ffffff' ? '#000000' : '#ffffff' } } } } },
          },
        });
        const [got, edge] = await sample([125, 148]);
        out.push({ tone, colour, got, edge });
      }
    return out;
  });
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  for (const r of rows) {
    const want = hex(r.colour);
    // AgX can't show a red this deep and saturated: the nearest it can.
    const tol = r.tone === 'agx' && r.colour === '#8c0101' ? 16 : 3;
    expect(Math.max(...r.got.map((v, i) => Math.abs(v - want[i]))), `${r.tone} ${r.colour}: ${r.got}`).toBeLessThanOrEqual(tol);
    expect(Math.max(...r.edge.map((v, i) => Math.abs(v - want[i]))), `${r.tone} ${r.colour} beside the text: ${r.edge}`).toBeLessThanOrEqual(tol + 1);
  }
  expect(errors).toEqual([]);
});
