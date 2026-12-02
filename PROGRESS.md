# Progress

## Done
- **M0 scaffold:** Vite/React/TS, R3F, Zustand, ESLint, Vitest, Playwright, CI and Pages workflows.
- **M1 import and view:** GLB/GLTF/OBJ/STL drag and drop, STEP through occt-import-js
  (lazy-loaded WASM), orbit and auto-frame, procedural softbox studio environment or
  custom HDRI, soft ground shadow, gradient/solid/transparent background, 3 procedural
  samples (handheld, watch, speaker) with demo Surfaces.
- **M2 selection:** welded adjacency graph, flood fill (clicked-face and neighbour modes),
  Shift adds, Alt/Ctrl removes, multi-mesh Surfaces, planar/box/cylindrical UVs with
  rotation, scale, offset and flip, overlay meshes offset along the normals,
  BVH-accelerated picking.
- **M3 content:** layer stack with blend modes and opacity; image, video
  (trim/loop/speed/start), GIF, Lottie; 12 generators including the UI mock and GLSL;
  emissive, glass, LCD/OLED/pixel looks; HDR-threshold bloom; 7 presets.
- **M4 timeline:** play/pause/scrub/loop, duration/fps, keyframes for visibility,
  opacity, emissive and generator params with easing; camera shots and keys; turntable;
  glTF clip playback.
- **M5 export:** MP4, WebM and PNG-zip offline rendering with presets, progress and
  cancel; PNG stills; GIF; GLB with baked surfaces; self-contained HTML viewer;
  `.facecast` projects; IndexedDB autosave.
- **M6 polish:** undo/redo, keyboard shortcuts, first-run guide, floating selection bar,
  presets, performance work.
- **Tests:** 49 unit tests (flood fill, UV projection, timeline/camera interpolation,
  project serialization, generators, media timing, keyframe editing) and 4 Playwright
  smoke tests (load, select → Surface → blink → render frames, HTML viewer export,
  project round trip).
- **README** with hero GIF and still rendered by the app, plus an editor screenshot.

- **Performance pass:** quality profiles, render on demand, on-demand shadows, lower
  DPR while orbiting, lazy BVH/zip, fixed narrow-screen layout and portrait framing.

- **Multiple objects:** add several 3D files or samples, transform and keyframe each,
  attach objects to one another so they move together, Surfaces on any object; works in
  the timeline, AI setup, HTML export and `<facecast-viewer>` (e2e test added).
- **Edit / Preview views:** a fast Edit view (no post-processing, lighter shadows and
  textures, about 2x the frame rate) and a full-quality Preview, switched in the top bar
  or with V.

- **Nine quick wins:**
  1. Anti-aliasing in Edit mode.
  2. A single first-load chunk.
  3. Offline service worker and web-app manifest.
  4. Move/rotate/scale handles and keyboard nudge.
  5. STEP import in a worker.
  6. Uploaded fonts.
  7. A poster saved in each `.facecast` file.
  8. **Soundtrack**: audio reactions, timeline waveform, audio in movie exports, and Embed / Link / Leave out delivery to viewers with automatic compression.
  9. Track-matte masks.
- **Pop-out windows** for the left panel, Inspector and Timeline (multi-monitor).
- **Staged loading** in `<facecast-viewer>` and HTML exports: poster, then the interactive model, then audio.
- **Insertion animations**, a floor grid with snapping, auto-key and motion paths.
- **Camera moves and clips** (orbit, push, crane, reveal, close-up, follow…), rendered per clip.
- **Docking example** (`public/samples/dock.facecast`, `docs/examples/dock.gif`), with a new charging dock sample model. It uses moves, camera clips and sound and is built by `scripts/examples/dock.mjs`. Example projects open from *Samples → Example projects*.
- **Local agents (MCP):** `mcp/facecast-mcp.mjs` lets any MCP client read and edit the open project. Its 14 tools cover setups, objects, insertion, camera moves, rendered frames, files from disk, saving and HTML export. The editor shows an **Agent** button with the connection status and the agent's activity, and builds a one-click **MCP Bundle (.mcpb)** for desktop chat apps.
- **Tests:** 102 unit tests and 19 Playwright tests.

## Verified manually (headless Chromium, software WebGL)
- MP4 (H.264) export decodes at the right size and duration; GIF has 45 frames; GLB and
  HTML viewer open; Lottie, GIF and MP4 layers render; STEP rounded cube imports;
  glTF clip plays with a Surface following the animated node; 389k-triangle STL picks.

## Published
- Live at https://wufferman.github.io/facecast/, deployed from `main` by GitHub Actions.

## Next (roadmap ideas)
- Per-layer transforms, spline camera paths, beat detection for keyframe snapping.
