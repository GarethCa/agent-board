import { useSyncExternalStore } from 'react';
import type { DaemonSettings } from '@agent-board/daemon/protocol';

/**
 * A hook for the daemon's setting `key`, shared by every component of the window: it reads the setting once, from the
 * first component that needs it, and follows its changes from any window. `fallback` until the daemon says, and for
 * good in a window without the app's API (a gallery of tiles).
 */
export function followedSetting<K extends keyof DaemonSettings>(key: K, fallback: DaemonSettings[K]): () => DaemonSettings[K] {
  let value = fallback;
  const listeners = new Set<() => void>();
  let following = false;
  const take = (settings: Pick<DaemonSettings, K>) => {
    if (settings[key] === undefined || settings[key] === value) return;
    value = settings[key];
    for (const listener of listeners) listener();
  };
  const follow = () => {
    if (following || window.agentBoard?.flowEdges === undefined) return;
    following = true;
    window.agentBoard.flowEdges.onSettingsChanged((event) => take(event.settings));
    window.agentBoard.flowEdges.settings().then(take, () => {});
  };
  const subscribe = (listener: () => void) => {
    follow();
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const current = () => value;
  return function useSetting() {
    return useSyncExternalStore(subscribe, current, current);
  };
}
