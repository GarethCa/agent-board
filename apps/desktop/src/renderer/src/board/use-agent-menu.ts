import { useContext } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { FlowLinksContext, useFlowOrigin } from '../flowboard/flow-links';
import { useGateRun } from '../gate/GatesProvider';
import { useReviews } from '../review/ReviewsProvider';
import { roundsOf } from '../review/reviews';
import type { AgentMenuInput } from './menu-model';
import { ClickOpensContext, TileActionsContext, type TileActions } from './tile';

/** What every place's agent menu is drawn from but the agent: the board's actions, what a click opens, its gate and reviews. */
type AgentMenuContext = Omit<AgentMenuInput, 'agent' | 'actions'> & { actions: TileActions };

/**
 * The agent's menu input, less the agent, read from the board as it is now: for `agentMenuEntries` in any place. An
 * undefined agent (a window with none yet) reads no gate and no reviews.
 */
export function useAgentMenuContext(agent: Agent | undefined, nodeId: string, rename: () => void): AgentMenuContext {
  const actions = useContext(TileActionsContext);
  const clickOpens = useContext(ClickOpensContext);
  const rounds = roundsOf(useReviews(), agent?.sessionId ?? '');
  const gate = useGateRun(agent?.sessionId);
  const { show } = useContext(FlowLinksContext);
  const origin = useFlowOrigin(agent?.sessionId);
  return { nodeId, clickOpens, gate, rounds, started: origin === undefined ? undefined : { origin, show }, rename, actions };
}
