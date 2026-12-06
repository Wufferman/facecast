/**
 * Builds an MCP Bundle (.mcpb): a zip with manifest.json and the facecast MCP server, which
 * desktop apps that support bundles install in one step (open or drop the file). The bundle
 * points at the editor it was downloaded from; the app can change that in its settings.
 */
import { zipSync, strToU8 } from 'fflate';

const SERVER_FILE = 'facecast-mcp.mjs';

/** Tool names and short descriptions shown by the installing app (mcp/facecast-mcp.mjs has the full schemas). */
export const BUNDLE_TOOLS: { name: string; description: string }[] = [
  { name: 'open_editor', description: 'Open the facecast editor in the browser and connect to it' },
  { name: 'get_scene', description: 'Read the project (full or a quick summary), its model parts and the selection' },
  { name: 'get_setup_reference', description: 'Reference for the facecast-setup format' },
  { name: 'brief', description: 'Read the Guide (story, 3D files, reference images) and ask the user questions in the editor' },
  { name: 'apply_setup', description: 'Change surfaces, layers, scenes, timeline and look (whole setup or a patch by name)' },
  { name: 'inspect', description: 'Measure the layout as text: framing, facing, hidden or cut-off parts, layer boxes, text size and contrast, over time' },
  { name: 'render_frame', description: 'Render a frame, or a contact sheet of several, as an image' },
  { name: 'set_playhead', description: 'Move the playhead, play or pause' },
  { name: 'set_object', description: 'Place or keyframe a 3D object' },
  { name: 'add_sample', description: 'Add a built-in sample model' },
  { name: 'animate_insertion', description: 'Animate an object into or out of another' },
  { name: 'animate_explode', description: 'Explode or assemble several objects along an axis, with a stagger' },
  { name: 'camera_move', description: 'Film a camera move, optionally as a clip' },
  { name: 'import_file', description: 'Open a model, audio, image or font file from disk' },
  { name: 'add_font', description: 'Add a font by Google Fonts name or URL' },
  { name: 'read_project', description: 'Read another .facecast file (setup, objects, assets) without opening it' },
  { name: 'copy_surface', description: 'Copy layers from a surface in another .facecast file, with their media, shifted or clipped in time' },
  { name: 'transform_layers', description: 'Move, scale and time-shift many layers at once' },
  { name: 'place_on_mesh', description: 'Find where a scene point lands on a Surface canvas, and its rotation' },
  { name: 'save_project', description: 'Save the project as a .facecast file' },
  { name: 'export_html', description: 'Export a single-file HTML player' },
  { name: 'export_video', description: 'Render an MP4, WebM or GIF file' },
  { name: 'export_stills', description: 'Write still images, one per scene or per time' },
  { name: 'export_captions', description: 'Write the subtitles as an SRT or WebVTT file' },
  { name: 'undo', description: 'Undo or redo the last change' },
  { name: 'get_history', description: 'Read the history: who changed what, when' },
  { name: 'revert_change', description: 'Take back one change (keeping later work) or go back to a version' },
  { name: 'batch', description: 'Run several tools in one call' },
  { name: 'export_status', description: 'Follow, wait for or cancel a background export' },
];

export function bundleManifest(editorUrl: string, version: string) {
  return {
    manifest_version: '0.2',
    name: 'facecast',
    display_name: 'facecast',
    version,
    description: 'Lets the assistant work directly in the facecast editor: live visuals on 3D models, object and camera animation, rendered previews.',
    long_description:
      'facecast puts live, animated content on the faces of 3D models (screens, LEDs, light rings) and animates objects and the camera. With this extension the assistant opens the editor in your browser, reads the project, applies changes you see live (each one undoable), renders frames to check its work, imports files and saves projects.',
    author: { name: 'facecast contributors', url: 'https://github.com/Wufferman/facecast' },
    homepage: editorUrl,
    repository: { type: 'git', url: 'https://github.com/Wufferman/facecast' },
    license: 'MIT',
    keywords: ['3d', 'animation', 'motion graphics', 'product visuals'],
    server: {
      type: 'node',
      entry_point: `server/${SERVER_FILE}`,
      mcp_config: {
        command: 'node',
        args: [`\${__dirname}/server/${SERVER_FILE}`, '--url', '${user_config.editor_url}'],
      },
    },
    tools: BUNDLE_TOOLS,
    user_config: {
      editor_url: {
        type: 'string',
        title: 'Editor address',
        description: 'The facecast editor to open, e.g. a local copy at http://localhost:5173/',
        default: editorUrl,
        required: false,
      },
    },
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18.0.0' } },
  };
}

export function buildBundle(server: string, editorUrl: string, version: string): Uint8Array {
  return zipSync({
    'manifest.json': strToU8(JSON.stringify(bundleManifest(editorUrl, version), null, 2)),
    [`server/${SERVER_FILE}`]: strToU8(server),
  });
}

/** Fetches the server published next to the app and bundles it for this editor. */
export async function downloadBundle(): Promise<Blob> {
  const base = new URL(import.meta.env.BASE_URL, location.href).href;
  const res = await fetch(`${base}${SERVER_FILE}`);
  if (!res.ok) throw new Error(`Could not load ${SERVER_FILE} (HTTP ${res.status})`);
  const server = await res.text();
  const version = /const VERSION = '([^']+)'/.exec(server)?.[1] ?? '1.0.0';
  return new Blob([buildBundle(server, base, version) as BlobPart], { type: 'application/zip' });
}
