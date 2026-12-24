import { describe, expect, it, vi } from 'vitest';
import { MAX_WHITEBOARD_OPS } from '@agent-board/daemon/protocol';
import type { WhiteboardChanged, WhiteboardItem, WhiteboardOp, WhiteboardView, WhiteboardWho } from '@agent-board/daemon/protocol';
import { createFirstDrawings } from './first-drawing';
import { createSheetEditing, type SheetNews } from './sheet-editing';

const USER: WhiteboardWho = { kind: 'user' };
const ADA: WhiteboardWho = { kind: 'agent', sessionId: 'a1', name: 'Ada', harness: 'claude', role: null };
const AT = '2026-01-01T00:00:00.000Z';
const note = (id: string, fields: Partial<WhiteboardItem> = {}): WhiteboardItem => ({
  id, kind: 'sticky', x: 0, y: 0, width: 100, height: 100, z: 1, rotation: 0, parent: null, data: { text: id, color: null }, madeBy: USER, madeAt: AT, changedBy: USER, changedAt: AT, changed: 1, mark: null, ...fields,
});
const line = (id: string, from: string, to: string): WhiteboardItem => note(id, { kind: 'connector', data: { from: { id: from, side: 'right' }, to: { id: to, side: 'left' } } });
const view = (change: number, ...items: WhiteboardItem[]): WhiteboardView => ({
  whiteboard: { id: 'w', title: 'Plan', huddle: 'h', itemId: null, items: items.length, change, madeBy: USER, createdAt: AT, updatedAt: AT, unplacedAt: null },
  items,
});
const answer = (change: number | null, fields: Partial<WhiteboardChanged> = {}): WhiteboardChanged => ({
  whiteboard: view(change ?? 0).whiteboard, change, seen: change, items: [], removed: [], names: {}, kept: [], putBack: [], others: [], retitledBy: null, left: [], dropped: { changes: null, pictures: [] }, ...fields,
});
const tick = () => new Promise((done) => setTimeout(done));

function setup(...items: WhiteboardItem[]) {
  const calls: { call: string; ops?: WhiteboardOp[]; change?: number; seen?: number | undefined; reply: PromiseWithResolvers<WhiteboardChanged> }[] = [];
  const wait = (call: Omit<(typeof calls)[number], 'reply'>) => {
    const reply = Promise.withResolvers<WhiteboardChanged>();
    calls.push({ ...call, reply });
    return reply.promise;
  };
  const news: SheetNews[] = [];
  const show = vi.fn();
  const unsay = vi.fn();
  const reads: (WhiteboardView | Error)[] = [];
  const editing = createSheetEditing({
    id: 'w',
    api: {
      change: (_id, ops, seen) => wait({ call: 'change', ops, seen }), undo: (_id, change) => wait({ call: 'undo', change }),
      read: () => {
        const next = reads.shift()!;
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      },
    },
    show,
    unsay,
    pause: () => Promise.resolve(),
    say: (each) => news.push(each),
  });
  editing.take(view(1, ...items));
  const ids = () => editing.items().map((item) => item.id);
  const text = (id: string) => editing.items().find((item) => item.id === id)?.data.text;
  /** Answers the last call. */
  const reply = async (with_: WhiteboardChanged | Error) => {
    await tick();
    const last = calls.at(-1)!;
    if (with_ instanceof Error) last.reply.reject(with_);
    else last.reply.resolve(with_);
    await tick();
  };
  return { editing, calls, news, unsay, reads, show, ids, text, reply };
}
const say = (id: string, text: string): WhiteboardOp => ({ op: 'edit', id, data: { text } });
const DROPPED = new Error("Error invoking remote method 'whiteboard:change': Error: daemon connection closed");
const CLASH = new Error("Error invoking remote method 'whiteboard:change': Error: Ada changed the text of item a in change 2, after the change you last read (1). Nothing was changed: read it again");

