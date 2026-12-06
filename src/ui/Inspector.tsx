import { useRef, useState } from "react";
import { useDoc, upsertKey } from "../state/store";
import { useUI, selectionCount } from "../state/ui";
import { usePlayhead } from "../state/playhead";
import type {
  AudioBand,
  AudioLink,
  BlendMode,
  EaseName,
  FitMode,
  Keyframe,
  KeyValue,
  Layer,
  Motion,
  MotionType,
  Projection,
  ScreenLook,
  Surface,
  Tracks,
} from "../types";
import { AUDIO_BAND_LABELS } from "../core/audio";
import { MOTION_INFO, MOTION_TYPES } from "../content/motion";
import { addPressKeys } from "../core/timeline";
import { DEFAULT_PRESS_DEPTH } from "../three/press";
import { uid } from "../core/ids";
import {
  ColorInput,
  Field,
  IconButton,
  NumberInput,
  Section,
  Segmented,
  Select,
  TextInput,
  Toggle,
} from "./controls";
import {
  GENERATORS,
  GENERATOR_LIST,
  defaultParams,
  isGenerator,
} from "../content/generators";
import { ParamRow } from "./ParamEditor";
import { KeyButton } from "./KeyButton";
import { evaluateTrack } from "../core/timeline";
import { EASES } from "../core/easing";
import { PRESETS } from "../presets";
import {
  addMediaLayer,
  applyPreset,
  duplicateSurface,
  mediaKindFromName,
  replaceSurfaceFaces,
} from "../actions";
import type { ParamDef } from "../content/types";
import { engine } from "../three/engine";
import { Icon } from "./icons";

const BLENDS: BlendMode[] = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "lighten",
  "darken",
  "add",
  "difference",
];

function trackKeyOps(tracks: Tracks, name: string, fps: number) {
  return {
    add(t: number, v: KeyValue) {
      tracks[name] = upsertKey(tracks[name] ?? [], t, v, fps);
    },
    remove(id: string) {
      tracks[name] = (tracks[name] ?? []).filter((k) => k.id !== id);
      if (!tracks[name].length) delete tracks[name];
    },
  };
}

