import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { agentWorktreePath, checkLeftover, moveAside, removalPath, removeLeftover, removeWorktree } from '../src/worktrees.ts';
import { copyBoardFiles, processesIn, whyKeepFolder, type MergedWork } from '../src/worktree-cleanup.ts';
import { git, gitRunsBefore, openToOthers, repoInside, silentPipe, tempDataDir, tempRepo } from './helpers.ts';

/** A repo with an agent's worktree on `fix-login`, one commit in, and the pull request that merged it. */
function mergedWorktree() {
  const repo = realpathSync(tempRepo());
  const worktreesDir = realpathSync(tempDataDir());
  const worktree = agentWorktreePath(worktreesDir, repo, 'fix-login');
  git(repo, 'worktree', 'add', '-q', '-b', 'fix-login', worktree);
  writeFileSync(join(worktree, '.gitignore'), 'node_modules/\n.env\n.agent-board/\n*.sqlite\n');
  writeFileSync(join(worktree, 'login.ts'), 'export {};\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-q', '-m', 'Fix the login');
  const head = git(worktree, 'rev-parse', 'HEAD').trim();
  const merged: MergedWork = { head, commits: [head] };
  const why = (over: Partial<Parameters<typeof whyKeepFolder>[0]> = {}) =>
    whyKeepFolder({ repoRoot: repo, worktreesDir, worktree, branch: 'fix-login', merged, ...over });
  return { repo, worktreesDir, worktree, head, merged, why };
}

/**
 * A repo with uncommitted work, put inside the worktree at `folder` just before the board's status of it, every time:
 * as a file to commit, or in the commit checked out, where a status that stays out of it has nothing to say.
 */
function repoPutInsideLate(folder: string, how: 'added' | 'committed') {
  const before = git(folder, 'rev-parse', 'HEAD').trim();
  const { path, ran } = repoInside(folder);
  const withRepo = git(folder, 'rev-parse', 'HEAD').trim();
  const commit = git(path, 'rev-parse', 'HEAD').trim();
  writeFileSync(join(path, 'work.txt'), 'mine\n');
  git(folder, 'reset', '--quiet', before);
  const put = how === 'added' ? `update-index --add --cacheinfo 160000,${commit},vendor` : `reset --quiet ${withRepo}`;
  gitRunsBefore('status', (real) => `${real} -C '${folder}' ${put}`);
  return { ran, withRepo, work: join(path, 'work.txt') };
}

const commit = (worktree: string, name: string) => {
  writeFileSync(join(worktree, name), `${name}\n`);
  git(worktree, 'add', name);
  git(worktree, 'commit', '-q', '-m', name);
  return git(worktree, 'rev-parse', 'HEAD').trim();
};

