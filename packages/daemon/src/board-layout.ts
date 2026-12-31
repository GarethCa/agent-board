// Where tiles, items and zones go on the board: the pure geometry the board and the daemon's layout
// commands share, so a tile an orchestrator moves lands where a drop would. Pure, so every case is unit-tested.
import type { Agent, ArrangeSpacing, TileSide, Zone, ZoneLayout } from './protocol.ts';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** A rectangle from its top-left. */
export interface Rect extends Point, Size {}

/** Whether two rects share any area: touching along an edge isn't overlapping. */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** `rect` grown by `by` on every side. */
export const grown = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, width: rect.width + 2 * by, height: rect.height + 2 * by });

/** The box round `a` and `b`. */
export function union(a: Rect, b: Rect): Rect {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/** The box round `rects`, or undefined for none. */
export function boundsOf(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  return {
    x: left,
    y: top,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - left,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - top,
  };
}

/**
 * The upright box round `rect` turned `degrees` clockwise about its centre: what a rotated item takes up, for laying
 * things out round it.
 */
export function rotatedBounds(rect: Rect, degrees: number): Rect {
  if (degrees % 360 === 0) return rect;
  const radians = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(radians)), Math.abs(Math.sin(radians))];
  const width = rect.width * cos + rect.height * sin;
  const height = rect.width * sin + rect.height * cos;
  return { x: rect.x + rect.width / 2 - width / 2, y: rect.y + rect.height / 2 - height / 2, width, height };
}

/** `value`, kept between `low` and `high`. When `low` is over `high`, `high` wins: the answer is never over `high`. */
export function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** Space kept between a new zone and the zones round it: the one it was stepped past, or the one it was put beside. */
export const ZONE_GAP = 40;

/**
 * Where to put a new zone of `size` that the user wants at `wanted`: there if it overlaps no existing zone, otherwise
 * stepped right past whatever it overlaps until it is clear, so two zones never land on top of each other.
 */
export function freeZoneSpot(
  wanted: Point,
  size: Size,
  existing: readonly ZoneLayout[],
): Point {
  let spot = { ...wanted };
  // Each step goes right past a zone it hit, so it hits each at most once.
  for (let step = 0; step <= existing.length; step++) {
    const hit = existing.find((zone) => overlaps({ ...spot, width: size.width, height: size.height }, zone));
    if (hit === undefined) return spot;
    spot = { x: hit.x + hit.width + ZONE_GAP, y: spot.y };
  }
  return { x: Math.max(spot.x, ...existing.map((zone) => zone.x + zone.width + ZONE_GAP)), y: spot.y };
}

/**
 * Most spots any search here tries before it gives up and takes one past everything in its way: a hard stop, so a
 * crowded zone (or a bad size) can never hang the board or the daemon.
 */
export const MAX_SEARCH_STEPS = 10_000;

/** The lowest bottom of `rects`, or `top` with none. */
const lowestOf = (rects: readonly Rect[], top: number) => Math.max(top, ...rects.map((rect) => rect.y + rect.height));

/** A new agent's terminal size until its session window opens and resizes it. */
export const NEW_AGENT_SIZE = { cols: 120, rows: 32 };

/** An agent's tile on the board. */
export const AGENT_TILE_SIZE = { width: 256, height: 136 };

/** Space between a zone's edge and its tiles, and between tiles. */
export const ZONE_PADDING = 20;
export const TILE_GAP = 16;

/** Room above each row of tiles for the subagent characters perched on their top edges. */
export const PERCH_ROOM = 24;

/** How far apart the rows of tiles `tileSlot` lays out are. */
export const ROW_STEP = PERCH_ROOM + AGENT_TILE_SIZE.height + TILE_GAP;

/**
 * The zone's grid, which automated layout keeps tiles on so they line up across clusters: a column a default
 * tile and a gap wide, a row `ROW_STEP` tall, counted from a zone's first tile slot.
 */
export const GRID_COLUMN = AGENT_TILE_SIZE.width + TILE_GAP;
export const GRID_ORIGIN = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };

/**
 * The shortest rail a linked pair's token lies along in full, with its name and the line under it: the renderer's
 * `--rail-token-room`, which a test keeps the same.
 */
export const RAIL_TOKEN_ROOM = 160;
/** The least gap between two tiles a rail joins, so its token and label clear both: its room, and a tile gap each side. */
export const RAIL_GAP = RAIL_TOKEN_ROOM + 2 * TILE_GAP;

/**
 * A spacing's gaps, in px: between two tiles in a row (`tile`), from the bottom of one lane or row to the top of the
 * next's tiles, the perch above them included (`lane`), between a zone's edge and what it holds (`padding`), and
 * between two tiles a rail joins (`rail`: its token's room and a tile gap each side). Arrange, Tidy, placing a new
 * tile, sizing a zone round its tiles and the zone map's lint all read them from here.
 */
