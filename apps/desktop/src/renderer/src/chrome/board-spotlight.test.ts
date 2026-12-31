import { describe, expect, it } from 'vitest';
import { boardPlace, boardToPickOn, expandedPlace, opensOnOtherBoard, pendingPickStep, pickLanding, popUpPick, popUpPlace, tabHostOf, takesWindowRow, windowOpensBeside, type BoardContext } from './board-spotlight';
import type { ClickOpens } from '../board/click-opens';
import type { BoardSubject } from './spotlight-results';

describe('⇧↵ in ⌘K, on an agent', () => {
  const moss = { kind: 'session', target: { kind: 'agent', id: 'moss' } } as const;
  const ivy = { kind: 'session', target: { kind: 'agent', id: 'ivy' } } as const;
  const pr = { kind: 'pr', repo: 'a/b', number: 1 } as const;

  it("opens nothing beside in an agent's expanded tile, which draws no other agent; a pull request still does", () => {
    // On the board, and on its huddle's own.
    for (const nodeId of ['agent:fern', 'member:fern']) {
      const { opensBeside } = expandedPlace(nodeId, 'fern', true);
      expect(opensBeside?.(moss)).toBe(false);
      expect(opensBeside?.(pr)).toBe(true);
    }
    expect(expandedPlace('shell:s-1', 's-1', false).opensBeside?.(moss)).toBe(true);
  });

  it("opens it beside in an agent's window, unless it is out in a window of its own", () => {
    const opens = windowOpensBeside(true, ['moss']);
    expect([opens(moss), opens(ivy), opens(pr)]).toEqual([false, true, true]);
    expect(windowOpensBeside(false, ['moss'])(moss)).toBe(true);
  });
});

describe('⌘K in an expanded tile', () => {
  it('shows the tile picked on the board, and picking its own session only closes the switcher', () => {
    expect(expandedPlace('agent:s-1', 's-1', true)).toMatchObject({ context: { kind: 'expanded', nodeId: 'agent:s-1', id: 's-1' }, mode: 'show', current: 'agent:s-1' });
  });

  it('opens a pull request or page as a tab of the tile, never from the board, which would open its window over it', () => {
    expect(tabHostOf({ kind: 'expanded', nodeId: 'agent:s-1', id: 's-1' })).toBe('s-1');
    expect(tabHostOf({ kind: 'window', id: 's-2' })).toBe('s-2');
    expect(tabHostOf({ kind: 'board' })).toBeUndefined();
  });
});

describe('⌘K in the pop-up', () => {
  it('opens the agent picked in the pop-up, in its place; picking its own agent only closes the switcher', () => {
    const place = popUpPlace('s-1');
    expect(place).toMatchObject({ context: { kind: 'popup', id: 's-1' }, mode: 'switch', current: 'agent:s-1' });
    expect(place.enterOpens).toBeUndefined();
  });

  it('opens nothing beside the agent, and a pull request or page as from the board: the pop-up takes no tab from it', () => {
    expect(popUpPlace('s-1').opensBeside?.({ kind: 'session', target: { kind: 'agent', id: 's-2' } })).toBe(false);
    expect(tabHostOf({ kind: 'popup', id: 's-1' })).toBeUndefined();
  });

  it('pops up an agent picked; a shell, a zone, a pull request or a row of the Windows group is for the board', () => {
    const agent = { kind: 'agent', agent: { sessionId: 's-2' } } as BoardSubject;
    expect(popUpPick(agent, false)).toBe('s-2');
    // A Windows-group row brings its window back, as from the board.
    expect(popUpPick(agent, true)).toBeUndefined();
    expect(popUpPick({ kind: 'shell', shell: { id: 'sh-1' } } as BoardSubject, false)).toBeUndefined();
    expect(popUpPick({ kind: 'zone', zone: { id: 'z-1' } } as BoardSubject, false)).toBeUndefined();
    expect(popUpPick({ kind: 'pr' } as BoardSubject, false)).toBeUndefined();
  });
});

describe('⌘K on the board', () => {
  it('opens the tile picked, ⇧↵ only showing it; a pull request opens beside as the board says', () => {
    const opens = () => true;
    expect(boardPlace(opens)).toEqual({ context: { kind: 'board' }, mode: 'show', enterOpens: true, opensBeside: opens });
  });
});

