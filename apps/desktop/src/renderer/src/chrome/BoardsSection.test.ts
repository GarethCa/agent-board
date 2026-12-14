import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Board } from '@agent-board/daemon/protocol';
import { BoardsSection } from './BoardsSection';

const board = (id: string, name: string, position: number): Board => ({
  kind: 'board',
  id,
  name,
  icon: null,
  color: '#4f7cff',
  defaultRepo: null,
  defaultFolder: null,
  position,
  pausedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastOpenedAt: null,
  owner: 'install-1',
  muted: false,
});

const BOARDS = [board('a', 'Work', 0), board('b', 'Side projects', 1), board('c', 'Home', 2)];
const noop = () => undefined;

/** The section as drawn with this search: its rows' ids, whether each can be dragged, its grips, and the rows' titles. */
function drawn(search: string) {
  const html = renderToStaticMarkup(
    createElement(BoardsSection, {
      boards: BOARDS,
      current: BOARDS[0],
      search,
      counts: new Map(),
      onOpen: noop,
      onRename: () => Promise.resolve(),
      onMute: noop,
      onPause: noop,
      onReorder: noop,
      onSettings: noop,
      onDelete: noop,
      onNew: noop,
      onAllBoards: noop,
    }),
  );
  const rows = [...html.matchAll(/<li [^>]*data-testid="board-row"[^>]*>/g)].map(([tag]) => ({ id: /data-id="([^"]*)"/.exec(tag)![1], draggable: /draggable="true"/.test(tag) }));
  return { html, rows, grips: html.match(/board-menu-grip/g)?.length ?? 0 };
}

describe("the board menu's Boards section, searched", () => {
  it('lists every board, each dragged by its grip, with no search', () => {
    const { rows, grips } = drawn('');
    expect(rows).toEqual([
      { id: 'a', draggable: true },
      { id: 'b', draggable: true },
      { id: 'c', draggable: true },
    ]);
    expect(grips).toBe(3);
  });

  it('lists only the boards the search finds, and none can be dragged while it is on', () => {
    const { rows, grips, html } = drawn('side');
    expect(rows).toEqual([{ id: 'b', draggable: false }]);
    expect(grips).toBe(0);
    expect(html).not.toContain('No boards match');
  });

  it("keeps a found board's place in the ⌘1–9 order", () => {
    expect(drawn('home').html).toMatch(/title="Show this board [^"]*3"/);
  });

  it('says so when the search finds no board', () => {
    const { rows, html } = drawn('zzz');
    expect(rows).toEqual([]);
    expect(html).toContain('No boards match');
  });
});
