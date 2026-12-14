import { describe, expect, it } from 'vitest';
import type { Agent, Board, Zone } from '@agent-board/daemon/protocol';
import { alertingCount, boardAlerts, needsYouAcrossBoards, notificationBoardName } from './needs-you-boards';

const board = (id: string, position: number, extra: Partial<Board> = {}): Board => ({
  kind: 'board',
  id,
  name: id,
  icon: null,
  color: '#4f7cff',
  defaultRepo: null,
  defaultFolder: null,
  position,
  pausedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastOpenedAt: null,
  owner: 'ins_1',
  muted: false,
  ...extra,
});

/** An agent at its prompt that flags the user (or, `quiet`, asks nothing), on `boardId` and in `zoneId`. */
const agent = (sessionId: string, boardId: string | null, extra: Partial<Agent> & { quiet?: boolean } = {}): Agent => {
  const { quiet, ...fields } = extra;
  return {
    sessionId,
    name: sessionId,
    boardId,
    zoneId: null,
    state: 'waiting',
    endedAt: null,
    finishedAt: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    permissions: [],
    ask: null,
    removeAsk: null,
    plan: null,
    stepsWait: null,
    ledBy: null,
    seen: false,
    flag: quiet === true ? null : { id: `flag-${sessionId}`, to: 'user', reason: 'look', via: null, at: `2026-12-01T10:0${sessionId.length}:00.000Z` },
    ...fields,
  } as unknown as Agent;
};

const boards = [board('here', 0), board('website', 1), board('recipes', 2, { muted: true }), board('triage', 3, { pausedAt: '2026-12-02T09:00:00.000Z' })];
const agents = [
  agent('a1', 'here'),
  agent('a2', 'here'),
  agent('w1', 'website'),
  agent('r1', 'recipes'),
  agent('r2', 'recipes'),
  agent('t1', 'triage'),
  agent('quiet', 'website', { quiet: true }),
];

describe('needs you across boards', () => {
  it("counts the board shown in the pill, and the other boards' waiting agents apart", () => {
    const counts = needsYouAcrossBoards(boards, agents, 'explicit', 'here');
    expect(counts.here).toBe(2);
    expect(counts.elsewhere.map((needs) => [needs.board.id, needs.waiting.map((entry) => entry.agent.sessionId)])).toEqual([
      ['website', ['w1']],
      ['recipes', ['r1', 'r2']],
    ]);
  });

  it('leaves muted boards out of "+N elsewhere", and lists them last', () => {
    const counts = needsYouAcrossBoards([board('recipes', 0, { muted: true }), board('website', 1), board('here', 2)], agents, 'explicit', 'here');
    expect(counts.elsewhereCount).toBe(1);
    expect(counts.elsewhere.map((needs) => needs.board.id)).toEqual(['website', 'recipes']);
  });

  it('never counts a paused board away from it: its agents are resting', () => {
    const counts = needsYouAcrossBoards(boards, agents, 'explicit', 'here');
    expect(counts.elsewhere.some((needs) => needs.board.id === 'triage')).toBe(false);
    expect(counts.byBoard.get('triage')).toBe(0);
  });

  it('counts everything waiting on the board shown, muted or paused, as its own inbox lists it', () => {
    expect(needsYouAcrossBoards(boards, agents, 'explicit', 'recipes').here).toBe(2);
    expect(needsYouAcrossBoards(boards, agents, 'explicit', 'triage').here).toBe(1);
    expect(needsYouAcrossBoards(boards, agents, 'explicit', 'recipes').byBoard.get('recipes')).toBe(2);
  });

  it("gives the board menu each board's count, a muted one's included", () => {
    const counts = needsYouAcrossBoards(boards, agents, 'explicit', 'here');
    expect(Object.fromEntries(counts.byBoard)).toEqual({ here: 2, website: 1, recipes: 2, triage: 0 });
  });

  it('puts an agent in a zone on its zone’s board, and one on no board on the board shown', () => {
    const zones = [{ id: 'zone-w', boardId: 'website' }] as Zone[];
    const placed = [agent('in-zone', 'here', { zoneId: 'zone-w' }), agent('loose', null)];
    const counts = needsYouAcrossBoards(boards, placed, 'explicit', 'here', zones);
    expect(counts.here).toBe(1);
    expect(counts.elsewhereCount).toBe(1);
    expect(counts.elsewhere[0]?.waiting[0]?.agent.sessionId).toBe('in-zone');
  });

  it('counts an agent already seen only while it flags the user, as the pill always has', () => {
    const counts = needsYouAcrossBoards(boards, [agent('seen', 'website', { quiet: true, seen: true, state: 'needs-permission' })], 'explicit', 'here');
    expect(counts.elsewhereCount).toBe(0);
  });

  it('counts an agent on a board not listed yet nowhere, as no board draws it', () => {
    const counts = needsYouAcrossBoards(boards, [agent('early', 'brd_new')], 'explicit', 'here');
    expect([counts.here, counts.elsewhereCount]).toEqual([0, 0]);
  });

  it("lists the board shown's agents, waiting or not, by the same rule its count goes by", () => {
    const zones = [{ id: 'zone-w', boardId: 'website' }] as Zone[];
    const placed = [agent('in-zone', 'here', { zoneId: 'zone-w' }), agent('loose', null), agent('mine', 'here'), agent('idle', 'here', { quiet: true })];
    const counts = needsYouAcrossBoards(boards, placed, 'explicit', 'here', zones);
    expect(counts.agents.map((each) => each.sessionId)).toEqual(['loose', 'mine', 'idle']);
    expect(counts.here).toBe(2);
  });

  it('counts every waiting agent on the board shown before the boards are listed', () => {
    const counts = needsYouAcrossBoards([], agents, 'explicit', undefined);
    expect(counts.here).toBe(6);
    expect(counts.elsewhere).toEqual([]);
  });
});

