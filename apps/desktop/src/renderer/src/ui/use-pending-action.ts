import { useCallback, useState } from 'react';

/**
 * Runs `action`, pending from the press until it lands or fails. The promise it hands back settles as the action does,
 * so a failure still reaches whoever reports it.
 */
export function runPending(action: () => Promise<unknown>, setPending: (pending: boolean) => void): Promise<void> {
  setPending(true);
  return action().then(
    () => setPending(false),
    (failure: unknown) => {
      setPending(false);
      throw failure;
    },
  );
}

/**
 * A button that runs an action and waits for it (Wake, Resume, Trust, Send): `pending` from its press until the action
 * lands or fails, for the button to disable itself meanwhile. `useAction` is the one that also says why it failed.
 */
export function usePendingAction(): { pending: boolean; run(action: () => Promise<unknown>): Promise<void> } {
  const [pending, setPending] = useState(false);
  const run = useCallback((action: () => Promise<unknown>) => runPending(action, setPending), []);
  return { pending, run };
}
