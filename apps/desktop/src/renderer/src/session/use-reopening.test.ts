import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Shell } from '@agent-board/daemon/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToastOptions } from '../ui';
import { closedTabs, forgetClosedTabs, noteClosedTab, type ClosedTab } from './closed-tabs';
import { handTab, reopenIn } from './reopen-tab';
import { useReopening, type ClosedIn, type Reopening } from './use-reopening';

// No page to mount on: each effect is kept, and run by the test that needs it.
const effects = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useEffect: (effect: () => unknown) => void effects.push(effect) }));
const toasts = vi.hoisted(() => ({ show: vi.fn<(options: ToastOptions) => string>(() => 'toast'), dismiss: vi.fn() }));
vi.mock('../ui', async (original) => ({ ...(await original<typeof import('../ui')>()), useToast: () => toasts }));
vi.mock('./placements', async (original) => ({ ...(await original<typeof import('./placements')>()), expectArrival: vi.fn() }));
const { expectArrival } = await import('./placements');

const OWN = 'agent:one';
const at = { pane: 'pane-1', index: 1 };
const web = (id: string): ClosedTab['tab'] => ({ kind: 'surface', surface: { kind: 'web', id, url: 'https://example.com' } });
const show = vi.fn<(tab: ClosedTab) => void>();
const shells = { list: vi.fn(async (): Promise<Shell[]> => []), createTab: vi.fn(async () => ({ id: 'new', name: 'zsh' }) as Shell), setName: vi.fn(async () => ({}) as Shell) };

/** The hook as some panes have it, drawn once. */
function reopening(now: Partial<Parameters<typeof useReopening>[0]> = {}): Reopening {
  let got: Reopening | undefined;
  renderToStaticMarkup(
    createElement(() => {
      got = useReopening({ own: OWN, ready: true, host: undefined, can: () => true, show: { current: show }, ...now });
      return null;
    }),
  );
  return got!;
}

/** The hook as `reopening` draws it, with its effects run: what closes the panes. */
function mounted(now: Parameters<typeof reopening>[0] = {}): () => void {
  effects.length = 0;
  reopening(now);
  const undo = effects.splice(0).map((effect) => effect());
  return () => undo.forEach((each) => typeof each === 'function' && each());
}

beforeEach(() => {
  vi.clearAllMocks();
  forgetClosedTabs();
  vi.stubGlobal('window', { agentBoard: { shells } });
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
});
afterEach(() => void vi.unstubAllGlobals());

describe('reopening a closed tab', () => {
  it('shows the last one closed, where it was, and takes it off the list', () => {
    reopening().closed(at, web('first'));
    reopening().closed(at, web('last'));
    reopening().reopen();
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ owner: OWN, at, tab: web('last') }));
    expect(closedTabs(OWN).map(({ tab }) => tab)).toEqual([web('first')]);
  });

  it('says nothing when a tab that ended nothing closes', () => {
    reopening().closed(at, web('a'));
    expect(toasts.show).not.toHaveBeenCalled();
  });

  it('can do nothing with none closed, or before the panes are laid out', () => {
    expect(reopening().can).toBe(false);
    reopening().closed(at, web('a'));
    expect(reopening().can).toBe(true);
    const early = reopening({ ready: false });
    expect(early.can).toBe(false);
    early.reopen();
    expect(show).not.toHaveBeenCalled();
    expect(closedTabs(OWN)).toHaveLength(1);
  });

  it('passes over a tab whose session has gone', () => {
    reopening().closed(at, web('here'));
    reopening().closed(at, web('gone'));
    const can = ({ tab }: ClosedTab) => tab.kind !== 'surface' || tab.surface.kind !== 'web' || tab.surface.id !== 'gone';
    reopening({ can }).reopen();
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tab: web('here') }));
  });
});