export interface SpacingGaps {
  tile: number;
  lane: number;
  padding: number;
  rail: number;
}

/** Each spacing's gaps. Normal's are the gaps a zone always had (`TILE_GAP`, `ROW_STEP`, `ZONE_PADDING`, `RAIL_GAP`). */
export const SPACING_GAPS: Readonly<Record<ArrangeSpacing, SpacingGaps>> = {
  compact: { tile: 8, lane: 32, padding: 12, rail: RAIL_TOKEN_ROOM + 2 * 8 },
  normal: { tile: TILE_GAP, lane: PERCH_ROOM + TILE_GAP, padding: ZONE_PADDING, rail: RAIL_GAP },
  roomy: { tile: 32, lane: 64, padding: 32, rail: RAIL_TOKEN_ROOM + 2 * 32 },
};

/**
 * A zone's grid at a spacing: where its first cell is (`origin`), and how far apart its columns and rows are. A column
 * is a default tile and a tile gap wide, never less than the board's 16 px dots, so tiles in a row are at least that far
 * apart; a row is a default tile and a lane gap tall.
 */
export interface ZoneGrid {
  gaps: SpacingGaps;
  origin: Point;
  column: number;
  row: number;
}

/** The board's dot grid: tiles in a row are never closer. */
const DOT_STEP = 16;

/** The gap between two tiles side by side in a zone at `spacing`: its tile gap, never under the dot grid's step. */
export function tileGap(spacing: ArrangeSpacing): number {
  return Math.max(DOT_STEP, SPACING_GAPS[spacing].tile);
}

/** A zone's grid at `spacing`. */
export function zoneGrid(spacing: ArrangeSpacing): ZoneGrid {
  const gaps = SPACING_GAPS[spacing];
  return {
    gaps,
    origin: { x: gaps.padding, y: gaps.padding + PERCH_ROOM },
    column: AGENT_TILE_SIZE.width + tileGap(spacing),
    row: AGENT_TILE_SIZE.height + gaps.lane,
  };
}

/** The grid at normal spacing: `GRID_ORIGIN`, `GRID_COLUMN` and `ROW_STEP`, what places tiles outside a Tidy or an arrange use. */
export const NORMAL_GRID = zoneGrid('normal');

/** The top-left of the grid cell `column` along and `row` down, relative to its zone. */
export const gridPoint = (column: number, row: number, grid: ZoneGrid = NORMAL_GRID): Point => ({ x: grid.origin.x + column * grid.column, y: grid.origin.y + row * grid.row });

/** The grid cell nearest `point`, relative to its zone: never left of or above the first. */
export function snapToGrid(point: Point, grid: ZoneGrid = NORMAL_GRID): Point {
  return gridPoint(Math.max(0, Math.round((point.x - grid.origin.x) / grid.column)), Math.max(0, Math.round((point.y - grid.origin.y) / grid.row)), grid);
}

/** The first grid row whose tiles start at or below `y`. */
export const gridRowAtOrBelow = (y: number, grid: ZoneGrid = NORMAL_GRID): number => Math.max(0, Math.ceil((y - grid.origin.y - EPSILON) / grid.row));

/** The first grid column whose tiles start at or right of `x`. */
export const gridColumnAtOrRight = (x: number, grid: ZoneGrid = NORMAL_GRID): number => Math.max(0, Math.ceil((x - grid.origin.x - EPSILON) / grid.column));

/** How many grid columns and rows a tile of `size` takes, with its gaps and the room above it for its characters. */
export function gridSpan(size: Size, grid: ZoneGrid = NORMAL_GRID): { columns: number; rows: number } {
  return {
    columns: Math.max(1, Math.ceil((size.width + grid.column - AGENT_TILE_SIZE.width - EPSILON) / grid.column)),
    rows: Math.max(1, Math.ceil((size.height + grid.gaps.lane - EPSILON) / grid.row)),
  };
}

/**
 * Where the `index`th tile of a zone `zoneWidth` wide goes, relative to the zone: in rows from the top-left, as many
 * to a row as fit, and at least one, each row below room for its characters; on `grid`, a normal zone's without.
 */
export function tileSlot(index: number, zoneWidth: number, grid: ZoneGrid = NORMAL_GRID): Point {
  const perRow = Math.max(1, Math.floor((zoneWidth - 2 * grid.origin.x + grid.column - AGENT_TILE_SIZE.width) / grid.column));
  return gridPoint(index % perRow, Math.floor(index / perRow), grid);
}

