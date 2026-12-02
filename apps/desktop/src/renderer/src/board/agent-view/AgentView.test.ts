import { createElement, createRef } from 'react';
import type { Agent, HuddleWatch } from '@agent-board/daemon/protocol';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../../ui';
import { galleryAgent } from '../TileGallery';
import { AgentView, framePlace, type AgentViewFrame, type PopUpBoard } from './AgentView';
import { AgentViewHeader, switchViews } from './AgentViewHeader';
import { NowAction } from './NowAction';

const board: PopUpBoard = { agents: [], desk: { gap: 16, size: 1 }, onError: () => () => {} };

// Drawn in a tile whose body stands in, as a capture window's does: the header and the row are what is checked here.
const draw = (helpers: readonly ReturnType<typeof galleryAgent>[] | undefined, given: { board?: PopUpBoard; popped?: readonly string[]; on?: string; agent?: Partial<Agent> } = {}, more: Partial<AgentViewFrame> = {}) =>
  renderToStaticMarkup(
    createElement(
      ToastProvider,
      null,
      createElement(AgentView, {
        helpers,
        ...given,
        agent: { ...galleryAgent('waiting'), name: 'The chat', ...given.agent },
        nodeId: 'agent:a1',
        onClose: () => {},
        root: createRef<HTMLElement>(),
        splitting: { split: undefined, onSplit: () => {}, agents: [] },
        frame: {
          buttons: createElement('button', { type: 'button' }, 'Collapse'),
          menuEnd: [],
          drops: [],
          notice: undefined,
          onAttachState: () => {},
          tile: {
            nodeId: 'agent:a1',
            headClassName: 'expanded-tile-head',
            bodyClassName: 'expanded-tile-body nodrag',
            status: createElement('span', { 'data-testid': 'tile-status' }),
            narrow: () => false,
            standIn: createElement('div', { 'data-testid': 'terminal-hidden' }),
          },
          ...more,
        },
      }),
    ),
  );

