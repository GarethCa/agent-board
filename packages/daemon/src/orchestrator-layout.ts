// Orchestrators lay out their zone (`agent-board move`, `arrange`, `zone`, `note`): move tiles, arrange a crew, make
// groups and notes. Each is checked and logged as every orchestrator method is (`OrchestratorAccess`), and acts through
// the methods the board's own drags and menus call (`agent.move`, `item.create`, `zone.dissolve`…), placed by the
// board's own rules (`board-layout.ts`), so nothing here keeps a state of its own but who made a group or note.
import type { DatabaseSync } from 'node:sqlite';
import { agentNoteAuthor, agentNoteData, agentNoteSize } from './agent-notes.ts';
import { arrangeBoard, zoneRoom } from './arrange-board.ts';
import { agentOfItem } from './item-makers.ts';
import { arrangeTiles, CLUSTER_LABEL_SIZE, CLUSTER_NOTE_SIZE, fittedSize, lanesOf, LANE_SLOTS, parkClusters, placedAs, type ArrangeTile, type ArrangedCluster } from './board-arrange.ts';
import { layOutSpine, type SpinePlace, type SpinePlaces, type SpineTail } from './spine-layout.ts';
import { oneLineWidth, rowItemPlan, rowItemsOf, tilesTop, TOP_ROW_MOST_WIDTH, topRow, zoneTileGrid } from './zone-top-row.ts';
import { DONE_LINE_KIND, doneLineData, doneLineDataProblem, doneTicketOf, gatheredTo, gatherTo, isFinished, spineViewKey } from './zone-clean-up.ts';
import {
  AGENT_TILE_SIZE,
  besideSpot,
  clamp,
  clearOf,
  freeItemSpot,
  freeZoneSpot,
  freeTileSlot,
  gridColumnAtOrRight,
  gridPoint,
  gridRowAtOrBelow,
  nearestFreeSpot,
  overlaps,
  packTiles,
  PERCH_ROOM,
  rotatedBounds,
  sizedFootprint,
  slotUnplaced,
  snapToGrid,
  TILE_GAP,
  EXPANDED_HIDDEN_VIEW_KEY,
  expandedRoomFrom,
  EXPANDED_SIZES_VIEW_KEY,
  EXPANDED_VIEW_KEY,
  expandedSizesFrom,
  TILE_SIZES_VIEW_KEY,
  UNFOLDED_VIEW_KEY,
  OVERLAPS_VIEW_KEY,
  PUT_DOWN_VIEW_KEY,
  withoutFreed,
  ZONE_GAP,
  CHIP_SIZE,
  inFreeArea,
  isFolded,
  laysOutItsTiles,
  unfoldedFrom,
  tileSizeKey,
  SPACING_GAPS,
  zoneGrid,
  type Point,
  type Rect,
  type Size,
  type ZoneTile,
} from './board-layout.ts';
import { makeRoom } from './board-room.ts';
import type { BoardConnection } from './board.ts';
import { notReadBecause } from './item-scope.ts';
import { checkedData } from './items.ts';
import { keyedQueue } from './keyed-queue.ts';
import type { ActivityEntry, Orchestrator, OrchestratorAccess } from './orchestrator-types.ts';
import { finiteNumberParam, invalidParams, oneOf, optionalBooleanParam, optionalCountParam, optionalStringParam, paramsObject, placementsParam, stringParam } from './params.ts';
import type { RemoveAskEnd, RemoveAskStore } from './remove-asks.ts';
import {
  AGENT_STATES,
  DEFAULT_ASK_WAIT_MS,
  MAX_ASK_WAIT_MS,
  type ItemDeleteResult,
  type RemoveAskResult,
  ARRANGE_BYS,
  ARRANGE_ITEM_KINDS,
  ARRANGE_LAYOUTS,
  ARRANGE_PLACEMENTS,
  arrangeItemKind,
  placementsOf,
  type ArrangeItemKind,
  type ArrangePlacement,
  type ArrangePlacements,
  type ZoneMapPlaced,
  BOARD_ERROR,
  COLOR_SLOTS,
  DEFAULT_ARRANGE_SETTINGS,
  DEFAULT_ZONE_SIZE,
  DONE_LINE_HEIGHT,
  ZONE_LAYOUT_CHOICES,
  zoneLayoutChoiceFields,
  NOTE_KINDS,
  CONNECTOR_STYLES,
  MAX_CONNECTOR_LABEL,
  CAPTURE_MARGIN,
  CAPTURE_STYLES,
  MAX_CAPTURE_SIDE,
  RELATIONS,
  SECTIONED_SHAPES,
  FILL_SLOTS,
  FILL_SLOT_COLORS,
  SHAPE_SECTIONS,
  SHAPE_TYPES,
  MAX_STICKY_TEXT,
  MAX_TEXT_LENGTH,
  SLOT_COLORS,
  STICKY_COLORS,
  STICKY_SIZE,
  TEXT_PRESET_FONT_SIZES,
  TILE_SIDES,
  type Agent,
  type OrchestratorSpawned,
  type ArrangeBy,
  type ArrangeLayout,
  type ArrangeResult,
  type BoardArrangeResult,
  type ClosedKept,
  type ArrangeSettings,
  type ExpandedBox,
  type BoardItem,
  type CleanUpResult,
  type CleanUpUndo,
  type DoneTicket,
  type BoardPlace,
  type Connector,
  type DaemonCall,
  type DaemonEvent,
  type DaemonMethods,
  type ExternalSession,
  type LayoutMoved,
  type HuddleArrangeResult,
  type HuddleBoardPlace,
  type LayoutPlace,
  type LayoutTarget,
  type NoteKind,
  type ColorSlot,
  type FillSlot,
  isLineBudget,
  isOrchestratorRole,
  MAX_AGENT_NOTE_LINES,
  MAX_AGENT_NOTE_SIZE,
  MIN_AGENT_NOTE_SIZE,
  newShapeData,
  type ShapeType,
  statusLine,
  type Shell,
  type TileSide,
  type Zone,
  type ZoneLayoutRule,
  type CaptureStyle,
  type ZoneMap,
  type ZoneMapThing,
  startedByHand,
} from './protocol.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';
import { cutText, plural } from './text-words.ts';
import { spotOnHuddleBoard } from './huddle-board.ts';
import { arrangeHuddleBoard, heldByHuddle, helpersOf, ownHuddleBoard } from './huddles.ts';
import { reviewedBy, workTilesOf } from './work-units.ts';
import { STAGE_BOARD_KIND, stageBoardData, stageBoardMembers } from './stage-board.ts';
import { buildZoneMap } from './zone-map.ts';
import { facingSides, shapeSize } from './diagram.ts';
import { layOutDiagram, MAX_MERMAID_LENGTH, parseMermaid } from './mermaid.ts';
import type { CaptureHost } from './zone-captures.ts';
import type { LayoutMeasures } from './layout-measures.ts';
import type { ZoneTable } from './zones.ts';
import { zoneSketch, type SketchLine } from './zone-sketch.ts';

export type LayoutMethods = Pick<
  DaemonMethods,
  | 'orchestrator.move'
  | 'orchestrator.arrange'
  | 'orchestrator.arrangeBoard'
  | 'orchestrator.arrangeHuddle'
  | 'orchestrator.map'
  | 'orchestrator.screenshot'
  | 'orchestrator.addZone'
  | 'orchestrator.changeZone'
  | 'orchestrator.removeZone'
  | 'orchestrator.zoneLayout'
  | 'orchestrator.addNote'
  | 'orchestrator.editNote'
  | 'orchestrator.removeNote'
  | 'orchestrator.addShape'
  | 'orchestrator.addDiagram'
  | 'orchestrator.editShape'
  | 'orchestrator.removeShape'
  | 'orchestrator.connect'
  | 'orchestrator.editConnector'
  | 'orchestrator.removeConnector'
  | 'zone.followRule'
  | 'zone.cleanUp'
  | 'zone.undoCleanUp'
  | 'zone.putBackDone'
  | 'zone.moveToDone'
>;

export interface LayoutHandlerOptions {
  db: DatabaseSync;
  access: OrchestratorAccess;
  call: DaemonCall;
  /** Starts an agent as an orchestrator (`orchestrators.ts`): a reviewer it starts then joins its implementer's cluster. */
  spawn: (params: unknown, connection: BoardConnection) => Promise<OrchestratorSpawned>;
  /** Closes (or removes) an agent as an orchestrator (`orchestrators.ts`): its zone is then arranged, if its orchestrator arranges by itself. */
  close: (params: unknown, connection: BoardConnection) => Promise<ClosedKept | null>;
  /** Writes a line to the daemon's log: a reviewer that started but could not join its cluster. */
  warn?: (message: string) => void;
  /** Asks the app for a picture of a zone (`zone-captures.ts`). */
  capture: CaptureHost['request'];
  /** How the app draws the board, as it measured it (`layout-measures.ts`). */
  measures: LayoutMeasures;
  /** The zones' tiles placed by hand (`zones.ts`): putting one back under its zone's rule drops its mark. */
  zones: Pick<ZoneTable, 'dropHandPlaced'>;
  /** Of `list`, the items `connection` reads: a steps, queue, crew or to-do card only where its audience takes it in. */
  visible: (list: BoardItem[], connection: BoardConnection) => BoardItem[];
  /** Tells every client: an open board hears the overlaps an arrange ends. */
  broadcast: (event: DaemonEvent) => void;
  /** The user's Allow/Deny on removing a zone that holds what is theirs to give up (`remove-asks.ts`). */
  removeAsks: Pick<RemoveAskStore, 'ask'>;
}

/** How the Lanes rule arranges its zone. Spine lays its zone out by a pass of its own (`spineIn`). */
const LANES_ARRANGE: { by: ArrangeBy; layout: ArrangeLayout } = { by: 'issue', layout: 'rows' };

/** Each layout rule's name in a refusal. */
const RULE_NAMES: Record<Exclude<ZoneLayoutRule, 'off'>, string> = { lanes: 'Lanes', spine: 'Spine' };

/** The refusal to arrange `zone`, which keeps a rule, any other way. */
const keepsRule = (zone: Zone): RpcMethodError =>
  invalidParams(`${zone.name} keeps the ${zone.layoutRule === 'off' ? '' : RULE_NAMES[zone.layoutRule]} rule: set it free first (zone layout free) to arrange it another way`);


/** A band or a head-column tile the rule laid out: where, and the tiles in it. */
interface SpineLaid extends Rect {
  of: string[];
}

/** A Spine zone's state: each band's place, by its key and by its tiles' ids. */
interface SpineSaved {
  places: SpinePlaces;
  /** The agents the user started by hand that the user dragged into the layout, so the rule lays them out with the rest. */
  joined?: string[];
  /**
   * What the rule last laid out (each band, and each tile of the lead's column), relative to the zone, with the tiles in
   * it: a tile dropped on one it isn't in joins.
   */
  laid?: SpineLaid[];
  /** The tickets the user put back from the Done line: Clean up leaves them on the board until they are moved to Done by hand. */
  keptOut?: string[];
}

const isSpinePlace = (value: unknown): value is SpinePlace =>
  typeof value === 'object' && value !== null && [(value as SpinePlace).line, (value as SpinePlace).rank].every((n) => Number.isInteger(n) && n >= 0);

/** The Spine state saved in the view store, if it reads as one. */
function spineSaved(value: unknown): SpineSaved | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { places, joined, laid, keptOut } = value as Record<string, unknown>;
  if (typeof places !== 'object' || places === null || Array.isArray(places)) return undefined;
  const isLaid = (rect: unknown): rect is SpineLaid =>
    typeof rect === 'object' &&
    rect !== null &&
    [(rect as Rect).x, (rect as Rect).y, (rect as Rect).width, (rect as Rect).height].every(Number.isFinite) &&
    Array.isArray((rect as SpineLaid).of) &&
    (rect as SpineLaid).of.every((key) => typeof key === 'string');
  return {
    places: Object.fromEntries(Object.entries(places).filter((entry): entry is [string, SpinePlace] => isSpinePlace(entry[1]))),
    ...(Array.isArray(joined) ? { joined: joined.filter((key): key is string => typeof key === 'string') } : {}),
    ...(Array.isArray(laid) ? { laid: laid.filter(isLaid) } : {}),
    ...(Array.isArray(keptOut) ? { keptOut: keptOut.filter((key): key is string => typeof key === 'string') } : {}),
  };
}

/** The zone `id` names on `board`, refused unless it keeps the Spine rule: only a Spine zone has bands to clean up. */
function spineZone(board: Board, id: string): Zone {
  const zone = board.zones.find((each) => each.id === id);
  if (zone === undefined) throw invalidParams(`no zone ${id}`);
  if (zone.layoutRule !== 'spine') throw invalidParams(`${zone.name} isn't laid out by Spine: Clean up gathers a Spine zone's bands`);
  return zone;
}

/** A Clean up's Undo as `value` (from the app) holds it, refused if it doesn't read as one. */
function cleanUpUndo(value: unknown): CleanUpUndo {
  const undo = value as Partial<CleanUpUndo> | null;
  const items = undo?.items;
  const itemsOk =
    Array.isArray(items) &&
    items.every((each) => typeof each === 'object' && each !== null && typeof each.id === 'string' && Number.isFinite(each.x) && Number.isFinite(each.y) && (each.gatheredTo === null || typeof each.gatheredTo === 'string'));
  if (typeof undo !== 'object' || undo === null || !itemsOk || (undo.doneLine !== null && (typeof undo.doneLine !== 'object' || doneLineDataProblem(undo.doneLine as unknown as Record<string, unknown>) !== null))) {
    throw invalidParams("undo must be a Clean up's { spine, items, doneLine }");
  }
  return { spine: undo.spine ?? null, items: items.map(({ id, x, y, gatheredTo: to }) => ({ id, x, y, gatheredTo: to })), doneLine: undo.doneLine ?? null };
}

/** Whether `zone` is laid out as its tiles are put: free, with no rule (a zone not found, as it was). */
const laidOutByHand = (zone: Pick<Zone, 'layoutMode' | 'layoutRule'> | undefined): boolean =>
  zone === undefined || (zone.layoutMode === 'free' && zone.layoutRule === 'off');

/**
 * Whether a layout `me` runs leaves `agent`'s tile where it is: one the user started by hand, unless `me` is that one,
 * or acts for the user. An agent may move one by name (`move`); arranging, making room and a zone's rule never do.
 */
const staysPut = (me: Orchestrator, agent: Agent): boolean =>
  me.agent !== null && agent.sessionId !== me.agent.sessionId && startedByHand(agent);

/**
 * Whether a layout `me` runs leaves `agent`'s tile where it is: one pinned expanded, whoever lays it out, the user and
 * a zone's rule too, and nothing moves it by name either; else as `staysPut`. What is laid out goes round it.
 */
const keptInPlace = (me: Orchestrator, agent: Agent): boolean => agent.pinnedExpanded || staysPut(me, agent);

/**
 * Who lays a zone out by its rule: on the user's side, as the board's own Tidy is, whoever's change set it off; named
 * as the rule in the activity log, which it writes to only when it moved something.
 */

const THE_RULE: Orchestrator = { sessionId: 'user', name: 'the rule', zoneId: null, repoRoot: '', agent: null };

/** Where each orchestrator's arrange settings are kept (`ArrangeSettings`), by its session id. */
const ARRANGE_SETTINGS_VIEW_KEY = 'arrangeSettings';

/** Arrange settings as saved, each one not saved, or not one of its own, the default. */
function settingsFrom(saved: unknown): ArrangeSettings {
  const fields = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {};
  return {
    by: ARRANGE_BYS.includes(fields.by as ArrangeBy) ? (fields.by as ArrangeBy) : DEFAULT_ARRANGE_SETTINGS.by,
    layout: ARRANGE_LAYOUTS.includes(fields.layout as ArrangeLayout) ? (fields.layout as ArrangeLayout) : DEFAULT_ARRANGE_SETTINGS.layout,
    auto: typeof fields.auto === 'boolean' ? fields.auto : DEFAULT_ARRANGE_SETTINGS.auto,
  };
}

/** A text item's line height, and the room round its text, as the board draws body text (about). */
const TEXT_LINE = 1.4;
const TEXT_PAD = 8;
/** The widest a text item an orchestrator makes starts, before it wraps. */
const MAX_TEXT_WIDTH = 480;

/**
 * How far past its zone's edge `at` may put something: about a drag's worth. Further, it is put at that edge, so a
 * stray coordinate can't grow a zone across the board.
 */
const MAX_REACH = 1000;
/** How far from the board's origin `at` (loose) and a new group may be, px: a wish further off is put at the edge. */
const BOARD_EXTENT = 100_000;
/** The most characters a group's name may have: it is drawn on its tab and printed by `agent-board zones`. */
const MAX_GROUP_NAME = 80;
/** The largest a group an orchestrator makes or resizes may be. */
const MAX_GROUP_SIZE = { width: 8000, height: 8000 };
/** The most characters of an arrange's sticky that say what its agents are doing, before it is cut short. */
const MAX_UNIT_NOTE = 1000;
/** The most characters of what one agent is doing, on its cluster's sticky. */
const MAX_DOING = 80;

/** A control character (C0 or C1, DEL): never in a group's name; in a note only as a tab or line break. */
const CONTROL = /\p{Cc}/u;
const NOTE_CONTROL = /(?![\t\n])\p{Cc}/u;

/** A group's name as an agent may give it: not blank, at most `MAX_GROUP_NAME`, no control characters. */
function groupName(raw: string): string {
  const name = raw.trim();
  if (name === '') throw invalidParams('name must not be blank');
  if (name.length > MAX_GROUP_NAME) throw invalidParams(`a group's name is at most ${MAX_GROUP_NAME} characters`);
  if (CONTROL.test(name)) throw invalidParams("a group's name may not hold a control character");
  return name;
}

/**
 * Checks a note's text as an agent may give it: not blank, no control character but tabs and line breaks, and room
 * left under the kind's limit for `signature`, which the daemon adds.
 */
function checkNoteText(text: string, kind: NoteKind, signature: number): void {
  if (text.trim() === '') throw invalidParams('a note needs some text');
  if (NOTE_CONTROL.test(text)) throw invalidParams('a note may hold tabs and line breaks, but no other control character');
  const max = (kind === 'sticky' ? MAX_STICKY_TEXT : MAX_TEXT_LENGTH) - signature;
  if (text.length > max) throw invalidParams(`a ${kind === 'sticky' ? 'sticky note' : 'text'}'s text is at most ${max} characters, with room for your signature`);
}

/** A width or height a group may be: at least `MIN_ZONE_SIZE`'s, at most `MAX_GROUP_SIZE`'s. */
function groupSize(value: number | undefined, axis: 'width' | 'height'): number | undefined {
  if (value === undefined) return undefined;
  if (value > MAX_GROUP_SIZE[axis]) throw invalidParams(`a group is at most ${MAX_GROUP_SIZE[axis]} px in ${axis}`);
  return value;
}

/**
 * A cluster's note: found by its slot in its `arrange` key and the `members` it lists, whatever its kind (an agent
 * note from an agent's arrange, a sticky from the user's, an older sticky until it is replaced).
 */
const CLUSTER_NOTE_SLOT = '#note';

/** The notes an orchestrator makes and edits: the kinds `note` handles, and the agent notes an agent's become. */
const NOTE_ITEM_KINDS: ReadonlySet<string> = new Set([...NOTE_KINDS, 'agent-note']);
/** What `note remove` removes: notes, and link cards. */
const REMOVABLE_KINDS: ReadonlySet<string> = new Set([...NOTE_ITEM_KINDS, 'link']);
/** What the shape commands change. */
const SHAPE_KINDS: ReadonlySet<string> = new Set(['shape']);

/** Whether `item` is a note of text: a sticky note, text or an agent note. */
const isNote = (item: BoardItem) => NOTE_ITEM_KINDS.has(item.kind);

/** Everything on the board a layout reads, at one moment. */
export interface Board {
  zones: Zone[];
  agents: Agent[];
  /** Shell tiles: a tab is no tile. */
  shells: Shell[];
  externals: ExternalSession[];
  items: BoardItem[];
  /** Resized tiles' sizes, by `tileSizeKey`: an expanded tile's expanded size. */
  sizes: Record<string, Size>;
  /**
   * The tiles that take an expanded tile's room (`expandedRoomFrom`), by `tileSizeKey`: each one's size compact, which
   * the board pushes its neighbours aside from while it is open.
   */
  compact: Record<string, Size>;
  /** Of those, the ones open on the board now, which the app draws its neighbours pushed aside round. */
  open: ReadonlySet<string>;
}

/**
 * The room each zone takes on the board, by id: a folded one its chip's, so what is placed or arranged closes up round
 * it. Its saved size stays as it was, and the board moves what came to sit there out of its way when it is unfolded.
 */
const zoneRooms = (board: Board) => board.zones.map(zoneRoom);

/**
 * The other zone `zone` would cover laid out as `layout`, if any: zones never overlap. Each is measured by the room it
 * takes (`zoneRooms`), so a folded one by its chip, as placement measures it.
 */
const zoneCoveredBy = (board: Board, zone: Zone, layout: Rect): Zone | undefined => {
  const room = zoneRoom({ ...zone, ...layout });
  const rooms = new Map(zoneRooms(board).map((each) => [each.id, each]));
  return board.zones.find((other) => other.id !== zone.id && overlaps(room, rooms.get(other.id)!));
};

/** A tile or item on the board, where it is and what it is. */
interface Placed {
  key: string;
  kind: 'agent' | 'shell' | 'external' | 'item';
  id: string;
  zoneId: string | null;
  /** Its place and size, relative to its zone (a board position when loose), as the board draws it, unrotated. */
  rect: Rect;
  /** An item's angle, clockwise about its centre (`BoardItem.rotation`); 0 for a tile. */
  rotation: number;
  /** Whether that place is its own, saved: false for a tile the board slots each time it draws. */
  saved: boolean;
  name: string;
}

const outOfScope = (message: string) => new RpcMethodError(BOARD_ERROR.outOfScope, message);

/** What a refusal calls a card that only its audience reads. */
const SCOPED_NAMES: Partial<Record<BoardItem['kind'], string>> = {
  steps: 'steps card',
  queue: 'queue',
  crew: 'crew card',
  todo: 'to-do list',
};

/** A short quote of a note's text, for a log line or a refusal. */
const quoted = (text: string) => `“${cutText(text, 40)}”`;

function noteText(item: BoardItem): string {
  return typeof item.data.text === 'string' ? item.data.text : '';
}

/** What an item is called in a log line or a refusal: a note or shape by its text, a link by its URL. */
function itemName(item: BoardItem): string {
  if (isNote(item)) return `note ${quoted(noteText(item))}`;
  if (item.kind === 'shape') return `shape ${quoted(noteText(item))}`;
  if (item.kind === 'link') return `link ${quoted(String(item.data.url ?? ''))}`;
  return `${item.kind} item`;
}

/**
 * Every tile and item on the board, where the board draws it: a tile with no place of its own yet is slotted as the
 * board slots it (`slotUnplaced`), since the board never saves that place.
 */
