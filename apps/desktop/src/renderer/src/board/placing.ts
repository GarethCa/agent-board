// The Agent and Shell tools' tile before it is put down: what it says a click does where it is, and how the
// keyboard moves it. Pure, so the rules are unit-tested.
import type { Zone } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE, clearOf, NORMAL_GRID } from '@agent-board/daemon/board-layout';
import { centreOf, type Point, type Rect } from '../geometry';
import { agentStartIn, DROP_GRID } from './place-session';

/** The tools that carry a tile. */
export type PlacedTool = 'agent' | 'shell';

/** What putting the tile down where it is does: starts at once, opens the New agent card, or nothing, and why. */
export type Landing = { zone: { id: string; name: string } | null } & ({ does: 'start' } | { does: 'ask' } | { does: 'refuse'; reason: string });

/** How the tile is put down: by a click on the board, by letting go of a drag off the toolbar, or with ↵. */
export type PutDownBy = 'click' | 'drag' | 'keys';

/** What putting an agent or a shell down in `zone` (undefined on bare board) does. A shell starts anywhere. */
export function landingIn(tool: PlacedTool, zone: (Pick<Zone, 'id' | 'name'> & Parameters<typeof agentStartIn>[0]) | undefined): Landing {
  const at = { zone: zone === undefined ? null : { id: zone.id, name: zone.name } };
  if (tool === 'shell') return { ...at, does: 'start' };
  const start = agentStartIn(zone);
  if (start.kind === 'refuse') return { ...at, does: 'refuse', reason: start.reason };
  return { ...at, does: start.kind === 'start' ? 'start' : 'ask' };
}

const PUT_DOWN: Record<PutDownBy, string> = { click: 'Click', drag: 'Let go', keys: '↵' };

/** The tile's second line. No `landing` is a drag still over the toolbar or off the board, where letting go drops it. */
export function landingWords(landing: Landing | undefined, by: PutDownBy): string {
  if (landing === undefined) return `${PUT_DOWN[by]} to cancel`;
  if (landing.does === 'refuse') return landing.reason;
  return `${PUT_DOWN[by]} to ${landing.does === 'start' ? 'start it' : 'set it up'} here`;
}

/** What is read out as the keyboard moves the tile: the zone it is in, and what ↵ does there. */
export const spokenLanding = (landing: Landing): string =>
  `${landing.zone === null ? 'On the board' : `In ${landing.zone.name}`}. ${landingWords(landing, 'keys').replace('↵', 'Enter')}`;

/** What is read out as a tile moved by keyboard is put back. */
export const PLACING_CANCELLED = 'Cancelled. Nothing was added.';

const onGrid = (value: number) => Math.round(value / DROP_GRID) * DROP_GRID;

/** The tile centred at `at`. */
export const tileAt = (at: Point): Rect => ({ x: at.x - AGENT_TILE_SIZE.width / 2, y: at.y - AGENT_TILE_SIZE.height / 2, ...AGENT_TILE_SIZE });

/** `at` moved so the tile's corner is on the grid it is put down on: where it is seen is then where it lands. */
export function snapped(at: Point): Point {
  const { x, y } = tileAt(at);
  return centreOf({ x: onGrid(x), y: onGrid(y), ...AGENT_TILE_SIZE });
}

/** A place in `zone` for the tile, clear of `taken` and in `view` if one is given: its centre, or undefined with none. */
function freeSpot(zone: Rect, taken: readonly Rect[], view?: Rect): Point | undefined {
  const up = (value: number) => Math.ceil(value / DROP_GRID) * DROP_GRID;
  const { origin } = NORMAL_GRID;
  const left = up(Math.max(zone.x + origin.x, view?.x ?? -Infinity));
  const top = up(Math.max(zone.y + origin.y, view?.y ?? -Infinity));
  const right = Math.min(zone.x + zone.width, view === undefined ? Infinity : view.x + view.width) - AGENT_TILE_SIZE.width;
  const bottom = Math.min(zone.y + zone.height, view === undefined ? Infinity : view.y + view.height) - AGENT_TILE_SIZE.height;
  for (let y = top; y <= bottom; y += DROP_GRID) {
    for (let x = left; x <= right; x += DROP_GRID) {
      const tile = { x, y, ...AGENT_TILE_SIZE };
      if (clearOf(tile, taken)) return centreOf(tile);
    }
  }
  return undefined;
}

type PlacedZone = Rect & { id: string };

/** Top to bottom, then left to right, as ⇧ and an arrow go through the zones. */
const inReadingOrder = (zones: readonly PlacedZone[]) => [...zones].sort((a, b) => a.y - b.y || a.x - b.x);

/**
 * Where the tile starts when it is taken up by keyboard: a free place in a zone in view, the zone `current` first; in
 * the middle of the view when no zone there has room. Never in one that `refuses` it, as while it clones.
 */
export function startSpot(view: Rect, zones: readonly PlacedZone[], taken: readonly Rect[], current?: string, refuses: (zoneId: string) => boolean = () => false): Point {
  const ordered = inReadingOrder(zones.filter((zone) => !refuses(zone.id))).sort((a, b) => Number(b.id === current) - Number(a.id === current));
  for (const zone of ordered) {
    const spot = freeSpot(zone, taken, view);
    if (spot !== undefined) return spot;
  }
  return snapped(centreOf(view));
}

/** The arrow keys, as steps. */
const ARROWS: Readonly<Record<string, Point>> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

/** Whether `key` moves the tile. */
export const movesTile = (key: string): boolean => Object.hasOwn(ARROWS, key);

/** The tile at `at` moved one step of the grid by the arrow `key`. */
export function stepped(at: Point, key: string): Point {
  const by = ARROWS[key]!;
  const from = snapped(at);
  return { x: from.x + by.x * DROP_GRID, y: from.y + by.y * DROP_GRID };
}

/**
 * Where ⇧ and the arrow `key` take the tile from the zone `from` (null on bare board): to a free place in the next zone
 * (→ or ↓) or the one before (← or ↑), round from the last to the first; to its middle when it is full. Undefined with
 * no other zone to go to.
 */
export function inNextZone(zones: readonly PlacedZone[], taken: readonly Rect[], from: string | null, key: string): Point | undefined {
  const ordered = inReadingOrder(zones);
  const forward = key === 'ArrowRight' || key === 'ArrowDown';
  const at = ordered.findIndex((zone) => zone.id === from);
  const next = at === -1 ? (forward ? 0 : ordered.length - 1) : (at + (forward ? 1 : -1) + ordered.length) % ordered.length;
  const zone = ordered[next];
  if (zone === undefined || zone.id === from) return undefined;
  return freeSpot(zone, taken) ?? snapped(centreOf(zone));
}

/** How far the view must move, in board px, to show all of `rect`, or as much of its start as fits: nothing if it does. */
export function shiftToShow(rect: Rect, view: Rect): Point {
  const along = (start: number, size: number, from: number, room: number) => {
    if (start < from || size > room) return start - from;
    return Math.max(0, start + size - (from + room));
  };
  return { x: along(rect.x, rect.width, view.x, view.width), y: along(rect.y, rect.height, view.y, view.height) };
}
