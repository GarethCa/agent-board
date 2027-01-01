import { describe, expect, it } from 'vitest';
import type { Agent, Shell } from '@agent-board/daemon/protocol';
import { boardPlace, boardToPickOn, expandedPlace, opensOnArrival, pendingPickStep, popUpPick, popUpPlace, sessionSubject, tabHostOf, tileSubjectOf, windowOpensBeside } from './board-spotlight';
import type { BoardSubject } from './spotlight-results';

describe('⌘↵ in ⌘K, on an agent', () => {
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
  it('opens the session picked, and picking its own session only closes the switcher', () => {
    expect(expandedPlace('agent:s-1', 's-1', true)).toMatchObject({ context: { kind: 'expanded', nodeId: 'agent:s-1', id: 's-1' }, mode: 'open', current: 'agent:s-1' });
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
  });

  it('opens nothing beside the agent, and a pull request or page as from the board: the pop-up takes no tab from it', () => {
    expect(popUpPlace('s-1').opensBeside?.({ kind: 'session', target: { kind: 'agent', id: 's-2' } })).toBe(false);
    expect(tabHostOf({ kind: 'popup', id: 's-1' })).toBeUndefined();
  });

  it('pops up an agent picked; a shell, a zone or a pull request is for the board', () => {
    const agent = { kind: 'agent', agent: { sessionId: 's-2' } } as BoardSubject;
    expect(popUpPick(agent)).toBe('s-2');
    expect(popUpPick({ kind: 'shell', shell: { id: 'sh-1' } } as BoardSubject)).toBeUndefined();
    expect(popUpPick({ kind: 'zone', zone: { id: 'z-1' } } as BoardSubject)).toBeUndefined();
    expect(popUpPick({ kind: 'pr' } as BoardSubject)).toBeUndefined();
  });
});

describe('⌘K on the board', () => {
  it('shows the tile picked; a pull request opens beside as the board says', () => {
    const opens = () => true;
    expect(boardPlace(opens)).toEqual({ context: { kind: 'board' }, mode: 'show', opensBeside: opens });
  });
});

describe('whose tile the board goes to', () => {
  const url = 'https://github.com/acme/app/pull/7';
  const moss = { sessionId: 'moss', pullRequests: [{ url }], pushedPullRequests: [] } as unknown as Agent;

  it("is the session picked, or the agent whose pull request or document it is; a page's, a zone's and a stranger's pull request's is none", () => {
    const of = (subject: unknown) => tileSubjectOf(subject as BoardSubject, [moss]);
    const agent = { kind: 'agent', agent: moss };
    expect(of(agent)).toEqual(agent);
    expect(of({ kind: 'shell', shell: { id: 'sh' } })).toEqual({ kind: 'shell', shell: { id: 'sh' } });
    expect(of({ kind: 'document', surface: { kind: 'doc', sessionId: 'moss', path: 'a.md' }, agent: moss })).toEqual(agent);
    expect(of({ kind: 'pr', pr: { repo: 'acme/app', number: 7, url } })).toEqual(agent);
    expect(of({ kind: 'pr', pr: { repo: 'acme/app', number: 8, url } })).toBeUndefined();
    expect(of({ kind: 'web', url })).toBeUndefined();
    expect(of({ kind: 'zone', zone: { id: 'z' } })).toBeUndefined();
  });
});

describe('a pick on another board', () => {
  const boards = [{ id: 'brd_a' }, { id: 'brd_b' }];
  it("switches to the row's board when it is another one ⌘K knows", () => {
    expect(boardToPickOn('brd_b', 'brd_a', boards)).toBe('brd_b');
    expect(boardToPickOn('brd_a', 'brd_a', boards)).toBeUndefined();
    expect(boardToPickOn(undefined, 'brd_a', boards)).toBeUndefined();
    expect(boardToPickOn('brd_gone', 'brd_a', boards)).toBeUndefined();
  });

  it('waits for the switch, tries once the board is shown, and drops when another board is shown or time runs out', () => {
    const pending = { boardId: 'brd_b', from: 'brd_a', until: 1000 };
    expect(pendingPickStep(pending, 'brd_a', 10)).toBe('wait');
    expect(pendingPickStep(pending, 'brd_b', 10)).toBe('try');
    expect(pendingPickStep(pending, 'brd_c', 10)).toBe('drop');
    expect(pendingPickStep(pending, 'brd_b', 1000)).toBe('drop');
  });
});

describe('the session a popped-out window asks the tile of', () => {
  const agents = [{ sessionId: 'moss' }] as Agent[];
  const shells = [{ id: 'sh' }] as Shell[];
  const of = (kind: 'session' | 'shell' | 'tabs', id: string) => sessionSubject({ kind, id, title: '' }, agents, shells);

  it('is the agent or shell by its id, and none once it has gone or for a window of tabs', () => {
    expect(of('session', 'moss')).toEqual({ kind: 'agent', agent: agents[0] });
    expect(of('shell', 'sh')).toEqual({ kind: 'shell', shell: shells[0] });
    expect([of('session', 'sh'), of('shell', 'moss'), of('tabs', 'moss')]).toEqual([undefined, undefined, undefined]);
  });
});

describe('opensOnArrival', () => {
  it('waits for the tile, and opens a view without it once time is up, but goes to no tile that is not there', () => {
    const each = ['view', 'beside', 'board', 'follow'] as const;
    expect(each.map((asks) => opensOnArrival(asks, true, false))).toEqual([true, true, true, true]);
    expect(each.map((asks) => opensOnArrival(asks, false, false))).toEqual([false, false, false, false]);
    expect(each.map((asks) => opensOnArrival(asks, false, true))).toEqual([true, true, false, false]);
  });
});