/** How tall a zone `zoneWidth` wide must be to hold `tileCount` tiles laid out by `tileSlot` on `grid`, at least one row. */
export function zoneHeightFor(tileCount: number, zoneWidth: number, grid: ZoneGrid = NORMAL_GRID): number {
  const lastSlot = tileSlot(Math.max(tileCount, 1) - 1, zoneWidth, grid);
  return lastSlot.y + AGENT_TILE_SIZE.height + grid.gaps.tile + grid.gaps.padding;
}

/**
 * Where a new tile of `size` goes in a zone `zoneWidth` wide: the first `tileSlot` of the zone's `grid` where no tile in
 * `tiles` (relative to the zone) covers it, even partly, so it never lands on top of another, and no note or other item
 * in `items` comes within the grid's gaps of it, its characters' room above it included, so it never lands against one
 * or under one. An item already that near a tile (a card beside it) is that tile's: a new tile keeps from it no more
 * than a normal zone's gaps, as near as it may sit to the tile, so a roomy zone's slot under the tile is still free. A
 * tile's room keeps its own gaps, so the slot right under or beside one is still free. A resized tile takes only a slot
 * it fits in the zone's width from, or the first of a row.
 */
export function freeTileSlot(zoneWidth: number, tiles: readonly ZoneLayout[], size: Size = AGENT_TILE_SIZE, grid: ZoneGrid = NORMAL_GRID, items: readonly Rect[] = []): Point {
  const { padding, lane, tile: gap } = grid.gaps;
  const taken = [...tiles, ...items];
  // `rect` with the room round it a tile keeps: `gap` either side and below, `above` over it for its characters.
  const roomRound = (rect: Rect, side: number, above: number): Rect => ({ x: rect.x - side, y: rect.y - above, width: rect.width + 2 * side, height: rect.height + above + side });
  const near = { side: Math.min(gap, TILE_GAP), above: Math.min(lane, PERCH_ROOM + TILE_GAP) };
  const kept = items.map((item) => ({ item, ...(tiles.some((tile) => overlaps(roomRound(tile, gap, lane), item)) ? near : { side: gap, above: lane }) }));
  const [spot] = intoSlots([{ id: '', ...size }], taken, (index) => tileSlot(index, zoneWidth, grid), {
    fits: (_index, slot) => slot.x === padding || slot.x + size.width + padding <= zoneWidth,
    // Only one tile is slotted, so what it must clear is `tiles` and `items` as given.
    clear: (slot) => {
      const box = { ...slot, width: size.width, height: size.height };
      return !tiles.some((tile) => overlaps(box, tile)) && !kept.some(({ item, side, above }) => overlaps(roomRound(box, side, above), item));
    },
    past: () => ({ x: padding, y: lowestOf(taken, 0) + lane }),
  }).values();
  return spot!;
}

/** How `intoSlots` picks each tile's slot. Without one of them, as a zone's tidy does. */
export interface SlotRules {
  /** The gap each tile keeps from what is taken and from the tiles before it: a tile gap without. */
  gap?: number;
  /** The slot the first tile is tried at: the first without. */
  from?: number;
  /** Whether a tile of `size` may take slot `index` at all, at `spot`: a wide tile only where the zone's width holds it. */
  fits?: (index: number, spot: Point, size: Size) => boolean;
  /** Whether a tile of `size` at `spot` is clear of `taken`: its footprint, the characters' room above it included, a gap clear, without. */
  clear?: (spot: Point, size: Size, taken: readonly Rect[]) => boolean;
  /** Where a tile goes when no slot within the search's cap is free: without, a tile gap and its characters' room below everything taken, level with the first slot. */
  past?: (taken: readonly Rect[]) => Point;
}

/**
 * The one way tiles are packed into slots: each of `tiles`, in the order given, at the next of `slot(from)`,
 * `slot(from + 1)`, … that it `fits` and where it is `clear` of `obstacles` and of the tiles before it, each at its own
 * size (a resized tile takes the room it has, and the slots it covers are skipped); past the search's cap, never on
 * top of anything, where `past` says.
 */
export function intoSlots(tiles: readonly (Size & { id: string })[], obstacles: readonly Rect[], slot: (index: number) => Point, rules: SlotRules = {}): Map<string, Point> {
  const gap = rules.gap ?? TILE_GAP;
  const clear = rules.clear ?? ((spot: Point, size: Size, taken: readonly Rect[]) => clearOf(sizedFootprint(spot, size), taken, gap));
  const fits = rules.fits ?? (() => true);
  const past = rules.past ?? ((taken: readonly Rect[]) => ({ x: slot(0).x, y: Math.max(...taken.map((rect) => rect.y + rect.height)) + TILE_GAP + PERCH_ROOM }));
  const positions = new Map<string, Point>();
  const taken = [...obstacles];
  let index = rules.from ?? 0;
  for (const tile of tiles) {
    const size = { width: tile.width, height: tile.height };
    const start = index;
    const free = (at: number) => {
      const spot = slot(at);
      return fits(at, spot, size) && clear(spot, size, taken);
    };
    while (index - start < MAX_SEARCH_STEPS && !free(index)) index++;
    const spot = index - start < MAX_SEARCH_STEPS ? slot(index++) : past(taken);
    positions.set(tile.id, spot);
    taken.push(sizedFootprint(spot, size));
  }
  return positions;
}

