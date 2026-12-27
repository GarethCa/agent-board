// Git writes in the shared `.git` through a link an agent made there: the board looks first, and nothing outside the repo is written.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitCrewBranches, openCrewPullRequest } from '../src/crew-branches.ts';
import { changedFiles, commitPaths, recordWork, restoreWork } from '../src/crew-worktree.ts';
import { checkRefLinks } from '../src/ref-links.ts';
import { addDetachedWorktree, addWorktree, agentWorktreePath, checkLeftover, localBaseBranch, moveWorktree, removeWorktree, repairWorktree } from '../src/worktrees.ts';
import { git, gitRunsBefore, silentPipe, tempDataDir, tempRepo, userGitConfig } from './helpers.ts';

/** A repo on `main` with a committer of its own. */
function repoOf() {
  const repo = realpathSync(tempRepo());
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'branch', '-M', 'main');
  return repo;
}

/** The repo with a worktree of its own, on `busy`. */
async function worktreeOf() {
  const repo = repoOf();
  const worktreesDir = realpathSync(tempDataDir());
  const worktree = agentWorktreePath(worktreesDir, repo, 'busy');
  await addWorktree(repo, worktree, 'busy');
  return { repo, worktreesDir, worktree };
}

/** Puts a link at `path`, below the repo's `.git`, to somebody's folder outside with a copy of what was there; a check that nothing in it changed. */
function linkAt(repo: string, path: string) {
  const outside = join(realpathSync(tempDataDir()), 'theirs');
  const at = join(repo, '.git', path);
  mkdirSync(dirname(at), { recursive: true });
  if (existsSync(at)) renameSync(at, outside);
  else mkdirSync(outside);
  symlinkSync(outside, at);
  const read = () => {
    try {
      return readFileSync(outside, 'utf8');
    } catch {
      return readdirSync(outside, { recursive: true, withFileTypes: true })
        .map((entry) => `${join(entry.parentPath, entry.name)}: ${entry.isFile() ? readFileSync(join(entry.parentPath, entry.name), 'utf8') : 'folder'}`)
        .sort();
    }
  };
  const before = read();
  return () => expect(read()).toEqual(before);
}

/** As `linkAt`, to a file outside where git would write one. */
function fileLinkAt(repo: string, path: string) {
  const outside = join(realpathSync(tempDataDir()), 'theirs');
  const at = join(repo, '.git', path);
  writeFileSync(outside, 'theirs\n');
  mkdirSync(dirname(at), { recursive: true });
  rmSync(at, { force: true });
  symlinkSync(outside, at);
  return () => expect(readFileSync(outside, 'utf8')).toBe('theirs\n');
}

/** A repo whose `api` has a commit of its own to `file`, and a crew's branch off `main`, which has another when they are to conflict. */
async function crewOf(conflict: boolean) {
  const repo = repoOf();
  const commit = (text: string) => {
    writeFileSync(join(repo, 'file'), `${text}\n`);
    git(repo, 'add', 'file');
    git(repo, 'commit', '--quiet', '-m', text);
  };
  commit('before');
  git(repo, 'checkout', '--quiet', '-b', 'api');
  commit('api');
  git(repo, 'checkout', '--quiet', 'main');
  if (conflict) commit('main');
  const branches = gitCrewBranches(realpathSync(tempDataDir()));
  const crew = await branches.cut(repo, 'main');
  return { repo, branches, crew, record: relative(join(repo, '.git'), realpathSync(git(crew.worktree, 'rev-parse', '--absolute-git-dir'))) };
}

/** A clone, its origin a commit ahead of it on `main`. */
function behind() {
  const origin = repoOf();
  const clone = join(realpathSync(tempDataDir()), 'clone');
  git(origin, 'clone', '--quiet', origin, clone);
  git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'ahead');
  return { origin, clone };
}

/** Has the ref kept in the file `path`, below the repo's `.git`, name another. */
function nameAt(repo: string, path: string, ref: string | Buffer) {
  const at = join(repo, '.git', path);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, Buffer.concat([Buffer.from('ref: '), Buffer.from(ref), Buffer.from('\n')]));
}

/** The places a link leads git's write of a branch, and of its log, outside. */
const HEADS = ['refs/heads', 'logs/refs/heads', 'logs'];

