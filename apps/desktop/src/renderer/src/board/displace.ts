// Making room round the tiles expanded in place: what an expanded tile would cover is pushed clear of it for as
// long as it is expanded, and goes back when it collapses. View only: the board draws the moved positions, never saves
// them. Pure, so every case is unit-tested.
import type { Rect } from '../geometry';
import type { ExpandedTiles, OverlapsAllowed } from './expanded';
import { boundsOnBoard, isItemNode } from './items/items';
import { isGatheredKind } from '@agent-board/daemon/zone-clean-up';
import { inTopRow } from '@agent-board/daemon/zone-top-row';
import { clearOf, inFreeArea, PERCH_ROOM, SPACING_GAPS, TILE_GAP, ZONE_PADDING } from '@agent-board/daemon/board-layout';
import { drawnZoneSize } from '@agent-board/daemon/protocol';
import { CREW_PADDING } from './crews';
import { tileSizeOf, type TileSizes } from './tile-size';
import { isSessionTile, isZone, type BoardNode } from './tiles';

/** Something an expanded tile may push: a tile, an item or a zone, by its id and where it is. */
export interface Movable {
  id: string;
  rect: Rect;
}

/**
 * Where moves may go, as in a zone: never left of `left` nor above `top` (the zone only grows right and down), and
 * inside `right` and `bottom` if there is room (a zone rearranges its tiles first and grows only when it must).
 */
export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type Direction = 'right' | 'down' | 'left' | 'up';

/** In this order on a tie, so the same layout always moves the same way. */
const DIRECTIONS: readonly Direction[] = ['right', 'down', 'left', 'up'];

/** Slack for positions worked out from fractional ones, px. */
const EPSILON = 1e-6;

/**
 * Where each of `movables` goes so that none is under, or within the gap of, the expanded rects `fixed`. Each one an
 * expanded rect covers is pushed out along its shortest axis, away from it, and pushes whatever it then lands on the
 * same way. Any push that would leave `bounds`, or come back under something, is put right by moving that one to the
 * clear spot nearest where it was. One `kept` that no expanded rect covers is never pushed: what would land on it goes to
 * the clear spot nearest where it was instead. Only the movables that move are in the result, by id.
 */
export function clearOfExpanded(
  fixed: readonly Rect[],
  movables: readonly Movable[],
  bounds?: Bounds,
  kept: (id: string) => boolean = () => false,
): Map<string, { x: number; y: number }> {
  // In reading order, then by id: the same layout, however it is listed, moves the same way.
  const order = movables.toSorted(inReadingOrder);
  const at = new Map(order.map((movable) => [movable.id, movable.rect]));
  const allowed = (rect: Rect) => withinHard(rect, bounds) && withinSoft(rect, bounds);
  let budget = 8 * order.length;
  const stuck = new Set(order.filter((movable) => kept(movable.id) && clearOf(movable.rect, fixed)).map((movable) => movable.id));

  const push = (id: string, from: Rect, direction: Direction): void => {
    if (budget-- <= 0) return;
    const next = { ...at.get(id)!, ...shoved(at.get(id)!, from, direction) };
    if (!allowed(next)) return;
    at.set(id, next);
    for (const other of order) {
      if (other.id !== id && !stuck.has(other.id) && !clearOf(at.get(other.id)!, [next])) push(other.id, next, direction);
    }
  };
  for (const rect of fixed) {
    for (const movable of order) {
      const now = at.get(movable.id)!;
      if (clearOf(now, [rect])) continue;
      const distance = (direction: Direction) => {
        const spot = shoved(now, rect, direction);
        return Math.abs(spot.x - now.x) + Math.abs(spot.y - now.y);
      };
      const direction = DIRECTIONS.filter((option) => allowed({ ...now, ...shoved(now, rect, option) })).toSorted(
        (a, b) => distance(a) - distance(b),
      )[0];
      if (direction !== undefined) push(movable.id, rect, direction);
    }
  }

  // Put right what the pushes left wrong: whatever stays put and is clear first, then the rest, each where it ended up
  // if that is clear, or else at the clear spot nearest where it was.
  const moved = (movable: Movable) => at.get(movable.id) !== movable.rect;
  const movedRects = order.filter(moved).map((movable) => at.get(movable.id)!);
  const stays = (movable: Movable) => stuck.has(movable.id) || (!moved(movable) && clearOf(movable.rect, [...fixed, ...movedRects]));
  const accepted = [...fixed, ...order.filter(stays).map((movable) => movable.rect)];
  const result = new Map<string, { x: number; y: number }>();
  for (const movable of order) {
    if (stays(movable)) continue;
    const now = at.get(movable.id)!;
    const spot = clearOf(now, accepted) && withinHard(now, bounds) && (moved(movable) ? withinSoft(now, bounds) : true) ? now : nearestClear(movable.rect, accepted, bounds);
    accepted.push({ ...movable.rect, ...spot });
    if (spot.x !== movable.rect.x || spot.y !== movable.rect.y) result.set(movable.id, { x: spot.x, y: spot.y });
  }
  return result;
}

/** A tile that has grown: the rect it had compact, and the one it has now, with its top-left kept. */
export interface Grown {
  compact: Rect;
  open: Rect;
}