function SurfaceInspector({ surface }: { surface: Surface }) {
  const { updateSurface, removeSurface, mutate } = useDoc.getState();
  const fps = useDoc((s) => s.doc.timeline.fps);
  const selection = useUI((s) => s.selection);
  const u = (fn: (s: Surface) => void) => updateSurface(surface.id, fn);
  const tris = surface.parts.reduce((a, p) => a + p.triangles.length, 0);
  const m = surface.material;
  return (
    <>
      <Section
        title="Surface"
        actions={
          <>
            {!surface.screen && (
              <IconButton
                icon="focus"
                title="Show faces"
                onClick={() =>
                  useUI.getState().setSelection(structuredClone(surface.parts))
                }
              />
            )}
            <IconButton
              icon="copy"
              title="Duplicate surface"
              onClick={() => duplicateSurface(surface.id)}
            />
            <IconButton
              icon="trash"
              title="Delete surface"
              onClick={() => {
                removeSurface(surface.id);
                useUI.getState().selectSurface(null);
              }}
            />
          </>
        }
      >
        <Field label="Name">
          <TextInput
            value={surface.name}
            onChange={(v) => u((s) => void (s.name = v))}
            testId="surface-name"
          />
        </Field>
        <div className="muted small">
          {surface.screen
            ? "Screen: drawn over the frame (captions, HUD), unlit and in exact colours"
            : `${tris} triangles`}
        </div>
        {!surface.screen && selectionCount(selection) > 0 && (
          <button
            className="btn wide"
            onClick={() => replaceSurfaceFaces(surface.id)}
          >
            Use current selection as faces
          </button>
        )}
        <Field label="Preset">
          <select
            value=""
            onChange={(e) =>
              e.target.value && applyPreset(surface.id, e.target.value)
            }
            data-testid="preset-select"
          >
            <option value="">Apply preset…</option>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id} title={p.description}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
      </Section>
      <LayersSection surface={surface} />
      {!surface.screen && <InteractionSection surface={surface} />}
      {!surface.screen && (
        <Section title="Material">
          <Field
            label="Emissive"
            extra={
              <KeyButton
                keys={surface.tracks.emissive}
                onAdd={(t) =>
                  u((s) =>
                    trackKeyOps(s.tracks, "emissive", fps).add(
                      t,
                      (evaluateTrack(s.tracks.emissive, t) as number) ??
                        s.material.emissive,
                    ),
                  )
                }
                onRemove={(id) =>
                  u((s) => trackKeyOps(s.tracks, "emissive", fps).remove(id))
                }
              />
            }
          >
            <EmissiveControl surface={surface} />
          </Field>
          <Field
            label="Base color"
            title="Shown where content is transparent (screen off)"
          >
            <ColorInput
              value={m.baseColor}
              onChange={(v) => u((s) => void (s.material.baseColor = v))}
            />
          </Field>
          <Field
            label="Base opacity"
            title="0 lets the original model show through transparent content"
          >
            <NumberInput
              value={m.baseOpacity}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => u((s) => void (s.material.baseOpacity = v))}
            />
          </Field>
          <Field label="Glass">
            <Toggle
              value={m.glass}
              onChange={(v) => u((s) => void (s.material.glass = v))}
              label="Reflective cover"
            />
          </Field>
          <Field label="Roughness">
            <NumberInput
              value={m.roughness}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => u((s) => void (s.material.roughness = v))}
            />
          </Field>
          <Field label="Display look">
            <Select<ScreenLook>
              value={m.look}
              onChange={(v) => u((s) => void (s.material.look = v))}
              options={[
                { value: "none", label: "Smooth" },
                { value: "lcd", label: "LCD subpixels" },
                { value: "oled", label: "OLED / LED dots" },
                { value: "pixel", label: "Pixel grid" },
              ]}
            />
          </Field>
          {m.look !== "none" && (
            <Field label="Pixels across">
              <NumberInput
                value={m.pixelDensity}
                min={8}
                max={800}
                step={1}
                onChange={(v) => u((s) => void (s.material.pixelDensity = v))}
              />
            </Field>
          )}
          <Field
            label="Max texture"
            title="Exports render at this size. The live preview automatically uses smaller textures for small Surfaces (LEDs, buttons) to save CPU and GPU."
          >
            <Select
              value={String(surface.resolution)}
              onChange={(v) => u((s) => void (s.resolution = Number(v)))}
              options={["256", "512", "1024", "2048"].map((v) => ({
                value: v,
                label: `${v} px`,
              }))}
            />
          </Field>
        </Section>
      )}
      {!surface.screen && (
        <Section title="UV mapping" defaultOpen={false}>
          <Field label="Projection">
            <Select<Projection>
              value={surface.uv.projection}
              onChange={(v) => u((s) => void (s.uv.projection = v))}
              options={[
                { value: "planar", label: "Planar (best-fit plane)" },
                { value: "box", label: "Box" },
                { value: "cylindrical", label: "Cylindrical" },
              ]}
            />
          </Field>
          {surface.uv.projection === "cylindrical" && (
            <Field label="Axis">
              <Segmented
                value={surface.uv.axis}
                onChange={(v) => u((s) => void (s.uv.axis = v))}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "x", label: "X" },
                  { value: "y", label: "Y" },
                  { value: "z", label: "Z" },
                ]}
              />
            </Field>
          )}
          <Field
            label="Rotation"
            extra={
              <button
                className="mini-btn"
                title="Rotate 90°"
                onClick={() =>
                  u(
                    (s) =>
                      void (s.uv.rotation =
                        ((s.uv.rotation + 90 + 180) % 360) - 180),
                  )
                }
              >
                ↻90
              </button>
            }
          >
            <NumberInput
              value={surface.uv.rotation}
              min={-180}
              max={180}
              step={1}
              onChange={(v) => u((s) => void (s.uv.rotation = v))}
            />
          </Field>
          <Field label="Scale">
            <NumberInput
              value={surface.uv.scale}
              min={0.1}
              max={5}
              step={0.01}
              onChange={(v) => u((s) => void (s.uv.scale = v))}
            />
          </Field>
          <Field label="Offset U">
            <NumberInput
              value={surface.uv.offset[0]}
              min={-1}
              max={1}
              step={0.005}
              onChange={(v) => u((s) => void (s.uv.offset[0] = v))}
            />
          </Field>
          <Field label="Offset V">
            <NumberInput
              value={surface.uv.offset[1]}
              min={-1}
              max={1}
              step={0.005}
              onChange={(v) => u((s) => void (s.uv.offset[1] = v))}
            />
          </Field>
          <Field label="Flip">
            <div className="row">
              <Toggle
                value={surface.uv.flipU}
                onChange={(v) => u((s) => void (s.uv.flipU = v))}
                label="U"
              />
              <Toggle
                value={surface.uv.flipV}
                onChange={(v) => u((s) => void (s.uv.flipV = v))}
                label="V"
              />
            </div>
          </Field>
          <p className="hint">
            Content is drawn at the surface's own aspect ratio (
            {(engine.surfaceVisual(surface.id)?.aspect ?? 1).toFixed(2)}:1). Use
            each layer's Fit setting for images and video.
          </p>
          <button
            className="btn wide"
            onClick={() =>
              mutate(
                (d) =>
                  void (d.surfaces.find((s) => s.id === surface.id)!.uv = {
                    ...surface.uv,
                    rotation: 0,
                    scale: 1,
                    offset: [0, 0],
                    flipU: false,
                    flipV: false,
                  }),
              )
            }
          >
            Reset UV transform
          </button>
          {surface.uv.window && (
            <p className="hint">
              Cropped to x {surface.uv.window[0]}–{surface.uv.window[2]}%, y {surface.uv.window[1]}–{surface.uv.window[3]}% of the faces (the rest is under another part).{' '}
              <button className="mini-btn" onClick={() => u((s) => void delete s.uv.window)}>
                Remove crop
              </button>
            </p>
          )}
        </Section>
      )}
    </>
  );
}

