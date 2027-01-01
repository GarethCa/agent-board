import type { Node, NodeChange } from '@xyflow/react';
import { isItemNode } from './items/items';

/**
 * A whiteboard's frame being dragged by itself on the board, and whether Escape has called that off. React Flow says
 * nothing of a drag's end once the dragged node has gone, so it ends on `goneFrom` and on the next press too: kept past
 * its drag, it would take every Escape in the window.
 */
export function createFrameDrag() {
  let now: { nodeId: string; off: boolean } | undefined;
  return {
    /** Hears a drag of `dragged` begin: only a lone whiteboard's frame is one. */
    start(dragged: readonly Node[]): void {
      const [lone] = dragged;
      now = dragged.length === 1 && lone !== undefined && isItemNode(lone) && lone.data.item.kind === 'whiteboard' ? { nodeId: lone.id, off: false } : undefined;
    },
    isOn: (): boolean => now !== undefined,
    isOff: (): boolean => now?.off === true,
    /** Calls the drag off, for Escape: the node to put back, if one is dragged. */
    callOff(): string | undefined {
      if (now !== undefined) now.off = true;
      return now?.nodeId;
    },
    /** `changes`, but for where the pointer would take a frame whose drag is called off. */
    kept<N extends Node>(changes: NodeChange<N>[]): NodeChange<N>[] {
      const off = now?.off === true ? now.nodeId : undefined;
      if (off === undefined) return changes;
      return changes.map((change) => (change.type === 'position' && change.id === off ? { id: change.id, type: change.type, dragging: change.dragging } : change));
    },
    /** Ends it, let go or at the next press: the node to put back, if it was called off. */
    end(): string | undefined {
      const back = now?.off === true ? now.nodeId : undefined;
      now = undefined;
      return back;
    },
    /** Ends it if its frame is no longer among `nodes`; true if so. */
    goneFrom(nodes: readonly Node[]): boolean {
      if (now === undefined || nodes.some((node) => node.id === now?.nodeId)) return false;
      now = undefined;
      return true;
    },
  };
}
