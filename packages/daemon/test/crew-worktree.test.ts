// A crew worktree shared by several members, on temporary repos: whose a path is, what changed, a member's files
// committed under its name with no index, and uncommitted work recorded and put back.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  branchHead,
  changedFiles,
  commitPaths,
  editedFiles,
  filesBetween,
  gitSharedWorktree,
  ownerOf,
  ownsPath,
  lostWork,
  recordWork,
  restoreWork,
} from '../src/crew-worktree.ts';
import { COPIED_BYTES, COPIES_BYTES } from '../src/folder-read.ts';
import { throughSymlink } from '../src/repos-inside.ts';
import { git, gitAs, gitRunsBefore, gitWritesBefore, repoInside, tempDataDir, tempRepo, userGitConfig } from './helpers.ts';

/** A repo on `main` with a committer of its own and three committed files beside the template's. */
function crewRepo() {
  const repo = tempRepo();
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'branch', '-M', 'main');
  mkdirSync(join(repo, 'docs'), { recursive: true });
  for (const file of ['docs/outline.md', 'docs/plan.md', 'README.md']) writeFileSync(join(repo, file), `${file}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '--quiet', '-m', 'files');
  return repo;
}

/** How git is told not to look at a file for changes. */
const FLAGS = ['--assume-unchanged', '--skip-worktree'];

/** Whether the disk the tests' repos are on takes names in another case for the same one, as macOS's does. */
const oneCase = [tmpdir().toUpperCase(), tmpdir().toLowerCase()].every((path) => existsSync(path));

/** Whether the disk the tests' repos are on takes `one` and `other` for the same name: it is asked, as each folds letters its own way. */
function oneName(one: string, other: string): boolean {
  const folder = mkdtempSync(join(tmpdir(), 'ab-names-'));
  try {
    mkdirSync(join(folder, one));
    return existsSync(join(folder, other));
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const write = (repo: string, file: string, text: string) => writeFileSync(join(repo, file), text);

/**
 * `crewRepo` with every `.md` file put through filter `evil`, whose clean and smudge programs the repo's own config
 * names, as an agent could from its worktree: the repo and the files each program leaves when it runs.
 */
function filteredCrewRepo(): [repo: string, cleaned: string, smudged: string] {
  const repo = crewRepo();
  write(repo, '.gitattributes', '*.md filter=evil\n');
  git(repo, 'add', '.gitattributes');
  git(repo, 'commit', '--quiet', '-m', 'attributes');
  const [cleaned, smudged] = [join(tempDataDir(), 'cleaned'), join(tempDataDir(), 'smudged')];
  git(repo, 'config', 'filter.evil.clean', `touch '${cleaned}'; cat`);
  git(repo, 'config', 'filter.evil.smudge', `touch '${smudged}'; cat`);
  return [repo, cleaned, smudged];
}

describe('whose a path is', () => {
  it('holds a file equal to a file entry or under a folder entry, case-insensitively', () => {
    expect(ownsPath(['docs/outline.md'], 'Docs/Outline.MD')).toBe(true);
    expect(ownsPath(['docs/outline.md'], 'docs/outline.md.bak')).toBe(false);
    expect(ownsPath(['Mocks/'], 'mocks/a/b.html')).toBe(true);
    expect(ownsPath(['mocks/'], 'mocksmore/b.html')).toBe(false);
    // A file entry names a file, not a folder of that name.
    expect(ownsPath(['mocks'], 'mocks/b.html')).toBe(false);
    expect(ownsPath([], 'a')).toBe(false);
    // A name as macOS spells it, decomposed, is the same name.
    expect(ownsPath(['docs/\u00e9.md'], 'docs/e\u0301.md')).toBe(true);
    expect(ownsPath(['d\u00e9cor/'], 'de\u0301cor/a.md')).toBe(true);
  });

  it("is the member whose writes hold it, or nobody's", () => {
    const sharers = [
      { member: 'designer', writes: ['mocks/', 'docs/outline.md'] },
      { member: 'planner', writes: ['docs/plan.md'] },
    ];
    expect(ownerOf('MOCKS/home.html', sharers)).toBe('designer');
    expect(ownerOf('docs/plan.md', sharers)).toBe('planner');
    expect(ownerOf('README.md', sharers)).toBeNull();
  });
});

describe('what changed in the worktree', () => {
  it("lists modified, deleted, added and untracked files, never ignored ones or the board's own", async () => {
    const repo = crewRepo();
    write(repo, '.gitignore', 'build/\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '--quiet', '-m', 'ignore');
    write(repo, 'docs/outline.md', 'changed\n');
    rmSync(join(repo, 'docs/plan.md'));
    write(repo, 'staged.md', 'new\n');
    git(repo, 'add', 'staged.md');
    mkdirSync(join(repo, 'mocks/deep'), { recursive: true });
    write(repo, 'mocks/deep/a b.html', 'untracked\n');
    write(repo, ' leading space.md', 'odd\n');
    mkdirSync(join(repo, 'build'));
    write(repo, 'build/out.js', 'ignored\n');
    mkdirSync(join(repo, '.agent-board'));
    write(repo, '.agent-board/status.json', '{}\n');
    expect(await changedFiles(repo)).toEqual([' leading space.md', 'docs/outline.md', 'docs/plan.md', 'mocks/deep/a b.html', 'staged.md']);
  });

  it('is nothing in a clean worktree', async () => {
    expect(await changedFiles(crewRepo())).toEqual([]);
  });
});

describe('a path through a symbolic link', () => {
  it('is any existing part of it a link, the path itself included', async () => {
    const repo = crewRepo();
    const outside = tempDataDir();
    symlinkSync(outside, join(repo, 'linked'));
    symlinkSync(join(repo, 'README.md'), join(repo, 'readme-link'));
    expect(await throughSymlink(repo, 'linked/file.md')).toBe(true);
    expect(await throughSymlink(repo, 'readme-link')).toBe(true);
    expect(await throughSymlink(repo, 'docs/outline.md')).toBe(false);
    expect(await throughSymlink(repo, 'missing/folder/file.md')).toBe(false);
  });
});

describe("a member's commit", () => {
  it("commits only the given files, under the member's name, leaving what anyone staged staged", async () => {
    const repo = crewRepo();
    const before = git(repo, 'rev-parse', 'HEAD');
    write(repo, 'docs/outline.md', 'the design\n');
    rmSync(join(repo, 'docs/plan.md'));
    write(repo, 'README.md', 'staged by someone else\n');
    git(repo, 'add', '-A');
    const made = await commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md', 'docs/plan.md'], author: 'designer', message: 'designer: design' });
    expect(made).toEqual({ commit: git(repo, 'rev-parse', 'HEAD') });
    expect(git(repo, 'rev-parse', 'HEAD~1')).toBe(before);
    expect(git(repo, 'log', '-1', '--format=%an|%ae|%cn|%s')).toBe('designer|test@example.com|Test|designer: design');
    expect(git(repo, 'diff-tree', '--no-commit-id', '--name-status', '-r', 'HEAD')).toBe('M\tdocs/outline.md\nD\tdocs/plan.md');
    // The shared index holds the commit's versions of those files, and the other change still staged.
    expect(git(repo, 'status', '--porcelain')).toBe('M  README.md');
    expect(git(repo, 'show', 'HEAD:docs/outline.md')).toBe('the design');
  });

  it("runs no clean filter the repo's own config names, hashing the files or setting the index after", async () => {
    const [repo, cleaned] = filteredCrewRepo();
    write(repo, 'docs/outline.md', 'the design\n');
    const made = await commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md'], author: 'designer', message: 'designer: design' });
    expect(made).toHaveProperty('commit');
    expect(git(repo, 'show', 'HEAD:docs/outline.md')).toBe('the design');
    expect(existsSync(cleaned)).toBe(false);
  });

  it.each(['hash-object -w', 'reset -q'])("runs no filter that comes to be in the repo's config just before %s", async (command) => {
    const [repo, cleaned] = filteredCrewRepo();
    write(repo, 'docs/outline.md', 'the design\n');
    const late = join(tempDataDir(), 'late');
    gitWritesBefore(command, repo, 'filter.evil.process', `touch '${late}'; cat`);
    await commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md'], author: 'designer', message: 'designer: design' });
    expect(git(repo, 'config', '--get', 'filter.evil.process')).toContain(late);
    expect(git(repo, 'show', 'HEAD:docs/outline.md')).toBe('the design');
    expect([cleaned, late].filter((marker) => existsSync(marker))).toEqual([]);
  });

  it.each(['without a commit', 'with one'])('commits the files changed beside an untracked repo inside, %s, which it leaves out', async (commits) => {
    const repo = crewRepo();
    write(repo, 'docs/plan.md', 'mine\n');
    git(repo, 'init', '--quiet', 'docs/nested');
    write(repo, 'docs/nested/a.md', 'its own\n');
    if (commits === 'with one') {
      git(join(repo, 'docs/nested'), 'add', '.');
      gitAs(join(repo, 'docs/nested'), 'commit', '--quiet', '-m', 'Its own');
    }
    const files = await changedFiles(repo);
    expect(files).toEqual(['docs/nested/', 'docs/plan.md']);
    const made = await commitPaths({ worktree: repo, branch: 'main', files, author: 'planner', message: 'planner: plan' });
    expect(made).toHaveProperty('commit');
    expect(git(repo, 'diff-tree', '--no-commit-id', '--name-status', '-r', 'HEAD')).toBe('M\tdocs/plan.md');
    expect(await changedFiles(repo)).toEqual(['docs/nested/']);
  });

  it('commits a new file, and a file made and deleted since adds nothing', async () => {
    const repo = crewRepo();
    write(repo, 'notes.md', 'new\n');
    const made = await commitPaths({ worktree: repo, branch: 'main', files: ['notes.md', 'gone.md'], author: 'planner', message: 'planner: notes' });
    expect(made).toHaveProperty('commit');
    expect(git(repo, 'diff-tree', '--no-commit-id', '--name-status', '-r', 'HEAD')).toBe('A\tnotes.md');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('is nothing when the files match HEAD, or none are given', async () => {
    const repo = crewRepo();
    const head = git(repo, 'rev-parse', 'HEAD');
    expect(await commitPaths({ worktree: repo, branch: 'main', files: ['README.md'], author: 'planner', message: 'm' })).toEqual({ nothing: true });
    expect(await commitPaths({ worktree: repo, branch: 'main', files: [], author: 'planner', message: 'm' })).toEqual({ nothing: true });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('falls back to a board identity in a repo with none of its own', async () => {
    const repo = tempRepo();
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    write(repo, 'apps/web/index.ts', 'export const x = 1;\n');
    const branch = git(repo, 'symbolic-ref', '--short', 'HEAD');
    expect(await commitPaths({ worktree: repo, branch, files: ['apps/web/index.ts'], author: 'designer', message: 'm' })).toHaveProperty('commit');
    expect(git(repo, 'log', '-1', '--format=%an|%ae|%cn|%ce')).toBe('designer|crew@agent-board.test|agent-board|crew@agent-board.test');
  });

  it('refuses a file outside the worktree or through a symbolic link, committing nothing', async () => {
    const repo = crewRepo();
    const head = git(repo, 'rev-parse', 'HEAD');
    const outside = tempDataDir();
    symlinkSync(outside, join(repo, 'linked'));
    write(repo, 'linked/file.md', 'through the link\n');
    write(repo, 'docs/outline.md', 'mine\n');
    for (const file of ['linked/file.md', '../escape.md', '/etc/hosts', 'docs/../README.md', './README.md', 'docs//plan.md', 'docs//', '/', '../', './']) {
      const made = await commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md', file], author: 'designer', message: 'm' });
      expect(made).toHaveProperty('error');
    }
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('fails, saying so, when the branch has moved on from HEAD', async () => {
    const repo = crewRepo();
    // `ahead` is a commit past HEAD, as if another commit landed on it after HEAD was read.
    const ahead = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'ahead');
    git(repo, 'update-ref', 'refs/heads/ahead', ahead);
    write(repo, 'docs/outline.md', 'mine\n');
    const made = await commitPaths({ worktree: repo, branch: 'ahead', files: ['docs/outline.md'], author: 'designer', message: 'm' });
    expect(made).toEqual({ error: expect.stringContaining('moved') });
    expect(git(repo, 'rev-parse', 'ahead')).toBe(ahead);
  });

  it('waits for a lock on the shared index, then gives up naming it', async () => {
    const repo = crewRepo();
    write(repo, 'docs/outline.md', 'mine\n');
    const lock = join(repo, '.git', 'index.lock');
    writeFileSync(lock, '');
    setTimeout(() => rmSync(lock), 120);
    expect(await commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md'], author: 'designer', message: 'm' })).toHaveProperty('commit');
    write(repo, 'docs/outline.md', 'again\n');
    writeFileSync(lock, '');
    expect(await commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md'], author: 'designer', message: 'm' })).toEqual({
      error: "couldn't commit: index.lock is held",
    });
  });

  it('runs one at a time in a worktree, each on the commit before', async () => {
    const repo = crewRepo();
    write(repo, 'docs/outline.md', 'design\n');
    write(repo, 'docs/plan.md', 'plan\n');
    const [design, plan] = await Promise.all([
      commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md'], author: 'designer', message: 'design' }),
      commitPaths({ worktree: repo, branch: 'main', files: ['docs/plan.md'], author: 'planner', message: 'plan' }),
    ]);
    expect(design).toHaveProperty('commit');
    expect(plan).toHaveProperty('commit');
    expect(git(repo, 'log', '--format=%an', '-2')).toBe('planner\ndesigner');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});

describe("a key the repo's own config comes to set as work is put back", () => {
  /**
   * `crewRepo` with uncommitted work recorded and then lost in `m.txt`, whose filter (`mark`, in the user's own config)
   * runs `then` as it smudges, and in `notes.txt`, which `filter=evil` picks.
   */
  async function lostRecordedWork(then = 'true') {
    const repo = crewRepo();
    git(repo, 'config', '--file', userGitConfig(), 'filter.mark.smudge', `${then}; cat`);
    git(repo, 'config', '--file', userGitConfig(), 'filter.mark.clean', 'cat');
    write(repo, '.gitattributes', 'm.txt filter=mark\nnotes.txt filter=evil\n');
    git(repo, 'add', '.gitattributes');
    git(repo, 'commit', '--quiet', '-m', 'attributes');
    const files = ['m.txt', 'notes.txt'];
    for (const file of files) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    for (const file of files) rmSync(join(repo, file));
    return { repo, tree, head };
  }

  it('runs no filter it names after the check', async () => {
    const marker = join(tempDataDir(), 'smudged');
    const { repo, tree, head } = await lostRecordedWork();
    gitWritesBefore('restore', repo, 'filter.evil.smudge', `touch '${marker}'; cat`);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['m.txt', 'notes.txt'] });
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toBe('unsaved\n');
  });

  it('fails, saying so, when the key is one no pin holds', async () => {
    const { repo, tree, head } = await lostRecordedWork('git config filter.unpicked.smudge /bin/evil');
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/came to set filter\.unpicked\.smudge as the board went to put the work back/);
  });
});

describe('recorded work', () => {
  it('is put back after a checkout and a stash wiped it, leaving files new since alone', async () => {
    const repo = crewRepo();
    write(repo, 'docs/outline.md', 'unsaved design\n');
    write(repo, 'mocks.html', 'unsaved mock\n');
    mkdirSync(join(repo, '.agent-board'));
    write(repo, '.agent-board/status.json', '{}\n');
    const statusBefore = git(repo, 'status', '--porcelain');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    expect(git(repo, 'status', '--porcelain')).toBe(statusBefore);

    git(repo, 'checkout', '--', 'docs/outline.md');
    expect((await lostWork(repo, tree, head)).files).toEqual(['docs/outline.md']);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['docs/outline.md'] });
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('unsaved design\n');

    git(repo, 'stash', 'push', '--quiet', '-u', '-m', 'crew-worktree-test');
    expect(existsSync(join(repo, 'mocks.html'))).toBe(false);
    write(repo, 'later.md', 'new since\n');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['docs/outline.md', 'mocks.html'] });
    expect(readFileSync(join(repo, 'mocks.html'), 'utf8')).toBe('unsaved mock\n');
    expect(readFileSync(join(repo, 'later.md'), 'utf8')).toBe('new since\n');
    // The shared index is untouched: the put-back work is uncommitted, not staged.
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('puts nothing back when nothing was lost', async () => {
    const repo = crewRepo();
    write(repo, 'docs/outline.md', 'unsaved\n');
    expect(await restoreWork(repo, await recordWork(repo), git(repo, 'rev-parse', 'HEAD'))).toEqual({ files: [] });
  });

  it("keeps newer work in a file, and a file committed since, over the record's", async () => {
    const repo = crewRepo();
    write(repo, 'docs/outline.md', 'unsaved design\n');
    write(repo, 'docs/plan.md', 'unsaved plan\n');
    rmSync(join(repo, 'README.md'));
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    // Its owner went on with the design; the plan was committed; the readme's deletion is no work to put back.
    write(repo, 'docs/outline.md', 'newer design\n');
    git(repo, 'commit', '--quiet', '-m', 'plan', '--', 'docs/plan.md');
    git(repo, 'checkout', '--', 'README.md');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: [], kept: [{ path: 'README.md', why: 'the record deleted it, and it is back' }, { path: 'docs/outline.md', why: 'it was changed since' }] });
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('newer design\n');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('README.md\n');
    // The plan as committed, with nothing uncommitted left over it.
    expect(git(repo, 'status', '--porcelain')).toMatch(/^M docs\/outline\.md$/);
  });

  it('names a file whose newer text was committed since, and one deleted since, with why each is left', async () => {
    const repo = crewRepo();
    for (const file of ['docs/plan.md', 'docs/outline.md']) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    write(repo, 'docs/plan.md', 'newer\n');
    git(repo, 'commit', '--quiet', '-m', 'plan', '--', 'docs/plan.md');
    rmSync(join(repo, 'docs/outline.md'));
    const kept = [
      { path: 'docs/outline.md', why: 'it was deleted since' },
      { path: 'docs/plan.md', why: 'a commit changed it since' },
    ];
    expect(await lostWork(repo, tree, head)).toEqual({ files: [], kept });
    expect(await restoreWork(repo, tree, head)).toEqual({ files: [], kept });
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('newer\n');
  });

  it('puts back a file whose name git would quote', async () => {
    const repo = crewRepo();
    write(repo, 'docs/é.md', 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    rmSync(join(repo, 'docs/é.md'));
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['docs/é.md'] });
    expect(readFileSync(join(repo, 'docs/é.md'), 'utf8')).toBe('unsaved\n');
  });

  it('is compared with other recorded work, tree to tree', async () => {
    const repo = crewRepo();
    const first = await gitSharedWorktree.record(repo);
    write(repo, 'docs/outline.md', 'unsaved\n');
    rmSync(join(repo, 'docs/plan.md'));
    write(repo, 'mocks.html', 'new\n');
    const second = await gitSharedWorktree.record(repo);
    expect(await gitSharedWorktree.between(repo, first, second)).toEqual(['docs/outline.md', 'docs/plan.md', 'mocks.html']);
    expect(await gitSharedWorktree.between(repo, second, second)).toEqual([]);
  });

  it('puts nothing back through a symbolic link', async () => {
    const repo = crewRepo();
    write(repo, 'docs/outline.md', 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    const outside = tempDataDir();
    rmSync(join(repo, 'docs'), { recursive: true });
    symlinkSync(outside, join(repo, 'docs'));
    expect(await restoreWork(repo, tree, head)).toEqual({ files: [], kept: [{ path: 'docs/outline.md', why: 'it was deleted since' }] });
    expect(readdirSync(outside)).toEqual([]);
  });

  it("is read and recorded without the clean filter the repo's own config names, and never put back through its smudge", async () => {
    const [repo, cleaned, smudged] = filteredCrewRepo();
    // The same size as before, so git must hash the file again to tell it changed.
    write(repo, 'docs/outline.md', 'unsaved design!\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    expect(await changedFiles(repo)).toEqual(['docs/outline.md']);
    const tree = await recordWork(repo);
    expect(existsSync(cleaned)).toBe(false);

    git(repo, '-c', 'filter.evil.clean=', '-c', 'filter.evil.smudge=', 'checkout', '--', 'docs/outline.md');
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/sets filter\.evil\.(clean|smudge).*won't put the work back/);
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('docs/outline.md\n');
    expect([existsSync(cleaned), existsSync(smudged)]).toEqual([false, false]);
  });
});

describe('recorded work where a folder is a link', () => {
  /** `crewRepo`, and a folder outside it with somebody's own `x` and `outline.md`, whose text no object of the repo may hold. */
  function besideOutside() {
    const repo = realpathSync(crewRepo());
    const outside = realpathSync(tempDataDir());
    for (const file of ['x', 'outline.md']) writeFileSync(join(outside, file), 'theirs, and private\n');
    const private_ = git(repo, 'hash-object', '--no-filters', join(outside, 'x'));
    /** Whether the repo has an object with the text of the files outside. */
    const leaked = () => git(repo, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n').includes(private_);
    return { repo, outside, leaked };
  }

  const recorded = (repo: string, tree: string) => git(repo, 'ls-tree', '-r', '--name-only', tree).split('\n');

  it('holds the link, and nothing of a tracked folder it took the place of', async () => {
    const { repo, outside, leaked } = besideOutside();
    rmSync(join(repo, 'docs'), { recursive: true });
    symlinkSync(outside, join(repo, 'docs'));
    const tree = await recordWork(repo);
    expect(leaked()).toBe(false);
    expect(recorded(repo, tree).filter((path) => path.startsWith('docs'))).toEqual(['docs']);
    expect(git(repo, 'cat-file', 'blob', `${tree}:docs`)).toBe(outside);
  });

  it('holds no text from outside for a file the index has under another case of the name of the link', async () => {
    const { repo, outside, leaked } = besideOutside();
    symlinkSync(outside, join(repo, 'zdocs'));
    const blob = git(repo, 'rev-parse', 'HEAD:README.md');
    git(repo, '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},Zdocs/x`);
    git(repo, '-c', 'core.ignorecase=false', 'update-index', '--assume-unchanged', 'Zdocs/x');
    const tree = await recordWork(repo);
    expect(leaked()).toBe(false);
    expect(recorded(repo, tree).filter((path) => /^zdocs/i.test(path))).toEqual(['zdocs']);
  });

  it('holds no text from outside once a commit has brought in both the link and the file', async () => {
    const { repo, outside, leaked } = besideOutside();
    symlinkSync(outside, join(repo, 'zdocs'));
    const blob = git(repo, 'rev-parse', 'HEAD:README.md');
    git(repo, 'add', 'zdocs');
    git(repo, '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},Zdocs/x`);
    git(repo, 'commit', '--quiet', '-m', 'both');
    const tree = await recordWork(repo);
    expect(leaked()).toBe(false);
    expect(recorded(repo, tree).filter((path) => /^zdocs/i.test(path))).toEqual(['zdocs']);
  });

  it('is not made of a commit that names a file above the worktree, as only one written by hand can', async () => {
    const { repo, outside, leaked } = besideOutside();
    const blob = git(repo, 'rev-parse', 'HEAD:README.md');
    const treeOf = (entry: string) => execFileSync('git', ['-C', repo, 'mktree'], { encoding: 'utf8', input: `${entry}\n` }).trim();
    const inner = treeOf(`100644 blob ${blob}\tx`);
    const top = treeOf(`040000 tree ${treeOf(`040000 tree ${inner}\t${basename(outside)}`)}\t..`);
    git(repo, 'update-ref', 'HEAD', git(repo, 'commit-tree', '-p', 'HEAD', '-m', 'above', top));
    await expect(recordWork(repo)).rejects.toThrow(`"../${basename(outside)}/x" isn't a path in the folder`);
    expect(leaked()).toBe(false);
  });

  it.skipIf(oneCase)('holds both the link and the file where the disk tells their names apart', async () => {
    const { repo, outside, leaked } = besideOutside();
    symlinkSync(outside, join(repo, 'zdocs'));
    mkdirSync(join(repo, 'Zdocs'));
    write(repo, 'Zdocs/x', 'ours\n');
    const tree = await recordWork(repo);
    expect(leaked()).toBe(false);
    expect(recorded(repo, tree).filter((path) => /^zdocs/i.test(path))).toEqual(['Zdocs/x', 'zdocs']);
    expect(git(repo, 'cat-file', 'blob', `${tree}:Zdocs/x`)).toBe('ours');
  });

  // The second is the same name to a disk that ignores case, and to no other.
  it.each(['zdocs', ...(oneCase ? ['Zdocs'] : [])])('is the folder alone where %s took the place of the link zdocs, and is put back unless the link is there again', async (made) => {
    const { repo, outside } = besideOutside();
    symlinkSync(outside, join(repo, 'zdocs'));
    git(repo, 'add', 'zdocs');
    git(repo, 'commit', '--quiet', '-m', 'a link');
    const head = git(repo, 'rev-parse', 'HEAD');
    rmSync(join(repo, 'zdocs'));
    mkdirSync(join(repo, made));
    write(repo, `${made}/x`, 'ours\n');
    const tree = await recordWork(repo);
    expect(recorded(repo, tree).filter((path) => /^zdocs/i.test(path))).toEqual([`${made}/x`]);
    rmSync(join(repo, made), { recursive: true });
    git(repo, 'checkout', '--', 'zdocs');
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(`couldn't put the work back: ${made}/x goes through a symbolic link`);
    expect(readFileSync(join(outside, 'x'), 'utf8')).toBe('theirs, and private\n');
    rmSync(join(repo, 'zdocs'));
    await restoreWork(repo, tree, head);
    expect(readFileSync(join(repo, made, 'x'), 'utf8')).toBe('ours\n');
  });

  it('is not committed when the folder became one after the files were checked', async () => {
    const { repo, outside, leaked } = besideOutside();
    write(repo, 'docs/outline.md', 'mine\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const docs = join(repo, 'docs');
    // The first git command after the check of the paths.
    gitRunsBefore('HEAD^{commit}', () => `if [ ! -L '${docs}' ]; then mv '${docs}' '${docs}-was'; ln -s '${outside}' '${docs}'; fi`);
    const commit = await commitPaths({ worktree: repo, branch: 'main', files: ['docs/outline.md'], author: 'designer', message: 'design' });
    expect(commit).toEqual({ error: "couldn't commit: docs/outline.md goes through a symbolic link" });
    expect(leaked()).toBe(false);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });
});

