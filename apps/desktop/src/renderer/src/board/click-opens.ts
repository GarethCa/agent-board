// What a double-click on an agent's or shell tile opens: an agent's pop-up over the board, the default, its session
// window, that window always opened maximised, or the tile expanded in place. Kept in the daemon's view state. Pure, so
// the rules are unit-tested.

import type { WindowPath } from './expanded';
import type { HuddleView } from './huddle-view';

/**
 * What opening a tile (a double-click, Enter, ⌘K ⌘↵, a notification, an Open button) asks for it as: the way the
 * sessions list does, so a tile pinned expanded is brought forward rather than put in its window or the pop-up. Only its
 * header's Maximise opens that.
 */
export const OPEN_TILE_WINDOW_PATH: WindowPath = 'openAgent';

/** The click setting: the pop-up, the session window as it was left, the session window maximised, or the tile expanded in place. */
export type ClickOpens = 'popup' | 'window' | 'maximised' | 'expand';

const CLICK_OPENS: readonly ClickOpens[] = ['popup', 'window', 'maximised', 'expand'];

const isClickOpens = (value: unknown): value is ClickOpens => CLICK_OPENS.includes(value as ClickOpens);

/**
 * The setting before one is saved: the pop-up, unless the window's query names another. Only an unpackaged build's
 * main process puts one there, so the end-to-end specs written for the session window keep it.
 */
export function defaultClickOpens(search: string): ClickOpens {
  const named = new URLSearchParams(search).get('clickOpens');
  return isClickOpens(named) ? named : 'popup';
}

const WINDOW_DEFAULT = defaultClickOpens(typeof location === 'undefined' ? '' : location.search);

/** The click setting as saved (view state, read back untyped): the default unless another was saved. */
export function clickOpensFrom(saved: unknown, fallback: ClickOpens = WINDOW_DEFAULT): ClickOpens {
  return isClickOpens(saved) ? saved : fallback;
}

/**
 * What opening a tile (a double-click, or Enter on it) does, under the setting. The pop-up is an agent's: a shell tile
 * opens its window under it. A tile with no session window (an external session's) always expands.
 */
export function tileOpenAction(setting: ClickOpens, tile: { hasWindow: boolean; agent: boolean }): 'popup' | 'window' | 'expand' {
  if (setting === 'expand' || !tile.hasWindow) return 'expand';
  return setting === 'popup' && tile.agent ? 'popup' : 'window';
}

/**
 * Opens an agent's tile as the setting says: its pop-up, its session window, or expanded in place. Every way into an
 * agent goes through here, as a double-click does: a notification, the inbox, the sessions list, ⌘K ⌘↵, an Open
 * button. Says which it did.
 */
export function openAgentTile<A>(setting: ClickOpens, actions: { popUp(agent: A): unknown; openAgent(agent: A): void; expand(nodeId: string): void }, nodeId: string, agent: A): 'popup' | 'window' | 'expand' {
  const opens = tileOpenAction(setting, { hasWindow: true, agent: true });
  if (opens === 'popup') actions.popUp(agent);
  else if (opens === 'window') actions.openAgent(agent);
  else actions.expand(nodeId);
  return opens;
}

/**
 * A double-click on an agent's tile, whichever design draws it: a huddle shown as a board takes the user into that
 * board; any other opens as the setting says.
 */
export function doubleClickAgentTile<A extends { sessionId: string }>(
  setting: ClickOpens,
  actions: { popUp(agent: A): void; openAgent(agent: A): void; expand(nodeId: string): void; openHuddleBoard(chatSessionId: string): void },
  nodeId: string,
  agent: A,
  shown: { huddle: boolean; view: HuddleView },
): void {
  if (shown.huddle && shown.view === 'board') actions.openHuddleBoard(agent.sessionId);
  else openAgentTile(setting, actions, nodeId, agent);
}

/** What an agent tile's tooltip says a double-click does, under the setting. */
export function agentTileTip(setting: ClickOpens): string {
  return setting === 'popup' ? 'Double-click to open it over the board' : setting === 'expand' ? 'Double-click to expand it here' : 'Double-click to open its session window';
}

/**
 * What a double-click on a member of a huddle's board does: expands it where it stands under the expand setting; under
 * any other, opens its session window, as the board has no pop-up of its own for one member. Its Expand button and Enter
 * expand it whatever the setting.
 */
export function memberDoubleClick(setting: ClickOpens): 'expand' | 'window' {
  return setting === 'expand' ? 'expand' : 'window';
}

/** What a member tile's tooltip on a huddle's board says a double-click does, under the setting. */
export function memberTileTip(setting: ClickOpens): string {
  return agentTileTip(memberDoubleClick(setting));
}

/**
 * Where opening an agent from anywhere but its own tile goes: a notification, Needs you, the sessions list, ⌘K ⌘↵, a
 * card's or a tile's Open, a tab asked for. As a double-click on its tile goes, under the setting; but a helper shown on
 * its huddle's board has no tile on the main board to pop up or expand, and opens in its window there.
 */
export function agentOpenRoute(setting: ClickOpens, place: { onHuddleBoard: boolean }): 'huddle-window' | 'popup' | 'window' | 'expand' {
  return place.onHuddleBoard ? 'huddle-window' : tileOpenAction(setting, { hasWindow: true, agent: true });
}

/**
 * What a huddle's Answer does, for the agent `asker` of its huddle that asks, as a double-click on the
 * huddle does: under the pop-up setting, the huddle's pop-up opened on that agent's tab (on its chat, when the chat
 * asks); under the expand setting, the huddle (`huddleNodeId`) expanded in place; else the asker's session window.
 */
export function answerHuddle<A>(
  setting: ClickOpens,
  actions: { popUp(agent: A, path?: undefined, on?: string): void; openAgent(agent: A): void; expand(nodeId: string): void },
  huddleNodeId: string,
  chat: A & { sessionId: string },
  asker: A & { sessionId: string },
): void {
  if (setting === 'expand') return actions.expand(huddleNodeId);
  if (setting !== 'popup') return actions.openAgent(asker);
  if (asker.sessionId === chat.sessionId) actions.popUp(chat);
  else actions.popUp(chat, undefined, asker.sessionId);
}