/**
 * Where a tile of `size` goes to sit a gap beside `of` (a tile's or item's rect) on `side`: level with it to its right or
 * left, lined up on its left below or above it, with room for the characters perched on the tile's top edge.
 */
export function besideSpot(of: Rect, side: TileSide, size: Size): Point {
  switch (side) {
    case 'right':
      return { x: of.x + of.width + TILE_GAP, y: of.y };
    case 'left':
      return { x: of.x - TILE_GAP - size.width, y: of.y };
    case 'below':
      return { x: of.x, y: of.y + of.height + TILE_GAP + PERCH_ROOM };
    case 'above':
      return { x: of.x, y: of.y - PERCH_ROOM - TILE_GAP - size.height };
  }
}

/**
 * The name the board gives a session tile's node, which its resized size is kept under in the view state
 * (`TILE_SIZES_VIEW_KEY`): `agent:<session id>`, `shell:<id>`, `external:<id>`.
 */
export const tileSizeKey = (kind: 'agent' | 'shell' | 'external', id: string): string => `${kind}:${id}`;

/** The view state key the board keeps each resized tile's size under, by `tileSizeKey`. */
export const TILE_SIZES_VIEW_KEY = 'tileSizes';

/** The view state key the board keeps the closed agents the user unfolded under, as a list of `tileSizeKey`s. */
export const UNFOLDED_VIEW_KEY = 'unfoldedTiles';

/** A folded chip: a closed agent's tile once it has shrunk to its mark, name and final state. */
export const CHIP_SIZE = { width: 196, height: 34 };

/**
 * Whether the agent's session is over, with none coming up in its place. One started again on a fresh run reads
 * `starting` while its old session is still marked ended.
 */
export const isOver = (agent: Pick<Agent, 'endedAt' | 'state'>): boolean => agent.endedAt !== null && agent.state !== 'starting';

/**
 * Whether the agent's session is closed: it ended, and nothing of it is left running. Not one a restart stopped (that
 * is resumed), nor one paused (that is woken: its tile keeps what it was doing, and Wake), nor one whose pane dropped
 * into a shell that still runs: that tile keeps its Restart, and the user may be running the harness by hand there.
 */
export const isClosed = (agent: Pick<Agent, 'endedAt' | 'state' | 'shellSessionId' | 'shellHarness'>): boolean =>
  isOver(agent) &&
  agent.state !== 'stopped-by-restart' &&
  agent.state !== 'hibernated' &&
  agent.shellSessionId === null &&
  agent.shellHarness === null;

/** The view state key the board keeps the tiles expanded in place under, as a list of `{ id, width, height }` by `tileSizeKey`. */
export const EXPANDED_VIEW_KEY = 'expandedTiles';

/** The size of each expanded tile saved in the view state (`EXPANDED_VIEW_KEY`), by `tileSizeKey`: only the well-formed ones. */
export function expandedSizesFrom(saved: unknown): Record<string, Size> {
  const sizes: Record<string, Size> = {};
  if (!Array.isArray(saved)) return sizes;
  for (const entry of saved as unknown[]) {
    const { id, width, height } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof id === 'string' && typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) sizes[id] = { width, height };
  }
  return sizes;
}

/**
 * The view state key the board keeps the expanded tiles whose session window is open under, as `EXPANDED_VIEW_KEY` has
 * them: each is expanded again, at that size, once its window closes.
 */
export const EXPANDED_HIDDEN_VIEW_KEY = 'expandedTiles.hidden';

/** The view state key the board keeps the size each tile was last let go at while expanded under, by `tileSizeKey`: it opens at that size again. */
export const EXPANDED_SIZES_VIEW_KEY = 'expandedTiles.sizes';

/**
 * An expanded tile's size when it first opens: wide enough to split side by side with the sidebar open, at the default
 * text size. Its border takes 2 px, the sidebar 316, and each side the 350 a split asks for: 40 columns of 7.8 px,
 * padding and a scrollbar. That is 1018, and 2 more are spare, as a cell measures a hair over 7.8. A side's own border
 * isn't counted, so it may show a column fewer. The app's `side-measure.test.ts` holds it to what a split asks for.
 */
export const EXPANDED_TILE_SIZE: Size = { width: 1020, height: 600 };