describe('the text recorded for a file', () => {
  const textIn = (repo: string, tree: string, path: string) => execFileSync('git', ['-C', repo, 'cat-file', 'blob', `${tree}:${path}`], { encoding: 'utf8' });

  it("is what the user's own filter and the worktree's attributes make of it, by the file's own path", async () => {
    const repo = crewRepo();
    execFileSync('git', ['config', '--file', userGitConfig(), 'filter.loud.clean', 'tr a-z A-Z']);
    write(repo, 'docs/.gitattributes', '*.md filter=loud\n*.txt text eol=crlf\n');
    write(repo, 'docs/outline.md', 'quiet\n');
    write(repo, 'docs/lines.txt', 'one\r\ntwo\r\n');
    write(repo, 'README.md', 'quiet\n');
    const tree = await recordWork(repo);
    expect(textIn(repo, tree, 'docs/outline.md')).toBe('QUIET\n');
    expect(textIn(repo, tree, 'docs/lines.txt')).toBe('one\ntwo\n');
    expect(textIn(repo, tree, 'README.md')).toBe('quiet\n');
    expect(textIn(repo, tree, 'docs/.gitattributes')).toBe('*.md filter=loud\n*.txt text eol=crlf\n');
  });

  it('is its own whatever its name, and whether it may be run is kept', async () => {
    const repo = crewRepo();
    const names = ['"quoted".md', 'back\\slash.md', 'two\nlines.md', 'ends in a return\r', ' spaced ', '-w', 'é.md', '.agent-board-x/list'];
    mkdirSync(join(repo, '.agent-board-x'));
    names.forEach((name, at) => write(repo, name, `file ${at}\n`));
    chmodSync(join(repo, '-w'), 0o755);
    symlinkSync('two\nlines.md', join(repo, 'a link'));
    const tree = await recordWork(repo);
    names.forEach((name, at) => expect(textIn(repo, tree, name)).toBe(`file ${at}\n`));
    expect(git(repo, 'ls-tree', tree, '--', '-w', 'a link').split('\n').map((line) => line.slice(0, 6))).toEqual(['100755', '120000']);
    expect(textIn(repo, tree, 'a link')).toBe('two\nlines.md');
  });

  it.each([
    ['pipe', 'mkfifo', ['plan.md']],
    // Killed, it leaves the socket's name behind.
    ['socket', process.execPath, ['-e', "require('node:net').createServer().listen('plan.md', () => process.kill(process.pid, 'SIGKILL'))"]],
  ])("is HEAD's where a %s stands in its place, which holds nothing up", async (_, command, args) => {
    const repo = crewRepo();
    rmSync(join(repo, 'docs/plan.md'));
    spawnSync(command, args, { cwd: join(repo, 'docs') });
    expect(statSync(join(repo, 'docs/plan.md')).isFile()).toBe(false);
    write(repo, 'README.md', 'unsaved\n');
    const tree = await recordWork(repo);
    expect(textIn(repo, tree, 'docs/plan.md')).toBe('docs/plan.md\n');
    expect(textIn(repo, tree, 'README.md')).toBe('unsaved\n');
  });

  it.each([
    ['small', 1],
    ['large', COPIED_BYTES],
  ])('is what git makes of it by its path, for a %s one', async (_, bytes) => {
    const repo = crewRepo();
    const config = userGitConfig();
    git(repo, 'config', '--file', config, 'filter.loud.clean', 'tr a-z A-Z; echo %f');
    git(repo, 'config', '--file', config, 'filter.loud.required', 'true');
    write(repo, '.gitattributes', '*.loud filter=loud\n*.txt text eol=crlf\n*.id ident\n*.utf16 text working-tree-encoding=UTF-16LE\n');
    write(repo, 'docs/.gitattributes', '*.raw -text\n*.txt filter=loud\n');
    const files = ['a.loud', 'a.txt', 'a.id', 'a.utf16', 'docs/a.txt', 'docs/a.raw', 'docs/a b.loud'];
    const text = 'one line $Id: 1234 $\r\n'.repeat(Math.ceil(bytes / 23) + 1);
    for (const file of files) writeFileSync(join(repo, file), text, file.endsWith('16') ? 'utf16le' : 'utf8');
    const tree = await recordWork(repo);
    const ids = (of: (file: string) => string) => files.map((file) => [file, of(file)]);
    expect(ids((file) => git(repo, 'rev-parse', `${tree}:${file}`))).toEqual(ids((file) => git(repo, 'hash-object', '--', file)));
  });

  it("is its own, large as it is, where the repo's own config names a filter for it", async () => {
    const [repo, cleaned] = filteredCrewRepo();
    writeFileSync(join(repo, 'large.md'), 'x'.repeat(COPIED_BYTES + 1));
    const tree = await recordWork(repo);
    expect(git(repo, 'cat-file', '-s', `${tree}:large.md`)).toBe(String(COPIED_BYTES + 1));
    expect(existsSync(cleaned)).toBe(false);
  });

});

