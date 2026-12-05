# Decisions

Choices made while building facecast, and why. Newest last.

## Stack
- **TypeScript + Vite + React + three.js via @react-three/fiber / drei + Zustand**, as specified.
  TypeScript is pinned to 6.0.x because typescript-eslint does not support 7.x yet.
- **Plain CSS with variables instead of Tailwind.** One small stylesheet keeps the
  dependency list short and the look consistent; the UI is mostly dense form controls.
- **zundo** (temporal middleware for Zustand) for undo/redo. Edits within 500 ms are
  coalesced into one undo step so slider drags and typing don't flood the history.

## Architecture
- **Imperative engine, thin React layer.** The 3D scene (model, overlays, compositors,
  stage, post-processing) lives in a plain `Engine` class. React components only mount
  it and forward events. The same code drives the live preview, the offline exporter and
  the standalone HTML viewer runtime, which is what makes exports match the preview.
- **Document vs. assets.** The undoable document is plain JSON. Binary assets (model
  files, images, video) are kept in a separate blob store and referenced by id, so undo
  history stays cheap and project files can store media uncompressed.
- **Meshes are identified by traversal index (`meshKey`).** Loading the same file always
  gives the same order, so Surfaces survive save/load without needing stable names.
- **Model normalisation.** Models are scaled to a bounding radius of 1 and placed on the
  floor (y = 0) by parent groups; the original meshes are never modified. Lighting,
  shadows, camera framing and overlay offsets can then use fixed values. A Z-up toggle
  handles CAD/STL files.

## Selection and UVs
- **Vertex welding by quantised position** before building triangle adjacency, so
  non-indexed STL/OBJ files still form connected regions.
- **Two flood-fill modes:** compare with the clicked triangle (flat panels; predictable)
  or with the neighbour (follows gentle curvature, stops at creases). Default is the
  former with a 12° tolerance.
- **Planar UVs use the area-weighted average normal** as the plane normal, and project
  world-up onto the plane as the image's up direction (or "away from camera" for face-up
  panels). Upright screens therefore show upright content without manual rotation.
  Principal-axis alignment was rejected because a portrait phone screen would come out
  landscape.
- **Cylindrical axis detection** uses the smallest eigenvector of the normals' covariance
  (the axis is perpendicular to every normal), and a least-squares circle fit for the
  centre, so partial cylinders unroll correctly. Angles are measured relative to the mean
  facing direction so a partial region never straddles the ±180° seam.
- **Content canvas matches the surface aspect ratio.** Each Surface draws into a canvas
  whose aspect equals the projected region's, so generators are never stretched. Per-layer
  fit/fill/stretch handles images and video.
- **Overlay meshes** are built from the selected triangles, offset along vertex normals by
  2e-4 of the model radius (camera near plane 0.05 keeps depth precision well below that), plus polygon offset in the material. They are children of the
  source mesh so they follow transforms and turntable rotation. Limitation: they do not
  follow skinning or morph targets.