describe('whether a merged worktree holds anything unsaved', () => {
  it('lets a clean one go once its branch is merged with a merge commit', async () => {
    const { repo, why } = mergedWorktree();
    git(repo, 'merge', '-q', '--no-ff', '-m', 'Merge', 'fix-login');
    expect(await why()).toBeUndefined();
  });

  it('lets a clean one go after a squash merge, which leaves its commits on no other branch', async () => {
    const { repo, why } = mergedWorktree();
    git(repo, 'merge', '-q', '--squash', 'fix-login');
    git(repo, 'commit', '-q', '-m', 'Fix the login (#41)');
    expect(await why()).toBeUndefined();
  });

  it('keeps one with an uncommitted change, or a file git does not track', async () => {
    const changed = mergedWorktree();
    writeFileSync(join(changed.worktree, 'login.ts'), 'changed\n');
    expect(await changed.why()).toBe('it has 1 uncommitted file');
    const untracked = mergedWorktree();
    writeFileSync(join(untracked.worktree, 'notes.txt'), 'mine\n');
    // The user's own git may be set to say nothing of untracked files.
    git(untracked.repo, 'config', 'status.showUntrackedFiles', 'no');
    expect(await untracked.why()).toBe('it has 1 uncommitted file');
  });

  it('keeps one whose change git was told to overlook', async () => {
    const { worktree, why } = mergedWorktree();
    git(worktree, 'update-index', '--assume-unchanged', 'login.ts');
    writeFileSync(join(worktree, 'login.ts'), 'changed\n');
    expect(await why()).toBe('git is told to overlook changes to login.ts');
  });

  it.each(['the repo’s config', 'the worktree’s own config'])('runs no clean filter %s names, in the look or the removal', async (where) => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const marker = join(tempDataDir(), 'ran');
    writeFileSync(join(worktree, '.gitattributes'), '*.ts filter=evil\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'Attributes');
    const head = git(worktree, 'rev-parse', 'HEAD').trim();
    git(repo, 'config', 'extensions.worktreeConfig', 'true');
    git(worktree, 'config', where === 'the repo’s config' ? '--local' : '--worktree', 'filter.evil.clean', `touch '${marker}'; cat`);
    // Its times alone differ from what git recorded, so git reads it again to compare.
    utimesSync(join(worktree, 'login.ts'), 1, 1);
    expect(await whyKeepFolder({ repoRoot: repo, worktreesDir, worktree, branch: 'fix-login', merged: { head, commits: [head] } })).toBeUndefined();
    await removeWorktree(repo, worktree, 'fix-login', true, { force: false });
    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it('keeps one with a repo inside it, and runs no filter that repo’s config names', async () => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const { ran: marker } = repoInside(worktree);
    const head = git(worktree, 'rev-parse', 'HEAD').trim();
    const why = await whyKeepFolder({ repoRoot: repo, worktreesDir, worktree, branch: 'fix-login', merged: { head, commits: [head] } });
    expect(existsSync(marker)).toBe(false);
    expect(why).toBe('it has another repo inside it, whose commits are not checked');
  });

  it.each(['added', 'committed'] as const)('keeps one a repo is put inside just after the board finds none (%s), and runs no filter that repo’s config names', async (how) => {
    const { worktree, head, why } = mergedWorktree();
    const { ran, withRepo } = repoPutInsideLate(worktree, how);
    const kept = await why({ merged: { head: withRepo, commits: [head, withRepo] } });
    expect(existsSync(ran)).toBe(false);
    expect(kept).toBe('it has another repo inside it, whose commits are not checked');
  });

  it.each(['added', 'committed'] as const)('is not removed, unforced, when a repo is put inside it just before (%s), nor is that repo’s filter run', async (how) => {
    const { repo, worktree } = mergedWorktree();
    const { ran, work } = repoPutInsideLate(worktree, how);
    await expect(removeWorktree(repo, worktree, 'fix-login', true, { force: false })).rejects.toThrow('could not remove the worktree');
    expect(existsSync(ran)).toBe(false);
    expect(existsSync(work)).toBe(true);
  });

  it('keeps one with a commit made after the merged ones', async () => {
    const { worktree, why } = mergedWorktree();
    commit(worktree, 'later.ts');
    expect(await why()).toBe('its branch has commits the merged pull request does not');
  });

  it('keeps one with a commit on a detached HEAD or another branch', async () => {
    const { worktree, why } = mergedWorktree();
    git(worktree, 'checkout', '-q', '--detach');
    commit(worktree, 'stray.ts');
    expect(await why()).toBe('it has commits checked out that the merged pull request does not');
  });

  it('lets one go that is behind the merged head: its last commits were made elsewhere', async () => {
    const { worktree, head, why } = mergedWorktree();
    const later = commit(worktree, 'later.ts');
    git(worktree, 'reset', '-q', '--hard', head);
    expect(await why({ merged: { head: later, commits: [] } })).toBeUndefined();
    // The merged head was never fetched here, but the pull request lists this commit among its own.
    expect(await why({ merged: { head: 'f'.repeat(40), commits: [head, 'f'.repeat(40)] } })).toBeUndefined();
  });

  it('keeps one whose commits cannot be compared with the merged head', async () => {
    const { why } = mergedWorktree();
    expect(await why({ merged: { head: 'f'.repeat(40), commits: [] } })).toBe('its commits could not be compared with the merged pull request');
    expect(await why({ merged: { head: '', commits: [] } })).toBe('its commits could not be compared with the merged pull request');
  });

  it('keeps one in the middle of a merge or a rebase', async () => {
    const { worktree, why } = mergedWorktree();
    writeFileSync(git(worktree, 'rev-parse', '--git-path', 'MERGE_HEAD').trim(), 'x');
    expect(await why()).toBe('it is in the middle of a merge');
  });

  it('keeps one git cannot read', async () => {
    const { worktree, why } = mergedWorktree();
    writeFileSync(join(worktree, '.git'), 'gitdir: /nowhere\n');
    expect(await why()).toMatch(/^git could not read it/);
  });
});

describe('commits only the worktree knows', () => {
  it('keeps one whose agent committed on a detached HEAD and went back to its branch, naming the commit', async () => {
    const { worktree, why } = mergedWorktree();
    git(worktree, 'checkout', '-q', '--detach');
    const lost = commit(worktree, 'experiment.ts');
    git(worktree, 'checkout', '-q', 'fix-login');
    expect(await why()).toBe(`it has a commit that is on no branch: ${lost.slice(0, 10)}`);
    git(worktree, 'branch', 'experiment', lost);
    expect(await why()).toBeUndefined();
  });

  it("lets one go whose commit was amended: the branch's own history still has the first", async () => {
    const { worktree, why } = mergedWorktree();
    commit(worktree, 'more.ts');
    git(worktree, 'commit', '-q', '--amend', '-m', 'Reworded');
    const head = git(worktree, 'rev-parse', 'HEAD').trim();
    expect(await why({ merged: { head, commits: [head] } })).toBeUndefined();
  });
});

describe('whether the board made the folder', () => {
  it("keeps the repo's own checkout, a folder outside the worktrees folder, and one git does not list", async () => {
    const { repo, worktreesDir, why } = mergedWorktree();
    expect(await why({ worktree: repo })).toBe('it is not a folder the board made');
    const elsewhere = join(realpathSync(tempDataDir()), 'mine');
    git(repo, 'worktree', 'add', '-q', '-b', 'mine', elsewhere);
    expect(await why({ worktree: elsewhere, branch: 'mine' })).toBe('it is not a folder the board made');
    const unlisted = agentWorktreePath(worktreesDir, repo, 'unlisted');
    mkdirSync(unlisted, { recursive: true });
    expect(await why({ worktree: unlisted, branch: 'unlisted' })).toBe("it is not one of the repo's worktrees");
  });

  it('keeps one reached through a link', async () => {
    const { repo, worktreesDir, worktree, why } = mergedWorktree();
    const link = agentWorktreePath(worktreesDir, repo, 'link');
    symlinkSync(worktree, link);
    expect(await why({ worktree: link })).toBe('it is not a folder the board made');
  });
});

describe('the files git ignores', () => {
  it('lets build output and installed packages go', async () => {
    const { worktree, why } = mergedWorktree();
    mkdirSync(join(worktree, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(worktree, 'node_modules', 'left-pad', 'index.js'), '');
    expect(await why()).toBeUndefined();
  });

  it.each([
    ['film/out/film.mp4', 'film/out/'],
    ['build/.env', 'build/'],
    ['dist/report.pdf', 'dist/'],
    ['test-results/scenes/clip.webm', 'test-results/'],
    ['build/app.duckdb', 'build/'],
    ['build/app.sqlite-wal', 'build/'],
    ['build/pgdata/PG_VERSION', 'build/'],
    ['out/film.mxf', 'out/'],
    ['out/film.ts', 'out/'],
    ['out/film.srt', 'out/'],
    ['.cache/film.mp4', '.cache/'],
    ['out/venv/film.mp4', 'out/'],
    ['venv/film.mp4', 'venv/'],
  ])('keeps one with %s, which no build makes again', async (path, ignored) => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), `${ignored}\n`);
    mkdirSync(join(worktree, path, '..'), { recursive: true });
    if (ignored !== 'venv/') {
      writeFileSync(join(worktree, path, '..', 'main.js'), 'built\n');
      writeFileSync(join(worktree, path, '..', 'main.d.ts'), 'built\n');
    }
    expect(await why()).toBeUndefined();
    writeFileSync(join(worktree, path), 'made by hand\n');
    expect(await why()).toBe(`it has files git ignores that exist nowhere else: ${path}`);
  });

  it('lets a picture in build output go when the repo has the same one', async () => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), 'dist/\n');
    writeFileSync(join(worktree, 'logo.png'), 'the logo');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'Logo');
    const head = git(worktree, 'rev-parse', 'HEAD').trim();
    const merged = { head, commits: [head] };
    mkdirSync(join(worktree, 'dist'));
    writeFileSync(join(worktree, 'dist', 'logo-3fa9.png'), 'the logo');
    expect(await why({ merged })).toBeUndefined();
    writeFileSync(join(worktree, 'dist', 'shot.png'), 'another');
    expect(await why({ merged })).toBe('it has files git ignores that exist nowhere else: dist/shot.png');
  });

  it('keeps one with a repo in its build output', async () => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), 'build/\n');
    mkdirSync(join(worktree, 'build', 'site'), { recursive: true });
    git(join(worktree, 'build', 'site'), 'init', '-q');
    expect(await why()).toBe('it has files git ignores that exist nowhere else: build/site/.git');
  });

  it.each(['build/site.git', '.venv/src/pkg', 'node_modules/pkg', 'node_modules/.cache/pkg', '.cache/pkg'])('keeps one with a repo at %s', async (path) => {
    const { repo, worktree, why } = mergedWorktree();
    const [top] = path.split('/');
    writeFileSync(join(repo, '.git', 'info', 'exclude'), `${top}/\n`);
    mkdirSync(join(worktree, path), { recursive: true });
    if (top === '.venv') writeFileSync(join(worktree, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
    expect(await why()).toBeUndefined();
    const bare = path.endsWith('.git');
    git(join(worktree, path), 'init', '-q', ...(bare ? ['--bare'] : []));
    expect(await why()).toBe(`it has files git ignores that exist nowhere else: ${bare ? path : `${path}/.git`}`);
  });

  it.each([
    'service-account.json', 'service-account-prod.json', 'Service_Account.json', 'credentials.json', 'credentials', 'client_secret_1.json', 'secrets.js',
    'server.pem', 'server.key', 'cert.p12', 'id_rsa', 'id_ed25519',
  ])('keeps one with credentials in build output, going by the name: %s', async (name) => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), 'out/\n');
    mkdirSync(join(worktree, 'out', 'main'), { recursive: true });
    for (const made of ['account.json', 'keyboard.js', 'index.html']) writeFileSync(join(worktree, 'out', 'main', made), 'built\n');
    expect(await why()).toBeUndefined();
    writeFileSync(join(worktree, 'out', 'main', name), 'made by hand\n');
    expect(await why()).toBe(`it has files git ignores that exist nowhere else: out/main/${name}`);
  });

  it('lets the certificates and the like that packages come with go', async () => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '.venv/\nnode_modules/\n');
    for (const path of ['.venv/lib/pip/_vendor/certifi/cacert.pem', 'node_modules/pkg/dist/credentials.js', 'node_modules/pkg/test/server.key']) {
      mkdirSync(join(worktree, path, '..'), { recursive: true });
      writeFileSync(join(worktree, path), "a package's own\n");
    }
    writeFileSync(join(worktree, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
    expect(await why()).toBeUndefined();
  });

  it.each(['node_modules/.env', 'node_modules/pkg/.env.local', '.venv/data/app.sqlite', 'node_modules/.cache/app.db-wal', '.turbo/app.duckdb'])(
    'keeps one with settings or a database among what is installed: %s',
    async (path) => {
      const { repo, worktree, why } = mergedWorktree();
      const [top] = path.split('/');
      writeFileSync(join(repo, '.git', 'info', 'exclude'), `${top}/\n`);
      mkdirSync(join(worktree, path, '..'), { recursive: true });
      if (top === '.venv') writeFileSync(join(worktree, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
      for (const name of ['.env.example', 'film.mp4']) writeFileSync(join(worktree, path, '..', name), "a package's own\n");
      expect(await why()).toBeUndefined();
      writeFileSync(join(worktree, path), 'made by hand\n');
      expect(await why()).toBe(`it has files git ignores that exist nowhere else: ${path}`);
    },
  );

  it.each(['.mypy_cache/3.13/cache.db', '.parcel-cache/data.mdb'])("lets a tool's own cache database go: %s", async (path) => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), `${path.split('/')[0]}/\n`);
    mkdirSync(join(worktree, path, '..'), { recursive: true });
    writeFileSync(join(worktree, path), 'cached\n');
    expect(await why()).toBeUndefined();
  });

  it("keeps a worktree with any other, unless the repo's own checkout has the same file", async () => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(worktree, '.env'), 'KEY=1\n');
    expect(await why()).toBe('it has files git ignores that exist nowhere else: .env');
    writeFileSync(join(repo, '.env'), 'KEY=2\n');
    expect(await why()).toBe('it has files git ignores that exist nowhere else: .env');
    writeFileSync(join(repo, '.env'), 'KEY=1\n');
    expect(await why()).toBeUndefined();
  });

  it('keeps one with build output that cannot be read, or that is too much to look through', async () => {
    const { repo, worktree, why } = mergedWorktree();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), 'dist/\n');
    const inside = join(worktree, 'dist', 'inside');
    mkdirSync(inside, { recursive: true });
    for (const name of ['a.js', 'b.js', 'c.js']) writeFileSync(join(inside, name), '');
    expect(await why()).toBeUndefined();
    expect(await why({ maxIgnored: 4 })).toBe('git ignores more files in it than are looked through');
    chmodSync(inside, 0o000);
    onTestFinished(() => chmodSync(inside, 0o755));
    expect(await why()).toMatch(/^git could not read it: EACCES/);
  });

  it("lets the board's own files go, of which a copy is kept, but not more than it copies", async () => {
    const { worktree, why } = mergedWorktree();
    mkdirSync(join(worktree, '.agent-board', 'review'), { recursive: true });
    writeFileSync(join(worktree, '.agent-board', 'handover.md'), '# Handover\n');
    writeFileSync(join(worktree, '.agent-board', 'review', 'one.md'), '# Review\n');
    expect(await why()).toBeUndefined();
    const kept = join(tempDataDir(), 'kept');
    copyBoardFiles(worktree, kept);
    expect(existsSync(join(kept, '.agent-board', 'handover.md'))).toBe(true);
    expect(existsSync(join(kept, '.agent-board', 'review', 'one.md'))).toBe(true);
    expect(openToOthers(kept)).toEqual([]);
    // The worktree's own files are left as they are.
    expect(statSync(join(worktree, '.agent-board', 'handover.md')).mode & 0o777).toBe(0o644);
    writeFileSync(join(worktree, '.agent-board', 'film.mp4'), Buffer.alloc(2048));
    expect(await why({ maxBoardFilesBytes: 1024 })).toBe('its .agent-board folder is too big to keep a copy of');
  });
});