describe('drawing on a whiteboard by hand', () => {
  it('shows what is drawn at once, and the same once the daemon has it', async () => {
    const { editing, calls, ids, text, reply } = setup(note('a'), note('b'));
    const [, b] = editing.items();
    editing.write([{ op: 'add', id: 'c', kind: 'sticky', x: 5, y: 6, width: 10, height: 10, data: { text: 'new' } }, say('a', 'mine')]);
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(text('a')).toBe('mine');
    expect(editing.items()[2]).toMatchObject({ x: 5, y: 6, z: 2, data: { text: 'new' } });
    expect(editing.items()[1]).toBe(b);
    await tick();
    expect(calls).toMatchObject([{ call: 'change', seen: 1 }]);
    // Heard of before the answer, or after: never twice, and never missing in between.
    editing.take(view(2, note('a', { data: { text: 'mine' } }), note('b'), note('c')));
    expect(ids()).toEqual(['a', 'b', 'c']);
    await reply(answer(2));
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(text('c')).toBe('c');
  });

  it('keeps showing it when the answer comes first', async () => {
    const { editing, text, reply } = setup(note('a'));
    editing.write([say('a', 'mine')]);
    await reply(answer(2));
    expect(text('a')).toBe('mine');
    editing.take(view(2, note('a', { data: { text: 'from the daemon' } })));
    expect(text('a')).toBe('from the daemon');
  });

  it('gives an item still being saved the same object again', () => {
    const { editing } = setup(note('a'));
    editing.write([say('a', 'mine')]);
    const before = editing.items()[0];
    editing.write([{ op: 'add', id: 'b', kind: 'sticky' }]);
    expect(editing.items()[0]).toBe(before);
  });

  it('takes the lines of a deleted item with it', () => {
    const { editing, ids } = setup(note('a'), note('b'), line('l', 'a', 'b'));
    editing.write([{ op: 'remove', id: 'a' }]);
    expect(ids()).toEqual(['b']);
  });

  it('saves one at a time, in order', async () => {
    const { editing, calls, reply } = setup(note('a'));
    editing.write([say('a', 'one')]);
    editing.write([say('a', 'two')]);
    await tick();
    expect(calls).toHaveLength(1);
    await reply(answer(2));
    expect(calls).toHaveLength(2);
  });

  it('takes away what could not be saved, says so, and drops what was drawn on it', async () => {
    const { editing, calls, ids, news, reply } = setup(note('a'));
    editing.write([{ op: 'add', id: 'c', kind: 'sticky' }]);
    editing.write([say('c', 'hello')]);
    editing.write([{ op: 'add', id: 'l', kind: 'connector', data: { from: { id: 'a', side: 'top' }, to: { id: 'c', side: 'top' } } }]);
    await reply(new Error('the whiteboard is full'));
    expect(ids()).toEqual(['a']);
    expect(news).toMatchObject([{ tone: 'error', message: 'Could not save what you drew: the whiteboard is full' }]);
    expect(calls).toHaveLength(1);
    expect(editing.undo()).toBe(false);
  });
});

