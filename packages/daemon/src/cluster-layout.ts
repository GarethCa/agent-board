// A zone in clusters (`Zone.layoutMode` `clusters`): each unit of work's tiles drawn together as one block, in the
// cluster style the settings choose for every such zone (`ClusterStyle`), under the head row its shelves have too.
// Islands hug their tiles and stay where the user puts them; a grid packs blocks in rows by status round the ones the
// user pinned. Only where things are drawn: no tile's saved place is read or written. What the user placed is the
// zone's own (`Zone.clusterPlaces`), read here and made by the drops below. Pure and deterministic, so the same board
// always draws the same way, whatever order it is listed in.
import { AGENT_TILE_SIZE, CHIP_SIZE, PERCH_ROOM, tileSizeKey, zoneGrid, type Point, type Size } from './board-layout.ts';
import { DEFAULT_ZONE_SIZE, NO_CLUSTER_PLACES, type ClusterPlace, type ClusterPlaces, type ClusterSlot, type ClusterStyle } from './protocol.ts';
import { CARD_GAP, DONE_FOLD_HEIGHT, endedOf, headRow, shelfOrder, stacksOf, tileStep, type ShelfInput, type ShelfLayout, type ShelfStack } from './shelf-layout.ts';

/** What a cluster's label says the user did to it: moved it, pinned it, laid its tiles out, or put them in an order. */
export type ClusterMark = 'placed' | 'pinned' | 'by-hand' | 'order';

/** A cluster: one unit of work's tiles drawn together, at one size, headed by its label. */
export interface ShelfCluster extends ShelfStack {
  /** A single tile drawn (its huddle's held helpers count for none): the tile is the group, with no outline or label of its own. */
  solo: boolean;
  /** Its tiles' places, by node key, relative to the zone. */
  tiles: { key: string; x: number; y: number }[];
  /** Each tile's slot, as `tiles` lists them: in tile steps across (in halves) and down. */
  slots: ClusterSlot[];
  /** The size each of its tiles is given: its largest tile's, so they line up. */
  cell: Size;
  mark: ClusterMark | null;
}

/** What a zone in clusters draws, relative to the zone. */
export interface ClusterLayout {
  style: ClusterStyle;
  head: ShelfLayout['head'];
  /**
   * Every cluster, with its place. Done's are `placed` (drawn) only once Done is shown; while it is folded they keep the
   * place they would be drawn at, so a jump to one knows where it will be.
   */
  clusters: ShelfCluster[];
  /** Done's one line, "N done · Show", under the others, drawn while it has any. */
  doneLine: ShelfLayout['doneLine'];
  /** The least size the zone is drawn at to hold all this. */
  size: Size;
  /** Where its clusters start, relative to the zone: what a `ClusterPlace` is measured from. */
  start: Point;
  /** How wide its clusters may reach from `start`, inside the zone's saved width. */
  reach: number;
  /** Whether the user placed anything in it that Tidy (or Re-sort) would undo. */
  arranged: boolean;
  /** The gap kept between its clusters. */
  gap: number;
}

/** What `layoutClusters` lays out: a shelf's input, in a cluster style, with what the user placed in it. */
export interface ClusterInput extends Omit<ShelfInput, 'footOf' | 'open'> {
  /** Islands without. */
  style?: ClusterStyle;
  /** What the user placed, in `style`; nothing without. */
  places?: ClusterPlaces;
  /**
   * The agents (by session id) drawn in another's tile, with none of their own: a huddle's helpers its card holds. They
   * count toward their unit's stage and needs-you, but take no slot: a unit that draws one tile is solo. None without.
   */
  held?: ReadonlySet<string>;
}

/** In a grid, the space inside a cluster's outline round its tiles. */
export const CLUSTER_PADDING = 8;
/** The gap between a cluster's tiles: room for the chip midway along an edge joining two of them. */
export const CLUSTER_TILE_GAP = 24;
/** In a grid, the row at the top of a cluster's outline for its label, above the room for what perches on its tiles. */
const CLUSTER_LABEL_ROOM = 16;
/**
 * How far an island's outline stands out from each of its tiles (and the room above it for what perches): far enough
 * that the outlines of tiles side by side, or a row apart, run into one, so the island reads as one shape.
 */
