import { chmodSync, existsSync, lstatSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { createChatIndex } from '../src/chat-index.ts';
import { paneIds } from '../src/pane-layout.ts';
import { closeCopyToOthers, tightenDataDir } from '../src/private-files.ts';
import { backUp } from '../src/schema-rollback.ts';
import { connectTestClient, openToOthers, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 80, rows: 24 };
const modeOf = (path: string) => lstatSync(path).mode & 0o777;
const fail = (line: string) => expect.unreachable(line);

/** Sets the umask for this test: an open one shows each mode the daemon leaves to it. */
function withUmask(mask: number): void {
  const before = process.umask(mask);
  onTestFinished(() => void process.umask(before));
}

function writeWithMode(path: string, mode: number): void {
  writeFileSync(path, 'x');
  chmodSync(path, mode);
}

describe.skipIf(process.platform === 'win32')("the data dir's files", () => {
  it('are closed to group and others in a fresh data dir, even under an open umask', async () => {
    withUmask(0o000);
    const dataDir = join(tempDataDir(), 'data');
    const daemon = await startTestDaemon({
      dataDir,
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 }),
    });
    const client = await connectTestClient(daemon);
    const group = await client.call('zone.addUnbound', { name: 'Banking', x: 40, y: 80 });
    await client.call('agent.spawn', { zoneId: group.id, prompt: 'Plan it', ...SIZE });

    for (const name of ['agent-board.db', 'agent-board.db-wal', 'agent-board.db-shm', 'search.db', 'search.db-wal', 'search.db-shm', 'groups']) {
      expect(existsSync(join(dataDir, name)), name).toBe(true);
    }
    // What the agent itself writes in its folder is its own.
    expect(openToOthers(dataDir).filter((line) => !line.startsWith(`groups/${group.id}/`))).toEqual([]);
  });

  it('are closed as the daemon starts, where an older build left them open', async () => {
    const dataDir = tempDataDir();
    await (await startTestDaemon({ dataDir })).stop();
    mkdirSync(join(dataDir, 'reviews'), { recursive: true });
    writeWithMode(join(dataDir, 'daemon.log'), 0o644);
    writeWithMode(join(dataDir, 'dock.json'), 0o644);
    for (const name of ['agent-board.db', 'search.db']) chmodSync(join(dataDir, name), 0o644);
    chmodSync(join(dataDir, 'reviews'), 0o755);

    await startTestDaemon({ dataDir });

    expect(openToOthers(dataDir)).toEqual([]);
  });

  it("leave the umask of what the daemon starts, and so the files it writes in the user's repos, as the user's", async () => {
    withUmask(0o022);
    const repo = tempRepo();
    const client = await connectTestClient(
      await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir() }) }),
    );
    const zone = await client.call('zone.add', { path: repo, x: 0, y: 0 });
    const shell = await client.call('shell.create', { zoneId: zone.id });
    await client.call('session.write', { sessionId: paneIds(shell.layout)[0]!, data: 'mkdir made && echo hi > made/file\r' });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Fix it', ...SIZE });

    await vi.waitFor(() => expect(existsSync(join(repo, 'made', 'file'))).toBe(true), { timeout: 10_000 });
    expect(modeOf(agent.worktree)).toBe(0o755);
    expect(modeOf(join(agent.worktree, 'apps', 'web', 'index.ts'))).toBe(0o644);
    expect(modeOf(join(repo, 'made'))).toBe(0o755);
    expect(modeOf(join(repo, 'made', 'file'))).toBe(0o644);
    expect(process.umask()).toBe(0o022);
  });
});

