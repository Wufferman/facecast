import { exportGlb } from './glb';
import { useDoc } from '../state/store';
import { fontAssetIds } from '../content/fonts';
import { engine } from '../three/engine';
import type { Doc } from '../types';
import { docForViewer, viewerAssetBlob } from '../actions';

export interface ViewerPayload {
  doc: Doc;
  /** Width/height of each Surface's UV region, used to size its canvas. */
  aspects: Record<string, number>;
  /** Asset id → data URL. */
  assets: Record<string, string>;
  options: { autoplay: boolean; controls: boolean; branding: boolean };
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

let runtimeCache: string | null = null;
async function loadRuntime(): Promise<string> {
  if (runtimeCache) return runtimeCache;
  const res = await fetch(`${import.meta.env.BASE_URL}facecast-runtime.js`);
  if (!res.ok) throw new Error('Viewer runtime not found (run "npm run build:viewer")');
  runtimeCache = await res.text();
  return runtimeCache;
}

/** Builds a single self-contained HTML file: runtime + GLB + surfaces + assets inline. */
export async function exportHtmlViewer(opts: ViewerPayload['options']): Promise<Blob> {
  const doc = structuredClone(docForViewer(useDoc.getState().doc));
  const glb = await exportGlb(0, { bake: false });
  const usedAssets = new Set(doc.surfaces.flatMap((s) => s.layers.map((l) => l.assetId).filter(Boolean) as string[]));
  if (doc.scene.hdri) usedAssets.add(doc.scene.hdri);
  for (const id of fontAssetIds(doc.surfaces)) usedAssets.add(id);
  if (doc.audio?.assetId) usedAssets.add(doc.audio.assetId);
  const assets: Record<string, string> = {};
  for (const id of usedAssets) {
    const blob = await viewerAssetBlob(doc, id);
    if (blob) assets[id] = await blobToDataUrl(blob);
  }
  // The viewer does not need triangle lists — the GLB already contains the overlay meshes.
  for (const s of doc.surfaces) s.parts = s.parts.map((p) => ({ meshKey: p.meshKey, triangles: [] }));
  // Part materials are in the GLB too; the player only needs their values and keys.
  if (doc.materials) doc.materials = doc.materials.map((m) => ({ ...m, parts: [] }));
  // Rigs find their meshes in the GLB (extras.rigIds, object roots).
  if (doc.rigs) doc.rigs = doc.rigs.map((r) => ({ ...r, parts: [] }));
  doc.assets = doc.assets.filter((a) => usedAssets.has(a.id));
  // The GLB already contains every object; don't ship model files twice.
  if (doc.model?.kind === 'file') doc.model = { ...doc.model, assetId: '' };
  doc.objects = doc.objects.map((o) => (o.source.kind === 'file' ? { ...o, source: { ...o.source, assetId: '' } } : o));
  const aspects: Record<string, number> = {};
  for (const s of doc.surfaces) aspects[s.id] = engine.surfaceVisual(s.id)?.aspect ?? 1;
  // The soundtrack goes after the start-up script, so the viewer runs while the rest of the page downloads.
  const audioId = doc.audio?.assetId;
  const lateAudio = audioId ? assets[audioId] : undefined;
  if (audioId) delete assets[audioId];
  // A small still goes first: something to look at while the model streams in.
  const still = engine.exporting ? null : await engine.capturePoster().catch(() => null);
  const poster = still ? await blobToDataUrl(still) : null;
  const payload: ViewerPayload = { doc, aspects, assets, options: opts };
  const runtime = (await loadRuntime()).replace(/<\/script/gi, '<\\/script');
  const json = JSON.stringify(payload).replace(/</g, '\\u003c');
  const bg = doc.scene.background === 'transparent' ? 'transparent' : doc.scene.color2;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(doc.name)} — facecast</title>
<style>
html,body{margin:0;height:100%;background:${bg};overflow:hidden;font:13px system-ui,sans-serif;color:#e6e9f0}
#facecast{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}
.fc-bar{position:absolute;left:12px;bottom:12px;display:flex;gap:8px;align-items:center}
.fc-bar button{background:#000c;color:#fff;border:1px solid #fff3;border-radius:16px;padding:6px 12px;cursor:pointer;}
.fc-bar button.on{background:#fff;color:#111}
.fc-brand{position:absolute;right:12px;bottom:12px;color:#fff8;text-decoration:none;font-size:11px}
.fc-loading{position:absolute;inset:0;display:grid;place-items:center;color:#fff8}
.fc-poster{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;transition:opacity .4s}
</style>
</head>
<body>
<canvas id="facecast"></canvas>
${poster ? `<img class="fc-poster" id="facecast-poster" alt="" src="${poster}">` : '<div class="fc-loading" id="facecast-loading">Loading…</div>'}
<script type="application/json" id="facecast-data">${json}</script>
<script type="text/plain" id="facecast-model">${toBase64(glb)}</script>
<script>${runtime}</script>
<script>FacecastViewer.mount(document.getElementById('facecast'));</script>${lateAudio ? `\n<script type="text/plain" id="facecast-audio" data-asset="${audioId}">${lateAudio}</script>` : ''}
</body>
</html>`;
  return new Blob([html], { type: 'text/html' });
}
