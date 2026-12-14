import { describe, expect, it } from 'vitest';
import type { Agent, Board, Shell, Zone } from '@agent-board/daemon/protocol';
import { boardPreview, boardsMatching, boardTally, homeKey, isRunning, keepUnchanged, listsByBoard, needsYouLine, PREVIEW_MAX_TILES, PREVIEW_MIN_SPAN, type BoardLists } from './boards-home';

const board = (id: string, extra: Partial<Board> = {}): Board => ({
  kind: 'board',
  id,
  name: id,
  icon: null,
  color: '#4f7cff',
  defaultRepo: null,
  defaultFolder: null,
  position: 0,
  pausedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastOpenedAt: null,
  owner: 'install-1',
  muted: false,
  ...extra,
});

const zone = (id: string, boardId: string, x: number, y: number): Zone => ({ id, boardId, color: '#2f9e44', x, y, width: 600, height: 400 }) as unknown as Zone;

const agent = (sessionId: string, extra: Partial<Agent> = {}): Agent =>
  ({ sessionId, zoneId: null, boardId: 'one', position: { x: 0, y: 0, z: null }, state: 'idle', endedAt: null, flag: null, seen: true, huddle: null, huddleChat: false, permissions: [], startup: null, undelivered: [], trustFolder: null, untypedPrompt: null, unsent: null, hooksSilent: false, shellSessionId: null, shellHarness: null, ...extra }) as unknown as Agent;

const shell = (id: string, extra: Partial<Shell> = {}): Shell => ({ id, zoneId: null, boardId: 'one', position: { x: 0, y: 0, z: null }, owner: null, ...extra }) as unknown as Shell;

const asking = { flag: { to: 'user' }, seen: false } as unknown as Partial<Agent>;

/** Each board's tally, by id, as the home counts them. */
const boardTallies = (boards: Board[], agents: Agent[], zones: Zone[]) =>
  new Map([...listsByBoard(boards.map((each) => each.id), { agents, shells: [], zones })].map(([id, own]) => [id, boardTally(own)]));

describe('the running count', () => {
  it('counts live agents mid-turn, starting, handing off or on a command', () => {
    for (const state of ['running', 'thinking', 'starting', 'handing-off', 'on-command'] as const) expect(isRunning(agent('a', { state }))).toBe(true);
  });

  it('leaves out agents at their prompt, waiting, hibernated or ended', () => {
    for (const state of ['idle', 'waiting', 'needs-permission', 'hibernated', 'failed'] as const) expect(isRunning(agent('a', { state }))).toBe(false);
    expect(isRunning(agent('a', { state: 'running', endedAt: '2026-12-01T00:00:00.000Z' }))).toBe(false);
  });

  it('counts a resting agent as live, so a paused board says how many rest on it', () => {
    const resting = agent('r', { state: 'hibernated', endedAt: '2026-12-01T00:00:00.000Z' });
    expect(boardTallies([board('one')], [resting], []).get('one')).toEqual({ zones: 0, running: 0, live: 1 });
  });

  it('counts each board’s zones, running agents and live agents, by the board rule: an agent in a zone is on its zone’s board', () => {
    const zones = [zone('z2', 'two', 0, 0)];
    const ended = agent('d', { endedAt: '2026-12-01T00:00:00.000Z' });
    const agents = [agent('a', { state: 'running' }), agent('b', { state: 'thinking', zoneId: 'z2', boardId: 'one' }), agent('c', { state: 'idle' }), ended];
    expect(Object.fromEntries(boardTallies([board('one'), board('two'), board('three')], agents, zones))).toEqual({
      one: { zones: 0, running: 1, live: 2 },
      two: { zones: 1, running: 1, live: 1 },
      three: { zones: 0, running: 0, live: 0 },
    });
  });
});

describe('the search field', () => {
  it('keeps the boards whose name has the query in it, any case, in order', () => {
    const boards = [board('Payments'), board('Docs'), board('Pay later')];
    expect(boardsMatching(boards, ' pay ').map((each) => each.id)).toEqual(['Payments', 'Pay later']);
  });

  it('keeps every board for a blank query', () => {
    expect(boardsMatching([board('a'), board('b')], '  ')).toHaveLength(2);
  });
});

describe('the needs-you line', () => {
  it('sums the unmuted boards and says how many', () => {
    const boards = [board('a'), board('b'), board('muted', { muted: true }), board('none')];
    expect(needsYouLine(boards, new Map([['a', 3], ['b', 1], ['muted', 2]]))).toBe('4 need you on 2 boards');
  });

  it('names no boards when only one asks, and says nothing when none does', () => {
    expect(needsYouLine([board('a')], new Map([['a', 1]]))).toBe('1 needs you');
    expect(needsYouLine([board('a'), board('m', { muted: true })], new Map([['m', 2]]))).toBeUndefined();
  });
});