/**
 * Where `movables` go to make room for the tiles in `grown`: the rows that lie below one move down as whole rows, and
 * the rest of what is right of it moves right as a block, so rows and columns stay whole. A movable is in a row below
 * when its top is past the tile's middle, so a row a little out of line still moves as one, and a tall tile beside it
 * stays in its row. Each block moves by the
 * one shift that takes its nearest member in the way a gap clear of the open tile: the width and height it grew when
 * the layout was made for its compact size, and nothing when it was made for the expanded one (or when none is in the
 * way, so pushing what is already pushed moves nothing more). Every tile is worked out against the same layout, and a
 * movable in the blocks of several moves by the largest of their shifts, not the sum. Only the movables that move are
 * in the result, by id.
 */
export function pushedAside(grown: readonly Grown[], movables: readonly Movable[]): Map<string, { x: number; y: number }> {
  const inTheWay = (block: readonly Movable[], open: Rect) => block.filter(({ rect }) => !clearOf(rect, [open]));
  /** The movables in the block `blockOf` makes, by id, for each of `grown`. */
  const below = (tile: Grown) => new Set(movables.filter(({ rect }) => rect.y >= tile.compact.y + tile.compact.height / 2).map(({ id }) => id));
  const right = (tile: Grown) => {
    const down = below(tile);
    return new Set(movables.filter(({ id, rect }) => !down.has(id) && rect.x >= tile.compact.x + tile.compact.width - EPSILON).map(({ id }) => id));
  };
  /** The largest shift along `axis` of the blocks, by id, with the nearest member in the way judged in `layout`. */
  const largest = (layout: readonly Movable[], axis: 'x' | 'y', blockOf: (tile: Grown) => ReadonlySet<string>) => {
    const shifts = new Map<string, number>();
    for (const tile of grown) {
      const ids = blockOf(tile);
      const nearest = inTheWay(layout.filter(({ id }) => ids.has(id)), tile.open);
      if (nearest.length === 0) continue;
      const edge = axis === 'x' ? tile.open.x + tile.open.width : tile.open.y + tile.open.height;
      const by = Math.max(0, edge + TILE_GAP - Math.min(...nearest.map(({ rect }) => rect[axis])));
      if (by > 0) for (const id of ids) shifts.set(id, Math.max(shifts.get(id) ?? 0, by));
    }
    return shifts;
  };
  // Who is in each block is judged where the movables are, as is the room the rows below need. What is right of a tile
  // is then judged with those rows moved, so a tile that has gone down beside another expanded one is seen there.
  const down = largest(movables, 'y', below);
  const lowered = movables.map(({ id, rect }) => ({ id, rect: { ...rect, y: rect.y + (down.get(id) ?? 0) } }));
  const aside = largest(lowered, 'x', right);
  return new Map(
    lowered.flatMap(({ id, rect }, index) => {
      const x = rect.x + (aside.get(id) ?? 0);
      return x === movables[index]!.rect.x && rect.y === movables[index]!.rect.y ? [] : [[id, { x, y: rect.y }] as const];
    }),
  );
}

/** By top, then left, then id: so the same layout, however it is listed, moves the same way. */
const inReadingOrder = (a: Movable, b: Movable) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** What may overlap the node `id`, by id: the tile it was dropped onto, or that was dropped onto it. */
type Partner = (id: string) => readonly string[];

const noPartner: Partner = () => [];

/** Who each tile in `overlaps` may overlap: the tile it was dropped onto, and the other way round. */
function partnerOf(overlaps: OverlapsAllowed): Partner {
  if (overlaps.size === 0) return noPartner;
  const reverse = new Map([...overlaps].map(([dropped, onto]) => [onto, dropped]));
  return (id) => {
    const partner = overlaps.get(id) ?? reverse.get(id);
    return partner === undefined ? [] : [partner];
  };
}

/**
 * Where each of `rects` goes so that none is under, or within the gap of, another, but for a tile and its `partner`:
 * the `anchored` ones stay where they are, then each of the rest, in reading order, stays if it is clear of those
 * before it, or else goes to the clear spot nearest where it was, inside the hard `bounds` (and the soft ones if there
 * is room). Expanded tiles, and the zones grown round them, are kept apart so. Never by which is in front, so bringing
 * one forward moves nothing. Only the ones that move are in the result, by id.
 */
export function apart(
  rects: readonly Movable[],
  bounds?: Bounds,
  anchored: ReadonlySet<string> = new Set(),
  partner: Partner = noPartner,
): Map<string, { x: number; y: number }> {
  const order = rects.toSorted((a, b) => Number(anchored.has(b.id)) - Number(anchored.has(a.id)) || inReadingOrder(a, b));
  const accepted: Movable[] = [];
  const result = new Map<string, { x: number; y: number }>();
  for (const { id, rect } of order) {
    const others = accepted.filter((other) => !partner(id).includes(other.id)).map((other) => other.rect);
    const spot = anchored.has(id) || clearOf(rect, others) ? rect : nearestClear(rect, others, bounds);
    accepted.push({ id, rect: { ...rect, x: spot.x, y: spot.y } });
    if (spot.x !== rect.x || spot.y !== rect.y) result.set(id, { x: spot.x, y: spot.y });
  }
  return result;
}

/**
 * Where `movables` go to make room for one tile (`id`) grown in place, on a board with no zones or crews (a huddle's own
 * board): pushed aside as rows and columns, then whatever is still in its way moved clear, as the main board does.
 */
export function roomFor(id: string, grown: Grown, movables: readonly Movable[]): Map<string, { x: number; y: number }> {
  return clearOfFixed([{ id, rect: grown.open }], movables, undefined, noPartner, (each) => (each === id ? grown.compact : undefined));
}

/**
 * `clearOfExpanded`, but each movable whose `partner` is one of the `fixed` rects (it was dropped onto that one, or
 * that one onto it) is left free to overlap that one only: moved, after the others, clear of everything else. Where
 * `compactOf` says what a fixed rect grew from, its neighbours are first pushed aside as blocks (`pushedAside`), and
 * only what is still in the way after that is moved clear one by one.
 */
