// An agent tile's own menu, as its ⋯ and a right-click on it both draw it: `agentMenuEntries`' tile place, from the agent
// as it is now, its gate and reviews, the tiles it is linked to, and what the board does to the tile.
import { useReducer } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { ContextMenu, type MenuEntry } from '../ui';
import { agentMenuEntries } from './agent-menu';
import type { ModelEntry } from './menu-model';
import type { TileLinks } from './tile-menu-board';
import { useAgentMenuInput } from './use-agent-menu';

/**
 * The menu of the agent tile `nodeId`, linked to the tiles `links` names; `rename` starts renaming it in place. Call
 * `reread` as its menu opens: what the board says of the tile (pinned, joinable, its reviewer's tile) is read as the
 * tile draws, and a tile draws again only when its own data changes.
 */
export function useAgentTileMenu(nodeId: string, agent: Agent, links: TileLinks, rename: () => void): { entries: ModelEntry[]; reread(): void } {
  const [, reread] = useReducer((reads: number) => reads + 1, 0);
  const input = useAgentMenuInput(agent, nodeId, rename, links);
  return { entries: agentMenuEntries({ place: 'tile', input }), reread };
}

/** An agent tile's menu where it was right-clicked. */
export function AgentContextMenu({
  nodeId,
  agent,
  links,
  at,
  rename,
  more = [],
  onClose,
}: {
  nodeId: string;
  agent: Agent;
  links: TileLinks;
  at: { x: number; y: number };
  rename(): void;
  /** Rows for the part of the tile it was opened on, after its own. */
  more?: MenuEntry[];
  onClose(): void;
}) {
  const { entries } = useAgentTileMenu(nodeId, agent, links, rename);
  return <ContextMenu at={at} label={agent.name} entries={[...entries, ...more]} onClose={onClose} />;
}