describe('a board’s preview', () => {
  const lists = (agents: Agent[], shells: Shell[] = [], zones: Zone[] = []): BoardLists => ({ agents, shells, zones });
  /** Board `boardId`'s preview, from every board's lists. */
  const preview = (boardId: string, all: BoardLists, options?: { marks?: boolean }) => boardPreview(listsByBoard([boardId], all).get(boardId)!, 'explicit', options);

  it('draws its zones and places a zone’s tiles inside it, a loose tile where it is', () => {
    const drawn = preview('one', lists([agent('in', { zoneId: 'z', position: { x: 20, y: 40, z: null } }), agent('loose', { position: { x: 900, y: 10, z: null } })], [], [zone('z', 'one', 100, 200)]));
    expect(drawn.zones).toEqual([{ id: 'z', color: '#2f9e44', x: 100, y: 200, width: 600, height: 400 }]);
    expect(drawn.tiles.map(({ id, x, y }) => ({ id, x, y }))).toEqual([
      { id: 'in', x: 120, y: 240 },
      { id: 'loose', x: 900, y: 10 },
    ]);
  });

  it('marks the tiles waiting on you', () => {
    const drawn = preview('one', lists([agent('asks', asking), agent('quiet')]));
    expect(drawn.tiles.map(({ id, waiting }) => [id, waiting])).toEqual([
      ['asks', true],
      ['quiet', false],
    ]);
  });

  it('marks a huddle’s tile when a helper its card holds is waiting, and draws no tile for the helper', () => {
    const chat = agent('chat', { huddleChat: true, zoneId: 'z', position: { x: 0, y: 0, z: null } });
    const helper = agent('helper', { huddle: 'chat', zoneId: 'z', position: { x: 300, y: 0, z: null }, ...asking });
    const drawn = preview('one', lists([chat, helper], [], [zone('z', 'one', 0, 0)]));
    expect(drawn.tiles.map(({ id, waiting }) => [id, waiting])).toEqual([['chat', true]]);
  });

  it('leaves out another board’s things, tiles with no place yet, and shells that are a window’s tabs', () => {
    const drawn = preview('one',
      lists([agent('other', { boardId: 'two' }), agent('unplaced', { position: null })], [shell('tile'), shell('tab', { owner: { agent: 'x' } } as unknown as Partial<Shell>)], [zone('z2', 'two', 0, 0)]));
    expect(drawn.zones).toEqual([]);
    expect(drawn.tiles.map((tile) => tile.id)).toEqual(['tile']);
  });

  it('frames everything it draws with a margin, and has no frame for an empty board', () => {
    const wide = [zone('z', 'one', 0, 0), zone('far', 'one', 2400, 600)];
    expect(preview('one', lists([], [], wide)).frame).toEqual({ x: -180, y: -180, width: 3360, height: 1360 });
    expect(preview('one', lists([])).frame).toBeUndefined();
  });

  it('draws a sparse board at the same small scale, centred, so one tile never fills the map', () => {
    const { frame } = preview('one', lists([agent('alone', { position: { x: 0, y: 0, z: null }, ...asking })]));
    expect(frame).toEqual({ x: (256 - PREVIEW_MIN_SPAN.width) / 2, y: (136 - PREVIEW_MIN_SPAN.height) / 2, ...PREVIEW_MIN_SPAN });
    expect(preview('one', lists([], [], [zone('z', 'one', 0, 0)])).frame).toEqual({ x: -500, y: -80, width: 1600, height: 560 });
  });

  it('draws at most a few hundred tiles, the waiting ones first', () => {
    const many = Array.from({ length: PREVIEW_MAX_TILES + 50 }, (_, index) => agent(`a${index}`));
    const late = agent('late-asker', asking);
    const { tiles } = preview('one', lists([...many, late]));
    expect(tiles).toHaveLength(PREVIEW_MAX_TILES);
    expect(tiles[0]?.id).toBe('late-asker');
  });

  it('draws no tile for a closed agent, a chip on the board, but does for a resting one', () => {
    const closed = agent('closed', { state: 'idle', endedAt: '2026-12-01T00:00:00.000Z' });
    const resting = agent('resting', { state: 'hibernated', endedAt: '2026-12-01T00:00:00.000Z' });
    expect(preview('one', lists([closed, resting])).tiles.map((tile) => tile.id)).toEqual(['resting']);
  });

  it('marks no tile without marks, as for a paused board whose count is 0', () => {
    expect(preview('one', lists([agent('asks', asking)]), { marks: false }).tiles.map((tile) => tile.waiting)).toEqual([false]);
  });
});

