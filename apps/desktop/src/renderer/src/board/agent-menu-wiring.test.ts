// Which place each ⋯ asks `agentMenuEntries` for: each component is drawn, and the rows it hands its menu are read.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, HuddleWatch, PullRequest } from '@agent-board/daemon/protocol';
import type { ChatHead } from '../session/ChatControls';
import { holdAgentMessages } from '../session/chat-filter';
import { menuIds, type ModelEntry } from './menu-model';
import { galleryAgent } from './TileGallery';
import type { MenuEntry } from '../ui';

/** The rows the last menu drawn was handed, whether a ⋯ or a right-click menu. */
const drawn = vi.hoisted(() => ({ entries: [] as readonly unknown[] }));
const design = vi.hoisted(() => ({ simplified: false }));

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
vi.mock('./HuddleWatches', () => ({ HuddleWatchesPopover: () => null }));
vi.mock('../design', async (original) => ({ ...(await original<object>()), useSimplified: () => design.simplified }));

const { AgentViewMenu, NO_MENU_HOOKS, TabContextMenu, TabMoreMenu, HuddleMoreMenu } = await import('./agent-view/AgentViewMenu');
const { AgentContextMenu } = await import('./agent-tile-menu');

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

beforeEach(() => {
  design.simplified = false;
});

describe("each agent ⋯ asks for its own place's rows", () => {
  it("a pop-up tab's ⋯ and right-click: its name and run, with no pull-request rows", () => {
    const tab = rowsOf(createElement(TabMoreMenu, { agent, nodeId: 'n1', menu: NO_MENU_HOOKS() }));
    expect(tab.some((id) => id.startsWith('pr-'))).toBe(false);
    expect(top(tab).slice(0, 2)).toEqual(['pause', 'run-gate']);
    expect(rowsOf(createElement(TabContextMenu, { agent, nodeId: 'n1', menu: NO_MENU_HOOKS(), at: { x: 0, y: 0 }, onClose: () => {} }))).toEqual(tab);
  });

  it("a lone agent's header ⋯: its pull requests and a separator, then its tab's rows", () => {
    const header = rowsOf(createElement(AgentViewMenu, { agent, nodeId: 'n1', menu: NO_MENU_HOOKS() }));
    expect(drawn.entries.slice(0, 2)).toMatchObject([{ id: 'pr-7' }, 'separator']);
    expect(header).toEqual(['pr-7', ...rowsOf(createElement(TabMoreMenu, { agent, nodeId: 'n1', menu: NO_MENU_HOOKS() }))]);
  });

  it("a huddle's pop-up ⋯: the huddle's rows, and the chat's own without Open, Pop out or Rename", () => {
    const ids = top(rowsOf(createElement(HuddleMoreMenu, { chat, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {} })));
    expect(ids[0]).toBe('huddle-board');
    expect(ids.at(-1)).toBe('close-huddle');
    for (const own of ['open', 'pop-out', 'rename', 'expand']) expect(ids).not.toContain(own);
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
    rowsOf(createElement(AgentViewMenu, { agent, nodeId: 'n1', menu: NO_MENU_HOOKS(), zone }));
    expect(drawn.entries.slice(-5)).toMatchObject(['separator', { label: 'Previous' }, { label: 'Next' }, 'separator', { id: 'delete' }]);
    rowsOf(createElement(HuddleMoreMenu, { chat, helpers: [], nodeId: 'n1', name: 'T-1', rename: () => {}, zone }));
    expect(drawn.entries.slice(-5)).toMatchObject(['separator', { label: 'Previous' }, { label: 'Next' }, 'separator', { id: 'close-huddle' }]);
  });

  describe("its Chat view, for a header too narrow for the chat's controls", () => {
    const chatShown: ChatHead = { sessionId: agent.sessionId, widthPlace: 'fullScreen', runs: 'auto', rail: false, onRuns: () => {} };
    const header = (shown: ChatHead | undefined, zone?: MenuEntry[]) => {
      rowsOf(createElement(AgentViewMenu, { agent, nodeId: 'n1', menu: NO_MENU_HOOKS(), chatShown: shown, zone }));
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

    it('has Expand all, the looks, the look’s width and the colours, and no looks or width over the Timeline', () => {
      expect(rows(chatShown).slice(0, 10)).toEqual(['Expand all', '# Look', 'Thread', 'Hover', 'Chips', 'Folded', 'Cards', 'Column', 'Width in full screen', '# Chat colours']);
      expect(rows({ ...chatShown, runs: 'expanded' })[0]).toBe('Collapse all');
      expect(rows({ ...chatShown, rail: true }).slice(0, 2)).toEqual(['Expand all', '# Chat colours']);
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

  it("a window of its own has its Close window after them all", () => {
    rowsOf(createElement(AgentViewMenu, { agent, nodeId: 'n1', menu: NO_MENU_HOOKS(), end: [{ label: 'Close window', onSelect: () => {} }] }));
    expect(drawn.entries.slice(-3)).toMatchObject([{ id: 'delete' }, 'separator', { label: 'Close window' }]);
  });

  it("an agent tile's menu follows the design: Classic's, or Simplified's", () => {
    const tile = () => top(rowsOf(createElement(AgentContextMenu, { nodeId: 'n1', agent, links: {}, at: { x: 0, y: 0 }, rename: () => {}, onClose: () => {} })));
    const classic = tile();
    expect(classic).toContain('agent');
    expect(classic).not.toContain('settings');
    design.simplified = true;
    const simplified = tile();
    expect(simplified).toContain('settings');
    expect(simplified).not.toContain('agent');
  });
});
