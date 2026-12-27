import { useContext } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { FlowLinksContext, useFlowOrigin } from '../flowboard/flow-links';
import { useGateRun } from '../gate/GatesProvider';
import { useNeedsYouShows } from '../needs-you-setting';
import { useReviews } from '../review/ReviewsProvider';
import { roundsOf } from '../review/reviews';
import { useBoardCommands } from './commands';
import type { AgentMenuInput, RelatedTile, TileBoardActions } from './menu-model';
import { agentMoveRequest } from './move-to-board';
import { ClickOpensContext, TileActionsContext } from './tile';
import { TileMenuBoardContext, type TileLinks } from './tile-menu-board';
import { useCopyText } from './use-copy-text';
import { MoveToBoardContext } from './use-move-to-board';

/**
 * The tiles an agent's is linked to, still on the board: its implementer or its latest reviewer, and its orchestrator.
 * Only a crew member links to its orchestrator, not the other way: a crew is many tiles, which its frame already shows.
 */
function relatedTiles(agent: Agent, data: TileLinks, latestReviewer: string | null | undefined, onBoard: (sessionId: string) => boolean): RelatedTile[] {
  return [
    ...(data.implementer === undefined ? [] : [{ sessionId: data.implementer.sessionId, label: `Show ${data.implementer.name}` }]),
    ...(agent.reviewOf === null && latestReviewer != null && onBoard(latestReviewer) ? [{ sessionId: latestReviewer, label: 'Show its reviewer' }] : []),
    ...(data.from === undefined ? [] : [{ sessionId: data.from.sessionId, label: `Show ${data.from.name}` }]),
  ];
}

/**
 * What the agent's menu is drawn from, read from the board as it is now: for `agentMenuEntries` in any place. `nodeId`
 * is the agent's own tile. Its Board rows need that tile on the board shown: the tile itself says it is by giving its
 * `links`; anywhere else the board is asked for both.
 */
export function useAgentMenuInput(agent: Agent, nodeId: string, rename: () => void, links?: TileLinks): AgentMenuInput {
  const actions = useContext(TileActionsContext);
  const clickOpens = useContext(ClickOpensContext);
  const reviews = useReviews();
  const rounds = roundsOf(reviews, agent.sessionId);
  const review = agent.reviewOf === null ? undefined : roundsOf(reviews, agent.reviewOf).find((each) => each.reviewer === agent.sessionId);
  const gate = useGateRun(agent.sessionId);
  const shows = useNeedsYouShows();
  const { show } = useContext(FlowLinksContext);
  const origin = useFlowOrigin(agent.sessionId);
  const started = origin === undefined ? undefined : { origin, show };
  const board = useTileBoard(agent, nodeId, links !== undefined);
  const { onBoard, linksOf } = useContext(TileMenuBoardContext);
  const related = relatedTiles(agent, links ?? linksOf(agent.sessionId), rounds.at(-1)?.reviewer, onBoard);
  const copy = useCopyText();
  return { nodeId, agent, clickOpens, gate, rounds, review, shows, started, board, related, rename, copy, actions };
}

/** What Board ▸ does to the agent's tile, or undefined where it has none on the board shown. */
function useTileBoard(agent: Agent, nodeId: string, onTile: boolean): TileBoardActions | undefined {
  const board = useContext(TileMenuBoardContext);
  const toBoard = useContext(MoveToBoardContext);
  const commands = useBoardCommands();
  if (!onTile && !board.onBoard(agent.sessionId)) return undefined;
  const moving = toBoard === undefined ? undefined : agentMoveRequest(agent);
  const pinned = board.leadPinned(nodeId);
  return {
    askClaude: () => board.askClaude(nodeId),
    restack: (how) => board.restack(nodeId, how),
    ...(board.joinable(nodeId) ? { connect: () => board.connectFrom(nodeId) } : {}),
    ...(pinned === undefined ? {} : { leadPin: { pinned, toggle: () => board.setLeadPinned(nodeId, !pinned) } }),
    ...(board.handPlaced(nodeId) ? { backUnderRule: () => board.followRule(nodeId) } : {}),
    ...(board.movableToDone(nodeId) ? { moveToDone: () => board.moveToDone(nodeId) } : {}),
    ...(toBoard === undefined || moving === undefined ? {} : { moveToBoard: toBoard.row(moving) }),
    show: (sessionId) => {
      // An open agent's view lies over the board: out of the way first, or the other tile would show behind it.
      if (!onTile) commands.uncover();
      commands.showTile({ kind: 'agent', id: sessionId });
    },
  };
}