## Rendering
- **Studio lighting without downloads:** a procedural softbox studio (graduated
  cyclorama + key/fill/rim softboxes) rendered once through PMREM serves as the HDR
  environment, with no external HDRI file. three.js `RoomEnvironment` was tried first, but
  its very bright ceiling panels caused blown-out highlights on glossy screens. A directional key light
  with VSM soft shadows onto a shadow-catcher plane provides the ground shadow. This is
  deterministic and renders identically in the editor, the exporter and the HTML viewer
  (drei's `ContactShadows` was avoided because it renders on its own schedule).
- **"Selective" bloom via an HDR threshold.** The scene renders into a half-float buffer
  without tone mapping, bloom only picks up luminance above ~1.1 (emissive surfaces are
  pushed above that; lit white plastic stays just below), then ACES tone mapping runs last. This avoids per-object bloom layers.
- **Screen looks (LCD subpixels / OLED dots / pixel grid)** are injected into
  `MeshPhysicalMaterial` with `onBeforeCompile`. The mask fades to flat when cells get
  smaller than ~2 screen pixels to avoid moiré.
- **One shared WebGL context for all GLSL shader layers**, so many shader layers don't hit
  the browser's context limit.

## Export
- **Offline rendering takes over the live renderer.** During export the live loop is
  paused, the renderer is resized to the output resolution, and each frame is produced by
  setting the time, awaiting exact video seeks, rendering, and handing the canvas to an
  encoder. Nothing depends on wall-clock time.
- **MP4 via WebCodecs + mp4-muxer**, choosing the H.264 level from the frame size and
  falling back through High/Main/Baseline profiles. **WebM via webm-muxer** (VP9 → VP8),
  with alpha when the browser supports it. **PNG sequence** zipped with fflate.
- **GIF via gifenc** with one shared palette sampled from up to 8 frames, which avoids
  colour flicker between frames.
- **GLB bakes the current frame**; a plain GLB cannot hold canvas or video textures.
  Overlays are tagged through glTF `extras.surfaceId` (node names get sanitised by loaders).
- **HTML viewer = runtime + data in one file.** A separate Vite library build
  (`vite.viewer.config.ts`) bundles a small runtime that reuses the editor's compositor,
  generators, materials, stage and post-processing. Exports inline that runtime, the GLB
  (base64), the document JSON and all used media as data URLs. Uses `lottie_light_canvas`
  to keep it smaller and avoid `eval`.
- **Project files** are zips (`project.json` + `assets/<id>`), media stored without
  recompression. Autosave writes the document and assets to IndexedDB.

## Samples
- Sample devices (handheld, smartwatch, smart speaker) are generated in code from
  three.js primitives; no third-party or branded assets. The first launch loads the
  handheld with three ready-made Surfaces so the demo shows results immediately.

## Performance
- **three-mesh-bvh** accelerates raycasting for meshes over 2,000 triangles, so hover and
  click picking stay fast on large CAD exports.
- **Vertex welding uses an open-addressing hash table over typed arrays** (quantised
  relative to the bounding-box minimum) and the adjacency is built from typed pair arrays
  into CSR form. A 180k-triangle soup builds in well under a second.
- **Static surfaces are not redrawn** when neither the document nor the time changed.
  Layers backed by media keep redrawing because video frames arrive asynchronously.
- Surface textures are capped at 2048 px on the long side; video is drawn into that
  canvas, which caps the effective video texture resolution too.

## Environment / repository
- **Custom HDRIs** (`.hdr` via HDRLoader, `.exr` via EXRLoader) replace the built-in
  studio for lighting and reflections only; the background stays under the user's control.
- **STEP import** works through occt-import-js. The 7.6 MB WASM is only fetched when a
  STEP file is opened. Tessellation runs on the main thread, so large assemblies freeze
  the UI briefly; moving it to a worker is on the roadmap.

## Performance pass (mobile)
- **Not a Rust/WASM rewrite.** The cost is GPU fill rate, post-processing, shadow
  rendering and canvas→texture uploads, which WebAssembly would not change. Measured in
  software WebGL: 450–540 ms per frame before; after this pass ~78–103 ms while playing
  and zero renders when idle.
- **Preview quality profiles** (`src/three/qualityProfiles.ts`): *High*, *Balanced* and
  *Low*. *Auto* picks Low on touch devices, small screens, ≤4 cores or ≤4 GB memory, and
  Balanced on other desktops (1.5× pixel-ratio cap, 2× MSAA, half-resolution bloom,
  1024 px shadow and Surface textures, 30 fps Surface redraws; ~1.5× faster than High on a
  2× display). High is opt-in. Low caps
  the pixel ratio at 1.25, disables MSAA, renders bloom at half resolution, uses a 1024 px
  shadow map, 512 px Surface textures and redraws Surfaces at 30 fps. Exports always
  switch to full quality for the duration of the render.
- **Render on demand.** The live loop only renders when playing, scrubbing, the document
  or selection changed, the camera moves (including damping), the viewport resizes, or a
  media source reports new pixels (load/seek). Idle editors cost nothing.
- **Shadow map updates on demand** (`shadowMap.autoUpdate = false`): only when the model
  moves (turntable, animation clip, model or axis change). VSM shadow blur was the
  single largest per-frame cost.
- **Lower pixel ratio while dragging** the camera, restored 250 ms after release.
- **Lazy-loaded three-mesh-bvh and fflate:** only fetched for large meshes and for
  project save/load.
- The exported HTML viewer applies the same profile detection, render-on-demand and
  shadow logic.
- **Adaptive resolution** while frames render back to back: 0.75 s below ~45 fps lowers
  the pixel ratio by 0.25 (down to 1), 3 s above ~70 fps raises it again. Disabled when
  the user explicitly picks High.

## Compressed glTF
- GLTFLoader is set up with **DRACOLoader** (KHR_draco_mesh_compression), **MeshoptDecoder**
  (EXT_meshopt_compression) and **KTX2Loader** (KHR_texture_basisu). The Draco and Basis
  decoders that ship with three.js are copied to `public/decoders/` at build time
  (`scripts/copy-decoders.mjs`) and served by the app itself, not a CDN; they are only
  downloaded when a file needs them. Draco and Meshopt are covered by tests; KTX2 is wired
  but untested here (no KTX2 encoder available in the build environment).

## <facecast-viewer> web component
- **One self-contained classic script** (`vite.element.config.ts` → `public/facecast-viewer.min.js`, ~390 KB
  gzipped) defining a custom element, so it works with a plain `<script>` tag like model-viewer.
- **Rebuilds the scene from the project** instead of shipping a pre-baked GLB: the same Engine,
  compositor, generators, stage and post-processing as the editor, so embeds match the editor preview.
  The Engine now takes an `AssetSource`, so several elements (and the editor) can each have their own
  assets.
- **Attribute names and semantics follow model-viewer** (unitless angles are radians, lengths meters,
  `%` radius is relative to ideal framing, camera changes animate with `interpolation-decay`).
  Model-space positions (hotspots, camera-target, hit tests) are in the model file's own units.
- **Decoders are served next to the script** (`decoders/`); three's default `new URL(..., import.meta.url)`
  decoder references are stripped at build time because a library build would inline ~2.5 MB of WASM.
- **STEP is excluded** from the embed (the OpenCascade WASM is 7.6 MB); a stub throws a clear error.
- **AR:** WebXR `immersive-ar` with hit-test placement keeps Surfaces live; iOS Quick Look gets a USDZ of
  the current frame with Surfaces baked. Real-world size comes from model units (meters) or `ar-height`;
  procedural samples default to 15 cm tall. AR through a separate system AR app is not supported because it needs a public URL.
  AR could not be tested in the build environment and is marked experimental.
- Each element owns a WebGL renderer (simpler than model-viewer's shared renderer), renders only when
  visible and when something changes, and uses the same quality profiles as the editor.

## Layer clips (start / end)
- A layer may have a `span` (start, end, fade in, fade out). Outside it the layer is hidden; inside, the
  layer's generators and media run on a local clock starting at 0, so typewriter text, progress bars and
  videos begin when the clip begins. Keyframes stay on the global timeline.
- Spans are edited by dragging bars in the timeline (move, trim edges, double-click to reset) or with
  numeric fields in the inspector. The timeline panel is resizable.

## Scenes
- A scene is a named timeline range with loop or a `next` scene. Playback logic is one pure
  function (`advancePlayback` in `core/timeline.ts`, unit-tested) shared by the editor, the
  web component and the HTML export runtime.
- In `<facecast-viewer>` any `[data-scene]` element inside the viewer, or anywhere on the page
  with `data-for="<viewer id>"`, activates a scene on click (document-level delegation), so
  scene buttons are plain HTML. Active buttons get `data-active` / `aria-pressed`.

## Editing performance pass
Measured with Chrome DevTools metrics (main-thread busy time, renders/s, texture uploads/s)
while dragging a slider, orbiting, scrubbing and playing, on the production build.
- **Structural sharing (immer) instead of deep-cloning the document on every edit.** Each edit
  used to give every Surface a new identity, so all of them were recomposited and re-uploaded
  on each slider tick; now only the edited one is (texture uploads per slider frame 1.5 → 0.5).
  Overlay geometry keys are memoised per triangle array.
- **Frame budget:** never above 60 fps (120/144 Hz screens rendered 2× the frames), playback at
  the project frame rate on Balanced/Low, panel/timeline edits at 30 fps, orbiting at 60.
- **Lower resolution during held edits** (slider, clip and scrub drags), not just orbiting.
- **No raycast per mouse move:** the hover label is computed once the pointer rests (150 ms).
- **Live texture size follows the Surface's size on the model** (≈900 px per unit, 128–2048);
  a small LED or button no longer composites and uploads a 1024² canvas. Exports use the
  configured size.
- **Frame keys:** generators that can describe their visible state (blink level, typed
  characters, static text, progress fill…) and media frames let the compositor skip unchanged
  frames entirely.
- Result in the test environment (software GL, small viewport): during playback JS time
  23% → 9% and texture-upload time −78%; the remaining cost is GPU rendering, now capped.

## Skipping what the viewer can't see
- **Surface visibility culling.** Each overlay keeps a bounding sphere, an area-weighted normal and
  a normal "cone". A Surface outside the camera frustum, or facing away for all of its faces, is not
  composited or uploaded at all; it catches up the moment it comes into view. Curved surfaces
  wider than 90° are never culled by facing. Exports and AR (different camera) skip culling.
- **Screen-space texture size.** Live texture size follows the Surface's projected size
  (≈1.3 texels per device pixel, power of two, 64 up to the quality profile and the Surface's
  max): it grows immediately when zooming in and shrinks only after a 4× drop.
- **Bloom only when something glowing is in view.** The bloom passes are skipped when no
  visible Surface has emissive strength near the bloom threshold.
- **10 fps behind dialogs** (Export, Help).
- Measured (software GL, small viewport, Balanced): device seen from behind — JS 19% → 4%,
  texture uploads 48 → 5 per second; zoomed far out — JS 22% → 6% with 128 px instead of 1024 px
  textures; Export dialog open — main thread 100% → 61%.
- Not done: per-object GPU occlusion queries. With a handful of meshes, three.js's front-to-back
  opaque sorting plus the GPU's early depth test already avoid shading hidden pixels.

## Hidden internals and per-frame leftovers
- **Internal parts.** After a model loads, every mesh is drawn in a unique ID colour from 26
  orthographic views (192 px) around the model; meshes that never show up are hidden from the
  preview (not drawn, no shadow casting). Safety: transparent/transmissive parts never occlude,
  parts smaller than 6 px in the test views are never hidden, and exports (GLB, USDZ, HTML)
  temporarily show everything so files stay complete. A toggle in the Model panel shows them.
- **One full-screen effect pass per frame:** bloom and tone mapping are merged into one
  EffectPass, with a tone-mapping-only pass used when bloom is off or nothing glowing is visible.
  Only the active final pass renders to screen (the composer marks just the last added pass —
  getting that wrong produced blank frames, now covered by an e2e test).
- **No per-frame mixer resets**, and static models stop recomposing local matrices every frame.
- **No `backdrop-filter` over the 3D view** (it forces the browser to re-blur on every frame).
- **Playhead and time display** update the DOM directly / at ~10–15 Hz instead of re-rendering
  React components every frame.
- **Performance overlay** (`?perf` or Scene & lighting → Performance stats): renders/s, CPU
  ms per frame, texture uploads, draw calls, triangles, visible surfaces, hidden parts, DPR.

## AI setup assistant
- **A JSON exchange format, not an API integration.** facecast never calls an AI service: it builds
  a self-contained prompt the user pastes into whatever agent they use, and validates the reply.
  No keys, no network, works with any model.
- **`facecast-setup` covers everything except geometry and binary assets.** An AI can't pick
  triangles, so new Surfaces target meshes by name, optionally filtered by facing direction
  (front/back/left/right/top/bottom or a vector, with a tolerance). The prompt describes each
  mesh by size, position and the share of area facing each way so the AI can choose sensibly.
- **The reference section is generated from the generator registry**, so it can't drift from the
  code: every kind, parameter, type, range, option and default is listed.
- **The AI returns the complete setup** (simpler to reason about than patches); Surfaces are
  matched by name so existing ones keep their faces and ids.
- **Validation is forgiving but explicit:** values are clamped to their ranges, unknown params
  and bad colours are dropped with a warning; unknown kinds, unknown meshes and duplicate names
  are errors that block applying, with messages meant to be pasted back to the AI.
- Applying is a single undo step.

## Building blocks, motion and interaction
- **Basic layers (shape, label, icon, path, pattern)** share one layout model: position in % of
  the canvas width/height, sizes in % of the shorter side (so circles stay round on any aspect).
  They declare frame keys of 0, so they are free unless keyframed or moving. The prompt tells
  the AI each Surface's aspect ratio and gives layout recipes.
- **Icons** are original simple line paths in a 24-unit viewBox drawn with Path2D; the **path**
  layer accepts any SVG path, which language models write well (logos, glyphs). Its "draw"
  parameter dashes the outline by the path's length (measured with an SVGPathElement).
- **Motion presets act on the composited layer**, not on parameters, so they work for every
  layer kind including media. Entrances are relative to the clip start, exits to the clip end,
  loops repeat; all are pure functions of local time (deterministic exports) and feed the frame
  key so static moments still skip redraws.
- **Touch** is a generator (fingertip + ripple, tap/long-press/swipe, optional repeat).
- **Physical press** is a Surface keyframe track (0–1) plus a depth. The mesh carrying the
  Surface moves along the Surface's average normal; overlays are its children so screen content
  rides along. A shared `PressDriver` runs in the editor, the web component and HTML exports.
  "Add physical press at playhead" writes a natural down (70 ms) – hold – up (100 ms) key set.

## Multiple objects

- `Doc.objects[]` replaces the single `Doc.model` (still written for old readers as
  `objects[0].source`; old projects migrate on load). Each object has a transform
  (position, rotation in degrees, uniform scale), keyframe tracks for each of them, an
  optional parent and its own up axis.
- Scene graph: pivot (turntable) → object root (transform; parented under another root
  when attached) → normalizer → up-axis → model. The first object is normalised to the
  stage; added objects keep the same scale factor so relative sizes stay true, and are
  placed next to what is already there.
- Surface parts carry `object` (missing = the first object), so existing projects and
  AI setups keep working. Mesh names in the AI format read "Object › Mesh" when there is
  more than one object; a target may also name `"object"`.
- The HTML runtime and GLB export tag object roots with `userData.objectId` and apply the
  same `applyObjectTransform` per frame.

## Edit / Preview views

- Measured on software WebGL: a full frame (scene into a half-float MSAA buffer, bloom,
  tone-mapping pass) cost ~80–90 ms; rendering the scene straight to the canvas with the
  renderer's own tone mapping ~25 ms.
- A first attempt switched to the direct path automatically while the camera was dragged.
  The glow popping on and off felt too drastic, and the post-processing library turns the
  renderer's autoClear off, so the depth buffer was never cleared and the model vanished
  mid-drag. Replaced by an explicit choice:
  - **Edit** (default): always the direct path (cleared by hand), shadow maps ≤ 1024,
    Surface textures ≤ 1024 px and ≤ 30 fps. Playback 16 → 29 fps, orbiting 19 → 36 fps.
  - **Preview**: the full pipeline, exactly as exports look.
- Exports, `<facecast-viewer>` and the HTML viewer always use the full pipeline.
- To make both paths agree on colour, the solid/gradient background is a full-screen quad
  that goes through tone mapping (scene.background is never tone mapped when drawing
  directly to the canvas). It hides itself when a skybox is set or during AR.

## Soundtrack and audio reactions

- Audio is analysed once on import (decoded at 22.05 kHz mono, FFT) into an envelope:
  25 frames per second of overall level plus 10 log-spaced bands, each a byte, stored as
  base64 in the document (~0.4 kB/s, ~66 kB for 3 minutes). Visuals read the envelope,
  never the audio, so they are deterministic in exports and work in viewers that have no
  audio at all.
- `AudioLink {band, target, min, max}` on a layer maps loudness to opacity, scale or a
  numeric parameter; bands: level, bass (0–2), mid (3–6), treble (7–9).
- Playback uses a plain `<audio>` element synced to the timeline (seek when drift > 0.2 s),
  so nothing is decoded up front. Movie exports decode at 48 kHz, cut the exported range and
  encode AAC (MP4) or Opus (MP4 fallback, WebM) with WebCodecs.
- File size in viewers was the main constraint. Viewer exports (HTML, "Save for viewer",
  the 3D & web .facecast) apply the project's delivery setting: *embed* compresses the
  audio to mono AAC 64 kbps (Opus 48 kbps where no AAC encoder exists) when that saves more
  than 20%; *link* leaves the file out and streams it from a URL once sound is turned on;
  *leave out* drops it. The editor's own Save keeps the original for full-quality movies.

## Staged loading

- `.facecast` entries are ordered poster → project.json → assets → soundtrack. The
  element feeds the download into fflate's streaming `Unzip` and starts as soon as every
  non-audio asset is in; the audio is attached later ("sound-ready"). Plain model files
  and unusual zips fall back to reading the whole file.
- The single-file HTML puts a poster `<img>` before the large inline data and the audio
  `<script type="text/plain">` after the start-up script; browsers render and run a page
  while the rest is still arriving.
- A separate multi-file layout was not needed: the *link* delivery already keeps audio in
  its own file, and the single file now arrives in useful stages.

## Pop-out windows

- Panels move into same-origin popups opened with `window.open`, rendered by the main app
  through React portals (React attaches its event listeners to portal containers, also in
  another document). The popup is a view of the one app: same stores, 3D engine and undo
  history.
- Syncing a second app instance over `postMessage` was considered and rejected: every
  panel action that touches the 3D engine (selection, Surface creation, previews, fonts)
  would need a remote-call layer, the project (with its triangle lists) would be copied on
  every edit, and undo would need merging.
- Code that listened on the main `window` for drags now uses the event's own window
  (`viewOf(e)`); keyboard shortcuts are installed in each popup; stylesheets are copied in;
  window positions are remembered per panel, so a panel returns to the same monitor.

## Moving objects into each other

- The insertion helper is a pure function (`core/insertion.ts`) from the seated pose to
  pose keys: straight (out → in, easeInOut) or angled (tilted 20° and offset sideways →
  lined up outside the opening → short hold → straight in). Removal is the same keys
  reversed with easings swapped. Directions are in the object's parent space, so attaching
  the part to the receiving object makes "from above" mean that object's own up.
- Auto-key on a channel without keys adds a key at 0 s with the old value and one at the
  playhead, so a single drag already produces a move rather than a constant.
- Grid (0.1 cells, 6 × 6 units), motion path and gizmo are `engine.editorOnly`: hidden in
  every export and excluded from picking.

## Camera moves and clips

- Moves are generated as ordinary camera keys and shots (`core/cameraMoves.ts`), so they
  play the same in the editor, exports, `<facecast-viewer>` and HTML, and stay editable.
  Generated shots are named "↝ …" and removed once no key uses them.
- Camera keys interpolate on a sphere around the target, the short way round, so sweeps
  are split into segments under 100°. Segment keys are placed at the times where the
  chosen easing reaches each step, with linear segments in between, so the whole move
  eases once instead of stopping at every key.
- A move with a focus object tracks it: the target follows the object's world-space
  bounds (sampled by moving only the objects, not redrawing Surfaces), with a key every
  ~0.25 s when the object moves.
- Clips reuse scenes (named time ranges) instead of a new concept; the movie and GIF
  exports can render one clip, a custom range, or every clip as separate files, with the
  soundtrack cut to the same range.

## Local agents (MCP)

- **A zero-dependency MCP server in one file** (`mcp/facecast-mcp.mjs`). MCP over stdio is newline-delimited
  JSON-RPC with a handful of methods (`initialize`, `tools/list`, `tools/call`, `ping`), so it is written by hand. The
  file runs with plain `node`, needs no install and can be downloaded from the editor.
- **The editor is the client of the bridge, not the other way round.** A web page can't accept connections, so the
  tab long-polls `http://127.0.0.1:<port>/next` and posts results back. Plain HTTP with CORS and the
  Private-Network preflight header works better with browsers' local-network protections than WebSockets, and
  needs no WebSocket library on the server.
- **Pairing**: the server makes a random token per run. `open_editor` opens the editor with `#agent=<port>:<token>`.
  The fragment never reaches a web server's logs, and the editor removes it from the address bar right away and keeps it in
  sessionStorage so a reload reconnects. Requests without the token, or from other origins, are refused. One tab
  at a time: a newer tab takes over.
- **Commands reuse the editor's own actions** (`applySetup`, `setObjectTransform`, `animateInsertion`,
  `createCameraMove`, `renderStill`, `projectBytes`…), so an agent's edit is exactly a user's edit: live, undoable,
  autosaved. The command code is a lazy chunk that only loads once an agent connects.
- **`render_frame` returns an image** so the agent can check its work instead of editing blind.
- **MCP Bundle (.mcpb) built in the browser.** The editor fetches the published server file and zips it with a
  `manifest.json` (fflate, already a dependency). The bundle's `editor_url` defaults to the editor it came from, so a
  self-hosted or local copy produces a bundle for itself. The installing app can change it in its settings.

## View-only (locked) project files

- **Same zip layout, encrypted entries** (`src/core/locked.ts`): poster first and readable, then `locked.json`, then project.json
  (deflated, then encrypted) and the assets, with the soundtrack last. A file stays one file and still streams: each entry is decrypted as
  it arrives, in order.
- **AES-GCM with a key from HKDF(SHA-256)** over a fixed, public pepper, a random per-file salt and the site list. This is honestly
  obfuscation, not DRM: the viewer is open source and must decode to display. It does stop unzipping the file for its assets,
  opening it in the editor, and moving a site-locked file to another domain by editing `locked.json` (the GCM tag then fails).
- **Pure-JS crypto (`@noble/ciphers`, `@noble/hashes`)**, because `crypto.subtle` only exists in secure contexts (HTTPS and localhost),
  and embeds on plain-HTTP pages must play too.
- **The editor refuses locked files** (`deserializeProject`); only `readProjectForViewing` opens them. The choice is stored in the project
  (`doc.publish`), so it applies to every viewer copy, including ones an agent saves.
- **localhost always plays** a site-locked file, so site owners can test before uploading.

## Video colour conversion

- Exported video frames are converted RGBA → YUV by facecast (`src/export/yuv.ts`), not by the
  browser. The browser's conversion differs per machine (hardware paths often point-sample the
  half-resolution chroma, so coloured edges crawl as parts move) and it tagged frames as
  full-range sRGB, which many players display with shifted colours. Our conversion uses BT.709
  coefficients, standard video range and a 2×2 box filter for 4:2:0 chroma, and frames are
  tagged BT.709 limited range.
