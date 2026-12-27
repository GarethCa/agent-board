import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent, PullRequest, HuddleWatch, SimulatorDevice } from '@agent-board/daemon/protocol';
import type { MenuAction } from '../ui';
import { menuIds, type ModelEntry } from './menu-model';
import { closeHuddleLines, closeHuddleTeam, newAgentsOnRow, prLabel, stopTeam, huddleChatMenu, huddleChatRow, tileMenuEntries, type HuddleChatMenuActions } from './huddle-chat-menu';

const agent = (over: Partial<Agent> = {}) =>
  ({ sessionId: 'chat', name: 'chat', huddleChat: true, chatKind: 'implementer', reviewOf: null, shellHarness: null, plainFolder: false, endedAt: null, state: 'idle', pullRequests: [], ...over }) as Agent;
const chat = agent;
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 725, title: 'Fix it', url: 'https://github.com/o/r/pull/725', state: 'open', checks: 'pending', ...over });
const watched = (number: number, passing: number, total: number) =>
  ({ pullRequest: { repo: 'o/r', number, url: '', state: 'open' }, seen: { checks: { state: 'pending', passing, total } } }) as unknown as HuddleWatch;

const actions = (): HuddleChatMenuActions => ({
  openBoard: vi.fn(),
  openWatches: vi.fn(),
  openPullRequest: vi.fn(),
  setChatKind: vi.fn(),
  setNewAgentsOn: vi.fn(),
  closeHuddle: vi.fn(),
});

const own: ModelEntry[] = [
  { id: 'open', label: 'Open', onSelect: vi.fn() },
  { id: 'pop-out', label: 'Pop out', onSelect: vi.fn() },
  'separator',
  { id: 'delete', label: 'Delete agent', onSelect: vi.fn() },
];
const view: ModelEntry = { id: 'huddle-view-card', label: 'Show as card', onSelect: vi.fn() };

/** The menu's top-level ids, a separator as '—'. */
const top = (entries: readonly ModelEntry[]) => entries.map((entry) => (entry === 'separator' ? '—' : 'heading' in entry ? `# ${entry.heading}` : entry.id));
const row = (entries: readonly ModelEntry[], id: string) => entries.find((entry) => entry !== 'separator' && !('heading' in entry) && entry.id === id) as MenuAction & { id: string; entries?: ModelEntry[] };