describe("an open agent's view", () => {
  it('draws one agent alone with its mark, name and status, and no row of tabs', () => {
    const html = draw(undefined);
    expect(html).toContain('session-window-mark');
    expect(html).toContain('data-testid="tile-status"');
    expect(html).not.toContain('role="tabpanel"');
  });

  it("draws a huddle as any agent is, its chat's mark, name and status, and its row with its Board", () => {
    const html = draw([], { board });
    expect(html).toContain('session-window-mark');
    expect(html).toContain('data-testid="tile-status"');
    expect(html).toContain('role="tabpanel"');
  });

  it("names the helper its tab shows in the header, with the huddle it is in, its chat's tab by name, and its chat again once the chat's tab is on", () => {
    const helper = { ...galleryAgent('waiting'), sessionId: 'helper-1', name: 'Build the fix' };
    const name = (html: string) => html.match(/<h2[^>]*class="[^"]*session-window-name[^"]*"[^>]*>([^<]*)</)?.[1];
    const issue = { provider: 'linear', id: 'ACME-18', title: 'Workbench light theme', url: '' } as const;
    const onHelper = draw([helper], { board, on: 'helper-1', agent: { issue } });
    expect(name(onHelper)).toBe('Build the fix');
    // The way back names the chat as its tab and its card do, not its issue's title.
    expect(onHelper).toMatch(/data-testid="agent-view-in-huddle"[^>]*>in The chat</);
    // Beside a helper's tab, the chat's own is drawn as an agent, by name, not as a view named "Terminal".
    expect(onHelper).toContain('<span class="session-tab-label">The chat</span><span class="session-tab-pill">chat</span>');
    expect(onHelper).not.toContain('<span class="session-tab-label">Terminal</span>');
    const onChat = draw([helper], { board });
    expect(name(onChat)).toBe('The chat');
    expect(onChat).not.toContain('agent-view-in-huddle');
  });

  it("puts a huddle's pull request and the watches it has on after its name, and none of them on one agent alone", () => {
    const off = { tile: false, chat: false };
    const watch: HuddleWatch = {
      settings: { reviews: { tile: true, chat: false }, approvals: off, merge: off, checks: off, everyMinutes: 5 },
      pullRequest: { repo: 'acme/app', number: 214, url: '', state: 'open' },
      seen: null,
      news: [],
      ask: null,
      checkedAt: null,
      problem: null,
    };
    const agent = { pullRequests: [{ number: 214, title: 'Lock out', url: '', state: 'open', checks: 'pending' }], watch } satisfies Partial<Agent>;
    const huddle = draw([], { board, agent });
    expect(huddle).toMatch(/data-testid="huddle-pr"[^>]*>.*#214</s);
    expect(huddle).toMatch(/data-testid="huddle-watch-icon" data-kind="reviews"/);
    const alone = draw(undefined, { agent });
    expect(alone).not.toContain('data-testid="huddle-pr"');
    expect(alone).not.toContain('data-testid="huddle-watch-icon"');
  });

  it("marks a huddle whose chat builds it in its header, on the chat's tab only, and no lead's or one agent's alone", () => {
    const helper = { ...galleryAgent('waiting'), sessionId: 'helper-1', name: 'Build the fix' };
    const builds = /data-testid="huddle-builds"[^>]*>.*builds</s;
    expect(draw([helper], { board, agent: { huddleChat: true, chatKind: 'implementer' } })).toMatch(builds);
    expect(draw([helper], { board, on: 'helper-1', agent: { huddleChat: true, chatKind: 'implementer' } })).not.toContain('huddle-builds');
    expect(draw([helper], { board, agent: { huddleChat: true, chatKind: 'lead' } })).not.toContain('huddle-builds');
    expect(draw(undefined, { agent: { huddleChat: true, chatKind: 'implementer' } })).not.toContain('huddle-builds');
  });

  it('keeps the same header, buttons and body for either', () => {
    for (const html of [draw(undefined), draw([])]) {
      expect(html).toMatch(/<header class="session-window-head agent-popup-head expanded-tile-head"/);
      expect(html).toContain('aria-label="More"');
      expect(html).toContain('>Collapse<');
      expect(html).toMatch(/class="agent-popup-body expanded-tile-body nodrag"[^>]*>.*data-testid="terminal-hidden"/s);
    }
  });

  it("gives one agent alone none of a huddle's: no Board view, so no + in its header, whatever its caller passes", () => {
    const alone = draw(undefined);
    expect(alone).not.toContain('data-testid="agent-popup-plus"');
    expect(draw(undefined, { board, popped: ['agent-2'] })).toBe(alone);
  });

  it("gives a huddle its Board, a tab in its row", () => {
    expect(draw([])).not.toContain('>Board<');
    expect(draw([], { board })).toContain('>Board<');
  });
});

describe("a frame's own parts of the header", () => {
  it('draws what the frame starts its header with before the mark, and its lead before ⋯', () => {
    const html = draw(undefined, {}, { start: createElement('span', { 'data-testid': 'frame-start' }), lead: createElement('span', { 'data-testid': 'frame-lead' }) });
    expect(html).toMatch(/data-testid="frame-start".*session-window-mark.*data-testid="frame-lead".*aria-label="More"/s);
  });

  it("gives the header the frame's focus", () => {
    expect(draw(undefined, {}, { headTabIndex: -1 })).toMatch(/<header class="session-window-head agent-popup-head expanded-tile-head"[^>]*tabindex="-1"/);
  });

  it('drags the OS window from the header of a window of its own only, says where its Stop acts, and lets its shell tabs drag out of any frame', () => {
    const own: AgentViewFrame = { buttons: null, menuEnd: [], drops: [], notice: undefined, onAttachState: () => {} };
    expect(framePlace(undefined)).toEqual({ dragsWindow: false, placement: 'board', dragsShells: false });
    expect(framePlace(own)).toEqual({ dragsWindow: true, placement: 'own-window', dragsShells: true });
    expect(framePlace({ ...own, onBoard: true })).toEqual({ dragsWindow: false, placement: 'board', dragsShells: true });
  });
});

describe("a stopped agent's status in its header", () => {
  const head = (frost: boolean) =>
    renderToStaticMarkup(createElement(AgentViewHeader, { agent: galleryAgent('hibernated'), renameAsk: 0, dragsWindow: false, frost, children: null }));

  it("says when it stopped or wakes in a session window's, as the window's own header did; a pop-up's keeps its pill", () => {
    expect(head(true)).toContain('data-testid="frozen-chip"');
    expect(head(false)).not.toContain('frozen-chip');
  });

  it("is marked out as the header's status, so a narrow header gives way in its pill before the name, as main's window header does", () => {
    expect(head(true)).toMatch(/<span class="session-window-head-status">.*frozen-chip/);
    expect(head(false)).toContain('<span class="session-window-head-status"><span class="ui-pill');
  });
});

describe("the header's view switch", () => {
  it('offers Chat and Terminal, and the Timeline between them under the Simplified design', () => {
    expect(switchViews(false).map((view) => view.id)).toEqual(['chat', 'terminal']);
    expect(switchViews(true).map((view) => view.id)).toEqual(['chat', 'timeline', 'terminal']);
  });
});

describe("the header's buttons for what the agent is doing now", () => {
  const now = (onMerge?: () => void) =>
    renderToStaticMarkup(createElement(ToastProvider, null, createElement(NowAction, { agent: galleryAgent('running'), placement: 'board', onMerge })));

  it("puts a huddle's Merge after Stop, only when it can merge", () => {
    expect(now()).not.toContain('data-testid="agent-popup-merge"');
    const html = now(() => {});
    expect(html).toMatch(/>Stop<.*data-testid="agent-popup-merge"[^>]*>.*Merge</s);
  });
});
