import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import type { SessionWindows } from '../windows/session-windows';
import { alwaysOpen, BOARD_TAB, REVIEW_TAB, escClosesFromBehind, isViewKey, leaveView, whiteboardOfTab, whiteboardTab, helpersOpenAtFirst, helpersKeptKey, sidebarViews, popUpEnded, popUpHelpers, popUpOpening, popUpPlan, popUpShown, popUpRow, popUpRowOwner, popUpTabOn, popUpTabShown, popUpTarget, popUpViews, viewKeyOf, viewsOpenAtFirst, windowedTiles } from './agent-popup';

import { expandTile, keptOnBoard, pinnedToOpen, windowedExpanded } from './expanded';

const BOARD = { key: 'board', label: 'Board' } as const;

const agent = { sessionId: 'a1' } as Agent;
const windows = (placement: 'shown' | 'docked' | 'popped'): SessionWindows => [{ kind: 'session', id: 'a1', title: 'a1', placement }];

describe('popUpOpening', () => {
  it('opens the pop-up, sending a window shown on the board to the dock', () => {
    expect(popUpOpening([], 'a1')).toBe('open');
    expect(popUpOpening(windows('docked'), 'a1')).toBe('open');
    expect(popUpOpening(windows('shown'), 'a1')).toBe('minimise');
  });

  it('brings a popped-out window forward instead', () => {
    expect(popUpOpening(windows('popped'), 'a1')).toBe('forward');
  });
});

describe('popUpShown', () => {
  it('shows the agent popped up while it is listed', () => {
    expect(popUpShown('a1', [agent], [], [])).toBe(agent);
    expect(popUpShown('a1', [], [], [])).toBeUndefined();
    expect(popUpShown(undefined, [agent], [], [])).toBeUndefined();
  });

  it('gives way to a session window shown on the board', () => {
    expect(popUpShown('a1', [agent], windows('shown'), [])).toBeUndefined();
    expect(popUpShown('a1', [agent], windows('docked'), [])).toBe(agent);
  });

  it('gives way to its tile expanded on the board, so its session is drawn once', () => {
    expect(popUpShown('a1', [agent], [], [{ id: 'agent:a1' }])).toBeUndefined();
    expect(popUpShown('a1', [agent], [], [{ id: 'agent:b2' }])).toBe(agent);
  });
});

describe('popUpEnded', () => {
  it('ends with its agent gone or a session window shown in its place', () => {
    expect(popUpEnded('a1', [], [], [], new Set())).toBe(true);
    expect(popUpEnded('a1', [agent], windows('shown'), [], new Set())).toBe(true);
    expect(popUpEnded('a1', [agent], windows('docked'), [], new Set())).toBe(false);
  });

  it('ends for its tile expanded, but waits for one pinned expanded to be taken off the board', () => {
    expect(popUpEnded('a1', [agent], [], [{ id: 'agent:a1' }], new Set())).toBe(true);
    expect(popUpEnded('a1', [agent], [], [{ id: 'agent:a1' }], new Set(['agent:a1']))).toBe(false);
  });
});

describe('windowedTiles', () => {
  it("counts the agent popped up with the windows' sessions", () => {
    expect(windowedTiles(windows('docked'), undefined)).toEqual(['agent:a1']);
    expect(windowedTiles([], 'b2')).toEqual(['agent:b2']);
  });
});

