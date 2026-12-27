import type { Node } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { selectionSheet } from './selection-sheet';

const node = (id: string, data: Record<string, unknown> = {}): Node => ({ id, position: { x: 0, y: 0 }, data });
const card = (kind: string) => node(`item:${kind}`, { item: { id: kind, kind } });

describe('the shortcut sheet a selection opens', () => {
  it("is the tile's for one agent or shell, and a card's own for one card with keys", () => {
    expect(selectionSheet([node('agent:a1')])).toBe('tile');
    expect(selectionSheet([node('shell:s1')])).toBe('tile');
    for (const kind of ['queue', 'todo', 'steps', 'whiteboard', 'simulator']) expect(selectionSheet([card(kind)]), kind).toBe(kind);
  });

  it("is the board's for nothing, for several, and for a card or zone with no keys of its own", () => {
    expect(selectionSheet([])).toBe('board');
    expect(selectionSheet([card('simulator'), card('queue')])).toBe('board');
    expect(selectionSheet([card('sticky')])).toBe('board');
    expect(selectionSheet([node('zone:z1', { zone: {} })])).toBe('board');
  });
});
