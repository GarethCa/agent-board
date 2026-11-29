import type { Agent } from '@agent-board/daemon/protocol';
import { ContextMenu, type MenuEntry } from '../../ui';
import { agentMenuEntries } from '../agent-menu';
import { withoutRows, type BesideChoice, type ModelEntry } from '../menu-model';
import { MoreMenu } from '../MoreMenu';
import { useAgentMenuContext } from '../use-agent-menu';
import { useTicketChatMenu } from '../use-ticket-chat-menu';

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

/** A lone agent's header ⋯: its pull requests with their checks, then the same menu as an agent tab's ⋯. */
export function AgentViewMenu({ agent, nodeId, menu, end = [] }: { agent: Agent; nodeId: string; menu: PopUpMenuHooks; end?: MenuEntry[] | undefined }) {
  const entries = [...usePopUpAgentEntries('pop-up-header', agent, nodeId, menu), ...(end.length > 0 ? ['separator' as const, ...end] : [])];
  return <MoreMenu entries={entries} size="sm" aria-label="More" tooltip="More: Pause, Run gate, Rename, Stop session, Delete…" />;
}

/** ⋯ on the agent's tab that is on: its menu, the same as a right-click on its tab. */
export function TabMoreMenu({ agent, nodeId, menu }: { agent: Agent; nodeId: string; menu: PopUpMenuHooks }) {
  return (
    <MoreMenu
      align="start"
      entries={usePopUpAgentEntries('pop-up-tab', agent, nodeId, menu)}
      className="agent-popup-tab-more"
      data-testid="agent-popup-tab-more"
      size="xs"
      variant="ghost"
      aria-label={`More for ${agent.name}`}
      tooltip="Pause, Run gate, Rename, Stop session, Delete…"
    />
  );
}

/** The menu a right-click on an agent's tab opens, at the pointer. */
export function TabContextMenu({ agent, nodeId, menu, at, onClose }: { agent: Agent; nodeId: string; menu: PopUpMenuHooks; at: { x: number; y: number }; onClose(): void }) {
  return <ContextMenu at={at} entries={usePopUpAgentEntries('pop-up-tab', agent, nodeId, menu)} label={`${agent.name}'s menu`} onClose={onClose} />;
}

/** An agent's menu in its pop-up, on its tab or a lone agent's header, wired to the board's actions and the pop-up's own. */
function usePopUpAgentEntries(place: 'pop-up-tab' | 'pop-up-header', agent: Agent, nodeId: string, { rename, openBeside, openBesideThis, closeSide, drops }: PopUpMenuHooks): ModelEntry[] {
  const input = { ...useAgentMenuContext(agent, nodeId, rename), agent, openBeside, openBesideThis, closeSide };
  const entries = agentMenuEntries({ place, input });
  return drops === undefined ? entries : withoutRows(entries, drops);
}

/** ⋯ of a ticket's pop-up: the ticket's rows (its board, Watches…, its pull request and checks, its chat's kind), then its chat's own, then Close ticket…. */
export function TicketMoreMenu({
  chat,
  helpers,
  nodeId,
  name,
  drops,
  end = [],
}: {
  chat: Agent;
  helpers: readonly Agent[];
  nodeId: string;
  name: string;
  /** As `PopUpMenuHooks`' `drops`. */
  drops?: readonly string[] | undefined;
  /** Rows after the rest, a popped-out window's own. */
  end?: MenuEntry[] | undefined;
}) {
  const own = agentMenuEntries({ place: 'ticket-pop-up', input: { ...useAgentMenuContext(chat, nodeId, () => {}), agent: chat } });
  const ticket = useTicketChatMenu(chat, helpers, [], own, name);
  const entries = [...(drops === undefined ? ticket.entries : withoutRows(ticket.entries, drops)), ...(end.length > 0 ? ['separator' as const, ...end] : [])];
  const { watches } = ticket;
  return (
    <>
      <MoreMenu entries={entries} size="sm" aria-label="More" tooltip="More: its pull request, Watches, Run gate, Close ticket…" />
      {watches}
    </>
  );
}
