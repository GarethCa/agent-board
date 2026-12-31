import { useSyncExternalStore } from 'react';
import { ACCEPT_AFTER_MS } from '../../../shared/accept';
import { heldCalls } from './held-calls';

/** Each agent's accept still to run, by its session id. */
const accepts = heldCalls(ACCEPT_AFTER_MS);

/**
 * Runs `accept` for the agent `afterMs` from now (`ACCEPT_AFTER_MS`, unless a test shortens it), unless it is undone
 * first. One already waiting for the agent stands: a second click doesn't accept twice, or put the first off.
 */
export const acceptLater = (sessionId: string, accept: () => void, afterMs?: number): void => accepts.later(sessionId, accept, afterMs);

/** Cancels the agent's waiting accept, so nothing is merged; false when there was none. */
export const undoAccept = (sessionId: string): boolean => accepts.undo(sessionId);

/** When the agent's waiting accept runs, or undefined for none. */
export const pendingAccept = (sessionId: string): number | undefined => accepts.pendingAt(sessionId);

/** Calls `listener` whenever an accept starts waiting, is undone or runs. Returns the unsubscribe function. */
export const onAcceptChange = (listener: () => void): (() => void) => accepts.onChange(listener);

/** Calls `listener` with the agent's session id whenever its waiting accept is undone. */
export const onAcceptUndone = (listener: (sessionId: string) => void): (() => void) => accepts.onUndo(listener);

/** The agents whose accept waits on its Undo. */
export const accepting = (): ReadonlySet<string> => accepts.waiting();

/** When the agent's waiting accept runs, kept current. */
export function usePendingAccept(sessionId: string): number | undefined {
  const pending = () => accepts.pendingAt(sessionId);
  return useSyncExternalStore(accepts.onChange, pending, pending);
}

/** The agents whose accept waits on its Undo, kept current. */
export function useAccepting(): ReadonlySet<string> {
  return useSyncExternalStore(accepts.onChange, accepts.waiting, accepts.waiting);
}
