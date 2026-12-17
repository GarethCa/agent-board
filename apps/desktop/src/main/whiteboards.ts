import type { DaemonLink } from '@agent-board/daemon/client';
import type { DaemonMethods, WhiteboardOp } from '@agent-board/daemon/protocol';
import { WHITEBOARD_IPC, type WhiteboardsResetEvent } from '../preload/api';
import { forwardEvents, sendToAllWindows } from './broadcast';
import { passthrough } from './passthrough';

/** The whiteboard IPC the preload's `whiteboards` API calls. Every window hears every change, so an open sheet is live. */
export function registerWhiteboardIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['whiteboard.updated', 'whiteboard.changed', 'whiteboard.removed'], WHITEBOARD_IPC.changed);
  daemon.onConnected(() => sendToAllWindows(WHITEBOARD_IPC.changed, { type: 'whiteboard.reset' } satisfies WhiteboardsResetEvent));

  passthrough(daemon, WHITEBOARD_IPC.list, 'whiteboard.list');
  passthrough(daemon, WHITEBOARD_IPC.read, 'whiteboard.read', (id: string) => ({ id }));
  passthrough(daemon, WHITEBOARD_IPC.create, 'whiteboard.new', (params: DaemonMethods['whiteboard.new']['params']) => params);
  passthrough(daemon, WHITEBOARD_IPC.change, 'whiteboard.change', (id: string, ops: WhiteboardOp[], seen?: number) => ({ id, ops, ...(seen === undefined ? {} : { seen }) }));
  passthrough(daemon, WHITEBOARD_IPC.undo, 'whiteboard.undo', (id: string, change: number) => ({ id, change }));
  passthrough(daemon, WHITEBOARD_IPC.history, 'whiteboard.history', (id: string, before?: number) => ({ id, ...(before === undefined ? {} : { before }) }));
  passthrough(daemon, WHITEBOARD_IPC.place, 'whiteboard.place', (params: DaemonMethods['whiteboard.place']['params']) => params);
}
