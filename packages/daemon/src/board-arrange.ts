// Arrange: an orchestrator's crew laid out tidily in its zone (`agent-board arrange`). Like Tidy (`board-tidy.ts`), but
// grouped: a row per issue (or role, or state), each pair joined by an edge side by side so their edge is a short
// straight line, never crossing another. Pure and deterministic, so every case is unit-tested.
import {
  AGENT_TILE_SIZE,
  clearOf,
  gridPoint,
  gridRowAtOrBelow,
  gridSpan,
  intoSlots,
  MAX_SEARCH_STEPS,
  NORMAL_GRID,
  PERCH_ROOM,
  sizedFootprint,
  TILE_GAP,
  zoneGrid,
  zoneHeightFor,
  type Point,
  type Rect,
  type Size,
  type ZoneGrid,
} from './board-layout.ts';
import {
  ARRANGE_ITEM_KINDS,
  MIN_ZONE_SIZE,
  type AgentRole,
  type AgentState,
  type ArrangeBy,
  type ArrangeItemKind,
  type ArrangeLayout,
  type ArrangePlacement,
  type ArrangeSpacing,
} from './protocol.ts';
import { cutText } from './text-words.ts';

/**
 * A tile to arrange (or a clock its crew made, which goes on the top row as a shell does, or an item of the zone's, which
 * goes where its `place` says): what it is grouped and ordered by.
 */
export interface ArrangeTile {
  /** Unique among the tiles. */
  id: string;
  name: string;
  kind: 'agent' | 'shell' | 'clock' | 'item';
  role: AgentRole | null;
  /** Its linked issue's ID, or null. */
  issue: string | null;
  /** An agent's state; null for a shell. */
  state: AgentState | null;
  /** The id of the tile it reviews, if any: it sits beside that one, as if an edge joined them. */
  reviewOf: string | null;
  /** The id of the tile of the agent that started it, if that one is no lead: it goes in that one's unit of work, after it. */
  startedBy?: string | null;
  /** The orchestrator arranging: it goes first, on its own, and its edges chain no one. */
  lead: boolean;
  /** Its size if it was resized; `AGENT_TILE_SIZE` without. */
  size?: Size;
  /** Its linked issue's title, for its cluster's label. */
  issueTitle?: string | null;
  /** The branch it works on, or a reviewer the one it reviews: its ticket labels its cluster when it has no issue. */
  branch?: string | null;
  /** When it was started (ISO time): between tiles of one role, the one started first goes first. */
  createdAt?: string;
  /** An item's kind, which orders the items placed together: as `ARRANGE_ITEM_KINDS` lists them. */
  itemKind?: ArrangeItemKind;
  /** Where an item goes (`ArrangePlacement`): one placed `stay` is no tile to arrange, but in the way. */
  place?: Exclude<ArrangePlacement, 'stay'>;
  /**
   * The tile an item belongs with, which it is placed `cluster` beside: in its lane after its tiles, or the lead's in
   * the block beside the crew. Null, or a tile not among them, puts it in the sidebar.
   */
  owner?: string | null;
}

/** An edge between two of the tiles, from the one that hands off to the one it hands to. */
export interface ArrangeLink {
  from: string;
  to: string;
}

export interface ArrangeOptions {
  by: ArrangeBy;
  layout: ArrangeLayout;
  /** The zone's width now: a grid fills it, and it never narrows. */
  width: number;
  /**
   * The size of the app's window, if one is open: masonry and a treemap pack to its shape (masonry to the zone's width
   * without, a treemap to `PACKED_SHAPE`), never to the zone's own, which an arrange then fits to what it packed.
   */
  window?: Size;
  /** What it may not move (notes, cards, tiles out of scope), relative to the zone: every tile keeps a gap from them. */
  obstacles?: readonly Rect[];
  /**
   * Lay each issue's lane out as a cluster: its label in the first column, then its tiles, then its note. Only by issue,
   * in rows.
   */
  clusters?: boolean;
  /** How tall each cluster's note needs to be to show its text, by the cluster's key: its lane makes room for it. */
  noteHeights?: ReadonlyMap<string, number>;
  /** The width of a lane's note, by lane key, where it is wider than a slot: a note the user widened. */
  noteWidths?: ReadonlyMap<string, number>;
  /** The zone's spacing (`SPACING_GAPS`): normal without. */
  spacing?: ArrangeSpacing;
  /**
   * The lead's own notes (its agent notes about itself), by id: laid out as a block of rows (`LEAD_NOTES_ACROSS` across),
   * its top at the lead's and right of the rest of the crew, so they are never stacked above the lead or in the way of
   * any row.
   */
  leadNotes?: readonly { id: string; size: Size }[];
  /**
   * How far below the zone's first row of tiles everything starts: the room the zone's top row of clocks, queues and
   * to-do lists takes (`tilesTop`). Laid out as without it, then moved down by it, round `obstacles` where they are.
   */
  rowRoom?: number;
}

/** The parts of a cluster, as `arrangeTiles` places them: its label in the column before its tiles, its note after them. */
export const CLUSTER_LABEL_SIZE = { width: AGENT_TILE_SIZE.width, height: 28 };
/** A tile's size, so a lane's note takes a slot of its own as its tiles do: the least it is, taller for more text. */
export const CLUSTER_NOTE_SIZE = AGENT_TILE_SIZE;
/** In columns and cards, a lane's note shares its head cell with its label, below it: together a tile's size at least. */
const HEAD_NOTE_SIZE = { width: AGENT_TILE_SIZE.width, height: AGENT_TILE_SIZE.height - CLUSTER_LABEL_SIZE.height - TILE_GAP };
/** A lane's head cell with its label over a note `note` big. */
const headSize = (note: Size): Size => ({ width: note.width, height: CLUSTER_LABEL_SIZE.height + TILE_GAP + note.height });
/** The most characters of a cluster's label: about as many as fit its column on one line. */
const MAX_LABEL = 28;

/** One unit of work laid out as a cluster (a lane): what it is, and where its label and note go. */
export interface ArrangedCluster {
  /** Stable across arranges: `issue:<id>` for its issue or the ticket in its branch, else its first tile's id (`agent:<session id>`). */
  key: string;
  /** Its issue's ID and title, else the ticket in its branch, else the words its agents' names start with, else its first one's name. */
  label: string;
  /** Its tiles, in the order they go: an implementer before its reviewer. */
  members: string[];
  labelAt: Point;
  noteAt: Point;
  noteSize: Size;
}

/**
 * The room added above a row a rail crosses, so the rail between it and the row above is a rail gap long to the perch
 * of the row below, its token and label clear of both tiles and of the characters on the lower one: rows are only a
 * lane gap apart there, the perch in it.
 */
const railRoomAbove = ({ gaps }: ZoneGrid) => gaps.rail - (gaps.lane - PERCH_ROOM);

/**
 * Roles in the order a unit's tiles go, and by role, the order of the rows: those that do the work first, then those
 * that review it, so a reviewer comes after what it reviews whatever that one's role.
 */
const ROLE_ORDER: readonly (AgentRole | null)[] = ['implementer', 'custom', null, 'reviewer', 'follow-up-reviewer'];

/** States in the order their rows go: the ones that need the user first, the ended last. */
const STATE_ORDER: readonly AgentState[] = [
  'needs-permission',
  'waiting',
  'failed',
  'rate-limited',
  'running',
  'thinking',
  'handing-off',
  'starting',
  'on-command',
  'idle',
  'scheduled',
  'hibernated',
  'stopped-by-restart',
  'done',
];

const sizeOf = (tile: ArrangeTile): Size => tile.size ?? AGENT_TILE_SIZE;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Issue IDs in their natural order: ACME-9 before ACME-12. */
const byIssue = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) || byText(a, b);
/** By role (an implementer first), then the one started first, then by name. */
const byTile = (a: ArrangeTile, b: ArrangeTile) =>
  ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
  byText(a.createdAt ?? '', b.createdAt ?? '') ||
  byText(a.name.toLowerCase(), b.name.toLowerCase()) ||
  byText(a.id, b.id);
/**
 * Clocks, all named alike, the one made first first. Times are to the millisecond, so clocks made one after another can
 * share one: those keep the order they were given in, never their ids', which are random. That is the board's order:
 * by z, which is the order they were made unless one was raised since.
 */
const byMade = (a: ArrangeTile, b: ArrangeTile) => byText(a.createdAt ?? '', b.createdAt ?? '');