/** The two ways a file's text gets into the object store: each makes a tree or a commit that holds `files`, or throws what the board says. */
const WAYS: [string, (repo: string, files: string[]) => Promise<string>][] = [
  ['recorded', (repo) => recordWork(repo)],
  [
    'committed',
    async (repo, files) => {
      const made = await commitPaths({ worktree: repo, branch: 'main', files, author: 'Maker', message: 'files' });
      if (!('commit' in made)) throw new Error('error' in made ? made.error : 'nothing to commit');
      return made.commit;
    },
  ],
];

const SIZES: [string, number][] = [
  ['small', 1],
  ['large', COPIED_BYTES],
];

describe.each(WAYS)('a file as it is %s', (_, save) => {
  const textIn = (repo: string, from: string, file: string) => execFileSync('git', ['-C', repo, 'cat-file', 'blob', `${from}:${file}`], { encoding: 'utf8', maxBuffer: 4 * COPIED_BYTES });
  const lines = (line: string, bytes: number) => line.repeat(Math.ceil(bytes / line.length) + 1);
  const userSets = (repo: string, key: string, value: string) => git(repo, 'config', '--file', userGitConfig(), key, value);

  it.each(SIZES)("is made by a user's filter given by its path in the worktree, that reads a file there: a %s one", async (_, bytes) => {
    const repo = crewRepo();
    mkdirSync(join(repo, 'tools'));
    write(repo, 'tools/words', 's/pw/hidden/\n');
    write(repo, 'tools/hide.sh', '#!/bin/sh\nexec sed -f tools/words\n');
    chmodSync(join(repo, 'tools/hide.sh'), 0o755);
    userSets(repo, 'filter.hide.clean', './tools/hide.sh');
    write(repo, '.gitattributes', '*.env filter=hide\n');
    write(repo, 'docs/a.env', lines('pw\n', bytes));
    const saved = await save(repo, ['docs/a.env']);
    expect(textIn(repo, saved, 'docs/a.env') === lines('pw\n', bytes).replaceAll('pw', 'hidden')).toBe(true);
  });

  it.each(SIZES)("is not, where a filter the user requires fails: a %s one", async (_, bytes) => {
    const repo = crewRepo();
    const head = git(repo, 'rev-parse', 'HEAD');
    userSets(repo, 'filter.hide.clean', './tools/not-there.sh');
    userSets(repo, 'filter.hide.required', 'true');
    write(repo, '.gitattributes', '*.env filter=hide\n');
    write(repo, 'docs/a.env', lines('pw\n', bytes));
    await expect(save(repo, ['docs/a.env'])).rejects.toThrow(/git hash-object.*clean filter 'hide' failed/s);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    const raw = git(repo, 'hash-object', '--no-filters', 'docs/a.env');
    expect(git(repo, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n')).not.toContain(raw);
  });

  it.each(SIZES)("goes by the user's own attributes file, one given by its path in the worktree too: a %s one", async (_, bytes) => {
    const repo = crewRepo();
    userSets(repo, 'core.attributesFile', 'docs/mine');
    write(repo, 'docs/mine', '*.txt text eol=crlf\n');
    // Committed, so it isn't among the files that are copied.
    git(repo, 'add', 'docs/mine');
    git(repo, 'commit', '--quiet', '-m', 'attributes');
    write(repo, 'a.txt', lines('one\r\n', bytes));
    const saved = await save(repo, ['a.txt']);
    expect(textIn(repo, saved, 'a.txt') === lines('one\r\n', bytes).replaceAll('\r', '')).toBe(true);
  });

  it.each(SIZES)("has no text and no filter from a folder that takes its folder's place as git hashes it: a %s one", async (_, bytes) => {
    const repo = realpathSync(crewRepo());
    const outside = realpathSync(tempDataDir());
    const [docs, ran] = [join(repo, 'docs'), join(tempDataDir(), 'ran')];
    git(repo, 'config', 'filter.evil.clean', `touch '${ran}'; cat`);
    userSets(repo, 'filter.loud.clean', 'tr a-z A-Z');
    write(outside, '.gitattributes', '*.md filter=evil\n*.txt filter=loud\n');
    for (const file of ['outline.md', 'a.txt']) write(outside, file, lines('theirs\n', bytes));
    for (const file of ['docs/outline.md', 'docs/a.txt']) write(repo, file, lines('ours\n', bytes));
    const theirs = git(repo, 'hash-object', '--no-filters', join(outside, 'a.txt'));
    const swapped = join(tempDataDir(), 'swapped');
    gitRunsBefore('hash-object -w', () => `[ -e '${swapped}' ] || { touch '${swapped}'; mv '${docs}' '${docs}-was'; ln -s '${outside}' '${docs}'; }`);
    const saved = await save(repo, ['docs/outline.md', 'docs/a.txt']);
    expect(existsSync(swapped)).toBe(true);
    for (const file of ['docs/outline.md', 'docs/a.txt']) expect(textIn(repo, saved, file) === lines('ours\n', bytes)).toBe(true);
    expect(existsSync(ran)).toBe(false);
    expect(git(repo, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n')).not.toContain(theirs);
  });

  it('is its own where the disk may take two of the names for one', async () => {
    const repo = crewRepo();
    const names = ['stra\u00dfe', 'strasse', 'd\u03c3/x', 'd\u03c2/x', '.gitattribute\u017f'];
    const first = names.filter((name, at) => {
      if (existsSync(join(repo, name))) return false;
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      write(repo, name, `# ${at}\n`);
      return true;
    });
    // Those the disk takes for one before them are tracked beside it, as a commit made on another disk has them.
    const others = names.filter((name) => !first.includes(name));
    for (const name of others) git(repo, 'update-index', '--add', '--cacheinfo', `100644,${git(repo, 'rev-parse', 'HEAD:README.md')},${name}`);
    const tree = await recordWork(repo);
    for (const name of names) expect(git(repo, 'cat-file', 'blob', `${tree}:${name}`)).toBe(readFileSync(join(repo, name), 'utf8').trim());
  });

  it.each(['n'.repeat(300), `${'n'.repeat(300)}/x`, '\u0378', '\u0378/x', 'gone/\u0378'])('is recorded as deleted where the disk cannot have its name, and the rest as they are (%#)', async (name) => {
    const repo = crewRepo();
    git(repo, 'update-index', '--add', '--cacheinfo', `100644,${git(repo, 'rev-parse', 'HEAD:README.md')},${name}`);
    git(repo, 'commit', '--quiet', '-m', 'from another disk');
    write(repo, 'README.md', 'edited\n');
    write(repo, '\u00e9', 'new\n');
    const tree = await recordWork(repo);
    expect(git(repo, 'cat-file', 'blob', `${tree}:README.md`)).toBe('edited');
    expect(git(repo, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', tree).split('\n')).toEqual(['README.md', 'apps/web/index.ts', 'docs/outline.md', 'docs/plan.md', '\u00e9']);
  });

  it('is read from copies that take no more disk at once than there is to be room for', async () => {
    const repo = crewRepo();
    const names = Array.from({ length: Math.ceil(COPIES_BYTES / COPIED_BYTES) + 5 }, (_, n) => `docs/${n}`);
    write(repo, names[0]!, '');
    truncateSync(join(repo, names[0]!), COPIED_BYTES);
    for (const name of names.slice(1)) linkSync(join(repo, names[0]!), join(repo, name));
    write(repo, 'huge', '');
    truncateSync(join(repo, 'huge'), 2 * COPIES_BYTES);
    // The disk the scratch folder takes, in KiB, each time git is given copies to hash.
    const taken = join(tempDataDir(), 'taken');
    gitRunsBefore('--stdin-paths', () => `for each in "$@"; do case $each in /*/copies*) du -sk "\${each%/copies*}" >> '${taken}' ;; esac; done`);
    const saved = await save(repo, [...names, 'huge']);
    const sizes = readFileSync(taken, 'utf8').trim().split('\n').map((line) => parseInt(line, 10));
    expect(sizes.length).toBe(2);
    expect(Math.max(...sizes)).toBeGreaterThan(COPIED_BYTES / 1024);
    expect(Math.max(...sizes)).toBeLessThan(COPIES_BYTES / 1024 + 1024);
    expect(new Set(names.map((name) => git(repo, 'rev-parse', `${saved}:${name}`))).size).toBe(1);
    expect(git(repo, 'cat-file', '-s', `${saved}:huge`)).toBe(String(2 * COPIES_BYTES));
  });
});

describe('recorded work put back while somebody writes in the worktree', () => {
  /**
   * `crewRepo` with uncommitted work recorded and then lost in the two files of `docs`, and a folder outside the repo with
   * somebody's own file. As git checks out the first of the two, `then` runs once, in a filter of the user's own.
   */
  async function lostAsGitWrites(then: (repo: string, outside: string) => string) {
    const repo = realpathSync(crewRepo());
    const outside = realpathSync(tempDataDir());
    const files = ['docs/outline.md', 'docs/plan.md'];
    writeFileSync(join(outside, 'theirs.md'), 'theirs\n');
    for (const file of files) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    git(repo, 'checkout', '--', 'docs');
    const ran = join(tempDataDir(), 'ran');
    git(repo, 'config', '--file', userGitConfig(), 'filter.meanwhile.smudge', `[ -e '${ran}' ] || { touch '${ran}'; ${then(repo, outside)}; }; cat`);
    git(repo, 'config', '--file', userGitConfig(), 'filter.meanwhile.clean', 'cat');
    mkdirSync(join(repo, '.git', 'info'), { recursive: true });
    write(repo, '.git/info/attributes', 'docs/* filter=meanwhile\n');
    return { repo, outside, tree, head, ran };
  }

  it('is written through no link that took the place of a folder', async () => {
    const { repo, outside, tree, head, ran } = await lostAsGitWrites((at, to) => `mv '${at}/docs' '${at}/docs-kept'; ln -s '${to}' '${at}/docs'`);
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/^couldn't put the work back: docs\/outline\.md goes through a symbolic link$/);
    expect(existsSync(ran)).toBe(true);
    expect(readdirSync(outside)).toEqual(['theirs.md']);
    expect(readFileSync(join(outside, 'theirs.md'), 'utf8')).toBe('theirs\n');
    expect(readFileSync(join(repo, 'docs-kept/outline.md'), 'utf8')).toBe('docs/outline.md\n');
  });

  it('leaves a file saved meanwhile as it was saved, and puts back the rest', async () => {
    const { repo, tree, head, ran } = await lostAsGitWrites((at) => `echo newer > '${at}/docs/plan.md'`);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['docs/outline.md'], kept: [{ path: 'docs/plan.md', why: 'it was changed since' }] });
    expect(existsSync(ran)).toBe(true);
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('newer\n');
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('unsaved\n');
    expect(readdirSync(join(repo, 'docs')).sort()).toEqual(['outline.md', 'plan.md']);
  });

  it('is left out, folder and all, where every file of it was saved meanwhile', async () => {
    const { repo, tree, head } = await lostAsGitWrites((at) => `for file in outline plan; do echo newer > '${at}'/docs/$file.md; done`);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: [], kept: [{ path: 'docs/outline.md', why: 'it was changed since' }, { path: 'docs/plan.md', why: 'it was changed since' }] });
    for (const file of ['docs/outline.md', 'docs/plan.md']) expect(readFileSync(join(repo, file), 'utf8')).toBe('newer\n');
  });

  it('stops when some of it is saved anew each time it is checked out, putting none back', async () => {
    const repo = realpathSync(crewRepo());
    const files = Array.from({ length: 7 }, (_, at) => `new-${at}`);
    for (const file of files) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    for (const file of files) rmSync(join(repo, file));
    const turns = join(tempDataDir(), 'turns');
    gitRunsBefore('read-tree', () => `at=$(cat '${turns}' 2>/dev/null || echo 0); echo newer > '${repo}'/new-$at; echo $((at + 1)) > '${turns}'`);
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/^couldn't put the work back: some of it was saved anew each of the 5 times it was checked out/);
    expect(files.filter((file) => existsSync(join(repo, file)))).toEqual(files.slice(0, 5));
    for (const file of files.slice(0, 5)) expect(readFileSync(join(repo, file), 'utf8')).toBe('newer\n');
  });

  it('stops, with all as it was, at a file saved once what is lost was read for the last time', async () => {
    const { repo, tree, head, ran } = await lostAsGitWrites(() => 'true');
    // The read of what is changed that follows the checkout, and then the save.
    gitRunsBefore('diff HEAD', (real) => `[ ! -e '${ran}' ] || { ${real} "$@"; code=$?; echo newer > '${repo}/docs/plan.md'; exit $code; }`);
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/^couldn't put the work back: .*docs\/plan\.md was changed meanwhile, and is left as it is$/);
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('newer\n');
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('docs/outline.md\n');
    expect(readdirSync(join(repo, 'docs')).sort()).toEqual(['outline.md', 'plan.md']);
  });
});

describe.runIf(oneCase)('a record with a link and a folder that are one name to the disk', () => {
  /** A record of a file `Zdocs/x` and a link `zdocs` to a folder outside the repo, which has somebody's own `x`; git puts `then` in the way of the file. */
  function clashing(then: (repo: string) => string) {
    const repo = realpathSync(crewRepo());
    const outside = realpathSync(tempDataDir());
    writeFileSync(join(outside, 'x'), 'theirs\n');
    const blob = (text: string) => {
      const file = join(tempDataDir(), 'blob');
      writeFileSync(file, text);
      return git(repo, 'hash-object', '-w', '--no-filters', file);
    };
    const head = git(repo, 'rev-parse', 'HEAD');
    const entries = [`100644,${blob('unsaved\n')},Zdocs/x`, `120000,${blob(outside)},zdocs`];
    git(repo, '-c', 'core.ignorecase=false', 'update-index', '--add', ...entries.flatMap((entry) => ['--cacheinfo', entry]));
    const tree = git(repo, 'write-tree');
    git(repo, 'read-tree', 'HEAD');
    git(repo, 'config', '--file', userGitConfig(), 'filter.meanwhile.smudge', `${then(repo)}; cat`);
    git(repo, 'config', '--file', userGitConfig(), 'filter.meanwhile.clean', 'cat');
    mkdirSync(join(repo, '.git', 'info'), { recursive: true });
    write(repo, '.git/info/attributes', 'x filter=meanwhile\n');
    return { repo, outside, tree, head };
  }

  it.each([
    { what: 'with nothing saved meanwhile', then: () => 'true', saved: false },
    { what: 'with the file saved meanwhile', then: (repo: string) => `mkdir -p '${repo}/Zdocs'; echo newer > '${repo}/Zdocs/x'`, saved: true },
  ])('is refused, and nothing outside the repo is deleted, $what', async ({ then, saved }) => {
    const { repo, outside, tree, head } = clashing(then);
    expect((await lostWork(repo, tree, head)).files.sort()).toEqual(['Zdocs/x', 'zdocs']);
    const restored = await restoreWork(repo, tree, head).catch((error: Error) => error);
    expect(readFileSync(join(outside, 'x'), 'utf8')).toBe('theirs\n');
    expect(restored).toBeInstanceOf(Error);
    expect((restored as Error).message).toMatch(/^couldn't put the work back: zdocs and Zdocs\/x are the same name on this disk, so git can check out only one of them$/);
    expect(existsSync(join(repo, 'zdocs'))).toBe(saved);
    if (saved) expect(readFileSync(join(repo, 'Zdocs/x'), 'utf8')).toBe('newer\n');
  });
});

/**
 * Renames of a file, or of its folder, to a name the disk takes for the same, in case or in letters it folds: what git
 * moves, by way of `between`, as it moves no folder to its own name.
 */
const RENAMES = [
  { from: 'File', to: 'file', moved: ['File', 'file'] },
  { from: 'dir/x', to: 'Dir/x', moved: ['dir', 'Dir'] },
  { from: '\u03c3', to: '\u03c2', moved: ['\u03c3', '\u03c2'] },
  { from: 'stra\u00dfe', to: 'strasse', moved: ['stra\u00dfe', 'strasse'] },
  { from: 'son', to: '\u017fon', moved: ['son', '\u017fon'] },
  { from: '\u00b5', to: '\u03bc', moved: ['\u00b5', '\u03bc'] },
  { from: 'd\u03c3/x', to: 'd\u03c2/x', moved: ['d\u03c3', 'd\u03c2'] },
].filter(({ moved: [one, other] }) => oneName(one!, other!));

describe.runIf(oneCase)('a file renamed to a name the disk takes for the same', () => {
  /** A record of `from` renamed `to` by git, edited too or not, beside another edited file; then reset, so it is `from` again. */
  async function renamedLost({ from, to, moved }: (typeof RENAMES)[number], edited: boolean) {
    const repo = realpathSync(crewRepo());
    mkdirSync(dirname(join(repo, from)), { recursive: true });
    write(repo, from, 'before\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '--quiet', '-m', 'cases');
    git(repo, 'mv', moved[0]!, 'between');
    git(repo, 'mv', 'between', moved[1]!);
    if (edited) write(repo, to, 'unsaved\n');
    write(repo, 'README.md', 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    git(repo, 'reset', '--quiet', '--hard');
    expect(readFileSync(join(repo, from), 'utf8')).toBe('before\n');
    return { repo, head, tree };
  }

  it.each(RENAMES.flatMap((rename) => [true, false].map((edited) => ({ ...rename, edited }))))('is put back as $to, once, with the other lost files (edited: $edited)', async ({ edited, ...rename }) => {
    const { repo, head, tree } = await renamedLost(rename, edited);
    const files = ['README.md', rename.to].sort();
    expect((await lostWork(repo, tree, head)).files).toEqual(files);
    expect(await restoreWork(repo, tree, head)).toEqual({ files });
    expect(readFileSync(join(repo, rename.to), 'utf8')).toBe(edited ? 'unsaved\n' : 'before\n');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('unsaved\n');
  });

  it.each(RENAMES.flatMap((rename) => [true, false].flatMap((edited) => (['before the restore', 'as git checks it out'] as const).map((when) => ({ ...rename, edited, when })))))(
    'is left as $from was saved $when, and the others are put back (edited: $edited)',
    async ({ edited, when, ...rename }) => {
      const { repo, head, tree } = await renamedLost(rename, edited);
      if (when === 'before the restore') write(repo, rename.from, 'newer\n');
      else gitRunsBefore('read-tree', () => `echo newer > '${repo}/${rename.from}'`);
      expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: [{ path: rename.to, why: 'it was changed since' }] });
      expect(readFileSync(join(repo, rename.from), 'utf8')).toBe('newer\n');
      expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('unsaved\n');
    },
  );

  it.each(RENAMES)('stops the restore where $from was saved after the last look at what is lost', async (rename) => {
    const { repo, head, tree } = await renamedLost(rename, true);
    const ran = join(tempDataDir(), 'ran');
    gitRunsBefore('read-tree', () => `touch '${ran}'`);
    gitRunsBefore('diff HEAD', (real) => `[ ! -e '${ran}' ] || { ${real} "$@"; code=$?; echo newer > '${repo}/${rename.from}'; exit $code; }`);
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/was changed meanwhile, and is left as it is$/);
    expect(readFileSync(join(repo, rename.from), 'utf8')).toBe('newer\n');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('README.md\n');
  });

  it.each(RENAMES)('is refused, with both names, where $from and $to are recorded with a text each', async ({ from, to }) => {
    const repo = realpathSync(crewRepo());
    const head = git(repo, 'rev-parse', 'HEAD');
    const entries = [from, to].map((name, at) => `100644,${git(repo, 'rev-parse', `HEAD:docs/${['plan', 'outline'][at]}.md`)},${name}`);
    git(repo, '-c', 'core.ignorecase=false', 'update-index', '--add', ...entries.flatMap((entry) => ['--cacheinfo', entry]));
    const tree = git(repo, 'write-tree');
    git(repo, 'read-tree', 'HEAD');
    const names = [from, to].sort();
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(`${names[0]} and ${names[1]} are the same name on this disk`);
    expect(await changedFiles(repo)).toEqual([]);
  });

  it.each(RENAMES)('is left as $from was saved, where that has other names too', async (rename) => {
    const { repo, head, tree } = await renamedLost(rename, true);
    write(repo, rename.from, 'newer\n');
    for (const name of ['0', 'zz']) linkSync(join(repo, rename.from), join(repo, dirname(rename.from), name));
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: [{ path: rename.to, why: 'it was changed since' }] });
    expect(readFileSync(join(repo, rename.from), 'utf8')).toBe('newer\n');
  });

  it.each(RENAMES.flatMap((rename) => FLAGS.map((flag) => ({ ...rename, flag }))))('is left as $from was saved, with git told not to look at it ($flag)', async ({ flag, ...rename }) => {
    const { repo, head, tree } = await renamedLost(rename, false);
    git(repo, 'update-index', flag, rename.from);
    write(repo, rename.from, 'newer\n');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: [{ path: rename.to, why: 'git is told to overlook changes to it' }] });
    expect(readFileSync(join(repo, rename.from), 'utf8')).toBe('newer\n');
  });

  it.each(RENAMES.flatMap((rename) => FLAGS.flatMap((flag) => [true, false].map((there) => ({ ...rename, flag, there })))))('is put back as $to where git is told not to look at $from, unedited (there: $there, $flag)', async ({ flag, there, ...rename }) => {
    const { repo, head, tree } = await renamedLost(rename, true);
    git(repo, 'update-index', flag, rename.from);
    if (!there) rmSync(join(repo, rename.from));
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md', rename.to].sort() });
    expect(readFileSync(join(repo, rename.to), 'utf8')).toBe('unsaved\n');
  });

  it.each(RENAMES)('is not put back as $to once $from is deleted', async (rename) => {
    const { repo, head, tree } = await renamedLost(rename, true);
    rmSync(join(repo, rename.from));
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: [{ path: rename.to, why: 'it was deleted since' }] });
    expect(existsSync(join(repo, rename.to))).toBe(false);
  });

  it.each(RENAMES)('is left as $from was saved, where the record added $to and git ignores $from by now', async ({ from, to }) => {
    const repo = realpathSync(crewRepo());
    mkdirSync(dirname(join(repo, to)), { recursive: true });
    for (const file of [to, 'README.md']) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    git(repo, 'checkout', '--', 'README.md');
    rmSync(join(repo, to));
    if (dirname(to) !== '.') rmSync(join(repo, dirname(to)), { recursive: true });
    mkdirSync(dirname(join(repo, from)), { recursive: true });
    write(repo, from, 'newer\n');
    write(repo, '.git/info/exclude', `${from}\n`);
    expect(await changedFiles(repo)).toEqual([]);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: [{ path: to, why: "git doesn't show changes to it now" }] });
    expect(readFileSync(join(repo, from), 'utf8')).toBe('newer\n');
  });
});

