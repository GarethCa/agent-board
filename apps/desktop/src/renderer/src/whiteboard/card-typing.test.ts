// Typing in a card, over the sheet's own saves: what is sent, what is refused, and what one undo takes back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ITEM_DATA_BYTES } from '@agent-board/daemon/protocol';
import type { WhiteboardBlockData, WhiteboardChanged, WhiteboardItem, WhiteboardOp, WhiteboardView, WhiteboardWho } from '@agent-board/daemon/protocol';
import { createCardTyping } from './card-typing';
import { createSheetEditing, type SheetNews } from './sheet-editing';

const USER: WhiteboardWho = { kind: 'user' };
const ADA: WhiteboardWho = { kind: 'agent', sessionId: 'a1', name: 'Ada', harness: 'claude', role: null };
const AT = '2026-01-01T00:00:00.000Z';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const settled = () => vi.advanceTimersByTimeAsync(0);

/** A code card opened to be typed in, on a whiteboard that refuses a field another has changed since it was last seen, as the daemon does. */
function open(data: WhiteboardBlockData = { source: 'const a = 1;', path: 'old.ts', language: 'ts' }) {
  let change = 1;
  let card: WhiteboardItem | undefined = {
    id: 'c', kind: 'code', x: 0, y: 0, width: 100, height: 100, z: 1, rotation: 0, parent: null, data: { ...data }, madeBy: ADA, madeAt: AT, changedBy: ADA, changedAt: AT, changed: 1, mark: null,
  };
  const agents = new Map<string, number>();
  const past = new Map<number, WhiteboardItem | undefined>();
  const view = (): WhiteboardView => ({
    whiteboard: { id: 'w', title: 'Plan', huddle: 'h', itemId: null, items: 1, change, madeBy: USER, createdAt: AT, updatedAt: AT, unplacedAt: null },
    items: card === undefined ? [] : [card],
  });
  const done = (): WhiteboardChanged => ({ whiteboard: view().whiteboard, change, seen: change, items: [], removed: [], names: {}, kept: [], putBack: [], others: [], retitledBy: null, left: [], dropped: { changes: null, pictures: [] } });
  const write = (by: WhiteboardWho, next: WhiteboardItem | undefined) => {
    past.set(++change, card);
    card = next && { ...next, changed: change, changedBy: by };
  };
  const sent: WhiteboardOp[] = [];
  const news: SheetNews[] = [];
  const editing = createSheetEditing({
    id: 'w',
    api: {
      change: async (_id, [op], seen = 0) => {
        sent.push(op!);
        if (card === undefined) throw new Error('item c was removed by the user');
        if (op!.op === 'remove') write(USER, undefined);
        else if (op!.op === 'edit') {
          for (const field of Object.keys(op!.data ?? {})) if ((agents.get(field) ?? 0) > seen) throw new Error(`Ada changed the ${field} of item c in change ${agents.get(field)}, after the change you last read (${seen})`);
          write(USER, { ...card, data: { ...card.data, ...op!.data } });
        }
        return done();
      },
      undo: async (_id, number) => {
        write(USER, past.get(number));
        return done();
      },
      read: async () => view(),
    },
    show: () => {},
    unsay: () => {},
    say: (each) => news.push(each),
  });
  editing.take(view());
  editing.startTyping('c');
  const typing = createCardTyping({ data, save: (edit) => editing.write([{ op: 'edit', id: 'c', data: edit }]), remove: () => editing.abandon('c') });
  return {
    typing, sent, news, editing,
    /** Ada changes it meanwhile, and the sheet hears. */
    ada(fields: Partial<WhiteboardBlockData>) {
      write(ADA, { ...card!, data: { ...card!.data, ...fields } });
      for (const field of Object.keys(fields)) agents.set(field, change);
      editing.take(view());
    },
    data: () => card?.data,
  };
}

