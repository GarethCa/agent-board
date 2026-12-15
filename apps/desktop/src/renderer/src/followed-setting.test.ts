import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonSettings } from '@agent-board/daemon/protocol';
import { settingStore } from './followed-setting';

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

  it('is loaded for good at its fallback in a window without the app', () => {
    vi.stubGlobal('window', {});
    const store = settingStore('clusterLayout', 'islands');
    store.subscribe(() => {});
    expect(store.loaded()).toBe(true);
  });
});
