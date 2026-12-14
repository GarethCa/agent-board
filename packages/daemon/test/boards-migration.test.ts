import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { MIGRATIONS, migrate, schemaVersion } from '../src/migrate.ts';
import { tempDataDir } from './helpers.ts';

const BOARDS = MIGRATIONS.findIndex((migration) => migration.name === 'boards');
const BEFORE_BOARDS = MIGRATIONS.slice(0, BOARDS);
const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
const VIEWPORT = '{"x":-7553.19,"y":-2462.31,"zoom":1.189}';

function open(path = join(tempDataDir(), 'agent-board.db')): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

/**
 * A board just before boards: a zone holding a sticky and a shell; an agent in the zone, a closed one outside it with a
 * tab shell, and a huddle-board member with an item on its huddle's board; a connector, a flow edge, and the camera.
 */
function populated(db: DatabaseSync): void {
  migrate(db, BEFORE_BOARDS);
  db.exec(`
    INSERT INTO zones (id, name, color, x, y, width, height) VALUES ('zone', 'Work', '#4c6ef5', 100, 200, 800, 600);
    INSERT INTO sessions (id, harness, hook_token_sha256) VALUES ('live', 'claude', 'a'), ('closed', 'claude', 'b'), ('member', 'codex', 'c');
    INSERT INTO agents (session_id, zone_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust)
      VALUES ('live', 'zone', 'Live', '', 'main', '/repo', 'idle', '/repo', 0),
             ('closed', NULL, 'Closed', '', 'main', '/repo', 'done', '/repo', 0),
             ('member', NULL, 'Member', '', 'main', '/repo', 'idle', '/repo', 0);
    UPDATE agents SET ticket = 'live' WHERE session_id = 'member';
    INSERT INTO shells (id, zone_id, name, cwd, layout) VALUES ('tile', 'zone', 'zsh', '/repo', '{}');
    INSERT INTO shells (id, zone_id, name, cwd, layout, owner_kind, owner_id) VALUES ('tab', NULL, 'zsh', '/repo', '{}', 'agent', 'closed');
    INSERT INTO board_items (id, kind, zone_id, x, y, width, height, z, data) VALUES ('sticky', 'sticky', 'zone', 10, 20, 200, 120, 1, '{}');
    INSERT INTO board_items (id, kind, zone_id, x, y, width, height, z, data, ticket) VALUES ('on-huddle', 'sticky', NULL, 0, 0, 200, 120, 1, '{}', 'live');
    INSERT INTO connectors (id, from_type, from_id, from_side, to_type, to_id, to_side, style, start_end, end_end)
      VALUES ('line', 'item', 'sticky', 'right', 'agent', 'live', 'left', 'straight', 'none', 'arrow');
    INSERT INTO flow_edges (id, from_session_id, to_session_id, trigger, payload) VALUES ('edge', 'live', 'closed', 'turn-end', 'summary');
  `);
  db.prepare("INSERT INTO view_state (key, value) VALUES ('viewport', ?)").run(VIEWPORT);
}

const one = <T>(db: DatabaseSync, sql: string): T => db.prepare(sql).get() as T;
const all = <T>(db: DatabaseSync, sql: string): T[] => db.prepare(sql).all() as T[];
const boardIds = (db: DatabaseSync, table: string, key = 'id') =>
  Object.fromEntries(all<{ key: string; board_id: string | null }>(db, `SELECT ${key} AS key, board_id FROM ${table}`).map((row) => [row.key, row.board_id]));
const myBoard = (db: DatabaseSync) => one<{ id: string }>(db, 'SELECT id FROM boards').id;

