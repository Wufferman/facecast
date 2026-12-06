#!/usr/bin/env node
/**
 * facecast MCP server — lets a local AI agent (any MCP client) work directly in an open
 * facecast editor: read the scene, apply setups, move objects, film camera moves, render
 * frames to look at, import files and save projects.
 *
 * Zero dependencies; Node 18+.  Run:  node facecast-mcp.mjs [--url <editor url>] [--port <port>]
 *   --helper   run without an agent app (prints a link to open the editor), e.g. for sharing
 *              projects with people on the same network (see "sharing" below)
 *   --no-pair  only connect editors through the pairing link (see /pair below)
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
import { homedir, hostname, networkInterfaces } from 'node:os';
import dgram from 'node:dgram';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';

const VERSION = '1.0.0';
/** What this server can do beyond the basic bridge; the editor says what it can do in /hello. */
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// ---------------------------------------------------------------- options
const argv = process.argv.slice(2);
const opt = (name, env, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : process.env[env] || dflt;
};
const EDITOR_URL = new URL(opt('url', 'FACECAST_URL', 'https://wufferman.github.io/facecast/'));
const log = (...a) => console.error('[facecast-mcp]', ...a);
/** --helper: run without an agent app (sharing on the network, or to keep an editor connected). */
const HELPER = argv.includes('--helper');
/** --no-pair: the editor can't connect itself (only through the pairing link). */
const NO_PAIR = argv.includes('--no-pair') || process.env.FACECAST_NO_PAIR === '1';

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
/** Bytes from a result field (the editor sends them raw). */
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
  // The editor this server is for connects itself, without a link: it asks here, from its
  // own address (browsers set Origin; other sites are refused). So an installed extension or
  // a running helper is enough: nobody copies a link, and the editor reconnects later.
  if (url.pathname === '/pair' && req.method === 'GET') {
    let mine = false;
    try {
      mine = !!origin && new URL(origin).origin === EDITOR_URL.origin;
    } catch {
      mine = false;
    }
    if (NO_PAIR) return send(res, 403, { error: 'This facecast helper only connects through its link (--no-pair).' }, origin);
    if (!mine) return send(res, 403, { error: `This facecast helper is for ${EDITOR_URL.origin}.`, editor: EDITOR_URL.origin }, origin);
    return send(res, 200, { name: 'facecast-mcp', version: VERSION, port, token: TOKEN, mode: HELPER ? 'helper' : 'mcp' }, origin);
  }
  if (url.searchParams.get('token') !== TOKEN) return send(res, 403, { error: 'bad token — the pairing link is from an earlier run of facecast-mcp' }, origin);
  const tab = url.searchParams.get('tab') ?? '';

  if (url.pathname === '/hello' && req.method === 'GET') {
    if (activeTab && activeTab !== tab) dropTab('The editor was opened in another tab.');
    activeTab = tab;
    lastSeen = Date.now();
    const latest = url.searchParams.get('latest') ?? '';
    if (/^\d+\.\d+\.\d+$/.test(latest)) latestVersion = latest;
    for (const w of connectWaiters) w();
    log('editor connected');
    send(res, 200, { name: 'facecast-mcp', version: VERSION, mode: HELPER ? 'helper' : 'mcp' }, origin);
    if (share.on) pushState();
    return;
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
  if (url.pathname.startsWith('/share/') && (req.method === 'POST' || req.method === 'GET')) return void shareRoute(url, req, res, origin);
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
    const key = `${id}-${k}`;
    outBlobs.set(key, v);
    keys.push(key);
    sent[k] = { $blob: key };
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

// ---------------------------------------------------------------- sharing on the local network
/*
 * People on the same network can hand a project to each other and watch each other work.
 * Off until turned on in the editor. Helpers find each other with a small UDP announcement
 * (or are added by address) and talk HTTP on a network port. Nothing is readable without the
 * other person's OK: an offer only carries a title, and its data can be fetched with a secret
 * given to that one recipient; watching someone needs their OK and a token they issue.
 * Requests from web pages (with an Origin header, or without the x-facecast header) are refused.
 */
const SHARE_PORT = Number(opt('share-port', 'FACECAST_SHARE_PORT', '47640'));
const DISCOVERY_PORT = Number(opt('discovery-port', 'FACECAST_DISCOVERY_PORT', '47641'));
const MULTICAST = '239.255.71.64';
const SHARE_FILE = join(STATE_DIR, 'share.json');
const id16 = () => randomBytes(12).toString('base64url');
const str = (v, max = 80) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const share = (() => {
  let s = {};
  try {
    s = JSON.parse(readFileSync(SHARE_FILE, 'utf8')) ?? {};
  } catch {
    // first run
  }
  return {
    on: false,
    id: typeof s.id === 'string' && s.id.length >= 12 ? s.id : id16(),
    name: str(s.name) || str(hostname().replace(/\.local$/, '')) || 'facecast',
    lan: null,
    lanPort: 0,
    udp: null,
    timer: null,
    peers: new Map(), // id → { id, name, host, port, version, seen, manual }
    outOffers: new Map(), // offerId → { to, data, secret, mode, title, expires }
    inOffers: new Map(), // offerId → { from, title, size, mode, secret }
    requests: new Map(), // requestId → { from, kind: 'follow' | 'takeover', secret, token? }
    mine: new Map(), // requestId → { peer, kind, secret }
    followers: new Map(), // token → { peer }
    following: null, // { peer, token, abort, v, pv }
    live: { v: 0, pv: 0, doc: null, project: null, time: 0, playing: false, title: '' },
    liveWaiters: new Set(),
  };
})();

function saveShare() {
  try {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(SHARE_FILE, JSON.stringify({ id: share.id, name: share.name }), { mode: 0o600 });
  } catch {
    // not essential
  }
}

/** Events for the editor tab, delivered with its commands. Only the latest state/live is kept. */
function emit(ev) {
  if (ev.type === 'state' || ev.type === 'live') {
    const i = queue.findIndex((q) => q.event?.type === ev.type);
    if (i >= 0) queue.splice(i, 1);
  }
  queue.push({ event: ev });
  flush();
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.push({ address: a.address, broadcast: ip.map((b, i) => (b | (~mask[i] & 255)) & 255).join('.') });
    }
  }
  return out;
}

const online = (p) => p.manual || Date.now() - p.seen < 12_000;
function shareState() {
  const peer = (p) => ({ id: p.id, name: p.name, address: `${p.host}:${p.port}`, version: p.version, online: online(p) });
  return {
    type: 'state',
    on: share.on,
    id: share.id,
    name: share.name,
    addresses: share.on ? lanAddresses().map((a) => `${a.address}:${share.lanPort}`) : [],
    peers: [...share.peers.values()].filter((p) => online(p) || share.following?.peer === p).map(peer),
    incoming: [...share.inOffers].map(([id, o]) => ({ id, from: o.from.name, title: o.title, size: o.size, mode: o.mode })),
    requests: [...share.requests].map(([id, r]) => ({ id, from: r.from.name, kind: r.kind })),
    followers: [...share.followers].map(([token, f]) => ({ id: token.slice(0, 8), peer: f.peer.id, name: f.peer.name })),
    following: share.following ? { id: share.following.peer.id, name: share.following.peer.name } : null,
    waiting: [...share.mine.values()].map((m) => ({ peer: m.peer.name, kind: m.kind })),
  };
}
const pushState = () => emit(shareState());
const notice = (text, kind = 'info') => emit({ type: 'notice', text, kind });

const hostOf = (addr) => {
  const a = String(addr ?? '').replace(/^::ffff:/, '');
  return a.includes(':') ? `[${a}]` : a;
};

