import { createElement, createRef } from 'react';
import type { Agent, HuddleWatch } from '@agent-board/daemon/protocol';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../../ui';
import { galleryAgent } from '../TileGallery';
import { AgentView, framePlace, type AgentViewFrame, type PopUpBoard } from './AgentView';
import { AgentViewHeader, switchViews } from './AgentViewHeader';
import { NowAction } from './NowAction';

const board: PopUpBoard = { agents: [], desk: { gap: 16, size: 1 }, onError: () => () => {}, expandedMember: () => null };

// Drawn in a tile whose body stands in, as a capture window's does: the header and the row are what is checked here.
const draw = (helpers: readonly ReturnType<typeof galleryAgent>[] | undefined, given: { board?: PopUpBoard; popped?: readonly string[]; on?: string; everyHelper?: boolean; agent?: Partial<Agent> } = {}, more: Partial<AgentViewFrame> = {}) =>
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
          closer: createElement('button', { type: 'button' }, 'Collapse'),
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

  it("puts the watches a huddle has on after its name, its pull request and Watches… in ⋯ only, and no watches on one agent alone", () => {
    const off = { tile: false, chat: false };
    const watch: HuddleWatch = {
      settings: { reviews: { tile: true, chat: false }, approvals: off, merge: off, checks: off, everyMinutes: 5, nextRound: true },
      pullRequest: { repo: 'acme/app', number: 214, url: '', state: 'open' },
      seen: null,
      news: [],
      ask: null,
      checkedAt: null,
      problem: null,
    };
    const agent = { pullRequests: [{ number: 214, title: 'Lock out', url: '', state: 'open', checks: 'pending' }], watch } satisfies Partial<Agent>;
    const huddle = draw([], { board, agent });
    expect(huddle).toMatch(/data-testid="huddle-watch-icon" data-kind="reviews"/);
    // Its header has no chip for its pull request and no eye for its Watches: both are rows of its ⋯, as one agent alone's are.
    expect(huddle).not.toContain('data-testid="huddle-pr"');
    expect(huddle).not.toContain('aria-label="Watches"');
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

  it("leaves merging to the gate beside it only where that gate's pull request is the huddle's", () => {
    const workCategory = { category: 'ready-for-review', label: null, waitingOn: null } as unknown as Agent['workCategory'];
    const pullRequests: Agent['pullRequests'] = [{ number: 214, title: 'Lock out', url: '', state: 'open', checks: 'passing' }];
    const own = draw([], { board, agent: { pullRequests, workCategory } });
    expect(own).toContain('data-testid="agent-popup-merge"');
    expect(own).toContain('data-gate-merges="true"');
    // A helper's pull request: the window's gate is the chat's, so the huddle's Merge is the only way to it.
    const helper = { ...galleryAgent('waiting'), sessionId: 'helper-1', name: 'Build the fix', pullRequests };
    const helpers = draw([helper], { board, agent: { pullRequests: [], workCategory } });
    expect(helpers).toContain('data-testid="agent-popup-merge"');
    expect(helpers).not.toContain('data-gate-merges');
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

  it("draws a huddle's pop-up with its Board first, never closed, then its chat, then a tab for each helper from the start, opening on its chat", () => {
    const helper = { ...galleryAgent('waiting'), sessionId: 'helper-1', name: 'Build the fix', endedAt: null };
    const html = draw([helper], { board, everyHelper: true });
    const at = (text: string) => html.indexOf(text);
    expect(at('>Board<')).toBeGreaterThan(-1);
    expect(html).not.toContain('Close Board');
    expect(at('>Board<')).toBeLessThan(at('data-tab="gallery-waiting"'));
    expect(at('data-tab="gallery-waiting"')).toBeLessThan(at('<span class="session-tab-label">Build the fix</span>'));
    expect(html).toMatch(/data-active="true"[^>]*data-tab="gallery-waiting"/);
    expect(html).not.toContain('Close Build the fix');
  });

  it("draws a huddle expanded in place, given no board, with a tab for each helper from the start and no Board", () => {
    const helper = { ...galleryAgent('waiting'), sessionId: 'helper-1', name: 'Build the fix', endedAt: null };
    for (const on of [undefined, 'helper-1']) {
      const html = draw([helper], { everyHelper: true, ...(on !== undefined && { on }) });
      expect(html).not.toContain('>Board<');
      expect(html).toContain('<span class="session-tab-label">Build the fix</span>');
      // A live helper's tab has no ×, on or not.
      expect(html).not.toContain('Close Build the fix');
    }
  });

  it("gives an ended helper's tab in a huddle's full view its ×, after the live ones", () => {
    const live = { ...galleryAgent('waiting'), sessionId: 'helper-1', name: 'Build the fix', endedAt: null };
    const ended = { ...galleryAgent('waiting'), sessionId: 'helper-2', name: 'Review the fix', endedAt: '2026-12-02T18:00:00Z', state: 'done' as const };
    const html = draw([ended, live], { board, everyHelper: true, on: 'helper-2' });
    expect(html).toContain('Close Review the fix');
    const label = (name: string) => html.indexOf(`<span class="session-tab-label">${name}</span>`);
    expect(label('Build the fix')).toBeGreaterThan(-1);
    expect(label('Build the fix')).toBeLessThan(label('Review the fix'));
  });

  it("keeps a huddle's Board without its full view, as a window of its own draws it, its helpers opening there on demand", () => {
    const helper = { ...galleryAgent('waiting'), sessionId: 'helper-1', name: 'Build the fix', endedAt: null };
    const html = draw([helper], { board });
    expect(html).toContain('>Board<');
    expect(html).not.toContain('<span class="session-tab-label">Build the fix</span>');
  });
});

describe("a frame's own parts of the header", () => {
  it("draws an agent's tab with no status dot, and says its status and since when in the tab's tooltip", () => {
    const helper = { ...galleryAgent('running'), sessionId: 'helper-1', name: 'Build the fix', stateSince: new Date(2020, 2, 4, 9, 5).toISOString() };
    const html = draw([helper], { board, on: 'helper-1' });
    expect(html).not.toContain('agent-popup-tab-dot');
    expect(html).toMatch(/<button[^>]*role="tab"[^>]*title="Build the fix: Working since 4 Mar 2020 09:05"/);
  });

  it('draws what the frame starts its header with before the mark', () => {
    const html = draw(undefined, {}, { start: createElement('span', { 'data-testid': 'frame-start' }) });
    expect(html).toMatch(/data-testid="frame-start".*session-window-mark/s);
  });

  it("keeps the view switch with the name, then the work at the right, then past a thin rule the window's own buttons, ⋯ and its closer last", () => {
    const part = (id: string) => createElement('button', { type: 'button', 'data-testid': id });
    const html = draw([], { board, agent: { state: 'running' } }, { work: part('frame-gate'), buttons: part('frame-window') });
    const order = ['session-window-name', 'data-testid="agent-popup-switch"', 'session-window-head-fill', '>Stop<', 'data-testid="frame-gate"', 'class="ui-island-separator"', 'data-testid="frame-window"', 'aria-label="More"', '>Collapse<'].map((text) => {
      const at = html.indexOf(text);
      expect(at, text).toBeGreaterThan(-1);
      return at;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps its work's words apart from their icons, so a narrow header folds them and each button keeps its name", () => {
    for (const [state, word] of [['running', 'Stop'], ['idle', 'Pause'], ['hibernated', 'Wake']] as const) {
      const html = draw([], { board, agent: { state } });
      expect(html, word).toMatch(new RegExp(`<button[^>]*class="ui-button"[^>]*><svg.*?</svg><span class="agent-popup-work-word">${word}</span></button>`, 's'));
    }
  });

  it("gives the header the frame's focus", () => {
    expect(draw(undefined, {}, { headTabIndex: -1 })).toMatch(/<header class="session-window-head agent-popup-head expanded-tile-head"[^>]*tabindex="-1"/);
  });

  it('drags the OS window from the header of a window of its own only and says where its Stop acts', () => {
    const own: AgentViewFrame = { closer: null, menuEnd: [], drops: [], notice: undefined, onAttachState: () => {} };
    expect(framePlace(undefined)).toEqual({ dragsWindow: false, placement: 'board' });
    expect(framePlace(own)).toEqual({ dragsWindow: true, placement: 'own-window' });
    expect(framePlace({ ...own, onBoard: true })).toEqual({ dragsWindow: false, placement: 'board' });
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
