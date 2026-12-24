import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { createFakeGitHub, FAKE_GITHUB_STATE, type FakeGitHubPullRequest } from '@agent-board/tracker/testing';
import { daemonPaths } from '../src/paths.ts';
import type { Agent, AgentUpdatedEvent, DaemonEvent, WorktreeUsage } from '../src/protocol.ts';
import { connectTestClient, git, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };
/** Has the fake harness print its board token. */
const PINS = 'Print your board identity';

/** An executable that runs `real`, but once `holds` (a shell test on its arguments) is true, only when told to go on; with `after`, once `real` is done. */
function heldBack(real: string, name: string, holds: string, after = false) {
  const dir = tempDataDir();
  const [asked, go] = [join(dir, 'asked'), join(dir, 'go')];
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\ndir='${dir}'\nif ${holds}; then\n${after ? `  '${real}' "$@" || exit\n` : ''}  touch '${asked}'\n  while [ ! -e '${go}' ]; do sleep 0.05; done\n${after ? '  exit 0\n' : ''}fi\nexec '${real}' "$@"\n`);
  chmodSync(path, 0o755);
  const goOn = () => writeFileSync(go, '');
  // Whatever fails, nothing is left waiting.
  onTestFinished(goOn);
  return { dir, path, goOn, asked: () => expect.poll(() => existsSync(asked), { timeout: 30_000 }).toBe(true) };
}

/** `git` on PATH, held back as it starts `git worktree <doing>`, or with `after` once it has done that. */
function gitHeldAt(doing: 'move' | 'remove', after = false) {
  const real = process.env.PATH!.split(delimiter).map((dir) => join(dir, 'git')).find(existsSync)!;
  const held = heldBack(real, 'git', `case " $* " in *' worktree ${doing} '*) true;; *) false;; esac`, after);
  vi.stubEnv('PATH', `${held.dir}${delimiter}${process.env.PATH}`);
  onTestFinished(() => void vi.unstubAllEnvs());
  return held;
}

/** `gh`, held back the second time it is asked for a merge's commits: the look right before the removal. */
const ghHeldAtRecheck = (gh: string) =>
  heldBack(gh, 'gh', `case "$*" in *headRefOid,commits*) echo >> "$dir/looks"; [ "$(wc -l < "$dir/looks")" -ge 2 ];; *) false;; esac`);

/** A daemon that looks for merged worktrees all the time, and an agent with a commit on its branch in a GitHub repo. */
async function agentAtWork({ cleanUpWorktrees = true, showsDoc = false, holdsRecheck = false, pins = false } = {}) {
  const github = createFakeGitHub();
  onTestFinished(github.dispose);
  const dataDir = tempDataDir();
  const worktreesDir = realpathSync(tempDataDir());
  const held = holdsRecheck ? ghHeldAtRecheck(github.gh) : undefined;
  const logged: string[] = [];
  const daemon = await startTestDaemon({
    dataDir,
    worktreesDir,
    agentEnv: fakeHarnessEnv({ scenario: pins ? 'orchestrate' : showsDoc ? 'ask-plan' : 'waiting', home: tempDataDir(), idleNotifyMs: 200 }),
    gh: held?.path ?? github.gh,
    pullRequestPollMs: 100,
    worktreeCleanupMs: 100,
    log: (message) => void logged.push(message),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  await client.call('settings.set', { cleanUpWorktrees });
  const repo = tempRepo();
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  const zone = await client.call('zone.add', { path: repo, x: 0, y: 0 });
  const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: pins ? PINS : showsDoc ? 'Doc: docs/release-plan.md' : 'Fix the login redirect', ...SIZE });
  const { sessionId, worktree } = agent;
  const updated = (match: (agent: Agent) => boolean) =>
    recorder.waitFor(
      (event: DaemonEvent): event is AgentUpdatedEvent => event.type === 'agent.updated' && event.agent.sessionId === sessionId && match(event.agent),
    );
  if (showsDoc) await updated((each) => each.docs.length === 1);
  writeFileSync(join(worktree, 'login.ts'), 'export {};\n');
  git(worktree, 'add', 'login.ts', ...(showsDoc ? ['docs/release-plan.md'] : []));
  git(worktree, 'commit', '-q', '-m', 'Fix the login redirect');
  const head = git(worktree, 'rev-parse', 'HEAD').trim();
  /** Its pull request as gh gives it, merged as a squash unless told: the repo itself never has the branch's commit. */
  const pullRequest = async (state: FakeGitHubPullRequest['state'] = 'MERGED') => {
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [
      { repo: 'acme/app', number: 41, title: 'Fix the login redirect', headRefName: agent.branch, state, isDraft: false, statusCheckRollup: [], headRefOid: head, commits: [head] },
    ] });
    await updated((each) => each.pullRequests[0]?.state === (state === 'MERGED' ? 'merged' : 'open'));
  };
  const get = async () => (await client.call('agent.list')).find((each) => each.sessionId === sessionId)!;
  /** What Settings shows once everything is measured. */
  const usage = async (): Promise<WorktreeUsage> => {
    for (;;) {
      const now = await client.call('worktree.usage');
      if (!now.measuring) return now;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  /** Long enough for several looks, each of which would have removed it. */
  const severalLooks = () => new Promise((resolve) => setTimeout(resolve, 3000));
  /** Has git ignore `pattern` in the repo and its worktrees. */
  const ignore = (pattern: string) => {
    git(repo, 'config', 'core.excludesFile', join(dataDir, 'excludes'));
    writeFileSync(join(dataDir, 'excludes'), `${pattern}\n`);
  };
  /** The daemon as it starts again after it was killed now, on what its database holds. It cleans up nothing itself. */
  const startedAgain = async () => {
    const again = tempDataDir();
    const [from, to] = [daemonPaths(dataDir).database, daemonPaths(again).database];
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(from + suffix)) copyFileSync(from + suffix, to + suffix);
    return connectTestClient(await startTestDaemon({ dataDir: again, worktreesDir, gh: github.gh, worktreeCleanupMs: 0 }));
  };
  /** Records `path` as a document of an agent started with `pins`, as the agent does itself. */
  const pin = async (by: string, path: string) => {
    await client.call('session.attach', { sessionId: by });
    await recorder.waitForText(by, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(by))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    await connection.call('board.record', { token, kind: 'doc', path });
  };
  return { client, github, pin, held, logged, dataDir, repo, zone, agent, sessionId, worktree, updated, pullRequest, get, usage, severalLooks, ignore, startedAgain };
}

describe('the worktree of an agent whose pull request merged', () => {
  it('goes once its session has ended, squash-merged or not; its tile, branch, pull request and handover stay', async () => {
    const { client, dataDir, repo, agent, sessionId, worktree, updated, pullRequest, get, usage, ignore } = await agentAtWork();
    mkdirSync(join(worktree, '.agent-board'), { recursive: true });
    writeFileSync(join(worktree, '.agent-board', 'handover.md'), '# Handover\n');
    ignore('.agent-board/');
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await updated((each) => each.cleanedUp !== undefined);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain(worktree);
    expect(git(repo, 'branch', '--list', agent.branch)).toContain(agent.branch);
    const left = await get();
    expect(left.pullRequests).toMatchObject([{ number: 41, state: 'merged' }]);
    expect((await client.call('agent.readDoc', { sessionId, path: left.guessedDoc! })).text).toBe('# Handover\n');
    await expect(client.call('agent.resume', { sessionId })).rejects.toThrow('its worktree was cleaned up once its pull request merged');
    const { worktrees, kept, cleaned } = await usage();
    expect({ worktrees, kept }).toEqual({ worktrees: 0, kept: [] });
    expect(cleaned).toEqual([{ sessionId, name: left.name, at: left.cleanedUp!.at, keptIn: join(dataDir, 'cleaned-worktrees', sessionId) }]);
    await client.call('agent.delete', { sessionId });
    expect(existsSync(join(dataDir, 'cleaned-worktrees', sessionId))).toBe(false);
    expect(git(repo, 'branch', '--list', agent.branch)).toContain(agent.branch);
  });

  it('leaves the documents its agent showed readable', async () => {
    const { client, sessionId, worktree, updated, pullRequest, get } = await agentAtWork({ showsDoc: true });
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await updated((each) => each.cleanedUp !== undefined);
    expect(existsSync(worktree)).toBe(false);
    const [shown] = (await get()).docs;
    expect((await client.call('doc.read', { documentId: shown!.id })).text).toContain('# Release 1.4 plan');
  });

  it('stays while its agent is open, and says so', async () => {
    const { sessionId, worktree, pullRequest, usage, severalLooks } = await agentAtWork();
    await pullRequest();
    await severalLooks();
    expect(existsSync(worktree)).toBe(true);
    const { worktrees, measured, bytes, kept } = await usage();
    expect({ worktrees, measured }).toEqual({ worktrees: 1, measured: 1 });
    expect(bytes).toBeGreaterThan(0);
    expect(kept).toMatchObject([{ sessionId, worktree, bytes }]);
    expect(kept[0]!.why).toMatch(/its agent is still open|it is running a turn|it is waiting on the user/);
  });

  it('stays with an uncommitted file, which Settings names as the reason', async () => {
    const { client, sessionId, worktree, pullRequest, usage, severalLooks } = await agentAtWork();
    writeFileSync(join(worktree, 'login.ts'), 'not committed\n');
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await severalLooks();
    expect(existsSync(join(worktree, 'login.ts'))).toBe(true);
    expect((await usage()).kept).toMatchObject([{ sessionId, why: 'it has 1 uncommitted file' }]);
  });

  it('stays while the pull request is open, and is not listed as left over', async () => {
    const { client, sessionId, worktree, pullRequest, usage, severalLooks } = await agentAtWork();
    await pullRequest('OPEN');
    await client.call('agent.stop', { sessionId });
    await severalLooks();
    expect(existsSync(worktree)).toBe(true);
    expect((await usage()).kept).toEqual([]);
  });

  it('stays while a terminal is open in it', async () => {
    const { client, sessionId, worktree, pullRequest, usage, severalLooks } = await agentAtWork();
    await client.call('session.createShell', { cwd: worktree, ...SIZE });
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await severalLooks();
    expect(existsSync(worktree)).toBe(true);
    expect((await usage()).kept).toMatchObject([{ why: 'a terminal or another program is using it' }]);
  });

  it('stays when git will not remove it, and says what git said', async () => {
    const { client, logged, repo, sessionId, worktree, pullRequest, usage, severalLooks } = await agentAtWork();
    git(repo, 'worktree', 'lock', worktree);
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    const failures = () => logged.filter((message) => message.startsWith('could not clean up the worktree'));
    await expect.poll(failures, { timeout: 15_000 }).toHaveLength(1);
    await severalLooks();
    // Not tried again and again: each try ends the shell in its pane.
    expect(failures()).toHaveLength(1);
    expect(existsSync(join(worktree, 'login.ts'))).toBe(true);
    expect((await usage()).kept[0]!.why).toMatch(/^it could not be removed: .*locked/s);
  });

  it('stays while cleaning up is off, and goes when it is turned on', async () => {
    const { client, sessionId, worktree, updated, pullRequest, usage, severalLooks } = await agentAtWork({ cleanUpWorktrees: false });
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await severalLooks();
    expect(existsSync(worktree)).toBe(true);
    expect((await usage()).kept).toMatchObject([{ why: 'cleaning up is turned off' }]);
    await client.call('settings.set', { cleanUpWorktrees: true });
    await updated((each) => each.cleanedUp !== undefined);
    expect(existsSync(worktree)).toBe(false);
  });

  describe('when something changes while GitHub is asked again, right before the removal', () => {
    const change = {
      'a new file': { make: ({ worktree }) => writeFileSync(join(worktree, 'new.ts'), ''), why: 'it has 1 uncommitted file' },
      'a new commit': {
        make: ({ worktree }) => git(worktree, 'commit', '-q', '--allow-empty', '-m', 'One more'),
        why: 'its branch has commits the merged pull request does not',
      },
      'cleaning up turned off': { make: ({ client }) => client.call('settings.set', { cleanUpWorktrees: false }), why: 'cleaning up is turned off' },
    } satisfies Record<string, { make: (work: Awaited<ReturnType<typeof agentAtWork>>) => unknown; why: string }>;

    it.each(Object.entries(change))('%s keeps it', async (_name, { make, why }) => {
      const work = await agentAtWork({ holdsRecheck: true });
      await work.pullRequest();
      await work.client.call('agent.stop', { sessionId: work.sessionId });
      await work.held!.asked();
      await make(work);
      work.held!.goOn();
      await work.severalLooks();
      expect(existsSync(join(work.worktree, 'login.ts'))).toBe(true);
      expect((await work.get()).cleanedUp).toBeUndefined();
      expect((await work.usage()).kept).toMatchObject([{ why }]);
    });

    it('its agent is not started in it', async () => {
      const { client, held, sessionId, updated, pullRequest } = await agentAtWork({ holdsRecheck: true });
      await pullRequest();
      await client.call('agent.stop', { sessionId });
      await held!.asked();
      await expect(client.call('agent.resume', { sessionId })).rejects.toThrow('its worktree is being cleaned up');
      held!.goOn();
      await updated((each) => each.cleanedUp !== undefined);
    });
  });

  it('stays while its agent is paused, to carry on once woken', async () => {
    const { client, sessionId, worktree, pullRequest, updated, usage, severalLooks } = await agentAtWork();
    await updated((each) => each.state === 'idle' || each.state === 'waiting');
    await client.call('agent.pause', { sessionId });
    await pullRequest();
    await severalLooks();
    expect(existsSync(worktree)).toBe(true);
    expect((await usage()).kept).toMatchObject([{ why: 'it is paused, to carry on once woken' }]);
  });

  it('stays while another agent works in it', async () => {
    const { client, sessionId, worktree, pullRequest, usage, severalLooks } = await agentAtWork();
    const zone = await client.call('zone.add', { path: worktree, x: 2000, y: 0 });
    const other = await client.call('agent.spawn', { zoneId: zone.id, checkout: 'main', name: 'Helper', ...SIZE });
    expect(realpathSync(other.worktree)).toBe(realpathSync(worktree));
    await pullRequest();
    await client.call('agent.stop', { sessionId: other.sessionId });
    await client.call('agent.stop', { sessionId });
    await severalLooks();
    expect(existsSync(worktree)).toBe(true);
    expect((await usage()).kept).toMatchObject([{ why: 'Helper works in it too' }]);
  });

  it('stays when a document its agent showed could not be copied', async () => {
    const { client, dataDir, logged, sessionId, worktree, pullRequest, usage } = await agentAtWork({ showsDoc: true });
    writeFileSync(join(dataDir, 'documents'), 'a file where the copies go');
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await expect.poll(() => logged.filter((message) => message.startsWith('could not clean up the worktree')), { timeout: 15_000 }).toHaveLength(1);
    expect(existsSync(join(worktree, 'docs', 'release-plan.md'))).toBe(true);
    expect((await usage()).kept[0]!.why).toMatch(/^it could not be removed: could not keep the file of document/);
  });

  it('is cleaned up, not half there, when some of it cannot be deleted; Settings lists the rest until its tile goes', async () => {
    const { client, sessionId, worktree, updated, pullRequest, usage, ignore } = await agentAtWork();
    ignore('node_modules/');
    const locked = join(worktree, 'node_modules', 'pkg');
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, 'index.js'), '');
    chmodSync(locked, 0o555);
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await updated((each) => each.cleanedUp !== undefined);
    expect(existsSync(worktree)).toBe(false);
    await expect(client.call('agent.resume', { sessionId })).rejects.toThrow('its worktree was cleaned up once its pull request merged');
    const { kept, cleaned } = await usage();
    expect(cleaned).toMatchObject([{ sessionId, keptIn: null }]);
    expect(kept).toMatchObject([{ sessionId, why: expect.stringMatching(/^the rest of it could not be deleted: .*failed to delete/s) }]);
    const left = kept[0]!.worktree;
    onTestFinished(() => {
      if (existsSync(left)) chmodSync(join(left, 'node_modules', 'pkg'), 0o755);
    });
    // Forced or not, and it says what to do about it.
    for (const force of [false, true]) {
      await expect(client.call('agent.delete', { sessionId, force })).rejects.toThrow(
        `${join(left, 'node_modules', 'pkg')} can't be deleted: its permissions don't allow it. Make it writable, then try again`,
      );
    }
    expect(existsSync(join(left, 'node_modules', 'pkg', 'index.js'))).toBe(true);
    chmodSync(join(left, 'node_modules', 'pkg'), 0o755);
    await client.call('agent.delete', { sessionId });
    expect(existsSync(left)).toBe(false);
  });

  it('is known to be cleaned up, handover and all, by a daemon killed as its files were being deleted', async () => {
    const { client, repo, sessionId, worktree, updated, pullRequest, ignore, startedAgain } = await agentAtWork();
    mkdirSync(join(worktree, '.agent-board'), { recursive: true });
    writeFileSync(join(worktree, '.agent-board', 'handover.md'), '# Handover\n');
    ignore('.agent-board/');
    const held = gitHeldAt('remove');
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await held.asked();
    const next = await startedAgain();
    const agent = (await next.call('agent.list')).find((each) => each.sessionId === sessionId)!;
    expect(agent.cleanedUp).toBeDefined();
    expect((await next.call('agent.readDoc', { sessionId, path: agent.guessedDoc! })).text).toBe('# Handover\n');
    await expect(next.call('agent.resume', { sessionId })).rejects.toThrow(/its worktree (was|is being) cleaned up/);
    // It finishes what the other had begun.
    await expect.poll(() => git(repo, 'worktree', 'list').trim().split('\n'), { timeout: 15_000 }).toHaveLength(1);
    expect(existsSync(join(worktree, '..', '.removing', sessionId))).toBe(false);
    held.goOn();
    await updated((each) => each.cleanedUp !== undefined);
  });

  it('is not taken for cleaned up by a daemon killed before it was moved', async () => {
    const { client, sessionId, worktree, updated, pullRequest, startedAgain } = await agentAtWork();
    const held = gitHeldAt('move');
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await held.asked();
    const next = await startedAgain();
    expect((await next.call('agent.list')).find((each) => each.sessionId === sessionId)!.cleanedUp).toBeUndefined();
    expect(existsSync(join(worktree, 'login.ts'))).toBe(true);
    held.goOn();
    await updated((each) => each.cleanedUp !== undefined);
  });

  it('is put back by a daemon started after one killed once it had moved, before it was checked there', async () => {
    const { client, sessionId, worktree, pullRequest, startedAgain, repo } = await agentAtWork();
    const held = gitHeldAt('move', true);
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await held.asked();
    expect(existsSync(worktree)).toBe(false);
    // Only the first daemon's git is held: the next one runs git itself.
    vi.unstubAllEnvs();
    const next = await startedAgain();
    await expect.poll(() => existsSync(join(worktree, 'login.ts')), { timeout: 15_000 }).toBe(true);
    await expect.poll(async () => (await next.call('agent.list')).find((each) => each.sessionId === sessionId)!.cleanedUp, { timeout: 15_000 }).toBeUndefined();
    expect(git(repo, 'worktree', 'list')).toContain(worktree);
  });

  it('is still known, whole, to a daemon started after one killed as it had moved, when something is at its old path', async () => {
    const { client, sessionId, worktree, pullRequest, startedAgain } = await agentAtWork();
    const held = gitHeldAt('move', true);
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await held.asked();
    mkdirSync(worktree);
    writeFileSync(join(worktree, 'log.txt'), 'a tool wrote here\n');
    vi.unstubAllEnvs();
    const next = await startedAgain();
    const left = join(worktree, '..', '.removing', sessionId);
    // Waits for the look at start to end; the disk use, once measured, is kept a while.
    await expect(next.call('agent.delete', { sessionId })).rejects.toThrow('is there already');
    await expect
      .poll(async () => (await next.call('worktree.usage')).kept, { timeout: 15_000 })
      .toMatchObject([{ sessionId, worktree: left, why: expect.stringMatching(/^it could not be put back: .*is there already/) }]);
    await expect(next.call('agent.resume', { sessionId })).rejects.toThrow('its worktree was cleaned up');
    expect(existsSync(join(left, 'login.ts'))).toBe(true);
  });

  it('is deleted with its tile only when forced, when what was written to it as it moved could not go back', async () => {
    const { client, repo, sessionId, worktree, pullRequest, usage, ignore, updated } = await agentAtWork();
    ignore('out/');
    const held = gitHeldAt('move', true);
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await held.asked();
    const left = join(worktree, '..', '.removing', sessionId);
    mkdirSync(join(left, 'out'));
    writeFileSync(join(left, 'out', 'film.mp4'), 'the only take');
    mkdirSync(worktree);
    held.goOn();
    await updated((each) => each.cleanedUp !== undefined);
    await expect.poll(async () => (await usage()).kept[0]?.why, { timeout: 15_000 }).toMatch(/^it could not be put back: it has files git ignores .*film\.mp4/);
    await expect(client.call('agent.delete', { sessionId })).rejects.toThrow('out/film.mp4');
    expect(existsSync(join(left, 'out', 'film.mp4'))).toBe(true);
    await client.call('agent.delete', { sessionId, force: true });
    expect(existsSync(left)).toBe(false);
    expect(git(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  });

  it('keeps a review written once its handover files were copied, as it moved', async () => {
    const { client, dataDir, sessionId, worktree, pullRequest, ignore, updated } = await agentAtWork();
    ignore('.agent-board/');
    mkdirSync(join(worktree, '.agent-board'), { recursive: true });
    writeFileSync(join(worktree, '.agent-board', 'handover.md'), '# Handover\n');
    const held = gitHeldAt('move', true);
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await held.asked();
    writeFileSync(join(worktree, '..', '.removing', sessionId, '.agent-board', 'review.md'), '# Review\n');
    held.goOn();
    await updated((each) => each.cleanedUp !== undefined);
    const kept = join(dataDir, 'cleaned-worktrees', sessionId, '.agent-board');
    await expect.poll(() => existsSync(join(worktree, '..', '.removing', sessionId)), { timeout: 15_000 }).toBe(false);
    expect([existsSync(join(kept, 'handover.md')), existsSync(join(kept, 'review.md'))]).toEqual([true, true]);
  });

  describe('goes back where it was when, as it is moved,', () => {
    it('a program starts in it', async () => {
      const { client, logged, sessionId, worktree, pullRequest, get } = await agentAtWork();
      const held = gitHeldAt('move', true);
      await pullRequest();
      await client.call('agent.stop', { sessionId });
      await held.asked();
      const program = spawn('sleep', ['60'], { cwd: join(worktree, '..', '.removing', sessionId), stdio: 'ignore' });
      onTestFinished(() => void program.kill());
      held.goOn();
      await expect.poll(() => logged, { timeout: 15_000 }).toContain(`kept the worktree of ${sessionId}: a terminal or another program is using it`);
      expect(existsSync(join(worktree, 'login.ts'))).toBe(true);
      expect((await get()).cleanedUp).toBeUndefined();
    });

    it('a commit is made there that only its own history names', async () => {
      const { client, logged, sessionId, worktree, agent, pullRequest, get } = await agentAtWork();
      const held = gitHeldAt('move', true);
      await pullRequest();
      await client.call('agent.stop', { sessionId });
      await held.asked();
      const moved = join(worktree, '..', '.removing', sessionId);
      git(moved, 'checkout', '-q', '--detach');
      git(moved, 'commit', '-q', '--allow-empty', '-m', 'Only here');
      const lost = git(moved, 'rev-parse', 'HEAD').trim();
      git(moved, 'checkout', '-q', agent.branch);
      held.goOn();
      await expect.poll(() => logged, { timeout: 15_000 }).toContain(`kept the worktree of ${sessionId}: it has a commit that is on no branch: ${lost.slice(0, 10)}`);
      expect(git(worktree, 'log', '-g', '--format=%H', 'HEAD')).toContain(lost);
      expect((await get()).cleanedUp).toBeUndefined();
    });
  });

  it('goes back where it was when a file is written to it once it has moved', async () => {
    const { client, logged, sessionId, worktree, pullRequest, get, usage } = await agentAtWork();
    const held = gitHeldAt('remove');
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await held.asked();
    writeFileSync(join(worktree, '..', '.removing', sessionId, 'late.ts'), 'late\n');
    held.goOn();
    await expect.poll(() => logged.filter((message) => message.startsWith('could not clean up the worktree')), { timeout: 15_000 }).toHaveLength(1);
    expect(existsSync(join(worktree, 'late.ts'))).toBe(true);
    expect((await get()).cleanedUp).toBeUndefined();
    // Its pull request is read again now that it has its worktree back.
    await expect.poll(async () => (await get()).pullRequests, { timeout: 15_000 }).toHaveLength(1);
    expect((await usage()).kept[0]!.why).toMatch(/^it could not be removed: .*untracked/s);
  });

  it('is not taken for cleaned up by a daemon started after one killed as it had put it back', async () => {
    const { client, sessionId, worktree, pullRequest, startedAgain } = await agentAtWork();
    const removal = gitHeldAt('remove');
    await pullRequest();
    await client.call('agent.stop', { sessionId });
    await removal.asked();
    writeFileSync(join(worktree, '..', '.removing', sessionId, 'late.ts'), 'late\n');
    const back = gitHeldAt('move', true);
    removal.goOn();
    await back.asked();
    expect(existsSync(join(worktree, 'late.ts'))).toBe(true);
    // Only the first daemon's git is held: the next one runs git itself.
    vi.unstubAllEnvs();
    const next = await startedAgain();
    expect((await next.call('agent.list')).find((each) => each.sessionId === sessionId)!.cleanedUp).toBeUndefined();
    await expect(next.call('agent.delete', { sessionId })).rejects.toThrow('uncommitted');
    expect(existsSync(join(worktree, 'late.ts'))).toBe(true);
    back.goOn();
  });

  it("keeps each agent's own handover when a branch name is used twice", async () => {
    const { client, github, repo, zone, ignore, pin, ...first } = await agentAtWork({ pins: true });
    ignore('.agent-board/');
    const path = join(realpathSync(first.worktree), '.agent-board', 'handover.md');
    const handOver = async (sessionId: string, text: string) => {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
      await pin(sessionId, path);
    };
    const read = async (sessionId: string) => (await client.call('agent.readDoc', { sessionId, path })).text;
    const cleaned = (sessionId: string) =>
      expect.poll(async () => (await client.call('agent.list')).find((each) => each.sessionId === sessionId)?.cleanedUp, { timeout: 15_000 }).toBeDefined();
    await handOver(first.sessionId, 'first\n');
    await first.pullRequest();
    await client.call('agent.stop', { sessionId: first.sessionId });
    await cleaned(first.sessionId);
    // Its tile says so before the last of the folder is deleted, and git lets go of the branch only after that.
    await expect.poll(() => git(repo, 'worktree', 'list').trim().split('\n'), { timeout: 15_000 }).toHaveLength(1);
    git(repo, 'branch', '-D', first.agent.branch);

    const second = await client.call('agent.spawn', { zoneId: zone.id, branch: first.agent.branch, prompt: PINS, name: 'Once more', ...SIZE });
    expect(second.worktree).toBe(first.worktree);
    await handOver(second.sessionId, 'second\n');
    expect([await read(first.sessionId), await read(second.sessionId)]).toEqual(['first\n', 'second\n']);
    git(second.worktree, 'commit', '-q', '--allow-empty', '-m', 'Once more');
    const head = git(second.worktree, 'rev-parse', 'HEAD').trim();
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [
      { repo: 'acme/app', number: 42, title: 'Once more', headRefName: second.branch, state: 'MERGED', isDraft: false, statusCheckRollup: [], headRefOid: head, commits: [head] },
    ] });
    await client.call('agent.stop', { sessionId: second.sessionId });
    await cleaned(second.sessionId);
    expect([await read(first.sessionId), await read(second.sessionId)]).toEqual(['first\n', 'second\n']);
  });
});