describe("a pinned tile's pop-up", () => {
  it('takes the tile off the board while it is up, shows once it has, and gives it back pinned at its size when it closes', () => {
    const tile = 'agent:a1';
    const pinned = new Set([tile]);
    const present = new Set([tile]);
    const open = expandTile([], tile, { [tile]: { width: 700, height: 500 } });
    // A double-click asks for the pop-up: no pin keeps the tile on the board.
    expect(keptOnBoard(tile, pinned, open, 'popUp')).toBe(false);
    // The first frame: the tile is still expanded, so the pop-up waits rather than drawing the session twice.
    expect(popUpShown('a1', [agent], [], open)).toBeUndefined();
    expect(popUpEnded('a1', [agent], [], open, pinned)).toBe(false);
    // Up: the tile is taken off, the pin doesn't open it again, and the pop-up shows.
    const up = new Set(windowedTiles([], 'a1'));
    const taken = windowedExpanded(open, [], { open: up, all: up }, present, pinned);
    expect(taken.expanded).toEqual([]);
    expect(pinnedToOpen(pinned, taken.expanded, present, { open: up, all: up }, taken.hidden)).toEqual([]);
    expect(popUpShown('a1', [agent], [], taken.expanded)).toBe(agent);
    // Closed (–, Esc, the scrim): back at its size, still pinned.
    const none = new Set(windowedTiles([], undefined));
    const back = windowedExpanded(taken.expanded, taken.hidden, { open: none, all: none }, present, pinned);
    expect(back.expanded).toEqual(open);
    expect(back.hidden).toEqual([]);
  });
});

describe('escClosesFromBehind', () => {
  it('closes it on an Esc with the focus on the board behind it', () => {
    expect(escClosesFromBehind({ escape: true, typing: false, inPopUp: false })).toBe(true);
  });

  it('leaves an Esc typed into a field, another key, and one inside it to their own', () => {
    expect(escClosesFromBehind({ escape: true, typing: true, inPopUp: false })).toBe(false);
    expect(escClosesFromBehind({ escape: false, typing: false, inPopUp: false })).toBe(false);
    expect(escClosesFromBehind({ escape: true, typing: false, inPopUp: true })).toBe(false);
  });
});

const card = { startup: null, undelivered: [], trustFolder: null, untypedPrompt: null, unsent: null, hooksSilent: false, endedAt: null };
const chat = { ...card, sessionId: 'chat', zoneId: 'z1', huddle: null, huddleChat: true } as unknown as Agent;
const builder = { ...card, sessionId: 'builder', zoneId: 'z1', huddle: 'chat', huddleChat: false } as unknown as Agent;