function EmissiveControl({ surface }: { surface: Surface }) {
  const time = usePlayhead((s) =>
    surface.tracks.emissive?.length ? Math.round(s.time * 15) / 15 : 0,
  );
  const fps = useDoc((s) => s.doc.timeline.fps);
  const animated = !!surface.tracks.emissive?.length;
  const value = animated
    ? ((evaluateTrack(surface.tracks.emissive, time) as number) ??
      surface.material.emissive)
    : surface.material.emissive;
  return (
    <NumberInput
      value={value}
      min={0}
      max={10}
      step={0.05}
      onChange={(v) =>
        useDoc.getState().updateSurface(surface.id, (s) => {
          if (animated)
            s.tracks.emissive = upsertKey(
              s.tracks.emissive,
              usePlayhead.getState().time,
              v,
              fps,
            );
          else s.material.emissive = v;
        })
      }
    />
  );
}

function LayersSection({ surface }: { surface: Surface }) {
  const selectedLayerId = useUI((s) => s.selectedLayerId);
  const selectSurface = useUI((s) => s.selectSurface);
  const { addLayer, removeLayer, moveLayer, updateLayer } = useDoc.getState();
  const fileRef = useRef<HTMLInputElement>(null);
  const layers = [...surface.layers].reverse();
  const categories = [...new Set(GENERATOR_LIST.map((g) => g.category))];
  return (
    <Section title="Layers">
      <div className="row">
        <select
          className="grow"
          value=""
          data-testid="add-layer"
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            if (v === "media") fileRef.current?.click();
            else selectSurface(surface.id, addLayer(surface.id, v as never));
          }}
        >
          <option value="">+ Add layer…</option>
          {categories.map((c) => (
            <optgroup key={c} label={c}>
              {GENERATOR_LIST.filter((g) => g.category === c).map((g) => (
                <option key={g.kind} value={g.kind}>
                  {g.label}
                </option>
              ))}
            </optgroup>
          ))}
          <optgroup label="Media">
            <option value="media">Image / video / GIF / Lottie…</option>
          </optgroup>
        </select>
        <input
          ref={fileRef}
          type="file"
          hidden
          accept=".png,.jpg,.jpeg,.webp,.svg,.gif,.mp4,.webm,.mov,.json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              const kind = mediaKindFromName(f.name);
              if (kind) addMediaLayer(f, kind);
            }
            e.target.value = "";
          }}
        />
      </div>
      {layers.length === 0 && (
        <>
          <p className="hint">
            Empty Surface. Start from a preset or add a layer.
          </p>
          <div className="preset-cards">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                className="preset-card"
                title={p.description}
                onClick={() => applyPreset(surface.id, p.id)}
                data-testid={`preset-${p.id}`}
              >
                <b>{p.label}</b>
                <span>{p.description}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <ul className="list layers" data-testid="layer-list">
        {layers.map((l, i) => {
          // The list is top-first: the layer listed right after this one sits below it.
          const isMatte = !!layers[i - 1]?.matte;
          return (
            <li
              key={l.id}
              className={`${l.id === selectedLayerId ? "selected" : ""} ${isMatte ? "matte-layer" : ""}`}
              onClick={() => selectSurface(surface.id, l.id)}
            >
              <IconButton
                icon={l.visible ? "eye" : "eyeOff"}
                title={l.visible ? "Hide layer" : "Show layer"}
                onClick={() =>
                  updateLayer(
                    surface.id,
                    l.id,
                    (x) => void (x.visible = !x.visible),
                  )
                }
              />
              <span className="grow ellipsis">
                {l.matte && (
                  <span
                    className="matte-badge"
                    title={
                      l.matte === "invert"
                        ? "Cut out by the layer below"
                        : "Shaped by the layer below"
                    }
                  >
                    {l.matte === "invert" ? "◐" : "◑"}
                  </span>
                )}
                {l.name}
                {isMatte && <span className="muted small"> · matte</span>}
              </span>
              <span className="muted small">
                {isGenerator(l.kind) ? GENERATORS[l.kind].label : l.kind}
              </span>
              <IconButton
                icon="up"
                title="Move up"
                onClick={() => moveLayer(surface.id, l.id, 1)}
              />
              <IconButton
                icon="down"
                title="Move down"
                onClick={() => moveLayer(surface.id, l.id, -1)}
              />
              <IconButton
                icon="trash"
                title="Delete layer"
                onClick={() => removeLayer(surface.id, l.id)}
              />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const MEDIA_PARAMS: ParamDef[] = [
  {
    key: "start",
    label: "Start at (s)",
    type: "number",
    default: 0,
    min: 0,
    max: 600,
    step: 0.01,
    animatable: false,
  },
  {
    key: "speed",
    label: "Speed",
    type: "number",
    default: 1,
    min: 0.1,
    max: 4,
    step: 0.05,
    animatable: false,
  },
  {
    key: "trimIn",
    label: "Trim in (s)",
    type: "number",
    default: 0,
    min: 0,
    max: 600,
    step: 0.01,
    animatable: false,
  },
  {
    key: "trimOut",
    label: "Trim out (s, 0 = end)",
    type: "number",
    default: 0,
    min: 0,
    max: 600,
    step: 0.01,
    animatable: false,
  },
  {
    key: "loop",
    label: "Loop",
    type: "bool",
    default: true,
    animatable: false,
  },
];

function LayerInspector({
  surface,
  layer,
}: {
  surface: Surface;
  layer: Layer;
}) {
  const fps = useDoc((s) => s.doc.timeline.fps);
  const { updateLayer, setParam } = useDoc.getState();
  const ul = (fn: (l: Layer) => void) => updateLayer(surface.id, layer.id, fn);
  const gen = isGenerator(layer.kind) ? GENERATORS[layer.kind] : null;
  const defs = gen ? gen.params : MEDIA_PARAMS;
  const asset = useDoc((s) => s.doc.assets.find((a) => a.id === layer.assetId));
  const error = engine
    .surfaceVisual(surface.id)
    ?.compositor.layerError(layer.id);
  return (
    <>
      <Section title={`Layer · ${gen ? gen.label : layer.kind}`}>
        {gen && <p className="hint">{gen.description}</p>}
        {asset && <p className="hint">File: {asset.name}</p>}
        <Field label="Name">
          <TextInput
            value={layer.name}
            onChange={(v) => ul((l) => void (l.name = v))}
          />
        </Field>
        <Field
          label="Visible"
          extra={
            <KeyButton
              keys={layer.tracks.visible}
              onAdd={(t) =>
                ul((l) =>
                  trackKeyOps(l.tracks, "visible", fps).add(
                    t,
                    (evaluateTrack(l.tracks.visible, t) as boolean) ??
                      l.visible,
                  ),
                )
              }
              onRemove={(id) =>
                ul((l) => trackKeyOps(l.tracks, "visible", fps).remove(id))
              }
            />
          }
        >
          <Toggle
            value={layer.visible}
            onChange={(v) =>
              ul((l) => {
                if (l.tracks.visible?.length)
                  l.tracks.visible = upsertKey(
                    l.tracks.visible,
                    usePlayhead.getState().time,
                    v,
                    fps,
                  );
                else l.visible = v;
              })
            }
          />
        </Field>
        <ParamRow
          def={{
            key: "opacity",
            label: "Opacity",
            type: "number",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
          }}
          value={layer.opacity}
          keys={layer.tracks.opacity}
          onChange={(v) =>
            ul((l) => {
              if (l.tracks.opacity?.length)
                l.tracks.opacity = upsertKey(
                  l.tracks.opacity,
                  usePlayhead.getState().time,
                  v as number,
                  fps,
                );
              else l.opacity = v as number;
            })
          }
          onAddKey={(t, v) =>
            ul((l) => trackKeyOps(l.tracks, "opacity", fps).add(t, v))
          }
          onRemoveKey={(id) =>
            ul((l) => trackKeyOps(l.tracks, "opacity", fps).remove(id))
          }
        />
        <Field label="Blend">
          <Select<BlendMode>
            value={layer.blend}
            onChange={(v) => ul((l) => void (l.blend = v))}
            options={BLENDS.map((b) => ({
              value: b,
              label: b[0].toUpperCase() + b.slice(1),
            }))}
          />
        </Field>
        <Field
          label="Mask"
          title="Track matte: the layer directly below shapes this one and is no longer drawn by itself. Animate the layer below (a growing shape, a wipe, text) for reveals and cut-outs."
        >
          <Select
            value={layer.matte ?? ""}
            onChange={(v) =>
              ul(
                (l) =>
                  void (l.matte = v === "alpha" || v === "invert" ? v : null),
              )
            }
            options={
              surface.layers.indexOf(layer) > 0
                ? [
                    { value: "", label: "None" },
                    { value: "alpha", label: "Show inside the layer below" },
                    { value: "invert", label: "Cut out by the layer below" },
                  ]
                : [{ value: "", label: "None (needs a layer below)" }]
            }
          />
        </Field>
        {!gen && (
          <Field label="Fit">
            <Segmented<FitMode>
              value={layer.fit}
              onChange={(v) => ul((l) => void (l.fit = v))}
              options={[
                { value: "fit", label: "Fit" },
                { value: "fill", label: "Fill" },
                { value: "stretch", label: "Stretch" },
              ]}
            />
          </Field>
        )}
      </Section>
      <TimingSection surface={surface} layer={layer} />
      <MotionSection surface={surface} layer={layer} />
      <AudioSection surface={surface} layer={layer} />
      <Section title={gen ? "Parameters" : "Playback"}>
        {error && <pre className="error-box">{error}</pre>}
        {defs.map((def) => (
          <ParamRow
            key={def.key}
            def={def}
            value={layer.params[def.key] ?? def.default}
            keys={layer.tracks[`p.${def.key}`]}
            onChange={(v) =>
              setParam(
                surface.id,
                layer.id,
                def.key,
                v,
                usePlayhead.getState().time,
              )
            }
            onAddKey={(t, v) =>
              ul((l) => trackKeyOps(l.tracks, `p.${def.key}`, fps).add(t, v))
            }
            onRemoveKey={(id) =>
              ul((l) => trackKeyOps(l.tracks, `p.${def.key}`, fps).remove(id))
            }
          />
        ))}
      </Section>
      <KeyframeList surface={surface} layer={layer} />
    </>
  );
}

/** Physical presses of the part and touch indicators on the screen. */
function InteractionSection({ surface }: { surface: Surface }) {
  const [hold, setHold] = useState(0.15);
  const fps = useDoc((s) => s.doc.timeline.fps);
  const duration = useDoc((s) => s.doc.timeline.duration);
  const presses =
    (surface.tracks.press ?? []).filter((k) => k.v === 1).length / 2;
  const u = (fn: (s: Surface) => void) =>
    useDoc.getState().updateSurface(surface.id, fn);
  return (
    <Section title="Press & touch" defaultOpen={false}>
      <p className="hint">
        Show how the device is used: a physical button that moves in, or a
        fingertip tapping or swiping the screen.
      </p>
      <div className="row">
        <button
          className="btn grow"
          data-testid="add-press"
          onClick={() => {
            const t = Math.min(
              usePlayhead.getState().time,
              Math.max(0, duration - hold - 0.2),
            );
            u(
              (s) =>
                void (s.tracks.press = addPressKeys(
                  s.tracks.press ?? [],
                  t,
                  hold,
                  () => uid("k"),
                )),
            );
            void fps;
          }}
          title="The part this Surface is on moves into the device at the playhead"
        >
          Add physical press at playhead
        </button>
      </div>
      <Field label="Hold (s)">
        <NumberInput
          value={hold}
          min={0.03}
          max={3}
          step={0.01}
          onChange={setHold}
        />
      </Field>
      <Field
        label="Press depth"
        title="How far the part moves in, in % of the model size"
      >
        <NumberInput
          value={surface.pressDepth ?? DEFAULT_PRESS_DEPTH}
          min={0.1}
          max={8}
          step={0.1}
          onChange={(v) => u((s) => void (s.pressDepth = v))}
        />
      </Field>
      {presses > 0 && (
        <div className="row">
          <span className="muted small grow">
            {Math.round(presses)} press{presses === 1 ? "" : "es"} on the
            timeline (press track)
          </span>
          <button
            className="mini-btn"
            onClick={() => u((s) => void delete s.tracks.press)}
          >
            Remove all
          </button>
        </div>
      )}
      <div className="row" style={{ marginTop: 8 }}>
        <button
          className="btn grow"
          data-testid="add-touch"
          title="Adds a Touch layer: a fingertip tapping this Surface at the playhead (move it with X/Y, make it a swipe with Swipe to)"
          onClick={() => {
            const t = usePlayhead.getState().time;
            const start = Math.max(0, t - 0.3);
            const id = useDoc.getState().addLayer(surface.id, "touch", {
              name: "Tap",
              span: {
                start,
                end: Math.min(duration, start + 0.3 + hold + 1),
                fadeIn: 0,
                fadeOut: 0,
              },
              params: { ...defaultParams("touch"), at: t - start, hold },
            });
            useUI.getState().selectSurface(surface.id, id);
          }}
        >
          Add touch at playhead
        </button>
      </div>
    </Section>
  );
}

const PIVOT_TYPES = new Set<MotionType>([
  "pop-in",
  "zoom-in",
  "shrink-out",
  "pulse",
  "spin",
  "wiggle",
]);

/** Motion presets: entrances, exits and loops for the whole layer. */
/** "React to sound": values driven by the soundtrack's loudness. */
function AudioSection({ surface, layer }: { surface: Surface; layer: Layer }) {
  const hasAudio = useDoc((s) => !!s.doc.audio?.envelope);
  const links = layer.audio ?? [];
  if (!hasAudio && !links.length) return null;
  const ul = (fn: (l: Layer) => void) =>
    useDoc.getState().updateLayer(surface.id, layer.id, fn);
  const edit = (i: number, patch: Partial<AudioLink>) =>
    ul(
      (l) =>
        void (l.audio = (l.audio ?? []).map((x, j) =>
          j === i ? { ...x, ...patch } : x,
        )),
    );
  const numeric = isGenerator(layer.kind)
    ? GENERATORS[layer.kind].params.filter((p) => p.type === "number")
    : [];
  const targets = [
    { value: "opacity", label: "Opacity" },
    { value: "scale", label: "Size" },
    ...numeric.map((p) => ({ value: `p.${p.key}`, label: p.label })),
  ];
  const defaults = (target: string): Pick<AudioLink, "min" | "max"> => {
    if (target === "opacity") return { min: 0.25, max: 1 };
    if (target === "scale") return { min: 1, max: 1.25 };
    const def = numeric.find((p) => `p.${p.key}` === target);
    const v = Number(layer.params[target.slice(2)] ?? def?.default ?? 0);
    const max = def?.max ?? v * 2;
    return {
      min: v,
      max: Math.min(max, v + Math.max(1, (max - (def?.min ?? 0)) * 0.4)),
    };
  };
  return (
    <Section
      title={`React to sound${links.length ? ` (${links.length})` : ""}`}
    >
      {links.map((link, i) => (
        <div key={i} className="motion-row" data-testid="audio-link">
          <div className="row">
            <Select
              value={link.target}
              onChange={(v) => edit(i, { target: v, ...defaults(v) })}
              options={targets}
            />
            <Select<AudioBand>
              value={link.band}
              onChange={(v) => edit(i, { band: v })}
              options={(Object.keys(AUDIO_BAND_LABELS) as AudioBand[]).map(
                (b) => ({ value: b, label: AUDIO_BAND_LABELS[b] }),
              )}
            />
            <IconButton
              icon="trash"
              title="Remove"
              onClick={() =>
                ul(
                  (l) =>
                    void (l.audio = (l.audio ?? []).filter((_, j) => j !== i)),
                )
              }
            />
          </div>
          <Field
            label="Quiet → loud"
            title="The value when the band is silent, and when it is at its loudest"
          >
            <div className="row">
              <NumberInput
                slider={false}
                value={link.min}
                step={0.01}
                onChange={(v) => edit(i, { min: v })}
              />
              <NumberInput
                slider={false}
                value={link.max}
                step={0.01}
                onChange={(v) => edit(i, { max: v })}
              />
            </div>
          </Field>
        </div>
      ))}
      {hasAudio ? (
        <button
          className="btn wide"
          onClick={() =>
            ul(
              (l) =>
                void (l.audio = [
                  ...(l.audio ?? []),
                  { band: "bass", target: "scale", ...defaults("scale") },
                ]),
            )
          }
          data-testid="add-audio-link"
        >
          <Icon name="sound" /> Add reaction
        </button>
      ) : (
        <p className="hint">
          The project has no soundtrack; these reactions do nothing until one is
          added.
        </p>
      )}
      <p className="hint">
        Tip: Bar graph and Line chart layers can also show the soundtrack
        directly (Data → Soundtrack).
      </p>
    </Section>
  );
}

function MotionSection({ surface, layer }: { surface: Surface; layer: Layer }) {
  const motions = layer.motion ?? [];
  const ul = (fn: (l: Layer) => void) =>
    useDoc.getState().updateLayer(surface.id, layer.id, fn);
  const edit = (i: number, patch: Partial<Motion>) =>
    ul((l) => {
      l.motion = (l.motion ?? []).map((m, j) =>
        j === i ? { ...m, ...patch } : m,
      );
    });
  const groups = ["Entrance", "Exit", "Loop"] as const;
  return (
    <Section title={`Motion${motions.length ? ` (${motions.length})` : ""}`}>
      {motions.map((m, i) => {
        const info = MOTION_INFO[m.type];
        const timed = info.group !== "Loop";
        return (
          <div key={i} className="motion-row" data-testid="motion-row">
            <div className="row">
              <b className="grow">{info.label}</b>
              <span className="muted small">{info.group}</span>
              <IconButton
                icon="trash"
                title="Remove motion"
                onClick={() =>
                  ul(
                    (l) =>
                      void (l.motion = (l.motion ?? []).filter(
                        (_, j) => j !== i,
                      )),
                  )
                }
              />
            </div>
            {timed && (
              <Field label="Duration (s)">
                <NumberInput
                  value={m.duration ?? 0.5}
                  min={0.05}
                  max={5}
                  step={0.05}
                  onChange={(v) => edit(i, { duration: v })}
                />
              </Field>
            )}
            <Field
              label={info.group === "Exit" ? "Ends before (s)" : "Delay (s)"}
            >
              <NumberInput
                value={m.delay ?? 0}
                min={0}
                max={10}
                step={0.05}
                onChange={(v) => edit(i, { delay: v })}
              />
            </Field>
            {!timed && (
              <Field label="Speed (cycles/s)">
                <NumberInput
                  value={m.speed ?? 1}
                  min={0.05}
                  max={10}
                  step={0.05}
                  onChange={(v) => edit(i, { speed: v })}
                />
              </Field>
            )}
            {info.amount && (
              <Field label={info.amount.label}>
                <NumberInput
                  value={m.amount ?? info.amount.default}
                  min={info.amount.min}
                  max={info.amount.max}
                  step={info.amount.max > 20 ? 1 : 0.1}
                  onChange={(v) => edit(i, { amount: v })}
                />
              </Field>
            )}
            {info.direction && (
              <Field label="Direction">
                <Segmented
                  value={
                    m.direction ??
                    (m.type === "slide-out"
                      ? "down"
                      : m.type === "spin"
                        ? "right"
                        : "up")
                  }
                  onChange={(v) => edit(i, { direction: v })}
                  options={[
                    { value: "left", label: "←" },
                    { value: "up", label: "↑" },
                    { value: "down", label: "↓" },
                    { value: "right", label: "→" },
                  ]}
                />
              </Field>
            )}
            {timed && (
              <Field label="Easing">
                <Select<EaseName>
                  value={
                    m.ease ?? (info.group === "Entrance" ? "easeOut" : "easeIn")
                  }
                  onChange={(v) => edit(i, { ease: v })}
                  options={EASES.map((e) => ({ value: e, label: e }))}
                />
              </Field>
            )}
            {PIVOT_TYPES.has(m.type) && (
              <Field
                label="Pivot x / y (%)"
                title="Centre of scaling/rotation; set it to the element's position"
              >
                <div className="row">
                  <NumberInput
                    slider={false}
                    value={m.x ?? 50}
                    min={-100}
                    max={200}
                    step={0.5}
                    onChange={(v) => edit(i, { x: v })}
                  />
                  <NumberInput
                    slider={false}
                    value={m.y ?? 50}
                    min={-100}
                    max={200}
                    step={0.5}
                    onChange={(v) => edit(i, { y: v })}
                  />
                </div>
              </Field>
            )}
          </div>
        );
      })}
      <select
        value=""
        className="wide-select"
        data-testid="add-motion"
        onChange={(e) => {
          const type = e.target.value as MotionType;
          if (type)
            ul((l) => void (l.motion = [...(l.motion ?? []), { type }]));
        }}
      >
        <option value="">+ Add motion…</option>
        {groups.map((g) => (
          <optgroup key={g} label={g}>
            {MOTION_TYPES.filter((t) => MOTION_INFO[t].group === g).map((t) => (
              <option key={t} value={t} title={MOTION_INFO[t].hint}>
                {MOTION_INFO[t].label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <p className="hint">
        Entrances start when the layer's clip starts, exits end when it ends
        (set them in Timing or drag the clip in the timeline). Loops repeat.
      </p>
    </Section>
  );
}

/** When the effect starts and ends on the timeline (also draggable in the timeline). */
function TimingSection({ surface, layer }: { surface: Surface; layer: Layer }) {
  const duration = useDoc((s) => s.doc.timeline.duration);
  const ul = (fn: (l: Layer) => void) =>
    useDoc.getState().updateLayer(surface.id, layer.id, fn);
  const span = layer.span;
  const set = (patch: Partial<NonNullable<Layer["span"]>>) =>
    ul((l) => {
      const cur = l.span ?? { start: 0, end: duration, fadeIn: 0, fadeOut: 0 };
      const next = { ...cur, ...patch };
      next.start = Math.max(0, Math.min(next.start, duration));
      next.end = Math.max(next.start + 0.01, Math.min(next.end, duration));
      next.fadeIn = Math.max(0, next.fadeIn);
      next.fadeOut = Math.max(0, next.fadeOut);
      l.span = next;
    });
  return (
    <Section title="Timing">
      <Field label="Active">
        <Segmented
          value={span ? "range" : "all"}
          onChange={(v) =>
            v === "all" ? ul((l) => void (l.span = null)) : set({})
          }
          options={[
            { value: "all", label: "Whole timeline" },
            { value: "range", label: "From – to" },
          ]}
        />
      </Field>
      {span && (
        <>
          <Field label="Starts at (s)">
            <NumberInput
              value={span.start}
              min={0}
              max={duration}
              step={0.01}
              onChange={(v) => set({ start: v })}
              testId="span-start"
            />
          </Field>
          <Field label="Ends at (s)">
            <NumberInput
              value={span.end}
              min={0}
              max={duration}
              step={0.01}
              onChange={(v) => set({ end: v })}
              testId="span-end"
            />
          </Field>
          <Field label="Fade in (s)">
            <NumberInput
              value={span.fadeIn}
              min={0}
              max={Math.max(0.01, span.end - span.start)}
              step={0.05}
              onChange={(v) => set({ fadeIn: v })}
            />
          </Field>
          <Field label="Fade out (s)">
            <NumberInput
              value={span.fadeOut}
              min={0}
              max={Math.max(0.01, span.end - span.start)}
              step={0.05}
              onChange={(v) => set({ fadeOut: v })}
            />
          </Field>
        </>
      )}
      <p className="hint">
        The effect's own animation starts when it becomes active. You can also
        drag its bar in the timeline: drag the middle to move, the edges to
        trim, double-click for the whole timeline.
      </p>
    </Section>
  );
}

function trackLabel(layer: Layer, name: string) {
  if (name.startsWith("p.")) {
    const key = name.slice(2);
    const def = isGenerator(layer.kind)
      ? GENERATORS[layer.kind].params.find((p) => p.key === key)
      : undefined;
    return def?.label ?? key;
  }
  return name[0].toUpperCase() + name.slice(1);
}

function KeyframeList({ surface, layer }: { surface: Surface; layer: Layer }) {
  const names = Object.keys(layer.tracks).filter(
    (n) => layer.tracks[n]?.length,
  );
  const ul = (fn: (l: Layer) => void) =>
    useDoc.getState().updateLayer(surface.id, layer.id, fn);
  if (!names.length) return null;
  const edit = (name: string, id: string, fn: (k: Keyframe) => void) =>
    ul((l) => {
      const k = l.tracks[name].find((x) => x.id === id);
      if (k) fn(k);
      l.tracks[name].sort((a, b) => a.t - b.t);
    });
  return (
    <Section title="Keyframes" defaultOpen={false}>
      {names.map((n) => (
        <div key={n} className="kf-track">
          <div className="kf-title">{trackLabel(layer, n)}</div>
          {layer.tracks[n].map((k) => (
            <div key={k.id} className="kf-row">
              <button
                className="mini-btn"
                title="Go to key"
                onClick={() =>
                  usePlayhead.setState({ time: k.t, playing: false })
                }
              >
                <Icon name="diamond" size={10} />
              </button>
              <input
                type="number"
                step={0.01}
                value={Number(k.t.toFixed(3))}
                onChange={(e) =>
                  edit(
                    n,
                    k.id,
                    (x) => void (x.t = Math.max(0, Number(e.target.value))),
                  )
                }
              />
              <span className="ellipsis kf-value">{String(k.v)}</span>
              <select
                value={k.ease}
                onChange={(e) =>
                  edit(
                    n,
                    k.id,
                    (x) => void (x.ease = e.target.value as EaseName),
                  )
                }
                title="Easing to the next key"
              >
                {EASES.map((e) => (
                  <option key={e} value={e}>
                    {e}
                  </option>
                ))}
              </select>
              <IconButton
                icon="trash"
                title="Delete key"
                onClick={() =>
                  ul(
                    (l) =>
                      void (l.tracks[n] = l.tracks[n].filter(
                        (x) => x.id !== k.id,
                      )),
                  )
                }
              />
            </div>
          ))}
        </div>
      ))}
    </Section>
  );
}

export function Inspector() {
  const surfaceId = useUI((s) => s.selectedSurfaceId);
  const layerId = useUI((s) => s.selectedLayerId);
  const surface = useDoc((s) => s.doc.surfaces.find((x) => x.id === surfaceId));
  const layer = surface?.layers.find((l) => l.id === layerId);
  return (
    <aside className="panel right" data-testid="inspector">
      {!surface && (
        <div className="empty-inspector">
          <Icon name="layers" size={28} />
          <p>Select a Surface to edit its content, material and UV mapping.</p>
          <p className="muted">
            Click faces on the model, then “Create Surface”.
          </p>
        </div>
      )}
      {surface && <SurfaceInspector surface={surface} />}
      {surface && layer && <LayerInspector surface={surface} layer={layer} />}
    </aside>
  );
}