export const ISLAND_OUTSET = 14;
/** The room over an island's outline for its label. */
export const ISLAND_LABEL_ROOM = 24;
/** The gap between islands: twice the gap between the tiles inside one, so each reads as its own shape. */
const ISLAND_GAP = 2 * CLUSTER_TILE_GAP;
/** The gap between a grid's blocks: twice the zone's tile gap, and never less than 40, so groups read apart. */
const gridGap = (spacing: ShelfInput['spacing']) => Math.max(2 * tileStep(spacing), 40);
/** The steps a grid's pinned blocks snap to: a full-size tile's, with the gaps a cluster keeps between its tiles. */
const GRID_STEP = { u: AGENT_TILE_SIZE.width + CLUSTER_TILE_GAP, v: PERCH_ROOM + AGENT_TILE_SIZE.height + CLUSTER_TILE_GAP };

/** A cluster's place in line: what needs the user first, then Doing, Waiting and To do, then Done. */
const clusterRank = (stack: ShelfStack) => (stack.needsYou ? 0 : stack.stage === 'doing' ? 1 : stack.stage === 'waiting' ? 2 : stack.stage === 'todo' ? 3 : 4);

/** `n` tiles in rows of `across`, left to right. */
const rowsOf = (n: number, across: number): ClusterSlot[] => Array.from({ length: n }, (_, at) => ({ u: at % across, v: Math.floor(at / across) }));

/** An island of `n` tiles: centred rows, 3 two over one, 4 a square, 5 three over two, 7 two, three, two; past 8, threes. */
export function islandShape(n: number): ClusterSlot[] {
  const rows = ({ 1: [1], 2: [2], 3: [2, 1], 4: [2, 2], 5: [3, 2], 6: [3, 3], 7: [2, 3, 2], 8: [3, 2, 3] } as Record<number, number[]>)[n] ?? Array.from({ length: Math.ceil(n / 3) }, (_, at) => Math.min(3, n - 3 * at));
  const widest = Math.max(...rows);
  return rows.flatMap((across, v) => Array.from({ length: across }, (_, at) => ({ u: (widest - across) / 2 + at, v })));
}

/** A grid's block of `n` tiles: at most three across, 4 a square. */
export const gridShape = (n: number): ClusterSlot[] => rowsOf(n, n <= 3 ? n : n === 4 ? 2 : 3);

/** Where a cluster's first slot sits inside its block, and the room it keeps right of and under its last; `live` unless Done's. */
function frameOf(style: ClusterStyle, solo: boolean, live = true): { left: number; top: number; right: number; bottom: number } {
  // A lone tile is inset as an island's are, so the tiles in a column share one left edge. Done's line them up with its line.
  if (solo) return style === 'islands' && live ? { left: ISLAND_OUTSET, top: PERCH_ROOM, right: ISLAND_OUTSET, bottom: 0 } : { left: 0, top: PERCH_ROOM, right: 0, bottom: 0 };
  if (style === 'islands') return { left: ISLAND_OUTSET, top: ISLAND_LABEL_ROOM + ISLAND_OUTSET + PERCH_ROOM, right: ISLAND_OUTSET, bottom: ISLAND_OUTSET };
  return { left: CLUSTER_PADDING, top: CLUSTER_PADDING + CLUSTER_LABEL_ROOM + PERCH_ROOM, right: CLUSTER_PADDING, bottom: CLUSTER_PADDING };
}

/** How far apart a cluster's slots are, for tiles of `cell`. */
const stepOf = (cell: Size) => ({ u: cell.width + CLUSTER_TILE_GAP, v: PERCH_ROOM + cell.height + CLUSTER_TILE_GAP });

/** The size of a block holding `slots` (from 0, 0) of tiles of `cell`. */
function blockSize(style: ClusterStyle, solo: boolean, slots: readonly ClusterSlot[], cell: Size, live = true): Size {
  const frame = frameOf(style, solo, live);
  const step = stepOf(cell);
  const across = Math.max(...slots.map((slot) => slot.u));
  const down = Math.max(...slots.map((slot) => slot.v));
  return { width: frame.left + across * step.u + cell.width + frame.right, height: frame.top + down * step.v + cell.height + frame.bottom };
}

/** `slots` moved so the first column and row are 0: what a block measures from. */
function fromZero<T extends ClusterSlot>(slots: readonly T[]): T[] {
  const u = Math.min(...slots.map((slot) => slot.u));
  const v = Math.min(...slots.map((slot) => slot.v));
  return slots.map((slot) => ({ ...slot, u: slot.u - u, v: slot.v - v }));
}