function clearOfFixed(
  fixed: readonly Movable[],
  movables: readonly Movable[],
  bounds: Bounds | undefined,
  partner: Partner,
  compactOf: (id: string) => Rect | undefined = () => undefined,
  gridsOf: (grown: readonly Grown[], movables: readonly Movable[]) => readonly Grid[] = (grown, movables) => [{ grown, movables }],
  kept: (id: string) => boolean = () => false,
) {
  const exempt = (movable: Movable) => fixed.some((rect) => partner(movable.id).includes(rect.id));
  const grown = fixed.flatMap((rect) => {
    const compact = compactOf(rect.id);
    return compact === undefined ? [] : [{ compact, open: rect.rect }];
  });
  const free = movables.filter((movable) => !exempt(movable));
  // Each grid is pushed on its own; a tile in several moves by the largest of their shifts.
  const shifts = new Map<string, { x: number; y: number }>();
  for (const grid of gridsOf(grown, free)) {
    const before = new Map(grid.movables.map(({ id, rect }) => [id, rect]));
    for (const [id, spot] of pushedAside(grid.grown, grid.movables)) {
      const from = before.get(id)!;
      const now = shifts.get(id) ?? { x: 0, y: 0 };
      shifts.set(id, { x: Math.max(now.x, spot.x - from.x), y: Math.max(now.y, spot.y - from.y) });
    }
  }
  for (const [id, by] of shifts) {
    const from = free.find((movable) => movable.id === id)!.rect;
    shifts.set(id, { x: from.x + by.x, y: from.y + by.y });
  }
  const pushed = free.map((movable) => (shifts.has(movable.id) ? { id: movable.id, rect: { ...movable.rect, ...shifts.get(movable.id)! } } : movable));
  const moves = clearOfExpanded(
    fixed.map((rect) => rect.rect),
    pushed,
    bounds,
    kept,
  );
  const original = new Map(movables.map((movable) => [movable.id, movable.rect]));
  const result = new Map<string, { x: number; y: number }>();
  // A block pushed aside may land on tiles that stayed (beside a tall one, in a sparse row): those that were pushed
  // give way to everything that was not, the rest keeping their place.
  const settled = new Map(pushed.map(({ id, rect }) => [id, { ...rect, ...moves.get(id) }]));
  if (shifts.size > 0) {
    const unpushed = new Set([...fixed.map(({ id }) => id), ...free.filter(({ id }) => !shifts.has(id)).map(({ id }) => id)]);
    const together = [...fixed, ...[...settled].map(([id, rect]) => ({ id, rect }))];
    for (const [id, spot] of apart(together, bounds, unpushed, partner)) settled.set(id, { ...settled.get(id)!, ...spot });
  }
  for (const { id } of pushed) {
    const spot = settled.get(id)!;
    const first = original.get(id)!;
    if (spot.x !== first.x || spot.y !== first.y) result.set(id, { x: spot.x, y: spot.y });
  }
  const placed = (movable: Movable): Rect => ({ ...movable.rect, ...result.get(movable.id) });
  for (const movable of movables.filter(exempt).toSorted(inReadingOrder)) {
    const others = [
      ...fixed.filter((rect) => !partner(movable.id).includes(rect.id)).map((rect) => rect.rect),
      ...movables.filter((other) => other !== movable).map(placed),
    ];
    const own = clearOfExpanded(others, [movable], bounds).get(movable.id);
    if (own !== undefined) result.set(movable.id, own);
  }
  return result;
}

/**
 * `moves` (where `clearOfFixed` puts `movables`), with each one they put past the soft `bounds` moved instead to the clear
 * spot nearest where it was, inside them if there is one: clear of `fixed`, of what stays, and of what went before it,
 * in reading order. The ones `kept` (dropped onto a tile) stay where `moves` has them. `moves` itself if none is past.
 */
function intoEmptySpace(
  fixed: readonly Rect[],
  movables: readonly Movable[],
  moves: Map<string, { x: number; y: number }>,
  bounds: Bounds,
  kept: (id: string) => boolean,
): Map<string, { x: number; y: number }> {
  const placed = movables.map(({ id, rect }) => ({ id, rect, now: { ...rect, ...moves.get(id) } }));
  const past = placed.filter(({ id, now }) => !kept(id) && !withinSoft(now, bounds));
  if (past.length === 0) return moves;
  const accepted = [...fixed, ...placed.filter((entry) => !past.includes(entry)).map(({ now }) => now)];
  const result = new Map(moves);
  for (const { id, rect } of past.toSorted(inReadingOrder)) {
    const spot = nearestClear(rect, accepted, bounds);
    accepted.push({ ...rect, ...spot });
    if (spot.x === rect.x && spot.y === rect.y) result.delete(id);
    else result.set(id, spot);
  }
  return result;
}

/** How near a loose tile must be to the tile expanded, or to a neighbour of it, to be part of its grid, px. */
const GRID_REACH = 2 * TILE_GAP;

/** Expanded tiles and the movables that make up the grid they are pushed in. */
interface Grid {
  grown: readonly Grown[];
  movables: readonly Movable[];
}

/**
 * The grids of the expanded tiles on the bare board, from the movables that are `gridded` (tiles: not zones, notes or
 * other items). A tile's grid is those within `GRID_REACH` of its compact rect, or of another such movable. Tiles whose
 * grids meet share one, so they are pushed together as in a zone (column C once, not twice); grids that don't meet are
 * pushed apart from each other, so an expanded tile moves nothing but its own neighbours.
 */
