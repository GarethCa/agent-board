import { describe, expect, it } from 'vitest';
import type { Surface } from '@agent-board/daemon/window-layout';
import type { TabDrag } from './shell-moves';
import { rowTabSurface } from './dropped-layout';
import { agentOfDrag, becomesTile, boardDrop, draggedIn, draggedWithin, givesUp, goesBack, rowAgentDrag, rowViewDrag, simulatorDrag, simulatorDrop, surfaceDrag, surfaceMoveInto, viewDrag, whiteboardOfDrag } from './window-drags';

const agent = { kind: 'agent', id: 'a' } as const;
const tile = { kind: 'shell', id: 't' } as const;
const shell: Surface = { kind: 'shell', shellId: 'x' };
const known = new Map<string, Surface>([
  ['own', { kind: 'own' }],
  ['shell:x', shell],
  ['session:agent:b', { kind: 'session', target: { kind: 'agent', id: 'b' } }],
  ['pr:acme/app#41', { kind: 'pr', repo: 'acme/app', number: 41 }],
  ['web:w1', { kind: 'web', id: 'w1', url: 'http://localhost:5173/' }],
]);

describe('a word of the header, Chat or Terminal', () => {
  const drag = viewDrag('a', 'terminal');
  const none = () => undefined;

  it("is a half of the agent's session in its own window, before it has a tab there", () => {
    expect(draggedWithin(drag, agent, (key) => known.get(key))).toEqual({ kind: 'own-view', view: 'terminal' });
    expect(draggedWithin(drag, { kind: 'agent', id: 'b' }, none)).toBeUndefined();
    expect(draggedWithin({ kind: 'surface', surface: known.get('web:w1')!, from: agent }, agent, none)).toBeUndefined();
  });

  it("is the agent's, joins no other window, and pops a popped-out one back in", () => {
    expect(agentOfDrag(drag)).toBe('a');
    expect(surfaceMoveInto(drag, { kind: 'agent', id: 'b' }, () => false)).toBeUndefined();
    expect(draggedIn(drag, { kind: 'agent', id: 'b' }, ['a'], () => false)).toBeUndefined();
    expect(boardDrop(drag, undefined, true)).toEqual({ kind: 'popIn', owner: agent });
    expect(boardDrop(drag, undefined, false)).toBeUndefined();
    expect(becomesTile(drag)).toBe(false);
  });
});

describe("what a window's tab drags as", () => {
  it('is a shell tab as its shell, which can leave the window; the own tab and another session as surfaces, which stay in it', () => {
    expect(surfaceDrag(shell, agent, { alone: false, canMove: true })).toEqual({ kind: 'tab', shellId: 'x', from: agent });
    expect(surfaceDrag({ kind: 'own' }, agent, { alone: true, canMove: true })).toEqual({ kind: 'surface', surface: { kind: 'own' }, from: agent });
    expect(surfaceDrag(known.get('session:agent:b')!, agent, { alone: false, canMove: true })).toEqual({ kind: 'surface', surface: known.get('session:agent:b')!, from: agent });
  });

  it.each<[string, string, Surface]>([
    ['PR', 'pr:acme/app#41', { kind: 'pr', repo: 'acme/app', number: 41 }],
    ['web', 'web:w1', { kind: 'web', id: 'w1', url: 'http://localhost:5173/' }],
  ])("is a %s tab as a surface, which moves and splits among the window's panes", (_, key, surface) => {
    const drag = surfaceDrag(known.get(key)!, agent, { alone: false, canMove: true });
    expect(drag).toEqual({ kind: 'surface', surface: known.get(key)!, from: agent });
    expect(draggedWithin(drag, agent, (each) => known.get(each))).toEqual(surface);
    expect(draggedWithin(drag, { kind: 'agent', id: 'other' }, (each) => known.get(each))).toBeUndefined();
  });

  it("is a shell tile alone in its window as the tile, to become another's tab, where the board can move it", () => {
    expect(surfaceDrag({ kind: 'own' }, tile, { alone: true, canMove: true })).toEqual({ kind: 'tab', shellId: 't', from: tile });
    expect(surfaceDrag({ kind: 'own' }, tile, { alone: false, canMove: true })).toEqual({ kind: 'surface', surface: { kind: 'own' }, from: tile });
    expect(surfaceDrag({ kind: 'own' }, tile, { alone: true, canMove: false })).toEqual({ kind: 'surface', surface: { kind: 'own' }, from: tile });
  });
});

