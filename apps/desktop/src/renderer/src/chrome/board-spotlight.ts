import type { Agent, Shell } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import type { WindowTarget } from '../../../preload/api';
import { keptUndrawn } from '../session/dropped-layout';
import { ownerOf } from '../board/switcher-host';
import { surfaceOfSubject, type PickAsks, type SpotlightPlace } from './Spotlight';
import type { BoardSubject } from './spotlight-results';

/**
 * Where ⌘K was pressed in the board's window: the board, the session window shown over it, an expanded tile with the
 * focus, by its node id (`agent:<session id>` or `shell:<id>`, as a row's key; `member:<session id>` on a huddle's board) and its agent's session or shell's id,
 * or the pop-up, by its agent's session id.
 */
export type BoardContext = { kind: 'board' } | { kind: 'window'; id: string } | { kind: 'expanded'; nodeId: string; id: string } | { kind: 'popup'; id: string };

/**
 * ⌘K on the board: ↵ shows the tile picked and opens nothing, and ⇧↵ (or ⌘↵) opens its view, as a double-click on it
 * does. ↵ stays where you are and ⇧↵ goes to the other side, as in a view, where they are the other way round. A pull
 * request or page opens beside the agent selected, with ⌘↵, as `opensBeside` says.
 */
export const boardPlace = (opensBeside: (surface: Surface) => boolean): SpotlightPlace<BoardContext> => ({ context: { kind: 'board' }, mode: 'show', opensBeside });

/**
 * ⌘K in the pop-up: ↵ opens the agent picked in the pop-up, in its place, and picking its own agent only closes the
 * switcher. It opens nothing beside: a pull request or page opens as from the board.
 */
export const popUpPlace = (id: string): SpotlightPlace<BoardContext> => ({ context: { kind: 'popup', id }, mode: 'switch', current: `agent:${id}`, opensBeside: () => false });

/**
 * The agent a row picked in the pop-up pops up in its place, by its session id. Undefined for what the board opens
 * instead, the pop-up closed: a shell, a zone, an item, a pull request or page.
 */
export const popUpPick = (subject: BoardSubject): string | undefined => (subject.kind === 'agent' ? subject.agent.sessionId : undefined);

/**
 * ⌘K in an expanded tile, which can't switch to another session: ↵ opens the view of the one picked, as a double-click
 * on its tile does, ⇧↵ shows its tile, and picking the tile's own session with ↵ only closes the switcher. A pull
 * request, page or shell opens beside, in the tile, and so does an agent in a shell's; an agent's tile (`agents`) draws
 * no other agent.
 */
export const expandedPlace = (nodeId: string, id: string, agents: boolean): SpotlightPlace<BoardContext> => ({
  context: { kind: 'expanded', nodeId, id },
  mode: 'open',
  current: nodeId,
  opensBeside: (surface) => !(agents && keptUndrawn(surface, { ownAgentOnly: true, popped: [] })),
});

/**
 * What ⌘↵ opens beside in a session window: everything, but in an agent's not an agent that is out in a window of its
 * own (`popped`), whose window comes forward as ↵ brings it.
 */
export const windowOpensBeside =
  (agents: boolean, popped: readonly string[]) =>
  (surface: Surface): boolean =>
    !(agents && keptUndrawn(surface, { ownAgentOnly: false, popped }));

/**
 * The session a pull request, page or session picked opens in as a tab: the session window's, or the expanded tile's,
 * so it stays expanded (opened from the board, its agent's own window would open and take the tile off the board).
 * None on the board, nor in the pop-up, whose tabs it can't ask for.
 */
export const tabHostOf = (context: BoardContext): string | undefined => (context.kind === 'board' || context.kind === 'popup' ? undefined : context.id);

/**
 * The board a pick switches to first, or undefined to do it on the board shown: the board its row is on (`home`, by
 * `boardOfSubject`), when that is another board ⌘K can switch to.
 */
export function boardToPickOn(home: string | undefined, shown: string | undefined, boards: readonly { id: string }[]): string | undefined {
  if (home === undefined || home === shown) return undefined;
  return boards.some((board) => board.id === home) ? home : undefined;
}

/**
 * The agent or shell whose tile the board goes to for a pick, whatever its keys open: the session picked, or the agent
 * whose pull request or document it is. Undefined for a zone, an item, a web page, and a pull request of no agent here.
 */
export function tileSubjectOf(subject: BoardSubject, agents: readonly Agent[]): SessionSubject | undefined {
  if (subject.kind === 'agent' || subject.kind === 'shell') return subject;
  if (subject.kind === 'document') return { kind: 'agent', agent: subject.agent };
  const surface = surfaceOfSubject(subject);
  const agent = surface && ownerOf(surface, agents);
  return agent && { kind: 'agent', agent };
}

/** A row's subject that has a tile: an agent or a shell. */
export type SessionSubject = Extract<BoardSubject, { kind: 'agent' | 'shell' }>;

/** The agent or shell a window shows, as a row about it: undefined once it has gone, and for a window of tabs. */
export function sessionSubject({ kind, id }: WindowTarget, agents: readonly Agent[], shells: readonly Shell[]): SessionSubject | undefined {
  const agent = kind === 'session' ? agents.find((known) => known.sessionId === id) : undefined;
  if (agent !== undefined) return { kind: 'agent', agent };
  const shell = kind === 'shell' ? shells.find((known) => known.id === id) : undefined;
  return shell && { kind: 'shell', shell };
}

/** How long a pick on another board waits, in ms, for that board to be shown and its tile drawn, before it gives up. */
export const SWITCH_WAIT_MS = 3000;

/** A pick on another board, done once that board is shown: switched from `from`, given up at `until` (ms). */
export interface PendingPick {
  boardId: string | undefined;
  from: string | undefined;
  until: number;
}

/**
 * What a pending pick does now, the board shown being `shown`, at `now` (ms): `try` it there, `wait` for the switch, or
 * `drop` it, as another board was shown instead (⌘1 to a third) or time ran out (the switch failed, or the tile never drew).
 */
export function pendingPickStep(pending: PendingPick, shown: string | undefined, now: number): 'try' | 'wait' | 'drop' {
  if (now >= pending.until) return 'drop';
  if (shown === pending.boardId) return 'try';
  return shown === pending.from ? 'wait' : 'drop';
}

/** What a pick asks for, or only that the board goes to its tile (`follow`), its view being open already or in another window. */
export type BoardAsks = PickAsks | 'follow';

/**
 * Whether a pick waiting on its board is done now. It waits for the board to be at its tile (`atTile`), but a view opens
 * without it once time is up (`late`): a tile that never drew takes no view away.
 */
export const opensOnArrival = (asks: BoardAsks, atTile: boolean, late: boolean): boolean => atTile || (late && (asks === 'view' || asks === 'beside'));
