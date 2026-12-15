// Drawing a zone laid out by status (`Zone.layoutMode`). Either way, its clocks, queues and to-do lists first, in its
// top row, and everything else under it. On shelves: its pinned leads and shells in the head row, every
// other agent folded into its stack's card on a shelf, and the stack the user opened fanned out below the shelves. In
// clusters: the same head row, then each unit of work's tiles drawn together, Done's folded behind one line. Only the
// nodes as drawn change: no tile's or item's saved place is touched, so a zone set back to free shows as it was.
// Pure, so it is unit-tested.
import { layoutShelves, stacksOf, tileStep, type ShelfLayout, type ShelfStack } from '@agent-board/daemon/shelf-layout';
import { clusterWidth, droppedCluster, droppedTile, layoutClusters, type ClusterLayout, type ShelfCluster } from '@agent-board/daemon/cluster-layout';
import { DEFAULT_ZONE_SIZE, MIN_ZONE_SIZE, NO_CLUSTER_PLACES, type Agent, type BoardItem, type ClusterPlaces, type ClusterSlot, type ClusterStyle, type NeedsYouShows, type Zone, type ZoneLayout } from '@agent-board/daemon/protocol';
import { isLead } from '@agent-board/daemon/work-units';
import { rowItemsOf, zoneTopRow, type TopRow } from '@agent-board/daemon/zone-top-row';
import { agentNoteData } from './items/agent-note';
import { isItemNode } from './items/items';
import { stagedTile } from './stage-boards';
import type { TileNodeType } from './tile';
import { AGENT_TILE_SIZE, CHIP_SIZE, inFreeArea, rotatedBounds, ZONE_GAP, zoneGrid } from '@agent-board/daemon/board-layout';
import type { Rect } from '../geometry';
import { heldInCard, isSessionTile, isZone, sizeOfNode, tileNodeId, tileSubject, type BoardNode } from './tiles';
import type { ZoneNodeType } from './ZoneNode';

/** A stack as its card draws it: with its agents, and how many agent notes they wrote that its card stands for. */
export interface DrawnStack extends ShelfStack {
  agents: Agent[];
  notes: number;
}

/** What a shelved zone's node draws under its tiles. */
export interface ShelfView extends Omit<ShelfLayout, 'stacks'> {
  stacks: DrawnStack[];
  /** Where its lanes area's top-left is in the zone: what every place of it is from. */
  origin: { x: number; y: number };
  /** The stack fanned out, if any. */
  open: string | null;
}

/** A cluster as its outline draws it: with how many agent notes its agents wrote, folded into its label. */
export interface DrawnCluster extends ShelfCluster {
  notes: number;
}

/** What a zone in clusters draws under its tiles: the outlines and labels, and Done's line. */
export interface ClusterView extends Omit<ClusterLayout, 'clusters'> {
  clusters: DrawnCluster[];
  /** Where its lanes area's top-left is in the zone: what every place of it is from. */
  origin: { x: number; y: number };
  /** The cluster being dragged by its label, and how far: drawn moved, though its place here is where it was. */
  draft: { key: string; dx: number; dy: number } | null;
  /** The same zone laid out with other places: what a drop works out from while the zone as drawn has yet to catch up. */
  relaid: (places: ClusterPlaces) => ClusterLayout;
}

/** A cluster being dragged by its label, before it is let go and placed. */
export interface ClusterDraft {
  zoneId: string;
  key: string;
  dx: number;
  dy: number;
}

/** What the user placed in `zone`'s clusters in `style`: nothing, from a daemon that kept none. */
export const clusterPlacesOf = (zone: Pick<Zone, 'clusterPlaces'>, style: ClusterStyle): ClusterPlaces =>
  (zone.clusterPlaces as Zone['clusterPlaces'] | undefined)?.[style] ?? NO_CLUSTER_PLACES;

