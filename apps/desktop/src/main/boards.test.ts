import { describe, expect, it, vi } from 'vitest';
import { DaemonRpcError, type DaemonLink } from '@agent-board/daemon/client';
import { BOARDS_ERROR } from '@agent-board/daemon/protocol';
import { BOARD_IPC } from '../preload/api';

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { getAllWindows: () => [] },
}));

const { registerBoardIpc } = await import('./boards');

/** Registers the board IPC on a daemon whose `boards.undoMove` answers with `answer`, and returns its undo handler. */
function undoMoveWith(answer: () => Promise<unknown>) {
  const daemon = { call: vi.fn(answer), onEvent: () => () => undefined, onConnected: () => () => undefined } as unknown as DaemonLink;
  registerBoardIpc(daemon);
  const undo = handlers.get(BOARD_IPC.undoMove)!;
  return (token: string) => undo({}, token);
}

describe('undoing a move to another board', () => {
  it('says how many went back', async () => {
    const undo = undoMoveWith(async () => ({ restored: 2 }));
    expect(await undo('u1')).toEqual({ status: 'restored', restored: 2 });
  });

  it('says it is gone, rather than failing, when the undo is too old or was already used', async () => {
    const undo = undoMoveWith(async () => {
      throw new DaemonRpcError(BOARDS_ERROR.undoGone, 'that move is too old to put back, or already was');
    });
    expect(await undo('u1')).toEqual({ status: 'gone', message: 'that move is too old to put back, or already was' });
  });

  it('fails as the daemon does for a refusal a later try may get past', async () => {
    const undo = undoMoveWith(async () => {
      throw new DaemonRpcError(BOARDS_ERROR.crossesBoards, 'a line drawn since the move would join two boards');
    });
    await expect(undo('u1')).rejects.toThrow('a line drawn since the move would join two boards');
  });
});