describe("a huddle's chat ⋯ menu", () => {
  it("has the huddle's items first, then its views and the agent's own rows, and Close huddle… last", () => {
    const entries = huddleChatMenu({ chat: chat({ watch: watched(725, 3, 7), pullRequests: [pr()] }), helpers: [], views: [view], own, actions: actions() });
    expect(top(entries)).toEqual(['huddle-board', 'huddle-watches', 'huddle-pr', 'huddle-chat', 'huddle-new-agents-on', '—', 'huddle-view-card', '—', 'open', 'pop-out', '—', 'close-huddle']);
    expect(row(entries, 'huddle-board').label).toBe("Open the huddle's board");
    expect(row(entries, 'huddle-watches').label).toBe('Watches…');
    expect(row(entries, 'huddle-pr').label).toBe('PR #725 · checks 3 of 7');
    expect(row(entries, 'huddle-chat').label).toBe('Chat kind: the implementer');
    expect(row(entries, 'huddle-new-agents-on').label).toBe('New agents go on: this huddle');
    expect(row(entries, 'close-huddle').label).toBe('Close huddle…');
  });

  it('adds a simulator from the devices Xcode has, after its pull request, where there is a window to show one', () => {
    const device = { udid: 'pro', name: 'iPhone 17 Pro', runtime: 'iOS 26.1', state: 'booted' } as SimulatorDevice;
    const addSimulator = vi.fn();
    const entries = huddleChatMenu({ chat: chat({ pullRequests: [pr()] }), helpers: [], views: [], own, actions: { ...actions(), addSimulator }, simulators: { xcode: 'installed', devices: [device] } });
    expect(top(entries).slice(0, 4)).toEqual(['huddle-board', 'huddle-pr', 'huddle-simulator', 'huddle-chat']);
    const add = row(entries, 'huddle-simulator');
    expect(add.label).toBe('Add simulator');
    const [phone] = add.entries as (MenuAction & { id: string })[];
    expect(phone!.label).toContain('iPhone 17 Pro');
    phone!.onSelect?.();
    expect(addSimulator).toHaveBeenCalledWith(device);
  });

  it('leaves out Watches… with nothing to open it, the PR row with no pull request, and Chat kind for a chat with none', () => {
    const entries = huddleChatMenu({ chat: chat({ plainFolder: true }), helpers: [], views: [], own, actions: { ...actions(), openWatches: undefined } });
    expect(top(entries)).toEqual(['huddle-board', 'huddle-new-agents-on', '—', 'open', 'pop-out', '—', 'close-huddle']);
    // A chat with no watch has no Watches… either.
    expect(menuIds(huddleChatMenu({ chat: chat(), helpers: [], views: [], own, actions: actions() }))).not.toContain('huddle-watches');
  });

  it("heads its chat's own rows with the chat's name when a helper's tab is shown, as those rows act on the chat", () => {
    const entries = huddleChatMenu({ chat: chat({ name: 'Retry flow' }), helpers: [], views: [], own, actions: actions(), ownHeading: 'Retry flow (chat)' });
    expect(top(entries)).toEqual(['huddle-board', 'huddle-chat', 'huddle-new-agents-on', '—', '# Retry flow (chat)', 'open', 'pop-out', '—', 'close-huddle']);
  });

  it('runs each huddle row', () => {
    const acts = actions();
    const helperPr = pr({ number: 9 });
    const helper = agent({ sessionId: 'h1', name: 'builder', huddle: 'chat', pullRequests: [helperPr] } as Partial<Agent>);
    const entries = huddleChatMenu({ chat: chat({ watch: watched(9, 0, 0) }), helpers: [helper], views: [], own, actions: acts });
    for (const id of ['huddle-board', 'huddle-watches', 'huddle-pr', 'close-huddle']) row(entries, id).onSelect();
    expect(acts.openBoard).toHaveBeenCalledOnce();
    expect(acts.openWatches).toHaveBeenCalledOnce();
    // The PR is the helper's: it opens as the helper's.
    expect(acts.openPullRequest).toHaveBeenCalledWith(helper, helperPr);
    expect(acts.closeHuddle).toHaveBeenCalledOnce();
  });

  it('has no Stop session: the chat never ends alone, leaving its helpers running', () => {
    const run: ModelEntry = { id: 'run', label: 'Run', entries: [{ id: 'pause', label: 'Pause', onSelect: vi.fn() }, 'separator', { id: 'stop', label: 'Stop session', onSelect: vi.fn() }] };
    const entries = huddleChatMenu({ chat: chat(), helpers: [], views: [], own: [...own, run], actions: actions() });
    expect(menuIds(row(entries, 'run').entries!)).toEqual(['pause']);
    // A plain agent keeps it.
    expect(menuIds(row(tileMenuEntries({ chat: chat(), helpers: undefined, views: [], own: [run], actions: actions() }), 'run').entries!)).toEqual(['pause', 'stop']);
  });

  it('has Delete agent only once Close huddle… has ended the chat and its helpers, as deleting the chat leaves its helpers running', () => {
    const ended = '2026-11-20T00:00:00Z';
    const live = huddleChatMenu({ chat: chat({ endedAt: ended }), helpers: [agent({ sessionId: 'h1' })], views: [], own, actions: actions() });
    expect(menuIds(live)).not.toContain('delete');
    const closed = huddleChatMenu({ chat: chat({ endedAt: ended }), helpers: [agent({ sessionId: 'h1', endedAt: ended })], views: [], own, actions: actions() });
    expect(top(closed)).toEqual(['huddle-board', 'huddle-new-agents-on', '—', 'open', 'pop-out', '—', 'delete', '—', 'close-huddle']);
  });

  it('keeps Close huddle… last, disabled, once the chat and its helpers have all ended', () => {
    const ended = '2026-11-20T00:00:00Z';
    const entries = huddleChatMenu({ chat: chat({ endedAt: ended }), helpers: [agent({ sessionId: 'h1', endedAt: ended })], views: [], own, actions: actions() });
    expect(entries.at(-1)).toMatchObject({ id: 'close-huddle', disabled: true, hint: 'Its chat and helpers have ended' });
    // A paused helper still closes.
    const paused = huddleChatMenu({ chat: chat({ endedAt: ended }), helpers: [agent({ sessionId: 'h1', state: 'hibernated', endedAt: ended })], views: [], own, actions: actions() });
    expect(paused.at(-1)).toMatchObject({ id: 'close-huddle', disabled: false });
  });
});

