// Tidy: a zone's tiles, or the loose ones on the board, laid out in neat rows in board reading order. Unlike
// the room made round an expanded tile, a tidy is saved, and can be undone. Pure, so every case is unit-tested.
import { MIN_ZONE_SIZE, type ArrangeSpacing } from './protocol.ts';
import { AGENT_TILE_SIZE, intoSlots, ROW_STEP, sizeOfZoneTile, TILE_GAP, tileSlot, zoneHeightFor, type Point, type Rect, type Size, type ZoneTile } from './board-layout.ts';
import { gridUnder, topRow } from './zone-top-row.ts';

/**
 * `tiles` in board reading order: by rows a row of tiles apart from the topmost, so ones a little out of line read as
 * one row, then left to right, then by id, so the same tiles, however listed, tidy the same way.
 */
export function inReadingOrder(tiles: readonly ZoneTile[]): ZoneTile[] {
  const top = Math.min(...tiles.map((tile) => tile.y));
  const row = (tile: ZoneTile) => Math.round((tile.y - top) / ROW_STEP);
  return tiles.toSorted((a, b) => row(a) - row(b) || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** How many times `settledSlots` lays tiles out again before it takes what it has. */
const SETTLE_TRIES = 20;

/**
 * `intoSlots` (`board-layout.ts`) from `origin`, where `slot(origin, index)` puts each: and when what is in the way kept every tile off the
 * first column or row, laid out again from where they did land, until they land on it. So tiles laid out again from
 * where they are stay where they are.
 */
export function settledSlots(tiles: readonly ZoneTile[], obstacles: readonly Rect[], origin: Point, slot: (origin: Point, index: number) => Point) {
  let from = origin;
  for (let tries = 0; ; tries++) {
    const positions = intoSlots(sized(tiles), obstacles, (index) => slot(from, index));
    const landed = [...positions.values()];
    const corner = { x: Math.min(...landed.map((spot) => spot.x)), y: Math.min(...landed.map((spot) => spot.y)) };
    if (landed.length === 0 || tries === SETTLE_TRIES || (corner.x === from.x && corner.y === from.y)) return positions;
    from = corner;
  }
}

/**
 * Where a zone `size`'s `tiles` (relative to it) go when it is tidied, and its size then: its clocks, queues and to-do
 * lists first, in its top row (`row`, in its order: `topRow`), then the tiles below it, in the rows `tileSlot` lays out
 * at its width on the grid of its `spacing`, in reading order, both round its other notes and cards (`items`, which
 * stay where they are: `rowObstacles`). It keeps its width, at least one tile wide, and its height fits what it holds.
 * A zone with neither tiles nor a row stays as it is.
 */
export function tidyZone(
  size: Size,
  tiles: readonly ZoneTile[],
  items: readonly Rect[] = [],
  spacing: ArrangeSpacing = 'normal',
  row: readonly (Size & { id: string })[] = [],
): { positions: Map<string, Point>; row: Map<string, Point>; size: Size } {
  if (tiles.length === 0 && row.length === 0) return { positions: new Map(), row: new Map(), size };
  const top = topRow(row, size.width, spacing, items);
  const grid = gridUnder(top, spacing);
  const { tile: gap, padding } = grid.gaps;
  const width = Math.max(size.width, ...tiles.map((tile) => 2 * padding + sizeOfZoneTile(tile).width));
  const positions = intoSlots(sized(inReadingOrder(tiles)), items, (index) => tileSlot(index, width, grid), {
    gap,
    past: (taken) => ({ x: tileSlot(0, width, grid).x, y: Math.max(...taken.map((rect) => rect.y + rect.height)) + grid.gaps.lane }),
  });
  const height = Math.max(
    MIN_ZONE_SIZE.height,
    tiles.length === 0 ? 0 : zoneHeightFor(0, width, grid),
    top.bottom === null ? 0 : top.bottom + padding,
    ...tiles.map((tile) => positions.get(tile.id)!.y + sizeOfZoneTile(tile).height + gap + padding),
    ...items.map((item) => item.y + item.height + padding),
  );
  return { positions, row: top.positions, size: { width, height } };
}

/** `tiles` with their sizes, as `intoSlots` takes them. */
const sized = (tiles: readonly ZoneTile[]) => tiles.map((tile) => ({ id: tile.id, ...sizeOfZoneTile(tile) }));

/**
 * The one grid loose tiles are laid out in, by a tidy and by an arrange of the board: `tiles` in reading order, in rows
 * of as many as make the grid about square, from `origin`, skipping any spot within a gap of `obstacles`; from where
 * the first land, when an obstacle keeps them off that corner (`settledSlots`).
 */
export function looseGrid(tiles: readonly ZoneTile[], obstacles: readonly Rect[], origin: Point): Map<string, Point> {
  const perRow = Math.ceil(Math.sqrt(tiles.length));
  return settledSlots(inReadingOrder(tiles), obstacles, origin, (from, index) => ({
    x: from.x + (index % perRow) * (AGENT_TILE_SIZE.width + TILE_GAP),
    y: from.y + Math.floor(index / perRow) * ROW_STEP,
  }));
}

/**
 * Where the loose `tiles` go when the board is tidied: in the loose grid (`looseGrid`) from the top-left of where they
 * are now, clear of `obstacles` (zones, items), so tidying again moves nothing.
 */
export function tidyLoose(tiles: readonly ZoneTile[], obstacles: readonly Rect[] = []): Map<string, { x: number; y: number }> {
  if (tiles.length === 0) return new Map();
  return looseGrid(tiles, obstacles, { x: Math.min(...tiles.map((tile) => tile.x)), y: Math.min(...tiles.map((tile) => tile.y)) });
}