/** Whether a tile at `a` would overlap one at `b`: in one row and less than a step across apart. */
const overlaps = (a: ClusterSlot, b: ClusterSlot) => a.v === b.v && Math.abs(a.u - b.u) < 1;
/** Whether a tile at `a` would touch one at `b`: no further than a step apart either way. */
const touches = (a: ClusterSlot, b: ClusterSlot) => Math.abs(a.u - b.u) <= 1 && Math.abs(a.v - b.v) <= 1;

/** The slots next to the tiles at `taken` that are free, nearest the top left first: where a tile joins an island. */
function freeSlots(taken: readonly ClusterSlot[]): ClusterSlot[] {
  if (taken.length === 0) return [{ u: 0, v: 0 }];
  const us = taken.map((slot) => slot.u);
  const vs = taken.map((slot) => slot.v);
  const free: ClusterSlot[] = [];
  for (let v = Math.min(...vs) - 1; v <= Math.max(...vs) + 1; v += 1) {
    for (let u = Math.min(...us) - 1; u <= Math.max(...us) + 1; u += 0.5) {
      const slot = { u, v };
      if (!taken.some((each) => overlaps(slot, each)) && taken.some((each) => touches(slot, each))) free.push(slot);
    }
  }
  return free;
}

/** The first free slot for a tile joining an island laid out by hand: under or beside its tiles, never above or left. */
function joiningSlot(taken: readonly ClusterSlot[]): ClusterSlot {
  const top = Math.min(...taken.map((slot) => slot.v));
  const left = Math.min(...taken.map((slot) => slot.u));
  return freeSlots(taken).find((slot) => slot.v >= top && slot.u >= left) ?? { u: left, v: Math.max(...taken.map((slot) => slot.v)) + 1 };
}

/** A block: a cluster's place, relative to where clusters start. */
interface Box extends Point, Size {}

/** Whether `a` comes within `gap` of `b`. */
const near = (a: Box, b: Box, gap: number) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

/**
 * The free place for a block of `size` nearest `to` (nearest the top left without), `gap` clear of every block in
 * `fixed` and within `reach` across: beside or under one of them. Under all of them, at the left, when none is.
 */
function nearestFree(size: Size, fixed: readonly Box[], gap: number, reach: number, to: Point | null): Box {
  const spots: Point[] = [{ x: 0, y: 0 }];
  for (const box of fixed) {
    const right = box.x + box.width + gap;
    const under = box.y + box.height + gap;
    spots.push({ x: right, y: box.y }, { x: box.x, y: under }, { x: 0, y: under }, { x: right, y: 0 }, { x: box.x + box.width - size.width, y: under });
    if (to !== null) spots.push({ x: to.x, y: under }, { x: right, y: to.y }, { x: box.x - size.width - gap, y: to.y });
  }
  let best: Box | null = null;
  let score = Infinity;
  for (const spot of spots) {
    const box = { ...spot, width: size.width, height: size.height };
    if (box.x < 0 || box.y < 0 || box.x + box.width > reach || fixed.some((each) => near(box, each, gap))) continue;
    // Nearest the spot given, a step down counted a little further than one across; else the highest, then leftmost.
    const away = to === null ? box.y + box.x * 0.15 : Math.hypot(box.x - to.x, (box.y - to.y) * 1.3);
    if (away < score || (away === score && best !== null && (box.y < best.y || (box.y === best.y && box.x < best.x)))) {
      best = box;
      score = away;
    }
  }
  return best ?? { x: 0, y: Math.max(0, ...fixed.map((box) => box.y + box.height + gap)), width: size.width, height: size.height };
}

/**
 * Blocks in rows by the order given, left to right within `reach`, each row as tall as its tallest block, round the
 * blocks in `fixed`: a grid's packing, and Done's.
 */
function packRows(sizes: readonly Size[], fixed: Box[], gap: number, reach: number, top = 0): Box[] {
  let x = 0;
  let y = top;
  let rowHeight = 0;
  return sizes.map((size) => {
    for (let tries = 0; tries < 1000; tries += 1) {
      if (x > 0 && x + size.width > reach) {
        x = 0;
        y += (rowHeight || gap) + gap;
        rowHeight = 0;
        continue;
      }
      const box = { x, y, ...size };
      const blocking = fixed.find((each) => near(box, each, gap));
      if (blocking !== undefined) {
        x = blocking.x + blocking.width + gap;
        continue;
      }
      fixed.push(box);
      x += size.width + gap;
      rowHeight = Math.max(rowHeight, size.height);
      return box;
    }
    const under = { x: 0, y: Math.max(top, ...fixed.map((box) => box.y + box.height + gap)), ...size };
    fixed.push(under);
    return under;
  });
}