describe("a huddle's pop-up", () => {
  const designer = { ...card, sessionId: 'designer', zoneId: 'z1', huddle: 'chat', huddleChat: false } as unknown as Agent;
  const elsewhere = { ...card, sessionId: 'far', zoneId: 'z2', huddle: 'chat', huddleChat: false } as unknown as Agent;
  const other = { ...card, sessionId: 'other', zoneId: 'z1', huddle: null, huddleChat: false } as unknown as Agent;

  it("holds the helpers its huddle holds, in their order", () => {
    expect(popUpHelpers(chat, [chat, designer, other, builder, elsewhere])).toEqual([designer, builder]);
  });

  it('has no helpers for an agent that is no huddle; a starting huddle is one, holding none of them yet', () => {
    expect(popUpHelpers(other, [chat, designer, other])).toBeUndefined();
    const starting = { ...chat, startup: { phase: 'starting' } } as unknown as Agent;
    expect(popUpHelpers(starting, [starting, designer])).toEqual([]);
  });

  it('puts its Board first, then the chat, then only the helpers opened, in their order, each one closable', () => {
    expect(popUpRow(chat, [designer, builder], [BOARD], { opened: ['builder', 'designer'] }).map((tab) => [tab.key, tab.kind, tab.agent?.sessionId, tab.helper])).toEqual([
      ['board', 'view', undefined, false],
      ['chat', 'agent', 'chat', false],
      ['designer', 'agent', 'designer', true],
      ['builder', 'agent', 'builder', true],
    ]);
    // Opened on none, its row is a lone agent's with its Board: the helpers wait on the Board until one is opened.
    expect(popUpRow(chat, [designer, builder], [BOARD], { opened: [] }).map((tab) => tab.key)).toEqual(['board', 'chat']);
  });

  it("in its full view, puts an ended helper's tab after the live ones', closable, and drops it once closed until it runs again", () => {
    const ended = { ...designer, endedAt: '2026-12-02T18:00:00Z', state: 'done' } as Agent;
    const row = (closed: readonly string[], helpers: readonly Agent[]) => popUpRow(chat, helpers, [], { opened: [], everyHelper: true, closed }).map((tab) => [tab.key, tab.kept]);
    expect(row([], [ended, builder])).toEqual([['chat', undefined], ['builder', true], ['designer', undefined]]);
    expect(row(['designer'], [ended, builder])).toEqual([['chat', undefined], ['builder', true]]);
    // Run again, it is live, so its tab is back, kept.
    expect(row(['designer'], [designer, builder])).toEqual([['chat', undefined], ['designer', true], ['builder', true]]);
  });

  it('in its full view, has a tab for each live agent in the huddle, none of them closable, whatever was opened', () => {
    expect(popUpRow(chat, [designer, builder], [], { opened: [], everyHelper: true }).map((tab) => [tab.key, tab.helper, tab.kept])).toEqual([
      ['chat', false, undefined],
      ['designer', true, true],
      ['builder', true, true],
    ]);
  });

  it('opens with the helper it was opened on (Answer, Needs you) as its one helper tab, or none', () => {
    expect(helpersOpenAtFirst('builder', [designer, builder])).toEqual(['builder']);
    expect(helpersOpenAtFirst(undefined, [designer, builder])).toEqual([]);
    expect(helpersOpenAtFirst('gone', [designer, builder])).toEqual([]);
  });

  it('opens again with the helpers it had open last time, in their order, then the one it was opened on; one gone has no tab', () => {
    expect(helpersOpenAtFirst(undefined, [designer, builder], ['builder', 'designer'])).toEqual(['builder', 'designer']);
    expect(helpersOpenAtFirst('builder', [designer, builder], ['designer'])).toEqual(['designer', 'builder']);
    expect(helpersOpenAtFirst('builder', [designer, builder], ['builder'])).toEqual(['builder']);
    expect(helpersOpenAtFirst(undefined, [builder], ['designer', 'builder'])).toEqual(['builder']);
  });

  it("keeps a huddle's open helpers beside its kept order, under a key of their own", () => {
    expect(helpersKeptKey(chat)).toBe('huddle:chat:helpers');
    expect(helpersKeptKey(chat)).not.toBe(popUpRowOwner(chat));
  });

  it("keeps each agent's one Chat | Terminal pick where its pop-up reads it: a huddle's for its chat and helpers", () => {
    const agents = [chat, designer, other, builder, elsewhere];
    expect(viewKeyOf(chat, agents)).toBe('huddle:chat');
    expect(viewKeyOf(designer, agents)).toBe('huddle:chat');
    expect(viewKeyOf(other, agents)).toBe(other.sessionId);
    expect(viewKeyOf(elsewhere, agents)).toBe(elsewhere.sessionId);
    // Its pop-out and expanded tile, which know only it, read the chat's the same way.
    expect(viewKeyOf(chat, [chat])).toBe('huddle:chat');
    // A chat that holds none of its helpers for now keeps its huddle's pick; they have pop-ups of their own.
    const starting = { ...chat, startup: { phase: 'starting' } } as unknown as Agent;
    expect(viewKeyOf(starting, [starting, designer])).toBe('huddle:chat');
    expect(viewKeyOf(designer, [starting, designer])).toBe('designer');
  });

  it("keeps its row's order under its chat's session id", () => {
    expect(popUpRowOwner(chat)).toBe('huddle:chat');
  });

  it('shows its Board on the Board tab, else the agent on, as before', () => {
    expect(popUpTabOn('board', undefined, chat, [designer, builder], [], ['board'])).toBe('board');
    expect(popUpTabOn('chat', undefined, chat, [designer, builder], [], ['board'])).toBe(chat);
    expect(popUpTabOn('builder', undefined, chat, [designer, builder], ['builder'], ['board'])).toBe(chat);
    expect(popUpTabOn('designer', undefined, chat, [designer, builder], [], ['board'])).toBe(designer);
  });

  it('shows a view only while its tab is open, else the chat', () => {
    expect(popUpTabOn('review', 'designer', chat, [designer], [], ['board', 'review'])).toBe('review');
    expect(popUpTabOn('review', undefined, chat, [designer], [], ['board'])).toBe(chat);
    // A view gone while on (its review dismissed elsewhere) shows the agent that was under it, not the chat.
    expect(popUpTabOn('review', 'designer', chat, [designer], [], ['board'])).toBe(designer);
  });

  it("puts the views open first, without the chat's pill for one agent alone", () => {
    const activity = { key: 'activity', label: 'Activity' } as const;
    expect(popUpRow(other, [], [activity], { huddle: false }).map((tab) => [tab.key, tab.kind, tab.view?.label, tab.chat])).toEqual([
      ['activity', 'view', 'Activity', false],
      ['other', 'agent', undefined, false],
    ]);
  });
  it('opens on the chat, or on the helper it was opened on while the huddle holds it', () => {
    expect(popUpTabShown(undefined, chat, [designer, builder])).toBe(chat);
    expect(popUpTabShown('builder', chat, [designer, builder])).toBe(builder);
    expect(popUpTabShown('gone', chat, [designer, builder])).toBe(chat);
  });
});

