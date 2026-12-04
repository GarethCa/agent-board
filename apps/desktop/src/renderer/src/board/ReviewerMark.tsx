import { ScanEye } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { reviewRound } from './tile-name';

/**
 * A reviewer's mark, after its state word on a Simplified tile and after its name on a glance tile: a small eye in the
 * review ink, in every state, since its word says In review only while it waits on its builder, then the round it
 * reviews ("r2"), which its name leaves off as Classic's subtitle does. Nothing for an agent that reviews nothing.
 */
export function ReviewerMark({ agent, implementer }: { agent: Pick<Agent, 'reviewOf' | 'name'>; implementer?: Pick<Agent, 'name'> }) {
  if (agent.reviewOf === null) return null;
  const round = reviewRound(agent.name);
  const ofRound = round === undefined ? '' : `, round ${round.slice(1)}`;
  return (
    <span
      className="tile-reviewer-mark"
      data-testid="tile-reviewer-mark"
      role="img"
      aria-label={implementer === undefined ? `Reviewer${ofRound}` : `Reviewer of ${implementer.name}${ofRound}`}
      title={implementer === undefined ? `Reviews another agent's work${ofRound}` : `Reviews ${implementer.name}${ofRound}`}
    >
      <ScanEye aria-hidden />
      {round !== undefined && <span className="tile-reviewer-round">{round}</span>}
    </span>
  );
}
