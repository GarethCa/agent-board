import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { MIGRATIONS, migrate } from '../src/migrate.ts';

const HUDDLES = MIGRATIONS.findIndex((migration) => migration.name === 'huddles');
const BEFORE_HUDDLES = MIGRATIONS.slice(0, HUDDLES);
/** Up to and with the huddles migration: a later one adds to the graphs it renames in. */
const THROUGH_HUDDLES = MIGRATIONS.slice(0, HUDDLES + 1);

function open(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

const one = <T>(db: DatabaseSync, sql: string): T => db.prepare(sql).get() as T;
const all = <T>(db: DatabaseSync, sql: string): T[] => db.prepare(sql).all() as T[];
const view = (db: DatabaseSync, key: string): unknown => {
  const row = db.prepare('SELECT value FROM view_state WHERE key = ?').get(key) as { value: string } | undefined;
  return row === undefined ? undefined : JSON.parse(row.value);
};

/**
 * A flow's graph with a rule that answers `ticket` (the flow's own word), and outcomes that start a ticket tile from the
 * built-in Ticket prefab and from another, queue and drop.
 */
const GRAPH = {
  sources: [{ id: 'src', kind: 'webhook', name: 'Hook', next: 'rule', config: {} }],
  nodes: [
    { id: 'rule', kind: 'rule', name: 'Bug?', config: {}, next: { ticket: 'start', design: 'design', other: 'later' } },
    { id: 'start', kind: 'outcome', name: 'Start', outcome: 'ticket', config: { prefab: 'Ticket' } },
    { id: 'design', kind: 'outcome', name: 'Design', outcome: 'ticket', config: { prefab: 'Design, build, review' } },
    { id: 'later', kind: 'outcome', name: 'Later', outcome: 'queue', config: {} },
    { id: 'bin', kind: 'outcome', name: 'Bin', outcome: 'drop', config: {} },
  ],
};

/**
 * A proposed change's replay: items that would move from a huddle to the queue, from the queue to a huddle, from one
 * huddle outcome to another, and from the queue to a hold.
 */
const REPLAY = {
  items: 4,
  changed: [
    { itemId: 'started', title: 'A bug', before: { kind: 'outcome', nodeId: 'start', name: 'Start', outcome: 'ticket' }, after: { kind: 'outcome', nodeId: 'later', name: 'Later', outcome: 'queue' } },
    { itemId: 'promoted', title: 'A crash', before: { kind: 'outcome', nodeId: 'later', name: 'Later', outcome: 'queue' }, after: { kind: 'outcome', nodeId: 'start', name: 'Start', outcome: 'ticket' } },
    { itemId: 'moved', title: 'A typo', before: { kind: 'outcome', nodeId: 'start', name: 'Start', outcome: 'ticket' }, after: { kind: 'outcome', nodeId: 'urgent', name: 'Urgent', outcome: 'ticket' } },
    { itemId: 'queued', title: 'A wish', before: { kind: 'outcome', nodeId: 'later', name: 'Later', outcome: 'queue' }, after: { kind: 'hold', reason: 'cap' } },
  ],
};

/** A board at 0116: a ticket chat with a helper placed on its board, an item there, intake and view state by the old names. */
function populated(db: DatabaseSync): string {
  migrate(db, BEFORE_HUDDLES);
  const board = one<{ id: string }>(db, 'SELECT id FROM boards').id;
  db.prepare("INSERT INTO zones (id, name, color, x, y, width, height, board_id) VALUES ('zone', 'Work', '#4c6ef5', 0, 0, 800, 600, ?)").run(board);
  db.exec(`INSERT INTO sessions (id, harness, hook_token_sha256) VALUES ('chat', 'claude', 'a'), ('helper', 'claude', 'b')`);
  db.prepare(
    `INSERT INTO agents (session_id, zone_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id)
     VALUES ('chat', 'zone', 'Chat', '', 'main', '/repo', 'idle', '/repo', 0, ?), ('helper', 'zone', 'Helper', '', 'main', '/repo', 'idle', '/repo', 0, ?)`,
  ).run(board, board);
  db.exec(`
    UPDATE agents SET ticket_chat = 1, ticket_lead = 1 WHERE session_id = 'chat';
    UPDATE agents SET ticket = 'chat', ticket_x = 10, ticket_y = 20 WHERE session_id = 'helper';
    INSERT INTO board_items (id, kind, zone_id, x, y, width, height, z, data, ticket) VALUES ('note', 'sticky', NULL, 0, 0, 200, 120, 1, '{}', 'chat');
    INSERT INTO intake_flows (id, zone_id, name, version, created_at, updated_at) VALUES ('flow', 'zone', 'Bugs', 1, 1, 1);
    INSERT INTO intake_items (id, flow_id, source_id, status, title, body, sender, outcome, received_at, ticket_started_at)
      VALUES ('started', 'flow', 'src', 'routed', 'A bug', '', 'x', 'ticket', 1, 5), ('queued', 'flow', 'src', 'routed', 'A wish', '', 'x', 'queue', 1, NULL);
    INSERT INTO intake_trail (item_id, seq, node_id, node_name, kind, answer, reason, at, ms)
      VALUES ('started', 1, 'rule', 'Bug?', 'rule', 'ticket', 'a bug', 1, 1), ('started', 2, 'start', 'Start', 'outcome', 'ticket', 'started', 1, 1);
    INSERT INTO orchestrator_activity (at, orchestrator_id, orchestrator_name, action, detail, outcome)
      VALUES ('2026-12-01', 'o', 'Lead', 'arrange-ticket', '', 'done'), ('2026-12-01', 'o', 'Lead', 'arrange-board', '', 'done');
  `);
  db.prepare("INSERT INTO intake_flow_versions (flow_id, version, graph, saved_at, saved_by) VALUES ('flow', 1, ?, 1, '{\"kind\":\"user\"}')").run(JSON.stringify(GRAPH));
  db.prepare("INSERT INTO intake_proposals (id, flow_id, base_version, name, graph, why, by, replay, created_at) VALUES ('change', 'flow', 1, 'Bugs', ?, 'tidy', '{\"kind\":\"user\"}', ?, 1)").run(
    JSON.stringify(GRAPH),
    JSON.stringify(REPLAY),
  );
  const setView = db.prepare('INSERT OR REPLACE INTO view_state (key, value) VALUES (?, ?)');
  setView.run('ticketTiles.openAs', JSON.stringify('terminal'));
  setView.run('ticketTiles.views', JSON.stringify({ 'agent:chat': 'board' }));
  setView.run('board.level', JSON.stringify({ ticket: 'chat' }));
  setView.run('popUp.tabOrder', JSON.stringify({ 'agent:solo': ['activity', 'review'], 'ticket:chat': ['board', 'agent:helper'], 'ticket:old': ['activity'] }));
  return board;
}

describe('the huddles migration', () => {
  it("renames a ticket tile's columns, keeping each agent's and item's values", () => {
    const db = open();
    populated(db);
    migrate(db);
    expect(all(db, "SELECT session_id, huddle, huddle_chat, huddle_lead, huddle_x, huddle_y FROM agents ORDER BY session_id")).toEqual([
      { session_id: 'chat', huddle: null, huddle_chat: 1, huddle_lead: 1, huddle_x: null, huddle_y: null },
      { session_id: 'helper', huddle: 'chat', huddle_chat: 0, huddle_lead: 0, huddle_x: 10, huddle_y: 20 },
    ]);
    expect(one(db, "SELECT huddle FROM board_items WHERE id = 'note'")).toEqual({ huddle: 'chat' });
    expect(all(db, 'SELECT id, huddle_started_at FROM intake_items ORDER BY id')).toEqual([
      { id: 'queued', huddle_started_at: null },
      { id: 'started', huddle_started_at: 5 },
    ]);
    const columns = all<{ sql: string }>(db, "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL").map((row) => row.sql).join('\n');
    expect(columns).not.toMatch(/ticket/i);
  });

  it('names the indexes after the new columns, and the indexes still serve them', () => {
    const db = open();
    populated(db);
    migrate(db);
    const indexes = all<{ name: string }>(db, "SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE '%huddle%' ORDER BY name").map((row) => row.name);
    expect(indexes).toEqual(['agents_huddle', 'board_items_huddle', 'intake_items_huddle_starts', 'whiteboards_huddle']);
    expect(all(db, "SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE '%ticket%'")).toEqual([]);
    const plan = all<{ detail: string }>(db, "EXPLAIN QUERY PLAN SELECT session_id FROM agents WHERE huddle = 'chat'").map((row) => row.detail).join('\n');
    expect(plan).toContain('agents_huddle');
  });

  it("keeps a huddle-board item's board on its tile, refusing in the new word", () => {
    const db = open();
    const board = populated(db);
    migrate(db);
    expect(() =>
      db.prepare("INSERT INTO board_items (id, kind, x, y, width, height, z, data, huddle, board_id) VALUES ('both', 'sticky', 0, 0, 1, 1, 1, '{}', 'chat', ?)").run(board),
    ).toThrow('board_items.board_id is set only off a huddle board');
    expect(() => db.exec("INSERT INTO board_items (id, kind, x, y, width, height, z, data) VALUES ('none', 'sticky', 0, 0, 1, 1, 1, '{}')")).toThrow(
      'board_items.board_id is required',
    );
    db.prepare("UPDATE board_items SET huddle = NULL, board_id = ? WHERE id = 'note'").run(board);
    expect(() => db.exec("UPDATE board_items SET huddle = 'chat' WHERE id = 'note'")).toThrow('board_items.board_id is set only off a huddle board');
  });

  it('still pairs a huddle place: both coordinates or neither', () => {
    const db = open();
    populated(db);
    migrate(db);
    expect(() => db.exec("UPDATE agents SET huddle_x = 1, huddle_y = NULL WHERE session_id = 'helper'")).toThrow(/CHECK/);
  });

  it("moves the app's huddle view state to its new keys and shapes, its tab orders in the order they were kept", () => {
    const db = open();
    populated(db);
    migrate(db);
    expect(view(db, 'ticketTiles.openAs')).toBeUndefined();
    expect(view(db, 'ticketTiles.views')).toBeUndefined();
    expect(view(db, 'huddles.openAs')).toBe('terminal');
    expect(view(db, 'huddles.views')).toEqual({ 'agent:chat': 'board' });
    expect(view(db, 'board.level')).toEqual({ huddle: 'chat' });
    const orders = view(db, 'popUp.tabOrder') as Record<string, string[]>;
    expect(Object.entries(orders)).toEqual([
      ['agent:solo', ['activity', 'review']],
      ['huddle:chat', ['board', 'agent:helper']],
      ['huddle:old', ['activity']],
    ]);
  });

  it('leaves the main board level and a database with no huddle view state as they were', () => {
    const db = open();
    migrate(db, BEFORE_HUDDLES);
    db.prepare("INSERT INTO view_state (key, value) VALUES ('popUp.tabOrder', ?)").run(JSON.stringify({ 'agent:solo': ['activity'] }));
    migrate(db);
    expect(view(db, 'board.level')).toBeUndefined();
    expect(view(db, 'huddles.openAs')).toBeUndefined();
    expect(view(db, 'popUp.tabOrder')).toEqual({ 'agent:solo': ['activity'] });
  });

  it("renames the intake outcome that starts a huddle in items, trails and every saved graph, and the built-in Ticket prefab it names; a decider's answer stays", () => {
    const db = open();
    populated(db);
    migrate(db, THROUGH_HUDDLES);
    expect(all(db, 'SELECT id, outcome FROM intake_items ORDER BY id')).toEqual([
      { id: 'queued', outcome: 'queue' },
      { id: 'started', outcome: 'huddle' },
    ]);
    expect(all(db, 'SELECT seq, kind, answer FROM intake_trail ORDER BY seq')).toEqual([
      { seq: 1, kind: 'rule', answer: 'ticket' },
      { seq: 2, kind: 'outcome', answer: 'huddle' },
    ]);
    const graph = JSON.parse(one<{ graph: string }>(db, 'SELECT graph FROM intake_flow_versions').graph) as typeof GRAPH;
    expect(graph).toEqual({
      ...GRAPH,
      nodes: GRAPH.nodes.map((node) =>
        node.id === 'start' ? { ...node, outcome: 'huddle', config: { prefab: 'Huddle' } } : node.id === 'design' ? { ...node, outcome: 'huddle' } : node,
      ),
    });
  });

  it('renames the outcome in a change an agent proposed: its graph, and the ends its replay names', () => {
    const db = open();
    populated(db);
    migrate(db);
    const proposal = one<{ graph: string; replay: string }>(db, "SELECT graph, replay FROM intake_proposals WHERE id = 'change'");
    expect(JSON.parse(proposal.graph)).toEqual(JSON.parse(one<{ graph: string }>(db, 'SELECT graph FROM intake_flow_versions').graph));
    expect(JSON.parse(proposal.replay)).toEqual({
      ...REPLAY,
      changed: [
        { ...REPLAY.changed[0], before: { ...REPLAY.changed[0]!.before, outcome: 'huddle' } },
        { ...REPLAY.changed[1], after: { ...REPLAY.changed[1]!.after, outcome: 'huddle' } },
        { ...REPLAY.changed[2], before: { ...REPLAY.changed[2]!.before, outcome: 'huddle' }, after: { ...REPLAY.changed[2]!.after, outcome: 'huddle' } },
        REPLAY.changed[3],
      ],
    });
  });

  it("renames the orchestrators' arrange of a huddle's board in their log", () => {
    const db = open();
    populated(db);
    migrate(db);
    expect(all(db, 'SELECT action FROM orchestrator_activity ORDER BY id')).toEqual([{ action: 'arrange-huddle' }, { action: 'arrange-board' }]);
  });
});
