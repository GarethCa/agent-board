// Which shortcut sheet the board's selection opens.
import type { Node } from '@xyflow/react';
import { isSheetCard, type SheetContext } from '../keys/cheat-sheet';
import { isItemNode } from './items/items';
import { isSessionTile } from './tiles';

/** The sheet for the one tile or card selected, if it has keys of its own; else the board's. */
export function selectionSheet(nodes: readonly Node[]): SheetContext {
  const [node, ...rest] = nodes;
  if (node === undefined || rest.length > 0) return 'board';
  if (isSessionTile(node)) return 'tile';
  if (!isItemNode(node)) return 'board';
  const { kind } = node.data.item;
  return isSheetCard(kind) ? kind : 'board';
}
