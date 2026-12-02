import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { boardDefaultPath, createBoards, type BoardEffects } from '../src/boards.ts';
import { migrate } from '../src/migrate.ts';
import { BOARDS_ERROR, RPC_ERROR, type DaemonEvent } from '../src/protocol.ts';

const BOARD_ID = /^brd_[0-9A-HJKMNP-TV-Z]{26}$/;

/** A migrated database, its boards and what they broadcast; effects are the daemon's removals and announcements. */
function setUp(effects: Partial<BoardEffects> = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  onTestFinished(() => db.close());
  const events: DaemonEvent[] = [];
  const removed: string[] = [];
  const announced: string[] = [];
  const boards = createBoards(db, (event) => events.push(event), {
    removeZone: (id) => {
      removed.push(`zone ${id}`);
      db.prepare('DELETE FROM zones WHERE id = ?').run(id);
    },
    removeItem: (id) => {
      removed.push(`item ${id}`);
      db.prepare('DELETE FROM board_items WHERE id = ?').run(id);
    },
    announce: (moved) => announced.push(...Object.entries(moved).flatMap(([kind, ids]) => (ids as string[]).map((id) => `${kind} ${id}`))),
    ...effects,
  });
  const handlers = boards.handlers<undefined>();
  // Every method but delete answers at once.
  const call = <M extends keyof typeof handlers>(method: M, params: Parameters<(typeof handlers)[M]>[0]) =>
    handlers[method](params as never, undefined) as Awaited<ReturnType<(typeof handlers)[M]>>;
  const myBoard = (db.prepare("SELECT id FROM boards WHERE name = 'My board'").get() as { id: string }).id;
  return { db, boards, call, events, removed, announced, myBoard };
}

function addZone(db: DatabaseSync, id: string, boardId: string) {
  db.prepare("INSERT INTO zones (id, name, color, x, y, width, height, board_id) VALUES (?, ?, '#4c6ef5', 0, 0, 800, 600, ?)").run(id, id, boardId);
}

function addAgent(db: DatabaseSync, id: string, boardId: string, zoneId: string | null = null, ended = false) {
  db.prepare("INSERT INTO sessions (id, harness, hook_token_sha256, ended_at) VALUES (?, 'claude', ?, ?)").run(id, id, ended ? '2026-01-01T00:00:00Z' : null);
  db.prepare(
    "INSERT INTO agents (session_id, zone_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id) VALUES (?, ?, ?, '', 'main', '/repo', 'idle', '/repo', 0, ?)",
  ).run(id, zoneId, id, boardId);
}

function addItem(db: DatabaseSync, id: string, boardId: string | null, zoneId: string | null = null, huddle: string | null = null) {
  db.prepare("INSERT INTO board_items (id, kind, zone_id, huddle, x, y, width, height, z, data, board_id) VALUES (?, 'sticky', ?, ?, 0, 0, 200, 120, 1, '{}', ?)").run(
    id,
    zoneId,
    huddle,
    boardId,
  );
}

function addShell(db: DatabaseSync, id: string, boardId: string, zoneId: string | null = null, owner: { kind: string; id: string } | null = null) {
  db.prepare('INSERT INTO shells (id, zone_id, name, cwd, layout, owner_kind, owner_id, board_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id,
    zoneId,
    id,
    '/repo',
    '{}',
    owner?.kind ?? null,
    owner?.id ?? null,
    boardId,
  );
}

const boardOf = (db: DatabaseSync, table: string, key: string, id: string) =>
  (db.prepare(`SELECT board_id AS board, ${table === 'board_items' || table === 'shells' || table === 'agents' ? 'zone_id' : 'NULL'} AS zone FROM ${table} WHERE ${key} = ?`).get(id) as {
    board: string | null;
    zone: string | null;
  });

const codeOf = async (run: () => unknown) => {
  try {
    await run();
  } catch (error) {
    return (error as { code?: number }).code;
  }
  throw new Error('expected a refusal');
};