describe('a plain agent', () => {
  it('has no huddle items: its own menu is drawn as it is', () => {
    expect(tileMenuEntries({ chat: agent({ huddleChat: false }), helpers: undefined, views: [], own, actions: actions() })).toBe(own);
  });
});

describe('Chat kind ▸', () => {
  const rows = (entry: ModelEntry | undefined) =>
    (entry as { entries: ModelEntry[] }).entries.map((each) => {
      const action = each as MenuAction & { id: string };
      return { id: action.id, label: action.label, checked: action.checked, hint: action.hint };
    });

  it('names the kind it is, and picks it among its own lead and the implementer', () => {
    expect(huddleChatRow(chat(), vi.fn())).toMatchObject({ id: 'huddle-chat', label: 'Chat kind: the implementer' });
    expect(rows(huddleChatRow(chat(), vi.fn()))).toEqual([
      { id: 'huddle-chat-lead', label: 'Its own lead', checked: false, hint: undefined },
      { id: 'huddle-chat-implementer', label: 'The implementer', checked: true, hint: undefined },
    ]);
    expect(huddleChatRow(chat({ chatKind: 'lead' }), vi.fn())).toMatchObject({ label: 'Chat kind: its own lead' });
  });

  it('says a switch that waits for the builder, or for the chat, to hand off', () => {
    expect(rows(huddleChatRow(chat({ chatKind: 'lead', chatSwitch: 'implementer' }), vi.fn()))).toContainEqual(
      expect.objectContaining({ id: 'huddle-chat-implementer', checked: false, hint: 'after the builder hands off' }),
    );
    expect(rows(huddleChatRow(chat({ chatSwitch: 'lead' }), vi.fn()))).toContainEqual(expect.objectContaining({ id: 'huddle-chat-lead', hint: 'after the chat hands off' }));
  });

  it('asks the daemon for the kind picked', () => {
    const set = vi.fn();
    const lead = (huddleChatRow(chat(), set) as { entries: (MenuAction & { id: string })[] }).entries.find((each) => each.id === 'huddle-chat-lead')!;
    lead.onSelect();
    expect(set).toHaveBeenCalledWith('lead');
  });

  it('is not there for an agent that is no huddle chat, works outside git, or has ended', () => {
    expect(huddleChatRow(chat({ huddleChat: false, chatKind: undefined }), vi.fn())).toBeUndefined();
    expect(huddleChatRow(chat({ plainFolder: true }), vi.fn())).toBeUndefined();
    expect(huddleChatRow(chat({ endedAt: '2026-11-15T00:00:00Z' }), vi.fn())).toBeUndefined();
  });
});

describe('New agents go on ▸', () => {
  const rows = (entry: ModelEntry) =>
    (entry as { entries: (MenuAction & { id: string })[] }).entries.map(({ id, label, checked }) => ({ id, label, checked }));

  it('names where they go, this huddle when it was never set, and picks between this huddle and the board', () => {
    expect(newAgentsOnRow(chat(), vi.fn())).toMatchObject({ id: 'huddle-new-agents-on', label: 'New agents go on: this huddle' });
    expect(rows(newAgentsOnRow(chat({ newAgentsOn: 'board' }), vi.fn()))).toEqual([
      { id: 'huddle-new-agents-on-huddle', label: 'This huddle', checked: false },
      { id: 'huddle-new-agents-on-board', label: 'The board', checked: true },
    ]);
    expect(newAgentsOnRow(chat({ newAgentsOn: 'board' }), vi.fn())).toMatchObject({ label: 'New agents go on: the board' });
  });

  it('asks the daemon for the place picked', () => {
    const set = vi.fn();
    (newAgentsOnRow(chat(), set) as { entries: (MenuAction & { id: string })[] }).entries.find((each) => each.id === 'huddle-new-agents-on-board')!.onSelect();
    expect(set).toHaveBeenCalledWith('board');
  });
});