/** The view state key the board keeps the tiles let overlap an expanded one under: pairs of node ids, dropped and onto. */
export const OVERLAPS_VIEW_KEY = 'expandedTiles.overlaps';

/** The view state key the board keeps the tiles put down while tiles were expanded under: each node id with those tiles. */
export const PUT_DOWN_VIEW_KEY = 'expandedTiles.putDown';

/**
 * The one rule for which overlaps end when tiles are freed (moved by an arrange, say): overlaps (`OVERLAPS_VIEW_KEY`,
 * `ends` `either`: a pair goes with either of its tiles) or put-downs (`PUT_DOWN_VIEW_KEY`, `first`: an entry goes with
 * its tile) without the tiles `freed`; undefined when none of them is in it. The app's own copy and the saved one both
 * go through it.
 */
export function withoutFreed<Entry>(entries: readonly Entry[], freed: ReadonlySet<string>, ends: 'either' | 'first'): Entry[] | undefined {
  const kept = entries.filter((entry) => !(Array.isArray(entry) && (ends === 'first' ? entry.slice(0, 1) : entry.slice(0, 2)).some((id) => typeof id === 'string' && freed.has(id))));
  return kept.length === entries.length ? undefined : kept;
}

/**
 * The room each expanded tile takes in a layout, by `tileSizeKey`: every tile open now (`expanded`) at its size; every
 * one whose session window took it (`hidden`), at the size it opens at again; and every one pinned expanded that is
 * neither, at the size it was last let go at (`sizes`), else the default. So a tile laid out round one keeps clear of
 * it however the one is shown just now, and nothing moves when it opens again.
 */
export function expandedRoomFrom(saved: { expanded: unknown; hidden: unknown; sizes: unknown; pinned: readonly string[] }): Record<string, Size> {
  const remembered = expandedSizesFrom(
    typeof saved.sizes === 'object' && saved.sizes !== null ? Object.entries(saved.sizes).map(([id, size]) => ({ ...(typeof size === 'object' ? size : {}), id })) : [],
  );
  const pinned = Object.fromEntries(saved.pinned.map((key) => [key, remembered[key] ?? EXPANDED_TILE_SIZE]));
  return { ...pinned, ...expandedSizesFrom(saved.hidden), ...expandedSizesFrom(saved.expanded) };
}

/** Whether the board draws the agent as a chip: closed, and not unfolded by the user. */
export const isFolded = (agent: Pick<Agent, 'endedAt' | 'state' | 'sessionId' | 'shellSessionId' | 'shellHarness'>, unfolded: ReadonlySet<string>): boolean =>
  isClosed(agent) && !unfolded.has(tileSizeKey('agent', agent.sessionId));

/** The unfolded node ids saved in the view state (`UNFOLDED_VIEW_KEY`), taking only the strings, once each. */
export const unfoldedFrom = (saved: unknown): string[] => (Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === 'string'))] : []);

/** How far a board item put in a zone for the user sits from its edge, and the gap between such items. */
export const ITEM_INSET = 40;
export const ITEM_GAP = 16;

/**
 * Where a new board item of `size` goes in a zone `zoneWidth` wide: the first spot in rows from the top-left, as many
 * to a row as fit, and at least one, that nothing in `taken` (relative to the zone) covers, even partly.
 */
export function freeItemSpot(zoneWidth: number, size: Size, taken: readonly ZoneLayout[]): Point {
  const perRow = Math.max(1, Math.floor((zoneWidth - 2 * ITEM_INSET + ITEM_GAP) / (size.width + ITEM_GAP)));
  const slot = (index: number) => ({ x: ITEM_INSET + (index % perRow) * (size.width + ITEM_GAP), y: ITEM_INSET + Math.floor(index / perRow) * (size.height + ITEM_GAP) });
  const [spot] = intoSlots([{ id: '', ...size }], taken, slot, {
    clear: (at, _size, others) => !others.some((other) => overlaps({ ...at, ...size }, other)),
    past: () => ({ x: ITEM_INSET, y: lowestOf(taken, 0) + ITEM_GAP }),
  }).values();
  return spot!;
}

/**
 * The least size a zone needs to hold `tiles` (relative to it) with its padding round them, as `zoneHeightFor` does
 * for tiles laid out by `tileSlot` on its `grid`: at least a row tall.
 */
export function zoneMinSize(tiles: readonly ZoneLayout[], grid: ZoneGrid = NORMAL_GRID): Size {
  const { tile: gap, padding } = grid.gaps;
  const right = Math.max(0, ...tiles.map((tile) => tile.x + tile.width));
  const bottom = Math.max(...tiles.map((tile) => tile.y + tile.height + gap + padding));
  return { width: right + padding, height: Math.max(zoneHeightFor(0, 0, grid), bottom) };
}