describe('the dock badge', () => {
  it('adds up the boards that are neither muted nor paused', () => {
    expect(alertingCount(boards, agents, 'explicit')).toBe(3);
  });

  it('matches the sum of the unmuted boards the board menu shows', () => {
    const counts = needsYouAcrossBoards(boards, agents, 'explicit', 'website');
    const unmuted = boards.filter((each) => !each.muted).reduce((sum, each) => sum + (counts.byBoard.get(each.id) ?? 0), 0);
    expect(alertingCount(boards, agents, 'explicit')).toBe(unmuted);
  });

  it('counts an agent on no board, or on a board not listed yet', () => {
    expect(alertingCount([], [agent('loose', null), agent('early', 'brd_new')], 'explicit')).toBe(2);
  });
});

describe('notifications', () => {
  it('come only from boards that are neither muted nor paused', () => {
    expect(boardAlerts(boards, 'website')).toBe(true);
    expect(boardAlerts(boards, 'recipes')).toBe(false);
    expect(boardAlerts(boards, 'triage')).toBe(false);
    expect(boardAlerts([], 'recipes')).toBe(true);
  });

  it('lead with the board’s name when it is not the board shown', () => {
    const two = [board('here', 0), board('Website', 1)];
    expect(notificationBoardName(two, 'Website', 'here')).toBe('Website');
    expect(notificationBoardName(two, 'here', 'here')).toBeUndefined();
  });

  it('go by the board shown, not the one opened last: after the board shown is deleted, the first is shown', () => {
    // Website was opened after Here, then a later board was deleted while shown: the app falls back to the first.
    const left = [board('here', 0, { lastOpenedAt: '2026-12-01T10:00:00.000Z' }), board('Website', 1, { lastOpenedAt: '2026-12-02T10:00:00.000Z' })];
    expect(notificationBoardName(left, 'here', 'here')).toBeUndefined();
    expect(notificationBoardName(left, 'Website', 'here')).toBe('Website');
  });

  it('name no board while there is only one', () => {
    expect(notificationBoardName([board('here', 0)], 'here', undefined)).toBeUndefined();
  });

  it('take the first board in order as the one shown while it is not known', () => {
    expect(notificationBoardName([board('b', 1), board('a', 0)], 'b', undefined)).toBe('b');
    expect(notificationBoardName([board('b', 1), board('a', 0)], 'a', 'gone')).toBeUndefined();
  });
});