- Bitrate is set from a quality choice (0.12 / 0.25 / 0.45 bits per pixel per frame).
- WebM without alpha tries VP9 profile 1 (4:4:4) first: no chroma subsampling at all. H.264
  4:4:4 is not available through WebCodecs in current browsers, so MP4 stays 4:2:0.

## Scene transitions

- Activating a scene plays that scene's own section of the timeline from its start, and blends
  into it from the state on screen, not from the timeline position. A snapshot is taken at the
  moment of activation (camera pose, object placements, turntable angle, each surface's current
  image and glow) and mixed with the scene's live values with an eased weight over the
  transition. The weight comes from the scene's own time (t − start), so the blend is
  deterministic and needs no separate clock.
- Blending values instead of cross-fading rendered frames keeps the motion physical (a camera
  glides, a part slides) and costs nothing extra to render; screens cross-fade their textures.
- One shared `SceneBlend` (`src/three/transition.ts`) serves the editor, `<facecast-viewer>` and
  the single-file HTML viewer. Exports never blend: they render the timeline as it is.
- Activating a scene brings the camera back from a viewer's free orbit (blending from where
  they left it). Missing `transition` means 0.6 s ease-in-out, so older projects get smooth
  scene changes too; 0 cuts.

## Agent bridge: pairing, bytes and progress

