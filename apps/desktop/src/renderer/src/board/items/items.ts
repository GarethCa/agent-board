import { createContext, useContext } from 'react';
import type { Node } from '@xyflow/react';
import {
  BOARD_ITEM_KINDS,
  type BoardItem,
  type BoardItemKind,
  type UpdateItemParams,
} from '@agent-board/daemon/protocol';
import type { ItemChange } from '../../../../preload/api';
import { centreOf, contains, rotatedBounds, type Rect } from '../../geometry';
import { completeShapeData } from './text-style';
import type { StageBoardView } from '../stage-boards';

export const ITEM_NODE_PREFIX = 'item:';

/** The selector of the element React Flow draws node `id` in. */
export const nodeSelector = (id: string) => `.react-flow__node[data-id="${CSS.escape(id)}"]`;

/** The element React Flow draws node `id` in, if it is on the page. */
export const nodeElement = (id: string) => document.querySelector<HTMLElement>(nodeSelector(id));

/** The node type that draws an item of a kind this app doesn't know (a newer app's) as a placeholder. */
export const UNKNOWN_ITEM_NODE_TYPE = `${ITEM_NODE_PREFIX}unknown-kind` as const;

/**
 * The React Flow node type of an item of `kind`: its kind under `item:`, apart from the board's own node types; or the
 * placeholder's.
 */
export type ItemNodeTypeName = `${typeof ITEM_NODE_PREFIX}${BoardItemKind}` | typeof UNKNOWN_ITEM_NODE_TYPE;
export const itemNodeType = (kind: BoardItemKind): ItemNodeTypeName => `${ITEM_NODE_PREFIX}${kind}`;

/** Whether this app knows `kind`. The daemon lists every item it has, a newer app's kinds too. */
export const isKnownItemKind = (kind: string): kind is BoardItemKind => (BOARD_ITEM_KINDS as readonly string[]).includes(kind);

/** The clocks a Spine zone's "+N" chip stands for: how many, and when each runs, in the order they were set aside. */
export interface MoreClocks {
  count: number;
  names: string[];
}

/**
 * A board item's node. `editing` opens it ready to type, as a note the user has just made is. `more` makes a clock its
 * zone's "+N" chip, standing for the clocks set aside. `stages` is a stage board's stages, as drawn (`withStageBoards`). Each kind has its own node type, so its own node component.
 */
export type ItemNodeType = Node<{ item: BoardItem; editing?: boolean; more?: MoreClocks; stages?: StageBoardView }, ItemNodeTypeName>;

/**
 * Items draw over zones (0) and tiles (1), except the kinds that frame things: a shape draws over its zone but under
 * the tiles, and so does a stage board, whose Doing tiles are drawn on it. Among themselves they keep the order of the
 * board's nodes: by `z`.
 */
const ITEM_Z_INDEX = 2;
const BELOW_TILES: readonly BoardItemKind[] = ['shape', 'stages'];

export const isItemNode = (node: Node): node is ItemNodeType => node.id.startsWith(ITEM_NODE_PREFIX);

export function itemNode(item: BoardItem): ItemNodeType {
  return {
    id: `${ITEM_NODE_PREFIX}${item.id}`,
    type: isKnownItemKind(item.kind) ? itemNodeType(item.kind) : UNKNOWN_ITEM_NODE_TYPE,
    ...(item.zoneId === null ? {} : { parentId: item.zoneId }),
    position: { x: item.x, y: item.y },
    width: item.width,
    height: item.height,
    data: { item },
    zIndex: BELOW_TILES.includes(item.kind) ? 0 : ITEM_Z_INDEX,
  };
}

/**
 * The board a copy made here says it is on until the daemon has saved it: the daemon puts it on a board, and the copy
 * it answers with takes this one's place. Never sent to the daemon.
 */
export const UNSAVED_BOARD = '';

/**
 * `nodes` with `item`'s node added, or updated, keeping what React Flow added to it (its selection, measurements). One
 * being dragged keeps its position: the drag's end saves it. An item in a zone the board doesn't have is left out, as
 * React Flow can't draw a child without its parent. Items stay in `z` order, the order they draw in.
 */
export function withItem<N extends Node>(nodes: N[], item: BoardItem): N[] {
  const id = `${ITEM_NODE_PREFIX}${item.id}`;
  const index = nodes.findIndex((node) => node.id === id);
  if (item.zoneId !== null && !nodes.some((node) => node.id === item.zoneId)) {
    return index < 0 ? nodes : nodes.toSpliced(index, 1);
  }
  const fresh = itemNode(item);
  if (index < 0) return inZOrder([...nodes, fresh as unknown as N]);
  const known = nodes[index]!;
  const node = {
    ...known,
    ...fresh,
    // Out of its zone, it must lose the one it had.
    parentId: fresh.parentId,
    position: known.dragging === true ? known.position : fresh.position,
    data: { ...known.data, item },
  };
  const updated = nodes.with(index, node as unknown as N);
  return (known as unknown as ItemNodeType).data.item.z === item.z ? updated : inZOrder(updated);
}

/** `nodes` with the item's node `id` drawn at the place it is saved at, which may have changed as it was dragged. */
export const backInPlace = <N extends Node>(nodes: N[], id: string): N[] =>
  nodes.map((node) => (node.id === id && isItemNode(node) ? { ...node, position: { x: node.data.item.x, y: node.data.item.y } } : node));

/**
 * `nodes` with the items sorted by `z` among the places items take, everything else where it was. Every item's place
 * comes after every zone's (new zones go first, items last), so a zone still comes before the items in it.
 */
