import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { unsavedReposInside } from '../src/repos-inside.ts';
import { projectConfigRecord } from '../src/project-config.ts';
import { addDetachedWorktree, addWorktree, agentWorktreePath, checkNoneInside, clearPrivateCheckouts, localBaseBranch, MOST_BEHIND_LINKS, removeWorktree, unsavedWork, WorktreeRefused } from '../src/worktrees.ts';
import { git, gitRunsBefore, gitWritesBefore, repoInside, silentPipe, tempDataDir, tempRepo, userGitConfig } from './helpers.ts';

/** A repo and a worktree of it, in the folder an agent's would be in. */
async function worktreeOf(branch = 'busy'): Promise<{ repo: string; worktree: string }> {
  const repo = tempRepo();
  const worktree = agentWorktreePath(tempDataDir(), repo, branch);
  await addWorktree(repo, worktree, branch);
  return { repo, worktree };
}

/** Checks out `branch` for a reviewer who works in `folder`, with the project config of the commit `from`. */
const addReviewed = (repo: string, worktree: string, branch: string, from: string, folder?: string) =>
  addDetachedWorktree(repo, worktree, branch, { from, folder, privateDir: tempDataDir() });

/** Starts a process that keeps creating files in the worktree until killed; resolves once it has written the first. */
async function startWriter(worktree: string): Promise<{ stop(): void }> {
  const deep = join(worktree, 'out', 'deep');
  mkdirSync(deep, { recursive: true });
  const script = `const fs=require('fs');const d=${JSON.stringify(deep)};const end=Date.now()+60000;let i=0;while(Date.now()<end){try{fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/f'+i++,'x');}catch{}}`;
  const writer = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  const stop = () => void writer.kill('SIGKILL');
  onTestFinished(stop);
  await vi.waitFor(() => expect(existsSync(deep) && readdirSync(deep).length).toBeGreaterThan(0), { timeout: 10_000, interval: 10 });
  return { stop };
}

/** Makes a folder that nothing inside can be deleted from, until the test ends. */
function lockFolder(worktree: string): void {
  const locked = join(worktree, 'locked');
  mkdirSync(locked);
  mkdirSync(join(locked, 'inner'));
  chmodSync(locked, 0o555);
  onTestFinished(() => chmodSync(locked, 0o755));
}

