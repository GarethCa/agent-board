import { expect, it } from 'vitest';
import { databaseBefore } from './migration-db.ts';

it('clears the crew records of agents that are gone, and keeps every other record as it was', () => {
  const { db, through } = databaseBefore('gone_crew_records');
  const agent = (id: string, endedAt: string | null = null) => {
    db.prepare("INSERT INTO sessions (id, harness, hook_token_sha256, cwd, ended_at) VALUES (?, 'claude', ?, '/a', ?)").run(id, `hash-${id}`, endedAt);
    db.prepare(
      `INSERT INTO agents (session_id, repo_root, codex_bypass_hook_trust, name, description, branch, worktree, state, board_id)
       VALUES (?, '/code/app', 1, ?, '', ?, '/a', 'idle', (SELECT id FROM boards ORDER BY position LIMIT 1))`,
    ).run(id, id, id);
  };
  const record = db.prepare("INSERT INTO agent_records (session_id, kind, key, data, recorded_at, deleted_at) VALUES (?, ?, ?, '{}', '2026-12-01T00:00:00.000Z', ?)");
  agent('lead');
  agent('other lead');
  agent('running');
  // As a delete that Undo can still bring back leaves it: ended, its row as it was.
  agent('restorable', '2026-12-02T00:00:00.000Z');
  for (const key of ['running', 'restorable', 'gone']) record.run('lead', 'crew', key, null);
  record.run('lead', 'crew', 'gone and hidden', '2026-12-03T00:00:00.000Z');
  record.run('other lead', 'crew', 'gone', null);
  // Other kinds are never keyed by an agent, whatever their key says.
  for (const kind of ['pr', 'doc', 'pin', 'page', 'review']) record.run('lead', kind, 'gone', null);
  const rows = () => db.prepare('SELECT * FROM agent_records ORDER BY rowid').all() as { kind: string; key: string }[];
  const before = rows();

  through();

  expect(rows()).toEqual(before.filter(({ kind, key }) => kind !== 'crew' || key === 'running' || key === 'restorable'));
  expect(rows()).toHaveLength(7);
});
