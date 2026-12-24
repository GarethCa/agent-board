// A whiteboard's Mermaid block turned into shapes, and back. Its shapes have the block as their `parent`: while there is
// one, they are drawn in place of the block, which keeps its source. No React here, so it is unit-tested.
import type { WhiteboardBlockData, WhiteboardConnectorData, WhiteboardItem, WhiteboardOp } from '@agent-board/daemon/protocol';
import { diagramCopy } from '../board/editing/clipboard';
import { boundsOf } from '../board/editing/snap';
import { authorName } from './sections';
import type { AddedOp } from './sheet-drawing';

const isLine = ({ kind }: WhiteboardItem) => kind === 'connector';
/** The shapes that stand in for block `blockId`. Only shapes do: anything else said to be made from it is drawn beside it. */
export const standIns = (items: readonly WhiteboardItem[], blockId: string) => items.filter(({ kind, parent }) => kind === 'shape' && parent === blockId);
const joins = (item: WhiteboardItem, ids: ReadonlySet<string>) => {
  if (!isLine(item)) return false;
  const { from, to } = item.data as unknown as WhiteboardConnectorData;
  return ids.has(from.id) || ids.has(to.id);
};

/** The Mermaid blocks among `items` that shapes stand in for. */
function convertedIn(items: readonly WhiteboardItem[]): ReadonlySet<string> {
  const parents = new Set(items.flatMap(({ kind, parent }) => (parent === null || kind !== 'shape' ? [] : [parent])));
  return new Set(items.flatMap(({ id, kind }) => (kind === 'mermaid' && parents.has(id) ? [id] : [])));
}

/**
 * `items` as they are drawn: without a block that shapes stand in for, or a line to it. One of `typedIn` is drawn in place
 * of its shapes until its typing ends.
 */
export function shownItems(items: readonly WhiteboardItem[], typedIn: readonly string[] = []): readonly WhiteboardItem[] {
  const converted = convertedIn(items);
  if (converted.size === 0) return items;
  const hidden = new Set([...converted].flatMap((id) => (typedIn.includes(id) ? standIns(items, id).map((shape) => shape.id) : [id])));
  return items.filter((item) => !hidden.has(item.id) && !joins(item, hidden));
}

/** The one block that shapes among `ids`, or the lines made with them, stand in for. */
export function blockBehind(items: readonly WhiteboardItem[], ids: readonly string[]): WhiteboardItem | undefined {
  const hidden = convertedIn(items);
  const parents = new Set(items.flatMap((item) => (item.parent !== null && hidden.has(item.parent) && ids.includes(item.id) && (isLine(item) || item.kind === 'shape') ? [item.parent] : [])));
  return parents.size === 1 ? items.find(({ id }) => parents.has(id)) : undefined;
}

/** What going back to block `blockId` loses, with how much of it someone else added or changed since the shapes were made. */
export function backWarning(items: readonly WhiteboardItem[], blockId: string): string {
  const made = standIns(items, blockId);
  const at = made.map(({ madeAt }) => madeAt).sort()[0] ?? '';
  const ids = new Set(made.map(({ id }) => id));
  const theirs = items.filter((item) => (ids.has(item.id) || joins(item, ids)) && item.changedBy.kind === 'agent' && item.changedAt > at);
  const lines = theirs.filter(isLine).length;
  const counted = [[theirs.length - lines, 'shape'] as const, [lines, 'line'] as const].flatMap(([count, what]) => (count === 0 ? [] : [`${count} ${what}${count === 1 ? '' : 's'}`]));
  const lost = 'Changes made to the shapes, and lines drawn to them, will be lost.';
  return counted.length === 0 ? lost : `${lost} That includes ${counted.join(' and ')} others added or changed.`;
}