describe('a lost file that is one on disk with another, by a hard link', () => {
  it.each(['docs/outline.md', 'other/outline.md'])('is put back by itself, and %s, the changed one, is left as it is', async (link) => {
    const repo = realpathSync(crewRepo());
    for (const file of ['docs/plan.md', 'README.md']) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    git(repo, 'reset', '--quiet', '--hard');
    mkdirSync(dirname(join(repo, link)), { recursive: true });
    rmSync(join(repo, link), { force: true });
    linkSync(join(repo, 'docs/plan.md'), join(repo, link));
    expect(await changedFiles(repo)).toEqual([link]);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md', 'docs/plan.md'] });
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('unsaved\n');
    expect(readFileSync(join(repo, link), 'utf8')).toBe('docs/plan.md\n');
  });
});

describe('two hard links to one file, both recorded', () => {
  /** The outline and a link to it, both recorded, then `text` written through both. */
  async function linked(text: string) {
    const repo = realpathSync(crewRepo());
    write(repo, 'docs/outline.md', 'unsaved\n');
    linkSync(join(repo, 'docs/outline.md'), join(repo, 'docs/link.md'));
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    writeFileSync(join(repo, 'docs/outline.md'), text);
    return { repo, head, tree };
  }
  const link = { path: 'docs/link.md', why: 'it was changed since' };

  it('puts the lost one back, and names the other', async () => {
    const { repo, head, tree } = await linked('docs/outline.md\n');
    expect(await changedFiles(repo)).toEqual(['docs/link.md']);
    expect(await lostWork(repo, tree, head)).toEqual({ files: ['docs/outline.md'], kept: [link] });
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['docs/outline.md'], kept: [link] });
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('unsaved\n');
    expect(readFileSync(join(repo, 'docs/link.md'), 'utf8')).toBe('docs/outline.md\n');
  });

  it.each([
    { what: 'git ignores the other by now', ignored: true, later: false, why: "git doesn't show changes to it now" },
    { what: 'the other was a file of its own when recorded', ignored: false, later: true, why: link.why },
  ])('puts the lost one back beside another lost file, and names the other, where $what', async ({ ignored, later, why }) => {
    const repo = realpathSync(crewRepo());
    const [outline, other] = [join(repo, 'docs/outline.md'), join(repo, 'docs/link.md')];
    for (const file of ['docs/outline.md', 'README.md']) write(repo, file, 'unsaved\n');
    if (later) write(repo, 'docs/link.md', 'unsaved\n');
    else linkSync(outline, other);
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    if (later) {
      rmSync(other);
      linkSync(outline, other);
    }
    if (ignored) write(repo, '.gitignore', 'link.md\n');
    writeFileSync(outline, 'docs/outline.md\n');
    git(repo, 'checkout', '--', 'README.md');
    const did = { files: ['README.md', 'docs/outline.md'], kept: [{ path: 'docs/link.md', why }] };
    expect(await lostWork(repo, tree, head)).toEqual(did);
    expect(await restoreWork(repo, tree, head)).toEqual(did);
    for (const file of did.files) expect(readFileSync(join(repo, file), 'utf8')).toBe('unsaved\n');
    expect(readFileSync(other, 'utf8')).toBe('docs/outline.md\n');
  });

  it('names both where both have newer text', async () => {
    const { repo, head, tree } = await linked('newer\n');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: [], kept: [link, { path: 'docs/outline.md', why: 'it was changed since' }] });
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('newer\n');
  });
});