describe.skipIf(process.platform === 'win32')('tightening a data dir', () => {
  it("closes agent-board's own files and folders, and goes into none of them", () => {
    const dir = tempDataDir();
    const files = ['agent-board.db', 'agent-board.db-wal', 'agent-board.db.v12.bak', 'agent-board.db.v13.newer.2', 'search.db-shm', 'daemon.log', 'appearance.json', 'design.json', 'technical.json', 'told-channels.json', 'expanded-tiles.log.1', 'removed-memories-2026-11-02.md'];
    for (const name of files) writeWithMode(join(dir, name), 0o644);
    for (const name of ['reviews', 'groups']) {
      mkdirSync(join(dir, name));
      chmodSync(join(dir, name), 0o755);
      writeWithMode(join(dir, name, 'inside'), 0o644);
    }

    tightenDataDir(dir, fail);

    for (const name of files) expect(modeOf(join(dir, name)), name).toBe(0o600);
    for (const name of ['reviews', 'groups']) {
      expect(modeOf(join(dir, name)), name).toBe(0o700);
      expect(modeOf(join(dir, name, 'inside')), name).toBe(0o644);
    }
  });

  it('leaves a symlink, what it points at, and any name that is not its own', () => {
    const dir = tempDataDir();
    const theirs = tempDataDir();
    chmodSync(theirs, 0o755);
    writeWithMode(join(theirs, 'log'), 0o644);
    symlinkSync(theirs, join(dir, 'reviews'));
    symlinkSync(join(theirs, 'log'), join(dir, 'daemon.log'));
    writeWithMode(join(dir, 'Preferences'), 0o644);
    writeWithMode(join(dir, 'agent-board.db.mine'), 0o644);

    tightenDataDir(dir, fail);

    expect(statSync(theirs).mode & 0o777).toBe(0o755);
    for (const path of [join(theirs, 'log'), join(dir, 'Preferences'), join(dir, 'agent-board.db.mine')]) expect(modeOf(path), path).toBe(0o644);
  });

  it('is logged, not thrown, when the data dir can’t be read', () => {
    const logged: string[] = [];
    tightenDataDir(join(tempDataDir(), 'gone'), (line) => logged.push(line));
    expect(logged).toEqual([expect.stringMatching(/^could not look for files to make private in .*ENOENT/)]);
  });
});

describe.skipIf(process.platform === 'win32')('a copy the daemon made', () => {
  it('is closed all through, keeping what its owner may do, and not through its symlinks', () => {
    const dir = tempDataDir();
    const theirs = join(tempDataDir(), 'theirs');
    writeWithMode(theirs, 0o644);
    mkdirSync(join(dir, 'in'));
    writeWithMode(join(dir, 'in', 'run.sh'), 0o755);
    symlinkSync(theirs, join(dir, 'in', 'link'));

    closeCopyToOthers(dir);

    expect(openToOthers(dir)).toEqual([]);
    expect(modeOf(join(dir, 'in', 'run.sh'))).toBe(0o700);
    expect(modeOf(theirs)).toBe(0o644);
  });
});

describe.skipIf(process.platform === 'win32')('a backup of the database', () => {
  it('is private while it is written, not only once it is made', () => {
    withUmask(0o022);
    const path = join(tempDataDir(), 'agent-board.db');
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.exec("CREATE TABLE zones (id TEXT); INSERT INTO zones VALUES ('kept')");
    const partial = `${path}.v1.bak.partial`;
    const modes = new Set<number>();
    // SQLite asks this about each statement it runs to fill the copy.
    db.setAuthorizer(() => {
      if (existsSync(partial)) modes.add(modeOf(partial));
      return constants.SQLITE_OK;
    });

    const backup = backUp(db, 1);
    db.setAuthorizer(null);

    expect([...modes]).toEqual([0o600]);
    expect(modeOf(backup!)).toBe(0o600);
  });
});

describe.skipIf(process.platform === 'win32')('the conversation search index', () => {
  it('is private from the start, and when it is made again', () => {
    withUmask(0o000);
    const path = join(tempDataDir(), 'search.db');
    writeFileSync(path, 'not a database, and long enough to be read as a broken one'.repeat(20));
    const index = createChatIndex({ path, log: () => {} });
    onTestFinished(() => index.close());
    for (const suffix of ['', '-wal', '-shm']) expect(modeOf(`${path}${suffix}`), suffix).toBe(0o600);
  });
});