describe("an agent's tab dragged from the row into the panes under it", () => {
  const helper = known.get('session:agent:b')!;
  const drag = rowAgentDrag('b');

  it('opens there, while no pane has it', () => {
    expect(draggedIn(drag, agent, ['b'], () => false)).toEqual(helper);
    expect(draggedIn(drag, agent, ['b'], (key) => key === 'session:agent:b')).toBeUndefined();
  });

  it("is refused from another window's row, for the window's own agent, and for any other tab", () => {
    expect(draggedIn(drag, agent, [], () => false)).toBeUndefined();
    expect(draggedIn(rowAgentDrag('a'), agent, ['a', 'b'], () => false)).toBeUndefined();
    expect(draggedIn({ kind: 'surface', surface: known.get('pr:acme/app#41')!, from: { kind: 'agent', id: 'b' } }, agent, ['b'], () => false)).toBeUndefined();
    expect(draggedIn({ kind: 'tab', shellId: 'x', from: { kind: 'agent', id: 'b' } }, agent, ['b'], () => false)).toBeUndefined();
  });
});

describe('a tab dropped in another window', () => {
  const tabs = { kind: 'tabs', id: 'popped' } as const;
  const none = () => false;
  const pr = known.get('pr:acme/app#41')!;
  const web = known.get('web:w1')!;
  const session = known.get('session:agent:b')!;

  it('moves a pull request, web or session tab there, where it was dropped, into a session window or a tab window', () => {
    const at = { pane: 'p2', index: 1 };
    expect(surfaceMoveInto({ kind: 'surface', surface: pr, from: agent }, tile, none, at)).toEqual({ kind: 'surface', surface: pr, from: agent, to: { owner: tile, placement: at } });
    expect(surfaceMoveInto({ kind: 'surface', surface: web, from: tabs }, agent, none, at)).toEqual({ kind: 'surface', surface: web, from: tabs, to: { owner: agent, placement: at } });
    expect(surfaceMoveInto({ kind: 'surface', surface: session, from: agent }, tabs, none, at)).toEqual({ kind: 'surface', surface: session, from: agent, to: { owner: tabs, placement: at } });
  });

  it("leaves be a window's own tab, one already shown there, a session dropped on its own window, one back in its own window, and shells", () => {
    const at = { pane: 'main' };
    expect(surfaceMoveInto({ kind: 'surface', surface: pr, from: agent }, tile, none)).toEqual({ kind: 'surface', surface: pr, from: agent, to: { owner: tile } });
    expect(surfaceMoveInto({ kind: 'surface', surface: { kind: 'own' }, from: agent }, tile, none, at)).toBeUndefined();
    expect(surfaceMoveInto({ kind: 'surface', surface: pr, from: agent }, tile, (key) => key === 'pr:acme/app#41', at)).toBeUndefined();
    expect(surfaceMoveInto({ kind: 'surface', surface: session, from: tile }, { kind: 'agent', id: 'b' }, none, at)).toBeUndefined();
    expect(surfaceMoveInto({ kind: 'surface', surface: pr, from: agent }, agent, none, at)).toBeUndefined();
    expect(surfaceMoveInto({ kind: 'tab', shellId: 'x', from: agent }, tabs, none, at)).toBeUndefined();
  });
});

describe('a tab dropped on the board', () => {
  const pr = known.get('pr:acme/app#41')!;
  const session = known.get('session:agent:b')!;
  const tabs = { kind: 'tabs', id: 'popped' } as const;

  it("joins the window of the tile or window it is dropped on, as in a window", () => {
    expect(boardDrop({ kind: 'surface', surface: pr, from: agent }, tile, false)).toEqual({ kind: 'move', move: { kind: 'surface', surface: pr, from: agent, to: { owner: tile } } });
    expect(boardDrop({ kind: 'surface', surface: { kind: 'own' }, from: agent }, tile, false)).toBeUndefined();
  });

  it('on bare board: a session leaves its window, being a tile already, and a popped-out window\'s own tab pops it back in', () => {
    expect(boardDrop({ kind: 'surface', surface: session, from: tabs }, undefined, true)).toEqual({ kind: 'move', move: { kind: 'surface', surface: session, from: tabs, to: null } });
    expect(boardDrop({ kind: 'surface', surface: { kind: 'own' }, from: agent }, undefined, true)).toEqual({ kind: 'popIn', owner: agent });
    expect(boardDrop({ kind: 'surface', surface: { kind: 'own' }, from: agent }, undefined, false)).toBeUndefined();
  });

  it('leaves a pull request or web tab on bare board be: it has no tile to be', () => {
    expect(boardDrop({ kind: 'surface', surface: pr, from: agent }, undefined, true)).toBeUndefined();
    expect(boardDrop({ kind: 'surface', surface: known.get('web:w1')!, from: tabs }, undefined, true)).toBeUndefined();
  });

  it('leaves shells to the moves they have', () => {
    expect(boardDrop({ kind: 'tab', shellId: 'x', from: agent }, undefined, false)).toBeUndefined();
  });
});