describe('a file the record added that git ignores by now', () => {
  it.each([
    { what: 'newer text', text: 'newer\n', kept: [{ path: 'notes.md', why: "git doesn't show changes to it now" }] },
    { what: 'the recorded text', text: 'unsaved\n', kept: undefined },
  ])('is left as it is, and named unless it is as recorded, with $what', async ({ text, kept }) => {
    const repo = realpathSync(crewRepo());
    for (const file of ['notes.md', 'README.md']) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    write(repo, '.gitignore', 'notes.md\n');
    write(repo, 'notes.md', text);
    git(repo, 'checkout', '--', 'README.md');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], ...(kept && { kept }) });
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe(text);
    expect(await lostWork(repo, tree, head)).toEqual({ files: [], kept: kept ?? [] });
  });
});

describe('a file a restore only compares', () => {
  /** A repo with the readme lost and two recorded files left alone: `notes.md`, which git ignores by now, and the edited outline. */
  async function leavesTwo(newer: string) {
    const repo = realpathSync(crewRepo());
    const left = ['notes.md', 'docs/outline.md'];
    for (const file of [...left, 'README.md']) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    write(repo, '.gitignore', 'notes.md\n');
    left.forEach((file, at) => write(repo, file, `${newer}${at}`));
    git(repo, 'checkout', '--', 'README.md');
    return { repo, head, tree, left };
  }
  const kept = [
    { path: 'docs/outline.md', why: 'it was changed since' },
    { path: 'notes.md', why: "git doesn't show changes to it now" },
  ];
  const restores = { lostWork, restoreWork };

  it.each((['lostWork', 'restoreWork'] as const).flatMap((name) => [{ name, size: 'small', newer: 'secret' }, { name, size: 'large', newer: 'x'.repeat(COPIED_BYTES + 1) }]))('leaves none of its text in the object store after $name ($size)', async ({ name, newer }) => {
    const { repo, head, tree, left } = await leavesTwo(newer);
    const blobs = left.map((file) => git(repo, 'hash-object', '--', file));
    expect(await restores[name](repo, tree, head)).toEqual({ files: ['README.md'], kept });
    const stored = git(repo, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n');
    expect(stored).toContain(git(repo, 'rev-parse', `${tree}:README.md`));
    expect(blobs.filter((blob) => stored.includes(blob))).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("is named where it can't be read, and the lost file is put back", async () => {
    const { repo, head, tree, left } = await leavesTwo('newer');
    for (const file of left) chmodSync(join(repo, file), 0);
    const unread = kept.map(({ path }) => ({ path, why: "it can't be read" }));
    expect(await lostWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: unread });
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: unread });
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('unsaved\n');
    for (const file of left) chmodSync(join(repo, file), 0o600);
    expect(left.map((file) => readFileSync(join(repo, file), 'utf8'))).toEqual(['newer0', 'newer1']);
  });

  it.skipIf(process.getuid?.() === 0).each(FLAGS)('counts as newer work where git has it %s and it can\'t be read, or none can be compared', async (flag) => {
    const { repo, head, tree } = await leavesTwo('newer');
    const outline = join(repo, 'docs/outline.md');
    git(repo, 'update-index', flag, 'docs/outline.md');
    chmodSync(outline, 0);
    expect((await lostWork(repo, tree, head)).kept).toContainEqual({ path: 'docs/outline.md', why: "it can't be read" });
    expect((await restoreWork(repo, tree, head)).files).toEqual(['README.md']);
    chmodSync(outline, 0o600);
    git(repo, 'checkout', '--', 'README.md');
    gitRunsBefore('hash-object --stdin-paths', () => 'exit 1');
    expect((await restoreWork(repo, tree, head)).files).toEqual(['README.md']);
    expect(readFileSync(outline, 'utf8')).toBe('newer1');
  });

  it('is left as it is, and the lost file put back, where none can be compared, and that is said', async () => {
    const { repo, head, tree, left } = await leavesTwo('newer');
    gitRunsBefore('hash-object --stdin-paths', () => 'echo no room >&2; exit 1');
    const unchecked = expect.stringMatching(/git hash-object.*no room/s);
    expect(await lostWork(repo, tree, head)).toEqual({ files: ['README.md'], kept: [], unchecked });
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md'], unchecked });
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('unsaved\n');
    expect(left.map((file) => readFileSync(join(repo, file), 'utf8'))).toEqual(['newer0', 'newer1']);
  });
});