describe('what the daemon refuses to save', () => {
  const FULL = new Error("Error invoking remote method 'whiteboard:change': Error: the whiteboard is full");

  it('is kept, the latest of it, and saved when the user tries again', async () => {
    const { editing, calls, news, text, unsay, reply } = setup(note('a'));
    editing.write([say('a', 'long')]);
    editing.write([say('a', 'longer')]);
    await reply(FULL);
    await reply(FULL);
    expect(text('a')).toBe('a');
    expect(news[0]!.about).toBe(news[1]!.about);
    news[1]!.tryAgain!();
    expect(text('a')).toBe('longer');
    expect(unsay).toHaveBeenCalledWith(news[1]!.about);
    await reply(answer(2));
    expect(calls.map((each) => each.ops)).toEqual([[say('a', 'long')], [say('a', 'longer')], [say('a', 'longer')]]);
    expect(news).toHaveLength(2);
  });

  it('is saved over nobody: what another changed meanwhile is told of first', async () => {
    const { editing, calls, news, reply } = setup(note('a'));
    editing.write([say('a', 'mine')]);
    await reply(FULL);
    editing.take(view(2, note('a', { changed: 2, changedBy: ADA })));
    news[0]!.tryAgain!();
    await reply(CLASH);
    expect(calls[1]).toMatchObject({ seen: 1, ops: [say('a', 'mine')] });
    expect(news[1]).toMatchObject({ message: 'Ada changed the same thing while you did, so yours was not saved.' });
    news[1]!.useMine!();
    await tick();
    expect(calls[2]).toMatchObject({ seen: 2, ops: [say('a', 'mine')] });
  });

  it('is no longer offered once something newer of the same is saved', async () => {
    const { editing, calls, news, unsay, reply } = setup(note('a'));
    editing.write([say('a', 'one')]);
    await reply(FULL);
    editing.write([say('a', 'two')]);
    await reply(answer(2));
    expect(unsay).toHaveBeenCalledWith(news[0]!.about);
    news[0]!.tryAgain!();
    await tick();
    expect(calls).toHaveLength(2);
  });

  it('is added again with what it was made with', async () => {
    const { editing, ids, news, reply } = setup(note('a'));
    editing.write([{ op: 'add', id: 'c', kind: 'sticky' }]);
    await reply(FULL);
    expect(ids()).toEqual(['a']);
    news[0]!.tryAgain!();
    await reply(answer(2));
    editing.write([say('c', 'hello')]);
    expect(ids()).toEqual(['a', 'c']);
  });
});

describe('a connection that drops as something is saved', () => {
  it('finds what was added there, undoes it as usual, and saves what is drawn on it next', async () => {
    const { editing, calls, news, reads, text, reply } = setup(note('a'));
    reads.push(view(2, note('a'), note('c', { changed: 2, data: { text: '' } })));
    editing.write([{ op: 'add', id: 'c', kind: 'sticky', data: { text: '' } }]);
    editing.write([say('c', 'hello')]);
    await reply(DROPPED);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ call: 'change', ops: [say('c', 'hello')] });
    await reply(answer(3));
    expect(text('c')).toBe('hello');
    expect(news).toEqual([]);
    editing.undo();
    await reply(answer(4));
    editing.undo();
    await reply(answer(5));
    expect(calls.slice(2)).toMatchObject([{ call: 'undo', change: 3 }, { call: 'undo', change: 2 }]);
  });

  it('keeps what did not get there, and sends it again once the daemon is back', async () => {
    const { editing, calls, news, unsay, reads, ids, reply } = setup(note('a'));
    reads.push(DROPPED, new Error('no agent-board daemon answered at /tmp/d.sock for 10 s (ECONNREFUSED)'), view(1, note('a')));
    editing.write([{ op: 'add', id: 'c', kind: 'sticky' }]);
    await reply(DROPPED);
    expect(ids()).toEqual(['a', 'c']);
    expect(calls.map((each) => each.ops)).toEqual([calls[0]!.ops, calls[0]!.ops]);
    expect(news).toMatchObject([{ about: 'away' }]);
    expect(unsay).toHaveBeenCalledWith('away');
    await reply(answer(2));
    expect(ids()).toEqual(['a', 'c']);
  });

  it('saves changes to one refused that the daemon has after all', async () => {
    const { editing, calls, reply } = setup();
    editing.write([{ op: 'add', id: 'c', kind: 'sticky' }]);
    await reply(new Error('it took too long'));
    editing.take(view(2, note('c')));
    editing.write([say('c', 'hello')]);
    await tick();
    expect(calls).toHaveLength(2);
  });

  it('does not take an earlier save it has not heard of yet for the one that dropped', async () => {
    const { editing, calls, reads, text, reply } = setup(note('a'));
    editing.write([say('a', 'one')]);
    await reply(answer(2));
    reads.push(view(2, note('a', { changed: 2, data: { text: 'one' } })));
    editing.write([say('a', 'two')]);
    await tick();
    await reply(DROPPED);
    expect(calls.slice(1).map((each) => each.ops)).toEqual([[say('a', 'two')], [say('a', 'two')]]);
    expect(text('a')).toBe('two');
  });

  it('says when what it saved can’t be undone, as someone else drew meanwhile', async () => {
    const { editing, news, reads, reply } = setup(note('a'));
    reads.push(view(3, note('b', { changed: 3, changedBy: ADA })));
    editing.write([{ op: 'remove', id: 'a' }]);
    await reply(DROPPED);
    expect(news).toEqual([{ tone: 'info', message: 'That was saved, but the connection dropped as it was, so it can’t be undone.' }]);
    expect(editing.undo()).toBe(false);
  });

  it('gives up on what drops the connection each time, says so, and saves what comes after', async () => {
    const { editing, calls, news, reads, text, reply } = setup(note('a'), note('b'));
    editing.write([say('a', 'too much')]);
    editing.write([say('b', 'next')]);
    for (let sends = 0; sends < 5; sends++) {
      reads.push(view(1, note('a'), note('b')));
      await reply(DROPPED);
    }
    expect(news).toMatchObject([{ tone: 'error', message: 'Could not save what you drew: daemon connection closed' }]);
    await reply(answer(2));
    expect(calls).toHaveLength(6);
    expect(calls[5]!.ops).toEqual([say('b', 'next')]);
    expect(text('b')).toBe('next');
  });

  it('does not delete twice', async () => {
    const { editing, calls, reads, ids, reply } = setup(note('a'));
    reads.push(view(2));
    editing.write([{ op: 'remove', id: 'a' }]);
    await reply(DROPPED);
    expect(ids()).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(editing.undo()).toBe(true);
    await tick();
    expect(calls[1]).toMatchObject({ call: 'undo', change: 2 });
  });
});

