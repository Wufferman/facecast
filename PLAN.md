# facecast — Plan

facecast is a browser tool that puts live visuals (images, video, procedural
animation) on selected faces of a 3D model and exports them as movies, stills,
GIFs, GLB files and self-contained HTML viewers.

## Milestones

### M0 — Scaffold
- Vite + React + TypeScript, three.js via @react-three/fiber / drei, Zustand.
- ESLint, Vitest, Playwright, GitHub Actions CI + Pages deploy. MIT license.

### M1 — Import and view
- Drag & drop GLB/GLTF, OBJ, STL (STEP via occt-import-js, lazy WASM, time-boxed).
- Orbit/pan/zoom, auto-frame, studio environment, ground contact shadow,
  background: solid / gradient / transparent.
- Procedural sample models: handheld device, smartwatch, smart speaker.

### M2 — Selecting faces
- Triangle adjacency graph (position-welded), click to select a region by
  normal-angle flood fill, Shift adds, Alt removes, adjustable tolerance.
- Named Surfaces made from selections.
- Per-Surface UV generation: planar (best-fit plane), box, cylindrical.
  Rotation, scale, offset, flip.
- Overlay mesh built from the selected triangles, offset along the normals.

### M3 — Content
- Layer stack per Surface with blend modes and opacity.
- Image (PNG/JPG/SVG), video (loop + trim), animated GIF, Lottie JSON.
- Generators: blink/pulse, solid/gradient/breathing, scrolling/typed text,
  progress bar/spinner, waveform/bars/line chart, JSON screen-UI mock,
  custom GLSL fragment shader.
- Surface material: emissive strength, glass, pixel grid / LCD / OLED look.
- Selective bloom (HDR threshold).

### M4 — Timeline
- Global play/pause/scrub/loop, duration + fps.
- Keyframes per layer (visibility, opacity, emissive, generator params).
- Camera shots + interpolated camera keyframes with easing.
- Turntable spin and GLTF clip playback.

### M5 — Export
- Deterministic offline frame rendering → MP4 (WebCodecs + mp4-muxer),
  WebM fallback, PNG sequence zip. Presets, transparent background, progress, cancel.
- Still PNG, animated GIF.
- GLB with baked surface textures; self-contained interactive HTML viewer.
- `.facecast` project zip, IndexedDB autosave.

### M6 — Polish
- Undo/redo, shortcuts, onboarding hints, presets library, performance work.
- README with app-rendered hero image, public live demo.
