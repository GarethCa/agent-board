import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BoardMenu } from './BoardMenu';

// The panel is drawn in a portal, which static markup leaves out: draw it in place instead.
vi.mock('../ui/Popover', () => ({ Popover: ({ content }: { content: ReactNode }) => content, AnchoredPopover: () => null, PopoverPreview: () => null }));

// The rows' actions say what failed in a toast, which needs its provider.
vi.mock('./board-entries', async (original) => ({ ...(await original<typeof import('./board-entries')>()), useBoardActions: () => ({}) }));

// Every section closed, as the headings are all this needs.
vi.mock('./board-menu-fold', () => ({ useMenuSectionOpen: () => [false, () => undefined] }));

// Its live rows are its own tests' job: only where it sits matters here.
vi.mock('../Sessions', () => ({ Sessions: () => 'Agents and shells' }));

vi.mock('./QuickSettings', () => ({ QuickSettings: () => 'Quick settings' }));

const noop = () => undefined;

function drawn() {
  return renderToStaticMarkup(
    createElement(BoardMenu, {
      menu: { open: true },
      onMenu: noop,
      status: { state: 'connecting' },
      board: undefined,
      boards: [],
      needsYou: new Map(),
      onOpenBoard: noop,
      zones: [],
      agents: [],
      shells: [],
      onJump: noop,
      onAddZone: noop,
      onArrangeBoard: noop,
      onCrewLibrary: noop,
      onOpenAgent: noop,
      onOpenShell: noop,
      onGettingStarted: noop,
      onFind: noop,
      onSettings: noop,
      onBoardSettings: noop,
      onPauseBoard: noop,
      onDeleteBoard: noop,
      onNewBoard: noop,
      onNewFlowBoard: noop,
      flowBoards: new Map(),
      onBoardsHome: noop,
    } as unknown as Parameters<typeof BoardMenu>[0]),
  );
}

describe('the board menu', () => {
  it('keeps its sections first, then Crew library and Settings… together as the last two rows', () => {
    const html = drawn();
    const order = ['>Boards<', '>Zones<', 'Agents and shells', '>Help<', 'Quick settings', 'Crew library', 'Settings…'].map((text) => html.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // One block holds both plain rows, so they share its inset and line up.
    const last = html.slice(html.indexOf('board-menu-settings'));
    expect(last).toContain('Crew library');
    expect(last).toContain('Settings…');
  });
});
