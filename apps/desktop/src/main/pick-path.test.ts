import { beforeEach, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';

const { showSaveDialog, fromWebContents } = vi.hoisted(() => ({ showSaveDialog: vi.fn(), fromWebContents: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents }, dialog: { showSaveDialog } }));

const { pickSavePath } = await import('./pick-path');

const event = { sender: {} } as IpcMainInvokeEvent;

beforeEach(() => {
  showSaveDialog.mockReset().mockResolvedValue({ canceled: false, filePath: '/out/crew.json' });
  fromWebContents.mockReset();
});

it('asks before a file is replaced, on Linux too, over the window that asked if it is still there', async () => {
  const asked = { title: 'Export', defaultPath: 'crew.json', properties: ['createDirectory', 'showOverwriteConfirmation'] };
  expect(await pickSavePath(event, { title: 'Export', defaultPath: 'crew.json' })).toBe('/out/crew.json');
  expect(showSaveDialog).toHaveBeenLastCalledWith(asked);
  const window = {};
  fromWebContents.mockReturnValue(window);
  await pickSavePath(event, { title: 'Export', defaultPath: 'crew.json' });
  expect(showSaveDialog).toHaveBeenLastCalledWith(window, asked);
});

it('is no path when they cancel', async () => {
  showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' });
  expect(await pickSavePath(event, {})).toBeUndefined();
});