describe('the kept copy', () => {
  it('outlives a second look that finds its source gone', () => {
    const worktree = tempDataDir();
    const kept = join(tempDataDir(), 'kept');
    mkdirSync(join(worktree, '.agent-board'));
    writeFileSync(join(worktree, '.agent-board', 'handover.md'), 'first\n');
    copyBoardFiles(worktree, kept);
    writeFileSync(join(worktree, '.agent-board', 'handover.md'), 'second\n');
    copyBoardFiles(worktree, kept);
    rmSync(join(worktree, '.agent-board'), { recursive: true });
    copyBoardFiles(worktree, kept);
    expect(readFileSync(join(kept, '.agent-board', 'handover.md'), 'utf8')).toBe('second\n');
  });
});

describe("git's own refusal", () => {
  it('stands for an untracked file the user’s config hides', async () => {
    const { repo, worktree } = mergedWorktree();
    git(repo, 'config', 'status.showUntrackedFiles', 'no');
    writeFileSync(join(worktree, 'notes.txt'), 'mine\n');
    await expect(removeWorktree(repo, worktree, 'fix-login', true, { force: false })).rejects.toThrow('untracked');
    expect(existsSync(join(worktree, 'notes.txt'))).toBe(true);
  });
});

describe('the processes in a folder', () => {
  afterEach(() => void vi.unstubAllEnvs());

  it('finds one in a folder with an accent in its name, whatever the locale', async () => {
    vi.stubEnv('LC_ALL', 'C');
    const folder = join(realpathSync(tempDataDir()), 'café-日本');
    mkdirSync(folder);
    const child = spawn(process.execPath, ['-e', 'console.log("up"); setInterval(() => {}, 1000)'], { cwd: folder, stdio: ['ignore', 'pipe', 'ignore'] });
    onTestFinished(() => void child.kill());
    await once(child.stdout, 'data');
    expect(await processesIn(folder)).toEqual([child.pid]);
  });

  it('finds one that works elsewhere and only has a file inside open', async () => {
    const folder = realpathSync(tempDataDir());
    writeFileSync(join(folder, 'notes.txt'), 'mine\n');
    const reader = spawn('tail', ['-f', join(folder, 'notes.txt')], { cwd: '/', stdio: ['ignore', 'pipe', 'ignore'] });
    onTestFinished(() => void reader.kill());
    // Its first output: the file is open by then.
    await once(reader.stdout, 'data');
    expect(await processesIn(folder)).toEqual([reader.pid]);
  });

  it('finds one whose working directory is inside, and none in an unused folder', async () => {
    const folder = realpathSync(tempDataDir());
    expect(await processesIn(folder)).toEqual([]);
    mkdirSync(join(folder, 'inner'));
    const child = spawn(process.execPath, ['-e', 'console.log("up"); setInterval(() => {}, 1000)'], { cwd: join(folder, 'inner'), stdio: ['ignore', 'pipe', 'ignore'] });
    onTestFinished(() => void child.kill());
    await once(child.stdout, 'data');
    expect(await processesIn(folder)).toEqual([child.pid]);
  });
});

