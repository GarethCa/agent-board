import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonSettings } from '@agent-board/daemon/protocol';
import { followSettings, settingStore } from './followed-setting';

const withApi = (settings: () => Promise<Partial<DaemonSettings>>) => {
  vi.stubGlobal('window', { agentBoard: { flowEdges: { settings, onSettingsChanged: () => () => {} } } });
};

describe('settingStore', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is loaded once the daemon has said, and tells its listeners', async () => {
    let answer: (settings: Partial<DaemonSettings>) => void = () => {};
    withApi(() => new Promise((resolve) => (answer = resolve)));
    const store = settingStore('clusterLayout', 'islands');
    const heard = vi.fn();
    store.subscribe(heard);
    expect(store.loaded()).toBe(false);
    answer({ clusterLayout: 'grid' });
    await Promise.resolve();
    expect(store.loaded()).toBe(true);
    expect(store.current()).toBe('grid');
    expect(heard).toHaveBeenCalled();
  });

  it('is loaded at its fallback once the daemon has said, even when the setting is the fallback', async () => {
    withApi(() => Promise.resolve({ clusterLayout: 'islands' }));
    const store = settingStore('clusterLayout', 'islands');
    const heard = vi.fn();
    store.subscribe(heard);
    await Promise.resolve();
    expect(store.loaded()).toBe(true);
    expect(heard).toHaveBeenCalled();
  });

  it('is loaded at its fallback when the daemon cannot say', async () => {
    withApi(() => Promise.reject(new Error('down')));
    const store = settingStore('clusterLayout', 'islands');
    store.subscribe(() => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(store.loaded()).toBe(true);
    expect(store.current()).toBe('islands');
  });

  it.each([
    ['another value', 'grid', 'islands'],
    ['the value the store already holds', 'islands', 'grid'],
  ] as const)('keeps a change to %s that arrives ahead of the older first read', async (_, changed, older) => {
    let answer: (settings: Partial<DaemonSettings>) => void = () => {};
    let change: (event: { settings: Partial<DaemonSettings> }) => void = () => {};
    const settings = () => new Promise<Partial<DaemonSettings>>((resolve) => (answer = resolve));
    vi.stubGlobal('window', { agentBoard: { flowEdges: { settings, onSettingsChanged: (listener: typeof change) => (change = listener) } } });
    const store = settingStore('clusterLayout', 'islands');
    store.subscribe(() => {});
    change({ settings: { clusterLayout: changed } });
    answer({ clusterLayout: older });
    await Promise.resolve();
    expect(store.current()).toBe(changed);
    expect(store.loaded()).toBe(true);
  });

  it('is loaded for good at its fallback in a window without the app', () => {
    vi.stubGlobal('window', {});
    const store = settingStore('clusterLayout', 'islands');
    store.subscribe(() => {});
    expect(store.loaded()).toBe(true);
  });
});

describe('followSettings', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A window whose first read answers, and whose changes arrive, when the test says. */
  const daemon = () => {
    const off = vi.fn();
    const fake = {
      answer: (() => {}) as (settings: Partial<DaemonSettings>) => void,
      fail: (() => {}) as (error: Error) => void,
      change: (() => {}) as (changed: Partial<DaemonSettings>) => void,
      off,
    };
    const settings = () =>
      new Promise<Partial<DaemonSettings>>((resolve, reject) => {
        fake.answer = resolve;
        fake.fail = reject;
      });
    const onSettingsChanged = (listener: (event: { settings: Partial<DaemonSettings> }) => void) => {
      fake.change = (changed) => listener({ settings: changed });
      return off;
    };
    vi.stubGlobal('window', { agentBoard: { flowEdges: { settings, onSettingsChanged } } });
    return fake;
  };

  it('gives the first read, then each change, until it is stopped', async () => {
    const fake = daemon();
    const take = vi.fn();
    const stop = followSettings(take, () => {});
    expect(take).not.toHaveBeenCalled();
    fake.answer({ agentsRest: false });
    await Promise.resolve();
    fake.change({ agentsRest: true });
    expect(take.mock.calls).toEqual([[{ agentsRest: false }], [{ agentsRest: true }]]);
    stop();
    expect(fake.off).toHaveBeenCalled();
  });

  it('drops the older answer of a first read a change arrived ahead of', async () => {
    const fake = daemon();
    const take = vi.fn();
    const answered = vi.fn();
    followSettings(take, () => {}, answered);
    fake.change({ agentsRest: true });
    fake.answer({ agentsRest: false });
    await Promise.resolve();
    expect(take.mock.calls).toEqual([[{ agentsRest: true }]]);
    expect(answered).toHaveBeenCalled();
  });

  it('says why the first read failed, and takes nothing', async () => {
    const fake = daemon();
    const take = vi.fn();
    const failed = vi.fn();
    followSettings(take, failed);
    const error = new Error('down');
    fake.fail(error);
    await Promise.resolve();
    await Promise.resolve();
    expect(failed).toHaveBeenCalledWith(error);
    expect(take).not.toHaveBeenCalled();
  });
});
