import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Board, BoardsChangedEvent } from '@agent-board/daemon/protocol';
import { currentBoardStore } from './use-current-board';

const board = (id: string, position: number): Board => ({ id, name: id, position }) as Board;
const A = board('brd_a', 0);
const B = board('brd_b', 1);

/** A daemon's boards and view state, as the preload hands them on. */
function fakeApi(view: Record<string, unknown>, boards: Board[] = [A, B]) {
  let changed: ((change: BoardsChangedEvent) => void) | undefined;
  const set = vi.fn(async (key: string, value: unknown) => {
    view[key] = value;
  });
  const api = {
    boards: {
      list: async () => boards,
      open: async (id: string) => {
        view.lastBoard = id;
        changed?.({ type: 'boards.changed', boards });
        return boards.find((b) => b.id === id)!;
      },
      onChanged: (listener: (change: BoardsChangedEvent) => void) => {
        changed = listener;
        return () => (changed = undefined);
      },
    },
    view: { get: async (key: string) => view[key] ?? null, set },
  };
  return { api: api as unknown as Parameters<typeof currentBoardStore>[0], set, change: () => changed?.({ type: 'boards.changed', boards }) };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('currentBoardStore', () => {
  it('opens on the board last used, with its own camera', async () => {
    const { api } = fakeApi({ lastBoard: 'brd_b', 'camera:brd_a': { x: 1, y: 1, zoom: 1 }, 'camera:brd_b': { x: 2, y: 3, zoom: 0.5 } });
    const store = currentBoardStore(api);
    expect(store.get().ready).toBe(false);
    store.start();
    await settle();
    expect(store.get()).toMatchObject({ ready: true, board: { id: 'brd_b' }, camera: { x: 2, y: 3, zoom: 0.5 } });
  });

  it('fits a board whose camera was never saved', async () => {
    const { api } = fakeApi({});
    const store = currentBoardStore(api);
    store.start();
    await settle();
    expect(store.get().board?.id).toBe('brd_a');
    expect(store.get().camera).toBeUndefined();
  });

  it("switches when a board is opened, saving the old board's camera to its key first", async () => {
    const { api, set } = fakeApi({ 'camera:brd_b': { x: 9, y: 9, zoom: 2 } });
    const store = currentBoardStore(api);
    store.start();
    await settle();
    store.saveCamera({ x: 5, y: 6, zoom: 1 });
    await store.open('brd_b');
    await settle();
    expect(set).toHaveBeenCalledWith('camera:brd_a', { x: 5, y: 6, zoom: 1 });
    expect(store.get()).toMatchObject({ board: { id: 'brd_b' }, camera: { x: 9, y: 9, zoom: 2 } });
    store.saveCamera({ x: 7, y: 7, zoom: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(set).toHaveBeenLastCalledWith('camera:brd_b', { x: 7, y: 7, zoom: 1 });
  });

  it('keeps the camera when the list changes without a switch', async () => {
    const view: Record<string, unknown> = { 'camera:brd_a': { x: 1, y: 2, zoom: 1 } };
    const { api, change } = fakeApi(view);
    const store = currentBoardStore(api);
    store.start();
    await settle();
    view['camera:brd_a'] = { x: 100, y: 100, zoom: 1 };
    change();
    await settle();
    expect(store.get().camera).toEqual({ x: 1, y: 2, zoom: 1 });
  });

  it('lets a newer switch win over an older one still reading', async () => {
    const view: Record<string, unknown> = {};
    const { api, change } = fakeApi(view);
    const store = currentBoardStore(api);
    store.start();
    await settle();
    view.lastBoard = 'brd_b';
    change();
    view.lastBoard = 'brd_a';
    change();
    await settle();
    expect(store.get().board?.id).toBe('brd_a');
  });
});
