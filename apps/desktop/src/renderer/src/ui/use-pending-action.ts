import { useCallback, useState } from 'react';

/**
 * A button that runs an action and waits for it (Wake, Resume, Trust, Send): `pending` from its press until the action
 * lands or fails, for the button to disable itself meanwhile. The promise `run` hands back settles as the action does, so
 * a failure still reaches whoever reports it. `useAction` is the one that also says why it failed.
 */
export function usePendingAction(): { pending: boolean; run(action: () => Promise<unknown>): Promise<unknown> } {
  const [pending, setPending] = useState(false);
  const run = useCallback((action: () => Promise<unknown>) => {
    setPending(true);
    return action().finally(() => setPending(false));
  }, []);
  return { pending, run };
}