/** What the user chose for the shelved zones, in this window. */
export interface ShelvesChoice {
  /** The leads freed from the head row, by session id: each is a stack like any other. */
  freed: ReadonlySet<string>;
  /** The zones whose Done shelf shows its chips, not only its line. */
  doneShown: ReadonlySet<string>;
  /** The stack fanned out, and its zone. */
  open: { zoneId: string; key: string } | null;
}

/** A zone's lanes area as it is being dragged by its corner, before it is let go and saved. */
export interface LanesDraft {
  zoneId: string;
  lanes: ZoneLayout;
}

/** A fanned tile draws over the board, and over a tile expanded in place. */
const FAN_Z_INDEX = 6;

/** Whether `agent` is pinned in its shelved zone's head row: a lead (`isLead`) the user hasn't freed. */
export const pinnedLead = (agent: Agent, agents: readonly Agent[], freed: ReadonlySet<string>): boolean =>
  isLead(agent, agents) && !freed.has(agent.sessionId);

/**
 * `nodes` as drawn with each zone laid out by status. On shelves: its head row's tiles at their places, the open stack's
 * tiles fanned out under its card, every other tile of it hidden. In clusters: its head row, then every cluster's tiles
 * at their places, Done's hidden until shown. Either way, the agent notes its stacks stand for are hidden (counted on
 * their card or label), its tiles aren't dragged, and the zone is drawn big enough to hold it all.
 */