- The pairing token is kept per editor origin in `~/.facecast-mcp/pairing.json` (mode 600)
  instead of being new on every run. Desktop agent apps restart MCP servers often; with a
  fresh token each time, every restart meant a new link and a new tab. The risk is small: the
  bridge only listens on 127.0.0.1 and still checks the origin, and `--new-token` rotates it.
- The editor tab keeps retrying (backing off to 5 s) while the server is gone, and re-sends
  `/hello` when it comes back, so it reclaims the connection without the user doing anything.
- Binary fields travel raw: the editor POSTs each to `/blob` before the JSON result, which
  references it as `{"$blob": key}`; files for the editor are fetched from `/fetch`. Both sides
  announce `features` in `/hello` and fall back to base64 with older counterparts.
- Long commands POST progress to `/progress`; the server forwards it as MCP
  `notifications/progress` (when the client sent a progress token) and restarts the command's
  timeout, so a long export only times out when the editor goes silent.
- Results also go out as `structuredContent` (protocol 2025-06-18 and later), with compact
  JSON in the text for older clients; tools carry titles and read-only/destructive hints.

## Assistant changes merge with the user's edits

- Assistants (agents, or an AI chat answer pasted into the AI dialog) tend to send back the whole
  setup they were shown. Applied as is, that undoes anything the user changed in the editor
  in the meantime. So a whole setup is rebased (`src/core/setupMerge.ts`): the patch from what
  the assistant saw to what it sent, merged by name into the current project. Fields both
  changed take the assistant's (newer, explicit) value and are reported as conflicts; edits to
  items the user removed or renamed are skipped and reported.
