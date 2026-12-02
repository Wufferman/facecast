import { describe, expect, it } from 'vitest';
import { insertionKeys } from '../src/core/insertion';

const pose = { position: [0.2, 0.5, 0] as [number, number, number], rotation: [0, 90, 0] as [number, number, number] };

describe('insertion keys', () => {
  it('slides straight in from above and ends at the seated pose', () => {
    const k = insertionKeys(pose, { direction: 'above', distance: 0.4, start: 1, duration: 2, style: 'straight', mode: 'insert' });
    expect(k.map((x) => x.t)).toEqual([1, 3]);
    expect(k[0].position[1]).toBeCloseTo(0.9);
    expect(k[1].position).toEqual(pose.position);
    expect(k[1].rotation).toEqual(pose.rotation);
  });

  it('approaches at an angle, aligns outside the opening, then pushes in', () => {
    const k = insertionKeys(pose, { direction: 'front', distance: 0.5, start: 0, duration: 1, style: 'approach', mode: 'insert' });
    expect(k).toHaveLength(4);
    expect(k[0].rotation).not.toEqual(pose.rotation);
    expect(k[0].position[1]).toBeGreaterThan(pose.position[1]);
    // Aligned and outside along +z, held still for a moment.
    expect(k[1].position).toEqual([0.2, 0.5, 0.5]);
    expect(k[2].position).toEqual(k[1].position);
    expect(k[1].rotation).toEqual(pose.rotation);
    expect(k[3].position).toEqual(pose.position);
  });

  it('removal is the insertion played backwards', () => {
    const ins = insertionKeys(pose, { direction: 'left', distance: 0.3, start: 2, duration: 1, style: 'approach', mode: 'insert' });
    const rem = insertionKeys(pose, { direction: 'left', distance: 0.3, start: 2, duration: 1, style: 'approach', mode: 'remove' });
    expect(rem[0].position).toEqual(pose.position);
    expect(rem.map((k) => k.position)).toEqual([...ins].reverse().map((k) => k.position));
    expect(rem.map((k) => +k.t.toFixed(6))).toEqual([2, 2.4, 2.5, 3]);
  });
});