export function withShelves(
  nodes: readonly BoardNode[],
  {
    agents: allAgents,
    links,
    shows,
    choice,
    lanesDraft = null,
    clusterStyle = 'islands',
  }: {
    agents: readonly Agent[];
    links: readonly { from: string; to: string }[];
    shows: NeedsYouShows;
    choice: ShelvesChoice;
    lanesDraft?: LanesDraft | null;
    /** How every zone in clusters draws them, as the settings choose. */
    clusterStyle?: ClusterStyle;
  },
): BoardNode[] {
  const laidOut = nodes.filter((node): node is ZoneNodeType => isZone(node) && node.data.zone.layoutMode !== 'free');
  if (laidOut.length === 0) return [...nodes];
  const byId = new Map(allAgents.map((agent) => [agent.sessionId, agent]));
  const held = new Set(allAgents.filter((agent) => heldInCard(agent, allAgents)).map((agent) => agent.sessionId));
  const drawn = new Map<string, Partial<BoardNode>>();
  for (const zone of laidOut) {
    // Undefined from a daemon from before zones had lanes areas of their own.
    const saved = (zone.data.zone.lanes as ZoneLayout | null | undefined) ?? null;
    // Its tiles the user put in its free area, outside its lanes area, stay where they were put: draggable, and in no
    // lane. Every other tile of it is laid out, wherever it was saved or slotted.
    const inZone = nodes.filter((node): node is TileNodeType => node.type === 'tile' && node.parentId === zone.id);
    const free = new Set(inZone.filter((node) => inFreeArea(zone.data.zone, node.id)).map((node) => node.id));
    const tiles = inZone.filter((node) => !free.has(node.id));
    const agents = free.size === 0 ? allAgents : allAgents.filter((agent) => !free.has(tileNodeId('agent', agent.sessionId)));
    // Its lanes area as it is being dragged, else as saved; null while its lanes fill it.
    const area = lanesDraft?.zoneId === zone.id ? lanesDraft.lanes : saved;
    const origin = area === null ? { x: 0, y: 0 } : { x: area.x, y: area.y };
    // As drawn: an expanded tile at its expanded size, so its cluster, the head row and the zone grow round it, never
    // under it.
    const sizes = new Map(tiles.map((node) => [node.id, sizeOfNode(node)]));
    // Each agent's notes in the zone, by its session id: its card or label counts them, folded into it.
    const notes = new Map<string, string[]>();
    for (const node of nodes) {
      if (!isItemNode(node) || node.parentId !== zone.id || node.data.item.kind !== 'agent-note') continue;
      // A lead's note about one of its crew is that agent's, as its tether says.
      const note = agentNoteData(node.data.item.data);
      const owner = note.about ?? note.agent.sessionId;
      notes.set(owner, [...(notes.get(owner) ?? []), node.id]);
    }
    const noteCount = (members: readonly string[]) => members.reduce((sum, id) => sum + (notes.get(id)?.length ?? 0), 0);
    // As saved: never as drawn, which this draws bigger only when what it lays out doesn't fit it. Being resized, at the
    // width it is being dragged to, so what it holds reflows as it goes. A lanes area of its own lays it out at its width.
    const width = area !== null ? area.width : zone.resizing === true && zone.width !== undefined ? zone.width : zone.data.zone.width;
    // Its clocks, queues and to-do lists in a row along the top of what it lays out, everything else under it; one the
    // user dragged out of the row stays where it was put.
    const itemNodes = new Map(nodes.filter(isItemNode).filter((node) => node.parentId === zone.id).map((node) => [node.data.item.id, node]));
    const pinned = new Set(agents.filter((agent) => agent.zoneId === zone.id && pinnedLead(agent, agents, choice.freed)).map((agent) => agent.sessionId));
    // The notes its stacks or clusters stand for, folded into them and not drawn: every member's, but a pinned lead's,
    // which has no stack, and in clusters those of a unit whose every member is held in a card, which draws none here.
    const clustered = zone.data.zone.layoutMode === 'clusters';
    const folded = new Set(
      stacksOf({ agents, zoneId: zone.id, pinned, links, shows })
        .filter((stack) => !clustered || stack.members.some((id) => !held.has(id)))
        .flatMap((stack) => stack.members.flatMap((id) => notes.get(id) ?? [])),
    );
    // It steps past what stays where it is, a sticky the user put along the top, as an arrange lays it out: never a
    // folded note, which isn't drawn.
    const zoneItems = [...itemNodes.values()].map((node) => node.data.item);
    const rowItems = rowItemsOf(zone.data.zone, zoneItems);
    const row = zoneTopRow(zone.data.zone, zoneItems, { width, origin, stays: (item) => !folded.has(itemNodes.get(item.id)!.id) });
    for (const item of rowItems) {
      const at = row.positions.get(item.id)!;
      drawn.set(itemNodes.get(item.id)!.id, { position: { x: origin.x + at.x, y: origin.y + at.y } });
    }
    const common = {
      agents,
      zoneId: zone.id,
      spacing: zone.data.zone.spacing,
      width,
      rowBottom: row.bottom,
      pinned,
      // Its shells, external sessions and agents being started: by id, so the row is the same however they are listed.
      heads: tiles.filter((node) => tileSubject(node.id)?.kind !== 'agent').map((node) => node.id).sort(),
      links,
      shows,
      sizeOf: (key: string) => sizes.get(key) ?? { width: 0, height: 0 },
      doneShown: choice.doneShown.has(zone.id),
    };
    const places = new Map<string, { x: number; y: number; z?: number }>();
    // A cluster's tiles may be dragged, to lay it out by hand or move it; the head row's and a stack's may not.
    const draggable = new Set<string>();
    let data: Partial<ZoneNodeType['data']>;
    let size: { width: number; height: number };
    // How narrow what it holds can be laid out, for its resizer: worked out only while it shows, as a second layout.
    const sizing = zone.selected === true || zone.resizing === true || lanesDraft?.zoneId === zone.id;
    let leastWidth = 0;
    // Fitted to what it draws (`laidOutFit`): not while it is resized, nor with a lanes area of its own, sized by its
    // corners, whose free area outside it is the user's; nor while it lays out no tile, so an empty zone keeps the room it
    // was given to start agents in. Nor while it is folded, drawing none of them.
    const fitting = zone.resizing !== true && area === null && tiles.length > 0 && zone.data.zone.folded !== true;
    const still = [...itemNodes.values()].filter((node) => !folded.has(node.id) && !row.positions.has(node.data.item.id)).map((node) => rotatedBounds(node.data.item, node.data.item.rotation));
    // The size it is fitted to, from what it lays out. Shelves span the width they are laid out at: only clusters are
    // fitted narrower.
    const fitOf = (laid: { width: number; height: number }) =>
      laidOutFit({ fitting, size: clustered ? laid : { width: Math.max(laid.width, width), height: laid.height }, origin, padding: zoneGrid(zone.data.zone.spacing).gaps.padding, row, rowItems, still });
    if (zone.data.zone.layoutMode === 'clusters') {
      // The helpers a huddle holds in its card have no tiles: they count toward its unit's stage and needs-you, but take
      // no slot, and a unit that draws one tile has no outline or label. Held as the board's tiles have it, from every agent.
      const placed = { ...common, held, style: clusterStyle, places: clusterPlacesOf(zone.data.zone, clusterStyle) };
      // Fitted and not sized by hand, at a width worked out from its clusters: never at its saved width, which would wrap
      // them narrower each time it is fitted, and keep it wide once a cluster goes.
      const fitted = fitting && zone.data.zone.sizedByHand !== true;
      // The widest it is fitted to: the room before the zone beside it, so its fit never draws it over that zone. A zone
      // saved wider than that room keeps its saved width as this cap, and grows no wider.
      const roomAt = (height: number) => Math.max(width, roomBeside({ ...zone.data.zone, height }, nodes));
      const { padding } = zoneGrid(zone.data.zone.spacing).gaps;
      const layAt = (kept: ClusterPlaces, room: number): ClusterLayout => {
        const at = { ...placed, places: kept };
        const laid = layoutClusters(fitted ? { ...at, width: Math.min(clusterWidth(at), room) } : at);
        // Fitted, a cluster may be let go up to a cluster's width past its right edge, and is kept there: the zone then
        // grows to hold it. Never past that room, so a cluster let go against the zone beside it stays at the edge.
        return fitted ? { ...laid, reach: Math.min(laid.reach + Math.max(0, ...laid.clusters.map((cluster) => cluster.width)) + laid.gap, room - 2 * padding) } : laid;
      };
      // Fitted, that room is the one beside the height it is fitted to, never the one it was saved at: worked out again
      // until it holds, as a narrower room lays it out taller, and a shorter fit may clear the zone beside it. Each
      // change meets or clears one more zone, so it settles within one pass a zone. With a zone beside it that starts
      // between its fitted height in a wide room and in a narrow one, both rooms hold: it settles on the one nearer the
      // height it was saved at, and either is clear of that zone and stays once its fit is saved.
      let room = roomAt(zone.data.zone.height);
      let layout = layAt(placed.places, room);
      for (let pass = 0; fitted && pass < nodes.length; pass++) {
        const next = roomAt(fitOf(layout.size)!.height);
        if (next === room) break;
        room = next;
        layout = layAt(placed.places, room);
      }
      const settled = room;
      // A drag's reach is laid out at the same room.
      const laidOut = (kept: ClusterPlaces): ClusterLayout => layAt(kept, settled);
      if (sizing) leastWidth = layoutClusters({ ...placed, width: 0 }).size.width;
      for (const place of layout.head) places.set(place.key, place);
      for (const cluster of layout.clusters) {
        if (!cluster.placed) continue;
        for (const place of cluster.tiles) {
          places.set(place.key, place);
          draggable.add(place.key);
        }
      }
      const clusters = layout.clusters.map((cluster): DrawnCluster => ({ ...cluster, notes: noteCount(cluster.members) }));
      data = { clusters: { ...layout, clusters, origin, draft: null, relaid: laidOut } };
      size = layout.size;
    } else {
      const open = choice.open?.zoneId === zone.id ? choice.open.key : null;
      const footOf = (ids: readonly string[]) => ids.some((id) => (byId.get(id)?.pullRequests.length ?? 0) > 0 || notes.has(id));
      const layout = layoutShelves({ ...common, footOf, open });
      if (sizing) leastWidth = layoutShelves({ ...common, width: 0, footOf, open }).size.width;
      for (const place of layout.head) places.set(place.key, place);
      for (const place of layout.fan) places.set(place.key, { ...place, z: FAN_Z_INDEX });
      const stacks = layout.stacks.map((stack): DrawnStack => ({ ...stack, agents: stack.members.map((id) => byId.get(id)!), notes: noteCount(stack.members) }));
      data = { shelves: { ...layout, stacks, open, origin } };
      size = layout.size;
    }
    for (const node of tiles) {
      const at = places.get(node.id);
      if (at === undefined) drawn.set(node.id, { hidden: true });
      // Being dragged, it is where the pointer has it until it is let go.
      else if (node.dragging === true && draggable.has(node.id)) drawn.set(node.id, { draggable: true });
      else drawn.set(node.id, { position: { x: origin.x + at.x, y: origin.y + at.y }, draggable: draggable.has(node.id), ...(at.z === undefined ? {} : { zIndex: at.z }) });
    }
    // The notes its stacks stand for are counted where they are drawn, and stay folded.
    for (const note of folded) drawn.set(note, { hidden: true });
    // Let go, from its saved size, and measured at what it is drawn at: React Flow resizes from the measured size it is
    // handed, and a resize's changes can leave a size on the node after the one it saved, which a drag of one edge would
    // keep for the other side.
    const at = zone.resizing === true ? { width: zone.width ?? 0, height: zone.height ?? 0 } : zone.data.zone;
    // Its lanes area as drawn: never smaller than its lanes; filling the zone, without one of its own.
    const lanes = area === null ? null : { ...area, width: Math.max(area.width, size.width), height: Math.max(area.height, size.height) };
    const shown = {
      width: Math.max(at.width, (lanes?.x ?? 0) + (lanes?.width ?? size.width)),
      height: Math.max(at.height, (lanes?.y ?? 0) + (lanes?.height ?? size.height)),
    };
    // Resized by hand, it goes no smaller than its lanes, nor, with a lanes area of its own, than that and its free tiles.
    const covers = zone.data.covers;
    const fits =
      lanes === null
        ? { width: leastWidth, height: size.height }
        : {
            width: Math.max(lanes.x + lanes.width, free.size > 0 && covers !== undefined ? covers.right - zone.position.x : 0),
            height: Math.max(lanes.y + lanes.height, free.size > 0 && covers !== undefined ? covers.bottom - zone.position.y : 0),
          };
    const lanesArea = { area: lanes ?? { x: 0, y: 0, ...shown }, fits: { width: leastWidth, height: size.height } };
    const fit = fitOf(size);
    drawn.set(zone.id, {
      ...shown,
      measured: shown,
      data: { ...zone.data, ...data, ...(sizing ? { fits, lanesArea } : {}), ...(fit === undefined ? {} : { fit }) },
    } as Partial<ZoneNodeType>);
  }
  return nodes.map((node) => {
    const change = drawn.get(node.id);
    return change === undefined ? node : ({ ...node, ...change } as BoardNode);
  });
}

