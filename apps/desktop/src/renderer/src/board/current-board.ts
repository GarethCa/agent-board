import type { Agent, Board, Shell, Zone } from '@agent-board/daemon/protocol';
import type { Node, Viewport } from '@xyflow/react';
import { isItemNode, UNSAVED_BOARD } from './items/items';
import { isSessionTile, isZone } from './tiles';
import type { SessionWindows } from '../windows/session-windows';
import { boardOf, sessionBoard } from '../../../shared/session-board';

/** The `view_state` key of the board the app shows, and opens on next time (ADR 0030). */
export const LAST_BOARD_KEY = 'lastBoard';

/** The `view_state` key of a board's own camera: each board keeps where the view was on it (ADR 0030). */
export const cameraKey = (boardId: string): string => `camera:${boardId}`;

/**
 * The board the app shows: the one last opened, if it is still there, else the first in the user's order. Undefined
 * only before any board is listed.
 */
export function currentBoardOf(boards: readonly Board[], lastBoard: unknown): Board | undefined {
  const last = typeof lastBoard === 'string' ? boards.find((board) => board.id === lastBoard) : undefined;
  return last ?? [...boards].sort((a, b) => a.position - b.position)[0];
}

/**
 * The one rule for what a board shows, the canvas and the lists alike: a thing in a zone is on its zone's board
 * (`zoneBoard`), whatever its own board says; a loose one is on its own (`own`); one with neither shows on every board.
 */
export function showsOn(zoneBoard: string | undefined, own: string | null | undefined, boardId: string): boolean {
  return boardOf(zoneBoard, own, boardId) === boardId;
}

/**
 * The board to show before opening a session: its own (`sessionBoard`), when that is a listed board other than the one
 * `shown`. Undefined to open it where it is: on the board shown, on no board, on a board not listed yet, or before the
 * boards are listed.
 */
export function boardToSwitchTo(session: { zoneId: string | null; boardId?: string | null }, boards: readonly Pick<Board, 'id'>[], zones: readonly Pick<Zone, 'id' | 'boardId'>[], shown: string | undefined): string | undefined {
  if (shown === undefined) return undefined;
  const home = sessionBoard(session, zones, shown);
  return home !== shown && boards.some((board) => board.id === home) ? home : undefined;
}

/** What to do with an agent opened from another board as the boards change (`arrival`). */
export type Arrival<T> = { kind: 'wait' } | { kind: 'open'; agent: T } | { kind: 'forget' };

/**
 * An agent opened from another board (`sessionId`), as the board shown changes: `wait` while its board is still another
 * than the one shown, `open` it once it is on the board shown, and `forget` it when it has gone meanwhile.
 */
export function arrival<T extends { sessionId: string; zoneId: string | null; boardId?: string | null }>(
  sessionId: string,
  agents: readonly T[],
  boards: readonly Pick<Board, 'id'>[],
  zones: readonly Pick<Zone, 'id' | 'boardId'>[],
  shown: string | undefined,
): Arrival<T> {
  const agent = agents.find((known) => known.sessionId === sessionId);
  if (agent === undefined) return { kind: 'forget' };
  return boardToSwitchTo(agent, boards, zones, shown) === undefined ? { kind: 'open', agent } : { kind: 'wait' };
}

/**
 * The board a node is on by itself, or undefined for one that shows on whichever board is open: a session started
 * outside the app, an agent still starting, a placeholder, an object just made that the daemon hasn't saved to a board
 * yet (it is made on the board open, and its text takes the keys typed next). A node in a zone is on its zone's board,
 * whatever it says.
 */
function ownBoard(node: Node): string | undefined {
  if (isZone(node)) return node.data.zone.boardId;
  if (isItemNode(node)) return node.data.item.boardId === UNSAVED_BOARD ? undefined : node.data.item.boardId;
  if (isSessionTile(node)) return node.data.agent?.boardId ?? node.data.shell?.boardId;
  return undefined;
}

/**
 * The nodes the board `boardId` shows: its zones with everything in them, and its loose tiles and items. Nothing of
 * another board reaches React Flow, so the board, its minimap and what is drawn out of view all see one board.
 * `nodes` lists a parent before its children, as React Flow needs.
 */
export function onBoard<N extends Node>(nodes: readonly N[], boardId: string | undefined): N[] {
  if (boardId === undefined) return [...nodes];
  const kept = new Set<string>();
  return nodes.filter((node) => {
    const shows = node.parentId !== undefined ? kept.has(node.parentId) : showsOn(undefined, ownBoard(node), boardId);
    if (shows) kept.add(node.id);
    return shows;
  });
}

/** A saved viewport, if `value` is one. */
export function viewportFrom(value: unknown): Viewport | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { x, y, zoom } = value as Record<string, unknown>;
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  return finite(x) && finite(y) && finite(zoom) && zoom > 0 ? { x, y, zoom } : undefined;
}

/**
 * The zones and agents board `boardId` shows, as the board draws them: an agent in a zone is on its zone's board, and a
 * loose one on its own (`showsOn`, as the canvas). Every one before the boards are listed.
 */
export function listsOnBoard(lists: { agents: readonly Agent[]; zones: readonly Zone[] }, boardId: string | undefined): { agents: Agent[]; zones: Zone[] } {
  if (boardId === undefined) return { agents: [...lists.agents], zones: [...lists.zones] };
  const zones = lists.zones.filter((zone) => zone.boardId === boardId);
  const agents = lists.agents.filter((agent) => sessionBoard(agent, lists.zones, boardId) === boardId);
  return { agents, zones };
}

/**
 * The session window shown over the board that belongs to none of `sessionIds` (the shown board's agents and shells),
 * to minimise when the board changes: it is another board's. A tab window is no session's and stays.
 */
export function shownOffBoard(windows: SessionWindows, sessionIds: ReadonlySet<string>): string | undefined {
  const shown = windows.find((entry) => entry.placement === 'shown');
  return shown === undefined || shown.kind === 'tabs' || sessionIds.has(shown.id) ? undefined : shown.id;
}

/**
 * The ids of the sessions board `boardId` holds, by the board rule (`showsOn`), drawn as a tile or not: an agent inside
 * a huddle, or still starting, is its board's all the same. Agents by session id, shells by id, as their windows are.
 */
export function sessionsOnBoard(
  lists: { agents: readonly Agent[]; shells: readonly Shell[]; zones: readonly Zone[] },
  boardId: string,
): Set<string> {
  const shows = (session: { zoneId: string | null; boardId?: string | null }) => sessionBoard(session, lists.zones, boardId) === boardId;
  return new Set([...lists.agents.filter(shows).map((agent) => agent.sessionId), ...lists.shells.filter(shows).map((shell) => shell.id)]);
}

/**
 * Where a new agent with no zone on `board` starts: its default repo, or the folder in it; null with neither, and then
 * New agent asks for a repo or folder. The daemon starts the agent by the same rule (`boardDefaultPath`); this only
 * fills in and tags New agent's field.
 */
export function boardStartPath(board: Pick<Board, 'defaultRepo' | 'defaultFolder'> | undefined): string | null {
  if (board?.defaultRepo == null) return null;
  return board.defaultFolder === null ? board.defaultRepo : `${board.defaultRepo}/${board.defaultFolder}`;
}