describe('a link in the way of a branch', () => {
  it.each(['refs/heads/busy', 'logs/refs/heads/busy', ...HEADS, 'worktrees', 'worktrees/busy', 'worktrees/busy/logs', 'worktrees/busy/logs/HEAD', 'worktrees/busy/logs/AUTO_MERGE', 'worktrees/busy/MERGE_MSG', 'worktrees/busy/index'])('at %s is found', async (at) => {
    const { repo, worktree } = await worktreeOf();
    // Where the repo is, in full: git finds it from a record that was moved outside too.
    writeFileSync(join(repo, '.git', 'worktrees', 'busy', 'commondir'), `${join(repo, '.git')}\n`);
    await checkRefLinks(worktree, ['refs/heads/busy']);
    linkAt(repo, at);
    await expect(checkRefLinks(worktree, ['refs/heads/busy'])).rejects.toThrow(/reached through a link/);
  });

  it('is found from the repo itself too, and another branch is let be', async () => {
    const { repo } = await worktreeOf();
    linkAt(repo, 'logs/refs/heads/busy');
    await expect(checkRefLinks(repo, ['refs/heads/busy'])).rejects.toThrow(/logs\/refs\/heads\/busy is reached through a link/);
    await checkRefLinks(repo, ['refs/heads/main', 'refs/heads/not-made/yet']);
  });

  it('is none in a repo reached by a linked path', async () => {
    const { repo, worktree } = await worktreeOf();
    const links = realpathSync(tempDataDir());
    symlinkSync(repo, join(links, 'repo'));
    symlinkSync(worktree, join(links, 'busy'));
    await checkRefLinks(join(links, 'repo'), ['refs/heads/busy']);
    await checkRefLinks(join(links, 'busy'), ['refs/heads/busy']);
  });

  it.each([...HEADS, 'worktrees'])('at %s has no worktree made', async (at) => {
    const { repo, worktreesDir } = await worktreeOf();
    const expectSame = linkAt(repo, at);
    const path = agentWorktreePath(worktreesDir, repo, 'more');
    await expect(addWorktree(repo, path, 'more')).rejects.toThrow(/could not create a worktree for .* link/);
    expectSame();
    expect(existsSync(path)).toBe(false);
  });

  it.each(HEADS)("at %s has a crew's files not committed", async (at) => {
    const { repo, worktree } = await worktreeOf();
    const tip = git(repo, 'rev-parse', 'busy');
    writeFileSync(join(worktree, 'made.txt'), 'made\n');
    const expectSame = linkAt(repo, at);
    const done = await commitPaths({ worktree, branch: 'busy', files: ['made.txt'], author: 'Maker', message: 'Made' });
    expect(done).toEqual({ error: expect.stringMatching(/couldn't commit: .* is reached through a link/) });
    expectSame();
    expect(git(repo, 'rev-parse', 'busy')).toBe(tip);
  });

  it.each(['MERGE_MSG', 'MERGE_MODE', 'logs/AUTO_MERGE'])("at the crew worktree's %s has nothing merged there", async (at) => {
    const { repo, branches, crew, record } = await crewOf(false);
    const tip = git(repo, 'rev-parse', crew.branch);
    const expectSame = fileLinkAt(repo, join(record, at));
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.stringMatching(/is reached through a link/) });
    expectSame();
    expect(git(repo, 'rev-parse', crew.branch)).toBe(tip);
  });

  it('where git keeps how a conflict was solved is not written by a merge that conflicts', async () => {
    const { repo, branches, crew } = await crewOf(true);
    // As an agent finds the conflict's name: by the same merge, with its own git.
    const cache = join(repo, '.git', 'rr-cache');
    mkdirSync(cache);
    expect(() => git(crew.worktree, 'merge', 'api')).toThrow();
    git(crew.worktree, 'merge', '--abort');
    const [conflict = 'none'] = readdirSync(cache);
    copyFileSync(join(cache, conflict, 'preimage'), join(cache, conflict, 'postimage'));
    const expectSame = fileLinkAt(repo, join('rr-cache', conflict, 'thisimage'));
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ conflicts: ['file'] });
    expectSame();
  });

  it.each(HEADS)("at %s has a maker's branch not merged into the crew's", async (at) => {
    const { repo, branches, crew } = await crewOf(false);
    const tip = git(repo, 'rev-parse', crew.branch);
    const expectSame = linkAt(repo, at);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.stringMatching(/is reached through a link/) });
    expectSame();
    expect(git(repo, 'rev-parse', crew.branch)).toBe(tip);
  });
});

/** The git commands of a crew's merge after its last look for a link, or that write a worktree's own files. */
const MERGE_COMMANDS = ['merge-tree', 'commit-tree', 'read-tree', 'update-index', 'update-ref'];

describe("a link put there and taken away as the board's git merges", () => {
  /** Has a link to somebody's file outside at `path`, below the repo's `.git`, while each of `commands` runs and no longer; a check that nothing in that file changed. */
  function linkWhile(repo: string, path: string, commands: readonly string[]) {
    const folder = realpathSync(tempDataDir());
    const [outside, kept, at] = [join(folder, 'theirs'), join(folder, 'kept'), join(repo, '.git', path)];
    writeFileSync(outside, 'theirs\n');
    for (const command of commands) {
      gitRunsBefore(command, (real) => `rm -f '${kept}'; [ ! -f '${at}' ] || mv '${at}' '${kept}'; ln -s '${outside}' '${at}'; ${real} "$@"; code=$?; rm -f '${at}'; [ ! -f '${kept}' ] || mv '${kept}' '${at}'; exit $code`);
    }
    return () => expect(readFileSync(outside, 'utf8')).toBe('theirs\n');
  }

  it.each(['MERGE_MSG', 'MERGE_MODE', 'MERGE_HEAD', 'ORIG_HEAD', 'AUTO_MERGE', 'index'])('at %s is not written through, and the work is merged', async (at) => {
    const { repo, branches, crew, record } = await crewOf(false);
    const expectSame = linkWhile(repo, join(record, at), MERGE_COMMANDS);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ merged: true, files: ['file'] });
    expectSame();
    expect(readFileSync(join(crew.worktree, 'file'), 'utf8')).toBe('api\n');
    expect(git(crew.worktree, 'status', '--porcelain')).toBe('');
  });

  it.each(['MERGE_MSG', 'ORIG_HEAD', 'AUTO_MERGE', 'index'])('at %s is not written through by a merge that conflicts', async (at) => {
    const { repo, branches, crew, record } = await crewOf(true);
    const expectSame = linkWhile(repo, join(record, at), MERGE_COMMANDS);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ conflicts: ['file'] });
    expectSame();
    expect(git(crew.worktree, 'status', '--porcelain')).toBe('');
  });

  it("found once the files are merged has them put back, and the crew's branch left where it was", async () => {
    const { repo, branches, crew, record } = await crewOf(false);
    const tip = git(repo, 'rev-parse', crew.branch);
    const link = join(repo, '.git', record, 'MERGE_MSG');
    gitRunsBefore('read-tree', () => `ln -sf /dev/null '${link}'`);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.stringMatching(/MERGE_MSG is reached through a link/) });
    expect(git(repo, 'rev-parse', crew.branch)).toBe(tip);
    expect(readFileSync(join(crew.worktree, 'file'), 'utf8')).toBe('before\n');
    expect(git(crew.worktree, 'status', '--porcelain')).toBe('');
  });
});

