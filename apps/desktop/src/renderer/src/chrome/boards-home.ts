import { AGENT_TILE_SIZE, isClosed } from '@agent-board/daemon/board-layout';
import { needsYouNow, type Agent, type AgentState, type Board, type NeedsYouShows, type Shell, type Zone } from '@agent-board/daemon/protocol';
import { drawnIn, heldInCard } from '../board/tiles';
import { binding, isActive, pressed, type KeyPress, type PressOptions } from '../keys/registry';
import { boardDigit } from './boards-menu';
import { boardOf } from '../../../shared/session-board';

/** The states of a live agent that is doing something now: mid-turn, starting, handing off or on a command. */
const RUNNING_STATES: ReadonlySet<AgentState> = new Set<AgentState>(['running', 'thinking', 'starting', 'handing-off', 'on-command']);

/** Whether an agent counts as running on the Boards home: live, and doing something now. */
export function isRunning(agent: Pick<Agent, 'endedAt' | 'state'>): boolean {
  return agent.endedAt === null && RUNNING_STATES.has(agent.state);
}

/**
 * What a board's card counts: its zones, its agents running now, and its live ones: not ended, or resting (hibernated,
 * whose process has ended but whose session is kept), which is what a paused board's agents are.
 */
export interface BoardTally {
  zones: number;
  running: number;
  live: number;
}

/** Every board's agents, shells and zones, or one board's own. */
export interface BoardLists {
  agents: readonly Agent[];
  shells: readonly Shell[];
  zones: readonly Zone[];
}

/**
 * Each board's own agents, shells and zones, by id, in one pass by the board rule (`boardOf`): a session in a zone is on
 * its zone's board, a loose one on its own, and one on neither on every board, as it shows on each. Every board in
 * `boardIds` has an entry.
 */
export function listsByBoard(boardIds: readonly string[], lists: BoardLists): Map<string, BoardLists> {
  const slices = new Map(boardIds.map((id) => [id, { agents: [] as Agent[], shells: [] as Shell[], zones: [] as Zone[] }]));
  const zoneBoard = new Map(lists.zones.map((zone) => [zone.id, zone.boardId]));
  const boardsOf = (session: { zoneId: string | null; boardId?: string | null }) => {
    const id = boardOf(session.zoneId === null ? undefined : zoneBoard.get(session.zoneId), session.boardId, '');
    return id === '' ? [...slices.values()] : [slices.get(id)].filter((slice) => slice !== undefined);
  };
  for (const zone of lists.zones) slices.get(zone.boardId)?.zones.push(zone);
  for (const agent of lists.agents) for (const slice of boardsOf(agent)) slice.agents.push(agent);
  for (const shell of lists.shells) for (const slice of boardsOf(shell)) slice.shells.push(shell);
  return slices;
}

/**
 * `next`, keeping `previous`'s slice for each board whose agents, shells and zones are the same objects as before, so a
 * board nothing changed on keeps its slice, and its card's map is not drawn again.
 */
export function keepUnchanged(previous: ReadonlyMap<string, BoardLists>, next: Map<string, BoardLists>): Map<string, BoardLists> {
  const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((item, index) => item === b[index]);
  for (const [id, slice] of next) {
    const before = previous.get(id);
    if (before !== undefined && same(before.agents, slice.agents) && same(before.shells, slice.shells) && same(before.zones, slice.zones)) next.set(id, before);
  }
  return next;
}

/** A board's tally, from its own agents and zones (`listsByBoard`). */
export function boardTally(own: Pick<BoardLists, 'agents' | 'zones'>): BoardTally {
  const live = own.agents.filter((agent) => agent.endedAt === null || agent.state === 'hibernated');
  return { zones: own.zones.length, running: live.filter(isRunning).length, live: live.length };
}

/** The boards whose name has `query` in it, any case, in the order given; every board for a blank query. */
export function boardsMatching(boards: readonly Board[], query: string): Board[] {
  const wanted = query.trim().toLowerCase();
  return wanted === '' ? [...boards] : boards.filter((board) => board.name.toLowerCase().includes(wanted));
}

/**
 * The line beside the Boards home's title: how many need you, on how many boards, counting unmuted boards only (a muted
 * board's count is grey and stays out of it); undefined when none does.
 */
export function needsYouLine(boards: readonly Board[], counts: ReadonlyMap<string, number>): string | undefined {
  const asking = boards.filter((board) => !board.muted && (counts.get(board.id) ?? 0) > 0);
  const total = asking.reduce((sum, board) => sum + (counts.get(board.id) ?? 0), 0);
  if (total === 0) return undefined;
  return asking.length === 1 ? `${total} need${total === 1 ? 's' : ''} you` : `${total} need you on ${asking.length} boards`;
}

/** A box in a preview, in board coordinates. */
export interface PreviewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A board drawn small, from its stored places: its zones' outlines and its tiles' boxes, the ones waiting on you marked. */
export interface BoardPreview {
  /** What the drawing spans, with a margin: an SVG's viewBox. Undefined for a board with nothing on it. */
  frame: PreviewRect | undefined;
  zones: (PreviewRect & { id: string; color: string })[];
  tiles: (PreviewRect & { id: string; waiting: boolean })[];
}