/**
 * How wide `zone` can grow before it meets the nearest zone starting to its right that shares any of its height, less
 * the gap between zones: unbounded with none there.
 */
function roomBeside(zone: Zone, nodes: readonly BoardNode[]): number {
  const right = nodes
    .filter(isZone)
    .map((node) => node.data.zone)
    .filter((other) => other.id !== zone.id && other.x > zone.x && other.y < zone.y + zone.height && other.y + other.height > zone.y)
    .map((other) => other.x);
  return Math.min(Number.MAX_SAFE_INTEGER, ...right.map((x) => x - zone.x - ZONE_GAP));
}

/**
 * The size a zone on shelves or in clusters is fitted to (`ZoneNodeType` `fit`): what its layout draws and its top row,
 * and the stickies that stay where they were put, with its padding. Never narrower than a new zone (`DEFAULT_ZONE_SIZE`),
 * so one cluster leaves room for the next beside it. Undefined unless it is `fitting`.
 */
function laidOutFit({
  fitting,
  size,
  origin,
  padding,
  row,
  rowItems,
  still,
}: {
  /** Not resized, with no lanes area of its own, and laying out a tile. */
  fitting: boolean;
  size: { width: number; height: number };
  origin: { x: number; y: number };
  padding: number;
  row: TopRow;
  rowItems: readonly BoardItem[];
  still: readonly Rect[];
}): { width: number; height: number } | undefined {
  if (!fitting) return undefined;
  const rowRects = rowItems.map((item) => ({ ...item, x: origin.x + row.positions.get(item.id)!.x, y: origin.y + row.positions.get(item.id)!.y }));
  const rects = [...rowRects, ...still];
  return {
    width: Math.max(DEFAULT_ZONE_SIZE.width, size.width, ...rects.map((rect) => rect.x + rect.width + padding)),
    height: Math.max(MIN_ZONE_SIZE.height, size.height, ...rects.map((rect) => rect.y + rect.height + padding)),
  };
}

