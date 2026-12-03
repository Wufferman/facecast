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
 * it, and can open it in the default browser). Every bridge request must carry the token and
 * come from the editor's origin (or localhost). The token and port are kept per editor in
 * ~/.facecast-mcp/pairing.json (readable only by you), so an open editor tab reconnects by
 * itself when the agent app restarts this server. --new-token makes a fresh one.
 *
 * Large data (renders, videos, projects, imported files) travels as raw bytes, not base64 in
 * JSON, and long jobs report progress to the client (MCP progress notifications).
 */
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { homedir } from 'node:os';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const VERSION = '0.4.0';
/** What this server can do beyond the basic bridge; the editor says what it can do in /hello. */
const FEATURES = ['blobs', 'progress', 'catalog'];
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// ---------------------------------------------------------------- options
const argv = process.argv.slice(2);
const opt = (name, env, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : process.env[env] || dflt;
};
const EDITOR_URL = new URL(opt('url', 'FACECAST_URL', 'https://wufferman.github.io/facecast/'));
const log = (...a) => console.error('[facecast-mcp]', ...a);

// ---------------------------------------------------------------- pairing kept between runs
const STATE_DIR = opt('state-dir', 'FACECAST_STATE_DIR', join(homedir(), '.facecast-mcp'));
const PAIRING_FILE = join(STATE_DIR, 'pairing.json');
const readPairings = () => {
  try {
    return JSON.parse(readFileSync(PAIRING_FILE, 'utf8')) ?? {};
  } catch {
    return {};
  }
};
const saved = argv.includes('--new-token') ? null : readPairings()[EDITOR_URL.origin];
const TOKEN = typeof saved?.token === 'string' && /^[A-Za-z0-9_-]{24,}$/.test(saved.token) ? saved.token : randomBytes(18).toString('base64url');
const FIRST_PORT = Number(opt('port', 'FACECAST_PORT', String(Number.isInteger(saved?.port) ? saved.port : 47621)));

function savePairing() {
  try {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    const all = readPairings();
    all[EDITOR_URL.origin] = { token: TOKEN, port };
    writeFileSync(PAIRING_FILE, JSON.stringify(all, null, 1), { mode: 0o600 });
  } catch (e) {
    log(`could not save the pairing (${e.message}); the editor will need a new link after a restart`);
  }
}

// ---------------------------------------------------------------- bridge to the editor tab
const POLL_MS = 20_000;
let port = 0;
let activeTab = null; // id of the editor tab that is connected
let lastSeen = 0; // last poll from it
let waiter = null; // a held /next response
const queue = []; // commands waiting for the tab
const inflight = new Map(); // id → { resolve, reject, timer, restart, progress, blobs }
const outBlobs = new Map(); // key → Buffer the editor fetches (files sent to it)
let editorFeatures = new Set();
let nextId = 1;
const connectWaiters = new Set();
/** The MCP request a tool runs for (progress notifications go to it). */
const requestContext = new AsyncLocalStorage();

