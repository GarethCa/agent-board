import { ipcMain } from 'electron';
import { DaemonRpcError, type DaemonLink } from '@agent-board/daemon/client';
import { BOARDS_ERROR, type CreateBoardParams, type DeleteBoardParams, type MoveToBoardParams, type UpdateBoardParams } from '@agent-board/daemon/protocol';
import { BOARD_IPC, type UndoMoveOutcome } from '../preload/api';
import { forwardEvents } from './broadcast';
import { passthrough, passthroughVoid } from './passthrough';

/** The board IPC the preload's `boards` API calls. Every window hears every change, so they show the same board. */
export function registerBoardIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['boards.changed'], BOARD_IPC.changed);
  forwardEvents(daemon, ['tile.deleteRefused'], BOARD_IPC.tileDeleteRefused);
  passthrough(daemon, BOARD_IPC.list, 'boards.list');
  passthrough(daemon, BOARD_IPC.open, 'boards.open', (id: string) => ({ id }));
  passthrough(daemon, BOARD_IPC.create, 'boards.create', (params: CreateBoardParams) => params);
  passthrough(daemon, BOARD_IPC.update, 'boards.update', (params: UpdateBoardParams) => params);
  passthrough(daemon, BOARD_IPC.reorder, 'boards.reorder', (ids: string[]) => ({ ids }));
  passthrough(daemon, BOARD_IPC.setMuted, 'boards.setMuted', (id: string, muted: boolean) => ({ id, muted }));
  passthrough(daemon, BOARD_IPC.setPaused, 'boards.setPaused', (id: string, paused: boolean) => ({ id, paused }));
  passthrough(daemon, BOARD_IPC.pausePreview, 'boards.pausePreview', (id: string) => ({ id }));
  passthrough(daemon, BOARD_IPC.moveItems, 'boards.moveItems', (params: MoveToBoardParams) => params);
  ipcMain.handle(BOARD_IPC.undoMove, async (_event, undo: string): Promise<UndoMoveOutcome> => {
    try {
      return { status: 'restored', ...(await daemon.call('boards.undoMove', { undo })) };
    } catch (error) {
      if (error instanceof DaemonRpcError && error.code === BOARDS_ERROR.undoGone) return { status: 'gone', message: error.message };
      throw error;
    }
  });
  passthrough(daemon, BOARD_IPC.delete, 'boards.delete', (params: DeleteBoardParams) => params);
  passthrough(daemon, BOARD_IPC.undoDelete, 'boards.undoDelete', (undo: string) => ({ undo }));
  passthroughVoid(daemon, BOARD_IPC.undoTileDelete, 'tile.undoDelete', (undo: string) => ({ undo }));
}
