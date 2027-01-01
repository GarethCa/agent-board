// A whiteboard for the visual specs: its sheet with every kind on it, narrow, empty, as a tile shows it, and framed on the board; one
// Mermaid block, and one turned into shapes; its tab, its chip, and a tile with it.
import { useEffect } from 'react';
import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
import type { Agent, Whiteboard, WhiteboardChange, WhiteboardItem, WhiteboardItemKind, WhiteboardWho } from '@agent-board/daemon/protocol';
import { WHITEBOARD_OBJECT_SIZE } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { AgentViewTabs } from '../board/agent-view/AgentViewTabs';
import { popUpRow, whiteboardTab } from '../board/agent-popup';
import { newStickyData } from '../board/items/StickyNode';
import { newShapeData, newTextData } from '../board/items/text-style';
import { QueueBoardContext } from '../board/items/queue-board';
import { frameLook, WHITEBOARD_MIN_SIZE } from '../board/items/whiteboard-frame';
import { WhiteboardFrame } from '../board/items/WhiteboardNode';
import { PortholeTile } from '../board/PortholeTile';
import { galleryAgent } from '../board/TileGallery';
import { PopoverPreview } from '../ui/Popover';
import { ExportButton } from './export/ExportMenu';
import { shownItems } from './mermaid-shapes';
import { AskBox } from './SheetStarts';
import { LeftBehindChoice } from './WhiteboardMoves';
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

const FLOW = 'flowchart LR\n  order[Order placed] --> paid{Paid?}\n  paid -->|yes| ship[Ship it]\n  paid -->|no| ask[Ask again]';
const FLOW_ITEMS = [item('flow', 'mermaid', [0, 0, 640, 360], { source: FLOW })];
const FLOW_DRAWN = whiteboard('gallery-mermaid', 'Order flow', FLOW_ITEMS.length);

// What another agent changed since they were made is counted as going back to Mermaid is asked.
const inPlace = (made: WhiteboardItem): WhiteboardItem => ({ ...made, parent: 'converted', madeAt: today(21, 4), changedBy: REVIEWER, changedAt: today(21, 30) });
const CONVERTED_ITEMS = [
  item('converted', 'mermaid', [0, 0, 640, 360], { source: 'flowchart LR\n  order[Order placed] --> pack[Pack it]\n  pack --> ship[Ship it]' }),
  inPlace(item('order', 'shape', [0, 130, 160, 80], { ...newShapeData('rectangle'), text: 'Order placed' })),
  inPlace(item('pack', 'shape', [230, 130, 160, 80], { ...newShapeData('rectangle'), text: 'Pack it' })),
  inPlace(item('ship', 'shape', [460, 130, 160, 80], { ...newShapeData('rectangle'), text: 'Ship it' })),
  inPlace(line('packed', 'order', 'pack', '')),
  inPlace(line('shipped', 'pack', 'ship', '')),
];
const CONVERTED = whiteboard('gallery-converted', 'Order shapes', shownItems(CONVERTED_ITEMS).length);

/** What is on each of them, by its id. */
const VIEWS = new Map([
  { whiteboard: DRAWN, items: SIGNED },
  { whiteboard: EMPTY, items: [] },
  { whiteboard: FLOW_DRAWN, items: FLOW_ITEMS },
  { whiteboard: CONVERTED, items: CONVERTED_ITEMS },
].map((view) => [view.whiteboard.id, view]));
const ON_TILE = [DRAWN];

// An agent writing on the drawn one for good: the real mark goes after a few seconds, and a shot may be later.
const STORE: WhiteboardStore = {
  ...createWhiteboardStore({
    list: () => Promise.resolve(LIST),
    read: (id) => Promise.resolve(VIEWS.get(id)!),
    history: (id) => Promise.resolve(id === DRAWN.id ? CHANGES.toReversed() : []),
    onChanged: () => () => {},
  }),
  ofHuddle: () => ON_TILE,
  writing: (id) => id === DRAWN.id,
};

const nothing = () => {};
/** The board the frames are on, for the name of the huddle one is a tab of. */
const BOARD = { agents: [CHAT], fedCrews: [], openAgent: nothing, openLink: nothing };
/** The same, its huddle's name a long one. */
const LONG_NAMED = { ...BOARD, agents: [{ ...CHAT, name: 'Checkout Implementer' }] };
const WIDE = { width: 1000, height: 560 };
const NARROW = { width: 480, height: 360 };
const ONE_BLOCK = { width: 760, height: 520 };

