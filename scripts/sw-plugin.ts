import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Writes dist/sw.js after the build: a small service worker that makes the editor open
 * instantly on repeat visits and work offline.
 *
 * - The app shell (index.html, the entry script and stylesheet) is precached on install.
 * - Hashed files under assets/ are cached the first time they are used (immutable).
 * - Everything else (decoders, samples, the viewer scripts) is served from the cache and
 *   refreshed in the background.
 * - Navigations go to the network first so new releases show up, with the cache as a
 *   fallback when offline.
 */
export function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'facecast-sw',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          if (statSync(p).isDirectory()) walk(p);
          else files.push(relative(outDir, p).split('\\').join('/'));
        }
      };
      walk(outDir);
      const html = readFileSync(join(outDir, 'index.html'), 'utf8');
      // The shell: index.html plus the scripts and styles it references directly.
      const shell = ['./', ...[...html.matchAll(/(?:src|href)="\.?\/?((?:assets\/)[^"]+)"/g)].map((m) => `./${m[1]}`), './favicon.svg', './manifest.webmanifest'];
      const assets = files.filter((f) => f.startsWith('assets/')).map((f) => `./${f}`);
      const version = createHash('sha256').update(JSON.stringify([shell, assets, html])).digest('hex').slice(0, 12);
      const sw = `// Generated at build time by scripts/sw-plugin.ts.
const VERSION = ${JSON.stringify(version)};
const SHELL = ${JSON.stringify(shell)};
const ASSETS = new Set(${JSON.stringify(assets)}.map((p) => new URL(p, self.registration.scope).href));
const SHELL_CACHE = 'facecast-shell-' + VERSION;
const ASSET_CACHE = 'facecast-assets';
const FILE_CACHE = 'facecast-files';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('facecast-shell-') && key !== SHELL_CACHE) await caches.delete(key);
    // Drop hashed files from older releases.
    const assets = await caches.open(ASSET_CACHE);
    for (const req of await assets.keys()) if (!ASSETS.has(req.url)) await assets.delete(req);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok && url.pathname === new URL(self.registration.scope).pathname) (await caches.open(SHELL_CACHE)).put('./', res.clone());
        return res;
      } catch {
        return (await caches.match(req, { ignoreSearch: true, ignoreVary: true })) || (await caches.match('./', { ignoreVary: true })) || Response.error();
      }
    })());
    return;
  }
  if (ASSETS.has(url.href)) {
    event.respondWith((async () => {
      const hit = await caches.match(req, { ignoreVary: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) (await caches.open(ASSET_CACHE)).put(req, res.clone());
      return res;
    })());
    return;
  }
  // Other files: cached copy first, refreshed in the background.
  event.respondWith((async () => {
    const cache = await caches.open(FILE_CACHE);
    const hit = await cache.match(req, { ignoreVary: true });
    const update = fetch(req).then((res) => {
      if (res.ok && res.status === 200) cache.put(req, res.clone());
      return res;
    });
    if (hit) {
      event.waitUntil(update.catch(() => undefined));
      return hit;
    }
    return update;
  })());
});
`;
      writeFileSync(join(outDir, 'sw.js'), sw);
    },
  };
}
