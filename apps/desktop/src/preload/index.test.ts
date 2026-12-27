import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { WINDOW_IPC, type AgentBoardApi } from './api';

const electron = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined), getPathForFile: vi.fn(() => '/me/a.pdf'), exposeInMainWorld: vi.fn() }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: { invoke: electron.invoke, send: vi.fn(), on: vi.fn(), off: vi.fn() },
  webUtils: { getPathForFile: electron.getPathForFile },
}));

afterEach(() => vi.unstubAllGlobals());

/** The bridge as the preload hands it to a page: read once, as the mocks are cleared between tests. */
let api: AgentBoardApi;
beforeAll(async () => {
  vi.stubGlobal('location', { search: '' });
  await import('./index');
  api = electron.exposeInMainWorld.mock.calls[0]![1] as AgentBoardApi;
});

it('asks a popped-out window for a tab with the card to start it with', async () => {
  await api.windows.askReview('coder', 'whiteboard:w1', 'markdown');
  expect(electron.invoke).toHaveBeenCalledWith(WINDOW_IPC.askReview, 'coder', 'whiteboard:w1', 'markdown');
});

it('gives a page only the path of a file it holds, asking nothing of main', async () => {
  const file = new File(['x'], 'a.pdf');
  expect(api.agents.pathOfFile(file)).toBe('/me/a.pdf');
  expect(electron.getPathForFile).toHaveBeenCalledWith(file);
  expect(electron.invoke).not.toHaveBeenCalled();
});