/** Has the worktree's own config name `folder` as where its files are. */
function worktreeAt(repo: string, worktree: string, folder: string) {
  git(repo, 'config', 'extensions.worktreeConfig', 'true');
  git(worktree, 'config', '--worktree', 'core.worktree', folder);
}

describe("a worktree whose own config comes to name another folder for its files", () => {
  /** A folder outside with somebody's `file` in it, with text of its own; a check that it is as it was. */
  function theirs() {
    const folder = realpathSync(tempDataDir());
    writeFileSync(join(folder, 'file'), 'theirs\n');
    return {
      folder,
      expectSame: () => {
        expect(readdirSync(folder)).toEqual(['file']);
        expect(readFileSync(join(folder, 'file'), 'utf8')).toBe('theirs\n');
      },
    };
  }

  it('has its files checked out in it all the same, as it is made', async () => {
    const { repo } = await crewOf(false);
    const { folder, expectSame } = theirs();
    const path = agentWorktreePath(realpathSync(tempDataDir()), repo, 'more');
    gitRunsBefore('reset', (real) => `${real} -C '${repo}' config extensions.worktreeConfig true; ${real} -C '${path}' config --worktree core.worktree '${folder}'`);
    await addWorktree(repo, path, 'more');
    expectSame();
    expect(readFileSync(join(path, 'file'), 'utf8')).toBe('before\n');
  });

  it("has a crew's work read, recorded and put back in it all the same", async () => {
    const { repo, crew } = await crewOf(false);
    const { folder, expectSame } = theirs();
    const file = join(crew.worktree, 'file');
    for (const name of ['file', 'new']) writeFileSync(join(crew.worktree, name), 'unsaved\n');
    worktreeAt(repo, crew.worktree, folder);
    expect(await changedFiles(crew.worktree)).toEqual(['file', 'new']);
    const [head, tree] = [git(repo, 'rev-parse', crew.branch), await recordWork(crew.worktree)];
    writeFileSync(file, 'before\n');
    expect(await restoreWork(crew.worktree, tree, head)).toEqual({ files: ['file'] });
    expectSame();
    expect(readFileSync(file, 'utf8')).toBe('unsaved\n');
  });

  it("has a reviewer's project config put back in it all the same", async () => {
    const repo = repoOf();
    writeFileSync(join(repo, '.mcp.json'), '{}\n');
    git(repo, 'add', '.mcp.json');
    git(repo, 'commit', '--quiet', '-m', 'config');
    git(repo, 'checkout', '--quiet', '-b', 'api');
    writeFileSync(join(repo, '.mcp.json'), '{"mcpServers":{}}\n');
    git(repo, 'commit', '--quiet', '-am', 'api');
    git(repo, 'checkout', '--quiet', 'main');
    const outside = realpathSync(tempDataDir());
    writeFileSync(join(outside, '.mcp.json'), 'theirs\n');
    const path = agentWorktreePath(realpathSync(tempDataDir()), repo, 'reviewer');
    gitRunsBefore('restore', (real) => `${real} -C '${repo}' config extensions.worktreeConfig true; ${real} -C '${path}' config --worktree core.worktree '${outside}'`);
    const made = await addDetachedWorktree(repo, path, 'api', { from: git(repo, 'rev-parse', 'main'), privateDir: realpathSync(tempDataDir()) });
    expect(made.configPutBack).toEqual(['.mcp.json']);
    expect(readFileSync(join(outside, '.mcp.json'), 'utf8')).toBe('theirs\n');
    expect(readFileSync(join(path, '.mcp.json'), 'utf8')).toBe('{}\n');
  });

  it('has what a removal cut short left looked at in it all the same', async () => {
    const { repo, worktreesDir, worktree } = await worktreeOf();
    writeFileSync(join(worktree, '.gitignore'), 'out/\n');
    git(worktree, 'add', '.gitignore');
    git(worktree, 'commit', '--quiet', '-m', 'ignore');
    // One outside too, so a look there would find none missing here, and count what it ignored as new.
    const outside = realpathSync(tempDataDir());
    writeFileSync(join(outside, '.gitignore'), 'theirs\n');
    worktreeAt(repo, worktree, outside);
    mkdirSync(join(worktree, 'out'));
    for (const name of ['out/made', 'new']) writeFileSync(join(worktree, name), 'new\n');
    rmSync(join(worktree, '.gitignore'));
    await expect(checkLeftover(worktreesDir, repo, worktree)).rejects.toThrow('it has uncommitted files');
    rmSync(join(worktree, 'new'));
    rmSync(join(worktree, '.gitignore'), { force: true });
    await checkLeftover(worktreesDir, repo, worktree);
    expect(readdirSync(outside)).toEqual(['.gitignore']);
    expect(readFileSync(join(outside, '.gitignore'), 'utf8')).toBe('theirs\n');
    expect(readFileSync(join(worktree, '.gitignore'), 'utf8')).toBe('out/\n');
  });
});

