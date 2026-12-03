#!/usr/bin/env node
/**
 * facecast MCP server — lets a local AI agent (any MCP client) work directly in an open
 * facecast editor: read the scene, apply setups, move objects, film camera moves, render
 * frames to look at, import files and save projects.
 *
 * Zero dependencies; Node 18+.  Run:  node facecast-mcp.mjs [--url <editor url>] [--port <port>]
 *
 *  agent ⇄ (MCP over stdio) ⇄ this server ⇄ (HTTP on 127.0.0.1, pairing token) ⇄ editor tab
 *
 * The editor tab connects itself when it is opened with the pairing link (open_editor returns
 * it, and can open it in the default browser). Every bridge request must carry the token,
 * which is random per run, and come from the editor's origin (or localhost).
 */
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

const VERSION = '0.2.0';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// ---------------------------------------------------------------- options
const argv = process.argv.slice(2);
const opt = (name, env, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : process.env[env] || dflt;
};
const EDITOR_URL = new URL(opt('url', 'FACECAST_URL', 'https://wufferman.github.io/facecast/'));
const FIRST_PORT = Number(opt('port', 'FACECAST_PORT', '47621'));
const TOKEN = randomBytes(18).toString('base64url');
const log = (...a) => console.error('[facecast-mcp]', ...a);

// ---------------------------------------------------------------- bridge to the editor tab
const POLL_MS = 20_000;
let port = 0;
let activeTab = null; // id of the editor tab that is connected
let lastSeen = 0; // last poll from it
let waiter = null; // a held /next response
const queue = []; // commands waiting for the tab
const inflight = new Map(); // id → { resolve, reject, timer }
let nextId = 1;
const connectWaiters = new Set();

const connected = () => !!activeTab && Date.now() - lastSeen < POLL_MS + 15_000;

function allowedOrigin(origin) {
  if (!origin) return true; // not a browser (curl, tests)
  try {
    const u = new URL(origin);
    return u.origin === EDITOR_URL.origin || u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function send(res, status, body, origin) {
  const headers = { 'Cache-Control': 'no-store' };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  if (body === undefined) {
    res.writeHead(status, headers).end();
    return;
  }
  headers['Content-Type'] = 'application/json';
  res.writeHead(status, headers).end(JSON.stringify(body));
}

function flush() {
  if (!waiter || !queue.length) return;
  const { res, origin, timer } = waiter;
  waiter = null;
  clearTimeout(timer);
  send(res, 200, queue.shift(), origin);
}

function dropTab(reason) {
  for (const [id, p] of inflight) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
    inflight.delete(id);
  }
  if (waiter) {
    clearTimeout(waiter.timer);
    send(waiter.res, 409, { error: reason }, waiter.origin);
    waiter = null;
  }
}

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (!allowedOrigin(origin)) return send(res, 403, { error: 'origin not allowed' });
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin ?? '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    });
    return res.end();
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end(`facecast MCP bridge ${VERSION} is running. Open the editor with the link from the open_editor tool.\n`);
    return;
  }
  if (url.searchParams.get('token') !== TOKEN) return send(res, 403, { error: 'bad token — the pairing link is from an earlier run of facecast-mcp' }, origin);
  const tab = url.searchParams.get('tab') ?? '';

  if (url.pathname === '/hello' && req.method === 'GET') {
    if (activeTab && activeTab !== tab) dropTab('The editor was opened in another tab.');
    activeTab = tab;
    lastSeen = Date.now();
    for (const w of connectWaiters) w();
    log('editor connected');
    return send(res, 200, { name: 'facecast-mcp', version: VERSION }, origin);
  }
  if (tab !== activeTab) return send(res, 409, { error: 'Another editor tab is connected to this agent.' }, origin);
  lastSeen = Date.now();

  if (url.pathname === '/next' && req.method === 'GET') {
    if (waiter) {
      clearTimeout(waiter.timer);
      send(waiter.res, 204, undefined, waiter.origin);
    }
    const timer = setTimeout(() => {
      if (waiter?.res === res) waiter = null;
      send(res, 204, undefined, origin);
    }, POLL_MS);
    waiter = { res, origin, timer };
    req.on('close', () => {
      if (waiter?.res === res) {
        clearTimeout(timer);
        waiter = null;
      }
    });
    return flush();
  }
  if (url.pathname === '/result' && req.method === 'POST') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let msg;
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return send(res, 400, { error: 'bad json' }, origin);
      }
      const p = inflight.get(msg.id);
      if (p) {
        inflight.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error || 'The editor reported an error.'));
      }
      send(res, 204, undefined, origin);
    });
    return;
  }
  send(res, 404, { error: 'not found' }, origin);
});

