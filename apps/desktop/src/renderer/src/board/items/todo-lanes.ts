// A to-do list's board: its lines in lanes (To do, then the lanes between, then Done), where a dropped card goes, and
// where the board's arrow keys move the cursor. A ticked line is in Done whatever its lane; a line with no lane, or one
// no lane has, is in To do. The lanes show the list's one order. Kept apart from React, so it is tested on its own.
import { TODO_LANES, type TodoLine } from '@agent-board/daemon/protocol';

export const TODO_LANE_ID = 'todo';
export const DONE_LANE_ID = 'done';

export interface BoardLane {
  id: string;
  name: string;
  lines: TodoLine[];
}

/** Every lane of the board in order, To do first and Done last. */
const BOARD_LANES: readonly { id: string; name: string }[] = [
  { id: TODO_LANE_ID, name: 'To do' },
  ...TODO_LANES,
  { id: DONE_LANE_ID, name: 'Done' },
];

/** The lane a line shows in. */
export function laneOf(line: TodoLine): string {
  if (line.done !== null) return DONE_LANE_ID;
  return TODO_LANES.some((lane) => lane.id === line.lane) ? line.lane! : TODO_LANE_ID;
}

/** The lane an open line is in past To do, for the list's chip: In progress; none in To do or for a ticked line. */
export function laneChip(line: TodoLine): string | undefined {
  const id = laneOf(line);
  return TODO_LANES.find((lane) => lane.id === id)?.name;
}

/** The lines in their lanes, in the list's order; every lane, empty ones too. */
export function boardLanes(lines: readonly TodoLine[]): BoardLane[] {
  return BOARD_LANES.map((lane) => ({ ...lane, lines: lines.filter((line) => laneOf(line) === lane.id) }));
}

/** What a drop changes: the tick, the lane (null for To do) and the place in the whole list, each only when it moves. */
export interface TodoPlace {
  done?: boolean;
  lane?: string | null;
  to?: number;
}

/** Where in a lane a card lands: just before a card, just after one, or (none) after the lane's last card. */
export type CardTarget = { before: string } | { after: string };

/**
 * Where line `id` goes dropped in lane `laneId`, just before or after a card or, without one, after the lane's last
 * card. In Done it is ticked and keeps its lane; out of Done it is unticked into the lane it is dropped in. Undefined
 * when the drop changes nothing.
 */
export function placeFor(lines: readonly TodoLine[], id: string, laneId: string, target?: CardTarget): TodoPlace | undefined {
  const from = lines.findIndex((line) => line.id === id);
  const line = lines[from];
  const beside = target === undefined ? undefined : 'before' in target ? target.before : target.after;
  if (line === undefined || beside === id) return undefined;
  const place: TodoPlace = {};
  const done = laneId === DONE_LANE_ID;
  if (done !== (line.done !== null)) place.done = done;
  if (!done) {
    const lane = laneId === TODO_LANE_ID ? undefined : laneId;
    if (line.lane !== lane) place.lane = lane ?? null;
  }
  const rest = lines.filter((each) => each.id !== id);
  const at = beside === undefined ? -1 : rest.findIndex((each) => each.id === beside);
  let to: number;
  if (at >= 0) to = target !== undefined && 'after' in target ? at + 1 : at;
  else {
    const last = rest.findLastIndex((each) => laneOf(each) === laneId);
    to = last >= 0 ? last + 1 : Math.min(from, rest.length);
  }
  if (to !== from) place.to = to;
  return Object.keys(place).length === 0 ? undefined : place;
}

/** Where ⌥← (-1) or ⌥→ (1) puts a card: the foot of the lane beside it; none past the board's ends. */
export function laneStep(lines: readonly TodoLine[], id: string, by: -1 | 1): TodoPlace | undefined {
  const line = lines.find((each) => each.id === id);
  if (line === undefined) return undefined;
  const next = BOARD_LANES[BOARD_LANES.findIndex((lane) => lane.id === laneOf(line)) + by];
  return next === undefined ? undefined : placeFor(lines, id, next.id);
}

/** Where ⌥↑ (-1) or ⌥↓ (1) puts a card: just past the card above or below it in its lane, as shown; none at its lane's ends. */
export function cardStep(lines: readonly TodoLine[], shown: readonly BoardLane[], id: string, by: -1 | 1): TodoPlace | undefined {
  const lane = shown.find((each) => each.lines.some((line) => line.id === id));
  if (lane === undefined) return undefined;
  const at = lane.lines.findIndex((line) => line.id === id);
  const beside = lane.lines[at + by];
  if (beside === undefined) return undefined;
  return placeFor(lines, id, lane.id, by === -1 ? { before: beside.id } : { after: beside.id });
}

/**
 * The card the board's cursor goes to on an arrow: ↑↓ in its lane, ←→ to the lane beside with cards, at the same height
 * or its last. The first card with no cursor; the same card at an edge.
 */
export function boardCursor(shown: readonly BoardLane[], id: string | undefined, key: 'up' | 'down' | 'left' | 'right'): string | undefined {
  const first = shown.find((lane) => lane.lines.length > 0)?.lines[0]?.id;
  const laneAt = shown.findIndex((lane) => lane.lines.some((line) => line.id === id));
  if (laneAt < 0) return first;
  const cards = shown[laneAt]!.lines;
  const at = cards.findIndex((line) => line.id === id);
  if (key === 'up' || key === 'down') return cards[Math.max(0, Math.min(cards.length - 1, at + (key === 'up' ? -1 : 1)))]!.id;
  const by = key === 'left' ? -1 : 1;
  for (let next = laneAt + by; next >= 0 && next < shown.length; next += by) {
    const other = shown[next]!.lines;
    if (other.length > 0) return other[Math.min(at, other.length - 1)]!.id;
  }
  return id;
}