/** The most tiles a preview draws, so a crowded board keeps its card cheap. */
export const PREVIEW_MAX_TILES = 300;

/** The margin round a preview's drawing, as a share of its larger side. */
const PREVIEW_MARGIN = 0.06;

/**
 * The least a preview spans, in board px, about the map's shape: a sparse board is drawn at the same small scale as a
 * busy one, its tiles centred, never one tile filling the map.
 */
export const PREVIEW_MIN_SPAN = { width: 1600, height: 560 };

/**
 * A board drawn small from its own agents, shells and zones (`listsByBoard`), from their stored places, never by mounting
 * the board: each zone's outline in its colour, each agent's and shell's tile (a tile in a zone is placed inside it), and
 * the tiles waiting on you marked, a helper's wait on its huddle's tile. A tile with no place yet, held in its huddle's
 * card, or a closed agent's (a chip on the board) draws nothing. With `marks` false, as for a paused board whose count
 * is 0, no tile is marked.
 */
export function boardPreview(own: BoardLists, shows: NeedsYouShows, { marks = true }: { marks?: boolean } = {}): BoardPreview {
  const zoneById = new Map(own.zones.map((zone) => [zone.id, zone]));
  const place = (session: { zoneId: string | null; position: { x: number; y: number } | null }): PreviewRect | undefined => {
    if (session.position === null) return undefined;
    const zone = session.zoneId === null ? undefined : zoneById.get(session.zoneId);
    return { x: (zone?.x ?? 0) + session.position.x, y: (zone?.y ?? 0) + session.position.y, ...AGENT_TILE_SIZE };
  };

  const waiting = new Set(marks ? own.agents.filter((agent) => needsYouNow(agent, shows)).map((agent) => drawnIn(own.agents, agent.sessionId)) : []);
  const tiles: BoardPreview['tiles'] = [];
  for (const agent of own.agents) {
    if (isClosed(agent) || heldInCard(agent, own.agents)) continue;
    const rect = place(agent);
    if (rect !== undefined) tiles.push({ id: agent.sessionId, waiting: waiting.has(agent.sessionId), ...rect });
  }
  for (const shell of own.shells) {
    if (shell.owner !== null) continue;
    const rect = place(shell);
    if (rect !== undefined) tiles.push({ id: shell.id, waiting: false, ...rect });
  }
  // Past the cap, the waiting tiles are kept first: they are what the card is for.
  const drawn = tiles.length <= PREVIEW_MAX_TILES ? tiles : [...tiles.filter((tile) => tile.waiting), ...tiles.filter((tile) => !tile.waiting)].slice(0, PREVIEW_MAX_TILES);
  const zoneRects = own.zones.map((zone) => ({ id: zone.id, color: zone.color, x: zone.x, y: zone.y, width: zone.width, height: zone.height }));
  return { frame: frameOf([...zoneRects, ...drawn]), zones: zoneRects, tiles: drawn };
}

/** The box round every rect, with a margin, grown about its centre to at least `PREVIEW_MIN_SPAN`; undefined for none. */
function frameOf(rects: readonly PreviewRect[]): PreviewRect | undefined {
  if (rects.length === 0) return undefined;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  const margin = Math.max(right - left, bottom - top) * PREVIEW_MARGIN;
  const width = Math.max(right - left + 2 * margin, PREVIEW_MIN_SPAN.width);
  const height = Math.max(bottom - top + 2 * margin, PREVIEW_MIN_SPAN.height);
  return { x: (left + right - width) / 2, y: (top + bottom - height) / 2, width, height };
}

/** Where the focus is in the Boards home, for its keys: its search, with the text in it; a card's rename field; elsewhere. */
export type HomeFocus = { in: 'search'; text: string } | { in: 'rename' } | { in: 'elsewhere' };

/** What a key does in the Boards home. */
export type HomeKey = { do: 'close' } | { do: 'show'; board: Board } | { do: 'clear' } | { do: 'stay' };

/**
 * What `press` does in the Boards home, with the focus at `focus` and `shown` the cards the search leaves; undefined for
 * a key the home leaves alone (text in a field, a click's key on a card).
 * - Esc clears a search with text in it, stays for a rename (the field cancels it), and otherwise closes the home.
 * - Enter in the search shows the first card's board.
 * - The home's own key (⌘⇧B) closes it, and ⌘1–9 show a board, from the search too; never from a rename, whose keys are text.
 */
export function homeKey(press: KeyPress, focus: HomeFocus, boards: readonly Board[], shown: readonly Board[], options: PressOptions = {}): HomeKey | undefined {
  if (press.key === 'Escape') return focus.in === 'rename' ? { do: 'stay' } : focus.in === 'search' && focus.text !== '' ? { do: 'clear' } : { do: 'close' };
  if (focus.in === 'rename') return undefined;
  if (pressed('move.allBoards', press, options)) return { do: 'close' };
  const picked = isActive(binding('move.board'), options.extended, options.simplified) ? boardDigit(boards, press, options.isMac) : undefined;
  if (picked !== undefined) return { do: 'show', board: picked };
  if (press.key === 'Enter' && focus.in === 'search' && shown[0] !== undefined) return { do: 'show', board: shown[0] };
  return undefined;
}