describe('the closed tabs of a pop-up', () => {
  const host = { window: 'agent:chat', can: vi.fn(() => true), show: vi.fn() } satisfies ClosedIn;

  it('are kept with the pop-up, and shown by the panes they were in', () => {
    reopening({ host }).closed(at, web('a'));
    expect(closedTabs('agent:chat')).toHaveLength(1);
    reopening({ host }).reopen();
    expect(show).toHaveBeenCalledOnce();
    expect(host.show).not.toHaveBeenCalled();
  });

  it('are still there when it closes and opens again', () => {
    const close = mounted({ host });
    reopening({ host }).closed(at, web('a'));
    close();
    expect(reopenIn('agent:chat', closedTabs('agent:chat')[0]!.id)).toBe(false);
    reopening({ host }).reopen();
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tab: web('a') }));
  });

  it('are shown by the pop-up when they are its own row’s or another session’s', () => {
    noteClosedTab('agent:chat', { owner: 'agent:other', at, tab: web('a') });
    noteClosedTab('agent:chat', { owner: OWN, at: undefined, tab: { kind: 'row', key: 'review' } });
    reopening({ host }).reopen();
    reopening({ host }).reopen();
    expect(host.show.mock.calls.map(([tab]) => tab.owner)).toEqual([OWN, 'agent:other']);
    expect(show).not.toHaveBeenCalled();
  });
});

describe('the panes on screen', () => {
  const host = { window: 'agent:chat', can: () => true, show: handTab } satisfies ClosedIn;

  it('reopen a web tab asked for from outside them, and one handed to them by another session’s panes', () => {
    const close = mounted({ host });
    const mine = noteClosedTab('agent:chat', { owner: OWN, at, tab: web('mine') })!;
    expect(reopenIn('agent:chat', mine.id)).toBe(true);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ owner: OWN, at, tab: web('mine') }));

    const theirs = noteClosedTab('agent:chat', { owner: 'agent:other', at, tab: web('theirs') })!;
    expect(reopenIn('agent:chat', theirs.id)).toBe(true);
    expect(show).toHaveBeenCalledOnce();
    // The pop-up brings the other session's panes on, which open it once they are laid out.
    mounted({ host, own: 'agent:other', ready: false })();
    expect(show).toHaveBeenCalledOnce();
    mounted({ host, own: 'agent:other' })();
    expect(show).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ tab: web('theirs') }));
    mounted({ host, own: 'agent:other' })();
    expect(show).toHaveBeenCalledTimes(2);
    const later = noteClosedTab('agent:chat', { owner: OWN, at, tab: web('later') })!;
    close();
    expect(reopenIn('agent:chat', later.id)).toBe(false);
  });
});

describe('a closed shell', () => {
  const shell = { kind: 'shell', folder: '/repo', name: 'zsh' } as const;
  const undoOf = () => toasts.show.mock.calls.at(-1)![0].action!;

  it('says so, and its Undo opens a new one where it was, once, though its window has closed', async () => {
    const close = mounted();
    reopening().shellClosed({ kind: 'agent', id: 'one' }, at, shell, 'zsh');
    expect(toasts.show).toHaveBeenCalledOnce();
    close();
    undoOf().onClick();
    undoOf().onClick();
    await vi.waitFor(() => expect(expectArrival).toHaveBeenCalledExactlyOnceWith('new', { kind: 'agent', id: 'one' }, at));
    expect(shells.createTab).toHaveBeenCalledOnce();
  });

  it('says why when its folder has gone', async () => {
    shells.createTab.mockRejectedValueOnce(new Error('No folder at /repo'));
    reopening().shellClosed({ kind: 'agent', id: 'one' }, at, shell, 'zsh');
    undoOf().onClick();
    await vi.waitFor(() => expect(toasts.show).toHaveBeenLastCalledWith({ tone: 'error', message: 'Could not reopen zsh: No folder at /repo' }));
    expect(expectArrival).not.toHaveBeenCalled();
  });

  it('takes its message down once ⌘⇧T has reopened it', () => {
    reopening().shellClosed({ kind: 'agent', id: 'one' }, at, shell, 'zsh');
    reopening().reopen();
    expect(show).toHaveBeenCalledOnce();
    expect(toasts.dismiss).toHaveBeenCalledOnce();
  });
});