describe('what a pop-up opens on', () => {
  const lone = { ...card, sessionId: 'lone', zoneId: 'z1', huddle: null, huddleChat: false } as unknown as Agent;

  it('opens an agent on itself, and a huddle on the tab it names', () => {
    expect(popUpTarget(lone, undefined, [lone])).toEqual({ agent: lone });
    expect(popUpTarget(chat, 'builder', [chat, builder])).toEqual({ agent: chat, on: 'builder' });
  });

  it("opens a helper its huddle holds as its huddle, on its own tab", () => {
    expect(popUpTarget(builder, undefined, [chat, builder])).toEqual({ agent: chat, on: 'builder' });
  });
});

describe('what popping a huddle up does', () => {
  const agents = [chat, builder];
  const popped = (id: string): SessionWindows => [{ kind: 'session', id, title: id, placement: 'popped' }];
  const shown = (id: string): SessionWindows => [{ kind: 'session', id, title: id, placement: 'shown' }];

  it('pops the huddle up on the tab asked for', () => {
    expect(popUpPlan(chat, undefined, agents, [])).toEqual({ kind: 'pop-up', chat, minimise: [] });
    expect(popUpPlan(chat, 'builder', agents, [])).toEqual({ kind: 'pop-up', chat, on: 'builder', minimise: [] });
  });

  it('brings a helper popped out into its own window forward there, so its session is drawn once', () => {
    expect(popUpPlan(chat, 'builder', agents, popped('builder'))).toEqual({ kind: 'forward', agent: builder });
    expect(popUpPlan(builder, undefined, agents, popped('builder'))).toEqual({ kind: 'forward', agent: builder });
  });

  it('brings a popped-out chat forward, and sends the windows shown on the board to the dock', () => {
    expect(popUpPlan(chat, undefined, agents, popped('chat'))).toEqual({ kind: 'forward', agent: chat });
    expect(popUpPlan(chat, 'builder', agents, shown('builder'))).toEqual({ kind: 'pop-up', chat, on: 'builder', minimise: ['builder'] });
    expect(popUpPlan(chat, undefined, agents, shown('chat'))).toEqual({ kind: 'pop-up', chat, minimise: ['chat'] });
  });

  it('shows no tab of a helper popped out into its own window: its chat instead', () => {
    expect(popUpTabShown('builder', chat, [builder], ['builder'])).toBe(chat);
    expect(popUpTabShown('builder', chat, [builder], [])).toBe(builder);
  });
});