/** A tile in a zone, by its top-left relative to the zone. */
export interface ZoneTile {
  id: string;
  x: number;
  y: number;
  /** Its size if it was resized; `AGENT_TILE_SIZE` when left out. */
  width?: number;
  height?: number;
}

/** The size of `tile`: what it was resized to, or the default. */
export const sizeOfZoneTile = (tile: ZoneTile) => ({ width: tile.width ?? AGENT_TILE_SIZE.width, height: tile.height ?? AGENT_TILE_SIZE.height });

/** Slack for positions worked out from fractional ones, px. */
const EPSILON = 1e-6;

/**
 * Where a zone's `tiles` go when it is resized to `size`. Each tile that still fits inside the zone's padding stays
 * exactly where it is. Each that doesn't (the edge cut through it) moves the least distance to a spot inside that is
 * clear, by the gaps `tileSlot` leaves, of the other tiles and of `obstacles` (the zone's notes, text and shapes). If
 * the cut tiles can't all be put near where they were, they take free slots of the rows `tileSlot` lays out, round
 * the tiles that stay. Undefined when even that fails: the tiles that fit are never moved to make room, so the zone
 * can shrink no further.
 */
export function packTiles(
  size: Size,
  tiles: readonly ZoneTile[],
  obstacles: readonly Rect[] = [],
  grid: ZoneGrid = NORMAL_GRID,
): Map<string, Point> | undefined {
  const { width, height } = AGENT_TILE_SIZE;
  const { tile: gap, padding } = grid.gaps;
  const region = {
    left: padding,
    top: padding + PERCH_ROOM,
    right: size.width - padding - width,
    bottom: size.height - gap - padding - height,
  };
  const inside = (spot: Point) =>
    spot.x >= region.left - EPSILON &&
    spot.x <= region.right + EPSILON &&
    spot.y >= region.top - EPSILON &&
    spot.y <= region.bottom + EPSILON;
  // A resized tile is never moved to make room: it stays where it is, and the zone can shrink no further than its edge.
  const resized = (tile: ZoneTile) => tile.width !== undefined || tile.height !== undefined;
  const holds = (tile: ZoneTile) => {
    const own = sizeOfZoneTile(tile);
    return (
      tile.x >= region.left - EPSILON &&
      tile.y >= region.top - EPSILON &&
      tile.x + own.width <= size.width - padding + EPSILON &&
      tile.y + own.height <= size.height - gap - padding + EPSILON
    );
  };
  if (tiles.some((tile) => resized(tile) && !holds(tile))) return undefined;
  const kept = tiles.filter((tile) => resized(tile) || inside(tile));
  const cut = tiles.filter((tile) => !resized(tile) && !inside(tile));
  const packed = new Map(kept.map((tile) => [tile.id, { x: tile.x, y: tile.y }]));
  if (cut.length === 0) return packed;
  if (region.right < region.left || region.bottom < region.top) return undefined;
  const taken = [...kept.map((tile) => sizedFootprint(tile, sizeOfZoneTile(tile))), ...obstacles];

  // The nearest to fitting first, so a tile just over the edge gets the spot nearest it.
  const overhang = (tile: ZoneTile) =>
    Math.hypot(tile.x - clamp(tile.x, region.left, region.right), tile.y - clamp(tile.y, region.top, region.bottom));
  const nearFirst = cut.toSorted((a, b) => overhang(a) - overhang(b));
  const near = placeEach(nearFirst, taken, (tile, blocking) => nearestFreeSpot(tile, blocking, region));
  if (near !== undefined) return new Map([...packed, ...near]);

  // In reading order, into the free slots of rows round the tiles that stay.
  const slots = freeSlots(size, region.bottom, grid);
  const inRows = placeEach(
    cut.toSorted((a, b) => a.y - b.y || a.x - b.x),
    taken,
    // As far apart as the zone's own rows are, so a compact zone's rows are free slots too.
    (_tile, blocking) => slots.find((slot) => clearOf(footprint(slot), blocking, gap)),
  );
  return inRows === undefined ? undefined : new Map([...packed, ...inRows]);
}

/** Places each of `tiles` in turn where `spotFor` says, clear of `taken` and of those placed before it; undefined if one has none. */
function placeEach(
  tiles: readonly ZoneTile[],
  taken: readonly Rect[],
  spotFor: (tile: ZoneTile, blocking: readonly Rect[]) => Point | undefined,
): Map<string, Point> | undefined {
  const blocking = [...taken];
  const placed = new Map<string, Point>();
  for (const tile of tiles) {
    const spot = spotFor(tile, blocking);
    if (spot === undefined) return undefined;
    placed.set(tile.id, spot);
    blocking.push(footprint(spot));
  }
  return placed;
}

