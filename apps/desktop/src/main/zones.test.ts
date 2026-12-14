import { describe, expect, it, vi } from 'vitest';
import type { DaemonLink } from '@agent-board/daemon/client';
import { ZONE_IPC } from '../preload/api';
import { registerZoneIpc } from './zones';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  webContents: { getAllWebContents: () => [] },
}));

/** The zone IPC on a daemon that records each call and answers a zone. */
function registered() {
  const calls: [string, unknown][] = [];
  const daemon = {
    onEvent: () => () => {},
    call: (method: string, params: unknown) => {
      calls.push([method, params]);
      return Promise.resolve({ id: 'zone-1' });
    },
  } as unknown as DaemonLink;
  registerZoneIpc(daemon);
  return calls;
}

describe('the zone IPC', () => {
  const place = { x: -360, y: -240, width: 720, height: 480, boardId: 'board-2' };

  it('adds a zone for a known folder on the board asked for, not the one shown', async () => {
    const calls = registered();
    await handlers.get(ZONE_IPC.addFolder)!({}, '/code/site', { ...place, stray: 'dropped' });
    expect(calls).toEqual([['zone.add', expect.objectContaining({ path: '/code/site', boardId: 'board-2', x: -360 })]]);
    expect(calls[0]![1]).not.toHaveProperty('stray');
  });

  it('adds a zone with no folder on the board asked for', async () => {
    const calls = registered();
    await handlers.get(ZONE_IPC.addUnbound)!({}, { ...place, name: 'Triage' });
    expect(calls).toEqual([['zone.addUnbound', expect.objectContaining({ name: 'Triage', boardId: 'board-2' })]]);
  });
});
