import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Shell } from '@agent-board/daemon/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../ui';

// What each view gives the keys that leave it, and its header's ×: the hooks and the body it draws stand in.
type Way = { leave(): void; select?: (nodeId: string) => void };
const given = vi.hoisted(() => ({ back: undefined as unknown, esc: undefined as unknown, cross: undefined as (() => void) | undefined, draft: false, more: [] as unknown[] }));
vi.mock('../keys/escape-hatch', () => ({
  leaveToTile: (_surface: unknown, leave: () => void) => given.draft || leave(),
  useLeaveKeys: (_root: unknown, back: unknown, esc: unknown) => Object.assign(given, { back, esc }),
}));
vi.mock('../board/BackToTile', async (original) => {
  const { BackToTileButton } = await original<typeof import('../board/BackToTile')>();
  return {
    BackToTileButton: (props: Parameters<typeof BackToTileButton>[0]) => {
      given.cross = props.leave;
      return BackToTileButton(props);
    },
  };
});
vi.mock('../board/MoreMenu', async (original) => {
  const { MoreMenu } = await original<typeof import('../board/MoreMenu')>();
  return {
    MoreMenu: (props: Parameters<typeof MoreMenu>[0]) => {
      given.more = props.entries;
      return MoreMenu(props);
    },
  };
});
vi.mock('../keys/extended-shortcuts', async (original) => ({ ...(await original<typeof import('../keys/extended-shortcuts')>()), useExtendedShortcuts: () => true }));
vi.mock('../board/view-settings', async (original) => ({ ...(await original<typeof import('../board/view-settings')>()), useViewSettingsLoaded: () => true }));
vi.mock('./SessionBody', async (original) => ({ ...(await original<typeof import('./SessionBody')>()), SessionBody: () => null }));

const { AgentSessionWindow } = await import('./AgentSessionWindow');
const { SessionWindow } = await import('./SessionWindow');
const { AgentPopup } = await import('../board/AgentPopup');
const { galleryAgent } = await import('../board/TileGallery');

const onClose = vi.fn();
const onMinimise = vi.fn();
const onDelete = vi.fn();
const agent = galleryAgent('waiting');
const shell = { id: 's1', name: 'Dev server', cwd: '/tmp' } as Shell;
const frame = { saved: null, onChange: () => {} };

const agentWindow = () => createElement(AgentSessionWindow, { agent, agents: [], popped: [], onClose, onMinimise, frame });
const shellWindow = () => createElement(SessionWindow, { content: { kind: 'shell', shellId: 's1', shell } as never, title: 'Dev server', placement: 'board', onClose, onDelete, onMinimise, onPopOut: () => {}, frame });
const tabsWindow = () => createElement(SessionWindow, { content: { kind: 'tabs', id: 't1' }, title: 'localhost:5173', placement: 'board', onClose, onMinimise, frame });
const popUp = () => createElement(AgentPopup, { agent, nodeId: 'agent:a1', onClose });

const draw = (view: ReactElement) => renderToStaticMarkup(createElement(ToastProvider, null, view));
/** The header's buttons by name, in order. */
const buttons = (html: string) => [...(/<header[\s\S]*?<\/header>/.exec(html)?.[0] ?? '').matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map(([, label]) => label);

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(given, { back: undefined, esc: undefined, cross: undefined, draft: false, more: [] });
});

describe('the one way out in the header', () => {
  it.each([
    ['a pop-up', popUp],
    ["an agent's window", agentWindow],
    ["a shell's window", shellWindow],
  ])('is an × last in %s, after ⋯, with no Minimise beside it', (_name, view) => {
    const html = draw(view());
    const names = buttons(html);
    expect(names.slice(-2)).toEqual(['More', 'Back to its tile']);
    expect(names.join()).not.toMatch(/Minimise/);
    expect(/data-testid="back-to-tile"[\s\S]*?<\/button>/.exec(html)?.[0]).toContain('lucide-x');
  });

  it('says it closes a window of joined tabs, which has no one tile to go back to', () => {
    expect(buttons(draw(tabsWindow())).at(-1)).toBe('Close session window');
  });

  it.each([
    ['a pop-up', popUp],
    ["an agent's window", agentWindow],
    ["a shell's window", shellWindow],
  ])('only closes %s: it never deletes, ends or minimises the session', (_name, view) => {
    draw(view());
    given.cross?.();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onDelete).not.toHaveBeenCalled();
    expect(onMinimise).not.toHaveBeenCalled();
  });

  it.each([
    ["an agent's window", agentWindow],
    ["a shell's window", shellWindow],
  ])('has Minimise in the ⋯ of %s, which keeps an unsaved draft as × does', (_name, view) => {
    draw(view());
    const row = given.more.find((entry) => typeof entry === 'object' && entry !== null && 'label' in entry && entry.label === 'Minimise') as { onSelect(): void };
    given.draft = true;
    row.onSelect();
    expect(onMinimise).not.toHaveBeenCalled();
    given.draft = false;
    row.onSelect();
    expect(onMinimise).toHaveBeenCalledOnce();
  });

  it("has Pop out in neither window's header: it is in ⋯ in both", () => {
    expect(buttons(draw(agentWindow())).join()).not.toMatch(/Pop out/);
    expect(buttons(draw(shellWindow())).join()).not.toMatch(/Pop out/);
  });
});

describe('the keys that leave', () => {
  it.each([
    ["an agent's window", agentWindow],
    ["a shell's window", shellWindow],
  ])('⌘Esc goes back to the tile from %s, as its × does, and plain Esc still minimises it', (_name, view) => {
    draw(view());
    const [back, esc] = [given.back as Way, given.esc as Way];
    back.leave();
    expect([onClose.mock.calls.length, onMinimise.mock.calls.length]).toEqual([1, 0]);
    expect(back.select).toBeTypeOf('function');
    esc.leave();
    expect([onClose.mock.calls.length, onMinimise.mock.calls.length]).toEqual([1, 1]);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('both go back to the tile from a pop-up', () => {
    draw(popUp());
    (given.back as Way).leave();
    expect(onClose).toHaveBeenCalledOnce();
    expect(given.esc).toBeUndefined();
  });

  it('neither leaves a window of its own', () => {
    draw(createElement(SessionWindow, { content: { kind: 'shell', shellId: 's1', shell } as never, title: 'Dev server', placement: 'own-window', onClose, onPopIn: () => {} }));
    expect(given.back).toBeUndefined();
    expect(given.esc).toBeUndefined();
  });
});
