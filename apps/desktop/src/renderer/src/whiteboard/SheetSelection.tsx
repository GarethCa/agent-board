import { useStore, type ReactFlowState } from '@xyflow/react';
import { kindOf, SelectionFrame, selectionLabel, type SelectedKind } from '../board/editing/SelectionOverlays';
import { boundsOf } from '../board/editing/snap';
import { boundsOnBoard } from '../board/items/items';
import type { Rect } from '../geometry';

const SHEET_KINDS: Readonly<Record<string, SelectedKind>> = { pen: 'pen', section: 'section', agent: 'chip', block: 'block' };

interface Picked extends Rect {
  label: string;
}

/** The box round what is picked, once that is two things or more. Its lines count, but only show by their own glow. */
export function pickedBox({ nodeLookup, edges }: Pick<ReactFlowState, 'nodeLookup' | 'edges'>): Picked | undefined {
  const nodes = [...nodeLookup.values()].filter((node) => node.selected === true);
  const lines = edges.filter((edge) => edge.selected === true);
  if (nodes.length + lines.length < 2) return undefined;
  const bounds = boundsOf(nodes.map((node) => boundsOnBoard(node, { ...node.internals.positionAbsolute, width: node.measured.width ?? 0, height: node.measured.height ?? 0 })));
  if (bounds === undefined) return undefined;
  const kinds = [...nodes.flatMap((node) => SHEET_KINDS[node.type ?? ''] ?? kindOf(node.id, node.type) ?? []), ...lines.map(() => 'line' as const)];
  return { ...bounds, label: selectionLabel(kinds) };
}

const sameBox = (a: Picked | undefined, b: Picked | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.label === b.label);

/** Round several things picked on a sheet, as on the board: what Delete and the arrow keys act on. */
export function SheetSelection() {
  const box = useStore(pickedBox, sameBox);
  return box === undefined ? null : <SelectionFrame box={box} label={box.label} />;
}