/**
 * As a grid: the cell of the tile grid nearest `to` where a block of `size` is `gap` clear of every block in `fixed` and
 * within `reach` across. Under all of them, at the left, when none nearer is: so a pin never lands on another.
 */
function nearestCell(size: Size, fixed: readonly Box[], gap: number, reach: number, to: Point): Box {
  const across = Math.max(0, Math.floor((reach - size.width) / GRID_STEP.u));
  const lowest = Math.max(to.y, ...fixed.map((box) => box.y + box.height + gap));
  const down = Math.ceil(lowest / GRID_STEP.v);
  let best: Box | null = null;
  let score = Infinity;
  for (let v = 0; v <= down; v += 1) {
    for (let u = 0; u <= across; u += 1) {
      const box = { x: u * GRID_STEP.u, y: v * GRID_STEP.v, width: size.width, height: size.height };
      if (fixed.some((each) => near(box, each, gap))) continue;
      const away = Math.hypot(box.x - to.x, (box.y - to.y) * 1.3);
      if (away < score) {
        best = box;
        score = away;
      }
    }
  }
  return best ?? { x: 0, y: down * GRID_STEP.v, width: size.width, height: size.height };
}

/** Whether `box` sits `gap` clear of every block in `fixed` and inside `reach` across. */
const fitsAmong = (box: Box, fixed: readonly Box[], gap: number, reach: number) => box.x >= 0 && box.y >= 0 && box.x + box.width <= reach && !fixed.some((other) => near(box, other, gap));

/** A cluster's slots, by its members, in the order its tiles are drawn: how `places` has them, else its style's shape. */
function slotsOf(cluster: ShelfStack, style: ClusterStyle, places: ClusterPlaces, solo: boolean): { ids: string[]; slots: ClusterSlot[]; mark: ClusterMark | null } {
  const placedMark = places.at[cluster.key]?.byHand === true ? (style === 'islands' ? 'placed' : 'pinned') : null;
  if (style === 'grid' && places.at[cluster.key] !== undefined) {
    // In a grid, every place kept is a pin.
    return withOrder(cluster, places, solo, 'pinned');
  }
  if (style === 'grid') return withOrder(cluster, places, solo, placedMark);
  const byHand = places.slots[cluster.key];
  if (solo || byHand === undefined) return { ids: cluster.members, slots: islandShape(cluster.members.length), mark: placedMark };
  const taken: (ClusterSlot & { id: string })[] = [];
  for (const id of cluster.members) if (byHand[id] !== undefined) taken.push({ id, ...byHand[id] });
  // A tile that joined since takes the first free slot on its island; one that left leaves its gap.
  for (const id of cluster.members) if (byHand[id] === undefined) taken.push({ id, ...joiningSlot(taken) });
  const kept = fromZero(taken);
  return { ids: kept.map((slot) => slot.id), slots: kept.map(({ u, v }) => ({ u, v })), mark: placedMark ?? 'by-hand' };
}

/** A grid's block: its tiles in the user's order, those not in it after, in its shape. */
function withOrder(cluster: ShelfStack, places: ClusterPlaces, solo: boolean, mark: ClusterMark | null): { ids: string[]; slots: ClusterSlot[]; mark: ClusterMark | null } {
  const order = places.order[cluster.key];
  const ids = order === undefined ? cluster.members : [...order.filter((id) => cluster.members.includes(id)), ...cluster.members.filter((id) => !order.includes(id))];
  return { ids, slots: gridShape(ids.length), mark: mark ?? (order !== undefined && !solo ? 'order' : null) };
}

/** Kept clusters in the order they claim their places: those placed by hand first, then from the top left. */
const placedFirst =
  (places: ClusterPlaces) =>
  (a: { stack: ShelfStack }, b: { stack: ShelfStack }): number => {
    const [p, q] = [places.at[a.stack.key]!, places.at[b.stack.key]!];
    return Number(q.byHand === true) - Number(p.byHand === true) || p.y - q.y || p.x - q.x || (a.stack.key < b.stack.key ? -1 : 1);
  };

