import { useContext, useState, type ReactNode } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import type { ModelEntry } from './menu-model';
import { TileActionsContext } from './tile';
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
