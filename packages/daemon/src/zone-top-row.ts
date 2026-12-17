// A zone's top row: its clocks, queues and to-do lists in one row along its top edge, inside its padding, wrapping to
// more lines when the zone is too narrow, with every tile of the zone below it. Pure, so every case is unit-tested; the
// daemon places a new one with it, and Tidy and the layout modes lay the row out first.
import { inFreeArea, overlaps, PERCH_ROOM, rotatedBounds, sizedFootprint, SPACING_GAPS, tileGap, zoneGrid, type Point, type Rect, type Size, type ZoneGrid } from './board-layout.ts';
import { arrangeItemKind, placementsOf, type ArrangePlacements, type ArrangeSpacing, type BoardItem, type BoardItemKind, type Zone, type ZoneLayout } from './protocol.ts';

/** The kinds of board item that go in a zone's top row. */
export const TOP_ROW_KINDS: readonly BoardItemKind[] = ['clock', 'queue', 'todo'];

/** The gap between two items in the row, and between its lines: the zone's gap between tiles (`tileGap`). */
export const topRowGap = tileGap;

/**
 * The widest an arrange grows a zone to hold its top row on one line: about three queues or four clocks. A longer row
 * wraps at this width, so a zone of many items stays readable at one zoom with its agents under it. One width for every
 * spacing: Roomy's wider padding and gap still leave room for three queues.
 */
export const TOP_ROW_MOST_WIDTH = 1300;

/**
 * What of a zone says what its top row holds: its placements, its free area, and the tiles placed by hand under its rule.
 * `lanes` and `free` are undefined from a daemon from before zones had lanes areas of their own.
 */
export type RowZone = Pick<Zone, 'id' | 'placements' | 'handPlaced'> & { lanes?: ZoneLayout | null; free?: readonly string[] };

/** Which of a zone's items go in its row: for a Tidy (`tidy`), the ones dragged out of it too; by `placements`, the zone's without. */
export interface RowOptions {
  tidy?: boolean;
  placements?: ArrangePlacements;
  /** Items (`item:<id>`) that go in the row whatever their kind's placement: a crew's own clocks. */
  always?: ReadonlySet<string>;
}

/**
 * Whether `item` belongs in `zone`'s top row: a clock, queue or to-do list in it, of a kind its placements put on top,
 * that the user hasn't dragged out of the row (`placedByHand`) or turned, nor put in its free area or by hand under its
 * rule. One dragged out stays where it was put until the zone is tidied.
 */
export function inTopRow(zone: RowZone, item: Pick<BoardItem, 'id' | 'kind' | 'zoneId' | 'rotation' | 'data'>, { tidy = false, placements, always }: RowOptions = {}): boolean {
  const key = `item:${item.id}`;
  if (item.zoneId !== zone.id || !TOP_ROW_KINDS.includes(item.kind) || item.rotation !== 0 || (!tidy && item.data.placedByHand === true)) return false;
  if (inFreeArea(zone, key) || zone.handPlaced.includes(key)) return false;
  return always?.has(key) === true || (placements ?? placementsOf(zone.placements))[arrangeItemKind(item.kind)!] === 'top';
}

/**
 * The order a zone's row items go in: the order they were made. Times are to the millisecond, so two made one after the
 * other can share one: those go by z, which each new item gets one higher, and never by their ids first, which are random.
 */
const byMade = (a: Pick<BoardItem, 'createdAt' | 'z' | 'id'>, b: Pick<BoardItem, 'createdAt' | 'z' | 'id'>): number =>
  a.createdAt === b.createdAt ? a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.createdAt < b.createdAt ? -1 : 1;

/** The items of `items` in `zone`'s top row (`inTopRow`), in the order they go in it. */
export function rowItemsOf<T extends Pick<BoardItem, 'id' | 'kind' | 'zoneId' | 'rotation' | 'data' | 'createdAt' | 'z'>>(zone: RowZone, items: readonly T[], options: RowOptions = {}): T[] {
  return items.filter((item) => inTopRow(zone, item, options)).toSorted(byMade);
}

/** A zone's top row, relative to the zone: where each item goes, and where its last line ends (null with none). */
export interface TopRow {
  positions: Map<string, Point>;
  bottom: number | null;
}

/**
 * `items`, in the order given, in a row from the zone's top-left inside its padding, `topRowGap` apart: one that would
 * pass the zone's right padding starts a new line under the tallest item of the line before. An item wider than the
 * zone takes a line of its own. `obstacles` (what stays where it is, as a sticky the user put there) are stepped past
 * sideways, `topRowGap` clear: an item in one's way goes on after it. A new line still starts under the items of the
 * line before, so an obstacle hanging lower never pushes the row down; only a line with no room for anything drops
 * below what blocks it.
 */
