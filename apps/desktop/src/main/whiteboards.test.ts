import { expect, it, vi } from 'vitest';
import type { DaemonLink } from '@agent-board/daemon/client';

const sendToAllWindows = vi.fn();
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => void handlers.set(channel, handler) } }));
vi.mock('./broadcast', () => ({ forwardEvents: () => {}, sendToAllWindows }));
const { registerWhiteboardIpc } = await import('./whiteboards');

it('tells every window to read the whiteboards again each time the daemon is reached', () => {
  let connected = () => {};
  registerWhiteboardIpc({ onConnected: (listener: () => void) => void (connected = listener) } as unknown as DaemonLink);
  expect(sendToAllWindows).not.toHaveBeenCalled();
  connected();
  expect(sendToAllWindows).toHaveBeenCalledExactlyOnceWith('whiteboard:changed', { type: 'whiteboard.reset' });
});

it('passes a change on with the last change the user had on show, and an undo with the change it undoes', async () => {
  const request = vi.fn(() => Promise.resolve({}));
  registerWhiteboardIpc({ onConnected: () => {}, call: request } as unknown as DaemonLink);
  const ops = [{ op: 'remove', id: 'box1' }];
  await handlers.get('whiteboard:change')!({}, 'wb', ops, 7);
  await handlers.get('whiteboard:change')!({}, 'wb', ops);
  await handlers.get('whiteboard:undo')!({}, 'wb', 8);
  expect(request.mock.calls).toEqual([
    ['whiteboard.change', { id: 'wb', ops, seen: 7 }],
    ['whiteboard.change', { id: 'wb', ops }],
    ['whiteboard.undo', { id: 'wb', change: 8 }],
  ]);
});
