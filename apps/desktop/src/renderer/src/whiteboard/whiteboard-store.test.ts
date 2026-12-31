import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Whiteboard, WhiteboardItem, WhiteboardView, WhiteboardWho } from '@agent-board/daemon/protocol';
import type { WhiteboardEvent } from '../../../preload/api';
import { createWhiteboardStore, WRITING_MS } from './whiteboard-store';

const USER: WhiteboardWho = { kind: 'user' };
const AGENT: WhiteboardWho = { kind: 'agent', sessionId: 'a1', name: 'Ada', harness: 'claude', role: null };
const AT = '2026-01-01T00:00:00.000Z';

const board = (id: string, fields: Partial<Whiteboard> = {}): Whiteboard => ({ id, title: id, huddle: 'h1', itemId: null, items: 0, change: 0, madeBy: USER, createdAt: AT, updatedAt: AT, unplacedAt: null, ...fields });
const note = (id: string, changed: number, text = id, z = 0): WhiteboardItem => ({
  id, kind: 'sticky', x: 0, y: 0, width: 100, height: 100, z, rotation: 0, parent: null, data: { text }, madeBy: USER, madeAt: AT, changedBy: USER, changedAt: AT, changed, mark: null,
});
const drew = (whiteboard: Whiteboard, change: number, items: WhiteboardItem[], removed: string[] = [], by: WhiteboardWho = USER): WhiteboardEvent => ({
  type: 'whiteboard.changed',
  whiteboard: { ...whiteboard, change },
  change: { change, by, at: AT, title: null, added: items.length, edited: 0, removed: removed.length, touched: [], kept: 0, undoes: null, undoneBy: null, undoable: true },
  items,
  removed,
});

/** A daemon whose answers come when the test says. */
function fakeApi() {
  const listeners = new Set<(event: WhiteboardEvent) => void>();
  const lists: PromiseWithResolvers<Whiteboard[]>[] = [];
  const reads: PromiseWithResolvers<WhiteboardView>[] = [];
  const waiting = <T,>(into: PromiseWithResolvers<T>[]) => {
    const answer = Promise.withResolvers<T>();
    into.push(answer);
    return answer.promise;
  };
  return {
    api: {
      list: () => waiting(lists),
      read: () => waiting(reads),
      history: () => Promise.resolve([]),
      onChanged: (listener: (event: WhiteboardEvent) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    lists,
    reads,
    listeners,
    tell: (event: WhiteboardEvent) => listeners.forEach((listener) => listener(event)),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('the whiteboards every window follows', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('gives a huddle its own whiteboards, oldest first, and the same list until one of them changes', async () => {
    const { api, lists, tell } = fakeApi();
    const store = createWhiteboardStore(api);
    store.subscribe(() => {});
    lists[0]!.resolve([board('b', { createdAt: '2026-01-02T00:00:00.000Z' }), board('a'), board('c', { huddle: 'h2' })]);
    await settle();
    const before = store.ofHuddle('h1');
    expect(before.map((each) => each.id)).toEqual(['a', 'b']);
    tell({ type: 'whiteboard.updated', whiteboard: board('c', { huddle: 'h2', title: 'Renamed' }) });
    expect(store.ofHuddle('h1')).toBe(before);
    tell({ type: 'whiteboard.updated', whiteboard: board('c') });
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['a', 'c', 'b']);
    tell({ type: 'whiteboard.removed', id: 'a' });
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['c', 'b']);
  });

  it('keeps what changed while the list was on its way', async () => {
    const { api, lists, tell } = fakeApi();
    const store = createWhiteboardStore(api);
    store.subscribe(() => {});
    tell({ type: 'whiteboard.updated', whiteboard: board('new') });
    tell({ type: 'whiteboard.removed', id: 'gone' });
    lists[0]!.resolve([board('gone')]);
    await settle();
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['new']);
  });

  it('says an agent is writing from its change until a while after its last, and never for the user', async () => {
    const { api, lists, tell } = fakeApi();
    const store = createWhiteboardStore(api);
    const heard = vi.fn();
    store.subscribe(heard);
    lists[0]!.resolve([board('a')]);
    await settle();
    tell(drew(board('a'), 1, [note('n', 1)]));
    expect(store.writing('a')).toBe(false);
    tell(drew(board('a'), 2, [note('n', 2)], [], AGENT));
    expect(store.writing('a')).toBe(true);
    vi.advanceTimersByTime(WRITING_MS - 1);
    tell(drew(board('a'), 3, [note('n', 3)], [], AGENT));
    vi.advanceTimersByTime(WRITING_MS - 1);
    expect(store.writing('a')).toBe(true);
    heard.mockClear();
    vi.advanceTimersByTime(1);
    expect(store.writing('a')).toBe(false);
    expect(heard).toHaveBeenCalledOnce();
  });

  it('lists again once the daemon is back, dropping one deleted meanwhile, and keeps what it had until then', async () => {
    const { api, lists, tell } = fakeApi();
    const store = createWhiteboardStore(api);
    store.subscribe(() => {});
    lists[0]!.resolve([board('a'), board('b')]);
    await settle();
    tell({ type: 'whiteboard.reset' });
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['a', 'b']);
    lists[1]!.resolve([board('b'), board('c')]);
    await settle();
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['b', 'c']);
  });

  it('says it has read the list only once it has come', async () => {
    const { api, lists } = fakeApi();
    const store = createWhiteboardStore(api);
    store.subscribe(() => {});
    expect(store.read()).toBe(false);
    lists[0]!.resolve([]);
    await settle();
    expect(store.read()).toBe(true);
  });

  it('asks for the list again at the next change after it could not be had', async () => {
    const { api, lists, tell } = fakeApi();
    const store = createWhiteboardStore(api);
    store.subscribe(() => {});
    lists[0]!.reject(new Error('no daemon'));
    await settle();
    tell({ type: 'whiteboard.updated', whiteboard: board('new') });
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['new']);
    lists[1]!.resolve([board('a')]);
    await settle();
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['a', 'new']);
  });

  it('takes the list asked for last, whichever answers first', async () => {
    const { api, lists, tell } = fakeApi();
    const store = createWhiteboardStore(api);
    store.subscribe(() => {});
    tell({ type: 'whiteboard.reset' });
    lists[1]!.resolve([board('now')]);
    await settle();
    lists[0]!.resolve([board('before')]);
    await settle();
    expect(store.ofHuddle('h1').map((each) => each.id)).toEqual(['now']);
  });

  it('stops listening with its last follower, and lists afresh for the next', async () => {
    const { api, lists, listeners } = fakeApi();
    const store = createWhiteboardStore(api);
    const stop = store.subscribe(() => {});
    lists[0]!.resolve([board('a')]);
    await settle();
    stop();
    expect(listeners.size).toBe(0);
    store.subscribe(() => {});
    lists[1]!.resolve([]);
    await settle();
    expect(store.ofHuddle('h1')).toEqual([]);
  });
});