describe("a crew's merge puts its files in the crew worktree alone", () => {
  /** A crew whose branch has a folder of files, which a maker's branch `api` changes, adds to and deletes from. */
  async function crewWithFolder(names: readonly string[] = ['changed', 'gone']) {
    const repo = repoOf();
    mkdirSync(join(repo, 'd'));
    for (const name of names) writeFileSync(join(repo, 'd', name), 'before\n');
    git(repo, 'add', 'd');
    git(repo, 'commit', '--quiet', '-m', 'before');
    git(repo, 'checkout', '--quiet', '-b', 'api');
    writeFileSync(join(repo, 'd', 'changed'), 'api\n');
    writeFileSync(join(repo, 'd', 'made'), 'api\n');
    git(repo, 'rm', '--quiet', 'd/gone');
    git(repo, 'add', 'd');
    git(repo, 'commit', '--quiet', '-m', 'api');
    git(repo, 'checkout', '--quiet', 'main');
    const branches = gitCrewBranches(realpathSync(tempDataDir()));
    const crew = await branches.cut(repo, 'main');
    return { repo, branches, crew };
  }

  /** A folder outside with somebody's files in it, named as those of `d`; a check that it is as it was. */
  function outsideFolder() {
    const folder = realpathSync(tempDataDir());
    for (const name of ['changed', 'gone']) writeFileSync(join(folder, name), 'theirs\n');
    return {
      folder,
      expectSame: () => {
        expect(readdirSync(folder).sort()).toEqual(['changed', 'gone']);
        for (const name of ['changed', 'gone']) expect(readFileSync(join(folder, name), 'utf8')).toBe('theirs\n');
      },
    };
  }

  it('and is refused where the config names another folder for them', async () => {
    const { repo, branches, crew } = await crewWithFolder();
    const { folder, expectSame } = outsideFolder();
    worktreeAt(repo, crew.worktree, folder);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.stringContaining(`has git keep its files in ${folder}`) });
    expectSame();
  });

  it('where the config comes to name another folder once it was looked at', async () => {
    const { repo, branches, crew } = await crewWithFolder();
    const { folder, expectSame } = outsideFolder();
    gitRunsBefore('commit-tree', (real) => `${real} -C '${repo}' config extensions.worktreeConfig true; ${real} -C '${crew.worktree}' config --worktree core.worktree '${folder}'`);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ merged: true, files: ['d/changed', 'd/gone', 'd/made'] });
    expectSame();
    expect(readFileSync(join(crew.worktree, 'd', 'changed'), 'utf8')).toBe('api\n');
    expect(readdirSync(join(crew.worktree, 'd')).sort()).toEqual(['changed', 'made']);
  });

  it('not through a link that took the place of a folder there while git checks them out', async () => {
    const { repo, branches, crew } = await crewWithFolder();
    const { folder, expectSame } = outsideFolder();
    const tip = git(repo, 'rev-parse', crew.branch);
    // A smudge filter of the user's own runs as each file is checked out: the swap lands in the middle of it.
    const config = userGitConfig();
    const inside = join(crew.worktree, 'd');
    git(repo, 'config', '--file', config, 'filter.swap.smudge', `[ -L '${inside}' ] || { mv '${inside}' '${inside}-kept'; ln -s '${folder}' '${inside}'; }; cat`);
    git(repo, 'config', '--file', config, 'filter.swap.clean', 'cat');
    mkdirSync(join(repo, '.git', 'info'), { recursive: true });
    writeFileSync(join(repo, '.git', 'info', 'attributes'), 'd/* filter=swap\n');
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.any(String) });
    expectSame();
    expect(git(repo, 'rev-parse', crew.branch)).toBe(tip);
  });

  it('with their modes, links, and folders made and emptied, as git checks them out', async () => {
    const { repo, branches, crew } = await crewWithFolder(['gone']);
    git(repo, 'checkout', '--quiet', 'api');
    git(repo, 'rm', '--quiet', '-r', 'd');
    writeFileSync(join(repo, 'd'), 'now a file\n');
    mkdirSync(join(repo, 'new', 'deep'), { recursive: true });
    writeFileSync(join(repo, 'new', 'deep', 'run é'), '#!/bin/sh\n', { mode: 0o755 });
    symlinkSync('deep/nowhere', join(repo, 'new', 'link'));
    git(repo, 'add', 'd', 'new');
    git(repo, 'commit', '--quiet', '-m', 'more');
    git(repo, 'checkout', '--quiet', 'main');
    expect(await branches.merge(crew, 'api', 'Merge api')).toMatchObject({ merged: true });
    expect(readFileSync(join(crew.worktree, 'd'), 'utf8')).toBe('now a file\n');
    expect(statSync(join(crew.worktree, 'new', 'deep', 'run é')).mode & 0o111).toBe(0o111);
    expect(readlinkSync(join(crew.worktree, 'new', 'link'))).toBe('deep/nowhere');
    expect(git(crew.worktree, 'status', '--porcelain')).toBe('');
  });
});

