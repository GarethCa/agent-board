// An agent's ⋯ menu, for each place it is drawn: one function picks the rows each place has, from the builders in
// `menu-model` and `huddle-chat-menu`, so a row added to an agent's menu reaches every place that shows it.
import { agentMenu, agentTileMenu, popUpAgentMenu, pullRequestEntries, stateTileMenu, type AgentMenuInput, type AgentTileMenuInput, type ModelEntry, type PopUpAgentMenuInput } from './menu-model';
import { tileMenuEntries, type HuddleChatMenuInput } from './huddle-chat-menu';
import { AppWindow } from 'lucide-react';
import type { TileActions } from './tile';

/**
 * The rows of an agent's menu its pop-up has of its own: Open is the pop-up itself, Expand and Pop out are in its
 * header, and its name renames on a double-click or its pencil.
 */
const POP_UP_OWN = new Set(['open', 'expand', 'pop-out', 'rename']);

/**
 * The rows of an agent's menu a member's tile on its huddle's board leaves out: Open and Expand are its own (Open in its
 * window, its corner's Expand), and Rename and Fold to a chip are the main board's tile's.
 */
const HUDDLE_BOARD_OWN = new Set(['open', 'open-window', 'expand', 'rename', 'fold']);

/** The row that opens a member of a huddle's board in its session window, as the board's ⋯ and its expanded tile's have it. */
export function openInItsWindow(open: () => void): ModelEntry {
  return { id: 'open-window', label: 'Open in its window', icon: <AppWindow />, onSelect: open };
}

/** Where an agent's ⋯ menu is drawn, with what that place's menu is drawn from. */
export type AgentMenuPlace =
  /** Its tab's ⋯ in a pop-up, and a right-click on the tab: `popUpAgentMenu`. */
  | { place: 'pop-up-tab'; input: PopUpAgentMenuInput }
  /** A lone agent's pop-up header ⋯: its pull requests with their checks, then the same rows as its tab's ⋯. */
  | { place: 'pop-up-header'; input: PopUpAgentMenuInput & { actions: Pick<TileActions, 'openPullRequest'> } }
  /** A huddle's pop-up, its chat's own rows: the agent's menu less the rows the pop-up has of its own. */
  | { place: 'huddle-pop-up'; input: AgentMenuInput }
  /** Its tile's ⋯ and a right-click on the tile: Simplified's menu, or Classic's. */
  | { place: 'tile'; simplified: boolean; input: AgentTileMenuInput }
  /**
   * A huddle's chat ⋯: the huddle's rows around the chat's own (`own`), which this place doesn't build: they come from
   * the `tile` place on a tile, or `huddle-pop-up` in a pop-up. A plain agent (`helpers` undefined) has `own` alone.
   */
  | { place: 'huddle'; input: HuddleChatMenuInput }
  /** A member's tile on its huddle's board, the ⋯ beside its Expand: Open in its window, then the agent's menu less its own rows. */
  | { place: 'huddle-board'; input: AgentMenuInput };

/** The rows of an agent's ⋯ menu in a place. */
export function agentMenuEntries(at: AgentMenuPlace): ModelEntry[] {
  switch (at.place) {
    case 'pop-up-tab':
      return popUpAgentMenu(at.input);
    case 'pop-up-header': {
      const prs = pullRequestEntries(at.input.agent, at.input.actions);
      return [...prs, ...(prs.length > 0 ? ['separator' as const] : []), ...popUpAgentMenu(at.input)];
    }
    case 'huddle-pop-up':
      return agentMenu(at.input).filter((entry) => entry === 'separator' || !('id' in entry) || !POP_UP_OWN.has(entry.id));
    case 'tile':
      return (at.simplified ? agentTileMenu : stateTileMenu)(at.input);
    case 'huddle':
      return tileMenuEntries(at.input);
    case 'huddle-board': {
      const { agent, actions } = at.input;
      return [openInItsWindow(() => actions.openAgent(agent)), ...agentMenu(at.input).filter((entry) => entry === 'separator' || !('id' in entry) || !HUDDLE_BOARD_OWN.has(entry.id))];
    }
  }
}