describe('each board’s own lists', () => {
  it('puts a session on its zone’s board, a loose one on its own, and one on neither on every board', () => {
    const zones = [zone('z2', 'two', 0, 0)];
    const agents = [agent('in-two', { zoneId: 'z2', boardId: 'one' }), agent('loose-one'), agent('nowhere', { boardId: undefined })];
    const slices = listsByBoard(['one', 'two'], { agents, shells: [shell('s', { boardId: 'two' })], zones });
    expect(slices.get('one')?.agents.map((each) => each.sessionId)).toEqual(['loose-one', 'nowhere']);
    expect(slices.get('two')?.agents.map((each) => each.sessionId)).toEqual(['in-two', 'nowhere']);
    expect(slices.get('two')?.zones).toEqual(zones);
    expect(slices.get('two')?.shells.map((each) => each.id)).toEqual(['s']);
  });

  it('keeps a board’s slice when nothing on it changed, so its map is not drawn again', () => {
    const quiet = agent('quiet');
    const busy = agent('busy', { boardId: 'two' });
    const before = listsByBoard(['one', 'two'], { agents: [quiet, busy], shells: [], zones: [] });
    const after = keepUnchanged(before, listsByBoard(['one', 'two'], { agents: [quiet, { ...busy, state: 'running' }], shells: [], zones: [] }));
    expect(after.get('one')).toBe(before.get('one'));
    expect(after.get('two')).not.toBe(before.get('two'));
  });
});

describe('the Boards home’s keys', () => {
  const boards = [board('first', { position: 0 }), board('second', { position: 1 }), board('third', { position: 2 })];
  const keys = { isMac: true, extended: true, simplified: false };
  const press = (key: string, extra: Partial<KeyboardEvent> = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra });
  const digit = (n: number) => press(String(n), { code: `Digit${n}`, metaKey: true });
  const search = (text: string) => ({ in: 'search', text }) as const;
  const rename = { in: 'rename' } as const;
  const elsewhere = { in: 'elsewhere' } as const;
  const key = (pressed: ReturnType<typeof press>, focus: Parameters<typeof homeKey>[1], shown = boards) => homeKey(pressed, focus, boards, shown, keys);

  it('Esc in a search with text clears it, and the home stays', () => {
    expect(key(press('Escape'), search('pay'))).toEqual({ do: 'clear' });
  });

  it('Esc in an empty search, or anywhere else, closes the home', () => {
    expect(key(press('Escape'), search(''))).toEqual({ do: 'close' });
    expect(key(press('Escape'), elsewhere)).toEqual({ do: 'close' });
  });

  it('Esc in a card’s rename stays, for the field to cancel the rename, and the home stays open', () => {
    expect(key(press('Escape'), rename)).toEqual({ do: 'stay' });
  });

  it('Enter in the search shows the first card’s board, and nothing with no card left', () => {
    expect(key(press('Enter'), search('sec'), [boards[1]!])).toEqual({ do: 'show', board: boards[1] });
    expect(key(press('Enter'), search('none'), [])).toBeUndefined();
  });

  it('Enter on a card is the card’s own: the home leaves it alone', () => {
    expect(key(press('Enter'), elsewhere)).toBeUndefined();
  });

  it('⌘1–9 show that board in order, from the search too', () => {
    expect(key(digit(2), search('fir'))).toEqual({ do: 'show', board: boards[1] });
    expect(key(digit(3), elsewhere)).toEqual({ do: 'show', board: boards[2] });
    expect(key(digit(4), elsewhere)).toBeUndefined();
  });

  it('⌘⇧B closes the home, from the search too', () => {
    expect(key(press('b', { code: 'KeyB', metaKey: true, shiftKey: true }), search('pay'))).toEqual({ do: 'close' });
  });

  it('leaves a rename’s keys to its field: ⌘2 and ⌘⇧B do nothing there', () => {
    expect(key(digit(2), rename)).toBeUndefined();
    expect(key(press('b', { code: 'KeyB', metaKey: true, shiftKey: true }), rename)).toBeUndefined();
  });

  it('leaves ⌘1–9 alone without the extended shortcuts', () => {
    expect(homeKey(digit(1), elsewhere, boards, boards, { ...keys, extended: false })).toBeUndefined();
  });
});