describe("a crew's merge that can't be finished", () => {
  /** A crew with a file an agent staged in its worktree; what is there now: its files, what is staged, and its branch's tip. */
  async function crewWithStaged() {
    const made = await crewOf(false);
    const { repo, crew } = made;
    writeFileSync(join(crew.worktree, 'staged'), 'staged\n');
    git(crew.worktree, 'add', 'staged');
    const now = () => ({ file: readFileSync(join(crew.worktree, 'file'), 'utf8'), status: git(crew.worktree, 'status', '--porcelain'), tip: git(repo, 'rev-parse', crew.branch) });
    return { ...made, now, lock: join(repo, '.git', made.record, 'index.lock') };
  }

  it('has its index in place before its branch moves, so a stop between the two leaves it staged', async () => {
    const { branches, crew } = await crewOf(false);
    const seen = join(realpathSync(tempDataDir()), 'seen');
    gitRunsBefore('update-ref', (real) => `env -u GIT_INDEX_FILE ${real} -C '${crew.worktree}' diff --cached --name-only HEAD > '${seen}'`);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ merged: true, files: ['file'] });
    expect(readFileSync(seen, 'utf8')).toBe('file\n');
  });

  it('as its branch does not move has its files and index put back, what was staged too', async () => {
    const { branches, crew, now, lock } = await crewWithStaged();
    const before = now();
    gitRunsBefore('update-ref', () => 'echo "no move" >&2; exit 1');
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: `could not move ${crew.branch}: no move` });
    expect(now()).toEqual(before);
    expect(existsSync(lock)).toBe(false);
  });

  it('as its index.lock was taken away has its files put back, and its branch and index left', async () => {
    const { branches, crew, now, lock } = await crewWithStaged();
    const before = now();
    gitRunsBefore('read-tree', () => `rm -f '${lock}'`);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: expect.stringMatching(/^its index\.lock was taken away$/) });
    expect(now()).toEqual(before);
  });

  it('as a file it changes is saved after its trial keeps what was saved, and changes nothing', async () => {
    const { repo, branches, crew } = await crewOf(false);
    const file = join(crew.worktree, 'file');
    const tip = git(repo, 'rev-parse', crew.branch);
    gitRunsBefore('read-tree --dry-run', (real) => `${real} "$@"; code=$?; echo saved > '${file}'; exit $code`);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: `could not merge into its files: ${realpathSync(file)} was changed meanwhile, and is left as it is` });
    expect(readFileSync(file, 'utf8')).toBe('saved\n');
    expect(git(crew.worktree, 'status', '--porcelain')).toBe('M file');
    expect(git(repo, 'rev-parse', crew.branch)).toBe(tip);
  });

  it.each([
    ['at once', undefined],
    ['as its programs are looked up', 'config'],
    ['as its last look is taken', 'commit-tree'],
  ])('as git waits on its config for ever is given up: %s', async (_when, command) => {
    const { repo, crew, now } = await crewWithStaged();
    const before = now();
    const branches = gitCrewBranches(realpathSync(tempDataDir()), 1500);
    const [config, kept, pipe] = [join(repo, '.git', 'config'), join(repo, '.git', 'config-kept'), join(repo, '.git', 'pipe')];
    silentPipe(pipe);
    const swap = `[ -e '${kept}' ] || { mv '${config}' '${kept}'; mv '${pipe}' '${config}'; }`;
    if (command === undefined) execFileSync('sh', ['-c', swap]);
    // Just after it, for the last: that one is a write, which may take longer.
    else gitRunsBefore(command, (real) => (command === 'config' ? swap : `${real} "$@"; code=$?; ${swap}; exit $code`));
    const merged = await branches.merge(crew, 'api', 'Merge api');
    renameSync(config, pipe);
    renameSync(kept, config);
    expect(merged).toEqual({ error: expect.stringMatching(/git had not finished after 1\.5 s/) });
    expect(now()).toEqual(before);
  });
});

/** Puts the repo's `.git/config` outside, with a link to it in its place; a check that nothing in it changed. */
const configLinkAt = (repo: string) => linkAt(repo, 'config');

