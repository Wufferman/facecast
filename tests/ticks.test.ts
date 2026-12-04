import { afterEach, describe, expect, it } from 'vitest';
import { nextFrame } from '../src/export/ticks';

const g = globalThis as Record<string, unknown>;

describe('nextFrame', () => {
  afterEach(() => {
    delete g.document;
    delete g.requestAnimationFrame;
  });

  it('only yields in a hidden tab, where animation frames stop and timers wait ~1 s', async () => {
    g.document = { hidden: true };
    // A hidden tab never runs animation frames.
    g.requestAnimationFrame = () => 0;
    const t = performance.now();
    await nextFrame(5000);
    expect(performance.now() - t).toBeLessThan(100);
  });

  it('waits for the next animation frame in a visible tab', async () => {
    g.document = { hidden: false };
    let fire: (() => void) | undefined;
    g.requestAnimationFrame = (cb: () => void) => ((fire = cb), 1);
    let done = false;
    const p = nextFrame(5000).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    fire!();
    await p;
    expect(done).toBe(true);
  });
});