describe('boards.list', () => {
  it('lists My board, unmuted, owned by this install', () => {
    const { call, boards, myBoard } = setUp();
    expect(call('boards.list', undefined)).toEqual([
      expect.objectContaining({ id: myBoard, name: 'My board', color: '#4c6ef5', position: 0, muted: false, pausedAt: null, owner: boards.installId }),
    ]);
    expect(boards.installId).toMatch(/^ins_/);
  });
});

describe('boards.create', () => {
  it('adds a board after the others, with a brd_ id, and tells every client', () => {
    const { call, events } = setUp();
    const board = call('boards.create', { name: '  Side project ', icon: '🚀' });
    expect(board).toMatchObject({ name: 'Side project', icon: '🚀', position: 1, muted: false, defaultRepo: null, lastOpenedAt: null });
    expect(board.id).toMatch(BOARD_ID);
    // Not My board's colour: the least used.
    expect(board.color).not.toBe('#4c6ef5');
    expect(call('boards.list', undefined).map((each) => each.name)).toEqual(['My board', 'Side project']);
    expect(events.at(-1)).toEqual({ type: 'boards.changed', boards: call('boards.list', undefined) });
  });

  it('refuses a blank name, a long one and a colour not #rrggbb', async () => {
    const { call } = setUp();
    expect(await codeOf(() => call('boards.create', { name: '  ' }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => call('boards.create', { name: 'x'.repeat(81) }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => call('boards.create', { name: 'A', color: 'red' }))).toBe(RPC_ERROR.invalidParams);
  });
});

describe('boards.update', () => {
  it('renames a board and sets its default repo, leaving the rest', () => {
    const { call, myBoard, events } = setUp();
    expect(call('boards.update', { id: myBoard, name: 'Home' })).toMatchObject({ id: myBoard, name: 'Home', color: '#4c6ef5' });
    expect(call('boards.update', { id: myBoard, defaultRepo: '/code/app', defaultFolder: 'web' })).toMatchObject({
      name: 'Home',
      defaultRepo: '/code/app',
      defaultFolder: 'web',
    });
    expect(call('boards.update', { id: myBoard, defaultRepo: null })).toMatchObject({ defaultRepo: null, defaultFolder: null });
    expect(events.filter((event) => event.type === 'boards.changed')).toHaveLength(3);
  });

  it('refuses an unknown board and a relative default repo', async () => {
    const { call, myBoard } = setUp();
    expect(await codeOf(() => call('boards.update', { id: 'brd_nope', name: 'A' }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => call('boards.update', { id: myBoard, defaultRepo: 'code/app' }))).toBe(RPC_ERROR.invalidParams);
  });
});

describe('boards.reorder', () => {
  it('puts the boards in the order given', () => {
    const { call, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    expect(call('boards.reorder', { ids: [side.id, myBoard] }).map((board) => board.name)).toEqual(['Side', 'My board']);
    expect(call('boards.create', { name: 'Third' }).position).toBe(2);
  });

  it('refuses a list missing a board, naming one twice or naming an unknown one', async () => {
    const { call, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    expect(await codeOf(() => call('boards.reorder', { ids: [myBoard] }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => call('boards.reorder', { ids: [myBoard, myBoard] }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => call('boards.reorder', { ids: [myBoard, side.id, 'brd_nope'] }))).toBe(RPC_ERROR.invalidParams);
  });
});

describe('boards.setMuted and boards.setPaused', () => {
  it('mutes for this viewer only, and records a pause', () => {
    const { call, db, myBoard } = setUp();
    expect(call('boards.setMuted', { id: myBoard, muted: true }).muted).toBe(true);
    // Another viewer's mute is theirs: this one's list is unchanged by it.
    db.prepare('INSERT INTO board_prefs (board_id, viewer, muted) VALUES (?, ?, 0)').run(myBoard, 'ins_other');
    expect(call('boards.list', undefined)[0]!.muted).toBe(true);
    expect(call('boards.setMuted', { id: myBoard, muted: false }).muted).toBe(false);
    expect(call('boards.setPaused', { id: myBoard, paused: true }).pausedAt).toEqual(expect.any(String));
    expect(call('boards.setPaused', { id: myBoard, paused: false }).pausedAt).toBeNull();
  });
});

describe('boards.open', () => {
  it('records when it was opened, and that the app opens on it next', () => {
    const { call, db } = setUp();
    const side = call('boards.create', { name: 'Side' });
    expect(call('boards.open', { id: side.id }).lastOpenedAt).toEqual(expect.any(String));
    expect(db.prepare("SELECT value FROM view_state WHERE key = 'lastBoard'").get()).toEqual({ value: JSON.stringify(side.id) });
  });
});

describe('boards.delete', () => {
  it('refuses the only board', async () => {
    const { call, myBoard } = setUp();
    expect(await codeOf(() => call('boards.delete', { id: myBoard }))).toBe(BOARDS_ERROR.lastBoard);
  });

  it('refuses a board an agent or a shell is on, closed or not', async () => {
    const { call, db } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addAgent(db, 'closed', side.id, null, true);
    expect(await codeOf(() => call('boards.delete', { id: side.id }))).toBe(BOARDS_ERROR.notEmpty);
    db.exec("DELETE FROM agents; DELETE FROM sessions");
    addShell(db, 'zsh', side.id);
    expect(await codeOf(() => call('boards.delete', { id: side.id }))).toBe(BOARDS_ERROR.notEmpty);
  });

  it('removes its zones and items, its prefs and camera, and opens the first board next if it was the last opened', async () => {
    const { call, db, myBoard, removed, events } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', side.id);
    addItem(db, 'in-zone', side.id, 'work');
    addItem(db, 'loose', side.id);
    addItem(db, 'mine', myBoard);
    call('boards.setMuted', { id: side.id, muted: true });
    call('boards.open', { id: side.id });
    db.prepare('INSERT INTO view_state (key, value) VALUES (?, ?)').run(`camera:${side.id}`, '{}');
    expect(await call('boards.delete', { id: side.id })).toBeNull();
    expect(removed).toEqual(['zone work', 'item in-zone', 'item loose']);
    expect(call('boards.list', undefined).map((board) => board.id)).toEqual([myBoard]);
    expect(db.prepare('SELECT count(*) AS n FROM board_prefs').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT key FROM view_state WHERE key LIKE ?').all('camera:%').map((row) => row.key)).not.toContain(`camera:${side.id}`);
    expect(db.prepare("SELECT value FROM view_state WHERE key = 'lastBoard'").get()).toEqual({ value: JSON.stringify(myBoard) });
    expect(events.at(-1)).toMatchObject({ type: 'boards.changed', boards: [{ id: myBoard }] });
  });

  it('keeps a board something landed on while its zones were being removed', async () => {
    let side = '';
    const { call, db } = setUp({
      removeZone: async (id) => {
        db.prepare('DELETE FROM zones WHERE id = ?').run(id);
        await Promise.resolve();
        addAgent(db, 'late', side);
      },
    });
    side = call('boards.create', { name: 'Side' }).id;
    addZone(db, 'work', side);
    expect(await codeOf(() => call('boards.delete', { id: side }))).toBe(BOARDS_ERROR.notEmpty);
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(side);
  });
});

describe('boards.moveItems', () => {
  it('moves a zone with its tiles and items, and an agent with its tabs', () => {
    const { call, db, myBoard, announced } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    addAgent(db, 'in-zone', myBoard, 'work');
    addShell(db, 'tile', myBoard, 'work');
    addShell(db, 'its-tab', myBoard, null, { kind: 'shell', id: 'tile' });
    addItem(db, 'sticky', myBoard, 'work');
    addAgent(db, 'loose', myBoard);
    addShell(db, 'agent-tab', myBoard, null, { kind: 'agent', id: 'loose' });
    expect(call('boards.moveItems', { to: side.id, zones: ['work'], agents: ['loose'] })).toEqual({ moved: 7 });
    for (const [table, key, id] of [
      ['zones', 'id', 'work'],
      ['agents', 'session_id', 'in-zone'],
      ['shells', 'id', 'tile'],
      ['shells', 'id', 'its-tab'],
      ['board_items', 'id', 'sticky'],
      ['agents', 'session_id', 'loose'],
      ['shells', 'id', 'agent-tab'],
    ] as const) {
      expect(boardOf(db, table, key, id).board, `${table} ${id}`).toBe(side.id);
    }
    // Tiles stay in their zone.
    expect(boardOf(db, 'agents', 'session_id', 'in-zone').zone).toBe('work');
    expect(announced.sort()).toEqual(['agents in-zone', 'agents loose', 'items sticky', 'shells agent-tab', 'shells its-tab', 'shells tile', 'zones work'].sort());
  });

  it('takes a tile moved without its zone out of the zone', () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    addItem(db, 'sticky', myBoard, 'work');
    call('boards.moveItems', { to: side.id, items: ['sticky'] });
    expect(boardOf(db, 'board_items', 'id', 'sticky')).toEqual({ board: side.id, zone: null });
  });

  it('keeps a tile that leaves its zone where it was on the board', () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    db.exec("UPDATE zones SET x = 1000, y = 500 WHERE id = 'work'");
    addItem(db, 'sticky', myBoard, 'work');
    addAgent(db, 'agent', myBoard, 'work');
    addShell(db, 'shell', myBoard, 'work');
    db.exec("UPDATE board_items SET x = 10, y = 20; UPDATE agents SET x = 30, y = 40; UPDATE shells SET x = 50, y = 60");
    call('boards.moveItems', { to: side.id, items: ['sticky'], agents: ['agent'], shells: ['shell'] });
    expect(db.prepare("SELECT x, y FROM board_items WHERE id = 'sticky'").get()).toEqual({ x: 1010, y: 520 });
    expect(db.prepare("SELECT x, y FROM agents WHERE session_id = 'agent'").get()).toEqual({ x: 1030, y: 540 });
    expect(db.prepare("SELECT x, y FROM shells WHERE id = 'shell'").get()).toEqual({ x: 1050, y: 560 });
  });

  it("refuses a tab asked for without its owner, and moves one asked for with it", async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addAgent(db, 'owner', myBoard);
    addShell(db, 'tab', myBoard, null, { kind: 'agent', id: 'owner' });
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, shells: ['tab'] }))).toBe(RPC_ERROR.invalidParams);
    expect(boardOf(db, 'shells', 'id', 'tab').board).toBe(myBoard);
    expect(call('boards.moveItems', { to: side.id, agents: ['owner'], shells: ['tab'] })).toEqual({ moved: 2 });
    expect(boardOf(db, 'shells', 'id', 'tab').board).toBe(side.id);
  });

  it('refuses a move leaving a connector or a flow edge across two boards, and moves nothing', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addItem(db, 'a', myBoard);
    addItem(db, 'b', myBoard);
    db.exec(
      "INSERT INTO connectors (id, from_type, from_id, from_side, to_type, to_id, to_side, style, start_end, end_end) VALUES ('line', 'item', 'a', 'right', 'item', 'b', 'left', 'straight', 'none', 'arrow')",
    );
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, items: ['a'] }))).toBe(BOARDS_ERROR.crossesBoards);
    expect(boardOf(db, 'board_items', 'id', 'a').board).toBe(myBoard);
    // Both ends together is fine.
    expect(call('boards.moveItems', { to: side.id, items: ['a', 'b'] })).toEqual({ moved: 2 });

    addAgent(db, 'from', myBoard);
    addAgent(db, 'to', myBoard);
    db.exec("INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('edge', 'from', 'to', 'turn-end', '{}')");
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, agents: ['from'] }))).toBe(BOARDS_ERROR.crossesBoards);
    expect(boardOf(db, 'agents', 'session_id', 'from').board).toBe(myBoard);
  });

  it('looks only at the lines of what it moves, and takes a line to an outside session as on every board', () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    const connect = (id: string, from: [string, string], to: [string, string]) =>
      db
        .prepare("INSERT INTO connectors (id, from_type, from_id, from_side, to_type, to_id, to_side, style, start_end, end_end) VALUES (?, ?, ?, 'right', ?, ?, 'left', 'straight', 'none', 'arrow')")
        .run(id, ...from, ...to);
    db.exec("INSERT INTO external_sessions (id, harness, session_id, cwd, state) VALUES ('claude:outside', 'claude', 'outside', '/repo', 'idle')");
    addItem(db, 'beside', myBoard);
    connect('to-outside', ['item', 'beside'], ['external', 'claude:outside']);
    // A line across two boards that this move doesn't touch.
    addItem(db, 'here', myBoard);
    addItem(db, 'there', side.id);
    connect('already-across', ['item', 'here'], ['item', 'there']);
    addItem(db, 'moving', myBoard);
    expect(call('boards.moveItems', { to: side.id, items: ['moving'] })).toEqual({ moved: 1 });
    // A line from a moved item to an outside session doesn't cross.
    expect(call('boards.moveItems', { to: side.id, items: ['beside'] })).toEqual({ moved: 1 });
  });

  it('refuses an unknown board, an unknown row and an item on a huddle board', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    expect(await codeOf(() => call('boards.moveItems', { to: 'brd_nope', items: [] }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, items: ['nope'] }))).toBe(RPC_ERROR.invalidParams);
    addAgent(db, 'chat', myBoard);
    addItem(db, 'on-huddle', null, null, 'chat');
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, items: ['on-huddle'] }))).toBe(RPC_ERROR.invalidParams);
  });
});

