// Which place each ⋯ asks `agentMenuEntries` for: each component is drawn, and the rows it hands its menu are read.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent, HuddleWatch, PullRequest, ReviewRound } from '@agent-board/daemon/protocol';
import { GivenReviews } from '../review/ReviewsProvider';
import type { ChatHead } from '../session/ChatControls';
import { holdAgentMessages } from '../session/chat-filter';
import { menuIds, type ModelEntry } from './menu-model';
import { NO_TILE_BOARD, TileMenuBoardContext, type TileLinks, type TileMenuBoard } from './tile-menu-board';
import { tileNodeId, type BoardNode } from './tiles';
import { galleryAgent } from './TileGallery';
import type { MenuEntry } from '../ui';

/** The rows the last menu drawn was handed, whether a ⋯ or a right-click menu. */
const drawn = vi.hoisted(() => ({ entries: [] as readonly unknown[] }));

vi.mock('./MoreMenu', () => ({
  MoreMenu: ({ entries }: { entries: readonly unknown[] }) => {
    drawn.entries = entries;
    return null;
  },
}));
vi.mock('../ui', async (original) => ({
  ...(await original<object>()),
  ContextMenu: ({ entries }: { entries: readonly unknown[] }) => {
    drawn.entries = entries;
    return null;
  },
}));
/** What the menus asked of the board, in order. */
const asked = vi.hoisted(() => [] as unknown[]);
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  useBoardCommands: () => ({ uncover: () => void asked.push('uncover'), showTile: (tile: unknown) => asked.push(tile) > 0 }),
}));
vi.mock('./HuddleWatches', () => ({ HuddleWatchesPopover: () => null }));

const { AgentViewMenu, NO_MENU_HOOKS, TabContextMenu, TabMoreMenu, HuddleMoreMenu } = await import('./agent-view/AgentViewMenu');
const { AgentContextMenu } = await import('./agent-tile-menu');
const { useBoardMenu } = await import('./use-board-menu');
const { ToastProvider } = await import('../ui');

const pr: PullRequest = { number: 7, title: 'Fix it', url: 'https://github.com/o/r/pull/7', state: 'open', checks: 'passing' };
const agent: Agent = { ...galleryAgent('running'), name: 'Builder', worktree: '/w/builder', pullRequests: [pr] };
const chat: Agent = { ...agent, huddleChat: true, chatKind: 'implementer' };

/** The ids of the rows a component hands its menu as it draws. */
function rowsOf(element: ReturnType<typeof createElement>): string[] {
  drawn.entries = [];
  renderToStaticMarkup(element);
  return menuIds(drawn.entries as ModelEntry[]);
}

const top = (ids: readonly string[]) => ids.filter((id) => !id.includes('/'));

