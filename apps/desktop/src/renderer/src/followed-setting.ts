import { useSyncExternalStore } from 'react';
import type { DaemonSettings } from '@agent-board/daemon/protocol';

/**
 * The daemon's setting `key` for every component of the window: read once, as the first listener subscribes, then
 * followed as it changes from any window. `fallback` until the daemon says, and for good in a window without the app's
 * API (a gallery of tiles). `loaded` once the daemon has said, or could not, and at once without the API.
 */
export function settingStore<K extends keyof DaemonSettings>(key: K, fallback: DaemonSettings[K]) {
  let value = fallback;
  let loaded = false;
  const listeners = new Set<() => void>();
  let following = false;
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const take = (settings: Pick<DaemonSettings, K>) => {
    if (settings[key] === undefined || settings[key] === value) return;
    value = settings[key];
    tell();
  };
  const load = () => {
    loaded = true;
    tell();
  };
  const follow = () => {
    if (following) return;
    following = true;
    if (window.agentBoard?.flowEdges === undefined) {
      loaded = true;
      return;
    }
    window.agentBoard.flowEdges.onSettingsChanged((event) => take(event.settings));
    window.agentBoard.flowEdges.settings().then(
      (settings) => {
        take(settings);
        load();
      },
      load,
    );
  };
  return {
    subscribe(listener: () => void) {
      follow();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    current: () => value,
    loaded: () => loaded,
  };
}

/**
 * A hook for the daemon's setting `key`, shared by every component of the window (`settingStore`), with `useLoaded`,
 * a hook for whether the daemon has said yet.
 */
export function followedSetting<K extends keyof DaemonSettings>(key: K, fallback: DaemonSettings[K]): { (): DaemonSettings[K]; useLoaded: () => boolean } {
  const store = settingStore(key, fallback);
  const useSetting = () => useSyncExternalStore(store.subscribe, store.current, store.current);
  const useLoaded = () => useSyncExternalStore(store.subscribe, store.loaded, store.loaded);
  return Object.assign(useSetting, { useLoaded });
}