describe('boardFor', () => {
  it("takes the board given, else the zone's, else the agent's, else the board last opened", () => {
    const { call, db, boards, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    const third = call('boards.create', { name: 'Third' });
    addZone(db, 'work', side.id);
    addAgent(db, 'caller', third.id);
    expect(boards.boardFor({})).toBe(myBoard);
    expect(boards.boardFor({ boardId: side.id })).toBe(side.id);
    expect(boards.boardFor({ zoneId: 'work', agentId: 'caller' })).toBe(side.id);
    expect(boards.boardFor({ agentId: 'caller' })).toBe(third.id);
    call('boards.open', { id: third.id });
    expect(boards.boardFor({})).toBe(third.id);
  });

  it("refuses a board that isn't there, or one that isn't its zone's", async () => {
    const { call, db, boards, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', side.id);
    expect(await codeOf(() => boards.boardFor({ boardId: 'brd_nope' }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => boards.boardFor({ boardId: myBoard, zoneId: 'work' }))).toBe(RPC_ERROR.invalidParams);
  });

  it('falls back to the first board when the board last opened is gone', () => {
    const { db, boards, myBoard } = setUp();
    db.prepare("UPDATE view_state SET value = ? WHERE key = 'lastBoard'").run(JSON.stringify('brd_gone'));
    expect(boards.boardFor({})).toBe(myBoard);
  });

  it("gives a board's default repo and folder as a path", () => {
    const { db, call, myBoard } = setUp();
    expect(boardDefaultPath(db)(myBoard)).toBeNull();
    call('boards.update', { id: myBoard, defaultRepo: '/code/app', defaultFolder: 'web' });
    expect(boardDefaultPath(db)(myBoard)).toBe('/code/app/web');
  });
});
