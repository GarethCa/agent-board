// Whether the minimap is shown, the same on every level of the board: the main board's and each huddle's own. Kept for
// the window's life, not saved: it is shown until turned off.
import { useCallback, useSyncExternalStore } from 'react';

let picked = true;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Whether the minimap is shown, and the setter that shows or hides it on every level. */
export function useMinimapShown(): [boolean, (shown: boolean) => void] {
  const shown = useSyncExternalStore(subscribe, () => picked, () => picked);
  const set = useCallback((next: boolean) => {
    picked = next;
    for (const listener of listeners) listener();
  }, []);
  return [shown, set];
}
