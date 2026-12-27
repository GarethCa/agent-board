// The hooks a config names (`hook.<name>.command`), which `core.hooksPath` doesn't turn off, and the board's git: on each
// git this machine has, as 2.56 has a switch for an event's hooks and 2.54 only one for a hook by its name.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { gitCrewBranches } from '../src/crew-branches.ts';
import { checkRepoConfig, pushBranch, runGit } from '../src/git.ts';
import { broughtReviews, leftReview } from '../src/review-files.ts';
import { addWorktree, agentWorktreePath } from '../src/worktrees.ts';
import { git, gitWritesBefore, pushesTo, tempDataDir, tempRepo, userGitConfig } from './helpers.ts';

const EVENTS = ['reference-transaction', 'post-index-change', 'post-checkout', 'pre-commit', 'post-commit', 'pre-merge-commit', 'post-merge', 'pre-push', 'pre-receive', 'update', 'post-receive'];

/** Each git here that runs a config's hooks (2.54 on), with its version. */
const GITS = ['/usr/bin/git', '/opt/homebrew/bin/git']
  .filter((path) => existsSync(path))
  .map((path) => ({ path, version: /\d+\.\d+/.exec(execFileSync(path, ['--version'], { encoding: 'utf8' }))![0] }))
  .filter(({ version }) => Number(version.split('.')[0]) > 2 || Number(version.split('.')[1]) >= 54);

/** Names a hook, for every event, in the config file `config`, by the bytes of its name: it leaves the file returned. */
function plant(config: string, name: string | Buffer = 'mark'): string {
  const ran = join(tempDataDir(), 'ran');
  appendFileSync(config, Buffer.concat([
    Buffer.from('\n[hook "'), Buffer.from(name), Buffer.from(`"]\n\tcommand = "echo ran >> '${ran}'; true"\n${EVENTS.map((event) => `\tevent = ${event}\n`).join('')}`),
  ]));
  return ran;
}

const repoConfig = (repo: string) => join(repo, '.git', 'config');

/** A bare repo the user's own config sends `repo`'s pushes to. */
function folderOrigin(repo: string): string {
  const origin = join(tempDataDir(), 'origin.git');
  git(repo, 'init', '--quiet', '--bare', origin);
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/web.git');
  pushesTo(origin, 'https://github.com/acme/web.git');
  return origin;
}

it.skipIf(GITS.length > 0)('needs a git that runs hooks a config names', () => undefined);