export function topRow(items: readonly (Size & { id: string })[], zoneWidth: number, spacing: ArrangeSpacing, obstacles: readonly Rect[] = []): TopRow {
  const { padding } = SPACING_GAPS[spacing];
  const gap = topRowGap(spacing);
  const around = obstacles.map((rect) => ({ x: rect.x - gap, y: rect.y - gap, width: rect.width + 2 * gap, height: rect.height + 2 * gap }));
  const positions = new Map<string, Point>();
  let x = padding;
  let y = padding;
  let lineHeight = 0;
  let placedOnLine = false;
  // Where a line with nothing on it may start again: under the lowest obstacle it stepped past.
  let underBlocked = 0;
  for (const item of items) {
    for (;;) {
      if (x > padding && x + item.width > zoneWidth - padding) {
        y = placedOnLine ? y + lineHeight + gap : underBlocked;
        x = padding;
        lineHeight = 0;
        placedOnLine = false;
        underBlocked = 0;
      }
      const inWay = around.find((rect) => overlaps({ x, y, ...size(item) }, rect));
      if (inWay === undefined) break;
      x = inWay.x + inWay.width;
      underBlocked = Math.max(underBlocked, inWay.y + inWay.height);
    }
    positions.set(item.id, { x, y });
    x += item.width + gap;
    lineHeight = Math.max(lineHeight, item.height);
    placedOnLine = true;
  }
  return { positions, bottom: items.length === 0 ? null : y + lineHeight };
}

const size = ({ width, height }: Size): Size => ({ width, height });

/** How wide a zone of `spacing` must be to hold `items` in its top row on one line, stepping past `obstacles` (`topRow`). */
export function oneLineWidth(items: readonly Size[], spacing: ArrangeSpacing, obstacles: readonly Rect[] = []): number {
  const { padding } = SPACING_GAPS[spacing];
  const sized = items.map((item, index) => ({ id: String(index), ...size(item) }));
  const { positions } = topRow(sized, Number.POSITIVE_INFINITY, spacing, obstacles);
  return padding + Math.max(padding, ...sized.map((item) => positions.get(item.id)!.x + item.width));
}

/**
 * Where a zone's tiles start, relative to it, under its `row`: a lane gap below it, so their characters' perch is clear
 * of it; the grid's first row with no row.
 */
export function tilesTop(row: Pick<TopRow, 'bottom'>, spacing: ArrangeSpacing): number {
  const grid = zoneGrid(spacing);
  return row.bottom === null ? grid.origin.y : Math.max(grid.origin.y, row.bottom + grid.gaps.lane);
}

/** The grid of a zone at `spacing` whose top row is `row`: its first row of tiles moved down under it (`tilesTop`). */
export function gridUnder(row: Pick<TopRow, 'bottom'>, spacing: ArrangeSpacing): ZoneGrid {
  const grid = zoneGrid(spacing);
  return { ...grid, origin: { x: grid.origin.x, y: tilesTop(row, spacing) } };
}

/** Which of a zone's items its top row steps past: for `rowObstacles`, those that stay; every one not in the row by default. */
export interface ObstacleOptions extends RowOptions {
  /** Whether an item not in the row stays where it is while the row is laid out; one that moves out of its way is no obstacle. */
  stays?: (item: BoardItem) => boolean;
}

/**
 * What `zone`'s top row steps past (`topRow`'s `obstacles`): its `items` not in the row (`inTopRow`, by `options`) that
 * stay where they are, as a sticky, shape or text the user put along the top, or an item dragged out of the row or
 * turned; each as the upright box it takes up.
 */
export function rowObstacles(zone: RowZone, items: readonly BoardItem[], { stays = () => true, ...options }: ObstacleOptions = {}): Rect[] {
  return items.filter((item) => item.zoneId === zone.id && !inTopRow(zone, item, options) && stays(item)).map(({ x, y, width, height, rotation }) => rotatedBounds({ x, y, width, height }, rotation));
}

/** How `zoneTopRow` lays a zone's row out: at a width other than the zone's, from an origin inside it, with more items after. */
export interface ZoneRowOptions extends ObstacleOptions {
  width?: number;
  /** Where the row's frame starts in the zone (a lanes area's corner): what stays in it is read from there. */
  origin?: Point;
  /** Items that go after the zone's own, as a new one. */
  then?: readonly (Size & { id: string })[];
}

/**
 * `zone`'s top row as its `items` lie in it: its row items (`rowItemsOf`), then `then`, laid out (`topRow`) stepping past
 * what stays where it is (`rowObstacles`), as an arrange lays it out. With nothing in the way, as `topRow` alone.
 */
export function zoneTopRow(zone: RowZone & Pick<Zone, 'width' | 'spacing'>, items: readonly BoardItem[], { width = zone.width, origin = { x: 0, y: 0 }, then = [], ...options }: ZoneRowOptions = {}): TopRow {
  const obstacles = rowObstacles(zone, items, options).map((rect) => ({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y }));
  return topRow([...rowItemsOf(zone, items, options), ...then], width, zone.spacing, obstacles);
}