/** Whether `places` keeps anything of `cluster`'s. */
const keepsAny = (places: ClusterPlaces, key: string) => places.at[key] !== undefined || places.slots[key] !== undefined || places.order[key] !== undefined;

/**
 * Where a zone in clusters draws what it holds: its head row as on shelves, then each unit of work's tiles as a block.
 * Islands pack tight from the top left, what needs the user first, then Doing, Waiting and To do; once the user has
 * placed one, each kept stays where it is (stepping aside only to clear another) and new work takes the nearest free
 * spot. A grid packs its blocks in rows by status round the ones pinned. Done's line comes under them all, its blocks
 * after it once shown. The zone grows downward only, unless a block is wider than it.
 */
export function layoutClusters(input: ClusterInput): ClusterLayout {
  const style = input.style ?? 'islands';
  const places = input.places ?? NO_CLUSTER_PLACES;
  const { padding } = zoneGrid(input.spacing).gaps;
  const gap = style === 'islands' ? ISLAND_GAP : gridGap(input.spacing);
  const { head, top, right: headRight } = headRow(input);
  const start = { x: padding, y: top };
  const reach = Math.max(input.width - 2 * padding, 0);
  const held = input.held ?? new Set<string>();
  // A unit whose every member is held elsewhere (its huddle's tile pinned or in the free area) draws nothing here.
  const stacks = stacksOf(input).filter((stack) => stack.members.some((id) => !held.has(id)));
  const ended = endedOf(stacks, input.agents);
  stacks.sort((a, b) => clusterRank(a) - clusterRank(b) || shelfOrder(a.stage, ended)(a, b));
  const isDone = (stack: ShelfStack) => stack.stage === 'done' && !stack.needsYou;
  const shaped = stacks.map((stack) => {
    // Done keeps nothing the user placed: it is laid out after the rest, in its own order. Only its drawn tiles take slots.
    const drawn = { ...stack, members: stack.members.filter((id) => !held.has(id)) };
    // One tile drawn is its own group, with no outline or label, whatever helpers its huddle holds in its card: it sits
    // on the same grid as every other lone tile.
    const solo = drawn.members.length === 1;
    const { ids, slots, mark } = slotsOf(drawn, style, isDone(stack) ? NO_CLUSTER_PLACES : places, solo);
    const sizes = ids.map((id) => input.sizeOf(tileSizeKey('agent', id)));
    const cell = { width: Math.max(...sizes.map((size) => size.width)), height: Math.max(...sizes.map((size) => size.height)) };
    return { stack, solo, ids, slots, mark, cell, size: blockSize(style, solo, slots, cell, !isDone(stack)) };
  });
  const live = shaped.filter((each) => !isDone(each.stack));
  const done = shaped.filter((each) => isDone(each.stack));
  const boxes = new Map<string, Box>();
  if (style === 'islands') {
    const fixed: Box[] = [];
    // What the user placed by hand goes first, so one only kept steps aside for it, never the other way round.
    const kept = live.filter((each) => places.at[each.stack.key] !== undefined).sort(placedFirst(places));
    for (const each of kept) {
      const at = places.at[each.stack.key]!;
      const box = { x: at.x, y: at.y, ...each.size };
      const put = fitsAmong(box, fixed, gap, reach) ? box : nearestFree(each.size, fixed, gap, reach, at);
      fixed.push(put);
      boxes.set(each.stack.key, put);
    }
    for (const each of live) {
      if (boxes.has(each.stack.key)) continue;
      const put = nearestFree(each.size, fixed, gap, reach, null);
      fixed.push(put);
      boxes.set(each.stack.key, put);
    }
  } else {
    const fixed: Box[] = [];
    // Pins in a fixed order, a later one that a block grown since now runs into stepping to the nearest free cell.
    const pinned = live.filter((each) => places.at[each.stack.key] !== undefined).sort(placedFirst(places));
    for (const each of pinned) {
      const at = places.at[each.stack.key]!;
      const box = { x: at.x, y: at.y, ...each.size };
      const put = fitsAmong(box, fixed, gap, reach) ? box : nearestCell(each.size, fixed, gap, reach, at);
      fixed.push(put);
      boxes.set(each.stack.key, put);
    }
    const rest = live.filter((each) => !boxes.has(each.stack.key));
    packRows(
      rest.map((each) => each.size),
      fixed,
      gap,
      reach,
    ).forEach((box, at) => boxes.set(rest[at]!.stack.key, box));
  }
  const liveBottom = Math.max(0, ...[...boxes.values()].map((box) => box.y + box.height));
  let doneLine: ClusterLayout['doneLine'] = null;
  if (done.length > 0) {
    const lineY = boxes.size === 0 ? 0 : liveBottom + gap;
    doneLine = { x: start.x, y: start.y + lineY, width: CHIP_SIZE.width, height: DONE_FOLD_HEIGHT, count: done.length, shown: input.doneShown };
    packRows(
      done.map((each) => each.size),
      [],
      // Done's are a list, packed as tight as an island's tiles.
      style === 'islands' ? CLUSTER_TILE_GAP : gap,
      reach,
      lineY + DONE_FOLD_HEIGHT + CARD_GAP,
    ).forEach((box, at) => boxes.set(done[at]!.stack.key, box));
  }
  let right = start.x;
  let bottom = doneLine === null ? start.y : doneLine.y + doneLine.height;
  if (doneLine !== null) right = Math.max(right, doneLine.x + doneLine.width);
  const clusters = shaped.map(({ stack, solo, ids, slots, mark, cell }): ShelfCluster => {
    const box = boxes.get(stack.key)!;
    const frame = frameOf(style, solo, !isDone(stack));
    const step = stepOf(cell);
    const x = start.x + box.x;
    const y = start.y + box.y;
    const drawn = !isDone(stack) || input.doneShown;
    if (drawn) {
      right = Math.max(right, x + box.width);
      bottom = Math.max(bottom, y + box.height);
    }
    return {
      ...stack,
      solo,
      x,
      y,
      width: box.width,
      height: box.height,
      placed: drawn,
      cell,
      slots,
      // One tile has no order or layout of its own to undo.
      mark: solo && (mark === 'by-hand' || mark === 'order') ? null : mark,
      tiles: ids.map((id, at) => ({ key: tileSizeKey('agent', id), x: x + frame.left + slots[at]!.u * step.u, y: y + frame.top + slots[at]!.v * step.v })),
    };
  });
  return {
    style,
    head,
    clusters,
    doneLine,
    size: { width: Math.max(right, headRight) + padding, height: bottom + padding },
    start,
    reach,
    arranged: live.some((each) => keepsAny(places, each.stack.key)),
    gap,
  };
}

