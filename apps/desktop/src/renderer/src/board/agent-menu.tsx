// An agent's ⋯ menu, for each place it is drawn: one shape, `agentMenu`, with how the agent opens from that place and what
// makes no sense there; and a huddle's rows round its chat's. A row added to an agent's menu reaches every place.
import { agentMenu, agentOpen, besideEntries, popOutEntry, startedEntries, type AgentMenuInput, type BesideInput, type ModelEntry } from './menu-model';
import { openAgentTile } from './click-opens';
import { tileMenuEntries, type HuddleChatMenuInput } from './huddle-chat-menu';
import { AppWindow } from 'lucide-react';

/** The row that opens a member of a huddle's board in its session window, as the board's ⋯ and its expanded tile's have it. */
export function openInItsWindow(open: () => void): ModelEntry {
  return { id: 'open-window', label: 'Open in its window', icon: <AppWindow />, onSelect: open };
}

/** Where an agent's ⋯ menu is drawn, with what that place's menu is drawn from. */
export type AgentMenuPlace =
  /** Its tile's ⋯ and a right-click on the tile. */
  | { place: 'tile'; input: AgentMenuInput }
  /** Open, in a pop-up, a window or its expanded tile: a lone agent's header ⋯, its tab's, and a right-click on the tab. */
  | { place: 'pop-up'; input: AgentMenuInput & BesideInput }
  /** A huddle's, open: its chat's own rows, for the `huddle` place, which names the chat when it needs to. */
  | { place: 'huddle-pop-up'; input: AgentMenuInput }
  /**
   * A huddle's chat ⋯: the huddle's rows around the chat's own (`own`), which this place doesn't build: they come from
   * the `tile` place on a tile, or `huddle-pop-up` in a pop-up. A plain agent (`helpers` undefined) has `own` alone.
   */
  | { place: 'huddle'; input: HuddleChatMenuInput }
  /** A member's tile on its huddle's board, the ⋯ beside its Expand: Rename and Board are the main board's tile's. */
  | { place: 'huddle-board'; input: AgentMenuInput };

/**
 * The rows of an agent's ⋯ menu in a place. What a flow started says so on top, everywhere: a huddle's rows are put
 * round its chat's own, which already lead with it, so there it moves above them.
 */
export function agentMenuEntries(at: AgentMenuPlace): ModelEntry[] {
  if (at.place !== 'huddle') return [...startedEntries(at.input), ...rowsIn(at)];
  const { own } = at.input;
  const cut = own.some((entry) => entry !== 'separator' && 'id' in entry && entry.id === 'flow-trail') ? own.indexOf('separator') + 1 : 0;
  if (cut === 0) return tileMenuEntries(at.input);
  return [...own.slice(0, cut), ...tileMenuEntries({ ...at.input, own: own.slice(cut) })];
}

function rowsIn(at: Exclude<AgentMenuPlace, { place: 'huddle' }>): ModelEntry[] {
  const { input } = at;
  const { nodeId, agent, clickOpens, actions } = input;
  switch (at.place) {
    case 'tile':
      return agentMenu(input, { opening: [agentOpen(input), popOutEntry(input)], open: () => openAgentTile(clickOpens, actions, nodeId, agent), onTile: true });
    case 'pop-up':
      return [{ heading: agent.name }, ...agentMenu(input, { opening: [popOutEntry(input), ...besideEntries(at.input)] })];
    case 'huddle-pop-up':
      return agentMenu(input, { opening: [popOutEntry(input)] });
    case 'huddle-board': {
      const open = () => actions.openAgent(agent);
      return agentMenu(input, { opening: [openInItsWindow(open), popOutEntry(input)], open, leavesOut: ['open', 'watch', 'rename', 'board'] });
    }
  }
}