describe('a drag that stays in its window', () => {
  it("moves the surface it names, the tile's own for the tile dragged as itself, and nothing from another window or for a pane", () => {
    const of = (key: string) => known.get(key);
    expect(draggedWithin({ kind: 'surface', surface: known.get('session:agent:b')!, from: agent }, agent, of)).toEqual(known.get('session:agent:b'));
    expect(draggedWithin({ kind: 'tab', shellId: 'x', from: agent }, agent, of)).toEqual(shell);
    expect(draggedWithin({ kind: 'tab', shellId: 't', from: tile }, tile, of)).toEqual({ kind: 'own' });
    expect(draggedWithin({ kind: 'tab', shellId: 'x', from: tile }, agent, of)).toBeUndefined();
    expect(draggedWithin({ kind: 'pane', shellId: 'x', sessionId: 'p', from: agent }, agent, of)).toBeUndefined();
  });

  it('gives a pane up let go in the middle of the pane showing it, not at an edge or elsewhere', () => {
    const pane = { kind: 'pane', shellId: 'x', sessionId: 'p', from: agent } as const;
    expect(givesUp(pane, { pane: 'main' }, ['p', 'q'])).toBe(true);
    expect(givesUp(pane, { pane: 'main', edge: 'left' }, ['p', 'q'])).toBe(false);
    expect(givesUp(pane, { pane: 'other' }, ['r'])).toBe(false);
    expect(givesUp({ kind: 'tab', shellId: 'x', from: agent }, { pane: 'main' }, ['p'])).toBe(false);
  });
});

describe("a simulator's tab dragged out of its huddle", () => {
  const phone = simulatorDrag('pro', 'a');

  it('goes on the board let go over it, a tile included, and nowhere let go over a pop-up or a window', () => {
    expect(simulatorDrop(phone, false)).toEqual({ udid: 'pro', sessionId: 'a' });
    expect(simulatorDrop(phone, true)).toBeUndefined();
  });

  it('is the only tab that does, and only from an agent', () => {
    expect(simulatorDrop({ kind: 'tab', shellId: 'x', from: agent }, false)).toBeUndefined();
    expect(simulatorDrop({ kind: 'surface', surface: known.get('web:w1')!, from: agent }, false)).toBeUndefined();
    expect(simulatorDrop({ kind: 'surface', surface: { kind: 'simulator', udid: 'pro' }, from: tile }, false)).toBeUndefined();
  });

  it('goes to a side of its own window, and joins no other', () => {
    const shown = new Map<string, Surface>([['simulator:pro', { kind: 'simulator', udid: 'pro' }]]);
    expect(draggedWithin(phone, agent, (key) => shown.get(key))).toEqual({ kind: 'simulator', udid: 'pro' });
    expect(surfaceMoveInto(phone, { kind: 'agent', id: 'other' }, () => false)).toBeUndefined();
  });
});

describe('a tab let go on the board dimmed behind a pop-up', () => {
  it.each<[string, TabDrag, boolean]>([
    ["a shell's", { kind: 'tab', shellId: 'x', from: agent }, true],
    ["a pane of a shell's split", { kind: 'pane', shellId: 'x', sessionId: 'p', from: agent }, true],
    ["a simulator's", simulatorDrag('pro', 'a'), true],
    ["a whiteboard's", rowViewDrag('a', 'whiteboard:w1'), true],
    ["a whiteboard's in a side", surfaceDrag({ kind: 'whiteboard', id: 'w1' }, agent, { alone: false, canMove: true }), true],
    ["a huddle's Board", rowViewDrag('a', 'board'), false],
    ["an agent's", rowAgentDrag('a'), false],
    ["another agent's in a side", { kind: 'surface', surface: known.get('session:agent:b')!, from: agent }, false],
    ["a web page's", { kind: 'surface', surface: known.get('web:w1')!, from: agent }, false],
    ["a pull request's", { kind: 'surface', surface: { kind: 'pr', repo: 'acme/app', number: 1 }, from: agent }, false],
  ])('%s becomes a tile or goes back', (_, drag, tile) => {
    expect(becomesTile(drag)).toBe(tile);
  });

  it("goes back when it is a whiteboard's and a huddle's own board or a flow board is behind, which takes none", () => {
    expect(becomesTile(rowViewDrag('a', 'whiteboard:w1'), true)).toBe(false);
    expect(becomesTile({ kind: 'tab', shellId: 'x', from: agent }, true)).toBe(true);
    expect(becomesTile(simulatorDrag('pro', 'a'), true)).toBe(true);
  });
});

