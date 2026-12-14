// The window's one list of simulators: asks that come while a list is on its way share it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SimulatorsState } from '@agent-board/daemon/protocol';

const LISTED: SimulatorsState = { xcode: 'installed', devices: [] };

describe("the window's simulator list", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('lists once for asks that come together (the window shown and focused at once), and again for a later ask', async () => {
    let answer: (state: SimulatorsState) => void = () => {};
    const list = vi.fn(() => new Promise<SimulatorsState>((resolve) => (answer = resolve)));
    vi.stubGlobal('window', { agentBoard: { simulators: { list } } });
    const { refreshSimulators } = await import('./use-simulators');

    const first = refreshSimulators();
    const second = refreshSimulators();
    expect(list).toHaveBeenCalledTimes(1);
    answer(LISTED);
    expect(await first).toBe(LISTED);
    expect(await second).toBe(LISTED);

    const later = refreshSimulators();
    expect(list).toHaveBeenCalledTimes(2);
    answer(LISTED);
    await later;
  });

  it('lists again after a list that failed', async () => {
    const list = vi.fn<() => Promise<SimulatorsState>>().mockRejectedValueOnce(new Error('the daemon is restarting')).mockResolvedValue(LISTED);
    vi.stubGlobal('window', { agentBoard: { simulators: { list } } });
    const { refreshSimulators } = await import('./use-simulators');

    expect(await refreshSimulators()).toBeNull();
    expect(await refreshSimulators()).toBe(LISTED);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
