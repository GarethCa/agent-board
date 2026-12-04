import { describe, expect, it } from 'vitest';
import type { Agent, Board, Shell, Zone } from '@agent-board/daemon/protocol';
import type { Node } from '@xyflow/react';
import { arrival, boardStartPath, boardToSwitchTo, cameraKey, currentBoardOf, listsOnBoard, onBoard, sessionsOnBoard, shownOffBoard, showsOn } from './current-board';
import type { SessionWindowEntry } from '../windows/session-windows';
import { UNSAVED_BOARD } from './items/items';

const zone = (id: string, boardId: string): Node => ({ id, type: 'zone', position: { x: 0, y: 0 }, data: { zone: { id, boardId } } });
const agentTile = (sessionId: string, boardId: string | undefined, parentId?: string): Node => ({
  id: `agent:${sessionId}`,
  type: 'tile',
  position: { x: 0, y: 0 },
  ...(parentId !== undefined && { parentId }),
  data: { agent: { sessionId, boardId } },
});
const shellTile = (id: string, boardId: string): Node => ({ id: `shell:${id}`, type: 'tile', position: { x: 0, y: 0 }, data: { shell: { id, boardId } } });
const externalTile = (id: string, parentId?: string): Node => ({
  id: `external:${id}`,
  type: 'tile',
  position: { x: 0, y: 0 },
  ...(parentId !== undefined && { parentId }),
  data: { external: { id } },
});
const item = (id: string, boardId: string | undefined, parentId?: string): Node => ({
  id: `item:${id}`,
  type: 'note',
  position: { x: 0, y: 0 },
  ...(parentId !== undefined && { parentId }),
  data: { item: { id, boardId } },
});
const board = (id: string, position: number): Board => ({ id, position }) as Board;

describe('onBoard', () => {
  const nodes = [
    zone('z1', 'brd_a'),
    zone('z2', 'brd_b'),
    agentTile('a1', 'brd_a', 'z1'),
    agentTile('a2', 'brd_b', 'z2'),
    agentTile('loose-a', 'brd_a'),
    agentTile('loose-b', 'brd_b'),
    shellTile('s1', 'brd_b'),
    item('n1', 'brd_a'),
    item('n2', 'brd_b'),
    item('in-z2', 'brd_b', 'z2'),
    externalTile('x-loose'),
    externalTile('x-in-z2', 'z2'),
  ];
  const ids = (shown: Node[]) => shown.map((node) => node.id);

  it("keeps a board's zones, everything in them, and its loose tiles and items", () => {
    expect(ids(onBoard(nodes, 'brd_a'))).toEqual(['z1', 'agent:a1', 'agent:loose-a', 'item:n1', 'external:x-loose']);
    expect(ids(onBoard(nodes, 'brd_b'))).toEqual(['z2', 'agent:a2', 'agent:loose-b', 'shell:s1', 'item:n2', 'item:in-z2', 'external:x-loose', 'external:x-in-z2']);
  });

  it("shows a session from outside the app in its zone's board, and a loose one on whichever board is open", () => {
    expect(ids(onBoard(nodes, 'brd_a'))).not.toContain('external:x-in-z2');
    expect(ids(onBoard(nodes, 'brd_none'))).toEqual(['external:x-loose']);
  });

  it("puts a node in a zone on its zone's board, whatever its own says", () => {
    expect(ids(onBoard([zone('z1', 'brd_a'), agentTile('odd', 'brd_b', 'z1')], 'brd_a'))).toEqual(['z1', 'agent:odd']);
  });

  it('drops what is inside a zone that is dropped, however deep', () => {
    const nested = [zone('z2', 'brd_b'), item('frame', 'brd_b', 'z2'), item('deep', 'brd_a', 'item:frame')];
    expect(onBoard(nested, 'brd_a')).toEqual([]);
  });

  it('shows an object just made, not yet saved to a board, on the board open, so its text takes the typing at once', () => {
    expect(ids(onBoard([item('new', UNSAVED_BOARD)], 'brd_a'))).toEqual(['item:new']);
  });

  it('shows everything before the boards are listed', () => {
    expect(onBoard(nodes, undefined)).toHaveLength(nodes.length);
  });
});