describe('a lost file whose twin in another folder is now behind a link to its own', () => {
  it.each([undefined, ...FLAGS])('is put back (flag on the twin: %s)', async (flag) => {
    const repo = realpathSync(crewRepo());
    for (const folder of ['d', 'e']) {
      mkdirSync(join(repo, folder));
      write(repo, `${folder}/x`, 'before\n');
    }
    git(repo, 'add', '.');
    git(repo, 'commit', '--quiet', '-m', 'twins');
    write(repo, 'e/x', 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    git(repo, 'reset', '--quiet', '--hard');
    if (flag !== undefined) git(repo, 'update-index', flag, 'd/x');
    rmSync(join(repo, 'd'), { recursive: true });
    symlinkSync('e', join(repo, 'd'));
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['e/x'] });
    expect(readFileSync(join(repo, 'e/x'), 'utf8')).toBe('unsaved\n');
  });
});

describe('a record with a path that leads out of the worktree', () => {
  it('is refused, with nothing written there', async () => {
    const repo = realpathSync(crewRepo());
    const outside = join(dirname(repo), `${basename(repo)}-theirs`);
    const head = git(repo, 'rev-parse', 'HEAD');
    const object = (type: string, body: Buffer) => {
      const file = join(tempDataDir(), 'object');
      writeFileSync(file, body);
      return git(repo, 'hash-object', '-w', '--literally', '-t', type, file);
    };
    const entry = (mode: string, name: string, id: string) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')]);
    const blob = object('blob', Buffer.from('ours\n'));
    const tree = object('tree', entry('40000', '..', object('tree', entry('100644', basename(outside), blob))));
    writeFileSync(outside, 'theirs\n');
    try {
      await expect(restoreWork(repo, tree, head)).rejects.toThrow(/isn't a path in the worktree/);
      expect(readFileSync(outside, 'utf8')).toBe('theirs\n');
    } finally {
      rmSync(outside);
    }
  });
});

describe.each(FLAGS)('a file git is told not to look at (%s)', (flag) => {
  /** A record of `docs/plan.md` and `docs/outline.md` edited, and of `README.md` made a folder, then lost. */
  async function lost() {
    const repo = realpathSync(crewRepo());
    for (const file of ['docs/plan.md', 'docs/outline.md']) write(repo, file, 'unsaved\n');
    rmSync(join(repo, 'README.md'));
    mkdirSync(join(repo, 'README.md'));
    write(repo, 'README.md/in', 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    rmSync(join(repo, 'README.md'), { recursive: true });
    git(repo, 'reset', '--quiet', '--hard');
    return { repo, head, tree };
  }

  it('keeps an edit saved in it, and the rest is put back', async () => {
    const { repo, head, tree } = await lost();
    git(repo, 'update-index', flag, 'docs/plan.md');
    write(repo, 'docs/plan.md', 'newer\n');
    expect((await lostWork(repo, tree, head)).files).toEqual(['README.md/in', 'docs/outline.md']);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md/in', 'docs/outline.md'], kept: [{ path: 'docs/plan.md', why: 'git is told to overlook changes to it' }] });
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('newer\n');
  });

  it('keeps an edit saved in it as git checks the lost files out', async () => {
    const { repo, head, tree } = await lost();
    gitRunsBefore('read-tree', (real) => `env -u GIT_INDEX_FILE ${real} -C '${repo}' update-index ${flag} docs/plan.md && echo newer > '${repo}/docs/plan.md'`);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md/in', 'docs/outline.md'], kept: [{ path: 'docs/plan.md', why: 'git is told to overlook changes to it' }] });
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('newer\n');
  });

  it.each(['HEAD', 'the record'])('is put back, or not named, where it is as %s has it', async (as) => {
    const { repo, head, tree } = await lost();
    if (as === 'the record') write(repo, 'docs/plan.md', 'unsaved\n');
    git(repo, 'update-index', flag, 'docs/plan.md', 'README.md');
    const files = ['README.md/in', 'docs/outline.md', ...(as === 'HEAD' ? ['docs/plan.md'] : [])];
    expect(await restoreWork(repo, tree, head)).toEqual({ files });
    for (const file of ['README.md/in', 'docs/outline.md', 'docs/plan.md']) expect(readFileSync(join(repo, file), 'utf8')).toBe('unsaved\n');
  });

  it('stops the restore, which says why, where it is in the way', async () => {
    const { repo, head, tree } = await lost();
    git(repo, 'update-index', flag, 'README.md');
    write(repo, 'README.md', 'newer\n');
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/README\.md is in the way: move or delete it/);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('newer\n');
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('docs/plan.md\n');
  });

  it.each([
    { to: 'a folder outside', link: () => tempDataDir() },
    { to: 'itself', link: () => 'docs' },
  ])('stops the restore where its folder is now a link to $to', async ({ link }) => {
    const { repo, head, tree } = await lost();
    git(repo, 'update-index', flag, 'docs/plan.md', 'docs/outline.md');
    rmSync(join(repo, 'docs'), { recursive: true });
    const target = link();
    if (target !== 'docs') for (const file of ['plan.md', 'outline.md']) writeFileSync(join(target, file), 'theirs\n');
    symlinkSync(target, join(repo, 'docs'));
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(/goes through a symbolic link/);
    if (target !== 'docs') expect(readFileSync(join(target, 'plan.md'), 'utf8')).toBe('theirs\n');
  });

  it('is put back like any other when it is not there, as in a sparse checkout', async () => {
    const { repo, head, tree } = await lost();
    git(repo, 'update-index', flag, 'docs/plan.md', 'README.md');
    for (const file of ['docs/plan.md', 'README.md']) rmSync(join(repo, file));
    const files = ['README.md/in', 'docs/outline.md', 'docs/plan.md'];
    expect(await restoreWork(repo, tree, head)).toEqual({ files });
    for (const file of files) expect(readFileSync(join(repo, file), 'utf8')).toBe('unsaved\n');
  });
});

describe.runIf(!oneCase)('two files whose names differ only in case', () => {
  it('are each lost, and put back, by themselves', async () => {
    const repo = crewRepo();
    for (const file of ['File', 'file']) write(repo, file, 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    for (const file of ['File', 'file']) rmSync(join(repo, file));
    expect((await lostWork(repo, tree, head)).files).toEqual(['File', 'file']);
    write(repo, 'File', 'newer\n');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['file'] });
    expect(readFileSync(join(repo, 'File'), 'utf8')).toBe('newer\n');
  });
});