it('saves more at once than the daemon takes in parts, undone as one', async () => {
  const many = Array.from({ length: MAX_WHITEBOARD_OPS + 1 }, (_, at) => note(`n${at}`));
  const { editing, calls, ids, reply } = setup(...many);
  editing.write(many.map(({ id }) => ({ op: 'remove', id })));
  expect(ids()).toEqual([]);
  await reply(answer(2));
  await reply(answer(3));
  expect(calls.map((each) => each.ops?.length)).toEqual([MAX_WHITEBOARD_OPS, 1]);
  editing.undo();
  await reply(answer(4));
  await reply(answer(5));
  expect(calls.slice(2)).toMatchObject([{ call: 'undo', change: 3 }, { call: 'undo', change: 2 }]);
  expect(editing.undo()).toBe(false);
});

describe('an agent changing the same thing', () => {
  it('keeps the agent’s, says who, and saves the user’s when asked', async () => {
    const { editing, calls, news, text, reply } = setup(note('a'));
    editing.startTyping('a');
    editing.take(view(2, note('a', { data: { text: 'Ada’s' }, changed: 2, changedBy: ADA })));
    editing.write([say('a', 'mine')]);
    await tick();
    expect(calls[0]!.seen).toBe(1);
    await reply(CLASH);
    expect(text('a')).toBe('Ada’s');
    expect(news).toMatchObject([{ tone: 'error', message: 'Ada changed the same thing while you did, so yours was not saved.' }]);
    news[0]!.useMine!();
    expect(text('a')).toBe('mine');
    await tick();
    expect(calls[1]).toMatchObject({ ops: [say('a', 'mine')], seen: 2 });
    await reply(answer(3));
    editing.write([say('a', 'mine too')]);
    await tick();
    expect(calls[2]!.seen).toBe(2);
  });

  it('offers only the latest of several refused saves', async () => {
    const { editing, calls, news, text, reply } = setup(note('a'));
    editing.startTyping('a');
    editing.take(view(2, note('a', { data: { text: 'Ada’s' }, changed: 2, changedBy: ADA })));
    editing.write([say('a', 'he')]);
    editing.write([say('a', 'hello')]);
    await reply(CLASH);
    await reply(CLASH);
    expect(news.map((each) => each.about)).toEqual(['refused:a', 'refused:a']);
    news[1]!.useMine!();
    await reply(answer(3));
    news[0]!.useMine!();
    await tick();
    expect(calls).toHaveLength(3);
    expect(calls[2]!.ops).toEqual([say('a', 'hello')]);
    expect(text('a')).toBe('hello');
  });

  it('saves nothing the user gave up by closing its message', async () => {
    const { editing, calls, news, reply } = setup(note('a'));
    editing.write([say('a', 'my old words')]);
    await reply(CLASH);
    news[0]!.closed!();
    const red = { op: 'edit', id: 'a', data: { color: 'red' } } as const;
    editing.write([red]);
    await reply(CLASH);
    // Taking the offer closes its message first.
    news[1]!.closed!();
    news[1]!.useMine!();
    await tick();
    expect(calls).toHaveLength(3);
    expect(calls[2]!.ops).toEqual([red]);
  });

  it('puts the offer away once the same words are saved, and not for a move', async () => {
    const { editing, news, unsay, reply } = setup(note('a'));
    editing.write([say('a', 'mine')]);
    await reply(CLASH);
    editing.write([{ op: 'edit', id: 'a', x: 5 }]);
    await reply(answer(3));
    expect(unsay).not.toHaveBeenCalled();
    editing.write([say('a', 'newer')]);
    await reply(answer(4));
    expect(unsay).toHaveBeenCalledWith('refused:a');
    expect(news).toHaveLength(1);
  });

  it('asks again when it was changed since the user was told', async () => {
    const { editing, calls, news, reply } = setup(note('a'));
    editing.write([say('a', 'mine')]);
    await reply(CLASH);
    editing.take(view(7, note('a', { data: { text: 'Ada’s later words' }, changed: 7, changedBy: ADA })));
    news[0]!.useMine!();
    await tick();
    expect(calls[1]!.seen).toBe(2);
    await reply(new Error('Ada changed the text of item a in change 7, after the change you last read (2)'));
    expect(news).toHaveLength(2);
    news[1]!.useMine!();
    await tick();
    expect(calls[2]).toMatchObject({ ops: [say('a', 'mine')], seen: 7 });
  });

  it('says when a deleted item was kept, and when a changed one was put back', async () => {
    const { editing, news, ids, reply } = setup(note('a'));
    editing.write([{ op: 'remove', id: 'a' }]);
    await reply(answer(2, { kept: [{ id: 'a', item: note('a'), by: ADA, change: 1 }] }));
    editing.take(view(2, note('a')));
    expect(ids()).toEqual(['a']);
    editing.write([say('a', 'x')]);
    await reply(answer(3, { putBack: ['a'], items: [note('a', { mark: { what: 'removed', by: ADA, at: AT, change: 3 } })] }));
    expect(news.map((each) => each.message)).toEqual([
      'Ada changed that while you deleted it, so it was kept. Delete again to remove it.',
      'Ada deleted that while you changed it, so it was put back with your change.',
    ]);
  });
});