describe('the boards migration', () => {
  it('makes one board, My board, owned by this install, on a fresh database', () => {
    const db = open(':memory:');
    migrate(db);
    const install = one<{ id: string }>(db, 'SELECT id FROM install');
    expect(install.id).toMatch(new RegExp(`^ins_${ULID}$`));
    const boards = all<Record<string, unknown>>(db, 'SELECT * FROM boards');
    expect(boards).toEqual([
      expect.objectContaining({ name: 'My board', icon: null, default_repo: null, default_folder: null, position: 0, paused_at: null, owner: install.id }),
    ]);
    expect(boards[0]!.id).toMatch(new RegExp(`^brd_${ULID}$`));
    expect(boards[0]!.created_at).toEqual(expect.any(String));
    expect(boards[0]!.last_opened_at).toEqual(boards[0]!.created_at);
    expect(one(db, "SELECT value FROM view_state WHERE key = 'lastBoard'")).toEqual({ value: JSON.stringify(boards[0]!.id) });
    // There was no camera to carry over.
    expect(all(db, "SELECT key FROM view_state WHERE key LIKE 'camera:%'")).toEqual([]);
    expect(all(db, 'SELECT * FROM board_prefs')).toEqual([]);
  });

  it('makes a different board id and install id on each database', () => {
    const first = open(':memory:');
    const second = open(':memory:');
    migrate(first);
    migrate(second);
    expect(myBoard(first)).not.toBe(myBoard(second));
    expect(one(first, 'SELECT id FROM install')).not.toEqual(one(second, 'SELECT id FROM install'));
  });

  it('puts every zone, agent, shell and main-board item on My board, and leaves huddle-board items to their tile', () => {
    const db = open();
    populated(db);
    migrate(db);
    const board = myBoard(db);
    expect(boardIds(db, 'zones')).toEqual({ zone: board });
    expect(boardIds(db, 'agents', 'session_id')).toEqual({ live: board, closed: board, member: board });
    expect(boardIds(db, 'shells')).toEqual({ tile: board, tab: board });
    expect(boardIds(db, 'board_items')).toEqual({ sticky: board, 'on-huddle': null });
    // Connectors and flow edges are as they were, with no board of their own.
    expect(all(db, 'SELECT id FROM connectors')).toEqual([{ id: 'line' }]);
    expect(all(db, 'SELECT id FROM flow_edges')).toEqual([{ id: 'edge' }]);
    expect(all(db, "SELECT name FROM pragma_table_info('connectors') WHERE name = 'board_id'")).toEqual([]);
    expect(all(db, "SELECT name FROM pragma_table_info('flow_edges') WHERE name = 'board_id'")).toEqual([]);
    expect(all(db, 'PRAGMA foreign_key_check')).toEqual([]);
  });

  it("copies the camera to My board's key, keeps the old one, and opens on My board", () => {
    const db = open();
    populated(db);
    migrate(db);
    const board = myBoard(db);
    expect(one(db, `SELECT value FROM view_state WHERE key = 'camera:${board}'`)).toEqual({ value: VIEWPORT });
    // Kept on purpose: the app tells an install that had a board before there were several by this key (the boards hint).
    expect(one(db, "SELECT value FROM view_state WHERE key = 'viewport'")).toEqual({ value: VIEWPORT });
    expect(one(db, "SELECT value FROM view_state WHERE key = 'lastBoard'")).toEqual({ value: JSON.stringify(board) });
  });

  it('keeps the board triggers on the latest schema, which a later rebuild of their tables must make again', () => {
    const db = open();
    migrate(db);
    const triggers = all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%need_board%' ORDER BY name");
    expect(triggers.map((trigger) => trigger.name)).toEqual([
      'agents_need_board_on_insert',
      'agents_need_board_on_update',
      'board_items_need_board_on_insert',
      'board_items_need_board_on_update',
      'shells_need_board_on_insert',
      'shells_need_board_on_update',
      'zones_need_board_on_insert',
      'zones_need_board_on_update',
    ]);
  });

  it('refuses a zone, agent, shell or main-board item with no board', () => {
    const db = open();
    populated(db);
    migrate(db);
    expect(() => db.exec("INSERT INTO zones (id, name, color, x, y, width, height) VALUES ('z2', 'Z', '#fff', 0, 0, 1, 1)")).toThrow('zones.board_id is required');
    expect(() => db.exec("INSERT INTO shells (id, name, cwd, layout) VALUES ('s2', 'zsh', '/', '{}')")).toThrow('shells.board_id is required');
    expect(() => db.exec("INSERT INTO board_items (id, kind, x, y, width, height, z, data) VALUES ('i2', 'sticky', 0, 0, 1, 1, 1, '{}')")).toThrow(
      'board_items.board_id is required',
    );
    db.exec("INSERT INTO sessions (id, harness, hook_token_sha256) VALUES ('new', 'claude', 'd')");
    expect(() =>
      db.exec(
        "INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust) VALUES ('new', 'N', '', 'main', '/r', 'idle', '/r', 0)",
      ),
    ).toThrow('agents.board_id is required');
    expect(() => db.exec("UPDATE agents SET board_id = NULL WHERE session_id = 'live'")).toThrow('agents.board_id is required');
    expect(() => db.exec("UPDATE zones SET board_id = NULL WHERE id = 'zone'")).toThrow('zones.board_id is required');
  });

  it('takes a row given a board, and refuses a board that does not exist', () => {
    const db = open();
    populated(db);
    migrate(db);
    const board = myBoard(db);
    db.prepare("INSERT INTO zones (id, name, color, x, y, width, height, board_id) VALUES ('z2', 'Z', '#fff', 0, 0, 1, 1, ?)").run(board);
    expect(boardIds(db, 'zones')).toEqual({ zone: board, z2: board });
    expect(() => db.exec("INSERT INTO zones (id, name, color, x, y, width, height, board_id) VALUES ('z3', 'Z', '#fff', 0, 0, 1, 1, 'brd_gone')")).toThrow(
      /FOREIGN KEY/,
    );
  });

  it("keeps a huddle-board item's board on its tile, and a main-board item's on the item", () => {
    const db = open();
    populated(db);
    migrate(db);
    const board = myBoard(db);
    expect(() =>
      db.prepare("INSERT INTO board_items (id, kind, x, y, width, height, z, data, huddle, board_id) VALUES ('both', 'sticky', 0, 0, 1, 1, 1, '{}', 'live', ?)").run(board),
    ).toThrow('board_items.board_id is set only off a huddle board');
    // Off the huddle board and onto the main board, in one write.
    db.prepare("UPDATE board_items SET huddle = NULL, board_id = ? WHERE id = 'on-huddle'").run(board);
    expect(() => db.exec("UPDATE board_items SET huddle = 'live' WHERE id = 'on-huddle'")).toThrow('board_items.board_id is set only off a huddle board');
  });

  it("refuses a tile on a board other than its zone's", () => {
    const db = open();
    populated(db);
    migrate(db);
    const owner = one<{ id: string }>(db, 'SELECT id FROM install').id;
    db.prepare("INSERT INTO boards (id, name, color, position, created_at, owner) VALUES ('brd_other', 'Other', '#12b886', 1, 'now', ?)").run(owner);
    expect(() => db.exec("UPDATE agents SET board_id = 'brd_other' WHERE session_id = 'live'")).toThrow("agents.board_id must be its zone's board");
    expect(() => db.exec("UPDATE shells SET board_id = 'brd_other' WHERE id = 'tile'")).toThrow("shells.board_id must be its zone's board");
    expect(() => db.exec("UPDATE board_items SET board_id = 'brd_other' WHERE id = 'sticky'")).toThrow("board_items.board_id must be its zone's board");
    // A zone moves first, then its tiles follow it.
    db.exec(`
      UPDATE zones SET board_id = 'brd_other' WHERE id = 'zone';
      UPDATE agents SET board_id = 'brd_other' WHERE zone_id = 'zone';
      UPDATE shells SET board_id = 'brd_other' WHERE zone_id = 'zone';
      UPDATE board_items SET board_id = 'brd_other' WHERE zone_id = 'zone';
    `);
    expect(boardIds(db, 'agents', 'session_id').live).toBe('brd_other');
  });

  it("keeps a removed zone's items on the zone's board", () => {
    const db = open();
    populated(db);
    migrate(db);
    db.exec("UPDATE agents SET zone_id = NULL WHERE zone_id = 'zone'; UPDATE shells SET zone_id = NULL WHERE zone_id = 'zone'; DELETE FROM zones WHERE id = 'zone'");
    expect(one(db, "SELECT zone_id, x, y, board_id FROM board_items WHERE id = 'sticky'")).toEqual({ zone_id: null, x: 110, y: 220, board_id: myBoard(db) });
  });

  it('makes an older daemon refuse the database before it writes anything', () => {
    const path = join(tempDataDir(), 'agent-board.db');
    const db = open(path);
    populated(db);
    migrate(db);
    db.close();
    const older = open(path);
    expect(() => migrate(older, BEFORE_BOARDS)).toThrow(`database is at schema version ${MIGRATIONS.length}, newer than this daemon knows (${BOARDS})`);
    expect(schemaVersion(older)).toBe(MIGRATIONS.length);
    expect(one(older, 'SELECT count(*) AS zones FROM zones')).toEqual({ zones: 1 });
  });
});