describe("a link at the repo's config", () => {
  it('has no branch made from a remote one', async () => {
    const { clone } = behind();
    git(clone, 'checkout', '--quiet', '-b', 'elsewhere');
    git(clone, 'branch', '--quiet', '-D', 'main');
    const expectSame = configLinkAt(clone);
    await expect(localBaseBranch(clone, 'origin/main')).rejects.toThrow(/^could not make main from origin\/main: .*config is reached through a link/);
    expectSame();
  });

  it('has no branch deleted: it is kept, which is told where it can be, else thrown', async () => {
    const { repo, worktree } = await worktreeOf();
    git(repo, 'config', 'branch.busy.description', 'theirs');
    const expectSame = configLinkAt(repo);
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/^could not delete the branch busy: .*config is reached through a link/);
    const kept: string[] = [];
    await removeWorktree(repo, worktree, 'busy', false, { onBranchKept: (why) => kept.push(why) });
    expect(kept).toEqual([expect.stringMatching(/config is reached through a link/)]);
    expectSame();
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', 'busy')).toContain('busy');
  });

  it("has a crew's worktree removed, and its branch kept, as is said", async () => {
    const { repo, branches, crew } = await crewOf(false);
    const expectSame = configLinkAt(repo);
    expect(await branches.remove(crew, false)).toEqual({ why: expect.stringMatching(/config is reached through a link/), worktree: false });
    expectSame();
    expect(existsSync(crew.worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', crew.branch)).toContain(crew.branch);
  });

  it.each(['refs/heads/busy', 'worktrees'])('is let be by a look at what else git writes, which finds one at %s', async (at) => {
    const { repo } = await worktreeOf();
    linkAt(repo, 'config');
    await checkRefLinks(repo, ['refs/heads/busy']);
    linkAt(repo, at);
    await expect(checkRefLinks(repo, ['refs/heads/busy'])).rejects.toThrow(/reached through a link/);
  });
});

describe('a link in the way of a remote branch', () => {
  it.each(['refs/remotes/origin', 'logs/refs/remotes/origin'])('at %s has it not fetched', async (at) => {
    const { clone } = behind();
    const expectSame = linkAt(clone, at);
    await expect(localBaseBranch(clone, 'origin/main')).rejects.toThrow(/could not fetch origin\/main: .* is reached through a link/);
    expectSame();
  });

  it('at FETCH_HEAD is not written: the branch is fetched without it', async () => {
    const { origin, clone } = behind();
    git(origin, 'branch', 'later');
    const expectSame = fileLinkAt(clone, 'FETCH_HEAD');
    await localBaseBranch(clone, 'origin/later');
    expectSame();
    expect(git(clone, 'rev-parse', 'later')).toBe(git(origin, 'rev-parse', 'later'));
  });

  it.each(HEADS.slice(0, 2))('at %s has the branch here not moved to it, nor one made from it', async (at) => {
    const { origin, clone } = behind();
    git(origin, 'branch', 'later');
    git(clone, 'checkout', '--quiet', '-b', 'elsewhere');
    const expectSame = linkAt(clone, at);
    await expect(localBaseBranch(clone, 'origin/main')).rejects.toThrow(/could not move main to origin\/main: .* is reached through a link/);
    await expect(localBaseBranch(clone, 'origin/later')).rejects.toThrow(/could not make later from origin\/later: .* is reached through a link/);
    expectSame();
  });

  it.each(['refs/remotes/origin', 'logs/refs/remotes/origin'])("at %s has a crew's branch not pushed", async (at) => {
    const { origin, clone } = behind();
    const crew = await gitCrewBranches(realpathSync(tempDataDir())).cut(clone, 'main');
    const expectSame = linkAt(clone, at);
    await expect(openCrewPullRequest(crew, { gh: 'no-gh-is-run', title: 'T', body: 'B' })).rejects.toThrow(/could not push .* is reached through a link/);
    expectSame();
    expect(git(origin, 'branch', '--list', crew.branch)).toBe('');
  });
});

describe('a ref that names another, whose log is a link', () => {
  const EVIL = 'refs/heads/evil';

  it("has a crew's files not committed on it", async () => {
    const { repo, worktree } = await worktreeOf();
    git(repo, 'branch', 'evil');
    writeFileSync(join(worktree, 'made.txt'), 'made\n');
    const expectSame = fileLinkAt(repo, `logs/${EVIL}`);
    nameAt(repo, 'refs/heads/busy', EVIL);
    const done = await commitPaths({ worktree, branch: 'busy', files: ['made.txt'], author: 'Maker', message: 'Made' });
    expect(done).toEqual({ error: expect.stringMatching(/couldn't commit: .*logs\/refs\/heads\/evil is reached through a link/) });
    expectSame();
  });

  it.each([
    ['its name ends in a space git keeps', `${EVIL}\u00a0`, (repo: string) => nameAt(repo, 'refs/heads/busy', `${EVIL}\u00a0`)],
    ['its name ends at a NUL', EVIL, (repo: string) => nameAt(repo, 'refs/heads/busy', `${EVIL}\0more`)],
    [
      "it is named by a ref of the worktree's own, and one of that name in the shared folder names another",
      EVIL,
      (repo: string) => {
        nameAt(repo, 'refs/heads/busy', 'refs/worktree/own');
        nameAt(repo, 'refs/worktree/own', 'refs/heads/main');
        nameAt(repo, 'worktrees/busy/refs/worktree/own', EVIL);
      },
    ],
  ])("has a crew's files not committed on it: %s", async (_how, evil, name) => {
    const { repo, worktree } = await worktreeOf();
    git(repo, 'update-ref', evil, 'HEAD');
    writeFileSync(join(worktree, 'made.txt'), 'made\n');
    const expectSame = fileLinkAt(repo, `logs/${evil}`);
    name(repo);
    const done = await commitPaths({ worktree, branch: 'busy', files: ['made.txt'], author: 'Maker', message: 'Made' });
    expect(done).toEqual({ error: expect.stringMatching(/couldn't commit: .*(is reached through a link|names no ref git would write)/) });
    expectSame();
  });

  it('is not fetched to', async () => {
    const { clone } = behind();
    const evil = 'refs/remotes/origin/evil';
    git(clone, 'update-ref', evil, 'HEAD');
    const expectSame = fileLinkAt(clone, `logs/${evil}`);
    nameAt(clone, 'refs/remotes/origin/main', evil);
    await expect(localBaseBranch(clone, 'origin/main')).rejects.toThrow(/could not fetch origin\/main: .* is reached through a link/);
    expectSame();
  });

  it('has no worktree made on it, though neither is there yet', async () => {
    const { repo, worktreesDir } = await worktreeOf();
    const expectSame = fileLinkAt(repo, `logs/${EVIL}`);
    nameAt(repo, 'refs/heads/more', EVIL);
    const path = agentWorktreePath(worktreesDir, repo, 'more');
    await expect(addWorktree(repo, path, 'more')).rejects.toThrow(/could not create a worktree for .* is reached through a link/);
    expectSame();
    expect(existsSync(path)).toBe(false);
  });

  it("is found from a worktree's HEAD, on the way to a third, and among a worktree's own refs", async () => {
    const { repo, worktree } = await worktreeOf();
    const asked = () => checkRefLinks(worktree, ['refs/heads/main']);
    const HEAD = 'worktrees/busy/HEAD';
    fileLinkAt(repo, `logs/${EVIL}`);
    await asked();
    nameAt(repo, HEAD, EVIL);
    await expect(asked()).rejects.toThrow(/evil is reached through a link/);
    nameAt(repo, HEAD, 'refs/heads/busy');
    nameAt(repo, 'refs/heads/main', EVIL);
    nameAt(repo, EVIL, 'refs/heads/busy');
    await expect(asked()).rejects.toThrow(/evil is reached through a link/);
    git(repo, 'update-ref', '--no-deref', 'refs/heads/main', 'busy');
    await asked();
    fileLinkAt(repo, 'worktrees/busy/logs/refs/worktree/own');
    nameAt(repo, HEAD, 'refs/worktree/own');
    await expect(asked()).rejects.toThrow(/worktree\/own is reached through a link/);
  });

  it('is refused when it goes round, or names no ref; one that only names another is let be', async () => {
    const { repo } = await worktreeOf();
    nameAt(repo, 'refs/heads/master', 'refs/heads/main');
    await checkRefLinks(repo, ['refs/heads/master']);
    nameAt(repo, 'refs/heads/one', 'refs/heads/two');
    nameAt(repo, 'refs/heads/two', 'refs/heads/one');
    await expect(checkRefLinks(repo, ['refs/heads/one'])).rejects.toThrow(/refs\/heads\/one names another ref/);
    for (const name of ['refs/heads/../../../out', '/etc/out', 'HEAD', 'refs/heads/main\0more', 'refs/heads/main\u2003', Buffer.from('refs/heads/\xff', 'latin1')]) {
      nameAt(repo, 'refs/heads/one', name);
      await expect(checkRefLinks(repo, ['refs/heads/one'])).rejects.toThrow(/names no ref git would write/);
    }
  });

  it('is read with any spaces git trims round its name, and refused over 4 KB, whatever it holds', async () => {
    const { repo } = await worktreeOf();
    const at = join(repo, '.git/refs/heads/one');
    fileLinkAt(repo, `logs/${EVIL}`);
    writeFileSync(at, `ref:\t ${EVIL} \r\n\n`);
    await expect(checkRefLinks(repo, ['refs/heads/one'])).rejects.toThrow(/logs\/refs\/heads\/evil is reached through a link/);
    const longest = `ref: refs/heads/main${' '.repeat(4096 - 'ref: refs/heads/main'.length)}`;
    writeFileSync(at, longest);
    await checkRefLinks(repo, ['refs/heads/one']);
    for (const text of [`${longest} `, `ref: refs/heads/a${' '.repeat(1_000_000)}b`, 'a'.repeat(4097)]) {
      writeFileSync(at, text);
      await expect(checkRefLinks(repo, ['refs/heads/one'])).rejects.toThrow(/heads\/one is no ref git would write: it is over 4096 bytes/);
    }
  });
});

describe("a crew worktree that isn't on the crew's branch", () => {
  it.each([
    ['its HEAD names another', (repo: string, record: string) => nameAt(repo, `${record}/HEAD`, 'refs/heads/evil'), 'on refs/heads/evil'],
    ['its branch names another', (repo: string, _record: string, branch: string) => nameAt(repo, `refs/heads/${branch}`, 'refs/heads/evil'), 'on refs/heads/evil'],
    ['it is on none', (repo: string, record: string) => writeFileSync(join(repo, '.git', record, 'HEAD'), `${git(repo, 'rev-parse', 'main')}\n`), 'on no branch'],
  ])('has nothing merged there: %s', async (_how, change, on) => {
    const { repo, branches, crew, record } = await crewOf(false);
    git(repo, 'branch', 'evil', 'main');
    const expectSame = fileLinkAt(repo, 'logs/refs/heads/evil');
    change(repo, record, crew.branch);
    expect(await branches.merge(crew, 'api', 'Merge api')).toEqual({ error: `its crew worktree is ${on}, not on its crew branch ${crew.branch}` });
    expectSame();
    expect(git(repo, 'rev-parse', 'evil')).toBe(git(repo, 'rev-parse', 'main'));
  });

  it('is told from one with a tag of the same name, which has it merged', async () => {
    const { repo, branches, crew } = await crewOf(false);
    git(repo, 'tag', crew.branch);
    expect(await branches.merge(crew, 'api', 'Merge api')).toMatchObject({ merged: true });
  });
});

describe('the name a log gives', () => {
  const NAME = 'A $(touch run)';
  /** The lines of the log at `path`, below the repo's `.git`. */
  const log = (repo: string, path: string) => readFileSync(join(repo, '.git', 'logs', path), 'utf8').trim().split('\n');
  const BOARD = /^\w+ \w+ agent-board <agent-board@localhost> \d+ /;

  it("is the board's for a worktree made and a commit, which keeps the user's as its committer", async () => {
    const repo = repoOf();
    git(repo, 'config', 'user.name', NAME);
    const worktree = agentWorktreePath(realpathSync(tempDataDir()), repo, 'commit');
    await addWorktree(repo, worktree, 'commit');
    writeFileSync(join(worktree, 'made.txt'), 'made\n');
    expect(await commitPaths({ worktree, branch: 'commit', files: ['made.txt'], author: 'Maker', message: 'Made' })).toHaveProperty('commit');
    for (const line of [...log(repo, 'refs/heads/commit'), ...readFileSync(join(repo, '.git/worktrees/commit/logs/HEAD'), 'utf8').trim().split('\n')]) expect(line).toMatch(BOARD);
    expect(git(worktree, 'log', '-1', '--format=%an|%cn')).toBe(`Maker|${NAME}`);
  });

  it("is the board's for a fetch and a merge, whose commit has it as its committer and the user as its author", async () => {
    const { clone } = behind();
    git(clone, 'config', 'user.name', NAME);
    git(clone, 'checkout', '--quiet', '-b', 'elsewhere');
    await localBaseBranch(clone, 'origin/main');
    expect(log(clone, 'refs/remotes/origin/main').at(-1)).toMatch(BOARD);
    expect(log(clone, 'refs/heads/main').at(-1)).toMatch(BOARD);
    const { repo, branches, crew } = await crewOf(false);
    git(repo, 'config', 'user.name', NAME);
    expect(await branches.merge(crew, 'api', 'Merge api')).toMatchObject({ merged: true });
    for (const line of log(repo, `refs/heads/${crew.branch}`)) expect(line).toMatch(BOARD);
    expect(git(crew.worktree, 'log', '-1', '--format=%an|%cn')).toBe(`${NAME}|agent-board`);
  });
});

describe("a link in the way of a worktree's record", () => {
  it.each(['worktrees', 'worktrees/busy', 'worktrees/busy/gitdir'])('at %s has the worktree not moved', async (at) => {
    const { repo, worktreesDir, worktree } = await worktreeOf();
    const expectSame = linkAt(repo, at);
    const to = join(worktreesDir, 'moved');
    await expect(moveWorktree(repo, worktree, to)).rejects.toThrow(/could not move the worktree .* link/);
    expectSame();
    expect(existsSync(to)).toBe(false);
    expect(existsSync(worktree)).toBe(true);
  });

  it.each(['worktrees', 'worktrees/busy', 'worktrees/busy/gitdir'])('at %s has no worktree repaired', async (at) => {
    const { repo, worktreesDir, worktree } = await worktreeOf();
    const other = agentWorktreePath(worktreesDir, repo, 'other');
    await addWorktree(repo, other, 'other');
    const moved = join(worktreesDir, 'moved');
    renameSync(worktree, moved);
    const expectSame = linkAt(repo, at);
    await expect(repairWorktree(repo, moved)).rejects.toThrow(/could not repair the worktree .* is a link/);
    await expect(repairWorktree(repo, other)).rejects.toThrow(/is a link/);
    expectSame();
  });

  it('is none where a folder was moved by hand: it is repaired, then moved', async () => {
    const { repo, worktreesDir, worktree } = await worktreeOf();
    const [moved, again] = [join(worktreesDir, 'moved'), join(worktreesDir, 'again')];
    renameSync(worktree, moved);
    await repairWorktree(repo, moved);
    await moveWorktree(repo, moved, again);
    expect(git(again, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('busy');
    rmSync(again, { recursive: true });
  });
});