describe.each(GITS)("the hooks a config names, on git $version ($path)", ({ path }) => {
  beforeEach(() => {
    const bin = join(tempDataDir(), 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nexec '${path}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
    onTestFinished(() => void vi.unstubAllEnvs());
  });

  it.each([
    ['a ref written', ['update-ref', 'refs/heads/made', 'HEAD']],
    ['a branch made', ['branch', 'made']],
    ['files staged', ['add', '.']],
    ['a diff, which refreshes the index', ['diff', '--name-only']],
    ['a commit', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'made']],
  ])('run for none of the daemon’s commands: %s', async (_, args) => {
    const [plain, repo] = [tempRepo(), tempRepo()];
    const ranPlainly = plant(repoConfig(plain));
    const ran = plant(repoConfig(repo));
    expect(await runGit(repo, args)).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
    // Git asked plainly does run it.
    git(plain, ...args);
    expect(existsSync(ranPlainly)).toBe(true);
  });

  it('run for a command that asks for hooks', async () => {
    const repo = tempRepo();
    const ran = plant(repoConfig(repo));
    expect(await runGit(repo, ['branch', 'made'], undefined, {}, { hooks: true })).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(true);
  });

  it("don't run from the user's own config either", async () => {
    const repo = tempRepo();
    const ran = plant(userGitConfig());
    expect(await runGit(repo, ['branch', 'made'])).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
  });

  it.each(['', 'a.b', 'a=b', 'MaRk', 'with space', 'café'])('are off whatever the name: "%s"', async (name) => {
    const repo = tempRepo();
    const ran = plant(repoConfig(repo), name);
    expect(await runGit(repo, ['branch', 'made'])).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
  });

  it("stop a command that could run one whose name isn't UTF-8, and no read", async () => {
    const repo = tempRepo();
    const ran = plant(repoConfig(repo), Buffer.from([0x63, 0xe9]));
    expect(await runGit(repo, ['branch', 'made'])).toMatchObject({ ok: false, stderr: expect.stringMatching(/names a hook whose name isn't UTF-8/) });
    expect((await checkRepoConfig(repo, 'fetch', 'origin'))).toMatchObject({ refused: expect.stringMatching(/names a hook whose name isn't UTF-8/) });
    expect(await runGit(repo, ['status', '--porcelain'])).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
  });

  it("stop a command when the config that could name one can't be read", async () => {
    const repo = tempRepo();
    appendFileSync(repoConfig(repo), '\n[broken\n');
    expect(await runGit(repo, ['branch', 'made'])).toMatchObject({ ok: false, stderr: expect.stringMatching(/could not read the repo's config/) });
  });

  it('run for none of the reads whose config the daemon doesn’t look up first', async () => {
    const repo = tempRepo();
    git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/web.git');
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    const branch = git(repo, 'branch', '--show-current');
    const ran = plant(repoConfig(repo));
    for (const args of [
      ['--version'], ['branch', '--show-current'], ['cat-file', '-t', 'HEAD'], ['check-attr', '--all', 'new.txt'], ['check-ref-format', 'refs/heads/made'],
      ['config', '--list'], ['for-each-ref'], ['grep', '-c', '', 'HEAD'], ['ls-files', '--stage'], ['ls-tree', 'HEAD'], ['merge-base', 'HEAD', branch],
      ['remote', 'get-url', 'origin'], ['rev-list', 'HEAD'], ['rev-parse', 'HEAD'], ['show-ref'], ['status', '--porcelain'],
      ['symbolic-ref', '--quiet', '--short', 'HEAD'], ['worktree', 'list'],
    ]) expect(await runGit(repo, args), args.join(' ')).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
  });

  it("don't run as the board makes a worktree, nor one only the new worktree's config names", async () => {
    const repo = tempRepo();
    const ran = plant(repoConfig(repo));
    const included = join(tempDataDir(), 'included');
    const ranThere = plant(included, 'there');
    git(repo, 'config', 'includeIf.gitdir:**/worktrees/**.path', included);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'agent');
    expect(await addWorktree(repo, worktree, 'agent')).toBe(true);
    expect(existsSync(ran) || existsSync(ranThere)).toBe(false);
    git(worktree, 'update-ref', 'refs/heads/made', 'HEAD');
    expect(existsSync(ran) && existsSync(ranThere)).toBe(true);
  });

  it("don't run as the board makes a worktree in a partial clone, which fetches the attributes and files it lacks", async () => {
    const source = tempRepo();
    writeFileSync(join(source, '.gitattributes'), '*.md merge=union\n');
    git(source, 'add', '.gitattributes');
    git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'attributes');
    git(source, 'config', 'uploadpack.allowFilter', 'true');
    git(source, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const [plain, repo] = [join(tempDataDir(), 'plain'), join(tempDataDir(), 'repo')];
    for (const clone of [plain, repo]) git(source, 'clone', '--quiet', '--no-checkout', '--filter=blob:none', `file://${source}`, clone);
    const ranPlainly = plant(repoConfig(plain));
    const ran = plant(repoConfig(repo));
    const worktree = agentWorktreePath(tempDataDir(), repo, 'agent');
    expect(await addWorktree(repo, worktree, 'agent')).toBe(true);
    expect(readFileSync(join(worktree, '.gitattributes'), 'utf8')).toBe('*.md merge=union\n');
    expect(existsSync(ran)).toBe(false);
    // Git asked plainly does run it, for a read too.
    git(plain, 'grep', '-h', 'merge', 'HEAD', '--', '.gitattributes');
    expect(existsSync(ranPlainly)).toBe(true);
  });

  /** A repo whose branch has no commit, as in one just made, whatever its other branches have. */
  function unbornRepo(): string {
    const repo = tempRepo();
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/none');
    return repo;
  }

  it.each(['include.path', 'includeif.gitdir:**/worktrees/**.path', 'includeif.onbranch:agent.path'])("don't run as the board makes a worktree with no commits: refused when the repo's config includes a file (%s)", async (key) => {
    const repo = unbornRepo();
    const included = join(tempDataDir(), 'included');
    const ran = plant(included);
    git(repo, 'config', key, included);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'agent');
    await expect(addWorktree(repo, worktree, 'agent')).rejects.toThrow(key);
    expect(existsSync(ran) || existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  it("don't run as the board makes a worktree with no commits, from a file only git's copy of the main worktree's config finds", async () => {
    const repo = unbornRepo();
    // Git copies config.worktree to .git/worktrees/<name>, where this path is .git/hooks-there; here it is no file.
    const ran = plant(join(repo, '.git', 'hooks-there'));
    git(repo, 'config', 'extensions.worktreeConfig', 'true');
    git(repo, 'config', '--worktree', 'include.path', '../../hooks-there');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'agent');
    await expect(addWorktree(repo, worktree, 'agent')).rejects.toThrow('include.path');
    expect(existsSync(ran) || existsSync(worktree)).toBe(false);
    // Git asked plainly does run it.
    git(repo, 'worktree', 'add', '--quiet', '--orphan', '-b', 'plainly', worktree);
    expect(existsSync(ran)).toBe(true);
  });

  it.each(['[include]', '[includeIf "gitdir:**/worktrees/**"]'])("let the board make a worktree with no commits where the user's own config includes a file (%s)", async (section) => {
    const repo = unbornRepo();
    const ran = plant(repoConfig(repo));
    const included = join(tempDataDir(), 'included');
    writeFileSync(included, '[user]\n\tname = Test\n');
    appendFileSync(userGitConfig(), `\n${section}\n\tpath = ${included}\n`);
    expect(await addWorktree(repo, agentWorktreePath(tempDataDir(), repo, 'agent'), 'agent')).toBe(true);
    expect(existsSync(ran)).toBe(false);
  });

  it("don't run as a crew's work is merged", async () => {
    const repo = tempRepo();
    const base = git(repo, 'branch', '--show-current');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'checkout', '--quiet', '-b', 'api');
    writeFileSync(join(repo, 'api.txt'), 'api\n');
    git(repo, 'add', 'api.txt');
    git(repo, 'commit', '--quiet', '-m', 'api');
    git(repo, 'checkout', '--quiet', base);
    const ran = plant(repoConfig(repo));
    const branches = gitCrewBranches(tempDataDir());
    const crew = await branches.cut(repo, base);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ merged: true, files: ['api.txt'] });
    expect(existsSync(ran)).toBe(false);
  });

  it.each([['mark'], ['a.b'], [''], [Buffer.from([0x63, 0xe9])]])("don't run in a folder the board pushes to, nor in the repo pushed from: %s", async (name) => {
    const repo = tempRepo();
    const origin = folderOrigin(repo);
    const ranThere = plant(join(origin, 'config'), name);
    const ran = plant(repoConfig(repo));
    expect(await pushBranch(repo, 'origin', 'HEAD', 'feature')).toMatchObject({ ok: true });
    expect(existsSync(ran) || existsSync(ranThere)).toBe(false);
    expect(readFileSync(join(origin, 'refs', 'heads', 'feature'), 'utf8').trim()).toBe(git(repo, 'rev-parse', 'HEAD'));
    git(repo, 'push', '--quiet', 'origin', 'HEAD:refs/heads/plainly');
    expect(existsSync(ran) && existsSync(ranThere)).toBe(true);
  });

  it("don't run in a folder with a worktree of its own, whose path has a space and a quote", async () => {
    const repo = tempRepo();
    const origin = join(tempDataDir(), "it's here");
    git(repo, 'init', '--quiet', origin);
    git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/web.git');
    pushesTo(origin, 'https://github.com/acme/web.git');
    const ran = plant(repoConfig(origin));
    expect(await pushBranch(repo, 'origin', 'HEAD', 'feature')).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
  });

  it("stop a push to a folder whose config can't be read", async () => {
    const repo = tempRepo();
    const origin = folderOrigin(repo);
    appendFileSync(join(origin, 'config'), '\n[broken\n');
    expect(await pushBranch(repo, 'origin', 'HEAD', 'feature')).toMatchObject({ ok: false });
    expect(existsSync(join(origin, 'refs', 'heads', 'feature'))).toBe(false);
  });

  it('fail a guarded command when one is named after its check, saying which', async () => {
    const repo = tempRepo();
    folderOrigin(repo);
    gitWritesBefore('push --no-verify', repo, 'hook.late.command', 'true');
    expect(await pushBranch(repo, 'origin', 'HEAD', 'feature')).toMatchObject({
      ok: false,
      stderr: expect.stringMatching(/^it went out, but .*came to set hook\.late\.command as the board went to push/),
    });
  });

  it("don't run in a submodule, nor does its config's upload-pack, as the board fetches a commit that moves it", async () => {
    const [sub, source] = [tempRepo('sub'), tempRepo('source')];
    const config = userGitConfig();
    for (const [key, value] of [['protocol.file.allow', 'always'], ['user.name', 'Test'], ['user.email', 'test@example.com']]) git(sub, 'config', '--file', config, key!, value!);
    git(source, 'submodule', '--quiet', 'add', sub, 'vendor');
    git(source, 'commit', '--quiet', '-m', 'a submodule');
    const cloned = () => {
      const repo = join(tempDataDir(), 'clone');
      git(source, 'clone', '--quiet', '--recurse-submodules', source, repo);
      const ran = plant(join(repo, '.git', 'modules', 'vendor', 'config'));
      const pack = join(tempDataDir(), 'upload-pack');
      writeFileSync(pack, `#!/bin/sh\necho pack >> '${ran}'\nexec git-upload-pack "$@"\n`);
      chmodSync(pack, 0o755);
      git(join(repo, 'vendor'), 'config', 'remote.origin.uploadpack', pack);
      git(repo, 'config', 'submodule.vendor.fetchRecurseSubmodules', 'true');
      return { repo, ran };
    };
    const [plain, board] = [cloned(), cloned()];
    git(sub, 'commit', '--quiet', '--allow-empty', '-m', 'moved on');
    git(join(source, 'vendor'), 'pull', '--quiet');
    git(source, 'commit', '--quiet', '-a', '-m', 'the submodule moved on');
    expect(await runGit(board.repo, ['fetch', '--quiet', 'origin'])).toMatchObject({ ok: true });
    expect(existsSync(board.ran)).toBe(false);
    git(plain.repo, 'fetch', '--quiet', 'origin');
    expect(readFileSync(plain.ran, 'utf8')).toMatch(/pack/);
  });

  it("don't run in a submodule whose files the config has every command write", async () => {
    const [sub, repo] = [tempRepo('sub'), tempRepo()];
    const config = userGitConfig();
    for (const [key, value] of [['protocol.file.allow', 'always'], ['user.name', 'Test'], ['user.email', 'test@example.com']]) git(sub, 'config', '--file', config, key!, value!);
    git(repo, 'submodule', '--quiet', 'add', sub, 'vendor');
    git(repo, 'commit', '--quiet', '-m', 'a submodule');
    git(repo, 'config', 'submodule.recurse', 'true');
    const ran = plant(join(repo, '.git', 'modules', 'vendor', 'config'));
    expect(await runGit(repo, ['reset', '--quiet', '--hard'])).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
    git(repo, 'reset', '--quiet', '--hard');
    expect(existsSync(ran)).toBe(true);
  });

  it("don't run as the board reads the review a reviewer left", () => {
    const repo = tempRepo();
    const ran = plant(repoConfig(repo));
    mkdirSync(join(repo, '.agent-board'));
    const brought = broughtReviews(repo);
    writeFileSync(join(repo, '.agent-board', 'review.md'), 'Looks right.\n');
    const log = vi.fn();
    expect(leftReview(repo, git(repo, 'rev-parse', 'HEAD'), brought, log)).toMatchObject({ text: 'Looks right.\n' });
    expect(log).not.toHaveBeenCalled();
    expect(existsSync(ran)).toBe(false);
  });

  it("runs no filter that comes to be in the repo's config just before it hashes a review the branch has too", () => {
    const repo = tempRepo();
    const marker = join(tempDataDir(), 'filtered');
    mkdirSync(join(repo, '.agent-board'));
    writeFileSync(join(repo, '.agent-board', 'review.md'), 'Theirs.\n');
    git(repo, 'add', '--force', '.agent-board');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'review');
    writeFileSync(join(repo, '.agent-board', 'review.md'), 'Looks right.\n');
    const attributes = join(tempDataDir(), 'attributes');
    writeFileSync(attributes, '*.md filter=evil\n');
    gitWritesBefore('hash-object --stdin', repo, 'filter.evil.clean', `touch '${marker}'; cat`);
    gitWritesBefore('hash-object --stdin', repo, 'core.attributesFile', attributes);
    // Only HEAD has the file, so it is hashed once: a second time, the attributes written by then would have it refused.
    expect(leftReview(repo, git(repo, 'rev-parse', 'HEAD~1'), null, () => {})).toMatchObject({ text: 'Looks right.\n' });
    expect(git(repo, 'config', '--get', 'filter.evil.clean')).toContain(marker);
    expect(existsSync(marker)).toBe(false);
  });
});