describe("a pop-up's views", () => {
  it("lists a huddle's Board first, then Activity, then the latest review's round", () => {
    expect(popUpViews({ board: true, activity: true, reviewRound: 2 })).toEqual([
      { key: 'board', label: 'Board' },
      { key: 'activity', label: 'Activity' },
      { key: 'review', label: 'Review · round 2' },
    ]);
  });

  it('has no Board for one agent alone, no Activity without a log, and no Review before a round', () => {
    expect(popUpViews({ board: false, activity: true, reviewRound: undefined })).toEqual([{ key: 'activity', label: 'Activity' }]);
    expect(popUpViews({ board: false, activity: false, reviewRound: undefined })).toEqual([]);
  });

  it('opens with its overview open, the Board, and every other view closed', () => {
    expect(viewsOpenAtFirst(popUpViews({ board: true, activity: true, reviewRound: 1 }))).toEqual(['board']);
    expect(viewsOpenAtFirst(popUpViews({ board: false, activity: true, reviewRound: 1 }))).toEqual([]);
  });

  it('lists in its sidebar only the views it can open or go to there: never the Board, always a tab of its own', () => {
    expect(sidebarViews(popUpViews({ board: true, activity: true, reviewRound: 1 })).map((view) => view.key)).toEqual(['activity', 'review']);
    expect(sidebarViews(popUpViews({ board: true, activity: false, reviewRound: undefined }))).toEqual([]);
    expect(sidebarViews(popUpViews({ board: false, activity: true, reviewRound: undefined })).map((view) => view.key)).toEqual(['activity']);
  });
});

describe("a huddle's whiteboards in its pop-up", () => {
  const chat = { sessionId: 'chat' } as Agent;
  const helper = { sessionId: 'helper' } as Agent;
  const views = popUpViews({ board: true, activity: true, reviewRound: undefined, whiteboards: [{ id: 'w1', title: 'Login flow' }] });
  const key = whiteboardTab('w1');

  it('are views named by their titles, after the others', () => {
    expect(views.map((view) => view.label)).toEqual(['Board', 'Activity', 'Login flow']);
    expect(whiteboardOfTab(key)).toBe('w1');
    expect(whiteboardOfTab('board')).toBeUndefined();
  });

  it('go after its agents in the row, always open and never in the sidebar', () => {
    const row = popUpRow(chat, [helper], views, { huddle: true, opened: ['helper'], everyHelper: true, closed: [] });
    expect(row.map((tab) => tab.key)).toEqual(['board', 'activity', 'chat', 'helper', key]);
    expect(alwaysOpen(key)).toBe(true);
    expect(sidebarViews(views).map((view) => view.key)).toEqual(['activity']);
  });

  it('are views by key alone, so one just made can be gone to before it is listed', () => {
    expect(isViewKey(key)).toBe(true);
    expect(isViewKey('chat')).toBe(false);
  });
});

describe('a tab the user opens while a view is on', () => {
  const pickedFrom = (view: string | undefined) => {
    const picked: string[] = [];
    leaveView({ view, shown: { sessionId: 'helper' }, pick: (key) => void picked.push(key) });
    return picked;
  };

  it('goes back to the agent under the Board or the Review, whose panes hold the new tab', () => {
    expect(pickedFrom(BOARD_TAB)).toEqual(['helper']);
    expect(pickedFrom(REVIEW_TAB)).toEqual(['helper']);
  });

  it('leaves the row as it is with no view on', () => {
    expect(pickedFrom(undefined)).toEqual([]);
  });

  it('leaves the row as it is once another agent is picked, a shell slow to start then coming up behind', () => {
    const pick = vi.fn();
    leaveView({ view: BOARD_TAB, shown: { sessionId: 'helper' }, pick }, 'chat');
    expect(pick).not.toHaveBeenCalled();
    leaveView({ view: BOARD_TAB, shown: { sessionId: 'helper' }, pick }, 'helper');
    expect(pick).toHaveBeenCalledWith('helper');
  });
});