function looseGrids(gridded: (movable: Movable) => boolean) {
  return (grown: readonly Grown[], movables: readonly Movable[]): Grid[] => {
    const near = (a: Rect, b: Rect) =>
      a.x < b.x + b.width + GRID_REACH && b.x < a.x + a.width + GRID_REACH && a.y < b.y + b.height + GRID_REACH && b.y < a.y + a.height + GRID_REACH;
    const candidates = movables.filter(gridded);
    const gridOf = (tile: Grown) => {
      const grid = new Set<Movable>();
      let frontier: Rect[] = [tile.compact];
      while (frontier.length > 0) {
        const found = candidates.filter((movable) => !grid.has(movable) && frontier.some((rect) => near(rect, movable.rect)));
        for (const movable of found) grid.add(movable);
        frontier = found.map((movable) => movable.rect);
      }
      return grid;
    };
    const groups: { grown: Grown[]; members: Set<Movable> }[] = [];
    for (const tile of grown) {
      const members = gridOf(tile);
      const meeting = groups.filter((group) => [...members].some((movable) => group.members.has(movable)) || group.grown.some((other) => near(other.compact, tile.compact)));
      const merged = { grown: [tile, ...meeting.flatMap((group) => group.grown)], members: new Set([...members, ...meeting.flatMap((group) => [...group.members])]) };
      for (const group of meeting) groups.splice(groups.indexOf(group), 1);
      groups.push(merged);
    }
    return groups.map((group) => ({ grown: group.grown, movables: candidates.filter((movable) => group.members.has(movable)) }));
  };
}

/** Where `rect` goes to be pushed `direction` until it is a gap clear of `from`. */
function shoved(rect: Rect, from: Rect, direction: Direction): { x: number; y: number } {
  switch (direction) {
    case 'right':
      return { x: from.x + from.width + TILE_GAP, y: rect.y };
    case 'left':
      return { x: from.x - TILE_GAP - rect.width, y: rect.y };
    case 'down':
      return { x: rect.x, y: from.y + from.height + TILE_GAP };
    case 'up':
      return { x: rect.x, y: from.y - TILE_GAP - rect.height };
  }
}

const withinHard = (rect: Rect, bounds: Bounds | undefined) =>
  bounds === undefined || (rect.x >= bounds.left - EPSILON && rect.y >= bounds.top - EPSILON);

const withinSoft = (rect: Rect, bounds: Bounds | undefined) =>
  bounds === undefined || (rect.x + rect.width <= bounds.right + EPSILON && rect.y + rect.height <= bounds.bottom + EPSILON);

/**
 * The spot nearest `rect` where it is a gap clear of `taken` and inside the hard `bounds`: inside the soft ones if any
 * such spot is. Tried straight across or straight up and down from it first, against the edges of what is taken;
 * within bounds, also any spot against those edges. Going right past everything is always clear (and, within bounds,
 * below everything too, for one hanging over their top or left), so there is one.
 */
function nearestClear(rect: Rect, taken: readonly Rect[], bounds: Bounds | undefined): { x: number; y: number } {
  const xs = [
    ...(bounds === undefined ? [] : [bounds.left, bounds.right - rect.width]),
    ...taken.flatMap((other) => [other.x - TILE_GAP - rect.width, other.x + other.width + TILE_GAP]),
  ];
  const ys = [
    ...(bounds === undefined ? [] : [bounds.top, bounds.bottom - rect.height]),
    ...taken.flatMap((other) => [other.y - TILE_GAP - rect.height, other.y + other.height + TILE_GAP]),
  ];
  const across = [...xs.map((x) => ({ x, y: rect.y })), ...ys.map((y) => ({ x: rect.x, y }))];
  const anywhere = bounds === undefined ? [] : xs.flatMap((x) => ys.map((y) => ({ x, y })));
  const fits = (spot: { x: number; y: number }) => withinHard({ ...rect, ...spot }, bounds) && clearOf({ ...rect, ...spot }, taken);
  const distance = (spot: { x: number; y: number }) => Math.hypot(spot.x - rect.x, spot.y - rect.y);
  const nearest = (spots: { x: number; y: number }[]) =>
    spots
      .filter(fits)
      .toSorted((a, b) => distance(a) - distance(b) || a.y - b.y || a.x - b.x)
      .at(0);
  const inside = (spots: { x: number; y: number }[]) => spots.filter((spot) => withinSoft({ ...rect, ...spot }, bounds));
  return nearest(inside(across)) ?? nearest(inside(anywhere)) ?? nearest([...across, ...anywhere])!;
}

/**
 * Where each node was drawn as the drag or resize under way began (`at`), with where its node was then (`from`), and a
 * grown zone's size then (`size`), by id: only the ones drawn otherwise than their node. While the change goes on, each
 * stays drawn there unless the change moves it, and a zone no smaller, so starting a drag or a resize moves nothing; the
 * ones the change runs into make way from there.
 */
export type Held = ReadonlyMap<string, { from: { x: number; y: number }; at: { x: number; y: number }; size?: { width: number; height: number } }>;