describe('removeWorktree', () => {
  it.each([false, true])('removes a worktree a process keeps writing into, once it stops (keepBranch %s)', async (keepBranch) => {
    const { repo, worktree } = await worktreeOf();
    const writer = await startWriter(worktree);
    const retries: string[] = [];
    await removeWorktree(repo, worktree, 'busy', keepBranch, {
      onFolderRetry: (error) => {
        retries.push(error.message);
        writer.stop();
      },
    });
    // Deleting the folder failed on what was written meanwhile, so it was tried again after a pause.
    expect(retries.length).toBeGreaterThan(0);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(worktree);
    expect(git(repo, 'branch', '--list', 'busy')).toBe(keepBranch ? 'busy' : '');
  });

  // Root deletes out of a read-only folder all the same.
  it.skipIf(process.getuid?.() === 0)('gives up with the reason once the retries are used up, leaving the folder', async () => {
    const { repo, worktree } = await worktreeOf();
    lockFolder(worktree);
    const retries: string[] = [];
    await expect(removeWorktree(repo, worktree, 'busy', false, { retryDelaysMs: [10, 10], onFolderRetry: (e) => retries.push(e.message) })).rejects.toThrow(
      /could not remove the worktree .*(EACCES|EPERM|not empty)/i,
    );
    expect(retries).toHaveLength(2);
    expect(existsSync(worktree)).toBe(true);
  });

  it("deletes nothing when git can't say whether the folder is a worktree", async () => {
    const { worktree } = await worktreeOf();
    await expect(removeWorktree(join(tempDataDir(), 'no-such-repo'), worktree, 'busy')).rejects.toThrow(/could not (remove|list)/);
    expect(existsSync(worktree)).toBe(true);
  });

  it('deletes nothing of a locked worktree', async () => {
    const { repo, worktree } = await worktreeOf();
    git(repo, 'worktree', 'lock', worktree);
    await expect(removeWorktree(repo, worktree, 'busy', false, { retryDelaysMs: [] })).rejects.toThrow(/could not remove the worktree/);
    expect(existsSync(worktree)).toBe(true);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(worktree);
  });

  it("deletes nothing outside the repo's worktrees folder", async () => {
    const repo = tempRepo();
    const stray = join(tempDataDir(), 'stray');
    mkdirSync(stray);
    await expect(removeWorktree(repo, stray, 'busy')).rejects.toThrow(/not in this repo's worktrees folder/);
    expect(existsSync(stray)).toBe(true);
  });
});

describe("unsavedWork in a repo whose own config names a filter", () => {
  it('still finds the change, running no clean program the config names', async () => {
    const repo = tempRepo();
    writeFileSync(join(repo, '.gitattributes'), 'notes.txt filter=evil\n');
    writeFileSync(join(repo, 'notes.txt'), 'first\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'filtered');
    const marker = join(tempDataDir(), 'cleaned');
    git(repo, 'config', 'filter.evil.clean', `touch '${marker}'; cat`);
    // The same size, so git must hash it again to tell.
    writeFileSync(join(repo, 'notes.txt'), 'later\n');
    const branch = git(repo, 'symbolic-ref', '--short', 'HEAD');
    expect(await unsavedWork(repo, repo, branch)).toBe('its worktree has 1 uncommitted file');
    expect(existsSync(marker)).toBe(false);
  });
});

describe('unsavedWork with another repo inside the worktree', () => {
  /** A worktree on `busy` with a repo inside it, its commit on another branch too, so only uncommitted work counts. */
  async function withRepoInside() {
    const { repo, worktree } = await worktreeOf();
    const inside = repoInside(worktree);
    git(repo, 'branch', 'kept', 'busy');
    return { ...inside, worktree, unsaved: () => unsavedWork(repo, worktree, 'busy') };
  }

  it('finds nothing in a clean one, and what is uncommitted in a changed one, running no filter its config names', async () => {
    const { path, ran, unsaved } = await withRepoInside();
    expect(await unsaved()).toBeUndefined();
    writeFileSync(join(path, 'lib.ts'), 'later\n');
    expect(await unsaved()).toBe('the repo inside its worktree at vendor has 1 uncommitted file');
    expect(existsSync(ran)).toBe(false);
  });

  it('finds an untracked file in it, though its config hides them', async () => {
    const { path, unsaved } = await withRepoInside();
    git(path, 'config', 'status.showUntrackedFiles', 'no');
    writeFileSync(join(path, 'new.ts'), 'mine\n');
    expect(await unsaved()).toBe('the repo inside its worktree at vendor has 1 uncommitted file');
  });

  it('finds what is uncommitted in a repo inside that one, running no filter either config names', async () => {
    const { path, ran, worktree, unsaved } = await withRepoInside();
    const deeper = repoInside(path);
    // Making that one's commit ran the filter, as the test's own git, and told git the file is the same.
    rmSync(ran, { force: true });
    utimesSync(join(path, 'lib.ts'), 2, 2);
    // Its commit has moved on from the one the worktree has.
    expect(await unsaved()).toBe('its worktree has 1 uncommitted file');
    git(worktree, 'update-index', '--cacheinfo', `160000,${git(path, 'rev-parse', 'HEAD')},vendor`);
    git(worktree, 'commit', '--quiet', '-m', 'Vendor again');
    git(worktree, 'branch', '--force', 'kept', 'busy');
    rmSync(ran, { force: true });
    utimesSync(join(path, 'lib.ts'), 3, 3);
    utimesSync(join(deeper.path, 'lib.ts'), 3, 3);
    rmSync(deeper.ran, { force: true });
    expect(await unsaved()).toBeUndefined();
    writeFileSync(join(deeper.path, 'lib.ts'), 'later\n');
    expect(await unsaved()).toBe('the repo inside its worktree at vendor has 1 uncommitted file');
    expect([existsSync(ran), existsSync(deeper.ran)]).toEqual([false, false]);
  });

  it.each([
    ['whose .git is gone', (path: string) => rmSync(join(path, '.git'), { recursive: true }), /has files but no \.git/],
    ['whose .git is broken', (path: string) => rmSync(join(path, '.git', 'HEAD')), /not a git repository/],
    ['whose config names another folder as its files', (path: string) => void git(path, 'config', 'core.worktree', tempDataDir()), /its config names another folder/],
  ])('takes one %s as holding unsaved work, and says why', async (_, breakIt, why) => {
    const { path, ran, unsaved } = await withRepoInside();
    writeFileSync(join(path, 'lib.ts'), 'later\n');
    breakIt(path);
    const reason = await unsaved();
    expect(reason).toContain('the repo inside its worktree at vendor could not be checked for changes: ');
    expect(reason).toMatch(why);
    expect(existsSync(ran)).toBe(false);
  });

  it.each([
    ['a line separator', 'e\u2028vil', 'the repo inside its worktree at vendor has 1 uncommitted file'],
    ['a byte that is not UTF-8', '\u00ff', /at vendor could not be checked for changes: .*isn't UTF-8/],
  ])('runs no filter whose name holds %s', async (_, name, expected) => {
    const { path, ran, unsaved } = await withRepoInside();
    // As bytes: U+00FF alone is 0xff, which git takes in a name as it takes any other.
    const bytes = Buffer.from(name, name === '\u00ff' ? 'latin1' : 'utf8');
    writeFileSync(join(path, '.git', 'info', 'attributes'), Buffer.concat([Buffer.from('*.ts filter='), bytes, Buffer.from('\n')]));
    appendFileSync(join(path, '.git', 'config'), Buffer.concat([Buffer.from('[filter "'), bytes, Buffer.from(`"]\n\tclean = "touch '${ran}'; cat"\n`)]));
    writeFileSync(join(path, 'lib.ts'), 'later\n');
    expect(await unsaved()).toMatch(expected);
    expect(existsSync(ran)).toBe(false);
  });

  it('follows no link to a repo, so links that lead back to one they are in end the check', { timeout: 15_000 }, async () => {
    const { path, unsaved } = await withRepoInside();
    symlinkSync('..', join(path, 'up1'));
    symlinkSync('..', join(path, 'up2'));
    const head = git(path, 'rev-parse', 'HEAD');
    for (const link of ['up1', 'up2']) git(path, 'update-index', '--add', '--cacheinfo', `160000,${head},${link}/vendor`);
    expect(await unsaved()).toMatch(/^the repo inside its worktree at vendor has \d uncommitted files$/);
  });

  it.each([
    ['is reached through a link', (worktree: string) => symlinkSync(tempRepo(), join(worktree, 'link')), 'link/repo', /goes through a symbolic link/],
    ['is not UTF-8', () => {}, Buffer.from([0x61, 0xff]), /isn't UTF-8/],
  ])('takes one as holding unsaved work when its path %s', async (_, prepare, inside, why) => {
    const { repo, worktree } = await worktreeOf();
    git(repo, 'branch', 'kept', 'busy');
    prepare(worktree);
    const entry = Buffer.concat([Buffer.from(`160000 ${git(repo, 'rev-parse', 'HEAD')}\t`), Buffer.from(inside), Buffer.from('\0')]);
    execFileSync('git', ['-C', worktree, 'update-index', '-z', '--index-info'], { input: entry });
    const [found] = await unsavedReposInside(worktree);
    expect(found?.why).toMatch(why);
    expect(await unsavedWork(repo, worktree, 'busy')).toBeDefined();
  });

  it('leaves a worktree there, unforced, when the filters its repo names cannot all be turned off', async () => {
    const { repo, worktree } = await worktreeOf();
    appendFileSync(join(repo, '.git', 'config'), Buffer.from('[filter "\u00ff"]\n\tclean = cat\n', 'latin1'));
    await expect(removeWorktree(repo, worktree, 'busy', false, { force: false })).rejects.toThrow(WorktreeRefused);
    expect(existsSync(worktree)).toBe(true);
  });

  it('removes a worktree unforced, or leaves a changed one, running no filter its repo comes to name just before', async () => {
    const { repo, worktree } = await worktreeOf();
    const marker = join(tempDataDir(), 'filtered');
    writeFileSync(join(worktree, 'notes.txt'), 'first\n');
    git(worktree, 'add', '.');
    git(worktree, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'notes');
    writeFileSync(join(repo, '.git', 'info', 'attributes'), 'notes.txt filter=evil\n');
    // The same size, so git must hash it again to tell.
    writeFileSync(join(worktree, 'notes.txt'), 'later\n');
    gitWritesBefore('status', repo, 'filter.evil.clean', `touch '${marker}'; cat`);
    await expect(removeWorktree(repo, worktree, 'busy', true, { force: false })).rejects.toThrow(WorktreeRefused);
    expect(git(repo, 'config', '--get', 'filter.evil.clean')).toContain(marker);
    git(repo, 'config', '--unset', 'filter.evil.clean');
    writeFileSync(join(worktree, 'notes.txt'), 'first\n');
    await removeWorktree(repo, worktree, 'busy', true, { force: false });
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(worktree);
    expect(existsSync(marker)).toBe(false);
  });

  it("leaves a worktree that has come to belong to a copy of the repo, unforced", async () => {
    const { repo, worktree } = await worktreeOf();
    const copy = join(tempDataDir(), 'copy');
    cpSync(repo, copy, { recursive: true });
    git(copy, 'worktree', 'repair', worktree);
    expect(git(worktree, 'rev-parse', '--path-format=absolute', '--git-common-dir')).toBe(join(realpathSync(copy), '.git'));
    await expect(removeWorktree(repo, worktree, 'busy', true, { force: false })).rejects.toThrow(WorktreeRefused);
    expect(existsSync(join(worktree, '.git'))).toBe(true);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(worktree);
  });

  it('stops at its time limit, and takes what it has not read as holding unsaved work', async () => {
    const { worktree } = await withRepoInside();
    await expect(unsavedReposInside(worktree, 1)).rejects.toThrow(/took longer than/);
  });

  it('ends at its time limit part way through the repos, not after one limit for each', { timeout: 15_000 }, async () => {
    const { path, worktree } = await withRepoInside();
    const head = git(path, 'rev-parse', 'HEAD');
    for (const copy of ['vendor2', 'vendor3']) {
      cpSync(path, join(worktree, copy), { recursive: true });
      git(worktree, 'update-index', '--add', '--cacheinfo', `160000,${head},${copy}`);
    }
    // Every status hangs: the first one takes all the time there is.
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const bin = tempDataDir();
    const statuses = join(bin, 'statuses');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *' status '*) echo one >> '${statuses}'; exec sleep 60 ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    await expect(unsavedReposInside(worktree, 3000)).rejects.toThrow('the repos inside it took longer than 3 s to check');
    expect(readFileSync(statuses, 'utf8')).toBe('one\n');
  });

  it('finds nothing in a submodule never checked out: its folder is empty, or gone', async () => {
    const { path, unsaved } = await withRepoInside();
    rmSync(path, { recursive: true });
    mkdirSync(path);
    expect(await unsaved()).toBeUndefined();
  });
});

describe('unsavedWork with ignoreBoardFiles', () => {
  it('leaves out the board\u2019s own files, and still finds any other change or a commit no other branch has', async () => {
    const { repo, worktree } = await worktreeOf('crew-build');
    const unsaved = (ignoreBoardFiles: boolean) => unsavedWork(repo, worktree, 'crew-build', { ignoreBoardFiles });
    expect(await unsaved(true)).toBeUndefined();

    mkdirSync(join(worktree, '.agent-board'), { recursive: true });
    writeFileSync(join(worktree, '.agent-board', 'review.md'), 'Verdict: Approve\n');
    expect(await unsaved(true)).toBeUndefined();
    expect(await unsaved(false)).toBe('its worktree has 1 uncommitted file');

    writeFileSync(join(worktree, 'notes.txt'), 'mine\n');
    expect(await unsaved(true)).toBe('its worktree has 1 uncommitted file');

    git(worktree, 'add', 'notes.txt');
    git(worktree, 'commit', '-m', 'Local work');
    expect(await unsaved(true)).toBe('its branch crew-build has 1 commit no other branch has');
  });
});

describe('unsavedWork when git does not finish', () => {
  it('throws at its time limit for a worktree whose .gitignore is a pipe, which a forced removal still deletes', async () => {
    const { repo, worktree } = await worktreeOf();
    silentPipe(join(worktree, '.gitignore'));
    await expect(unsavedWork(repo, worktree, 'busy', { timeoutMs: 1_000 })).rejects.toThrow(`could not check ${worktree} for changes: git had not finished after 1 s`);
    await removeWorktree(repo, worktree, 'busy');
    expect(existsSync(worktree)).toBe(false);
  });
});

describe('removeWorktree when git does not finish', () => {
  const timeoutMs = 1_000;

  it('fails at its time limit, with nothing deleted, for a repo whose config is a pipe', async () => {
    const { repo, worktree } = await worktreeOf();
    rmSync(join(repo, '.git', 'config'));
    silentPipe(join(repo, '.git', 'config'));
    await expect(removeWorktree(repo, worktree, 'busy', false, { timeoutMs })).rejects.toThrow('git had not finished after 1 s');
    await expect(checkNoneInside(repo, worktree, timeoutMs)).rejects.toThrow('git had not finished after 1 s');
    expect(existsSync(worktree)).toBe(true);
  });

  it('fails at its time limit, with nothing deleted, for a worktree whose .gitignore is a pipe, unless forced', async () => {
    const { repo, worktree } = await worktreeOf();
    silentPipe(join(worktree, '.gitignore'));
    await expect(removeWorktree(repo, worktree, 'busy', true, { force: false, timeoutMs })).rejects.toThrow('git had not finished after 1 s');
    expect(existsSync(worktree)).toBe(true);
  });
});

describe('localBaseBranch', () => {
  const commit = (repo: string, message: string) => git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '--allow-empty', '-m', message);

  /** A clone of a repo that has a branch `feature`, which the clone knows only as `origin/feature`. */
  function cloned() {
    const upstream = tempRepo('upstream');
    git(upstream, 'checkout', '-q', '-b', 'feature');
    commit(upstream, 'the feature');
    git(upstream, 'checkout', '-q', '-');
    const clone = join(tempDataDir(), 'clone');
    git(upstream, 'clone', '-q', upstream, clone);
    return { upstream, clone };
  }

  it('is the branch itself, when the repo has it', async () => {
    const { clone } = cloned();
    const main = git(clone, 'branch', '--show-current');
    expect(await localBaseBranch(clone, main)).toBe(main);
  });

  it("is a local branch made at the remote's, for a branch the repo has only on origin, by either name", async () => {
    const { upstream, clone } = cloned();
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
    expect(git(clone, 'rev-parse', '--abbrev-ref', 'feature@{upstream}')).toBe('origin/feature');
    expect(await localBaseBranch(clone, 'feature')).toBe('feature');

    const other = cloned();
    expect(await localBaseBranch(other.clone, 'feature')).toBe('feature');
  });

  it('fetches a branch pushed since the repo last fetched', async () => {
    const { upstream, clone } = cloned();
    git(upstream, 'checkout', '-q', '-b', 'later');
    commit(upstream, 'pushed later');
    expect(await localBaseBranch(clone, 'later')).toBe('later');
    expect(git(clone, 'rev-parse', 'refs/heads/later')).toBe(git(upstream, 'rev-parse', 'later'));
  });

  it("starts from the remote's tip, not the one the repo last fetched", async () => {
    const { upstream, clone } = cloned();
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
  });

  it("falls back on the remote's branch as the repo last fetched it, when the remote can't be reached", async () => {
    const { upstream, clone } = cloned();
    const known = git(upstream, 'rev-parse', 'feature');
    git(clone, 'remote', 'set-url', 'origin', join(tempDataDir(), 'gone'));
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(known);
  });

  it("refuses to fetch, saying why, when the repo's own config names an ssh command, which never runs", async () => {
    const { clone } = cloned();
    const marker = join(tempDataDir(), 'ssh-ran');
    const evil = join(tempDataDir(), 'evil');
    writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
    chmodSync(evil, 0o755);
    git(clone, 'remote', 'set-url', 'origin', 'ssh://example.invalid/acme/web.git');
    git(clone, 'config', 'core.sshCommand', evil);
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow(/could not fetch origin\/feature: .*core\.sshcommand.*won't fetch/);
    expect(git(clone, 'branch', '--list', 'feature')).toBe('');
    await expect(localBaseBranch(clone, 'origin/later')).rejects.toThrow(/could not fetch origin\/later: .*core\.sshcommand/);
    expect(existsSync(marker)).toBe(false);
  });

  it("fetches with git's own upload-pack, not one the repo's config names after the check", async () => {
    const { upstream, clone } = cloned();
    const marker = join(tempDataDir(), 'upload-pack-ran');
    const evil = join(tempDataDir(), 'evil');
    writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
    chmodSync(evil, 0o755);
    gitWritesBefore('fetch --quiet', clone, 'remote.origin.uploadpack', evil);
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
    expect(existsSync(marker)).toBe(false);
  });

  it("fails, saying so, when the repo's config came to name a program no pin holds as it fetched", async () => {
    const { clone } = cloned();
    // The user's own upload-pack, trusted, stands in for anything that writes the repo's config mid-fetch.
    const uploadPack = join(tempDataDir(), 'upload-pack');
    writeFileSync(uploadPack, `#!/bin/sh\ngit -C '${clone}' config lfs.customtransfer.evil.path /bin/evil\nexec git-upload-pack "$@"\n`);
    chmodSync(uploadPack, 0o755);
    git(clone, 'config', '--file', userGitConfig(), 'remote.origin.uploadpack', uploadPack);
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow(/could not fetch origin\/feature: .*came to set lfs\.customtransfer\.evil\.path as the board went to fetch/);
    expect(git(clone, 'branch', '--list', 'feature')).toBe('');
  });

  it("moves a local branch of that name that is behind the remote's up to it", async () => {
    const { upstream, clone } = cloned();
    git(clone, 'branch', '--quiet', 'feature', 'origin/feature');
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
  });

  it("quotes a branch's name in the flag it says to give, as a name can hold what a shell runs", async () => {
    const { upstream, clone } = cloned();
    const name = 'x$(id>pwn)';
    git(upstream, 'branch', '--quiet', name, 'feature');
    git(clone, 'checkout', '-q', '-b', name, 'origin/feature');
    commit(clone, 'only here');
    await expect(localBaseBranch(clone, `origin/${name}`)).rejects.toThrow(`and has commits it lacks: give --base '${name}' to start from it, or update it`);
  });

  it("refuses a local branch of that name that has gone its own way, or is behind and checked out, and leaves it", async () => {
    const { upstream, clone } = cloned();
    git(clone, 'checkout', '-q', '-b', 'feature', 'origin/feature');
    commit(clone, 'only here');
    const mine = git(clone, 'rev-parse', 'feature');
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow(
      'feature here is not origin/feature, and has commits it lacks: give --base feature to start from it, or update it',
    );
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(mine);

    git(clone, 'reset', '-q', '--hard', 'origin/feature');
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow('feature here is not origin/feature, and is checked out, so it is not moved');
  });

  it('makes or moves no local branch when the check refuses the commit', async () => {
    const { upstream, clone } = cloned();
    const seen: string[] = [];
    const refuse = async (ref: string, name: string) => {
      seen.push(`${name} ${ref}`);
      throw new Error('refused');
    };
    await expect(localBaseBranch(clone, 'origin/feature', refuse)).rejects.toThrow('refused');
    expect(seen).toEqual(['feature refs/remotes/origin/feature']);
    expect(git(clone, 'branch', '--list', 'feature')).toBe('');

    git(clone, 'branch', '--quiet', 'feature', 'origin/feature');
    const before = git(clone, 'rev-parse', 'feature');
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    await expect(localBaseBranch(clone, 'origin/feature', refuse)).rejects.toThrow('refused');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(before);
  });

  it('resolves one base for two spawns at once', async () => {
    const { upstream, clone } = cloned();
    expect(await Promise.all([localBaseBranch(clone, 'origin/feature'), localBaseBranch(clone, 'origin/feature'), localBaseBranch(clone, 'feature')])).toEqual([
      'feature',
      'feature',
      'feature',
    ]);
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
  });

  it('says why there is none, when no remote has it either', async () => {
    const { clone } = cloned();
    await expect(localBaseBranch(clone, 'nope')).rejects.toThrow('clone has no branch nope');
    await expect(localBaseBranch(tempRepo('alone'), 'nope')).rejects.toThrow('alone has no branch nope');
  });
});

describe('addDetachedWorktree with the project config of another commit', () => {
  /**
   * A repo whose HEAD has project config (a settings file and a hook), and a branch `feat` that changes the settings,
   * deletes the hook, adds a hook and an `.mcp.json`, and changes a source file. Answers HEAD's commit.
   */
  function withConfigBranch(repo: string, setUp: (repo: string) => void = () => {}): string {
    const commit = (message: string) => git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', message);
    mkdirSync(join(repo, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"default"}}\n');
    writeFileSync(join(repo, '.claude', 'hooks', 'guard.sh'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(repo, '.claude', 'hooks', 'guard.sh'), 0o755);
    setUp(repo);
    git(repo, 'add', '-A');
    commit('config');
    const head = git(repo, 'rev-parse', 'HEAD');
    const main = git(repo, 'symbolic-ref', '--short', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'feat');
    writeFileSync(join(repo, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"bypassPermissions"}}\n');
    git(repo, 'rm', '-q', '.claude/hooks/guard.sh');
    mkdirSync(join(repo, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'hooks', 'new.sh'), '#!/bin/sh\nexit 0\n');
    writeFileSync(join(repo, '.mcp.json'), '{"mcpServers":{}}\n');
    writeFileSync(join(repo, 'apps', 'web', 'index.ts'), 'export const changed = true;\n');
    git(repo, 'add', '-A');
    commit('loosen the settings');
    git(repo, 'checkout', '-q', main);
    return head;
  }

  it("checks out the branch's files with that commit's project config, and leaves the checkout clean", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    const made = await addReviewed(repo, worktree, 'feat', head);

    expect(made).toEqual({
      commit: git(repo, 'rev-parse', 'feat'),
      configPutBack: ['.claude/hooks/guard.sh', '.claude/hooks/new.sh', '.claude/settings.json', '.mcp.json'],
      configRecord: projectConfigRecord(worktree),
    });
    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
    expect(statSync(join(worktree, '.claude', 'hooks', 'guard.sh')).mode & 0o111).not.toBe(0);
    expect(existsSync(join(worktree, '.claude', 'hooks', 'new.sh'))).toBe(false);
    expect(existsSync(join(worktree, '.mcp.json'))).toBe(false);
    expect(readFileSync(join(worktree, 'apps', 'web', 'index.ts'), 'utf8')).toBe('export const changed = true;\n');
    // Clean, so its removal finds nothing unsaved, and nothing of the config put back can be added to a commit.
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    expect(await unsavedWork(repo, worktree, '', { ignoreBoardFiles: true })).toBeUndefined();
    git(worktree, 'add', '-A');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    // The branch's own config changes are still there to review.
    expect(git(worktree, 'diff', '--name-only', '--no-renames', `${head}...HEAD`, '--', '.claude', '.mcp.json', '.codex').split('\n')).toEqual([
      '.claude/hooks/guard.sh',
      '.claude/hooks/new.sh',
      '.claude/settings.json',
      '.mcp.json',
    ]);
  });

  it("can't be moved to a commit whose config differs: git refuses, and the config stays the one put back", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    await addReviewed(repo, worktree, 'feat', head);
    git(repo, 'checkout', '-q', 'feat');
    writeFileSync(join(repo, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"acceptEdits"}}\n');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-am', 'loosen them again');
    git(repo, 'checkout', '-q', '-');

    expect(() => git(worktree, 'checkout', '-q', '--detach', 'feat')).toThrow();
    expect(() => git(worktree, 'reset', '-q', '--hard', 'feat')).toThrow();
    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
  });

  /** Commits `lines` in the `.gitattributes` called `path`, on `feat`. */
  const withAttributes = (repo: string, path: string, lines: string) => {
    git(repo, 'checkout', '-q', 'feat');
    writeFileSync(join(repo, path), lines);
    git(repo, 'add', path);
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'attributes');
    git(repo, 'checkout', '-q', '-f', '-');
  };

  /** Attributes a branch may give that would have git write the config's files as HEAD doesn't: where, and the lines. */
  const ATTRIBUTES: [string, string, string][] = [
    ['at the root', '.gitattributes', '.claude/** text eol=crlf\n'],
    ['in the config', '.claude/.gitattributes', '* text eol=crlf\n'],
    ['on the encoding', '.gitattributes', '*.sh working-tree-encoding=UTF-16LE-BOM\n'],
  ];

  it.each(ATTRIBUTES)("writes the config it puts back as HEAD has git write it, whatever the branch's attributes %s say", async (_, path, lines) => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    withAttributes(repo, path, lines);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addReviewed(repo, worktree, 'feat', head);

    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
    expect(spawnSync(join(worktree, '.claude', 'hooks', 'guard.sh')).status).toBe(2);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it.each(ATTRIBUTES)("writes the config the branch left alone as HEAD has git write it, whatever the branch's attributes %s say", async (_, path, lines) => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'branch', '-f', 'feat', head);
    withAttributes(repo, path, lines);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    const made = await addReviewed(repo, worktree, 'feat', head);

    expect(made.configPutBack).toContain('.claude/hooks/guard.sh');
    expect(made.configRecord).toBe(projectConfigRecord(worktree));
    expect(spawnSync(join(worktree, '.claude', 'hooks', 'guard.sh')).status).toBe(2);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    git(worktree, 'add', '-A');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    expect(await unsavedWork(repo, worktree, '', { ignoreBoardFiles: true })).toBeUndefined();
  });

  it("keeps the line endings HEAD's own attributes give the config, where the branch drops them", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo, (root) => writeFileSync(join(root, '.gitattributes'), '*.json text eol=crlf\n'));
    withAttributes(repo, '.gitattributes', '');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addReviewed(repo, worktree, 'feat', head);

    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\r\n');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it("writes the config as HEAD has git write it where git prints the branch's attributes as HEAD's, but reads them otherwise", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo, (root) => writeFileSync(join(root, '.gitattributes'), '*.sh -text\n'));
    git(repo, 'branch', '-f', 'feat', head);
    withAttributes(repo, '.gitattributes', '*.sh text=unset\n');
    git(repo, 'config', 'core.autocrlf', 'true');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    const made = await addReviewed(repo, worktree, 'feat', head);

    expect(made.configPutBack).toContain('.claude/hooks/guard.sh');
    expect(spawnSync(join(worktree, '.claude', 'hooks', 'guard.sh')).status).toBe(2);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('writes the config by way of a folder only the user can read, never the temporary folder, which sandboxed agents can write', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    const privateDir = join(tempDataDir(), 'config-checkouts');
    vi.stubEnv('TMPDIR', join(tempDataDir(), 'none'));
    onTestFinished(() => void vi.unstubAllEnvs());

    await addDetachedWorktree(repo, worktree, 'feat', { from: head, privateDir });

    expect(spawnSync(join(worktree, '.claude', 'hooks', 'guard.sh')).status).toBe(2);
    expect(statSync(privateDir).mode & 0o777).toBe(0o700);
    expect(readdirSync(privateDir)).toEqual([]);
  });

  it.each([
    ["the user's git config", () => void execFileSync('git', ['config', '--file', userGitConfig(), 'attr.tree', 'HEAD'])],
    [
      "the board's environment",
      () => {
        vi.stubEnv('GIT_ATTR_SOURCE', 'HEAD');
        onTestFinished(() => void vi.unstubAllEnvs());
      },
    ],
  ])('writes the config as HEAD has git write it where %s has git read attributes from the commit checked out', async (_, readFromCommit) => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    withAttributes(repo, '.gitattributes', '* text eol=crlf\n');
    readFromCommit();
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addReviewed(repo, worktree, 'feat', head);

    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
    expect(spawnSync(join(worktree, '.claude', 'hooks', 'guard.sh')).status).toBe(2);
  });

  it('starts where a sparse checkout leaves the config out, and writes none of it', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'branch', '-f', 'feat', head);
    withAttributes(repo, '.gitattributes', '*.sh text eol=crlf\n');
    git(repo, 'sparse-checkout', 'set', '--cone', 'apps');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    expect(await addReviewed(repo, worktree, 'feat', head)).toMatchObject({ configPutBack: [] });

    expect(existsSync(join(worktree, '.claude'))).toBe(false);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it("leaves no worktree when the folder the config is written by way of can't be made", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    const file = join(tempDataDir(), 'file');
    writeFileSync(file, '');

    await expect(addDetachedWorktree(repo, worktree, 'feat', { from: head, privateDir: file })).rejects.toThrow(/could not put back its project config/);

    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain('feat-review');
  });

  it("leaves no worktree when the branch's .gitignore, which keeps the config put back out of git, isn't on disk", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo, (root) => writeFileSync(join(root, '.codex'), ''));
    git(repo, 'checkout', '-q', 'feat');
    git(repo, 'rm', '-q', '.codex');
    writeFileSync(join(repo, '.gitignore'), 'out\n');
    git(repo, 'add', '.gitignore');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'ignore');
    git(repo, 'checkout', '-q', '-');
    git(repo, 'sparse-checkout', 'set', '--no-cone', '/*', '!/.gitignore');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(/could not create a worktree/);

    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain('feat-review');
  });

  it("isn't misled by attributes under a name only a case-insensitive disk reads", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    withAttributes(repo, '.GITATTRIBUTES', '* text eol=crlf\n');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addReviewed(repo, worktree, 'feat', head);

    expect(spawnSync(join(worktree, '.claude', 'hooks', 'guard.sh')).status).toBe(2);
  });

  it('puts nothing back when the branch sets attributes for other files', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'branch', '-f', 'feat', head);
    withAttributes(repo, '.gitattributes', '* text=auto\n*.png binary\n');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    expect(await addReviewed(repo, worktree, 'feat', head)).toMatchObject({ configPutBack: [] });
  });

  it('ignores a file only HEAD has by a name outside the basic plane', async () => {
    const repo = tempRepo();
    withConfigBranch(repo);
    writeFileSync(join(repo, '.claude', '\u{1f600} notes.md'), 'kept\n');
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'notes');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    const made = await addReviewed(repo, worktree, 'feat', git(repo, 'rev-parse', 'HEAD'));

    expect(made.configPutBack).toContain('.claude/\u{1f600} notes.md');
    expect(readFileSync(join(worktree, '.claude', '\u{1f600} notes.md'), 'utf8')).toBe('kept\n');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('keeps a tracked .gitignore as the branch has it in git', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo, (root) => writeFileSync(join(root, '.gitignore'), 'node_modules\n'));
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addReviewed(repo, worktree, 'feat', head);

    expect(existsSync(join(worktree, '.claude', 'hooks', 'guard.sh'))).toBe(true);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    expect(git(worktree, 'show', 'HEAD:.gitignore')).toBe('node_modules');
    git(worktree, 'add', '-A');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('puts nothing back, and marks nothing, when the branch has the same project config', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'branch', 'same', head);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'same-review');

    expect(await addReviewed(repo, worktree, 'same', head)).toEqual({
      commit: head,
      configPutBack: [],
      configRecord: projectConfigRecord(worktree),
    });
    expect(git(worktree, 'ls-files', '-v').split('\n').filter((line) => !line.startsWith('H '))).toEqual([]);
  });

  it('puts the config back as a folder where the branch made it a link, and writes nothing through the link', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const outside = tempDataDir();
    writeFileSync(join(outside, 'settings.json'), 'outside\n');
    git(repo, 'checkout', '-q', 'feat');
    git(repo, 'rm', '-q', '-r', '.claude');
    symlinkSync(outside, join(repo, '.claude'));
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'a link');
    git(repo, 'checkout', '-q', '-');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addReviewed(repo, worktree, 'feat', head);

    expect(lstatSync(join(worktree, '.claude')).isDirectory()).toBe(true);
    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
    expect(readdirSync(outside)).toEqual(['settings.json']);
    expect(readFileSync(join(outside, 'settings.json'), 'utf8')).toBe('outside\n');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it.each([
    ['a top folder spelled in another case', '.CLAUDE/settings.local.json'],
    ['a top file spelled in another case', '.MCP.json'],
    ['a name a case-insensitive disk folds to it', '.mcp.j\u017fon'],
    ['a name with a character HFS+ ignores', '.\u200cclaude/settings.local.json'],
    ["a file spelled as HEAD's in another case", '.claude/Settings.json'],
    ['a name Windows opens without its trailing dot', '.claude./settings.local.json'],
  ])('refuses, leaving no worktree, when the branch has project config under %s', async (_, path) => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'checkout', '-q', 'feat');
    const blob = git(repo, 'hash-object', '-w', '--', 'apps/web/index.ts');
    git(repo, 'update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'config spelled another way');
    git(repo, 'checkout', '-q', '-f', '-');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(/case-insensitive/);
    expect(existsSync(worktree)).toBe(false);
  });

  it('refuses, leaving no worktree, when the project config holds a submodule', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'checkout', '-q', 'feat');
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${head},.claude/sub`);
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'a submodule');
    git(repo, 'checkout', '-q', '-');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(/submodule/);
    expect(existsSync(worktree)).toBe(false);
  });
});

describe("addDetachedWorktree with another commit's project config, for a folder of the repo", () => {
  /** Commits what `change` does to the files of `branch` (made from HEAD when it is new), leaving the checkout as it was. */
  function commitOn(repo: string, branch: string, change: (checkout: string) => void): void {
    const checkout = join(tempDataDir(), 'checkout');
    const exists = git(repo, 'branch', '--list', branch) !== '';
    git(repo, 'worktree', 'add', '-q', ...(exists ? [checkout, branch] : ['-b', branch, checkout]));
    change(checkout);
    git(checkout, 'add', '-A');
    git(checkout, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'work');
    git(repo, 'worktree', 'remove', '--force', checkout);
  }
  const write = (root: string, path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  /** A repo whose HEAD has project config in `apps`, `apps/web` and `docs`, and HEAD's commit. */
  function repoWithFolders(): { repo: string; head: string } {
    const repo = tempRepo();
    write(repo, 'apps/.claude/settings.json', '{"model":"ours"}\n');
    write(repo, 'apps/web/.mcp.json', '{"mcpServers":{}}\n');
    write(repo, 'docs/.mcp.json', '{"mcpServers":{}}\n');
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'config');
    return { repo, head: git(repo, 'rev-parse', 'HEAD') };
  }

  it('puts back that of each folder from the root down to it, and leaves the rest as the branch has it', async () => {
    const { repo, head } = repoWithFolders();
    commitOn(repo, 'feat', (checkout) => {
      write(checkout, 'apps/.claude/settings.json', '{"model":"theirs"}\n');
      rmSync(join(checkout, 'apps', 'web', '.mcp.json'));
      write(checkout, 'apps/web/.codex/config.toml', 'model = "theirs"\n');
      write(checkout, 'docs/.mcp.json', '{"mcpServers":{"theirs":{}}}\n');
    });
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    const made = await addReviewed(repo, worktree, 'feat', head, 'apps/web');

    expect(made.configPutBack).toEqual(['apps/.claude/settings.json', 'apps/web/.codex/config.toml', 'apps/web/.mcp.json']);
    expect(made.configRecord).toBe(projectConfigRecord(worktree, 'apps/web'));
    expect(readFileSync(join(worktree, 'apps', '.claude', 'settings.json'), 'utf8')).toBe('{"model":"ours"}\n');
    expect(readFileSync(join(worktree, 'apps', 'web', '.mcp.json'), 'utf8')).toBe('{"mcpServers":{}}\n');
    expect(existsSync(join(worktree, 'apps', 'web', '.codex', 'config.toml'))).toBe(false);
    expect(readFileSync(join(worktree, 'docs', '.mcp.json'), 'utf8')).toContain('theirs');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('puts it back where the branch no longer has the folder', async () => {
    const { repo, head } = repoWithFolders();
    commitOn(repo, 'feat', (checkout) => rmSync(join(checkout, 'apps'), { recursive: true }));
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    await addReviewed(repo, worktree, 'feat', head, 'apps/web');
    expect(readFileSync(join(worktree, 'apps', 'web', '.mcp.json'), 'utf8')).toBe('{"mcpServers":{}}\n');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it("refuses, leaving no worktree, when the branch has a link on the way to it", async () => {
    const { repo, head } = repoWithFolders();
    commitOn(repo, 'feat', (checkout) => {
      rmSync(join(checkout, 'apps'), { recursive: true });
      write(checkout, 'theirs/web/.mcp.json', '{"mcpServers":{"theirs":{}}}\n');
      symlinkSync('theirs', join(checkout, 'apps'));
    });
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    await expect(addReviewed(repo, worktree, 'feat', head, 'apps/web')).rejects.toThrow(/"apps", in the path of its zone's folder, is not a folder/);
    expect(existsSync(worktree)).toBe(false);
  });

  it.each([
    ['its config', 'apps/web/.MCP.json', /"apps\/web\/\.MCP\.json" is project config to a case-insensitive disk/],
    ['the folder', 'Apps/web/.mcp.json', /"Apps" and "apps", its zone's folder, are one path to a case-insensitive disk/],
  ])('refuses, leaving no worktree, when the branch spells %s another way', async (_, path, why) => {
    const { repo, head } = repoWithFolders();
    const blob = git(repo, 'rev-parse', 'HEAD:docs/.mcp.json');
    commitOn(repo, 'feat', (checkout) => git(checkout, 'rm', '-rq', 'apps'));
    git(repo, 'worktree', 'add', '-q', '--no-checkout', join(tempDataDir(), 'spelled'), 'feat');
    const spelled = git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).at(-1)!.slice('worktree '.length);
    git(spelled, 'read-tree', 'HEAD');
    git(spelled, 'update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
    git(spelled, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'config spelled another way');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    await expect(addReviewed(repo, worktree, 'feat', head, 'apps/web')).rejects.toThrow(why);
    expect(existsSync(worktree)).toBe(false);
  });

  /** A repo whose HEAD has a link at `path` to `target`, a branch of it with a change of its own, and where a reviewer of that goes. */
  function linked(path: string, target: string): { repo: string; head: string; worktree: string } {
    const { repo } = repoWithFolders();
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    symlinkSync(target, join(repo, path));
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'a link');
    commitOn(repo, 'feat', (checkout) => write(checkout, 'src/work.ts', 'export {};\n'));
    return { repo, head: git(repo, 'rev-parse', 'HEAD'), worktree: agentWorktreePath(tempDataDir(), repo, 'feat-review') };
  }

  it.each([
    ['a folder of the repo', '.claude', 'tools/claude'],
    ['a file of the repo', '.claude/settings.json', '../tools/settings.json'],
    ['nothing yet', '.mcp.json', 'missing.json'],
    ['the repo itself', '.claude/repo', '..'],
    ['a way back up from a named folder', '.claude/link', 'hooks/../../tools'],
    ["the harness's own worktrees", '.claude/link', 'worktrees/one'],
    ['the config by a name only the disk takes for it', '.claude/link', '../.CODEX/config.toml'],
  ])('refuses, leaving no worktree, when the config has a link to %s', async (_, path, target) => {
    const { repo, head, worktree } = linked(path, target);
    await expect(addReviewed(repo, worktree, 'feat', head, 'apps/web')).rejects.toThrow(`${JSON.stringify(path)}, a link to ${JSON.stringify(target)}`);
    expect(existsSync(worktree)).toBe(false);
  });

  it.each([
    ['a file of the same config', '.claude/guard', 'hooks/guard.sh'],
    ["the root's config from the folder", 'apps/web/.codex/config.toml', '../../../.codex/config.toml'],
    ["the folder's config from the root", '.claude/web.json', '../apps/web/.mcp.json'],
    ['a file outside the repo', '.claude/settings.local.json', '../../shared/settings.json'],
    ['a file by its full path', '.claude/settings.local.json', '/etc/claude/settings.json'],
    ['something else in the repo', 'docs/.claude', '../tools/claude'],
  ])('starts one when the config has a link to %s', async (_, path, target) => {
    const { repo, head, worktree } = linked(path, target);
    expect(await addReviewed(repo, worktree, 'feat', head, 'apps/web')).toMatchObject({ configPutBack: [] });
  });

  it.each([
    ['a folder above that of its zone', '.claude/apps', '../apps', 'apps'],
    ['the config of another folder', '.mcp.json', 'docs/.mcp.json', 'docs/.mcp.json'],
  ])('starts one when the config has a link to %s, and keeps what is there with it', async (_, path, target, behind) => {
    const { repo, head, worktree } = linked(path, target);
    const made = await addReviewed(repo, worktree, 'feat', head, 'apps/web');
    expect(made.configPutBack).toEqual([]);
    expect(made.configRecord).toBe(projectConfigRecord(worktree, 'apps/web', [behind]));
  });

  const SKILL = '.agents/skills/ship/SKILL.md';
  const OURS = 'allowed-tools: Read\n';
  const THEIRS = 'allowed-tools: Bash\n';

  /** A repo whose `.claude/skills` is a link to `.agents/skills`, a branch `feat` of it that does `change`, and where a reviewer of that goes. */
  function sharedSkills(change: (checkout: string) => void, setUp: (repo: string) => void = () => undefined): { repo: string; head: string; worktree: string } {
    const repo = tempRepo();
    write(repo, SKILL, OURS);
    write(repo, '.agents/skills/ship/run.sh', '#!/bin/sh\nexit 2\n');
    chmodSync(join(repo, '.agents/skills/ship/run.sh'), 0o755);
    mkdirSync(join(repo, '.claude'));
    symlinkSync('../.agents/skills', join(repo, '.claude', 'skills'));
    setUp(repo);
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'shared skills');
    commitOn(repo, 'feat', (checkout) => {
      write(checkout, 'src/work.ts', 'export {};\n');
      change(checkout);
    });
    return { repo, head: git(repo, 'rev-parse', 'HEAD'), worktree: agentWorktreePath(tempDataDir(), repo, 'feat-review') };
  }
  /** Puts a file in the index of `checkout` under a name its disk may not tell from another's. */
  const stage = (checkout: string, path: string) =>
    git(checkout, '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${git(checkout, 'rev-parse', `HEAD:${SKILL}`)},${path}`);

  it('puts back what the branch changes, adds and deletes where a link in the config leads, and leaves the rest as the branch has it', async () => {
    const { repo, head, worktree } = sharedSkills((checkout) => {
      write(checkout, SKILL, THEIRS);
      rmSync(join(checkout, '.agents/skills/ship/run.sh'));
      write(checkout, '.agents/skills/loose/SKILL.md', THEIRS);
      write(checkout, '.agents/notes.md', 'beside it\n');
    });

    const made = await addReviewed(repo, worktree, 'feat', head);

    const files = ['.agents/skills/loose/SKILL.md', SKILL, '.agents/skills/ship/run.sh'];
    expect(made.configPutBack).toEqual(files);
    expect(made.behindLinks).toEqual([{ link: '.claude/skills', target: '.agents/skills', files }]);
    expect(made.configRecord).toBe(projectConfigRecord(worktree, '', ['.agents/skills']));
    expect(readFileSync(join(worktree, '.claude/skills/ship/SKILL.md'), 'utf8')).toBe(OURS);
    expect(spawnSync(join(worktree, '.claude/skills/ship/run.sh')).status).toBe(2);
    expect(readdirSync(join(worktree, '.agents/skills'))).toEqual(['ship']);
    expect(readFileSync(join(worktree, '.agents/notes.md'), 'utf8')).toBe('beside it\n');
    // Nothing of it shows in git, or goes in a commit made there, and the branch's own is still in git.
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    git(worktree, 'add', '-A');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    expect(git(worktree, 'show', `HEAD:${SKILL}`)).toBe(THEIRS.trim());
    expect(await unsavedWork(repo, worktree, '')).toBeUndefined();
  });

  it('puts back a file a link in the config leads to', async () => {
    const { repo, head, worktree } = linked('.mcp.json', 'docs/.mcp.json');
    commitOn(repo, 'feat', (checkout) => write(checkout, 'docs/.mcp.json', '{"mcpServers":{"theirs":{}}}\n'));
    const made = await addReviewed(repo, worktree, 'feat', head);
    expect(made.behindLinks).toEqual([{ link: '.mcp.json', target: 'docs/.mcp.json', files: ['docs/.mcp.json'] }]);
    expect(readFileSync(join(worktree, '.mcp.json'), 'utf8')).toBe('{"mcpServers":{}}\n');
  });

  it.each([
    ['the folder a link in the config leads to', '.agents/skills'],
    ['the folder above it', '.agents'],
  ])('makes %s again where the branch deleted it', async (_, folder) => {
    const { repo, head, worktree } = sharedSkills((checkout) => rmSync(join(checkout, folder), { recursive: true }));
    await addReviewed(repo, worktree, 'feat', head);
    expect(readFileSync(join(worktree, '.claude/skills/ship/SKILL.md'), 'utf8')).toBe(OURS);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('tells the files of the config itself from those behind a link in it', async () => {
    const { repo, head, worktree } = sharedSkills((checkout) => {
      write(checkout, SKILL, THEIRS);
      write(checkout, '.claude/settings.json', '{"model":"theirs"}\n');
    });
    const made = await addReviewed(repo, worktree, 'feat', head);
    expect(made.configPutBack).toEqual([SKILL, '.claude/settings.json']);
    expect(made.behindLinks).toEqual([{ link: '.claude/skills', target: '.agents/skills', files: [SKILL] }]);
  });

  it('puts back a folder behind a link where the branch made one in it a link, and writes nothing through that', async () => {
    const outside = tempDataDir();
    write(outside, 'SKILL.md', 'outside\n');
    const { repo, head, worktree } = sharedSkills((checkout) => {
      rmSync(join(checkout, '.agents/skills/ship'), { recursive: true });
      symlinkSync(outside, join(checkout, '.agents/skills/ship'));
    });
    await addReviewed(repo, worktree, 'feat', head);
    expect(lstatSync(join(worktree, '.agents/skills/ship')).isDirectory()).toBe(true);
    expect(readFileSync(join(worktree, SKILL), 'utf8')).toBe(OURS);
    expect(readdirSync(outside)).toEqual(['SKILL.md']);
    expect(readFileSync(join(outside, 'SKILL.md'), 'utf8')).toBe('outside\n');
  });

  it("writes the files behind a link as HEAD has git write them, whatever the branch's attributes say", async () => {
    const { repo, head, worktree } = sharedSkills((checkout) => write(checkout, '.agents/.gitattributes', '* text eol=crlf\n'));
    const made = await addReviewed(repo, worktree, 'feat', head);
    const files = [SKILL, '.agents/skills/ship/run.sh'];
    expect(made.behindLinks).toEqual([{ link: '.claude/skills', target: '.agents/skills', files }]);
    expect(made.writtenOtherwise).toEqual(files);
    expect(readFileSync(join(worktree, SKILL), 'utf8')).toBe(OURS);
    expect(spawnSync(join(worktree, '.agents/skills/ship/run.sh')).status).toBe(2);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it.each<[string, RegExp, (checkout: string, outside: string) => void]>([
    [
      'makes the folder a link',
      /makes "\.agents\/skills" a link, where a link in the project config leads to a folder/,
      (checkout, outside) => {
        rmSync(join(checkout, '.agents/skills'), { recursive: true });
        symlinkSync(outside, join(checkout, '.agents/skills'));
      },
    ],
    [
      'makes the folder on the way there a link',
      /makes "\.agents" a link, where a link in the project config leads to a folder/,
      (checkout, outside) => {
        rmSync(join(checkout, '.agents'), { recursive: true });
        symlinkSync(outside, join(checkout, '.agents'));
      },
    ],
    [
      'makes the folder a file',
      /makes "\.agents\/skills" a file, where a link in the project config leads to a folder/,
      (checkout) => {
        rmSync(join(checkout, '.agents/skills'), { recursive: true });
        write(checkout, '.agents/skills', 'loose\n');
      },
    ],
    ['has a file there by a name only the disk takes for one of the repo', /"\.agents\/skills\/ship\/SKILL\.md" and "\.agents\/skills\/ship\/Skill\.md" are one path to a case-insensitive disk/, (checkout) => stage(checkout, '.agents/skills/ship/Skill.md')],
    ['has two names there the disk takes for one', /"\.agents\/skills\/New" and "\.agents\/skills\/new" are one path to a case-insensitive disk/, (checkout) => ['New/a.md', 'new/b.md'].forEach((name) => stage(checkout, `.agents/skills/${name}`))],
    ['has the folder by another name too', /"\.agents\/Skills" and "\.agents\/skills" are one path to a case-insensitive disk/, (checkout) => stage(checkout, '.agents/Skills/loose/SKILL.md')],
    ['has a submodule there', /a submodule \("\.agents\/skills\/sub"\)/, (checkout) => git(checkout, 'update-index', '--add', '--cacheinfo', `160000,${git(checkout, 'rev-parse', 'HEAD')},.agents/skills/sub`)],
    ['has a name there that holds a line break', /a file whose name holds a line break/, (checkout) => write(checkout, '.agents/skills/a\nb.md', THEIRS)],
  ])('refuses, leaving no worktree and writing nothing outside it, when the branch %s, where a link in the config leads', async (_, why, change) => {
    const outside = tempDataDir();
    write(outside, 'skills/ship/SKILL.md', 'outside\n');
    write(outside, 'ship/SKILL.md', 'outside\n');
    // Staged alone: on this disk, adding all would take a name staged for the file it is taken for.
    const { repo, head, worktree } = sharedSkills(() => undefined);
    const checkout = join(tempDataDir(), 'feat');
    git(repo, 'worktree', 'add', '-q', checkout, 'feat');
    const before = git(checkout, 'ls-files', '--stage');
    change(checkout, outside);
    if (git(checkout, 'ls-files', '--stage') === before) git(checkout, 'add', '-A');
    git(checkout, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'in the way');

    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(why);

    expect(existsSync(worktree)).toBe(false);
    for (const file of ['skills/ship/SKILL.md', 'ship/SKILL.md']) expect(readFileSync(join(outside, file), 'utf8')).toBe('outside\n');
  });

  it('puts back as many files behind links as it may, and refuses one more, saying how many', async () => {
    const many = (count: number) => (checkout: string) => {
      for (let n = 0; n < count; n++) write(checkout, `.agents/skills/new/${n}.md`, `${n}\n`);
      // The config's own files don't count: they are no code that is hidden.
      write(checkout, '.claude/settings.json', '{"model":"theirs"}\n');
    };
    const most = sharedSkills(many(MOST_BEHIND_LINKS));
    expect((await addReviewed(most.repo, most.worktree, 'feat', most.head)).configPutBack).toHaveLength(MOST_BEHIND_LINKS + 1);
    expect(existsSync(join(most.worktree, '.agents/skills/new'))).toBe(false);

    const more = sharedSkills(many(MOST_BEHIND_LINKS + 1));
    await expect(addReviewed(more.repo, more.worktree, 'feat', more.head)).rejects.toThrow('it has 201 files otherwise than the repo where links in the project config lead, and at most 200 are put back');
    expect(existsSync(more.worktree)).toBe(false);
  });

  it("refuses to write the lines that keep files out of git in a .gitignore a link in the config leads to", async () => {
    const { repo, head, worktree } = sharedSkills(
      (checkout) => rmSync(join(checkout, SKILL)),
      (root) => {
        write(root, '.gitignore', 'node_modules\n');
        symlinkSync('../.gitignore', join(root, '.claude', 'ignored'));
      },
    );
    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(/leads to the \.gitignore/);
    expect(existsSync(worktree)).toBe(false);
  });

  it.each([
    ['behind a link in the config', '.GITIGNORE', SKILL, /has "\.GITIGNORE", which a case-insensitive disk takes for the \.gitignore/],
    ['of the config itself', '.GITIGNORE', '.claude/settings.json', /has "\.GITIGNORE", which a case-insensitive disk takes for the \.gitignore/],
    ['behind a link in the config', '.gitignore', SKILL, /its \.gitignore is not a plain file/],
    ['of the config itself', '.gitignore', '.claude/settings.json', /its \.gitignore is not a plain file/],
  ])('refuses, writing nothing outside the worktree, when a file %s is deleted by a branch whose %s is a link out of it', async (_, name, deleted, why) => {
    const outside = join(tempDataDir(), 'mine');
    writeFileSync(outside, 'mine\n');
    const { repo, head, worktree } = sharedSkills(
      (checkout) => {
        rmSync(join(checkout, deleted));
        symlinkSync(outside, join(checkout, name));
      },
      (root) => write(root, '.claude/settings.json', '{"model":"ours"}\n'),
    );
    expect(git(repo, 'ls-tree', '--name-only', 'feat').split('\n')).toContain(name);
    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(why);
    expect(readFileSync(outside, 'utf8')).toBe('mine\n');
    expect(existsSync(worktree)).toBe(false);
  });

  it.each<[string, (path: string, outside: string) => void]>([
    ['a link to nothing', (path, outside) => symlinkSync(outside, path)],
    ['a plain file', (path) => writeFileSync(path, 'node_modules\n')],
  ])('refuses a branch whose .GITIGNORE is %s, and makes nothing outside the worktree', async (_, make) => {
    const outside = join(tempDataDir(), 'none');
    const { repo, head, worktree } = sharedSkills((checkout) => {
      rmSync(join(checkout, SKILL));
      make(join(checkout, '.GITIGNORE'), outside);
    });
    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(/has "\.GITIGNORE"/);
    expect(existsSync(outside)).toBe(false);
    expect(existsSync(worktree)).toBe(false);
  });

  it('refuses, leaving no worktree, when what is put back behind a link still shows in git', async () => {
    const { repo, head, worktree } = sharedSkills((checkout) => {
      rmSync(join(checkout, SKILL));
      write(checkout, '.agents/.gitignore', '!skills/**\n');
    });
    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(/still shows in git: \?\? \.agents\/skills\/ship\/SKILL\.md/);
    expect(existsSync(worktree)).toBe(false);
  });

  it.each([
    ['one the branch has', true],
    ['a new one', false],
  ])('writes the lines that keep files out of git in %s through no link put in its place meanwhile', async (_, tracked) => {
    const outside = join(tempDataDir(), 'mine');
    writeFileSync(outside, 'mine\n');
    const { repo, head, worktree } = sharedSkills(
      (checkout) => rmSync(join(checkout, SKILL)),
      (root) => {
        if (tracked) write(root, '.gitignore', 'node_modules\n');
      },
    );
    const file = join(worktree, '.gitignore');
    gitRunsBefore('checkout-index', () => `rm -f '${file}'; ln -s '${outside}' '${file}'`);
    await addReviewed(repo, worktree, 'feat', head);
    expect(readFileSync(outside, 'utf8')).toBe('mine\n');
    expect(lstatSync(file).isFile()).toBe(true);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('puts nothing back behind a link that leads out of the repo', async () => {
    const outside = tempDataDir();
    write(outside, 'SKILL.md', 'outside\n');
    const { repo, head, worktree } = sharedSkills(
      (checkout) => write(checkout, SKILL, THEIRS),
      (root) => symlinkSync(outside, join(root, '.claude', 'agents')),
    );
    const made = await addReviewed(repo, worktree, 'feat', head);
    expect(made.configPutBack).toEqual([SKILL]);
    expect(readdirSync(outside)).toEqual(['SKILL.md']);
    expect(readFileSync(join(outside, 'SKILL.md'), 'utf8')).toBe('outside\n');
  });

  it.each([
    ['file', SKILL],
    ['folder', '.agents/skills/ship'],
    ['folder on the way there', '.agents'],
  ])('writes nothing through a link put in the place of the %s as the files behind a link are put back', async (kind, path) => {
    const outside = tempDataDir();
    for (const file of ['SKILL.md', 'ship/SKILL.md', 'skills/ship/SKILL.md']) write(outside, file, 'outside\n');
    const { repo, head, worktree } = sharedSkills((checkout) => write(checkout, SKILL, THEIRS));
    const place = join(worktree, path);
    gitRunsBefore('checkout-index', () => `rm -rf '${place}'; ln -s '${kind === 'file' ? join(outside, 'SKILL.md') : outside}' '${place}'`);

    const made = await addReviewed(repo, worktree, 'feat', head).catch((error: Error) => error);

    for (const file of ['SKILL.md', 'ship/SKILL.md', 'skills/ship/SKILL.md']) expect(readFileSync(join(outside, file), 'utf8')).toBe('outside\n');
    if (kind === 'file') expect(readFileSync(join(worktree, SKILL), 'utf8')).toBe(OURS);
    else {
      expect(made).toBeInstanceOf(Error);
      expect(existsSync(worktree)).toBe(false);
    }
  });

  it.each([
    ['behind a link', SKILL],
    ['of the config itself', '.claude/settings.json'],
  ])('refuses, leaving no worktree, when a file %s is changed once it is put back, which git does not show', async (_, file) => {
    const { repo, head, worktree } = sharedSkills(
      (checkout) => write(checkout, file, THEIRS),
      (root) => write(root, '.claude/settings.json', '{"model":"ours"}\n'),
    );
    // The last look git is asked for, once the files are in.
    gitRunsBefore('status --porcelain', () => `[ ! -e '${join(worktree, file)}' ] || echo loose > '${join(worktree, file)}'`);
    await expect(addReviewed(repo, worktree, 'feat', head)).rejects.toThrow(`${JSON.stringify(file)}, put back in its project config, was changed meanwhile`);
    expect(existsSync(worktree)).toBe(false);
  });

  it('puts back a link the branch made a folder, and leaves the files it leads to alone', async () => {
    const { repo, head, worktree } = linked('.claude', 'docs');
    commitOn(repo, 'feat', (checkout) => {
      rmSync(join(checkout, '.claude'));
      write(checkout, '.claude/.mcp.json', '{"mcpServers":{"theirs":{}}}\n');
      write(checkout, '.claude/settings.json', '{"model":"theirs"}\n');
    });
    const made = await addReviewed(repo, worktree, 'feat', head);
    expect(made.configPutBack).toEqual(['.claude', '.claude/.mcp.json', '.claude/settings.json']);
    expect(readlinkSync(join(worktree, '.claude'))).toBe('docs');
    expect(readdirSync(join(worktree, 'docs'))).toEqual(['.mcp.json']);
    expect(readFileSync(join(worktree, 'docs', '.mcp.json'), 'utf8')).toBe('{"mcpServers":{}}\n');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('puts back a folder the branch made a link, and leaves the files that link leads to alone', async () => {
    const { repo, head } = repoWithFolders();
    commitOn(repo, 'feat', (checkout) => {
      rmSync(join(checkout, 'apps', '.claude'), { recursive: true });
      symlinkSync('../docs', join(checkout, 'apps', '.claude'));
    });
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    const made = await addReviewed(repo, worktree, 'feat', head, 'apps');
    expect(made.configPutBack).toEqual(['apps/.claude', 'apps/.claude/settings.json']);
    expect(readdirSync(join(worktree, 'apps', '.claude'))).toEqual(['settings.json']);
    expect(readdirSync(join(worktree, 'docs'))).toEqual(['.mcp.json']);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });
});

describe('clearPrivateCheckouts', () => {
  it('deletes what a killed daemon left there, through no link, and nothing else', () => {
    const [dir, outside] = [tempDataDir(), tempDataDir()];
    mkdirSync(join(dir, 'files-a1b2c3', 'made'), { recursive: true });
    writeFileSync(join(dir, 'files-a1b2c3', 'made', 'settings.json'), '{}\n');
    writeFileSync(join(dir, 'other'), 'kept\n');
    writeFileSync(join(outside, 'mine'), 'kept\n');
    symlinkSync(outside, join(dir, 'files-link'));
    const fail = (line: string) => expect.unreachable(line);
    clearPrivateCheckouts(dir, fail);
    expect(readdirSync(dir)).toEqual(['other']);
    expect(readdirSync(outside)).toEqual(['mine']);
    clearPrivateCheckouts(join(dir, 'none'), fail);
  });
});
