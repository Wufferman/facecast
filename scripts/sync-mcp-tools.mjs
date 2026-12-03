// Copies the editor's tool list (src/agent/tools.json) into the MCP server as the list it offers
// before an editor connects. A connected editor sends its own list, so this only matters for
// the first moments of a session; tests check that the two agree.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BEGIN = '/* TOOLS:BEGIN';
const END = '/* TOOLS:END */';

/** The server source with its built-in tool list replaced by `tools`. */
export function withTools(server, tools) {
  const a = server.indexOf(BEGIN);
  const b = server.indexOf(END);
  if (a < 0 || b < a) throw new Error('facecast-mcp.mjs has no TOOLS:BEGIN/END markers');
  const head = server.slice(a, server.indexOf('\n', a) + 1);
  return `${server.slice(0, a)}${head}const DEFAULT_TOOLS = ${JSON.stringify(tools, null, 2)};\n${server.slice(b)}`;
}

export function syncMcpTools() {
  const file = join(root, 'mcp/facecast-mcp.mjs');
  const server = readFileSync(file, 'utf8');
  const { tools } = JSON.parse(readFileSync(join(root, 'src/agent/tools.json'), 'utf8'));
  const next = withTools(server, tools);
  if (next !== server) {
    writeFileSync(file, next);
    console.log('mcp/facecast-mcp.mjs: tool list updated from src/agent/tools.json');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) syncMcpTools();
