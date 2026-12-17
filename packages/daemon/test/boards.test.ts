import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { boardDefaultPath, boardPlacer, createBoards, type BoardEffects } from '../src/boards.ts';
import { migrate } from '../src/migrate.ts';
import { BOARD_DELETE_UNDO_MS, BOARDS_ERROR, RPC_ERROR, type Board, type DaemonEvent } from '../src/protocol.ts';

const BOARD_ID = /^brd_[0-9A-HJKMNP-TV-Z]{26}$/;

/** A migrated database, its boards and what they broadcast; effects are the daemon's removals and announcements. */
function setUp(effects: Partial<BoardEffects> = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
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
    // The daemon's close takes an agent's tabs and its huddle's helpers, and a shell tile's tabs.
    closeAgent: (id) => {
      removed.push(`agent ${id}`);
      db.prepare("DELETE FROM shells WHERE owner_kind = 'agent' AND owner_id = ?").run(id);
      db.prepare('DELETE FROM agents WHERE huddle = ?1 OR session_id = ?1').run(id);
    },
    closeShell: (id) => {
      removed.push(`shell ${id}`);
      db.prepare("DELETE FROM shells WHERE (owner_kind = 'shell' AND owner_id = ?1) OR id = ?1").run(id);
    },
    whiteboardsSettled: () => {},
    removeFlowEdge: (id) => db.prepare('DELETE FROM flow_edges WHERE id = ?').run(id),
    removeFlows: (boardId) => {
      for (const { id } of db.prepare('SELECT id FROM intake_flows WHERE board_id = ?').all(boardId) as { id: string }[]) {
        removed.push(`flow ${id}`);
        db.prepare('DELETE FROM intake_flows WHERE id = ?').run(id);
      }
    },
    announceLines: () => {},
    pauseChanged: () => {},
    pausePreview: () => ({ pausesNow: 0, midTurn: 0, waitingOnYou: 0, clocks: 0 }),
    log: () => {},
    announce: (moved) => announced.push(...Object.entries(moved).flatMap(([kind, ids]) => (ids as string[]).map((id) => `${kind} ${id}`))),
    ...effects,
  });
  // As the daemon stops: a board still to be deleted goes now, not once its undo runs out, when the database is closed.
  onTestFinished(async () => {
    await boards.close();
    db.close();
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

function connect(db: DatabaseSync, id: string, from: [string, string], to: [string, string]) {
  db.prepare("INSERT INTO connectors (id, from_type, from_id, from_side, to_type, to_id, to_side, style, start_end, end_end) VALUES (?, ?, ?, 'right', ?, ?, 'left', 'straight', 'none', 'arrow')").run(
    id,
    ...from,
    ...to,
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
      expect.objectContaining({ id: myBoard, name: 'My board', kind: 'board', color: '#4c6ef5', position: 0, muted: false, pausedAt: null, owner: boards.installId }),
    ]);
    expect(boards.installId).toMatch(/^ins_/);
  });
});

describe('boards.create', () => {
  it('adds a board after the others, with a brd_ id, and tells every client', () => {
    const { call, events } = setUp();
    const board = call('boards.create', { name: '  Side project ', icon: '🚀' });
    expect(board).toMatchObject({ name: 'Side project', kind: 'board', icon: '🚀', position: 1, muted: false, defaultRepo: null, lastOpenedAt: null });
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
    expect(await codeOf(() => call('boards.create', { name: 'A', kind: 'zone' as never }))).toBe(RPC_ERROR.invalidParams);
  });
});