/**
 * The spot inside `region` nearest `tile` whose footprint, at `size`, is clear of `blocking`. The nearest is always against the
 * region's edges, against some blocking rectangle's edges, or straight in line with where the tile was, so those are
 * the only spots tried.
 */
export function nearestFreeSpot(
  tile: Point,
  blocking: readonly Rect[],
  region: { left: number; top: number; right: number; bottom: number },
  size: Size = AGENT_TILE_SIZE,
): Point | undefined {
  const { width, height } = size;
  const xs = [tile.x, region.left, region.right, ...blocking.flatMap((rect) => [rect.x - TILE_GAP - width, rect.x + rect.width + TILE_GAP])];
  const ys = [
    tile.y,
    region.top,
    region.bottom,
    ...blocking.flatMap((rect) => [rect.y - TILE_GAP - height, rect.y + rect.height + TILE_GAP + PERCH_ROOM]),
  ];
  let best: (Point & { distance: number }) | undefined;
  for (const x of new Set(xs.map((x) => clamp(x, region.left, region.right)))) {
    for (const y of new Set(ys.map((y) => clamp(y, region.top, region.bottom)))) {
      const distance = Math.hypot(x - tile.x, y - tile.y);
      // Ties go to the higher spot, then the one further left, so the same layout always packs the same way.
      const better = best === undefined || distance < best.distance - EPSILON || (Math.abs(distance - best.distance) <= EPSILON && (y < best.y || (y === best.y && x < best.x)));
      if (better && clearOf(sizedFootprint({ x, y }, size), blocking)) best = { x, y, distance };
    }
  }
  return best && { x: best.x, y: best.y };
}

/** Space between an orchestrator and its crew's first column: room for the frame between them. */
export const CREW_GAP = 40;
/** How many of a crew go to a row beside their orchestrator before the next row. */
export const CREW_PER_ROW = 3;
/** How many rows down a new crew member is looked for a spot before the zone slots it as any other. */
export const CREW_ROWS = 20;

/** The spot `col` along and `row` down of the crew of the orchestrator at `at`, `width` wide as drawn. */
const crewSlot = (at: Point, width: number, col: number, row: number) => ({
  x: at.x + width + CREW_GAP + col * (AGENT_TILE_SIZE.width + TILE_GAP),
  y: at.y + row * ROW_STEP,
});

/**
 * Where the next of a crew goes beside its orchestrator at `at`, `width` wide as drawn (wider expanded), the first spot
 * in its rows clear of `taken`: right of it, so never under it.
 */
export function crewSpot(at: Point, taken: readonly Rect[], width: number = AGENT_TILE_SIZE.width): Point | undefined {
  for (let row = 0; row < CREW_ROWS; row++) {
    for (let col = 0; col < CREW_PER_ROW; col++) {
      const spot = crewSlot(at, width, col, row);
      if (clearOf(footprint(spot), taken)) return spot;
    }
  }
  return undefined;
}

/** How `slotUnplaced` reads and places the tiles it is given. */
export interface Slotting<T> {
  /** The zone it is in, or undefined for loose on the board. */
  zoneOf(tile: T): string | undefined;
  /** Its place, relative to its zone (a board position when loose), or undefined for none yet. */
  placeOf(tile: T): Point | undefined;
  place(tile: T, spot: Point): void;
  /** The agent it is (its session id), and the orchestrator that started it, if either. */
  agentOf(tile: T): string | undefined;
  orchestratorOf(tile: T): string | undefined;
  /** What it takes at its place: itself, and what it takes for a new crew member beside it. */
  rect(tile: T): Rect;
  footprint(tile: T): Rect;
  zoneWidth(zoneId: string): number;
  /** The zone's grid, at its spacing, whose slots a new tile in it takes: a normal zone's without. */
  zoneGrid?(zoneId: string): ZoneGrid;
  /** Every zone, on the board: a loose tile keeps clear of them. */
  zones: readonly Rect[];
  /** The board items in the zone (or loose, for undefined), which are in the way too. */
  items(zoneId: string | undefined): readonly Rect[];
}

/**
 * Gives each of `tiles` with no place yet the one the board draws it at, in order: an orchestrator's
 * new agent beside it, in its crew's rows, when it is in its orchestrator's zone; else the first free slot of its zone
 * (`freeTileSlot`); else, loose, a spot clear of the zones and loose tiles from the board's origin. The board slots
 * them so each time it draws, without saving it, so the daemon works out the same places to lay out round them.
 */