/**
 * Whether `node` is a session tile drawn where its zone's layout puts it, not at its saved place: in a zone on shelves or
 * in clusters, or on a stage board. Nothing may save such a tile's place from where it is drawn (an align, a drop onto it).
 */
export function laidOutTile(node: BoardNode, nodes: readonly BoardNode[]): boolean {
  if (!isSessionTile(node) || node.parentId === undefined) return false;
  const zone = nodes.find((each): each is ZoneNodeType => each.id === node.parentId && isZone(each));
  // One in its free area, outside its lanes area, is where it was put.
  return (zone !== undefined && zone.data.zone.layoutMode !== 'free' && !inFreeArea(zone.data.zone, node.id)) || stagedTile(node, nodes);
}

/** The zone as drawn in clusters: what it draws, and what the user placed in it in the style it draws. */
/**
 * `zone`'s clusters as a drop works them out: as drawn, or laid out afresh from `base`, the places last sent for it,
 * when the zone as drawn has yet to catch up with them.
 */
const clustersOf = (zone: ZoneNodeType, base?: ClusterPlaces) => {
  const view = zone.data.clusters;
  if (view === undefined) return undefined;
  if (base === undefined) return { view, places: clusterPlacesOf(zone.data.zone, view.style) };
  return { view: { ...view.relaid(base), origin: view.origin }, places: base };
};