/** Why a diagram is still hidden, behind the shapes `left` that someone else added or changed. */
export function stillShapes(left: readonly WhiteboardItem[]): string {
  const who = left.find(({ changedBy }) => changedBy.kind === 'agent') ?? left[0]!;
  const [what, stay, how] = left.length === 1 ? ['a shape', 'it stays', 'Pick it and press Back to Mermaid to remove it'] : [`${left.length} shapes`, 'they stay', 'Pick one and press Back to Mermaid to remove them'];
  return `${authorName(who.changedBy)} added or changed ${what} made from this Mermaid diagram, so ${stay}, in the diagram’s place. ${how}.`;
}

/** Why the shapes made from a diagram did not come back, when what an undo left, as the daemon says in `whys`, tells of it. */
export function stillApart(whys: readonly string[]): string | undefined {
  const [, who, did] = whys.map((why) => /can't come back: ((?:(?!can't come back: ).)*?) (changed the source of|made shapes from) item /.exec(why)).find((each) => each !== null) ?? [];
  if (who === undefined) return undefined;
  return did === 'made shapes from'
    ? `${who} has turned this Mermaid diagram into shapes since, so the ones made from it before did not come back.`
    : `${who} changed this Mermaid diagram since, so the shapes made from it before did not come back.`;
}

/**
 * What adds `block`'s diagram as shapes and lines, centred where the block is, and the lines of its source left out;
 * undefined for a kind of diagram that can't be read as shapes. Throws for a source too long to read.
 */
export function shapesFrom(block: WhiteboardItem): { ops: AddedOp[]; skipped: string[] } | undefined {
  const diagram = diagramCopy((block.data as unknown as WhiteboardBlockData).source, { known: true });
  const bounds = diagram && boundsOf(diagram.copy.items);
  if (diagram === undefined || bounds === undefined) return undefined;
  const by = { x: Math.round(block.x + (block.width - bounds.width) / 2 - bounds.x), y: Math.round(block.y + (block.height - bounds.height) / 2 - bounds.y) };
  const ids = new Map(diagram.copy.items.map(({ id }) => [id, crypto.randomUUID()]));
  const shapes = diagram.copy.items.map(({ id, x, y, width, height, data }): AddedOp => ({ op: 'add', kind: 'shape', id: ids.get(id)!, x: x + by.x, y: y + by.y, width, height, parent: block.id, data }));
  const lines = diagram.copy.connectors.map(({ from, to, style, startEnd, endEnd, dashed, color, label, startLabel, endLabel }): AddedOp => {
    const end = ({ id, side }: typeof from) => ({ id: ids.get(id)!, side });
    const data = { from: end(from), to: end(to), style, startEnd, endEnd, dashed, color, label, startLabel, endLabel };
    return { op: 'add', kind: 'connector', id: crypto.randomUUID(), parent: block.id, data };
  });
  return { ops: [...shapes, ...lines], skipped: diagram.skipped };
}

/** Lines first: what they join takes them with it, and there would be none to remove. */
const removing = (items: readonly WhiteboardItem[]): WhiteboardOp[] => [...items.filter(isLine), ...items.filter((item) => !isLine(item))].map(({ id }) => ({ op: 'remove', id }));

/** What puts block `blockId` back in place of its shapes, where they are now. The lines to a shape go with it. */
export function backToBlock(items: readonly WhiteboardItem[], blockId: string): WhiteboardOp[] {
  const block = items.find(({ id }) => id === blockId);
  const made = standIns(items, blockId);
  const bounds = boundsOf(made);
  if (block === undefined || bounds === undefined) return [];
  const x = Math.round(bounds.x + (bounds.width - block.width) / 2);
  const y = Math.round(bounds.y + (bounds.height - block.height) / 2);
  return [...removing(made), { op: 'edit', id: blockId, x, y }];
}

/** What removes `ids`, and the hidden blocks whose last shapes go with them, and so are drawn again. */
export function removalOf(items: readonly WhiteboardItem[], ids: readonly string[]): { ops: WhiteboardOp[]; emptied: string[] } {
  const going = new Set(ids);
  const emptied = [...convertedIn(items)].filter((block) => standIns(items, block).every(({ id }) => going.has(id)));
  return { ops: removing(items.filter(({ id }) => going.has(id))), emptied };
}
