// A member expanded in place on a huddle's own board: one at a time, grown where it stands, the rest pushed aside by
// the same rules as the main board's. For the view only: nothing here is saved, and collapsing it puts every tile back
// where it was, but one moved by hand while it was open: that one stays where it was let go.
import type { Rect } from '../geometry';
import { roomFor } from './displace';

/** A node on a huddle's board, as far as making room goes: where it is and its size. */
interface Placed {
  id: string;
  position: { x: number; y: number };
  width?: number | undefined;
  height?: number | undefined;
  /** Being dragged: it stays under the pointer, and is moved aside only once it is let go. */
  dragging?: boolean | undefined;
}

const rectOf = (node: Placed): Rect => ({ ...node.position, width: node.width ?? 0, height: node.height ?? 0 });

/**
 * The huddle board's nodes with the member `expanded` (its node id) grown to `size`, its top-left kept, and the others
 * moved aside to make room; the nodes as they are with none expanded, or one no longer on the board. Only one member
 * is ever expanded: the others keep their own size.
 */
export function withMemberExpanded<N extends Placed>(nodes: readonly N[], expanded: string | undefined, size: { width: number; height: number }): N[] {
  const open = nodes.find((node) => node.id === expanded);
  if (open === undefined) return [...nodes];
  const compact = rectOf(open);
  const moves = roomFor(
    open.id,
    { compact, open: { ...compact, ...size } },
    nodes.filter((node) => node !== open && node.dragging !== true).map((node) => ({ id: node.id, rect: rectOf(node) })),
  );
  return nodes.map((node) => {
    if (node === open) return { ...node, ...size };
    const to = moves.get(node.id);
    return to === undefined ? node : { ...node, position: to };
  });
}

/**
 * Where an Esc is pressed: in a message box (with the text it holds), in any other field (a terminal, a search box), or
 * anywhere else on the board or the pop-up it is in.
 */
export type EscAt = { in: 'message-box'; text: string } | { in: 'field' } | { in: 'board' };

/**
 * What an Esc does on a huddle's board with a member expanded (`expanded`), one step a press: a message box holding text
 * is left first, the text kept; then the member collapses. A terminal or another field keeps its own Esc. With none
 * expanded it does nothing here, so the next Esc closes the pop-up or leaves the board.
 */
export function memberEsc(expanded: boolean, at: EscAt): 'leave-box' | 'collapse' | undefined {
  if (!expanded || at.in === 'field') return undefined;
  return at.in === 'message-box' && at.text !== '' ? 'leave-box' : 'collapse';
}