/** Two of an island's tiles, by index, whose outlines a straight join runs between: side by side, or a row apart. */
export interface IslandJoin {
  from: number;
  to: number;
  way: 'across' | 'down';
}

/**
 * The joins in an island laid out in `slots`: tiles side by side in a row, and tiles a row apart that overlap across.
 * Their rounded outlines alone would pinch where they meet.
 */
export function islandJoins(slots: readonly ClusterSlot[]): IslandJoin[] {
  const joins: IslandJoin[] = [];
  slots.forEach((a, from) => {
    slots.forEach((b, to) => {
      if (to <= from) return;
      if (a.v === b.v && Math.abs(a.u - b.u) === 1) joins.push({ from, to, way: 'across' });
      else if (Math.abs(a.v - b.v) === 1 && Math.abs(a.u - b.u) < 1) joins.push({ from, to, way: 'down' });
    });
  });
  return joins;
}

/**
 * What is placed once the cluster `key` of `zone` (as drawn) is let go, moved `by` from its place; null if it can't be.
 * Worked out from `base` when given: the places last sent, so a second quick drop keeps the first.
 */
export function clusterMoved(zone: ZoneNodeType, key: string, by: { x: number; y: number }, base?: ClusterPlaces): ClusterPlaces | null {
  const drawn = clustersOf(zone, base);
  const cluster = drawn?.view.clusters.find((each) => each.key === key);
  if (drawn === undefined || cluster === undefined) return null;
  return droppedCluster(drawn.view, drawn.places, key, { x: cluster.x + by.x, y: cluster.y + by.y });
}