describe('a tab let go on the board that goes back', () => {
  const from = { kind: 'agent', id: 'a1' } as const;
  const shellTab = { kind: 'tab', shellId: 's1', from } as const;
  const web = { kind: 'surface', surface: { kind: 'web', id: 'w1', url: '' }, from } as const;
  const bare = { agentTile: false, dimmed: false, popped: false };

  it("is an agent's over another agent's expanded tile, not a shell's or a page's", () => {
    const tile = { ...bare, agentTile: true };
    expect(goesBack(rowAgentDrag('a1'), tile)).toBe(true);
    expect(goesBack(shellTab, tile)).toBe(false);
    expect(goesBack(web, tile)).toBe(false);
  });

  it('is any but a shell over the dimmed board, unless it came from a window of its own', () => {
    const dimmed = { ...bare, dimmed: true };
    expect(goesBack(rowAgentDrag('a1'), dimmed)).toBe(true);
    expect(goesBack(web, dimmed)).toBe(true);
    expect(goesBack(shellTab, dimmed)).toBe(false);
    expect(goesBack(web, { ...dimmed, popped: true })).toBe(false);
  });

  it('is none on the bare board', () => {
    expect(goesBack(rowAgentDrag('a1'), bare)).toBe(false);
  });
});

describe('agentOfDrag', () => {
  it("is the agent whose own tab is dragged, or whose tab in another's panes, and none for the rest", () => {
    expect(agentOfDrag(rowAgentDrag('a1'))).toBe('a1');
    expect(agentOfDrag({ kind: 'surface', surface: { kind: 'session', target: { kind: 'agent', id: 'b1' } }, from: { kind: 'agent', id: 'a1' } })).toBe('b1');
    expect(agentOfDrag({ kind: 'surface', surface: { kind: 'todo', sessionId: 'a1' }, from: { kind: 'agent', id: 'a1' } })).toBeUndefined();
    expect(agentOfDrag({ kind: 'tab', shellId: 's1', from: { kind: 'agent', id: 'a1' } })).toBeUndefined();
  });
});

describe('a view dragged from the row of tabs', () => {
  const drag = rowViewDrag('a', 'whiteboard:w1');
  const none = () => undefined;

  it("is a tab of its own agent's panes, while the screen has that view", () => {
    expect(draggedWithin(drag, agent, none, ['whiteboard:w1'])).toEqual({ kind: 'whiteboard', id: 'w1' });
    expect(draggedWithin(drag, agent, none, ['board'])).toBeUndefined();
    expect(draggedWithin(drag, { kind: 'agent', id: 'b' }, none, ['whiteboard:w1'])).toBeUndefined();
  });

  it('is taken by no other window, a Review neither, where one from a pane is', () => {
    const review = rowTabSurface('review:a');
    const other = { kind: 'agent', id: 'b' } as const;
    for (const id of ['board', 'activity', 'whiteboard:w1', 'review:a']) {
      expect(surfaceMoveInto(rowViewDrag('a', id), other, () => false)).toBeUndefined();
      expect(surfaceMoveInto(rowViewDrag('a', id), tile, () => false)).toBeUndefined();
      expect(boardDrop(rowViewDrag('a', id), other, false)).toBeUndefined();
    }
    const fromPane = surfaceDrag(review, agent, { alone: false, canMove: true });
    expect(surfaceMoveInto(fromPane, tile, () => false)).toEqual({ kind: 'surface', surface: review, from: agent, to: { owner: tile } });
    expect(boardDrop(fromPane, other, false)).toMatchObject({ kind: 'move', move: { surface: review, to: { owner: other } } });
    expect(draggedWithin(rowViewDrag('a', 'review:a'), agent, none, ['review:a'])).toEqual(review);
  });

  it("goes back over the dimmed board, but for a whiteboard's, whose frame goes there", () => {
    const dimmed = { agentTile: false, dimmed: true, popped: false };
    for (const id of ['board', 'activity', 'review:a']) expect(goesBack(rowViewDrag('a', id), dimmed)).toBe(true);
    expect(goesBack(drag, dimmed)).toBe(false);
  });

  it("is a whiteboard's from the row or from a side, and no other tab's", () => {
    expect(whiteboardOfDrag(drag)).toBe('w1');
    expect(whiteboardOfDrag(surfaceDrag({ kind: 'whiteboard', id: 'w1' }, agent, { alone: false, canMove: true }))).toBe('w1');
    expect(whiteboardOfDrag(rowViewDrag('a', 'board'))).toBeUndefined();
    expect(whiteboardOfDrag({ kind: 'tab', shellId: 'x', from: agent })).toBeUndefined();
  });
});