describe("each agent ⋯ asks for its own place's rows", () => {
  it("a pop-up tab's ⋯, its right-click and a lone agent's header ⋯ have the same rows, its pull requests in Agent, and its right-click reopens a closed tab too", () => {
    const tab = rowsOf(createElement(TabMoreMenu, { agent, menu: NO_MENU_HOOKS() }));
    expect(top(tab)).toEqual(['interrupt', 'pop-out', 'rename', 'run', 'agent', 'delete']);
    expect(tab).toContain('agent/pr-7');
    const rightClick = rowsOf(createElement(TabContextMenu, { id: agent.sessionId, agent, menu: NO_MENU_HOOKS(), at: { x: 0, y: 0 }, onClose: () => {} }));
    // Reopen closed tab, the right-click's own row, has no id.
    expect(rightClick.filter((id) => id !== undefined)).toEqual(tab);
    expect(drawn.entries.slice(-4)).toMatchObject(['separator', { label: 'Reopen closed tab' }, 'separator', { id: 'delete' }]);
    expect(rowsOf(createElement(AgentViewMenu, { agent, menu: NO_MENU_HOOKS() }))).toEqual(tab);
  });

  it("an open agent's menu has its tile's Board rows while its tile is on the board, by the tile's own id", () => {
    const restacked: unknown[] = [];
    const board: TileMenuBoard = { ...NO_TILE_BOARD, onBoard: (id) => id === agent.sessionId, restack: (nodeId, how) => void restacked.push([nodeId, how]) };
    const ids = rowsOf(createElement(TileMenuBoardContext, { value: board }, createElement(AgentViewMenu, { agent, menu: NO_MENU_HOOKS() })));
    expect(top(ids)).toEqual(['interrupt', 'pop-out', 'rename', 'run', 'agent', 'board', 'delete']);
    const rows = (drawn.entries as ModelEntry[]).find((entry) => typeof entry === 'object' && 'id' in entry && entry.id === 'board') as { entries: { id: string; onSelect(): void }[] };
    rows.entries.find((entry) => entry.id === 'front')!.onSelect();
    expect(restacked).toEqual([[tileNodeId('agent', agent.sessionId), 'front']]);
  });

  describe('the tiles it is linked to', () => {
    const lead = { sessionId: 'lead', name: 'Lead' };
    const reviewer: Agent = { ...galleryAgent('running'), sessionId: 'rev', name: 'Checker', reviewOf: agent.sessionId };
    const builder: Agent = { ...agent, ...galleryAgent('idle'), sessionId: agent.sessionId, name: 'Builder', pullRequests: [] };
    const reviewing: ReviewRound = {
      id: 'r1', implementer: builder.sessionId, round: 1, reviewer: 'rev', head: null, status: 'reviewing', doc: null,
      failedBecause: null, createdAt: '2026-01-01T00:00:00.000Z', finishedAt: null, sentAt: null, dismissedAt: null,
    };
    /** A board as the app's own hook answers for it, with a tile for each of these agents and what each is linked to. */
    const linked: [Agent, TileLinks][] = [
      [builder, { from: lead }],
      [{ ...builder, sessionId: 'lead', name: 'Lead' }, {}],
      [reviewer, { from: lead, implementer: builder }],
    ];
    const nodes = linked.map(([each, links]) => ({ id: tileNodeId('agent', each.sessionId), type: 'tile', position: { x: 0, y: 0 }, data: { agent: each, ...links } }) as unknown as BoardNode);
    function OnBoard({ children }: { children?: ReactNode }) {
      const options = {
        editing: { selection: () => ({ nodes: [] }) },
        nodeOf: (nodeId: string) => nodes.find((node) => node.id === nodeId),
        leadPinned: () => undefined,
        handPlaced: () => false,
        movableToDone: () => false,
      };
      const { tileBoard } = useBoardMenu(options as unknown as Parameters<typeof useBoardMenu>[0]);
      return createElement(TileMenuBoardContext, { value: tileBoard }, createElement(GivenReviews, { rounds: [reviewing] }, children));
    }
    const onBoard = (element: ReturnType<typeof createElement>) => rowsOf(createElement(ToastProvider, null, createElement(OnBoard, null, element)));
    /** Its first rows, down to the first line, and the rows of Board that show another tile. */
    const parts = (ids: readonly string[]) => ({
      first: top(ids).slice(0, top(ids).findIndex((id) => id === 'expand' || id === 'pop-out')).filter((id) => id !== 'open'),
      shows: ids.filter((id) => id.startsWith('board/show-')),
    });

    it.each([
      ['an agent under review', builder, { from: lead }, { first: ['waits-on'], shows: ['board/show-lead'] }],
      ['its reviewer', reviewer, { from: lead, implementer: builder }, { first: ['interrupt'], shows: [`board/show-${builder.sessionId}`, 'board/show-lead'] }],
    ] as const)('are in the menu of %s wherever it opens, as in its tile’s', (_who, each, links, expected) => {
      const tile = onBoard(createElement(AgentContextMenu, { nodeId: tileNodeId('agent', each.sessionId), agent: each, links, at: { x: 0, y: 0 }, rename: () => {}, onClose: () => {} }));
      const open = onBoard(createElement(AgentViewMenu, { agent: each, menu: NO_MENU_HOOKS() }));
      expect(parts(open)).toEqual(expected);
      expect(parts(tile).shows).toEqual(expected.shows);
      expect(parts(tile).first).toEqual(expect.arrayContaining([...expected.first]));
      expect(onBoard(createElement(TabMoreMenu, { agent: each, menu: NO_MENU_HOOKS() }))).toEqual(open);
      const huddle = onBoard(createElement(HuddleMoreMenu, { chat: { ...each, huddleChat: true, chatKind: 'implementer' }, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {} }));
      expect(parts(huddle).shows).toEqual(expected.shows);
    });

    /** Presses the row in the last menu drawn, by its id, and says what it asked of the board. */
    const press = (id: string) => {
      const find = (entries: readonly ModelEntry[], path: string): ModelEntry | undefined => {
        const [first, ...rest] = path.split('/');
        const entry = entries.find((each) => typeof each === 'object' && 'id' in each && each.id === first);
        return rest.length === 0 ? entry : find((entry as { entries: ModelEntry[] }).entries, rest.join('/'));
      };
      asked.length = 0;
      (find(drawn.entries as ModelEntry[], id) as { onSelect(): void }).onSelect();
      return [...asked];
    };

    it('come into view with the pop-up or window they were picked in put away first, and from a tile’s own menu with nothing put away', () => {
      const shown = (id: string) => ({ kind: 'agent', id });
      const huddleChat: Agent = { ...builder, huddleChat: true, chatKind: 'implementer' };
      for (const open of [
        createElement(AgentViewMenu, { agent: builder, menu: NO_MENU_HOOKS() }),
        createElement(TabMoreMenu, { agent: builder, menu: NO_MENU_HOOKS() }),
      ]) {
        onBoard(open);
        expect(press('waits-on')).toEqual(['uncover', shown('rev')]);
        expect(press('board/show-lead')).toEqual(['uncover', shown('lead')]);
      }
      onBoard(createElement(HuddleMoreMenu, { chat: huddleChat, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {} }));
      expect(press('board/show-lead')).toEqual(['uncover', shown('lead')]);
      onBoard(createElement(AgentContextMenu, { nodeId: tileNodeId('agent', builder.sessionId), agent: builder, links: { from: lead }, at: { x: 0, y: 0 }, rename: () => {}, onClose: () => {} }));
      expect(press('waits-on')).toEqual([shown('rev')]);
      expect(press('board/show-lead')).toEqual([shown('lead')]);
    });
  });

  it("a huddle's pop-up ⋯: the huddle's rows, then the chat's own, less those that end it", () => {
    const ids = top(rowsOf(createElement(HuddleMoreMenu, { chat, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {} })));
    expect(ids[0]).toBe('huddle-board');
    expect(ids.slice(ids.indexOf('interrupt'))).toEqual(['interrupt', 'pop-out', 'rename', 'run', 'agent', 'close-huddle']);
  });

  it("a huddle's pop-up ⋯ has its Watches… and its pull request, as its header has neither", () => {
    const off = { tile: false, chat: false };
    const watch: HuddleWatch = {
      settings: { reviews: { tile: true, chat: false }, approvals: off, merge: off, checks: off, everyMinutes: 5, nextRound: true },
      pullRequest: { repo: 'o/r', number: 7, url: '', state: 'open' },
      seen: null,
      news: [],
      ask: null,
      checkedAt: null,
      problem: null,
    };
    const ids = top(rowsOf(createElement(HuddleMoreMenu, { chat: { ...chat, watch }, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {} })));
    expect(ids.slice(0, 3)).toEqual(['huddle-board', 'huddle-watches', 'huddle-pr']);
  });

  it("a session window's ⋯: its zone's rows in a group of their own above Delete agent or Close huddle…, which stays last", () => {
    const zone = [{ label: 'Previous', onSelect: () => {} }, { label: 'Next', onSelect: () => {} }];
    rowsOf(createElement(AgentViewMenu, { agent, menu: NO_MENU_HOOKS(), zone }));
    expect(drawn.entries.slice(-5)).toMatchObject(['separator', { label: 'Previous' }, { label: 'Next' }, 'separator', { id: 'delete' }]);
    rowsOf(createElement(HuddleMoreMenu, { chat, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {}, zone }));
    expect(drawn.entries.slice(-5)).toMatchObject(['separator', { label: 'Previous' }, { label: 'Next' }, 'separator', { id: 'close-huddle' }]);
  });

  describe("its Chat view, for a header too narrow for the chat's controls", () => {
    const chatShown: ChatHead = { sessionId: agent.sessionId, widthPlace: 'fullScreen', runs: 'auto', onRuns: () => {} };
    const header = (shown: ChatHead | undefined, zone?: MenuEntry[]) => {
      rowsOf(createElement(AgentViewMenu, { agent, menu: NO_MENU_HOOKS(), chatShown: shown, zone }));
      return drawn.entries;
    };
    /** What its Chat view opens, each row by its label or heading. */
    const rows = (shown: ChatHead) => {
      const found = header(shown).find((entry) => (entry as { label?: string }).label === 'Chat view') as { entries: MenuEntry[] };
      return found.entries.map((entry) => (entry === 'separator' ? '-' : 'heading' in entry ? `# ${entry.heading}` : (entry as { label: string }).label));
    };

    it('is there only while a chat shows, in a group above the zone’s, for one agent and for a huddle', () => {
      const zone = [{ label: 'Next', onSelect: () => {} }];
      expect(header(undefined).some((entry) => (entry as { label?: string }).label === 'Chat view')).toBe(false);
      expect(header(chatShown, zone).slice(-6)).toMatchObject(['separator', { label: 'Chat view' }, 'separator', { label: 'Next' }, 'separator', { id: 'delete' }]);
      rowsOf(createElement(HuddleMoreMenu, { chat, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {}, chatShown }));
      expect(drawn.entries.slice(-4)).toMatchObject(['separator', { label: 'Chat view' }, 'separator', { id: 'close-huddle' }]);
    });

    it('has Expand all, the looks, the look’s width and the colours', () => {
      expect(rows(chatShown).slice(0, 10)).toEqual(['Expand all', '# Look', 'Thread', 'Hover', 'Chips', 'Folded', 'Cards', 'Column', 'Width in full screen', '# Chat colours']);
      expect(rows({ ...chatShown, runs: 'expanded' })[0]).toBe('Collapse all');
    });

    it('presses Expand all, then Collapse all', () => {
      const pressed: string[] = [];
      for (const runs of ['auto', 'expanded'] as const) {
        const row = header({ ...chatShown, runs, onRuns: (mode) => pressed.push(mode) }).find((entry) => (entry as { label?: string }).label === 'Chat view') as { entries: { onSelect(): void }[] };
        row.entries[0]?.onSelect();
      }
      expect(pressed).toEqual(['expanded', 'collapsed']);
    });

    it('offers to hide other agents’ messages only once there are any', () => {
      expect(rows(chatShown)).not.toContain('Hide messages from other agents');
      const drop = holdAgentMessages(agent.sessionId);
      expect(rows(chatShown).slice(-2)).toEqual(['-', 'Hide messages from other agents']);
      drop();
    });
  });

  it("a window of its own has its Close window in a group above the last, so Delete agent or Close huddle… stays last", () => {
    const end = [{ label: 'Close window', onSelect: () => {} }];
    rowsOf(createElement(AgentViewMenu, { agent, menu: NO_MENU_HOOKS(), end }));
    expect(drawn.entries.slice(-4)).toMatchObject(['separator', { label: 'Close window' }, 'separator', { id: 'delete' }]);
    rowsOf(createElement(HuddleMoreMenu, { chat, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {}, end }));
    expect(drawn.entries.slice(-4)).toMatchObject(['separator', { label: 'Close window' }, 'separator', { id: 'close-huddle' }]);
  });

  it("an agent tile's right-click has the tile's rows", () => {
    const ids = top(rowsOf(createElement(AgentContextMenu, { nodeId: 'n1', agent, links: {}, at: { x: 0, y: 0 }, rename: () => {}, onClose: () => {} })));
    expect(ids).toEqual(['watch', 'interrupt', 'expand', 'pop-out', 'rename', 'run', 'agent', 'board', 'ask', 'delete']);
  });
});
