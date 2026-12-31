import { useRef } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { ContextMenu, type MenuEntry } from '../../ui';
import { agentMenuEntries } from '../agent-menu';
import { withoutRows, type BesideChoice, type ModelEntry } from '../menu-model';
import { MoreMenu } from '../MoreMenu';
import { tileNodeId } from '../tiles';
import { useAgentMenuInput } from '../use-agent-menu';
import type { ChatHead } from '../../session/ChatControls';
import { useSideEntries } from '../../session/side-entries';
import { aboveLastGroup, useReopenEntry } from '../../session/reopen-entry';
import { useChatViewEntries } from '../../session/chat-view-entries';
import { useHuddleChatMenu } from '../use-huddle-chat-menu';
import { useSwitchHuddleView, useHuddleView, viewRows } from '../huddle-parts';

/** What an agent's menu in its pop-up does that only the pop-up can: open its name field, split beside it, end the split. */
export interface PopUpMenuHooks {
  rename(): void;
  /** The agents to open beside it: undefined for an agent not shown, or while split. */
  openBeside: readonly BesideChoice[] | undefined;
  /** Opens this agent beside the one shown, on another agent's menu; undefined where it can't. */
  openBesideThis?: (() => void) | undefined;
  /** Ends the split, on its right side's menu. */
  closeSide?: (() => void) | undefined;
  /** The rows of the menu, by id, left out: none, unless the pop-up is in a window of its own. */
  drops?: readonly string[] | undefined;
}

/** A menu with nothing of the pop-up's own to do: a gallery's. */
export const NO_MENU_HOOKS = (): PopUpMenuHooks => ({ rename: () => {}, openBeside: undefined });

/** The rows a header's ⋯ has from the window it is in. */
interface WindowRows {
  /** The chat its body shows, whose controls are a row here too, for a header too narrow to hold them. */
  chatShown?: ChatHead | undefined;
  /** In a group above the menu's last, Delete agent or Close huddle…: a session window's steps through its zone. */
  zone?: MenuEntry[] | undefined;
  /** In a group above the menu's last too, under `zone`: a popped-out window's own. */
  end?: MenuEntry[] | undefined;
}

/** A menu that ends in a separator and its last group, with its window's rows. */
function useWindowRows(entries: readonly ModelEntry[], { chatShown, zone = [], end = [] }: WindowRows): MenuEntry[] {
  const chat = useChatViewEntries(chatShown);
  const last = entries.lastIndexOf('separator');
  return [...entries.slice(0, last), ...(chat.length > 0 ? ['separator' as const, ...chat] : []), ...(zone.length > 0 ? ['separator' as const, ...zone] : []), ...(end.length > 0 ? ['separator' as const, ...end] : []), ...entries.slice(last)];
}

/** A lone agent's header ⋯: the same menu as an agent tab's ⋯, and its window's rows. */
export function AgentViewMenu({ agent, menu, ...rows }: { agent: Agent; menu: PopUpMenuHooks } & WindowRows) {
  const entries = useWindowRows(usePopUpAgentEntries(agent, menu), rows);
  return <MoreMenu entries={entries} size="sm" aria-label="More" tooltip="More: Rename, Run, Agent, Delete…" />;
}

/** ⋯ on the agent's tab that is on: its menu, the same as a right-click on its tab. */
export function TabMoreMenu({ agent, menu }: { agent: Agent; menu: PopUpMenuHooks }) {
  return (
    <MoreMenu
      align="start"
      entries={usePopUpAgentEntries(agent, menu)}
      className="agent-popup-tab-more"
      data-testid="agent-popup-tab-more"
      size="xs"
      variant="ghost"
      aria-label={`More for ${agent.name}`}
      tooltip="Rename, Run, Agent, Delete…"
    />
  );
}

/** The menu a right-click on an agent's tab opens, at the pointer. */
export function TabContextMenu({ id, agent, menu, at, onClose }: { id: string; agent: Agent; menu: PopUpMenuHooks; at: { x: number; y: number }; onClose(): void }) {
  const sides = useSideEntries(id);
  return <ContextMenu at={at} entries={aboveLastGroup(aboveLastGroup(usePopUpAgentEntries(agent, menu), ...sides.entries), useReopenEntry())} label={`${agent.name}'s menu`} onClose={onClose} onCloseFocus={sides.onCloseFocus} />;
}

/** An agent's menu in its pop-up, on its tab or a lone agent's header, wired to the board's actions and the pop-up's own. */
function usePopUpAgentEntries(agent: Agent, { rename, openBeside, openBesideThis, closeSide, drops }: PopUpMenuHooks): ModelEntry[] {
  const input = { ...useAgentMenuInput(agent, tileNodeId('agent', agent.sessionId), rename), openBeside, openBesideThis, closeSide };
  const entries = agentMenuEntries({ place: 'pop-up', input });
  return drops === undefined ? entries : withoutRows(entries, drops);
}

/**
 * ⋯ of a huddle's pop-up or expanded tile: in its tile, first the rows that switch the tile's view, as its tile's own ⋯
 * has; then the huddle's rows (its board, Watches…, its pull request and checks, its chat's kind), then its chat's own,
 * then Close huddle….
 */
export function HuddleMoreMenu({
  chat,
  helpers,
  nodeId,
  name,
  rename,
  inTile = false,
  helperShown = false,
  drops,
  ...rows
}: {
  chat: Agent;
  helpers: readonly Agent[];
  nodeId: string;
  name: string;
  /** Its chat's Rename: the header's name field, as one agent alone's. */
  rename(): void;
  /** Drawn in its expanded tile, where it switches the tile's view. */
  inTile?: boolean;
  /** A helper's tab is shown: its chat's rows are headed with the chat's name, as they act on the chat. */
  helperShown?: boolean;
  /** As `PopUpMenuHooks`' `drops`. */
  drops?: readonly string[] | undefined;
} & WindowRows) {
  const own = agentMenuEntries({ place: 'huddle-pop-up', input: useAgentMenuInput(chat, tileNodeId('agent', chat.sessionId), rename) });
  const view = useHuddleView(nodeId);
  const switchView = useSwitchHuddleView(nodeId, chat.sessionId);
  // Its Watches… opens the sheet under this ⋯, in a pop-up or a window of its own as on its tile.
  const more = useRef<HTMLButtonElement>(null);
  const huddle = useHuddleChatMenu(chat, helpers, inTile ? viewRows(view, switchView) : [], own, name, { watchesAt: more, ownHeading: helperShown ? `${chat.name} (chat)` : undefined });
  const entries = useWindowRows(drops === undefined ? huddle.entries : withoutRows(huddle.entries, drops), rows);
  return (
    <>
      <MoreMenu
        ref={more}
        entries={entries}
        size="sm"
        aria-label="More"
        tooltip="More: its pull request, Watches…, Close huddle…"
        // Picked, its Watches… leaves the focus in the sheet it opened, not on this button; any other close gives it back.
        onCloseFocus={(event) => huddle.pickedWatches() && event.preventDefault()}
      />
      {huddle.watches}
    </>
  );
}
