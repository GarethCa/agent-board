import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { accountEnv, createAccounts } from '../src/accounts.ts';
import { MIGRATIONS, migrate } from '../src/migrate.ts';
import { daemonPaths } from '../src/paths.ts';
import type { DaemonEvent } from '../src/protocol.ts';
import { accountsOf, connectTestClient, startTestDaemon, tempDataDir } from './helpers.ts';

/** A store on a fresh database, with the events it told clients. */
function store() {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const events: DaemonEvent[] = [];
  return { db, events, accounts: createAccounts(db, (event) => events.push(event)) };
}

const rows = (db: DatabaseSync, table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[];

const ADDED = MIGRATIONS.findIndex((migration) => migration.name === 'accounts');

/** Puts `db` as it was before there were accounts, with two zones and an ended agent of each CLI. */
function olderBoard(db: DatabaseSync) {
  expect(ADDED).toBeGreaterThan(0);
  migrate(db, MIGRATIONS.slice(0, ADDED));
  db.exec(`
    INSERT INTO zones (id, repo_root, folder, name, color, x, y, width, height, board_id) VALUES
      ('web', '/repos/web', '', 'web', '#4c6ef5', 0, 0, 300, 200, (SELECT id FROM boards)),
      ('ideas', NULL, '', 'ideas', '#12b886', 400, 0, 300, 200, (SELECT id FROM boards));
    INSERT INTO sessions (id, harness, hook_token_sha256, ended_at) VALUES
      ('s1', 'claude', 'a', '2026-12-01T10:00:00.000Z'), ('s2', 'codex', 'b', '2026-12-01T10:00:00.000Z');
    INSERT INTO agents (session_id, zone_id, repo_root, name, description, branch, worktree, state, codex_bypass_hook_trust, board_id) VALUES
      ('s1', 'web', '/repos/web', 'one', '', 'one', '/trees/one', 'done', 1, (SELECT id FROM boards)),
      ('s2', 'ideas', '/repos/web', 'two', '', 'two', '/trees/two', 'done', 1, (SELECT id FROM boards));
  `);
}

describe('the accounts migration', () => {
  it('opens an older board with every agent and zone on the first account, and changes nothing else in them, however often it starts', () => {
    const db = new DatabaseSync(':memory:');
    olderBoard(db);
    const before = { zones: rows(db, 'zones'), agents: rows(db, 'agents'), sessions: rows(db, 'sessions') };

    for (let start = 0; start < 2; start++) {
      migrate(db, MIGRATIONS.slice(0, ADDED + 1));
      expect(rows(db, 'zones')).toEqual(before.zones.map((zone) => ({ ...zone, claude_account: null, codex_account: null })));
      expect(rows(db, 'agents')).toEqual(before.agents.map((agent) => ({ ...agent, account: null })));
      expect(rows(db, 'sessions')).toEqual(before.sessions);
      expect(rows(db, 'accounts')).toHaveLength(2);
    }
  });

  it("shows an older board's agents and zones on their CLI's first account, and an agent on an added one there still once it is removed", async () => {
    const dataDir = tempDataDir();
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    onTestFinished(() => db.close());
    olderBoard(db);
    const client = await connectTestClient(await startTestDaemon({ dataDir }));
    const agentAccounts = async () => Object.fromEntries((await client.call('agent.list')).map((agent) => [agent.sessionId, agent.account]));

    expect(await agentAccounts()).toEqual({ s1: 'claude', s2: 'codex' });
    for (const zone of await client.call('zone.list')) expect(zone).toMatchObject({ claudeAccount: 'claude', codexAccount: 'codex' });

    const accounts = accountsOf(dataDir);
    const work = accounts.add({ harness: 'claude', name: 'Work', folder: '/accounts/work' });
    db.prepare("UPDATE agents SET account = ? WHERE session_id = 's1'").run(work.id);
    expect(await agentAccounts()).toEqual({ s1: work.id, s2: 'codex' });
    accounts.remove(work.id);
    expect(await agentAccounts()).toEqual({ s1: work.id, s2: 'codex' });
  });

  it('starts a board with one account for each CLI', () => {
    const { accounts } = store();
    expect(accounts.list()).toEqual([
      { id: 'claude', harness: 'claude', name: 'Claude', state: 'active' },
      { id: 'codex', harness: 'codex', name: 'Codex', state: 'active' },
    ]);
  });
});

describe('accountEnv', () => {
  it('gives nothing for a first account, so its agents start as they do in the terminal', () => {
    const { accounts } = store();
    expect(accountEnv(accounts.stored('claude')!)).toEqual({});
    expect(accountEnv(accounts.stored('codex')!)).toEqual({});
  });

  it("gives an added account's folder in its CLI's one variable, spelled each time as it was added", () => {
    const { accounts } = store();
    const claude = accounts.add({ harness: 'claude', name: 'Work', folder: '/Accounts/Me/accounts/../accounts/work/' });
    const codex = accounts.add({ harness: 'codex', name: 'Work', folder: '/accounts/codex work' });
    for (let start = 0; start < 2; start++) {
      expect(accountEnv(accounts.stored(claude.id)!)).toEqual({ CLAUDE_CONFIG_DIR: '/Accounts/Me/accounts/../accounts/work/' });
      expect(accountEnv(accounts.stored(codex.id)!)).toEqual({ CODEX_HOME: '/accounts/codex work' });
    }
  });

  it('still gives the folder of a removed account: agents that started on it stay on it', () => {
    const { accounts } = store();
    const { id } = accounts.add({ harness: 'claude', name: 'Work', folder: '/accounts/work' });
    accounts.remove(id);
    expect(accountEnv(accounts.stored(id)!)).toEqual({ CLAUDE_CONFIG_DIR: '/accounts/work' });
  });
});

describe('the accounts store', () => {
  it('tells clients of an account added or removed, and never its folder', () => {
    const { accounts, events } = store();
    const { id } = accounts.add({ harness: 'codex', name: 'Work', folder: '/accounts/work' });
    accounts.remove(id);
    accounts.remove(id);

    expect(events).toEqual([
      { type: 'accounts.updated', accounts: expect.arrayContaining([{ id, harness: 'codex', name: 'Work', state: 'active' }]) },
      { type: 'accounts.updated', accounts: expect.arrayContaining([{ id, harness: 'codex', name: 'Work', state: 'removed' }]) },
    ]);
    expect(JSON.stringify(events)).not.toContain('/accounts/work');
  });

  it('refuses a folder that is relative, or that another account of the CLI has', () => {
    const { accounts } = store();
    accounts.add({ harness: 'claude', name: 'Work', folder: '/accounts/work' });
    expect(() => accounts.add({ harness: 'claude', name: 'Again', folder: '/accounts/work' })).toThrow(/already an account/);
    expect(() => accounts.add({ harness: 'claude', name: 'Here', folder: 'work' })).toThrow(/absolute/);
    expect(accounts.list()).toHaveLength(3);
  });

  it('never removes a first account', () => {
    const { accounts } = store();
    expect(() => accounts.remove('claude')).toThrow(/first/);
    expect(() => accounts.remove('nope')).toThrow(/no account nope/);
  });
});

describe('account.list', () => {
  it('names every account, a removed one too, and never says where one keeps its config', async () => {
    const dataDir = tempDataDir();
    const client = await connectTestClient(await startTestDaemon({ dataDir }));
    const accounts = accountsOf(dataDir);
    const work = accounts.add({ harness: 'claude', name: 'Work', folder: '/accounts/kept-private' });
    const old = accounts.add({ harness: 'codex', name: 'Old', folder: '/accounts/kept-private-too' });
    accounts.remove(old.id);

    const reply = await client.call('account.list');
    expect(reply).toEqual([
      { id: 'claude', harness: 'claude', name: 'Claude', state: 'active' },
      { id: 'codex', harness: 'codex', name: 'Codex', state: 'active' },
      { id: work.id, harness: 'claude', name: 'Work', state: 'active' },
      { id: old.id, harness: 'codex', name: 'Old', state: 'removed' },
    ]);
    expect(JSON.stringify(reply)).not.toMatch(/kept-private|folder/);
  });
});
