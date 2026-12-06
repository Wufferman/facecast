import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import catalog from '../src/agent/tools.json';
import { BUNDLE_TOOLS } from '../src/agent/mcpb';
import { MCP_SERVER_VERSION, isNewer } from '../src/agent/version';
// @ts-expect-error plain JS build script
import { withTools } from '../scripts/sync-mcp-tools.mjs';

const server = readFileSync(new URL('../mcp/facecast-mcp.mjs', import.meta.url), 'utf8');

describe('facecast-mcp tools', () => {
  it('the editor knows the version of the server it ships', () => {
    expect(/const VERSION = '([^']+)'/.exec(server)?.[1]).toBe(MCP_SERVER_VERSION);
  });

  it("the server's built-in tool list is the editor's (run npm run build:viewer to sync)", () => {
    expect(withTools(server, catalog.tools)).toBe(server);
  });

  it('every relayed tool is well formed and listed in the bundle manifest', () => {
    for (const t of catalog.tools) {
      expect(t.name).toMatch(/^[a-z][a-z0-9_]{1,40}$/);
      expect(t.relay.command).toMatch(/^[a-z][a-z0-9_]{1,40}$/);
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe('object');
      expect(typeof t.annotations.title).toBe('string');
    }
    expect(BUNDLE_TOOLS.map((t) => t.name)).toEqual(['open_editor', ...catalog.tools.map((t) => t.name), 'batch', 'export_status']);
  });

  it('compares versions', () => {
    expect(isNewer('0.4.0', '0.3.0')).toBe(true);
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('0.3.9', '0.4.0')).toBe(false);
  });
});