const Sheet = ({ of, size, testId, preview = false }: { of: Whiteboard; size: typeof WIDE; testId: string; preview?: boolean }) => (
  <div className="whiteboard-gallery-sheet" style={size} data-testid={testId}>
    <WhiteboardSheet id={of.id} agents={[CHAT]} onOpenAgent={nothing} onOpen={preview ? nothing : undefined} />
  </div>
);

/** One on the board, as the board draws it at `zoom`. */
const Frame = ({ of, testId, marks = false, zoom = 1, size = WHITEBOARD_OBJECT_SIZE, board = BOARD }: { of: Whiteboard; testId: string; marks?: boolean; zoom?: number; size?: typeof WIDE; board?: typeof BOARD }) => (
  <div style={{ width: size.width * zoom, height: size.height * zoom }} data-testid={testId}>
    <ReactFlowProvider>
      <ZoomedTo zoom={zoom} />
      <div style={{ ...size, transform: `scale(${zoom})`, transformOrigin: 'top left' }}>
        <QueueBoardContext value={board}>
          <WhiteboardFrame id={of.id} look={frameLook(zoom)} drawn={frameLook(zoom) !== 'icon'} marks={marks} onOpen={nothing} />
        </QueueBoardContext>
      </div>
    </ReactFlowProvider>
  </div>
);

/** Tells what is beside it that the board is at `zoom`: there is no canvas here to. */
function ZoomedTo({ zoom }: { zoom: number }) {
  const store = useStoreApi();
  useEffect(() => store.setState({ transform: [0, 0, zoom] }), [store, zoom]);
  return null;
}

export function WhiteboardGallery() {
  return (
    <WhiteboardStoreContext value={STORE}>
      <div className="whiteboard-gallery" data-testid="whiteboard-gallery">
        <div style={{ width: WIDE.width }} data-testid="whiteboard-tabs">
          <AgentViewTabs
            row={popUpRow(CHAT, [], [{ key: 'board', label: 'Board' }, ...LIST.map(({ id, title }) => ({ key: whiteboardTab(id), label: title }))], { everyHelper: true })}
            active={whiteboardTab(DRAWN.id)}
            from={CHAT.sessionId}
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
        <Sheet of={FLOW_DRAWN} size={ONE_BLOCK} testId="whiteboard-one-block" />
        <Sheet of={CONVERTED} size={NARROW} testId="whiteboard-converted" />
        <Frame of={DRAWN} testId="whiteboard-frame-full" />
        <Frame of={DRAWN} testId="whiteboard-frame-marks" marks />
        <Frame of={EMPTY} testId="whiteboard-frame-empty" />
        <Frame of={EMPTY} testId="whiteboard-frame-empty-least" size={WHITEBOARD_MIN_SIZE} />
        <Frame of={DRAWN} testId="whiteboard-frame-named" zoom={0.35} />
        <Frame of={DRAWN} testId="whiteboard-frame-icon" zoom={0.15} />
        <Frame of={DRAWN} testId="whiteboard-frame-slim" size={{ width: 360, height: 240 }} board={LONG_NAMED} />
        <Frame of={DRAWN} testId="whiteboard-frame-least" size={WHITEBOARD_MIN_SIZE} board={LONG_NAMED} />
        <div className="whiteboard-gallery-chips" data-testid="whiteboard-asking">
          <PopoverPreview aria-label="Ask an agent to draw">
            <AskBox offered={[CHAT]} to={CHAT} onTo={nothing} text="" onText={nothing} busy={false} error={undefined} onSend={nothing} />
          </PopoverPreview>
          <PopoverPreview aria-label="Ask an agent to draw, refused">
            <AskBox offered={[CHAT]} to={CHAT} onTo={nothing} text="How an order moves from cart to paid" onText={nothing} busy={false} error="Checkout has ended." onSend={nothing} />
          </PopoverPreview>
        </div>
        <div className="whiteboard-gallery-chips" data-testid="whiteboard-export">
          <ExportButton id={DRAWN.id} named />
        </div>
        <div style={{ width: NARROW.width }} data-testid="whiteboard-left-behind">
          <LeftBehindChoice list={[DRAWN]} drop={false} onDrop={nothing} />
          <LeftBehindChoice list={LIST} drop onDrop={nothing} />
        </div>
      </div>
    </WhiteboardStoreContext>
  );
}
