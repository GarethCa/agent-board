import type { DaemonLink } from '@agent-board/daemon/client';
import type { CreateBoardParams, DeleteBoardParams, MoveToBoardParams, UpdateBoardParams } from '@agent-board/daemon/protocol';
import { BOARD_IPC } from '../preload/api';
import { forwardEvents } from './broadcast';
import { passthrough } from './passthrough';

/** The board IPC the preload's `boards` API calls. Every window hears every change, so they show the same board. */
export function registerBoardIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['boards.changed'], BOARD_IPC.changed);
  passthrough(daemon, BOARD_IPC.list, 'boards.list');
  passthrough(daemon, BOARD_IPC.open, 'boards.open', (id: string) => ({ id }));
  passthrough(daemon, BOARD_IPC.create, 'boards.create', (params: CreateBoardParams) => params);
  passthrough(daemon, BOARD_IPC.update, 'boards.update', (params: UpdateBoardParams) => params);
  passthrough(daemon, BOARD_IPC.reorder, 'boards.reorder', (ids: string[]) => ({ ids }));
  passthrough(daemon, BOARD_IPC.setMuted, 'boards.setMuted', (id: string, muted: boolean) => ({ id, muted }));
  passthrough(daemon, BOARD_IPC.setPaused, 'boards.setPaused', (id: string, paused: boolean) => ({ id, paused }));
  passthrough(daemon, BOARD_IPC.pausePreview, 'boards.pausePreview', (id: string) => ({ id }));
  passthrough(daemon, BOARD_IPC.moveItems, 'boards.moveItems', (params: MoveToBoardParams) => params);
  passthrough(daemon, BOARD_IPC.undoMove, 'boards.undoMove', (undo: string) => ({ undo }));
  passthrough(daemon, BOARD_IPC.delete, 'boards.delete', (params: DeleteBoardParams) => params);
  passthrough(daemon, BOARD_IPC.undoDelete, 'boards.undoDelete', (undo: string) => ({ undo }));
}