function upsertPeer(info, host, manual = false) {
  const id = str(info?.id, 40);
  const port = Number(info?.port);
  if (!id || id === share.id || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  let p = share.peers.get(id);
  const fresh = !p || p.host !== host || p.port !== port || p.name !== str(info.name);
  if (!p) {
    if (share.peers.size >= 64) return null;
    p = { id };
    share.peers.set(id, p);
  }
  Object.assign(p, { name: str(info.name) || 'someone', host, port, version: str(info.version, 16), seen: Date.now() });
  if (manual) p.manual = true;
  if (fresh) pushState();
  return p;
}

/** A request to another helper (JSON in, JSON or bytes out). */
async function peerFetch(peer, path, { method = 'GET', body, timeout = 10_000, signal } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop);
  try {
    return await fetch(`http://${peer.host}:${peer.port}${path}`, {
      method,
      headers: { 'x-facecast': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(t);
    signal?.removeEventListener('abort', stop);
  }
}
const me = () => ({ id: share.id, name: share.name, port: share.lanPort, version: VERSION });

function announce(bye = false) {
  if (!share.udp) return;
  const msg = Buffer.from(JSON.stringify({ facecast: 'share', ...me(), ...(bye ? { bye: true } : {}) }));
  const targets = new Set([MULTICAST, '255.255.255.255', '127.0.0.1', ...lanAddresses().map((a) => a.broadcast)]);
  for (const t of targets) share.udp.send(msg, DISCOVERY_PORT, t, () => undefined);
  // Forget people who went quiet.
  let gone = false;
  for (const [id, p] of share.peers) {
    if (!online(p) && share.following?.peer !== p && Date.now() - p.seen > 60_000) {
      share.peers.delete(id);
      gone = true;
    }
  }
  if (gone) pushState();
}

function onAnnounce(buf, rinfo) {
  let m;
  try {
    m = JSON.parse(buf.toString('utf8'));
  } catch {
    return;
  }
  if (m?.facecast !== 'share' || m.id === share.id) return;
  if (m.bye) {
    const p = share.peers.get(m.id);
    if (p && !p.manual) {
      p.seen = 0;
      pushState();
    }
    return;
  }
  upsertPeer(m, hostOf(rinfo.address));
}

function listenOn(srv, p, host, tries = 20) {
  return new Promise((ok, fail) => {
    const onError = (e) => {
      srv.off('listening', onListening);
      if (e.code === 'EADDRINUSE' && tries > 1) ok(listenOn(srv, p + 1, host, tries - 1));
      else fail(e);
    };
    const onListening = () => {
      srv.off('error', onError);
      ok(srv.address().port);
    };
    srv.once('error', onError);
    srv.once('listening', onListening);
    srv.listen(p, host);
  });
}

async function startShare(name) {
  if (str(name)) share.name = str(name);
  saveShare();
  if (share.on) {
    announce();
    return pushState();
  }
  share.lan = http.createServer((req, res) => void lanHandler(req, res).catch((e) => send(res, 500, { error: e.message })));
  share.lanPort = await listenOn(share.lan, SHARE_PORT, '0.0.0.0');
  try {
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('message', onAnnounce);
    await new Promise((ok, fail) => {
      udp.once('error', fail);
      udp.bind(DISCOVERY_PORT, () => {
        udp.off('error', fail);
        ok();
      });
    });
    udp.on('error', (e) => log('discovery:', e.message));
    udp.setBroadcast(true);
    try {
      udp.addMembership(MULTICAST);
      udp.setMulticastLoopback(true);
    } catch {
      // no multicast here: broadcast still works
    }
    share.udp = udp;
  } catch (e) {
    log(`network discovery is off (${e.message}); people can still be added by address`);
  }
  share.on = true;
  share.timer = setInterval(() => announce(), 3000);
  announce();
  log(`sharing on the network as "${share.name}" on port ${share.lanPort}`);
  pushState();
}

function stopShare() {
  if (!share.on) return pushState();
  announce(true);
  clearInterval(share.timer);
  share.udp?.close();
  share.udp = null;
  stopFollowing();
  share.lan?.closeAllConnections?.();
  share.lan?.close();
  share.lan = null;
  share.on = false;
  for (const w of share.liveWaiters) w();
  for (const m of [share.outOffers, share.inOffers, share.requests, share.mine, share.followers]) m.clear();
  share.live = { v: 0, pv: 0, doc: null, project: null, time: 0, playing: false, title: '' };
  pushState();
}

function stopFollowing(reason) {
  const f = share.following;
  if (!f) return;
  share.following = null;
  f.abort.abort();
  void peerFetch(f.peer, '/peer/unfollow', { method: 'POST', body: { token: f.token } }).catch(() => undefined);
  if (reason) notice(reason);
  emit({ type: 'follow-ended' });
  pushState();
}

function startFollowing(peer, token) {
  if (share.following) stopFollowing();
  const f = { peer, token, abort: new AbortController(), v: 0, pv: 0 };
  share.following = f;
  pushState();
  void (async () => {
    let fails = 0;
    while (share.following === f) {
      try {
        const r = await peerFetch(peer, `/peer/live?token=${encodeURIComponent(token)}&since=${f.v}`, { timeout: 35_000, signal: f.abort.signal });
        if (share.following !== f) return;
        if (r.status === 204) {
          fails = 0;
          continue;
        }
        if (r.status === 403 || r.status === 410) return stopFollowing(`${peer.name} stopped sharing with you.`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const m = await r.json();
        fails = 0;
        if (m.pv && m.pv !== f.pv) {
          const pr = await peerFetch(peer, `/peer/live-project?token=${encodeURIComponent(token)}`, { timeout: 300_000, signal: f.abort.signal });
          if (!pr.ok) throw new Error(`HTTP ${pr.status}`);
          const key = `share-${id16()}`;
          putOut(key, Buffer.from(await pr.arrayBuffer()));
          f.pv = m.pv;
          emit({ type: 'live-project', key, time: m.time, playing: m.playing, title: m.title, from: peer.name });
        }
        if (share.following !== f) return;
        emit({ type: 'live', doc: m.doc ?? null, time: m.time, playing: m.playing, from: peer.name });
        f.v = m.v;
      } catch {
        if (share.following !== f) return;
        if (++fails > 6) return stopFollowing(`Lost the connection to ${peer.name}.`);
        await sleep(500 * fails);
      }
    }
  })();
}

/** Bytes the editor fetches once (projects received from others); dropped after a while. */
function putOut(key, data) {
  outBlobs.set(key, data);
  setTimeout(() => outBlobs.delete(key), 10 * 60_000).unref?.();
}

const readJson = async (req, max = 64 * 1024) => {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
};

/** Requests from other people's helpers. */
async function lanHandler(req, res) {
  if (req.headers.origin || req.headers['x-facecast'] !== '1') return send(res, 403, { error: 'not a facecast helper' });
  const url = new URL(req.url ?? '/', 'http://x');
  const host = hostOf(req.socket.remoteAddress);
  const q = (k) => url.searchParams.get(k) ?? '';
  const body = req.method === 'POST' ? await readJson(req) : {};
  const from = body.from ? upsertPeer(body.from, host) : null;
  switch (url.pathname) {
    case '/peer/info':
      return send(res, 200, { facecast: 'share', ...me() });
    case '/peer/hello':
      upsertPeer(body, host);
      return send(res, 200, { facecast: 'share', ...me() });
    case '/peer/offer': {
      if (!from) return send(res, 400, { error: 'who are you?' });
      const offerId = str(body.offerId, 40);
      if (!offerId || share.inOffers.size >= 10) return send(res, 429, { error: 'busy' });
      const offer = { from, title: str(body.title) || 'a project', size: Number(body.size) || 0, mode: body.mode === 'handover' ? 'handover' : 'copy', secret: str(body.secret, 64) };
      // The answer to our own "may I take over?": no need to ask again.
      const mine = share.mine.get(str(body.takeover, 40));
      if (mine && mine.kind === 'takeover' && mine.peer.id === from.id) {
        share.mine.delete(str(body.takeover, 40));
        send(res, 202, {});
        return acceptOffer(offerId, offer);
      }
      share.inOffers.set(offerId, offer);
      pushState();
      return send(res, 202, {});
    }
    case '/peer/offer-data': {
      const o = share.outOffers.get(q('offer'));
      if (!o || o.secret !== q('secret')) return send(res, 404, { error: 'gone' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': o.data.length });
      return res.end(o.data);
    }
    case '/peer/offer-answer': {
      const o = share.outOffers.get(str(body.offerId, 40));
      if (!o || o.secret !== str(body.secret, 64)) return send(res, 404, { error: 'gone' });
      share.outOffers.delete(str(body.offerId, 40));
      send(res, 204);
      if (!body.accept) return notice(`${o.to.name} declined "${o.title}".`);
      notice(o.mode === 'handover' ? `${o.to.name} took over "${o.title}". You now watch them work.` : `${o.to.name} opened "${o.title}".`, 'success');
      if (o.mode === 'handover' && typeof body.token === 'string') {
        // The one who took over issued a token: watch them work from now on.
        startFollowing(o.to, str(body.token, 64));
      }
      return pushState();
    }
    case '/peer/follow-request':
    case '/peer/takeover': {
      if (!from) return send(res, 400, { error: 'who are you?' });
      const kind = url.pathname === '/peer/takeover' ? 'takeover' : 'follow';
      if (kind === 'takeover' && ![...share.followers.values()].some((f) => f.peer === from)) return send(res, 403, { error: 'not watching' });
      const requestId = str(body.requestId, 40);
      if (!requestId || share.requests.size >= 10) return send(res, 429, { error: 'busy' });
      share.requests.set(requestId, { from, kind, secret: str(body.secret, 64) });
      pushState();
      return send(res, 202, {});
    }
    case '/peer/follow-answer': {
      const m = share.mine.get(str(body.requestId, 40));
      if (!m || m.secret !== str(body.secret, 64)) return send(res, 404, { error: 'gone' });
      share.mine.delete(str(body.requestId, 40));
      send(res, 204);
      if (!body.accept) {
        notice(m.kind === 'takeover' ? `${m.peer.name} keeps editing for now.` : `${m.peer.name} declined.`);
        return pushState();
      }
      return startFollowing(m.peer, str(body.token, 64));
    }
    case '/peer/live': {
      const f = share.followers.get(q('token'));
      if (!f) return send(res, 410, { error: 'not shared' });
      const since = Number(q('since')) || 0;
      if (share.live.v <= since) {
        await new Promise((ok) => {
          const done = () => {
            clearTimeout(t);
            share.liveWaiters.delete(done);
            ok();
          };
          const t = setTimeout(done, 20_000);
          share.liveWaiters.add(done);
          req.on('close', done);
        });
        if (!share.followers.has(q('token'))) return send(res, 410, { error: 'not shared' });
        if (share.live.v <= since) return send(res, 204);
      }
      const l = share.live;
      return send(res, 200, { v: l.v, pv: l.pv, doc: l.doc, time: l.time, playing: l.playing, title: l.title });
    }
    case '/peer/live-project': {
      if (!share.followers.has(q('token')) || !share.live.project) return send(res, 410, { error: 'not shared' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': share.live.project.length });
      return res.end(share.live.project);
    }
    case '/peer/unfollow':
      if (share.followers.delete(str(body.token, 64))) pushState();
      return send(res, 204);
    default:
      return send(res, 404, { error: 'not found' });
  }
}

async function acceptOffer(offerId, o) {
  try {
    const r = await peerFetch(o.from, `/peer/offer-data?offer=${encodeURIComponent(offerId)}&secret=${encodeURIComponent(o.secret)}`, { timeout: 600_000 });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const key = `share-${id16()}`;
    putOut(key, Buffer.from(await r.arrayBuffer()));
    // Handing over: the sender watches us from now on.
    let token;
    if (o.mode === 'handover') {
      token = id16() + id16();
      share.followers.set(token, { peer: o.from });
      if (share.following?.peer === o.from) {
        share.following.abort.abort();
        share.following = null;
      }
    }
    await peerFetch(o.from, '/peer/offer-answer', { method: 'POST', body: { from: me(), offerId, secret: o.secret, accept: true, token } });
    emit({ type: 'open', key, title: o.title, mode: o.mode, from: o.from.name });
  } catch (e) {
    notice(`Could not receive "${o.title}" from ${o.from.name}: ${e.message}`, 'error');
  }
  pushState();
}

/** "192.168.1.20:47640", "host.local", "[fe80::1]:47640" or "fe80::1" → { host, port }. */
function parseAddress(text) {
  let m = /^\[([0-9a-fA-F:.%\w]+)\](?::(\d{1,5}))?$/.exec(text);
  if (m) return { host: `[${m[1]}]`, port: Number(m[2] ?? SHARE_PORT) };
  m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(text);
  if (m) return { host: m[1], port: Number(m[2] ?? SHARE_PORT) };
  if (/^[0-9a-fA-F:]+$/.test(text) && text.includes(':')) return { host: `[${text}]`, port: SHARE_PORT };
  return null;
}

/** Requests from this computer's editor tab (already checked: token, origin, tab). */
async function shareRoute(url, req, res, origin) {
  const ok = (body = {}) => send(res, 200, body, origin);
  const fail = (status, error) => send(res, status, { error }, origin);
  const q = (k) => url.searchParams.get(k) ?? '';
  const peerById = (id) => share.peers.get(String(id));
  try {
    switch (url.pathname) {
      case '/share/state':
        return ok(shareState());
      case '/share/config': {
        const b = await readJson(req);
        if (b.on) await startShare(b.name);
        else stopShare();
        return ok(shareState());
      }
      case '/share/add': {
        if (!share.on) return fail(409, 'Turn sharing on first.');
        const b = await readJson(req);
        const target = parseAddress(str(b.address, 100));
        if (!target) return fail(400, 'Use an address like 192.168.1.20:47640.');
        const r = await peerFetch(target, '/peer/hello', { method: 'POST', body: me(), timeout: 5000 }).catch(() => null);
        const info = r?.ok ? await r.json() : null;
        if (info?.facecast !== 'share') return fail(404, `No facecast helper with sharing on at ${target.host}:${target.port}.`);
        const p = upsertPeer(info, target.host, true);
        if (!p) return fail(400, 'That is this computer.');
        return ok(shareState());
      }
      case '/share/send': {
        const to = peerById(q('peer'));
        if (!to) return fail(404, 'That person is no longer nearby.');
        const data = await readBody(req);
        const offerId = id16();
        const secret = id16() + id16();
        const mode = q('mode') === 'handover' ? 'handover' : 'copy';
        const title = str(q('title')) || 'a project';
        share.outOffers.set(offerId, { to, data, secret, mode, title });
        setTimeout(() => share.outOffers.delete(offerId), 15 * 60_000).unref?.();
        const r = await peerFetch(to, '/peer/offer', { method: 'POST', body: { from: me(), offerId, secret, mode, title, size: data.length, takeover: q('takeover') || undefined } }).catch(() => null);
        if (!r || r.status !== 202) {
          share.outOffers.delete(offerId);
          return fail(502, `${to.name} did not take the offer${r ? ` (HTTP ${r.status})` : ''}.`);
        }
        return ok({ sent: true });
      }
      case '/share/answer': {
        const b = await readJson(req);
        const o = share.inOffers.get(str(b.id, 40));
        if (!o) return fail(404, 'That offer is gone.');
        share.inOffers.delete(str(b.id, 40));
        if (b.accept) void acceptOffer(str(b.id, 40), o);
        else {
          void peerFetch(o.from, '/peer/offer-answer', { method: 'POST', body: { from: me(), offerId: str(b.id, 40), secret: o.secret, accept: false } }).catch(() => undefined);
          pushState();
        }
        return ok();
      }
      case '/share/follow':
      case '/share/takeover': {
        const b = await readJson(req);
        const kind = url.pathname === '/share/takeover' ? 'takeover' : 'follow';
        const peer = kind === 'takeover' ? share.following?.peer : peerById(b.peer);
        if (!peer) return fail(404, kind === 'takeover' ? 'You are not watching anyone.' : 'That person is no longer nearby.');
        const requestId = id16();
        const secret = id16() + id16();
        const r = await peerFetch(peer, kind === 'takeover' ? '/peer/takeover' : '/peer/follow-request', { method: 'POST', body: { from: me(), requestId, secret } }).catch(() => null);
        if (!r || r.status !== 202) return fail(502, `${peer.name} could not be asked${r ? ` (HTTP ${r.status})` : ''}.`);
        share.mine.set(requestId, { peer, kind, secret });
        pushState();
        return ok();
      }
      case '/share/request-answer': {
        const b = await readJson(req);
        const id = str(b.id, 40);
        const r = share.requests.get(id);
        if (!r) return fail(404, 'That request is gone.');
        share.requests.delete(id);
        let token;
        if (b.accept && r.kind === 'follow') {
          token = id16() + id16();
          share.followers.set(token, { peer: r.from });
        }
        // A take-over is answered by handing the project over (the editor sends it with takeover=id).
        if (!(b.accept && r.kind === 'takeover')) {
          await peerFetch(r.from, '/peer/follow-answer', { method: 'POST', body: { from: me(), requestId: id, secret: r.secret, accept: !!b.accept, token } }).catch(() => undefined);
        }
        pushState();
        return ok({ takeover: b.accept && r.kind === 'takeover' ? { peer: r.from.id, requestId: id } : null });
      }
      case '/share/unfollow':
        stopFollowing();
        return ok();
      case '/share/stop-follower': {
        const b = await readJson(req);
        for (const [token, f] of share.followers) if (token.startsWith(str(b.id, 16))) share.followers.delete(token);
        for (const w of share.liveWaiters) w();
        pushState();
        return ok();
      }
      case '/share/live': {
        // The current project as JSON (no media), with the playhead: for those watching.
        const b = await readJson(req, 16 * 1024 * 1024);
        const l = share.live;
        if (typeof b.doc === 'string') l.doc = b.doc;
        l.time = Number(b.time) || 0;
        l.playing = !!b.playing;
        l.title = str(b.title);
        l.v++;
        for (const w of share.liveWaiters) w();
        return ok({ watching: share.followers.size });
      }
      case '/share/live-project': {
        // The whole project with its media, when that changed (a model or video was added).
        const l = share.live;
        l.project = await readBody(req);
        l.doc = null;
        l.time = Number(q('time')) || 0;
        l.playing = q('playing') === '1';
        l.title = str(q('title'));
        l.pv = ++l.v;
        for (const w of share.liveWaiters) w();
        return ok({ watching: share.followers.size });
      }
      default:
        return fail(404, 'not found');
    }
  } catch (e) {
    return fail(e.status ?? 500, e.message);
  }
}

// ---------------------------------------------------------------- tools
let protocol = PROTOCOLS[PROTOCOLS.length - 1];
/**
 * Results as text only. JSON objects are not also sent as structuredContent: that is the same
 * data again, useful to programs validating against an output schema (none here), and an agent
 * app that showed the model both would pay for every result twice.
 */
const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t) }] });
const num = { type: 'number' };
const vec3 = { type: 'array', items: num, minItems: 3, maxItems: 3 };
const EASES = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step'];
const absPath = (p) => resolve(process.cwd(), String(p));

/** The first free "name_vN.ext" next to a file (v2 after an unversioned name). */
function nextVersion(path) {
  const ext = extname(path);
  const stem = path.slice(0, path.length - ext.length);
  const m = /^(.*)_v(\d+)$/.exec(stem);
  const base = m ? m[1] : stem;
  for (let n = m ? Number(m[2]) + 1 : 2; ; n++) {
    const candidate = `${base}_v${n}${ext}`;
    if (!existsSync(candidate)) return candidate;
  }
}

/* TOOLS:BEGIN — generated from src/agent/tools.json by scripts/sync-mcp-tools.mjs; do not edit here. */
const DEFAULT_TOOLS = [
  {
    "name": "get_scene",
    "description": "The current project: its setup JSON (the facecast-setup format: surfaces and their layers, objects, part materials, rigs (moving and stretching parts), scenes, camera, timeline), a text table of the model parts (one line each: name, triangles, center, size, facing shares, and the file colour and part material where there are any), what the user has selected, the playhead, the soundtrack and the editor camera view. Fields at their default values (see get_setup_reference) are left out of the setup, and keyframes without \"ease\" use easeInOut. Every read returns a version. After your first read, pass it as since: you get only \"changes\" since then, as a patch in the apply_setup patch format (your own commands are already counted, so it shows what the user changed; null = nothing), and model \"unchanged\" unless the 3D files changed. detail \"summary\" returns only names (objects, surfaces → layers, scenes). parts: false leaves out the parts table; a string keeps only parts whose name contains it.",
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
        },
        "since": {
          "type": "string",
          "description": "The version of your last get_scene: return only the changes since then."
        },
        "surfaces": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Only these Surfaces in the setup (big projects)"
        },
        "layers": {
          "type": "boolean",
          "description": "false: layers by name and kind only"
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
    "description": "The reference for the facecast-setup format. Without topics: every field, scenes, camera and a one-line index of the generators (layer kinds). Ask in the same call for what you will use: topics with the generator kinds whose parameters you need and \"composing\" (layout units, motion presets, recipes) before building screens, \"materials\" (what parts are made of) and \"rigs\" (moving and stretching parts) before using those; \"all\" for everything. Read it before apply_setup.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topics": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Generator kinds whose parameters you need (e.g. \"label\", \"shape\", \"icon\"), \"composing\" (layout units, motion presets, recipes), \"materials\", \"rigs\", \"touch\", \"screen\" (captions and HUD over the frame), \"lighting\" (presets, key and extra lights), \"tips\", or \"all\". Without: the format and a one-line index of generators."
        }
      }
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
    "name": "brief",
    "description": "The Guide the user fills in the editor: what to make (story, length, formats, look and brand), their 3D files and reference images with what each one is, the answers to your questions, and what is still missing. Read it first when the user points you to the Guide. Before building, check it against what you need (purpose and audience, scenes and captions, which file or part is which, colours, timing, formats); ask about what is missing or ambiguous instead of guessing: ask puts short questions in the editor (options for obvious choices, why when it helps) and opens the Guide for the user; wait (s, up to 600) waits for the answers. images: true (or ids) shows the reference images on one numbered sheet. add: a 3D file's id puts it in the scene (object, position, rotation, scale, parent, visible place it).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "images": {
          "description": "true, or the ids of reference images to show",
          "anyOf": [
            {
              "type": "boolean"
            },
            {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          ]
        },
        "ask": {
          "type": "array",
          "maxItems": 8,
          "items": {
            "type": "object",
            "properties": {
              "question": {
                "type": "string"
              },
              "why": {
                "type": "string"
              },
              "options": {
                "type": "array",
                "items": {
                  "type": "string"
                },
                "maxItems": 6
              }
            },
            "required": [
              "question"
            ]
          }
        },
        "wait": {
          "type": "number",
          "description": "Seconds to wait for answers (0–600)"
        },
        "add": {
          "type": "string",
          "description": "Id of a 3D file in the Guide to put in the scene"
        },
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
        "parent": {
          "type": "string"
        },
        "visible": {
          "type": "boolean"
        }
      }
    },
    "annotations": {
      "title": "Read the Guide, ask the user",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "brief",
      "timeout": 660000,
      "image": {
        "field": "image",
        "mime": "mime"
      }
    }
  },
  {
    "name": "apply_setup",
    "description": "Changes the open project as one undo step. Send only what changes (patch): lists of named things (surfaces, layers, objects, materials, rigs, scenes) are objects keyed by name — {\"surfaces\": {\"Screen\": {\"layers\": {\"Title\": {\"params\": {\"text\": \"Hello\"}}, \"Old glow\": null, \"New ring\": {\"kind\": \"shape\", ...}}}}} updates Title, removes \"Old glow\" and adds \"New ring\"; \"$order\": [names] reorders a list. In those lists null removes the item; elsewhere null sets the field to none. Fields you leave out are kept. Lists keyed by name are always read as a patch; patch: true also makes other partial setups one. A whole setup (lists as arrays, the format get_scene returns) is applied as the changes you made compared with what you last read, on top of the project as it is now: the user's edits in the editor are kept (kept_user_changes) and fields you both changed are listed in conflicts; replace: true applies it exactly instead. Prefer patches: much shorter and faster than whole setups. Returns a summary, errors (nothing applied) and automatic adjustments. Use dry_run to only check.",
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
        },
        "check": {
          "type": "boolean",
          "description": "Default true: after the edit, report problems inspect finds on the Surfaces you changed (cut-off, tiny, low-contrast or hidden text, layers drawing nothing)"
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
    "name": "inspect",
    "description": "Measures what a render would show, as text — use it instead of screenshots to check layout and motion. Per time: the camera; each object's place in the frame (% of the frame), scene box, and whether it is cut off, out of frame, below the floor or overlapping another; each Surface's place on screen, angle to the camera, size in px at 1080p and what hides it; each layer's box on its Surface (%), opacity, how much the layers above cover it, and for text its size on screen, contrast and whether it runs off an edge; layers not showing and why; the floor, horizon band and background edges (a floor colour that shows as a band, a cyclorama or ground object ending inside the frame). Then a list of problems. times: up to 16 moments — later ones list only what changed, so motion reads as a short log. surfaces: only these Surfaces' layers. Render a frame afterwards only to judge looks (colours, style).",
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
        "surfaces": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Surface names to detail (default: all in view)"
        },
        "aspect": {
          "type": "number",
          "description": "Frame width / height (default 16/9)"
        },
        "camera": {
          "description": "\"timeline\" (default), \"view\" (the editor's view), a pose {position, target, fov, roll} or {frame: [object or Surface names], from: [x,y,z] direction, padding}: looks from there without changing the timeline; the pose used is returned (keep it as a shot)",
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "timeline",
                "view"
              ]
            },
            {
              "type": "object"
            }
          ]
        }
      }
    },
    "annotations": {
      "title": "Inspect the layout",
      "readOnlyHint": true,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "inspect",
      "timeout": 180000
    }
  },
  {
    "name": "render_frame",
    "description": "Renders the scene exactly as an export would (after waiting for models, fonts and media) and returns the image, so you can judge how it looks. For positions, sizes, overlaps, cut-off or hidden content and motion, inspect is cheaper and more exact. Default 960×540 JPEG at the playhead. times: up to 16 times rendered into one labelled contact sheet (cells default 480×270) — the fastest way to check an animation. zoom: an object or Surface name (followed at every time) or [x, y, w, h] in % of the frame: renders that region at full detail (up to 4×) in each image — for judging text, colour and fine detail in small cells. edit: an edit list by name (a storyboard of its cuts, or times within it). camera: \"view\" for the editor's view, a pose, or {frame: [names]} to fit them, without touching the timeline. format \"png\" for lossless; transparent implies png.",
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
          "description": "\"timeline\" (default), \"view\" (the editor's view), a pose {position, target, fov, roll} or {frame: [object or Surface names], from: [x,y,z] direction, padding}: looks from there without changing the timeline; the pose used is returned (keep it as a shot)",
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "timeline",
                "view"
              ]
            },
            {
              "type": "object"
            }
          ]
        },
        "transparent": {
          "type": "boolean"
        },
        "surface": {
          "type": "string",
          "description": "A Surface's name: its content flat and head-on (default 512 px long side) instead of the 3D view — the cheapest way to judge how a screen's design looks"
        },
        "edit": {
          "type": "string",
          "description": "An edit list (cut-down) by name: times count from its start; default one frame from the middle of each cut, at its size"
        },
        "zoom": {
          "description": "Close-up of part of the frame: an object or Surface name, or [x, y, w, h] in % of the frame",
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "array",
              "items": {
                "type": "number"
              },
              "minItems": 4,
              "maxItems": 4
            }
          ]
        },
        "compare": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 2,
          "maxItems": 2,
          "description": "Two times: how much the frames differ, as text (e.g. a loop's first and last frame)"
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
    "name": "animate_explode",
    "description": "Keys several objects apart along an axis (explode) or together (assemble), one after another: an exploded view in one call. Each part's assembled place is where it is at that moment; keys inside its move are replaced. With group, its members ordered along the axis (the furthest moves furthest). Positions are in each object's parent space.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "objects": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Object names, in move order."
        },
        "group": {
          "type": "string",
          "description": "Or a group: all its objects."
        },
        "axis": {
          "description": "\"x\", \"-z\", \"up\", \"front\", \"left\"… or [x, y, z] (default up).",
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "array",
              "items": {
                "type": "number"
              }
            }
          ]
        },
        "distance": {
          "type": "number",
          "description": "Step between parts (scene units, default 0.3): d, 2d, 3d… or, with spread \"center\", around the middle part."
        },
        "distances": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "description": "Or one distance per part."
        },
        "spread": {
          "type": "string",
          "enum": [
            "line",
            "center"
          ]
        },
        "order": {
          "type": "string",
          "enum": [
            "given",
            "axis"
          ]
        },
        "mode": {
          "type": "string",
          "enum": [
            "explode",
            "assemble"
          ]
        },
        "start": {
          "type": "number"
        },
        "duration": {
          "type": "number",
          "description": "Seconds per part (default 1)."
        },
        "stagger": {
          "type": "number",
          "description": "Seconds between part starts (default 0)."
        },
        "ease": {
          "type": "string",
          "description": "Any ease name (default easeInOut)."
        },
        "overshoot": {
          "type": "boolean",
          "description": "Settle with a little overshoot (ease backOut)."
        }
      }
    },
    "annotations": {
      "title": "Explode or assemble objects",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "animate_explode"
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
    "description": "Reads a local file and opens it in the editor: 3D models (glb, gltf, obj, stl, step) are added as another object (mode \"replace\" makes it the only model; object, position, rotation, scale, parent, visible place it in the same call), audio becomes the soundtrack, images/video/GIF/Lottie/SVG become a layer (surface + layer: on that Surface, as that layer, or swapping the media of an existing layer of that name; otherwise on the selected surface), fonts are added and their \"font\" value returned, .srt / .vtt subtitles become the captions (burned in unless burn_in: false), HDR environments are added, .facecast opens the project.",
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
        },
        "surface": {
          "type": "string",
          "description": "Media: the Surface to put it on"
        },
        "layer": {
          "type": "string",
          "description": "Media: the layer's name (an existing one gets the new media)"
        },
        "object": {
          "type": "string",
          "description": "3D: name for the new object"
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
        "parent": {
          "type": "string"
        },
        "visible": {
          "type": "boolean"
        },
        "burn_in": {
          "type": "boolean",
          "description": "Subtitles (.srt / .vtt): draw them into the picture (default true)"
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
    "name": "add_font",
    "description": "Adds a font to the project by name, for text, label and UI mock layers: family is a Google Fonts name (e.g. \"Oswald\", \"Noto Sans\"; downloaded whole from the Google Fonts collection: a variable font brings every weight, a static family the files nearest weights), or url is a .ttf/.otf/.woff/.woff2 file. Returns the \"font\" value to set on layers. A local font file: import_file.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "family": {
          "type": "string",
          "description": "Google Fonts family name"
        },
        "url": {
          "type": "string",
          "description": "Instead of family: a font file URL"
        },
        "weights": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "description": "Static families: the weights wanted (default [400, 700]); variable fonts have all"
        },
        "italic": {
          "type": "boolean",
          "description": "The italic style instead of upright"
        }
      }
    },
    "annotations": {
      "title": "Add a font",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": true
    },
    "relay": {
      "command": "add_font",
      "timeout": 60000
    }
  },
  {
    "name": "read_project",
    "description": "Reads another .facecast file without opening it: its setup (compact, like get_scene), objects and assets. The open project is not touched.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "description": "Local path of the .facecast file."
        },
        "surfaces": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Only these surfaces (others are listed by name)."
        },
        "layers": {
          "type": "boolean",
          "description": "false: layer names only."
        }
      },
      "required": [
        "path"
      ]
    },
    "annotations": {
      "title": "Read another project",
      "readOnlyHint": true,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "read_project",
      "timeout": 120000,
      "readFile": {
        "arg": "path",
        "maxMB": 500
      }
    }
  },
  {
    "name": "copy_surface",
    "description": "Copies layers of a surface in another .facecast file into a surface here (new ids, one undo step), bringing their media and fonts. time_offset moves them in time; clip keeps only [start, end] of the source (seconds, before the offset); layers picks some by name (\"*\" wildcards or /regex/). A screen surface is created if missing; other targets must exist.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "description": "Local path of the source .facecast file."
        },
        "surface": {
          "type": "string",
          "description": "Surface name in the source file."
        },
        "to_surface": {
          "type": "string",
          "description": "Surface here (default: the same name)."
        },
        "layers": {
          "description": "Layer names, patterns or /regex/ (default: all).",
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          ]
        },
        "time_offset": {
          "type": "number",
          "description": "Seconds added to every time."
        },
        "clip": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 2,
          "maxItems": 2,
          "description": "[start, end] of the source timeline to keep."
        },
        "mode": {
          "type": "string",
          "enum": [
            "append",
            "replace"
          ],
          "description": "append (default, on top) or replace the target's layers."
        }
      },
      "required": [
        "path",
        "surface"
      ]
    },
    "annotations": {
      "title": "Copy layers from another project",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "copy_surface",
      "timeout": 120000,
      "readFile": {
        "arg": "path",
        "maxMB": 500
      }
    }
  },
  {
    "name": "transform_layers",
    "description": "Moves, scales and time-shifts many layers of a surface at once, keyframes and motion pivots included (one undo step). Positions are % of the canvas; scale [sx, sy] is about origin (default [50, 50]) and also scales w/h; size multiplies size and stroke width.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "surface": {
          "type": "string"
        },
        "layers": {
          "description": "Layer names, patterns (\"*[quick]*\") or /regex/ (default: all).",
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          ]
        },
        "move": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 2,
          "maxItems": 2,
          "description": "[dx, dy] in % of the canvas."
        },
        "scale": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 2,
          "maxItems": 2,
          "description": "[sx, sy] for positions (and w, h)."
        },
        "origin": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 2,
          "maxItems": 2
        },
        "size": {
          "type": "number",
          "description": "Multiplies size and stroke width."
        },
        "time_shift": {
          "type": "number",
          "description": "Seconds added to spans, keyframes and media starts."
        }
      },
      "required": [
        "surface"
      ]
    },
    "annotations": {
      "title": "Transform many layers",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "transform_layers"
    }
  },
  {
    "name": "place_on_mesh",
    "description": "Where a point lands on a Surface's canvas: canvas x/y (%) and the layer rotation that makes a scene direction read as up there, so a logo on a turned or curved part comes out right the first time. Give point [x, y, z] (scene units, e.g. from get_scene boxes) or frame [x, y] (% of the frame from the top-left, as in render_frame and inspect: \"click to place\"). up: the scene direction that should read as up in the content (default world up; on faces looking up or down, away from the default camera). Also returns the canvas short side in scene units there (to size the layer) and warns when the point is off the canvas, the canvas is mirrored or stretched. layer: also sets that layer's x, y and rotation (a key at time if they are animated).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "surface": {
          "type": "string",
          "description": "Surface name (on a model, not a screen Surface)."
        },
        "point": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 3,
          "maxItems": 3,
          "description": "A point in the scene (scene units); the nearest point on the Surface is used."
        },
        "frame": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 2,
          "maxItems": 2,
          "description": "Instead of point: a spot in the frame, % from the top-left."
        },
        "up": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "minItems": 3,
          "maxItems": 3,
          "description": "Scene direction that should read as up in the content (default [0, 1, 0])."
        },
        "time": {
          "type": "number",
          "description": "Seconds (default: the playhead); objects may move."
        },
        "aspect": {
          "type": "number",
          "description": "With frame: frame aspect width/height (default 16/9), as in inspect."
        },
        "layer": {
          "type": "string",
          "description": "A layer on the Surface to move there (sets x, y and rotation)."
        }
      },
      "required": [
        "surface"
      ]
    },
    "annotations": {
      "title": "Place on a Surface",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "place_on_mesh"
    }
  },
  {
    "name": "save_project",
    "description": "Saves the project as a .facecast file at a local path. for_viewer makes the copy for <facecast-viewer> pages (soundtrack delivery and compression). view_only (with for_viewer) locks it: it plays in viewers, but facecast will not open it for editing; domains optionally limits the sites it plays on. Without view_only, the project's own setting (Export → Visitors get) applies. Keep an editable save too. with_history saves a .facecast-history file instead: the project plus its history (who changed what), which opens with that history; plain .facecast files never include it.",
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
        },
        "with_history": {
          "type": "boolean"
        },
        "new_version": {
          "type": "boolean",
          "description": "Save next to path as name_v2, _v3… instead of overwriting"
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
    "description": "Renders the timeline (or start–end, or a clip) to a video or GIF file at a local path: mp4 (H.264), webm (VP9, full colour) or gif. clip: one clip (named scene) by name; clips: true (every clip) or a list of names renders each as its own file next to path, named <path>-<clip>.<ext>. edit: an edit list (cut-down, see the setup's \"edits\") by name, rendered at its size; edits: true (all) or a list of names, each its own file. Frame by frame, so long or large videos take a while: background: true returns at once and export_status reports progress, waits for it or cancels it. The soundtrack is included in mp4/webm when the browser can encode it.",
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
        },
        "clip": {
          "type": "string",
          "description": "A clip (named scene) to render instead of start–end"
        },
        "clips": {
          "description": "true: every clip, or a list of clip names — each its own file",
          "anyOf": [
            {
              "type": "boolean"
            },
            {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          ]
        },
        "edit": {
          "type": "string",
          "description": "An edit list (cut-down) to render instead of start–end"
        },
        "edits": {
          "description": "true: every edit list, or a list of names — each its own file",
          "anyOf": [
            {
              "type": "boolean"
            },
            {
              "type": "array",
              "items": {
                "type": "string"
              }
            }
          ]
        },
        "background": {
          "type": "boolean",
          "description": "Return at once; follow with export_status"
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
      "background": true,
      "timeout": 120000,
      "writeFile": {
        "arg": "path",
        "field": "data"
      }
    }
  },
  {
    "name": "export_stills",
    "description": "Writes still images (hero frames for review) into a folder: by default one per scene, at its middle (at \"start\" or \"end\" for those), or one per time in times. 1920×1080 PNG unless asked; camera as in render_frame.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "dir": {
          "type": "string",
          "description": "Folder to write into"
        },
        "times": {
          "type": "array",
          "items": {
            "type": "number"
          },
          "maxItems": 50
        },
        "at": {
          "type": "string",
          "enum": [
            "start",
            "middle",
            "end"
          ]
        },
        "width": {
          "type": "number"
        },
        "height": {
          "type": "number"
        },
        "format": {
          "type": "string",
          "enum": [
            "png",
            "jpeg"
          ]
        },
        "transparent": {
          "type": "boolean"
        },
        "camera": {
          "description": "\"timeline\" (default), \"view\" (the editor's view), a pose {position, target, fov, roll} or {frame: [object or Surface names], from: [x,y,z] direction, padding}: looks from there without changing the timeline; the pose used is returned (keep it as a shot)",
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "timeline",
                "view"
              ]
            },
            {
              "type": "object"
            }
          ]
        }
      },
      "required": [
        "dir"
      ]
    },
    "annotations": {
      "title": "Export stills",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "export_stills",
      "timeout": 600000,
      "writeFiles": {
        "arg": "dir",
        "field": "files"
      }
    }
  },
  {
    "name": "export_captions",
    "description": "Writes the project's subtitles (setup \"captions\") as an SRT or WebVTT file (by the path's extension, .srt or .vtt) for sound-off delivery next to a video. edit: an edit list by name, with the cues moved to where its cuts play. Burned-in captions (captions.burnIn) are drawn into renders and exports instead.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string"
        },
        "edit": {
          "type": "string",
          "description": "Time the cues for this edit list"
        }
      },
      "required": [
        "path"
      ]
    },
    "annotations": {
      "title": "Export subtitles",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "export_captions",
      "timeout": 30000,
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
  },
  {
    "name": "get_history",
    "description": "Lists the project's history like a git log, newest first: each entry's id, time, author (the user, you the agent, the AI setup dialog, or someone on the network), message and what changed. Use the ids with revert_change.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 300,
          "description": "How many entries (default 30)."
        }
      }
    },
    "annotations": {
      "title": "Read the history",
      "readOnlyHint": true,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    },
    "relay": {
      "command": "get_history"
    }
  },
  {
    "name": "revert_change",
    "description": "Takes back one history entry. mode 'revert' (default) undoes just that entry's change and keeps everything done after it, like git revert (later edits to the same values win and are listed). mode 'restore' makes the whole project exactly as it was after that entry. Both add a new entry, so nothing is lost.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "The entry id from get_history."
        },
        "mode": {
          "type": "string",
          "enum": [
            "revert",
            "restore"
          ]
        }
      },
      "required": [
        "id"
      ]
    },
    "annotations": {
      "title": "Take back a change",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": false
    },
    "relay": {
      "command": "revert_change"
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
const OWN = new Set(['open_editor', 'batch', 'export_status']);

function relayTool(def) {
  const r = def.relay ?? {};
  if (!NAME_RE.test(def.name ?? '') || OWN.has(def.name) || !NAME_RE.test(r.command ?? '')) throw new Error(`bad tool definition: ${def.name}`);
  const field = (v) => (typeof v === 'string' && v ? v : null);
  const read = r.readFile && field(r.readFile.arg) ? { arg: r.readFile.arg, max: Math.min(1024, Number(r.readFile.maxMB) || 200) * 1048576 } : null;
  const write = r.writeFile && field(r.writeFile.arg) && field(r.writeFile.field) ? r.writeFile : null;
  // Several files into a folder: the result's field is [{ name, data }].
  const writeMany = r.writeFiles && field(r.writeFiles.arg) && field(r.writeFiles.field) ? r.writeFiles : null;
  const image = r.image && field(r.image.field) ? r.image : null;
  const timeout = Math.min(900_000, Math.max(5_000, Number(r.timeout) || 60_000));
  return {
    name: def.name,
    description: String(def.description ?? ''),
    inputSchema: def.inputSchema && typeof def.inputSchema === 'object' ? def.inputSchema : { type: 'object', properties: {} },
    annotations: { ...(def.annotations ?? {}), title: String(def.annotations?.title ?? def.name), openWorldHint: false },
    run: async (args = {}) => {
      // Long exports can run as a job: the call returns at once, export_status follows it.
      if (r.background === true && args.background === true) {
        const { background: _, ...rest } = args;
        return startJob(def.name, () => runNow(rest));
      }
      const { background: _, ...rest } = args;
      return runNow(rest);
    },
  };
  async function runNow(args) {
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
      // A new version next to the file instead of overwriting it: Teaser.facecast → Teaser_v2.facecast.
      if (params.new_version) out = nextVersion(out);
      delete params.new_version;
      params.file_name = basename(out);
    }
    let dir = null;
    if (writeMany) {
      dir = absPath(args[writeMany.arg]);
      delete params[writeMany.arg];
    }
    const res = await call(r.command, params, timeout);
    const obj = res && typeof res === 'object' && !Array.isArray(res) && !Buffer.isBuffer(res) ? { ...res } : null;
    let message = null;
    if (obj && typeof obj.message === 'string') {
      message = obj.message;
      delete obj.message;
    }
    const note = outdatedNote();
    if (out && obj && Array.isArray(obj.files)) {
      // One file per part (each clip of an export): next to the given path, named after it.
      const dir = dirname(out);
      mkdirSync(dir, { recursive: true });
      const names = [];
      for (const f of obj.files) {
        const name = basename(String(f.name));
        writeFileSync(join(dir, name), bytes(f.data));
        names.push(`${name} (${(statSync(join(dir, name)).size / 1048576).toFixed(1)} MB)`);
      }
      return text(`Wrote ${names.length} files to ${dir}: ${names.join(', ')}${message ? `. ${message}` : ''}.${note}`);
    }
    if (out && obj) {
      const data = obj[write.field];
      delete obj[write.field];
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, typeof data === 'string' ? data : bytes(data));
      const kb = statSync(out).size / 1024;
      const size = kb > 2048 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(0)} kB`;
      return text(`Wrote ${out}${message ? `: ${message}` : ''} (${size}).${note}`);
    }
    if (dir && obj && Array.isArray(obj[writeMany.field])) {
      mkdirSync(dir, { recursive: true });
      const names = [];
      for (const f of obj[writeMany.field]) {
        const name = basename(String(f.name));
        writeFileSync(join(dir, name), bytes(f.data));
        names.push(name);
      }
      return text(`Wrote ${names.length} file${names.length === 1 ? '' : 's'} to ${dir}: ${names.join(', ')}${message ? `. ${message}` : ''}.${note}`);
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
  }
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
    // An editor tab that is already open reconnects by itself within seconds (after the agent
    // app restarted this server, it is still backing off): give it that time instead of opening
    // another tab, so tabs don't pile up.
    if (await waitForEditor(Math.min(8, Math.max(0, wait_seconds)) * 1000)) return text(`Connected to the facecast editor that was already open. Next: get_scene, then get_setup_reference before editing.${outdatedNote()}`);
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
    'Runs several tools in one call, in order, and returns all their results (images included): e.g. apply_setup with patch, set_object, camera_move, then render_frame with times. Stops at the first error unless continue_on_error. Saves a round trip per step. atomic: true makes all steps one undo step and one history entry, and undoes them all if a step fails. inspect: true (or inspect arguments, e.g. {"times": [0, 2, 4]}) adds measurements of the result at the end (text: placement, what is cut off, hidden or hard to read); render: true (or render_frame arguments) adds a preview image.',
  inputSchema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        items: { type: 'object', properties: { tool: { type: 'string' }, arguments: { type: 'object' } }, required: ['tool'] },
      },
      continue_on_error: { type: 'boolean' },
      atomic: { type: 'boolean', description: 'One undo step; all or nothing' },
      inspect: { description: 'true, or inspect arguments: measurements after the steps', anyOf: [{ type: 'boolean' }, { type: 'object' }] },
      render: { description: 'true, or render_frame arguments: a preview after the steps', anyOf: [{ type: 'boolean' }, { type: 'object' }] },
    },
    required: ['steps'],
  },
  run: async ({ steps, continue_on_error, render, inspect, atomic }) => {
    const content = [];
    let failed = 0;
    const grouped = !!atomic;
    if (grouped) await call('undo_group', { phase: 'begin', label: `Batch: ${(steps ?? []).map((s) => s.tool).join(', ')}`.slice(0, 80) });
    for (const [i, step] of (steps ?? []).entries()) {
      const tool = allTools().find((t) => t.name === step.tool && t.name !== 'batch');
      const head = `[${i + 1}] ${step.tool}`;
      try {
        if (!tool) throw new Error(`Unknown tool: ${step.tool}`);
        const r = await tool.run(step.arguments ?? {});
        // A setup that was not applied (errors listed) is a failed step, not a result to build on.
        const first = r.content?.[0]?.type === 'text' ? r.content[0].text : '';
        if (r.isError || (step.tool === 'apply_setup' && !step.arguments?.dry_run && /^\{"applied":false/.test(first))) throw new Error(first || 'failed');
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
    if (grouped) {
      const rollback = failed > 0 && !continue_on_error;
      try {
        const r = await call('undo_group', { phase: rollback ? 'rollback' : 'end' });
        if (r?.rolled_back) content.push({ type: 'text', text: 'Rolled back: the project is as it was before the batch.' });
      } catch (e) {
        content.push({ type: 'text', text: `atomic: could not close the group: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    // Measurements first (text), then the picture.
    const inspector = allTools().find((t) => t.name === 'inspect');
    if (inspect && inspector && (!failed || continue_on_error)) {
      try {
        const r = await inspector.run(typeof inspect === 'object' ? inspect : {});
        for (const c of r.content) content.push(c.type === 'text' ? { type: 'text', text: `[inspect] ${c.text}` } : c);
      } catch (e) {
        content.push({ type: 'text', text: `[inspect] failed: ${e instanceof Error ? e.message : String(e)}` });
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

// ---------------------------------------------------------------- background jobs
/** Exports started with background: true, newest last. */
const jobs = new Map();
let jobSeq = 0;
const resultText = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

function startJob(tool, run) {
  const id = `job${++jobSeq}`;
  const job = { id, tool, started: Date.now(), ended: 0, done: 0, total: 0, message: '', state: 'running', result: '', waiters: new Set() };
  jobs.set(id, job);
  const progress = (done, total, message) => {
    job.done = done;
    if (total) job.total = total;
    if (message) job.message = message;
  };
  requestContext
    .run({ progress }, run)
    .then(
      (r) => {
        job.state = r?.isError ? 'failed' : 'done';
        job.result = resultText(r);
      },
      (e) => {
        const msg = e instanceof Error ? e.message : String(e);
        job.state = /cancel/i.test(msg) ? 'cancelled' : 'failed';
        job.result = msg;
      },
    )
    .finally(() => {
      job.ended = Date.now();
      for (const w of [...job.waiters]) w();
    });
  return text(`Started ${tool} as ${id} in the background. Follow it with export_status (wait_seconds waits for it to finish). Edits and renders are refused until it is done; reading the scene still works.`);
}

function jobText(j) {
  const secs = ((j.ended || Date.now()) - j.started) / 1000;
  if (j.state === 'running') {
    if (!j.total) return `${j.id} (${j.tool}): starting, ${secs.toFixed(0)} s so far.`;
    const share = j.done / j.total;
    const left = share > 0.02 ? ` about ${Math.round((secs / share) * (1 - share))} s left;` : '';
    return `${j.id} (${j.tool}): running, ${j.done} of ${j.total} frames (${Math.round(share * 100)}%), ${secs.toFixed(0)} s so far,${left} ${j.message}`.replace(/[,;] *$/, '.');
  }
  return `${j.id} (${j.tool}): ${j.state} after ${secs.toFixed(0)} s. ${j.result}`;
}

const EXPORT_STATUS = {
  name: 'export_status',
  description:
    'Follows background exports (export_video with background: true): frames done, time so far and left, then the files written or the error. job: which one (default the latest); wait_seconds (up to 50): wait for it to finish before answering; cancel: true stops it.',
  inputSchema: {
    type: 'object',
    properties: {
      job: { type: 'string' },
      wait_seconds: { type: 'number' },
      cancel: { type: 'boolean' },
    },
  },
  annotations: { title: 'Export status', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  run: async ({ job, wait_seconds = 0, cancel = false } = {}) => {
    if (!jobs.size) return text('No background exports in this session. Start one with export_video and background: true.');
    const j = job ? jobs.get(String(job)) : [...jobs.values()].at(-1);
    if (!j) throw new Error(`No job "${job}". Jobs: ${[...jobs.keys()].join(', ')}`);
    if (cancel && j.state === 'running') await call('cancel_export', {}, 10_000);
    const wait = (cancel ? 10 : Math.min(50, Math.max(0, Number(wait_seconds) || 0))) * 1000;
    if (j.state === 'running' && wait)
      await new Promise((ok) => {
        const done = () => {
          clearTimeout(timer);
          j.waiters.delete(done);
          ok();
        };
        const timer = setTimeout(done, wait);
        j.waiters.add(done);
      });
    const others = [...jobs.values()].filter((x) => x !== j && x.state === 'running');
    return text([jobText(j), ...others.map(jobText)].join('\n'));
  },
};

const allTools = () => [OPEN_EDITOR, ...relayed, BATCH, EXPORT_STATUS];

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
Workflow: open_editor (if not connected) → get_scene → get_setup_reference (with topics: the layer kinds you will use, and "composing" for screens) → apply_setup / set_object / animate_insertion / camera_move → inspect to check → save_project, export_html or export_video (clips: true renders each clip as its own file; background: true plus export_status for long renders).
Work fast and lean: read the whole project once, then call get_scene with since: <the version it returned> to get only what changed. Edit with apply_setup patches (only the changes, lists keyed by name), never by resending the whole setup. apply_setup reports problems on the Surfaces you changed (check); read its adjusted and errors: they say what was misspelled or changed and how to fix it. Check placement and motion with inspect (text: where everything is in the frame and on its Surface, what is cut off, hidden, covered, too small or low in contrast; with times it reads as a log of what moves) instead of screenshots; use render_frame only to judge looks: with surface for one screen's design flat (cheapest), with times for a contact sheet. Chain steps with batch.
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

if (HELPER) {
  const link = pairingUrl();
  console.log(`facecast helper ${VERSION} is running. Open the editor with this link (once; it reconnects by itself later):\n${link}\nStop it with Ctrl+C.`);
  if (!argv.includes('--no-open')) openInBrowser(link);
  process.on('SIGINT', () => {
    stopShare();
    setTimeout(() => process.exit(0), 100);
  });
}

let buffer = '';
if (!HELPER) process.stdin.setEncoding('utf8');
if (!HELPER) process.stdin.on('data', (chunk) => {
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
if (!HELPER) process.stdin.on('end', () => process.exit(0));
