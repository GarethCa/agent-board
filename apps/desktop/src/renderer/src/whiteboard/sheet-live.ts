// What the sheet's canvas is in the middle of: what is selected, being typed in, dragged or resized. None of it is
// saved; it is drawn over the items until what it comes to is. No React here, so it is unit-tested.
import type { NodeChange } from '@xyflow/react';
import type { WhiteboardItem, WhiteboardOp } from '@agent-board/daemon/protocol';
import { ITEM_NODE_PREFIX } from '../board/items/items';
import type { Rect } from '../geometry';
import { inSection } from './sections';
import type { SheetNode } from './sheet-nodes';

interface LiveNode {
  selected?: boolean;
  editing?: boolean;
  /** Where it is, and how big, while dragged, resized or typed in. */
  box?: Partial<Rect>;
}
/** By node id; a node with nothing under way is not in it. */
export type Live = ReadonlyMap<string, LiveNode>;
export const NOTHING_LIVE: Live = new Map();

export const itemIdOf = (nodeId: string): string => nodeId.slice(ITEM_NODE_PREFIX.length);
export const nodeIdOf = (itemId: string): string => `${ITEM_NODE_PREFIX}${itemId}`;

const under = (live: LiveNode): boolean => live.selected === true || live.editing === true || live.box !== undefined;

/** `live` with node `id` changed; the same one when nothing is different. */
function withNode(live: Live, id: string, patch: LiveNode): Live {
  const was = live.get(id) ?? {};
  const next = { ...was, ...patch };
  if (was.selected === next.selected && was.editing === next.editing && was.box === next.box) return live;
  const all = new Map(live);
  if (under(next)) all.set(id, next);
  else all.delete(id);
  return all;
}

/** Only `itemIds` selected, and the one `editing` typed in. */
export const onlySelected = (itemIds: readonly string[], editing?: string): Live =>
  new Map(itemIds.map((id) => [nodeIdOf(id), { selected: true, ...(id === editing && { editing: true }) }]));

export const selectedIds = (live: Live): string[] => [...live].flatMap(([id, { selected }]) => (selected === true ? [itemIdOf(id)] : []));
export const editingIds = (live: Live): string[] => [...live].flatMap(([id, { editing }]) => (editing === true ? [itemIdOf(id)] : []));

/** What is in `section`, and so goes with it: all but other sections, by their middles; a line goes with its ends. */
function inside(section: WhiteboardItem, items: readonly WhiteboardItem[]): WhiteboardItem[] {
  return inSection(section, items).filter((item) => item.kind !== 'section' && item.kind !== 'connector');
}

/**
 * `live` after `changes` from the canvas. A section dragged takes what is in it along. A node's own new size is taken
 * only while it is resized or typed in: what the canvas measures is not the item's.
 */
export function withChanges(live: Live, changes: readonly NodeChange<SheetNode>[], items: readonly WhiteboardItem[]): Live {
  for (const change of changes) {
    if (change.type === 'select') live = withNode(live, change.id, { selected: change.selected });
    else if (change.type === 'position' && change.position !== undefined) {
      const { x, y } = change.position;
      live = withNode(live, change.id, { box: { ...live.get(change.id)?.box, x, y } });
      const item = change.dragging === undefined ? undefined : items.find((each) => each.id === itemIdOf(change.id));
      if (item?.kind !== 'section') continue;
      for (const each of inside(item, items)) live = withNode(live, nodeIdOf(each.id), { box: { x: each.x + x - item.x, y: each.y + y - item.y } });
    } else if (change.type === 'dimensions' && change.resizing !== undefined) {
      // Let go: its new box has been saved by then.
      live = withNode(live, change.id, { box: change.resizing ? { ...live.get(change.id)?.box, ...change.dimensions } : undefined });
    } else if (change.type === 'replace') {
      const { data, position, width, height } = change.item;
      const editing = (data as { editing?: boolean }).editing === true;
      const size = { ...position, ...(width !== undefined && { width }), ...(height !== undefined && { height }) };
      live = withNode(live, change.id, { editing, box: editing ? size : undefined });
    }
  }
  return live;
}

/** Every drag and resize over: what is selected and typed in stays. */
export function withoutBoxes(live: Live): Live {
  for (const [id, { editing }] of live) if (editing !== true) live = withNode(live, id, { box: undefined });
  return live;
}

/**
 * What saves where a drag has left things: how far each went, from where it is `saved`. One drawn taller for its text is
 * not drawn from there.
 */
export function movesOf(live: Live, items: readonly WhiteboardItem[], saved: readonly WhiteboardItem[]): WhiteboardOp[] {
  const from = new Map(saved.map((item) => [item.id, item]));
  return items.flatMap((item): WhiteboardOp[] => {
    const node = live.get(nodeIdOf(item.id));
    const { x: left, y: top } = from.get(item.id) ?? item;
    const x = Math.round(left + (node?.box?.x ?? item.x) - item.x);
    const y = Math.round(top + (node?.box?.y ?? item.y) - item.y);
    return node?.editing === true || (x === Math.round(left) && y === Math.round(top)) ? [] : [{ op: 'edit', id: item.id, x, y }];
  });
}

/** `live` without what is no longer on the sheet. */
export function stillThere(live: Live, items: readonly WhiteboardItem[]): Live {
  const there = new Set(items.map((item) => nodeIdOf(item.id)));
  return [...live.keys()].every((id) => there.has(id)) ? live : new Map([...live].filter(([id]) => there.has(id)));
}

const drawnAs = new WeakMap<SheetNode, { live: LiveNode; node: SheetNode }>();

/** `nodes` as `live` has them. A node with nothing new under way stays the same object, so it isn't drawn again. */
export const liveNodes = (nodes: readonly SheetNode[], live: Live): SheetNode[] =>
  nodes.map((node) => {
    const now = live.get(node.id);
    if (now === undefined) return node;
    const known = drawnAs.get(node);
    if (known?.live === now) return known.node;
    const { x = node.position.x, y = node.position.y, width = node.width ?? 0, height = node.height ?? 0 } = now.box ?? {};
    const made = { ...node, selected: now.selected === true, position: { x, y }, width, height, measured: { width, height }, ...(now.editing === true && { data: { ...node.data, editing: true } }) } as SheetNode;
    drawnAs.set(node, { live: now, node: made });
    return made;
  });