function placedOf(board: Board): Placed[] {
  const zones = new Map(board.zones.map((zone) => [zone.id, zone]));
  const items = board.items.map((item): Placed => ({
    key: `item:${item.id}`,
    kind: 'item',
    id: item.id,
    zoneId: item.zoneId,
    rect: { x: item.x, y: item.y, width: item.width, height: item.height },
    rotation: item.rotation,
    saved: true,
    name: itemName(item),
  }));
  type Slotted = Omit<Placed, 'rect' | 'rotation' | 'saved'> & { at: Point | undefined; size: Size; from: string | undefined };
  const tile = (kind: 'agent' | 'shell' | 'external', id: string, subject: Pick<Agent, 'zoneId' | 'position' | 'name'>, from?: string | null): Slotted => ({
    key: tileSizeKey(kind, id),
    kind,
    id,
    zoneId: subject.zoneId,
    at: subject.position === null ? undefined : { x: subject.position.x, y: subject.position.y },
    size: board.sizes[tileSizeKey(kind, id)] ?? AGENT_TILE_SIZE,
    name: subject.name,
    from: from ?? undefined,
  });
  // In the board's order, as it slots them; a tile of a zone that has gone isn't drawn.
  const tiles = [
    ...board.agents.map((agent) => tile('agent', agent.sessionId, agent, agent.spawnedBy)),
    ...board.shells.map((shell) => tile('shell', shell.id, shell)),
    ...board.externals.map((session) => tile('external', session.id, session)),
  ].filter((each) => each.zoneId === null || zones.has(each.zoneId));
  const saved = new Set(tiles.filter((each) => each.at !== undefined).map((each) => each.key));
  slotUnplaced(tiles, {
    zoneOf: (each) => each.zoneId ?? undefined,
    placeOf: (each) => each.at,
    place: (each, spot) => (each.at = spot),
    agentOf: (each) => (each.kind === 'agent' ? each.id : undefined),
    orchestratorOf: (each) => each.from,
    rect: (each) => ({ ...each.at!, ...each.size }),
    footprint: (each) => sizedFootprint(each.at!, each.size),
    zoneWidth: (zoneId) => zones.get(zoneId)!.width,
    // Under the zone's top row of clocks, queues and to-do lists, as the board slots them.
    zoneGrid: (zoneId) => zoneTileGrid(zones.get(zoneId)!, board.items),
    zones: board.zones,
    items: (zoneId) => items.filter((item) => item.zoneId === (zoneId ?? null)).map(takenBy),
  });
  return [
    ...tiles.map(({ key, kind, id, zoneId, name, at, size }): Placed => ({ key, kind, id, zoneId, name, rect: { ...at!, ...size }, rotation: 0, saved: saved.has(key) })),
    ...items,
  ];
}

/**
 * What a tile or item takes up for another placed near it: a tile with the room above it for its characters, an item
 * turned (`rotation`) the upright box round it.
 */
const takenBy = (placed: Placed): Rect => (placed.kind === 'item' ? rotatedBounds(placed.rect, placed.rotation) : sizedFootprint(placed.rect, placed.rect));

/** The size a text item of `text` starts at: as wide as its longest line, up to a limit, and as tall as its lines. */
function textSize(text: string): Size {
  const fontSize = TEXT_PRESET_FONT_SIZES.body;
  const lines = text.split('\n');
  const longest = Math.max(...lines.map((line) => line.length));
  const width = Math.min(MAX_TEXT_WIDTH, Math.max(40, Math.ceil(longest * fontSize * 0.55) + TEXT_PAD));
  const perLine = Math.max(1, Math.floor((width - TEXT_PAD) / (fontSize * 0.55)));
  const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return { width, height: Math.ceil(rows * fontSize * TEXT_LINE) + TEXT_PAD };
}

/** A text item's data: body text of `text` in `colors` (its colour, and its slot), wrapping at the width it is given. */
function textItemData(text: string, colors: NoteColors): Record<string, unknown> {
  return { text, size: 'body', fontSize: TEXT_PRESET_FONT_SIZES.body, minHeight: 0, bold: false, italic: false, align: 'left', ...colors, wrap: true };
}

/** An orchestrator's signature on a note it writes: 🤖, its name and the time, on a line of its own at the end. */
const SIGNATURE = /\n\n🤖 [^\n]* · \d\d:\d\d$/;

/** The last `STATUS:` line an agent ended its last message with, without the marker. */
const finalStatus = (message: string | null): string | undefined => [...(message ?? '').matchAll(/^STATUS:\s*(.+)$/gm)].at(-1)?.[1]?.trim();

/**
 * Where an agent named `name` stands, for its cluster's note: a list item of the status line it set, else its latest
 * STATUS, else its state; and its pull request's number and title when it has one. Never the task it was given.
 */
function standingOf(name: string, agent: Agent | undefined): string {
  const pr = agent?.pullRequests[0] ?? agent?.pushedPullRequests[0];
  const standing = agent === undefined ? 'shell' : agent.status !== null ? statusLine(agent.status) : (finalStatus(agent.lastMessage) ?? agent.state);
  const request = pr === undefined ? '' : ` · PR #${pr.number} ${cutText(pr.title, MAX_DOING)}`;
  return `- **${name}**: ${cutText(standing, MAX_DOING)}${request}`;
}

/** The line budget an agent note's `data` holds: how many lines of its text it shows, as its agent asked; none for all. */
const budgetOf = (data: Record<string, unknown>): number | undefined => (isLineBudget(data.lines) ? data.lines : undefined);

/**
 * The height an agent note needs to show `text`, if it is taller than `note` is: it only grows, keeping a size it was
 * given. With a line budget (`lines`, its own unless another is given; null for none) it is as tall as those lines, shorter or taller.
 */
function grownNote(note: BoardItem, text: string, lines: number | null = budgetOf(note.data) ?? null): { height?: number } {
  // Sized by the user: it keeps its size, its text scrolling.
  if (note.data.userSized === true) return {};
  if (lines !== null) {
    const { height } = agentNoteSize(text, note.width, MIN_AGENT_NOTE_SIZE.height, lines);
    return height !== note.height ? { height } : {};
  }
  const { height } = agentNoteSize(text, note.width, 0);
  return height > note.height ? { height } : {};
}

/** The size an agent note the user (or `note edit --size`) sized keeps through an arrange: its own, in both ways. */
function userSize(note: BoardItem | undefined): Size | undefined {
  return note?.kind === 'agent-note' && note.data.userSized === true ? { width: note.width, height: note.height } : undefined;
}

/**
 * The height a lane's agent note keeps over what an arrange would give it: one the board grew it to, to fit its text,
 * or the user resized it to since an arrange last sized it (`arrangeHeight`), only while its text is still the text it
 * was sized for (`sizedFor`) and the arrange keeps it (`keep`). Its text changed by anyone, it is sized afresh, so a
 * note written shorter shrinks again.
 */
function heldHeight(note: BoardItem, keep: boolean): number | undefined {
  const { arrangeHeight, sizedFor, text } = note.data;
  return keep && note.kind === 'agent-note' && typeof arrangeHeight === 'number' && sizedFor === text && note.height > arrangeHeight ? note.height : undefined;
}

/** What a cluster's note says when an arrange writes it: a line for where each of its tiles stands (`standing`). */
const noteSays = (cluster: ArrangedCluster, standing: (id: string) => string) => cutText(cluster.members.map(standing).join('\n'), MAX_UNIT_NOTE);

/** `text` without the signature `stamped` put on it. */
const unsigned = (text: string) => text.replace(SIGNATURE, '').trimEnd();

/**
 * Whether someone edited an arrange's note: its text, unsigned, isn't what the arrange wrote. A sticky from before arranges
 * remembered that counts as edited unless it is still as they wrote it: a line per agent, its name and state.
 * An agent note adopted from a hand-placed one has no record of it, so it is the writer's.
 */
function edited(item: BoardItem): boolean {
  if (typeof item.data.text !== 'string') return true;
  if (item.kind === 'agent-note') return item.data.editedByUser === true || item.data.text !== item.data.arrangeText;
  if (typeof item.data.arrangeText === 'string') return unsigned(item.data.text) !== item.data.arrangeText;
  return !(SIGNATURE.test(item.data.text) && unsigned(item.data.text).split('\n').every((line) => STATE_LINE.test(line)));
}

/** A line an arrange wrote on a sticky before arranges recorded what they wrote: an agent's name and its state. */
const STATE_LINE = new RegExp(`^.+: (?:${AGENT_STATES.join('|')}|shell)$`);

