import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { TooltipProvider } from '../ui';
import { authorInks } from './sections';
import { BlockNode, SheetInksContext } from './SheetNodes';

const at = '2026-01-01T00:00:00.000Z';
const card = (kind: 'markdown' | 'code'): WhiteboardItem => {
  const by = { kind: 'agent', sessionId: 'a', name: 'Implementer', harness: 'claude', role: null } as const;
  return { id: kind, kind, x: 0, y: 0, width: 300, height: 200, rotation: 0, parent: null, z: 0, data: { source: 'a' }, madeBy: by, madeAt: at, changedBy: by, changedAt: at, changed: 1, mark: null } as unknown as WhiteboardItem;
};
const Block = BlockNode as unknown as ComponentType<Record<string, unknown>>;
const drawn = (item: WhiteboardItem, marks: boolean) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(ReactFlowProvider, null, createElement(SheetInksContext, { value: marks ? authorInks([item]) : undefined }, createElement(Block, { id: item.id, data: { item }, selected: false, dragging: false }))),
    ),
  );

describe("a card's author", () => {
  it('is a dot on its header while the marks are shown, and nowhere while they are off', () => {
    for (const kind of ['markdown', 'code'] as const) {
      expect(drawn(card(kind), true)).toContain('aria-label="By Implementer"');
      expect(drawn(card(kind), false)).not.toContain('whiteboard-card-author');
    }
  });
});