describe('the folder a worktree is moved to, to be deleted', () => {
  it.each(['added', 'committed'] as const)('stays when a repo is put inside it just after the board finds none (%s), and runs no filter that repo’s config names', async (how) => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const left = removalPath(worktreesDir, repo, 'one');
    await moveAside(worktreesDir, repo, worktree, left);
    const { ran, work } = repoPutInsideLate(left, how);
    const kept = await removeLeftover(worktreesDir, repo, left).then(() => undefined, (error: Error) => error.message);
    expect(existsSync(ran)).toBe(false);
    expect(kept).toBe('it has another repo inside it');
    expect(existsSync(work)).toBe(true);
  });

  it('stays when a repo was put inside it since, and runs no filter that repo’s config names', async () => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const left = removalPath(worktreesDir, repo, 'one');
    await moveAside(worktreesDir, repo, worktree, left);
    const { path: nested, ran: marker } = repoInside(left);
    await expect(removeLeftover(worktreesDir, repo, left)).rejects.toThrow('it has another repo inside it');
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(nested, 'lib.ts'))).toBe(true);
  });

  it.each(['.removing', 'the repo’s own folder'])('is not reached through a link at %s, to move there or to delete', async (where) => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const left = removalPath(worktreesDir, repo, 'one');
    const outside = realpathSync(tempDataDir());
    let from = worktree;
    if (where === '.removing') symlinkSync(outside, join(left, '..'));
    else {
      // The worktree's own folder moved away whole, and a link left in its place.
      renameSync(join(left, '..', '..'), join(outside, 'repo'));
      symlinkSync(join(outside, 'repo'), join(left, '..', '..'));
      from = join(outside, 'repo', 'fix-login');
    }
    await expect(moveAside(worktreesDir, repo, worktree, left)).rejects.toThrow('leads out of the worktrees folder');
    expect(existsSync(join(from, 'login.ts'))).toBe(true);
    // Somebody else's folder, of the name the clean-up would delete.
    mkdirSync(left, { recursive: true });
    writeFileSync(join(left, 'theirs.txt'), 'theirs\n');
    await expect(removeLeftover(worktreesDir, repo, left)).rejects.toThrow('leads out of the worktrees folder');
    expect(existsSync(join(left, 'theirs.txt'))).toBe(true);
  });

  it('stays when it is outside the worktrees folder', async () => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const elsewhere = tempDataDir();
    const left = removalPath(elsewhere, repo, 'one');
    await moveAside(elsewhere, repo, worktree, left);
    await expect(removeLeftover(worktreesDir, repo, left)).rejects.toThrow('leads out of the worktrees folder');
    expect(existsSync(join(left, 'login.ts'))).toBe(true);
  });

  it('is deleted when the ignore file that named what is left went first', async () => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    writeFileSync(join(worktree, '.gitignore'), 'node_modules/\nout/\n');
    git(worktree, 'add', '.gitignore');
    git(worktree, 'commit', '-q', '-m', 'Ignore');
    const left = removalPath(worktreesDir, repo, 'one');
    await moveAside(worktreesDir, repo, worktree, left);
    mkdirSync(join(left, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(left, 'node_modules', 'pkg', 'index.js'), '');
    rmSync(join(left, '.gitignore'));
    writeFileSync(join(left, 'new.ts'), 'new\n');
    await expect(removeLeftover(worktreesDir, repo, left)).rejects.toThrow('it has uncommitted files');
    expect(existsSync(join(left, 'new.ts'))).toBe(true);
    rmSync(join(left, 'new.ts'));
    rmSync(join(left, '.gitignore'), { force: true });
    await removeLeftover(worktreesDir, repo, left);
    expect(existsSync(left)).toBe(false);
  });

  it('is kept when git does not finish looking at it, as its .gitignore is a pipe', async () => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const left = removalPath(worktreesDir, repo, 'one');
    await moveAside(worktreesDir, repo, worktree, left);
    rmSync(join(left, '.gitignore'), { force: true });
    silentPipe(join(left, '.gitignore'));
    await expect(checkLeftover(worktreesDir, repo, left, 1_000)).rejects.toThrow('git could not read it: git had not finished after 1 s');
    expect(existsSync(join(left, 'login.ts'))).toBe(true);
  });

  it('is deleted when nothing but missing files is in it', async () => {
    const { repo, worktreesDir, worktree } = mergedWorktree();
    const left = removalPath(worktreesDir, repo, 'one');
    await moveAside(worktreesDir, repo, worktree, left);
    rmSync(join(left, 'login.ts'));
    await removeLeftover(worktreesDir, repo, left);
    expect(existsSync(left)).toBe(false);
    expect(git(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  });
});
