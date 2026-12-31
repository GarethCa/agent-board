import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OWN_SURFACE, OWN_VIEW_SURFACE } from '@agent-board/daemon/window-layout';
import { ToastProvider } from '../ui';
import type { SessionView } from './session-view';
import { windowSurfaces, type WindowSurface } from './tabs';

// The panes and the view kept stand in, to hear what is asked of them, and so does the message box, for what it is given.
const seen = vi.hoisted(() => ({ show: [] as ((() => void) | undefined)[], panes: undefined as unknown, pick: vi.fn(), select: vi.fn() }));
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  // Some of its stores have nothing to say to a page drawn as text: they answer as they do in a window.
  return { ...react, useSyncExternalStore: (subscribe: () => () => void, get: () => unknown) => react.useSyncExternalStore(subscribe, get, get) };
});
vi.mock('./Composer', () => ({
  Composer: ({ onShowTerminal }: { onShowTerminal: (() => void) | undefined }) => {
    seen.show.push(onShowTerminal);
    return null;
  },
}));
vi.mock('./session-view', async (original) => ({ ...(await original<typeof import('./session-view')>()), useSessionView: () => ['chat', seen.pick] }));
vi.mock('./use-window-panes', async (original) => ({ ...(await original<typeof import('./use-window-panes')>()), useWindowPanes: (owner: unknown) => (owner === undefined ? undefined : seen.panes) }));
vi.mock('./WindowPanes', async (original) => ({
  ...(await original<typeof import('./WindowPanes')>()),
  PaneStrip: () => null,
  WindowPanes: ({ panes, renderSurface }: { panes: { surfaces: WindowSurface[] }; renderSurface(surface: WindowSurface, visible: boolean): ReactNode }) =>
    panes.surfaces.map((surface) => createElement('section', { key: surface.key }, renderSurface(surface, true))),
}));

const { SessionBody } = await import('./SessionBody');
const { galleryAgent } = await import('../board/TileGallery');
const agent = galleryAgent('waiting');

/** Draws the agent's screen, with this view of it in a side beside its tab, and has its one message box show the terminal. */
function showTerminal(beside?: SessionView): void {
  const surfaces = windowSurfaces({ kind: 'agent', agent }, [], beside === undefined ? [] : [{ kind: 'own-view', view: beside }], { agents: [agent], tiles: [] });
  expect(surfaces.map((surface) => surface.key)).toEqual(beside === undefined ? [OWN_SURFACE] : [OWN_SURFACE, OWN_VIEW_SURFACE]);
  const panes = surfaces.map((surface) => ({ id: surface.key, surfaces: [surface], active: surface }));
  seen.panes = { read: true, panes, surfaces, focusedPane: panes[0], keysIn: OWN_SURFACE, dots: new Map(), reopen: { can: false }, closable: () => true, showing: () => true, focusIn: () => undefined, select: seen.select };
  const body = { content: { kind: 'session', sessionId: agent.sessionId, agent }, widthPlace: 'board', detailsCollapsed: true, onDetailsCollapsed: () => {} } as unknown as Parameters<typeof SessionBody>[0];
  renderToStaticMarkup(createElement(ToastProvider, null, createElement(SessionBody, body)));
  expect(seen.show).toHaveLength(1);
  seen.show[0]!();
}

beforeEach(() => {
  vi.clearAllMocks();
  seen.show = [];
});

describe('the terminal, shown for a command picked in the chat', () => {
  it('takes the place of the chat where they are one tab', () => {
    showTerminal();
    expect(seen.pick.mock.calls).toEqual([['terminal']]);
    expect(seen.select).not.toHaveBeenCalled();
  });

  it.each([
    ['the terminal is the side beside the tab', 'terminal', OWN_VIEW_SURFACE],
    ['the chat is the side beside the tab', 'chat', OWN_SURFACE],
  ] as const)('has its own side brought forward, the chat staying, where %s', (_name, beside, side) => {
    showTerminal(beside);
    expect(seen.select.mock.calls).toEqual([[side]]);
    expect(seen.pick).not.toHaveBeenCalled();
  });
});
