// A shell tab that ended as it closed: what is kept of it, its message, and the new shell that takes its place.
import type { Shell } from '@agent-board/daemon/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyText } from '../keys/registry';
import type { ToastOptions } from '../ui';
import { closedShell, dismissShellClosed, openShellAgain, showShellClosed } from './closed-shell';

const OWNER = { kind: 'agent', id: 'agent-1' } as const;
const shell = (more: Partial<Shell>): Shell =>
  ({ id: 'new', name: 'zsh', cwd: '/repo', layout: { type: 'pane', sessionId: 'pane-new' }, paneFolders: {}, owner: OWNER, ...more }) as Shell;

function toasts() {
  const shown: ToastOptions[] = [];
  return { shown, show: vi.fn((options: ToastOptions) => shown.push(options)), dismiss: vi.fn() };
}

describe('what a closed shell keeps', () => {
  it('is the folder it was last in and its name', () => {
    const closed = shell({ name: 'api', paneFolders: { 'pane-new': '/repo/packages/api' } });
    expect(closedShell(closed, 'pane-new')).toEqual({ kind: 'shell', folder: '/repo/packages/api', name: 'api' });
  });

  it('is the folder it started in when it was seen in no other', () => {
    expect(closedShell(shell({}), 'pane-new').folder).toBe('/repo');
  });

  it('is the name its one terminal was given too', () => {
    const closed = shell({ layout: { type: 'pane', sessionId: 'pane-new', name: 'server' } });
    expect(closedShell(closed, 'pane-new').paneName).toBe('server');
  });
});

describe('the shell opened in place of a closed one', () => {
  const calls = {
    list: vi.fn(async (): Promise<Shell[]> => []),
    createTab: vi.fn(async () => shell({})),
    setName: vi.fn(async (id: string, name: string) => shell({ id, name })),
    setPaneName: vi.fn(async (id: string) => shell({ id })),
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', { agentBoard: { shells: calls } });
  });
  afterEach(() => void vi.unstubAllGlobals());

  it('is new, in the folder, running no command, with the name back', async () => {
    const opened = await openShellAgain(OWNER, { kind: 'shell', folder: '/repo/api', name: 'api' });
    expect(calls.createTab).toHaveBeenCalledWith(OWNER, { cwd: '/repo/api' });
    expect(calls.setName).toHaveBeenCalledWith('new', 'api');
    expect(opened.name).toBe('api');
  });

  it("has its terminal's own name back", async () => {
    await openShellAgain(OWNER, { kind: 'shell', folder: '/repo', name: 'zsh', paneName: 'server' });
    expect(calls.setPaneName).toHaveBeenCalledWith('new', 'pane-new', 'server');
    expect(calls.setName).not.toHaveBeenCalled();
  });

  it('leaves a name another tab there has taken since', async () => {
    calls.list.mockResolvedValueOnce([shell({ id: 'other', name: 'api' })]);
    await openShellAgain(OWNER, { kind: 'shell', folder: '/repo', name: 'api' });
    expect(calls.setName).not.toHaveBeenCalled();
  });

  it('opens without its name when the name cannot be given back', async () => {
    calls.setName.mockRejectedValueOnce(new Error('no'));
    await expect(openShellAgain(OWNER, { kind: 'shell', folder: '/repo', name: 'api' })).resolves.toMatchObject({ id: 'new' });
  });

  it('fails when its folder has gone', async () => {
    calls.createTab.mockRejectedValueOnce(new Error('/repo/api is not a folder'));
    await expect(openShellAgain(OWNER, { kind: 'shell', folder: '/repo/api', name: 'api' })).rejects.toThrow('/repo/api is not a folder');
  });
});

describe('the message of a closed shell', () => {
  it('says Undo opens a new shell, for ten seconds, with the key', () => {
    const { shown, ...to } = toasts();
    const undo = vi.fn();
    showShellClosed(to, { id: 'one', label: 'api', undo });
    expect(shown[0]).toMatchObject({ message: 'Closed api. Undo opens a new, empty shell in its folder', lingerMs: 10_000, action: { label: 'Undo', shortcut: keyText('window.reopenTab') } });
    shown[0]!.action!.onClick();
    expect(undo).toHaveBeenCalledOnce();
  });

  it('cuts a long name short, so it stays clear of the window below', () => {
    const { shown, ...to } = toasts();
    showShellClosed(to, { id: 'one', label: 'dev server for the billing page', undo: () => {} });
    expect(shown[0]!.message).toBe('Closed dev server for the bill… Undo opens a new, empty shell in its folder');
  });

  it('gives way to the next one closed', () => {
    const { shown, ...to } = toasts();
    showShellClosed(to, { id: 'one', label: 'api', undo: () => {} });
    showShellClosed(to, { id: 'two', label: 'web', undo: () => {} });
    expect(shown[1]!.id).toBe(shown[0]!.id);
  });

  it('goes once that shell is reopened another way, and only that one', () => {
    const { shown, ...to } = toasts();
    showShellClosed(to, { id: 'one', label: 'api', undo: () => {} });
    dismissShellClosed(to, 'another');
    expect(to.dismiss).not.toHaveBeenCalled();
    dismissShellClosed(to, 'one');
    expect(to.dismiss).toHaveBeenCalledWith(shown[0]!.id);
  });
});
