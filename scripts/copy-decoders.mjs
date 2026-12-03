// Copies the glTF decoders shipped with three.js into public/decoders so the app
// serves them itself (no third-party CDN). They are only fetched when a Draco- or
// KTX2-compressed file is opened.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncMcpTools } from './sync-mcp-tools.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const libs = join(root, 'node_modules/three/examples/jsm/libs');
const out = join(root, 'public/decoders');
const files = {
  draco: ['draco/gltf/draco_decoder.js', 'draco/gltf/draco_decoder.wasm', 'draco/gltf/draco_wasm_wrapper.js'],
  basis: ['basis/basis_transcoder.js', 'basis/basis_transcoder.wasm'],
};
for (const [dir, list] of Object.entries(files)) {
  mkdirSync(join(out, dir), { recursive: true });
  for (const f of list) cpSync(join(libs, f), join(out, dir, f.split('/').pop()));
}
console.log('decoders copied to public/decoders');

syncMcpTools();
// The local-agent MCP server is served next to the app so the editor can offer it as a download.
cpSync(join(root, 'mcp/facecast-mcp.mjs'), join(root, 'public/facecast-mcp.mjs'));