describe('where a pick in ⌘K lands', () => {
  const agent = (windowedRow = false) => ({ agent: true, windowedRow });
  const lands = (setting: ClickOpens, context: BoardContext['kind'], pick = agent()) => pickLanding(setting, context, pick);

  it('on the board, or in an expanded tile, the board, which shows its tile or opens it as a double-click does', () => {
    for (const setting of ['popup', 'window', 'maximised', 'expand'] as const) {
      expect(lands(setting, 'board')).toEqual({ lands: 'board', windowed: false });
      expect(lands(setting, 'expanded')).toEqual({ lands: 'board', windowed: false });
    }
  });

  it('in the pop-up, the pop-up, switched to the agent picked', () => {
    expect(lands('popup', 'popup')).toEqual({ lands: 'popup', windowed: false });
    expect(lands('window', 'popup')).toEqual({ lands: 'popup', windowed: false });
  });

  it('in the session window, that window switched to the agent picked, under every setting', () => {
    for (const setting of ['popup', 'window', 'maximised', 'expand'] as const) expect(lands(setting, 'window')).toEqual({ lands: 'switch', windowed: false });
  });

  it("under the pop-up setting, a Windows group row of an agent is the agent's own row: off a session window it never opens one, in one it switches it", () => {
    expect(lands('popup', 'board', agent(true))).toEqual({ lands: 'board', windowed: false });
    expect(lands('popup', 'popup', agent(true))).toEqual({ lands: 'popup', windowed: false });
    expect(lands('popup', 'window', agent(true))).toEqual({ lands: 'switch', windowed: false });
    expect(lands('window', 'board', agent(true))).toEqual({ lands: 'window', windowed: true });
    expect(lands('maximised', 'popup', agent(true))).toEqual({ lands: 'window', windowed: true });
  });

  it('a Windows group row brings its window back, but not for ⇧↵ on the board, which opens nothing', () => {
    expect(takesWindowRow('board', true, true)).toBe(true);
    expect(takesWindowRow('board', true, false)).toBe(false);
    for (const context of ['window', 'popup', 'expanded'] as const) expect(takesWindowRow(context, true, false)).toBe(true);
    expect(takesWindowRow('board', false, true)).toBe(false);
  });

  it('anything but an agent is taken as its row says', () => {
    expect(pickLanding('popup', 'board', { agent: false, windowedRow: true })).toEqual({ windowed: true });
    expect(pickLanding('popup', 'window', { agent: false, windowedRow: false })).toEqual({ windowed: false });
  });
});

describe('a pick on another board', () => {
  const boards = [{ id: 'brd_a' }, { id: 'brd_b' }];
  it("switches to the row's board when it is another one ⌘K knows", () => {
    expect(boardToPickOn('brd_b', 'brd_a', boards, false)).toBe('brd_b');
    expect(boardToPickOn('brd_a', 'brd_a', boards, false)).toBeUndefined();
    expect(boardToPickOn(undefined, 'brd_a', boards, false)).toBeUndefined();
    expect(boardToPickOn('brd_gone', 'brd_a', boards, false)).toBeUndefined();
  });

  it('never switches for a Windows group row: its window comes back over the board shown', () => {
    expect(boardToPickOn('brd_b', 'brd_a', boards, true)).toBeUndefined();
  });

  it("switches for an agent's Windows group row under the pop-up setting, as it is the agent's own row there", () => {
    const { windowed } = pickLanding('popup', 'board', { agent: true, windowedRow: true });
    expect(boardToPickOn('brd_b', 'brd_a', boards, windowed)).toBe('brd_b');
    expect(boardToPickOn('brd_b', 'brd_a', boards, pickLanding('window', 'board', { agent: true, windowedRow: true }).windowed)).toBeUndefined();
  });

  it('opens the session there for ↵ on the board, and for ↵ or ⇧↵ in the pop-up or a session window; ⇧↵ on the board only shows it', () => {
    expect(opensOnOtherBoard('board', true)).toBe(true);
    expect(opensOnOtherBoard('board', false)).toBe(false);
    expect(opensOnOtherBoard('popup', false)).toBe(true);
    expect(opensOnOtherBoard('window', false)).toBe(true);
    expect(opensOnOtherBoard('expanded', false)).toBe(false);
    expect(opensOnOtherBoard('expanded', true)).toBe(true);
  });

  it('waits for the switch, tries once the board is shown, and drops when another board is shown or time runs out', () => {
    const pending = { boardId: 'brd_b', from: 'brd_a', until: 1000 };
    expect(pendingPickStep(pending, 'brd_a', 10)).toBe('wait');
    expect(pendingPickStep(pending, 'brd_b', 10)).toBe('try');
    expect(pendingPickStep(pending, 'brd_c', 10)).toBe('drop');
    expect(pendingPickStep(pending, 'brd_b', 1000)).toBe('drop');
  });
});