/** The `arrange` key of the cluster a part belongs to: its own key without its part (`issue:ACME-9#note` → `issue:ACME-9`). */
const clusterKeyOf = (key: string) => key.replace(/#[^#]*$/, '');

/**
 * `parts` (an earlier arrange's, by key) as `clusters` take them: each by its cluster's key; and a cluster whose key
 * changed (its first tile went, or an edge now leads into it) takes the note of a cluster gone that shares an agent
 * with it, so its sticky is re-anchored, never lost. The rest are left over.
 */
function matchParts(clusters: readonly ArrangedCluster[], parts: ReadonlyMap<string, BoardItem>): { matched: Map<string, BoardItem>; left: BoardItem[] } {
  const keys = new Set(clusters.map((cluster) => cluster.key));
  const matched = new Map([...parts].filter(([key]) => keys.has(clusterKeyOf(key))));
  const orphans = [...parts].filter(([key]) => !keys.has(clusterKeyOf(key)) && key.endsWith(CLUSTER_NOTE_SLOT));
  for (const cluster of clusters) {
    const slot = `${cluster.key}${CLUSTER_NOTE_SLOT}`;
    if (matched.has(slot)) continue;
    const members = new Set(cluster.members.map((id) => id.replace(/^agent:/, '')));
    const index = orphans.findIndex(([, item]) => Array.isArray(item.data.members) && item.data.members.some((id) => members.has(String(id))));
    if (index === -1) continue;
    matched.set(slot, orphans[index]![1]);
    orphans.splice(index, 1);
  }
  const used = new Set(matched.values());
  return { matched, left: [...parts.values()].filter((item) => !used.has(item)) };
}

/** The fields that make `said` the text of the cluster note `kind`: an agent note's own, or a sticky's signed by `name`. */
const saying = (kind: string, said: string, name: string): Record<string, unknown> =>
  kind === 'agent-note'
    ? { text: said, arrangeText: said, writtenAt: new Date().toISOString(), editedByUser: false }
    : { text: stamped(said, name), arrangeText: said };

/** How many characters `stamped` adds for `name`. */
const signatureLength = (name: string) => stamped('', name).length;

/** `text` signed by `name` now, replacing a signature it had: so a note edited again isn't signed twice. */
function stamped(text: string, name: string, now = new Date()): string {
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return `${unsigned(text)}\n\n🤖 ${name} · ${time}`;
}

/** Text's colours by name: the theme colour slots, each stored as its colour, which the board draws as the slot. */
const TEXT_SLOT_COLORS = COLOR_SLOTS.map((slot) => ({ name: slot, value: SLOT_COLORS[slot] }));

/** A note's colour as its data keeps it: a text item's slot beside it, so a colour set writes over the slot it had. */
type NoteColors = { color: string; colorSlot?: ColorSlot | null };

/**
 * `color` as a note of `kind` keeps it: one of its colours by name (any case), or any #rrggbb. A text item's colour by
 * name is its theme colour slot, and a #rrggbb is fixed, in no slot.
 */
function noteColor(kind: NoteKind, color: string): NoteColors {
  const presets = kind === 'sticky' ? STICKY_COLORS : TEXT_SLOT_COLORS;
  const named = presets.find((preset) => preset.name.toLowerCase() === color.trim().toLowerCase());
  if (named !== undefined) return kind === 'sticky' ? { color: named.value } : { color: named.value, colorSlot: named.name as ColorSlot };
  if (/^#[0-9a-fA-F]{6}$/.test(color.trim())) return kind === 'sticky' ? { color: color.trim().toLowerCase() } : { color: color.trim().toLowerCase(), colorSlot: null };
  throw invalidParams(`a ${kind === 'sticky' ? 'sticky note' : 'text'} colour is #rrggbb or one of ${presets.map((preset) => preset.name.toLowerCase()).join(', ')}`);
}

/** Text an agent gives a shape or connector: no control character but tabs and line breaks, at most `max` characters. */
function diagramText(fields: Record<string, unknown>, name: string, max: number): string | undefined {
  const text = optionalStringParam(fields, name);
  if (text === undefined) return undefined;
  if (NOTE_CONTROL.test(text)) throw invalidParams(`${name} may hold tabs and line breaks, but no other control character`);
  if (text.length > max) throw invalidParams(`${name} is at most ${max} characters`);
  return text;
}

/**
 * A shape's fill as given, with its slot: one of `FILL_SLOTS` by name (any case; `white`, as the tile was once called,
 * too), any #rrggbb, fixed, or `none`.
 */
function shapeFill(fill: string): { fill: string | null; fillSlot: FillSlot | null } {
  const wanted = fill.trim().toLowerCase();
  if (wanted === 'none') return { fill: null, fillSlot: null };
  const named = wanted === 'white' ? 'tile' : FILL_SLOTS.find((slot) => slot === wanted);
  if (named !== undefined) return { fill: FILL_SLOT_COLORS[named], fillSlot: named };
  if (/^#[0-9a-f]{6}$/.test(wanted)) return { fill: wanted, fillSlot: null };
  throw invalidParams(`a shape's fill is none, #rrggbb or one of ${FILL_SLOTS.join(', ')}`);
}

/**
 * The data fields a shape's params set, checked against its kind `shape`: only a class or box interface has sections,
 * so a section given another kind is refused.
 */
function shapeDataParams(fields: Record<string, unknown>, shape: ShapeType): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const text = diagramText(fields, 'text', MAX_TEXT_LENGTH);
  if (text !== undefined) data.text = text;
  for (const section of SHAPE_SECTIONS) {
    const lines = diagramText(fields, section, MAX_TEXT_LENGTH);
    if (lines === undefined) continue;
    if (!SECTIONED_SHAPES.includes(shape)) throw invalidParams(`a ${shape} has no ${section}: only ${SECTIONED_SHAPES.join(' and ')} shapes have sections`);
    data[section] = lines;
  }
  const fill = optionalStringParam(fields, 'fill');
  if (fill !== undefined) Object.assign(data, shapeFill(fill));
  return data;
}

/** A shape's kind as given, if it is. */
function shapeKindParam(fields: Record<string, unknown>): ShapeType | undefined {
  if (fields.shape === undefined) return undefined;
  if (!SHAPE_TYPES.includes(fields.shape as ShapeType)) throw invalidParams(`shape must be one of ${SHAPE_TYPES.join(', ')}`);
  return fields.shape as ShapeType;
}

/** The look a connector's params set: its relation's ends and dash, its style and its labels, each only if given. */
function connectorLookParams(fields: Record<string, unknown>): Partial<Pick<Connector, 'startEnd' | 'endEnd' | 'dashed' | 'style' | 'label' | 'startLabel' | 'endLabel'>> {
  const look: ReturnType<typeof connectorLookParams> = {};
  if (fields.relation !== undefined) {
    const relation = RELATIONS.find((each) => each.id === fields.relation);
    if (relation === undefined) throw invalidParams(`relation must be one of ${RELATIONS.map((each) => each.id).join(', ')}`);
    Object.assign(look, relation.look);
  }
  if (fields.style !== undefined) {
    if (!CONNECTOR_STYLES.includes(fields.style as Connector['style'])) throw invalidParams(`style must be one of ${CONNECTOR_STYLES.join(', ')}`);
    look.style = fields.style as Connector['style'];
  }
  for (const name of ['label', 'startLabel', 'endLabel'] as const) {
    const text = diagramText(fields, name, MAX_CONNECTOR_LABEL);
    if (text !== undefined) look[name] = text;
  }
  return look;
}

function targetParam(fields: Record<string, unknown>, name: string): LayoutTarget {
  const target = paramsObject(fields[name]);
  const kind = target.kind;
  if (kind !== 'agent' && kind !== 'shell' && kind !== 'item') throw invalidParams(`${name}.kind must be agent, shell or item`);
  return { kind, id: stringParam(target, 'id') };
}

function placeParams(fields: Record<string, unknown>): LayoutPlace {
  const place: LayoutPlace = {};
  if (fields.zoneId !== undefined) {
    if (fields.zoneId !== null && typeof fields.zoneId !== 'string') throw invalidParams('zoneId must be a string or null');
    place.zoneId = fields.zoneId;
  }
  if (fields.huddle !== undefined) {
    if (fields.huddle !== null && typeof fields.huddle !== 'string') throw invalidParams('huddle must be a string or null');
    place.huddle = fields.huddle;
  }
  if (fields.at !== undefined) {
    const at = paramsObject(fields.at);
    place.at = { x: finiteNumberParam(at, 'x'), y: finiteNumberParam(at, 'y') };
  }
  if (fields.near !== undefined) place.near = targetParam(fields, 'near');
  if (fields.side !== undefined) {
    if (!TILE_SIDES.includes(fields.side as TileSide)) throw invalidParams(`side must be ${TILE_SIDES.join(', ')}`);
    if (place.near === undefined) throw invalidParams('side is only with near');
    place.side = fields.side as TileSide;
  }
  if (place.at !== undefined && place.near !== undefined) throw invalidParams('give at or near, not both');
  return place;
}

function optionalSizeParam(fields: Record<string, unknown>, name: 'width' | 'height'): number | undefined {
  return fields[name] === undefined ? undefined : finiteNumberParam(fields, name);
}

/** The width and height an `editNote` gives an agent note, both or neither, at least the least it can be resized to. */
function noteSizeParams(fields: Record<string, unknown>): Size | undefined {
  const width = optionalSizeParam(fields, 'width');
  const height = optionalSizeParam(fields, 'height');
  if (width === undefined && height === undefined) return undefined;
  if (width === undefined || height === undefined) throw invalidParams('give the width and the height together');
  if (width < MIN_AGENT_NOTE_SIZE.width || height < MIN_AGENT_NOTE_SIZE.height) {
    throw invalidParams(`an agent note is at least ${MIN_AGENT_NOTE_SIZE.width}x${MIN_AGENT_NOTE_SIZE.height}`);
  }
  if (width > MAX_AGENT_NOTE_SIZE.width || height > MAX_AGENT_NOTE_SIZE.height) {
    throw invalidParams(`an agent note is at most ${MAX_AGENT_NOTE_SIZE.width}x${MAX_AGENT_NOTE_SIZE.height}`);
  }
  return { width, height };
}

/** The line budget an `addNote` or `editNote` gives an agent note: 1 to `MAX_AGENT_NOTE_LINES` lines, or, for an edit (`clears`), 0 for none. */
function lineBudgetParam(fields: Record<string, unknown>, clears: boolean): number | undefined {
  if (fields.lines === undefined) return undefined;
  if (clears && fields.lines === 0) return 0;
  if (!isLineBudget(fields.lines)) throw invalidParams(`lines is a whole number from 1 to ${MAX_AGENT_NOTE_LINES}${clears ? ', or 0 for none' : ''}`);
  return fields.lines;
}

/** Everything on the board a layout reads, through the daemon's own methods. */
export async function readLayoutBoard(call: DaemonCall): Promise<Board> {
  const [zones, agents, shells, externals, items, sizes, unfolded, expanded, hidden, expandedSizes] = await Promise.all([
    call('zone.list', undefined),
    call('agent.list', undefined),
    call('shell.list', undefined),
    call('external.list', undefined),
    call('item.list', undefined),
    call('view.get', { key: TILE_SIZES_VIEW_KEY }),
    call('view.get', { key: UNFOLDED_VIEW_KEY }),
    call('view.get', { key: EXPANDED_VIEW_KEY }),
    call('view.get', { key: EXPANDED_HIDDEN_VIEW_KEY }),
    call('view.get', { key: EXPANDED_SIZES_VIEW_KEY }),
  ]);
  const resized = typeof sizes === 'object' && sizes !== null ? (sizes as Record<string, Size>) : {};
  const open = new Set(unfoldedFrom(unfolded));
  // A closed agent the user hasn't unfolded is a chip on the board, so it takes a chip's room.
  const chips = Object.fromEntries(agents.filter((agent) => isFolded(agent, open)).map((agent) => [tileSizeKey('agent', agent.sessionId), CHIP_SIZE]));
  const pinned = agents.filter((agent) => agent.pinnedExpanded).map((agent) => tileSizeKey('agent', agent.sessionId));
  const opened = expandedRoomFrom({ expanded, hidden, sizes: expandedSizes, pinned });
  return {
    zones,
    agents,
    shells: shells.filter((shell) => shell.owner === null),
    externals,
    items,
    // A tile expanded in place takes its expanded size, so the rest are laid out clear of it: one its session window
    // has, or pinned expanded, too, as it opens again at that size.
    sizes: { ...resized, ...chips, ...opened },
    compact: Object.fromEntries(Object.keys(opened).map((key) => [key, chips[key] ?? resized[key] ?? AGENT_TILE_SIZE])),
    open: new Set(Object.keys(expandedSizesFrom(expanded))),
  };
}

/** The tiles expanded in place on `board` now: where each is saved, at its expanded size. */
function expandedOf(board: Board): ExpandedBox[] {
  return placedOf(board)
    .filter((each) => board.open.has(each.key))
    .map((each) => ({ key: each.key, x: each.rect.x, y: each.rect.y, width: each.rect.width, height: each.rect.height }));
}

/**
 * `placed` as the app draws it, if it measured it (`measures`): an item as big as it is drawn (a text item as its text takes), and
 * given the tiles expanded now (`at`, `expandedOf`), where it is drawn: pushed aside by them, if they are the ones it
 * was drawn round. A tile keeps the size the daemon gives it.
 */
function drawnAs(measures: Pick<LayoutMeasures, 'drawn'>, placed: Placed, at?: readonly ExpandedBox[]): Placed {
  const drawn = measures.drawn(placed.key, placed.rect, placed.kind === 'item', at ?? []);
  if (drawn === undefined) return placed;
  const size = placed.kind === 'item' ? { width: drawn.width, height: drawn.height } : { width: placed.rect.width, height: placed.rect.height };
  return { ...placed, rect: { ...(at !== undefined ? { x: drawn.x, y: drawn.y } : { x: placed.rect.x, y: placed.rect.y }), ...size } };
}

/**
 * Where something of `size` goes in `zone` (or loose, with none) for `place`: at `at` on the grid column nearest it, in
 * the nearest grid row or row of tiles already there (a lane laid out in px), or
 * beside `near`, exactly (`roomFor` moves what is in the way aside); else the first free spot a new tile (or note)
 * takes. Loose on the board, or where that would be outside its zone, it is moved the least distance clear of what is
 * there but `exclude`, beside `near` where the app last drew it (`measures`).
 */
export function spotFor(board: Board, zone: Zone | undefined, size: Size, place: LayoutPlace, exclude: string | null, isNote: boolean, measures: Pick<LayoutMeasures, 'drawn'>): Point {
  const here = placedOf(board).filter((each) => each.key !== exclude && each.zoneId === (zone?.id ?? null));
  const blocking = here.map(takenBy);
  if (zone === undefined) blocking.push(...zoneRooms(board));
  const region =
    zone === undefined
      ? { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }
      : { left: paddingOf(zone), top: paddingOf(zone) + (isNote ? 0 : PERCH_ROOM), right: Infinity, bottom: Infinity };
  let wanted: Point;
  if (place.near !== undefined) {
    const near = placedOf(board).find((each) => each.kind === place.near!.kind && each.id === place.near!.id);
    if (near === undefined) throw invalidParams(`no ${place.near.kind} ${place.near.id}`);
    // Beside it where the app draws it: an expanded tile the board drew clear of something is not where it is saved.
    wanted = besideSpot(drawnAs(measures, near, expandedOf(board)).rect, place.side ?? 'below', size);
    if (zone !== undefined && wanted.x >= region.left && wanted.y >= region.top) return wanted;
  } else if (place.at !== undefined) {
    if (zone !== undefined) {
      // A wish past the zone's reach is put at its edge, on the zone's grid.
      const grid = zoneGrid(zone.spacing);
      const wish = { x: clamp(place.at.x, grid.gaps.padding, zone.width + MAX_REACH), y: clamp(place.at.y, grid.gaps.padding, zone.height + MAX_REACH) };
      const snapped = snapToGrid(wish, grid);
      // Lanes are laid out in px, off the grid's rows: a tile's row in the zone, nearer the wish than a grid row, is its row.
      const y = here.filter((each) => each.kind !== 'item').reduce((best, each) => (Math.abs(each.rect.y - wish.y) < Math.abs(best - wish.y) ? each.rect.y : best), snapped.y);
      return {
        x: snapped.x > zone.width + MAX_REACH ? snapped.x - grid.column : snapped.x,
        y: y > zone.height + MAX_REACH ? y - grid.row : y,
      };
    }
    wanted = { x: clamp(place.at.x, -BOARD_EXTENT, BOARD_EXTENT), y: clamp(place.at.y, -BOARD_EXTENT, BOARD_EXTENT) };
  } else if (zone === undefined) {
    return freeZoneSpot({ x: 0, y: 0 }, size, [...zoneRooms(board), ...here.map((each) => each.rect)]);
  } else {
    const taken = here.map((each) => each.rect);
    if (isNote) return freeItemSpot(zone.width, size, taken);
    const tiles = here.filter((each) => each.kind !== 'item').map((each) => each.rect);
    // A turned item by the upright box round it, as the board slots round it.
    const items = here.filter((each) => each.kind === 'item').map(takenBy);
    return freeTileSlot(zone.width, tiles, size, zoneTileGrid(zone, board.items), items);
  }
  // The region has no right or bottom edge, so a clear spot is always found.
  return nearestFreeSpot(wanted, blocking, region, size)!;
}

/**
 * Where a new agent's tile goes in `zoneId` (loose, with null): the first free slot `spotFor` gives any new tile, clear
 * of what is there, the zone's perches and its edge.
 */
async function newAgentSpot(call: DaemonCall, zoneId: string | null): Promise<Point> {
  const board = await readLayoutBoard(call);
  const zone = zoneId === null ? undefined : board.zones.find((each) => each.id === zoneId);
  // Placed near nothing: how the app drew the board is never asked.
  return spotFor(board, zone, AGENT_TILE_SIZE, {}, null, false, { drawn: () => undefined });
}

/** Starts a new agent with `start` at the spot `newAgentSpot` gives it in `zoneId`. */
export type PlaceNewAgent = <T>(zoneId: string | null, start: (position: Point) => Promise<T>) => Promise<T>;

/**
 * Runs `place` in `zoneId`'s turn (loose, with null): one placement at a time in each zone, so what one puts there is on
 * the board before the next reads where to go.
 */
export type PlacementTurn = <T>(zoneId: string | null, place: () => Promise<T>) => Promise<T>;

/** A fresh `PlacementTurn`: what shares one places one thing at a time in each zone. */
export function placementTurns(): PlacementTurn {
  const placing = keyedQueue();
  return (zoneId, place) => placing(zoneId ?? '', place);
}

/**
 * Places new agents one at a time in each zone, in `turn` (shared with whatever else places things there, such as
 * clocks): each spot is read once the tile started before it is on the board, so two agents starting together never
 * get the same one.
 */
export function newAgentPlacer(call: DaemonCall, turn: PlacementTurn = placementTurns()): PlaceNewAgent {
  return (zoneId, start) => turn(zoneId, async () => start(await newAgentSpot(call, zoneId)));
}

/** The space a zone's spacing keeps between its edge and what it holds. */
const paddingOf = (zone: Pick<Zone, 'spacing'>): number => SPACING_GAPS[zone.spacing].padding;

/**
 * Where something of `size` goes in `zoneId` near nothing: the first free spot a new note takes there, clear of every
 * tile and item in it. Undefined for a zone that has gone.
 */
export async function freeSpotIn(call: DaemonCall, zoneId: string, size: Size): Promise<Point | undefined> {
  const board = await readLayoutBoard(call);
  const zone = board.zones.find((each) => each.id === zoneId);
  return zone === undefined ? undefined : spotFor(board, zone, size, {}, null, true, { drawn: () => undefined });
}

/**
 * Where something of `size` goes beside the agent's tile, in its zone (or loose with it): `gap` (a tile gap without)
 * from it on the first of `sides` (its right without) where it is clear of everything there and inside the zone, else
 * the nearest spot clear of everything there to the last of them. A helper's goes on its huddle's own board, clear of
 * what is there. Undefined for an agent with no tile.
 */
export async function spotBesideAgent(call: DaemonCall, sessionId: string, size: Size, sides: readonly TileSide[] = ['right'], gap = TILE_GAP): Promise<BoardPlace | undefined> {
  const board = await readLayoutBoard(call);
  const agent = board.agents.find((each) => each.sessionId === sessionId);
  const huddle = agent === undefined ? null : ownHuddleBoard(agent, board.agents);
  if (huddle !== null) return spotOnHuddleBoard(call, huddle, size);
  const tile = placedOf(board).find((each) => each.kind === 'agent' && each.id === sessionId);
  if (tile === undefined) return undefined;
  const zone = board.zones.find((each) => each.id === tile.zoneId);
  const blocking = placedOf(board)
    .filter((each) => each.zoneId === tile.zoneId)
    .map(takenBy);
  if (zone === undefined) blocking.push(...zoneRooms(board));
  const region =
    zone === undefined ? { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity } : { left: paddingOf(zone), top: paddingOf(zone), right: Infinity, bottom: Infinity };
  const tried = sides.map((side) => spaced(besideSpot(tile.rect, side, size), side, gap - TILE_GAP));
  const inside = (spot: Point) => spot.x >= region.left && spot.y >= region.top;
  const spot = tried.find((each) => inside(each) && blocking.every((rect) => !overlaps({ ...each, ...size }, rect))) ?? nearestFreeSpot(tried.at(-1)!, blocking, region, size)!;
  return { zoneId: tile.zoneId, x: spot.x, y: spot.y, ...(agent === undefined ? {} : { boardId: agent.boardId }) };
}

/**
 * Where a new clock, queue or to-do list of `size` goes in zone `zoneId`: after the ones already in its top row, the row
 * put in order first (`topRow`). In a Free zone, everything else it holds that the row would reach moves down with
 * the rest of it, together, clear of the row as its tiles keep (`rowShift`), the zone growing to hold them where that
 * covers no other zone; a Lanes zone lays its tiles out under the row again itself. Undefined for a zone that has gone,
 * or one its Spine rule lays out.
 */
export async function topRowSpotIn(call: DaemonCall, zoneId: string, size: Size): Promise<Point | undefined> {
  const board = await readLayoutBoard(call);
  const zone = board.zones.find((each) => each.id === zoneId);
  if (zone === undefined) return undefined;
  // A tile the board slots each time it draws is slotted under the row by itself: only a saved one is moved.
  const tiles = placedOf(board).filter((each) => each.zoneId === zone.id && each.saved && each.kind !== 'item');
  const plan = rowItemPlan(zone, board.items, tiles.map((each) => ({ id: `${each.kind}:${each.id}`, ...each.rect })), size);
  if (plan === undefined) return undefined;
  for (const [id, at] of plan.items) await call('item.update', { id, x: at.x, y: at.y });
  for (const each of tiles) {
    const at = plan.tiles.get(`${each.kind}:${each.id}`);
    if (at === undefined) continue;
    const move = { zoneId: zone.id, ...at };
    if (each.kind === 'agent') await call('agent.move', { sessionId: each.id, ...move });
    else if (each.kind === 'shell') await call('shell.move', { shellId: each.id, ...move });
    else await call('external.move', { id: each.id, ...move });
  }
  if (plan.height > zone.height && zoneCoveredBy(board, zone, { x: zone.x, y: zone.y, width: zone.width, height: plan.height }) === undefined) {
    await call('zone.update', { id: zone.id, x: zone.x, y: zone.y, width: zone.width, height: plan.height });
  }
  return plan.at;
}

/**
 * Where an agent's new clock, queue or to-do list of `size` goes: in its zone's top row (`topRowSpotIn`), or where
 * `beside` puts it (beside its tile) when it is loose, a helper on its huddle's own board, or in a zone laid out by
 * Spine. Undefined for an agent with no tile.
 */
export async function topRowSpotFor(call: DaemonCall, sessionId: string, size: Size, beside: () => Promise<BoardPlace | undefined>): Promise<BoardPlace | undefined> {
  const agents = await call('agent.list', undefined);
  const agent = agents.find((each) => each.sessionId === sessionId);
  if (agent === undefined || agent.zoneId === null || ownHuddleBoard(agent, agents) !== null) return beside();
  const spot = await topRowSpotIn(call, agent.zoneId, size);
  return spot === undefined ? beside() : { zoneId: agent.zoneId, ...spot, boardId: agent.boardId };
}

/** The board of what `me` makes loose (`zoneId` null): its own, not the board last opened. One in a zone is on the zone's. */
const ownBoard = (me: Orchestrator, zoneId: string | null): { boardId?: string } => (zoneId === null && me.agent !== null ? { boardId: me.agent.boardId } : {});

/** `spot`, beside a tile on `side`, moved `extra` further from it. */
function spaced(spot: Point, side: TileSide, extra: number): Point {
  switch (side) {
    case 'right':
      return { x: spot.x + extra, y: spot.y };
    case 'left':
      return { x: spot.x - extra, y: spot.y };
    case 'below':
      return { x: spot.x, y: spot.y + extra };
    case 'above':
      return { x: spot.x, y: spot.y - extra };
  }
}

export function layoutHandlers<Context extends BoardConnection>({
  db,
  access,
  call,
  spawn,
  close,
  capture,
  measures,
  zones,
  visible,
  broadcast,
  removeAsks,
  warn = () => {},
}: LayoutHandlerOptions): RpcHandlers<LayoutMethods & Pick<DaemonMethods, 'orchestrator.spawn' | 'orchestrator.close'>, Context> {
  const markZone = db.prepare('UPDATE zones SET made_by = ? WHERE id = ?');
  const itemMadeBy = db.prepare('SELECT made_by FROM board_items WHERE id = ?');
  const markItem = db.prepare('UPDATE board_items SET made_by = ? WHERE id = ?');
  const markConnector = db.prepare('UPDATE connectors SET made_by = ? WHERE id = ?');
  const savedRolesIn = db.prepare('SELECT COUNT(*) AS n FROM role_templates WHERE zone_id = ?');
  /**
   * What removing `zone` would take that is the user's to give up, and no undo brings back: its repo or folder, the
   * merge gate its agents' pull requests wait on, its board tools turned off, its tracker and its saved roles. Its trust
   * settings are not among them: losing those only asks more. Empty for a plain group: it goes at once.
   */
  const zoneHolds = (zone: Zone): string[] => {
    const holds: string[] = [];
    if (zone.kind !== 'unbound') holds.push(`its ${zone.kind}`);
    if (zone.gateCommand !== null) holds.push('the merge gate its pull requests wait on');
    if (!zone.boardMcp) holds.push('its board tools turned off');
    if (zone.tracker !== null) holds.push('its tracker');
    if ((savedRolesIn.get(zone.id) as { n: number }).n > 0) holds.push('its saved roles');
    return holds;
  };
  /** Arranges, one at a time per zone. */
  const arranging = keyedQueue();

  /** `placed` where and how big the app draws it (`drawnAs`), by what it measured. */
  const asDrawn = (placed: Placed, at?: readonly ExpandedBox[]): Placed => drawnAs(measures, placed, at);

  const madeBy = (statement: typeof itemMadeBy, id: string): string | null =>
    (statement.get(id) as { made_by: string | null } | undefined)?.made_by ?? null;

  const readBoard = () => readLayoutBoard(call);

  /**
   * Ends the overlaps of the tiles `freed` (by key) that the app saves with its view, as its own arrange ends them: the
   * pairs they are let overlap in, and their put-down marks. An open board is told, so it drops them from its own copy
   * by the same rule and never saves them back.
   */
  const freeOverlaps = async (freed: readonly string[]) => {
    if (freed.length === 0) return;
    const gone = new Set(freed);
    for (const [key, ends] of [
      [OVERLAPS_VIEW_KEY, 'either'],
      [PUT_DOWN_VIEW_KEY, 'first'],
    ] as const) {
      const saved = await call('view.get', { key });
      const kept = Array.isArray(saved) ? withoutFreed(saved, gone, ends) : undefined;
      if (kept !== undefined) await call('view.set', { key, value: kept });
    }
    broadcast({ type: 'overlaps.freed', ids: [...freed] });
  };

  /** The zone `zoneId` names, where any orchestrator may put things (null: loose on the board). */
  const checkDestination = (_me: Orchestrator, board: Board, zoneId: string | null): Zone | undefined => {
    if (zoneId === null) return undefined;
    const zone = board.zones.find((each) => each.id === zoneId);
    if (zone === undefined) throw invalidParams(`no zone ${zoneId}`);
    return zone;
  };

  /** The tile or item `target` names, which `me` may move: any agent, shell or item. */
  const movable = (board: Board, target: LayoutTarget): Placed => {
    const placed = placedOf(board).find((each) => each.kind === target.kind && each.id === target.id);
    if (placed === undefined) throw invalidParams(`no ${target.kind} ${target.id}`);
    return placed;
  };

  /**
   * Whether `me` may move `placed` aside to make room in a zone it lays out, as arrange may: a shell, an agent it may
   * act on, or a note or card its crew made; never the user's notes and cards, an agent the user started by hand, nor
   * an external session's tile.
   */
  const mayMove = (me: Orchestrator, board: Board, placed: Placed): boolean =>
    placed.kind === 'item'
      ? access.madeByCrew(me, madeBy(itemMadeBy, placed.id))
      : placed.kind === 'shell' || (placed.kind === 'agent' && !keptInPlace(me, board.agents.find((each) => each.sessionId === placed.id)!));

  /**
   * What moves aside, and to where, for `rect` (a tile's footprint, or an item's rect) to go in `zone`: the
   * tiles and notes in its way pushed right along their row (`makeRoom`). Throws if something `me` may not move is there.
   */
  const roomFor = (me: Orchestrator, board: Board, zone: Zone, rect: Rect, exclude: string | null): { placed: Placed; spot: Point }[] => {
    const here = placedOf(board).filter((each) => each.key !== exclude && each.zoneId === zone.id);
    const fixed = here.filter((each) => !mayMove(me, board, each));
    const there = fixed.find((each) => !clearOf(rect, [takenBy(each)]));
    if (there !== undefined) {
      throw outOfScope(
        there.kind === 'item'
          ? `${there.name} is there and isn't your crew's, so nothing pushes it aside: move it by name, or pick another spot`
          : `${there.name} is there, and the user started it by hand: pick another spot`,
      );
    }
    const moves = makeRoom(
      rect,
      here.filter((each) => mayMove(me, board, each)).map((each) => ({ id: each.key, rect: takenBy(each) })),
      fixed.map(takenBy),
      undefined,
      zoneGrid(zone.spacing),
    );
    return [...moves].map(([key, at]) => {
      const placed = here.find((each) => each.key === key)!;
      // Where it goes is where what it takes goes: a tile below the room above it, a turned item inside its upright box.
      const taken = takenBy(placed);
      return { placed, spot: { x: at.x + placed.rect.x - taken.x, y: at.y + placed.rect.y - taken.y } };
    });
  };

  /** The zone `place` puts things in: `near`'s, else the one it names, else `fallback`'s. */
  const zoneOfPlace = (board: Board, place: LayoutPlace, fallback: string | null): string | null => {
    if (place.near !== undefined) {
      const near = placedOf(board).find((each) => each.kind === place.near!.kind && each.id === place.near!.id);
      if (near === undefined) throw invalidParams(`no ${place.near.kind} ${place.near.id}`);
      if (place.zoneId !== undefined && place.zoneId !== near.zoneId) throw invalidParams(`${near.name} is in another zone than the one named`);
      return near.zoneId;
    }
    return place.zoneId === undefined ? fallback : place.zoneId;
  };

  /**
   * The size `zone` grows to, to hold `rect` (relative to it), as the board grows a zone round what is dropped in it. On
   * shelves or in clusters, a tile's spot isn't where its layout draws it, so it grows the zone not at all: the zone's
   * layout sizes it. A tile in the free area of a zone with a lanes area of its own (`key`, `Zone.free`) is drawn at its
   * spot, so it grows the zone as in free.
   */
  const grownTo = (zone: Zone, rect: Rect, isNote: boolean, key: string | null): Size => {
    if (!isNote && laysOutItsTiles(zone) && (key === null || !inFreeArea(zone, key))) return { width: zone.width, height: zone.height };
    const { padding, tile } = SPACING_GAPS[zone.spacing];
    return {
      width: Math.max(zone.width, rect.x + rect.width + padding),
      height: Math.max(zone.height, rect.y + rect.height + (isNote ? 0 : tile) + padding),
    };
  };

  /** The size `zone` grows to, to hold `placed` (the tile `key`, if a tile) and what moved aside to make room for it. */
  const grownWith = (zone: Zone, placed: Rect, isNote: boolean, key: string | null, aside: readonly { placed: Placed; spot: Point }[]): Size =>
    aside.reduce(
      (size, each) =>
        grownTo({ ...zone, ...size }, { ...each.spot, width: each.placed.rect.width, height: each.placed.rect.height }, each.placed.kind === 'item', each.placed.key),
      grownTo(zone, placed, isNote, key),
    );

  /** The zone `zone` would cover, grown to `size`, if any. */
  const coveredBy = (board: Board, zone: Zone, size: Size): Zone | undefined =>
    zoneCoveredBy(board, zone, { x: zone.x, y: zone.y, ...size });

  /** Throws unless `zone` may grow to `size`: zones never overlap, so not over another. */
  const checkGrowth = (board: Board, zone: Zone, size: Size, why: string) => {
    const covered = coveredBy(board, zone, size);
    if (covered !== undefined) {
      throw invalidParams(`${why} ${zone.name} would grow to ${Math.round(size.width)}×${Math.round(size.height)}, over ${covered.name}: zones never overlap. Pick a spot inside it, or ask the user to make room`);
    }
  };

  /** Resizes `zone` to `size`, if it differs: a move grows it, an arrange fits it (growing or shrinking it). */
  const growTo = async (zone: Zone | undefined, size: Size) => {
    if (zone !== undefined && (size.width !== zone.width || size.height !== zone.height)) {
      await call('zone.update', { id: zone.id, x: zone.x, y: zone.y, ...size });
    }
  };

  /** Moves the tile or item to `zoneId` at `spot`, as the board's drag does; an item, onto the huddle's own board `huddle` names (null, the main board). */
  const moveTo = async (placed: Pick<Placed, 'kind' | 'id'>, zoneId: string | null, spot: Point, huddle: string | null = null) => {
    const move = { zoneId, x: spot.x, y: spot.y };
    if (placed.kind === 'agent') await call('agent.move', { sessionId: placed.id, ...move });
    else if (placed.kind === 'shell') await call('shell.move', { shellId: placed.id, ...move });
    else if (placed.kind === 'external') await call('external.move', { id: placed.id, ...move });
    else await call('item.update', { id: placed.id, ...move, huddle });
  };

  /** Every item, on the main board and every huddle's own board: what an item's id is looked for in. */
  const everyItem = () => call('item.list', { allBoards: true });

  /**
   * The item `id` on any board, for `connection`: undefined if there is none. A card on a huddle's board that
   * `connection` doesn't read is refused, as its own methods refuse it, so no command reaches it through its id.
   */
  const findItem = async (id: string, connection: BoardConnection): Promise<BoardItem | undefined> => {
    const item = (await everyItem()).find((each) => each.id === id);
    if (item !== undefined && typeof item.huddle === 'string' && visible([item], connection).length === 0) {
      throw outOfScope(notReadBecause(`that ${SCOPED_NAMES[item.kind] ?? item.kind}`, item));
    }
    return item;
  };

  /** The huddle's chat `huddle` names, which has a board of its own. */
  const checkHuddle = (board: Board, huddle: string): Agent => {
    const chat = board.agents.find((each) => each.sessionId === huddle);
    if (chat?.huddleChat !== true) throw invalidParams(`${chat?.name ?? huddle} is no huddle's chat: only a huddle's chat has a board of its own`);
    return chat;
  };

  /** The board a layout puts things on: the main board (null), or a huddle's own, which holds items and no zone or tile. */
  const boardAt = async (board: Board, huddle: string | null): Promise<Board> =>
    huddle === null ? board : { ...board, zones: [], agents: [], shells: [], externals: [], items: await call('item.list', { huddle }) };

  /** What a layout command's reply and log call a board: the huddle's, by its chat's name, or the zone's (`zone`), or the main board. */
  const boardName = (board: Board, huddle: string | null, zone: Zone | undefined): string =>
    huddle !== null ? `${board.agents.find((each) => each.sessionId === huddle)?.name ?? huddle}'s huddle board` : (zone?.name ?? 'the board');

  /**
   * The huddle whose own board `place` puts things on (null, the main board), once checked: the one it names; else
   * the main board, for a zone it names; else `near`'s; else `fallback`. A huddle's board has no zones, and `near` is on
   * the board named.
   */
  const huddleOfPlace = async (board: Board, place: LayoutPlace, fallback: string | null, connection: BoardConnection): Promise<string | null> => {
    const near = place.near === undefined ? undefined : place.near.kind === 'item' ? ((await findItem(place.near.id, connection))?.huddle ?? null) : null;
    if (place.huddle !== undefined && place.huddle !== null && place.zoneId !== undefined && place.zoneId !== null) {
      throw invalidParams("a huddle's board has no zones: name the huddle's board or a zone, not both");
    }
    // The board named (a huddle's, or the main board for a zone or `board`), if one is.
    const named = place.huddle !== undefined && place.huddle !== null ? place.huddle : place.huddle === null || place.zoneId !== undefined ? null : undefined;
    if (near !== undefined && named !== undefined && near !== named) throw invalidParams('what it is to go near is on another board than the one named');
    const huddle = place.huddle !== undefined ? place.huddle : near !== undefined ? near : place.zoneId !== undefined ? null : fallback;
    if (huddle !== null) checkHuddle(board, huddle);
    return huddle;
  };

  /** The huddle whose own board `me`'s notes go on when it names no place: a helper's huddle's, while its huddle holds it. */
  const ownHuddleOf = (me: Orchestrator, board: Board): string | null => (me.agent === null ? null : ownHuddleBoard(me.agent, board.agents));

  /** The zone `id`, which any agent may change: a group or one bound to a repo, whoever made it. */
  const zoneNamed = (board: Board, id: string): Zone => {
    const zone = board.zones.find((each) => each.id === id);
    if (zone === undefined) throw invalidParams(`no zone ${id}`);
    return zone;
  };

  /**
   * The note `id`, which any agent may change, whoever made it: a sticky note or text item; to remove, a link card too;
   * or, with `SHAPE_KINDS`, a shape.
   */
  const noteNamed = (id: string, items: BoardItem[], kinds: ReadonlySet<string> = NOTE_ITEM_KINDS): BoardItem => {
    const item = items.find((each) => each.id === id);
    if (item === undefined) throw invalidParams(`no board item ${id}`);
    if (!kinds.has(item.kind)) {
      throw invalidParams(
        kinds === SHAPE_KINDS
          ? `that is a ${item.kind} item: the shape commands change only shapes`
          : `that is a ${item.kind} item: the note commands change only notes and text, and remove link cards`,
      );
    }
    return item;
  };

  /**
   * The item `id`, which `connection` may draw a connector to: any on any board that it reads. Both ends must be on
   * the same board, as `connector.create` checks.
   */
  const drawable = async (connection: BoardConnection, id: string): Promise<BoardItem> => {
    const item = await findItem(id, connection);
    if (item === undefined) throw invalidParams(`no board item ${id}`);
    return item;
  };

  /** `item`'s rect on the board: its zone's corner added to a place relative to it. */
  const boardRect = (board: Board, item: BoardItem): Rect => {
    const zone = board.zones.find((each) => each.id === item.zoneId);
    return { x: item.x + (zone?.x ?? 0), y: item.y + (zone?.y ?? 0), width: item.width, height: item.height };
  };

  /** What a connector is called in a log line: its label, or that it is one. */
  const connectorName = (connector: Connector) => (connector.label === '' ? 'a connector' : `connector ${quoted(connector.label)}`);

  /** The connector `id`, which any agent may change, whoever made it. */
  const connectorNamed = async (id: string): Promise<Connector> => {
    const connector = (await call('connector.list', undefined)).find((each) => each.id === id);
    if (connector === undefined) throw invalidParams(`no connector ${id}`);
    return connector;
  };

  /** `item` as it is now, or undefined if it has gone (or was undefined). */
  const fresh = async (item: BoardItem | undefined): Promise<BoardItem | undefined> =>
    item === undefined ? undefined : (await call('item.list', undefined)).find((each) => each.id === item.id);

  /**
   * The parts an arrange of `me`'s crew made before in `zoneId`, by their `arrange` key, and those that go: any more of
   * one key (stacked by an arrange from before they were made one at a time), and the pull request link cards arranges
   * made before they stopped making them.
   */
  const clusterParts = (me: Orchestrator, zoneId: string, items: readonly BoardItem[]): { parts: Map<string, BoardItem>; stale: BoardItem[] } => {
    const parts = new Map<string, BoardItem>();
    const stale: BoardItem[] = [];
    for (const item of items) {
      if (item.zoneId !== zoneId || typeof item.data.arrange !== 'string' || !access.madeByCrew(me, madeBy(itemMadeBy, item.id))) continue;
      if (item.kind === 'link' || parts.has(item.data.arrange)) stale.push(item);
      else parts.set(item.data.arrange, item);
    }
    return { parts, stale };
  };

  /**
   * A lane's label and note that an orchestrator before `me` in the zone made, for each of `clusters`' parts `parts` has
   * none of: an arrange takes them over rather than making a second of each. Only from one whose session has ended and
   * that `me` could take over (`mayTakeOver`): a live orchestrator's parts, and the user's, stay theirs.
   */
  const othersParts = (me: Orchestrator, zoneId: string, items: readonly BoardItem[], parts: ReadonlyMap<string, BoardItem>, clusters: readonly ArrangedCluster[]): BoardItem[] => {
    const keys = new Set(clusters.map((cluster) => cluster.key));
    const taken = new Set(parts.keys());
    return items.filter((item) => {
      const key = item.data.arrange;
      if (item.zoneId !== zoneId || item.kind === 'link' || typeof key !== 'string' || taken.has(key) || !keys.has(clusterKeyOf(key))) return false;
      if (!access.mayTakeOver(me, madeBy(itemMadeBy, item.id))) return false;
      taken.add(key);
      return true;
    });
  };

  /**
   * Puts each cluster's label and note where `clusters` says, editing the ones an arrange made before
   * (`parts`, by their cluster's `arrange` key) in place rather than stacking new ones, and leaving alone what is
   * already where it goes. The note is an agent note signed by `me` (a sticky when the user's side arranges) and says where
   * each of its agents stands (`standing`) until someone edits it: then it keeps their text. A sticky an earlier arrange
   * made and no one edited is replaced by an agent note. A note with a line budget is as tall as its lines
   * (`noteHeights`, by cluster key), not stretched to its lane's slot, which is at least a tile tall. Returns the parts it used.
   */
  const placeClusters = async (
    me: Orchestrator,
    zoneId: string,
    clusters: readonly ArrangedCluster[],
    parts: ReadonlyMap<string, BoardItem>,
    standing: (id: string) => string,
    noteHeights: ReadonlyMap<string, number>,
  ) => {
    const used = new Set<BoardItem>();
    /** Writes `data` as the part `key` (`known`, or made new as `kind`), moved to `at`; only what differs is written. */
    const put = async (key: string, kind: 'text' | 'sticky' | 'agent-note', known: BoardItem | undefined, at: Point, size: Size, data: Record<string, unknown>) => {
      if (known !== undefined) {
        // Taken over from an orchestrator that has ended (`othersParts`): `me`'s crew's from now on.
        if (me.agent !== null && !access.madeByCrew(me, madeBy(itemMadeBy, known.id))) markItem.run(me.agent.sessionId, known.id);
        const wanted = { ...data, arrange: key };
        const changed = Object.entries(wanted).filter(([field, value]) => JSON.stringify(known.data[field]) !== JSON.stringify(value));
        const moved = known.x !== at.x || known.y !== at.y || known.width !== size.width || known.height !== size.height;
        if (moved || changed.length > 0) await call('item.update', { id: known.id, zoneId, ...at, ...size, data: Object.fromEntries(changed) });
        return;
      }
      const item = await call('item.create', { kind, zoneId, ...at, ...size, data: { ...data, arrange: key } });
      markItem.run(me.agent?.sessionId ?? null, item.id);
    };
    // An agent writes agent notes; the user's side has no badge to give one, so its arranges make stickies.
    const author = me.agent === null ? undefined : agentNoteAuthor(me.agent);
    for (const cluster of clusters) {
      const label = parts.get(`${cluster.key}#label`);
      if (label !== undefined) used.add(label);
      await put(`${cluster.key}#label`, 'text', label, cluster.labelAt, CLUSTER_LABEL_SIZE, { ...textItemData(cluster.label, { color: SLOT_COLORS.ink, colorSlot: 'ink' }), bold: true });
      const said = noteSays(cluster, standing);
      const slot = `${cluster.key}${CLUSTER_NOTE_SLOT}`;
      // Read afresh: the user may have edited it in the app since the arrange read the board.
      const earlier = parts.get(slot);
      if (earlier !== undefined) used.add(earlier);
      let known = await fresh(earlier);
      // A sticky of the old kind nobody edited gives way to an agent note.
      if (known !== undefined && author !== undefined && known.kind === 'sticky' && !edited(known)) {
        await call('item.delete', { id: known.id });
        known = undefined;
      }
      const members = cluster.members.flatMap((id) => (id.startsWith('agent:') ? [id.slice('agent:'.length)] : []));
      // Edited: its text is someone's, so it stays. Unchanged: it isn't written again.
      const keep = known !== undefined && (edited(known) || known.data.arrangeText === said);
      let data: Record<string, unknown>;
      // About its cluster's implementer, its first: the board tethers it there, never to its author.
      const about = members[0] === undefined ? {} : { about: members[0] };
      // The height it is given and the text it is given it for, unless it keeps its own: the next arrange tells a height
      // it grew to from this one, while its text stays.
      const own = userSize(known);
      // With a line budget it is as tall as its lines, shorter than its slot as well as taller, so it has no empty foot.
      const budgeted = known?.kind === 'agent-note' && own === undefined && budgetOf(known.data) !== undefined;
      const size = budgeted ? { width: cluster.noteSize.width, height: noteHeights.get(cluster.key) ?? cluster.noteSize.height } : cluster.noteSize;
      const sized =
        own !== undefined || (known !== undefined && heldHeight(known, keep) !== undefined) ? {} : { arrangeHeight: size.height, sizedFor: keep ? known?.data.text : said };
      if (known?.kind === 'agent-note') data = { ...(keep ? {} : saying('agent-note', said, me.name)), members, ...about, ...sized };
      else if (known !== undefined) data = { ...(keep ? {} : saying('sticky', said, me.name)), color: typeof known.data.color === 'string' ? known.data.color : STICKY_COLORS[0].value, members };
      else if (author !== undefined) data = { ...agentNoteData(author, said, about), arrangeText: said, members, ...sized };
      else data = { text: stamped(said, me.name), arrangeText: said, color: STICKY_COLORS[0].value, members };
      await put(slot, (known?.kind as 'sticky' | 'agent-note' | undefined) ?? (author === undefined ? 'sticky' : 'agent-note'), known, cluster.noteAt, own ?? size, data);
    }
    return used;
  };

  /**
   * How tall each of `clusters`' notes needs to be for its text to show (`notes`, by slot key, what fills them), by
   * cluster key: what it says now if an arrange writes it again, else its own text, and a height it keeps
   * (`heldHeight`). The height is the app's measure of its text, else an estimate: the notes estimated are `guessed`, by
   * cluster key. A sticky's text shrinks to fit its slot instead, so it needs nothing more.
   */
  const noteHeightsOf = (me: Orchestrator, clusters: readonly ArrangedCluster[], notes: ReadonlyMap<string, BoardItem>, standing: (id: string) => string) => {
    const guessed = new Set<string>();
    const sizes = new Map(
      clusters.map((cluster) => {
        const known = notes.get(`${cluster.key}${CLUSTER_NOTE_SLOT}`);
        const said = noteSays(cluster, standing);
        // As `placeClusters` makes it: a sticky of the old kind nobody edited gives way to an agent note.
        const agentNote = known === undefined ? me.agent !== null : known.kind === 'agent-note' || (me.agent !== null && !edited(known));
        if (!agentNote) return [cluster.key, { width: 0, height: 0 }] as const;
        // Sized by the user: its size is theirs, never measured, and its text scrolls.
        const own = userSize(known);
        if (own !== undefined) return [cluster.key, own] as const;
        const keep = known !== undefined && (edited(known) || known.data.arrangeText === said);
        const text = keep ? String(known.data.text) : said;
        const measured = known === undefined ? undefined : measures.fits({ key: `item:${known.id}`, width: CLUSTER_NOTE_SIZE.width, text });
        if (measured === undefined) guessed.add(cluster.key);
        const needs = measured ?? agentNoteSize(text, CLUSTER_NOTE_SIZE.width, 0, known === undefined || known.data.userSized === true ? undefined : budgetOf(known.data)).height;
        return [cluster.key, { width: 0, height: Math.max(needs, (known && heldHeight(known, keep)) ?? 0) }] as const;
      }),
    );
    // The width only a note sized by the user asks for: the rest are as wide as a lane's note is.
    const heights = new Map([...sizes].map(([key, size]) => [key, size.height] as const));
    const widths = new Map([...sizes].map(([key, size]) => [key, size.width] as const));
    return { heights, widths, guessed };
  };

  /**
   * The agent notes `me`'s crew put in a cluster's slot before an arrange, by that cluster's note slot key: one made
   * by `note add --near` an agent of the cluster (its `about`), and left beside that agent's tile, on any side. A cluster
   * that has a note from an arrange takes none, and takes one at most; the rest stay where they are, as obstacles.
   */
  const handPlaced = (me: Orchestrator, inZone: readonly Placed[], items: readonly BoardItem[], parts: ReadonlyMap<string, BoardItem>, clusters: readonly ArrangedCluster[]): Map<string, BoardItem> => {
    const { matched } = matchParts(clusters, parts);
    const known = new Set(parts.values());
    const free = items.filter(
      (item) => item.kind === 'agent-note' && item.data.arrange === undefined && typeof item.data.about === 'string' && !known.has(item) && access.madeByCrew(me, madeBy(itemMadeBy, item.id)),
    );
    const adopted = new Map<string, BoardItem>();
    for (const cluster of clusters) {
      const slot = `${cluster.key}${CLUSTER_NOTE_SLOT}`;
      if (matched.has(slot)) continue;
      const members = new Set(cluster.members.map((id) => id.replace(/^agent:/, '')));
      const note = free.find((item) => {
        const about = item.data.about as string;
        const rect = inZone.find((each) => each.key === `item:${item.id}`)?.rect;
        const tile = inZone.find((each) => each.kind === 'agent' && each.id === about)?.rect;
        if (rect === undefined || tile === undefined || !members.has(about) || [...adopted.values()].includes(item)) return false;
        // Beside the tile, on any side, within a tile gap and a bit.
        const reach = 2 * TILE_GAP;
        return overlaps({ x: rect.x - reach, y: rect.y - reach, width: rect.width + 2 * reach, height: rect.height + 2 * reach }, tile);
      });
      if (note !== undefined) adopted.set(slot, note);
    }
    return adopted;
  };

  /**
   * The lead's own notes: agent notes about `me` itself (`note add --near` its tile) that its crew made in `zoneId` and no
   * arrange made. The lead is in no lane to take them, so an arrange lays them out as a block right of the crew instead of leaving
   * them where they were, in the way of the top row. A turned note (`rotation` not 0) is left alone, as the user's: it stays
   * an obstacle where it is.
   */
  const leadNotesOf = (me: Orchestrator, zoneId: string, items: readonly BoardItem[]): BoardItem[] =>
    me.agent === null
      ? []
      : items.filter(
          (item) =>
            item.kind === 'agent-note' &&
            item.zoneId === zoneId &&
            item.data.arrange === undefined &&
            item.data.about === me.agent!.sessionId &&
            item.rotation === 0 &&
            access.madeByCrew(me, madeBy(itemMadeBy, item.id)),
        );

  /** The sticky of the cluster an arrange put `sessionId`'s tile in, in `zoneId`, if any. */
  const clusterStickyOf = (board: Board, zoneId: string, sessionId: string): BoardItem | undefined =>
    board.items.find(
      (item) =>
        item.zoneId === zoneId &&
        typeof item.data.arrange === 'string' &&
        item.data.arrange.endsWith(CLUSTER_NOTE_SLOT) &&
        Array.isArray(item.data.members) &&
        item.data.members.includes(sessionId),
    );

  /**
   * Puts `reviewer`, just started by `me`, straight into the cluster of the agent it reviews: after that one
   * and its other reviewers, on the grid, what is there moving along, and on its cluster's note. It waits its turn
   * with the zone's arranges and other joins, reading the board afresh. A reviewer of no arranged cluster, or one whose
   * slot can't be made, is left where the board slots it; a join that fails is only warned of, since the reviewer has
   * started all the same.
   */
  const joinCluster = async (caller: () => Orchestrator, reviewer: Agent): Promise<Agent> => {
    const zoneId = reviewer.zoneId;
    if (zoneId === null || (reviewer.reviewOf === null && reviewer.reviews === null)) return reviewer;
    try {
      // Inside a huddle, with its chat, it is on the huddle's own board: the zone's clusters are none of its business.
      if (heldByHuddle(reviewer, await call('agent.list', undefined))) return reviewer;
      // In a zone with a rule, the rule puts it beside its implementer.
      const rule = (await call('zone.list', undefined)).find((zone) => zone.id === zoneId)?.layoutRule;
      if (rule !== undefined && rule !== 'off') return reviewer;
      const me = caller();
      return await arranging(zoneId, () => joinNow(me, reviewer, zoneId));
    } catch (error) {
      warn(`${reviewer.name} started, but could not join its cluster: ${(error as Error).message}`);
      return reviewer;
    }
  };

  const joinNow = async (me: Orchestrator, reviewer: Agent, zoneId: string): Promise<Agent> => {
    const board = await readBoard();
    const zone = board.zones.find((each) => each.id === zoneId);
    const implementer = zone === undefined ? undefined : reviewedBy(board.agents, reviewer);
    const sticky = implementer === undefined ? undefined : clusterStickyOf(board, zoneId, implementer.sessionId);
    if (zone === undefined || implementer === undefined || sticky === undefined) return reviewer;
    const members = (sticky.data.members as unknown[]).filter((id): id is string => typeof id === 'string' && id !== reviewer.sessionId);
    const placed = placedOf(board);
    const implementerTile = placed.find((each) => each.kind === 'agent' && each.id === implementer.sessionId);
    if (implementerTile === undefined) return reviewer;
    // Its chain: the implementer and the reviewers of it already in the cluster, on its row. It goes after the last.
    const chain = members.filter((id) => {
      const agent = board.agents.find((each) => each.sessionId === id);
      return id === implementer.sessionId || (agent !== undefined && reviewedBy(board.agents, agent)?.sessionId === implementer.sessionId);
    });
    const tiles = placed.filter((each) => each.kind === 'agent' && chain.includes(each.id) && each.rect.y === implementerTile.rect.y);
    const last = tiles.reduce((right, each) => (each.rect.x + each.rect.width > right.rect.x + right.rect.width ? each : right));
    const grid = zoneGrid(zone.spacing);
    const spot = { x: gridPoint(gridColumnAtOrRight(last.rect.x + last.rect.width + grid.gaps.tile, grid), 0, grid).x, y: implementerTile.rect.y };
    const key = tileSizeKey('agent', reviewer.sessionId);
    const size = board.sizes[key] ?? AGENT_TILE_SIZE;
    let aside: { placed: Placed; spot: Point }[];
    let grown: Size;
    try {
      aside = roomFor(me, board, zone, sizedFootprint(spot, size), key);
      grown = grownWith(zone, { ...spot, ...size }, false, key, aside);
      checkGrowth(board, zone, grown, 'joined to its cluster,');
    } catch {
      return reviewer;
    }
    await call('agent.move', { sessionId: reviewer.sessionId, zoneId: zone.id, ...spot });
    for (const each of aside) await moveTo(each.placed, zone.id, each.spot);
    await growTo(zone, grown);
    const at = members.indexOf(last.id) + 1;
    const joined = [...members.slice(0, at), reviewer.sessionId, ...members.slice(at)];
    const agents = await call('agent.list', undefined);
    const said = cutText(
      joined
        .map((id) => agents.find((each) => each.sessionId === id))
        .flatMap((agent) => (agent === undefined ? [] : [standingOf(agent.name, agent)]))
        .join('\n'),
      MAX_UNIT_NOTE,
    );
    // Read afresh: the user may have edited it in the app since the join read the board.
    const now = await fresh(sticky);
    if (now === undefined) throw new Error('its cluster’s note has gone');
    // Written with the reviewer's line, an agent note grows to show it.
    const rewrite = edited(now) ? {} : saying(now.kind, said, me.name);
    const taller = now.kind === 'agent-note' && typeof rewrite.text === 'string' ? grownNote(now, rewrite.text) : {};
    await call('item.update', { id: now.id, data: { members: joined, ...rewrite }, ...taller });
    return agents.find((each) => each.sessionId === reviewer.sessionId) ?? reviewer;
  };

  /**
   * The tiles of the agents the stage board in zone `zoneId` holds, if it has one, and their agent notes: the board draws
   * them, never a layout.
   */
  const stagedIn = (board: Board, zoneId: string): Set<string> => {
    const stages = board.items.find((item) => item.kind === STAGE_BOARD_KIND && item.zoneId === zoneId);
    if (stages === undefined) return new Set();
    const members = new Set(stageBoardMembers(board.agents, zoneId, stageBoardData(stages.data)));
    // An agent note is its writer's, or that of the agent it is about.
    const ownerOf = ({ data }: BoardItem) => (typeof data.about === 'string' ? data.about : (data.agent as { sessionId?: string } | undefined)?.sessionId);
    const notes = board.items.filter((item) => item.kind === 'agent-note' && item.zoneId === zoneId && members.has(ownerOf(item) ?? ''));
    return new Set([...[...members].map((sessionId) => tileSizeKey('agent', sessionId)), ...notes.map((item) => `item:${item.id}`)]);
  };

  /**
   * The tiles of `zone` that `me` arranges: the agents it may act on (itself the lead) and the shells; and the clocks it or
   * its crew made there (on the user's side, any agent; never the user's own), which go in the zone's top row whatever
   * their placement (`arrangedRow`), so where they were never decides where the lanes go. Never a huddle's helpers beside their chat: their huddle holds
   * them, and they stay where they are, which the tiles laid out keep clear of.
   */
  const crewOf = (me: Orchestrator, board: Board, zone: Zone): ArrangeTile[] => {
    const staged = stagedIn(board, zone.id);
    const agentsHere = board.agents.filter(
      (agent) => agent.zoneId === zone.id && !heldByHuddle(agent, board.agents) && !keptInPlace(me, agent) && !staged.has(tileSizeKey('agent', agent.sessionId)),
    );
    return [
      ...workTilesOf(board.agents, agentsHere, me.agent?.sessionId, board.sizes),
      ...board.shells
        .filter((shell) => shell.zoneId === zone.id)
        .map((shell): ArrangeTile => ({
          id: tileSizeKey('shell', shell.id),
          name: shell.name,
          kind: 'shell',
          role: null,
          issue: null,
          state: null,
          reviewOf: null,
          lead: false,
          ...(board.sizes[tileSizeKey('shell', shell.id)] === undefined ? {} : { size: board.sizes[tileSizeKey('shell', shell.id)] }),
        })),
      ...board.items
        .filter((item) => {
          // Never the user's own (made by no agent): what the user put down stays put, whoever arranges.
          const by = item.kind === 'clock' && item.zoneId === zone.id && item.rotation === 0 ? madeBy(itemMadeBy, item.id) : null;
          return by !== null && access.madeByCrew(me, by);
        })
        .map((item): ArrangeTile => ({
          id: `item:${item.id}`,
          name: 'clock',
          kind: 'clock',
          role: null,
          issue: null,
          state: null,
          reviewOf: null,
          lead: false,
          createdAt: item.createdAt,
          size: { width: item.width, height: item.height },
        })),
    ];
  };

  /**
   * The items of `zone` an arrange places as `placements` says, kind by kind, as `ArrangeTile`s at the size they are drawn
   * (`inZone`): every item but one of a kind placed `stay`, one an arrange lays out on its own (`excluded`: the crew's
   * clocks, each lane's label and note, the lead's notes), one a stage board draws, one in the zone's free area, and,
   * unless `all`, one the user dragged (`placedByHand`) or turned. Each belongs with the agent that wrote it (an agent
   * note, with the one it is about) or made it; the user's own, with none. `kept` is the kinds of the ones left as they are.
   */
  const itemTilesOf = (
    board: Board,
    zone: Zone,
    inZone: readonly Placed[],
    placements: ArrangePlacements,
    all: boolean,
    excluded: ReadonlySet<string>,
  ): { items: ArrangeTile[]; kept: ArrangeItemKind[] } => {
    const staged = stagedIn(board, zone.id);
    const items: ArrangeTile[] = [];
    const kept: ArrangeItemKind[] = [];
    for (const item of board.items) {
      const key = `item:${item.id}`;
      const itemKind = arrangeItemKind(item.kind);
      if (item.zoneId !== zone.id || itemKind === null || item.data.arrange !== undefined || excluded.has(key) || staged.has(key) || inFreeArea(zone, key)) continue;
      const place = placements[itemKind];
      if (place === 'stay' || (!all && (item.data.placedByHand === true || item.rotation !== 0))) {
        kept.push(itemKind);
        continue;
      }
      const by = agentOfItem(item) ?? madeBy(itemMadeBy, item.id);
      const rect = inZone.find((each) => each.key === key)?.rect ?? item;
      items.push({
        id: key,
        name: itemName(item),
        kind: 'item',
        role: null,
        issue: null,
        state: null,
        reviewOf: null,
        lead: false,
        createdAt: item.createdAt,
        size: { width: rect.width, height: rect.height },
        itemKind,
        place,
        owner: by === null ? null : tileSizeKey('agent', by),
      });
    }
    return { items, kept };
  };

  /**
   * `zone`'s top row as an arrange lays it out, before its tiles: its clocks, queues and to-do lists (`rowItemsOf`; with
   * `all`, the ones the user dragged out of it too) of a kind its `placements` put on top, and its `crew`'s own clocks
   * whatever their placement, at the size they are drawn (`inZone`). Never one a stage board holds, or an arrange's own
   * part. `rowRoom` is how far below the grid's first row the tiles go. A zone the arrange `fits` lays it out on one
   * line, grown to hold it where that covers no other zone at its height now: never wrapped to the width the zone had
   * before, which the fit would then shrink it to. It grows no wider than `TOP_ROW_MOST_WIDTH` for that, and a longer
   * row wraps there. Grown so, it is `wrapped` too, as it lies at the zone's width, for
   * an arrange whose zone, fitted taller, would cover another. One that still wraps keeps the zone as wide as it
   * wrapped at (`minWidth`), and is laid out again at the width the fit gives it (`at`) where that is wider, so the
   * board, laying it out at the zone's width, wraps it the same. The row steps past `obstacles`: what the arrange leaves
   * where it is, as its tiles keep clear of it, so it never lands on a sticky the user put along the top.
   */
  const arrangedRow = (board: Board, zone: Zone, inZone: readonly Placed[], crew: readonly ArrangeTile[], placements: ArrangePlacements, all: boolean, fits: boolean, obstacles: readonly Rect[]) => {
    const staged = stagedIn(board, zone.id);
    const crews = new Set(crew.map((tile) => tile.id));
    const items = rowItemsOf(zone, board.items, { tidy: all, placements, always: crews })
      .map((item) => ({ item, key: `item:${item.id}` }))
      .filter(({ item, key }) => item.data.arrange === undefined && !staged.has(key))
      .map(({ item, key }) => {
        const rect = inZone.find((each) => each.key === key)?.rect ?? item;
        return { id: key, item, width: rect.width, height: rect.height };
      });
    const keys = new Set(items.map(({ id }) => id));
    const oneLine = oneLineWidth(items, zone.spacing, obstacles);
    const lineAt = (width: number) => {
      const row = topRow(items, width, zone.spacing, obstacles);
      const rects = items.map(({ id, width, height }) => ({ ...row.positions.get(id)!, width, height }));
      return { row, rects, minWidth: oneLine > width ? width : 0, rowRoom: tilesTop(row, zone.spacing) - zoneGrid(zone.spacing).origin.y };
    };
    const grownTo = Math.min(oneLine, Math.max(zone.width, TOP_ROW_MOST_WIDTH));
    const grown = fits && grownTo > zone.width && coveredBy(board, zone, { width: grownTo, height: zone.height }) === undefined;
    return { items, keys, ...lineAt(grown ? grownTo : zone.width), wrapped: grown ? lineAt(zone.width) : undefined, at: lineAt };
  };

  /** One way an arrange lays a zone's top row out (`arrangedRow`): at one width. */
  type ArrangedLine = Pick<ReturnType<typeof arrangedRow>, 'row' | 'rects' | 'minWidth' | 'rowRoom'>;

  /**
   * How many of each kind of item go where (`ZoneMap.placed`), among `tiles` and the zone's top `row`, and those left as
   * they are (`kept`).
   */
  const placedReport = (tiles: readonly ArrangeTile[], kept: readonly ArrangeItemKind[], row: readonly { item: BoardItem }[]): ZoneMapPlaced[] => {
    const counts = new Map<string, ZoneMapPlaced>();
    const count = (kind: ArrangeItemKind, placement: ArrangePlacement) => {
      const key = `${kind} ${placement}`;
      const now = counts.get(key) ?? { kind, placement, count: 0 };
      counts.set(key, { ...now, count: now.count + 1 });
    };
    for (const tile of tiles) if (tile.kind === 'item') count(tile.itemKind!, placedAs(tile, tiles));
    for (const { item } of row) count(arrangeItemKind(item.kind)!, 'top');
    for (const kind of kept) count(kind, 'stay');
    return [...counts.values()].toSorted((a, b) => ARRANGE_ITEM_KINDS.indexOf(a.kind) - ARRANGE_ITEM_KINDS.indexOf(b.kind) || ARRANGE_PLACEMENTS.indexOf(a.placement) - ARRANGE_PLACEMENTS.indexOf(b.placement));
  };

  /** Every edge between two agents, as an arrange reads them. */
  const linksOf = async () => (await call('flowEdge.list', undefined)).map((edge) => ({ from: tileSizeKey('agent', edge.from), to: tileSizeKey('agent', edge.to) }));

  /** Each orchestrator's arrange settings, saved, one change at a time. */
  const settingsQueue = keyedQueue();
  const savedSettings = async (): Promise<Record<string, unknown>> => {
    const saved = await call('view.get', { key: ARRANGE_SETTINGS_VIEW_KEY });
    return typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
  };

  /** `me`'s arrange settings: the defaults on the user's side, which keeps none. */
  const settingsOf = async (me: Orchestrator): Promise<ArrangeSettings> =>
    me.agent === null ? DEFAULT_ARRANGE_SETTINGS : settingsFrom((await savedSettings())[me.agent.sessionId]);

  /** The zone `zoneId` names (`me`'s own by default) as a map, once `me` is checked to reach it; `what` is for the refusal. */
  const zoneToMap = async (me: Orchestrator, zoneId: string | undefined, what: string): Promise<{ map: ZoneMap; zone: Zone }> => {
    const id = zoneId ?? me.zoneId;
    if (id === null) throw invalidParams(`${me.agent === null ? 'you have' : 'your tile is in'} no zone: name the zone to ${what}`);
    const board = await readBoard();
    const zone = checkDestination(me, board, id)!;
    const expanded = expandedOf(board);
    const things = placedOf(board)
      .filter((each) => each.zoneId === zone.id)
      .map((each): ZoneMapThing => {
        const item = each.kind === 'item' ? board.items.find((one) => one.id === each.id) : undefined;
        const agent = each.kind === 'agent' ? board.agents.find((one) => one.sessionId === each.id) : undefined;
        // A turned item as the upright box it takes up, so the map shows (and lints) the room it really takes.
        const box = (placed: Placed) => (item === undefined ? placed.rect : takenBy(placed));
        const [saved, shown] = [box(each), box(asDrawn(each, expanded))];
        return { key: each.key, itemKind: item?.kind ?? null, name: item === undefined ? each.name : cutText(noteText(item), 60) || item.kind, state: agent?.state ?? null,
          ...shown,
          ...(shown.x === saved.x && shown.y === saved.y ? {} : { saved: { x: saved.x, y: saved.y } }),
        };
      });
    const { parts, stale } = clusterParts(me, zone.id, board.items);
    const crew = crewOf(me, board, zone);
    const links = await linksOf();
    const lanes = lanesOf(crew, links);
    const arrange = await settingsOf(me);
    const clusters = arrange.by === 'issue' && arrange.layout !== 'grid';
    // Where an arrange as set would put the crew now, round what it may not move and each lane's note at its size:
    // what the lint holds the tiles to, lanes being laid out in px.
    const ids = new Set(crew.map((tile) => tile.id));
    const own = new Set([...parts.values(), ...stale].map((item) => `item:${item.id}`));
    const notes = [...parts].filter(([slot]) => slot.endsWith(CLUSTER_NOTE_SLOT));
    const noteHeights = new Map(notes.map(([slot, item]) => [clusterKeyOf(slot), item.height] as const));
    const noteWidths = new Map(notes.map(([slot, item]) => [clusterKeyOf(slot), userSize(item)?.width ?? 0] as const));
    const leadNotes = leadNotesOf(me, zone.id, board.items);
    const noted = new Set(leadNotes.map((item) => `item:${item.id}`));
    // The zone's items where an arrange as set would place them, as it reads them: the notes it would take for its
    // lanes' own from a first pass.
    const inZone = placedOf(board)
      .filter((each) => each.zoneId === zone.id)
      .map((each) => asDrawn(each));
    // As an arrange reads them: the crew the user placed by hand is in the way, not laid out, so its items go down the
    // side; a note an ended orchestrator left in a cluster's slot is that cluster's, not an item.
    // Its clocks, queues and to-do lists in its top row first, the crew under it; a crew clock dragged out of it in the way.
    const placements = placementsOf(zone.placements);
    // Who is in a cluster doesn't depend on where anything is: the first pass lays the row out round nothing.
    const unlaid = arrangedRow(board, zone, inZone, crew, placements, false, zone.layoutRule !== 'lanes', []);
    const laidCrew = crew.filter((tile) => tile.kind !== 'clock');
    const crewTiles = laidCrew.filter((tile) => !zone.handPlaced.includes(tile.id));
    const first = clusters ? arrangeTiles(crewTiles, links, { by: arrange.by, layout: arrange.layout, spacing: zone.spacing, width: zone.width, window: measures.window(), clusters, rowRoom: unlaid.rowRoom }).clusters : [];
    for (const item of clusters ? othersParts(me, zone.id, board.items, parts, first) : []) {
      parts.set(String(item.data.arrange), item);
      own.add(`item:${item.id}`);
    }
    const adopted = clusters ? [...handPlaced(me, inZone, board.items, parts, first).values()].map((item) => `item:${item.id}`) : [];
    const { items, kept } = itemTilesOf(board, zone, inZone, placements, false, new Set([...ids, ...zone.handPlaced, ...own, ...adopted, ...noted, ...unlaid.keys]));
    const laid = new Set([...laidCrew.map((tile) => tile.id), ...unlaid.keys, ...own, ...noted, ...adopted, ...items.map((tile) => tile.id)]);
    const tiles = [...laidCrew, ...items];
    const obstacles = inZone.filter((each) => !laid.has(each.key)).map(takenBy);
    // The row round what the tiles keep clear of too.
    const row = arrangedRow(board, zone, inZone, crew, placements, false, zone.layoutRule !== 'lanes', obstacles);
    // Under its top row on one line, or, as an arrange lays it out, wrapped where the zone fitted to that would cover
    // another: the size it fits to without the parts an arrange would park.
    const under = (line: ArrangedLine) => {
      const laidOut = arrangeTiles(tiles, links, {
        leadNotes: leadNotes.map((item) => ({ id: item.id, size: { width: item.width, height: item.height } })),
        by: arrange.by,
        layout: arrange.layout,
        spacing: zone.spacing,
        width: zone.width,
        window: measures.window(),
        obstacles,
        clusters,
        noteHeights,
        noteWidths,
        rowRoom: line.rowRoom,
      });
      const placed = [
        ...line.rects,
        ...tiles.map((tile) => sizedFootprint(laidOut.positions.get(tile.id)!, tile.size ?? AGENT_TILE_SIZE)),
        ...leadNotes.map((item) => ({ ...laidOut.notes.get(item.id)!, width: item.width, height: item.height })),
        ...laidOut.clusters.flatMap((cluster) => [
          { ...cluster.labelAt, ...CLUSTER_LABEL_SIZE },
          { ...cluster.noteAt, ...cluster.noteSize },
        ]),
      ];
      const held = fittedSize(placed, obstacles, zoneGrid(zone.spacing));
      return { line, positions: laidOut.positions, size: { ...held, width: Math.max(held.width, line.minWidth) } };
    };
    let laidUnder = under(row);
    if (row.wrapped !== undefined && coveredBy(board, zone, laidUnder.size) !== undefined) laidUnder = under(row.wrapped);
    if (laidUnder.line.minWidth > 0 && laidUnder.size.width > laidUnder.line.minWidth) laidUnder = under(row.at(laidUnder.size.width));
    const { line, positions: tilesUnder } = laidUnder;
    const arranged = new Map([...tilesUnder, ...row.items.map(({ id }) => [id, line.row.positions.get(id)!] as const)]);
    const map: ZoneMap = {
      zoneId: zone.id,
      name: zone.name,
      width: zone.width,
      height: zone.height,
      arrange,
      spacing: zone.spacing,
      unmeasured: !measures.live(),
      things,
      ...buildZoneMap({
        lanes,
        things,
        parts: new Map([...parts].map(([key, item]) => [key, `item:${item.id}`])),
        arrange,
        spacing: zone.spacing,
        // Only a tile open now pushes its neighbours aside on the board: one its session window has, or pinned and not yet
        // open, covers them once it opens, so an overlap with its room is one.
        compact: new Map(things.flatMap((thing) => (!board.open.has(thing.key) || board.compact[thing.key] === undefined ? [] : [[thing.key, { x: thing.x, y: thing.y, ...board.compact[thing.key]! }] as const]))),
        arranged,
        measured: measures.live(),
      }),
      placed: placedReport([...crewTiles, ...items], kept, row.items),
    };
    return { map, zone };
  };

  /**
   * What an arrange is asked to change: `me`'s settings, kept; where it places each kind of item (`placements`), kept as
   * the zone's unless `once`; and, `all`, the items the user dragged or turned tidied too.
   */
  type ArrangeChanges = Partial<ArrangeSettings> & { placements?: Partial<ArrangePlacements>; once?: boolean; all?: boolean };

  /** Changes `me`'s arrange settings by `changes`, keeping them for its next arrange; returns them. */
  const keepSettings = (me: Orchestrator, changes: Partial<ArrangeSettings>): Promise<ArrangeSettings> =>
    settingsQueue('settings', async () => {
      if (me.agent === null) return { ...DEFAULT_ARRANGE_SETTINGS, ...changes };
      const all = await savedSettings();
      const was = settingsFrom(all[me.agent.sessionId]);
      const now = { ...was, ...changes };
      if (JSON.stringify(now) !== JSON.stringify(was)) await call('view.set', { key: ARRANGE_SETTINGS_VIEW_KEY, value: { ...all, [me.agent.sessionId]: now } });
      return now;
    });

  /**
   * Arranges `zoneId` for `me` as its settings say, with `changes` (read in the zone's layout queue, so a refusal is
   * logged) kept once nothing can refuse it: its zone may grow as it needs; `how` says in the activity log what moved it to. One arrange of a
   * zone at a time: two at once would each make its lanes' labels and notes. `quiet`, it is logged only if it moved a tile
   * or resized the zone, as a rule's passes are.
   */
  const arrangeIn = (me: Orchestrator, zoneId: string | null, changes: () => ArrangeChanges, how = '', quiet = false): Promise<ArrangeResult> => {
    const entry: ActivityEntry = { detail: '' };
    /** Whether it moved a tile or resized the zone. */
    let changedAny = false;
    const arrange = () => arranging(zoneId ?? '', async (): Promise<ArrangeResult> => {
      const { placements: given = {}, once = false, all = false, ...changed } = changes();
      if (zoneId === null) throw invalidParams(`${me.agent === null ? 'you have' : 'your tile is in'} no zone: name the zone to arrange`);
      /** The zone and its crew as they are now, and the lanes the crew falls into, from a first pass. */
      const read = async () => {
        const board = await readBoard();
        const zone = checkDestination(me, board, zoneId)!;
        entry.on = { id: zone.id, name: zone.name };
        // On shelves or in clusters it lays itself out: an arrange would move the places it isn't drawn at, and free would
        // not be as it was.
        if (zone.layoutMode !== 'free') throw invalidParams(`${zone.name} is laid out ${zone.layoutMode === 'shelves' ? 'on status shelves' : 'in clusters, by ticket'}: set it free first (zone layout free) to arrange it`);
        // A zone with a rule is laid out by it, on the user's side, and only so.
        // Spine has a pass of its own, so it is never arranged here.
        const rule = zone.layoutRule === 'lanes' ? LANES_ARRANGE : undefined;
        if (zone.layoutRule !== 'off' && (rule === undefined || me.agent !== null || changed.by !== undefined || changed.layout !== undefined)) throw keepsRule(zone);
        // Kept only once the arrange is sure to go ahead: a refused one keeps nothing.
        const { by, layout } = rule ?? { ...(await settingsOf(me)), ...changed };
        // What it lays out round is as big as the app draws it.
        const inZone = placedOf(board)
          .filter((each) => each.zoneId === zone.id)
          .map((each) => asDrawn(each));
        // A tile the user placed by hand stays where they put it, in the way of the rest.
        const crew = crewOf(me, board, zone);
        const placements = placementsOf({ ...zone.placements, ...given });
        // Its clocks, queues and to-do lists in its top row first, the crew under it; one dragged out of it in the way.
        // Laid out round nothing for the first pass, who is in a cluster not depending on where anything is.
        const unlaid = arrangedRow(board, zone, inZone, crew, placements, all, rule === undefined, []);
        const crewTiles = crew.filter((tile) => tile.kind !== 'clock' && !zone.handPlaced.includes(tile.id));
        const moving = new Set([...crewTiles.map((tile) => tile.id), ...unlaid.keys]);
        // What an arrange of its crew made before (each cluster's label and note) it places again, in place.
        const clusters = by === 'issue' && layout !== 'grid';
        const { parts, stale } = clusterParts(me, zone.id, board.items);
        const ownParts = new Set([...parts.values(), ...stale].map((item) => `item:${item.id}`));
        const links = await linksOf();
        // The lead's own notes are laid out with the crew, not kept clear of.
        const leadNotes = leadNotesOf(me, zone.id, board.items);
        for (const item of leadNotes) moving.add(`item:${item.id}`);
        // The agents a stage board holds are drawn on it, so they are in no one's way where they were.
        const staged = stagedIn(board, zone.id);
        const keep = (excluding: ReadonlySet<string>) => inZone.filter((each) => !moving.has(each.key) && !excluding.has(each.key) && !staged.has(each.key)).map(takenBy);
        const standing = (id: string) => {
          const tile = tiles.find((each) => each.id === id)!;
          const agent = board.agents.find((each) => tileSizeKey('agent', each.sessionId) === id);
          return standingOf(tile.name, agent);
        };
        // An agent note its crew left in a cluster's slot (`note add --near`) is that cluster's note: not in the way of
        // the layout. Who is in a cluster doesn't depend on where anything is, so the clusters are read from a first pass.
        const { spacing } = zone;
        const grid = zoneGrid(spacing);
        const first = clusters ? arrangeTiles(crewTiles, links, { by, layout, spacing, width: zone.width, window: measures.window(), obstacles: keep(ownParts), clusters, rowRoom: unlaid.rowRoom }).clusters : [];
        for (const item of clusters ? othersParts(me, zone.id, board.items, parts, first) : []) {
          parts.set(String(item.data.arrange), item);
          ownParts.add(`item:${item.id}`);
        }
        const byHand = clusters ? handPlaced(me, inZone, board.items, parts, first) : new Map<string, BoardItem>();
        const adopted = [...byHand.values()].map((item) => `item:${item.id}`);
        // The rest of the zone's items, each where its kind is placed: laid out with the crew, not kept clear of.
        const { items, kept } = itemTilesOf(board, zone, inZone, placements, all, new Set([...crew.map((tile) => tile.id), ...zone.handPlaced, ...ownParts, ...adopted, ...moving]));
        for (const item of items) moving.add(item.id);
        const tiles = [...crewTiles, ...items];
        const obstacles = keep(new Set([...ownParts, ...adopted]));
        // The row round what the tiles keep clear of too.
        const row = arrangedRow(board, zone, inZone, crew, placements, all, rule === undefined, obstacles);
        // Each lane makes room for its note at the height its text needs.
        // Read afresh, as `placeClusters` reads each: the user may have edited one in the app since the board was read.
        const current = new Map((await call('item.list', undefined)).map((item) => [item.id, item]));
        const filling = [...matchParts(first, parts).matched, ...byHand].map(([slot, item]) => [slot, current.get(item.id) ?? item] as const);
        const noteHeights = noteHeightsOf(me, first, new Map(filling), standing);
        return { board, zone, rule, by, layout, inZone, tiles, items, kept, leadNotes, clusters, parts, stale, links, standing, spacing, grid, first, byHand, obstacles, filling, noteHeights, row };
      };
      let now = await read();
      // A lane's agent note about to say something new says it first, in place, so the app can measure what its text
      // takes; the lanes are laid out once it has, or once it is past waiting for. Only notes already there: a new lane's
      // note, or an old sticky's that gives way to one, is estimated, as nothing else is written before the arrange is
      // sure to go ahead. Refused, the notes written first say what they said before (`undo`).
      const undo: { id: string; was: Pick<BoardItem, 'width' | 'height' | 'data'>; wrote: Record<string, unknown>; text: string; sized: Size }[] = [];
      // What a note said before, put back only while it still says what was written in its place: an edit the user made
      // meanwhile stays. So do its width and height, each put back only while it is as it was written: a width the user
      // gave it meanwhile stays, and so does a height, unless it is no taller than the app measured its new text at
      // (the window in front grows a note to fit its text, which is the arrange's doing, not the user's).
      const rollBack = async () => {
        const items = new Map((undo.length === 0 ? [] : await call('item.list', undefined)).map((item) => [item.id, item]));
        for (const { id, was, wrote, text, sized } of undo.splice(0)) {
          const now = items.get(id);
          if (now === undefined || Object.entries(wrote).some(([field, value]) => JSON.stringify(now.data[field]) !== JSON.stringify(value))) continue;
          const data = Object.fromEntries(Object.keys(wrote).map((field) => [field, was.data[field] ?? null]));
          const grown = Math.max(sized.height, measures.fits({ key: `item:${id}`, width: sized.width, text }) ?? 0);
          // A pixel or two of slack: the app rounds the height it grows a note to and the height it measures apart.
          // A note the user sized meanwhile (a drag during the wait) keeps the size they gave it, as it keeps its mark.
          const userSized = userSize(now) !== undefined;
          const sameWidth = !userSized && Math.abs(now.width - sized.width) < 0.5;
          const sameHeight = !userSized && now.height > sized.height - 0.5 && now.height < grown + 2;
          await call('item.update', { id, ...(sameWidth ? { width: was.width } : {}), ...(sameHeight ? { height: was.height } : {}), data });
        }
      };
      if (now.clusters && me.agent !== null && measures.live() && now.noteHeights.guessed.size > 0) {
        const filled = new Map(now.filling);
        const notes = now.first.flatMap((cluster) => {
          const known = filled.get(`${cluster.key}${CLUSTER_NOTE_SLOT}`);
          if (!now.noteHeights.guessed.has(cluster.key) || known?.kind !== 'agent-note' || userSize(known) !== undefined) return [];
          const said = noteSays(cluster, now.standing);
          const keep = edited(known) || known.data.arrangeText === said;
          return [{ known, keep, text: keep ? String(known.data.text) : said }];
        });
        try {
          for (const { known, keep, text } of notes) {
            // As `placeClusters` writes it: its own text, so the next arrange writes it again. Kept, it has nothing new
            // to say, only perhaps a width to be measured at.
            const wrote = keep ? {} : saying('agent-note', text, me.name);
            if (keep && known.width === CLUSTER_NOTE_SIZE.width) continue;
            undo.push({ id: known.id, was: known, wrote, text, sized: { width: CLUSTER_NOTE_SIZE.width, height: known.height } });
            await call('item.update', { id: known.id, width: CLUSTER_NOTE_SIZE.width, data: wrote });
          }
          await measures.measured(notes.map(({ known, text }) => ({ key: `item:${known.id}`, width: CLUSTER_NOTE_SIZE.width, text })));
          now = await read();
        } catch (error) {
          await rollBack();
          throw error;
        }
      }
      const { board, zone, rule, by, layout, inZone, tiles, items, kept, leadNotes, clusters, parts, stale, links, standing, spacing, grid, obstacles, byHand, row } = now;
      const { heights: noteHeights, widths: noteWidths } = now.noteHeights;
      const unmeasured = !measures.live() || (clusters && now.noteHeights.guessed.size > 0);
      // Laid out round `stay` too: the parts it could find no room to park, left where they are.
      const plan = (stay: readonly Rect[], line: ArrangedLine) => {
        const arranged = arrangeTiles(tiles, links, {
          by,
          layout,
          spacing,
          width: zone.width,
          window: measures.window(),
          obstacles: [...obstacles, ...stay],
          clusters,
          noteHeights,
          noteWidths,
          leadNotes: leadNotes.map((item) => ({ id: item.id, size: { width: item.width, height: item.height } })),
          rowRoom: line.rowRoom,
        });
        const { positions } = arranged;
        // By issue, each cluster takes its parts, re-anchoring a note whose cluster's key changed. Arranged another way, no
        // lanes are drawn, so no lane keeps its label or note. A note someone edited is kept, parked beside the
        // crew, until an arrange by issue gives it back to its lane; so is one whose cluster has gone. The rest of what is
        // left over goes, the next arrange by issue making it again.
        const { matched, left } = clusters ? matchParts(arranged.clusters, parts) : { matched: new Map<string, BoardItem>(), left: [...parts.values()] };
        for (const cluster of arranged.clusters) {
          const slot = `${cluster.key}${CLUSTER_NOTE_SLOT}`;
          const note = byHand.get(slot);
          if (!matched.has(slot) && note !== undefined) matched.set(slot, note);
        }
        const toPark = left.filter((item) => String(item.data.arrange).endsWith(CLUSTER_NOTE_SLOT) && edited(item));
        const parkKeys = [...new Set(toPark.map((item) => clusterKeyOf(String(item.data.arrange))))];
        const placedRects = [
          ...line.rects,
          ...tiles.map((tile) => sizedFootprint(positions.get(tile.id)!, tile.size ?? AGENT_TILE_SIZE)),
          ...leadNotes.map((item) => ({ ...arranged.notes.get(item.id)!, width: item.width, height: item.height })),
          ...arranged.clusters.flatMap((cluster) => [
            { ...cluster.labelAt, ...CLUSTER_LABEL_SIZE },
            { ...cluster.noteAt, ...cluster.noteSize },
          ]),
        ];
        // The zone fits what it holds: grown or shrunk to the crew, what it parked and what stays put.
        // A parked note keeps its own size.
        const parkedNote = (key: string): Size => {
          const item = toPark.find((each) => each.data.arrange === `${key}${CLUSTER_NOTE_SLOT}`);
          return item === undefined ? CLUSTER_NOTE_SIZE : { width: item.width, height: item.height };
        };
        const sizeWith = (parked: ReturnType<typeof parkClusters>): Size =>
          fittedSize(
            [...placedRects, ...parked.flatMap((cluster) => [{ ...cluster.labelAt, ...CLUSTER_LABEL_SIZE }, { ...cluster.noteAt, ...parkedNote(cluster.key) }])],
            [...obstacles, ...stay],
            grid,
          );
        const park = (from: { column: number; row: number }) => parkClusters(parkKeys, from, [...obstacles, ...placedRects], parkedNote, grid);
        // Beside the crew; else, where that would grow the zone over another, below it; else nowhere, left as they are.
        const right = Math.max(grid.gaps.padding, ...placedRects.map((rect) => rect.x + rect.width));
        const bottom = Math.max(grid.gaps.padding, ...placedRects.map((rect) => rect.y + rect.height));
        const parked =
          parkKeys.length === 0 || stay.length > 0
            ? []
            : ([park({ column: gridColumnAtOrRight(right + grid.gaps.tile, grid), row: 0 }), park({ column: 0, row: gridRowAtOrBelow(bottom + grid.gaps.tile, grid) })].find(
                (each) => coveredBy(board, zone, sizeWith(each)) === undefined,
              ) ?? []);
        return { arranged, positions, matched, left, toPark, parkKeys, parked, sizeWith };
      };
      const fitOf = (line: ArrangedLine) => {
        let laid = plan([], line);
        // Nowhere to park them: the crew is laid out again round them where they are, never on top of them.
        if (laid.parkKeys.length > 0 && laid.parked.length === 0) laid = plan(laid.toPark.map((item) => ({ x: item.x, y: item.y, width: item.width, height: item.height })), line);
        const held = laid.sizeWith(laid.parked);
        // Never narrower than its top row wrapped at, or the board would wrap it again, differently.
        const fitted = { ...held, width: Math.max(held.width, line.minWidth) };
        // A zone kept by a rule keeps the size the user gave it (its lanes wrap to its width): only grown to fit, never
        // shrunk, so a resize stays, and the rule's own growth is no new change to lay it out by.
        const size = rule === undefined ? fitted : { width: Math.max(fitted.width, zone.width), height: Math.max(fitted.height, zone.height) };
        return { laid, line, size };
      };
      // Its top row on one line, unless the zone, fitted to it, would then cover another: wrapped at the zone's width.
      let fit = fitOf(row);
      if (row.wrapped !== undefined && coveredBy(board, zone, fit.size) !== undefined) fit = fitOf(row.wrapped);
      // Wrapped, and fitted wider than it wrapped at (to its crew): laid out again at that width, as the board lays it out.
      if (fit.line.minWidth > 0 && fit.size.width > fit.line.minWidth) fit = fitOf(row.at(fit.size.width));
      const { arranged, positions, matched, left, toPark, parked } = fit.laid;
      const { line } = fit;
      const { width, height } = fit.size;
      // Checked before anything moves, so a refused arrange leaves the zone as it was: its notes written first too.
      try {
        checkGrowth(board, zone, { width, height }, 'arranged,');
      } catch (error) {
        await rollBack();
        throw error;
      }
      await keepSettings(me, changed);
      // Where it places each kind, kept as the zone's, unless for this arrange only.
      if (!once && Object.keys(given).length > 0) await call('zone.configure', { id: zone.id, placements: given });
      for (const item of stale) await call('item.delete', { id: item.id });
      const moved: LayoutMoved[] = [];
      const spots = [...tiles.map((tile) => [tile.id, positions.get(tile.id)!] as const), ...row.items.map(({ id }) => [id, line.row.positions.get(id)!] as const)];
      for (const [id, spot] of spots) {
        const placed = inZone.find((each) => each.key === id)!;
        // A tile the board slotted is moved even to where it is drawn: it is saved there, so it stays.
        if (placed.saved && placed.rect.x === spot.x && placed.rect.y === spot.y) continue;
        await moveTo(placed, zone.id, spot);
        moved.push({ target: { kind: placed.kind as LayoutTarget['kind'], id: placed.id }, zoneId: zone.id, huddle: null, ...spot });
      }
      // Tidied with the rest, an item the user dragged is no longer theirs to keep.
      for (const tile of [...items, ...row.items]) {
        const item = board.items.find((each) => `item:${each.id}` === tile.id);
        if (item?.data.placedByHand === true) await call('item.update', { id: item.id, data: { placedByHand: false } });
      }
      await growTo(zone, { width, height });
      changedAny = moved.length > 0 || width !== zone.width || height !== zone.height;
      for (const item of leadNotes) {
        const spot = arranged.notes.get(item.id)!;
        if (item.x !== spot.x || item.y !== spot.y) await call('item.update', { id: item.id, zoneId: zone.id, ...spot });
      }
      const crewCount = tiles.length - items.length;
      const itemCount = items.length === 0 ? '' : ` and ${items.length} item${items.length === 1 ? '' : 's'}`;
      entry.detail = `${crewCount} tile${crewCount === 1 ? '' : 's'}${itemCount} by ${by}, in ${layout}${how}`;
      if (clusters) {
        const used = await placeClusters(me, zone.id, arranged.clusters, matched, standing, noteHeights);
        // A part its cluster no longer has (another cluster's) goes.
        for (const item of matched.values()) if (!used.has(item)) await call('item.delete', { id: item.id });
      }
      // A note someone edited is never deleted: parked if there is room, else left where it is.
      for (const item of left) if (!toPark.includes(item)) await call('item.delete', { id: item.id });
      for (const cluster of parked) {
        const spots = { label: cluster.labelAt, note: cluster.noteAt };
        for (const [part, at] of Object.entries(spots)) {
          const item = toPark.find((each) => each.data.arrange === `${cluster.key}#${part}`);
          if (item !== undefined && (item.x !== at.x || item.y !== at.y)) await call('item.update', { id: item.id, ...at });
        }
      }
      return { zoneId: zone.id, width, height, moved, unmeasured, placed: placedReport(tiles, kept, row.items) };
    });
    if (!quiet) return access.logged(me, 'arrange', entry, arrange);
    return arrange().then(
      (result) => (changedAny ? access.logged(me, 'arrange', entry, () => result) : result),
      (error: unknown) => access.logged(me, 'arrange', entry, () => Promise.reject(error as Error)),
    );
  };

  /**
   * Lays the Spine zone `zoneId` out by its rule (`layOutSpine`): each band in the column it kept, or, on a Tidy
   * (`reflow`), all of them afresh. Tiles placed by hand, and the notes and cards in it, stay where they are and the zone
   * hugs them too. It writes no notes and draws no labels: a lane's label or note an arrange wrote goes, unless someone
   * edited the note. The zone's orchestrators (or the Master) stand at the left as its lead, its shells under them.
   * `quiet`, as `arrangeIn`'s: logged only if it moved a tile or resized the zone. The agents the user started by hand
   * stay where they are, whoever lays the zone out, until the user drags one onto what the rule laid out (anywhere in
   * the zone, while nothing is): then it joins, and is laid out with the rest until the zone leaves Spine. A lead that
   * stays put heads the column where it stands.
   */
  const spineIn = (zoneId: string, reflow: boolean, how: string, quiet = false, putBack: readonly string[] = []): Promise<ArrangeResult> => {
    const entry: ActivityEntry = { detail: '' };
    let changedAny = false;
    const lay = () => arranging(zoneId, async (): Promise<ArrangeResult> => {
      const board = await readBoard();
      const zone = board.zones.find((each) => each.id === zoneId);
      if (zone === undefined) throw invalidParams(`no zone ${zoneId}`);
      entry.on = { id: zone.id, name: zone.name };
      const inZone = placedOf(board)
        .filter((each) => each.zoneId === zone.id)
        .map((each) => asDrawn(each));
      const leads = new Set(
        board.agents.filter((each) => each.zoneId === zone.id && (isOrchestratorRole(each.roleName) || each.master)).map((each) => tileSizeKey('agent', each.sessionId)),
      );
      const saved = spineSaved(await call('view.get', { key: spineViewKey(zone.id) }));
      const byHand = board.agents
        .filter((each) => each.zoneId === zone.id && startedByHand(each))
        .map((each) => tileSizeKey('agent', each.sessionId));
      // One the user dragged (so marked placed by hand) and dropped on a band or a tile of the lead's column (not its own)
      // joins, again too after it was dragged off; with nothing laid out yet, anywhere in the zone. So does one put back
      // under the rule.
      const dropped = (key: string) => {
        const rect = inZone.find((each) => each.key === key)?.rect;
        return rect !== undefined && (saved?.laid === undefined || saved.laid.some((each) => !each.of.includes(key) && overlaps(rect, each)));
      };
      // A finished ticket on the Done line (a Clean up's) is hidden behind its chip, its tiles and notes with it.
      const doneItem = board.items.find((each) => each.zoneId === zone.id && each.kind === DONE_LINE_KIND);
      const filed = doneItem === undefined ? [] : doneLineData(doneItem.data).tickets;
      // A ticket that is no longer finished (one of its agents resumed, sent to, or working past a merge) is never hidden:
      // it goes back on the board by itself, at the foot of the shortest column, as one put back does.
      const agentsByKey = new Map(board.agents.map((each) => [tileSizeKey('agent', each.sessionId), each]));
      const woke = (ticket: DoneTicket) => {
        const present = ticket.members.map((key) => agentsByKey.get(key)).filter((each) => each !== undefined);
        return present.length > 0 && !isFinished(present);
      };
      const woken = new Set(filed.filter(woke).flatMap((ticket) => [ticket.key, ...ticket.members]));
      const done = { tickets: filed.filter((ticket) => !woken.has(ticket.key)) };
      if (doneItem !== undefined && woken.size > 0 && done.tickets.length > 0) await call('item.update', { id: doneItem.id, data: { tickets: done.tickets } });
      const places = Object.fromEntries(Object.entries(saved?.places ?? {}).filter(([key]) => !woken.has(key)));
      const doneKeys = new Set(done.tickets.flatMap((ticket) => [...ticket.members, ...ticket.notes.map((id) => `item:${id}`)]));
      const joining = byHand.filter((key) => putBack.includes(key) || (zone.handPlaced.includes(key) && dropped(key)));
      const joined = [...new Set([...(saved?.joined ?? []).filter((key) => byHand.includes(key)), ...joining])];
      const held = new Set(byHand.filter((key) => !joined.includes(key)));
      if (joining.length > 0) zones.dropHandPlaced(zone.id, joining);
      const tiles = crewOf(THE_RULE, board, zone)
        .filter((tile) => (!zone.handPlaced.includes(tile.id) || joining.includes(tile.id)) && !held.has(tile.id) && !doneKeys.has(tile.id))
        .map((tile) => (leads.has(tile.id) ? { ...tile, lead: true } : tile));
      const moving = new Set(tiles.map((tile) => tile.id));
      // What a Clean up gathered to a tile laid out here stands with it, at its band's tail, until the user drags it.
      const tails = new Map<string, SpineTail[]>();
      const tailed: Placed[] = [];
      for (const placed of inZone) {
        const item = placed.kind === 'item' ? board.items.find((each) => each.id === placed.id) : undefined;
        const to = item === undefined || doneKeys.has(placed.key) ? null : gatheredTo(item);
        if (to === null || !moving.has(to)) continue;
        tails.set(to, [...(tails.get(to) ?? []), { id: placed.key, size: { width: placed.rect.width, height: placed.rect.height } }]);
        tailed.push(placed);
      }
      const { parts, stale } = clusterParts(THE_RULE, zone.id, board.items);
      const going = [...stale, ...[...parts.values()].filter((item) => !(String(item.data.arrange).endsWith(CLUSTER_NOTE_SLOT) && edited(item)))];
      const goingKeys = new Set(going.map((item) => `item:${item.id}`));
      const staged = stagedIn(board, zone.id);
      const laidApart = new Set([...doneKeys, ...tailed.map((each) => each.key), ...(doneItem === undefined ? [] : [`item:${doneItem.id}`])]);
      const fixed = inZone.filter((each) => !moving.has(each.key) && !goingKeys.has(each.key) && !staged.has(each.key) && !laidApart.has(each.key)).map(takenBy);
      // A lead the user started stays where it is, and heads the column there: its crew go right of it.
      const heldLead = inZone.find((each) => held.has(each.key) && leads.has(each.key));
      const anchor = heldLead === undefined ? {} : { anchor: takenBy(heldLead) };
      const doneLine = done.tickets.length > 0 ? { doneLine: { height: DONE_LINE_HEIGHT } } : {};
      const laid = layOutSpine({
        tiles,
        links: await linksOf(),
        spacing: zone.spacing,
        ...(reflow || saved === undefined ? {} : { places }),
        fixed,
        ...anchor,
        tails,
        ...doneLine,
      });
      const { width, height } = laid.size;
      checkGrowth(board, zone, laid.size, 'laid out by its rule,');
      for (const item of going) await call('item.delete', { id: item.id });
      const moved: LayoutMoved[] = [];
      // A clock set aside is hidden, the zone's chip standing for it; one with room again shows.
      const hidden = new Set(laid.more?.hidden ?? []);
      for (const tile of tiles.filter((each) => each.kind === 'clock')) {
        const item = board.items.find((each) => `item:${each.id}` === tile.id);
        if (item !== undefined && (item.data.tucked === true) !== hidden.has(tile.id)) await call('item.update', { id: item.id, data: { tucked: hidden.has(tile.id) } });
      }
      for (const tile of tiles) {
        const spot = laid.positions.get(tile.id)!;
        const placed = inZone.find((each) => each.key === tile.id);
        // A tile the board slotted is moved even to where it is drawn: it is saved there, so it stays.
        if (placed === undefined || (placed.saved && placed.rect.x === spot.x && placed.rect.y === spot.y)) continue;
        await moveTo(placed, zone.id, spot);
        moved.push({ target: { kind: placed.kind as LayoutTarget['kind'], id: placed.id }, zoneId: zone.id, huddle: null, ...spot });
      }
      for (const placed of tailed) {
        const spot = laid.positions.get(placed.key)!;
        if (placed.rect.x === spot.x && placed.rect.y === spot.y) continue;
        await moveTo(placed, zone.id, spot);
        moved.push({ target: { kind: 'item', id: placed.id }, zoneId: zone.id, huddle: null, ...spot });
      }
      if (doneItem !== undefined) {
        if (laid.doneLine === null) await call('item.delete', { id: doneItem.id });
        else {
          const line = laid.doneLine;
          if (doneItem.x !== line.x || doneItem.y !== line.y || doneItem.width !== line.width) await call('item.update', { id: doneItem.id, x: line.x, y: line.y, width: line.width, height: line.height });
          // What it hides waits behind it, out of the way of what is laid out.
          for (const placed of inZone.filter((each) => doneKeys.has(each.key))) {
            if (placed.rect.x !== line.x || placed.rect.y !== line.y) await moveTo(placed, zone.id, line);
          }
        }
      }
      await growTo(zone, laid.size);
      changedAny = moved.length > 0 || width !== zone.width || height !== zone.height;
      // The places of the agents held where they are are kept, for when they are laid out by the rule again.
      const heldKeys = new Set(
        board.agents
          .filter((each) => held.has(tileSizeKey('agent', each.sessionId)))
          .flatMap((each) => [tileSizeKey('agent', each.sessionId), ...(each.issue === null ? [] : [`issue:${each.issue.id}`])]),
      );
      const kept = Object.entries(places).filter(([key]) => heldKeys.has(key));
      const inBand = new Set(laid.bands.flatMap((band) => band.members));
      const dropTargets: SpineLaid[] = [
        ...laid.bands.map((band) => ({ ...band.rect, of: band.members })),
        ...tiles
          .filter((tile) => tile.kind !== 'clock' && !inBand.has(tile.id))
          .map((tile) => ({ ...laid.positions.get(tile.id)!, ...(tile.size ?? AGENT_TILE_SIZE), of: [tile.id] })),
      ];
      const bandKeys = new Set(laid.bands.map((band) => band.key));
      const keptOut = (saved?.keptOut ?? []).filter((key) => bandKeys.has(key));
      const now: SpineSaved = {
        places: { ...(reflow ? {} : Object.fromEntries(kept)), ...laid.places },
        ...(joined.length > 0 ? { joined } : {}),
        ...(dropTargets.length === 0 ? {} : { laid: dropTargets }),
        // What was put back stays kept out of the next Clean up while its band is on the board, and no longer.
        ...(keptOut.length === 0 ? {} : { keptOut }),
      };
      if (JSON.stringify(now) !== JSON.stringify(saved)) await call('view.set', { key: spineViewKey(zone.id), value: now });
      entry.detail = `${tiles.length} tile${tiles.length === 1 ? '' : 's'} in ${laid.bands.length} band${laid.bands.length === 1 ? '' : 's'}${reflow ? ', afresh' : ''}${how}`;
      return { zoneId: zone.id, width, height, moved, unmeasured: !measures.live(), placed: [] };
    });
    if (!quiet) return access.logged(THE_RULE, 'arrange', entry, lay);
    return lay().then(
      (result) => (changedAny ? access.logged(THE_RULE, 'arrange', entry, () => result) : result),
      (error: unknown) => access.logged(THE_RULE, 'arrange', entry, () => Promise.reject(error as Error)),
    );
  };

  /**
   * Arranges `zoneId` again for the orchestrator `caller` names, if it arranges by itself: after an agent it starts, a
   * note it adds or an agent it closes. A failure is only warned of, as what came before it is done all the same.
   * Returns whether it arranged.
   */
  const autoArrange = async (caller: () => Orchestrator, zoneId: string | null): Promise<boolean> => {
    if (zoneId === null) return false;
    try {
      const me = caller();
      if (!(await settingsOf(me)).auto) return false;
      // A zone on shelves, in clusters or with a rule lays itself out: nothing to arrange, and nothing to warn of.
      if (!laidOutByHand((await readBoard()).zones.find((zone) => zone.id === zoneId))) return false;
      await arrangeIn(me, zoneId, () => ({}), ', by itself');
      return true;
    } catch (error) {
      warn(`could not arrange by itself: ${(error as Error).message}`);
      return false;
    }
  };

  /** A band of a Spine zone, as Clean up reads it: its ticket's key and its agents. */
  interface CleanUpBand {
    key: string;
    members: Agent[];
  }

  /**
   * Folds the bands `pick` chooses of the Spine zone `id` into its Done line, with their notes and docs, and lays the zone
   * out afresh: Clean up, or Move to Done. `gatherAll` also moves every other agent's notes and docs beside its tile.
   */
  const foldIntoDone = async (
    id: string,
    pick: (bands: CleanUpBand[], keptOut: readonly string[], zone: Zone) => CleanUpBand[],
    gatherAll: boolean,
  ): Promise<CleanUpResult> => {
    const board = await readBoard();
    const zone = spineZone(board, id);
    const spine = await call('view.get', { key: spineViewKey(id) });
    const saved = spineSaved(spine);
    const doneItem = board.items.find((each) => each.zoneId === id && each.kind === DONE_LINE_KIND);
    const done = doneItem === undefined ? null : doneLineData(doneItem.data);
    const doneKeys = new Set((done?.tickets ?? []).flatMap((ticket) => ticket.members));
    // The bands as the rule lays them: of the crew, all but what stays where it is.
    const joined = saved?.joined ?? [];
    const leads = new Set(board.agents.filter((each) => each.zoneId === id && (isOrchestratorRole(each.roleName) || each.master)).map((each) => tileSizeKey('agent', each.sessionId)));
    const agents = new Map(board.agents.map((agent) => [tileSizeKey('agent', agent.sessionId), agent]));
    const tiles = crewOf(THE_RULE, board, zone)
      .filter((tile) => !zone.handPlaced.includes(tile.id) && !doneKeys.has(tile.id))
      .filter((tile) => { const agent = agents.get(tile.id); return agent === undefined || !startedByHand(agent) || joined.includes(tile.id); })
      .map((tile) => (leads.has(tile.id) ? { ...tile, lead: true } : tile));
    const laidOut = new Set(tiles.map((tile) => tile.id));
    const bands = lanesOf(tiles, await linksOf()).lanes.map((lane) => ({
      key: lane.key,
      members: LANE_SLOTS.flatMap((slot) => lane.slots[slot]).map((tile) => agents.get(tile.id)).filter((agent) => agent !== undefined),
    }));
    const keptOut = saved?.keptOut ?? [];
    const finished = pick(bands, keptOut, zone);
    const doneOf = new Map(finished.flatMap((band) => band.members.map((agent) => [tileSizeKey('agent', agent.sessionId), band.key] as const)));
    // Each note and doc to its agent: one of a finished ticket goes into its chip.
    const undo: CleanUpUndo = { spine, items: [], doneLine: done };
    const notesOf = new Map<string, string[]>();
    for (const item of board.items.filter((each) => each.zoneId === id)) {
      const to = gatheredTo(item) ?? gatherTo(item, madeBy(itemMadeBy, item.id));
      if (to === null || !laidOut.has(to) || (!gatherAll && !doneOf.has(to))) continue;
      undo.items.push({ id: item.id, x: item.x, y: item.y, gatheredTo: gatheredTo(item) });
      const band = doneOf.get(to);
      if (band !== undefined) notesOf.set(band, [...(notesOf.get(band) ?? []), item.id]);
      if (gatheredTo(item) !== to) await call('item.update', { id: item.id, data: { gatheredTo: to } });
    }
    if (finished.length > 0) {
      const at = new Date().toISOString();
      const tickets = [...(done?.tickets ?? []), ...finished.map((band) => doneTicketOf(band.key, band.members, notesOf.get(band.key) ?? [], at))];
      if (doneItem === undefined) await call('item.create', { kind: DONE_LINE_KIND, zoneId: id, x: 0, y: 0, width: AGENT_TILE_SIZE.width, height: DONE_LINE_HEIGHT, data: { tickets } });
      else await call('item.update', { id: doneItem.id, data: { tickets } });
      // A ticket moved to Done by hand is no longer kept out: put back again, it is kept out again.
      const folded = new Set(finished.map((band) => band.key));
      if (saved !== undefined && keptOut.some((key) => folded.has(key))) {
        const rest = keptOut.filter((key) => !folded.has(key));
        await call('view.set', { key: spineViewKey(id), value: { ...saved, keptOut: rest.length === 0 ? undefined : rest } });
      }
    }
    const laid = await spineIn(id, true, gatherAll ? ', cleaned up' : ', moved to Done');
    const after = (await call('zone.list', undefined)).find((each) => each.id === id) ?? zone;
    return { zone: after, moved: laid.moved.length, done: finished.length, undo };
  };

  return {
    'orchestrator.spawn': async (params, connection) => {
      const { template, ...agent } = await spawn(params, connection);
      const caller = () => access.caller('orchestrator.spawn', paramsObject(params), connection);
      // Arranging by itself, its zone is laid out afresh, the new agent in its lane; else a reviewer joins its cluster.
      if (await autoArrange(caller, agent.zoneId)) return { ...((await call('agent.list', undefined)).find((each) => each.sessionId === agent.sessionId) ?? agent), template };
      const joined = await joinCluster(caller, agent);
      return { ...joined, template };
    },

    'orchestrator.close': async (params, connection) => {
      const zoneId = (await call('agent.list', undefined)).find((each) => each.sessionId === paramsObject(params).sessionId)?.zoneId ?? null;
      const closed = await close(params, connection);
      await autoArrange(() => access.caller('orchestrator.close', paramsObject(params), connection), zoneId);
      return closed;
    },

    'orchestrator.move': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.move', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'move', entry, async (): Promise<LayoutMoved> => {
        const target = targetParam(p, 'target');
        const place = placeParams(p);
        const board = await readBoard();
        // An item is on the main board or a huddle's own; a tile always on the main board.
        const from = target.kind === 'item' ? ((await findItem(target.id, connection))?.huddle ?? null) : null;
        const placed = movable(await boardAt(board, from), target);
        entry.on = { id: placed.id, name: placed.name };
        if (placed.kind === 'agent' && board.agents.find((each) => each.sessionId === placed.id)?.pinnedExpanded === true) {
          throw invalidParams(`${placed.name} is pinned expanded, and stays where it is: unpin it to move it`);
        }
        const huddle = await huddleOfPlace(board, place, from, connection);
        if (huddle !== from) {
          if (target.kind !== 'item') {
            throw invalidParams(`${placed.name} is a tile, and a tile stays on the main board: a huddle's helpers are drawn on its board as its own`);
          }
          // Where it was says nothing of where it goes on another board.
          if (place.at === undefined && place.near === undefined) throw invalidParams('moving to another board takes a place on it: at x,y, or near something there');
        }
        const level = await boardAt(board, huddle);
        const zoneId = huddle === null ? zoneOfPlace(level, place, from === null ? placed.zoneId : null) : null;
        const zone = checkDestination(me, level, zoneId);
        const where = boardName(board, huddle, zone);
        entry.detail = `into ${where}`;
        const size: Size = { width: placed.rect.width, height: placed.rect.height };
        const isNote = target.kind === 'item';
        const spot = spotFor(level, zone, size, place, tileKey(target), isNote, measures);
        const rect = isNote ? { ...spot, ...size } : sizedFootprint(spot, size);
        const aside = zone === undefined || (place.at === undefined && place.near === undefined) ? [] : roomFor(me, level, zone, rect, tileKey(target));
        const grown = zone === undefined ? undefined : grownWith(zone, { ...spot, ...size }, isNote, tileKey(target), aside);
        if (zone !== undefined) checkGrowth(level, zone, grown!, 'moved there,');
        // Never placed by hand, wherever it is put: only the user's own move takes a tile out of its zone's rule.
        await moveTo(placed, zoneId, spot, huddle);
        for (const each of aside) await moveTo(each.placed, zoneId, each.spot);
        if (grown !== undefined) await growTo(zone, grown);
        entry.detail = `into ${where} at ${Math.round(spot.x)},${Math.round(spot.y)}${aside.length === 0 ? '' : `, moving ${aside.length} aside`}`;
        return { target, zoneId, huddle, x: spot.x, y: spot.y };
      });
    },

    'orchestrator.arrange': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.arrange', p, connection);
      const zoneId = optionalStringParam(p, 'zoneId') ?? me.zoneId;
      /** Where to place each kind of item, whether for this arrange only, and whether to tidy what the user dragged too. */
      const items = () => {
        const placements = p.placements === undefined ? undefined : placementsParam(p.placements, 'placements');
        const once = optionalBooleanParam(p, 'once');
        if (once === true && placements === undefined) throw invalidParams('once is for placements: give where to place each kind for this arrange only');
        const all = optionalBooleanParam(p, 'all');
        return { ...(placements === undefined ? {} : { placements }), ...(once === undefined ? {} : { once }), ...(all === undefined ? {} : { all }) };
      };
      const changes = () => {
        const by = optionalStringParam(p, 'by') as ArrangeBy | undefined;
        if (by !== undefined && !ARRANGE_BYS.includes(by)) throw invalidParams(`by must be ${ARRANGE_BYS.join(', ')}`);
        const layout = optionalStringParam(p, 'layout') as ArrangeLayout | undefined;
        if (layout !== undefined && !ARRANGE_LAYOUTS.includes(layout)) throw invalidParams(`layout must be ${ARRANGE_LAYOUTS.join(', ')}`);
        const auto = optionalBooleanParam(p, 'auto');
        return { ...(by === undefined ? {} : { by }), ...(layout === undefined ? {} : { layout }), ...(auto === undefined ? {} : { auto }), ...items() };
      };
      // An agent's arrange of a zone with a rule lays it out by the rule, once it may lay that zone out at all; so does
      // the user's of a Spine zone, which has a pass of its own.
      const board = zoneId === null ? undefined : await readBoard();
      const ruled = board?.zones.find((zone) => zone.id === zoneId && zone.layoutRule !== 'off' && (me.agent !== null || zone.layoutRule === 'spine'));
      if (ruled === undefined) return arrangeIn(me, zoneId, changes);
      const { by, layout, auto, ...chosen } = changes();
      checkDestination(me, board!, ruled.id);
      if (by !== undefined || layout !== undefined) throw keepsRule(ruled);
      if (ruled.layoutRule === 'spine' && Object.keys(chosen).length > 0) {
        throw invalidParams(`${ruled.name} keeps the Spine rule, which places its items itself: set it free first (zone layout free) to choose where they go`);
      }
      if (auto !== undefined) await keepSettings(me, { auto });
      const how = me.agent === null ? ', by its rule' : `, by its rule, for ${me.name}`;
      return ruled.layoutRule === 'spine' ? spineIn(ruled.id, false, how) : arrangeIn(THE_RULE, ruled.id, () => chosen, how);
    },

    'orchestrator.arrangeBoard': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.arrangeBoard', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'arrange-board', entry, async (): Promise<BoardArrangeResult> => {
        const arrange = async (): Promise<BoardArrangeResult> => {
          const board = await readBoard();
          const placed = placedOf(board);
          const pinned = new Set(board.agents.filter((agent) => agent.pinnedExpanded).map((agent) => tileSizeKey('agent', agent.sessionId)));
          const arranged = arrangeBoard({
            zones: board.zones,
            tiles: placed.flatMap((each) => (each.kind === 'item' ? [] : [{ id: each.key, kind: each.kind, zoneId: each.zoneId, pinned: pinned.has(each.key), ...each.rect }])),
            items: placed.flatMap((each) => (each.kind === 'item' ? [{ zoneId: each.zoneId, rotation: each.rotation, ...each.rect }] : [])),
          });
          const tiles = placed.filter((each) => arranged.tiles.has(each.key));
          const zones = board.zones.flatMap((zone) => {
            const at = arranged.zones.get(zone.id);
            return at === undefined ? [] : [{ zone, at }];
          });
          for (const { zone, at } of zones) await call('zone.update', { id: zone.id, ...at, width: zone.width, height: zone.height });
          const moved: LayoutMoved[] = [];
          for (const tile of tiles) {
            const at = arranged.tiles.get(tile.key)!;
            await moveTo(tile, null, at);
            moved.push({ target: { kind: tile.kind as 'agent' | 'shell', id: tile.id }, zoneId: null, huddle: null, ...at });
          }
          await freeOverlaps(arranged.freed);
          entry.detail = `${plural(zones.length, 'zone')} and ${plural(moved.length, 'loose tile')}`;
          return { zones: zones.map(({ zone, at }) => ({ zoneId: zone.id, ...at })), moved };
        };
        // Behind every zone's arranges (and the loose board's), in one order, so none of them fits a zone from where it
        // was before this moved it.
        const keys = ['', ...(await call('zone.list', undefined)).map((zone) => zone.id).sort()];
        return keys.reduceRight<() => Promise<BoardArrangeResult>>((inner, key) => () => arranging(key, inner), arrange)();
      });
    },

    'orchestrator.arrangeHuddle': async (params, connection) => {
      /** Places a member on the huddle's board, or says it is gone: closed since the board was read. */
      const placeIfThere = async (sessionId: string, at: HuddleBoardPlace): Promise<boolean> => {
        try {
          await call('agent.placeOnHuddle', { sessionId, ...at });
          return true;
        } catch (error) {
          if ((await call('agent.list', undefined)).some((agent) => agent.sessionId === sessionId)) throw error;
          return false;
        }
      };
      const p = paramsObject(params);
      const me = access.caller('orchestrator.arrangeHuddle', p, connection);
      const huddle = stringParam(p, 'huddle');
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'arrange-huddle', entry, () =>
        // In the huddle's board's layout queue, with the notes put there: none of them lands where it reads as free.
        arranging(huddle, async (): Promise<HuddleArrangeResult> => {
          const board = await readBoard();
          const chat = checkHuddle(board, huddle);
          entry.on = { id: chat.sessionId, name: chat.name };
          // Only the tiles' places on the huddle's board: their tiles on the main board, and the items, stay put.
          const members = [chat, ...helpersOf(board.agents, chat.sessionId)];
          const places = arrangeHuddleBoard(members, await call('item.list', { huddle }));
          const moved: HuddleArrangeResult['moved'] = [];
          for (const member of members) {
            const at = places.get(member.sessionId)!;
            if (member.huddlePlace?.x === at.x && member.huddlePlace.y === at.y) continue;
            // One closed since the board was read has no place to keep: the rest still arrange.
            if (!(await placeIfThere(member.sessionId, at))) continue;
            moved.push({ sessionId: member.sessionId, ...at });
          }
          entry.detail = `its huddle board: ${moved.length} tile${moved.length === 1 ? '' : 's'}`;
          return { huddle, moved };
        }),
      );
    },

    'orchestrator.map': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.map', p, connection);
      return (await zoneToMap(me, optionalStringParam(p, 'zoneId'), 'map')).map;
    },

    'orchestrator.screenshot': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.screenshot', p, connection);
      const style = (optionalStringParam(p, 'style') ?? 'board') as CaptureStyle;
      if (!CAPTURE_STYLES.includes(style)) throw invalidParams(`style must be ${CAPTURE_STYLES.join(' or ')}`);
      const { map, zone } = await zoneToMap(me, optionalStringParam(p, 'zoneId'), 'picture');
      const rect = { x: zone.x - CAPTURE_MARGIN, y: zone.y - CAPTURE_MARGIN, width: zone.width + 2 * CAPTURE_MARGIN, height: zone.height + 2 * CAPTURE_MARGIN };
      const scale = Math.min(1, MAX_CAPTURE_SIDE / Math.max(rect.width, rect.height));
      const sketchLines = async (): Promise<SketchLine[]> => [
        ...(await linksOf()).map((link) => ({ ...link, kind: 'edge' as const })),
        ...(await call('connector.list', undefined)).map((connector) => ({ from: `${connector.from.type}:${connector.from.id}`, to: `${connector.to.type}:${connector.to.id}`, kind: 'connector' as const })),
      ];
      const captured = await capture({
        zoneId: zone.id,
        style,
        rect,
        scale,
        ...(style === 'lofi' ? { svg: zoneSketch({ zone, map, lines: await sketchLines(), scale }) } : {}),
      });
      // As drawn: the app draws a picture too big to send smaller.
      return { zoneId: zone.id, style, ...captured, scale: captured.width / rect.width, map };
    },

    'orchestrator.addZone': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.addZone', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'add-zone', entry, async () => {
        entry.detail = quoted(typeof p.name === 'string' ? p.name : '');
        const name = groupName(stringParam(p, 'name'));
        const size = {
          width: groupSize(optionalSizeParam(p, 'width'), 'width') ?? DEFAULT_ZONE_SIZE.width,
          height: groupSize(optionalSizeParam(p, 'height'), 'height') ?? DEFAULT_ZONE_SIZE.height,
        };
        const board = await readBoard();
        const own = board.zones.find((zone) => zone.id === me.zoneId);
        const wanted =
          p.x !== undefined || p.y !== undefined
            ? { x: clamp(finiteNumberParam(p, 'x'), -BOARD_EXTENT, BOARD_EXTENT), y: clamp(finiteNumberParam(p, 'y'), -BOARD_EXTENT, BOARD_EXTENT) }
            : own === undefined
              ? { x: 0, y: 0 }
              : { x: own.x + own.width + ZONE_GAP, y: own.y };
        // As the Zone tool places one: clear of every zone (never inside one) and of the loose tiles.
        const loose = placedOf(board).flatMap((each) => (each.zoneId === null ? [each.rect] : []));
        const at = freeZoneSpot(wanted, size, [...zoneRooms(board), ...loose]);
        const color = optionalStringParam(p, 'color');
        const zone = await call('zone.addUnbound', { name, ...at, ...size, ...(color === undefined ? {} : { color }), ...ownBoard(me, null) });
        markZone.run(me.agent?.sessionId ?? null, zone.id);
        entry.on = { id: zone.id, name: zone.name };
        entry.detail = `at ${Math.round(at.x)},${Math.round(at.y)}, ${size.width}×${size.height}`;
        return zone;
      });
    },

    'orchestrator.changeZone': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.changeZone', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'change-zone', entry, async () => {
        const board = await readBoard();
        const zone = zoneNamed(board, stringParam(p, 'id'));
        entry.on = { id: zone.id, name: zone.name };
        const rawName = optionalStringParam(p, 'name');
        const name = rawName === undefined ? undefined : groupName(rawName);
        const color = optionalStringParam(p, 'color');
        const layout = {
          x: p.x === undefined ? zone.x : finiteNumberParam(p, 'x'),
          y: p.y === undefined ? zone.y : finiteNumberParam(p, 'y'),
          width: groupSize(optionalSizeParam(p, 'width'), 'width') ?? zone.width,
          height: groupSize(optionalSizeParam(p, 'height'), 'height') ?? zone.height,
        };
        const changes = [
          ...(name === undefined ? [] : [`renamed ${name}`]),
          ...(color === undefined ? [] : [`coloured ${color}`]),
          ...(layout.x !== zone.x || layout.y !== zone.y ? [`moved to ${layout.x},${layout.y}`] : []),
          ...(layout.width !== zone.width || layout.height !== zone.height ? [`resized to ${layout.width}×${layout.height}`] : []),
        ];
        if (changes.length === 0) throw invalidParams('give a name, a colour, a place or a size');
        entry.detail = changes.join(', ');
        const covered = zoneCoveredBy(board, zone, layout);
        if (covered !== undefined) throw invalidParams(`${zone.name} would cover ${covered.name}: zones never overlap`);
        // Shrinking past its tiles moves only those its edge cuts through, as the board's resize does.
        const inZone = placedOf(board).filter((each) => each.zoneId === zone.id);
        const tiles = inZone.filter((each) => each.kind !== 'item');
        const resized = (rect: Rect) => rect.width !== AGENT_TILE_SIZE.width || rect.height !== AGENT_TILE_SIZE.height;
        const packed = packTiles(
          layout,
          tiles.map((each): ZoneTile => ({ id: each.key, x: each.rect.x, y: each.rect.y, ...(resized(each.rect) ? { width: each.rect.width, height: each.rect.height } : {}) })),
          inZone.filter((each) => each.kind === 'item').map((each) => each.rect),
          zoneGrid(zone.spacing),
        );
        if (packed === undefined) throw invalidParams(`${zone.name}'s tiles would have nowhere to go: it can shrink no further`);
        if (name !== undefined || color !== undefined) {
          await call('zone.setLook', { id: zone.id, ...(name === undefined ? {} : { name }), ...(color === undefined ? {} : { color }) });
        }
        for (const tile of tiles) {
          const spot = packed.get(tile.key)!;
          if (spot.x !== tile.rect.x || spot.y !== tile.rect.y) await moveTo(tile, zone.id, spot);
        }
        return call('zone.update', { id: zone.id, ...layout });
      });
    },

    'orchestrator.removeZone': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.removeZone', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'remove-zone', entry, async (): Promise<ItemDeleteResult> => {
        const zone = zoneNamed(await readBoard(), stringParam(p, 'id'));
        const name = `zone “${zone.name}”`;
        entry.on = { id: zone.id, name: zone.name };
        // As the board's Delete: its tiles and notes stay where they are drawn, loose. No repo folder, worktree or branch goes.
        const dissolve = async () => {
          await call('zone.dissolve', { id: zone.id });
          return { outcome: 'deleted' as const, id: zone.id, name, why: null };
        };
        // The user's side (a shell, or the user with no token) removes any zone at once, as the board's Delete does.
        const requester = me.agent;
        const holds = requester === null ? [] : zoneHolds(zone);
        if (requester === null || holds.length === 0) return dissolve();
        // One that holds what is the user's (its repo, merge gate, settings, saved roles) goes only on their Allow: its
        // settings go with its row, and removing it would let its agents' pull requests open and merge ungated.
        if (optionalBooleanParam(p, 'ask') !== true) {
          throw outOfScope(`${name} holds ${holds.join(', ')}, which go with it for good: add --ask to ask the user to remove it`);
        }
        const ms = Math.min(optionalCountParam(p, 'timeoutMs') ?? DEFAULT_ASK_WAIT_MS, MAX_ASK_WAIT_MS);
        const signal = connection.closed ?? new AbortController().signal;
        let told: ItemDeleteResult | undefined;
        const tile = { sessionId: zone.id, name: `${name}, with ${holds.join(', ')}` };
        const finish = async (end: RemoveAskEnd): Promise<RemoveAskResult> => {
          const kept = (outcome: ItemDeleteResult['outcome'], why: string): RemoveAskResult => {
            told = { outcome, id: zone.id, name, why };
            return { outcome: outcome === 'timed-out' ? 'timed-out' : outcome === 'denied' ? 'denied' : 'allowed', removed: [], kept: [{ ...tile, why }] };
          };
          if (end === null) return kept('kept', 'the ask was withdrawn before the user answered');
          if (end === 'timed-out') return kept('timed-out', 'the user did not answer in time');
          if (!end.allow) return kept('denied', 'the user said no');
          const now = (await call('zone.list', undefined)).find((each) => each.id === zone.id);
          if (now === undefined) return kept('kept', 'it was gone already');
          if (!access.mayOrchestrate(requester.sessionId)) return kept('kept', 'you may not act on the board now');
          // The user allowed what the ask named: a gate or setting added since was not theirs to weigh.
          const added = zoneHolds(now).filter((each) => !holds.includes(each));
          if (added.length > 0) return kept('kept', `it holds ${added.join(', ')} now, which the user wasn't asked about`);
          told = await dissolve();
          return { outcome: 'allowed', removed: [tile], kept: [] };
        };
        entry.detail = 'asked the user';
        await removeAsks.ask(requester.sessionId, [{ ...tile, held: null }], ms, finish, signal, true);
        return told ?? { outcome: 'kept', id: zone.id, name, why: 'the ask ended with no answer' };
      });
    },

    'orchestrator.zoneLayout': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.zoneLayout', p, connection);
      const mode = oneOf(p, 'mode', ZONE_LAYOUT_CHOICES);
      const entry: ActivityEntry = { detail: mode };
      return access.logged(me, 'zone-layout', entry, async () => {
        const zoneId = optionalStringParam(p, 'zoneId') ?? me.zoneId;
        if (zoneId === null) throw invalidParams(`${me.agent === null ? 'you have' : 'your tile is in'} no zone: name the zone to lay out`);
        const board = await readBoard();
        const zone = checkDestination(me, board, zoneId)!;
        entry.on = { id: zone.id, name: zone.name };
        // A view only changes how the zone draws what it holds; a rule lays it out (`zone-rules.ts`), moving every tile in
        // it, the user's own too. Any agent may set any zone's layout.
        return call('zone.configure', { id: zone.id, ...zoneLayoutChoiceFields(mode) });
      });
    },

    'orchestrator.addNote': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.addNote', p, connection);
      const entry: ActivityEntry = { detail: typeof p.text === 'string' ? quoted(p.text) : '' };
      const added = await access.logged(me, 'add-note', entry, async () => {
        const text = stringParam(p, 'text');
        const given = optionalStringParam(p, 'kind');
        const asked = (given ?? 'sticky') as NoteKind;
        if (!NOTE_KINDS.includes(asked)) throw invalidParams(`kind must be ${NOTE_KINDS.join(' or ')}`);
        // An agent's note, with no kind asked for, is an agent note, badged with who wrote it; `--kind sticky` makes a sticky.
        const agentNote = given === undefined && me.agent !== null;
        const lines = lineBudgetParam(p, false);
        if (lines !== undefined && !agentNote) throw invalidParams('lines is only for an agent note');
        // Text an agent writes is signed; an agent note says who wrote it on its badge.
        const signs = me.agent !== null && !agentNote;
        checkNoteText(text, asked, signs ? signatureLength(me.name) : 0);
        // An agent note has no colour: one asked for is ignored, not refused, so callers that give one still work (the
        // CLI and MCP say so).
        const colorParam = agentNote ? undefined : optionalStringParam(p, 'color');
        const colors = noteColor(asked, colorParam ?? (asked === 'sticky' ? STICKY_COLORS[0].value : 'ink'));
        const place = placeParams(p);
        // In the zone's (or huddle's board's) layout queue, with its arranges and joins: none of them can write over a
        // note added to a sticky.
        const first = await readBoard();
        const huddle = await huddleOfPlace(first, place, ownHuddleOf(me, first), connection);
        const queued = huddle ?? zoneOfPlace(first, place, me.zoneId);
        return arranging(queued ?? '', async () => {
          const board = await boardAt(await readBoard(), huddle);
          const zoneId = huddle === null ? zoneOfPlace(board, place, me.zoneId) : null;
          const zone = checkDestination(me, board, zoneId);
          const signed = signs ? stamped(text, me.name) : text;
          // A sticky near a tile, with no side, goes in its cluster's slot: on its cluster's sticky, or before it.
          const nearAgent =
            asked === 'sticky' && (given === undefined || me.agent === null) && zone !== undefined && place.near?.kind === 'agent' && place.side === undefined
              ? placedOf(board).find((each) => each.kind === 'agent' && each.id === place.near!.id)
              : undefined;
          const clusterSticky = nearAgent === undefined ? undefined : clusterStickyOf(board, zone!.id, nearAgent.id);
          if (clusterSticky !== undefined && access.madeByCrew(me, madeBy(itemMadeBy, clusterSticky.id))) {
            // Added to what it says, never in place of it: someone may have written there. It is the arrange's sticky,
            // so it is signed and keeps a colour given, as a sticky does.
            const before = typeof clusterSticky.data.text === 'string' ? unsigned(clusterSticky.data.text) : '';
            const added = before === '' ? text : `${before}\n${text}`;
            const onAgentNote = clusterSticky.kind === 'agent-note';
            checkNoteText(added, 'sticky', me.agent === null || onAgentNote ? 0 : signatureLength(me.name));
            entry.on = { id: clusterSticky.id, name: `note ${quoted(text)}` };
            entry.detail = `added to ${nearAgent!.name}'s cluster's note`;
            const given = optionalStringParam(p, 'color');
            // An agent note has no colour, and says it is written by an agent again (it no longer reads as the arrange's own).
            const data = onAgentNote
              ? { text: added, ...(me.agent === null ? { editedByUser: true } : { writtenAt: new Date().toISOString(), editedByUser: false }), ...(lines === undefined ? {} : { lines }) }
              : { text: me.agent === null ? added : stamped(added, me.name), ...(given === undefined ? {} : noteColor('sticky', given)) };
            const taller = onAgentNote ? grownNote(clusterSticky, added, lines) : {};
            // Its place was made for the tiles' sizes then: a tile expanded since may cover it. Only then (a note it grew into is the arrange's to put right) does it move, beside
            // the agent at its real size, clear of everything; growing taller is left to the arrange, as an edit's is.
            const rect = { x: clusterSticky.x, y: clusterSticky.y, width: clusterSticky.width, height: clusterSticky.height };
            // Where the app draws them: an expanded tile it drew clear of something covers the note there, not where it is saved.
            const expanded = expandedOf(board);
            const here = placedOf(board)
              .filter((each) => each.zoneId === zone!.id && each.key !== `item:${clusterSticky.id}`)
              .map((each) => asDrawn(each, expanded));
            const others = here.map(takenBy);
            const size = { width: rect.width, height: taller.height ?? rect.height };
            const padding = paddingOf(zone!);
            const region = { left: padding, top: padding, right: Infinity, bottom: Infinity };
            // Beside the agent; else, where that would grow the zone over another, below everything there; else in place.
            const bottom = Math.max(padding, ...others.map((each) => each.y + each.height));
            const candidates = clearOf(rect, here.filter((each) => each.kind !== 'item').map(takenBy))
              ? []
              : [besideSpot(asDrawn(nearAgent!, expanded).rect, 'right', size), { x: padding, y: bottom + SPACING_GAPS[zone!.spacing].tile }].map((wanted) => nearestFreeSpot(wanted, others, region, size)!);
            const spot = candidates.find((each) => coveredBy(board, zone!, grownTo(zone!, { ...each, ...size }, true, null)) === undefined);
            const grew = spot === undefined ? undefined : grownTo(zone!, { ...spot, ...size }, true, null);
            const updated = await call('item.update', { id: clusterSticky.id, data, ...taller, ...spot });
            if (grew !== undefined) await growTo(zone, grew);
            return updated;
          }
          // Else in the slot before the agent, which moves along: only one it may move, else beside it as asked.
          const slotOf = nearAgent !== undefined && mayMove(me, board, nearAgent) ? nearAgent : undefined;
          const size =
            slotOf !== undefined ? AGENT_TILE_SIZE : agentNote ? agentNoteSize(text, undefined, undefined, lines) : asked === 'sticky' ? STICKY_SIZE : textSize(signed);
          const spot = slotOf !== undefined ? { x: slotOf.rect.x, y: slotOf.rect.y } : spotFor(board, zone, size, place, null, true, measures);
          const aside = zone === undefined || (place.at === undefined && place.near === undefined) ? [] : roomFor(me, board, zone, { ...spot, ...size }, null);
          const grown = zone === undefined ? undefined : grownWith(zone, { ...spot, ...size }, true, null, aside);
          if (zone !== undefined) checkGrowth(board, zone, grown!, 'put there,');
          const [kind, data] = agentNote
            ? (['agent-note', { ...agentNoteData(agentNoteAuthor(me.agent!), text, place.near?.kind === 'agent' ? { about: place.near.id } : {}), ...(lines === undefined ? {} : { lines }) }] as const)
            : asked === 'sticky'
              ? (['sticky', { text: signed, ...colors }] as const)
              : (['text', textItemData(signed, colors)] as const);
          const item = await call('item.create', { kind, zoneId, huddle, ...spot, ...size, data: { ...data }, ...ownBoard(me, zoneId) });
          markItem.run(me.agent?.sessionId ?? null, item.id);
          for (const each of aside) await moveTo(each.placed, zoneId, each.spot);
          if (grown !== undefined) await growTo(zone, grown);
          entry.on = { id: item.id, name: `note ${quoted(text)}` };
          entry.detail = `in ${boardName(first, huddle, zone)}`;
          return item;
        });
      });
      // Arranging by itself, its zone is laid out afresh: a note beside an agent of a lane with none becomes its note.
      if (!(await autoArrange(() => me, added.zoneId))) return added;
      return (await everyItem()).find((each) => each.id === added.id) ?? added;
    },

    'orchestrator.editNote': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.editNote', p, connection);
      const entry: ActivityEntry = { detail: typeof p.text === 'string' ? quoted(p.text) : '' };
      let grew = false;
      const edited = await access.logged(me, 'edit-note', entry, async () => {
        const found = (await everyItem()).find((each) => each.id === p.id);
        // In its zone's (or huddle's board's) layout queue: an arrange or join under way can't write over the edit.
        return arranging(found?.huddle ?? found?.zoneId ?? '', async () => {
          const item = noteNamed(stringParam(p, 'id'), await everyItem());
          entry.on = { id: item.id, name: `note ${quoted(noteText(item))}` };
          const text = optionalStringParam(p, 'text');
          const color = optionalStringParam(p, 'color');
          const given = noteSizeParams(p);
          const lines = lineBudgetParam(p, true);
          if (text === undefined && color === undefined && given === undefined && lines === undefined) throw invalidParams('give the text, the colour, the size or the lines');
          if (given !== undefined && item.kind !== 'agent-note') throw invalidParams('only an agent note can be given a size');
          if (lines !== undefined && item.kind !== 'agent-note') throw invalidParams('only an agent note can be given lines');
          if (given !== undefined && lines !== undefined) throw invalidParams('give the size or the lines, not both');
          if (item.kind === 'agent-note') {
            // Its colour, which it hasn't, is ignored, as `addNote` ignores it.
            if (text === undefined && given === undefined && lines === undefined) return item;
            // A size given is the user's kind of resize: an arrange keeps it, the note no longer grows to its text, and
            // a line budget it had gives way to it.
            const unbudgeted = budgetOf(item.data) === undefined ? {} : { lines: null };
            if (text === undefined && lines === undefined) {
              // Bigger, it may reach what is round it: the zone arranges itself again, as for a text that grows it.
              grew = given!.width > item.width || given!.height > item.height;
              return call('item.update', { id: item.id, ...given, data: { userSized: true, ...unbudgeted } });
            }
            if (text !== undefined) checkNoteText(text, 'sticky', 0);
            // Written again by an agent, it is its own again; by the user's side, the user's edit.
            const written = text === undefined ? {} : me.agent === null ? { text, editedByUser: true } : { text, writtenAt: new Date().toISOString(), editedByUser: false };
            // Its line budget: one given (0 for none), else the one it has. A size of the user's wins over one given:
            // it would never show, so it isn't kept (the reply says so).
            const budget = lines === undefined ? (budgetOf(item.data) ?? null) : lines === 0 || item.data.userSized === true ? null : lines;
            const data = { ...written, ...(lines === undefined ? {} : { lines: budget }) };
            const sized = given ?? { width: item.width, height: item.height };
            // A note with a size of the user's keeps it, its text scrolling; the rest only grow to their text, or are as
            // tall as their budget.
            const grown = given !== undefined || item.data.userSized === true ? {} : grownNote(item, text ?? noteText(item), budget);
            grew = (grown.height !== undefined && grown.height > item.height) || (given !== undefined && (given.width > item.width || given.height > item.height));
            return call('item.update', { id: item.id, data: given === undefined ? data : { ...data, userSized: true, ...unbudgeted }, ...(given === undefined ? grown : sized) });
          }
          const kind = item.kind as NoteKind;
          if (text !== undefined) checkNoteText(text, kind, me.agent === null ? 0 : signatureLength(me.name));
          // Signed again, in place of the old signature.
          const signed = text === undefined || me.agent === null ? text : stamped(text, me.name);
          const data = { ...(signed === undefined ? {} : { text: signed }), ...(color === undefined ? {} : noteColor(kind, color)) };
          // A text item is as big as its text; a sticky note keeps its size, its font shrinking to fit.
          const size = kind === 'text' && signed !== undefined ? textSize(signed) : {};
          return call('item.update', { id: item.id, data, ...size });
        });
      });
      // Grown taller, it may reach what is below it: arranging by itself, its zone makes room for it.
      if (!grew || !(await autoArrange(() => me, edited.zoneId))) return edited;
      return (await everyItem()).find((each) => each.id === edited.id) ?? edited;
    },

    'orchestrator.removeNote': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.removeNote', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'remove-note', entry, async () => {
        const item = noteNamed(stringParam(p, 'id'), await everyItem(), REMOVABLE_KINDS);
        entry.on = { id: item.id, name: itemName(item) };
        await call('item.delete', { id: item.id });
        return null;
      });
    },

    'orchestrator.addShape': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.addShape', p, connection);
      const entry: ActivityEntry = { detail: typeof p.text === 'string' ? quoted(p.text) : '' };
      return access.logged(me, 'add-shape', entry, async () => {
        const shape = shapeKindParam(p);
        if (shape === undefined) throw invalidParams('shape is required');
        const data = { ...newShapeData(shape), ...shapeDataParams(p, shape) };
        const place = placeParams(p);
        const first = await readBoard();
        const huddle = await huddleOfPlace(first, place, ownHuddleOf(me, first), connection);
        const queued = huddle ?? zoneOfPlace(first, place, me.zoneId);
        return arranging(queued ?? '', async () => {
          const board = await boardAt(await readBoard(), huddle);
          const zoneId = huddle === null ? zoneOfPlace(board, place, me.zoneId) : null;
          const zone = checkDestination(me, board, zoneId);
          const size = shapeSize(data);
          const spot = spotFor(board, zone, size, place, null, true, measures);
          const aside = zone === undefined || (place.at === undefined && place.near === undefined) ? [] : roomFor(me, board, zone, { ...spot, ...size }, null);
          const grown = zone === undefined ? undefined : grownWith(zone, { ...spot, ...size }, true, null, aside);
          if (zone !== undefined) checkGrowth(board, zone, grown!, 'put there,');
          const item = await call('item.create', { kind: 'shape', zoneId, huddle, ...spot, ...size, data, ...ownBoard(me, zoneId) });
          markItem.run(me.agent?.sessionId ?? null, item.id);
          for (const each of aside) await moveTo(each.placed, zoneId, each.spot);
          if (grown !== undefined) await growTo(zone, grown);
          entry.on = { id: item.id, name: itemName(item) };
          entry.detail = `in ${boardName(first, huddle, zone)}`;
          return item;
        });
      });
    },

    'orchestrator.addDiagram': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.addDiagram', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'add-diagram', entry, async () => {
        const text = stringParam(p, 'mermaid');
        if (text.length > MAX_MERMAID_LENGTH) throw invalidParams(`mermaid is at most ${MAX_MERMAID_LENGTH} characters`);
        if (NOTE_CONTROL.test(text.replace(/\r\n/g, '\n'))) throw invalidParams('mermaid may hold tabs and line breaks, but no other control character');
        const diagram = parseMermaid(text);
        if (diagram === undefined) throw invalidParams('mermaid is not a Mermaid flowchart or class diagram: it opens with `flowchart TD` (or LR) or `classDiagram`');
        if (diagram.shapes.length === 0) throw invalidParams('the diagram has no shapes to draw');
        const drawn = layOutDiagram(diagram);
        // Every shape checked as the board will store it before any is made, so none is left half drawn.
        for (const shape of drawn.shapes) checkedData('shape', shape.data as unknown as Record<string, unknown>);
        const place = placeParams(p);
        const first = await readBoard();
        const huddle = await huddleOfPlace(first, place, ownHuddleOf(me, first), connection);
        const queued = huddle ?? zoneOfPlace(first, place, me.zoneId);
        return arranging(queued ?? '', async () => {
          const board = await boardAt(await readBoard(), huddle);
          const zoneId = huddle === null ? zoneOfPlace(board, place, me.zoneId) : null;
          const zone = checkDestination(me, board, zoneId);
          // Placed as one block, as a note of its size would be.
          const size = { width: drawn.width, height: drawn.height };
          const spot = spotFor(board, zone, size, place, null, true, measures);
          const aside = zone === undefined || (place.at === undefined && place.near === undefined) ? [] : roomFor(me, board, zone, { ...spot, ...size }, null);
          const grown = zone === undefined ? undefined : grownWith(zone, { ...spot, ...size }, true, null, aside);
          if (zone !== undefined) checkGrowth(board, zone, grown!, 'put there,');
          const items = new Map<string, BoardItem>();
          const connectors: Connector[] = [];
          try {
            for (const shape of drawn.shapes) {
              const item = await call('item.create', {
                kind: 'shape',
                zoneId,
                huddle,
                x: spot.x + shape.x,
                y: spot.y + shape.y,
                width: shape.width,
                height: shape.height,
                data: { ...shape.data },
                ...ownBoard(me, zoneId),
              });
              markItem.run(me.agent?.sessionId ?? null, item.id);
              items.set(shape.key, item);
            }
            for (const { from, to, look } of drawn.links) {
              const connector = await call('connector.create', {
                from: { type: 'item', id: items.get(from.key)!.id, side: from.side },
                to: { type: 'item', id: items.get(to.key)!.id, side: to.side },
                ...look,
              });
              markConnector.run(me.agent?.sessionId ?? null, connector.id);
              connectors.push(connector);
            }
          } catch (error) {
            // A diagram is drawn whole or not at all: what was made goes, its connectors with its shapes.
            for (const item of items.values()) await call('item.delete', { id: item.id }).catch(() => undefined);
            throw error;
          }
          for (const each of aside) await moveTo(each.placed, zoneId, each.spot);
          if (grown !== undefined) await growTo(zone, grown);
          entry.on = { id: [...items.values()][0]!.id, name: `a ${diagram.kind === 'class' ? 'class diagram' : 'flowchart'} of ${items.size} shape${items.size === 1 ? '' : 's'}` };
          entry.detail = `in ${boardName(first, huddle, zone)}`;
          return { items: [...items.values()], connectors, skipped: diagram.skipped };
        });
      });
    },

    'orchestrator.editShape': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.editShape', p, connection);
      const entry: ActivityEntry = { detail: typeof p.text === 'string' ? quoted(p.text) : '' };
      return access.logged(me, 'edit-shape', entry, async () => {
        const found = (await everyItem()).find((each) => each.id === p.id);
        // In its zone's (or huddle's board's) layout queue: an arrange or add under way can't place things by its old size.
        return arranging(found?.huddle ?? found?.zoneId ?? '', async () => {
          const item = noteNamed(stringParam(p, 'id'), await everyItem(), SHAPE_KINDS);
          entry.on = { id: item.id, name: itemName(item) };
          const asked = shapeKindParam(p);
          const was = SHAPE_TYPES.includes(item.data.shape as ShapeType) ? (item.data.shape as ShapeType) : 'rectangle';
          const shape = asked ?? was;
          const data: Record<string, unknown> = { ...(asked === undefined ? {} : { shape }), ...shapeDataParams(p, shape) };
          if (Object.keys(data).length === 0) throw invalidParams('give the shape, text, attributes, methods or fill to change');
          // Its sections go with a kind that has none, so they don't come back unasked if it is made a class again.
          if (!SECTIONED_SHAPES.includes(shape)) for (const section of SHAPE_SECTIONS) if (item.data[section]) data[section] = '';
          // Made a class, it takes a class's mono, as one drawn as a class has.
          if (SECTIONED_SHAPES.includes(shape) && !SECTIONED_SHAPES.includes(was)) data.mono = true;
          const merged = { ...item.data, ...data } as Parameters<typeof shapeSize>[0];
          // Only grows, keeping a size the user gave it; the board grows it taller to fit its text as it draws it.
          const needs = shapeSize({ ...merged, text: typeof merged.text === 'string' ? merged.text : '' });
          const size = { width: Math.max(item.width, needs.width), height: Math.max(item.height, needs.height) };
          return call('item.update', { id: item.id, data, ...(size.width === item.width && size.height === item.height ? {} : size) });
        });
      });
    },

    'orchestrator.removeShape': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.removeShape', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'remove-shape', entry, async () => {
        const item = noteNamed(stringParam(p, 'id'), await everyItem(), SHAPE_KINDS);
        entry.on = { id: item.id, name: itemName(item) };
        await call('item.delete', { id: item.id });
        return null;
      });
    },

    'orchestrator.connect': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.connect', p, connection);
      const entry: ActivityEntry = { detail: typeof p.relation === 'string' ? p.relation : '' };
      return access.logged(me, 'connect', entry, async () => {
        const board = await readBoard();
        const from = await drawable(connection, stringParam(p, 'from'));
        const to = await drawable(connection, stringParam(p, 'to'));
        if (from.id === to.id) throw invalidParams('a connector joins two different items');
        const look = connectorLookParams(p);
        const sides = facingSides(boardRect(board, from), boardRect(board, to));
        entry.on = { id: to.id, name: `${itemName(from)} → ${itemName(to)}` };
        entry.detail = look.startEnd === undefined ? '' : `as ${String(p.relation)}`;
        const connector = await call('connector.create', {
          from: { type: 'item', id: from.id, side: sides.from },
          to: { type: 'item', id: to.id, side: sides.to },
          ...look,
        });
        markConnector.run(me.agent?.sessionId ?? null, connector.id);
        return connector;
      });
    },

    'orchestrator.editConnector': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.editConnector', p, connection);
      const entry: ActivityEntry = { detail: typeof p.relation === 'string' ? p.relation : '' };
      return access.logged(me, 'edit-connector', entry, async () => {
        const connector = await connectorNamed(stringParam(p, 'id'));
        entry.on = { id: connector.id, name: connectorName(connector) };
        const look = connectorLookParams(p);
        if (Object.keys(look).length === 0) throw invalidParams('give the relation, style or a label to change');
        return call('connector.update', { id: connector.id, ...look });
      });
    },

    'orchestrator.removeConnector': async (params, connection) => {
      const p = paramsObject(params);
      const me = access.caller('orchestrator.removeConnector', p, connection);
      const entry: ActivityEntry = { detail: '' };
      return access.logged(me, 'remove-connector', entry, async () => {
        const connector = await connectorNamed(stringParam(p, 'id'));
        entry.on = { id: connector.id, name: connectorName(connector) };
        await call('connector.delete', { id: connector.id });
        return null;
      });
    },

    // The user's: what an agent arranges in a zone with a rule goes through `orchestrator.arrange`.
    'zone.followRule': async (params) => {
      const p = paramsObject(params);
      const id = stringParam(p, 'id');
      const tiles: unknown = p.tiles;
      if (!Array.isArray(tiles) || !tiles.every((key) => typeof key === 'string')) throw invalidParams('tiles must be a list of tile keys ([] to put none back)');
      const zone = (await call('zone.list', undefined)).find((each) => each.id === id);
      if (zone === undefined) throw invalidParams(`no zone ${id}`);
      if (zone.layoutRule === 'off') throw invalidParams(`${zone.name} keeps no layout rule`);
      const reflow = optionalBooleanParam(p, 'reflow') ?? false;
      // Back under the rule, then laid out by it with the rest.
      zones.dropHandPlaced(id, tiles);
      // Laid out again whenever the zone's work changes: a pass that changed nothing isn't worth a line in the log.
      // An agent the user started, put back, joins the bands.
      if (zone.layoutRule === 'spine') await spineIn(id, reflow, ', by its rule', true, tiles);
      else await arrangeIn(THE_RULE, id, () => ({}), ', by its rule', true);
      return (await call('zone.list', undefined)).find((each) => each.id === id) ?? zone;
    },

    // The user's, from the zone's menu: no agent runs it.
    'zone.cleanUp': async (params) => {
      const id = stringParam(paramsObject(params), 'id');
      return foldIntoDone(id, (bands, keptOut) => bands.filter((band) => !keptOut.includes(band.key) && isFinished(band.members)), true);
    },

    // The user's, from a put-back ticket's menu: folds that one ticket into the Done line again.
    'zone.moveToDone': async (params) => {
      const p = paramsObject(params);
      const id = stringParam(p, 'id');
      const sessionId = stringParam(p, 'sessionId');
      return foldIntoDone(id, (bands, _keptOut, zone) => {
        const band = bands.find((each) => each.members.some((agent) => agent.sessionId === sessionId));
        if (band === undefined) throw invalidParams(`${sessionId} isn't in a band of ${zone.name}`);
        if (!isFinished(band.members)) throw invalidParams(`${band.members.find((agent) => agent.sessionId === sessionId)!.name}'s ticket isn't finished: only finished work goes to Done`);
        return [band];
      }, false);
    },

    'zone.undoCleanUp': async (params) => {
      const p = paramsObject(params);
      const id = stringParam(p, 'id');
      const undo = cleanUpUndo(p.undo);
      const board = await readBoard();
      const zone = spineZone(board, id);
      await call('view.set', { key: spineViewKey(id), value: undo.spine });
      const items = new Map(board.items.map((item) => [item.id, item]));
      for (const each of undo.items) {
        if (items.get(each.id)?.zoneId === id) await call('item.update', { id: each.id, x: each.x, y: each.y, data: { gatheredTo: each.gatheredTo } });
      }
      const doneItem = board.items.find((each) => each.zoneId === id && each.kind === DONE_LINE_KIND);
      if (undo.doneLine === null || undo.doneLine.tickets.length === 0) {
        if (doneItem !== undefined) await call('item.delete', { id: doneItem.id });
      } else if (doneItem === undefined) {
        await call('item.create', { kind: DONE_LINE_KIND, zoneId: id, x: 0, y: 0, width: AGENT_TILE_SIZE.width, height: DONE_LINE_HEIGHT, data: { ...undo.doneLine } });
      } else await call('item.update', { id: doneItem.id, data: { ...undo.doneLine } });
      await spineIn(id, false, ', Clean up undone');
      return (await call('zone.list', undefined)).find((each) => each.id === id) ?? zone;
    },

    'zone.putBackDone': async (params) => {
      const p = paramsObject(params);
      const id = stringParam(p, 'id');
      const key = stringParam(p, 'key');
      const board = await readBoard();
      const zone = spineZone(board, id);
      const doneItem = board.items.find((each) => each.zoneId === id && each.kind === DONE_LINE_KIND);
      const tickets = doneItem === undefined ? [] : doneLineData(doneItem.data).tickets;
      if (doneItem === undefined || !tickets.some((ticket) => ticket.key === key)) throw invalidParams(`${zone.name}'s Done line has no ${key}`);
      await call('item.update', { id: doneItem.id, data: { tickets: tickets.filter((ticket) => ticket.key !== key) } });
      // Back as a new ticket goes, at the foot of the shortest column, not in its old slot; and kept out of the next Clean up.
      const ticket = tickets.find((each) => each.key === key)!;
      const saved = spineSaved(await call('view.get', { key: spineViewKey(id) })) ?? { places: {} };
      const forgotten = new Set([key, ...ticket.members]);
      await call('view.set', {
        key: spineViewKey(id),
        value: { ...saved, places: Object.fromEntries(Object.entries(saved.places).filter(([each]) => !forgotten.has(each))), keptOut: [...new Set([...(saved.keptOut ?? []), key])] },
      });
      await spineIn(id, false, ', put back from Done');
      return (await call('zone.list', undefined)).find((each) => each.id === id) ?? zone;
    },
  };
}

/** The key of what `target` names among `placedOf`'s. */
function tileKey(target: LayoutTarget): string {
  return target.kind === 'item' ? `item:${target.id}` : tileSizeKey(target.kind, target.id);
}
