import { useSyncExternalStore } from 'react';

const subscribe = (listener: () => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};

/** Whether the window can be seen: not hidden, minimised or covered whole. */
export const usePageVisible = (): boolean => useSyncExternalStore(subscribe, () => !document.hidden, () => true);