- The editor tracks what the agent knows (its last full read plus the effect of its own
  commands), so no revision numbers have to round-trip through the agent. `replace: true`
  opts out.
- Each command result lists what the user changed since the agent's previous command, so the
  agent can take it into account in its next steps.
- In a patch, `null` removes an item from a named list; for any other field it sets null
  (as the setup format uses null for "none"), it no longer deletes the field.

## Faster exports: pipelined and multi-core

- Measured per frame at 1080p: render, readback, colour conversion, encode. The CPU-side work
  (RGBA → YUV, GIF palette matching) was single-threaded and in series with rendering, and the
  readback blocked until the GPU had finished each frame.
- Now frames flow through a pipeline: the GPU copies frame N into a pixel buffer (PBO + fence)
  while frame N+1 is prepared; a pool of workers (one per spare core, up to 4) converts frames
  to YUV or matches GIF frames to the palette; converted frames are encoded in order. Buffers
  are transferred and reused, and the number of frames in flight is capped by memory.
- PNG sequences keep several frames compressing at once (the browser compresses off-thread).
- Rendering itself stays on the main thread: there is one GPU, and a second WebGL context in a
  worker would compete for it rather than add speed. The first applyTime pass per frame (which
  creates media sources before seeking) now only runs for projects with media layers.
- Measured on a 4-core machine: colour conversion 26 → 15 ms per 1080p frame and palette
  matching 17 → 11 ms, both now off the main thread. Output is unchanged (same PSNR).

## Showing what an agent does

- The flicker came from commands that seek the timeline or resize the shared canvas for a
  render (camera_move, animate_insertion, keyed set_object, render_frame, exports): the
  viewport briefly showed those in-between frames. While such a command runs, a copy of the
  last frame covers the canvas, and when it finishes the cover fades out over the new frame
  (`src/three/viewFreeze.ts`). Nested commands share one cover.
- One badge per round of agent work instead of a toast per command: a round starts with the
  first command and ends 2.5 s after the last, so a batch reads as one edit. It offers to undo
  the round when the user didn't edit in between (otherwise undo would take their edits too).
- What changed is taken from the setup diff of each command and glows for 1.4 s: surfaces as a
  tinted copy of their overlay, objects as a box. These are editor-only helpers, never exported.

## Updating facecast-mcp

