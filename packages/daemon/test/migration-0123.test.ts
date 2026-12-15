import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { MIGRATIONS, migrate } from '../src/migrate.ts';

const FLOW_BOARDS = MIGRATIONS.findIndex((migration) => migration.name === 'flow_boards');
const BEFORE = MIGRATIONS.slice(0, FLOW_BOARDS);
/** Up to and through the migration, not past it: later ones rewrite flows too. */
const THROUGH = MIGRATIONS.slice(0, FLOW_BOARDS + 1);

function open(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

const all = <T>(db: DatabaseSync, sql: string, ...args: string[]): T[] => db.prepare(sql).all(...args) as T[];

/** A flow that starts a huddle, adds a queue job or drops. */
const graph = (queue: string) => ({
  sources: [{ id: 'src', kind: 'webhook', name: 'Hook', next: 'rule', config: {} }],
  nodes: [
    { id: 'rule', kind: 'rule', name: 'Which?', config: {}, next: { bug: 'huddle', job: 'queue', no: 'drop' } },
    { id: 'huddle', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config: { prefab: 'Huddle', lane: 'Bugs' } },
    { id: 'queue', kind: 'outcome', name: 'Queue', outcome: 'queue', config: { queue } },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
});

/** A board with a zone, at the migration before. */
function zoneOn(db: DatabaseSync, zone: string, board: string) {
  db.prepare("INSERT INTO zones (id, name, color, x, y, width, height, board_id) VALUES (?, ?, '#4c6ef5', 0, 0, 800, 600, ?)").run(zone, zone, board);
}

/** A flow in `zone` with two versions, a proposal, a draft, an item with its trail, a log line and a poll cursor. */
function flowIn(db: DatabaseSync, flow: string, zone: string) {
  db.prepare('INSERT INTO intake_flows (id, zone_id, name, version, paused, created_at, updated_at) VALUES (?, ?, ?, 2, 1, 10, 20)').run(flow, zone, `Flow ${flow}`);
  const version = db.prepare("INSERT INTO intake_flow_versions (flow_id, version, graph, saved_at, saved_by) VALUES (?, ?, ?, 1, '{\"kind\":\"user\"}')");
  version.run(flow, 1, JSON.stringify(graph('Old')));
  version.run(flow, 2, JSON.stringify(graph('Jobs')));
  db.prepare("INSERT INTO intake_proposals (id, flow_id, base_version, name, graph, why, by, replay, created_at) VALUES (?, ?, 2, 'x', ?, 'tidy', '{\"kind\":\"user\"}', '{}', 1)").run(
    `change-${flow}`,
    flow,
    JSON.stringify(graph('Other')),
  );
  db.prepare("INSERT INTO intake_drafts (flow_id, assumptions, drafter_tile, drafter_name, closes_drafter, created_at) VALUES (?, '[]', 't', 'Drafter', 0, 1)").run(flow);
  db.prepare("INSERT INTO intake_items (id, flow_id, source_id, status, title, body, sender, fields, received_at) VALUES (?, ?, 'src', 'held', 'T', 'B', 'S', '{}', 1)").run(
    `item-${flow}`,
    flow,
  );
  db.prepare("INSERT INTO intake_trail (item_id, seq, node_id, node_name, kind, reason, at, ms) VALUES (?, 1, 'src', 'Hook', 'source', 'came in', 1, 0)").run(`item-${flow}`);
  db.prepare("INSERT INTO intake_log (flow_id, at, kind, detail) VALUES (?, 1, 'created', 'made')").run(flow);
  db.prepare("INSERT INTO intake_poll_cursors (flow_id, source_id, cursors, next_at) VALUES (?, 'src', '{}', 1)").run(flow);
}

const myBoard = (db: DatabaseSync) => (db.prepare('SELECT id FROM boards ORDER BY position LIMIT 1').get() as { id: string }).id;
const flowBoards = (db: DatabaseSync) => all<{ id: string; name: string; kind: string; position: number; owner: string }>(db, "SELECT id, name, kind, position, owner FROM boards WHERE kind = 'flow'");
/** The zone each of a graph's outcomes names, by node id. */
const zonesOf = (text: string) => Object.fromEntries((JSON.parse(text) as ReturnType<typeof graph>).nodes.filter((node) => node.kind === 'outcome').map((node) => [node.id, (node.config as { zoneId?: string }).zoneId ?? null]));

describe('the flow boards migration', () => {
  it('makes no flow board where there was no flow, and gives every board the kind board', () => {
    const db = open();
    migrate(db, BEFORE);
    zoneOn(db, 'work', myBoard(db));
    migrate(db, THROUGH);
    expect(flowBoards(db)).toEqual([]);
    expect(all<{ kind: string }>(db, 'SELECT kind FROM boards')).toEqual([{ kind: 'board' }]);
    expect(all<{ name: string }>(db, 'SELECT name FROM pragma_table_info(?)', 'intake_flows').map((column) => column.name)).toContain('board_id');
  });

  it('moves one flow onto a new flow board called Intake, its versions, items, trail, log, draft, proposal and cursor with it', () => {
    const db = open();
    migrate(db, BEFORE);
    zoneOn(db, 'work', myBoard(db));
    flowIn(db, 'f1', 'work');
    migrate(db, THROUGH);
    const [intake, ...more] = flowBoards(db);
    expect(more).toEqual([]);
    expect(intake).toMatchObject({ name: 'Intake', kind: 'flow', position: 1 });
    expect(intake!.id).toMatch(/^brd_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(intake!.owner).toBe((db.prepare('SELECT id FROM install').get() as { id: string }).id);
    expect(all(db, 'SELECT id, board_id, name, version, paused, color, places, created_at, updated_at FROM intake_flows')).toEqual([
      { id: 'f1', board_id: intake!.id, name: 'Flow f1', version: 2, paused: 1, color: null, places: '{}', created_at: 10, updated_at: 20 },
    ]);
    expect(all(db, 'SELECT flow_id, version FROM intake_flow_versions ORDER BY version')).toEqual([
      { flow_id: 'f1', version: 1 },
      { flow_id: 'f1', version: 2 },
    ]);
    expect(all(db, 'SELECT id, flow_id FROM intake_items')).toEqual([{ id: 'item-f1', flow_id: 'f1' }]);
    expect(all(db, 'SELECT item_id FROM intake_trail')).toEqual([{ item_id: 'item-f1' }]);
    expect(all(db, 'SELECT flow_id FROM intake_log')).toEqual([{ flow_id: 'f1' }]);
    expect(all(db, 'SELECT flow_id FROM intake_drafts')).toEqual([{ flow_id: 'f1' }]);
    expect(all(db, 'SELECT flow_id FROM intake_proposals')).toEqual([{ flow_id: 'f1' }]);
    expect(all(db, 'SELECT flow_id FROM intake_poll_cursors')).toEqual([{ flow_id: 'f1' }]);
  });

  it("writes each flow's zone into its huddle and queue outcomes, in every version and proposal, so they land where they did", () => {
    const db = open();
    migrate(db, BEFORE);
    zoneOn(db, 'work', myBoard(db));
    flowIn(db, 'f1', 'work');
    migrate(db, THROUGH);
    const landed = { huddle: 'work', queue: 'work', drop: null };
    expect(all<{ graph: string }>(db, 'SELECT graph FROM intake_flow_versions ORDER BY version').map((row) => zonesOf(row.graph))).toEqual([landed, landed]);
    expect(all<{ graph: string }>(db, 'SELECT graph FROM intake_proposals').map((row) => zonesOf(row.graph))).toEqual([landed]);
    // The rest of the graph is as it was.
    const [latest] = all<{ graph: string }>(db, 'SELECT graph FROM intake_flow_versions WHERE version = 2');
    const kept = JSON.parse(latest!.graph) as ReturnType<typeof graph>;
    expect(kept.sources).toEqual(graph('Jobs').sources);
    expect(kept.nodes.map((node) => node.id)).toEqual(['rule', 'huddle', 'queue', 'drop']);
    expect(kept.nodes[1]!.config).toEqual({ prefab: 'Huddle', lane: 'Bugs', zoneId: 'work' });
    expect(kept.nodes[2]!.config).toEqual({ queue: 'Jobs', zoneId: 'work' });
  });

  it('moves flows from zones on several boards onto the one Intake board, each still landing in its own zone', () => {
    const db = open();
    migrate(db, BEFORE);
    db.exec("INSERT INTO boards (id, name, color, position, created_at, owner) SELECT 'brd_second', 'Second', '#fff', 1, 'now', id FROM install");
    zoneOn(db, 'work', myBoard(db));
    zoneOn(db, 'ops', 'brd_second');
    flowIn(db, 'f1', 'work');
    flowIn(db, 'f2', 'ops');
    flowIn(db, 'f3', 'ops');
    migrate(db, THROUGH);
    const [intake, ...more] = flowBoards(db);
    expect(more).toEqual([]);
    expect(intake!.position).toBe(2);
    expect(all(db, 'SELECT id, board_id FROM intake_flows ORDER BY id')).toEqual(['f1', 'f2', 'f3'].map((id) => ({ id, board_id: intake!.id })));
    const latest = all<{ flow_id: string; graph: string }>(db, 'SELECT flow_id, graph FROM intake_flow_versions WHERE version = 2 ORDER BY flow_id');
    expect(latest.map((row) => [row.flow_id, zonesOf(row.graph).huddle])).toEqual([
      ['f1', 'work'],
      ['f2', 'ops'],
      ['f3', 'ops'],
    ]);
  });

  it('keeps a flow as its zone is deleted, and deletes it with its flow board', () => {
    const db = open();
    migrate(db, BEFORE);
    zoneOn(db, 'work', myBoard(db));
    flowIn(db, 'f1', 'work');
    migrate(db, THROUGH);
    db.exec("DELETE FROM zones WHERE id = 'work'");
    expect(all(db, 'SELECT id FROM intake_flows')).toEqual([{ id: 'f1' }]);
    db.prepare('DELETE FROM boards WHERE id = ?').run(flowBoards(db)[0]!.id);
    expect(all(db, 'SELECT id FROM intake_flows')).toEqual([]);
    expect(all(db, 'SELECT id FROM intake_items')).toEqual([]);
    expect(all(db, 'SELECT flow_id FROM intake_flow_versions')).toEqual([]);
  });

  it('refuses a kind other than board or flow', () => {
    const db = open();
    migrate(db, THROUGH);
    expect(() => db.exec("UPDATE boards SET kind = 'zone'")).toThrow(/CHECK/);
  });
});
