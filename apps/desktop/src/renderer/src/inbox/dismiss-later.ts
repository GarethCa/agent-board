import { useSyncExternalStore } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { problemKey } from '../../../shared/needs-you';
import { errorMessage } from '../../../shared/errors';
import type { ToastOptions } from '../ui';
import { heldCalls } from './held-calls';

/** How long a dismissal waits for Undo before it is sent. */
export const DISMISS_AFTER_MS = 5_000;

/** Each agent's dismissal still to be sent, by its session id. */
const dismissals = heldCalls(DISMISS_AFTER_MS);

/**
 * Sends `dismiss` for the agent's row `afterMs` from now, unless it is undone first: nothing reaches the daemon until
 * then. One already waiting for the agent stands.
 */
export const dismissLater = (sessionId: string, dismiss: () => void, afterMs?: number): void => dismissals.later(sessionId, dismiss, afterMs);

/** Cancels the agent's waiting dismissal, so nothing is sent; false when there was none. */
export const undoDismiss = (sessionId: string): boolean => dismissals.undo(sessionId);

/** Calls `listener` with the agent's session id whenever its waiting dismissal is undone. */
export const onDismissUndone = (listener: (sessionId: string) => void): (() => void) => dismissals.onUndo(listener);

/** The agents whose dismissal waits, kept current: their rows are hidden meanwhile. */
export function useDismissing(): ReadonlySet<string> {
  return useSyncExternalStore(dismissals.onChange, dismissals.waiting, dismissals.waiting);
}

/** What the toast says as a dismissal waits: what goes, and what it means for the agent. */
export function dismissingText(name: string, what: 'flag' | 'problem'): string {
  return what === 'problem'
    ? `Dismissed ${name}'s problem. It stays failed, and isn't listed again.`
    : `Dismissed the request from ${name}. Its flag is off; it isn't told. If it asks again, it's back.`;
}

/** What a dismissal reaches: the daemon for a flag, this browser's store for a problem, and the toasts. */
export interface DismissTo {
  dismissFlag(sessionId: string, flagId: number): Promise<unknown>;
  dismissProblem(key: string): void;
  toast: { show(options: ToastOptions): string; dismiss(id: string): void };
}

/**
 * Dismisses the agent's flag or problem (`what`, from `dismissal`) `afterMs` from now: a toast with Undo shows
 * meanwhile, and Undo sends nothing. The flag goes with the id it had when dismissed, so a newer one stays; a failure
 * to clear it shows as an error toast.
 */
export function startDismissal(agent: Agent, what: 'flag' | 'problem', to: DismissTo, afterMs = DISMISS_AFTER_MS): void {
  const id = `dismiss-${agent.sessionId}`;
  const flagId = agent.flag?.id;
  const problem = problemKey(agent);
  dismissLater(
    agent.sessionId,
    () => {
      to.toast.dismiss(id);
      if (what === 'problem') {
        if (problem !== undefined) to.dismissProblem(problem);
      } else if (flagId !== undefined)
        to.dismissFlag(agent.sessionId, flagId).catch((failure: unknown) =>
          to.toast.show({ tone: 'error', message: `Could not dismiss ${agent.name}'s request: ${errorMessage(failure)}` }),
        );
    },
    afterMs,
  );
  to.toast.show({ id, message: dismissingText(agent.name, what), action: { label: 'Undo', onClick: () => undoDismiss(agent.sessionId) }, lingerMs: afterMs });
}
