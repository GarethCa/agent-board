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

describe("a tile's asks for its screen", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  /** `window.agentBoard.simulators` with the calls it got, in order; each `stream` is answered by the test. */
  async function screenAsks() {
    const calls: string[] = [];
    const answers: { resolve(): void; reject(error: Error): void }[] = [];
    const simulators = {
      stream: (udid: string) => {
        calls.push(`stream ${udid}`);
        return new Promise<void>((resolve, reject) => answers.push({ resolve, reject }));
      },
      release: (udid: string) => {
        calls.push(`release ${udid}`);
        return Promise.resolve();
      },
    };
    vi.stubGlobal('window', { agentBoard: { simulators } });
    const { createScreenAsks } = await import('./use-simulators');
    return { ask: createScreenAsks(), calls, answers };
  }

  it('says when the ask failed, and asks again after it', async () => {
    const { ask, calls, answers } = await screenAsks();
    const failed = vi.fn();
    const letGo = ask('ios-pro', 'tile', failed);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]!.reject(new Error('xcode-select failed: no answer in 5 seconds'));
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));

    letGo();
    ask('ios-pro', 'tile', failed);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!.resolve();
    expect(calls).toEqual(['stream ios-pro', 'release ios-pro', 'stream ios-pro']);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('says nothing of an ask let go of before it failed, and releases only once it is over', async () => {
    const { ask, calls, answers } = await screenAsks();
    const failed = vi.fn();
    const letGo = ask('ios-pro', 'tile', failed);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    letGo();
    expect(calls).toEqual(['stream ios-pro']);
    answers[0]!.reject(new Error('the daemon is restarting'));
    await vi.waitFor(() => expect(calls).toEqual(['stream ios-pro', 'release ios-pro']));
    expect(failed).not.toHaveBeenCalled();
  });
});

describe('turning a simulator on for a tab', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  /** The daemon's simulators with one device in `state`, which `boot` answers as the test says. */
  async function turnOn(state: string, boot: () => Promise<void>) {
    let hear: (event: unknown) => void = () => {};
    const listed = (now: string) => ({ xcode: 'installed', devices: [{ udid: 'pro', state: now }] });
    const now = { state };
    const simulators = { list: vi.fn(async () => listed(now.state)), boot: vi.fn(boot), onChanged: (listener: typeof hear) => ((hear = listener), () => {}) };
    const events = { addEventListener: () => {}, removeEventListener: () => {} };
    vi.stubGlobal('window', { agentBoard: { simulators }, ...events });
    vi.stubGlobal('document', { visibilityState: 'visible', ...events });
    const { refreshSimulators, turnOnSimulator } = await import('./use-simulators');
    await refreshSimulators();
    const asked = { on: vi.fn(), failed: vi.fn() };
    turnOnSimulator({ udid: 'pro' }, asked);
    return { ...asked, simulators, becomes: (next: string) => ((now.state = next), hear({ simulators: listed(next) })) };
  }

  it('shows one that is on at once, booting nothing', async () => {
    const { on, simulators } = await turnOn('booted', async () => {});
    expect(on).toHaveBeenCalledTimes(1);
    expect(simulators.boot).not.toHaveBeenCalled();
  });

  it('boots one that is off, and shows it once, as it starts booting', async () => {
    let booted = () => {};
    const { on, simulators, becomes } = await turnOn('shutdown', () => new Promise((resolve) => (booted = resolve)));
    expect(simulators.boot).toHaveBeenCalledWith('pro');
    expect(on).not.toHaveBeenCalled();
    becomes('booting');
    expect(on).toHaveBeenCalledTimes(1);
    becomes('booted');
    booted();
    await vi.waitFor(() => expect(simulators.list.mock.calls.length).toBeGreaterThan(1));
    expect(on).toHaveBeenCalledTimes(1);
  });

  it('says when it could not boot, and shows nothing', async () => {
    const { on, failed } = await turnOn('shutdown', () => Promise.reject(new Error('no runtime')));
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(on).not.toHaveBeenCalled();
  });
});
