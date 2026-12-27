// A partial clone's git fetches an object it lacks even for a read, with the programs the repo's own config names. An
// agent can write that config, and take an object away, so the board's reads never fetch. What it checks out, merges and
// pushes still can, on a clone the user made partial, once the config is checked.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitCrewBranches } from '../src/crew-branches.ts';
import { changedFiles, filesBetween, restoreWork } from '../src/crew-worktree.ts';
import { checkCheckoutConfig, checkRepoConfig, pushBranch, pushLfsObjects, runGit } from '../src/git.ts';
import { hasRepoInside, unsavedReposInside } from '../src/repos-inside.ts';
import { whyKeepFolder } from '../src/worktree-cleanup.ts';
import { addDetachedWorktree, addWorktree, agentWorktreePath, configSpellingRefusal, localBaseBranch, unsavedWork } from '../src/worktrees.ts';
import { git, gitWritesBefore, repoInside, tempDataDir, tempRepo, userGitConfig } from './helpers.ts';

const AS = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'maintenance.auto=false'];

function commit(repo: string, message: string, files: Record<string, string>): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(repo, file, '..'), { recursive: true });
    writeFileSync(join(repo, file), text);
  }
  git(repo, 'add', '.');
  git(repo, ...AS, 'commit', '--quiet', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

/** An `upload-pack` that only leaves `ran`, which says git went to fetch. */
function marker(): { program: string; ran: string } {
  const ran = join(tempDataDir(), 'upload-pack-ran');
  const program = join(tempDataDir(), 'upload-pack');
  writeFileSync(program, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`);
  chmodSync(program, 0o755);
  return { program, ran };
}

/** Makes `repo` a partial clone the way an agent could, through its config alone, whose fetch runs the program that leaves `ran`. */
function promise(repo: string): string {
  const { program, ran } = marker();
  git(repo, 'config', 'core.repositoryFormatVersion', '1');
  git(repo, 'config', 'extensions.partialClone', 'origin');
  git(repo, 'config', 'remote.origin.url', repo);
  git(repo, 'config', 'remote.origin.promisor', 'true');
  git(repo, 'config', 'remote.origin.uploadpack', program);
  return ran;
}

/** Takes the object `name` out of the repo, whose objects are all loose. */
function lose(repo: string, name: string): void {
  const id = git(repo, 'rev-parse', name);
  renameSync(join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2)), join(tempDataDir(), id));
}

/** A repo of three commits, a file staged since, and `docs/` outside its sparse checkout, as one entry of its index. */
function sparseRepo(): string {
  const repo = tempRepo();
  git(repo, 'branch', '-M', 'main');
  commit(repo, 'second', { 'docs/guide/a.md': 'a\n', 'apps/web/more.ts': 'more\n' });
  commit(repo, 'third', { 'docs/guide/b.md': 'b\n', 'apps/web/more.ts': 'more again\n' });
  git(repo, 'sparse-checkout', 'set', '--cone', '--sparse-index', 'apps');
  writeFileSync(join(repo, 'apps', 'web', 'staged.ts'), 'staged\n');
  git(repo, 'add', 'apps/web/staged.ts');
  return repo;
}

describe("a read never fetches what the repo's config says a remote has", () => {
  it.each<[string, { lost: string; args: string[]; filtersOff?: true }]>([
    ['the status', { lost: 'HEAD:apps/web', args: ['status', '--porcelain'], filtersOff: true }],
    ["the index's files", { lost: 'HEAD:docs', args: ['ls-files', '--stage', '-z'] }],
    ['a diff of names', { lost: 'HEAD~1:apps/web', args: ['diff', '--name-only', '--no-renames', '-z', 'HEAD~1', 'HEAD'] }],
    ['a diff of text', { lost: 'HEAD~1:apps/web/more.ts', args: ['diff', 'HEAD~1', 'HEAD'] }],
    ['a count of commits', { lost: 'HEAD~1', args: ['rev-list', '--count', 'HEAD'] }],
    ['a log', { lost: 'HEAD~1', args: ['log', '--format=%s'] }],
    ['a merge base', { lost: 'HEAD~1', args: ['merge-base', 'HEAD', 'HEAD~2'] }],
    ["a tree's files", { lost: 'HEAD:apps', args: ['ls-tree', '-r', '--name-only', 'HEAD'] }],
    ["an object's kind", { lost: 'HEAD:apps/web/more.ts', args: ['cat-file', '-t', 'HEAD:apps/web/more.ts'] }],
    ['a search of a tree', { lost: 'HEAD:apps/web/more.ts', args: ['grep', 'more', 'HEAD'] }],
    ['a config file in a commit', { lost: 'HEAD:apps/web/more.ts', args: ['config', '--blob', 'HEAD:apps/web/more.ts', '--list'] }],
  ])('%s', async (_, { lost, args, filtersOff }) => {
    const repo = sparseRepo();
    // The name of the lost object, and each commit's, as git must not need it to work them out.
    const ids = args.map((arg) => (/^HEAD/.test(arg) && args[0] !== 'config' ? git(repo, 'rev-parse', arg) : arg));
    lose(repo, lost);
    const ran = promise(repo);
    const read = await runGit(repo, ids, undefined, {}, filtersOff === true ? { repoFiltersOff: true } : {});
    expect(existsSync(ran)).toBe(false);
    expect(read).toMatchObject({ ok: false, stderr: expect.stringMatching(/\S/) });
    // The same read by a git left to itself does fetch, so it is the board's that is held: but never for a commit, which
    // no partial clone lacks.
    expect(() => git(repo, ...ids)).toThrow();
    expect(existsSync(ran)).toBe(!/^HEAD(~\d)?$/.test(lost));
  });

  it('nor when the environment it is given says it may', async () => {
    const repo = sparseRepo();
    lose(repo, 'HEAD:apps/web');
    const ran = promise(repo);
    expect(await runGit(repo, ['status', '--porcelain'], undefined, { GIT_NO_LAZY_FETCH: '0' })).toMatchObject({ ok: false });
    expect(existsSync(ran)).toBe(false);
  });
});

describe('a read that lacks an object says so, never that there is nothing to lose', () => {
  it('for uncommitted changes, and the repos inside a worktree', async () => {
    const repo = sparseRepo();
    lose(repo, 'HEAD:docs');
    lose(repo, 'HEAD:apps/web');
    const ran = promise(repo);
    await expect(changedFiles(repo)).rejects.toThrow(/\S/);
    await expect(hasRepoInside(repo)).rejects.toThrow(/\S/);
    await expect(unsavedReposInside(repo)).rejects.toThrow(/\S/);
    await expect(unsavedWork(repo, repo, 'main')).rejects.toThrow(/^could not check .* for changes: .*\S/s);
    expect(existsSync(ran)).toBe(false);
  });

  it('for a repo inside a worktree', async () => {
    const repo = tempRepo();
    const { path } = repoInside(repo);
    writeFileSync(join(path, 'new.ts'), 'new\n');
    git(path, 'add', 'new.ts');
    lose(path, 'HEAD^{tree}');
    const ran = promise(path);
    expect(await unsavedReposInside(repo)).toEqual([{ path: 'vendor', why: expect.stringMatching(/^could not be checked for changes: .*\S/s) }]);
    expect(existsSync(ran)).toBe(false);
  });

  it('for the commits only its HEAD has', async () => {
    const repo = tempRepo();
    git(repo, 'branch', '-M', 'main');
    git(repo, 'checkout', '--quiet', '--detach');
    commit(repo, 'one', { 'a.ts': 'a\n' });
    commit(repo, 'two', { 'a.ts': 'b\n' });
    lose(repo, 'HEAD~1');
    const ran = promise(repo);
    await expect(unsavedWork(repo, repo, 'main')).rejects.toThrow(/could not check .* for commits no branch has: .*\S/);
    expect(existsSync(ran)).toBe(false);
  });

  it('for the commits only its branch has', async () => {
    const repo = tempRepo();
    git(repo, 'branch', '-M', 'main');
    git(repo, 'checkout', '--quiet', '-b', 'work');
    commit(repo, 'one', { 'a.ts': 'a\n' });
    commit(repo, 'two', { 'a.ts': 'b\n' });
    lose(repo, 'HEAD~1');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    const ran = promise(repo);
    await expect(unsavedWork(repo, join(repo, 'gone'), 'work')).rejects.toThrow(/could not check the branch work for commits no other branch has: .*\S/);
    // One that is gone has nothing to lose.
    expect(await unsavedWork(repo, join(repo, 'gone'), 'never')).toBeUndefined();
    expect(existsSync(ran)).toBe(false);
  });

  it("for a branch whose repo's config git can't read", async () => {
    const repo = tempRepo();
    git(repo, 'branch', '-M', 'main');
    git(repo, 'checkout', '--quiet', '-b', 'work');
    commit(repo, 'one', { 'a.ts': 'a\n' });
    writeFileSync(join(repo, '.git', 'config'), '[core\n');
    await expect(unsavedWork(repo, join(repo, 'gone'), 'work')).rejects.toThrow(/could not check the branch work for commits no other branch has: .*\S/);
  });

  it('for a merged worktree the board would clean up', async () => {
    const repo = tempRepo();
    git(repo, 'branch', '-M', 'main');
    const worktreesDir = tempDataDir();
    const worktree = agentWorktreePath(worktreesDir, repo, 'work');
    await addWorktree(repo, worktree, 'work', 'main');
    const head = commit(worktree, 'one', { 'a.ts': 'a\n' });
    writeFileSync(join(worktree, 'b.ts'), 'b\n');
    git(worktree, 'add', 'b.ts');
    lose(repo, 'work^{tree}');
    const ran = promise(repo);
    const why = await whyKeepFolder({ repoRoot: repo, worktreesDir, worktree, branch: 'work', merged: { commits: [head], head } });
    expect(why).toMatch(/^git could not read it: .*\S/);
    expect(existsSync(ran)).toBe(false);
  });

  it('for the files between two commits, and a base whose project config is checked', async () => {
    const repo = sparseRepo();
    lose(repo, 'HEAD^{tree}');
    const ran = promise(repo);
    await expect(filesBetween(repo, git(repo, 'rev-parse', 'HEAD~1'), git(repo, 'rev-parse', 'HEAD'))).rejects.toThrow(/\S/);
    expect(await configSpellingRefusal(repo, [git(repo, 'rev-parse', 'HEAD')], '')).toMatch(/\S/);
    expect(existsSync(ran)).toBe(false);
  });

  it('for the Git LFS files a push needs', async () => {
    const repo = tempRepo();
    commit(repo, 'attributes', { '.gitattributes': '*.bin filter=lfs\n' });
    lose(repo, 'HEAD:.gitattributes');
    const ran = promise(repo);
    expect(await pushLfsObjects(repo, 'origin', 'HEAD')).toMatchObject({ ok: false, stderr: expect.stringMatching(/could not read .*\.gitattributes/) });
    expect(existsSync(ran)).toBe(false);
  });
});

describe('a clone the user made partial', () => {
  /** A bare repo that serves partial clones, and a clone of it with `filter`, nothing checked out but `main`'s first commit, on top of what `before` commits. */
  function partialClone(filter: string, before: (source: string) => void = () => undefined) {
    const source = tempRepo('source');
    git(source, 'branch', '-M', 'main');
    before(source);
    git(source, 'checkout', '--quiet', '-b', 'api');
    commit(source, 'api', { 'api/index.ts': 'export const api = 1;\n', 'apps/web/index.ts': 'export const web = 2;\n', 'apps/.gitattributes': '*.md merge=union\n' });
    git(source, 'checkout', '--quiet', 'main');
    commit(source, 'main moves on', { 'main.ts': 'export {};\n' });
    const bare = join(tempDataDir(), 'bare.git');
    git(source, 'clone', '--quiet', '--bare', source, bare);
    git(bare, 'config', 'uploadpack.allowFilter', 'true');
    git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const clone = join(tempDataDir(), 'clone');
    git(source, 'clone', '--quiet', `--filter=${filter}`, `file://${bare}`, clone);
    // A server's URL, which the user's own config sends to the folder: the board pushes to no folder the repo's names.
    const url = 'https://example.invalid/acme/web.git';
    git(clone, 'remote', 'set-url', 'origin', url);
    git(clone, 'config', '--file', userGitConfig(), `url.file://${bare}.insteadOf`, url);
    git(clone, 'config', 'user.name', 'Test');
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'config', 'maintenance.auto', 'false');
    return { clone, bare };
  }

  /** How many objects the clone knows it lacks. */
  const lacks = (clone: string, ref: string) => git(clone, 'rev-list', '--objects', '--missing=print', ref).split('\n').filter((line) => line.startsWith('?')).length;

  it.each(['blob:none', 'tree:0'])('still checks out, merges and pushes what it lacks (%s)', async (filter) => {
    const { clone, bare } = partialClone(filter);
    expect(lacks(clone, 'origin/api')).toBeGreaterThan(0);
    // Its project config is read before the branch is made, from files it lacks.
    const checked: (string | undefined)[] = [];
    const check = async (ref: string, _: string, env?: Record<string, string>) => void checked.push(await configSpellingRefusal(clone, [ref], '', env));
    expect(await localBaseBranch(clone, 'origin/api', check)).toBe('api');
    expect(checked).toEqual([undefined]);

    const branches = gitCrewBranches(tempDataDir());
    const crew = await branches.cut(clone, 'main');
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ merged: true, files: ['api/index.ts', 'apps/.gitattributes', 'apps/web/index.ts'] });
    expect(readFileSync(join(crew.worktree, 'api', 'index.ts'), 'utf8')).toBe('export const api = 1;\n');

    expect(await pushBranch(crew.worktree, 'origin', 'HEAD', 'crew')).toMatchObject({ ok: true });
    expect(git(bare, 'rev-parse', 'crew')).toBe(git(crew.worktree, 'rev-parse', 'HEAD'));
  });

  it("puts a reviewer's config back as HEAD has git write it, from a branch whose git attributes it lacks", async () => {
    const { clone, bare } = partialClone('blob:none', (source) => {
      commit(source, 'config', { '.claude/settings.json': '{}\n' });
      git(source, 'checkout', '--quiet', '-b', 'topic');
      commit(source, 'attributes', { '.gitattributes': '*.json text eol=crlf\n' });
      git(source, 'checkout', '--quiet', 'main');
    });
    git(clone, 'branch', '--no-track', 'topic', 'origin/topic');
    expect(lacks(clone, 'topic')).toBeGreaterThan(0);
    const worktree = join(tempDataDir(), 'worktree');

    expect(await addDetachedWorktree(clone, worktree, 'topic', { from: git(clone, 'rev-parse', 'HEAD'), privateDir: tempDataDir() })).toMatchObject({ commit: git(bare, 'rev-parse', 'topic'), configPutBack: ['.claude/settings.json'] });

    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{}\n');
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it('still starts a worktree from a branch whose files it lacks', async () => {
    const { clone } = partialClone('blob:none');
    git(clone, 'branch', '--no-track', 'api', 'origin/api');
    const worktree = join(tempDataDir(), 'worktree');
    expect(await addWorktree(clone, worktree, 'work', 'api')).toBe(true);
    expect(readFileSync(join(worktree, 'api', 'index.ts'), 'utf8')).toBe('export const api = 1;\n');
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it("isn't checked out or merged while the repo's config names what a fetch would run", async () => {
    const { clone } = partialClone('blob:none');
    const { program, ran } = marker();
    git(clone, 'branch', '--no-track', 'api', 'origin/api');
    const branches = gitCrewBranches(tempDataDir());
    const crew = await branches.cut(clone, 'main');
    git(clone, 'config', 'remote.origin.uploadpack', program);
    await expect(addWorktree(clone, join(tempDataDir(), 'worktree'), 'work', 'api')).rejects.toThrow(/remote\.origin\.uploadpack.*partial clone/);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.stringMatching(/remote\.origin\.uploadpack.*partial clone/) });
    expect(existsSync(ran)).toBe(false);
  });

  it("says so when the repo's config came to name an upload-pack as it merged, and leaves no merge half-done", async () => {
    const { clone } = partialClone('blob:none');
    git(clone, 'branch', '--no-track', 'api', 'origin/api');
    const branches = gitCrewBranches(tempDataDir());
    const crew = await branches.cut(clone, 'main');
    gitWritesBefore('merge-tree --write-tree', clone, 'remote.origin.uploadpack', marker().program);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.stringMatching(/came to set remote\.origin\.uploadpack/) });
    expect(existsSync(git(crew.worktree, 'rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD'))).toBe(false);
  });

  it("says so when the repo's config came to name an upload-pack as it checked out", async () => {
    const { clone } = partialClone('blob:none');
    git(clone, 'branch', '--no-track', 'api', 'origin/api');
    gitWritesBefore('reset --quiet --hard', clone, 'remote.origin.uploadpack', marker().program);
    await expect(addWorktree(clone, join(tempDataDir(), 'worktree'), 'work', 'api')).rejects.toThrow(/came to set remote\.origin\.uploadpack.*and the checkout: /);
  });

  it("says so when the repo's config came to name an upload-pack as it put a crew's work back", async () => {
    const { clone } = partialClone('blob:none');
    const { program, ran } = marker();
    gitWritesBefore('restore', clone, 'remote.origin.uploadpack', program);
    await expect(restoreWork(clone, git(clone, 'rev-parse', 'origin/api^{tree}'), git(clone, 'rev-parse', 'HEAD'))).rejects.toThrow(
      /came to set remote\.origin\.uploadpack.*and the restore: git restore failed/,
    );
    expect(existsSync(ran)).toBe(true);
  });

  it("says so when the repo's config came to name an upload-pack as the check read the attributes", async () => {
    const { clone } = partialClone('blob:none');
    const { program, ran } = marker();
    gitWritesBefore('grep', clone, 'remote.origin.uploadpack', program);
    expect(await checkCheckoutConfig(clone, 'merge', { trees: ['origin/api'], worktree: true })).toEqual({
      refused: expect.stringMatching(/came to set remote\.origin\.uploadpack.*and the check: could not read the attributes/),
    });
    expect(existsSync(ran)).toBe(true);
  });
});

describe("a clone the repo's config makes partial after the board's check", () => {
  it('fetches nothing', async () => {
    const repo = sparseRepo();
    const checks = [await checkCheckoutConfig(repo, 'merge', { trees: ['HEAD'], worktree: true }), await checkRepoConfig(repo, 'push', 'origin')];
    lose(repo, 'HEAD~1:apps/web');
    const args = ['diff', '--name-only', git(repo, 'rev-parse', 'HEAD~1'), 'HEAD'];
    const ran = promise(repo);
    for (const checked of checks) {
      if ('refused' in checked) throw new Error(checked.refused);
      expect(await runGit(repo, args, undefined, checked.env)).toMatchObject({ ok: false });
    }
    expect(existsSync(ran)).toBe(false);
  });
});
