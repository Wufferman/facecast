/**
 * The newest facecast-mcp this editor ships (mcp/facecast-mcp.mjs, served next to the app).
 * A connected server that is older is offered an update; a test keeps the two in step.
 */
export const MCP_SERVER_VERSION = '0.8.1';

/** True when version a is newer than b (major.minor.patch). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