function inZOrder<N extends Node>(nodes: N[]): N[] {
  const places: number[] = [];
  nodes.forEach((node, index) => {
    if (isItemNode(node)) places.push(index);
  });
  const z = (index: number) => (nodes[index] as unknown as ItemNodeType).data.item.z;
  const sorted = places.toSorted((a, b) => z(a) - z(b));
  if (sorted.every((from, at) => from === places[at])) return nodes;
  const out = [...nodes];
  sorted.forEach((from, at) => {
    out[places[at]!] = nodes[from]!;
  });
  return out;
}

/**
 * What `node`, drawn at `rect` unrotated, takes up on the board: for a rotated item, the upright box round it, which
 * is what lays things out round it (snapping, the selection box, making room round an expanded tile); otherwise `rect`.
 */
export function boundsOnBoard(node: Node, rect: Rect): Rect {
  return isItemNode(node) ? rotatedBounds(rect, node.data.item.rotation) : rect;
}

/**
 * `nodes`, the items of one board, with `change` applied: the main board's (`huddle` null) or a huddle's own board's
 * (its chat's session id). An item on another board is not drawn here, and one moved to another board leaves this one.
 */
export function withItemChange<N extends Node>(nodes: N[], change: ItemChange, huddle: string | null = null): N[] {
  if (change.type === 'item.updated' && (typeof change.item.huddle === 'string' ? change.item.huddle : null) === huddle) return withItem(nodes, change.item);
  return withoutItem(nodes, change.type === 'item.updated' ? change.item.id : change.id);
}

export function withoutItem<N extends Node>(nodes: N[], id: string): N[] {
  return nodes.filter((node) => node.id !== `${ITEM_NODE_PREFIX}${id}`);
}

/**
 * Where an item with its top-left at board position `at` belongs: in the zone its centre is over (the one drawn on
 * top, later in `zones`, where they overlap), at a position relative to it; or on the board itself.
 */
export function placeOnBoard(
  at: { x: number; y: number },
  size: { width: number; height: number },
  zones: readonly (Rect & { id: string })[],
): { zoneId: string | null; x: number; y: number } {
  const centre = centreOf({ ...at, ...size });
  const zone = zones.findLast((z) => contains(z, centre));
  return zone === undefined ? { zoneId: null, ...at } : { zoneId: zone.id, x: at.x - zone.x, y: at.y - zone.y };
}

/** What an item's node can ask the board to do. */
export interface ItemActions {
  /**
   * Saves a change to the item, showing it at once. Changes with the same `coalesce` key made close together undo as
   * one, as the saves of one typing do. A `silent` one is not an undo step: a change the board made by itself, such as
   * growing a shape to fit its text.
   */
  update(params: UpdateItemParams, coalesce?: string, options?: { silent?: boolean }): void;
  /**
   * Deletes the item, which can be undone. One `abandoned` as it was made, such as a text item left empty, takes its
   * making out of the undo history instead.
   */
  remove(id: string, options?: { abandoned?: boolean }): void;
  /** Opens a link from the item in the browser. */
  openLink(url: string): void;
  /** `update` only draws a change here and saves nothing, so a shape fits its text in every window, not just the one in front. */
  drawsOnly?: boolean;
}

/**
 * Whether several objects are selected: an item's own bar and resize handles then stay hidden, as the selection is
 * edited as one, from its context menu.
 */
export const SeveralSelectedContext = createContext(false);

/** Whether an item's own bar and resize handles show: it is selected, and on its own. */
export function useOnlySelected(selected: boolean | undefined): boolean {
  // Read first: a `&&` before it would skip the hook whenever nothing is selected, changing the hooks a node calls as it is picked.
  const several = useContext(SeveralSelectedContext);
  return selected === true && !several;
}

export const ItemActionsContext = createContext<ItemActions>({
  update: () => {},
  remove: () => {},
  openLink: () => {},
});

/**
 * The data an undo or redo puts back for `item`, as it was: a shape's in full, and an agent note with its size mark
 * cleared unless it was set. A steps card's answers, ticks, steps and Send are the daemon's, changed only through its
 * steps methods, so an undo puts back its fold alone, never a copy of what it said before; a to-do list's lines are the
 * daemon's the same way, and an undo puts back its fold alone. A crew card's is its crew's
 * own, written by the daemon: an undo names the crew and puts back its `tiles` alone. A queue's always says
 * whether it is folded: one never folded has nothing saved of it, and may have been folded since, its size with it.
 */
export function restoredData(item: BoardItem): Record<string, unknown> {
  if (item.kind === 'shape') return completeShapeData(item.data);
  if (item.kind === 'agent-note') return { userSized: false, ...item.data };
  if (item.kind === 'steps') return { collapsed: item.data.collapsed === true };
  if (item.kind === 'todo') return { folded: item.data.folded === true };
  if (item.kind === 'queue') return { ...item.data, folded: item.data.folded === true };
  if (item.kind === 'crew') return { crewId: item.data.crewId, tiles: item.data.tiles === true };
  return item.data;
}

/**
 * The update that puts `item` back as it was, for undo and redo. An item of a kind this app doesn't know goes back
 * without its data, which it can't change: the daemon refuses that, and the data is as it was anyway.
 */
export function restoredUpdate(item: BoardItem): UpdateItemParams {
  const { id, zoneId, x, y, width, height, z, rotation } = item;
  const place = { id, zoneId, x, y, width, height, z, rotation };
  return isKnownItemKind(item.kind) ? { ...place, data: restoredData(item) } : place;
}
