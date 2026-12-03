/**
 * Keeps the editor viewport steady while work happens behind it. A copy of what is on screen
 * covers the 3D view while a render borrows the renderer (it resizes the canvas) or while an
 * agent command jumps the playhead and camera around; then it cross-fades to the result, so
 * changes appear as one smooth transition instead of flicker. Nested calls share one cover.
 */
import { engine } from './engine';

let depth = 0;
let cover: HTMLCanvasElement | null = null;

/** Freezes the view; call the returned function to fade to the live view again. */
export function freezeView(): () => void {
  const canvas = engine.gl?.domElement;
  const parent = canvas?.parentElement;
  if (!canvas || !parent || !canvas.isConnected) return () => undefined;
  depth++;
  if (depth === 1) {
    const c = document.createElement('canvas');
    c.width = canvas.width;
    c.height = canvas.height;
    try {
      // The editor keeps its drawing buffer, so this is exactly what is on screen now.
      c.getContext('2d')!.drawImage(canvas, 0, 0);
    } catch {
      // Nothing to copy: fall through with an empty (transparent) cover.
    }
    c.className = 'view-freeze';
    c.setAttribute('aria-hidden', 'true');
    Object.assign(c.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      transition: 'opacity .28s ease',
    });
    canvas.insertAdjacentElement('afterend', c);
    cover = c;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    depth = Math.max(0, depth - 1);
    if (depth > 0 || !cover) return;
    const c = cover;
    cover = null;
    engine.invalidate(4);
    const fade = () => {
      if (c.style.opacity === '0') return;
      c.style.opacity = '0';
      setTimeout(() => c.remove(), 320);
    };
    // Let the live view draw the new state underneath first.
    let frames = 0;
    const wait = () => (++frames < 3 ? requestAnimationFrame(wait) : fade());
    requestAnimationFrame(wait);
    // Background tabs have no animation frames.
    setTimeout(fade, 1200);
  };
}

export async function withFrozenView<T>(fn: () => Promise<T>): Promise<T> {
  const release = freezeView();
  try {
    return await fn();
  } finally {
    release();
  }
}