- The server runs on the user's computer with their permissions. A server that downloads and
  runs new code of itself from a website would let whoever controls that website run code on
  every installed machine, so it never does that.
- Instead, most of what changes between versions is data: tool names, descriptions, schemas,
  hints and a small relay recipe (editor command, a local file to read or write, an image
  field). The editor owns that list (`src/agent/tools.json`) and sends it on connect; the
  server validates it, offers it and tells the client the list changed. The recipe can only
  call editor commands and read/write the paths the agent passes, as the built-in tools did.
- The server keeps a copy (synced at build, checked by a unit test) for the moments before an
  editor connects. `open_editor` and `batch` stay server code.
- When the server is older than the one the editor ships, the editor shows an update prompt
  with the one-click bundle, and the server mentions it to the agent at most every 10 minutes.

## Sharing on the local network

- A web page can't accept connections, and an https page can't fetch plain-http addresses on the
  network, so browsers can't find or reach each other on their own. Each computer runs the
  facecast helper (the MCP server file, also usable on its own with `--helper`); the editor
  talks to its own helper on 127.0.0.1 as before, and helpers talk to each other.
- Chosen over browser-to-browser WebRTC (needs a public relay or swapping codes by hand every
  session) and over a shared folder (not live, Chromium only). Nothing leaves the network.
- Helpers find each other by a UDP announcement every 3 s (multicast and broadcast); people can
  also be added by address, as many Wi-Fi networks block device-to-device discovery.
- Consent first: an offer carries only a title and size; the data is fetched by the recipient's
  helper with a secret made for that offer, only after they accept. Watching needs the other
  person's OK, which issues a token for that link; stopping revokes it. The helper's network
  port is open only while sharing is on, and refuses requests from web pages (an Origin header
  or no `x-facecast` header), so a website can't spam or probe it.
- Hand off + live follow rather than co-editing: one person edits at a time, so there are no
  conflicting edits. Watchers get the project once, then the project JSON (no media) on each
  change and the playhead; when media changes (a model or video is added) the whole project is
  sent again. Taking over is the editor handing the project over in answer to the request, and
  the previous editor then watches the new one. A watcher who is watched passes changes on.
- Plain HTTP inside the network: simple and dependency-free. Encryption without a way to verify
  the other side would not stop an attacker on the same network, so it is documented instead.

## Fonts

- Built-in families are stacks of fonts that ship with common operating systems, ending in a
  generic family, rather than web fonts: nothing is downloaded from a third party, exports stay
  self-contained, and every computer shows something close. Projects store the stack; the
  setup format and the AI reference use the family's name ("Slab serif").
- The four original stacks keep their exact values so saved projects render as before.
- A font picked from the computer's installed fonts (Local Font Access, Chromium) is embedded
  like an upload, one asset per style, so projects look the same elsewhere. The picker
  reminds the user to check the font's license allows embedding.
- Variable fonts are recognised by their `fvar` table (or their file name for WOFF2, whose
  tables are compressed) and registered for weights 1–1000, so the Weight parameter selects
  real weights instead of synthetic bold.

## History

- A log of versions next to undo/redo, not a replacement: undo stays the quick, linear way back;
  the history answers "who changed what" and can take back one change out of order.
- Entries are made from the store's changes, not from each action, so every way of editing is
  covered. Changes in quick succession (1.5 s) by the same author form one entry; each agent
  command is its own entry, credited through `asAuthor` around the command.
- *Take back* is a three-way merge (`merge3(after, current, before)`): lists of things with an id
  are matched by id, so adding, removing or reordering one doesn't touch the others. Where a
  later edit changed the same value, the later edit wins and is reported, because silently
  undoing someone's newer work is worse than leaving one value as it is.
- Restore and take back add entries instead of moving a pointer, so there is no detached state
  to explain and nothing can be lost.
- Versions share structure in memory; they are stored as patches (id-aware diffs) in IndexedDB,
  up to 300 entries, so a long session stays small. If the autosave is newer than the stored
  history, the difference becomes one more entry.
- The history travels in its own file type, `.facecast-history`: the `.facecast` zip plus a
  `history.json` of patches and any media only earlier versions use. Ordinary `.facecast`
  saves and viewer exports stay without it, so a published file never reveals earlier
  versions or who made them. Network sends include the history unless unticked.
- Loading migrates a project (adds newer default fields), so stored versions are migrated the
  same way before comparing them with the loaded project.

## Container image

- A two-stage Dockerfile: build with Node, serve `dist/` with a small static web server running
  unprivileged on port 8080. The app is static and runs in the browser, so the container holds
  no data and needs no volumes.
- Published to the repository's own package registry by a workflow on `main` and `v*` tags,
  for amd64 and arm64; pull requests that touch the image only build it.
- The local helper (MCP, sharing) is not in the image: it must run on the user's computer to
  read their files and reach their network.

## Connecting without a link

