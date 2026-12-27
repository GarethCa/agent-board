import { useEffect } from 'react';
import { throttled } from './throttle';

const TOUCH_INTERVAL_MS = 1000;

/**
 * Opening or focusing an agent's session counts as seeing what it asks: the daemon stops it needing the user until it
 * asks again. `opened`: the user opened it (expanded it, opened its window), which reads its alert too; a focus or a
 * touch of a session shown already doesn't, as the alert shows only in the inbox. Best effort: with the daemon down
 * there is nothing to mark, and the user sees the ask as before.
 */
export function markSeen(sessionId: string, opened = false): void {
  window.agentBoard.agents.markSeen(sessionId, opened).catch(() => {});
}

/**
 * Marks the agent seen whenever its own pane becomes visible to the user in a window of the app that has the focus, and
 * whenever the app regains the focus while it is. The one place for "a session became visible": every way into a
 * session (a tile, ⌘K, the inbox, ‹ ›, the dock, a restored window) ends up showing it here, so none can forget.
 * An ask that comes while it stays open is a new one, which needs the user again: until the user next touches it (a
 * click in the window, which is looking at it; typing is answering, so a key does not), so a long session they keep open doesn't pile up asks.
 */
export function useSeenWhileShown(sessionId: string | undefined, visible: boolean): void {
  useEffect(() => {
    if (sessionId === undefined || !visible) return;
    if (document.hasFocus()) markSeen(sessionId);
    const onFocus = () => markSeen(sessionId);
    // Touching the open window: the daemon ignores it unless the agent is asking.
    const touch = throttled(() => markSeen(sessionId), TOUCH_INTERVAL_MS);
    const onTouch = () => touch.call();
    window.addEventListener('focus', onFocus);
    document.addEventListener('pointerdown', onTouch, true);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('pointerdown', onTouch, true);
      touch.cancel();
    };
  }, [sessionId, visible]);
}