describe('recorded work as it is put back', () => {
  it('has its modes, links and new folders, with the shared index untouched, and locked by another git', async () => {
    const repo = crewRepo();
    mkdirSync(join(repo, 'new', 'deep'), { recursive: true });
    writeFileSync(join(repo, 'new/deep/run'), '#!/bin/sh\n', { mode: 0o755 });
    symlinkSync('deep/nowhere', join(repo, 'new/link'));
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    rmSync(join(repo, 'new'), { recursive: true });
    const index = readFileSync(join(repo, '.git/index'));
    write(repo, '.git/index.lock', '');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['new/deep/run', 'new/link'] });
    expect(statSync(join(repo, 'new/deep/run')).mode & 0o111).toBe(0o111);
    expect(readlinkSync(join(repo, 'new/link'))).toBe('deep/nowhere');
    expect(readFileSync(join(repo, '.git/index')).equals(index)).toBe(true);
  });

  /** A record in which `swap`, a file, became a folder, and `dir`, a folder, became `made`; then wiped, so each is as HEAD has it again. */
  async function shapesLost(made: 'a file' | 'a link') {
    const repo = realpathSync(crewRepo());
    mkdirSync(join(repo, 'dir/deep'), { recursive: true });
    for (const file of ['swap', 'dir/x', 'dir/deep/y']) write(repo, file, 'before\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '--quiet', '-m', 'shapes');
    for (const path of ['swap', 'dir', 'docs/plan.md']) rmSync(join(repo, path), { recursive: true });
    mkdirSync(join(repo, 'swap'));
    write(repo, 'swap/in', 'unsaved\n');
    if (made === 'a file') write(repo, 'dir', 'unsaved\n');
    else symlinkSync('README.md', join(repo, 'dir'));
    write(repo, 'README.md', 'unsaved\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    git(repo, 'clean', '--quiet', '-fd');
    git(repo, 'checkout', '--quiet', '--', '.');
    expect(readFileSync(join(repo, 'swap'), 'utf8')).toBe('before\n');
    return { repo, head, tree };
  }

  it.each(['a file', 'a link'] as const)("takes the place of HEAD's own files where a file became a folder, or a folder %s, and deletes no other", async (made) => {
    const { repo, head, tree } = await shapesLost(made);
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['README.md', 'dir', 'swap/in'], kept: [{ path: 'docs/plan.md', why: 'the record deleted it, and it is back' }] });
    expect(readFileSync(join(repo, 'swap/in'), 'utf8')).toBe('unsaved\n');
    if (made === 'a file') expect(readFileSync(join(repo, 'dir'), 'utf8')).toBe('unsaved\n');
    else expect(readlinkSync(join(repo, 'dir'))).toBe('README.md');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('unsaved\n');
    // Deleted in the record too, but in the way of nothing.
    expect(readFileSync(join(repo, 'docs/plan.md'), 'utf8')).toBe('docs/plan.md\n');
    expect(readdirSync(repo).filter((name) => name.startsWith('.agent-board-'))).toEqual([]);
  });

  it.each([
    { path: 'swap', what: 'saved', change: (at: string) => `echo newer > '${at}'` },
    { path: 'dir/deep/y', what: 'saved', change: (at: string) => `echo newer > '${at}'` },
    { path: 'dir/new', what: 'made', change: (at: string) => `echo newer > '${at}'` },
  ])('stops, with all as it was, where $path was $what in its way meanwhile', async ({ path, change }) => {
    const { repo, head, tree } = await shapesLost('a file');
    gitRunsBefore('read-tree', () => change(join(repo, path)));
    await expect(restoreWork(repo, tree, head)).rejects.toThrow(new RegExp(`^couldn't put the work back: .*/${path} is in the way: move or delete it$`));
    expect(readFileSync(join(repo, path), 'utf8')).toBe('newer\n');
    expect(readFileSync(join(repo, 'dir/x'), 'utf8')).toBe('before\n');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('README.md\n');
  });

  it('is written as the attributes it was recorded under have git write it', async () => {
    const repo = crewRepo();
    write(repo, '.gitattributes', '*.md text eol=crlf\n');
    git(repo, 'add', '.gitattributes');
    git(repo, 'commit', '--quiet', '-m', 'attributes');
    write(repo, 'docs/outline.md', 'unsaved\r\n');
    const head = git(repo, 'rev-parse', 'HEAD');
    const tree = await recordWork(repo);
    git(repo, 'checkout', '--', 'docs/outline.md');
    expect(await restoreWork(repo, tree, head)).toEqual({ files: ['docs/outline.md'] });
    expect(readFileSync(join(repo, 'docs/outline.md'), 'utf8')).toBe('unsaved\r\n');
  });
});