/** What `displaced` holds while a change is under way: where each of `nodes` is drawn in `shown`, and how big, if otherwise. */
export function heldFrom(nodes: readonly BoardNode[], shown: readonly BoardNode[]): Held {
  const drawn = new Map(shown.map((node) => [node.id, node]));
  const held = new Map<string, { from: { x: number; y: number }; at: { x: number; y: number }; size?: { width: number; height: number } }>();
  for (const node of nodes) {
    const was = drawn.get(node.id);
    if (was === undefined) continue;
    const moved = was.position.x !== node.position.x || was.position.y !== node.position.y;
    const grown = was.width !== node.width || was.height !== node.height;
    if (!moved && !grown) continue;
    held.set(node.id, { from: node.position, at: was.position, ...(grown && { size: { width: was.width ?? 0, height: was.height ?? 0 } }) });
  }
  return held;
}

/**
 * `nodes` as the board draws them with `expanded` open: the expanded tiles kept apart, and the tiles, items and zones an
 * expanded tile would cover moved clear of it. In a zone, its expanded tiles are kept apart, then its own tiles and
 * items are moved within it, the zone growing right and down only if they don't fit; then on the board the loose
 * expanded tiles and the zones they are in are kept apart, and whatever else is loose, zones too, is moved clear of them.
 * A tile in `overlaps` and the tile it was dropped onto are left free to overlap each other, and only each other.
 * While a drag or resize is under way, everything starts from where it was drawn as it began (`held`): what is resized,
 * or the zone it is in, keeps its place and the rest make way as it grows; what is dragged stays under the pointer and
 * moves nothing out of its way, so it can be dropped onto a tile (only its zone grows to hold it). A zone grown is marked `grown`. Nodes that don't move are the same objects; `nodes` is
 * unchanged.
 * Each of `crews` (the tiles of a crew frame, by node id) moves as one, its frame with it, by one shift that keeps its
 * layout, unless one of them is expanded, changing or dropped onto a tile (`overlaps`), when each moves on its own.
 * `compactSizes` are the sizes compact tiles were resized to (an expanded tile grows from its own).
 * A tile in `pinned` (pinned expanded) keeps its place, and so does the zone it is in: the other expanded tiles go round it.
 * A tile in `putDown` (the user put it down while these tiles are open) is saved where it was drawn, the push already in
 * it: it is moved only if an expanded tile is in its way, never with its row or column, so it stays where it was put.
 * Anything read here from a node must be in `geometryKey`: `useDisplaced` lays out again only when that key changes.
 */