/** How much wider than tall a zone in clusters is laid out, about: a screen's shape, a few units across. */
const LANDSCAPE = 5 / 2;

/**
 * The width a zone in clusters wraps them at when the user hasn't sized it by hand: worked out from its clusters, never
 * from its saved width, so its fit goes both ways (wider as a unit needs room, narrower as one goes) and never creeps
 * towards one column. The width at which its live clusters, with the gaps round them, would fill a landscape block
 * (`LANDSCAPE`). It is worked out from how much room they take, not from where they fall, so a unit added (or one grown)
 * never narrows that block, whatever order the clusters then take. Never narrower than a new zone (`DEFAULT_ZONE_SIZE`),
 * its head row, its widest cluster, or a cluster the user placed, which stays where it was put; and wide enough that what
 * it draws fills a new zone's width before a cluster wraps to a second row. That widening can give way to a narrower
 * block as a unit joins (units of 2, 1 and 2 wrap at 720, then 1216, then 976), but what it draws then never narrows by a
 * whole cluster. `input.width` is not read.
 */
export function clusterWidth(input: ClusterInput): number {
  const { padding } = zoneGrid(input.spacing).gaps;
  const row = layoutClusters({ ...input, width: Number.MAX_SAFE_INTEGER });
  const live = row.clusters.filter((cluster) => cluster.stage !== 'done' || cluster.needsYou);
  const kept = live.filter((cluster) => keepsPlace(input.places ?? NO_CLUSTER_PLACES, cluster.key));
  const room = live.reduce((sum, cluster) => sum + (cluster.width + row.gap) * (cluster.height + row.gap), 0);
  let width = Math.ceil(
    Math.max(
      DEFAULT_ZONE_SIZE.width,
      headRow(input).right + padding,
      ...live.map((cluster) => cluster.width + 2 * padding),
      ...kept.map((cluster) => cluster.x + cluster.width + padding),
      Math.sqrt(room * LANDSCAPE) - row.gap + 2 * padding,
    ),
  );
  // Its live clusters drawn short of a new zone's width with one wrapped below the top row, the zone fitted to them (never
  // narrower than a new zone) would leave a strip beside them: widened to bring the next up beside the top row, until
  // they fill a new zone's width or all fit in one row. Done's are left out, so showing it never changes the width.
  for (;;) {
    const laid = layoutClusters({ ...input, width });
    const drawn = laid.clusters.filter((cluster) => cluster.placed && (cluster.stage !== 'done' || cluster.needsYou));
    const right = Math.max(0, ...drawn.map((cluster) => cluster.x + cluster.width)) + padding;
    const top = Math.min(...drawn.map((cluster) => cluster.y));
    const next = drawn.find((cluster) => cluster.y > top);
    const wider = next === undefined ? width : Math.ceil(right + laid.gap + next.width);
    if (right >= DEFAULT_ZONE_SIZE.width || wider <= width) return width;
    width = wider;
  }
}