export function slotUnplaced<T>(tiles: readonly T[], slotting: Slotting<T>): void {
  const { zoneOf, placeOf } = slotting;
  for (const tile of tiles) {
    if (placeOf(tile) !== undefined) continue;
    const zoneId = zoneOf(tile);
    const siblings = tiles.filter((other) => zoneOf(other) === zoneId && placeOf(other) !== undefined);
    const inTheWay = slotting.items(zoneId);
    const from = slotting.orchestratorOf(tile);
    const orchestrator = from === undefined ? undefined : siblings.find((other) => slotting.agentOf(other) === from);
    const besideIt =
      orchestrator &&
      crewSpot(placeOf(orchestrator)!, [...siblings.map(slotting.footprint), ...inTheWay, ...(zoneId === undefined ? slotting.zones : [])], slotting.footprint(orchestrator).width);
    if (besideIt !== undefined) slotting.place(tile, besideIt);
    else if (zoneId === undefined) slotting.place(tile, freeZoneSpot({ x: 0, y: 0 }, AGENT_TILE_SIZE, [...slotting.zones, ...siblings.map(slotting.rect)]));
    else slotting.place(tile, freeTileSlot(slotting.zoneWidth(zoneId), siblings.map(slotting.rect), AGENT_TILE_SIZE, slotting.zoneGrid?.(zoneId), inTheWay));
  }
}

/** The part of a zone a tile at `spot` takes: itself and the room above it for its subagents. */
export const footprint = (spot: Point): Rect => sizedFootprint(spot, AGENT_TILE_SIZE);

/** The part of a zone a tile of `size` at `spot` takes. */
export function sizedFootprint(spot: Point, size: Size): Rect {
  return { x: spot.x, y: spot.y - PERCH_ROOM, width: size.width, height: size.height + PERCH_ROOM };
}

/** Whether `rect` keeps `gap` (a tile gap without) from every one of `others`. */
export function clearOf(rect: Rect, others: readonly Rect[], gap = TILE_GAP): boolean {
  return others.every(
    (other) =>
      rect.x + rect.width + gap <= other.x + EPSILON ||
      other.x + other.width + gap <= rect.x + EPSILON ||
      rect.y + rect.height + gap <= other.y + EPSILON ||
      other.y + other.height + gap <= rect.y + EPSILON,
  );
}

/** The `tileSlot` slots of `grid` of a zone `size` that are inside it, a tile's top-left no lower than `bottom`. */
function freeSlots(size: Size, bottom: number, grid: ZoneGrid): Point[] {
  const slots: Point[] = [];
  for (let index = 0; index < MAX_SEARCH_STEPS; index++) {
    const slot = tileSlot(index, size.width, grid);
    if (slot.y > bottom + EPSILON) return slots;
    if (slot.x + AGENT_TILE_SIZE.width + grid.gaps.padding <= size.width + EPSILON) slots.push(slot);
  }
  return slots;
}

/**
 * The least a zone `size` can shrink to and still hold `tileCount` tiles laid out by `tileSlot` on its `grid`: its least
 * width at its height, and its least height at its width. `packTiles` can always pack them into that.
 */
export function leastZoneSize(tileCount: number, size: Size, grid: ZoneGrid = NORMAL_GRID): Size {
  if (tileCount === 0) return { width: 0, height: 0 };
  const { width, height } = AGENT_TILE_SIZE;
  const { tile: gap, padding } = grid.gaps;
  const rowsRoom = size.height - 2 * padding - PERCH_ROOM - height - gap;
  const rows = Math.max(1, Math.floor(rowsRoom / grid.row) + 1);
  const perRow = Math.ceil(tileCount / rows);
  return { width: 2 * padding + perRow * width + (perRow - 1) * (grid.column - width), height: zoneHeightFor(tileCount, size.width, grid) };
}

/**
 * Whether `zone` lays its tiles out itself, on shelves or in clusters, drawing them away from where they were saved: a
 * tile's saved place there, outside its free area, says nothing of where it is drawn, so it never sizes the zone.
 */
export const laysOutItsTiles = (zone: Pick<Zone, 'layoutMode'>): boolean => zone.layoutMode === 'shelves' || zone.layoutMode === 'clusters';

/**
 * Whether the tile `key` is in its zone's free area: marked so (`Zone.free`) while the zone has a lanes area of its own.
 */
export function inFreeArea(zone: { lanes?: ZoneLayout | null; free?: readonly string[] }, key: string): boolean {
  // Undefined from a daemon from before zones had lanes areas of their own.
  return zone.lanes !== null && zone.lanes !== undefined && zone.free?.includes(key) === true;
}

/** Where something of a tile's goes when no spot beside the tile is known: its zone's corner, or its board's. */
export const zoneCorner = (tile: { zoneId: string | null; boardId: string }) => ({ zoneId: tile.zoneId, x: 0, y: 0, boardId: tile.boardId });