export function displaced(
  nodes: BoardNode[],
  expanded: ExpandedTiles,
  overlaps: OverlapsAllowed = new Map(),
  held: Held = new Map(),
  crews: readonly (readonly string[])[] = [],
  compactSizes: TileSizes = {},
  pinned: ReadonlySet<string> = new Set(),
  putDown: ReadonlySet<string> = new Set(),
): BoardNode[] {
  if (expanded.length === 0) return nodes;
  const open = new Map(expanded.map((entry) => [entry.id, entry]));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  // A folded zone is drawn as its chip, with nothing of what is in it: an expanded tile in it is out of sight and moves
  // nothing, and the zone takes only its chip's room.
  const folded = new Set(nodes.filter((node) => isZone(node) && node.data.zone.folded).map((node) => node.id));
  const openNodes = nodes.filter((node) => open.has(node.id) && (node.parentId === undefined || !folded.has(node.parentId)));
  if (openNodes.length === 0) return nodes;
  const partner = partnerOf(overlaps);
  const changing = (node: BoardNode) => node.dragging === true || node.resizing === true;
  // A zone's clocks, queues and to-do lists in its top row stay where they are: expanded tiles go round them.
  const zones = new Map(nodes.filter(isZone).map((node) => [node.id, node.data.zone]));
  const inRow = (node: BoardNode) => {
    const zone = node.parentId === undefined ? undefined : zones.get(node.parentId);
    return zone !== undefined && isItemNode(node) && inTopRow(zone, node.data.item);
  };
  const movable = (node: BoardNode) => !open.has(node.id) && !changing(node) && !inRow(node);
  const sizeOf = (node: BoardNode) =>
    isZone(node) && folded.has(node.id) ? drawnZoneSize(node.data.zone) : { width: node.width ?? node.measured?.width ?? 0, height: node.height ?? node.measured?.height ?? 0 };
  const positions = new Map<string, { x: number; y: number }>();
  const sizes = new Map<string, { width: number; height: number }>();
  /** Of each zone being resized, the least size that holds its expanded tiles and the tiles pushed aside of them: its handles go no smaller. */
  const least = new Map<string, { width: number; height: number }>();
  // Where each node was drawn as the change under way began, unless the change has moved it since.
  for (const node of nodes) {
    const was = held.get(node.id);
    if (was !== undefined && node.position.x === was.from.x && node.position.y === was.from.y) positions.set(node.id, was.at);
  }
  const at = (node: BoardNode) => positions.get(node.id) ?? node.position;
  // An expanded tile at its size, or at each step of a resize under way, so what it would cover moves as it is
  // dragged; a compact tile with the room above it for its subagents.
  const rectOf = (node: BoardNode): Rect => {
    const entry = open.get(node.id);
    if (entry !== undefined) return { ...at(node), ...(node.resizing === true ? sizeOf(node) : { width: entry.width, height: entry.height }) };
    const rect = { ...at(node), ...sizeOf(node) };
    return isSessionTile(node) ? perched(rect) : boundsOnBoard(node, rect);
  };
  /** The tiles of each block moved as one, by the id it moves by. */
  const blockTiles = new Map<string, readonly BoardNode[]>();
  /** Whether a movable is a tile: what the rows and columns pushed aside are made of, never zones, notes or other items. */
  const isTile = (id: string) => {
    const node = byId.get(id);
    return node !== undefined && isSessionTile(node);
  };
  /** Whether a movable is a note or doc that stays with its agent's tile: gathered by a Clean up, never put by hand. */
  const gathered = (id: string) => {
    const node = byId.get(id);
    return node !== undefined && isItemNode(node) && isGatheredKind(node.data.item.kind) && node.data.item.data.placedByHand !== true;
  };
  /** Whether a movable was put down by the user while these tiles are open: a tile, or a crew frame with one of them. */
  const wasPutDown = (id: string) => putDown.has(id) || (blockTiles.get(id)?.some((node) => putDown.has(node.id)) ?? false);
  const move = (moves: Map<string, { x: number; y: number }>, movables: readonly Movable[]) => {
    for (const { id, rect } of movables) {
      const spot = moves.get(id);
      if (spot === undefined) continue;
      for (const node of blockTiles.get(id) ?? [byId.get(id)!]) {
        const from = at(node);
        positions.set(node.id, { x: from.x + spot.x - rect.x, y: from.y + spot.y - rect.y });
      }
    }
  };
  /** Expanded tiles, with the room above them for their subagents, to keep apart: not one being dragged. */
  const toKeepApart = (open: readonly BoardNode[]) =>
    open.filter((node) => node.dragging !== true).map((node) => ({ id: node.id, rect: perched(rectOf(node)) }));

  // In each zone holding an expanded tile: its expanded tiles apart, then its own tiles and items, within it.
  const parents = [...new Set(openNodes.map((node) => node.parentId))].flatMap((id) => {
    const parent = id === undefined ? undefined : byId.get(id);
    return parent === undefined ? [] : [parent];
  });
  for (const parent of parents) {
    // Its spacing's padding and tile gap: a group of an expanded tile's (no zone) keeps a normal zone's.
    const { padding, tile: gap, lane } = isZone(parent) ? SPACING_GAPS[parent.data.zone.spacing] : { padding: ZONE_PADDING, tile: TILE_GAP, lane: 0 };
    // Grown, as `withTiles` grows a zone, right and down to hold `rects` (relative to it).
    const holding = (size: { width: number; height: number }, rects: readonly Rect[]) => ({
      width: Math.max(size.width, ...rects.map((rect) => rect.x + rect.width + padding)),
      height: Math.max(size.height, ...rects.map((rect) => rect.y + rect.height + gap + padding)),
    });
    const children = nodes.filter((node) => node.parentId === parent.id);
    const size = sizeOf(parent);
    const inside = { left: padding, top: padding, right: size.width - padding, bottom: size.height - padding };
    // A zone on shelves or in clusters draws its tiles where its layout puts them, its expanded ones at their expanded
    // size, and grows round them itself: only the tiles in its free area are where they were saved, to hold it here.
    const laidOut = (node: BoardNode) =>
      isZone(parent) && (parent.data.zone.layoutMode === 'clusters' || parent.data.zone.layoutMode === 'shelves') && !inFreeArea(parent.data.zone, node.id);
    const openChildren = children.filter((node) => open.has(node.id) && !laidOut(node));
    if (openChildren.length === 0) continue;
    const resizing = new Set(openChildren.filter((node) => node.resizing === true || pinned.has(node.id)).map((node) => node.id));
    const apartInZone = toKeepApart(openChildren);
    const row = children.filter((node) => inRow(node) && !changing(node)).map((node) => ({ id: node.id, rect: rectOf(node) }));
    // Where each expanded tile was before the zone kept them apart: its neighbours are sorted into blocks from there.
    const placed = new Map(openChildren.map((node) => [node.id, at(node)]));
    move(apart([...row, ...apartInZone], inside, new Set([...resizing, ...row.map(({ id }) => id)]), partner), apartInZone);
    // First grown to hold the expanded tiles themselves; then its own tiles and items rearranged in that, and grown
    // further only for what had to go past its edges.
    // One being dragged grows it, but moves nothing out of its way until it is dropped: it may be dropped onto a tile.
    const room = holding(size, openChildren.map(rectOf));
    if (parent.resizing === true && isZone(parent)) least.set(parent.id, holding({ width: 0, height: 0 }, openChildren.map(rectOf)));
    const opened = openChildren.filter((node) => node.dragging !== true).map((node) => ({ id: node.id, rect: rectOf(node) }));
    // A tile the user put down clear of the expanded tiles stays put, and the others make way for it: one pushed
    // aside before it was put down, now back in its own place, never lands on it.
    const settled = children
      .filter((node) => putDown.has(node.id) && movable(node) && clearOf(rectOf(node), opened.map(({ rect }) => rect)))
      .map((node) => ({ id: node.id, rect: rectOf(node) }));
    const fixed = [...opened, ...row, ...settled];
    // A crew frame's tiles as one, the frame round them, unless one of them is expanded, changing or dropped onto a tile.
    const together = crews.flatMap((ids, index) => {
      const tiles = children.filter((node) => ids.includes(node.id));
      return tiles.length === ids.length && tiles.every((node) => movable(node) && partner(node.id).length === 0) ? [{ id: `\0block ${parent.id} ${index}`, tiles }] : [];
    });
    const inBlock = new Set(together.flatMap(({ tiles }) => tiles.map((node) => node.id)));
    for (const { id, tiles } of together) blockTiles.set(id, tiles);
    const movables = [
      ...children.filter((node) => movable(node) && !inBlock.has(node.id) && !settled.some(({ id }) => id === node.id)).map((node) => ({ id: node.id, rect: rectOf(node) })),
      ...together.map(({ id, tiles }) => ({ id, rect: framed(tiles.map(rectOf)) })),
    ];
    // What an expanded tile grew from: its neighbours are pushed aside as blocks, right and down, before any is moved clear alone.
    const compact = (id: string): Rect | undefined => {
      const node = byId.get(id);
      return node === undefined || !open.has(id) ? undefined : { ...(placed.get(id) ?? at(node)), ...tileSizeOf(compactSizes, id) };
    };
    const bounds = { ...inside, right: room.width - padding, bottom: room.height - padding };
    // Only its tiles, crew frames and the notes and docs gathered to them are pushed as rows and columns. Any other
    // item (a queue, a to-do list, one the user put down) moves only if the expanded tile is in its way, so one put down
    // clear of it is drawn where it was put, and the tiles pushed make way for it.
    // So is a tile the user put down while the tile is open: it was saved where it was drawn, pushed already.
    const gridded = (id: string) => !wasPutDown(id) && (blockTiles.has(id) || isTile(id) || gathered(id));
    const zoneGrid = (grown: readonly Grown[], all: readonly Movable[]): Grid[] => [{ grown, movables: all.filter((each) => gridded(each.id)) }];
    // What moves goes under the top row, where the zone's tiles start: never into the room beside the row's items. A
    // tile's rect holds its character's perch above it, so the bound is that much higher than the tile itself.
    const underRow = row.length === 0 ? bounds : { ...bounds, top: Math.max(bounds.top, ...row.map(({ rect }) => rect.y + rect.height + lane - PERCH_ROOM)) };
    const pushed = clearOfFixed(fixed, movables, underRow, partner, compact, zoneGrid, (id) => !gridded(id));
    // What the blocks pushed past its edges goes into its empty space first, if that grows it less: it grows only by
    // what still doesn't fit, and neither wider nor taller than the blocks alone would grow it.
    const movedBy = (moves: Map<string, { x: number; y: number }>) =>
      movables.filter(({ id }) => moves.has(id)).map(({ id, rect }) => ({ ...rect, ...moves.get(id)! }));
    const filled = intoEmptySpace(fixed.map(({ rect }) => rect), movables, pushed, underRow, (id) => partner(id).length > 0);
    const byBlocks = holding(room, movedBy(pushed));
    const byFilling = holding(room, movedBy(filled));
    const smaller =
      byFilling.width <= byBlocks.width + EPSILON &&
      byFilling.height <= byBlocks.height + EPSILON &&
      (byFilling.width < byBlocks.width - EPSILON || byFilling.height < byBlocks.height - EPSILON);
    const moves = filled !== pushed && smaller ? filled : pushed;
    move(moves, movables);
    // No smaller than it was drawn as a change under way began: what is dragged out of it doesn't shrink it meanwhile.
    const was = parent.resizing === true ? undefined : held.get(parent.id)?.size;
    const moved = movedBy(moves);
    // Being resized, it holds the tiles pushed aside of its expanded tiles too, where they are pushed at this size.
    const holds = least.get(parent.id);
    if (holds !== undefined) least.set(parent.id, holding(holds, moved));
    const grown = holding(was === undefined ? room : { width: Math.max(room.width, was.width), height: Math.max(room.height, was.height) }, moved);
    if (grown.width !== size.width || grown.height !== size.height) sizes.set(parent.id, grown);
  }

  // On the board: the loose expanded tiles and the zones they are in apart, then everything else loose clear of them.
  // A zone changing, or with an expanded tile in it changing, keeps its place; the others make way.
  const zoneRect = (zone: BoardNode): Rect => ({ ...at(zone), ...(sizes.get(zone.id) ?? sizeOf(zone)) });
  const looseOpen = openNodes.filter((node) => node.parentId === undefined);
  const blocks = [...toKeepApart(looseOpen), ...parents.map((parent) => ({ id: parent.id, rect: zoneRect(parent) }))];
  const anchored = new Set([
    ...looseOpen.filter((node) => node.resizing === true || pinned.has(node.id)).map((node) => node.id),
    ...parents
      .filter((parent) => changing(parent) || openNodes.some((node) => node.parentId === parent.id && (changing(node) || pinned.has(node.id))))
      .map((parent) => parent.id),
  ]);
  // On the board, a loose tile dropped onto one in a zone may overlap that zone too, and the zone it.
  const zoneOf = (id: string) => byId.get(id)?.parentId;
  const onBoard: Partner = (id) => {
    const own = partner(id);
    if (own.length > 0) return [...own, ...own.flatMap((other) => (byId.get(id)?.parentId === undefined ? (zoneOf(other) ?? []) : []))];
    return nodes.filter((node) => node.parentId === undefined && partner(node.id).some((other) => zoneOf(other) === id)).map((node) => node.id);
  };
  // Where each loose expanded tile was before they were kept apart: its neighbours are sorted into blocks from there.
  const placedLoose = new Map(looseOpen.map((node) => [node.id, at(node)]));
  move(apart(blocks, undefined, anchored, onBoard), blocks);
  const absolute = (node: BoardNode): Rect => {
    const parent = node.parentId === undefined ? undefined : byId.get(node.parentId);
    const rect = rectOf(node);
    return parent === undefined ? rect : { ...rect, x: rect.x + at(parent).x, y: rect.y + at(parent).y };
  };
  const fixed = [
    ...openNodes.filter((node) => node.dragging !== true).map((node) => ({ id: node.id, rect: absolute(node) })),
    ...parents.map((parent) => ({ id: parent.id, rect: zoneRect(parent) })),
  ];
  const loose = nodes
    .filter((node) => node.parentId === undefined && movable(node) && !parents.includes(node))
    .map((node) => ({ id: node.id, rect: rectOf(node) }));
  // What a loose expanded tile grew from: the loose tiles round it are pushed aside as blocks, as in a zone.
  const looseCompact = (id: string): Rect | undefined => {
    const node = byId.get(id);
    const place = placedLoose.get(id);
    return node === undefined || place === undefined ? undefined : { ...place, ...tileSizeOf(compactSizes, id) };
  };
  move(
    clearOfFixed(fixed, loose, undefined, onBoard, looseCompact, looseGrids((movable) => isTile(movable.id) && !wasPutDown(movable.id)), wasPutDown),
    loose,
  );

  const changed = (node: BoardNode) => {
    const position = positions.get(node.id);
    return position !== undefined && (position.x !== node.position.x || position.y !== node.position.y);
  };
  if (!nodes.some(changed) && sizes.size === 0 && least.size === 0) return nodes;
  return nodes.map((node) => {
    const position = changed(node) ? positions.get(node.id) : undefined;
    const size = sizes.get(node.id);
    const holds = least.get(node.id);
    if (position === undefined && size === undefined && holds === undefined) return node;
    // A grown zone says so: its edges follow the expanded tile, so they are no snap target.
    const data = isZone(node) ? { data: { ...node.data, ...(size !== undefined && { grown: true as const }), ...(holds !== undefined && { holds }) } } : {};
    return { ...node, ...(position && { position }), ...size, ...data } as BoardNode;
  });
}