/** Whether the user kept `key`'s cluster at a place of its own: an island moved, or a grid's block pinned. */
const keepsPlace = (places: ClusterPlaces, key: string) => places.at[key] !== undefined;

/** A drawn cluster's box, relative to where clusters start. */
const boxOf = (layout: ClusterLayout, cluster: ShelfCluster): Box => ({ x: cluster.x - layout.start.x, y: cluster.y - layout.start.y, width: cluster.width, height: cluster.height });

/** The clusters the user can place: those drawn, Done's aside. */
const placeable = (layout: ClusterLayout) => layout.clusters.filter((cluster) => cluster.placed && !(cluster.stage === 'done' && !cluster.needsYou));

/**
 * As islands: every cluster kept where it is drawn, `key` at `box` first. Only those it now comes too near step aside,
 * each once, to the nearest spot clear of all the rest, so nothing else moves. Once the user has placed anything,
 * nothing re-sorts.
 */
function settle(layout: ClusterLayout, places: ClusterPlaces, key: string, box: Box, byHand: boolean): ClusterPlaces {
  const gap = ISLAND_GAP;
  const placeOf = (at: Point, keptByHand: boolean): ClusterPlace => (keptByHand ? { x: at.x, y: at.y, byHand: true } : { x: at.x, y: at.y });
  const at: Record<string, ClusterPlace> = { [key]: placeOf(box, byHand) };
  const others = placeable(layout)
    .filter((cluster) => cluster.key !== key)
    .map((cluster) => ({ key: cluster.key, box: boxOf(layout, cluster), byHand: places.at[cluster.key]?.byHand === true }));
  const inTheWay = others.filter((other) => near(other.box, box, gap));
  const fixed: Box[] = [box];
  for (const other of others) {
    if (inTheWay.includes(other)) continue;
    fixed.push(other.box);
    at[other.key] = placeOf(other.box, other.byHand);
  }
  // What the user placed by hand takes its spot before any only kept, as when they are laid out.
  inTheWay.sort((a, b) => Number(b.byHand) - Number(a.byHand) || a.box.y - b.box.y || a.box.x - b.box.x);
  for (const other of inTheWay) {
    const put = nearestFree(other.box, fixed, gap, layout.reach, other.box);
    fixed.push(put);
    at[other.key] = placeOf(put, other.byHand);
  }
  return { ...places, at };
}

/**
 * What is placed once the user drops cluster `key` with its top-left at `to` (relative to the zone), in `layout`'s
 * style: as islands, there exactly, kept inside the zone's width and under the head row, the others kept where they are
 * or stepping aside; in a grid, snapped to the tile grid and pinned. Null for a cluster that can't be placed.
 */
export function droppedCluster(layout: ClusterLayout, places: ClusterPlaces, key: string, to: Point): ClusterPlaces | null {
  const cluster = placeable(layout).find((each) => each.key === key);
  if (cluster === undefined) return null;
  const across = Math.max(0, layout.reach - cluster.width);
  const x = Math.min(Math.max(0, Math.round(to.x - layout.start.x)), across);
  const y = Math.max(0, Math.round(to.y - layout.start.y));
  if (layout.style === 'islands') return settle(layout, places, key, { x, y, width: cluster.width, height: cluster.height }, true);
  const snapped = { x: Math.min(Math.round(x / GRID_STEP.u), Math.floor(across / GRID_STEP.u)) * GRID_STEP.u, y: Math.round(y / GRID_STEP.v) * GRID_STEP.v, width: cluster.width, height: cluster.height };
  // Clear of every other pin: dropped on one, it takes the nearest free cell instead.
  const pins = placeable(layout)
    .filter((each) => each.key !== key && places.at[each.key] !== undefined)
    .map((each) => boxOf(layout, each));
  const put = fitsAmong(snapped, pins, layout.gap, layout.reach) ? snapped : nearestCell(snapped, pins, layout.gap, layout.reach, snapped);
  return { ...places, at: { ...places.at, [key]: { x: put.x, y: put.y, byHand: true } } };
}