/**
 * The ticket a branch is named for, as Linear names them (`acme-199-…`, `someone/acme-199-…`): `ACME-199`; else null. Six
 * digits ending it are no ticket: they are the random suffix agent-board gives an agent's own branch (`impl-123456`).
 */
export function ticketOfBranch(branch: string | null | undefined): string | null {
  const match = /(?:^|\/)([a-z][a-z0-9]*-(\d+))(-|$)/i.exec(branch ?? '');
  if (match === null || (match[3] === '' && match[2]!.length === 6)) return null;
  return match[1]!.toUpperCase();
}

/** A chain's unit of work: the first issue in it, else the first ticket its branches name, so a reviewer goes with its implementer. */
const unitOf = (chain: readonly ArrangeTile[]): string | null =>
  chain.find((tile) => tile.issue !== null)?.issue ?? chain.map((tile) => ticketOfBranch(tile.branch)).find((ticket) => ticket !== null) ?? null;

/**
 * The agents joined by `links` (and each reviewer to what it reviews, each agent to the one that started it) in chains: each set of tiles joined together, in
 * the order they flow (`inFlowOrder`), and the chains in order of their unit of work, then their first tile. The lead
 * and shells are in none.
 */
function chainsOf(agents: readonly ArrangeTile[], links: readonly ArrangeLink[]): ArrangeTile[][] {
  const byId = new Map(agents.map((tile) => [tile.id, tile]));
  const joined = links.filter((link) => byId.has(link.from) && byId.has(link.to) && link.from !== link.to);
  const reviews = agents.filter((tile) => tile.reviewOf !== null && byId.has(tile.reviewOf) && tile.reviewOf !== tile.id);
  // An agent another started (one that leads none) works for it: it goes after that one, as if an edge joined them. Not
  // when it is on another ticket, or reviews another agent: one start never joins two tickets' work.
  const started = agents.flatMap((tile) => {
    const starter = tile.startedBy == null ? undefined : byId.get(tile.startedBy);
    if (starter === undefined || starter === tile || (tile.reviewOf !== null && tile.reviewOf !== starter.id)) return [];
    const [theirs, its] = [unitOf([starter]), unitOf([tile])];
    return theirs !== null && its !== null && theirs !== its ? [] : [{ from: starter.id, to: tile.id }];
  });
  const neighbours = new Map(agents.map((tile) => [tile.id, new Set<string>()]));
  for (const { from, to } of [...joined, ...started, ...reviews.map((tile) => ({ from: tile.reviewOf!, to: tile.id }))]) {
    neighbours.get(from)!.add(to);
    neighbours.get(to)!.add(from);
  }
  // An edge from a reviewer back to what it reviews hands its findings back: the work still flows the other way.
  const flow = [...joined.filter((link) => byId.get(link.from)!.reviewOf !== link.to), ...started];
  const seen = new Set<string>();
  const chains: ArrangeTile[][] = [];
  for (const start of agents.toSorted(byTile)) {
    if (seen.has(start.id)) continue;
    const members: ArrangeTile[] = [];
    const queue = [start.id];
    seen.add(start.id);
    while (queue.length > 0) {
      const id = queue.shift()!;
      members.push(byId.get(id)!);
      for (const next of [...neighbours.get(id)!].sort(byText)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    chains.push(inFlowOrder(members, flow));
  }
  return chains.toSorted((a, b) => {
    const [x, y] = [unitOf(a), unitOf(b)];
    if (x !== y) return x === null ? 1 : y === null ? -1 : byIssue(x, y);
    return byTile(a[0]!, b[0]!);
  });
}

/**
 * `members` in the order their work flows: a reviewer always after what it reviews, whatever their roles; else each
 * next the first by `byTile` that no edge left among the rest flows into. Edges both ways (or round a loop) leave every
 * tile one flowing in: then an implementer goes first, else the one started first.
 */
function inFlowOrder(members: readonly ArrangeTile[], flow: readonly ArrangeLink[]): ArrangeTile[] {
  const left = members.toSorted(byTile);
  const ordered: ArrangeTile[] = [];
  while (left.length > 0) {
    const ids = new Set(left.map((tile) => tile.id));
    const reviewed = left.filter((tile) => tile.reviewOf === null || tile.reviewOf === tile.id || !ids.has(tile.reviewOf));
    // Reviewers round a loop (none can be): the first by role and name starts it.
    const ready = reviewed.length > 0 ? reviewed : left;
    const next = ready.find((tile) => !flow.some((link) => link.to === tile.id && ids.has(link.from))) ?? ready[0]!;
    ordered.push(next);
    left.splice(left.indexOf(next), 1);
  }
  return ordered;
}

/** A row of tiles, left to right, each in a column of the layout's, so tiles in different rows line up. */
interface Row {
  tiles: ArrangeTile[];
  columns: number[];
  /** Whether it is a unit of work (an issue's, or a chain's), which can be laid out as a cluster. */
  unit: boolean;
  /** Whether it is the row of items placed `top`, under the top row: lined up with no other. */
  segment?: boolean;
}

const isItem = (tile: ArrangeTile) => tile.kind === 'item';
/**
 * Where `item` is placed among `tiles`: as it is set, but beside an agent that is not among them (gone, never in the
 * zone) or beside no agent (one of no one's, a shell's), down the sidebar.
 */
export const placedAs = (item: ArrangeTile, tiles: readonly ArrangeTile[]): Exclude<ArrangePlacement, 'stay'> =>
  item.place === undefined || (item.place === 'cluster' && tiles.find((tile) => tile.id === item.owner)?.kind !== 'agent') ? 'sidebar' : item.place;
/** `tiles` but the items among them. */
const crewIn = (tiles: readonly ArrangeTile[]) => tiles.filter((tile) => !isItem(tile));
/** Items in the order they are placed together: by kind (`ARRANGE_ITEM_KINDS`), then in the order they were made. */
const byItem = (a: ArrangeTile, b: ArrangeTile) =>
  ARRANGE_ITEM_KINDS.indexOf(a.itemKind ?? 'notes') - ARRANGE_ITEM_KINDS.indexOf(b.itemKind ?? 'notes') || byMade(a, b) || byText(a.id, b.id);

/** A lane's slots, left to right: what does its work, what reviews it, what reviews it again. */
export const LANE_SLOTS = ['implementer', 'reviewer', 'follow-up'] as const;
export type LaneSlot = (typeof LANE_SLOTS)[number];

/** The slot of a lane a tile goes in: a reviewer's (or whatever reviews another), a follow-up reviewer's, else the work's. */
const slotOf = (tile: Pick<ArrangeTile, 'role' | 'reviewOf'>): LaneSlot =>
  tile.role === 'follow-up-reviewer' ? 'follow-up' : tile.role === 'reviewer' || tile.reviewOf !== null ? 'reviewer' : 'implementer';

/**
 * Lanes as rows: each unit's tiles in its slots' columns, every slot as many columns wide as its fullest lane needs and
 * none for a slot no lane uses, so every lane's tiles line up; then the items of its agents (`itemsOf`), past every
 * slot, so lanes' items line up too. Its note goes right after its own last tile, so a short lane leaves no run of free
 * slots before it.
 */
function laneRows(units: readonly ArrangeTile[][], itemsOf: (unit: readonly ArrangeTile[]) => ArrangeTile[]): Row[] {
  const slotted = units.map((unit) => LANE_SLOTS.map((slot) => unit.filter((tile) => slotOf(tile) === slot)));
  const widths = LANE_SLOTS.map((_, index) => Math.max(0, ...slotted.map((slots) => slots[index]!.length)));
  const starts = widths.map((_, index) => widths.slice(0, index).reduce((sum, width) => sum + width, 0));
  const after = widths.reduce((sum, width) => sum + width, 0);
  return slotted.map((slots, lane) => {
    const items = itemsOf(units[lane]!);
    return {
      tiles: [...slots.flat(), ...items],
      columns: [...slots.flatMap((tiles, index) => tiles.map((_, at) => starts[index]! + at)), ...items.map((_, at) => after + at)],
      unit: true,
    };
  });
}

/** Columns for the tiles of each role in `chain`, from 0: a reviewer in the column of what it reviews where it can. */
function roleColumns(chain: readonly ArrangeTile[]): Map<string, number> {
  const at = new Map<string, number>();
  for (const role of ROLE_ORDER) {
    const used = new Set<number>();
    const rest: ArrangeTile[] = [];
    for (const tile of chain.filter((each) => each.role === role)) {
      const wanted = tile.reviewOf === null ? undefined : at.get(tile.reviewOf);
      if (wanted !== undefined && !used.has(wanted)) {
        at.set(tile.id, wanted);
        used.add(wanted);
      } else rest.push(tile);
    }
    for (const tile of rest) {
      let column = 0;
      while (used.has(column)) column++;
      at.set(tile.id, column);
      used.add(column);
    }
  }
  return at;
}

/**
 * The rows `tiles` are laid out in. By issue: the top row (the lead, the shells, the clocks), the items placed `top`,
 * then a lane per unit of work. By role or state: the lead's row, the items placed `top`, a row per role or state, then
 * the shells. Items placed `cluster` go after their agent's row's tiles; every other item is placed by `arrangeTiles`.
 */
function rowsOf(tiles: readonly ArrangeTile[], links: readonly ArrangeLink[], by: ArrangeBy): Row[] {
  const topItems = tiles.filter((tile) => isItem(tile) && tile.place === 'top').toSorted(byItem);
  const clustered = tiles.filter((tile) => isItem(tile) && tile.place === 'cluster').toSorted(byItem);
  const itemsOf = (row: readonly ArrangeTile[]) => clustered.filter((item) => row.some((tile) => tile.id === item.owner));
  const lead = tiles.filter((tile) => tile.lead).toSorted(byTile);
  // The shells, then the clocks, in the order they were made: never where they are, so the same crew arranges the same way.
  const shells = [...tiles.filter((tile) => !tile.lead && tile.kind === 'shell').toSorted(byTile), ...tiles.filter((tile) => tile.kind === 'clock').toSorted(byMade)];
  const chains = chainsOf(
    tiles.filter((tile) => !tile.lead && tile.kind === 'agent'),
    links,
  );
  const rows: Row[] = [];
  const add = (row: ArrangeTile[], columns: number[] = row.map((_, index) => index), unit = false) => {
    if (row.length > 0) rows.push({ tiles: row, columns, unit });
  };
  /** A row and its agents' items after its tiles. */
  const addWithItems = (row: ArrangeTile[], columns: number[] = row.map((_, index) => index)) => {
    const items = itemsOf(row);
    const after = Math.max(-1, ...columns) + 1;
    add([...row, ...items], [...columns, ...items.map((_, index) => after + index)]);
  };
  const segment = () => {
    if (topItems.length > 0) rows.push({ tiles: topItems, columns: topItems.map((_, index) => index), unit: false, segment: true });
  };
  if (by === 'issue') {
    // The lead, the shells and the clocks share the top row, above the lanes; the items placed on top go under it.
    add([...lead, ...shells]);
    segment();
    const units = new Map<string, ArrangeTile[]>();
    for (const chain of chains) {
      const unit = unitOf(chain);
      if (unit !== null) units.set(unit, [...(units.get(unit) ?? []), ...chain]);
    }
    const lanes: ArrangeTile[][] = [];
    for (const chain of chains) {
      const unit = unitOf(chain);
      if (unit === null) lanes.push(chain);
      else if (units.has(unit)) {
        lanes.push(units.get(unit)!);
        units.delete(unit);
      }
    }
    // In the order their work started, so a new lane goes last and the others stay put.
    const started = (lane: readonly ArrangeTile[]) => lane.map((tile) => tile.createdAt ?? '').reduce((first, at) => (at !== '' && (first === '' || at < first) ? at : first), '');
    rows.push(...laneRows(lanes.toSorted((a, b) => byText(started(a), started(b))), itemsOf));
    return rows;
  }
  add(lead);
  segment();
  if (by === 'role') {
    // Each chain takes as many columns as its roles need, side by side.
    const columns = new Map<string, number>();
    let next = 0;
    for (const chain of chains) {
      const own = roleColumns(chain);
      for (const [id, column] of own) columns.set(id, next + column);
      next += Math.max(...own.values()) + 1;
    }
    for (const role of ROLE_ORDER) {
      const row = chains.flat().filter((tile) => tile.role === role);
      addWithItems(
        row.toSorted((a, b) => columns.get(a.id)! - columns.get(b.id)!),
        row.map((tile) => columns.get(tile.id)!).sort((a, b) => a - b),
      );
    }
  } else {
    const ordered = chains.flat();
    for (const state of STATE_ORDER) addWithItems(ordered.filter((tile) => tile.state === state));
  }
  add(shells);
  return rows;
}

/** The words every one of `names` starts with, without trailing punctuation; '' for none, or for one name. */
function commonStart(names: readonly string[]): string {
  if (names.length < 2) return '';
  const words = names.map((name) => name.trim().split(/\s+/));
  const shared: string[] = [];
  for (const [index, word] of words[0]!.entries()) {
    if (!words.every((each) => each[index] === word)) break;
    shared.push(word);
  }
  // A last word shared only up to a colon or dash in one name is still a word of its own: trim what ends it.
  return shared.join(' ').replace(/[\s:;,.·–—-]+$/u, '');
}

/** A cluster's label: its issue, else its branch's ticket, else what its agents' names start with, else its first's name. */
function labelOf(tiles: readonly ArrangeTile[]): string {
  const row = crewIn(tiles);
  const linked = row.find((tile) => tile.issue !== null);
  if (linked !== undefined) return cutText(`${linked.issue}${linked.issueTitle ? ` ${linked.issueTitle}` : ''}`, MAX_LABEL);
  const ticket = unitOf(row);
  if (ticket !== null) return ticket;
  return cutText(commonStart(row.map((tile) => tile.name)) || row[0]!.name, MAX_LABEL);
}

/** A lane's key, stable across arranges: `issue:<id>` for its issue or the ticket in its branch, else its first tile's id. */
function laneKey(all: readonly ArrangeTile[]): string {
  const tiles = crewIn(all);
  const unit = tiles.find((tile) => tile.issue !== null)?.issue ?? unitOf(tiles);
  return unit === null ? (tiles[0] ?? all[0]!).id : `issue:${unit}`;
}

/** A zone's crew as lanes, by issue: what the top row holds (the lead, then the shells), and each lane's tiles by slot. */
export interface Lanes {
  top: ArrangeTile[];
  lanes: { key: string; label: string; slots: Record<LaneSlot, ArrangeTile[]> }[];
}

/** `tiles` as an arrange by issue puts them in lanes, whatever their places. */
export function lanesOf(tiles: readonly ArrangeTile[], links: readonly ArrangeLink[]): Lanes {
  const rows = rowsOf(crewIn(tiles), links, 'issue');
  return {
    top: rows.filter((row) => !row.unit).flatMap((row) => row.tiles),
    lanes: rows
      .filter((row) => row.unit)
      .map((row) => ({
        key: laneKey(row.tiles),
        label: labelOf(row.tiles),
        slots: Object.fromEntries(LANE_SLOTS.map((slot) => [slot, row.tiles.filter((tile) => slotOf(tile) === slot)])) as Record<LaneSlot, ArrangeTile[]>,
      })),
  };
}

/**
 * Whether an edge joins the tiles `a` and `b`, either way: the board draws the edges between two agents as one rail.
 * A reviewer joined by none draws none.
 */
const joins = (links: readonly ArrangeLink[], a: string, b: string) => links.some((link) => (link.from === a && link.to === b) || (link.from === b && link.to === a));

/** The least box holding both `a` and `b`. */
const hull = (a: Rect, b: Rect): Rect => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

/**
 * Where `tiles` go as a grid filling a zone `width` wide in their order, from grid row `fromRow` down, each on `grid`
 * and clear of `obstacles`.
 */
function gridFill(tiles: readonly ArrangeTile[], obstacles: readonly Rect[], width: number, grid: ZoneGrid, fromRow = 0): Map<string, Point> {
  const perRow = Math.max(1, Math.floor((width - 2 * grid.origin.x + grid.column - AGENT_TILE_SIZE.width) / grid.column));
  return intoSlots(
    tiles.map((tile) => ({ id: tile.id, ...sizeOf(tile) })),
    obstacles,
    (index) => gridPoint(index % perRow, Math.floor(index / perRow), grid),
    {
      gap: grid.gaps.tile,
      from: fromRow * perRow,
      fits: (index, _spot, size) => index % perRow === 0 || (index % perRow) + gridSpan(size, grid).columns <= perRow,
      // Past the cap, on the first row below everything placed: never on top of it.
      past: (taken) => gridPoint(0, gridRowAtOrBelow(Math.max(...taken.map((rect) => rect.y + rect.height)) + grid.gaps.lane, grid), grid),
    },
  );
}

/**
 * The tiles a grid lays out as rows do: every tile an edge joins to another of `tiles`, and the rest of its unit of
 * work (its chain, or by issue its issue's row), so a unit joined by edges keeps the layout its rails have room in.
 */
function joinedUnits(tiles: readonly ArrangeTile[], links: readonly ArrangeLink[], rows: readonly Row[], by: ArrangeBy): Set<string> {
  const ids = new Set(tiles.map((tile) => tile.id));
  const joined = new Set(links.filter((link) => link.from !== link.to && ids.has(link.from) && ids.has(link.to)).flatMap((link) => [link.from, link.to]));
  const units =
    by === 'issue'
      ? rows.filter((row) => row.unit).map((row) => row.tiles)
      : chainsOf(
          tiles.filter((tile) => !tile.lead && tile.kind === 'agent'),
          links,
        );
  for (const unit of units) if (unit.some((tile) => joined.has(tile.id))) for (const tile of unit) joined.add(tile.id);
  return joined;
}

/**
 * Where each of `tiles` goes in its zone (relative to it) when arranged, and the least size the zone must be to hold
 * them: at least its width now. Every tile goes on the zone's grid (`gridPoint`). `rows` puts each group on its own
 * row, every row's tiles in shared columns, each row pushed down whole past anything in its way; `grid` fills the zone's
 * width in the same order, as Tidy does.
 */
export function arrangeTiles(
  tiles: readonly ArrangeTile[],
  links: readonly ArrangeLink[],
  { rowRoom = 0, ...options }: ArrangeOptions,
): { positions: Map<string, Point>; clusters: ArrangedCluster[]; size: Size; notes: Map<string, Point> } {
  if (rowRoom === 0) return arrangedFromTop(tiles, links, options);
  const arranged = arrangedFromTop(tiles, links, { ...options, obstacles: options.obstacles?.map((rect) => ({ ...rect, y: rect.y - rowRoom })) });
  const down = ({ x, y }: Point): Point => ({ x, y: y + rowRoom });
  const allDown = (points: Map<string, Point>) => new Map([...points].map(([id, at]) => [id, down(at)]));
  return {
    positions: allDown(arranged.positions),
    clusters: arranged.clusters.map((cluster) => ({ ...cluster, labelAt: down(cluster.labelAt), noteAt: down(cluster.noteAt) })),
    size: { ...arranged.size, height: arranged.size.height + rowRoom },
    notes: allDown(arranged.notes),
  };
}

/** `arrangeTiles` from the zone's first row of tiles. */
function arrangedFromTop(
  tiles: readonly ArrangeTile[],
  links: readonly ArrangeLink[],
  options: Omit<ArrangeOptions, 'rowRoom'>,
): { positions: Map<string, Point>; clusters: ArrangedCluster[]; size: Size; notes: Map<string, Point> } {
  const crew = tiles.filter((tile) => !isItem(tile));
  const lead = crew.find((tile) => tile.lead);
  // An item placed beside its agent goes in that one's lane; beside the lead, in the lead's block; beside no agent in the
  // zone (none, one gone, a shell), in the sidebar, as do the items placed there.
  const besideLead = tiles.filter((tile) => isItem(tile) && placedAs(tile, crew) === 'cluster' && tile.owner === lead?.id).toSorted(byItem);
  const side = tiles.filter((tile) => isItem(tile) && placedAs(tile, crew) === 'sidebar').toSorted(byItem);
  const laid = tiles.filter((tile) => !besideLead.includes(tile) && !side.includes(tile));
  const wanted = [...(lead === undefined ? [] : (options.leadNotes ?? [])), ...besideLead.map((item) => ({ id: item.id, size: sizeOf(item) }))];
  if (wanted.length === 0 && side.length === 0) return { ...layoutTiles(laid, links, options), notes: new Map() };
  const grid = zoneGrid(options.spacing ?? 'normal');
  const { gaps } = grid;
  // The lead's notes are a block of at most `LEAD_NOTES_ACROSS` to a row, whatever the zone's width: a wrap that followed
  // the zone's width would change as the zone grew to fit, and move the crew at every arrange. The sidebar is one column
  // past it, its items one under another.
  const across = Math.min(wanted.length, LEAD_NOTES_ACROSS);
  const offsets = new Map<string, Point>();
  let [y, blockWidth] = [0, 0];
  for (let start = 0; start < wanted.length; start += across) {
    const line = wanted.slice(start, start + across);
    let x = 0;
    for (const { id, size } of line) {
      offsets.set(id, { x, y });
      x += size.width + gaps.tile;
    }
    blockWidth = Math.max(blockWidth, x - gaps.tile);
    y += Math.max(...line.map(({ size }) => size.height)) + gaps.tile;
  }
  const sideX = wanted.length === 0 ? 0 : blockWidth + gaps.tile;
  // A lane's gap apart, as rows are: room for what perches on the next.
  let sideY = 0;
  for (const item of side) {
    offsets.set(item.id, { x: sideX, y: sideY });
    sideY += sizeOf(item).height + gaps.lane;
  }
  const sideWidth = side.length === 0 ? blockWidth : sideX + Math.max(...side.map((item) => sizeOf(item).width));
  // A grid or masonry fills the zone's width, which the strip of the block and the sidebar is part of: lay them out in
  // what is left of it, so the zone fitted to crew, block and sidebar is the width it had and arranging again lays out
  // the same.
  const widthDriven = options.layout === 'grid' || options.layout === 'masonry';
  // Never narrower than a roughly square grid of the crew needs, whatever the zone's width: a floor that came from the
  // zone's would collapse the grid to one column in a zone narrower than the block, and it would stay so.
  const columns = Math.ceil(Math.sqrt(laid.length));
  const floor = columns * (Math.max(0, ...laid.map((tile) => sizeOf(tile).width)) + gaps.tile) - gaps.tile + 2 * gaps.padding;
  const reserved = { ...options, width: Math.max(floor, options.width - sideWidth - gaps.tile) };
  let first = layoutTiles(laid, links, widthDriven ? reserved : options);
  // What it laid out wider than that (lanes joined by edges, which no width narrows) is the width the next arrange would
  // lay it out in, so it is laid out in that now: arranging again moves nothing.
  if (widthDriven && laid.length > 0) {
    const reach = Math.max(...laid.map((tile) => first.positions.get(tile.id)!.x + sizeOf(tile).width)) + gaps.padding;
    if (reach > reserved.width) first = layoutTiles(laid, links, { ...reserved, width: reach });
  }
  const placed = [
    ...laid.map((tile) => sizedFootprint(first.positions.get(tile.id)!, sizeOf(tile))),
    ...first.clusters.flatMap((cluster) => [
      { ...cluster.labelAt, ...CLUSTER_LABEL_SIZE },
      { ...cluster.noteAt, ...cluster.noteSize },
    ]),
  ];
  // Right of everything the crew is laid out in, from the top of the crew (the lead's, but for a grid, which fills round
  // lanes), so no lane is ever pushed below the block; right of what stays put in the way too. The zone grows wider for
  // it, not taller.
  const top = laid.length === 0 ? grid.origin.y : Math.min(...laid.map((tile) => first.positions.get(tile.id)!.y));
  const blocks = [...wanted, ...side.map((item) => ({ id: item.id, size: sizeOf(item) }))];
  const boxAt = (x: number, { id, size }: { id: string; size: Size }): Rect => ({ x: x + offsets.get(id)!.x, y: top + offsets.get(id)!.y, ...size });
  let left = placed.length === 0 ? grid.origin.x : Math.max(...placed.map((rect) => rect.x + rect.width)) + gaps.tile;
  for (let step = 0; step <= (options.obstacles ?? []).length; step++) {
    const blocking = (options.obstacles ?? []).filter((obstacle) => blocks.some((block) => !clearOf(boxAt(left, block), [obstacle])));
    if (blocking.length === 0) break;
    left = Math.max(left + 1, ...blocking.map((obstacle) => obstacle.x + obstacle.width + gaps.tile));
  }
  const boxes = blocks.map((block) => boxAt(left, block));
  const positions = new Map(first.positions);
  const notes = new Map<string, Point>();
  const items = new Set([...besideLead, ...side].map((item) => item.id));
  blocks.forEach(({ id }, index) => (items.has(id) ? positions : notes).set(id, { x: boxes[index]!.x, y: boxes[index]!.y }));
  return { ...first, positions, notes, size: fittedSize([...placed, ...boxes], options.obstacles ?? [], grid) };
}

/** The most of the lead's own notes in a row of the block they are laid out as. */
const LEAD_NOTES_ACROSS = 4;

function layoutTiles(
  tiles: readonly ArrangeTile[],
  links: readonly ArrangeLink[],
  options: ArrangeOptions,
): { positions: Map<string, Point>; clusters: ArrangedCluster[]; size: Size } {
  const obstacles = options.obstacles ?? [];
  const grid = zoneGrid(options.spacing ?? 'normal');
  const { gaps } = grid;
  const clusters: ArrangedCluster[] = [];
  // A lane's note is as tall as its text needs, and never less than its slot (`least`).
  const noteSizeOf = (key: string, least: Size): Size => ({ width: Math.max(least.width, options.noteWidths?.get(key) ?? 0), height: Math.max(least.height, options.noteHeights?.get(key) ?? 0) });
  const rows = rowsOf(tiles, links, options.by);
  let positions: Map<string, Point>;
  // Wrap lays out lanes, so by role or state it lays the rows out as rows do. Masonry and a treemap pack groups: by role
  // or state, each role's or state's row.
  const packs = options.layout === 'masonry' || options.layout === 'treemap';
  if (options.layout === 'columns' || options.layout === 'cards' || (options.layout === 'wrap' && options.by === 'issue') || packs) {
    const isCluster = (row: Row) => options.clusters === true && options.by === 'issue' && row.unit;
    const headOf = (row: Row) => headSize(noteSizeOf(laneKey(row.tiles), HEAD_NOTE_SIZE));
    const cells = packs
      ? packedCells(rows, isCluster, headOf, (row) => (options.by === 'issue' ? !row.unit : row.segment === true || row.tiles.some((tile) => tile.lead)), (blocks, above) =>
          options.layout === 'masonry' ? masonry(blocks, grid, above, options.window, options.width) : treemap(blocks, grid, above, options.window),
        )
      : (options.layout === 'columns' ? columnCells : options.layout === 'cards' ? cardCells : wrapCells)(rows, isCluster, headOf);
    positions = placeCells(cells, links, obstacles, grid);
    for (const row of rows.filter(isCluster)) {
      const key = laneKey(row.tiles);
      const labelAt = positions.get(headId(key))!;
      positions.delete(headId(key));
      clusters.push({ key, label: labelOf(row.tiles), members: crewIn(row.tiles).map((tile) => tile.id), labelAt, noteAt: noteBelow(labelAt), noteSize: noteSizeOf(key, HEAD_NOTE_SIZE) });
    }
  } else if (options.layout === 'grid') {
    // A unit joined by edges goes as rows lay it out, from the top, and only the tiles no edge joins fill the grid, round
    // it: clear of its tiles and of the box round each two its rails join, where its rails and their tokens are. With
    // items placed on top, the top row and those items go as rows lay them out too, and the grid fills below them.
    const segmentAt = rows.findIndex((row) => row.segment === true);
    const head = segmentAt < 0 ? [] : rows.slice(0, segmentAt + 1).flatMap((row) => row.tiles);
    const inRows = new Set([...joinedUnits(tiles, links, rows, options.by), ...head.map((tile) => tile.id)]);
    // An item placed beside its agent goes where its agent goes: in the rows with it, or straight after it in the grid.
    const isClustered = (tile: ArrangeTile) => isItem(tile) && tile.place === 'cluster' && tiles.some((other) => other.id === tile.owner);
    for (const tile of tiles) if (isClustered(tile) && inRows.has(tile.owner!)) inRows.add(tile.id);
    const block = tiles.filter((tile) => inRows.has(tile.id));
    positions = block.length === 0 ? new Map() : layoutTiles(block, links, { ...options, layout: 'rows', clusters: false }).positions;
    const footprint = (tile: ArrangeTile) => sizedFootprint(positions.get(tile.id)!, sizeOf(tile));
    const railed = links.flatMap((link) => {
      const [from, to] = [block.find((tile) => tile.id === link.from), block.find((tile) => tile.id === link.to)];
      return from === undefined || to === undefined || from === to ? [] : [hull(footprint(from), footprint(to))];
    });
    const rest = rows
      .flatMap((row) => row.tiles)
      .filter((tile) => !inRows.has(tile.id) && !isClustered(tile))
      .flatMap((tile) => [tile, ...tiles.filter((item) => isClustered(item) && item.owner === tile.id && !inRows.has(item.id)).toSorted(byItem)]);
    const below = head.length === 0 ? 0 : gridRowAtOrBelow(Math.max(...head.map(footprint).map((rect) => rect.y + rect.height)) + gaps.lane, grid);
    for (const [id, spot] of gridFill(rest, [...obstacles, ...block.map(footprint), ...railed], options.width, grid, below)) positions.set(id, spot);
  } else {
    positions = new Map();
    // A cluster's label takes the column before its tiles.
    const isCluster = (row: Row) => options.clusters === true && options.by === 'issue' && row.unit;
    const columnsOf = (row: Row) => row.columns.map((column) => column + (isCluster(row) ? 1 : 0));
    const noteColumn = (row: Row) => Math.max(-1, ...row.columns) + 2;
    // Each column as wide as its widest tile, in px, and a rail's room past a tile of a row a rail runs past the right
    // of: past each tile from either end of the rail to the tile before the other, so its token has room whichever end
    // it is at, never on a tile between them. By issue a row is a lane, with its own widths: a wide tile (expanded, or
    // resized) or a rail spreads only its own lane, and lanes alike line up on the grid. By role or state the rows line
    // up whole, so a reviewer stays under what it reviews. The lead's row lines up with none.
    const advanceOf = (spanned: readonly Row[]): number[] => {
      const advance: number[] = [];
      for (const row of spanned) {
        const columns = columnsOf(row);
        const railAfter = new Set<number>();
        for (const [index, column] of columns.entries()) {
          for (const [other, to] of columns.entries()) {
            if (to > column && joins(links, row.tiles[index]!.id, row.tiles[other]!.id)) for (let between = column; between < to; between++) railAfter.add(between);
          }
        }
        columns.forEach((column, index) => {
          advance[column] = Math.max(advance[column] ?? 0, sizeOf(row.tiles[index]!).width + (railAfter.has(column) ? gaps.rail : gaps.tile));
        });
        if (isCluster(row)) advance[0] = Math.max(advance[0] ?? 0, CLUSTER_LABEL_SIZE.width + gaps.tile);
      }
      return advance;
    };
    const leads = (row: Row) => row.tiles.some((tile) => tile.lead);
    const shared = advanceOf(rows.filter((row) => !leads(row) && row.segment !== true));
    const startsIn = (row: Row): number[] =>
      columnStarts(leads(row) || row.segment === true || options.by === 'issue' ? advanceOf([row]) : shared, noteColumn(row) + 1, 0, grid);
    // A rail's room above each row a rail crosses the top of: one from a row above it to it, or to a row below it.
    const rowOf = new Map(rows.flatMap((row, index) => row.tiles.map((tile) => [tile.id, index] as const)));
    const crossings = links.flatMap((link) => {
      const [from, to] = [rowOf.get(link.from), rowOf.get(link.to)];
      return from === undefined || to === undefined || from === to ? [] : [[Math.min(from, to), Math.max(from, to)] as const];
    });
    const railAbove = (index: number) => crossings.some(([top, bottom]) => top < index && index <= bottom);
    let next = grid.origin.y;
    for (const [rowIndex, row] of rows.entries()) {
      const cluster = isCluster(row);
      const starts = startsIn(row);
      const xs = columnsOf(row).map((column) => starts[column]!);
      const noteSize = noteSizeOf(laneKey(row.tiles), CLUSTER_NOTE_SIZE);
      if (railAbove(rowIndex)) next += railRoomAbove(grid);
      const labelAt = (y: number) => ({ x: starts[0]!, y });
      const noteAt = (y: number) => ({ x: starts[noteColumn(row)]!, y });
      const parts = (y: number): Rect[] => [
        ...row.tiles.map((tile, index) => sizedFootprint({ x: xs[index]!, y }, sizeOf(tile))),
        ...(cluster
          ? [
              { ...labelAt(y), ...CLUSTER_LABEL_SIZE },
              { ...noteAt(y), ...noteSize },
            ]
          : []),
      ];
      const at = downPast(next, parts, obstacles, gaps.lane);
      row.tiles.forEach((tile, index) => positions.set(tile.id, { x: xs[index]!, y: at }));
      if (cluster) {
        clusters.push({
          key: laneKey(row.tiles),
          label: labelOf(row.tiles),
          members: crewIn(row.tiles).map((tile) => tile.id),
          labelAt: labelAt(at),
          noteAt: noteAt(at),
          noteSize,
        });
      }
      // As tall as its tallest tile, or its note, and a lane's gap (the next one's perch in it) below it.
      next = at + Math.max(...row.tiles.map((tile) => sizeOf(tile).height), cluster ? noteSize.height : 0) + gaps.lane;
    }
  }
  const placed = [
    ...tiles.map((tile) => ({ ...positions.get(tile.id)!, ...sizeOf(tile) })),
    ...clusters.flatMap((cluster) => [
      { ...cluster.labelAt, ...CLUSTER_LABEL_SIZE },
      { ...cluster.noteAt, ...cluster.noteSize },
    ]),
  ];
  return { positions, clusters, size: fittedSize(placed, obstacles, grid) };
}

/** Something put in a cell of a layout's own grid, before sizes and rails widen its columns and rows: a tile, or a lane's head. */
interface Cell {
  id: string;
  size: Size;
  column: number;
  row: number;
  /** Lined up with no other row's cells, at its own row's widths: the top row above lanes, or the lead's, so neither widens a lane's column. */
  alone?: boolean;
  /**
   * The line of cards it is in: lines share columns as compact tiles, and a wider tile (expanded, or resized) widens its
   * column within its own line only, so no card in another line is spread apart by it.
   */
  band?: number;
  /** The rows it runs down beside (a wrapped lane's head): only the last of them is made tall enough to hold it. 1 without. */
  span?: number;
}

/** A lane's head cell's id among the tiles' (where its label and note go). */
const headId = (key: string) => `#head:${key}`;
/** Where a lane's note goes in its head cell: below its label. */
const noteBelow = (labelAt: Point): Point => ({ x: labelAt.x, y: labelAt.y + CLUSTER_LABEL_SIZE.height + TILE_GAP });

/** A row's tiles in the order a lane takes them: by slot (implementer, reviewer, follow-up), or as they are for a row by role or state. */
const inSlotOrder = (row: Row): ArrangeTile[] =>
  row.unit ? [...LANE_SLOTS.flatMap((slot) => row.tiles.filter((tile) => !isItem(tile) && slotOf(tile) === slot)), ...row.tiles.filter(isItem)] : row.tiles;

/** Lanes as columns: the lead, the shells and the clocks stacked in the first, then a column per lane, its head cell first, its tiles under it. */
function columnCells(rows: readonly Row[], isCluster: (row: Row) => boolean, headOf: (row: Row) => Size): Cell[] {
  return rows.flatMap((row, column) => {
    const head = isCluster(row) ? [{ id: headId(laneKey(row.tiles)), size: headOf(row) }] : [];
    return [...head, ...inSlotOrder(row).map((tile) => ({ id: tile.id, size: sizeOf(tile) }))].map((cell, index) => ({ ...cell, column, row: index }));
  });
}

/**
 * A card per lane, flowed two across (three past four lanes) below the lead's row: on its first row its head cell, its
 * implementer and its reviewers; on its second, under them, its follow-up reviewers. Every card as wide as the widest,
 * an empty grid column between cards and an empty grid row between their rows, so each reads as a block of its own.
 */
function cardCells(rows: readonly Row[], isCluster: (row: Row) => boolean, headOf: (row: Row) => Size): Cell[] {
  const top = rows.filter((row) => !row.unit);
  const lanes = rows.filter((row) => row.unit);
  const cards = lanes.map((row) => {
    const head = isCluster(row) ? [{ id: headId(laneKey(row.tiles)), size: headOf(row) }] : [];
    const tiles = inSlotOrder(row).map((tile) => ({ id: tile.id, size: sizeOf(tile), slot: row.unit && !isItem(tile) ? slotOf(tile) : 'implementer' }));
    const first = [...head, ...tiles.filter((tile) => tile.slot !== 'follow-up')];
    const second = tiles.filter((tile) => tile.slot === 'follow-up');
    return [first.map((cell, column) => ({ ...cell, column, row: 0 })), second.map((cell, column) => ({ ...cell, column: head.length + column, row: 1 }))].flat();
  });
  const across = lanes.length > 4 ? 3 : 2;
  const width = Math.max(1, ...cards.flat().map((cell) => cell.column + 1));
  // Above lanes (by issue), the top row of the lead, the shells and the clocks lines up with no card; by role or state, the rows
  // are all top rows, lined up with each other but the lead's.
  const alone = (row: Row) => lanes.length > 0 || row.segment === true || row.tiles.some((tile) => tile.lead);
  const cells: Cell[] = top.flatMap((row, index) =>
    row.tiles.map((tile, column) => ({ id: tile.id, size: sizeOf(tile), column, row: index, ...(alone(row) ? { alone: true } : {}) })),
  );
  let row = top.length;
  for (let start = 0; start < cards.length; start += across) {
    const line = cards.slice(start, start + across);
    const band = start / across;
    line.forEach((card, index) => cells.push(...card.map(({ id, size, column, row: within }) => ({ id, size, column: index * (width + 1) + column, row: row + within, band }))));
    row += Math.max(...line.flat().map((cell) => cell.row + 1)) + 1;
  }
  return cells;
}

/** The most tiles on one row of a lane that wraps: the next goes on a new row under its first. */
const WRAP_AFTER = 4;

/**
 * Lanes that wrap: the top row (the lead, the shells and the clocks) as rows lay it out, then each lane below the one
 * before, its head cell in its first column and its tiles in slot order after it, a new row under the first of them
 * after every `WRAP_AFTER`. Each lane's columns are its own (`Cell.band`), so a wide tile spreads only its own lane.
 */
function wrapCells(rows: readonly Row[], isCluster: (row: Row) => boolean, headOf: (row: Row) => Size): Cell[] {
  const cells: Cell[] = [];
  let next = 0;
  for (const [band, row] of rows.entries()) {
    if (!row.unit) {
      cells.push(...row.tiles.map((tile, column) => ({ id: tile.id, size: sizeOf(tile), column, row: next, alone: true })));
      next++;
      continue;
    }
    const lines = Math.max(1, Math.ceil(row.tiles.length / WRAP_AFTER));
    const head = isCluster(row) ? [{ id: headId(laneKey(row.tiles)), size: headOf(row), column: 0, row: next, band, span: lines }] : [];
    const tiles = inSlotOrder(row).map((tile, index) => ({
      id: tile.id,
      size: sizeOf(tile),
      column: head.length + (index % WRAP_AFTER),
      row: next + Math.floor(index / WRAP_AFTER),
      band,
    }));
    cells.push(...head, ...tiles);
    next += lines;
  }
  return cells;
}

/** A group a packed layout places whole: a lane, or by role or state a row, and its head cell's size if it has one. */
interface Group {
  row: Row;
  head?: Size;
}

/** A group's cells from its own first column and row, and how many of each it takes up. */
interface Block {
  cells: Cell[];
  columns: number;
  rows: number;
}

/**
 * `group` as a block: its head cell in its first column, running down beside its tiles, and its tiles in slot order
 * after it, a new row under the first of them after every `across`; as many rows as the more of its tiles' and its head's.
 */
function blockOf({ row, head }: Group, across: number, grid: ZoneGrid): Block {
  const tiles = inSlotOrder(row);
  const rows = Math.max(Math.ceil(tiles.length / across), head === undefined ? 1 : gridSpan(head, grid).rows);
  const first = head === undefined ? [] : [{ id: headId(laneKey(row.tiles)), size: head, column: 0, row: 0, span: rows }];
  const cells = tiles.map((tile, index) => ({ id: tile.id, size: sizeOf(tile), column: first.length + (index % across), row: Math.floor(index / across) }));
  return { cells: [...first, ...cells], columns: first.length + Math.min(across, tiles.length), rows };
}

/** `block`'s cells moved `column` along and `row` down. */
const shifted = (block: Block, column: number, row: number): Cell[] => block.cells.map((cell) => ({ ...cell, column: cell.column + column, row: cell.row + row }));

/**
 * A packed layout: the top row (the lead, the shells and the clocks by issue, else the lead's row: `isTop`) as rows lay
 * it out, and below it each other row as a group, where `pack` puts it (told how many rows are `above` it). Columns are
 * shared, so a wide tile widens its column whole, and no two groups' cells ever share one: no group overlaps another.
 */
function packedCells(
  rows: readonly Row[],
  isCluster: (row: Row) => boolean,
  headOf: (row: Row) => Size,
  isTop: (row: Row) => boolean,
  pack: (groups: readonly Group[], above: number) => Cell[],
): Cell[] {
  const tops = rows.filter(isTop);
  const top = tops.flatMap((row, index) => row.tiles.map((tile, column) => ({ id: tile.id, size: sizeOf(tile), column, row: index, alone: true })));
  const groups = rows.filter((row) => !isTop(row)).map((row) => (isCluster(row) ? { row, head: headOf(row) } : { row }));
  const above = tops.length;
  return [...top, ...pack(groups, above).map((cell) => ({ ...cell, row: cell.row + above }))];
}

/** The shape a treemap packs to with no app window open: a laptop screen's. */
const PACKED_SHAPE = 16 / 10;

/** The shape, width over height, of a zone holding `columns` grid columns and `rows` grid rows, its padding round them. */
const shapeOf = (columns: number, rows: number, grid: ZoneGrid) => (columns * grid.column + 2 * grid.origin.x) / (rows * grid.row + 2 * grid.origin.y);

/**
 * Masonry: each group a block whose tiles wrap after `WRAP_AFTER`, in order into the shortest of `across` columns of
 * blocks (the leftmost of the shortest), each as wide as its widest block, a free grid column between them. As many
 * columns as make the whole (the rows `above` it too) nearest `window`'s shape; with no window, the most whose width the
 * zone's `width` holds, so a zone fitted to its masonry packs it the same way again.
 */
function masonry(groups: readonly Group[], grid: ZoneGrid, above: number, window: Size | undefined, width: number): Cell[] {
  const blocks = groups.map((group) => blockOf(group, WRAP_AFTER, grid));
  if (blocks.length === 0) return [];
  /** The blocks stacked in `across` columns: where each goes, in grid cells, and how many columns and rows they take up. */
  const stack = (across: number) => {
    const heights: number[] = Array.from({ length: across }, () => 0);
    const widths: number[] = Array.from({ length: across }, () => 0);
    const into = blocks.map((block) => {
      const column = heights.indexOf(Math.min(...heights));
      const row = heights[column]!;
      heights[column] = row + block.rows;
      widths[column] = Math.max(widths[column]!, block.columns);
      return { column, row };
    });
    const starts = widths.map((_, column) => widths.slice(0, column).reduce((sum, each) => sum + each + 1, 0));
    return { at: into.map(({ column, row }) => ({ column: starts[column]!, row })), columns: starts.at(-1)! + widths.at(-1)!, rows: Math.max(...heights) };
  };
  const counts = Array.from({ length: blocks.length }, (_, index) => index + 1);
  let across = 1;
  if (window !== undefined && window.width > 0 && window.height > 0) {
    const misfit = (count: number) => {
      const { columns, rows } = stack(count);
      return Math.abs(Math.log(shapeOf(columns, rows + above, grid) / (window.width / window.height)));
    };
    for (const count of counts) if (misfit(count) < misfit(across)) across = count;
  } else {
    const held = Math.floor((width - 2 * grid.origin.x + grid.column - AGENT_TILE_SIZE.width) / grid.column);
    for (const count of counts) if (stack(count).columns <= held) across = count;
  }
  const { at } = stack(across);
  return blocks.flatMap((block, index) => shifted(block, at[index]!.column, at[index]!.row));
}

/**
 * `areas`, largest first, as a squarified treemap of `into`: strips along its shorter side, each taking areas while that
 * keeps its worst rectangle nearer square, so every area gets a rectangle of its size, as near square as it can be.
 */
function squarify(areas: readonly number[], into: Rect): Rect[] {
  const rects: Rect[] = [];
  let { x, y, width, height } = into;
  const worst = (strip: readonly number[], side: number) => {
    const sum = strip.reduce((total, area) => total + area, 0);
    return Math.max(...strip.map((area) => Math.max((side * side * area) / (sum * sum), (sum * sum) / (side * side * area))));
  };
  for (let start = 0; start < areas.length; ) {
    const side = Math.min(width, height);
    let end = start + 1;
    while (end < areas.length && worst(areas.slice(start, end + 1), side) <= worst(areas.slice(start, end), side)) end++;
    const strip = areas.slice(start, end);
    const sum = strip.reduce((total, area) => total + area, 0);
    if (width >= height) {
      const thick = sum / height;
      let along = y;
      for (const area of strip) {
        rects.push({ x, y: along, width: thick, height: area / thick });
        along += area / thick;
      }
      x += thick;
      width -= thick;
    } else {
      const thick = sum / width;
      let along = x;
      for (const area of strip) {
        rects.push({ x: along, y, width: area / thick, height: thick });
        along += area / thick;
      }
      y += thick;
      height -= thick;
    }
    start = end;
  }
  return rects;
}

/**
 * `group` as a block `across` wide, filled row by row in slot order: its head cell first, running down as many rows as
 * it takes, then its tiles round it.
 */
function filledBlock({ row, head }: Group, across: number, grid: ZoneGrid): Block {
  const tall = head === undefined ? 0 : gridSpan(head, grid).rows;
  const tiles = inSlotOrder(row);
  const spots: { column: number; row: number }[] = [];
  for (let spot = tall > 0 ? 1 : 0; spots.length < tiles.length; spot++) {
    const [column, line] = [spot % across, Math.floor(spot / across)];
    if (column > 0 || line >= tall) spots.push({ column, row: line });
  }
  const first = head === undefined ? [] : [{ id: headId(laneKey(row.tiles)), size: head, column: 0, row: 0, span: tall }];
  const cells = [...first, ...tiles.map((tile, index) => ({ id: tile.id, size: sizeOf(tile), ...spots[index]! }))];
  return { cells, columns: Math.max(...cells.map((cell) => cell.column + 1)), rows: Math.max(tall, ...spots.map((spot) => spot.row + 1)) };
}

/**
 * A treemap: each group a rectangle sized by its cells (its tiles and its head), squarified into a box of `window`'s
 * shape (`PACKED_SHAPE` with none) once the rows `above` it and the zone's padding are counted, as the board draws it;
 * then put on the grid and filled as a block as wide as it is. Approximate: a rectangle too small for its block grows,
 * down past whatever it would overlap, so none ever does. Never the zone's own shape: the arrange fits the zone to what
 * it packed, a little narrower each time, so the next would pack narrower still.
 */
function treemap(groups: readonly Group[], grid: ZoneGrid, above: number, window: Size | undefined): Cell[] {
  const areas = groups.map((group) => (group.row.tiles.length + (group.head === undefined ? 0 : 1)) * grid.column * grid.row);
  const total = areas.reduce((sum, area) => sum + area, 0);
  if (total === 0) return [];
  // The largest first, and between groups as large, the one first in order.
  const order = areas.map((_, index) => index).toSorted((a, b) => areas[b]! - areas[a]! || a - b);
  // A box `total` big whose width, its padding added, over its height, the rows above and its padding added, is `aspect`.
  const aspect = window !== undefined && window.width > 0 && window.height > 0 ? window.width / window.height : PACKED_SHAPE;
  const b = aspect * (above * grid.row + 2 * grid.origin.y) - 2 * grid.origin.x;
  const height = (Math.sqrt(b * b + 4 * aspect * total) - b) / (2 * aspect);
  const rects = squarify(
    order.map((index) => areas[index]!),
    { x: 0, y: 0, width: total / height, height },
  );
  const taken = new Set<string>();
  const cells: Cell[] = [];
  for (const [at, index] of order.entries()) {
    const rect = rects[at]!;
    const left = Math.round(rect.x / grid.column);
    const block = filledBlock(groups[index]!, Math.max(1, Math.round((rect.x + rect.width) / grid.column) - left), grid);
    const spots = (top: number) => Array.from({ length: block.columns * block.rows }, (_, cell) => `${left + (cell % block.columns)},${top + Math.floor(cell / block.columns)}`);
    let top = Math.round(rect.y / grid.row);
    while (spots(top).some((spot) => taken.has(spot))) top++;
    for (const spot of spots(top)) taken.add(spot);
    cells.push(...shifted(block, left, top));
  }
  return cells;
}

/**
 * Where `cells` go, in px: every column as wide as its widest cell (a line of cards' widest in its own line, the lead's
 * row's its own: `Cell.band`, `Cell.alone`), and a rail's room past each column a rail runs along within a row, each on
 * the grid where that costs nothing (`columnStarts`), an empty one a grid column of space; every row as tall as its
 * tallest, and a rail's room above each row a rail crosses; each row pushed down whole past what it may not move
 * (`obstacles`).
 */
function placeCells(cells: readonly Cell[], links: readonly ArrangeLink[], obstacles: readonly Rect[], grid: ZoneGrid): Map<string, Point> {
  const { gaps } = grid;
  const byId = new Map(cells.map((cell) => [cell.id, cell]));
  const railAbove = new Set<number>();
  for (const { from, to } of links) {
    const [a, b] = [byId.get(from), byId.get(to)];
    if (a === undefined || b === undefined || a === b || a.row === b.row) continue;
    for (let row = Math.min(a.row, b.row) + 1; row <= Math.max(a.row, b.row); row++) railAbove.add(row);
  }
  /** Where each column of `group` starts: as wide as its widest cell, and a rail's room past it where a rail runs along a row of the group. */
  const startsOf = (group: readonly Cell[]): number[] => {
    const inGroup = new Set(group);
    const railAfter = new Set<number>();
    for (const { from, to } of links) {
      const [a, b] = [byId.get(from), byId.get(to)];
      if (a === undefined || b === undefined || a === b || a.row !== b.row || !inGroup.has(a) || !inGroup.has(b)) continue;
      for (let column = Math.min(a.column, b.column); column < Math.max(a.column, b.column); column++) railAfter.add(column);
    }
    const advance: number[] = [];
    for (const cell of group) advance[cell.column] = Math.max(advance[cell.column] ?? 0, cell.size.width + (railAfter.has(cell.column) ? gaps.rail : gaps.tile));
    return columnStarts(advance, advance.length, grid.column, grid);
  };
  const groupOf = (cell: Cell): string => (cell.alone === true ? `alone:${cell.row}` : cell.band === undefined ? 'shared' : `band:${cell.band}`);
  const groups = new Map<string, Cell[]>();
  for (const cell of cells) groups.set(groupOf(cell), [...(groups.get(groupOf(cell)) ?? []), cell]);
  const starts = new Map([...groups].map(([key, group]) => [key, startsOf(group)]));
  const xOf = (cell: Cell) => starts.get(groupOf(cell))![cell.column]!;
  const positions = new Map<string, Point>();
  const rows = Math.max(0, ...cells.map((cell) => cell.row + 1));
  const lastRowOf = (cell: Cell) => cell.row + (cell.span ?? 1) - 1;
  /** Where the cells running down past their first row reach, by the row they end in. */
  const reaches = new Map<number, number>();
  let next = grid.origin.y;
  for (let row = 0; row < rows; row++) {
    const inRow = cells.filter((cell) => cell.row === row);
    // An empty row is a grid row of space, and as much more as a cell running down to it reaches past it.
    if (inRow.length === 0) {
      next = Math.max(next + grid.row, (reaches.get(row) ?? 0) + gaps.lane);
      continue;
    }
    if (railAbove.has(row)) next += railRoomAbove(grid);
    const at = downPast(next, (y) => inRow.map((cell) => sizedFootprint({ x: xOf(cell), y }, cell.size)), obstacles, gaps.lane);
    for (const cell of inRow) positions.set(cell.id, { x: xOf(cell), y: at });
    for (const cell of inRow.filter((each) => lastRowOf(each) > row)) reaches.set(lastRowOf(cell), Math.max(reaches.get(lastRowOf(cell)) ?? 0, at + cell.size.height));
    next = Math.max(at + Math.max(0, ...inRow.filter((cell) => lastRowOf(cell) === row).map((cell) => cell.size.height)), reaches.get(row) ?? 0) + gaps.lane;
  }
  return positions;
}

/**
 * Where each column starts, in px, from the zone's first: column `c` on `grid` (`gridPoint`) unless the one before it
 * (`advance`: its widest thing and the gap after it) reaches past that, so compact columns line up on the grid and a wide
 * tile or a rail spreads only what follows it, by no more than it needs. A column with nothing in it takes `empty`.
 */
function columnStarts(advance: readonly (number | undefined)[], count: number, empty: number, grid: ZoneGrid): number[] {
  const starts: number[] = [];
  for (let column = 0; column < count; column++) {
    const onGrid = gridPoint(column, 0, grid).x;
    starts.push(column === 0 ? onGrid : Math.max(onGrid, starts[column - 1]! + (advance[column - 1] ?? empty)));
  }
  return starts;
}

/**
 * The top, at or below `y`, at which a row whose parts at a top are `parts` keeps clear of `obstacles`: down past the
 * lowest obstacle in the way, a lane gap (`laneGap`) below it, until nothing is, each step passing one; never past the
 * cap still in the way, below them all.
 */
function downPast(y: number, parts: (y: number) => Rect[], obstacles: readonly Rect[], laneGap: number): number {
  const below = (rects: readonly Rect[]) => Math.max(...rects.map((rect) => rect.y + rect.height)) + laneGap;
  const blockedAt = (at: number) => obstacles.filter((obstacle) => parts(at).some((rect) => !clearOf(rect, [obstacle])));
  let at = y;
  for (let step = 0; step <= obstacles.length && blockedAt(at).length > 0; step++) at = Math.max(at + 1, below(blockedAt(at)));
  return blockedAt(at).length > 0 ? Math.max(at, below(obstacles)) : at;
}

/**
 * The size a zone fits what it holds at: what was laid out in it (`placed`) and what stays put (`fixed`), with its
 * padding and a tile's gap below, at `grid`'s spacing; never less than a zone's least size. Smaller than it was, it shrinks.
 */
export function fittedSize(placed: readonly Rect[], fixed: readonly Rect[], grid: ZoneGrid = NORMAL_GRID): Size {
  const { tile, padding } = grid.gaps;
  const width = Math.max(MIN_ZONE_SIZE.width, ...[...placed, ...fixed].map((rect) => rect.x + rect.width + padding));
  const height = Math.max(
    MIN_ZONE_SIZE.height,
    zoneHeightFor(0, width, grid),
    ...placed.map((rect) => rect.y + rect.height + tile + padding),
    ...fixed.map((rect) => rect.y + rect.height + padding),
  );
  return { width, height };
}

/**
 * Where the parts of `clusters` (an arrange by issue's, by key) go when the crew is arranged another way, so none is
 * lost: each cluster a row of `grid` of its own (more for a tall note, `noteSize` by its key) from the cell `from` down,
 * its label in `from`'s column and its note in the next, each row clear of `obstacles`.
 */
export function parkClusters(
  clusters: readonly string[],
  from: { column: number; row: number },
  obstacles: readonly Rect[],
  noteSize: (key: string) => Size = () => CLUSTER_NOTE_SIZE,
  grid: ZoneGrid = NORMAL_GRID,
): Pick<ArrangedCluster, 'key' | 'labelAt' | 'noteAt'>[] {
  const { column } = from;
  let row = from.row;
  return clusters.map((key) => {
    const note = noteSize(key);
    const parts = (at: number): Rect[] => [
      { ...gridPoint(column, at, grid), ...CLUSTER_LABEL_SIZE },
      { ...gridPoint(column + 1, at, grid), ...note },
    ];
    const start = row;
    while (row - start < MAX_SEARCH_STEPS && !parts(row).every((rect) => clearOf(rect, obstacles))) row++;
    // Past the cap, on the first row below everything in the way: never on top of it.
    if (row - start >= MAX_SEARCH_STEPS) row = gridRowAtOrBelow(Math.max(...obstacles.map((rect) => rect.y + rect.height)) + grid.gaps.tile, grid);
    const at = row;
    row += gridSpan(note, grid).rows;
    return { key, labelAt: gridPoint(column, at, grid), noteAt: gridPoint(column + 1, at, grid) };
  });
}