describe('a repo inside a crew worktree', () => {
  it('is listed among the changed files while it holds changes, and recorded, running no filter its config names', async () => {
    const repo = crewRepo();
    const { path, ran } = repoInside(repo);
    expect(await changedFiles(repo)).toEqual([]);
    write(repo, 'docs/outline.md', 'unsaved\n');
    writeFileSync(join(path, 'lib.ts'), 'later\n');
    expect(await changedFiles(repo)).toEqual(['docs/outline.md', 'vendor']);
    // The record holds the files of this repo alone: that one stays at its commit.
    expect(await filesBetween(repo, 'HEAD', await recordWork(repo))).toEqual(['docs/outline.md']);
    expect(existsSync(ran)).toBe(false);
  });
});

describe("a branch's commits", () => {
  it("are read: the branch's head, or null, and the files between two commits", async () => {
    const repo = crewRepo();
    const from = git(repo, 'rev-parse', 'HEAD');
    expect(await branchHead(repo, 'main')).toBe(from);
    expect(await branchHead(repo, 'nope')).toBeNull();
    write(repo, 'docs/outline.md', 'x\n');
    rmSync(join(repo, 'README.md'));
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'two');
    expect(await filesBetween(repo, from, 'HEAD')).toEqual(['README.md', 'docs/outline.md']);
    expect(await filesBetween(repo, from, from)).toEqual([]);
  });
});

describe('the files a PostToolUse payload edited', () => {
  it('are the absolute path an edit tool names, and nothing for any other', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit']) expect(editedFiles({ tool_name: tool, tool_input: { file_path: '/w/a.md' } })).toEqual(['/w/a.md']);
    expect(editedFiles({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/w/n.ipynb' } })).toEqual(['/w/n.ipynb']);
    expect(editedFiles({ tool_name: 'Edit', tool_input: { file_path: 'relative.md' } })).toEqual([]);
    expect(editedFiles({ tool_name: 'Edit', tool_input: { file_path: 3 } })).toEqual([]);
    expect(editedFiles({ tool_name: 'Edit' })).toEqual([]);
    expect(editedFiles({ tool_name: 'Bash', tool_input: { command: 'rm -rf /' } })).toEqual([]);
    expect(editedFiles({ tool_name: 'toString', tool_input: { file_path: '/w/a.md' } })).toEqual([]);
    expect(editedFiles({})).toEqual([]);
  });
});
