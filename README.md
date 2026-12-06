<h1 align="center">facecast</h1>

<p align="center"><b>Put live visuals on the surfaces of any 3D model, right in your browser.</b><br>
Pick a display, a button or an LED, give it images, video or procedural animation, then export a movie, a GIF or an interactive web viewer.</p>

<p align="center">
  <a href="https://wufferman.github.io/facecast/"><b>▶ Open the live demo</b></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="https://wufferman.github.io/facecast/embed.html">Examples</a> ·
  <a href="#export">Export</a> ·
  <a href="#architecture">Architecture</a>
</p>

<p align="center">
  <img src="docs/hero.gif" alt="A handheld device rendered by facecast: an animated app UI on the display, a breathing home button and a blinking status LED" width="720">
</p>

<p align="center"><sub>Rendered by facecast itself, from the built-in sample (the GIF exporter, 640×360).</sub></p>

<p align="center">
  <a href="https://wufferman.github.io/facecast/embed.html#example-laptop"><img src="docs/examples/laptop.gif" width="270" alt="A laptop opens its lid and wakes up; six expansion cards slide into its sides"></a>
  <a href="https://wufferman.github.io/facecast/embed.html#example-macropad"><img src="docs/examples/macropad.gif" width="270" alt="A macro keypad assembles itself; its OLED shows a menu and the keys light up in a rainbow"></a>
  <a href="https://wufferman.github.io/facecast/embed.html#example-keyboard"><img src="docs/examples/keyboard.gif" width="270" alt="A keyboard assembles from its case, plate and keycaps, then a rainbow wave runs across the keys"></a>
</p>
<p align="center"><a href="https://wufferman.github.io/facecast/teaser.html"><b>▶ See the Aster One teaser and launch page</b></a> (or <a href="docs/examples/teaser.mp4">watch the film with sound</a>): a made-up concept phone with satellite internet built in, that comes apart, flies through its circuit board and connects to a satellite in orbit, all from one project.</p>
<p align="center"><sub>Made from real open-hardware CAD files: <a href="#real-cad-files-parts-that-fit-together">a laptop, a macro keypad and a keyboard</a>. Click one to play it live.</sub></p>

---

## Why

Product shots and marketing renders often need a device that looks *on*: a screen
showing the app in use, a status LED blinking, a button pulsing while it charges, a
ticker scrolling across a display. Doing this in a full 3D package means UV-unwrapping
CAD exports, building emissive materials and rendering by hand.

facecast does the boring parts for you:

1. **Drop in a model** (GLB, GLTF, OBJ, STL or STEP).
2. **Click a face.** The selection grows across connected triangles that face the same way.
3. **Make it a Surface.** facecast generates UVs and builds an overlay mesh. The original model is never modified.
4. **Stack content on it:** presets, generators, images, video, GIFs, Lottie or your own GLSL shader.
5. **Animate and export:** keyframes, camera moves, then MP4, WebM, PNG, GIF, GLB or a single-file HTML viewer.

Everything runs locally in the browser. Nothing is uploaded.

<p align="center"><img src="docs/editor.png" alt="The facecast editor: face selection tools on the left, the 3D viewport in the middle, surface and layer inspector on the right, timeline at the bottom" width="900"></p>

## Features

