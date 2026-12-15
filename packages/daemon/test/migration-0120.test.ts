import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { MIGRATIONS, migrate } from '../src/migrate.ts';
import { BUILT_IN_PREFABS, parsePrefab, prefabFile } from '../src/crew-prefabs.ts';

const PLAIN = MIGRATIONS.findIndex((migration) => migration.name === 'plain_agent');
const BEFORE_PLAIN = MIGRATIONS.slice(0, PLAIN);
/** Up to and through the migration, not past it: later ones rewrite flows too. */
const THROUGH = MIGRATIONS.slice(0, PLAIN + 1);

function open(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

const all = <T>(db: DatabaseSync, sql: string): T[] => db.prepare(sql).all() as T[];

/** A prefab's `.crew.json` text, as the library saves it: the built-in plain agent's, under `name`. */
const prefabBody = (name: string) => prefabFile({ ...BUILT_IN_PREFABS[0]!, name });

/** A flow whose outcomes start the old built-in (in its own case), the user's own Plain agent, and the Huddle. */
const graph = (oldName: string) => ({
  sources: [{ id: 'src', kind: 'webhook', name: 'Hook', next: 'rule', config: {} }],
  nodes: [
    { id: 'rule', kind: 'rule', name: 'Which?', config: {}, next: { solo: 'solo', mine: 'mine', other: 'huddle' } },
    { id: 'solo', kind: 'outcome', name: 'Solo', outcome: 'huddle', config: { prefab: oldName } },
    { id: 'mine', kind: 'outcome', name: 'Mine', outcome: 'huddle', config: { prefab: 'plain agent' } },
    { id: 'huddle', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config: { prefab: 'Huddle' } },
  ],
});

const prefabsOf = (db: DatabaseSync, table: string) =>
  all<{ graph: string }>(db, `SELECT graph FROM ${table}`).map((row) =>
    (JSON.parse(row.graph) as ReturnType<typeof graph>).nodes.map((node) => [node.id, node.config.prefab ?? null]),
  );

/** A board at the migration before: flows, a proposal and crews naming Solo agent, and maybe a saved Plain agent. */
function populated(db: DatabaseSync, { savedPlain }: { savedPlain: boolean }): void {
  migrate(db, BEFORE_PLAIN);
  db.exec("INSERT INTO zones (id, name, color, x, y, width, height, board_id) SELECT 'zone', 'Work', '#4c6ef5', 0, 0, 800, 600, id FROM boards LIMIT 1");
  db.exec("INSERT INTO intake_flows (id, zone_id, name, version, created_at, updated_at) VALUES ('flow', 'zone', 'Bugs', 2, 1, 1)");
  const version = db.prepare("INSERT INTO intake_flow_versions (flow_id, version, graph, saved_at, saved_by) VALUES ('flow', ?, ?, 1, '{\"kind\":\"user\"}')");
  version.run(1, JSON.stringify(graph('Solo agent')));
  version.run(2, JSON.stringify(graph('\tsolo AGENT\n')));
  db.prepare("INSERT INTO intake_proposals (id, flow_id, base_version, name, graph, why, by, replay, created_at) VALUES ('change', 'flow', 2, 'Bugs', ?, 'tidy', '{\"kind\":\"user\"}', '{}', 1)").run(
    JSON.stringify(graph('Solo agent')),
  );
  const crew = db.prepare("INSERT INTO crews (id, prefab, body, builder, prompt, round_limit) VALUES (?, ?, ?, 'agent', 'Go', 3)");
  crew.run('solo', 'Solo agent', prefabBody('Solo agent'));
  crew.run('mine', 'Plain agent', prefabBody('Plain agent'));
  crew.run('other', 'Docs pass', prefabBody('Docs pass'));
  db.prepare("INSERT INTO crew_prefabs (name, body) VALUES ('Docs pass', ?)").run(prefabBody('Docs pass'));
  if (savedPlain) db.prepare("INSERT INTO crew_prefabs (name, body) VALUES ('Plain agent', ?)").run(prefabBody('Plain agent'));
}

describe('the plain agent migration', () => {
  it('points every saved flow version and proposal that named Solo agent, in any case and padded, at Plain agent', () => {
    const db = open();
    populated(db, { savedPlain: false });
    migrate(db, THROUGH);
    const renamed = [
      ['rule', null],
      ['solo', 'Plain agent'],
      ['mine', 'plain agent'],
      ['huddle', 'Huddle'],
    ];
    expect(prefabsOf(db, 'intake_flow_versions')).toEqual([renamed, renamed]);
    expect(prefabsOf(db, 'intake_proposals')).toEqual([renamed]);
  });

  it('shows the crews started from Solo agent as Plain agent, their saved prefab read under its new name', () => {
    const db = open();
    populated(db, { savedPlain: false });
    migrate(db, THROUGH);
    const crews = all<{ id: string; prefab: string; body: string }>(db, 'SELECT id, prefab, body FROM crews ORDER BY id');
    expect(crews.map((crew) => [crew.id, crew.prefab, parsePrefab(crew.body).name])).toEqual([
      ['mine', 'Plain agent', 'Plain agent'],
      ['other', 'Docs pass', 'Docs pass'],
      ['solo', 'Plain agent', 'Plain agent'],
    ]);
  });

  it("moves the user's own Plain agent out of the built-in's way, with the flows and crews that named it", () => {
    const db = open();
    populated(db, { savedPlain: true });
    migrate(db, THROUGH);
    const saved = all<{ name: string; body: string }>(db, 'SELECT name, body FROM crew_prefabs ORDER BY name');
    expect(saved.map((row) => [row.name, parsePrefab(row.body).name])).toEqual([
      ['Docs pass', 'Docs pass'],
      ['Plain agent (saved)', 'Plain agent (saved)'],
    ]);
    const renamed = [
      ['rule', null],
      ['solo', 'Plain agent'],
      ['mine', 'Plain agent (saved)'],
      ['huddle', 'Huddle'],
    ];
    expect(prefabsOf(db, 'intake_flow_versions')).toEqual([renamed, renamed]);
    expect(prefabsOf(db, 'intake_proposals')).toEqual([renamed]);
    expect(all(db, 'SELECT id, prefab FROM crews ORDER BY id')).toEqual([
      { id: 'mine', prefab: 'Plain agent (saved)' },
      { id: 'other', prefab: 'Docs pass' },
      { id: 'solo', prefab: 'Plain agent' },
    ]);
  });

  it("takes the next free name for the user's own Plain agent when Plain agent (saved) is taken, and keeps that one's references", () => {
    const db = open();
    populated(db, { savedPlain: true });
    db.prepare("INSERT INTO crew_prefabs (name, body) VALUES ('plain agent (SAVED)', ?)").run(prefabBody('plain agent (SAVED)'));
    const crew = db.prepare("INSERT INTO crews (id, prefab, body, builder, prompt, round_limit) VALUES (?, ?, ?, 'agent', 'Go', 3)");
    crew.run('taken', 'plain agent (SAVED)', prefabBody('plain agent (SAVED)'));
    migrate(db, THROUGH);
    const saved = all<{ name: string; body: string }>(db, 'SELECT name, body FROM crew_prefabs ORDER BY name');
    expect(saved.map((row) => [row.name, parsePrefab(row.body).name])).toEqual([
      ['Docs pass', 'Docs pass'],
      ['Plain agent (saved 2)', 'Plain agent (saved 2)'],
      ['plain agent (SAVED)', 'plain agent (SAVED)'],
    ]);
    const renamed = [
      ['rule', null],
      ['solo', 'Plain agent'],
      ['mine', 'Plain agent (saved 2)'],
      ['huddle', 'Huddle'],
    ];
    expect(prefabsOf(db, 'intake_flow_versions')).toEqual([renamed, renamed]);
    expect(prefabsOf(db, 'intake_proposals')).toEqual([renamed]);
    expect(all(db, 'SELECT id, prefab FROM crews ORDER BY id')).toEqual([
      { id: 'mine', prefab: 'Plain agent (saved 2)' },
      { id: 'other', prefab: 'Docs pass' },
      { id: 'solo', prefab: 'Plain agent' },
      { id: 'taken', prefab: 'plain agent (SAVED)' },
    ]);
  });
});