describe('undoing what was drawn by hand', () => {
  it('undoes the last step, and does it again', async () => {
    const { editing, calls, reply } = setup(note('a'));
    expect(editing.undo()).toBe(false);
    editing.write([say('a', 'one')]);
    await reply(answer(2));
    expect(editing.undo()).toBe(true);
    await reply(answer(3));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 2 });
    expect(editing.redo()).toBe(true);
    await reply(answer(4));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 3 });
    expect(editing.undo()).toBe(true);
    await reply(answer(5));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 4 });
  });

  it('undoes one typing as one step, its last save first, even while it is being saved', async () => {
    const { editing, calls, reply } = setup(note('a'));
    editing.startTyping('a');
    editing.write([say('a', 'o')]);
    editing.write([say('a', 'on')]);
    editing.stopTyping('a');
    expect(editing.undo()).toBe(true);
    expect(editing.undo()).toBe(false);
    for (const change of [2, 3, 4, 5]) await reply(answer(change));
    expect(calls.slice(2)).toMatchObject([{ call: 'undo', change: 3 }, { call: 'undo', change: 2 }]);
  });

  it('undoes any one change, and ⌘Z brings that back', async () => {
    const { editing, calls, reply } = setup(note('a'), note('b'));
    editing.write([say('a', 'one')]);
    await reply(answer(2));
    editing.write([say('b', 'two')]);
    await reply(answer(3));
    editing.undoOne(2, ['a']);
    await reply(answer(4));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 2 });
    editing.undo();
    await reply(answer(5));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 4 });
    editing.undo();
    await reply(answer(6));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 3 });
    // The first step's change was the one undone alone: nothing is left of it.
    expect(editing.undo()).toBe(false);
  });

  it('says why one change could not be undone, and keeps the step it was', async () => {
    const { editing, calls, news, reply } = setup(note('a'));
    editing.write([say('a', 'one')]);
    await reply(answer(2));
    editing.undoOne(2, ['a']);
    await reply(new Error('disk full'));
    expect(news.at(-1)).toMatchObject({ tone: 'error', message: 'Could not undo: disk full' });
    editing.undo();
    await reply(answer(3));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 2 });
    editing.undoOne(1, []);
    await reply(new Error('Change 1 has nothing left to undo'));
    expect(news.at(-1)!.message).toBe('That can’t be undone any more, as it has been changed since.');
  });

  it('leaves no step for text that was made and left blank', async () => {
    const { editing, reply } = setup();
    editing.write([{ op: 'add', id: 't', kind: 'text' }]);
    await reply(answer(2));
    editing.abandon('t');
    await reply(answer(3));
    expect(editing.items()).toEqual([]);
    expect(editing.undo()).toBe(false);
  });

  it('forgets one left blank after something else was drawn', async () => {
    const { editing, calls, reply } = setup(note('b'));
    editing.write([{ op: 'add', id: 't', kind: 'text' }]);
    await reply(answer(2));
    editing.write([say('b', 'other things')]);
    await reply(answer(3));
    editing.abandon('t');
    await reply(answer(4));
    editing.undo();
    await reply(answer(5));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 3 });
    expect(editing.undo()).toBe(false);
  });

  it('brings back text that had words once, when it is emptied later', async () => {
    const { editing, calls, reply } = setup(note('b'));
    editing.write([{ op: 'add', id: 't', kind: 'text' }]);
    await reply(answer(2));
    editing.startTyping('t');
    editing.write([say('t', 'a paragraph')]);
    await reply(answer(3));
    editing.stopTyping('t');
    editing.write([say('b', 'other things')]);
    await reply(answer(4));
    editing.abandon('t');
    await reply(answer(5));
    expect(editing.undo()).toBe(true);
    await tick();
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 5 });
  });

  it('keeps a step it could not ask for, with what is left of it', async () => {
    const { editing, calls, news, reply } = setup(note('a'));
    editing.startTyping('a');
    editing.write([say('a', 'o')]);
    editing.write([say('a', 'on')]);
    await reply(answer(2));
    await reply(answer(3));
    editing.stopTyping('a');
    editing.undo();
    await reply(answer(4));
    await reply(new Error('the disk is full'));
    expect(news).toMatchObject([{ tone: 'error' }]);
    expect(editing.undo()).toBe(true);
    await reply(answer(5));
    expect(calls.slice(2).map((each) => each.change)).toEqual([3, 2, 2]);
    expect(editing.undo()).toBe(false);
  });

  it('puts a step it could not undo back under what was drawn meanwhile', async () => {
    const { editing, calls, reply } = setup(note('a'), note('b'));
    editing.write([say('a', 'first')]);
    await reply(answer(2));
    editing.undo();
    editing.write([say('b', 'second')]);
    await reply(new Error('the disk is full'));
    await reply(answer(3));
    editing.undo();
    await reply(answer(4));
    editing.undo();
    await reply(answer(5));
    expect(calls.filter((each) => each.call === 'undo').map((each) => each.change)).toEqual([2, 3, 2]);
  });

  it('can do again what was undone as the connection dropped', async () => {
    const { editing, calls, news, reads, reply } = setup(note('a'));
    editing.write([say('a', 'mine')]);
    await reply(answer(2));
    reads.push(view(3, note('a')));
    editing.undo();
    await reply(DROPPED);
    await reply(new Error('change 2 was undone already, by change 3'));
    expect(news).toEqual([]);
    expect(editing.redo()).toBe(true);
    await reply(answer(4));
    expect(calls.slice(1).map((each) => each.change)).toEqual([2, 2, 3]);
  });

  it('goes on to a step’s older changes when its last has nothing left', async () => {
    const { editing, calls, news, reply } = setup(note('a'));
    editing.startTyping('a');
    editing.write([say('a', 'o')]);
    editing.write([say('a', 'on')]);
    await reply(answer(2));
    await reply(answer(3));
    editing.undo();
    await reply(new Error('change 3 was undone already, by change 4'));
    await reply(answer(5));
    expect(calls.slice(2).map((each) => each.change)).toEqual([3, 2]);
    expect(news).toEqual([{ tone: 'info', message: 'Not all of that was undone, as some of it has been changed since.' }]);
    expect(editing.redo()).toBe(true);
  });

  it('forgets what could be done again once something else is drawn', async () => {
    const { editing, reply } = setup(note('a'));
    editing.write([say('a', 'one')]);
    await reply(answer(2));
    editing.undo();
    await reply(answer(3));
    editing.write([say('a', 'two')]);
    expect(editing.redo()).toBe(false);
  });

  it('says in plain words when there is nothing left of it to undo', async () => {
    const { editing, news, reply } = setup(note('a'));
    editing.write([say('a', 'one')]);
    await reply(answer(2));
    editing.undo();
    await reply(new Error('nothing of change 2 is left to undo. item a was changed'));
    expect(news).toEqual([{ tone: 'info', message: 'That can’t be undone any more, as it has been changed since.' }]);
    expect(editing.redo()).toBe(false);
  });
});