**Import and view**
- Drag and drop **GLB / GLTF, OBJ, STL and STEP** (STEP through OpenCascade compiled to WebAssembly, loaded only when needed).
- Orbit, pan and zoom; automatic framing; Y-up / Z-up toggle for CAD files.
- Studio lighting with a built-in procedural softbox environment, or **your own HDRI** (`.hdr` / `.exr`); a soft ground shadow; solid, gradient or transparent backgrounds.
- Four **procedural sample models**, generated in code: a handheld, a smartwatch, a smart speaker and a charging dock, each with ready-made Surfaces. **Samples → Example projects** opens finished projects, such as the phone sliding into the dock with camera clips and a soundtrack, and three made from [real open-hardware CAD files](#real-cad-files-parts-that-fit-together): a laptop with expansion cards, a macro keypad and a keyboard.

**Selecting faces**
- Click to select a **surface region**: connected triangles whose normals stay within an adjustable angle tolerance.
- Compare against the clicked face (flat panels) or the neighbouring face (follows gentle curvature, stops at creases).
- <kbd>Shift</kbd>-click adds and <kbd>Alt</kbd>/<kbd>Ctrl</kbd>-click removes. Works across several meshes.
- UV generation per Surface: **planar** (best-fit plane, upright by default), **box** and **cylindrical** (axis auto-detected), with rotation, scale, offset and flip.

**Part materials**
- CAD and STL files usually arrive flat grey. In **Materials**, select parts and give them a real finish from a library of 23: aluminium, space grey, anodised black or blue, brushed steel, chrome, titanium, gold, copper, brass, black, white and glossy plastic, soft-touch, rubber, clear, smoked and frosted glass, clear plastic, ceramic, car paint, fabric and circuit board.
- Tune colour, metalness, roughness, clearcoat, transmission (glass) and opacity. Colour, metalness, roughness and opacity can be keyframed, for colour variants or a fade.
- **Parts** covers whole parts; **Faces** covers only the selected faces, for models that are one mesh (most STL files). **Same colour** adds every part that has the same colour in the CAD file.
- Materials are saved in the project and carried into every export: movies and stills, GLB, the HTML player (keyframes included) and `<facecast-viewer>`. Removing one gives the parts their own look back. The AI setup and local agents can set them too (`materials` in the setup format).
- No extra cost while drawing: parts share one material per finish instead of each having its own, so there are no extra draw calls. Face regions add one draw call each, like a Surface. Only keyframed materials do any work per frame. Transmission (glass) adds a render pass while it is in view, as glass on Surfaces already does.

**Motion: parts that move and stretch**
- In **Motion**, select parts and press **Move parts**: they move, turn and stretch as one piece around a pivot (its start, centre or end: a hinge for a lid). Move and Turn can be keyframed.
- **Stretch section** stretches the selected section along its longest side, like a bellows or an antenna; what lies beyond it moves along, and the rest stays put. **Stays put** picks which end of the zone doesn't move. It works on models that are one mesh (most STL files), because it stretches a zone of the model, not a part.
- Looping motions that need no keyframes: **breathe** (stretch in and out), **float**, **bounce**, **wiggle**, **spin** and **shake**, each with an amount, speed and delay. They add to keyframes.
- Surfaces, part materials and selections on a stretched part stretch with it. Rigs are saved in the project and carried into movies and stills, GLB (posed at the current time), the HTML player (it plays them) and `<facecast-viewer>`. Removing one puts the parts back as modelled. The AI setup and local agents can set them too (`rigs` in the setup format).
- Cost: moving a part only changes its transform, so it is free. A stretch rewrites the vertices of the meshes that reach into its zone, only on frames where the stretch changes (about 0.6 ms per frame for a 77k-vertex laptop on a laptop CPU).

**Content.** Each Surface holds a stack of layers with blend modes and opacity.
- Media: **PNG / JPG / SVG**, **MP4 / WebM video** (loop, trim, speed, start offset), **animated GIF**, **Lottie JSON**.
- Generators, each with live parameters:
  - Blink / pulse / double-blink, breathing light, solid colour, gradient
  - Text: static, scrolling ticker, credits roll, typewriter
  - Progress bar / ring / battery segments, loading spinner
  - Waveform (oscilloscope or audio), bar graph, line chart (random, sine or your own values)
  - **Screen UI mock**: titles, animated values, bars, charts and buttons from a JSON template
  - **Custom GLSL fragment shader** with `iTime` and `iResolution` (Shadertoy style)
- **Basic building blocks** to compose anything: **shape** (rect, rounded box, ellipse, ring, arc, pie, triangle, polygon, star, line), **label** (positioned text), **icon** (~55 built-in line icons), **path** (any SVG path, with a "draw" line-drawing animation) and **pattern** (stripes, checker, dots, grid, scanlines, rays).
- **Motion presets on any layer**:
  - entrances: fade, slide, pop, zoom, wipe;
  - exits: fade, slide, shrink;
  - loops: pulse, breathe, spin, float, bounce, shake, wiggle, blink.

  Stack them and set duration, delay, amount, direction, easing and pivot. No keyframes needed.
- **Interaction:** a **Touch** layer shows a fingertip tapping, long-pressing or swiping the screen with a ripple. A **physical press** moves a real button into the device (press track with down–hold–up keys and adjustable depth).
- Material per Surface: emissive strength, reflective glass cover, roughness, and **LCD subpixel / OLED dot / pixel-grid looks**.
- **Selective bloom**: only emissive surfaces glow, the rest of the scene stays crisp.
- **Typography:** 16 built-in font families (sans, grotesque, geometric, humanist, rounded, industrial, several
  serifs, slab, typewriter, handwritten), all from fonts already on the computer; weights from Thin to Black,
  italic, upper/lower/title case, letter spacing, line height, outline and shadow, for text, labels and the UI mock.
- **Your own fonts:** upload `.ttf`, `.otf`, `.woff` or `.woff2`, or pick any font installed on your computer
  (*Font → Font on this computer…*, in Chromium-based browsers). They are embedded, so they travel inside projects,
  shares and exports; variable fonts get real weights.
- **Masks (track mattes):** a layer can show only inside (or outside) the layer below it, for reveals, wipes, cut-outs and screen-in-screen.
- **Presets**: Phone screen, Status LED blink, Charging pulse, Notification, Scrolling ticker, Equalizer, Shader art.

**Timeline**
- Play, pause, scrub, loop, duration and frame rate.
- **Scenes:** name sections of the timeline ("Idle", "Incoming call", "Charging") in the Scenes row, then let viewers switch between them with buttons. Each scene loops or continues into another. A button plays the scene's own animation from its start, whenever it is pressed, and **blends in** from whatever is on screen: the camera glides over (even after the viewer orbited away), objects move from where they were, and screens and glow cross-fade. Set *blend in* per scene (0.3–3 s, or *cut in*).
- **Clips:** drag a layer's bar in the timeline (or type times in the inspector) to choose when an effect starts and ends, with optional fade in/out. The effect's own animation starts when its clip begins.
- Keyframes (◆) on layer visibility, opacity, surface emissive strength and any numeric, colour or on/off generator parameter, with linear, ease-in, ease-out, ease-in-out and step easing.
- **Camera shots**: save views as camera keys. facecast interpolates between them by orbiting around the target.
- **Camera moves:** frame a view, then choose a move: orbit, push in, pull out, crane up or down, slide sideways, reveal, close-up, follow object or hold. Set when it starts, how long it lasts and how strong it is, and facecast writes the camera keys. Moves focused on an object keep it in frame while it moves, for example following a part as it slides into another.
- **Clips:** save a camera move's time range as a named clip. In *Export → Movie* or *GIF*, render one clip, a custom range, or every clip as separate files.
- Turntable spin and playback of glTF animation clips.
- **Soundtrack:** add an MP3, M4A, WAV, OGG or FLAC file. It shows as a waveform row (drag it to change where the audio starts) and is analysed into a small reaction track (about 0.4 kB per second). Any layer can **react to sound**: opacity, scale or any numeric parameter follows the level, bass, mids or treble. Bar graphs and line charts can show the music directly. Movie exports include the audio.
- **Several 3D files in one project:** add more models (or samples) in the Objects panel, then position, rotate and scale each one, with keyframes (▣ rows in the timeline). Attach an object to another and they move together, like a watch strapped to a phone that slides in. **Insert / remove animation:** place an object where it ends up (seated inside another), choose a direction, and facecast builds the move, either a straight slide or an angled approach that lines up with the opening, pauses, and pushes in. Each object keeps its own Surfaces, hidden parts and animation clip.

**Workflow**
- Undo and redo, keyboard shortcuts, first-run guide.
- **History, like a git log:** the clock button in the top bar lists every change, newest first, with who made it (you, a connected agent, the AI setup dialog, or someone you watch on the network), when, and what changed. **Take back** undoes just that change and keeps everything done after it (like `git revert`; where you changed the same thing later, your later edit wins and is listed). **Go back here** makes the project exactly as it was then. Both are new entries, so nothing is lost. The history is kept with the autosave and survives a reload; opening another project starts a new one. **Save with history** (in the History panel) writes a `.facecast-history` file: open it, or drop it on the editor, and the history continues; sending a project over the network includes it too (a checkbox in *Share*). Plain `.facecast` saves and exports never include the history.
- **Move and rotate handles** on objects (W / E / R switch move, rotate, scale; <kbd>Alt</kbd>+arrows nudge), over a **floor grid** with optional **snapping** (G / S). **Auto-key** (K) records keyframes while you drag, and the selected object's **motion path** is drawn in the viewport.
- **Multi-monitor:** the Windows menu (top bar) moves the left panel, the Inspector or the Timeline into its own browser window. Put the timeline on a second screen and give the viewport the whole first one. Shortcuts and drags work in every window; closing a window docks the panel back.
- **Works offline** after the first visit (installable web app); STEP files import in a background worker with a progress message.
- **Edit / Preview** switch in the top bar (or press **V**). *Edit* is the fast working view: frames skip the post-processing chain (glow, anti-aliasing) and use lighter shadows and Surface textures, roughly twice the frame rate. *Preview* shows everything exactly as exports look. Exports always render at full quality.
- Lean rendering: hidden internal parts of CAD models, Surfaces facing away and off-screen content are skipped; texture sizes follow on-screen size. Add `?perf` to the URL for a live performance overlay.
- Mobile-friendly: preview quality adapts to the device (Auto / High / Balanced / Low) and lowers resolution automatically when frames get slow, the editor only renders when something changes, and exports always render at full quality.
- Autosave to IndexedDB, plus portable **`.facecast` project files**.

## Quick start

Use the hosted app: **https://wufferman.github.io/facecast/**

Or run it locally (Node 20+):

```bash
git clone https://github.com/Wufferman/facecast.git
cd facecast
npm install
npm run dev
```

Or run your own copy in a container (no Node needed):

```bash
docker run -d --name facecast -p 8080:8080 --restart unless-stopped ghcr.io/wufferman/facecast
```

Then open http://localhost:8080/. The image is published to this repository's packages on every
change to `main` (`latest`, plus a tag per commit and per release). It only serves the app's
files; everything still runs in your browser, so projects stay on your computer. To build it
yourself: `docker build -t facecast .` (add `--build-arg BASE_PATH=/facecast/` to serve it under a
sub-path). For a local agent or network sharing, connect the helper to this address in the
**Agent** dialog as usual: it builds the one-click bundle for whichever editor you use.

Then:

1. Pick **Samples → Handheld device**, or drop your own model on the window.
2. Click the display. Press **Create Surface** (or <kbd>Enter</kbd>).
3. In the inspector, choose **Apply preset → Phone screen**, or **Add layer → Screen UI mock**.
4. Click the LED, create another Surface and apply **Status LED blink**.
5. Orbit to a start view and press **Add camera key**. Move the playhead, orbit to a second view and add another key.
6. Press **Export → Movie → 1080p → Render MP4**.

Other scripts:

| Script | What it does |
| --- | --- |
| `npm run build` | Viewer runtime + type check + production build into `dist/` |
| `npm test` | Unit tests (Vitest): flood fill, UV projection, timeline, project files |
| `npm run e2e` | Playwright smoke tests against the production build |
| `npm run lint` / `npm run typecheck` | ESLint / TypeScript |

## Let an AI design the effects

**AI setup** (top bar) writes a prompt you can paste into any AI chat assistant:

1. Describe what you want, e.g. *"show an incoming call from 2 to 5 s and make the LED blink red during it"*.
2. Copy the prompt. It contains:
   - instructions for the AI;
   - a reference of every generator, parameter, material, clip, keyframe and scene option;
   - a table of the model's parts with size, position and which way they face;
   - the current setup as JSON.
3. Paste the AI's reply back. facecast finds the JSON, validates it (clamping values and reporting problems), shows what will change, and applies it as one undoable step.

The exchange format is `facecast-setup` JSON. Existing Surfaces keep their faces (`"target": "existing"`).
New ones can target a whole part (`{ "mesh": "LED" }`) or the faces of a part pointing one way
(`{ "mesh": "Body", "facing": "back" }`).

### Or let a local agent work in the editor (MCP)

An AI agent on your computer can also work **directly in the open editor**, through a small
[MCP](https://modelcontextprotocol.io) server: [`mcp/facecast-mcp.mjs`](mcp/facecast-mcp.mjs). It is one file with no
dependencies (Node.js 18+); the editor also offers it as a download under **Agent** in the top bar.

1. Install it in your agent:
   - **One click:** *Agent → Download facecast.mcpb* builds an MCP Bundle for the editor you are using. Open the file, or drop it
     into the extension settings of a desktop chat app that installs MCP Bundles. The app supplies Node.js.
   - **By hand:** register a stdio MCP server that runs `node /path/to/facecast-mcp.mjs`:
     ```json
     { "mcpServers": { "facecast": { "command": "node", "args": ["/path/to/facecast-mcp.mjs"] } } }
     ```
2. In the editor, open **Agent** and press *Connect to facecast on this computer* (the agent app must be
   open). Or ask the agent to open facecast: its `open_editor` tool opens the editor with a pairing link.
   Either way the **Agent** button turns green, and later visits connect by themselves.
3. Ask for changes, for example *"put a charging animation on the screen, slide the phone into the dock and
   film it with an orbit"*. Every change appears live and is one undo step.

**You and the agent can both work in the editor.** Between prompts, change anything by hand: the agent's next
changes are applied *on top of* your edits instead of replacing the project with the version it last read. When it
sends a whole setup, facecast applies only what the agent changed compared with what it saw, keeps everything you
changed meanwhile (reported back as `kept_user_changes`), and lists fields you both changed as `conflicts`. Every
command also tells the agent what you edited since its last one, so it builds on your work. The AI dialog's
copy-and-paste flow does the same: edits made after copying the prompt are kept when you apply the answer.

| Tool | What the agent can do |
| --- | --- |
| `get_scene`, `get_setup_reference` | Read the project as `facecast-setup` JSON (or a quick summary), the model's parts (filterable by name), the selection, the editor view and the format reference |
| `apply_setup` | Change surfaces, layers, scenes, timeline and look: a whole setup, or with `patch` only the changes, addressed by name (`{"surfaces": {"Screen": {"layers": {"Title": {"opacity": 0.5}, "Old": null}}}}`) |
| `set_object`, `animate_insertion`, `add_sample` | Place and key objects, animate one into another, add sample models |
| `camera_move`, `set_playhead` | Film camera moves (optionally as clips) and play |
| `render_frame` | Look at its work exactly as an export renders it: one frame, or up to 16 times in one labelled contact sheet; from the timeline camera or the editor's view |
| `import_file`, `save_project`, `export_html`, `export_video` | Bring in models, audio, images and fonts from disk; save `.facecast`, a single-file HTML player, or MP4 / WebM / GIF |
| `batch` | Run several of these in one call (e.g. patch, move, film, then a contact sheet) |
| `undo` | Undo or redo |
| `get_history`, `revert_change` | Read the history (who changed what, when) and take back one change, keeping later work, or go back to a version |

Renders wait until models, fonts and media are ready, and work while the editor's tab is in the background.

**You see what the agent does.** While it works, a badge in the viewport says *Agent is editing…* and what it is
doing (*Moving Watch*, *Applying a setup*); the surfaces and objects it changes glow briefly. The view holds its last
frame while a command seeks the timeline or renders, then fades to the result, so nothing flickers. A moment after
its last command the badge turns into *Agent done · 3 changes*, with **Undo** to take back the whole round at once
(offered when you didn't edit in between).

**Updates.** Most of the agent's tools are defined by the editor, not the server: when an editor connects, it sends
its current tool list and the server offers those (clients are told the list changed). New or improved tools
therefore reach you with the editor, without reinstalling anything. When the server itself is older than the
editor's, the **Agent** button shows a dot and the Agent dialog offers the new `facecast.mcpb` in one click; the
agent is told once, too. The server never downloads or replaces its own code: it runs on your computer with your
permissions, so updating it stays your decision.

**How it connects.** The server listens on `127.0.0.1` only, and the editor tab polls it for commands. Every request needs
the token from the pairing link and must come from the editor's origin (or localhost). The editor can also ask a
running server for the token (*Connect to facecast on this computer*); the server only gives it to the editor
address it was set up for, and `--no-pair` turns this off. Some browsers ask before a website may reach your own
computer: allow it.

- **Pair once.** The token and port are kept in `~/.facecast-mcp/pairing.json` (readable only by you). When your agent
  app restarts the server, an editor tab that is already open reconnects by itself within seconds, with no new link.
  `--new-token` makes a fresh token, which ends access for every editor paired earlier.
- **Fast transfers.** Renders, videos, projects and imported files travel as raw bytes, not base64 inside JSON.
- **Progress.** Video exports, contact sheets and imports send MCP progress notifications, so clients show
  *frame 120 of 300* and don't time out on long jobs.
- **Client hints.** Tools carry titles and read-only / destructive hints (reading the project and rendering are
  read-only, so clients may run them without asking), and results also come as structured JSON.

Options: `--url <editor>` uses another copy of the editor (e.g. `npm run dev` at `http://localhost:5173/`), `--port`
changes the first port tried (default 47621, or the one used last time), and `--state-dir` (or `FACECAST_STATE_DIR`)
moves the pairing file.

## Share with people on the same network

Hand work to a colleague without saving and sending files. Each computer runs the small **facecast helper**,
the same single file as the MCP server ([`mcp/facecast-mcp.mjs`](mcp/facecast-mcp.mjs)).

**Installed the facecast extension (`facecast.mcpb`) in your AI app?** Then that is the helper: nothing else to
install. Keep the app open (it starts facecast), open **Share** and press *Connect to facecast on this computer*.
The editor finds it and connects without a link, and on later visits connects by itself.

Without an AI app, run the helper on its own (Node.js 18+):

```bash
node facecast-mcp.mjs --helper
```

It opens the editor with a link that connects it. Then, under **Share** in the top bar, turn on *Visible on this network*:

- **People nearby** appear by themselves (or add someone by the address their Share dialog shows, on networks
  that block discovery).
- **Send a copy:** they get the project with its models and media, once they accept.
- **Hand over:** they continue editing and you watch their changes live, so one person can prepare while the
  other finishes.
- **Watch:** ask to see someone's project and changes live. While you watch, **Take over** asks them to hand it
  to you, and the roles swap.

Projects go straight from one computer to the other, never through the internet. Nothing is shared until the
other person accepts, and a helper only listens on the network while sharing is on. Data travels unencrypted
inside your network, so share on networks you trust. Options: `--share-port` (default 47640) and
`--discovery-port` (UDP, default 47641).

## Embed on any website: `<facecast-viewer>`

`facecast-viewer.min.js` is a drop-in web component in the spirit of `<model-viewer>`. Point it at a
`.facecast` project and it rebuilds the live preview: model, animated Surfaces, timeline, camera moves
and glow. It also plays plain `.glb` / `.gltf` files (Draco, Meshopt and KTX2 included).

```html
<script src="https://wufferman.github.io/facecast/facecast-viewer.min.js"></script>
<facecast-viewer src="my-device.facecast" camera-controls autoplay ar>
  <button slot="hotspot-led" data-position="0.26 0.63 0.05" data-normal="0 0 1">Status LED</button>
</facecast-viewer>
```

It supports model-viewer's familiar API:
- **Camera:** `camera-controls`, `camera-orbit`, `camera-target`, `field-of-view` and their min/max limits, `auto-rotate`, `interaction-prompt`.
- **Loading:** `poster`, `loading`, `reveal`, a progress bar.
- **Look:** `environment-image`, `skybox-image`, `exposure`, `tone-mapping`, `shadow-intensity` / `shadow-softness`.
- **Annotations:** hotspots.
- **AR:** WebXR on Android, where the Surfaces keep animating, and Quick Look on iOS. Experimental.
- **JS API:** `play()`, `pause()`, `currentTime`, `toBlob()`, `exportScene()`, `positionAndNormalFromPoint()` and more, plus events, slots, CSS custom properties and parts.

**Loading in stages.** A `.facecast` file is read while it downloads: a small poster image (saved in the file) appears almost at once, the model becomes interactive as soon as everything except the soundtrack has arrived, and the sound button appears when the audio lands. On a 1 MB/s connection, a 2.7 MB project with a minute of audio shows its poster after 0.14 s and is interactive after 0.22 s. The single-file HTML export is staged the same way.

**Editable or view-only.** *Export → Project* (or *3D & web*) → **Visitors get** decides what the copy for viewers is:
- **Editable file:** a normal `.facecast`. Anyone who downloads it can open and edit it in facecast.
- **View only:** it plays in `<facecast-viewer>` exactly the same and still loads in stages, but facecast refuses to open it. Unzipping it
  shows only the poster: the project and every asset are encrypted (AES-GCM). Optionally, **Only on sites** limits where it plays
  (those sites and their subdomains, plus localhost for testing). The site list is part of the key, so editing it breaks the file.
  Keep your editable project to make changes later. A browser has to decode what it shows, so like any 3D on the web a determined
  person can still capture it; this stops the easy ways to copy, re-edit and re-publish your work.

The setting is saved with the project. An agent's `save_project` tool takes `view_only` and `domains` too.

**Sound.** Viewers start muted, with a sound button (part `audio-button`, property `muted`, `sound-ready` event). In the editor, *Soundtrack → In viewers* decides what viewers get:
- **Embed:** the audio travels in the file, compressed automatically to mono AAC/Opus (a 3-minute song is about 1.1 MB instead of ~2.9 MB as MP3).
- **Link:** the file stays small, and the audio streams from a URL only when someone turns sound on.
- **Leave out:** no audio in viewers.

The visuals react to the music in all three cases, because the reaction track (~66 kB for 3 minutes) is always included.

facecast extras: `autoplay` plays the project timeline; `scene`, `scene-buttons`, `playScene()` and `[data-scene]` buttons switch scenes; plus `camera-animation`, `bloom`, `background` and `quality`.
See the **[live examples and full reference](https://wufferman.github.io/facecast/embed.html)**. In the editor,
Export → 3D & web gives you a ready-made snippet.

### Examples

GitHub doesn't run scripts in READMEs, so each preview below was recorded from the
`<facecast-viewer>` element itself. Click a preview to open the live, interactive version.

#### A facecast project with hotspots

<a href="https://wufferman.github.io/facecast/embed.html#example-project"><img src="docs/examples/project.gif" width="480" alt="Handheld device with an animated app screen, a blinking LED and two hotspot labels"></a>

```html
<facecast-viewer src="handheld.facecast" camera-controls autoplay ar>
  <button slot="hotspot-led" data-position="0.26 0.63 0.05" data-normal="0 0 1">Status LED</button>
  <button slot="hotspot-button" data-position="0 -0.56 0.06" data-normal="0 0 1">Home button</button>
</facecast-viewer>
```

#### Scenes, activated with buttons

The project defines named scenes on its timeline: *Idle* loops, *Incoming call* plays once
and returns to Idle, *Charging* loops. Inside each scene, the effects start and end
where their clips sit on the timeline.

<a href="https://wufferman.github.io/facecast/embed.html#example-scenes"><img src="docs/examples/scenes.gif" width="480" alt="Switching between Idle, Incoming call and Charging scenes with buttons"></a>

```html
<facecast-viewer id="phone" src="phone.facecast" scene="Idle" autoplay></facecast-viewer>

<!-- Any button on the page; the active one gets data-active and aria-pressed="true" -->
<button data-scene="Incoming call" data-for="phone">Incoming call</button>
<button data-scene="Charging" data-for="phone">Charging</button>

<script>
  phone.playScene('Charging');
  phone.addEventListener('scene-change', (e) => console.log(e.detail.scene));
</script>
```

Add the `scene-buttons` attribute for a built-in button row, as in the preview above.

A button can be pressed at any moment: the scene always starts from its beginning and blends in
from what the viewer sees (camera, objects, screens), over the scene's transition time (default
0.6 s; set it per scene in the editor, or `"transition": { "duration": 1, "ease": "easeInOut" }`
in a setup). The same happens when a scene hands over to its `next` scene.

#### Objects moving together, camera clips and sound

A phone drops into a charging dock. The insertion helper animated it into the slot, three camera
moves (follow, close-up, orbit) became the clips *Docking*, *Charging* and *Showcase*, and an
8-second soundtrack (about 50 kB in the file) drives the dock light. The whole project was built
by a script, [`scripts/examples/dock.mjs`](scripts/examples/dock.mjs), through the same actions
and setup format the editor uses.

<a href="https://wufferman.github.io/facecast/embed.html#example-dock"><img src="docs/examples/dock.gif" width="480" alt="A phone drops into a charging dock; the screen fills a charging ring and the dock light glows"></a>

```html
<facecast-viewer src="dock.facecast" autoplay scene-buttons></facecast-viewer>
```

Viewers start muted; the sound button appears when the audio has loaded (`sound-ready` event).

#### Real CAD files: parts that fit together

Three projects start from open-licensed STEP files of real hardware. Each part is its own model in
the project, lined up in the shared CAD coordinates and animated into place with the insertion helper.

| | |
| --- | --- |
| <a href="https://wufferman.github.io/facecast/embed.html#example-laptop"><img src="docs/examples/laptop.gif" width="400" alt="A laptop opens its lid and wakes up; six expansion cards slide into its sides and light up a row of dots on the screen"></a> | **Framework Laptop 16.** The lid opens with a glTF clip inside the model. The screen wakes, the numpad runs a rainbow shader, and six expansion cards (a second model) slide into their bays. Each one turns a dot on the screen green and flashes the side LED. |
| <a href="https://wufferman.github.io/facecast/embed.html#example-macropad"><img src="docs/examples/macropad.gif" width="400" alt="A macro keypad assembles itself layer by layer; its OLED shows a menu and the keys light up in a rainbow"></a> | **Adafruit MacroPad RP2040.** Board, keyplate with switches, and keycaps drop onto the bottom plate. Then the OLED shows a menu with a volume bar, and the twelve keys light up. |
| <a href="https://wufferman.github.io/facecast/embed.html#example-keyboard"><img src="docs/examples/keyboard.gif" width="400" alt="A 60 percent keyboard assembles from its case, plate and keycaps, then a rainbow wave and typing ripples run across the keys"></a> | **Open Source Sixty keyboard.** Plate with switches, top case and keycaps drop into the case, then an RGB wave with typing ripples runs across all 61 keys. |

The models were converted from STEP and simplified by [`scripts/examples/cad-models.mjs`](scripts/examples/cad-models.mjs),
and the projects were built by [`laptop.mjs`](scripts/examples/laptop.mjs), [`macropad.mjs`](scripts/examples/macropad.mjs)
and [`keyboard.mjs`](scripts/examples/keyboard.mjs). The models keep their own licenses
(CC BY 4.0, MIT and Apache 2.0): see [`public/samples/CREDITS.md`](public/samples/CREDITS.md). The examples
are demonstrations, not endorsed by or affiliated with the products' makers.

#### A product teaser and its launch page

<a href="https://wufferman.github.io/facecast/teaser.html"><img src="docs/examples/teaser.gif" width="480" alt="A made-up concept phone: its camera halo lights up, it comes apart into seven layers, the camera flies over the circuit board to a tiny satellite receiver, the phone rebuilds itself, runs its apps and camera, connects to a satellite in orbit over the night side of the Earth, and ends on a title card"></a>

**Aster One** is a made-up concept phone, built to show everything at once in a 46-second launch film.
Its pitch is satellite internet built in, through a patent-pending receiver chip of 1.6 mm. None of it is real: the phone, the
receiver, the AsterLink network and the speeds are fiction, invented for this example.

- **Awaken.** The camera halo draws itself, and the power button presses in to wake the screen behind a circular mask.
- **Inside.** The phone fans apart into seven layers, the camera drives across the circuit board (solder mask, vias, shields, silkscreen) and racks focus onto the satellite receiver. Then the parts slide back in.
- **Display.** A Lottie unlock, icons that pop in, finger taps and a swipe, a camera app with a masked video viewfinder, live widgets and a notification.
- **Camera.** The action button fires a double flash while the halo spins, and a periscope rig shows the 5× telephoto.
- **Everywhere.** The phone loses signal under a night sky, the camera cuts to orbit over the Earth's night side, a satellite (foil, solar cells, dish) locks on, and a beam of data packets comes down to the phone, which runs a speed test.
- **Finale.** A hero turn and an end card.

The charging coil, the speaker and the lens coatings follow a synthesized soundtrack. Titles are layers on a screen surface with portrait variants.
Watch the [full film with sound](docs/examples/teaser.mp4) (720p MP4, 46 s), or the cut-downs exported from the same timeline's edits:
[30 s](docs/examples/aster-one/aster-one-30s.mp4), [15 s](docs/examples/aster-one/aster-one-15s.mp4),
[6 s](docs/examples/aster-one/aster-one-6s.mp4) and [vertical 15 s](docs/examples/aster-one/aster-one-vertical-15s.mp4), each with an SRT caption file.

The [launch page](https://wufferman.github.io/facecast/teaser.html) ([`public/teaser.html`](public/teaser.html)) plays the same
file in one `<facecast-viewer>`: scrolling plays its six scenes, and hotspots follow the buttons and the halo.
The parts come from [`scripts/examples/phone-models.mjs`](scripts/examples/phone-models.mjs) and the project from
[`scripts/examples/teaser.mjs`](scripts/examples/teaser.mjs).

```html
<facecast-viewer id="phone" src="teaser.facecast" scene="Awaken" autoplay ar></facecast-viewer>
<script>
  // Each chapter of the page plays its scene when it scrolls into the middle of the screen.
  new IntersectionObserver((entries) => entries.forEach((e) => e.isIntersecting && phone.playScene(e.target.dataset.scene)),
    { rootMargin: '-45% 0px -45% 0px' }).observe(document.querySelector('[data-scene="Inside"]'));
</script>
```

#### Staging: auto-rotate on a transparent background

<a href="https://wufferman.github.io/facecast/embed.html#example-staging"><img src="docs/examples/staging.gif" width="480" alt="Smart speaker turning slowly with a glowing light ring and an equalizer display"></a>

```html
<facecast-viewer src="speaker.facecast" autoplay
  auto-rotate auto-rotate-delay="0" rotation-per-second="20deg"
  camera-animation="none" camera-orbit="30deg 65deg 105%"
  background="transparent" shadow-intensity="1.5">
</facecast-viewer>
```

#### A plain (Draco-compressed) GLB

<a href="https://wufferman.github.io/facecast/embed.html#example-glb"><img src="docs/examples/glb.gif" width="480" alt="A GLB file shown with gentle camera motion"></a>

```html
<facecast-viewer src="model.glb" camera-controls tone-mapping="neutral" exposure="1.1" loading="lazy">
</facecast-viewer>
```

Not supported compared with model-viewer: AR through a separate system AR app (it needs a public GLB URL), variants, scene-graph
material editing and STEP models. Each element uses its own WebGL context, so keep it to about a dozen per page.

## Supported formats

| Import | Notes |
| --- | --- |
| `.glb`, `.gltf` | Self-contained glTF, including Draco, Meshopt and KTX2 (Basis) compression. Animation clips can be played on the timeline. `.gltf` files that reference external `.bin` or texture files are not supported; convert to `.glb`. |
| `.obj` | Geometry only. Materials (`.mtl`) are ignored and replaced with a neutral grey; give parts a finish under **Materials**. |
| `.stl` | Binary or ASCII. Unindexed triangles are welded for region selection. |
| `.step`, `.stp` | Tessellated with occt-import-js (≈7.6 MB WASM, downloaded on first use). |
| `.png`, `.jpg`, `.webp`, `.svg`, `.gif`, `.mp4`, `.webm`, `.json` (Lottie) | Dropped onto the selected Surface as a new layer. |
| `.hdr`, `.exr` | Equirectangular environment map for lighting and reflections. |
| `.facecast` | facecast project (zip). |

## Export

| Output | How |
| --- | --- |
| **MP4 (H.264)** | Rendered offline frame by frame, encoded with WebCodecs and muxed with mp4-muxer. 720p, 1080p, 4K, square, vertical 9:16, portrait 4:5 or custom size. Quality: Standard, High (default) or Maximum. Colour is converted by facecast itself (BT.709, standard video range, chroma averaged per 2×2 block), so edges stay clean on every machine and players show the right colours. |
| **WebM (VP9/VP8)** | Same pipeline with webm-muxer. Encoded at full colour resolution (VP9 4:4:4) where the browser supports it: the best choice when thin, saturated details move. Supports a transparent background where the browser can encode alpha. |
| **PNG sequence** | Zip of numbered PNGs, with optional transparency. Works in every browser. |
| **Still PNG** | Any frame, up to 8K, with optional transparency. |
| **Animated GIF** | Short loops (e.g. an LED blink), using one shared palette so colours don't flicker. |
| **GLB** | The model with every Surface baked in as a textured, emissive mesh, using the frame at the playhead. |
| **HTML viewer** | One self-contained `.html` file: runtime, model, live animated Surfaces, camera moves and media inline. Open it directly or embed it with an `<iframe>`. |
| **Project** | `.facecast` zip with the model, Surfaces, layers, keyframes, shots and all media. |

**Rendering is deterministic.** Movie export never records the screen in real time.
For each frame facecast sets the timeline time, waits until every video layer has seeked
to exactly that frame, renders at the output resolution and passes the frame to the
encoder. A slow machine takes longer but never drops frames.

### Limitations

- **A GLB can't hold animation on its Surfaces.** glTF has no standard way to store
  canvas, video or procedural textures, so a GLB holds one frame. Use the HTML viewer for
  live surfaces or a movie for video.
- Exports use several CPU cores: frames are read back from the GPU asynchronously and converted (video) or
  palette-matched (GIF) on worker threads while the next frames render. Rendering itself runs on your GPU.
- MP4 and WebM encoding need **WebCodecs**: Chrome, Edge and other Chromium browsers, or
  recent Safari and Firefox. If a format is unavailable, the dialog says so; PNG sequences
  work everywhere.
- Transparent video is WebM only (H.264 has no alpha channel) and depends on the browser's
  VP9 alpha support.
- Overlays follow mesh transforms and the turntable, but **not skinning or morph targets**.
  Animated characters show the overlay in the bind pose.
- Very large meshes (millions of triangles) work but building the selection graph for a
  mesh the first time can take a moment.
- Video layers play in the preview through the browser's video element. In exports they
  are seeked frame by frame, which is exact but slower for long clips.

## Architecture

```
src/
  core/        Pure TypeScript, unit-tested: adjacency + flood fill, UV projection,
               timeline/easing/camera interpolation, project (zip) serialization
  content/     Layer compositor (Canvas 2D), media sources (image, video, GIF, Lottie),
               procedural generators, shared GLSL runner
  three/       Engine (model, overlays, selection, time), stage (environment, lights,
               shadow, background), post-processing (HDR bloom + tone mapping),
               surface material, loaders, sample models, React viewer
  export/      Offline frame renderer, MP4/WebM encoder, PNG/GIF, GLB, HTML viewer
  viewer/      Standalone runtime inlined into exported HTML files
  state/       Zustand stores: undoable document, UI, playhead, asset blobs, autosave
  ui/          Panels, inspector, timeline, export dialog
  agent/       Connection to a local agent: polling bridge and the commands it can run
mcp/           facecast-mcp.mjs: zero-dependency MCP server (stdio) that relays to the editor
```

- **The document is plain JSON** (`src/types.ts`): Surfaces reference triangles by
  object id, `meshKey` (mesh index in traversal order) and triangle index, layers hold parameters and
  keyframe tracks. Binary assets are stored next to it by id, which keeps undo cheap and
  project files simple.
- **One engine, three consumers.** An imperative `Engine` owns the three.js scene. The
  React viewer drives it every animation frame, the exporter drives it frame by frame at
  fixed times, and the HTML viewer runtime reuses the same compositor, materials, stage
  and post-processing. All three produce the same picture.
- **Surfaces are overlays.** Selected triangles are copied into a new mesh, offset
  slightly along the normals and parented to the source mesh. Generated UVs drive a
  canvas texture that serves as both colour and emissive map.
- **Selective bloom without layers.** The scene renders to a half-float buffer, bloom only
  picks up pixels brighter than the threshold (emissive surfaces go above 1.0), and ACES
  tone mapping runs last.

More background is in [DECISIONS.md](DECISIONS.md), and the build log in
[PLAN.md](PLAN.md) and [PROGRESS.md](PROGRESS.md).

## Roadmap

- Per-layer transform (position, scale, rotation inside the Surface)
- More screen looks (CRT scanlines, e-ink) and per-Surface glass tint
- Camera paths with more than two shots per segment (spline) and depth of field
- glTF `KHR_animation_pointer` export for simple emissive blinks inside GLB
- Worker-based encoding and multi-tab rendering for long 4K exports
- `.gltf` with external resources (multi-file drop)

## Contributing

Issues and pull requests are welcome. Please run `npm run lint && npm run typecheck && npm test`
before opening a PR. The core logic in `src/core` is designed to be tested without a browser.

## Support

facecast is free and open source. If it saves you time, you can
[buy me a coffee](https://www.paypal.me/jeffstampe) (PayPal). Thank you!

<img src="docs/support-qr.svg" width="120" alt="QR code for https://www.paypal.me/jeffstampe">

## License

[MIT](LICENSE). The sample models are generated in code and are covered by the same license.