describe('currentBoardOf', () => {
  const boards = [board('brd_b', 1), board('brd_a', 0)];

  it('is the board last opened', () => expect(currentBoardOf(boards, 'brd_b')?.id).toBe('brd_b'));

  it('is the first in order when the last one is gone or was never saved', () => {
    expect(currentBoardOf(boards, 'brd_gone')?.id).toBe('brd_a');
    expect(currentBoardOf(boards, null)?.id).toBe('brd_a');
  });

  it('is undefined with no boards', () => expect(currentBoardOf([], 'brd_a')).toBeUndefined());
});

it("keeps each board's camera under its own key", () => {
  expect(cameraKey('brd_a')).toBe('camera:brd_a');
  expect(cameraKey('brd_a')).not.toBe(cameraKey('brd_b'));
});

describe('listsOnBoard', () => {
  const zones = [{ id: 'z1', boardId: 'brd_a' }, { id: 'z2', boardId: 'brd_b' }] as Zone[];
  const agents = [
    { sessionId: 'in-z1', zoneId: 'z1', boardId: 'brd_b' },
    { sessionId: 'in-z2', zoneId: 'z2', boardId: 'brd_b' },
    { sessionId: 'loose-a', zoneId: null, boardId: 'brd_a' },
    { sessionId: 'loose-b', zoneId: null, boardId: 'brd_b' },
  ] as Agent[];

  it("keeps a board's zones, the agents in them, and its loose agents", () => {
    const shown = listsOnBoard({ agents, zones }, 'brd_a');
    expect(shown.zones.map((zone) => zone.id)).toEqual(['z1']);
    expect(shown.agents.map((agent) => agent.sessionId)).toEqual(['in-z1', 'loose-a']);
  });

  it('keeps every one before the boards are listed', () => {
    expect(listsOnBoard({ agents, zones }, undefined).agents).toHaveLength(4);
  });
});

describe('one rule for the canvas and the lists', () => {
  const zones = [{ id: 'z1', boardId: 'brd_a' }] as Zone[];
  const agents = [
    { sessionId: 'in-z1', zoneId: 'z1', boardId: 'brd_b' },
    { sessionId: 'loose-b', zoneId: null, boardId: 'brd_b' },
    { sessionId: 'no-board', zoneId: null, boardId: undefined },
  ] as unknown as Agent[];
  const nodes = [
    zone('z1', 'brd_a'),
    ...agents.map((agent) => agentTile(agent.sessionId, agent.boardId, agent.zoneId ?? undefined)),
  ];

  it.each(['brd_a', 'brd_b'])('shows the same agents on %s', (boardId) => {
    const onCanvas = onBoard(nodes, boardId).flatMap((node) => (node.id.startsWith('agent:') ? [node.id.slice('agent:'.length)] : []));
    expect(listsOnBoard({ agents, zones }, boardId).agents.map((agent) => agent.sessionId)).toEqual(onCanvas);
  });

  it('puts a thing in a zone on its zone’s board, a loose one on its own, and one with neither on every board', () => {
    expect(showsOn('brd_a', 'brd_b', 'brd_a')).toBe(true);
    expect(showsOn(undefined, 'brd_b', 'brd_a')).toBe(false);
    expect(showsOn(undefined, undefined, 'brd_a')).toBe(true);
  });
});

describe('shownOffBoard', () => {
  const entry = (kind: SessionWindowEntry['kind'], id: string, placement: SessionWindowEntry['placement']) => ({ kind, id, title: id, placement }) as SessionWindowEntry;

  it("is the window shown for a session the board doesn't hold", () => {
    expect(shownOffBoard([entry('session', 'theirs', 'shown'), entry('session', 'mine', 'docked')], new Set(['mine']))).toBe('theirs');
  });

  it('is none when the shown window is the board’s, a tab window, or none is shown', () => {
    expect(shownOffBoard([entry('session', 'mine', 'shown')], new Set(['mine']))).toBeUndefined();
    expect(shownOffBoard([entry('tabs', 'tabs-1', 'shown')], new Set())).toBeUndefined();
    expect(shownOffBoard([entry('session', 'theirs', 'docked')], new Set())).toBeUndefined();
  });
});