/** The grid `zone`'s tiles are slotted on: its own, its first row under its top row as its `items` lie in it (`zoneTopRow`). */
export function zoneTileGrid(zone: RowZone & Pick<Zone, 'width' | 'spacing'>, items: readonly BoardItem[]): ZoneGrid {
  return gridUnder(zoneTopRow(zone, items), zone.spacing);
}

/**
 * How far down `others` (what else the zone holds, a tile with its characters' room above it) must all move to clear
 * the zone's top row `row` as its tiles do (`tilesTop`): moved together, so they keep their places to each other.
 */
export function rowShift(row: Pick<TopRow, 'bottom'>, spacing: ArrangeSpacing, others: readonly Rect[]): number {
  if (row.bottom === null || others.length === 0) return 0;
  const clear = tilesTop(row, spacing) - PERCH_ROOM;
  return Math.max(0, clear - Math.min(...others.map((rect) => rect.y)));
}

/** A new clock, queue or to-do list in a zone's top row: where it goes, the row items that move for it, and the row. */
export interface NewRowItem {
  at: Point;
  /** The zone's row items not where the row puts them, by id, and where it does. */
  moved: Map<string, Point>;
  row: TopRow;
}

/**
 * Where a new clock, queue or to-do list of `size` goes in `zone`: after the ones already in its top row, as its `items`
 * lie in it (`rowItemsOf`), the row put in order first, stepping past what stays where it is (`zoneTopRow`). In a Free
 * zone, what isn't in the row moves down out of its way (`rowItemPlan`) but the items the user dragged; elsewhere it all
 * stays. Undefined in a zone its Spine rule lays out, which places it itself.
 */
export function newRowItem(zone: RowZone & Pick<Zone, 'width' | 'spacing' | 'layoutMode' | 'layoutRule'>, items: readonly BoardItem[], size: Size): NewRowItem | undefined {
  if (zone.layoutRule === 'spine') return undefined;
  const NEW = '\u0000new';
  const inRow = rowItemsOf(zone, items);
  const stays = shiftsDown(zone) ? (item: BoardItem) => item.data.placedByHand === true : undefined;
  const row = zoneTopRow(zone, items, { then: [{ id: NEW, ...size }], ...(stays === undefined ? {} : { stays }) });
  const moved = new Map<string, Point>();
  for (const item of inRow) {
    const at = row.positions.get(item.id)!;
    if (at.x !== item.x || at.y !== item.y) moved.set(item.id, at);
  }
  return { at: row.positions.get(NEW)!, moved, row };
}

/** Whether a new row item moves what else `zone` holds down clear of its row (`rowItemPlan`): a Free zone with no rule. */
const shiftsDown = (zone: Pick<Zone, 'layoutMode' | 'layoutRule'>): boolean => zone.layoutMode === 'free' && zone.layoutRule === 'off';

/** What a new clock, queue or to-do list in a zone's top row moves: by id, where each goes, and the zone's height after. */
export interface RowItemPlan {
  at: Point;
  items: Map<string, Point>;
  tiles: Map<string, Point>;
  height: number;
}

/**
 * Where a new clock, queue or to-do list of `size` goes in `zone` (`newRowItem`), and what moves for it: the row's items
 * back in order; in a Free zone, its `tiles` (the ones with a saved place, at their size) and its other items, but those
 * the user dragged, all moved down together clear of the row (`rowShift`), and the zone's `height` grown to hold them.
 * Undefined in a zone its Spine rule lays out.
 */
export function rowItemPlan(
  zone: RowZone & Pick<Zone, 'width' | 'height' | 'spacing' | 'layoutMode' | 'layoutRule'>,
  items: readonly BoardItem[],
  tiles: readonly (Rect & { id: string })[],
  size: Size,
): RowItemPlan | undefined {
  const made = newRowItem(zone, items, size);
  if (made === undefined) return undefined;
  const plan = { at: made.at, items: new Map(made.moved), tiles: new Map<string, Point>(), height: zone.height };
  if (!shiftsDown(zone)) return plan;
  const others = items.filter((item) => item.zoneId === zone.id && !inTopRow(zone, item) && item.data.placedByHand !== true);
  const rects = [...others.map((item) => rotatedBounds(item, item.rotation)), ...tiles.map((tile) => sizedFootprint(tile, tile))];
  const shift = rowShift(made.row, zone.spacing, rects);
  if (shift === 0) return plan;
  for (const item of others) plan.items.set(item.id, { x: item.x, y: item.y + shift });
  for (const tile of tiles) plan.tiles.set(tile.id, { x: tile.x, y: tile.y + shift });
  plan.height = Math.max(zone.height, ...rects.map((rect) => rect.y + rect.height + shift + SPACING_GAPS[zone.spacing].padding));
  return plan;
}
