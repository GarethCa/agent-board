// A whiteboard's items as the sheet's canvas draws them: each a node, a connector an edge. The kinds the board has too
// are the board's own nodes. No React here, so it is unit-tested.
import type { Edge, Node } from '@xyflow/react';
import type { BoardItem, Connector, WhiteboardConnectorData, WhiteboardItem } from '@agent-board/daemon/protocol';
import { CONNECTOR_EDGE_PREFIX, connectorEdges } from '../board/connectors/endpoints';
import { ITEM_NODE_PREFIX, itemNode, type ItemNodeType } from '../board/items/items';

/** A kind only a whiteboard has. The three blocks share a node, as all show their source. */
export type SheetOnlyNode = Node<{ item: WhiteboardItem; editing?: boolean }, 'pen' | 'section' | 'agent' | 'block'>;
export type SheetNode = ItemNodeType | SheetOnlyNode;

export const nodeIdOf = (itemId: string): string => `${ITEM_NODE_PREFIX}${itemId}`;
export const edgeIdOf = (itemId: string): string => `${CONNECTOR_EDGE_PREFIX}${itemId}`;
/** Whether what React Flow draws as `drawnId`, a node or an edge, is one of the items `itemIds`. */
export const isDrawnOf = (drawnId: string, itemIds: readonly string[]): boolean => itemIds.some((id) => drawnId === nodeIdOf(id) || drawnId === edgeIdOf(id));

/** A section sits under everything in it, whenever it was made. */
const SECTION_Z = 0;
const ITEM_Z = 1;

/** The board's item that draws the same as `item`. */
const asBoardItem = (item: WhiteboardItem, kind: BoardItem['kind']): BoardItem => ({
  id: item.id,
  kind,
  zoneId: null,
  huddle: null,
  boardId: '',
  x: item.x,
  y: item.y,
  width: item.width,
  height: item.height,
  z: item.z,
  rotation: item.rotation,
  data: item.data,
  createdAt: item.madeAt,
  updatedAt: item.changedAt,
});

function nodeOf(item: WhiteboardItem): SheetNode | undefined {
  const { width, height } = item;
  const place = { id: nodeIdOf(item.id), position: { x: item.x, y: item.y }, width, height, measured: { width, height } };
  switch (item.kind) {
    case 'connector':
      return undefined;
    case 'shape':
    case 'sticky':
    case 'text':
    case 'image':
      return { ...itemNode(asBoardItem(item, item.kind)), ...place, zIndex: ITEM_Z };
    case 'section':
      return { ...place, type: 'section', data: { item }, zIndex: SECTION_Z };
    case 'pen':
    case 'agent':
      return { ...place, type: item.kind, data: { item }, zIndex: ITEM_Z };
    case 'mermaid':
    case 'markdown':
    case 'code':
      return { ...place, type: 'block', data: { item }, zIndex: ITEM_Z };
  }
}

function edgeOf(item: WhiteboardItem): Edge {
  const { from, to, ...look } = item.data as unknown as WhiteboardConnectorData;
  const ends = { from: { type: 'item', ...from }, to: { type: 'item', ...to } } as const;
  const connector: Connector = { id: item.id, ...look, ...ends, points: [], createdAt: item.madeAt, updatedAt: item.changedAt };
  return connectorEdges([connector], new Set([nodeIdOf(from.id), nodeIdOf(to.id)]), new Set())[0]!;
}

/** `make`, answering the same for the same item: an unchanged item is then not drawn again. */
function kept<T>(make: (item: WhiteboardItem) => T): (item: WhiteboardItem) => T {
  const made = new WeakMap<WhiteboardItem, { of: T }>();
  return (item) => {
    const known = made.get(item);
    if (known !== undefined) return known.of;
    const of = make(item);
    made.set(item, { of });
    return of;
  };
}
const keptNode = kept(nodeOf);
const keptEdge = kept(edgeOf);

/** Items as this window draws them, by id: `as`, in place of `of`, until that is changed. */
export type Fitted = ReadonlyMap<string, { of: WhiteboardItem; as: WhiteboardItem }>;

/** `fitted` with item `id` drawn in `box`, as a shape too short for its text asks to be; nothing is saved. */
export function withFit(fitted: Fitted, items: readonly WhiteboardItem[], id: string, box: Pick<WhiteboardItem, 'x' | 'y' | 'height'>): Fitted {
  const of = items.find((item) => item.id === id);
  return of === undefined ? fitted : new Map(fitted).set(id, { of, as: { ...of, ...box } });
}

export const fittedItems = (items: readonly WhiteboardItem[], fitted: Fitted): readonly WhiteboardItem[] =>
  items.map((item) => {
    const fit = fitted.get(item.id);
    return fit?.of === item ? fit.as : item;
  });

/** The nodes of `items`, in their order, lowest first. */
export const sheetNodes = (items: readonly WhiteboardItem[]): SheetNode[] => items.flatMap((item) => keptNode(item) ?? []);

/** The lines among `items` whose both ends are there too. */
export function sheetEdges(items: readonly WhiteboardItem[]): Edge[] {
  const drawn = new Set(items.filter((item) => item.kind !== 'connector').map((item) => nodeIdOf(item.id)));
  return items.filter((item) => item.kind === 'connector').map(keptEdge).filter((edge) => drawn.has(edge.source) && drawn.has(edge.target));
}

/** `edges`, each line that `rings` has an ink for, by its item's id, ringed in it. */
export const ringed = (edges: Edge[], rings: ReadonlyMap<string, string>): Edge[] =>
  rings.size === 0
    ? edges
    : edges.map((edge) => {
        const ring = rings.get(edge.id.slice(CONNECTOR_EDGE_PREFIX.length));
        return ring === undefined ? edge : { ...edge, data: { ...edge.data, ring } };
      });

/** Whether there is anything on it but empty sections. */
export const hasDrawing = (items: readonly WhiteboardItem[]): boolean => items.some((item) => item.kind !== 'section');

/** The path of a pen's stroke. One point alone is a line to itself, which round ends draw as a dot. */
export const penPath = (points: readonly (readonly [number, number])[]): string => {
  const [first] = points;
  if (first === undefined) return '';
  return `M${(points.length === 1 ? [first, first] : points).map(([x, y]) => `${x} ${y}`).join('L')}`;
};