describe('a new Mermaid block, when its first drawing lands', () => {
  const ADD = { op: 'add', id: 'm', kind: 'mermaid', x: 100, y: 100, width: 640, height: 360, data: { text: 'graph TD\n a' } } as const;
  const drawing = [{ width: 400, height: 500 }, { width: 20, height: 60 }] as const;
  const block = () => note('m', { kind: 'mermaid', x: 100, y: 100, width: 640, height: 360 });

  async function added() {
    const all = setup(note('a'));
    const first = createFirstDrawings(all.editing);
    all.editing.write([ADD]);
    first.added(ADD);
    await all.reply(answer(2));
    all.editing.take(view(2, note('a'), block()));
    const box = () => all.editing.items().find((item) => item.id === 'm');
    return { ...all, first, box };
  }

  it('is sized to fit it, once', async () => {
    const { first, box, calls, reply } = await added();
    first.drawn('m', ...drawing);
    expect(box()).toMatchObject({ width: 420, height: 560 });
    await reply(answer(3));
    first.drawn('m', { width: 900, height: 100 }, drawing[1]);
    await tick();
    expect(calls).toHaveLength(2);
  });

  it('is left alone when it was not added here', async () => {
    const { editing, calls } = setup(block());
    createFirstDrawings(editing).drawn('m', ...drawing);
    await tick();
    expect(calls).toEqual([]);
  });

  it('is left alone when it was moved before it drew', async () => {
    const { editing, first, box, reply } = await added();
    editing.write([{ op: 'edit', id: 'm', x: 300 }]);
    await reply(answer(3));
    first.drawn('m', ...drawing);
    expect(box()).toMatchObject({ x: 300, width: 640 });
  });

  it('is undone with its adding, though something was done in between', async () => {
    const { editing, first, calls, reply } = await added();
    editing.write([say('a', 'mine')]);
    await reply(answer(3));
    first.drawn('m', ...drawing);
    await reply(answer(4));
    editing.undo();
    await reply(answer(5));
    expect(calls.at(-1)).toMatchObject({ call: 'undo', change: 3 });
    editing.undo();
    await reply(answer(6));
    await reply(answer(7));
    expect(calls.slice(-2)).toMatchObject([{ change: 4 }, { change: 2 }]);
  });

  it('leaves what could be redone', async () => {
    const { editing, first, reply } = await added();
    editing.write([say('a', 'mine')]);
    await reply(answer(3));
    editing.undo();
    await reply(answer(4));
    first.drawn('m', ...drawing);
    await reply(answer(5));
    expect(editing.redo()).toBe(true);
  });
});