/**
 * A real board's database, when `MIGRATION_TEST_DB` names a copy of one (made with sqlite3's `.backup` from a
 * read-only connection). The copy is copied again here, so the file named is never written.
 */
const REAL = process.env.MIGRATION_TEST_DB;

describe.skipIf(REAL === undefined)('the boards migration on a copy of a real database', () => {
  it('puts everything on My board, carries the camera over, and leaves the foreign keys whole', () => {
    const path = join(tempDataDir(), 'agent-board.db');
    copyFileSync(REAL!, path);
    const db = open(path);
    const counts = (table: string) => one<{ n: number }>(db, `SELECT count(*) AS n FROM ${table}`).n;
    const before = Object.fromEntries(['zones', 'agents', 'shells', 'board_items', 'connectors', 'flow_edges'].map((table) => [table, counts(table)]));
    const viewport = one<{ value: string } | undefined>(db, "SELECT value FROM view_state WHERE key = 'viewport'");
    migrate(db);
    const board = myBoard(db);
    expect(Object.fromEntries(Object.keys(before).map((table) => [table, counts(table)]))).toEqual(before);
    for (const table of ['zones', 'agents', 'shells']) {
      expect(one(db, `SELECT count(*) AS n FROM ${table} WHERE board_id IS NOT '${board}'`)).toEqual({ n: 0 });
    }
    expect(one(db, `SELECT count(*) AS n FROM board_items WHERE (huddle IS NULL AND board_id IS NOT '${board}') OR (huddle IS NOT NULL AND board_id IS NOT NULL)`)).toEqual({ n: 0 });
    if (viewport !== undefined) expect(one(db, `SELECT value FROM view_state WHERE key = 'camera:${board}'`)).toEqual(viewport);
    expect(all(db, 'PRAGMA foreign_key_check')).toEqual([]);
    expect(one(db, 'PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });
    console.log(`migrated a real database's copy: ${JSON.stringify(before)}, on board ${board}`);
  });
});
