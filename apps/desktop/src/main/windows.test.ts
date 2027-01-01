import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { WINDOW_IPC, type BoardRequest } from '../preload/api';
import { revealWindow } from './background';
import { fitPlace, registerWindowIpc } from './windows';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock('electron', () => ({
  app: { on: vi.fn() },
  BrowserWindow: {},
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  screen: {},
}));
vi.mock('./background', () => ({ revealWindow: vi.fn() }));

describe('asking a popped-out window for a tab', () => {
  it("tells that agent's window the tab, and the card to start it with", async () => {
    const send = vi.fn();
    const window = { on: vi.fn(), isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    registerWindowIpc({ open: () => window, view: { get: async () => null, set: async () => {} } as never, scale: { zoom: () => 1, openingSize: (size) => size }, board: () => undefined, openBoard: () => window });
    await handlers.get(WINDOW_IPC.popOut)!({}, { kind: 'session', id: 'coder', title: 'Coder' }, true);
    const ask = handlers.get(WINDOW_IPC.askReview)!;
    ask({}, 'coder', 'whiteboard:w1', 'markdown');
    expect(send.mock.calls).toEqual([[WINDOW_IPC.reviewAsked, 'whiteboard:w1', 'markdown']]);
    ask({}, 'someone else', 'whiteboard:w1', 'markdown');
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('asking the board for something from a popped-out window', () => {
  const target = { kind: 'session' as const, id: 'moss', title: 'Moss' };
  const registered = (open: boolean) => {
    const send = vi.fn();
    const window = { on: vi.fn(), isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    const openBoard = vi.fn(() => window);
    registerWindowIpc({ open: () => window, view: { get: async () => null, set: async () => {} } as never, scale: { zoom: () => 1, openingSize: (size) => size }, board: () => (open ? window : undefined), openBoard });
    vi.mocked(revealWindow).mockClear();
    return { send, openBoard, ask: (request: BoardRequest) => handlers.get(WINDOW_IPC.boardRequest)!({}, request), take: () => handlers.get(WINDOW_IPC.takeBoardRequest)!({}) };
  };

  it('brings its window forward for a tile, and leaves it where it is to follow a pick', () => {
    const { send, ask, take } = registered(true);
    ask({ kind: 'follow', target });
    expect(revealWindow).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(WINDOW_IPC.boardRequested);
    expect(take()).toEqual({ kind: 'follow', target });
    ask({ kind: 'tile', target });
    expect(revealWindow).toHaveBeenCalledTimes(1);
  });

  it('opens no closed window to follow a pick, which waits for it, and never in place of an ask that opened it', () => {
    const { openBoard, ask, take } = registered(false);
    ask({ kind: 'follow', target });
    expect(openBoard).not.toHaveBeenCalled();
    expect(take()).toEqual({ kind: 'follow', target });
    ask({ kind: 'zone', zoneId: 'z' });
    ask({ kind: 'follow', target });
    expect(openBoard).toHaveBeenCalledTimes(1);
    expect(take()).toEqual({ kind: 'zone', zoneId: 'z' });
  });
});

describe('fitPlace', () => {
  const area = { x: 0, y: 25, width: 1440, height: 875 };
  const size = { width: 960, height: 640 };

  it('puts the tab strip, near its start, under where the tab was let go', () => {
    expect(fitPlace({ x: 400, y: 300 }, size, area)).toEqual({ x: 280, y: 252, width: 960, height: 640 });
  });

  it('puts it there too with the page drawn larger, its strip further in', () => {
    expect(fitPlace({ x: 400, y: 300 }, { width: 600, height: 500 }, area, 2)).toEqual({ x: 160, y: 204, width: 600, height: 500 });
  });

  it('keeps the window on the display, at an edge or a corner', () => {
    expect(fitPlace({ x: 1430, y: 890 }, size, area)).toEqual({ x: 480, y: 260, width: 960, height: 640 });
    expect(fitPlace({ x: 10, y: 30 }, size, area)).toEqual({ x: 0, y: 25, width: 960, height: 640 });
  });

  it('keeps it on a display left of or above the main one', () => {
    expect(fitPlace({ x: -1000, y: -500 }, size, { x: -1920, y: -1080, width: 1920, height: 1080 })).toEqual({ x: -1120, y: -640, width: 960, height: 640 });
  });
});
