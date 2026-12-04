import { needsYouNow, type Agent, type Board, type NeedsYouShows, type Zone } from '@agent-board/daemon/protocol';
import { needsYouEntries, type NeedsYouEntry } from './needs-you';
import { sessionBoard } from './session-board';

/**
 * Who needs the user, board by board: the one set of rules the Needs-you pill, its "+N elsewhere", the inbox's Other
 * boards, the board menu's counts, the dock badge and the notifications all count by.
 *
 * - An agent that needs the user (`needsYouNow`) is on the board `sessionBoard` says, as the board draws it: its zone's
 *   when it is in a zone, else its own. One on no board shows on whichever board is open, so it counts on the board shown.
 * - The board shown counts everything waiting on it, muted or paused: its own inbox lists them all while you're on it.
 * - Another board counts only while it runs: a paused board's agents are resting, so it never counts.
 * - A muted board keeps its own count, shown grey, but adds nothing to "+N elsewhere" or the dock, and raises no
 *   notification.
 */

/** A board's agents that need the user now, oldest first, each with why. */
export interface BoardNeeds {
  board: Board;
  waiting: NeedsYouEntry[];
}

/** What the Needs-you chrome shows across the boards. */
export interface NeedsYouAcrossBoards {
  /** The agents on the board shown, waiting or not, which its inbox lists: every one before the boards are listed. */
  agents: Agent[];
  /** How many need you on the board shown: the pill's count, and the length of its inbox's list. */
  here: number;
  /** The other boards anyone waits on, unmuted ones first and muted ones last, each part in the user's order. */
  elsewhere: BoardNeeds[];
  /** How many need you on the other boards that aren't muted: the pill's "+N elsewhere". */
  elsewhereCount: number;
  /** Each board's count, by id, as the board menu shows it: 0 for a paused one, other than the board shown. */
  byBoard: Map<string, number>;
}

/** The zones' boards, by zone id: an agent in a zone is on its zone's board. */
type ZoneBoards = readonly Pick<Zone, 'id' | 'boardId'>[];

/** Whether a board, known or not, still counts away from the screen: not paused. */
const runs = (board: Board | undefined): boolean => board?.pausedAt == null;

/** The agents that need the user now, oldest first, grouped by the board they are on (`''` for none). */
function waitingByBoard(agents: readonly Agent[], shows: NeedsYouShows, zones: ZoneBoards): Map<string, NeedsYouEntry[]> {
  const grouped = new Map<string, NeedsYouEntry[]>();
  for (const entry of needsYouEntries(agents, shows)) {
    if (!needsYouNow(entry.agent, shows)) continue;
    const key = sessionBoard(entry.agent, zones, '');
    grouped.set(key, [...(grouped.get(key) ?? []), entry]);
  }
  return grouped;
}

/**
 * Who needs you across `boards`, with `currentId` the board shown. Before the boards are listed (`currentId`
 * undefined) every waiting agent is the board shown's, as the board shows them all then.
 */
export function needsYouAcrossBoards(
  boards: readonly Board[],
  agents: readonly Agent[],
  shows: NeedsYouShows,
  currentId: string | undefined,
  zones: ZoneBoards = [],
): NeedsYouAcrossBoards {
  const grouped = waitingByBoard(agents, shows, zones);
  const ordered = [...boards].sort((a, b) => a.position - b.position);
  // One test for the board shown's agents and its count, so the inbox's rows and the pill never disagree.
  const onShown = (agent: Agent) => currentId === undefined || sessionBoard(agent, zones, currentId) === currentId;
  const here = [...grouped.values()].flat().filter((entry) => onShown(entry.agent)).length;
  const others = ordered
    .filter((board) => board.id !== currentId && currentId !== undefined && runs(board))
    .map((board) => ({ board, waiting: grouped.get(board.id) ?? [] }))
    .filter((needs) => needs.waiting.length > 0);
  const elsewhere = [...others.filter((needs) => !needs.board.muted), ...others.filter((needs) => needs.board.muted)];
  const byBoard = new Map(
    ordered.map((board) => [board.id, board.id === currentId ? here : runs(board) ? (grouped.get(board.id)?.length ?? 0) : 0]),
  );
  const elsewhereCount = elsewhere.reduce((sum, needs) => sum + (needs.board.muted ? 0 : needs.waiting.length), 0);
  return { agents: agents.filter(onShown), here, elsewhere, elsewhereCount, byBoard };
}

/**
 * Whether an agent's board may reach the user outside the app (a notification, a sound, the dock): not while it is
 * muted, nor while it is paused, as a paused board never counts. A board not listed yet, or none, may.
 */
export function boardAlerts(boards: readonly Board[], boardId: string | null | undefined): boolean {
  const board = boards.find((each) => each.id === boardId);
  return board?.muted !== true && runs(board);
}

/**
 * How many agents need the user on every board that isn't muted or paused: the dock badge and the menu-bar dot. An
 * agent on no board, or on one not listed yet, counts: nothing mutes it.
 */
export function alertingCount(boards: readonly Board[], agents: readonly Agent[], shows: NeedsYouShows): number {
  // The main process knows no zones, so it reads `agent.boardId` alone: the daemon keeps it its zone's board
  // (`boardFor`), so it gives the board `sessionBoard` would.
  const byId = new Map(boards.map((board) => [board.id, board]));
  return agents.filter((agent) => {
    const board = byId.get(agent.boardId ?? '');
    return board?.muted !== true && runs(board) && needsYouNow(agent, shows);
  }).length;
}

/**
 * The name a notification about an agent on `boardId` leads with: its board's, when the user has more than one board
 * and it isn't the board shown (`shownId`, the daemon's `boards.summary` `open`; the first in order while it isn't
 * known). Undefined otherwise, and for a board not listed.
 */
export function notificationBoardName(boards: readonly Board[], boardId: string | null | undefined, shownId: string | undefined): string | undefined {
  const shown = boards.find((board) => board.id === shownId) ?? [...boards].sort((a, b) => a.position - b.position)[0];
  if (boards.length < 2 || boardId === shown?.id) return undefined;
  return boards.find((board) => board.id === boardId)?.name;
}
