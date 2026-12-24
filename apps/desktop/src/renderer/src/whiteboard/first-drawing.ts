import type { Rect, Size } from '../geometry';
import type { SheetEditing } from './sheet-editing';
import { firstDrawingBox, type AddedOp } from './sheet-drawing';

/** The Mermaid blocks added on this sheet whose first drawing is still to come: each is sized to fit it, once. */
export function createFirstDrawings(editing: Pick<SheetEditing, 'items' | 'amend'>) {
  const waiting = new Map<string, Rect>();
  return {
    added({ id, kind, x, y, width, height }: AddedOp): void {
      if (kind === 'mermaid') waiting.set(id, { x, y, width, height } as Rect); // What is drawn by hand has its box.
    },
    waits: (id: string): boolean => waiting.has(id),
    /** Block `id` is drawn, `chrome` being what of it is round the picture. One moved or resized by now is left alone. */
    drawn(id: string, picture: Size, chrome: Size): void {
      const added = waiting.get(id);
      if (added === undefined) return;
      waiting.delete(id);
      const block = editing.items().find((item) => item.id === id);
      if (block === undefined || block.x !== added.x || block.y !== added.y || block.width !== added.width || block.height !== added.height) return;
      const box = firstDrawingBox(block, picture, chrome);
      if (box !== undefined) editing.amend({ op: 'edit', id, ...box });
    },
  };
}

export type FirstDrawings = ReturnType<typeof createFirstDrawings>;