/**
 * Everything of `nodes` that `displaced` reads, as one string: their order, ids, kinds, zones, places, sizes and the
 * drags and resizes under way, and of a zone its fold, size and spacing, of an item its kind, its turn and whether it was
 * put by hand. Two boards with the same key are laid out the same, so a node's text or status changing lays nothing out.
 */
export function geometryKey(nodes: readonly BoardNode[]): string {
  return nodes
    .map((node) => {
      const own = isZone(node)
        ? `${node.data.zone.folded}|${node.data.zone.width}|${node.data.zone.height}|${node.data.zone.spacing}|${node.data.zone.layoutMode}|${node.data.zone.free?.join(',') ?? ''}`
        : isItemNode(node)
          ? `${node.data.item.kind}|${node.data.item.rotation}|${node.data.item.data.placedByHand === true}`
          : '';
      return [
        node.id,
        node.type,
        node.parentId,
        node.position.x,
        node.position.y,
        node.width,
        node.height,
        node.measured?.width,
        node.measured?.height,
        node.dragging === true,
        node.resizing === true,
        own,
      ].join('|');
    })
    .join('\n');
}

/**
 * `displaced(previous)` (`shown`) moved onto `nodes`, which have the same `geometryKey` as `previous`: each node moved
 * there is moved the same way here, with its own data. Nodes that don't move are `nodes`' own objects.
 */