/** As a grid: `key` unpinned, to be packed with the rest again. */
export function unpinned(places: ClusterPlaces, key: string): ClusterPlaces {
  return { ...places, at: Object.fromEntries(Object.entries(places.at).filter(([each]) => each !== key)) };
}

/**
 * What is placed once the user drops the tile `tileKey` with its top-left at `to` (relative to the zone) in its own
 * cluster: as islands, in the free slot along the island's edge nearest it, the island growing to hug it and laid out by
 * hand from then on; in a grid, in the slot nearest it, the tiles after it moving along, kept in that order. Null when
 * nothing changes: a lone tile, a tile in no cluster drawn, one dropped back in its own slot, or one with no free slot
 * that keeps its island inside the zone.
 */
export function droppedTile(layout: ClusterLayout, places: ClusterPlaces, tileKey: string, to: Point): ClusterPlaces | null {
  const cluster = placeable(layout).find((each) => each.tiles.some((tile) => tile.key === tileKey));
  if (cluster === undefined || cluster.solo) return null;
  const index = cluster.tiles.findIndex((tile) => tile.key === tileKey);
  const ids = cluster.tiles.map((tile) => tile.key.slice(tileSizeKey('agent', '').length));
  if (layout.style === 'grid') {
    const centre = (point: Point) => ({ x: point.x + cluster.cell.width / 2, y: point.y + cluster.cell.height / 2 });
    const dropped = centre(to);
    const distances = cluster.tiles.map((tile) => Math.hypot(centre(tile).x - dropped.x, centre(tile).y - dropped.y));
    const target = distances.indexOf(Math.min(...distances));
    if (target === index) return null;
    const order = ids.filter((_, at) => at !== index);
    order.splice(target, 0, ids[index]!);
    return { ...places, order: { ...places.order, [cluster.key]: order } };
  }
  const frame = frameOf('islands', false);
  const step = stepOf(cluster.cell);
  const aim = { u: Math.round(((to.x - cluster.x - frame.left) / step.u) * 2) / 2, v: Math.round((to.y - cluster.y - frame.top) / step.v) };
  const others = cluster.slots.filter((_, at) => at !== index);
  const islandBox = boxOf(layout, cluster);
  const left = Math.min(...others.map((each) => each.u));
  const top = Math.min(...others.map((each) => each.v));
  // A slot that would take the island past the zone's left or top edge is refused: its other tiles would have to move.
  const inside = freeSlots(others).filter((each) => islandBox.x + Math.min(each.u, left) * step.u >= 0 && islandBox.y + Math.min(each.v, top) * step.v >= 0);
  const away = (slot: ClusterSlot) => Math.hypot((slot.u - aim.u) * step.u, (slot.v - aim.v) * step.v);
  const slot = inside.reduce<ClusterSlot | null>((best, each) => (best === null || away(each) < away(best) ? each : best), null);
  if (slot === null) return null;
  const was = cluster.slots[index]!;
  if (slot.u === was.u && slot.v === was.v) return null;
  const laid = cluster.slots.map((each, at) => ({ id: ids[at]!, ...(at === index ? slot : each) }));
  // Laid out from its first column and row again: the island moves by as much as its tiles reach left or up, so none
  // of them moves on the board but the one dropped.
  const shift = { u: Math.min(...laid.map((each) => each.u)), v: Math.min(...laid.map((each) => each.v)) };
  const kept = fromZero(laid);
  const size = blockSize('islands', false, kept, cluster.cell);
  const box = { x: islandBox.x + shift.u * step.u, y: islandBox.y + shift.v * step.v, ...size };
  const slots = { ...places.slots, [cluster.key]: Object.fromEntries(kept.map(({ id, u, v }) => [id, { u, v }])) };
  return settle(layout, { ...places, slots }, cluster.key, box, places.at[cluster.key]?.byHand === true);
}
