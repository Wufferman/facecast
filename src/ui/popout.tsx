/**
 * Pop-out panels: the left panel, the Inspector and the Timeline can each move into their
 * own browser window (e.g. on a second monitor). The window is a same-origin popup that the
 * main app renders into with a React portal, so it shares the app's state, 3D engine and
 * undo history directly — there is no second copy of the project to keep in sync. Closing
 * the window docks the panel back.
 */
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useUI, type PanelId } from "../state/ui";
import { useDoc } from "../state/store";
import { onShortcutKey } from "./Overlays";

export const PANELS: Record<
  PanelId,
  { title: string; width: number; height: number }
> = {
  left: { title: "Model & Surfaces", width: 340, height: 820 },
  inspector: { title: "Inspector", width: 380, height: 820 },
  timeline: { title: "Timeline", width: 1200, height: 320 },
};

const windows = new Map<PanelId, Window>();
const GEOMETRY_KEY = "facecast.popout.";

/** The window an event happened in (a popup or the main window). */
export function viewOf(e: { view?: unknown }): Window {
  return (e.view as Window | null | undefined) ?? window;
}

function savedGeometry(id: PanelId) {
  try {
    const g = JSON.parse(localStorage.getItem(GEOMETRY_KEY + id) ?? "null");
    return g && typeof g.width === "number"
      ? (g as { left: number; top: number; width: number; height: number })
      : null;
  } catch {
    return null;
  }
}

function saveGeometry(id: PanelId, w: Window) {
  try {
    if (w.closed) return;
    localStorage.setItem(
      GEOMETRY_KEY + id,
      JSON.stringify({
        left: w.screenX,
        top: w.screenY,
        width: w.innerWidth,
        height: w.innerHeight,
      }),
    );
  } catch {
    // ignore
  }
}

function setPopped(id: PanelId, on: boolean) {
  const cur = useUI.getState().popouts;
  if (on === cur.includes(id)) return;
  useUI
    .getState()
    .set({ popouts: on ? [...cur, id] : cur.filter((p) => p !== id) });
}

/** Copies the app's stylesheets into a popup (absolute URLs, so they load from about:blank). */
function copyStyles(target: Document) {
  for (const el of Array.from(
    document.head.querySelectorAll('style, link[rel="stylesheet"]'),
  )) {
    const copy = el.cloneNode(true) as HTMLElement;
    if (copy instanceof HTMLLinkElement || el instanceof HTMLLinkElement)
      copy.setAttribute("href", (el as HTMLLinkElement).href);
    target.head.appendChild(copy);
  }
}

/** Opens a panel in its own window. Call from a click handler (browsers only allow popups after a user action). */
export function popOut(id: PanelId): boolean {
  const existing = windows.get(id);
  if (existing && !existing.closed) {
    existing.focus();
    return true;
  }
  const def = PANELS[id];
  const g = savedGeometry(id);
  const features = [
    "popup=yes",
    `width=${Math.round(g?.width ?? def.width)}`,
    `height=${Math.round(g?.height ?? def.height)}`,
    ...(g ? [`left=${Math.round(g.left)}`, `top=${Math.round(g.top)}`] : []),
  ].join(",");
  const w = window.open("", `facecast-${id}`, features);
  if (!w) {
    useUI
      .getState()
      .toast(
        "The browser blocked the window. Allow pop-ups for this site to move panels to another screen.",
        "error",
      );
    return false;
  }
  // A fresh standards-mode document (about:blank starts in quirks mode).
  w.document.open();
  w.document.write(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body class="popout"><div id="popout-root"></div></body></html>',
  );
  w.document.close();
  w.document.title = `${def.title} — ${useDoc.getState().doc.name} — facecast`;
  copyStyles(w.document);
  w.addEventListener("keydown", onShortcutKey);
  // Remember where the window was (e.g. which monitor) for next time.
  let geoTimer = 0;
  const remember = () => {
    clearTimeout(geoTimer);
    geoTimer = window.setTimeout(() => saveGeometry(id, w), 300);
  };
  w.addEventListener("resize", remember);
  w.addEventListener("pagehide", () => {
    if (windows.get(id) !== w) return;
    windows.delete(id);
    setPopped(id, false);
  });
  windows.set(id, w);
  setPopped(id, true);
  return true;
}

/** Moves a panel back into the main window. */
export function dock(id: PanelId) {
  const w = windows.get(id);
  windows.delete(id);
  if (w && !w.closed) {
    saveGeometry(id, w);
    w.close();
  }
  setPopped(id, false);
}

export function togglePopout(id: PanelId) {
  if (useUI.getState().popouts.includes(id)) dock(id);
  else popOut(id);
}

// Popups don't outlive the editor.
window.addEventListener("pagehide", () => {
  for (const [id, w] of windows) {
    saveGeometry(id, w);
    w.close();
  }
  windows.clear();
});

/** Renders `children` in the panel's own window while it is popped out, otherwise in place. */
export function Dockable({
  id,
  children,
}: {
  id: PanelId;
  children: ReactNode;
}) {
  const popped = useUI((s) => s.popouts.includes(id));
  const name = useDoc((s) => s.doc.name);
  const w = popped ? windows.get(id) : undefined;
  useEffect(() => {
    if (w && !w.closed)
      w.document.title = `${PANELS[id].title} — ${name} — facecast`;
  }, [w, id, name]);
  // State says popped but the window is gone (e.g. closed while the app was busy): dock.
  useEffect(() => {
    if (popped && (!w || w.closed)) setPopped(id, false);
  }, [popped, w, id]);
  if (!popped) return <>{children}</>;
  const root = w && !w.closed ? w.document.getElementById("popout-root") : null;
  if (!root) return null;
  return createPortal(
    <div className={`popout-shell popout-${id}`} data-testid={`popout-${id}`}>
      <header className="popout-bar">
        <span>{PANELS[id].title}</span>
        <button
          className="btn"
          onClick={() => dock(id)}
          title="Move this panel back into the main window"
          data-testid={`dock-${id}`}
        >
          Dock
        </button>
      </header>
      <div className="popout-body">{children}</div>
    </div>,
    root,
  );
}