- An installed extension is already a running helper, but the editor used to need its pairing
  link (from the agent's `open_editor`, or printed by `--helper`). Now the editor can ask a
  running facecast for its token at `/pair`, which answers only requests from the editor
  address it was set up for (browsers set the Origin header; other websites are refused).
  The token exists to keep websites out; the editor's own address is who the pairing link
  gives it to anyway. `--no-pair` (or `FACECAST_NO_PAIR=1`) turns this off, e.g. on computers
  shared by several accounts.
- The editor looks only when asked (a button in Agent and Share), and on later visits only if
  it connected before, because browsers may ask permission before a page reaches this
  computer. It looks on the ports facecast tries (47621–47630).
- The top bar keeps every control at its natural width; the project name shrinks first, then
  button labels give way to their icons and tooltips.
- Old servers stay supported from the editor side: facecast-mcp 0.1.0 read `time` and `png`
  from render_frame, so the editor adds them for servers before 0.2.0. Servers before 0.4.0
  can't say they are outdated, so the editor adds a one-time `server_update` note to a result
  they pass on as JSON. A copy of 0.1.0 is kept in `e2e/fixtures` and tested.

## Player performance and flipbooks

- HTML players get every object that is shown at some point on the timeline, not only those
  visible when the file is made: a flipbook (one object per step, switched with visibility
  keys) otherwise loses all steps but the first. Static GLB downloads still hold what is
  visible at their time.
- Glass (transmissive materials) draws the scene a second time per frame. Balanced and Low
  draw that pass at half resolution (about a quarter of the cost; the blur of glass hides it);
  High and offline exports keep full resolution.
- Players (the HTML export and `<facecast-viewer>`) draw at the project frame rate while
  playing and at most 60 fps, like the editor; 60 fps while the camera moves. 120/144 Hz
  screens otherwise draw two to six times more frames than the animation has.
- `open_editor` gives an open editor tab up to 8 s to reconnect before opening a new one, and a
  tab another tab took the connection from doesn't take it back by itself, so tabs don't pile
  up or fight over the connection.
- Surface layers used to be drawn each into a scratch canvas (cleared first), then copied onto
  the surface: three full-surface passes per layer per update, which dominated the CPU frame
  time of busy surfaces (the laptop's screen, RGB keys). A layer now goes straight onto the
  surface when that gives the same pixels: single-image layers (images, video, shaders, marked
  `single` on their generator) with any opacity, blend or motion; other generators when fully
  opaque, normal blend, and moved by at most a wipe or a shift. Fades, blend modes and
  scale/rotate on vector layers keep the scratch copy, because group opacity and shadows under
  scaling come out differently without it. An e2e test renders every sample surface both ways.
- Moving parts cost little on the CPU (a few matrix updates); what they cost is the ground
  shadow, a VSM map blurred with 20 samples in two passes, redrawn whenever anything moves.
  Measured in software GL it tripled the frame. Two changes: the shadow is keyed on the pose a
  glTF clip produces (a hash of the nodes it animates) instead of the clip time, so a clip that
  holds still doesn't redraw it; and Balanced/Low use a 512² map with the blur radius and
  samples scaled down with it, so the softness in world units is unchanged (renders compared
  pixel by pixel) at about an eighth of the blur work. High and exports keep 2048². The radius
  at sizes of 1024 and above is unchanged, so existing renders look the same.
- Several `<facecast-viewer>` elements on one page (the examples page has nine, three or four
  on screen at once) each ran their own requestAnimationFrame loop. At the same 30 fps cap they
  all drew on the same display frame: that frame cost the sum and dropped, the next was idle,
  so playback stuttered although each viewer alone (and the editor, with one) was smooth. They
  now share one loop (src/element/scheduler.ts) that renders at most half of the running
  viewers per display frame and stops early past a 10 ms CPU budget, least recently drawn
  first; a viewer being dragged always draws. Viewers keep their own time steps, so waiting a
  frame doesn't slow playback. Rendering also stops as soon as a viewer leaves the screen;
  the 200 px margin now only loads it and draws one warm-up frame (shader compiles, texture
  uploads) so scrolling it in doesn't hitch. Visibility follows the last IntersectionObserver
  entry of a batch, not any of them: on a slow load, "visible at the top" and "hidden after the
  jump to an #anchor" arrive together, and a viewer far off screen kept rendering.
- Agent tokens: the expensive reads were get_scene (the full setup plus a parts table) and the
  setup reference, not the transport (results were already compact JSON). get_scene now sends
  a compact setup: fields equal to their defaults are left out (layer visible/opacity/blend/
  fit/span, generator params, material, uv, object rotation/scale, "easeInOut" on keys).
  Leaving a field out of a setup already meant its default (or the current value, which then
  is the default), so applying the compact setup changes nothing; a test checks this on a
  layered project. Because the agent's view is now compact, a whole setup it sends back is
  rebased against the compact form of the current project, so default-valued fields don't
  show up as edits by the user. Model parts round coordinates to 1/1000 and facing shares to
  whole percent (slivers under 1 % left out). The reference lists parameters as
  `key` range =default — meaning, with the notation explained once; fonts are listed once,
  and icon names are not repeated. Images stay as they were: their token cost depends on
  pixels, and smaller default renders would make checking work harder.
- In a hidden tab, browsers run no animation frames and hold timers to about once a second.
  nextFrame (used by every agent command to let the editor catch up) fell back to a 50 ms
  timer, which there took ~1 s, twice per command. When the tab is hidden it now only yields
  (a MessageChannel message, which isn't throttled); nothing is drawn to a hidden tab, and
  renders for the agent are made explicitly.
- Repeat reads by difference: the editor keeps the full setup the agent knows (its last
  get_scene plus the effects of its own commands) and a version id for that read. get_scene
  with `since` = that id answers with diffSetup(known, now) in the apply_setup patch format,
  items it adds written compactly; any other id (an older read, or a new conversation after an
  editor reload) gets the whole project with a note. Comparing full setups, not compact ones,
  means a value set back to its default still shows as a change. The parts table is sent
  again only when the model or assets changed. apply_setup treats a setup whose surfaces,
  objects or scenes are objects keyed by name as a patch: that shape can't be a whole setup.
- History entries get their message a moment after they are made (describing the change is
  async). Sending or saving with history right after an edit exported the placeholder; it
  now waits for pending descriptions (historySettled).

- Seeing without screenshots: agents rendered frame after frame to learn where things were,
  whether text fit and how things moved. An image shows that only approximately and says
  nothing about what can't be seen (a layer under another, a Surface behind a part). The
  `inspect` command answers in text, measured at exactly the pose a render would have (it
  runs inside renderFrames' frame callback, small canvas): objects' frame rectangles (from
  their meshes' box corners projected) and scene boxes; each Surface's rectangle, its angle
  to the camera and the share of it that faces the camera (per triangle, with the front side
  taken from shading normals: winding is unreliable, and a Surface can cover both sides of
  a thin panel, where one average normal cancels out), its size in px on a 1080p frame and
  rays from the camera to points on it (its own part excluded) for what hides it. Layers are
  measured by drawing each one alone at ~200 px with the compositor's own per-layer drawing
  (drawLayer, shared with render, so spans, fades, motion, audio and mattes are exact): the
  alpha gives its box, opaque normal-blend layers above give how much is covered, and for
  text the size on screen, contrast (WCAG ratio of the text as it lands against what is
  below) and whether it reaches an edge. Later moments print only the fields that changed,
  so motion reads as a short log. Problems are listed once with their times; framing is
  reported but not called a problem (close-ups cut objects off on purpose), nor is low
  contrast while text fades in, a layer that is dark at one moment but lights up around it,
  or a hidden Surface that shows nothing yet.
- Measured, not guessed: the agent-communication changes in facecast-mcp 0.8.0 came from a
  bench that drives the editor through the real MCP server (scripted calls; token counts from
  a general-purpose tokenizer as a proxy, so ratios matter more than absolute numbers).
  Findings that set the design: (1) the costliest failures were mistakes answered silently or
  confusingly, not token volume: an array in a patch deleted two Surfaces; a misspelled layer
  said "unknown kind undefined"; a clamped size or a clip after the end changed nothing
  visibly. Patches are now checked against the project first (names that match nothing,
  without what a new item needs, are misspellings), everything dropped or changed is
  reported, and names come with the closest valid one (edit distance plus a few synonyms:
  fontSize → size, tracks → keyframes). (2) Checking an edit in the same call beats a
  separate look: the check after apply_setup measures only the changed Surfaces at the time
  their changed layers have settled (clip start + fade-in + entrance motions), and reports
  problems only. (3) Formats: compact JSON stayed (YAML was 32 % larger); the parts table
  became text lines (−39 % for that part), since it is read, never written back. (4) The
  reference is split on demand: most of it describes generators a task doesn't use. Open
  question: newer MCP clients receive JSON results twice (text and structuredContent);
  whether an agent app passes both to the model is up to the app.
- No structuredContent: results are sent as JSON text only. The protocol's structured copy is
  the same data for programs (validating against an output schema, which these tools don't
  declare); for a model it adds nothing, and an app passing both to the model would double
  the cost of every result. Text is what every client supports.
- Two token standards checked (Dec 2026). Prompt caching: a client caches the start of a
  conversation only while it is identical, so the instructions and tool list must not
  change between sessions or when the editor connects. Measured: they don't (same bytes on
  two ports, after connect, load and reload; no list_changed); a test now guards it.
  Agent Skills (SKILL.md folders, loaded by name until used): not adopted. Facecast's
  reference is already on demand (get_setup_reference topics), so a skill would hold the
  same text at the same cost when used (+~400 tokens for its own page), and the server's
  instructions and tool descriptions would still be sent, since the server can't tell
  whether a client has the skill. Saving tokens would mean moving guidance out of the tool
  descriptions, which agents without the skill would lose; and a skill's copy of the
  reference can fall behind the editor, while get_setup_reference always matches the
  editor that is connected.

## Part materials
- **What the model is made of is part of the project, not the file.** `doc.materials` lists materials, each with
  the parts it covers (`{ object, meshKey }`, or with `triangles` for a face region). The 3D file is never changed, like
  Surfaces, so removing a material gives the part its own look back, and materials survive re-importing the same file.
- **One shared material per entry, swapped onto whole meshes.** `PartMaterialDriver` keeps one `MeshPhysicalMaterial`
  per entry and puts it on the meshes it covers, remembering each mesh's own material (`originalMaterials`) to restore
  and dispose. There are no extra draw calls; CAD models often end up with *fewer* materials than they started with (the
  laptop example: 19 → 12). The driver only works when the list or the loaded meshes change (it compares the immer array
  and the model version: about 3 µs per edit). Per frame it does nothing unless a material has keys; then it sets four
  uniforms. Measured on the laptop example: same draw calls, triangles and frame time, one more shader program.
- **Face regions are overlays, like Surfaces.** A model that is one mesh (most STL files) can't take a second material
  without splitting its geometry, which would renumber the triangles Surfaces and selections refer to. A region gets an
  overlay of just its triangles (the selection-highlight geometry, pulled forward with polygon offset) that doesn't cast
  shadows: one draw call per region, built only when its faces change.
- **Exports get it for free.** Movie, still, GLB and USDZ exports and `<facecast-viewer>` all draw the engine's meshes, so
  they show what the editor shows. Meshes wearing a part material carry its id (`extras.partMaterial` in glTF) so the
  HTML player can find and animate keyframed ones.
- **Setup format.** `materials` takes a `preset` plus overrides, and `parts` as mesh names, mesh targets (with `facing`
  for a face region), `{ "color": "#hex" }` (every part with that colour in the file, the way CAD exports group parts)
  and `"existing"`. A new preset in a patch fills the fields the sender left as they were, so `{ "preset": "gold" }`
  alone switches finish. The parts table gets *file colour* and *material* columns only when a part has one, so models
  without them read no longer for agents.

## Motion rigs
- **Two kinds, both on top of the file.** `doc.rigs` lists rigs. A *move* rig takes parts (like part materials) and
  moves, turns and stretches them around a pivot in object space. A *stretch* rig takes a zone along one object axis
  (measured from the selected parts, so the user never types coordinates): inside the zone the model stretches,
  beyond it everything shifts along, and the anchor end stays put. The file is never changed; removing a rig gives the
  meshes their own transforms and geometry back.
- **Looping motions instead of keyframes.** "Make it feel alive" mostly means a breathing bellows, a floating
  device, a wiggling antenna. Six presets (breathe, float, bounce, wiggle, spin, shake) with amount, speed and delay
  add to the keyframed values, so agents and users get motion in one line and can still keyframe on top.
- **Moves are matrices.** The driver composes `mesh.matrix = P⁻¹·X·P·L` (L the mesh's own transform, P its parent
  chain up to the object root, X the rigs in object space) with `matrixAutoUpdate` off. A press offset is added after
  the rig so a pressed button on a swinging lid still presses along the lid. No geometry work, so moves are free.
- **A stretch only touches what reaches into its zone.** Meshes entirely beyond the zone get a rigid shift (a matrix).
  Meshes that overlap get a copy of their geometry whose vertices are rewritten from the rest positions only when the
  stretch value changes, with normals corrected by the inverse transpose of the stretch
  (`n' = n − ((s−1)/s)·r·(d·n)`), so lighting stays right. Overlays on them (Surfaces, material regions, the
  selection) are stretched the same way.
- **Triangles are cut at the zone ends.** The stretch bends the model exactly at the two zone planes. Moving only the
  corners of a big triangle that spans a plane keeps it flat and pulls it away from its neighbours (on the handheld
  sample, a body tilted 7° off the axis let the screen poke through). So the copy cuts those triangles at the planes
  once per zone (shared edge vertices, attributes interpolated): the result is exact. Triangle *i* of the file stays
  triangle *i*; extra pieces are appended with a map back to their source, and the copy's BVH is built `indirect`, so
  clicks on a stretched part select the file's triangles.
- **Everything built from meshes is built at rest.** `toRest()` puts the file's geometry and transforms back before
  Surface overlays, selection highlights, region overlays and the parts measurements are built, and before a GLB is
  exported for the HTML player (which poses it itself with the same driver). The pose returns on the next frame.
- **Cost.** Laptop example (77k vertices in the stretched object, software WebGL): a breathing stretch across the body
  adds about 0.6 ms of CPU per changed frame and 3% vertices from the cuts, and one draw call (stretched meshes skip
  frustum culling, since their bounds change). A wiggling move rig costs nothing measurable. Paused, nothing runs.

