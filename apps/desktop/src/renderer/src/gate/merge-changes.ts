import type { Agent, GateCleanup } from '@agent-board/daemon/protocol';
import { shortIssueId } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import type { useToast } from '../ui';
import { mergedText } from './gate-view';

/** The clean-up that can run for `agent`: no comment without a linked issue. */
export const cleanupFor = (agent: Agent, cleanup: GateCleanup): GateCleanup => ({ ...cleanup, comment: cleanup.comment && agent.issue !== null });

/** An agent, its branch and its linked issue, as a merge's texts name them. */
export const mergeNames = (agent: Agent) => ({
  agent: agent.name,
  branch: agent.branch,
  issue: agent.issue === null ? undefined : shortIssueId(agent.issue),
});

/** Merges the agent's pull request at `head`, then says how it went in a toast; `onMerged` runs just before that. */
export function mergeChanges(
  agent: Agent,
  pr: { number: number; baseRefName: string; head: string },
  cleanup: GateCleanup,
  toast: ReturnType<typeof useToast>,
  onMerged?: () => void,
): Promise<void> {
  return window.agentBoard.gates.merge(agent.sessionId, pr.number, pr.head, cleanupFor(agent, cleanup)).then(
    (merged) => {
      onMerged?.();
      toast.show({
        tone: merged.failed.length === 0 ? 'success' : 'error',
        message: mergedText(pr.number, pr.baseRefName, merged, mergeNames(agent)),
      });
    },
    (failure: unknown) => {
      toast.show({ tone: 'error', message: `Could not merge #${pr.number}: ${errorMessage(failure)}` });
    },
  );
}
