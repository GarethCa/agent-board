import type { Surface } from '@agent-board/daemon/window-layout';
import type { ClickOpens } from '../board/click-opens';
import type { SpotlightPlace } from './Spotlight';
import type { BoardSubject } from './spotlight-results';

/**
 * Where ⌘K was pressed in the board's window: the board, the session window shown over it, an expanded tile with the
 * focus, by its node id (`agent:<session id>` or `shell:<id>`, as a row's key) and its agent's session or shell's id,
 * or the pop-up, by its agent's session id.
 */
export type BoardContext = { kind: 'board' } | { kind: 'window'; id: string } | { kind: 'expanded'; nodeId: string; id: string } | { kind: 'popup'; id: string };

/**
 * ⌘K on the board: ↵ shows the tile picked and ⇧↵ (or ⌘↵) opens its view; a pull request, page or session opens beside
 * the agent selected as `opensBeside` says.
 */
export const boardPlace = (opensBeside: (surface: Surface) => boolean): SpotlightPlace<BoardContext> => ({ context: { kind: 'board' }, mode: 'show', shiftOpens: true, opensBeside });

/**
 * ⌘K in the pop-up: ↵ opens the agent picked in the pop-up, in its place, and picking its own agent only closes the
 * switcher. It opens nothing beside: a pull request or page opens as from the board.
 */
export const popUpPlace = (id: string): SpotlightPlace<BoardContext> => ({ context: { kind: 'popup', id }, mode: 'switch', current: `agent:${id}`, opensBeside: () => false });

/**
 * The agent a row picked in the pop-up pops up in its place, by its session id. Undefined for what the board opens
 * instead, the pop-up closed: a shell, a zone, an item, a pull request or page, and a row of the Windows group, whose
 * window comes back as it does from the board.
 */
export const popUpPick = (subject: BoardSubject, windowed: boolean): string | undefined =>
  !windowed && subject.kind === 'agent' ? subject.agent.sessionId : undefined;

/**
 * ⌘K in an expanded tile: ↵ shows the tile picked on the board, as on the board itself, and picking the tile's own
 * session only closes the switcher. With nothing to say what opens beside, every pull request, page or session does,
 * in the tile.
 */
export const expandedPlace = (nodeId: string, id: string): SpotlightPlace<BoardContext> => ({ context: { kind: 'expanded', nodeId, id }, mode: 'show', current: nodeId });

/**
 * The session a pull request, page or session picked opens in as a tab: the session window's, or the expanded tile's,
 * so it stays expanded (opened from the board, its agent's own window would open and take the tile off the board).
 * None on the board, nor in the pop-up, whose tabs it can't ask for.
 */
export const tabHostOf = (context: BoardContext): string | undefined => (context.kind === 'board' || context.kind === 'popup' ? undefined : context.id);

/** Where an agent picked in ⌘K lands: see `pickLanding`. */
export type AgentPickLands = 'board' | 'popup' | 'switch' | 'window';

/**
 * Where a pick in ⌘K lands, under the click setting, from where ⌘K was pressed, and whether it is taken as a row of the
 * Windows group (`windowed`), which brings its window back. An agent picked on the board or in an expanded tile lands
 * on the board (↵ shows its tile, ⌘↵ opens it as a double-click does); in the pop-up, in the pop-up, switched to it; in
 * the session window shown on the board, in that window, switched to it, under every setting (one out in an OS window of
 * its own is brought forward there instead). Under the pop-up setting a Windows group row of an agent is the agent's own
 * row: a pick off a session window never opens the agent's window.
 * Anything else picked is taken as its row says.
 */
export function pickLanding(
  setting: ClickOpens,
  context: BoardContext['kind'],
  pick: { agent: boolean; windowedRow: boolean },
): { lands?: AgentPickLands; windowed: boolean } {
  if (!pick.agent) return { windowed: pick.windowedRow };
  const lands = agentPickLands(setting, context, pick.windowedRow);
  return { lands, windowed: lands === 'window' };
}

function agentPickLands(setting: ClickOpens, context: BoardContext['kind'], windowedRow: boolean): AgentPickLands {
  if (windowedRow && setting !== 'popup') return 'window';
  if (context === 'popup') return 'popup';
  if (context === 'window') return 'switch';
  return 'board';
}

/**
 * The board a pick switches to first, or undefined to do it on the board shown: the board its row is on (`home`, by
 * `boardOfSubject`), when that is another board ⌘K can switch to. A pick taken as a Windows group row (`windowed`, by
 * `pickLanding`) never switches: it brings its window back over the board shown, as that window is open whichever
 * board is shown.
 */
export function boardToPickOn(home: string | undefined, shown: string | undefined, boards: readonly { id: string }[], windowed: boolean): string | undefined {
  if (home === undefined || home === shown || windowed) return undefined;
  return boards.some((board) => board.id === home) ? home : undefined;
}

/** How long a pick on another board waits, in ms, for that board to be shown and its tile drawn, before it gives up. */
export const SWITCH_WAIT_MS = 3000;

/** A pick on another board, done once that board is shown: switched from `from`, given up at `until` (ms). */
export interface PendingPick {
  boardId: string;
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
