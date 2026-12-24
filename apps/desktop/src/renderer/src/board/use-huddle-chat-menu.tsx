import { useContext, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import type { ModelEntry } from './menu-model';
import { menuBarAgentEntries } from './menu-model';
import { ClickOpensContext, TileActionsContext } from './tile';
import { doubleClickAgentTile } from './click-opens';
import { useSwitchHuddleView, useHuddleView, viewRows } from './huddle-parts';
import type { HuddleView } from './huddle-view';
import { useMenuBarSection } from '../keys/menu-bar-bridge';
import { agentMenuEntries } from './agent-menu';
import { huddleRounds } from './huddle';
import { HuddleWatchesPopover } from './HuddleWatches';
import { useSimulators } from './items/use-simulators';

/**
 * An agent tile's ⋯ menu, wired to the tile's actions: a huddle's chat's (`huddleChatMenu`), with the Watches sheet its
 * Watches… opens for the tile to draw, or a plain agent's own menu as it is (`helpers` undefined), with no sheet. An
 * open view's header passes its ⋯ as `watchesAt`, and the sheet hangs from it. `pickedWatches()` says, once, that Watches…
 * was just picked, for the menu closing after it to leave the focus in the sheet.
 */
export function useHuddleChatMenu(
  chat: Agent,
  helpers: readonly Agent[] | undefined,
  views: readonly ModelEntry[],
  own: ModelEntry[],
  name: string,
  { watchesAt, ownHeading }: { watchesAt?: RefObject<HTMLElement | null>; ownHeading?: string | undefined } = {},
): { entries: ModelEntry[]; watches: ReactNode; pickedWatches(): boolean } {
  const { openHuddleBoard, openPullRequest, openSimulator, setHuddleChat, setNewAgentsOn, closeHuddle } = useContext(TileActionsContext);
  const simulators = useSimulators();
  const [watching, setWatching] = useState(false);
  const picked = useRef(false);
  const entries = agentMenuEntries({
    place: 'huddle',
    input: {
      chat,
      helpers,
      views,
      own,
      ownHeading,
      simulators,
      actions: {
        openBoard: () => openHuddleBoard(chat.sessionId),
        openWatches: () => {
          picked.current = true;
          setWatching(true);
        },
        openPullRequest,
        addSimulator: (device) => openSimulator(chat, device),
        setChatKind: (kind) => setHuddleChat(chat.sessionId, kind),
        setNewAgentsOn: (on) => setNewAgentsOn(chat.sessionId, on),
        closeHuddle: () => closeHuddle(chat.sessionId),
      },
    },
  });
  const watches = helpers === undefined ? null : <HuddleWatchesPopover chat={chat} rounds={huddleRounds([chat, ...helpers])} name={name} open={watching} onOpenChange={setWatching} at={watchesAt} />;
  const pickedWatches = () => {
    const was = picked.current;
    picked.current = false;
    return was;
  };
  return { entries, watches, pickedWatches };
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
