import { useEffect, useState, useSyncExternalStore } from 'react';
import type { DaemonSettings } from '@agent-board/daemon/protocol';

/**
 * The daemon's settings, followed: `take` hears each change from any window, and the first read's answer unless a change
 * came first, as that answer may be older than the change however late it arrives. `answered` or `failed` says the read
 * is over. Returns what stops the following.
 */
export function followSettings(take: (settings: DaemonSettings) => void, failed: (error: unknown) => void, answered?: () => void): () => void {
  let changed = false;
  const off = window.agentBoard.flowEdges.onSettingsChanged((event) => {
    changed = true;
    take(event.settings);
  });
  window.agentBoard.flowEdges.settings().then((settings) => {
    if (!changed) take(settings);
    answered?.();
  }, failed);
  return off;
}

/**
 * The daemon's settings for one component, read as it mounts and followed until it goes: undefined until the daemon
 * says. A save needs no answer applied: the daemon says the change to every window, this one included. A failed read
 * is reported as `onError(action)`.
 */
export function useDaemonSettings(onError: (action: string) => (error: unknown) => void, action: string): DaemonSettings | undefined {
  const [settings, setSettings] = useState<DaemonSettings>();
  useEffect(() => followSettings(setSettings, onError(action)), [onError, action]);
  return settings;
}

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
    followSettings(take, load, load);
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
