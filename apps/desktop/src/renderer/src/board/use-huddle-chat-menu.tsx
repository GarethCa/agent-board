import { useContext, useState, type ReactNode } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import type { ModelEntry } from './menu-model';
import { menuBarAgentEntries } from './menu-model';
import { ClickOpensContext, TileActionsContext } from './tile';
import { doubleClickAgentTile } from './click-opens';
import { useSwitchHuddleView, useHuddleView, viewRows } from './huddle-parts';
import type { HuddleView } from './huddle-view';
import { useMenuBarSection } from '../keys/menu-bar-bridge';
import { agentMenuEntries } from './agent-menu';
import { HuddleWatchesPopover } from './HuddleWatches';

/**
 * An agent tile's ⋯ menu, wired to the tile's actions: a huddle's chat's (`huddleChatMenu`), with the Watches sheet its
 * Watches… opens for the tile to draw, or a plain agent's own menu as it is (`helpers` undefined), with no sheet. A tile
 * with its own way into the sheet (the opened huddle's eye) passes `withWatches: false`, and its menu has no Watches….
 */
export function useHuddleChatMenu(
  chat: Agent,
  helpers: readonly Agent[] | undefined,
  views: readonly ModelEntry[],
  own: ModelEntry[],
  name: string,
  { withWatches = true, ownHeading }: { withWatches?: boolean; ownHeading?: string | undefined } = {},
): { entries: ModelEntry[]; watches: ReactNode } {
  const { openHuddleBoard, openPullRequest, setHuddleChat, setNewAgentsOn, closeHuddle } = useContext(TileActionsContext);
  const [watching, setWatching] = useState(false);
  const entries = agentMenuEntries({
    place: 'huddle',
    input: {
      chat,
      helpers,
      views,
      own,
      ownHeading,
      actions: {
        openBoard: () => openHuddleBoard(chat.sessionId),
        openWatches: withWatches ? () => setWatching(true) : undefined,
        openPullRequest,
        setChatKind: (kind) => setHuddleChat(chat.sessionId, kind),
        setNewAgentsOn: (on) => setNewAgentsOn(chat.sessionId, on),
        closeHuddle: () => closeHuddle(chat.sessionId),
      },
    },
  });
  const watches = helpers === undefined || !withWatches ? null : <HuddleWatchesPopover chat={chat} name={name} open={watching} onOpenChange={setWatching} />;
  return { entries, watches };
}

/**
 * What every agent tile design does the same for a huddle's chat and for a plain agent: its ⋯ menu (a huddle's own items
 * first, with the views it can switch to), the same menu in the menu bar while it is selected, the view it shows, and its
 * double-click, which takes the user into a huddle's board while it shows as one, and else opens it as the click setting says.
 */
export function useHuddleTileMenu(
  nodeId: string,
  agent: Agent,
  helpers: readonly Agent[] | undefined,
  own: ModelEntry[],
  name: string,
  selected: boolean,
): { entries: ModelEntry[]; watches: ReactNode; view: HuddleView; onDoubleClick(): void } {
  const actions = useContext(TileActionsContext);
  const clickOpens = useContext(ClickOpensContext);
  const view = useHuddleView(nodeId);
  const switchView = useSwitchHuddleView(nodeId, agent.sessionId);
  const { entries, watches } = useHuddleChatMenu(agent, helpers, viewRows(view, switchView), own, name);
  useMenuBarSection('agent', selected, menuBarAgentEntries(entries));
  return { entries, watches, view, onDoubleClick: () => doubleClickAgentTile(clickOpens, actions, nodeId, agent, { huddle: helpers !== undefined, view }) };
}