export function redisplaced(nodes: BoardNode[], previous: readonly BoardNode[], shown: readonly BoardNode[]): BoardNode[] {
  if (shown === previous) return nodes;
  return nodes.map((node, index) => {
    const was = previous[index]!;
    const now = shown[index]!;
    if (now === was) return node;
    // What `displaced` told a zone: that it is grown, and while it is resized, what holds its expanded tiles.
    const told = now.data !== was.data && isZone(now) ? { data: { ...node.data, ...(now.data.grown && { grown: true as const }), ...(now.data.holds && { holds: now.data.holds }) } } : {};
    return { ...node, position: now.position, width: now.width, height: now.height, ...told } as BoardNode;
  });
}

/** What a crew frame round `rects` (tiles with the room above them) takes: they and the frame's padding. */
function framed(rects: readonly Rect[]): Rect {
  const left = Math.min(...rects.map((rect) => rect.x)) - CREW_PADDING;
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width)) + CREW_PADDING;
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height)) + CREW_PADDING;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** `rect` with the room above it for a tile's subagents. */
const perched = (rect: Rect): Rect => ({ ...rect, y: rect.y - PERCH_ROOM, height: rect.height + PERCH_ROOM });

/**
 * The session tile that the session tile `id`, just dropped where it is in `nodes`, lies over, one of the two expanded:
 * dragged there, so the board lets the two overlap (`displaced`'s `overlaps`). Over several, an expanded one, then the
 * one it covers most, then the first by id. Undefined if it lies over none.
 */
export function droppedOnto(nodes: readonly BoardNode[], id: string, expanded: ExpandedTiles): string | undefined {
  const open = new Map(expanded.map((entry) => [entry.id, entry]));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const rectOf = (node: BoardNode): Rect => {
    const parent = node.parentId === undefined ? undefined : byId.get(node.parentId);
    const entry = open.get(node.id);
    const size = entry ?? { width: node.width ?? node.measured?.width ?? 0, height: node.height ?? node.measured?.height ?? 0 };
    return { x: node.position.x + (parent?.position.x ?? 0), y: node.position.y + (parent?.position.y ?? 0), width: size.width, height: size.height };
  };
  const dropped = byId.get(id);
  if (dropped === undefined || !isSessionTile(dropped)) return undefined;
  const rect = rectOf(dropped);
  const under = nodes
    .filter((other) => other.id !== id && isSessionTile(other) && (open.has(id) || open.has(other.id)))
    .map((other) => ({ id: other.id, open: open.has(other.id), area: overlapArea(rect, rectOf(other)) }))
    .filter((other) => other.area > 0);
  return under.toSorted((a, b) => Number(b.open) - Number(a.open) || b.area - a.area || (a.id < b.id ? -1 : 1)).at(0)?.id;
}

/** How much of `a` and `b` is the same place. */
const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