describe('flow boards', () => {
  /** A flow on board `boardId`, at version 1, with an item and a log line. */
  function addFlow(db: DatabaseSync, id: string, boardId: string) {
    db.prepare("INSERT INTO intake_flows (id, board_id, name, version, created_at, updated_at) VALUES (?, ?, ?, 1, 0, 0)").run(id, boardId, id);
    db.prepare("INSERT INTO intake_flow_versions (flow_id, version, graph, saved_at, saved_by) VALUES (?, 1, '{\"sources\":[],\"nodes\":[]}', 0, '{\"kind\":\"user\"}')").run(id);
  }

  it('makes a flow board, which the summary and list name as one', () => {
    const { call, myBoard } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    expect(intake).toMatchObject({ name: 'Intake', kind: 'flow', position: 1 });
    expect(call('boards.summary', undefined).map((board) => [board.id, board.kind])).toEqual([
      [myBoard, 'board'],
      [intake.id, 'flow'],
    ]);
  });

  it('deletes its flows as it is deleted, and only its own', async () => {
    const { call, db, removed } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    const other = call('boards.create', { name: 'Ops', kind: 'flow' });
    addFlow(db, 'f1', intake.id);
    addFlow(db, 'f2', intake.id);
    addFlow(db, 'f3', other.id);
    await call('boards.delete', { id: intake.id });
    expect(removed).toEqual(['flow f1', 'flow f2']);
    expect(db.prepare('SELECT id FROM intake_flows').all()).toEqual([{ id: 'f3' }]);
  });

  it('moves and closes nothing as it is deleted: its flows go only with it', async () => {
    const { call, db, myBoard, removed } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    addFlow(db, 'f1', intake.id);
    await expect(call('boards.delete', { id: intake.id, move: myBoard })).rejects.toThrow(/Intake is a flow board: its flows can't move, and it has nothing to close; delete it to delete them/);
    await expect(call('boards.delete', { id: intake.id, close: true })).rejects.toThrow(/Intake is a flow board: its flows can't move/);
    expect(removed).toEqual([]);
    expect(db.prepare('SELECT id FROM intake_flows').all()).toEqual([{ id: 'f1' }]);
  });

  it('keeps a flow board an undoable delete hid, with its flows, when a flow landed on it meanwhile', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { call, db, removed } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    addFlow(db, 'f1', intake.id);
    await call('boards.delete', { id: intake.id, undoable: true });
    addFlow(db, 'late', intake.id);
    await vi.advanceTimersByTimeAsync(BOARD_DELETE_UNDO_MS);
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(intake.id);
    expect(removed).toEqual([]);
    expect(db.prepare('SELECT id FROM intake_flows ORDER BY id').all()).toEqual([{ id: 'f1' }, { id: 'late' }]);
  });

  it('removes a flow board an undoable delete hid, with its flows, once the undo runs out', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { call, db, removed } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    addFlow(db, 'f1', intake.id);
    await call('boards.delete', { id: intake.id, undoable: true });
    await vi.advanceTimersByTimeAsync(BOARD_DELETE_UNDO_MS);
    expect(removed).toEqual(['flow f1']);
    expect(db.prepare('SELECT count(*) AS n FROM boards WHERE id = ?').get(intake.id)).toEqual({ n: 0 });
  });

  it('has no pause: it holds no agents, and each flow pauses on its own', async () => {
    const changes: [string, boolean][] = [];
    const { call } = setUp({ pauseChanged: (boardId, paused) => changes.push([boardId, paused]) });
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    await expect(async () => call('boards.setPaused', { id: intake.id, paused: true })).rejects.toThrow(/Intake is a flow board, which has no pause: pause its flows one by one/);
    expect(call('boards.list', undefined).find((board) => board.id === intake.id)!.pausedAt).toBeNull();
    expect(changes).toEqual([]);
  });

  it('is no board to be on: the last board of zones is refused, a flow board beside it or not', async () => {
    const { call, myBoard } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    expect(await codeOf(() => call('boards.delete', { id: myBoard }))).toBe(BOARDS_ERROR.lastBoard);
    await call('boards.delete', { id: intake.id });
    expect(call('boards.list', undefined).map((board) => board.id)).toEqual([myBoard]);
  });

  it('takes no zones, agents, shells or items, moved or left by a deleted board', async () => {
    const { call, db, myBoard } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    addZone(db, 'work', myBoard);
    expect(await codeOf(() => call('boards.moveItems', { to: intake.id, zones: ['work'] }))).toBe(RPC_ERROR.invalidParams);
    const side = call('boards.create', { name: 'Side' });
    expect(await codeOf(() => call('boards.delete', { id: side.id, move: intake.id }))).toBe(RPC_ERROR.invalidParams);
    expect(db.prepare('SELECT board_id FROM zones WHERE id = ?').get('work')).toEqual({ board_id: myBoard });
  });

  it('is no place for a new row: one naming it is refused, and one naming no board skips it, open or first', async () => {
    const { call, db, myBoard } = setUp();
    const intake = call('boards.create', { name: 'Intake', kind: 'flow' });
    const place = boardPlacer(db);
    expect(() => place({ boardId: intake.id })).toThrow(/Intake is a flow board/);
    call('boards.open', { id: intake.id });
    expect(place({})).toBe(myBoard);
    call('boards.reorder', { ids: [intake.id, myBoard] });
    db.prepare("DELETE FROM view_state WHERE key = 'lastBoard'").run();
    expect(place({})).toBe(myBoard);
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

  it("asks its agents to pause or wake only when the board's pause changes, and keeps when it was paused", () => {
    const changes: [string, boolean][] = [];
    const { call, myBoard } = setUp({ pauseChanged: (boardId, paused) => changes.push([boardId, paused]) });
    const { pausedAt } = call('boards.setPaused', { id: myBoard, paused: true });
    expect(call('boards.setPaused', { id: myBoard, paused: true }).pausedAt).toBe(pausedAt);
    call('boards.setPaused', { id: myBoard, paused: false });
    call('boards.setPaused', { id: myBoard, paused: false });
    expect(changes).toEqual([
      [myBoard, true],
      [myBoard, false],
    ]);
  });

  it('previews a pause of a board it knows', async () => {
    const { call, myBoard } = setUp({ pausePreview: () => ({ pausesNow: 4, midTurn: 1, waitingOnYou: 1, clocks: 2 }) });
    expect(call('boards.pausePreview', { id: myBoard })).toEqual({ pausesNow: 4, midTurn: 1, waitingOnYou: 1, clocks: 2 });
    expect(await codeOf(() => call('boards.pausePreview', { id: 'brd_nope' }))).toBe(RPC_ERROR.invalidParams);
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
  it('refuses the only board, counting none being deleted', async () => {
    const { call, myBoard } = setUp();
    expect(await codeOf(() => call('boards.delete', { id: myBoard }))).toBe(BOARDS_ERROR.lastBoard);
    const side = call('boards.create', { name: 'Side' });
    await call('boards.delete', { id: side.id, undoable: true });
    expect(await codeOf(() => call('boards.delete', { id: myBoard }))).toBe(BOARDS_ERROR.lastBoard);
  });

  it('refuses a board an agent or a shell is on, closed or not, unless told to move or close them', async () => {
    const { call, db } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addAgent(db, 'closed', side.id, null, true);
    expect(await codeOf(() => call('boards.delete', { id: side.id }))).toBe(BOARDS_ERROR.notEmpty);
    db.exec('DELETE FROM agents; DELETE FROM sessions');
    addShell(db, 'zsh', side.id);
    expect(await codeOf(() => call('boards.delete', { id: side.id }))).toBe(BOARDS_ERROR.notEmpty);
    expect(await codeOf(() => call('boards.delete', { id: side.id, undoable: true }))).toBe(BOARDS_ERROR.notEmpty);
  });

  it('refuses move with close, a move to the board itself or to none, and an undo of either', async () => {
    const { call, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    for (const params of [
      { id: side.id, move: myBoard, close: true },
      { id: side.id, move: side.id },
      { id: side.id, move: 'brd_gone' },
      { id: side.id, move: myBoard, undoable: true },
      { id: side.id, close: true, undoable: true },
    ]) {
      expect(await codeOf(() => call('boards.delete', params))).toBe(RPC_ERROR.invalidParams);
    }
    expect(call('boards.list', undefined)).toHaveLength(2);
  });

  it('moves everything on the board to the board asked for, still running, then deletes it', async () => {
    const { call, db, myBoard, removed, announced } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', side.id);
    addAgent(db, 'zoned', side.id, 'work');
    addAgent(db, 'chat', side.id);
    addAgent(db, 'helper', side.id);
    db.exec("UPDATE agents SET huddle = 'chat' WHERE session_id IN ('chat', 'helper')");
    addShell(db, 'tile', side.id);
    addShell(db, 'tab', side.id, null, { kind: 'shell', id: 'tile' });
    addItem(db, 'loose', side.id);
    addItem(db, 'in-zone', side.id, 'work');

    expect(await call('boards.delete', { id: side.id, move: myBoard })).toEqual({ undo: null, opened: null });

    expect(removed).toEqual([]);
    expect(announced).toEqual(expect.arrayContaining(['zones work', 'agents chat', 'shells tile', 'items loose']));
    for (const [table, key, id] of [['zones', 'id', 'work'], ['agents', 'session_id', 'zoned'], ['agents', 'session_id', 'helper'], ['shells', 'id', 'tab'], ['board_items', 'id', 'in-zone']] as const) {
      expect(boardOf(db, table, key, id).board).toBe(myBoard);
    }
    expect(call('boards.list', undefined).map((board) => board.id)).toEqual([myBoard]);
  });

  it('removes a line from the board to a third one as it moves everything', async () => {
    const { call, db, myBoard, events } = setUp();
    const side = call('boards.create', { name: 'Side' });
    const third = call('boards.create', { name: 'Third' });
    addItem(db, 'here', side.id);
    addItem(db, 'there', third.id);
    connect(db, 'across', ['item', 'here'], ['item', 'there']);
    expect(await call('boards.delete', { id: side.id, move: myBoard })).toEqual({ undo: null, opened: null });
    expect(boardOf(db, 'board_items', 'id', 'here').board).toBe(myBoard);
    expect(db.prepare('SELECT count(*) AS n FROM connectors').get()).toEqual({ n: 0 });
    expect(events).toContainEqual({ type: 'connector.removed', id: 'across' });
  });

  it('refuses before moving anything when a helper on it has its huddle on another board', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    const third = call('boards.create', { name: 'Third' });
    addAgent(db, 'chat', third.id);
    addAgent(db, 'helper', side.id);
    db.exec("UPDATE agents SET huddle = 'chat' WHERE session_id IN ('chat', 'helper')");
    addItem(db, 'note', side.id);
    const refused = call('boards.delete', { id: side.id, move: myBoard });
    await expect(refused).rejects.toThrow("helper (a helper in chat's huddle) can only move with its huddle");
    expect(await codeOf(() => refused)).toBe(BOARDS_ERROR.notEmpty);
    expect(boardOf(db, 'board_items', 'id', 'note').board).toBe(side.id);
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(side.id);
  });

  it('shows the board everything moved to when the board shown is deleted, not the one used last', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    const payments = call('boards.create', { name: 'Payments' });
    addAgent(db, 'busy', side.id);
    call('boards.open', { id: side.id });
    expect(await call('boards.delete', { id: side.id, move: payments.id })).toEqual({ undo: null, opened: payments.id });
    expect(boardOf(db, 'agents', 'session_id', 'busy').board).toBe(payments.id);
    expect(call('boards.summary', undefined).filter((board) => board.open).map((board) => board.id)).toEqual([payments.id]);
    expect(myBoard).not.toBe(payments.id);
  });

  it('closes its agents and shells as the user closes them, each once, then deletes it', async () => {
    const { call, db, myBoard, removed } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', side.id);
    addAgent(db, 'helper', side.id, 'work');
    addAgent(db, 'chat', side.id, 'work');
    db.exec("UPDATE agents SET huddle = 'chat' WHERE session_id IN ('chat', 'helper')");
    addAgent(db, 'loose', side.id);
    addShell(db, 'its-tab', side.id, null, { kind: 'agent', id: 'loose' });
    addShell(db, 'tab', side.id, null, { kind: 'shell', id: 'tile' });
    addShell(db, 'tile', side.id);
    addItem(db, 'note', side.id);

    expect(await call('boards.delete', { id: side.id, close: true })).toEqual({ undo: null, opened: null });

    expect(removed).toEqual(['agent chat', 'agent loose', 'shell tile', 'zone work', 'item note']);
    expect(call('boards.list', undefined).map((board) => board.id)).toEqual([myBoard]);
  });

  it('keeps the board when an agent will not close', async () => {
    const { call, db } = setUp({
      closeAgent: () => {
        throw new Error('no');
      },
    });
    const side = call('boards.create', { name: 'Side' });
    addAgent(db, 'stuck', side.id);
    await expect(call('boards.delete', { id: side.id, close: true })).rejects.toThrow('no');
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(side.id);
  });

  it('removes its zones and items, its prefs and camera, and opens the board used last if it was shown', async () => {
    const { call, db, myBoard, removed, events } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', side.id);
    addItem(db, 'in-zone', side.id, 'work');
    addItem(db, 'loose', side.id);
    addItem(db, 'mine', myBoard);
    call('boards.setMuted', { id: side.id, muted: true });
    call('boards.open', { id: side.id });
    db.prepare('INSERT INTO view_state (key, value) VALUES (?, ?)').run(`camera:${side.id}`, '{}');
    expect(await call('boards.delete', { id: side.id })).toEqual({ undo: null, opened: myBoard });
    expect(removed).toEqual(['zone work', 'item in-zone', 'item loose']);
    expect(call('boards.list', undefined).map((board) => board.id)).toEqual([myBoard]);
    expect(db.prepare('SELECT count(*) AS n FROM board_prefs').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT key FROM view_state WHERE key LIKE ?').all('camera:%').map((row) => row.key)).not.toContain(`camera:${side.id}`);
    expect(db.prepare("SELECT value FROM view_state WHERE key = 'lastBoard'").get()).toEqual({ value: JSON.stringify(myBoard) });
    expect(events.at(-1)).toMatchObject({ type: 'boards.changed', boards: [{ id: myBoard }] });
  });

  it('shows the board opened last before the one deleted, not the first', async () => {
    const { call } = setUp();
    const side = call('boards.create', { name: 'Side' });
    const gone = call('boards.create', { name: 'Gone' });
    call('boards.open', { id: side.id });
    call('boards.open', { id: gone.id });
    expect(await call('boards.delete', { id: gone.id })).toEqual({ undo: null, opened: side.id });
    expect(call('boards.summary', undefined).filter((board) => board.open).map((board) => board.id)).toEqual([side.id]);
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

describe('an undoable delete', () => {
  /** A board with a note, the one shown, deleted with an Undo. */
  async function deleted() {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const set = setUp();
    const side = set.call('boards.create', { name: 'Side' });
    addZone(set.db, 'work', side.id);
    addItem(set.db, 'note', side.id);
    set.call('boards.open', { id: side.id });
    const result = await set.call('boards.delete', { id: side.id, undoable: true });
    return { ...set, side, result };
  }
  const shown = (db: DatabaseSync) => JSON.parse((db.prepare("SELECT value FROM view_state WHERE key = 'lastBoard'").get() as { value: string }).value) as string;

  it('hides the board at once and shows the one used last, keeping what is on it', async () => {
    const { call, db, myBoard, side, result, removed, events } = await deleted();
    expect(result).toEqual({ undo: expect.stringMatching(/^del_/), opened: myBoard });
    expect(call('boards.list', undefined).map((board) => board.id)).toEqual([myBoard]);
    expect(call('boards.summary', undefined).map((board) => board.id)).toEqual([myBoard]);
    expect(events.at(-1)).toMatchObject({ type: 'boards.changed', boards: [{ id: myBoard }] });
    expect(shown(db)).toBe(myBoard);
    expect(removed).toEqual([]);
    expect(await codeOf(() => call('boards.update', { id: side.id, name: 'Back' }))).toBe(RPC_ERROR.invalidParams);
  });

  it('puts the board back, shown again, on undo', async () => {
    const { call, db, side, result, removed } = await deleted();
    expect(call('boards.undoDelete', { undo: result.undo! })).toMatchObject({ id: side.id, name: 'Side' });
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(side.id);
    expect(shown(db)).toBe(side.id);
    await vi.runAllTimersAsync();
    expect(removed).toEqual([]);
  });

  it('removes the board once its undo runs out, and the undo is refused after', async () => {
    const { call, db, side, result, removed } = await deleted();
    await vi.advanceTimersByTimeAsync(BOARD_DELETE_UNDO_MS);
    expect(removed).toEqual(['zone work', 'item note']);
    expect(db.prepare('SELECT count(*) AS n FROM boards WHERE id = ?').get(side.id)).toEqual({ n: 0 });
    expect(await codeOf(() => call('boards.undoDelete', { undo: result.undo! }))).toBe(RPC_ERROR.invalidParams);
  });

  it('keeps the board whole, and shows it again, when an agent landed on it meanwhile', async () => {
    const { call, db, myBoard, side, removed } = await deleted();
    addAgent(db, 'late', side.id);
    await vi.advanceTimersByTimeAsync(BOARD_DELETE_UNDO_MS);
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(side.id);
    expect(removed).toEqual([]);
    expect(boardOf(db, 'zones', 'id', 'work').board).toBe(side.id);
    expect(boardOf(db, 'board_items', 'id', 'note').board).toBe(side.id);
    expect(shown(db)).toBe(myBoard);
  });

  it('keeps the board whole when an agent landed in one of its zones meanwhile', async () => {
    const { call, db, side, removed } = await deleted();
    addAgent(db, 'late', side.id, 'work');
    await vi.advanceTimersByTimeAsync(BOARD_DELETE_UNDO_MS);
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(side.id);
    expect(removed).toEqual([]);
    expect(boardOf(db, 'zones', 'id', 'work').board).toBe(side.id);
  });

  it('keeps the board whole when a note landed on it meanwhile', async () => {
    const { call, db, side, removed } = await deleted();
    addItem(db, 'late note', side.id, 'work');
    await vi.advanceTimersByTimeAsync(BOARD_DELETE_UNDO_MS);
    expect(call('boards.list', undefined).map((board) => board.id)).toContain(side.id);
    expect(removed).toEqual([]);
    expect(boardOf(db, 'board_items', 'id', 'note').board).toBe(side.id);
  });

  it('removes the board at once as the boards close', async () => {
    const { boards, db, side, removed } = await deleted();
    await boards.close();
    expect(removed).toEqual(['zone work', 'item note']);
    expect(db.prepare('SELECT count(*) AS n FROM boards WHERE id = ?').get(side.id)).toEqual({ n: 0 });
  });
});

describe('deleting a paused board', () => {
  /** A paused board with a note and two agents it rested, and a log of each pause change. */
  function paused() {
    const changes: [string, boolean][] = [];
    const set = setUp({ pauseChanged: (boardId, isPaused) => changes.push([boardId, isPaused]) });
    const side = set.call('boards.create', { name: 'Side' });
    addItem(set.db, 'note', side.id);
    set.call('boards.setPaused', { id: side.id, paused: true });
    changes.length = 0;
    return { ...set, side, changes };
  }
  const withAgents = (db: DatabaseSync, boardId: string) => {
    addZone(db, 'work', boardId);
    addAgent(db, 'in-zone', boardId, 'work');
    addAgent(db, 'loose', boardId);
    db.exec("UPDATE agents SET board_pause = 'rested'");
  };

  it('leaves its pause behind on a move: the agents moved are no longer ones it paused, and stay as they are', async () => {
    const { call, db, myBoard, side, changes } = paused();
    withAgents(db, side.id);
    await call('boards.delete', { id: side.id, move: myBoard });
    expect(db.prepare('SELECT session_id AS id, board_pause AS mark, state, board_id AS board FROM agents ORDER BY session_id').all()).toEqual([
      { id: 'in-zone', mark: null, state: 'idle', board: myBoard },
      { id: 'loose', mark: null, state: 'idle', board: myBoard },
    ]);
    expect(call('boards.list', undefined).find((board) => board.id === myBoard)?.pausedAt).toBeNull();
    expect(changes).toEqual([]);
  });

  it('keeps nothing of its pause once its agents are closed', async () => {
    const { call, db, myBoard, side, changes } = paused();
    withAgents(db, side.id);
    await call('boards.delete', { id: side.id, close: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM agents').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT id FROM boards').all()).toEqual([{ id: myBoard }]);
    expect(changes).toEqual([]);
  });

  it('puts it back still paused on undo, its pause unchanged', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { call, side, changes } = paused();
    const { pausedAt } = call('boards.list', undefined).find((board) => board.id === side.id)!;
    const { undo } = await call('boards.delete', { id: side.id, undoable: true });
    expect(call('boards.undoDelete', { undo: undo! }).pausedAt).toBe(pausedAt);
    expect(call('boards.list', undefined).find((board) => board.id === side.id)?.pausedAt).toBe(pausedAt);
    await vi.runAllTimersAsync();
    expect(changes).toEqual([]);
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
    // The count is what has a place of its own on the board: a tab goes with its owner, uncounted.
    expect(call('boards.moveItems', { to: side.id, zones: ['work'], agents: ['loose'] })).toMatchObject({ moved: 5 });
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

  it("leaves a board's pause behind: an agent moved off the board, alone or with its zone, is no longer one it paused", () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    addAgent(db, 'in-zone', myBoard, 'work');
    addAgent(db, 'loose', myBoard);
    addAgent(db, 'stays', myBoard);
    db.exec("UPDATE agents SET board_pause = 'rested'");
    call('boards.moveItems', { to: side.id, zones: ['work'], agents: ['loose'] });
    const marks = db.prepare('SELECT session_id AS id, board_pause AS mark FROM agents ORDER BY session_id').all();
    expect(marks).toEqual([
      { id: 'in-zone', mark: null },
      { id: 'loose', mark: null },
      { id: 'stays', mark: 'rested' },
    ]);
  });

  it("refuses a tab asked for without its owner, and moves one asked for with it", async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addAgent(db, 'owner', myBoard);
    addShell(db, 'tab', myBoard, null, { kind: 'agent', id: 'owner' });
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, shells: ['tab'] }))).toBe(RPC_ERROR.invalidParams);
    expect(boardOf(db, 'shells', 'id', 'tab').board).toBe(myBoard);
    expect(call('boards.moveItems', { to: side.id, agents: ['owner'], shells: ['tab'] })).toMatchObject({ moved: 1 });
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
    expect(call('boards.moveItems', { to: side.id, items: ['a', 'b'] })).toMatchObject({ moved: 2 });

    addAgent(db, 'from', myBoard);
    addAgent(db, 'to', myBoard);
    db.exec("INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('edge', 'from', 'to', 'turn-end', '{}')");
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, agents: ['from'] }))).toBe(BOARDS_ERROR.crossesBoards);
    expect(boardOf(db, 'agents', 'session_id', 'from').board).toBe(myBoard);
  });

  it('with prune, removes each line left joining two boards, says which, and keeps the lines that move whole', () => {
    const removedEdges: string[] = [];
    const { call, db, myBoard, events } = setUp({
      removeFlowEdge: (id) => {
        expect(db.isTransaction, 'a flow edge goes once the move is kept').toBe(false);
        removedEdges.push(id);
        db.prepare('DELETE FROM flow_edges WHERE id = ?').run(id);
      },
    });
    const side = call('boards.create', { name: 'Side' });
    addItem(db, 'a', myBoard);
    addItem(db, 'b', myBoard);
    addItem(db, 'c', myBoard);
    connect(db, 'stays-whole', ['item', 'a'], ['item', 'b']);
    connect(db, 'left-behind', ['item', 'b'], ['item', 'c']);
    addAgent(db, 'mover', myBoard);
    addAgent(db, 'master', myBoard);
    db.exec("INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('to-master', 'mover', 'master', 'turn-end', '{}')");
    const result = call('boards.moveItems', { to: side.id, items: ['a', 'b'], agents: ['mover'], prune: true });
    expect(result).toMatchObject({ moved: 3, pruned: { connectors: ['left-behind'], edges: ['to-master'] } });
    expect(db.prepare('SELECT id FROM connectors ORDER BY id').all()).toEqual([{ id: 'stays-whole' }]);
    expect(removedEdges).toEqual(['to-master']);
    expect(events).toContainEqual({ type: 'connector.removed', id: 'left-behind' });
    expect(boardOf(db, 'agents', 'session_id', 'mover').board).toBe(side.id);
  });

  it('keeps the move and gives its undo when a flow edge cannot be removed, removing the rest and logging the failure', () => {
    const logged: string[] = [];
    const removedEdges: string[] = [];
    const { call, db, myBoard } = setUp({
      removeFlowEdge: (id) => {
        if (id === 'stuck') throw new Error('it would not go');
        removedEdges.push(id);
      },
      log: (message) => logged.push(message),
    });
    const side = call('boards.create', { name: 'Side' });
    addAgent(db, 'mover', myBoard);
    addAgent(db, 'master', myBoard);
    db.exec(`INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('stuck', 'mover', 'master', 'turn-end', '{}');
      INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('goes', 'master', 'mover', 'turn-end', '{}');`);
    const result = call('boards.moveItems', { to: side.id, agents: ['mover'], prune: true });
    expect(result.undo).toMatch(/^mv_/);
    expect(boardOf(db, 'agents', 'session_id', 'mover').board).toBe(side.id);
    expect(removedEdges).toEqual(['goes']);
    expect(logged).toEqual(['could not remove flow edge stuck after a move to another board: it would not go']);
  });

  it('with a dry run, says what a move would take and remove, and changes nothing', () => {
    const { call, db, myBoard, announced } = setUp({ removeFlowEdge: () => expect.unreachable('a dry run removes nothing') });
    const side = call('boards.create', { name: 'Side' });
    addItem(db, 'a', myBoard);
    addItem(db, 'b', myBoard);
    connect(db, 'left-behind', ['item', 'a'], ['item', 'b']);
    expect(call('boards.moveItems', { to: side.id, items: ['a'], dryRun: true })).toEqual({ to: side, moved: 1, crew: [], pruned: { connectors: ['left-behind'], edges: [] }, undo: null });
    expect(boardOf(db, 'board_items', 'id', 'a').board).toBe(myBoard);
    expect(db.prepare('SELECT id FROM connectors').all()).toEqual([{ id: 'left-behind' }]);
    expect(announced).toEqual([]);
  });

  it('makes a new board for the move only as it moves: not for its dry run, nor when it is refused', async () => {
    const { call, db, myBoard, events } = setUp();
    addItem(db, 'a', myBoard);
    addItem(db, 'b', myBoard);
    connect(db, 'line', ['item', 'a'], ['item', 'b']);
    expect(call('boards.moveItems', { newBoard: 'Website', items: ['a'], prune: true, dryRun: true })).toMatchObject({ to: { name: 'Website' }, moved: 1 });
    expect(await codeOf(() => call('boards.moveItems', { newBoard: 'Website', items: ['a'] }))).toBe(BOARDS_ERROR.crossesBoards);
    expect(call('boards.list', undefined).map((board: Board) => board.name)).toEqual(['My board']);
    expect(events.filter((event) => event.type === 'boards.changed')).toEqual([]);
    const done = call('boards.moveItems', { newBoard: 'Website', items: ['a'], prune: true });
    expect(call('boards.list', undefined).map((board: Board) => board.name)).toEqual(['My board', 'Website']);
    expect(done.to).toEqual(call('boards.list', undefined)[1]);
    expect(boardOf(db, 'board_items', 'id', 'a').board).toBe(done.to.id);
    expect(events.filter((event) => event.type === 'boards.changed')).toHaveLength(1);
    expect(await codeOf(() => call('boards.moveItems', { to: myBoard, newBoard: 'Two', items: ['b'] }))).toBe(RPC_ERROR.invalidParams);
  });

    it('refuses a move that would take or remove more than its dry run said, and moves nothing', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addItem(db, 'a', myBoard);
    addItem(db, 'b', myBoard);
    addAgent(db, 'lead', myBoard);
    const dry = call('boards.moveItems', { to: side.id, items: ['a'], agents: ['lead'], crew: true, prune: true, dryRun: true });
    expect(dry).toMatchObject({ crew: [], pruned: { connectors: [], edges: [] } });
    // A line and a crew member appear before the user says yes.
    connect(db, 'since', ['item', 'a'], ['item', 'b']);
    addAgent(db, 'started', myBoard);
    db.exec("UPDATE agents SET spawned_by = 'lead' WHERE session_id = 'started'");
    const asked = { to: side.id, items: ['a'], agents: ['lead'], crew: true, prune: true, expect: { crew: dry.crew, pruned: dry.pruned } };
    expect(await codeOf(() => call('boards.moveItems', asked))).toBe(BOARDS_ERROR.changed);
    expect(boardOf(db, 'board_items', 'id', 'a').board).toBe(myBoard);
    expect(db.prepare('SELECT id FROM connectors').all()).toEqual([{ id: 'since' }]);
    // As said, it goes.
    expect(call('boards.moveItems', { ...asked, expect: { crew: ['started'], pruned: { connectors: ['since'], edges: [] } } })).toMatchObject({ moved: 3 });
  });

    it("takes an agent's huddle helpers always, into its zone, and with crew its reviewers and the agents it started, as far as they reach", () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    addAgent(db, 'lead', myBoard);
    addAgent(db, 'helper', myBoard);
    addShell(db, 'helper-tab', myBoard, null, { kind: 'agent', id: 'helper' });
    addAgent(db, 'reviewer', myBoard, 'work');
    addAgent(db, 'worker', myBoard);
    addAgent(db, 'workers-worker', myBoard);
    addAgent(db, 'master', myBoard);
    db.exec(`UPDATE agents SET huddle = 'lead' WHERE session_id = 'helper';
      UPDATE agents SET review_of = 'lead' WHERE session_id = 'reviewer';
      UPDATE agents SET spawned_by = 'lead' WHERE session_id = 'worker';
      UPDATE agents SET spawned_by = 'worker' WHERE session_id = 'workers-worker';
      UPDATE agents SET spawned_by = 'master' WHERE session_id = 'lead';`);

    expect(call('boards.moveItems', { to: side.id, agents: ['lead'], dryRun: true })).toMatchObject({ moved: 1, crew: ['helper'] });
    const result = call('boards.moveItems', { to: side.id, agents: ['lead'], crew: true });
    expect(result).toMatchObject({ moved: 4, crew: ['helper', 'reviewer', 'worker', 'workers-worker'] });
    for (const id of ['lead', 'helper', 'reviewer', 'worker', 'workers-worker']) expect(boardOf(db, 'agents', 'session_id', id).board, id).toBe(side.id);
    expect(boardOf(db, 'shells', 'id', 'helper-tab').board).toBe(side.id);
    // The reviewer leaves its zone, as a tile moved without its zone does; the one who started the lead stays.
    expect(boardOf(db, 'agents', 'session_id', 'reviewer').zone).toBeNull();
    expect(boardOf(db, 'agents', 'session_id', 'master').board).toBe(myBoard);
  });

  it('keeps helpers in their chat\'s zone when the zone moves, and refuses a helper asked for without its chat', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    addAgent(db, 'lead', myBoard, 'work');
    addAgent(db, 'helper', myBoard, 'work');
    db.exec("UPDATE agents SET huddle = 'lead' WHERE session_id = 'helper'");
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, agents: ['helper'] }))).toBe(RPC_ERROR.invalidParams);
    expect(call('boards.moveItems', { to: side.id, zones: ['work'] })).toMatchObject({ moved: 2, crew: [] });
    expect(boardOf(db, 'agents', 'session_id', 'helper')).toEqual({ board: side.id, zone: 'work' });
  });

  it.each([
    ['running', true, () => {}],
    ['paused (resting or hibernated: its session ended, its tile kept)', true, (db: DatabaseSync) => db.exec("UPDATE sessions SET ended_at = '2026-01-01T00:00:00Z' WHERE id = 'member'; UPDATE agents SET hibernated_at = '2026-01-01T00:00:00Z' WHERE session_id = 'member'")],
    ['stopped by a restart, until it is resumed', true, (db: DatabaseSync) => db.exec("UPDATE sessions SET ended_at = '2026-01-01T00:00:00Z', stopped_by_restart = 1 WHERE id = 'member'")],
    ['ended', false, (db: DatabaseSync) => db.exec("UPDATE sessions SET ended_at = '2026-01-01T00:00:00Z' WHERE id = 'member'")],
  ] as const)('a reviewer or started agent that is %s goes as crew: %s', (_state, goes, make) => {
    for (const link of ['review_of', 'spawned_by'] as const) {
      const { call, db, myBoard } = setUp();
      const side = call('boards.create', { name: 'Side' });
      addAgent(db, 'lead', myBoard);
      addAgent(db, 'member', myBoard);
      db.exec(`UPDATE agents SET ${link} = 'lead' WHERE session_id = 'member'`);
      make(db);
      expect(call('boards.moveItems', { to: side.id, agents: ['lead'], crew: true })).toMatchObject({ moved: goes ? 2 : 1, crew: goes ? ['member'] : [] });
      expect(boardOf(db, 'agents', 'session_id', 'member').board).toBe(goes ? side.id : myBoard);
    }
  });

  it('takes as crew only agents on the board the move leaves, not one on another board', () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    const third = call('boards.create', { name: 'Third' });
    addAgent(db, 'lead', myBoard);
    addAgent(db, 'here', myBoard);
    addAgent(db, 'elsewhere', third.id);
    db.exec("UPDATE agents SET spawned_by = 'lead' WHERE session_id IN ('here', 'elsewhere')");
    expect(call('boards.moveItems', { to: side.id, agents: ['lead'], crew: true })).toMatchObject({ moved: 2, crew: ['here'] });
    expect(boardOf(db, 'agents', 'session_id', 'elsewhere').board).toBe(third.id);
  });

  it("leaves a helper with its chat when the zone it was in moves without the chat", () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    addAgent(db, 'lead', myBoard);
    addAgent(db, 'helper', myBoard, 'work');
    db.exec("UPDATE agents SET huddle = 'lead' WHERE session_id = 'helper'");
    expect(call('boards.moveItems', { to: side.id, zones: ['work'] })).toMatchObject({ moved: 1 });
    expect(boardOf(db, 'agents', 'session_id', 'helper').board).toBe(myBoard);
  });

  it('puts a move back with its undo: each row on its board, in its zone and place, and the lines it removed with their history', () => {
    const { call, db, myBoard, announced, events } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    db.exec("UPDATE zones SET x = 1000, y = 500 WHERE id = 'work'");
    addAgent(db, 'mover', myBoard, 'work');
    db.exec("UPDATE agents SET x = 30, y = 40 WHERE session_id = 'mover'");
    addShell(db, 'its-tab', myBoard, null, { kind: 'agent', id: 'mover' });
    addAgent(db, 'master', myBoard);
    addItem(db, 'note', myBoard);
    connect(db, 'note-line', ['agent', 'mover'], ['item', 'note']);
    db.exec(`INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('to-master', 'mover', 'master', 'turn-end', '{}');
      INSERT INTO flow_edge_events (edge_id, kind, detail) VALUES ('to-master', 'fired', 'once');`);
    const { undo } = call('boards.moveItems', { to: side.id, agents: ['mover'], prune: true });
    expect(db.prepare('SELECT count(*) AS n FROM flow_edge_events').get()).toEqual({ n: 0 });
    announced.length = 0;

    expect(call('boards.undoMove', { undo: undo! })).toMatchObject({ restored: 1 });
    expect(boardOf(db, 'agents', 'session_id', 'mover')).toEqual({ board: myBoard, zone: 'work' });
    expect(db.prepare("SELECT x, y FROM agents WHERE session_id = 'mover'").get()).toEqual({ x: 30, y: 40 });
    expect(boardOf(db, 'shells', 'id', 'its-tab').board).toBe(myBoard);
    expect(db.prepare('SELECT id FROM connectors').all()).toEqual([{ id: 'note-line' }]);
    expect(db.prepare('SELECT id FROM flow_edges').all()).toEqual([{ id: 'to-master' }]);
    expect(db.prepare('SELECT edge_id, kind, detail FROM flow_edge_events').all()).toEqual([{ edge_id: 'to-master', kind: 'fired', detail: 'once' }]);
    expect(announced.sort()).toEqual(['agents mover', 'shells its-tab']);
    expect(events).toContainEqual({ type: 'connector.removed', id: 'note-line' });
  });

  it('puts back a zone moved whole, with its tiles in it', () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'work', myBoard);
    db.exec("UPDATE zones SET x = 1000, y = 500 WHERE id = 'work'");
    addAgent(db, 'in-zone', myBoard, 'work');
    const { undo } = call('boards.moveItems', { to: side.id, zones: ['work'] });
    expect(call('boards.undoMove', { undo: undo! })).toMatchObject({ restored: 2 });
    expect(boardOf(db, 'zones', 'id', 'work').board).toBe(myBoard);
    expect(db.prepare("SELECT x, y FROM zones WHERE id = 'work'").get()).toEqual({ x: 1000, y: 500 });
    expect(boardOf(db, 'agents', 'session_id', 'in-zone')).toEqual({ board: myBoard, zone: 'work' });
  });

  it('puts a move back once, leaves out what has gone since, and keeps out a line whose end has gone', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addItem(db, 'a', myBoard);
    addItem(db, 'b', myBoard);
    addItem(db, 'c', myBoard);
    connect(db, 'to-b', ['item', 'a'], ['item', 'b']);
    connect(db, 'to-c', ['item', 'a'], ['item', 'c']);
    const { undo } = call('boards.moveItems', { to: side.id, items: ['a', 'c'], prune: true });
    expect(db.prepare('SELECT id FROM connectors').all()).toEqual([{ id: 'to-c' }]);
    db.exec("DELETE FROM board_items WHERE id IN ('b', 'c')");
    expect(call('boards.undoMove', { undo: undo! })).toMatchObject({ restored: 1 });
    expect(boardOf(db, 'board_items', 'id', 'a').board).toBe(myBoard);
    expect(db.prepare('SELECT id FROM connectors').all()).toEqual([]);
    expect(await codeOf(() => call('boards.undoMove', { undo: undo! }))).toBe(BOARDS_ERROR.undoGone);
  });

  it('never puts back a removed line whose other end has gone to another board since, nor tells anyone of it', () => {
    const lines: string[] = [];
    const { call, db, myBoard } = setUp({ announceLines: ({ connectors, edges }) => lines.push(...connectors, ...edges) });
    const side = call('boards.create', { name: 'Side' });
    addItem(db, 'a', myBoard);
    addItem(db, 'b', myBoard);
    addItem(db, 'c', myBoard);
    connect(db, 'to-b', ['item', 'a'], ['item', 'b']);
    connect(db, 'to-c', ['item', 'a'], ['item', 'c']);
    const { undo } = call('boards.moveItems', { to: side.id, items: ['a'], prune: true });
    call('boards.moveItems', { to: side.id, items: ['b'] });
    expect(call('boards.undoMove', { undo: undo! })).toEqual({ restored: 1 });
    expect(db.prepare('SELECT id FROM connectors').all()).toEqual([{ id: 'to-c' }]);
    expect(lines).toEqual(['to-c']);
  });

    it('never removes a line drawn since the move: it refuses the undo, naming the lines in the way, and puts it back once they are gone', async () => {
    const { call, db, myBoard, events, announced } = setUp({ removeFlowEdge: () => expect.unreachable('an undo removes no line drawn since') });
    const side = call('boards.create', { name: 'Side' });
    addItem(db, 'note', myBoard);
    addAgent(db, 'mover', myBoard);
    addItem(db, 'there', side.id);
    addAgent(db, 'reviewer-there', side.id);
    const { undo } = call('boards.moveItems', { to: side.id, items: ['note'], agents: ['mover'] });
    connect(db, 'drawn-since', ['item', 'note'], ['item', 'there']);
    connect(db, 'kept', ['item', 'note'], ['agent', 'mover']);
    db.exec("INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('edge-since', 'mover', 'reviewer-there', 'turn-end', '{}')");
    events.length = 0;
    announced.length = 0;

    const refused = () => call('boards.undoMove', { undo: undo! });
    expect(refused).toThrow('connector drawn-since, flow edge edge-since');
    expect(await codeOf(refused)).toBe(BOARDS_ERROR.crossesBoards);
    expect(db.prepare('SELECT id FROM connectors ORDER BY id').all()).toEqual([{ id: 'drawn-since' }, { id: 'kept' }]);
    expect(db.prepare('SELECT id FROM flow_edges').all()).toEqual([{ id: 'edge-since' }]);
    expect(boardOf(db, 'board_items', 'id', 'note').board).toBe(side.id);
    expect([events, announced]).toEqual([[], []]);

    // Once the user takes those lines away, the same undo puts the move back.
    db.exec("DELETE FROM connectors WHERE id = 'drawn-since'; DELETE FROM flow_edges WHERE id = 'edge-since'");
    expect(call('boards.undoMove', { undo: undo! })).toEqual({ restored: 2 });
    expect(boardOf(db, 'board_items', 'id', 'note').board).toBe(myBoard);
    expect(db.prepare('SELECT id FROM connectors').all()).toEqual([{ id: 'kept' }]);
  });

  it("places what moves on the board clear of what is there: a zone beside the zones there, an agent in its repo's zone", () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'there', side.id);
    db.exec("UPDATE zones SET repo_root = '/repo' WHERE id = 'there'");
    addZone(db, 'moving', myBoard);
    addAgent(db, 'agent', myBoard);
    db.exec("UPDATE agents SET x = 5000, y = 5000 WHERE session_id = 'agent'");
    const { undo } = call('boards.moveItems', { to: side.id, zones: ['moving'], agents: ['agent'] });
    const moving = db.prepare("SELECT x, y FROM zones WHERE id = 'moving'").get() as { x: number; y: number };
    expect(moving.x).toBeGreaterThanOrEqual(800);
    expect(boardOf(db, 'agents', 'session_id', 'agent')).toEqual({ board: side.id, zone: 'there' });
    expect(db.prepare("SELECT x, y FROM agents WHERE session_id = 'agent'").get()).toEqual({ x: 20, y: 44 });
    call('boards.undoMove', { undo: undo! });
    expect(db.prepare("SELECT x, y FROM zones WHERE id = 'moving'").get()).toEqual({ x: 0, y: 0 });
    expect(boardOf(db, 'agents', 'session_id', 'agent')).toEqual({ board: myBoard, zone: null });
    expect(db.prepare("SELECT x, y FROM agents WHERE session_id = 'agent'").get()).toEqual({ x: 5000, y: 5000 });
  });

  it("puts an agent working in a folder of its repo, not in a worktree of its own, in the board's zone for that folder", () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    addZone(db, 'whole', side.id);
    addZone(db, 'docs', side.id);
    db.exec("UPDATE zones SET repo_root = '/repo', folder = '' WHERE id = 'whole'");
    db.exec("UPDATE zones SET repo_root = '/repo', folder = 'docs', y = 1000 WHERE id = 'docs'");
    addAgent(db, 'in-docs', myBoard);
    addAgent(db, 'own-worktree', myBoard);
    db.exec("UPDATE agents SET worktree = '/repo/docs' WHERE session_id = 'in-docs'");
    db.exec("UPDATE agents SET worktree = '/worktrees/repo-own' WHERE session_id = 'own-worktree'");
    call('boards.moveItems', { to: side.id, agents: ['in-docs', 'own-worktree'] });
    expect(boardOf(db, 'agents', 'session_id', 'in-docs').zone).toBe('docs');
    expect(boardOf(db, 'agents', 'session_id', 'own-worktree').zone).toBe('whole');
  });

    it('looks only at the lines of what it moves, and takes a line to an outside session as on every board', () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    db.exec("INSERT INTO external_sessions (id, harness, session_id, cwd, state) VALUES ('claude:outside', 'claude', 'outside', '/repo', 'idle')");
    addItem(db, 'beside', myBoard);
    connect(db, 'to-outside', ['item', 'beside'], ['external', 'claude:outside']);
    // A line across two boards that this move doesn't touch.
    addItem(db, 'here', myBoard);
    addItem(db, 'there', side.id);
    connect(db, 'already-across', ['item', 'here'], ['item', 'there']);
    addItem(db, 'moving', myBoard);
    expect(call('boards.moveItems', { to: side.id, items: ['moving'] })).toMatchObject({ moved: 1 });
    // A line from a moved item to an outside session doesn't cross.
    expect(call('boards.moveItems', { to: side.id, items: ['beside'] })).toMatchObject({ moved: 1 });
  });

  it('refuses an unknown board, an unknown row and an item on a huddle board', async () => {
    const { call, db, myBoard } = setUp();
    const side = call('boards.create', { name: 'Side' });
    expect(await codeOf(() => call('boards.moveItems', { to: 'brd_nope', items: [] }))).toBe(RPC_ERROR.invalidParams);
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, items: ['nope'] }))).toBe(RPC_ERROR.invalidParams);
    addAgent(db, 'chat', myBoard);
    addItem(db, 'on-huddle', null, null, 'chat');
    expect(await codeOf(() => call('boards.moveItems', { to: side.id, items: ['on-huddle'] }))).toBe(RPC_ERROR.invalidParams);
    addItem(db, 'here', myBoard);
    expect(() => call('boards.moveItems', { to: myBoard, items: ['here'] })).toThrow('item here is on My board already');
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