function listen(p, tries = 10) {
  return new Promise((ok, fail) => {
    const onError = (e) => {
      server.off('listening', onListening);
      if (e.code === 'EADDRINUSE' && tries > 1) ok(listen(p + 1, tries - 1));
      else fail(e);
    };
    const onListening = () => {
      server.off('error', onError);
      ok(p);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(p, '127.0.0.1');
  });
}

function pairingUrl() {
  const u = new URL(EDITOR_URL);
  u.hash = `agent=${port}:${TOKEN}`;
  return u.href;
}

function waitForEditor(ms) {
  if (connected()) return Promise.resolve(true);
  return new Promise((ok) => {
    const done = () => {
      clearTimeout(t);
      connectWaiters.delete(done);
      ok(true);
    };
    const t = setTimeout(() => {
      connectWaiters.delete(done);
      ok(false);
    }, ms);
    connectWaiters.add(done);
  });
}

/** Runs a command in the editor tab. */
async function call(method, params = {}, timeoutMs = 60_000) {
  if (!connected() && !(await waitForEditor(4000))) {
    throw new Error(`No facecast editor is connected. Call open_editor (it opens the editor in the browser), or ask the user to open this link: ${pairingUrl()}`);
  }
  const id = nextId++;
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      inflight.delete(id);
      fail(new Error(`The editor did not answer "${method}" within ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);
    inflight.set(id, { resolve: ok, reject: fail, timer });
    queue.push({ id, method, params });
    flush();
  });
}

function openInBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url.replace(/&/g, '^&')]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- tools
const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 1) }] });
const num = { type: 'number' };
const vec3 = { type: 'array', items: num, minItems: 3, maxItems: 3 };
const EASES = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step'];
const absPath = (p) => resolve(process.cwd(), String(p));

const TOOLS = [
  {
    name: 'open_editor',
    description:
      'Connects a facecast editor tab to this agent session. Opens the editor in the default browser with a one-time pairing link (or returns the link for the user to open) and waits until it connects. Call this first if other tools report that no editor is connected.',
    inputSchema: {
      type: 'object',
      properties: {
        launch: { type: 'boolean', description: 'Open the link in the default browser (default true).' },
        wait_seconds: { type: 'number', description: 'How long to wait for the editor to connect (default 45).' },
      },
    },
    run: async ({ launch = true, wait_seconds = 45 }) => {
      if (connected()) return text('The editor is already connected. Use get_scene to see what it shows.');
      const url = pairingUrl();
      const opened = launch && openInBrowser(url);
      const ok = await waitForEditor(Math.max(1, wait_seconds) * 1000);
      if (ok) return text(`Connected to the facecast editor${opened ? ' (opened in the browser)' : ''}. Next: get_scene, then get_setup_reference before editing.`);
      return text(
        `The editor has not connected yet. Ask the user to open this link in Chrome, Edge or Firefox (allow local network access if the browser asks), then call open_editor again:\n${url}`,
      );
    },
  },
  {
    name: 'get_scene',
    description:
      'The current project: its setup JSON (the facecast-setup format: surfaces and their layers, objects, scenes, camera, timeline), a table of the model parts (meshes with names, sizes, positions and facing), what the user has selected, the playhead, the soundtrack and the editor camera view. detail "summary" returns only names (objects, surfaces → layers, scenes): fast for checking state between edits. parts: false leaves out the parts table; a string keeps only parts whose name contains it.',
    inputSchema: {
      type: 'object',
      properties: {
        detail: { type: 'string', enum: ['full', 'summary'] },
        parts: { description: 'true (default), false, or a name filter', anyOf: [{ type: 'boolean' }, { type: 'string' }] },
      },
    },
    run: async (a) => text(await call('get_scene', a)),
  },
  {
    name: 'get_setup_reference',
    description: 'The reference for the facecast-setup format: every field, generator (layer kind) with its parameters, motion presets, audio links, scenes and camera. Read it before apply_setup.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => text(await call('get_reference')),
  },
  {
    name: 'apply_setup',
    description:
      'Applies a facecast-setup (JSON object) to the open project as one undo step — the same format get_scene returns. Fields you leave out are kept; if "surfaces" is left out the existing surfaces stay. Returns a summary, errors (nothing applied) and automatic adjustments. Use dry_run to only check.\n' +
      'patch: true sends only the changes, merged into the current setup. Lists of named things (surfaces, layers, objects, scenes) take an object keyed by name: {"surfaces": {"Screen": {"layers": {"Title": {"text": "Hello"}, "Old glow": null, "New ring": {"kind": "ring", ...}}}}} updates Title, removes "Old glow" and adds "New ring". null removes any field. Much shorter and faster than resending the whole setup.',
    inputSchema: {
      type: 'object',
      properties: {
        setup: { type: 'object', description: 'facecast-setup object, or with patch the changes only.' },
        patch: { type: 'boolean' },
        dry_run: { type: 'boolean' },
      },
      required: ['setup'],
    },
    run: async ({ setup, patch, dry_run }) => text(await call('apply_setup', { setup, patch: !!patch, dry_run: !!dry_run })),
  },
  {
    name: 'render_frame',
    description:
      'Renders the scene exactly as an export would (after waiting for models, fonts and media) and returns the image, so you can check your work. Default 960×540 JPEG at the playhead. times: up to 16 times rendered into one labelled contact sheet (cells default 480×270) — the fastest way to check an animation. camera "view" renders from the editor\'s current view instead of the timeline camera. format "png" for lossless; transparent implies png.',
    inputSchema: {
      type: 'object',
      properties: {
        time: num,
        times: { type: 'array', items: num, maxItems: 16 },
        width: { type: 'number', description: '64–1920 (per cell for a contact sheet)' },
        height: { type: 'number', description: '64–1920' },
        format: { type: 'string', enum: ['jpeg', 'png'] },
        camera: { type: 'string', enum: ['timeline', 'view'] },
        transparent: { type: 'boolean' },
      },
    },
    run: async (a) => {
      const r = await call('render_frame', a, 180_000);
      const info = r.times.length > 1 ? `${r.times.length} frames (${r.cols}×${r.rows} grid, left to right): ${r.times.map((t) => `${t.toFixed(2)} s`).join(', ')}` : `t = ${r.times[0].toFixed(2)} s, ${r.width}×${r.height}`;
      return { content: [{ type: 'image', data: r.image, mimeType: r.mime }, { type: 'text', text: info }] };
    },
  },
  {
    name: 'set_playhead',
    description: 'Moves the playhead and/or starts or stops playback in the editor.',
    inputSchema: { type: 'object', properties: { time: num, playing: { type: 'boolean' } } },
    run: async (a) => text(await call('set_playhead', a)),
  },
  {
    name: 'set_object',
    description:
      'Places a 3D object (by name): position [x, y, z] in scene units (y up, 0 = floor), rotation in degrees, uniform scale, visibility. With keyframe_at, the values are keyed at that time (animating the object); otherwise animated channels are keyed at the playhead and static ones change the base placement.',
    inputSchema: {
      type: 'object',
      properties: { object: { type: 'string' }, position: vec3, rotation: vec3, scale: num, visible: { type: 'boolean' }, keyframe_at: num },
      required: ['object'],
    },
    run: async (a) => text(await call('set_object', a)),
  },
  {
    name: 'add_sample',
    description: 'Adds a built-in procedural model as another object (handheld, watch, speaker, dock), or with replace=true starts a new project from it with demo effects.',
    inputSchema: { type: 'object', properties: { sample: { type: 'string', enum: ['handheld', 'watch', 'speaker', 'dock'] }, replace: { type: 'boolean' } }, required: ['sample'] },
    run: async (a) => text(await call('add_sample', a, 90_000)),
  },
  {
    name: 'animate_insertion',
    description:
      'Animates an object sliding into (mode "insert") or out of ("remove") another, from its current seated placement: it starts `distance` units away in `direction` and moves in between start and start+duration. Style "approach" comes in tilted, lines up, pauses and pushes in; "straight" slides in a line.',
    inputSchema: {
      type: 'object',
      properties: {
        object: { type: 'string' },
        direction: { type: 'string', enum: ['above', 'front', 'back', 'left', 'right', 'below'] },
        distance: num,
        start: num,
        duration: num,
        style: { type: 'string', enum: ['approach', 'straight'] },
        mode: { type: 'string', enum: ['insert', 'remove'] },
      },
      required: ['object', 'start', 'duration'],
    },
    run: async (a) => text(await call('animate_insertion', a)),
  },
  {
    name: 'camera_move',
    description:
      'Films a camera move as camera keys from start to start+duration, starting from the camera view at `start` (or from `from`). Kinds: orbit, push, pull, crane-up, crane-down, truck, reveal, close-up, follow, hold. focus: an object name, "all" (frame everything, tracking movement) or omitted. With clip, the range becomes a named scene (clip) viewers can play.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['orbit', 'push', 'pull', 'crane-up', 'crane-down', 'truck', 'reveal', 'close-up', 'follow', 'hold'] },
        start: num,
        duration: num,
        focus: { type: 'string' },
        amount: { type: 'number', description: '0–1, strength (orbit: 30° + amount × 330°)' },
        direction: { type: 'number', enum: [1, -1] },
        ease: { type: 'string', enum: EASES },
        clip: { type: 'string' },
        from: { type: 'object', properties: { position: vec3, target: vec3, fov: num }, required: ['position', 'target'] },
      },
      required: ['kind', 'start', 'duration'],
    },
    run: async (a) => text(await call('camera_move', a)),
  },
  {
    name: 'import_file',
    description:
      'Reads a local file and opens it in the editor: 3D models (glb, gltf, obj, stl, step) are added as another object (mode "replace" makes it the only model), audio becomes the soundtrack, images/video/GIF/Lottie become a layer on the selected surface, fonts and HDR environments are added, .facecast opens the project.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, mode: { type: 'string', enum: ['add', 'replace'] } }, required: ['path'] },
    run: async ({ path, mode }) => {
      const p = absPath(path);
      const size = statSync(p).size;
      if (size > 200 * 1024 * 1024) throw new Error('Files over 200 MB are not supported.');
      const data = readFileSync(p).toString('base64');
      return text(await call('import_file', { name: basename(p), data, mode }, 180_000));
    },
  },
  {
    name: 'save_project',
    description:
      'Saves the project as a .facecast file at a local path. for_viewer makes the copy for <facecast-viewer> pages (soundtrack delivery and compression). view_only (with for_viewer) locks it: it plays in viewers, but facecast will not open it for editing; domains optionally limits the sites it plays on. Without view_only, the project\'s own setting (Export → Visitors get) applies. Keep an editable save too.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, for_viewer: { type: 'boolean' }, view_only: { type: 'boolean' }, domains: { type: 'array', items: { type: 'string' } } },
      required: ['path'],
    },
    run: async ({ path, for_viewer, view_only, domains }) => {
      const r = await call('save_project', { for_viewer: !!for_viewer, view_only, domains }, 180_000);
      const p = absPath(path);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, Buffer.from(r.data, 'base64'));
      return text(`Saved ${p} (${(statSync(p).size / 1024).toFixed(0)} kB).`);
    },
  },
  {
    name: 'export_html',
    description: 'Exports a single self-contained HTML file that plays the project in any browser, and writes it to a local path.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, autoplay: { type: 'boolean' }, controls: { type: 'boolean' } }, required: ['path'] },
    run: async ({ path, autoplay = true, controls = true }) => {
      const r = await call('export_html', { autoplay, controls }, 300_000);
      const p = absPath(path);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, r.html);
      return text(`Wrote ${p} (${(statSync(p).size / 1024).toFixed(0)} kB).`);
    },
  },
  {
    name: 'export_video',
    description:
      'Renders the timeline (or start–end) to a video or GIF file at a local path: mp4 (H.264), webm (VP9, full colour) or gif. Frame by frame, so it takes a while for long or large videos. The soundtrack is included in mp4/webm when the browser can encode it.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        format: { type: 'string', enum: ['mp4', 'webm', 'gif'] },
        width: num,
        height: num,
        fps: num,
        start: num,
        end: num,
        quality: { type: 'string', enum: ['standard', 'high', 'max'] },
        transparent: { type: 'boolean', description: 'webm and gif only' },
      },
      required: ['path'],
    },
    run: async ({ path, ...a }) => {
      const p = absPath(path);
      const format = a.format ?? (/\.(webm|gif)$/i.exec(p)?.[1].toLowerCase() || 'mp4');
      const r = await call('export_media', { ...a, format }, 30 * 60_000);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, Buffer.from(r.data, 'base64'));
      return text(`Wrote ${p}: ${r.format}, ${r.width}×${r.height}, ${r.fps} fps, ${r.start.toFixed(2)}–${r.end.toFixed(2)} s, ${(statSync(p).size / 1048576).toFixed(1)} MB.`);
    },
  },
  {
    name: 'undo',
    description: 'Undoes (or with redo=true, redoes) the last change in the editor.',
    inputSchema: { type: 'object', properties: { redo: { type: 'boolean' } } },
    run: async (a) => text(await call('undo', a)),
  },
];

TOOLS.push({
  name: 'batch',
  description:
    'Runs several tools in one call, in order, and returns all their results (images included): e.g. apply_setup with patch, set_object, camera_move, then render_frame with times. Stops at the first error unless continue_on_error. Saves a round trip per step.',
  inputSchema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        items: { type: 'object', properties: { tool: { type: 'string' }, arguments: { type: 'object' } }, required: ['tool'] },
      },
      continue_on_error: { type: 'boolean' },
    },
    required: ['steps'],
  },
  run: async ({ steps, continue_on_error }) => {
    const content = [];
    let failed = 0;
    for (const [i, step] of (steps ?? []).entries()) {
      const tool = TOOLS.find((t) => t.name === step.tool && t.name !== 'batch');
      const head = `[${i + 1}] ${step.tool}`;
      try {
        if (!tool) throw new Error(`Unknown tool: ${step.tool}`);
        const r = await tool.run(step.arguments ?? {});
        for (const c of r.content) content.push(c.type === 'text' ? { type: 'text', text: `${head}: ${c.text}` } : c);
      } catch (e) {
        failed++;
        content.push({ type: 'text', text: `${head} failed: ${e instanceof Error ? e.message : String(e)}` });
        if (!continue_on_error) {
          content.push({ type: 'text', text: `Stopped; ${steps.length - i - 1} step(s) not run.` });
          break;
        }
      }
    }
    return failed ? { content, isError: !continue_on_error } : { content };
  },
});

const INSTRUCTIONS = `facecast puts live visuals on the faces of 3D models (screens, LEDs, light rings) and animates objects and the camera.
Workflow: open_editor (if not connected) → get_scene → get_setup_reference → apply_setup / set_object / animate_insertion / camera_move → render_frame to check → save_project, export_html or export_video.
Work fast: edit with apply_setup patch:true (only the changes, addressed by name), check state with get_scene detail:"summary", check motion with one render_frame using times (a contact sheet), and chain steps with batch.
Every change is one undo step in the editor, and the user sees it live. Keep existing surfaces unless asked; target mesh names from the parts table in get_scene.`;

// ---------------------------------------------------------------- MCP over stdio (JSON-RPC, one message per line)
function reply(id, result, error) {
  process.stdout.write(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }) + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notification
  switch (method) {
    case 'initialize': {
      const want = params?.protocolVersion;
      return reply(id, {
        protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'facecast', title: 'facecast editor', version: VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return reply(id, undefined, { code: -32602, message: `Unknown tool: ${params?.name}` });
      try {
        return reply(id, await tool.run(params.arguments ?? {}));
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      return reply(id, undefined, { code: -32601, message: `Method not found: ${method}` });
  }
}

port = await listen(FIRST_PORT);
log(`bridge on http://127.0.0.1:${port} for ${EDITOR_URL.origin}`);

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      reply(null, undefined, { code: -32700, message: 'Parse error' });
      continue;
    }
    void handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