describe('an open sheet', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  async function open(items: WhiteboardItem[] = [], change = 1) {
    const fake = fakeApi();
    const shown = vi.fn();
    const close = createWhiteboardStore(fake.api).follow('a', shown);
    fake.reads[0]!.resolve({ whiteboard: board('a', { change }), items });
    await settle();
    const now = () => shown.mock.lastCall![0] as { state: string; view?: WhiteboardView };
    return { ...fake, shown, close, now, ids: () => now().view!.items.map((item) => item.id) };
  }

  it('adds, changes and removes items as they are drawn, lowest first, leaving the rest the same objects', async () => {
    const low = note('low', 1, 'low', 0);
    const sheet = await open([low, note('high', 1, 'high', 5)]);
    sheet.tell(drew(board('a'), 2, [note('mid', 2, 'mid', 3)]));
    expect(sheet.ids()).toEqual(['low', 'mid', 'high']);
    expect(sheet.now().view!.items[0]).toBe(low);
    sheet.tell(drew(board('a'), 3, [note('mid', 3, 'moved', 9)], ['high']));
    expect(sheet.ids()).toEqual(['low', 'mid']);
    expect(sheet.now().view!.items[1]!.data.text).toBe('moved');
    sheet.tell(drew(board('b'), 4, [note('other', 4)]));
    expect(sheet.ids()).toEqual(['low', 'mid']);
  });

  it('keeps a changed item in its place among those as far up, as reading the sheet again would', async () => {
    const sheet = await open([note('1', 1), note('2', 1), note('3', 1)]);
    sheet.tell(drew(board('a'), 2, [note('new', 2), note('1', 2, 'moved')]));
    expect(sheet.ids()).toEqual(['1', '2', '3', 'new']);
    expect(sheet.now().view!.items[0]!.data.text).toBe('moved');
  });

  it('keeps a change heard before the sheet was read, and not one the read already had', async () => {
    const fake = fakeApi();
    const shown = vi.fn();
    createWhiteboardStore(fake.api).follow('a', shown);
    fake.tell(drew(board('a'), 4, [note('n', 4, 'old')]));
    fake.tell(drew(board('a'), 6, [note('late', 6)]));
    fake.reads[0]!.resolve({ whiteboard: board('a', { change: 5 }), items: [note('n', 5, 'new')] });
    await settle();
    const { view } = shown.mock.lastCall![0];
    expect(view.items.map((item: WhiteboardItem) => item.data.text)).toEqual(['new', 'late']);
  });

  it('reads the sheet again when it missed a change', async () => {
    const sheet = await open([note('n', 1)]);
    sheet.tell(drew(board('a'), 3, [note('third', 3)]));
    sheet.reads[1]!.resolve({ whiteboard: board('a', { change: 3 }), items: [note('second', 2), note('third', 3)] });
    await settle();
    expect(sheet.ids()).toEqual(['second', 'third']);
  });

  it('reads again when its details come from a change it has not heard, and takes them when they do not', async () => {
    const sheet = await open([note('n', 1)]);
    sheet.tell({ type: 'whiteboard.updated', whiteboard: board('a', { change: 1, title: 'Renamed' }) });
    expect(sheet.now().view!.whiteboard.title).toBe('Renamed');
    expect(sheet.reads).toHaveLength(1);
    sheet.tell({ type: 'whiteboard.updated', whiteboard: board('a', { change: 3 }) });
    expect(sheet.ids()).toEqual(['n']);
    sheet.reads[1]!.resolve({ whiteboard: board('a', { change: 3 }), items: [note('missed', 3)] });
    await settle();
    expect(sheet.ids()).toEqual(['missed']);
  });

  it('reads again once the daemon is back, keeping the sheet on show meanwhile', async () => {
    const sheet = await open([note('n', 1)]);
    sheet.shown.mockClear();
    sheet.tell({ type: 'whiteboard.reset' });
    expect(sheet.shown).not.toHaveBeenCalled();
    sheet.tell(drew(board('a'), 4, [note('heard', 4)]));
    sheet.reads[1]!.resolve({ whiteboard: board('a', { change: 3 }), items: [note('away', 3)] });
    await settle();
    expect(sheet.ids()).toEqual(['away', 'heard']);
  });

  it('keeps the sheet on show when it cannot be read again, and tries at the next change', async () => {
    const sheet = await open([note('n', 1)]);
    sheet.tell({ type: 'whiteboard.reset' });
    sheet.reads[1]!.reject(new Error('no daemon'));
    await settle();
    sheet.lists[0]!.reject(new Error('no daemon'));
    await settle();
    expect(sheet.now().state).toBe('open');
    // The next in line, but others may have been missed.
    sheet.tell(drew(board('a'), 2, [note('next', 2)]));
    sheet.reads[2]!.resolve({ whiteboard: board('a', { change: 2 }), items: [note('n', 1), note('next', 2)] });
    await settle();
    expect(sheet.ids()).toEqual(['n', 'next']);
  });

  it('opens after all at the reset that follows a first read that failed', async () => {
    const fake = fakeApi();
    const shown = vi.fn();
    createWhiteboardStore(fake.api).follow('a', shown);
    fake.reads[0]!.reject(new Error('no daemon'));
    await settle();
    expect(shown.mock.lastCall![0].state).toBe('failed');
    fake.tell({ type: 'whiteboard.reset' });
    fake.reads[1]!.resolve({ whiteboard: board('a'), items: [] });
    await settle();
    expect(shown.mock.lastCall![0].state).toBe('open');
  });

  it('says it has gone when it was deleted while the daemon was away', async () => {
    const sheet = await open([note('n', 1)]);
    sheet.tell({ type: 'whiteboard.reset' });
    sheet.reads[1]!.reject(new Error('no whiteboard a'));
    await settle();
    sheet.lists[0]!.resolve([board('b')]);
    await settle();
    expect(sheet.now().state).toBe('gone');
  });

  it('brings back an item removed and then edited by another', async () => {
    const sheet = await open([note('n', 1)]);
    sheet.tell(drew(board('a'), 2, [], ['n']));
    expect(sheet.ids()).toEqual([]);
    sheet.tell(drew(board('a'), 3, [note('n', 3, 'kept')], [], AGENT));
    expect(sheet.now().view!.items[0]!.data.text).toBe('kept');
  });

  it('says it has gone once deleted, and that it could not be read', async () => {
    const sheet = await open();
    sheet.tell({ type: 'whiteboard.removed', id: 'a' });
    expect(sheet.now().state).toBe('gone');
    const fake = fakeApi();
    const shown = vi.fn();
    createWhiteboardStore(fake.api).follow('a', shown);
    fake.reads[0]!.reject(new Error('no daemon'));
    await settle();
    expect(shown.mock.lastCall![0]).toEqual({ state: 'failed', reason: 'no daemon' });
  });

  it('shows nothing more once closed', async () => {
    const sheet = await open();
    sheet.close();
    sheet.shown.mockClear();
    sheet.tell(drew(board('a'), 2, [note('n', 2)]));
    expect(sheet.shown).not.toHaveBeenCalled();
  });
});