/**
 * What is placed once the tile `tileId` of `zone` (as drawn) is dropped at `to`, its place in the zone (a lone tile
 * moving its cluster with it): null when nothing changes, and `outside` when it was dropped out of the zone's lanes
 * area, to go where the board puts any tile.
 */
export function clusterTileMoved(zone: ZoneNodeType, tileId: string, to: { x: number; y: number }, base?: ClusterPlaces): ClusterPlaces | null | 'outside' {
  const drawn = clustersOf(zone, base);
  if (drawn === undefined) return 'outside';
  const { view, places } = drawn;
  const cluster = view.clusters.find((each) => each.tiles.some((tile) => tile.key === tileId));
  if (cluster === undefined) return 'outside';
  // Its lanes area as drawn: the zone's own, else all of the zone.
  const lanes = zone.data.zone.lanes;
  const area = lanes === null || lanes === undefined ? { x: 0, y: 0, width: zone.width ?? zone.data.zone.width, height: zone.height ?? zone.data.zone.height } : lanes;
  const centre = { x: to.x + cluster.cell.width / 2, y: to.y + cluster.cell.height / 2 };
  if (centre.x < area.x || centre.y < area.y || centre.x > area.x + Math.max(area.width, view.size.width) || centre.y > area.y + Math.max(area.height, view.size.height)) return 'outside';
  const at = { x: to.x - view.origin.x, y: to.y - view.origin.y };
  // A lone tile is its cluster, a huddle holding its helpers too: dragging it moves the cluster.
  if (cluster.solo) {
    const tile = cluster.tiles[0]!;
    if (Math.round(at.x) === tile.x && Math.round(at.y) === tile.y) return null;
    return droppedCluster(view, places, cluster.key, { x: cluster.x + at.x - tile.x, y: cluster.y + at.y - tile.y });
  }
  return droppedTile(view, places, tileId, at);
}

/** A tile let go at the end of a drag: its node id, its zone, and where the drag left it in the zone. */
export interface DroppedTile {
  id: string;
  parentId?: string | undefined;
  position: { x: number; y: number };
}

/**
 * What a drag of `dropped` tiles keeps in the clusters of `nodes` (as drawn): the tiles dropped in their own zone's
 * clusters, to go back to their own places, which they keep; and, by zone, the places all of its drops make, each
 * worked out from the one before (from `sent`, the places last sent for the zone, if any), to send as one write.
 * A tile not in the list goes where the board puts any tile dropped.
 */
export function clusterTileDrops(nodes: readonly BoardNode[], dropped: readonly DroppedTile[], sent: (zoneId: string) => ClusterPlaces | undefined = () => undefined): { back: Set<string>; places: Map<string, ClusterPlaces> } {
  const back = new Set<string>();
  const places = new Map<string, ClusterPlaces>();
  for (const tile of dropped) {
    const zone = tile.parentId === undefined ? undefined : nodes.find((node): node is ZoneNodeType => node.id === tile.parentId && isZone(node));
    if (zone === undefined) continue;
    const moved = clusterTileMoved(zone, tile.id, tile.position, places.get(zone.id) ?? sent(zone.id));
    if (moved === 'outside') continue;
    back.add(tile.id);
    if (moved !== null) places.set(zone.id, moved);
  }
  return { back, places };
}

