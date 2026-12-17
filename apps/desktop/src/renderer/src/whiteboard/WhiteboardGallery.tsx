// A whiteboard for the visual specs: its sheet with every kind on it, narrow, empty, and as a tile shows it; its tab, its chip, and a tile with it.
import type { Agent, Whiteboard, WhiteboardChange, WhiteboardItem, WhiteboardItemKind, WhiteboardWho } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { AgentViewTabs } from '../board/agent-view/AgentViewTabs';
import { popUpRow, whiteboardTab } from '../board/agent-popup';
import { newStickyData } from '../board/items/StickyNode';
import { newShapeData, newTextData } from '../board/items/text-style';
import { PortholeTile } from '../board/PortholeTile';
import { galleryAgent } from '../board/TileGallery';
import { WhiteboardSheet } from './WhiteboardSheet';
import { createWhiteboardStore, type WhiteboardStore } from './whiteboard-store';
import { WhiteboardChip, WhiteboardStoreContext } from './whiteboards';

const AT = '2026-01-01T00:00:00.000Z';
const CHAT: Agent = { ...galleryAgent('running'), sessionId: 'whiteboard-chat', name: 'Checkout', huddleChat: true, subagents: [], pullRequests: [] };
const YOU: WhiteboardWho = { kind: 'user' };
const agent = (sessionId: string, name: string): WhiteboardWho => ({ kind: 'agent', sessionId, name, harness: 'claude', role: null });
const IMPLEMENTER = agent('whiteboard-implementer', 'Implementer');
const REVIEWER = agent('whiteboard-reviewer', 'Reviewer');
/** A time today, which is said without its day, so a shot is the same on any. */
const today = (hours: number, minutes: number): string => {
  const at = new Date();
  at.setHours(hours, minutes, 0, 0);
  return at.toISOString();
};

const whiteboard = (id: string, title: string, items: number): Whiteboard => ({
  id, title, huddle: CHAT.sessionId, itemId: null, items, change: 1, madeBy: YOU, createdAt: AT, updatedAt: AT, unplacedAt: null,
});

let z = 0;
const item = (id: string, kind: WhiteboardItemKind, [x, y, width, height]: [number, number, number, number], data: object): WhiteboardItem => ({
  id, kind, x, y, width, height, z: (z += 1), rotation: 0, parent: null, data: { ...data }, madeBy: YOU, madeAt: AT, changedBy: YOU, changedAt: AT, changed: 1, mark: null,
});
const line = (id: string, from: string, to: string, label: string) =>
  item(id, 'connector', [0, 0, 0, 0], {
    from: { id: from, side: 'right' }, to: { id: to, side: 'left' }, style: 'curved', startEnd: 'none', endEnd: 'arrow', dashed: false, color: null, label, startLabel: '', endLabel: '',
  });

const ITEMS = [
  item('section', 'section', [0, 0, 1200, 600], { title: 'Sketch', color: null }),
  item('title', 'text', [40, 60, 400, 40], { ...newTextData(), text: 'How an order is paid for' }),
  { ...item('later', 'section', [430, 285, 280, 70], { title: 'Later', color: null }), rotation: -4 },
  item('shop', 'shape', [40, 160, 200, 100], { ...newShapeData('rectangle'), text: 'Shop' }),
  item('payments', 'shape', [400, 160, 200, 100], { ...newShapeData('rectangle'), text: 'Payments' }),
  item('ledger', 'shape', [760, 150, 160, 120], { ...newShapeData('database'), text: 'Ledger' }),
  line('charge', 'shop', 'payments', 'charge'),
  line('record', 'payments', 'ledger', 'record'),
  item('note', 'sticky', [980, 60, 180, 140], { ...newStickyData(), text: 'What if it is charged twice? See [the docs](https://example.com)' }),
  item('ring', 'pen', [740, 274, 200, 20], { points: [[0, 10], [40, 2], [80, 14], [120, 4], [160, 16], [200, 6]], color: null, thickness: 3 }),
  item('chip', 'agent', [40, 300, 160, 32], { sessionId: CHAT.sessionId, name: CHAT.name }),
  // More text than its height holds, as an agent may draw it.
  item('long', 'shape', [980, 230, 180, 40], { ...newShapeData('rectangle'), text: 'Settled at the end of each day, after every refund is taken off' }),
  // Deleted by an agent as the user changed it, so it was put back.
  {
    ...item('back', 'sticky', [740, 340, 170, 30], { ...newStickyData(), text: 'Who retries?' }),
    mark: { what: 'removed' as const, by: { kind: 'agent' as const, sessionId: 'whiteboard-gone', name: 'Old reviewer', harness: 'claude' as const, role: null }, at: AT, change: 1 },
  },
  { ...item('gone', 'agent', [220, 300, 160, 32], { sessionId: 'whiteboard-gone', name: 'Old reviewer' }), rotation: -6 },
  item('mermaid', 'mermaid', [40, 380, 340, 160], { source: 'sequenceDiagram\n  Shop->>Payments: charge\n  Payments->>Ledger: record' }),
  item('markdown', 'markdown', [420, 380, 340, 160], { source: '## To settle\n\n- Who retries?\n- <b>Not markup</b>' }),
  item('code', 'code', [800, 380, 360, 160], { source: 'export const charge = (order) =>\n  pay(order.total);', language: 'ts', path: 'src/pay.ts', startLine: 1 }),
];
// Drawn between the three of them.
const DRAWN_BY: Record<string, WhiteboardWho> = { shop: IMPLEMENTER, payments: IMPLEMENTER, ledger: IMPLEMENTER, charge: IMPLEMENTER, record: IMPLEMENTER, mermaid: IMPLEMENTER, note: REVIEWER, long: REVIEWER, markdown: REVIEWER, code: REVIEWER };
const SIGNED = ITEMS.map((each) => ({ ...each, madeBy: DRAWN_BY[each.id] ?? YOU, madeAt: today(21, 4) }));