describe('typing in a card', () => {
  it('sends nothing for one opened and left, whatever another changed meanwhile', async () => {
    const { typing, ada, sent, data } = open();
    ada({ path: 'new.ts' });
    expect(typing.finish()).toBe(true);
    await settled();
    expect(sent).toEqual([]);
    expect(data()).toMatchObject({ path: 'new.ts' });
  });

  it('sends only the fields typed in, so another keeps what they changed', async () => {
    const { typing, ada, sent, data } = open();
    typing.type({ source: 'const a = 2;' });
    ada({ path: 'new.ts', language: 'js' });
    typing.finish();
    await settled();
    expect(sent).toEqual([{ op: 'edit', id: 'c', data: { source: 'const a = 2;' } }]);
    expect(data()).toMatchObject({ source: 'const a = 2;', path: 'new.ts', language: 'js' });
  });

  it('is refused, and offered again, when both changed the same field', async () => {
    const { typing, ada, news, data } = open();
    typing.type({ path: 'mine.ts' });
    ada({ path: 'adas.ts' });
    typing.finish();
    await settled();
    expect(data()).toMatchObject({ path: 'adas.ts' });
    expect(news[0]?.message).toContain('Ada changed the same thing');
    news[0]!.useMine!();
    await settled();
    expect(data()).toMatchObject({ path: 'mine.ts' });
  });

  it('is one undo, however many of its fields were typed in and saves they took', async () => {
    const { typing, sent, editing, data } = open();
    typing.type({ source: 'const a = 2;' });
    await vi.advanceTimersByTimeAsync(500);
    typing.type({ path: 'mine.ts' });
    typing.finish();
    await settled();
    expect(sent).toHaveLength(2);
    editing.undo();
    await settled();
    expect(data()).toEqual({ source: 'const a = 1;', path: 'old.ts', language: 'ts' });
  });

  it('saves nothing more of one emptied and left at once', async () => {
    const { typing, sent, news, data } = open({ source: 'x' });
    typing.type({ source: '' });
    expect(typing.finish()).toBe(false);
    typing.flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent.map(({ op }) => op)).toEqual(['remove']);
    expect(news).toEqual([]);
    expect(data()).toBeUndefined();
  });

  it('keeps one that has a path and no source yet', () => {
    expect(open({ source: '', path: 'src/a.ts' }).typing.finish()).toBe(true);
  });

  it('leaves out what would make it more than a card holds, and keeps the rest', async () => {
    const { typing, sent, news } = open();
    expect(typing.type({ source: 'const a = 2;' })).toBe(true);
    // Counted as it is kept: an accent is two bytes, a line break two.
    expect(typing.type({ source: 'é'.repeat(MAX_ITEM_DATA_BYTES / 2) })).toBe(false);
    expect(typing.type({ source: '\n'.repeat(MAX_ITEM_DATA_BYTES / 2) })).toBe(false);
    expect(typing.typed.source).toBe('const a = 2;');
    typing.finish();
    await settled();
    expect(sent).toEqual([{ op: 'edit', id: 'c', data: { source: 'const a = 2;' } }]);
    expect(news).toEqual([]);
  });

  it('can always be made shorter', () => {
    const full = 'x'.repeat(MAX_ITEM_DATA_BYTES - JSON.stringify({ source: '' }).length);
    expect(open({ source: full }).typing.type({ source: full.slice(1) })).toBe(true);
  });

  it('trims a path and a language, and leaves the first line as it was for what is no line number', async () => {
    const { typing, sent } = open({ source: 'x', path: 'src/a.ts', language: 'ts', startLine: 3 });
    typing.type({ path: ' src/a.ts ', language: 'ts ' });
    for (const startLine of ['', '0', '-4', '1.5', 'ten']) typing.type({ startLine });
    typing.flush();
    typing.type({ startLine: ' 41 ' });
    typing.finish();
    await settled();
    expect(sent).toEqual([{ op: 'edit', id: 'c', data: { startLine: 41 } }]);
  });
});