describe('the PR row', () => {
  it('counts its checks from what the watches last read of that pull request', () => {
    expect(prLabel(pr(), watched(725, 3, 7))).toBe('PR #725 · checks 3 of 7');
  });

  it('says its checks in a word with no count for it, and nothing of checks it has none of', () => {
    expect(prLabel(pr({ checks: 'passing' }), undefined)).toBe('PR #725 · checks passing');
    expect(prLabel(pr({ checks: 'failing' }), watched(1, 2, 3))).toBe('PR #725 · checks failing');
    expect(prLabel(pr({ checks: 'none' }), undefined)).toBe('PR #725');
    expect(prLabel(pr({ state: 'merged', checks: 'passing' }), undefined)).toBe('PR #725 · merged');
    expect(prLabel(pr({ state: 'closed', checks: 'failing' }), undefined)).toBe('PR #725 · closed');
  });

  it('has the merge icon once its pull request is merged, as its chip on the tile has, and the pull request icon until then', () => {
    const icon = (state: PullRequest['state']) => {
      const entries = huddleChatMenu({ chat: chat({ pullRequests: [pr({ state })] }), helpers: [], views: [], own, actions: actions() });
      return renderToStaticMarkup(row(entries, 'huddle-pr').icon as ReactElement);
    };
    expect(icon('merged')).toContain('lucide-git-merge');
    expect(icon('open')).toContain('lucide-git-pull-request');
    expect(icon('draft')).toContain('lucide-git-pull-request');
  });
});

describe('Close huddle…, confirmed', () => {
  const ended = '2026-11-20T00:00:00Z';
  const helper = (sessionId: string, over: Partial<Agent> = {}) => agent({ sessionId, name: sessionId, huddle: 'chat', ...over } as Partial<Agent>);
  const ids = (team: readonly Agent[]) => team.map((each) => each.sessionId);

  it('ends its live and paused helpers first, then its chat, and no one else', () => {
    const board = [chat(), helper('builder'), helper('reviewer', { state: 'hibernated', endedAt: ended }), helper('done', { endedAt: ended }), agent({ sessionId: 'other' })];
    expect(ids(closeHuddleTeam(board, 'chat'))).toEqual(['builder', 'reviewer', 'chat']);
  });

  it('still ends its helpers once its chat has ended, and nothing for a chat gone from the board', () => {
    expect(ids(closeHuddleTeam([chat({ endedAt: ended }), helper('builder')], 'chat'))).toEqual(['builder']);
    expect(closeHuddleTeam([helper('builder')], 'chat')).toEqual([]);
  });

  it('stops each in turn, going on past one that fails, and says which failed', async () => {
    const stopped: string[] = [];
    const failed = await stopTeam([helper('reviewer'), helper('builder'), chat()], async (sessionId) => {
      if (sessionId === 'reviewer') throw new Error('reviewer has already ended');
      stopped.push(sessionId);
    });
    expect(stopped).toEqual(['builder', 'chat']);
    expect(failed.map(({ agent: each, error }) => [each.sessionId, (error as Error).message])).toEqual([['reviewer', 'reviewer has already ended']]);
  });
});

describe('Close huddle?', () => {
  it('says what ends, and that the branches stay', () => {
    expect(closeHuddleLines(chat({ name: 'ACME-12' }), [])).toEqual([
      'ACME-12 ends. Its worktree, branch and conversation stay, and Wake carries it on.',
    ]);
    expect(closeHuddleLines(chat({ name: 'ACME-12' }), [agent({ sessionId: 'h1' }), agent({ sessionId: 'h2', endedAt: '2026-11-20T00:00:00Z' })])).toEqual([
      'ACME-12 and its 1 helper end. Their worktrees, branches and conversations stay, and Wake carries each on.',
    ]);
  });

  it('leaves Wake out when one that ends is a reviewer, which has none', () => {
    expect(closeHuddleLines(chat({ name: 'ACME-12' }), [agent({ sessionId: 'h1', reviewOf: 'chat' })])).toEqual([
      'ACME-12 and its 1 helper end. Their worktrees, branches and conversations stay.',
    ]);
  });

  it('names only the helpers once its chat has ended', () => {
    expect(closeHuddleLines(chat({ endedAt: '2026-11-20T00:00:00Z' }), [agent({ sessionId: 'h1' })])).toEqual([
      'Its 1 helper ends. Its worktree, branch and conversation stay, and Wake carries it on.',
    ]);
  });
});
