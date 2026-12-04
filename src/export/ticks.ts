/** Yields to the event loop. A message, not setTimeout: background tabs delay timers to ~1 s. */
export const nextTick = () =>
  new Promise<void>((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => r();
    ch.port2.postMessage(null);
  });

/**
 * The next animation frame, or a short timeout when there is none. In a hidden tab (where the
 * editor usually is while an agent works in another app) there are no animation frames and
 * timers wait about a second, so this would cost a second per call: there it only yields.
 * Nothing is drawn to a hidden tab anyway; renders for the agent are made explicitly.
 */
export function nextFrame(ms = 50): Promise<void> {
  if (typeof document !== 'undefined' && document.hidden) return nextTick();
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    requestAnimationFrame(() => {
      clearTimeout(t);
      r();
    });
  });
}