describe('sessionsOnBoard', () => {
  const zones = [{ id: 'z1', boardId: 'brd_a' }] as Zone[];
  const agents = [
    { sessionId: 'in-z1', zoneId: 'z1', boardId: 'brd_b' },
    { sessionId: 'in-huddle', zoneId: null, boardId: 'brd_a' },
    { sessionId: 'theirs', zoneId: null, boardId: 'brd_b' },
  ] as Agent[];
  const shells = [{ id: 'sh-a', zoneId: null, boardId: 'brd_a' }, { id: 'sh-b', zoneId: null, boardId: 'brd_b' }] as Shell[];

  it("holds the board's agents and shells by the board rule, with no tile needed", () => {
    expect([...sessionsOnBoard({ agents, shells, zones }, 'brd_a')].sort()).toEqual(['in-huddle', 'in-z1', 'sh-a']);
  });
});

describe("where a new agent with no zone starts, by its board's default place", () => {
  const placed = (defaultRepo: string | null, defaultFolder: string | null = null) => ({ defaultRepo, defaultFolder }) as Board;

  it('is the default repo, or the folder in it', () => {
    expect(boardStartPath(placed('/code/app'))).toBe('/code/app');
    expect(boardStartPath(placed('/code/app', 'packages/web'))).toBe('/code/app/packages/web');
  });

  it('is nothing for a board with no default repo, or none shown, so the agent asks', () => {
    expect(boardStartPath(placed(null))).toBeNull();
    expect(boardStartPath(undefined)).toBeNull();
  });
});

describe('opening a session on another board', () => {
  const boards = [{ id: 'here' }, { id: 'website' }];
  const zones = [{ id: 'zone-w', boardId: 'website' }];
  const session = (boardId: string | null, zoneId: string | null = null) => ({ boardId, zoneId });

  it("switches to the session's board, its zone's when it is in one", () => {
    expect(boardToSwitchTo(session('website'), boards, zones, 'here')).toBe('website');
    expect(boardToSwitchTo(session('here', 'zone-w'), boards, zones, 'here')).toBe('website');
  });

  it('stays put for one on the board shown, on no board, on a board not listed, or before the boards are', () => {
    expect(boardToSwitchTo(session('here'), boards, zones, 'here')).toBeUndefined();
    expect(boardToSwitchTo(session(null), boards, zones, 'here')).toBeUndefined();
    expect(boardToSwitchTo(session('brd_new'), boards, zones, 'here')).toBeUndefined();
    expect(boardToSwitchTo(session('website'), [], zones, undefined)).toBeUndefined();
  });
});

describe('arrival', () => {
  const boards = [{ id: 'brd_a' }, { id: 'brd_b' }];
  const zones = [{ id: 'z1', boardId: 'brd_b' }];
  const agent = { sessionId: 's1', zoneId: 'z1', boardId: 'brd_b' };

  it('waits while the board shown is still the one the agent was opened from', () => {
    expect(arrival('s1', [agent], boards, zones, 'brd_a')).toEqual({ kind: 'wait' });
  });

  it("opens the agent once its board is shown", () => {
    expect(arrival('s1', [agent], boards, zones, 'brd_b')).toEqual({ kind: 'open', agent });
  });

  it('opens it where it is when its board has gone from the list meanwhile', () => {
    expect(arrival('s1', [agent], [{ id: 'brd_a' }], zones, 'brd_a')).toEqual({ kind: 'open', agent });
  });

  it('opens it when it was moved to the board shown meanwhile', () => {
    expect(arrival('s1', [{ ...agent, zoneId: null, boardId: 'brd_a' }], boards, zones, 'brd_a')).toEqual({ kind: 'open', agent: { ...agent, zoneId: null, boardId: 'brd_a' } });
  });

  it('forgets an agent that has gone meanwhile', () => {
    expect(arrival('s1', [], boards, zones, 'brd_b')).toEqual({ kind: 'forget' });
  });
});
