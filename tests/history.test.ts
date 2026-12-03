import { describe, expect, it, vi } from 'vitest';
import { applyDoc, diffDoc, merge3 } from '../src/core/docMerge';

vi.mock('idb-keyval', () => ({ get: async () => undefined, set: async () => undefined }));

const layer = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, opacity: 1, params: { text: name }, ...extra });
const doc = (layers: unknown[], extra: Record<string, unknown> = {}) => ({ name: 'P', timeline: { duration: 6 }, surfaces: [{ id: 's1', name: 'Screen', layers }], ...extra });

describe('document patches', () => {
  it('round-trips additions, removals, reorders and edits', () => {
    const a = doc([layer('a', 'Title'), layer('b', 'Glow')], { extra: 1 });
    const b = doc([layer('c', 'Ring'), layer('b', 'Glow', { opacity: 0.3 })], { timeline: { duration: 9 } });
    const p = diffDoc(a, b);
    expect(applyDoc(a, p)).toEqual(b);
    expect(applyDoc(b, diffDoc(b, a))).toEqual(a);
    expect(diffDoc(a, structuredClone(a))).toBeNull();
  });
});

describe('taking back one change (revert)', () => {
  it('keeps changes made after it', () => {
    const v0 = doc([layer('a', 'Title'), layer('b', 'Glow')]);
    const v1 = doc([layer('a', 'Title', { opacity: 0.5 }), layer('b', 'Glow')]); // the change to take back
    const v2 = doc([layer('a', 'Title', { opacity: 0.5 }), layer('b', 'Glow', { opacity: 0.2 }), layer('c', 'Ring')], { timeline: { duration: 9 } });
    const conflicts: string[] = [];
    const out = merge3(v1, v2, v0, [], conflicts);
    expect(out).toEqual(doc([layer('a', 'Title'), layer('b', 'Glow', { opacity: 0.2 }), layer('c', 'Ring')], { timeline: { duration: 9 } }));
    expect(conflicts).toEqual([]);
  });

  it('brings back a removed layer in its place and removes an added one', () => {
    const v0 = doc([layer('a', 'Title'), layer('b', 'Glow'), layer('d', 'Dot')]);
    const v1 = doc([layer('a', 'Title'), layer('d', 'Dot'), layer('x', 'New')]);
    const v2 = doc([layer('a', 'Title', { opacity: 0.1 }), layer('d', 'Dot'), layer('x', 'New')]);
    expect(merge3(v1, v2, v0)).toEqual(doc([layer('a', 'Title', { opacity: 0.1 }), layer('b', 'Glow'), layer('d', 'Dot')]));
  });

  it('keeps later edits to the same value and reports them', () => {
    const v0 = doc([layer('a', 'Title')]);
    const v1 = doc([layer('a', 'Title', { opacity: 0.5 })]);
    const v2 = doc([layer('a', 'Title', { opacity: 0.8 })]);
    const conflicts: string[] = [];
    expect(merge3(v1, v2, v0, [], conflicts)).toEqual(v2);
    expect(conflicts).toEqual(['surfaces › Screen › layers › Title › opacity']);
  });

  it('keeps a layer that was added and then edited', () => {
    const v0 = doc([]);
    const v1 = doc([layer('a', 'Title')]);
    const v2 = doc([layer('a', 'Title', { opacity: 0.3 })]);
    const conflicts: string[] = [];
    expect(merge3(v1, v2, v0, [], conflicts)).toEqual(v2);
    expect(conflicts[0]).toContain('Title (changed since; kept)');
  });
});

describe('history', () => {
  it('records authored entries, reverts one and restores a version', async () => {
    vi.useFakeTimers();
    const { useDoc } = await import('../src/state/store');
    const H = await import('../src/state/history');
    H.startHistory();
    const start = useDoc.getState().doc;
    useDoc.getState().load({ ...start, name: 'Test' });
    expect(H.useHistory.getState().commits.map((c) => c.message)).toEqual(['Opened “Test”']);

    useDoc.getState().mutate((d) => void (d.timeline.duration = 11));
    vi.advanceTimersByTime(2000);
    await H.asAuthor({ kind: 'agent', name: 'Applying a setup' }, () => useDoc.getState().mutate((d) => void (d.name = 'Renamed')));
    await vi.runAllTimersAsync();
    const commits = H.useHistory.getState().commits;
    expect(commits.map((c) => c.author.kind)).toEqual(['system', 'you', 'agent']);

    // Take back the user's change: the agent's stays.
    H.revertChange(commits[1].id);
    expect(useDoc.getState().doc.timeline.duration).toBe(start.timeline.duration);
    expect(useDoc.getState().doc.name).toBe('Renamed');
    expect(H.useHistory.getState().commits.at(-1)!.message).toMatch(/^Took back/);

    // Go back to the start.
    H.restoreVersion(commits[0].id);
    expect(useDoc.getState().doc.name).toBe('Test');
    expect(H.useHistory.getState().commits).toHaveLength(5);
    vi.useRealTimers();
  });
});