/** `nodes` with the cluster `draft` is dragging by its label drawn moved, its tiles with it, the zone not laid out again. */
export function withClusterDraft(nodes: readonly BoardNode[], draft: ClusterDraft | null): readonly BoardNode[] {
  if (draft === null) return nodes;
  const zone = nodes.find((node): node is ZoneNodeType => node.id === draft.zoneId && isZone(node));
  const cluster = zone?.data.clusters?.clusters.find((each) => each.key === draft.key);
  if (zone === undefined || cluster === undefined) return nodes;
  const tiles = new Set(cluster.tiles.map((tile) => tile.key));
  return nodes.map((node): BoardNode => {
    if (node === zone) return { ...zone, data: { ...zone.data, clusters: { ...zone.data.clusters!, draft: { key: draft.key, dx: draft.dx, dy: draft.dy } } } };
    if (node.parentId !== zone.id || !tiles.has(node.id)) return node;
    return { ...node, position: { x: node.position.x + draft.dx, y: node.position.y + draft.dy } } as BoardNode;
  });
}

/** How to show an agent folded out of sight: its zone and stack, whether Done must be shown first, and what to bring into view. */
export interface Unfold {
  zoneId: string;
  key: string;
  /** Its stack or cluster is in Done, folded behind its one line. */
  showDone: boolean;
  /** On shelves, its stack is fanned out to show it; in clusters its tiles are already drawn once its cluster is. */
  fan: boolean;
  /** The part of the board (absolute) to bring into view: where it will be drawn (a stack's card down to its fanned tiles), or near enough. */
  rect: Rect;
}

/**
 * How to show the agent `sessionId` when it is folded out of sight in a zone laid out by status among `drawn`: into a
 * stack on shelves (fanned out to show it, Done shown first if that is where it is), or into a cluster folded into
 * Done. Undefined for an agent drawn as a tile, which is shown where it is. `tileHeight` is the room its tile takes.
 */
export function foldedStack(drawn: readonly BoardNode[], sessionId: string, tileHeight: number): Unfold | undefined {
  const tile = drawn.find((node) => node.id === tileNodeId('agent', sessionId));
  if (tile === undefined || tile.hidden !== true || tile.parentId === undefined) return undefined;
  const zone = drawn.find((node): node is ZoneNodeType => node.id === tile.parentId && isZone(node));
  if (zone === undefined) return undefined;
  const { shelves, clusters } = zone.data;
  const stack = shelves?.stacks.find((each) => each.members.includes(sessionId)) ?? clusters?.clusters.find((each) => each.members.includes(sessionId));
  if (stack === undefined) return undefined;
  if (shelves !== undefined) {
    // As wide as its tiles side by side, as they fan out.
    const across = stack.members.length * AGENT_TILE_SIZE.width + (stack.members.length - 1) * tileStep(zone.data.zone.spacing);
    // Folded into Done, it is shown under Done's line once Done is shown: near enough to bring into view.
    const box = stack.placed ? stack : shelves.doneLine;
    if (box === null) return undefined;
    const x = zone.position.x + shelves.origin.x + box.x;
    const y = zone.position.y + shelves.origin.y + box.y;
    // Down to its fanned tiles, below the shelves.
    const bottom = zone.position.y + shelves.origin.y + shelves.fanTop + tileHeight + (stack.placed ? 0 : 2 * CHIP_SIZE.height);
    return { zoneId: zone.id, key: stack.key, showDone: !stack.placed, fan: true, rect: { x, y, width: Math.max(box.width, across), height: Math.max(bottom - y, box.height) } };
  }
  // In clusters only Done's are folded, each keeping the place it is drawn at once Done is shown: bring that into view.
  if (stack.placed) return undefined;
  const origin = clusters?.origin ?? { x: 0, y: 0 };
  return { zoneId: zone.id, key: stack.key, showDone: true, fan: false, rect: { x: zone.position.x + origin.x + stack.x, y: zone.position.y + origin.y + stack.y, width: stack.width, height: stack.height } };
}
