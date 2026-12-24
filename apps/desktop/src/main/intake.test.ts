import { expect, it, vi } from 'vitest';
import type { DaemonLink } from '@agent-board/daemon/client';

const sendToAllWindows = vi.fn();
vi.mock('electron', () => ({ ipcMain: { handle: () => {} } }));
vi.mock('./broadcast', () => ({ forwardEvents: () => {}, sendToAllWindows }));
const { registerIntakeIpc } = await import('./intake');

it('tells every window to read its flow boards again each time the daemon is reached', () => {
  let connected = () => {};
  registerIntakeIpc({ onConnected: (listener: () => void) => void (connected = listener) } as unknown as DaemonLink);
  expect(sendToAllWindows).not.toHaveBeenCalled();
  connected();
  expect(sendToAllWindows).toHaveBeenCalledExactlyOnceWith('intake:reset');
});
