// The library as menus read it: a read that fails is tried again, by one timer however many failed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryPrefab } from '@agent-board/daemon/protocol';

const PLAIN = { name: 'Plain agent', builtIn: true } as LibraryPrefab;

describe('the prefab store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps what it knew through a failed read, and reads again with one timer until one succeeds', async () => {
    const prefabs = vi.fn<() => Promise<{ prefabs: LibraryPrefab[] }>>().mockRejectedValue(new Error('the daemon is restarting'));
    vi.stubGlobal('window', { agentBoard: { orchestrators: { prefabs } } });
    const { currentPrefabs, refreshPrefabs } = await import('./prefab-store');

    await Promise.all([refreshPrefabs(), refreshPrefabs()]);
    expect(prefabs).toHaveBeenCalledTimes(2);
    expect(currentPrefabs()).toEqual([]);

    prefabs.mockResolvedValue({ prefabs: [PLAIN] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(prefabs).toHaveBeenCalledTimes(3);
    expect(currentPrefabs()).toEqual([PLAIN]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(prefabs).toHaveBeenCalledTimes(3);
  });
});

describe('the crews New agent lists', () => {
  const crew = (name: string, members: number, builtIn = true) => ({ name, builtIn, members: Array.from({ length: members }, () => ({})) }) as unknown as LibraryPrefab;

  it('are the first four, without prefabs of one agent', async () => {
    const { shortCrewList } = await import('./prefab-store');
    const library = [crew('Plain agent', 1), crew('Pair', 2), crew('Three', 3), crew('Spike', 2), crew('Lead and crew', 3), crew('Huddle', 2)];
    expect(shortCrewList(library).map((each) => each.name)).toEqual(['Pair', 'Three', 'Spike', 'Lead and crew']);
  });

  it('leave out one of one agent that the user saved, too', async () => {
    const { shortCrewList } = await import('./prefab-store');
    expect(shortCrewList([crew('My builder', 1, false), crew('My pair', 2, false), crew('Pair', 2)]).map((each) => each.name)).toEqual(['My pair', 'Pair']);
  });
});
