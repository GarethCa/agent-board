import { describe, expect, it } from 'vitest';
import { boardPlace, expandedPlace, pickLanding, popUpPick, popUpPlace, tabHostOf, type BoardContext } from './board-spotlight';
import type { ClickOpens } from '../board/click-opens';
import type { BoardSubject } from './spotlight-results';

describe('⌘K in an expanded tile', () => {
  it('shows the tile picked on the board, and picking its own session only closes the switcher', () => {
    expect(expandedPlace('agent:s-1', 's-1')).toEqual({ context: { kind: 'expanded', nodeId: 'agent:s-1', id: 's-1' }, mode: 'show', current: 'agent:s-1' });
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
    expect(place.shiftOpens).toBeUndefined();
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
  it('shows the tile picked, ⇧↵ opening its view; a pull request opens beside as the board says', () => {
    const opens = () => true;
    expect(boardPlace(opens)).toEqual({ context: { kind: 'board' }, mode: 'show', shiftOpens: true, opensBeside: opens });
  });
});

describe('where a pick in ⌘K lands', () => {
  const agent = (windowedRow = false) => ({ agent: true, windowedRow });
  const lands = (setting: ClickOpens, context: BoardContext['kind'], pick = agent()) => pickLanding(setting, context, pick);

  it('on the board, or in an expanded tile, the board: ↵ moves the view to its tile, ⌘↵ opens it as a double-click does', () => {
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

  it('anything but an agent is taken as its row says', () => {
    expect(pickLanding('popup', 'board', { agent: false, windowedRow: true })).toEqual({ windowed: true });
    expect(pickLanding('popup', 'window', { agent: false, windowedRow: false })).toEqual({ windowed: false });
  });
});