const change = (number: number, by: WhiteboardWho, what: 'added' | 'edited' | 'removed', touched: [id: string, kind: WhiteboardItemKind, name: string][], more: Partial<WhiteboardChange> = {}): WhiteboardChange => ({
  change: number, by, at: today(21, number), title: null, added: 0, edited: 0, removed: 0, [what]: touched.length,
  touched: touched.map(([id, kind, name]) => ({ id, what, kind, name })), kept: 0, undoes: null, undoneBy: null, undoable: true, ...more,
});
// Oldest first.
const CHANGES = [
  change(1, YOU, 'added', [['section', 'section', 'Sketch'], ['title', 'text', 'How an order is paid for']]),
  change(2, IMPLEMENTER, 'added', [['shop', 'shape', 'Shop'], ['payments', 'shape', 'Payments'], ['charge', 'connector', 'charge']]),
  change(3, REVIEWER, 'added', [['note', 'sticky', 'What if it is charged twice?']]),
  change(4, REVIEWER, 'added', [['lost', 'shape', 'Refunds']], { undoneBy: 5, undoable: false }),
  change(5, YOU, 'removed', [['lost', 'shape', 'Refunds']], { undoes: 4 }),
  change(6, YOU, 'added', [['ring', 'pen', '']]),
  change(7, REVIEWER, 'edited', [['markdown', 'markdown', 'To settle']]),
  change(8, IMPLEMENTER, 'added', [['ledger', 'shape', 'Ledger'], ['record', 'connector', 'record']]),
];
const DRAWN = whiteboard('gallery-drawn', 'Checkout flow', ITEMS.length);
const EMPTY = whiteboard('gallery-empty', 'Retry ideas', 0);
const LIST = [DRAWN, EMPTY];
const ON_TILE = [DRAWN];

// An agent writing on the drawn one for good: the real mark goes after a few seconds, and a shot may be later.
const STORE: WhiteboardStore = {
  ...createWhiteboardStore({
    list: () => Promise.resolve(LIST),
    read: (id) => Promise.resolve(id === DRAWN.id ? { whiteboard: DRAWN, items: SIGNED } : { whiteboard: EMPTY, items: [] }),
    history: (id) => Promise.resolve(id === DRAWN.id ? CHANGES.toReversed() : []),
    onChanged: () => () => {},
  }),
  ofHuddle: () => ON_TILE,
  writing: (id) => id === DRAWN.id,
};

const nothing = () => {};
const WIDE = { width: 1000, height: 560 };
const NARROW = { width: 480, height: 360 };

const Sheet = ({ of, size, testId, preview = false }: { of: Whiteboard; size: typeof WIDE; testId: string; preview?: boolean }) => (
  <div className="whiteboard-gallery-sheet" style={size} data-testid={testId}>
    <WhiteboardSheet id={of.id} agents={[CHAT]} onOpenAgent={nothing} onOpen={preview ? nothing : undefined} />
  </div>
);

export function WhiteboardGallery() {
  return (
    <WhiteboardStoreContext value={STORE}>
      <div className="whiteboard-gallery" data-testid="whiteboard-gallery">
        <div style={{ width: WIDE.width }} data-testid="whiteboard-tabs">
          <AgentViewTabs
            row={popUpRow(CHAT, [], [{ key: 'board', label: 'Board' }, ...LIST.map(({ id, title }) => ({ key: whiteboardTab(id), label: title }))], { everyHelper: true })}
            active={whiteboardTab(DRAWN.id)}
            from={CHAT.sessionId}
            nodeId={`agent:${CHAT.sessionId}`}
            views={[{ key: 'board', label: 'Board' }, ...LIST.map(({ id, title }) => ({ key: whiteboardTab(id), label: title }))]}
            open={['board', ...LIST.map(({ id }) => whiteboardTab(id))]}
            label="The huddle's views, chat and whiteboards"
            onSelect={nothing}
            onClose={nothing}
            onMove={nothing}
            onOpenWindow={nothing}
          />
        </div>
        <div className="whiteboard-gallery-chips" data-testid="whiteboard-chips">
          <WhiteboardChip list={[DRAWN]} open={nothing} />
          <WhiteboardChip list={[EMPTY]} open={nothing} />
          <WhiteboardChip list={LIST} open={nothing} />
          <WhiteboardChip list={[DRAWN]} open={nothing} compact />
        </div>
        <div style={AGENT_TILE_SIZE} data-testid="whiteboard-tile">
          <PortholeTile id={`agent:${CHAT.sessionId}`} selected={false} agent={CHAT} helpers={[]} />
        </div>
        <Sheet of={DRAWN} size={WIDE} testId="whiteboard-drawn" />
        <Sheet of={DRAWN} size={NARROW} testId="whiteboard-narrow" />
        <Sheet of={EMPTY} size={NARROW} testId="whiteboard-blank" />
        <Sheet of={DRAWN} size={NARROW} testId="whiteboard-preview" preview />
      </div>
    </WhiteboardStoreContext>
  );
}