/** Top-level {$blob} references → the raw bytes that came with them. */
function withBlobs(result, blobs) {
  if (!result || typeof result !== 'object' || !blobs) return result;
  const out = { ...result };
  for (const [k, v] of Object.entries(out)) if (v && typeof v === 'object' && typeof v.$blob === 'string') out[k] = blobs.get(v.$blob) ?? null;
  return out;
}
/** Bytes from a result field: raw (new editors) or base64 text (older ones). */
const bytes = (v) => (Buffer.isBuffer(v) ? v : Buffer.from(String(v ?? ''), 'base64'));
const readBody = (req) =>
  new Promise((ok, fail) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', fail);
  });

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
    editorFeatures = new Set((url.searchParams.get('features') ?? '').split(',').filter(Boolean));
    const latest = url.searchParams.get('latest') ?? '';
    if (/^\d+\.\d+\.\d+$/.test(latest)) latestVersion = latest;
    for (const w of connectWaiters) w();
    log('editor connected');
    return send(res, 200, { name: 'facecast-mcp', version: VERSION, features: FEATURES }, origin);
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
    void readBody(req).then((body) => {
      let msg;
      try {
        msg = JSON.parse(body.toString('utf8'));
      } catch {
        return send(res, 400, { error: 'bad json' }, origin);
      }
      const p = inflight.get(msg.id);
      if (p) {
        inflight.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(withBlobs(msg.result, p.blobs));
        else p.reject(new Error(msg.error || 'The editor reported an error.'));
      }
      send(res, 204, undefined, origin);
    });
    return;
  }
  // Raw bytes of one result field, sent before the result itself.
  if (url.pathname === '/blob' && req.method === 'POST') {
    const p = inflight.get(Number(url.searchParams.get('id')));
    void readBody(req).then((body) => {
      if (p) (p.blobs ??= new Map()).set(url.searchParams.get('key') ?? '', body);
      send(res, p ? 204 : 410, undefined, origin);
    });
    return;
  }
  // The editor's current tools: they replace the built-in list, and the client is told.
  if (url.pathname === '/tools' && req.method === 'POST') {
    void readBody(req).then((body) => {
      try {
        const changed = setCatalog(JSON.parse(body.toString('utf8')).tools);
        if (changed) {
          log(`tools updated by the editor (${relayed.length})`);
          if (initialized) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + '\n');
        }
        send(res, 200, { tools: relayed.length, changed }, origin);
      } catch (e) {
        send(res, 400, { error: e instanceof Error ? e.message : String(e) }, origin);
      }
    });
    return;
  }
  // A file sent to the editor (import_file), fetched as raw bytes.
  if (url.pathname === '/fetch' && req.method === 'GET') {
    const data = outBlobs.get(url.searchParams.get('key') ?? '');
    if (!data) return send(res, 404, { error: 'gone' }, origin);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': origin ?? '*', Vary: 'Origin' });
    return res.end(data);
  }
  // Progress of a long command: forwarded to the MCP client, and it keeps the command alive.
  if (url.pathname === '/progress' && req.method === 'POST') {
    const p = inflight.get(Number(url.searchParams.get('id')));
    void readBody(req).then((body) => {
      try {
        const { done, total, message } = JSON.parse(body.toString('utf8'));
        p?.restart();
        p?.progress?.(done, total, message);
      } catch {
        // ignore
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

/**
 * Runs a command in the editor tab. Buffer params travel as raw bytes; timeoutMs counts from
 * the last sign of life (progress reports restart it).
 */
async function call(method, params = {}, timeoutMs = 60_000) {
  // An editor tab that is open reconnects by itself within seconds after a restart.
  if (!connected() && !(await waitForEditor(8000))) {
    throw new Error(`No facecast editor is connected. Call open_editor (it opens the editor in the browser), or ask the user to open this link: ${pairingUrl()}`);
  }
  const id = nextId++;
  const keys = [];
  const sent = { ...params };
  for (const [k, v] of Object.entries(sent)) {
    if (!Buffer.isBuffer(v)) continue;
    if (editorFeatures.has('blobs')) {
      const key = `${id}-${k}`;
      outBlobs.set(key, v);
      keys.push(key);
      sent[k] = { $blob: key };
    } else sent[k] = v.toString('base64');
  }
  const ctx = requestContext.getStore();
  return new Promise((ok, fail) => {
    const done = (fn) => (v) => {
      for (const k of keys) outBlobs.delete(k);
      fn(v);
    };
    const entry = { resolve: done(ok), reject: done(fail), timer: null, progress: ctx?.progress, blobs: null };
    entry.restart = () => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        inflight.delete(id);
        entry.reject(new Error(`The editor did not answer "${method}" within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
    };
    entry.restart();
    inflight.set(id, entry);
    queue.push({ id, method, params: sent });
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
let protocol = PROTOCOLS[PROTOCOLS.length - 1];
/** Text for every client; JSON objects also as structuredContent for clients that read it. */
const text = (t) =>
  typeof t === 'string'
    ? { content: [{ type: 'text', text: t }] }
    : { content: [{ type: 'text', text: JSON.stringify(t) }], ...(protocol >= '2025-06-18' && t && typeof t === 'object' && !Array.isArray(t) ? { structuredContent: t } : {}) };
const num = { type: 'number' };
const vec3 = { type: 'array', items: num, minItems: 3, maxItems: 3 };
const EASES = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step'];
const absPath = (p) => resolve(process.cwd(), String(p));

/* TOOLS:BEGIN — generated from src/agent/tools.json by scripts/sync-mcp-tools.mjs; do not edit here. */
const DEFAULT_TOOLS = [
  {
    "name": "get_scene",
    "description": "The current project: its setup JSON (the facecast-setup format: surfaces and their layers, objects, scenes, camera, timeline), a table of the model parts (meshes with names, sizes, positions and facing), what the user has selected, the playhead, the soundtrack and the editor camera view. detail \"summary\" returns only names (objects, surfaces → layers, scenes): fast for checking state between edits. parts: false leaves out the parts table; a string keeps only parts whose name contains it.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "detail": {
          "type": "string",
          "enum": [
            "full",
            "summary"
          ]
        },
        "parts": {
          "description": "true (default), false, or a name filter",
          "anyOf": [
            {
              "type": "boolean"
            },
            {
              "type": "string"
            }
          ]
        }
      }
    },
    "annotations": {
      "title": "Read the project",
      "readOnlyHint": true,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "get_scene"
    }
  },
  {
    "name": "get_setup_reference",
    "description": "The reference for the facecast-setup format: every field, generator (layer kind) with its parameters, motion presets, audio links, scenes and camera. Read it before apply_setup.",
    "inputSchema": {
      "type": "object",
      "properties": {}
    },
    "annotations": {
      "title": "Setup format reference",
      "readOnlyHint": true,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "get_reference"
    }
  },
  {
    "name": "apply_setup",
    "description": "Applies a facecast-setup (JSON object) to the open project as one undo step — the same format get_scene returns. Fields you leave out are kept; if \"surfaces\" is left out the existing surfaces stay. Returns a summary, errors (nothing applied) and automatic adjustments. Use dry_run to only check.\nThe user may edit the project in the editor between your calls. A whole setup is therefore applied as the changes you made compared with what you last read (get_scene), on top of the project as it is now: their edits are kept (listed in kept_user_changes) and fields you both changed are listed in conflicts. replace: true applies your setup exactly instead.\npatch: true sends only the changes, merged into the current setup. Lists of named things (surfaces, layers, objects, scenes) take an object keyed by name: {\"surfaces\": {\"Screen\": {\"layers\": {\"Title\": {\"text\": \"Hello\"}, \"Old glow\": null, \"New ring\": {\"kind\": \"ring\", ...}}}}} updates Title, removes \"Old glow\" and adds \"New ring\". In those lists null removes the item; elsewhere null sets the field to none. Much shorter and faster than resending the whole setup.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "setup": {
          "type": "object",
          "description": "facecast-setup object, or with patch the changes only."
        },
        "patch": {
          "type": "boolean"
        },
        "replace": {
          "type": "boolean",
          "description": "Apply the setup exactly, discarding edits the user made since you read it."
        },
        "dry_run": {
          "type": "boolean"
        }
      },
      "required": [
        "setup"
      ]
    },
    "annotations": {
      "title": "Apply a setup",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "apply_setup"
    }
  },
  {
    "name": "render_frame",
    "description": "Renders the scene exactly as an export would (after waiting for models, fonts and media) and returns the image, so you can check your work. Default 960×540 JPEG at the playhead. times: up to 16 times rendered into one labelled contact sheet (cells default 480×270) — the fastest way to check an animation. camera \"view\" renders from the editor's current view instead of the timeline camera. format \"png\" for lossless; transparent implies png.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "time": {
          "type": "number"
        },
        "times": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "maxItems": 16
        },
        "width": {
          "type": "number",
          "description": "64–1920 (per cell for a contact sheet)"
        },
        "height": {
          "type": "number",
          "description": "64–1920"
        },
        "format": {
          "type": "string",
          "enum": [
            "jpeg",
            "png"
          ]
        },
        "camera": {
          "type": "string",
          "enum": [
            "timeline",
            "view"
          ]
        },
        "transparent": {
          "type": "boolean"
        }
      }
    },
    "annotations": {
      "title": "Render a frame",
      "readOnlyHint": true,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "render_frame",
      "timeout": 180000,
      "image": {
        "field": "image",
        "mime": "mime"
      }
    }
  },
  {
    "name": "set_playhead",
    "description": "Moves the playhead and/or starts or stops playback in the editor.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "time": {
          "type": "number"
        },
        "playing": {
          "type": "boolean"
        }
      }
    },
    "annotations": {
      "title": "Move the playhead",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "set_playhead"
    }
  },
  {
    "name": "set_object",
    "description": "Places a 3D object (by name): position [x, y, z] in scene units (y up, 0 = floor), rotation in degrees, uniform scale, visibility. With keyframe_at, the values are keyed at that time (animating the object); otherwise animated channels are keyed at the playhead and static ones change the base placement.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "object": {
          "type": "string"
        },
        "position": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 3,
          "maxItems": 3
        },
        "rotation": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 3,
          "maxItems": 3
        },
        "scale": {
          "type": "number"
        },
        "visible": {
          "type": "boolean"
        },
        "keyframe_at": {
          "type": "number"
        }
      },
      "required": [
        "object"
      ]
    },
    "annotations": {
      "title": "Place an object",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "set_object"
    }
  },
  {
    "name": "add_sample",
    "description": "Adds a built-in procedural model as another object (handheld, watch, speaker, dock), or with replace=true starts a new project from it with demo effects.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "sample": {
          "type": "string",
          "enum": [
            "handheld",
            "watch",
            "speaker",
            "dock"
          ]
        },
        "replace": {
          "type": "boolean"
        }
      },
      "required": [
        "sample"
      ]
    },
    "annotations": {
      "title": "Add a sample model",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "add_sample",
      "timeout": 90000
    }
  },
  {
    "name": "animate_insertion",
    "description": "Animates an object sliding into (mode \"insert\") or out of (\"remove\") another, from its current seated placement: it starts `distance` units away in `direction` and moves in between start and start+duration. Style \"approach\" comes in tilted, lines up, pauses and pushes in; \"straight\" slides in a line.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "object": {
          "type": "string"
        },
        "direction": {
          "type": "string",
          "enum": [
            "above",
            "front",
            "back",
            "left",
            "right",
            "below"
          ]
        },
        "distance": {
          "type": "number"
        },
        "start": {
          "type": "number"
        },
        "duration": {
          "type": "number"
        },
        "style": {
          "type": "string",
          "enum": [
            "approach",
            "straight"
          ]
        },
        "mode": {
          "type": "string",
          "enum": [
            "insert",
            "remove"
          ]
        }
      },
      "required": [
        "object",
        "start",
        "duration"
      ]
    },
    "annotations": {
      "title": "Animate an insertion",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "animate_insertion"
    }
  },
  {
    "name": "camera_move",
    "description": "Films a camera move as camera keys from start to start+duration, starting from the camera view at `start` (or from `from`). Kinds: orbit, push, pull, crane-up, crane-down, truck, reveal, close-up, follow, hold. focus: an object name, \"all\" (frame everything, tracking movement) or omitted. With clip, the range becomes a named scene (clip) viewers can play.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "orbit",
            "push",
            "pull",
            "crane-up",
            "crane-down",
            "truck",
            "reveal",
            "close-up",
            "follow",
            "hold"
          ]
        },
        "start": {
          "type": "number"
        },
        "duration": {
          "type": "number"
        },
        "focus": {
          "type": "string"
        },
        "amount": {
          "type": "number",
          "description": "0–1, strength (orbit: 30° + amount × 330°)"
        },
        "direction": {
          "type": "number",
          "enum": [
            1,
            -1
          ]
        },
        "ease": {
          "type": "string",
          "enum": [
            "linear",
            "easeIn",
            "easeOut",
            "easeInOut",
            "step"
          ]
        },
        "clip": {
          "type": "string"
        },
        "from": {
          "type": "object",
          "properties": {
            "position": {
              "type": "array",
              "items": {
                "type": "number"
              },
              "minItems": 3,
              "maxItems": 3
            },
            "target": {
              "type": "array",
              "items": {
                "type": "number"
              },
              "minItems": 3,
              "maxItems": 3
            },
            "fov": {
              "type": "number"
            }
          },
          "required": [
            "position",
            "target"
          ]
        }
      },
      "required": [
        "kind",
        "start",
        "duration"
      ]
    },
    "annotations": {
      "title": "Film a camera move",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "camera_move"
    }
  },
  {
    "name": "import_file",
    "description": "Reads a local file and opens it in the editor: 3D models (glb, gltf, obj, stl, step) are added as another object (mode \"replace\" makes it the only model), audio becomes the soundtrack, images/video/GIF/Lottie become a layer on the selected surface, fonts and HDR environments are added, .facecast opens the project.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string"
        },
        "mode": {
          "type": "string",
          "enum": [
            "add",
            "replace"
          ]
        }
      },
      "required": [
        "path"
      ]
    },
    "annotations": {
      "title": "Import a file",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "import_file",
      "timeout": 180000,
      "readFile": {
        "arg": "path",
        "maxMB": 200
      }
    }
  },
  {
    "name": "save_project",
    "description": "Saves the project as a .facecast file at a local path. for_viewer makes the copy for <facecast-viewer> pages (soundtrack delivery and compression). view_only (with for_viewer) locks it: it plays in viewers, but facecast will not open it for editing; domains optionally limits the sites it plays on. Without view_only, the project's own setting (Export → Visitors get) applies. Keep an editable save too.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string"
        },
        "for_viewer": {
          "type": "boolean"
        },
        "view_only": {
          "type": "boolean"
        },
        "domains": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "path"
      ]
    },
    "annotations": {
      "title": "Save the project",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "save_project",
      "timeout": 180000,
      "writeFile": {
        "arg": "path",
        "field": "data"
      }
    }
  },
  {
    "name": "export_html",
    "description": "Exports a single self-contained HTML file that plays the project in any browser, and writes it to a local path.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string"
        },
        "autoplay": {
          "type": "boolean"
        },
        "controls": {
          "type": "boolean"
        }
      },
      "required": [
        "path"
      ]
    },
    "annotations": {
      "title": "Export an HTML player",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "export_html",
      "timeout": 300000,
      "writeFile": {
        "arg": "path",
        "field": "html"
      }
    }
  },
  {
    "name": "export_video",
    "description": "Renders the timeline (or start–end) to a video or GIF file at a local path: mp4 (H.264), webm (VP9, full colour) or gif. Frame by frame, so it takes a while for long or large videos. The soundtrack is included in mp4/webm when the browser can encode it.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string"
        },
        "format": {
          "type": "string",
          "enum": [
            "mp4",
            "webm",
            "gif"
          ]
        },
        "width": {
          "type": "number"
        },
        "height": {
          "type": "number"
        },
        "fps": {
          "type": "number"
        },
        "start": {
          "type": "number"
        },
        "end": {
          "type": "number"
        },
        "quality": {
          "type": "string",
          "enum": [
            "standard",
            "high",
            "max"
          ]
        },
        "transparent": {
          "type": "boolean",
          "description": "webm and gif only"
        }
      },
      "required": [
        "path"
      ]
    },
    "annotations": {
      "title": "Export a video",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "export_media",
      "timeout": 120000,
      "writeFile": {
        "arg": "path",
        "field": "data"
      }
    }
  },
  {
    "name": "undo",
    "description": "Undoes (or with redo=true, redoes) the last change in the editor.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "redo": {
          "type": "boolean"
        }
      }
    },
    "annotations": {
      "title": "Undo / redo",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "undo"
    }
  }
];
/* TOOLS:END */

/**
 * Tools of the editor, run by relaying them to it. Each is plain data (name, description,
 * schema, hints) with a relay recipe: the editor command to call and what to do with local
 * files around it. A connected editor sends its own current list (POST /tools), so tools follow
 * the editor without updating this server; the list above is used until one connects.
 */
const NAME_RE = /^[a-z][a-z0-9_]{1,40}$/;
const OWN = new Set(['open_editor', 'batch']);

function relayTool(def) {
  const r = def.relay ?? {};
  if (!NAME_RE.test(def.name ?? '') || OWN.has(def.name) || !NAME_RE.test(r.command ?? '')) throw new Error(`bad tool definition: ${def.name}`);
  const field = (v) => (typeof v === 'string' && v ? v : null);
  const read = r.readFile && field(r.readFile.arg) ? { arg: r.readFile.arg, max: Math.min(1024, Number(r.readFile.maxMB) || 200) * 1048576 } : null;
  const write = r.writeFile && field(r.writeFile.arg) && field(r.writeFile.field) ? r.writeFile : null;
  const image = r.image && field(r.image.field) ? r.image : null;
  const timeout = Math.min(900_000, Math.max(5_000, Number(r.timeout) || 60_000));
  return {
    name: def.name,
    description: String(def.description ?? ''),
    inputSchema: def.inputSchema && typeof def.inputSchema === 'object' ? def.inputSchema : { type: 'object', properties: {} },
    annotations: { ...(def.annotations ?? {}), title: String(def.annotations?.title ?? def.name), openWorldHint: false },
    run: async (args = {}) => {
      const params = { ...args };
      let out = null;
      if (read) {
        const p = absPath(args[read.arg]);
        if (statSync(p).size > read.max) throw new Error(`Files over ${read.max / 1048576} MB are not supported.`);
        delete params[read.arg];
        params.name = basename(p);
        params.data = readFileSync(p);
      }
      if (write) {
        out = absPath(args[write.arg]);
        delete params[write.arg];
        params.file_name = basename(out);
      }
      const res = await call(r.command, params, timeout);
      const obj = res && typeof res === 'object' && !Array.isArray(res) && !Buffer.isBuffer(res) ? { ...res } : null;
      let message = null;
      if (obj && typeof obj.message === 'string') {
        message = obj.message;
        delete obj.message;
      }
      const note = outdatedNote();
      if (out && obj) {
        const data = obj[write.field];
        delete obj[write.field];
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, typeof data === 'string' ? data : bytes(data));
        const kb = statSync(out).size / 1024;
        const size = kb > 2048 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(0)} kB`;
        return text(`Wrote ${out}${message ? `: ${message}` : ''} (${size}).${note}`);
      }
      if (image && obj?.[image.field] !== undefined) {
        const img = { type: 'image', data: bytes(obj[image.field]).toString('base64'), mimeType: String(obj[image.mime] ?? 'image/png') };
        delete obj[image.field];
        delete obj[image.mime];
        return { content: [img, { type: 'text', text: (message ?? JSON.stringify(obj)) + note }] };
      }
      if (message !== null) return text(message + note);
      if (note && obj) obj.note = note.trim();
      return text(obj ?? res);
    },
  };
}

let relayed = DEFAULT_TOOLS.map(relayTool);
let catalogKey = JSON.stringify(DEFAULT_TOOLS);
const OPEN_EDITOR = {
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
    if (ok) return text(`Connected to the facecast editor${opened ? ' (opened in the browser)' : ''}. Next: get_scene, then get_setup_reference before editing.${outdatedNote()}`);
    return text(
      `The editor has not connected yet. Ask the user to open this link in Chrome, Edge or Firefox (allow local network access if the browser asks), then call open_editor again:\n${url}`,
    );
  },
};

const BATCH = {
  name: 'batch',
  description:
    'Runs several tools in one call, in order, and returns all their results (images included): e.g. apply_setup with patch, set_object, camera_move, then render_frame with times. Stops at the first error unless continue_on_error. Saves a round trip per step. render: true (or render_frame arguments, e.g. {"times": [0, 2, 4]}) adds a preview of the result at the end.',
  inputSchema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        items: { type: 'object', properties: { tool: { type: 'string' }, arguments: { type: 'object' } }, required: ['tool'] },
      },
      continue_on_error: { type: 'boolean' },
      render: { description: 'true, or render_frame arguments: a preview after the steps', anyOf: [{ type: 'boolean' }, { type: 'object' }] },
    },
    required: ['steps'],
  },
  run: async ({ steps, continue_on_error, render }) => {
    const content = [];
    let failed = 0;
    for (const [i, step] of (steps ?? []).entries()) {
      const tool = allTools().find((t) => t.name === step.tool && t.name !== 'batch');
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
    if (render && (!failed || continue_on_error)) {
      try {
        const r = await allTools().find((t) => t.name === 'render_frame').run(typeof render === 'object' ? render : { width: 640, height: 360 });
        for (const c of r.content) content.push(c.type === 'text' ? { type: 'text', text: `[preview] ${c.text}` } : c);
      } catch (e) {
        content.push({ type: 'text', text: `[preview] failed: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    return failed ? { content, isError: !continue_on_error } : { content };
  },
};

const allTools = () => [OPEN_EDITOR, ...relayed, BATCH];

// Hints for clients (the relayed tools bring their own).
OPEN_EDITOR.annotations = { title: 'Open the editor', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
BATCH.annotations = { title: 'Run several tools', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

/** Replaces the relayed tools with the list a connected editor sent. True when it changed. */
function setCatalog(list) {
  if (!Array.isArray(list) || !list.length || list.length > 100) throw new Error('bad tool list');
  const key = JSON.stringify(list);
  if (key === catalogKey) return false;
  relayed = list.map(relayTool);
  catalogKey = key;
  return true;
}

/** The editor knows the newest server version: an older server says so now and then. */
let latestVersion = VERSION;
let lastOutdatedNote = 0;
function newer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
function outdatedNote() {
  if (!newer(latestVersion, VERSION) || Date.now() - lastOutdatedNote < 10 * 60_000) return '';
  lastOutdatedNote = Date.now();
  return `\n(Tell the user: this facecast MCP server is version ${VERSION} and the editor has ${latestVersion}. It keeps working; to update, open Agent in the editor, download facecast.mcpb and install it.)`;
}

const INSTRUCTIONS = `facecast puts live visuals on the faces of 3D models (screens, LEDs, light rings) and animates objects and the camera.
Workflow: open_editor (if not connected) → get_scene → get_setup_reference → apply_setup / set_object / animate_insertion / camera_move → render_frame to check → save_project, export_html or export_video.
Work fast: edit with apply_setup patch:true (only the changes, addressed by name), check state with get_scene detail:"summary", check motion with one render_frame using times (a contact sheet), and chain steps with batch.
Every change is one undo step in the editor, and the user sees it live. The user can edit in the editor between your calls: results then list user_edits_since_last_command — build on those edits, never undo them unless asked. Keep existing surfaces unless asked; target mesh names from the parts table in get_scene.`;

// ---------------------------------------------------------------- MCP over stdio (JSON-RPC, one message per line)
function reply(id, result, error) {
  process.stdout.write(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }) + '\n');
}

let initialized = false;

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'notifications/initialized') initialized = true;
  if (id === undefined || id === null) return; // notification
  switch (method) {
    case 'initialize': {
      const want = params?.protocolVersion;
      protocol = PROTOCOLS.includes(want) ? want : PROTOCOLS[0];
      return reply(id, {
        protocolVersion: protocol,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'facecast', title: 'facecast editor', version: VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: allTools().map(({ name, description, inputSchema, annotations }) => ({ name, title: annotations.title, description, inputSchema, annotations })) });
    case 'tools/call': {
      const tool = allTools().find((t) => t.name === params?.name);
      if (!tool) return reply(id, undefined, { code: -32602, message: `Unknown tool: ${params?.name}` });
      try {
        // Long jobs (renders, exports, imports) report progress when the client asked for it.
        const token = params?._meta?.progressToken;
        const progress =
          token === undefined
            ? undefined
            : (done, total, message) =>
                process.stdout.write(
                  JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: done, ...(total ? { total } : {}), ...(message ? { message } : {}) } }) + '\n',
                );
        return reply(id, await requestContext.run({ progress }, () => tool.run(params.arguments ?? {})));
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      return reply(id, undefined, { code: -32601, message: `Method not found: ${method}` });
  }
}

port = await listen(FIRST_PORT);
savePairing();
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
