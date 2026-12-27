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

/** The panel alone, without the island's own buttons after it. */
function panel() {
  const html = drawn();
  return html.slice(html.indexOf('board-menu-panel'), html.indexOf('<button type="button" class="board-menu-logo-button"'));
}

const times = (text: string, part: string) => text.split(part).length - 1;

describe('the board menu', () => {
  it('keeps its sections first, then Crew library and Settings… together as the last two rows', () => {
    const html = panel();
    const order = ['>Boards<', '>Zones<', 'Agents and shells', '>Help<', 'Quick settings', 'Crew library', 'Settings…'].map((text) => html.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('has All boards once, in the Boards heading, with its key', () => {
    const html = panel();
    expect(times(html, 'All boards')).toBe(1);
    const head = html.slice(html.indexOf('board-menu-boards-head'), html.indexOf('board-menu-list'));
    expect(head).toContain('All boards');
    expect(head).toContain('ui-kbd');
  });

  it('holds Crew library and Settings… outside the part that scrolls, as plain rows', () => {
    const html = panel();
    const [sections, foot] = [html.indexOf('<div class="board-menu-sections"'), html.indexOf('<div class="board-menu-foot"')];
    expect(sections).toBeGreaterThan(-1);
    expect(foot).toBeGreaterThan(sections);
    // Every div opened from the scroller on is closed again before the foot, so the foot isn't inside it.
    const scroller = html.slice(sections, foot);
    expect(times(scroller, '<div')).toBe(times(scroller, '</div>'));
    expect(scroller).not.toContain('Crew library');
    expect(scroller).not.toContain('Settings…');
    const rows = html.slice(foot);
    expect(times(rows, '<button')).toBe(2);
    expect(times(rows, 'class="ui-row"')).toBe(2);
    expect(rows).not.toContain('ui-button');
  });
});
